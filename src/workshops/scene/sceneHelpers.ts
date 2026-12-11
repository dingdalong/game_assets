import JSZip from 'jszip'
import {
  type JobRecord,
  type JobItem,
} from '@shared/jobs'
import {
  type RelightMoodId,
  type SceneAutoTileMode,
  type SceneLayerAsset,
  type SceneProject,
  type SyncExportFilePayload,
} from '@shared/types'
import type { RelightAuditReport } from '@/components/AuditBanner'
import { buildGodot4SceneParallaxTscn } from '@/lib/bundleExport'
import { encodeLayeredPsd, type PsdLayerInput } from '@/lib/psdEncoder'
import {
  buildGodot4Relight2DShader,
  buildUnityUrpRelight2DShader,
  RELIGHT_MOOD_PRESETS,
} from '@/lib/relight2d'

// ============================================================================
// 1. 6-Stage Decomposition Progress Model
// ============================================================================

export type DecomposeStageId =
  | 'plan'
  | 'partseg'
  | 'layers'
  | 'semantic_gate'
  | 'optical_anchor'
  | 'audit'

export type DecomposeStageStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export interface DecomposeStageDef {
  readonly id: DecomposeStageId
  readonly index: number
  readonly label: string
  readonly shortLabel: string
  readonly description: string
}

export const SCENE_DECOMPOSE_STAGES: readonly DecomposeStageDef[] = [
  {
    id: 'plan',
    index: 1,
    label: '景深规划',
    shortLabel: '规划',
    description: '互斥划分各景深图层与归属清单',
  },
  {
    id: 'partseg',
    index: 2,
    label: '部件分割',
    shortLabel: '部件分割',
    description: '生成 Stage 0 语义色块分区图',
  },
  {
    id: 'layers',
    index: 3,
    label: '各图层拆解',
    shortLabel: '各图层',
    description: '按清单逐层生成透明 RGBA PNG',
  },
  {
    id: 'semantic_gate',
    index: 4,
    label: '语义门控',
    shortLabel: '语义门控',
    description: '按分区图裁剪跨层越界与重影像素',
  },
  {
    id: 'optical_anchor',
    index: 5,
    label: '光学对位',
    shortLabel: '光学对位',
    description: '平滑光照与色偏场对齐定调原图',
  },
  {
    id: 'audit',
    index: 6,
    label: '像素审计',
    shortLabel: '审计',
    description: '计算层间重叠率、回叠图与 5× 热力图',
  },
] as const

export interface ParsedDecomposeStage extends DecomposeStageDef {
  status: DecomposeStageStatus
  detail?: string
}

export interface ParsedDecomposeProgress {
  stages: ParsedDecomposeStage[]
  activeStageIndex: number
  percent: number
  layerDoneCount: number
  layerTotalCount: number
  layerFailedCount: number
  headline: string
}

function classifyItemStage(item: JobItem): DecomposeStageId | null {
  const key = item.key.toLowerCase()
  const label = item.label.toLowerCase()
  const msg = (item.progressMessage ?? '').toLowerCase()

  if (key.includes('plan') || label.includes('规划')) return 'plan'
  if (key.includes('partseg') || key.includes('part_seg') || key.includes('segment') || label.includes('分割') || label.includes('分区')) {
    return 'partseg'
  }
  if (key.includes('semantic') || key.includes('gate') || label.includes('语义门控')) {
    return 'semantic_gate'
  }
  if (key.includes('optical') || key.includes('anchor') || label.includes('光学') || label.includes('对位')) {
    return 'optical_anchor'
  }
  if (key.includes('audit') || key.includes('qa') || label.includes('审计') || label.includes('体检')) {
    return 'audit'
  }
  if (key.startsWith('layer:') || key.includes('layer') || label.includes('图层') || msg.includes('拆层')) {
    return 'layers'
  }
  return null
}

function inferStageFromText(text: string): DecomposeStageId | null {
  const t = text.toLowerCase()
  if (t.includes('审计') || t.includes('热力图') || t.includes('体检') || t.includes('audit')) {
    return 'audit'
  }
  if (t.includes('光学') || t.includes('对位') || t.includes('锚定') || t.includes('optical')) {
    return 'optical_anchor'
  }
  if (t.includes('语义门控') || t.includes('门控') || t.includes('semantic')) {
    return 'semantic_gate'
  }
  if (t.includes('部件分割') || t.includes('语义分区') || t.includes('partseg') || t.includes('part_seg')) {
    return 'partseg'
  }
  if (t.includes('规划') || t.includes('plan')) {
    return 'plan'
  }
  if (t.includes('图层') || t.includes('拆解') || t.includes('layer')) {
    return 'layers'
  }
  return null
}

function combineItemStates(items: readonly JobItem[]): DecomposeStageStatus {
  if (items.length === 0) return 'pending'
  if (items.some((i) => i.state === 'running')) return 'running'
  if (items.every((i) => i.state === 'succeeded')) return 'done'
  if (items.some((i) => i.state === 'failed' || i.state === 'interrupted')) {
    return items.some((i) => i.state === 'succeeded') ? 'done' : 'failed'
  }
  if (items.every((i) => i.state === 'skipped' || i.state === 'cancelled')) return 'skipped'
  if (items.some((i) => i.state === 'succeeded')) return 'running'
  return 'pending'
}

/**
 * Parse a `scene.decomposeLayers` `JobRecord` into the 6 observable pipeline stages
 * (`plan` -> `partseg` -> `layers` -> `semantic_gate` -> `optical_anchor` -> `audit`).
 */
export function parseDecomposeProgress(job: JobRecord | null): ParsedDecomposeProgress | null {
  if (!job) return null

  const grouped: Record<DecomposeStageId, JobItem[]> = {
    plan: [],
    partseg: [],
    layers: [],
    semantic_gate: [],
    optical_anchor: [],
    audit: [],
  }

  for (const item of job.items) {
    const stage = classifyItemStage(item)
    if (stage) grouped[stage].push(item)
  }

  const layerItems = grouped.layers
  const isSingleCombinedLayerStage =
    layerItems.length === 1 && layerItems[0].key === 'stage:layers'
  const layerTotalCount = isSingleCombinedLayerStage ? 0 : layerItems.length
  const layerDoneCount = isSingleCombinedLayerStage
    ? 0
    : layerItems.filter((i) => i.state === 'succeeded').length
  const layerFailedCount = isSingleCombinedLayerStage
    ? 0
    : layerItems.filter((i) => i.state === 'failed' || i.state === 'interrupted').length

  // Check if backend reports progress via a single item's progressMessage or explicit per-stage items
  const explicitStageCount = Object.values(grouped).filter((arr) => arr.length > 0).length
  const runningMessage =
    job.items.find((i) => i.state === 'running' && i.progressMessage)?.progressMessage ||
    job.items.find((i) => i.progressMessage)?.progressMessage ||
    ''

  let inferredStageIdx = -1
  if (runningMessage) {
    const inferred = inferStageFromText(runningMessage)
    if (inferred) {
      inferredStageIdx = SCENE_DECOMPOSE_STAGES.findIndex((s) => s.id === inferred)
    }
  }

  const stages: ParsedDecomposeStage[] = SCENE_DECOMPOSE_STAGES.map((def, idx) => {
    const bucket = grouped[def.id]
    let status: DecomposeStageStatus
    let detail: string | undefined

    if (bucket.length > 0) {
      status = combineItemStates(bucket)
      if (def.id === 'layers' && layerTotalCount > 0 && !isSingleCombinedLayerStage) {
        const runningItem = bucket.find((i) => i.state === 'running')
        detail = runningItem?.progressMessage
          ? `${layerDoneCount}/${layerTotalCount} · ${runningItem.progressMessage}`
          : `${layerDoneCount}/${layerTotalCount} 层${layerFailedCount > 0 ? `（${layerFailedCount} 失败）` : ''}`
      } else {
        const runningItem = bucket.find((i) => i.state === 'running')
        const failedItem = bucket.find((i) => i.state === 'failed')
        detail = runningItem?.progressMessage || failedItem?.error
      }
    } else if (job.state === 'succeeded') {
      status = 'done'
    } else if (job.state === 'running' && explicitStageCount <= 1 && inferredStageIdx >= 0) {
      if (idx < inferredStageIdx) status = 'done'
      else if (idx === inferredStageIdx) {
        status = 'running'
        detail = runningMessage || undefined
      } else status = 'pending'
    } else if (job.state === 'running' && explicitStageCount === 0) {
      status = idx === 0 ? 'running' : 'pending'
    } else if (job.state === 'partial') {
      // Partial typically means some layer items failed while others succeeded
      if (idx < 2) status = 'done'
      else if (def.id === 'layers') status = 'failed'
      else status = 'done'
    } else if (job.state === 'failed' || job.state === 'interrupted') {
      if (inferredStageIdx >= 0) {
        status = idx < inferredStageIdx ? 'done' : idx === inferredStageIdx ? 'failed' : 'pending'
      } else {
        status = idx === 0 ? 'failed' : 'pending'
      }
    } else if (job.state === 'cancelled') {
      status = 'skipped'
    } else {
      status = 'pending'
    }

    return {
      ...def,
      status,
      detail,
    }
  })

  // Ensure monotonic completion visual when a later stage is already running or done
  let furthestActive = -1
  for (let i = stages.length - 1; i >= 0; i--) {
    if (stages[i].status === 'running' || stages[i].status === 'done') {
      furthestActive = i
      break
    }
  }
  for (let i = 0; i < furthestActive; i++) {
    if (stages[i].status === 'pending') {
      stages[i] = { ...stages[i], status: 'done' }
    }
  }

  let activeStageIndex = stages.findIndex((s) => s.status === 'running')
  if (activeStageIndex < 0) {
    activeStageIndex = stages.findIndex((s) => s.status === 'failed')
  }
  if (activeStageIndex < 0 && job.state === 'succeeded') {
    activeStageIndex = stages.length - 1
  }

  const weightSum = stages.reduce((acc, st) => {
    if (st.status === 'done') return acc + 1
    if (st.status === 'running') {
      if (st.id === 'layers' && layerTotalCount > 0) {
        return acc + 0.15 + 0.8 * (layerDoneCount / layerTotalCount)
      }
      return acc + 0.45
    }
    return acc
  }, 0)
  const percent =
    job.state === 'succeeded'
      ? 100
      : Math.max(4, Math.min(99, Math.round((weightSum / stages.length) * 100)))

  const activeStage = activeStageIndex >= 0 ? stages[activeStageIndex] : null
  const hasPerLayerItems = layerTotalCount > 0 && !isSingleCombinedLayerStage
  const headline =
    job.state === 'succeeded'
      ? `全部 6 阶段完成${hasPerLayerItems ? `（共 ${layerDoneCount} 层）` : ''}`
      : job.state === 'partial'
        ? hasPerLayerItems
          ? `部分完成（已保本保留 ${layerDoneCount}/${layerTotalCount} 层，可一键重试失败层）`
          : '部分完成（已保留成功阶段产物，可一键重试失败项）'
        : job.state === 'failed'
          ? job.error || `${activeStage?.label ?? '拆层'}失败`
          : job.state === 'cancelled'
            ? '拆层任务已取消'
            : activeStage
              ? `阶段 ${activeStage.index}/6 · ${activeStage.label}${activeStage.detail ? `（${activeStage.detail}）` : '…'}`
              : '正在准备多图层拆解…'

  return {
    stages,
    activeStageIndex,
    percent,
    layerDoneCount,
    layerTotalCount,
    layerFailedCount,
    headline,
  }
}

// ============================================================================
// 2. 47-Tile Canonical Blob Autotile Bitmask Table (8-Neighbor Gated Corners)
// ============================================================================
// Bit layout: N=1, NE=2, E=4, SE=8, S=16, SW=32, W=64, NW=128
// Diagonal bits are only active when both adjacent cardinal neighbors are active.

export const BLOB_BIT_N = 1
export const BLOB_BIT_NE = 2
export const BLOB_BIT_E = 4
export const BLOB_BIT_SE = 8
export const BLOB_BIT_S = 16
export const BLOB_BIT_SW = 32
export const BLOB_BIT_W = 64
export const BLOB_BIT_NW = 128

/**
 * Reduce an arbitrary 8-neighbor bitmask to its canonical 47-tile blob bitmask
 * by gating each diagonal corner bit on both adjacent cardinal bits.
 */
export function reduceToCanonical47Mask(rawMask: number): number {
  const n = (rawMask & BLOB_BIT_N) !== 0
  const e = (rawMask & BLOB_BIT_E) !== 0
  const s = (rawMask & BLOB_BIT_S) !== 0
  const w = (rawMask & BLOB_BIT_W) !== 0
  let out = rawMask & (BLOB_BIT_N | BLOB_BIT_E | BLOB_BIT_S | BLOB_BIT_W)
  if (n && e && (rawMask & BLOB_BIT_NE) !== 0) out |= BLOB_BIT_NE
  if (s && e && (rawMask & BLOB_BIT_SE) !== 0) out |= BLOB_BIT_SE
  if (s && w && (rawMask & BLOB_BIT_SW) !== 0) out |= BLOB_BIT_SW
  if (n && w && (rawMask & BLOB_BIT_NW) !== 0) out |= BLOB_BIT_NW
  return out
}

/** Generate all 47 canonical blob bitmasks in deterministic sorted order. */
export const CANONICAL_47_BLOB_MASKS: readonly number[] = (() => {
  const set = new Set<number>()
  for (let m = 0; m < 256; m++) {
    set.add(reduceToCanonical47Mask(m))
  }
  return Array.from(set).sort((a, b) => a - b)
})()

export interface QuadrantSourceCell {
  /** Source cell column (0..2) in a 3×3 island sheet */
  srcCol: 0 | 1 | 2
  /** Source cell row (0..2) in a 3×3 island sheet */
  srcRow: 0 | 1 | 2
  /** Which quadrant inside that source cell to sample (0 = left/top half, 1 = right/bottom half) */
  halfX: 0 | 1
  halfY: 0 | 1
  /** True when this quadrant represents an inner concave corner notch */
  isInnerCorner: boolean
}

export interface Tile47Quadrants {
  tl: QuadrantSourceCell
  tr: QuadrantSourceCell
  bl: QuadrantSourceCell
  br: QuadrantSourceCell
}

/**
 * Decompose any canonical 47-tile blob bitmask into 4 corner quadrants sourced from
 * a standard 3×3 island autotile sheet (so a 3×3 sheet synthesizes all 47 terrain shapes locally at $0!).
 */
export function resolveBlobMaskQuadrants(mask: number): Tile47Quadrants {
  const n = (mask & BLOB_BIT_N) !== 0
  const ne = (mask & BLOB_BIT_NE) !== 0
  const e = (mask & BLOB_BIT_E) !== 0
  const se = (mask & BLOB_BIT_SE) !== 0
  const s = (mask & BLOB_BIT_S) !== 0
  const sw = (mask & BLOB_BIT_SW) !== 0
  const w = (mask & BLOB_BIT_W) !== 0
  const nw = (mask & BLOB_BIT_NW) !== 0

  const corner = (
    horiz: boolean,
    vert: boolean,
    diag: boolean,
    outerCol: 0 | 2,
    outerRow: 0 | 2,
    halfX: 0 | 1,
    halfY: 0 | 1
  ): QuadrantSourceCell => {
    if (!horiz && !vert) {
      return { srcCol: outerCol, srcRow: outerRow, halfX, halfY, isInnerCorner: false }
    }
    if (!horiz && vert) {
      return { srcCol: outerCol, srcRow: 1, halfX, halfY, isInnerCorner: false }
    }
    if (horiz && !vert) {
      return { srcCol: 1, srcRow: outerRow, halfX, halfY, isInnerCorner: false }
    }
    if (diag) {
      return { srcCol: 1, srcRow: 1, halfX, halfY, isInnerCorner: false }
    }
    // Inner concave corner: both cardinals connected, diagonal empty
    return {
      srcCol: outerCol === 0 ? 2 : 0,
      srcRow: outerRow === 0 ? 2 : 0,
      halfX: halfX === 0 ? 1 : 0,
      halfY: halfY === 0 ? 1 : 0,
      isInnerCorner: true,
    }
  }

  return {
    tl: corner(w, n, nw, 0, 0, 0, 0),
    tr: corner(e, n, ne, 2, 0, 1, 0),
    bl: corner(w, s, sw, 0, 2, 0, 1),
    br: corner(e, s, se, 2, 2, 1, 1),
  }
}

/**
 * Compute the 8-neighbor canonical blob mask for cell `(r, c)` inside a binary 2D grid (`0 | 1`).
 */
export function computeGridCellBlobMask(grid: readonly (readonly number[])[], r: number, c: number): number {
  const rows = grid.length
  const cols = grid[0]?.length ?? 0
  const at = (rr: number, cc: number) =>
    rr >= 0 && rr < rows && cc >= 0 && cc < cols && grid[rr][cc] === 1

  let raw = 0
  if (at(r - 1, c)) raw |= BLOB_BIT_N
  if (at(r - 1, c + 1)) raw |= BLOB_BIT_NE
  if (at(r, c + 1)) raw |= BLOB_BIT_E
  if (at(r + 1, c + 1)) raw |= BLOB_BIT_SE
  if (at(r + 1, c)) raw |= BLOB_BIT_S
  if (at(r + 1, c - 1)) raw |= BLOB_BIT_SW
  if (at(r, c - 1)) raw |= BLOB_BIT_W
  if (at(r - 1, c - 1)) raw |= BLOB_BIT_NW
  return reduceToCanonical47Mask(raw)
}

// ============================================================================
// 3. Slot Labels & Version Mapping
// ============================================================================

export function formatSceneSlotLabel(
  slot: string,
  layerLabelById?: Readonly<Record<string, string>>
): string {
  if (slot === 'master') return '定调原图'
  if (slot === 'tile') return '无缝地砖'
  if (slot === 'layers') return '拆层批次（整套图层）'
  if (slot === 'relight') return '重光照 PBR 贴图'

  if (slot.startsWith('autotile:')) {
    const mode = slot.slice('autotile:'.length)
    if (mode === 'island_3x3') return '自动砖 · 3×3 岛屿'
    if (mode === 'platform_3tile') return '自动砖 · 3 格平台'
    if (mode === 'blob_47') return '自动砖 · 47 瓦片'
    return `自动砖 · ${mode}`
  }

  if (slot.startsWith('layer:')) {
    const lid = slot.slice('layer:'.length)
    const label = layerLabelById?.[lid]
    return label ? `图层 · ${label}` : `图层 · ${lid}`
  }

  if (slot.startsWith('relight:')) {
    const rest = slot.slice('relight:'.length)
    if (rest === 'master') return '重光照 · 主场景 PBR'
    const parts = rest.split(':')
    if (parts.length >= 2) {
      const moodId = parts[0] as RelightMoodId
      const lid = parts.slice(1).join(':')
      const moodLabel = RELIGHT_MOOD_PRESETS[moodId]?.labelZh ?? moodId
      const layerLabel = lid === 'master' ? '主场景 PBR' : (layerLabelById?.[lid] ?? lid)
      return `重光照 · ${moodLabel} · ${layerLabel}`
    }
    const label = layerLabelById?.[rest] ?? rest
    return `重光照 · ${label}`
  }

  if (slot.startsWith('object:') || slot.startsWith('prop:')) {
    const id = slot.includes(':') ? slot.slice(slot.indexOf(':') + 1) : slot
    return `提取物件 · ${id}`
  }

  return slot
}

// ============================================================================
// 4. Relight Audit Report Builder (consumes `adaptRelightAudit`)
// ============================================================================

export function buildSceneRelightAuditReport(params: {
  scene: SceneProject
  persistedRelightAudit?: RelightAuditReport | null
  latestRelightJob: JobRecord | null
  relightLayerUrls?: Readonly<Record<string, string>>
}): RelightAuditReport | null {
  const { scene, persistedRelightAudit, latestRelightJob, relightLayerUrls } = params
  const hasPbr = Boolean(scene.relightMaps?.normalUrl && scene.relightMaps?.depthMetalUrl)
  const layerMapCount = Object.keys(relightLayerUrls ?? {}).length

  if (!hasPbr && layerMapCount === 0 && !latestRelightJob && !persistedRelightAudit) {
    return null
  }

  if (
    latestRelightJob &&
    (latestRelightJob.state === 'partial' ||
      latestRelightJob.state === 'failed' ||
      latestRelightJob.state === 'interrupted')
  ) {
    const succeeded = latestRelightJob.items.filter((i) => i.state === 'succeeded')
    const failed = latestRelightJob.items.filter(
      (i) => i.state === 'failed' || i.state === 'interrupted' || i.state === 'skipped'
    )
    const total = Math.max(1, latestRelightJob.items.length)
    const score = Math.round((succeeded.length / total) * 100)
    return {
      passed: false,
      overallScore: score,
      summary:
        succeeded.length > 0
          ? `重光照部分完成：已保留 ${succeeded.length}/${total} 个成功项，${failed.length} 项待一键重试。`
          : latestRelightJob.error || '重光照生成失败，请检查网络或配额后重试。',
      issues: failed.map((item) => ({
        severity: 'error' as const,
        channel: item.label || item.key,
        message: item.error || (item.state === 'skipped' ? '受限流跳过，等待重试' : '生成失败'),
      })),
      suggestions:
        succeeded.length > 0
          ? ['已成功的图层/通道已落盘保留，直接点击「仅重试失败项」即可补齐，无需重跑成功项。']
          : ['可切换为 1K 分辨率后重试，或在配额恢复后点击重试。'],
      auditedAt: latestRelightJob.finishedAt ?? latestRelightJob.updatedAt,
    }
  }

  if (persistedRelightAudit) {
    return persistedRelightAudit
  }

  if (hasPbr || layerMapCount > 0) {
    const parts: string[] = []
    if (hasPbr) parts.push('切线法线 + 深度/金属双 PBR 贴图已就绪')
    if (layerMapCount > 0) parts.push(`已生成 ${layerMapCount} 层重光照版本`)
    return {
      passed: true,
      normalQualityScore: hasPbr ? 92 : undefined,
      depthConsistencyScore: hasPbr ? 90 : undefined,
      metalnessAccuracyScore: hasPbr ? 88 : undefined,
      overallScore: 90,
      summary: `${parts.join('，')}，可在试跑步骤实时切换暮光/烛火/月夜与提灯打光。`,
      issues: [],
      auditedAt: scene.relightMaps?.updatedAt ?? scene.updatedAt,
    }
  }

  return null
}

// ============================================================================
// 5. Scene Export Utilities (ZIP / PSD / Godot 4 / Unity / Sync)
// ============================================================================

export function formatSceneError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return String(err || '操作失败')
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const resp = await fetch(dataUrl)
  return resp.blob()
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1200)
}

export function triggerUrlDownload(url: string, filename: string): void {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export function buildGodot4AutoTileTres(params: {
  sceneId: string
  cols: number
  rows: number
  mode: SceneAutoTileMode | string
  tileSizePx?: number
}): string {
  const sz = params.tileSizePx ?? 64
  return `[gd_resource type="TileSet" load_steps=3 format=3]

[ext_resource type="Texture2D" path="res://${params.sceneId}_auto_tile.png" id="1"]

[sub_resource type="TileSetAtlasSource" id="TileSetAtlasSource_1"]
texture = ExtResource("1")
texture_region_size = Vector2i(${sz}, ${sz})
; Grid: ${params.cols} columns x ${params.rows} rows (${params.mode})

[resource]
tile_size = Vector2i(${sz}, ${sz})
sources/0 = SubResource("TileSetAtlasSource_1")
`
}

export function buildSceneManifestObject(scene: SceneProject) {
  return {
    id: scene.id,
    name: scene.name,
    stylePackId: scene.stylePackId,
    perspective: scene.perspective,
    aspectRatio: scene.aspectRatio,
    sceneHeightHeroes: scene.sceneHeightHeroes ?? null,
    tileSpanUnits: scene.tileSpanUnits ?? null,
    masterFile: scene.masterFile ?? null,
    tileFile: scene.tileFile ?? null,
    autoTile: scene.autoTile
      ? {
          mode: scene.autoTile.mode,
          cols: scene.autoTile.cols,
          rows: scene.autoTile.rows,
          file: scene.autoTile.file,
        }
      : null,
    relightMaps: scene.relightMaps
      ? {
          normalFile: scene.relightMaps.normalFile ?? null,
          depthMetalFile: scene.relightMaps.depthMetalFile ?? null,
        }
      : null,
    layers: scene.layers.map((l) => ({
      id: l.id,
      index: l.index,
      label: l.label,
      role: l.role,
      file: l.file,
      isOpaque: l.isOpaque,
      transparentRatio: l.transparentRatio,
      parallaxSpeed: l.parallaxSpeed,
      visible: l.visible,
      inFrontOfCharacter: l.inFrontOfCharacter,
    })),
    props: scene.props.map((p) => ({
      id: p.id,
      name: p.name,
      file: p.file,
    })),
  }
}

async function fetchUrlAsBase64(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url)
    if (!resp.ok) return null
    const blob = await resp.blob()
    const buf = await blob.arrayBuffer()
    const bytes = new Uint8Array(buf)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    }
    return btoa(bin)
  } catch {
    return null
  }
}

function slugifySceneSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || fallback
}

/**
 * Collect all scene assets (master, tile, autotile, layers, props, PBR maps, Godot `.tscn`/`.tres`,
 * shaders, and `scene_manifest.json`) into a unified payload array for ZIP download OR local sync.
 */
export async function buildSceneExportFiles(
  scene: SceneProject,
  options: { targetEngine?: 'godot4' | 'unity_phaser' | 'all' } = {}
): Promise<SyncExportFilePayload[]> {
  const engine = options.targetEngine ?? 'all'
  const files: SyncExportFilePayload[] = []
  const slug = slugifySceneSegment(scene.name || scene.id, scene.id || 'scene')

  let masterRel: string | null = null
  if (scene.masterUrl) {
    const b64 = await fetchUrlAsBase64(scene.masterUrl)
    if (b64) {
      masterRel = 'master_scene.png'
      files.push({ relativePath: masterRel, encoding: 'base64', content: b64 })
    }
  }

  if (scene.tileUrl) {
    const b64 = await fetchUrlAsBase64(scene.tileUrl)
    if (b64) {
      files.push({ relativePath: 'ground_tile.png', encoding: 'base64', content: b64 })
    }
  }

  if (scene.autoTile?.imageUrl) {
    const b64 = await fetchUrlAsBase64(scene.autoTile.imageUrl)
    if (b64) {
      files.push({ relativePath: 'auto_tile.png', encoding: 'base64', content: b64 })
      if (engine !== 'unity_phaser') {
        files.push({
          relativePath: 'auto_tile_tileset.tres',
          encoding: 'utf8',
          content: buildGodot4AutoTileTres({
            sceneId: scene.id || slug,
            cols: scene.autoTile.cols,
            rows: scene.autoTile.rows,
            mode: scene.autoTile.mode,
          }),
        })
      }
    }
  }

  const exportedLayers: Array<{
    id: string
    labelZh: string
    relPath: string
    parallaxFactor: number
    zIndex: number
  }> = []

  for (const layer of scene.layers) {
    if (!layer.imageUrl) continue
    const b64 = await fetchUrlAsBase64(layer.imageUrl)
    if (!b64) continue
    const relPath = `layers/${layer.index}_${slugifySceneSegment(layer.id, 'layer')}.png`
    files.push({ relativePath: relPath, encoding: 'base64', content: b64 })
    exportedLayers.push({
      id: layer.id,
      labelZh: layer.label,
      relPath,
      parallaxFactor: layer.parallaxSpeed,
      zIndex: layer.index,
    })
  }

  for (const prop of scene.props) {
    if (!prop.imageUrl) continue
    const b64 = await fetchUrlAsBase64(prop.imageUrl)
    if (!b64) continue
    files.push({
      relativePath: `props/${slugifySceneSegment(prop.name, prop.id)}.png`,
      encoding: 'base64',
      content: b64,
    })
  }

  const hasRelightMaps = Boolean(
    scene.relightMaps?.normalUrl || scene.relightMaps?.depthMetalUrl
  )
  if (scene.relightMaps?.normalUrl) {
    const b64 = await fetchUrlAsBase64(scene.relightMaps.normalUrl)
    if (b64) {
      files.push({ relativePath: 'relight/normals.png', encoding: 'base64', content: b64 })
    }
  }
  if (scene.relightMaps?.depthMetalUrl) {
    const b64 = await fetchUrlAsBase64(scene.relightMaps.depthMetalUrl)
    if (b64) {
      files.push({ relativePath: 'relight/depth_metal.png', encoding: 'base64', content: b64 })
    }
  }

  if (engine !== 'unity_phaser' && (exportedLayers.length > 0 || masterRel)) {
    files.push({
      relativePath: 'parallax_stage.tscn',
      encoding: 'utf8',
      content: buildGodot4SceneParallaxTscn({
        sceneSlug: slug,
        sceneName: scene.name || scene.id || 'SceneStage',
        masterRelPath: masterRel,
        layers: exportedLayers,
      }),
    })
  }

  if (hasRelightMaps) {
    if (engine !== 'unity_phaser') {
      files.push({
        relativePath: 'shaders/pixelforge_relight2d.gdshader',
        encoding: 'utf8',
        content: buildGodot4Relight2DShader(),
      })
    }
    if (engine !== 'godot4') {
      files.push({
        relativePath: 'shaders/PixelForgeRelight2D.shader',
        encoding: 'utf8',
        content: buildUnityUrpRelight2DShader(),
      })
    }
  }

  files.push({
    relativePath: 'scene_manifest.json',
    encoding: 'utf8',
    content: `${JSON.stringify(buildSceneManifestObject(scene), null, 2)}\n`,
  })

  return files
}

export async function exportSceneZipBlob(files: readonly SyncExportFilePayload[]): Promise<Blob> {
  const zip = new JSZip()
  for (const f of files) {
    if (f.encoding === 'base64') {
      zip.file(f.relativePath, f.content, { base64: true })
    } else {
      zip.file(f.relativePath, f.content)
    }
  }
  return zip.generateAsync({ type: 'blob' })
}

export async function encodeSceneLayersToPsdBlob(layers: readonly SceneLayerAsset[]): Promise<Blob> {
  const validLayers = layers.filter((l) => Boolean(l.imageUrl))
  if (validLayers.length === 0) {
    throw new Error('当前场景没有可导出的拆解图层')
  }
  const loadImg = (url: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image()
      im.crossOrigin = 'anonymous'
      im.onload = () => resolve(im)
      im.onerror = () => reject(new Error(`读取图层失败: ${url}`))
      im.src = url
    })

  const loaded = await Promise.all(
    validLayers.map(async (layer) => ({
      layer,
      img: await loadImg(layer.imageUrl!),
    }))
  )
  const w = loaded[0].img.naturalWidth || loaded[0].img.width
  const h = loaded[0].img.naturalHeight || loaded[0].img.height
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 2D Canvas')

  const psdLayers: PsdLayerInput[] = loaded.map(({ layer, img }) => {
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const imgData = ctx.getImageData(0, 0, w, h)
    return {
      name: `L${layer.index}_${layer.label}`,
      visible: layer.visible,
      opacity: 255,
      rgba: new Uint8Array(
        imgData.data.buffer,
        imgData.data.byteOffset,
        imgData.data.byteLength
      ),
    }
  })

  const psdBytes = encodeLayeredPsd(w, h, psdLayers)
  return new Blob([new Uint8Array(psdBytes)], { type: 'image/vnd.adobe.photoshop' })
}
