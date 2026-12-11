/**
 * Folder-based local character asset store (`projects/<id>/`).
 * Stores lightweight JSON manifests separately from PNG/MP4 media binaries,
 * creates automatic rollback snapshots in `history/` before overwriting generated assets,
 * and safely sync-exports game-ready sprites into user-chosen local engine directories.
 */

import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'
import {
  CORE_STUDIO_ACTION_FPS,
  createEmptyCalibrationMap,
  DIRECTIONS_8,
  normalizePinnedActions,
  type ActionType,
  type AssetChromaSource,
  type CharacterBible,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type CharacterVariantAsset,
  type CharacterVariantKind,
  type ChromaKeyColor,
  type Direction8,
  type FrameOffset,
  type PixelProcessConfig,
  type ProjectAssetIndex,
  type ProjectHistoryEntry,
  type ProjectHistoryKind,
  type ProjectManifest,
  type ProjectSnapshotContext,
  type QAFrameReport,
  type SavedProjectSummary,
  type StudioWorkspaceConfig,
  type StylePackWorkspaceProfile,
  type SyncExportConfig,
  type SyncExportFilePayload,
  type SyncExportResult,
  type UiHudThemeBinding,
  type GeminiVideoResolution,
  type WalkEngineMode,
} from '../../shared/types.js'

const DEFAULT_PROJECTS_DIR = path.join(process.cwd(), 'projects')
const STUDIO_CONFIG_FILENAME = '_studio_config.json'

/** Independent per-slot unstarred history caps (starred items never count toward caps and never evict!) */
const SLOT_HISTORY_LIMITS: Record<ProjectHistoryKind, number> = {
  master: 10,
  turnaround_batch: 6,
  anchor: 6,
  action_batch: 8,
  action_dir: 6,
}

/**
 * Pure Node ($0) border-pixel chroma detector for any saved PNG buffer.
 * Detects whether a raw anchor or action strip has native transparency or a green/magenta/cyan backdrop
 * so historical versions ALWAYS preserve their true chroma key even if the character later changes keys!
 */
export function detectPngChromaSource(
  pngBuf: Buffer,
  fallback: AssetChromaSource = '#FF00FF'
): AssetChromaSource {
  try {
    const png = PNG.sync.read(pngBuf)
    const { width: w, height: h, data } = png
    if (w < 2 || h < 2) return fallback
    const pts: Array<[number, number]> = [
      [0, 0],
      [w - 1, 0],
      [0, h - 1],
      [w - 1, h - 1],
      [Math.floor(w / 2), 0],
      [Math.floor(w / 2), h - 1],
      [0, Math.floor(h / 2)],
      [w - 1, Math.floor(h / 2)],
    ]
    let transparentPts = 0
    let opaquePts = 0
    let sR = 0
    let sG = 0
    let sB = 0
    for (const [x, y] of pts) {
      const o = (y * w + x) * 4
      const a = data[o + 3]
      if (a < 24) {
        transparentPts++
      } else {
        opaquePts++
        sR += data[o]
        sG += data[o + 1]
        sB += data[o + 2]
      }
    }
    if (transparentPts >= 5) return 'transparent'
    if (opaquePts === 0) return fallback
    const r = sR / opaquePts
    const g = sG / opaquePts
    const b = sB / opaquePts
    if (g >= 140 && g - Math.max(r, b) >= 45) return '#00FF00'
    if (r >= 140 && b >= 140 && Math.min(r, b) - g >= 45) return '#FF00FF'
    if (g >= 140 && b >= 140 && Math.min(g, b) - r >= 45) return '#00FFFF'
    return fallback
  } catch {
    return fallback
  }
}

/** Crop frame 0 out of a horizontal sprite strip PNG so version-picker thumbnails stay square and readable! */
function extractFirstFramePngBuffer(stripBuf: Buffer, cols: number): Buffer {
  if (cols <= 1) return stripBuf
  try {
    const src = PNG.sync.read(stripBuf)
    const fw = Math.floor(src.width / cols)
    const fh = src.height
    if (fw < 8 || fh < 8 || fw >= src.width) return stripBuf
    const out = new PNG({ width: fw, height: fh })
    for (let y = 0; y < fh; y++) {
      const srcStart = y * src.width * 4
      const dstStart = y * fw * 4
      src.data.copy(out.data, dstStart, srcStart, srcStart + fw * 4)
    }
    return PNG.sync.write(out)
  } catch {
    return stripBuf
  }
}

const FORBIDDEN_EXPORT_ROOTS = [
  '/',
  '/System',
  '/Library',
  '/Applications',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/dev',
  '/proc',
  '/sys',
  '/private/etc',
  '/var/db',
  '/var/log',
  '/var/root',
  '/private/var/db',
  '/private/var/root',
  '/boot',
  '/root',
]

export const DEFAULT_SYNC_EXPORT_CONFIG: SyncExportConfig = {
  targetDir: '',
  preset: 'godot4',
  createSubfolder: true,
}

const VALID_DIR_SET = new Set<string>(DIRECTIONS_8)

function sanitizeSubfolderSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return cleaned || 'pixel_hero'
}

export function sanitizeId(raw: string, fallbackPrefix = 'char'): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return cleaned || `${fallbackPrefix}_${Date.now().toString(36)}`
}

function sanitizeActionSegment(raw: string): string {
  return sanitizeId(raw, 'action')
}

function assertValidDirection(dir: string): Direction8 {
  if (!VALID_DIR_SET.has(dir)) {
    throw new Error(`非法方向标识：${dir}`)
  }
  return dir as Direction8
}

function assertInsideDir(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir)
  const resolvedTarget = path.resolve(targetPath)
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error('访问路径越界，已拒绝操作。')
  }
  return resolvedTarget
}

function decodeDataUrlOrBase64(input: string): Buffer {
  const commaIdx = input.indexOf(',')
  const b64 = commaIdx >= 0 ? input.slice(commaIdx + 1) : input
  return Buffer.from(b64, 'base64')
}

function atomicWriteFile(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, filePath)
}

function emptyAssetIndex(): ProjectAssetIndex {
  return {
    hasMaster: false,
    hasTurnaround: false,
    anchors: {},
    actions: {},
    overrides: {},
  }
}

export function validateSyncTargetDir(rawDir: string): string {
  const trimmed = rawDir.trim()
  if (!trimmed) {
    throw new Error('请先设置本地游戏工程导出目录（绝对路径）。')
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('同步导出目录必须是绝对路径（例如 /Users/你的用户名/my_game/assets/sprites）。')
  }
  const resolved = path.resolve(trimmed)
  for (const forbidden of FORBIDDEN_EXPORT_ROOTS) {
    if (
      resolved === forbidden ||
      (forbidden !== '/' && resolved.startsWith(forbidden + path.sep))
    ) {
      throw new Error(`安全拦截：不允许向系统目录（${forbidden}）写入导出文件。`)
    }
  }
  // Also prevent writing directly into Windows system drive roots if ever run on Windows
  if (/^[a-zA-Z]:\\(Windows|Program Files|Program Files \(x86\))(\\|$)/i.test(resolved)) {
    throw new Error('安全拦截：不允许向系统目录写入导出文件。')
  }
  return resolved
}

export interface ProjectMetadataPatch {
  name?: string
  tags?: string[]
  config?: CharacterConfig
  bible?: CharacterBible | null
  chromaHex?: ChromaKeyColor
  masterInteractionId?: string
  processConfig?: PixelProcessConfig
  pinnedActions?: ActionType[]
  actionFps?: Record<ActionType, number>
  actionOffsets?: Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
  calibrations?: CharacterCalibrationMap
  lastQaReport?: QAFrameReport | null
  previewDataUrl?: string
}

export function createProjectStore(
  projectsRootDir = DEFAULT_PROJECTS_DIR,
  options: { gameId?: string } = {}
) {
  const rootDir = path.resolve(projectsRootDir)
  const studioConfigPath = path.join(rootDir, STUDIO_CONFIG_FILENAME)
  const gameQueryPrefix = options.gameId ? `gameId=${encodeURIComponent(options.gameId)}&` : ''
  const gameQueryOnly = options.gameId ? `?gameId=${encodeURIComponent(options.gameId)}` : ''

  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getProjectDir = (id: string): { safeId: string; dir: string } => {
    const safeId = sanitizeId(id)
    const dir = assertInsideDir(rootDir, path.join(rootDir, safeId))
    return { safeId, dir }
  }

  const manifestPathFor = (dir: string) => path.join(dir, 'character.json')

  const hydrateManifestVariants = (manifest: ProjectManifest): ProjectManifest => {
    const ver = encodeURIComponent(manifest.updatedAt)
    const variants = (manifest.variants || []).map((v) => ({
      ...v,
      imageUrl: `/api/projects/${encodeURIComponent(manifest.id)}/asset/${v.file}?${gameQueryPrefix}v=${ver}`,
    }))
    const history = (manifest.history || []).map((h) => ({
      ...h,
      previewUrl: `/api/projects/${encodeURIComponent(manifest.id)}/asset/history/${encodeURIComponent(h.id)}/preview.png${gameQueryOnly}`,
    }))
    return { ...manifest, variants, history }
  }

  const readManifestFromDir = (dir: string): ProjectManifest | null => {
    const mPath = manifestPathFor(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<ProjectManifest>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeId(String(parsed.id || path.basename(dir)))
      const loaded: ProjectManifest = {
        version: 2,
        id,
        name: String(parsed.name || parsed.bible?.name || '未命名角色'),
        tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        config: parsed.config as CharacterConfig,
        bible: parsed.bible ?? null,
        chromaHex: (parsed.chromaHex as ChromaKeyColor) || '#FF00FF',
        masterInteractionId: parsed.masterInteractionId,
        processConfig: parsed.processConfig as PixelProcessConfig,
        pinnedActions: normalizePinnedActions(parsed.pinnedActions),
        actionFps: { ...CORE_STUDIO_ACTION_FPS, ...(parsed.actionFps || {}) },
        actionOffsets: parsed.actionOffsets || {},
        calibrations: parsed.calibrations
          ? {
              master: parsed.calibrations.master,
              anchors: parsed.calibrations.anchors || {},
              actions: parsed.calibrations.actions || {},
            }
          : createEmptyCalibrationMap(),
        assets: parsed.assets || emptyAssetIndex(),
        variants: Array.isArray(parsed.variants) ? parsed.variants : [],
        activeVersions: parsed.activeVersions,
        versionCounters: parsed.versionCounters,
        history: Array.isArray(parsed.history) ? parsed.history : [],
        lastQaReport: parsed.lastQaReport ?? null,
        lastSyncedAt: parsed.lastSyncedAt,
        lastSyncedDir: parsed.lastSyncedDir,
      }
      return hydrateManifestVariants(loaded)
    } catch (err) {
      console.error(`[projectStore] Failed to parse manifest at ${mPath}:`, err)
      return null
    }
  }

  const writeManifestToDir = (dir: string, manifest: ProjectManifest): ProjectManifest => {
    manifest.updatedAt = new Date().toISOString()
    const clean: ProjectManifest = {
      ...manifest,
      variants: (manifest.variants || []).map(({ imageUrl: _iu, ...rest }) => rest),
    }
    atomicWriteFile(manifestPathFor(dir), `${JSON.stringify(clean, null, 2)}\n`)
    return hydrateManifestVariants(clean)
  }

  const toSummary = (dir: string, m: ProjectManifest): SavedProjectSummary => {
    const actionCounts: Record<string, number> = {}
    for (const [act, dirMap] of Object.entries(m.assets.actions || {})) {
      const cnt = Object.keys(dirMap || {}).length
      if (cnt > 0) actionCounts[act] = cnt
    }
    const previewFile = path.join(dir, 'preview.png')
    const hasPreview = fs.existsSync(previewFile)
    const ver = encodeURIComponent(m.updatedAt)
    return {
      id: m.id,
      name: m.name,
      tags: m.tags,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      spriteSize: m.config?.spriteSize || 96,
      directionMode: m.config?.directionMode || 'mirror_5',
      stylePackId: m.config?.stylePackId ?? null,
      hasModularRecipe: Boolean(m.config?.modularRecipe?.baseBodyId),
      actionCounts,
      historyCount: m.history.length,
      previewUrl: hasPreview
        ? `/api/projects/${encodeURIComponent(m.id)}/asset/preview.png?${gameQueryPrefix}v=${ver}`
        : m.assets.hasMaster
          ? `/api/projects/${encodeURIComponent(m.id)}/asset/master.png?${gameQueryPrefix}v=${ver}`
          : undefined,
      masterUrl: m.assets.hasMaster
        ? `/api/projects/${encodeURIComponent(m.id)}/asset/master.png?${gameQueryPrefix}v=${ver}`
        : hasPreview
          ? `/api/projects/${encodeURIComponent(m.id)}/asset/preview.png?${gameQueryPrefix}v=${ver}`
          : undefined,
      lastSyncedAt: m.lastSyncedAt,
      lastSyncedDir: m.lastSyncedDir,
    }
  }

  const historySlotKey = (
    entry: Pick<ProjectHistoryEntry, 'kind' | 'actionType' | 'direction'>
  ): string => {
    if (entry.kind === 'master') return 'master'
    if (entry.kind === 'turnaround_batch') return 'turnaround_batch'
    if (entry.kind === 'anchor') return `anchor:${entry.direction || 'S'}`
    if (entry.kind === 'action_batch') return `action_batch:${entry.actionType || 'walk'}`
    return `action_dir:${entry.actionType || 'walk'}:${entry.direction || 'S'}`
  }

  const ensureActiveVersions = (manifest: ProjectManifest): NonNullable<ProjectManifest['activeVersions']> => {
    if (!manifest.activeVersions) manifest.activeVersions = {}
    if (!manifest.activeVersions.anchors) manifest.activeVersions.anchors = {}
    if (!manifest.activeVersions.actionBatches) manifest.activeVersions.actionBatches = {}
    if (!manifest.activeVersions.actionDirs) manifest.activeVersions.actionDirs = {}
    if (!manifest.versionCounters) manifest.versionCounters = {}
    return manifest.activeVersions
  }

  const getActiveVersionIdForSlot = (
    manifest: ProjectManifest,
    kind: ProjectHistoryKind,
    actionType?: ActionType,
    direction?: Direction8
  ): string | undefined => {
    const av = manifest.activeVersions
    if (!av) return undefined
    if (kind === 'master') return av.master
    if (kind === 'turnaround_batch') return av.turnaroundBatch
    if (kind === 'anchor' && direction) return av.anchors?.[direction]
    if (kind === 'action_batch' && actionType) return av.actionBatches?.[actionType]
    if (kind === 'action_dir' && actionType && direction) return av.actionDirs?.[actionType]?.[direction]
    return undefined
  }

  const setActiveVersionIdForSlot = (
    manifest: ProjectManifest,
    kind: ProjectHistoryKind,
    snapId: string | undefined,
    actionType?: ActionType,
    direction?: Direction8
  ): void => {
    const av = ensureActiveVersions(manifest)
    if (kind === 'master') {
      av.master = snapId
    } else if (kind === 'turnaround_batch') {
      av.turnaroundBatch = snapId
    } else if (kind === 'anchor' && direction) {
      if (snapId) av.anchors![direction] = snapId
      else delete av.anchors![direction]
    } else if (kind === 'action_batch' && actionType) {
      if (snapId) av.actionBatches![actionType] = snapId
      else delete av.actionBatches![actionType]
    } else if (kind === 'action_dir' && actionType && direction) {
      if (!av.actionDirs![actionType]) av.actionDirs![actionType] = {}
      if (snapId) av.actionDirs![actionType]![direction] = snapId
      else delete av.actionDirs![actionType]![direction]
    }
  }

  const isActiveHistoryEntry = (manifest: ProjectManifest, entry: ProjectHistoryEntry): boolean =>
    getActiveVersionIdForSlot(manifest, entry.kind, entry.actionType, entry.direction) === entry.id

  const nextSlotVersionNumber = (manifest: ProjectManifest, slotKey: string): number => {
    ensureActiveVersions(manifest)
    let maxSeen = manifest.versionCounters![slotKey] ?? 0
    for (const h of manifest.history) {
      if (historySlotKey(h) === slotKey && typeof h.versionNumber === 'number' && h.versionNumber > maxSeen) {
        maxSeen = h.versionNumber
      }
    }
    const next = maxSeen + 1
    manifest.versionCounters![slotKey] = next
    return next
  }

  const pruneHistoryBySlot = (dir: string, manifest: ProjectManifest): void => {
    const slotCounts = new Map<string, number>()
    const kept: ProjectHistoryEntry[] = []
    const evicted: ProjectHistoryEntry[] = []

    // Pre-reserve 1 slot count for any unstarred currently active entry so active versions are NEVER evicted
    // AND total unstarred entries in a slot strictly honor `SLOT_HISTORY_LIMITS`.
    for (const entry of manifest.history) {
      if (!entry.starred && isActiveHistoryEntry(manifest, entry)) {
        const key = historySlotKey(entry)
        slotCounts.set(key, (slotCounts.get(key) ?? 0) + 1)
      }
    }

    for (const entry of manifest.history) {
      if (entry.starred || isActiveHistoryEntry(manifest, entry)) {
        kept.push(entry)
        continue
      }
      const key = historySlotKey(entry)
      const cap = SLOT_HISTORY_LIMITS[entry.kind] ?? 6
      const seen = slotCounts.get(key) ?? 0
      if (seen < cap) {
        slotCounts.set(key, seen + 1)
        kept.push(entry)
      } else {
        evicted.push(entry)
      }
    }

    manifest.history = kept
    for (const old of evicted) {
      try {
        const oldDir = assertInsideDir(dir, path.join(dir, 'history', sanitizeId(old.id, 'snap')))
        if (fs.existsSync(oldDir)) fs.rmSync(oldDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup failure
      }
    }
  }

  const createHistorySnapshot = (
    dir: string,
    manifest: ProjectManifest,
    params: {
      kind: ProjectHistoryKind
      label: string
      sourcePngPath: string
      sourceVideoPath?: string
      sourceBakedPngPath?: string
      bakedProcessHash?: string
      bakedFrameSize?: number
      sourceOverrideFiles?: Record<number, string>
      direction?: Direction8
      actionType?: ActionType
      cols?: number
      rows?: number
      frameCount?: number
      chromaHex?: AssetChromaSource
      walkEngine?: WalkEngineMode
      videoResolution?: GeminiVideoResolution
      context?: ProjectSnapshotContext
    }
  ): ProjectHistoryEntry | null => {
    if (!fs.existsSync(params.sourcePngPath)) return null
    const snapId = `${Date.now()}_${params.kind}_${Math.random().toString(36).slice(2, 6)}`
    const snapDir = assertInsideDir(dir, path.join(dir, 'history', snapId))
    fs.mkdirSync(snapDir, { recursive: true })

    const payloadPng = path.join(snapDir, 'payload.png')
    const previewPng = path.join(snapDir, 'preview.png')
    const rawBuf = fs.readFileSync(params.sourcePngPath)
    fs.writeFileSync(payloadPng, rawBuf)

    const detectedChroma =
      params.chromaHex ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')

    let bakedFile: string | undefined
    if (params.sourceBakedPngPath && fs.existsSync(params.sourceBakedPngPath)) {
      const bakedBuf = fs.readFileSync(params.sourceBakedPngPath)
      fs.writeFileSync(path.join(snapDir, 'baked.png'), bakedBuf)
      bakedFile = `history/${snapId}/baked.png`
      const thumbBuf =
        params.kind === 'action_dir' && (params.cols ?? 1) > 1
          ? extractFirstFramePngBuffer(bakedBuf, params.cols ?? 1)
          : bakedBuf
      fs.writeFileSync(previewPng, thumbBuf)
    } else {
      const thumbBuf =
        params.kind === 'action_dir' && (params.cols ?? 1) > 1
          ? extractFirstFramePngBuffer(rawBuf, params.cols ?? 1)
          : rawBuf
      fs.writeFileSync(previewPng, thumbBuf)
    }

    let hasVideo = false
    if (params.sourceVideoPath && fs.existsSync(params.sourceVideoPath)) {
      fs.copyFileSync(params.sourceVideoPath, path.join(snapDir, 'payload.mp4'))
      hasVideo = true
    }

    let hasOverrides = false
    if (params.sourceOverrideFiles) {
      const ovEntries = Object.entries(params.sourceOverrideFiles)
      if (ovEntries.length > 0) {
        const ovDir = path.join(snapDir, 'overrides')
        for (const [idxStr, rel] of ovEntries) {
          const absOv = assertInsideDir(dir, path.join(dir, rel))
          if (!fs.existsSync(absOv)) continue
          fs.mkdirSync(ovDir, { recursive: true })
          fs.copyFileSync(absOv, path.join(ovDir, `f${idxStr}.png`))
          hasOverrides = true
        }
      }
    }

    const context: ProjectSnapshotContext | undefined = params.context
      ? { ...params.context, ...(hasOverrides ? { hasOverrides: true } : {}) }
      : hasOverrides
        ? { hasOverrides: true }
        : undefined

    const slotKey = historySlotKey({
      kind: params.kind,
      actionType: params.actionType,
      direction: params.direction,
    })
    const versionNumber = nextSlotVersionNumber(manifest, slotKey)

    const entry: ProjectHistoryEntry = {
      id: snapId,
      kind: params.kind,
      versionNumber,
      label: params.label,
      createdAt: new Date().toISOString(),
      direction: params.direction,
      actionType: params.actionType,
      cols: params.cols,
      rows: params.rows,
      frameCount: params.frameCount,
      hasVideo,
      chromaHex: detectedChroma,
      walkEngine: params.walkEngine,
      videoResolution: params.videoResolution,
      bakedFile,
      bakedProcessHash: bakedFile ? params.bakedProcessHash : undefined,
      bakedFrameSize: bakedFile ? params.bakedFrameSize : undefined,
      previewUrl: `/api/projects/${encodeURIComponent(manifest.id)}/asset/history/${encodeURIComponent(snapId)}/preview.png`,
      context,
    }

    atomicWriteFile(path.join(snapDir, 'snapshot.json'), `${JSON.stringify(entry, null, 2)}\n`)
    manifest.history = [entry, ...manifest.history]
    pruneHistoryBySlot(dir, manifest)

    return entry
  }

  /** Capture ALL current 8-dir anchors + turnaround sheet + calibrations + baked cache as one atomic batch snapshot */
  const archiveTurnaroundBatchInManifest = (
    dir: string,
    manifest: ProjectManifest,
    label?: string
  ): ProjectHistoryEntry | null => {
    const presentDirs = DIRECTIONS_8.filter((d) => {
      const rel = manifest.assets.anchors?.[d]
      return Boolean(rel && fs.existsSync(assertInsideDir(dir, path.join(dir, rel))))
    })
    if (presentDirs.length === 0) return null

    const snapId = `${Date.now()}_turnaround_batch_${Math.random().toString(36).slice(2, 6)}`
    const snapDir = assertInsideDir(dir, path.join(dir, 'history', snapId))
    const anchorsOutDir = path.join(snapDir, 'anchors')
    const bakedOutDir = path.join(snapDir, 'baked')
    fs.mkdirSync(anchorsOutDir, { recursive: true })

    const anchorChroma: Partial<Record<Direction8, AssetChromaSource>> = {}
    const anchorCalibrations: Partial<Record<Direction8, NonNullable<CharacterCalibrationMap['anchors']>[Direction8]>> = {}
    const anchorBakedMeta: Partial<Record<Direction8, { processHash: string; frameSize: number }>> = {}
    let previewWritten = false

    for (const d of presentDirs) {
      const rel = manifest.assets.anchors[d]!
      const abs = assertInsideDir(dir, path.join(dir, rel))
      const rawBuf = fs.readFileSync(abs)
      fs.writeFileSync(path.join(anchorsOutDir, `${d}.png`), rawBuf)
      anchorChroma[d] =
        manifest.assets.anchorChroma?.[d] ??
        detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
      if (manifest.calibrations?.anchors?.[d]) {
        anchorCalibrations[d] = manifest.calibrations.anchors[d]
      }
      const bakedRef = manifest.assets.bakedAnchors?.[d]
      if (bakedRef?.file) {
        const bakedAbs = assertInsideDir(dir, path.join(dir, bakedRef.file))
        if (fs.existsSync(bakedAbs)) {
          fs.mkdirSync(bakedOutDir, { recursive: true })
          fs.copyFileSync(bakedAbs, path.join(bakedOutDir, `${d}.png`))
          anchorBakedMeta[d] = {
            processHash: bakedRef.processHash,
            frameSize: bakedRef.frameSize,
          }
          if (!previewWritten && (d === 'E' || d === 'S')) {
            fs.copyFileSync(bakedAbs, path.join(snapDir, 'preview.png'))
            previewWritten = true
          }
        }
      }
    }

    const turnaroundAbs = path.join(dir, 'turnaround.png')
    if (fs.existsSync(turnaroundAbs)) {
      fs.copyFileSync(turnaroundAbs, path.join(snapDir, 'turnaround.png'))
    }
    if (!previewWritten) {
      const fallbackDir = presentDirs.includes('E') ? 'E' : presentDirs[0]
      fs.copyFileSync(path.join(anchorsOutDir, `${fallbackDir}.png`), path.join(snapDir, 'preview.png'))
    }

    const entry: ProjectHistoryEntry = {
      id: snapId,
      kind: 'turnaround_batch',
      versionNumber: nextSlotVersionNumber(manifest, 'turnaround_batch'),
      label: label?.trim() || `8 方位转向批次 (${presentDirs.length}向)`,
      createdAt: new Date().toISOString(),
      directions: presentDirs,
      previewUrl: `/api/projects/${encodeURIComponent(manifest.id)}/asset/history/${encodeURIComponent(snapId)}/preview.png`,
      context: {
        anchorChroma,
        anchorCalibrations:
          Object.keys(anchorCalibrations).length > 0 ? anchorCalibrations : undefined,
        anchorBakedMeta:
          Object.keys(anchorBakedMeta).length > 0 ? anchorBakedMeta : undefined,
        backBiblePatch: manifest.bible
          ? {
              backDesign: manifest.bible.backDesign,
              outfitDetails: manifest.bible.outfitDetails,
            }
          : undefined,
        configPatch: {
          directionMode: manifest.config.directionMode,
          perspective: manifest.config.perspective,
          sourceRenderMode: manifest.config.sourceRenderMode,
        },
        sourceMasterInteractionId: manifest.masterInteractionId,
      },
    }

    atomicWriteFile(path.join(snapDir, 'snapshot.json'), `${JSON.stringify(entry, null, 2)}\n`)
    manifest.history = [entry, ...manifest.history]
    pruneHistoryBySlot(dir, manifest)
    return entry
  }

  /** Capture ALL current directions of an action (raw strips + MP4s + baked strips + overrides + full workflow context!) as ONE Take */
  const archiveActionBatchInManifest = (
    dir: string,
    manifest: ProjectManifest,
    actionType: ActionType,
    label?: string
  ): ProjectHistoryEntry | null => {
    const dirMap = manifest.assets.actions?.[actionType]
    if (!dirMap) return null
    const presentDirs = DIRECTIONS_8.filter((d) => {
      const ref = dirMap[d]
      return Boolean(ref?.file && fs.existsSync(assertInsideDir(dir, path.join(dir, ref.file))))
    })
    if (presentDirs.length === 0) return null

    const snapId = `${Date.now()}_action_batch_${Math.random().toString(36).slice(2, 6)}`
    const snapDir = assertInsideDir(dir, path.join(dir, 'history', snapId))
    const dirsOut = path.join(snapDir, 'dirs')
    const bakedOut = path.join(snapDir, 'baked')
    fs.mkdirSync(dirsOut, { recursive: true })

    const dirMeta: NonNullable<ProjectSnapshotContext['dirMeta']> = {}
    const actionCalibrations: Partial<Record<Direction8, NonNullable<CharacterCalibrationMap['anchors']>[Direction8]>> = {}
    const actionOffsets: Partial<Record<Direction8, FrameOffset[]>> = {}
    let hasAnyVideo = false
    let hasAnyOverrides = false
    let inferredEngine: WalkEngineMode | undefined
    let inferredRes: GeminiVideoResolution | undefined
    let inferredCols = 8
    let inferredRows = 1
    let inferredFrames = 8
    let previewWritten = false

    for (const d of presentDirs) {
      const ref = dirMap[d]!
      const stripAbs = assertInsideDir(dir, path.join(dir, ref.file))
      const rawBuf = fs.readFileSync(stripAbs)
      fs.writeFileSync(path.join(dirsOut, `${d}_strip.png`), rawBuf)

      const chroma = ref.chromaHex ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
      let dirHasVideo = false
      if (ref.videoFile) {
        const vidAbs = assertInsideDir(dir, path.join(dir, ref.videoFile))
        if (fs.existsSync(vidAbs)) {
          fs.copyFileSync(vidAbs, path.join(dirsOut, `${d}_raw.mp4`))
          dirHasVideo = true
          hasAnyVideo = true
        }
      }

      const dirEngine: WalkEngineMode | undefined =
        ref.walkEngine ??
        (dirHasVideo
          ? 'video_omni'
          : chroma === 'transparent'
            ? 'nb3_mocap_strip'
            : manifest.config.walkEngine)
      if (!inferredEngine && dirEngine) inferredEngine = dirEngine
      if (!inferredRes && ref.videoResolution) inferredRes = ref.videoResolution
      inferredCols = ref.cols
      inferredRows = ref.rows
      inferredFrames = ref.frameCount

      let bakedHash: string | undefined
      let bakedSize: number | undefined
      if (ref.bakedFile) {
        const bakedAbs = assertInsideDir(dir, path.join(dir, ref.bakedFile))
        if (fs.existsSync(bakedAbs)) {
          fs.mkdirSync(bakedOut, { recursive: true })
          const bakedBuf = fs.readFileSync(bakedAbs)
          fs.writeFileSync(path.join(bakedOut, `${d}_baked.png`), bakedBuf)
          bakedHash = ref.bakedProcessHash
          bakedSize = ref.bakedFrameSize
          if (!previewWritten && (d === 'E' || d === 'S')) {
            fs.writeFileSync(
              path.join(snapDir, 'preview.png'),
              extractFirstFramePngBuffer(bakedBuf, ref.cols)
            )
            previewWritten = true
          }
        }
      }

      const ovMap = manifest.assets.overrides?.[actionType]?.[d]
      if (ovMap) {
        for (const [idxStr, rel] of Object.entries(ovMap)) {
          const ovAbs = assertInsideDir(dir, path.join(dir, rel))
          if (!fs.existsSync(ovAbs)) continue
          const ovDir = path.join(snapDir, 'overrides', d)
          fs.mkdirSync(ovDir, { recursive: true })
          fs.copyFileSync(ovAbs, path.join(ovDir, `f${idxStr}.png`))
          hasAnyOverrides = true
        }
      }

      if (manifest.calibrations?.actions?.[actionType]?.[d]) {
        actionCalibrations[d] = manifest.calibrations.actions[actionType]![d]
      }
      if (manifest.actionOffsets?.[actionType]?.[d]?.length) {
        actionOffsets[d] = manifest.actionOffsets[actionType]![d]
      }

      dirMeta[d] = {
        cols: ref.cols,
        rows: ref.rows,
        frameCount: ref.frameCount,
        hasVideo: dirHasVideo,
        startNorm: ref.startNorm,
        periodNorm: ref.periodNorm,
        chromaHex: chroma,
        walkEngine: dirEngine,
        videoResolution: ref.videoResolution,
        bakedProcessHash: bakedHash,
        bakedFrameSize: bakedSize,
      }
    }

    if (!previewWritten) {
      const pick = presentDirs.includes('E')
        ? 'E'
        : presentDirs.includes('S')
          ? 'S'
          : presentDirs[0]
      const pickBuf = fs.readFileSync(path.join(dirsOut, `${pick}_strip.png`))
      fs.writeFileSync(
        path.join(snapDir, 'preview.png'),
        extractFirstFramePngBuffer(pickBuf, dirMeta[pick]?.cols ?? 8)
      )
    }

    const engineLabel =
      inferredEngine === 'nb3_mocap_strip'
        ? 'NB3 动捕条'
        : inferredEngine === 'keyframe_image'
          ? 'AI 静图'
          : 'AI 视频 (Omni)'

    const entry: ProjectHistoryEntry = {
      id: snapId,
      kind: 'action_batch',
      versionNumber: nextSlotVersionNumber(manifest, `action_batch:${actionType}`),
      actionType,
      directions: presentDirs,
      cols: inferredCols,
      rows: inferredRows,
      frameCount: inferredFrames,
      hasVideo: hasAnyVideo,
      walkEngine: inferredEngine,
      videoResolution: inferredRes ?? manifest.config.videoResolution,
      chromaHex: dirMeta[presentDirs[0]]?.chromaHex,
      label: label?.trim() || `${engineLabel} · ${presentDirs.length}向`,
      createdAt: new Date().toISOString(),
      previewUrl: `/api/projects/${encodeURIComponent(manifest.id)}/asset/history/${encodeURIComponent(snapId)}/preview.png`,
      context: {
        actionFps: manifest.actionFps?.[actionType],
        actionCanvasScale: manifest.config.actionCanvasScales?.[actionType],
        choreography: manifest.config.actionChoreographies?.[actionType],
        actionCalibrations:
          Object.keys(actionCalibrations).length > 0 ? actionCalibrations : undefined,
        actionOffsets: Object.keys(actionOffsets).length > 0 ? actionOffsets : undefined,
        dirMeta,
        matchAnchorColorDirs: manifest.processConfig?.matchAnchorColorDirs
          ? { ...manifest.processConfig.matchAnchorColorDirs }
          : undefined,
        hasOverrides: hasAnyOverrides || undefined,
        sourceMasterInteractionId: manifest.masterInteractionId,
      },
    }

    atomicWriteFile(path.join(snapDir, 'snapshot.json'), `${JSON.stringify(entry, null, 2)}\n`)
    manifest.history = [entry, ...manifest.history]
    pruneHistoryBySlot(dir, manifest)
    return entry
  }

  /**
   * Mirror latest live metadata/baked cache/manual overrides INTO an already-existing active version's folder
   * WITHOUT creating a new version (`count + 0`). Called before pointer-switching away or after cache/filter updates.
   */
  const syncActiveVersionSnapshotInPlace = (
    dir: string,
    manifest: ProjectManifest,
    snapId: string,
    opts?: { metadataOnly?: boolean }
  ): void => {
    const entry = manifest.history.find((h) => h.id === snapId)
    if (!entry) return
    const snapDir = assertInsideDir(dir, path.join(dir, 'history', sanitizeId(entry.id, 'snap')))
    if (!fs.existsSync(snapDir)) return
    const metadataOnly = Boolean(opts?.metadataOnly)

    if (entry.kind === 'master') {
      entry.context = {
        ...(entry.context || {}),
        masterInteractionId: manifest.masterInteractionId,
        bible: manifest.bible,
        chromaHex: manifest.chromaHex,
        masterCalibration: manifest.calibrations?.master,
        configPatch: {
          prompt: manifest.config.prompt,
          style: manifest.config.style,
          perspective: manifest.config.perspective,
          sourceRenderMode: manifest.config.sourceRenderMode,
        },
      }
      if (!metadataOnly && manifest.assets.bakedMaster?.file) {
        const bakedAbs = assertInsideDir(dir, path.join(dir, manifest.assets.bakedMaster.file))
        if (fs.existsSync(bakedAbs)) {
          const buf = fs.readFileSync(bakedAbs)
          fs.writeFileSync(path.join(snapDir, 'baked.png'), buf)
          fs.writeFileSync(path.join(snapDir, 'preview.png'), buf)
          entry.bakedFile = `history/${entry.id}/baked.png`
          entry.bakedProcessHash = manifest.assets.bakedMaster.processHash
          entry.bakedFrameSize = manifest.assets.bakedMaster.frameSize
        }
      }
    } else if (entry.kind === 'anchor' && entry.direction) {
      const d = entry.direction
      entry.context = {
        ...(entry.context || {}),
        anchorCalibration: manifest.calibrations?.anchors?.[d],
        backBiblePatch:
          d === 'N' && manifest.bible
            ? {
                backDesign: manifest.bible.backDesign,
                outfitDetails: manifest.bible.outfitDetails,
              }
            : entry.context?.backBiblePatch,
      }
      const bakedRef = manifest.assets.bakedAnchors?.[d]
      if (!metadataOnly && bakedRef?.file) {
        const bakedAbs = assertInsideDir(dir, path.join(dir, bakedRef.file))
        if (fs.existsSync(bakedAbs)) {
          const buf = fs.readFileSync(bakedAbs)
          fs.writeFileSync(path.join(snapDir, 'baked.png'), buf)
          fs.writeFileSync(path.join(snapDir, 'preview.png'), buf)
          entry.bakedFile = `history/${entry.id}/baked.png`
          entry.bakedProcessHash = bakedRef.processHash
          entry.bakedFrameSize = bakedRef.frameSize
        }
      }
    } else if (entry.kind === 'turnaround_batch') {
      const dirs = entry.directions?.length ? entry.directions : [...DIRECTIONS_8]
      const anchorCalibrations: Partial<Record<Direction8, NonNullable<CharacterCalibrationMap['anchors']>[Direction8]>> = {}
      const anchorBakedMeta: Partial<Record<Direction8, { processHash: string; frameSize: number }>> = {
        ...(entry.context?.anchorBakedMeta || {}),
      }
      const bakedOutDir = path.join(snapDir, 'baked')
      for (const d of dirs) {
        if (manifest.calibrations?.anchors?.[d]) {
          anchorCalibrations[d] = manifest.calibrations.anchors[d]
        }
        const bakedRef = manifest.assets.bakedAnchors?.[d]
        if (!metadataOnly && bakedRef?.file) {
          const bakedAbs = assertInsideDir(dir, path.join(dir, bakedRef.file))
          if (fs.existsSync(bakedAbs)) {
            fs.mkdirSync(bakedOutDir, { recursive: true })
            const buf = fs.readFileSync(bakedAbs)
            fs.writeFileSync(path.join(bakedOutDir, `${d}.png`), buf)
            anchorBakedMeta[d] = {
              processHash: bakedRef.processHash,
              frameSize: bakedRef.frameSize,
            }
            if (d === 'E' || d === 'S') {
              fs.writeFileSync(path.join(snapDir, 'preview.png'), buf)
            }
          }
        }
      }
      entry.context = {
        ...(entry.context || {}),
        anchorCalibrations: Object.keys(anchorCalibrations).length > 0 ? anchorCalibrations : undefined,
        anchorBakedMeta: Object.keys(anchorBakedMeta).length > 0 ? anchorBakedMeta : undefined,
        backBiblePatch: manifest.bible
          ? {
              backDesign: manifest.bible.backDesign,
              outfitDetails: manifest.bible.outfitDetails,
            }
          : entry.context?.backBiblePatch,
        configPatch: {
          directionMode: manifest.config.directionMode,
          perspective: manifest.config.perspective,
          sourceRenderMode: manifest.config.sourceRenderMode,
        },
      }
    } else if (entry.kind === 'action_dir' && entry.actionType && entry.direction) {
      const act = entry.actionType
      const d = entry.direction
      const ref = manifest.assets.actions?.[act]?.[d]
      let hasOverrides = Boolean(entry.context?.hasOverrides)
      if (!metadataOnly) {
        if (ref?.bakedFile) {
          const bakedAbs = assertInsideDir(dir, path.join(dir, ref.bakedFile))
          if (fs.existsSync(bakedAbs)) {
            const buf = fs.readFileSync(bakedAbs)
            fs.writeFileSync(path.join(snapDir, 'baked.png'), buf)
            fs.writeFileSync(
              path.join(snapDir, 'preview.png'),
              (ref.cols ?? 1) > 1 ? extractFirstFramePngBuffer(buf, ref.cols) : buf
            )
            entry.bakedFile = `history/${entry.id}/baked.png`
            entry.bakedProcessHash = ref.bakedProcessHash
            entry.bakedFrameSize = ref.bakedFrameSize
          }
        }
        const ovDir = path.join(snapDir, 'overrides')
        if (fs.existsSync(ovDir)) fs.rmSync(ovDir, { recursive: true, force: true })
        hasOverrides = false
        const ovMap = manifest.assets.overrides?.[act]?.[d]
        if (ovMap) {
          for (const [idxStr, rel] of Object.entries(ovMap)) {
            const ovAbs = assertInsideDir(dir, path.join(dir, rel))
            if (!fs.existsSync(ovAbs)) continue
            fs.mkdirSync(ovDir, { recursive: true })
            fs.copyFileSync(ovAbs, path.join(ovDir, `f${idxStr}.png`))
            hasOverrides = true
          }
        }
      }
      entry.context = {
        ...(entry.context || {}),
        actionFps: manifest.actionFps?.[act],
        actionCanvasScale: manifest.config.actionCanvasScales?.[act],
        choreography: manifest.config.actionChoreographies?.[act],
        startNorm: ref?.startNorm ?? entry.context?.startNorm,
        periodNorm: ref?.periodNorm ?? entry.context?.periodNorm,
        actionCalibration: manifest.calibrations?.actions?.[act]?.[d],
        dirOffsets: manifest.actionOffsets?.[act]?.[d],
        matchAnchorColorDirs: manifest.processConfig?.matchAnchorColorDirs
          ? { [d]: Boolean(manifest.processConfig.matchAnchorColorDirs[d]) }
          : undefined,
        hasOverrides: hasOverrides || undefined,
      }
    } else if (entry.kind === 'action_batch' && entry.actionType) {
      const act = entry.actionType
      const dirs = entry.directions?.length ? entry.directions : [...DIRECTIONS_8]
      const dirMeta: NonNullable<ProjectSnapshotContext['dirMeta']> = {
        ...(entry.context?.dirMeta || {}),
      }
      const actionCalibrations: Partial<Record<Direction8, NonNullable<CharacterCalibrationMap['anchors']>[Direction8]>> = {}
      const actionOffsets: Partial<Record<Direction8, FrameOffset[]>> = {}
      let hasAnyOverrides = Boolean(entry.context?.hasOverrides)
      if (!metadataOnly) hasAnyOverrides = false
      const bakedOut = path.join(snapDir, 'baked')

      for (const d of dirs) {
        const ref = manifest.assets.actions?.[act]?.[d]
        if (manifest.calibrations?.actions?.[act]?.[d]) {
          actionCalibrations[d] = manifest.calibrations.actions[act]![d]
        }
        if (manifest.actionOffsets?.[act]?.[d]?.length) {
          actionOffsets[d] = manifest.actionOffsets[act]![d]
        }
        if (!metadataOnly && ref) {
          if (ref.bakedFile) {
            const bakedAbs = assertInsideDir(dir, path.join(dir, ref.bakedFile))
            if (fs.existsSync(bakedAbs)) {
              fs.mkdirSync(bakedOut, { recursive: true })
              const buf = fs.readFileSync(bakedAbs)
              fs.writeFileSync(path.join(bakedOut, `${d}_baked.png`), buf)
              if (dirMeta[d]) {
                dirMeta[d] = {
                  ...dirMeta[d]!,
                  bakedProcessHash: ref.bakedProcessHash,
                  bakedFrameSize: ref.bakedFrameSize,
                  startNorm: ref.startNorm ?? dirMeta[d]!.startNorm,
                  periodNorm: ref.periodNorm ?? dirMeta[d]!.periodNorm,
                }
              }
              if (d === 'E' || d === 'S') {
                fs.writeFileSync(
                  path.join(snapDir, 'preview.png'),
                  extractFirstFramePngBuffer(buf, ref.cols)
                )
              }
            }
          }
          const ovDir = path.join(snapDir, 'overrides', d)
          if (fs.existsSync(ovDir)) fs.rmSync(ovDir, { recursive: true, force: true })
          const ovMap = manifest.assets.overrides?.[act]?.[d]
          if (ovMap) {
            for (const [idxStr, rel] of Object.entries(ovMap)) {
              const ovAbs = assertInsideDir(dir, path.join(dir, rel))
              if (!fs.existsSync(ovAbs)) continue
              fs.mkdirSync(ovDir, { recursive: true })
              fs.copyFileSync(ovAbs, path.join(ovDir, `f${idxStr}.png`))
              hasAnyOverrides = true
            }
          }
        }
      }

      entry.context = {
        ...(entry.context || {}),
        actionFps: manifest.actionFps?.[act],
        actionCanvasScale: manifest.config.actionCanvasScales?.[act],
        choreography: manifest.config.actionChoreographies?.[act],
        actionCalibrations:
          Object.keys(actionCalibrations).length > 0 ? actionCalibrations : undefined,
        actionOffsets: Object.keys(actionOffsets).length > 0 ? actionOffsets : undefined,
        dirMeta,
        matchAnchorColorDirs: manifest.processConfig?.matchAnchorColorDirs
          ? { ...manifest.processConfig.matchAnchorColorDirs }
          : undefined,
        hasOverrides: hasAnyOverrides || undefined,
      }
    }

    if (!metadataOnly) {
      try {
        atomicWriteFile(path.join(snapDir, 'snapshot.json'), `${JSON.stringify(entry, null, 2)}\n`)
      } catch {
        // non-fatal
      }
    }
  }

  /** Lightweight JSON-only sync of live metadata into all currently active version entries */
  const syncActiveMetadataPointersInMemory = (dir: string, manifest: ProjectManifest): void => {
    const av = manifest.activeVersions
    if (!av) return
    if (av.master) syncActiveVersionSnapshotInPlace(dir, manifest, av.master, { metadataOnly: true })
    if (av.turnaroundBatch) {
      syncActiveVersionSnapshotInPlace(dir, manifest, av.turnaroundBatch, { metadataOnly: true })
    }
    for (const snapId of Object.values(av.anchors || {})) {
      if (snapId) syncActiveVersionSnapshotInPlace(dir, manifest, snapId, { metadataOnly: true })
    }
    for (const snapId of Object.values(av.actionBatches || {})) {
      if (snapId) syncActiveVersionSnapshotInPlace(dir, manifest, snapId, { metadataOnly: true })
    }
    for (const dirMap of Object.values(av.actionDirs || {})) {
      for (const snapId of Object.values(dirMap || {})) {
        if (snapId) syncActiveVersionSnapshotInPlace(dir, manifest, snapId, { metadataOnly: true })
      }
    }
  }

  const buffersEqualAtPaths = (pathA: string, pathB: string): boolean => {
    try {
      if (!fs.existsSync(pathA) || !fs.existsSync(pathB)) return false
      const statA = fs.statSync(pathA)
      const statB = fs.statSync(pathB)
      if (statA.size !== statB.size) return false
      return Buffer.compare(fs.readFileSync(pathA), fs.readFileSync(pathB)) === 0
    } catch {
      return false
    }
  }

  /**
   * One-time pure-Node ($0) migration for pre-existing project folders:
   * 1. Backfills true `chromaHex` on current anchors, actions, and legacy history entries by inspecting PNG corners.
   * 2. Clusters legacy per-dir `action_dir` timestamp runs (>=4 dirs within 8 min) into clean `action_batch` Takes
   *    so existing projects (like `valkyrie_paladin`) immediately gain full multi-take comparison with zero green boxes!
   */
  const migrateLegacyManifestIfNeeded = (dir: string, manifest: ProjectManifest): boolean => {
    let dirty = false

    // 1. Backfill true per-anchor chromaHex
    if (!manifest.assets.anchorChroma) manifest.assets.anchorChroma = {}
    for (const [d, rel] of Object.entries(manifest.assets.anchors || {}) as [
      Direction8,
      string,
    ][]) {
      if (!rel || manifest.assets.anchorChroma[d]) continue
      const abs = assertInsideDir(dir, path.join(dir, rel))
      if (fs.existsSync(abs)) {
        manifest.assets.anchorChroma[d] = detectPngChromaSource(
          fs.readFileSync(abs),
          manifest.chromaHex || '#FF00FF'
        )
        dirty = true
      }
    }

    // 2. Backfill true per-action-dir chromaHex & inferred walkEngine
    for (const [, dirMap] of Object.entries(manifest.assets.actions || {})) {
      for (const [, ref] of Object.entries(dirMap || {}) as [
        Direction8,
        NonNullable<typeof dirMap>[Direction8],
      ][]) {
        if (!ref?.file) continue
        if (!ref.chromaHex) {
          const abs = assertInsideDir(dir, path.join(dir, ref.file))
          if (fs.existsSync(abs)) {
            ref.chromaHex = detectPngChromaSource(
              fs.readFileSync(abs),
              manifest.chromaHex || '#FF00FF'
            )
            dirty = true
          }
        }
        if (!ref.walkEngine) {
          ref.walkEngine = ref.videoFile
            ? 'video_omni'
            : ref.chromaHex === 'transparent'
              ? 'nb3_mocap_strip'
              : manifest.config.walkEngine
          dirty = true
        }
      }
    }

    // 3. Backfill chromaHex & cropped first-frame thumbnail on legacy history entries
    for (const h of manifest.history) {
      if (h.chromaHex || h.kind === 'action_batch' || h.kind === 'turnaround_batch') continue
      const snapDir = assertInsideDir(dir, path.join(dir, 'history', sanitizeId(h.id, 'snap')))
      const payloadPng = path.join(snapDir, 'payload.png')
      if (!fs.existsSync(payloadPng)) continue
      const buf = fs.readFileSync(payloadPng)
      h.chromaHex = detectPngChromaSource(buf, manifest.chromaHex || '#FF00FF')
      if (h.kind === 'action_dir' && !h.walkEngine) {
        h.walkEngine = h.hasVideo
          ? 'video_omni'
          : h.chromaHex === 'transparent'
            ? 'nb3_mocap_strip'
            : 'video_omni'
      }
      dirty = true
    }

    // 4. Synthesize `action_batch` Takes from legacy ungrouped `action_dir` clusters (only once per action)
    const actionsWithBatch = new Set<string>(
      manifest.history
        .filter((h) => h.kind === 'action_batch' && h.actionType)
        .map((h) => h.actionType!)
    )
    const legacyByAction = new Map<ActionType, ProjectHistoryEntry[]>()
    for (const h of manifest.history) {
      if (h.kind !== 'action_dir' || !h.actionType || !h.direction || h.batchId) continue
      if (actionsWithBatch.has(h.actionType)) continue
      const list = legacyByAction.get(h.actionType) || []
      list.push(h)
      legacyByAction.set(h.actionType, list)
    }

    const synthesized: ProjectHistoryEntry[] = []
    for (const [act, entries] of legacyByAction.entries()) {
      const sorted = [...entries].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      )
      const clusters: ProjectHistoryEntry[][] = []
      for (const item of sorted) {
        const ts = new Date(item.createdAt).getTime()
        const targetCluster = clusters.find((cl) => {
          const refTs = new Date(cl[0].createdAt).getTime()
          return Math.abs(refTs - ts) <= 8 * 60 * 1000 && !cl.some((x) => x.direction === item.direction)
        })
        if (targetCluster) targetCluster.push(item)
        else clusters.push([item])
      }

      for (const cluster of clusters) {
        if (cluster.length < 4) continue
        const snapId = `${Date.now()}_action_batch_${Math.random().toString(36).slice(2, 6)}`
        const snapDir = assertInsideDir(dir, path.join(dir, 'history', snapId))
        const dirsOut = path.join(snapDir, 'dirs')
        fs.mkdirSync(dirsOut, { recursive: true })

        const dirMeta: NonNullable<ProjectSnapshotContext['dirMeta']> = {}
        const dirs: Direction8[] = []
        let hasAnyVideo = false
        let previewDone = false
        let engine: WalkEngineMode = 'video_omni'

        for (const item of cluster) {
          const d = item.direction!
          const srcDir = assertInsideDir(dir, path.join(dir, 'history', sanitizeId(item.id, 'snap')))
          const srcPng = path.join(srcDir, 'payload.png')
          if (!fs.existsSync(srcPng)) continue
          const rawBuf = fs.readFileSync(srcPng)
          fs.writeFileSync(path.join(dirsOut, `${d}_strip.png`), rawBuf)
          const srcMp4 = path.join(srcDir, 'payload.mp4')
          let dVid = false
          if (fs.existsSync(srcMp4)) {
            fs.copyFileSync(srcMp4, path.join(dirsOut, `${d}_raw.mp4`))
            dVid = true
            hasAnyVideo = true
          }
          const ch = item.chromaHex ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
          engine = dVid ? 'video_omni' : ch === 'transparent' ? 'nb3_mocap_strip' : 'video_omni'
          dirs.push(d)
          item.batchId = snapId
          dirMeta[d] = {
            cols: item.cols ?? 8,
            rows: item.rows ?? 1,
            frameCount: item.frameCount ?? 8,
            hasVideo: dVid,
            chromaHex: ch,
            walkEngine: engine,
          }
          if (!previewDone && (d === 'E' || d === 'S')) {
            fs.writeFileSync(
              path.join(snapDir, 'preview.png'),
              extractFirstFramePngBuffer(rawBuf, item.cols ?? 8)
            )
            previewDone = true
          }
        }
        if (dirs.length < 4) {
          fs.rmSync(snapDir, { recursive: true, force: true })
          continue
        }
        if (!previewDone) {
          const pick = dirs[0]
          const pickBuf = fs.readFileSync(path.join(dirsOut, `${pick}_strip.png`))
          fs.writeFileSync(
            path.join(snapDir, 'preview.png'),
            extractFirstFramePngBuffer(pickBuf, dirMeta[pick]?.cols ?? 8)
          )
        }
        const engLabel = engine === 'nb3_mocap_strip' ? 'NB3 动捕条' : 'AI 视频 (Omni)'
        const batchEntry: ProjectHistoryEntry = {
          id: snapId,
          kind: 'action_batch',
          actionType: act,
          directions: DIRECTIONS_8.filter((d) => dirs.includes(d)),
          cols: cluster[0].cols ?? 8,
          rows: cluster[0].rows ?? 1,
          frameCount: cluster[0].frameCount ?? 8,
          hasVideo: hasAnyVideo,
          walkEngine: engine,
          chromaHex: dirMeta[dirs[0]]?.chromaHex,
          label: `${engLabel} · ${dirs.length}向（历史归档）`,
          createdAt: cluster[0].createdAt,
          previewUrl: `/api/projects/${encodeURIComponent(manifest.id)}/asset/history/${encodeURIComponent(snapId)}/preview.png`,
          context: { dirMeta },
        }
        atomicWriteFile(path.join(snapDir, 'snapshot.json'), `${JSON.stringify(batchEntry, null, 2)}\n`)
        synthesized.push(batchEntry)
        dirty = true
      }
    }

    if (synthesized.length > 0) {
      manifest.history = [...synthesized, ...manifest.history].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      )
      pruneHistoryBySlot(dir, manifest)
    }

    // 5. One-time migration for pre-existing manifests lacking `activeVersions`:
    //    bind every active slot on disk to its fixed version entry (byte-matching existing history first so we NEVER create duplicates!).
    const needsActivePointerMigration = manifest.activeVersions === undefined
    const av = ensureActiveVersions(manifest)
    if (needsActivePointerMigration) {
      dirty = true

    // 5a. Master active version
    const masterPath = path.join(dir, 'master.png')
    if (manifest.assets.hasMaster && fs.existsSync(masterPath)) {
      if (!av.master || !manifest.history.some((h) => h.id === av.master)) {
        const matched = manifest.history.find(
          (h) =>
            h.kind === 'master' &&
            buffersEqualAtPaths(
              masterPath,
              path.join(dir, 'history', sanitizeId(h.id, 'snap'), 'payload.png')
            )
        )
        if (matched) {
          av.master = matched.id
          syncActiveVersionSnapshotInPlace(dir, manifest, matched.id)
        } else {
          const bakedMasterAbs = manifest.assets.bakedMaster?.file
            ? assertInsideDir(dir, path.join(dir, manifest.assets.bakedMaster.file))
            : undefined
          const created = createHistorySnapshot(dir, manifest, {
            kind: 'master',
            label: manifest.bible?.name ? `正面定妆 · ${manifest.bible.name}` : '正面定妆',
            sourcePngPath: masterPath,
            sourceBakedPngPath: bakedMasterAbs,
            bakedProcessHash: manifest.assets.bakedMaster?.processHash,
            bakedFrameSize: manifest.assets.bakedMaster?.frameSize,
            context: {
              masterInteractionId: manifest.masterInteractionId,
              bible: manifest.bible,
              chromaHex: manifest.chromaHex,
              masterCalibration: manifest.calibrations?.master,
              configPatch: {
                prompt: manifest.config.prompt,
                style: manifest.config.style,
                perspective: manifest.config.perspective,
                sourceRenderMode: manifest.config.sourceRenderMode,
              },
            },
          })
          if (created) av.master = created.id
        }
        dirty = true
      }
    }

    // 5b. Turnaround batch active version (when >= 2 anchors exist)
    const activeAnchorDirs = DIRECTIONS_8.filter((d) => {
      const rel = manifest.assets.anchors?.[d]
      return Boolean(rel && fs.existsSync(assertInsideDir(dir, path.join(dir, rel))))
    })
    if (activeAnchorDirs.length >= 2) {
      if (!av.turnaroundBatch || !manifest.history.some((h) => h.id === av.turnaroundBatch)) {
        const sampleDir = activeAnchorDirs.includes('E') ? 'E' : activeAnchorDirs[0]
        const sampleAbs = assertInsideDir(dir, path.join(dir, manifest.assets.anchors[sampleDir]!))
        const matched = manifest.history.find(
          (h) =>
            h.kind === 'turnaround_batch' &&
            (h.directions?.length || 0) === activeAnchorDirs.length &&
            buffersEqualAtPaths(
              sampleAbs,
              path.join(dir, 'history', sanitizeId(h.id, 'snap'), 'anchors', `${sampleDir}.png`)
            )
        )
        if (matched) {
          av.turnaroundBatch = matched.id
          syncActiveVersionSnapshotInPlace(dir, manifest, matched.id)
        } else {
          const created = archiveTurnaroundBatchInManifest(dir, manifest)
          if (created) av.turnaroundBatch = created.id
        }
        dirty = true
      }
    }

    // 5c. Per-direction anchor active versions (only seed when a direction already has anchor history OR exists)
    for (const d of activeAnchorDirs) {
      const hasAnyAnchorHist = manifest.history.some((h) => h.kind === 'anchor' && h.direction === d)
      if (!hasAnyAnchorHist) continue
      const curId = av.anchors?.[d]
      if (curId && manifest.history.some((h) => h.id === curId)) continue
      const absPath = assertInsideDir(dir, path.join(dir, manifest.assets.anchors[d]!))
      const matched = manifest.history.find(
        (h) =>
          h.kind === 'anchor' &&
          h.direction === d &&
          buffersEqualAtPaths(
            absPath,
            path.join(dir, 'history', sanitizeId(h.id, 'snap'), 'payload.png')
          )
      )
      if (matched) {
        av.anchors![d] = matched.id
        syncActiveVersionSnapshotInPlace(dir, manifest, matched.id)
      } else {
        const prevBaked = manifest.assets.bakedAnchors?.[d]
        const created = createHistorySnapshot(dir, manifest, {
          kind: 'anchor',
          direction: d,
          label: `${d} 方向锚点`,
          sourcePngPath: absPath,
          sourceBakedPngPath: prevBaked?.file
            ? assertInsideDir(dir, path.join(dir, prevBaked.file))
            : undefined,
          bakedProcessHash: prevBaked?.processHash,
          bakedFrameSize: prevBaked?.frameSize,
          chromaHex: manifest.assets.anchorChroma?.[d],
          context: {
            anchorCalibration: manifest.calibrations?.anchors?.[d],
            backBiblePatch:
              d === 'N' && manifest.bible
                ? {
                    backDesign: manifest.bible.backDesign,
                    outfitDetails: manifest.bible.outfitDetails,
                  }
                : undefined,
          },
        })
        if (created) av.anchors![d] = created.id
      }
      dirty = true
    }

    // 5d. Action batch & per-dir active versions
    for (const [act, dirMap] of Object.entries(manifest.assets.actions || {})) {
      const actDirs = DIRECTIONS_8.filter((d) => {
        const ref = dirMap?.[d]
        return Boolean(ref?.file && fs.existsSync(assertInsideDir(dir, path.join(dir, ref.file))))
      })
      if (actDirs.length >= 2) {
        const curBatchId = av.actionBatches?.[act]
        if (!curBatchId || !manifest.history.some((h) => h.id === curBatchId)) {
          const sampleDir = actDirs.includes('E') ? 'E' : actDirs[0]
          const sampleAbs = assertInsideDir(dir, path.join(dir, dirMap![sampleDir]!.file))
          const matched = manifest.history.find(
            (h) =>
              h.kind === 'action_batch' &&
              h.actionType === act &&
              (h.directions?.length || 0) === actDirs.length &&
              buffersEqualAtPaths(
                sampleAbs,
                path.join(dir, 'history', sanitizeId(h.id, 'snap'), 'dirs', `${sampleDir}_strip.png`)
              )
          )
          if (matched) {
            av.actionBatches![act] = matched.id
            syncActiveVersionSnapshotInPlace(dir, manifest, matched.id)
          } else {
            const created = archiveActionBatchInManifest(dir, manifest, act)
            if (created) av.actionBatches![act] = created.id
          }
          dirty = true
        }
      }

      for (const d of actDirs) {
        const hasDirHist = manifest.history.some(
          (h) => h.kind === 'action_dir' && h.actionType === act && h.direction === d
        )
        if (!hasDirHist) continue
        if (!av.actionDirs![act]) av.actionDirs![act] = {}
        const curDirId = av.actionDirs![act]![d]
        if (curDirId && manifest.history.some((h) => h.id === curDirId)) continue
        const ref = dirMap![d]!
        const stripAbs = assertInsideDir(dir, path.join(dir, ref.file))
        const matched = manifest.history.find(
          (h) =>
            h.kind === 'action_dir' &&
            h.actionType === act &&
            h.direction === d &&
            buffersEqualAtPaths(
              stripAbs,
              path.join(dir, 'history', sanitizeId(h.id, 'snap'), 'payload.png')
            )
        )
        if (matched) {
          av.actionDirs![act]![d] = matched.id
          syncActiveVersionSnapshotInPlace(dir, manifest, matched.id)
        } else {
          const created = createHistorySnapshot(dir, manifest, {
            kind: 'action_dir',
            actionType: act,
            direction: d,
            cols: ref.cols,
            rows: ref.rows,
            frameCount: ref.frameCount,
            label: `${act} · ${d} (${ref.walkEngine === 'nb3_mocap_strip' ? 'NB3 动捕' : 'AI 视频'})`,
            sourcePngPath: stripAbs,
            sourceVideoPath: ref.videoFile
              ? assertInsideDir(dir, path.join(dir, ref.videoFile))
              : undefined,
            sourceBakedPngPath: ref.bakedFile
              ? assertInsideDir(dir, path.join(dir, ref.bakedFile))
              : undefined,
            bakedProcessHash: ref.bakedProcessHash,
            bakedFrameSize: ref.bakedFrameSize,
            sourceOverrideFiles: manifest.assets.overrides?.[act]?.[d],
            chromaHex: ref.chromaHex,
            walkEngine: ref.walkEngine,
            videoResolution: ref.videoResolution,
            context: {
              actionFps: manifest.actionFps?.[act],
              startNorm: ref.startNorm,
              periodNorm: ref.periodNorm,
              actionCalibration: manifest.calibrations?.actions?.[act]?.[d],
              dirOffsets: manifest.actionOffsets?.[act]?.[d],
              matchAnchorColorDirs: manifest.processConfig?.matchAnchorColorDirs
                ? { [d]: Boolean(manifest.processConfig.matchAnchorColorDirs[d]) }
                : undefined,
            },
          })
          if (created) av.actionDirs![act]![d] = created.id
        }
        dirty = true
      }
    }
    } // end needsActivePointerMigration

    // 6. Backfill stable per-slot monotonic version numbers (v1, v2, v3... oldest -> newest)
    const bySlot = new Map<string, ProjectHistoryEntry[]>()
    for (const h of manifest.history) {
      const k = historySlotKey(h)
      const arr = bySlot.get(k) || []
      arr.push(h)
      bySlot.set(k, arr)
    }
    for (const [slotKey, list] of bySlot.entries()) {
      const chronological = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      let maxNum = manifest.versionCounters?.[slotKey] ?? 0
      for (const h of chronological) {
        if (typeof h.versionNumber === 'number' && h.versionNumber > maxNum) {
          maxNum = h.versionNumber
        }
      }
      let cursor = 0
      for (const h of chronological) {
        if (typeof h.versionNumber !== 'number') {
          cursor = Math.max(cursor + 1, maxNum + 1)
          h.versionNumber = cursor
          maxNum = cursor
          dirty = true
        }
      }
      if ((manifest.versionCounters?.[slotKey] ?? 0) < maxNum) {
        manifest.versionCounters![slotKey] = maxNum
        dirty = true
      }
    }

    return dirty
  }

  // --- Studio Global Workspace Config ---

  const getStudioConfig = (): StudioWorkspaceConfig => {
    ensureRoot()
    if (!fs.existsSync(studioConfigPath)) {
      return { defaultSyncExport: { ...DEFAULT_SYNC_EXPORT_CONFIG }, lastOpenedProjectId: null }
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(studioConfigPath, 'utf8')) as Partial<StudioWorkspaceConfig>
      return {
        defaultSyncExport: {
          ...DEFAULT_SYNC_EXPORT_CONFIG,
          ...(parsed.defaultSyncExport || {}),
        },
        lastOpenedProjectId: parsed.lastOpenedProjectId ?? null,
        lastOpenedStylePackId: parsed.lastOpenedStylePackId ?? null,
        lastOpenedSceneId: parsed.lastOpenedSceneId ?? null,
        globalColorGrade: parsed.globalColorGrade,
        paperDollRig: parsed.paperDollRig,
        uiHudBinding: parsed.uiHudBinding,
        lastBundleAudit: parsed.lastBundleAudit ?? null,
        qualityTier: parsed.qualityTier === 'production_2k' ? 'production_2k' : 'preview_1k',
        autoCalibrateOnGenerate: parsed.autoCalibrateOnGenerate !== false,
        styleProfiles:
          parsed.styleProfiles && typeof parsed.styleProfiles === 'object'
            ? parsed.styleProfiles
            : {},
      }
    } catch {
      return {
        defaultSyncExport: { ...DEFAULT_SYNC_EXPORT_CONFIG },
        lastOpenedProjectId: null,
        lastOpenedStylePackId: null,
        lastOpenedSceneId: null,
        lastBundleAudit: null,
        styleProfiles: {},
      }
    }
  }

  const updateStudioConfig = (patch: Partial<StudioWorkspaceConfig>): StudioWorkspaceConfig => {
    ensureRoot()
    const current = getStudioConfig()
    const nextExport = patch.defaultSyncExport
      ? { ...current.defaultSyncExport, ...patch.defaultSyncExport }
      : current.defaultSyncExport
    if (nextExport.targetDir.trim()) {
      nextExport.targetDir = validateSyncTargetDir(nextExport.targetDir)
    }
    const mergedProfiles: Record<string, StylePackWorkspaceProfile> = {
      ...(current.styleProfiles || {}),
    }
    if (patch.styleProfiles && typeof patch.styleProfiles === 'object') {
      for (const [scopeKey, profilePatch] of Object.entries(patch.styleProfiles)) {
        if (!profilePatch || typeof profilePatch !== 'object') continue
        mergedProfiles[scopeKey] = {
          ...(mergedProfiles[scopeKey] || {}),
          ...profilePatch,
        }
      }
    }
    const next: StudioWorkspaceConfig = {
      defaultSyncExport: nextExport,
      lastOpenedProjectId:
        patch.lastOpenedProjectId !== undefined
          ? patch.lastOpenedProjectId
          : current.lastOpenedProjectId,
      lastOpenedStylePackId:
        patch.lastOpenedStylePackId !== undefined
          ? patch.lastOpenedStylePackId
          : current.lastOpenedStylePackId,
      lastOpenedSceneId:
        patch.lastOpenedSceneId !== undefined
          ? patch.lastOpenedSceneId
          : current.lastOpenedSceneId,
      globalColorGrade:
        patch.globalColorGrade !== undefined
          ? patch.globalColorGrade
          : current.globalColorGrade,
      paperDollRig:
        patch.paperDollRig !== undefined ? patch.paperDollRig : current.paperDollRig,
      uiHudBinding:
        patch.uiHudBinding !== undefined
          ? (patch.uiHudBinding as UiHudThemeBinding)
          : current.uiHudBinding,
      lastBundleAudit:
        patch.lastBundleAudit !== undefined ? patch.lastBundleAudit : current.lastBundleAudit,
      qualityTier:
        patch.qualityTier !== undefined ? patch.qualityTier : current.qualityTier ?? 'preview_1k',
      autoCalibrateOnGenerate:
        patch.autoCalibrateOnGenerate !== undefined
          ? Boolean(patch.autoCalibrateOnGenerate)
          : current.autoCalibrateOnGenerate !== false,
      styleProfiles: mergedProfiles,
    }
    atomicWriteFile(studioConfigPath, `${JSON.stringify(next, null, 2)}\n`)
    return next
  }

  const bundleAuditDir = path.join(rootDir, '_bundle_audit')

  const saveBundleAuditSheetPng = (scopeKey: string, pngBuffer: Buffer): string => {
    ensureRoot()
    const safeScope = sanitizeId(scopeKey || 'all', 'all')
    const absPath = assertInsideDir(bundleAuditDir, path.join(bundleAuditDir, `${safeScope}.png`))
    atomicWriteFile(absPath, pngBuffer)
    return `/api/bundle/audit-sheet/${encodeURIComponent(safeScope)}?${gameQueryPrefix}v=${Date.now()}`
  }

  const resolveBundleAuditSheetPath = (scopeKey: string): string | null => {
    try {
      const safeScope = sanitizeId(scopeKey || 'all', 'all')
      const absPath = assertInsideDir(bundleAuditDir, path.join(bundleAuditDir, `${safeScope}.png`))
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null
      return absPath
    } catch {
      return null
    }
  }

  // --- Project CRUD ---

  const listProjects = (): SavedProjectSummary[] => {
    ensureRoot()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const out: SavedProjectSummary[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const dir = path.join(rootDir, ent.name)
      const m = readManifestFromDir(dir)
      if (m) out.push(toSummary(dir, m))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const createProject = (params: {
    id?: string
    name: string
    tags?: string[]
    config: CharacterConfig
    bible?: CharacterBible | null
    chromaHex?: ChromaKeyColor
    masterInteractionId?: string
    processConfig: PixelProcessConfig
    pinnedActions?: ActionType[]
    actionFps?: Record<ActionType, number>
    actionOffsets?: Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
  }): ProjectManifest => {
    ensureRoot()
    let baseId = sanitizeId(params.id || params.name || 'char')
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    const { safeId, dir } = getProjectDir(candidate)
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()

    const manifest: ProjectManifest = {
      version: 2,
      id: safeId,
      name: params.name.trim() || '未命名角色',
      tags: params.tags || [],
      createdAt: now,
      updatedAt: now,
      config: params.config,
      bible: params.bible ?? null,
      chromaHex: params.chromaHex || '#FF00FF',
      masterInteractionId: params.masterInteractionId,
      processConfig: params.processConfig,
      pinnedActions: normalizePinnedActions(params.pinnedActions),
      actionFps: { ...CORE_STUDIO_ACTION_FPS, ...(params.actionFps || {}) },
      actionOffsets: params.actionOffsets || {},
      calibrations: createEmptyCalibrationMap(),
      assets: emptyAssetIndex(),
      activeVersions: { anchors: {}, actionBatches: {}, actionDirs: {} },
      versionCounters: {},
      history: [],
    }
    return writeManifestToDir(dir, manifest)
  }

  const loadProject = (id: string): ProjectManifest | null => {
    ensureRoot()
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) return null
    if (migrateLegacyManifestIfNeeded(dir, manifest)) {
      return writeManifestToDir(dir, manifest)
    }
    return manifest
  }

  const updateProjectMetadata = (id: string, patch: ProjectMetadataPatch): ProjectManifest => {
    ensureRoot()
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    if (patch.name !== undefined) manifest.name = patch.name.trim() || manifest.name
    if (patch.tags !== undefined) manifest.tags = patch.tags
    if (patch.config !== undefined) manifest.config = patch.config
    if (patch.bible !== undefined) manifest.bible = patch.bible
    if (patch.chromaHex !== undefined) manifest.chromaHex = patch.chromaHex
    if (patch.masterInteractionId !== undefined) {
      manifest.masterInteractionId = patch.masterInteractionId
    }
    if (patch.processConfig !== undefined) manifest.processConfig = patch.processConfig
    if (patch.pinnedActions !== undefined) {
      manifest.pinnedActions = normalizePinnedActions(patch.pinnedActions)
    }
    if (patch.actionFps !== undefined) manifest.actionFps = patch.actionFps
    if (patch.actionOffsets !== undefined) manifest.actionOffsets = patch.actionOffsets
    if (patch.calibrations !== undefined) {
      manifest.calibrations = {
        master: patch.calibrations.master,
        anchors: patch.calibrations.anchors || {},
        actions: patch.calibrations.actions || {},
      }
    }
    if (patch.lastQaReport !== undefined) manifest.lastQaReport = patch.lastQaReport

    if (patch.previewDataUrl) {
      atomicWriteFile(path.join(dir, 'preview.png'), decodeDataUrlOrBase64(patch.previewDataUrl))
    }

    syncActiveMetadataPointersInMemory(dir, manifest)
    return writeManifestToDir(dir, manifest)
  }

  const duplicateProject = (sourceId: string, newName?: string): ProjectManifest => {
    ensureRoot()
    const { dir: srcDir } = getProjectDir(sourceId)
    const srcManifest = readManifestFromDir(srcDir)
    if (!srcManifest) throw new Error(`源角色 "${sourceId}" 不存在。`)

    const targetName = newName?.trim() || `${srcManifest.name} 副本`
    const baseId = sanitizeId(`${srcManifest.id}_copy`)
    let candidate = baseId
    let n = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${n++}`
    }
    const { safeId, dir: dstDir } = getProjectDir(candidate)
    fs.cpSync(srcDir, dstDir, { recursive: true })

    const now = new Date().toISOString()
    const cloned: ProjectManifest = {
      ...srcManifest,
      id: safeId,
      name: targetName,
      createdAt: now,
      updatedAt: now,
      lastSyncedAt: undefined,
      lastSyncedDir: undefined,
      history: srcManifest.history.map((h) => ({
        ...h,
        previewUrl: `/api/projects/${encodeURIComponent(safeId)}/asset/history/${encodeURIComponent(h.id)}/preview.png`,
      })),
    }
    return writeManifestToDir(dstDir, cloned)
  }

  const deleteProject = (id: string): boolean => {
    ensureRoot()
    const { safeId, dir } = getProjectDir(id)
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    const cfg = getStudioConfig()
    if (cfg.lastOpenedProjectId === safeId) {
      updateStudioConfig({ lastOpenedProjectId: null })
    }
    return true
  }

  // --- Binary Asset Writers (with Automatic Rollback History Snapshots!) ---

  const saveProjectMaster = (
    id: string,
    params: {
      imageDataUrl: string
      previewDataUrl?: string
      label?: string
      skipHistory?: boolean
    }
  ): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const masterPath = path.join(dir, 'master.png')
    const av = ensureActiveVersions(manifest)
    if (!params.skipHistory && fs.existsSync(masterPath)) {
      if (av.master && manifest.history.some((h) => h.id === av.master)) {
        syncActiveVersionSnapshotInPlace(dir, manifest, av.master)
      } else {
        const bakedMasterAbs = manifest.assets.bakedMaster?.file
          ? assertInsideDir(dir, path.join(dir, manifest.assets.bakedMaster.file))
          : undefined
        const prevEntry = createHistorySnapshot(dir, manifest, {
          kind: 'master',
          label: manifest.bible?.name ? `正面定妆 · ${manifest.bible.name}` : '正面定妆（旧版）',
          sourcePngPath: masterPath,
          sourceBakedPngPath: bakedMasterAbs,
          bakedProcessHash: manifest.assets.bakedMaster?.processHash,
          bakedFrameSize: manifest.assets.bakedMaster?.frameSize,
          context: {
            masterInteractionId: manifest.masterInteractionId,
            bible: manifest.bible,
            chromaHex: manifest.chromaHex,
            masterCalibration: manifest.calibrations?.master,
            configPatch: {
              prompt: manifest.config.prompt,
              style: manifest.config.style,
              perspective: manifest.config.perspective,
              sourceRenderMode: manifest.config.sourceRenderMode,
            },
          },
        })
        if (prevEntry) av.master = prevEntry.id
      }
    }

    const masterBuf = decodeDataUrlOrBase64(params.imageDataUrl)
    atomicWriteFile(masterPath, masterBuf)
    atomicWriteFile(
      path.join(dir, 'preview.png'),
      params.previewDataUrl ? decodeDataUrlOrBase64(params.previewDataUrl) : masterBuf
    )
    manifest.assets.hasMaster = true
    delete manifest.assets.bakedMaster
    // Invalidate stale South/Master calibrations when Master image changes
    if (manifest.calibrations) {
      delete manifest.calibrations.master
      if (manifest.calibrations.anchors) delete manifest.calibrations.anchors.S
    }
    if (!params.skipHistory) {
      const createdEntry = createHistorySnapshot(dir, manifest, {
        kind: 'master',
        label: params.label?.trim() || (manifest.bible?.name ? `正面定妆 · ${manifest.bible.name}` : '正面定妆'),
        sourcePngPath: masterPath,
        context: {
          masterInteractionId: manifest.masterInteractionId,
          bible: manifest.bible,
          chromaHex: manifest.chromaHex,
          configPatch: {
            prompt: manifest.config.prompt,
            style: manifest.config.style,
            perspective: manifest.config.perspective,
            sourceRenderMode: manifest.config.sourceRenderMode,
          },
        },
      })
      if (createdEntry) av.master = createdEntry.id
    }
    return writeManifestToDir(dir, manifest)
  }

  const saveProjectTurnaround = (id: string, sheetDataUrl: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    atomicWriteFile(path.join(dir, 'turnaround.png'), decodeDataUrlOrBase64(sheetDataUrl))
    manifest.assets.hasTurnaround = true
    return writeManifestToDir(dir, manifest)
  }

  const saveProjectAnchor = (
    id: string,
    params: {
      direction: Direction8
      imageDataUrl: string
      chromaHex?: AssetChromaSource
      label?: string
      skipHistory?: boolean
    }
  ): ProjectManifest => {
    const dirCode = assertValidDirection(params.direction)
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const rel = `anchors/${dirCode}.png`
    const absPath = assertInsideDir(dir, path.join(dir, rel))
    const av = ensureActiveVersions(manifest)
    // Seal any currently active turnaround batch before its raw anchor pixels are overwritten
    if (av.turnaroundBatch && manifest.history.some((h) => h.id === av.turnaroundBatch)) {
      syncActiveVersionSnapshotInPlace(dir, manifest, av.turnaroundBatch)
      delete av.turnaroundBatch
    }
    if (!params.skipHistory && fs.existsSync(absPath)) {
      const curAnchorId = av.anchors?.[dirCode]
      if (curAnchorId && manifest.history.some((h) => h.id === curAnchorId)) {
        syncActiveVersionSnapshotInPlace(dir, manifest, curAnchorId)
      } else {
        const prevBaked = manifest.assets.bakedAnchors?.[dirCode]
        const prevBakedAbs = prevBaked?.file
          ? assertInsideDir(dir, path.join(dir, prevBaked.file))
          : undefined
        const prevEntry = createHistorySnapshot(dir, manifest, {
          kind: 'anchor',
          direction: dirCode,
          label: `${dirCode} 方向锚点`,
          sourcePngPath: absPath,
          sourceBakedPngPath: prevBakedAbs,
          bakedProcessHash: prevBaked?.processHash,
          bakedFrameSize: prevBaked?.frameSize,
          chromaHex: manifest.assets.anchorChroma?.[dirCode],
          context: {
            anchorCalibration: manifest.calibrations?.anchors?.[dirCode],
            backBiblePatch:
              dirCode === 'N' && manifest.bible
                ? {
                    backDesign: manifest.bible.backDesign,
                    outfitDetails: manifest.bible.outfitDetails,
                  }
                : undefined,
            sourceMasterInteractionId: manifest.masterInteractionId,
          },
        })
        if (prevEntry) av.anchors![dirCode] = prevEntry.id
      }
    }

    const rawBuf = decodeDataUrlOrBase64(params.imageDataUrl)
    atomicWriteFile(absPath, rawBuf)
    manifest.assets.anchors[dirCode] = rel
    if (!manifest.assets.anchorChroma) manifest.assets.anchorChroma = {}
    manifest.assets.anchorChroma[dirCode] =
      params.chromaHex ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
    if (manifest.assets.bakedAnchors) {
      delete manifest.assets.bakedAnchors[dirCode]
    }
    // Invalidate stale calibration for this single regenerated anchor direction
    if (manifest.calibrations?.anchors) {
      delete manifest.calibrations.anchors[dirCode]
    }
    if (!params.skipHistory) {
      const createdEntry = createHistorySnapshot(dir, manifest, {
        kind: 'anchor',
        direction: dirCode,
        label: params.label?.trim() || `${dirCode} 方向锚点`,
        sourcePngPath: absPath,
        chromaHex: manifest.assets.anchorChroma[dirCode],
        context: {
          backBiblePatch:
            dirCode === 'N' && manifest.bible
              ? {
                  backDesign: manifest.bible.backDesign,
                  outfitDetails: manifest.bible.outfitDetails,
                }
              : undefined,
          sourceMasterInteractionId: manifest.masterInteractionId,
        },
      })
      if (createdEntry) av.anchors![dirCode] = createdEntry.id
    }
    return writeManifestToDir(dir, manifest)
  }

  const saveProjectActionDir = (
    id: string,
    params: {
      actionType: ActionType
      direction: Direction8
      stripDataUrl: string
      cols: number
      rows: number
      frameCount: number
      videoDataUrl?: string
      startNorm?: number
      periodNorm?: number
      chromaHex?: AssetChromaSource
      walkEngine?: WalkEngineMode
      videoResolution?: GeminiVideoResolution
      label?: string
      skipHistory?: boolean
    }
  ): ProjectManifest => {
    const dirCode = assertValidDirection(params.direction)
    const actSeg = sanitizeActionSegment(params.actionType)
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const stripRel = `actions/${actSeg}/${dirCode}_strip.png`
    const videoRel = `actions/${actSeg}/${dirCode}_raw.mp4`
    const stripAbs = assertInsideDir(dir, path.join(dir, stripRel))
    const videoAbs = assertInsideDir(dir, path.join(dir, videoRel))

    const prevRef = manifest.assets.actions[params.actionType]?.[dirCode]
    const av = ensureActiveVersions(manifest)
    if (!av.actionDirs![params.actionType]) av.actionDirs![params.actionType] = {}
    // Seal any currently active action batch before new strips overwrite it so Take #2's metadata never mutates Take #1!
    if (
      av.actionBatches?.[params.actionType] &&
      manifest.history.some((h) => h.id === av.actionBatches![params.actionType])
    ) {
      syncActiveVersionSnapshotInPlace(dir, manifest, av.actionBatches[params.actionType]!)
      delete av.actionBatches[params.actionType]
    }
    if (!params.skipHistory && fs.existsSync(stripAbs)) {
      const curDirId = av.actionDirs![params.actionType]![dirCode]
      if (curDirId && manifest.history.some((h) => h.id === curDirId)) {
        syncActiveVersionSnapshotInPlace(dir, manifest, curDirId)
      } else {
        const prevBakedAbs = prevRef?.bakedFile
          ? assertInsideDir(dir, path.join(dir, prevRef.bakedFile))
          : undefined
        const prevEntry = createHistorySnapshot(dir, manifest, {
          kind: 'action_dir',
          actionType: params.actionType,
          direction: dirCode,
          cols: prevRef?.cols ?? params.cols,
          rows: prevRef?.rows ?? params.rows,
          frameCount: prevRef?.frameCount ?? params.frameCount,
          label: `${params.actionType} · ${dirCode} (${prevRef?.walkEngine === 'nb3_mocap_strip' ? 'NB3 动捕' : 'AI 视频'})`,
          sourcePngPath: stripAbs,
          sourceVideoPath: fs.existsSync(videoAbs) ? videoAbs : undefined,
          sourceBakedPngPath: prevBakedAbs,
          bakedProcessHash: prevRef?.bakedProcessHash,
          bakedFrameSize: prevRef?.bakedFrameSize,
          sourceOverrideFiles: manifest.assets.overrides?.[params.actionType]?.[dirCode],
          chromaHex: prevRef?.chromaHex,
          walkEngine: prevRef?.walkEngine,
          videoResolution: prevRef?.videoResolution,
          context: {
            actionFps: manifest.actionFps?.[params.actionType],
            actionCanvasScale: manifest.config.actionCanvasScales?.[params.actionType],
            choreography: manifest.config.actionChoreographies?.[params.actionType],
            startNorm: prevRef?.startNorm,
            periodNorm: prevRef?.periodNorm,
            actionCalibration: manifest.calibrations?.actions?.[params.actionType]?.[dirCode],
            dirOffsets: manifest.actionOffsets?.[params.actionType]?.[dirCode],
            matchAnchorColorDirs: manifest.processConfig?.matchAnchorColorDirs
              ? { [dirCode]: Boolean(manifest.processConfig.matchAnchorColorDirs[dirCode]) }
              : undefined,
            sourceMasterInteractionId: manifest.masterInteractionId,
          },
        })
        if (prevEntry) av.actionDirs![params.actionType]![dirCode] = prevEntry.id
      }
    }

    const rawBuf = decodeDataUrlOrBase64(params.stripDataUrl)
    atomicWriteFile(stripAbs, rawBuf)
    let savedVideoFile = prevRef?.videoFile
    if (params.videoDataUrl) {
      atomicWriteFile(videoAbs, decodeDataUrlOrBase64(params.videoDataUrl))
      savedVideoFile = videoRel
    }

    const resolvedChroma =
      params.chromaHex ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
    const resolvedEngine =
      params.walkEngine ??
      (params.videoDataUrl
        ? 'video_omni'
        : resolvedChroma === 'transparent'
          ? 'nb3_mocap_strip'
          : manifest.config.walkEngine)

    if (!manifest.assets.actions[params.actionType]) {
      manifest.assets.actions[params.actionType] = {}
    }
    manifest.assets.actions[params.actionType][dirCode] = {
      file: stripRel,
      cols: params.cols,
      rows: params.rows,
      frameCount: params.frameCount,
      videoFile: savedVideoFile,
      startNorm: params.startNorm ?? prevRef?.startNorm,
      periodNorm: params.periodNorm ?? prevRef?.periodNorm,
      chromaHex: resolvedChroma,
      walkEngine: resolvedEngine,
      videoResolution: params.videoResolution ?? manifest.config.videoResolution,
    }
    // Invalidate stale calibration for this single regenerated/retrimmed action direction
    if (manifest.calibrations?.actions?.[params.actionType]) {
      delete manifest.calibrations.actions[params.actionType][dirCode]
    }
    if (!params.skipHistory) {
      const engName =
        resolvedEngine === 'nb3_mocap_strip'
          ? 'NB3 动捕'
          : resolvedEngine === 'keyframe_image'
            ? 'AI 静图'
            : 'AI 视频'
      const createdEntry = createHistorySnapshot(dir, manifest, {
        kind: 'action_dir',
        actionType: params.actionType,
        direction: dirCode,
        cols: params.cols,
        rows: params.rows,
        frameCount: params.frameCount,
        label: params.label?.trim() || `${dirCode} · ${engName}`,
        sourcePngPath: stripAbs,
        sourceVideoPath: savedVideoFile && fs.existsSync(videoAbs) ? videoAbs : undefined,
        chromaHex: resolvedChroma,
        walkEngine: resolvedEngine,
        videoResolution: params.videoResolution ?? manifest.config.videoResolution,
        context: {
          actionFps: manifest.actionFps?.[params.actionType],
          actionCanvasScale: manifest.config.actionCanvasScales?.[params.actionType],
          choreography: manifest.config.actionChoreographies?.[params.actionType],
          startNorm: params.startNorm ?? prevRef?.startNorm,
          periodNorm: params.periodNorm ?? prevRef?.periodNorm,
          matchAnchorColorDirs: manifest.processConfig?.matchAnchorColorDirs
            ? { [dirCode]: Boolean(manifest.processConfig.matchAnchorColorDirs[dirCode]) }
            : undefined,
          sourceMasterInteractionId: manifest.masterInteractionId,
        },
      })
      if (createdEntry) av.actionDirs![params.actionType]![dirCode] = createdEntry.id
    }
    return writeManifestToDir(dir, manifest)
  }

  /** Persist a transparent post-processed (baked) PNG + `processHash` for instant 0ms reload/switching */
  const saveBakedAsset = (
    id: string,
    params: {
      kind: 'master' | 'anchor' | 'action_dir'
      direction?: Direction8
      actionType?: ActionType
      imageDataUrl: string
      processHash: string
      frameSize: number
      cols?: number
      rows?: number
      frameCount?: number
    }
  ): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    const pngBuf = decodeDataUrlOrBase64(params.imageDataUrl)

    if (params.kind === 'master') {
      const rel = 'baked/master.png'
      atomicWriteFile(assertInsideDir(dir, path.join(dir, rel)), pngBuf)
      manifest.assets.bakedMaster = {
        file: rel,
        processHash: params.processHash,
        frameSize: params.frameSize,
      }
      if (manifest.activeVersions?.master) {
        syncActiveVersionSnapshotInPlace(dir, manifest, manifest.activeVersions.master)
      }
    } else if (params.kind === 'anchor' && params.direction) {
      const dirCode = assertValidDirection(params.direction)
      const rel = `baked/anchors/${dirCode}.png`
      atomicWriteFile(assertInsideDir(dir, path.join(dir, rel)), pngBuf)
      if (!manifest.assets.bakedAnchors) manifest.assets.bakedAnchors = {}
      manifest.assets.bakedAnchors[dirCode] = {
        file: rel,
        processHash: params.processHash,
        frameSize: params.frameSize,
      }
      if (manifest.activeVersions?.anchors?.[dirCode]) {
        syncActiveVersionSnapshotInPlace(dir, manifest, manifest.activeVersions.anchors[dirCode]!)
      }
      if (manifest.activeVersions?.turnaroundBatch) {
        syncActiveVersionSnapshotInPlace(dir, manifest, manifest.activeVersions.turnaroundBatch)
      }
    } else if (params.kind === 'action_dir' && params.actionType && params.direction) {
      const dirCode = assertValidDirection(params.direction)
      const actSeg = sanitizeActionSegment(params.actionType)
      const ref = manifest.assets.actions[params.actionType]?.[dirCode]
      if (!ref) return manifest
      const rel = `baked/actions/${actSeg}/${dirCode}_baked.png`
      atomicWriteFile(assertInsideDir(dir, path.join(dir, rel)), pngBuf)
      ref.bakedFile = rel
      ref.bakedProcessHash = params.processHash
      ref.bakedFrameSize = params.frameSize
      if (manifest.activeVersions?.actionDirs?.[params.actionType]?.[dirCode]) {
        syncActiveVersionSnapshotInPlace(
          dir,
          manifest,
          manifest.activeVersions.actionDirs[params.actionType]![dirCode]!
        )
      }
      if (manifest.activeVersions?.actionBatches?.[params.actionType]) {
        syncActiveVersionSnapshotInPlace(
          dir,
          manifest,
          manifest.activeVersions.actionBatches[params.actionType]!
        )
      }
    }
    return writeManifestToDir(dir, manifest)
  }

  const createTurnaroundBatchSnapshot = (id: string, label?: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    const av = ensureActiveVersions(manifest)
    const entry = archiveTurnaroundBatchInManifest(dir, manifest, label)
    if (entry) av.turnaroundBatch = entry.id
    return writeManifestToDir(dir, manifest)
  }

  const createActionBatchSnapshot = (
    id: string,
    actionType: ActionType,
    label?: string
  ): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    const av = ensureActiveVersions(manifest)
    const entry = archiveActionBatchInManifest(dir, manifest, actionType, label)
    if (entry) av.actionBatches![actionType] = entry.id
    return writeManifestToDir(dir, manifest)
  }

  const toggleHistoryStar = (
    id: string,
    snapshotId: string,
    starred?: boolean
  ): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    const snap = manifest.history.find((h) => h.id === snapshotId)
    if (!snap) throw new Error(`未找到历史快照：${snapshotId}`)
    snap.starred = typeof starred === 'boolean' ? starred : !snap.starred
    try {
      const snapDir = assertInsideDir(dir, path.join(dir, 'history', sanitizeId(snap.id, 'snap')))
      if (fs.existsSync(snapDir)) {
        atomicWriteFile(path.join(snapDir, 'snapshot.json'), `${JSON.stringify(snap, null, 2)}\n`)
      }
    } catch {
      // non-fatal
    }
    return writeManifestToDir(dir, manifest)
  }

  const saveProjectOverride = (
    id: string,
    params: {
      actionType: ActionType
      direction: Direction8
      frameIdx: number
      imageDataUrl: string | null
    }
  ): ProjectManifest => {
    const dirCode = assertValidDirection(params.direction)
    const actSeg = sanitizeActionSegment(params.actionType)
    const fIdx = Math.max(0, Math.min(64, Math.floor(params.frameIdx)))
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const rel = `actions/${actSeg}/overrides/${dirCode}_f${fIdx}.png`
    const absPath = assertInsideDir(dir, path.join(dir, rel))

    if (!manifest.assets.overrides[params.actionType]) {
      manifest.assets.overrides[params.actionType] = {}
    }
    if (!manifest.assets.overrides[params.actionType][dirCode]) {
      manifest.assets.overrides[params.actionType][dirCode] = {}
    }

    if (params.imageDataUrl) {
      atomicWriteFile(absPath, decodeDataUrlOrBase64(params.imageDataUrl))
      manifest.assets.overrides[params.actionType][dirCode]![fIdx] = rel
    } else {
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath)
      delete manifest.assets.overrides[params.actionType][dirCode]![fIdx]
    }
    // Mirror non-versioned frame touch-ups into active version's folder (`count + 0`)
    if (manifest.activeVersions?.actionDirs?.[params.actionType]?.[dirCode]) {
      syncActiveVersionSnapshotInPlace(
        dir,
        manifest,
        manifest.activeVersions.actionDirs[params.actionType]![dirCode]!
      )
    }
    if (manifest.activeVersions?.actionBatches?.[params.actionType]) {
      syncActiveVersionSnapshotInPlace(
        dir,
        manifest,
        manifest.activeVersions.actionBatches[params.actionType]!
      )
    }
    return writeManifestToDir(dir, manifest)
  }

  // --- Character Portrait Variants (VN Expressions & Faction Palette Swaps) ---

  const saveProjectVariant = (
    id: string,
    params: {
      kind: CharacterVariantKind
      label: string
      prompt: string
      imageDataUrl: string
    }
  ): { project: ProjectManifest; variant: CharacterVariantAsset } => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const varId = sanitizeId(
      `${params.kind === 'palette_swap' ? 'skin' : 'expr'}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      'var'
    )
    const rel = `variants/${varId}.png`
    const absPath = assertInsideDir(dir, path.join(dir, rel))
    atomicWriteFile(absPath, decodeDataUrlOrBase64(params.imageDataUrl))

    const entry: CharacterVariantAsset = {
      id: varId,
      kind: params.kind === 'palette_swap' ? 'palette_swap' : 'expression',
      label: params.label.trim() || (params.kind === 'palette_swap' ? '阵营换皮' : '表情差分'),
      prompt: params.prompt.trim(),
      file: rel,
      createdAt: new Date().toISOString(),
    }
    manifest.variants = [entry, ...(manifest.variants || [])]
    const saved = writeManifestToDir(dir, manifest)
    const hydrated = (saved.variants || []).find((v) => v.id === varId) || entry
    return { project: saved, variant: hydrated }
  }

  const deleteProjectVariant = (id: string, variantId: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const target = (manifest.variants || []).find((v) => v.id === variantId)
    if (target) {
      try {
        const absPath = assertInsideDir(dir, path.join(dir, target.file))
        if (fs.existsSync(absPath)) fs.rmSync(absPath, { force: true })
      } catch {
        // ignore missing file
      }
    }
    manifest.variants = (manifest.variants || []).filter((v) => v.id !== variantId)
    return writeManifestToDir(dir, manifest)
  }

  const forkVariantToProject = (
    id: string,
    variantId: string,
    newName?: string
  ): ProjectManifest => {
    const { dir: srcDir } = getProjectDir(id)
    const srcManifest = readManifestFromDir(srcDir)
    if (!srcManifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const target = (srcManifest.variants || []).find((v) => v.id === variantId)
    if (!target) throw new Error(`未找到角色变体：${variantId}`)
    const variantPath = assertInsideDir(srcDir, path.join(srcDir, target.file))
    if (!fs.existsSync(variantPath)) {
      throw new Error('角色变体图片文件缺失，无法派生新角色项目。')
    }

    const derivedName = newName?.trim() || `${srcManifest.name} · ${target.label}`
    const created = createProject({
      id: sanitizeId(`${srcManifest.id}_${target.id}`),
      name: derivedName,
      tags: Array.from(new Set([...(srcManifest.tags || []), target.label])),
      config: {
        ...srcManifest.config,
        prompt: `${srcManifest.config.prompt} (${target.label}: ${target.prompt})`.trim(),
      },
      bible: srcManifest.bible
        ? {
            ...srcManifest.bible,
            name: derivedName,
          }
        : null,
      chromaHex: srcManifest.chromaHex,
      processConfig: srcManifest.processConfig,
      pinnedActions: srcManifest.pinnedActions,
      actionFps: srcManifest.actionFps,
    })

    const variantDataUrl = `data:image/png;base64,${fs.readFileSync(variantPath).toString('base64')}`
    saveProjectMaster(created.id, {
      imageDataUrl: variantDataUrl,
      previewDataUrl: variantDataUrl,
      label: `派生自 ${srcManifest.name} (${target.label})`,
      skipHistory: true,
    })
    return saveProjectAnchor(created.id, {
      direction: 'S',
      imageDataUrl: variantDataUrl,
      skipHistory: true,
    })
  }

  // --- History Restore & Delete ---

  const restoreHistorySnapshot = (id: string, snapshotId: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const snap = manifest.history.find((h) => h.id === snapshotId)
    if (!snap) throw new Error(`未找到历史快照：${snapshotId}`)

    const currentActiveId = getActiveVersionIdForSlot(
      manifest,
      snap.kind,
      snap.actionType,
      snap.direction
    )
    if (currentActiveId === snap.id) {
      return manifest
    }
    const hasTrackedActive = Boolean(
      currentActiveId && manifest.history.some((h) => h.id === currentActiveId)
    )

    const safeSnapId = sanitizeId(snap.id, 'snap')
    const snapDir = assertInsideDir(dir, path.join(dir, 'history', safeSnapId))
    const ctx = snap.context

    if (snap.kind === 'turnaround_batch') {
      const anchorsSrcDir = path.join(snapDir, 'anchors')
      if (!fs.existsSync(anchorsSrcDir)) {
        throw new Error('历史转向批次文件已损坏或缺失。')
      }
      if (hasTrackedActive) {
        syncActiveVersionSnapshotInPlace(dir, manifest, currentActiveId!)
      } else {
        archiveTurnaroundBatchInManifest(dir, manifest)
      }

      const dirsToRestore = snap.directions?.length ? snap.directions : [...DIRECTIONS_8]
      if (!manifest.assets.anchorChroma) manifest.assets.anchorChroma = {}
      if (!manifest.assets.bakedAnchors) manifest.assets.bakedAnchors = {}
      if (!manifest.calibrations) manifest.calibrations = createEmptyCalibrationMap()
      if (!manifest.calibrations.anchors) manifest.calibrations.anchors = {}

      for (const d of dirsToRestore) {
        const srcPng = path.join(anchorsSrcDir, `${d}.png`)
        if (!fs.existsSync(srcPng)) continue
        const rel = `anchors/${d}.png`
        const dstAbs = assertInsideDir(dir, path.join(dir, rel))
        fs.mkdirSync(path.dirname(dstAbs), { recursive: true })
        const rawBuf = fs.readFileSync(srcPng)
        fs.writeFileSync(dstAbs, rawBuf)
        manifest.assets.anchors[d] = rel
        manifest.assets.anchorChroma[d] =
          ctx?.anchorChroma?.[d] ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')

        const srcBaked = path.join(snapDir, 'baked', `${d}.png`)
        if (fs.existsSync(srcBaked)) {
          const bRel = `baked/anchors/${d}.png`
          const bAbs = assertInsideDir(dir, path.join(dir, bRel))
          fs.mkdirSync(path.dirname(bAbs), { recursive: true })
          fs.copyFileSync(srcBaked, bAbs)
          const savedBakedMeta = ctx?.anchorBakedMeta?.[d]
          manifest.assets.bakedAnchors[d] = {
            file: bRel,
            processHash: savedBakedMeta?.processHash || snap.bakedProcessHash || '',
            frameSize:
              savedBakedMeta?.frameSize || snap.bakedFrameSize || manifest.processConfig.targetSize,
          }
        } else {
          delete manifest.assets.bakedAnchors[d]
        }

        if (ctx?.anchorCalibrations?.[d]) {
          manifest.calibrations.anchors[d] = ctx.anchorCalibrations[d]
        } else {
          delete manifest.calibrations.anchors[d]
        }
      }

      const srcSheet = path.join(snapDir, 'turnaround.png')
      if (fs.existsSync(srcSheet)) {
        fs.copyFileSync(srcSheet, path.join(dir, 'turnaround.png'))
        manifest.assets.hasTurnaround = true
      }
      if (ctx?.backBiblePatch && manifest.bible) {
        if (ctx.backBiblePatch.backDesign !== undefined) {
          manifest.bible.backDesign = ctx.backBiblePatch.backDesign
        }
        if (ctx.backBiblePatch.outfitDetails !== undefined) {
          manifest.bible.outfitDetails = ctx.backBiblePatch.outfitDetails
        }
      }
      if (ctx?.configPatch) {
        manifest.config = { ...manifest.config, ...ctx.configPatch }
      }
      setActiveVersionIdForSlot(manifest, 'turnaround_batch', snap.id)
      return writeManifestToDir(dir, manifest)
    }

    if (snap.kind === 'action_batch' && snap.actionType) {
      const dirsSrc = path.join(snapDir, 'dirs')
      if (!fs.existsSync(dirsSrc)) {
        throw new Error('历史动作批次文件已损坏或缺失。')
      }
      const act = snap.actionType
      const actSeg = sanitizeActionSegment(act)

      if (hasTrackedActive) {
        syncActiveVersionSnapshotInPlace(dir, manifest, currentActiveId!)
      } else {
        archiveActionBatchInManifest(dir, manifest, act)
      }

      const dirsToRestore = snap.directions?.length ? snap.directions : [...DIRECTIONS_8]
      if (!manifest.assets.actions[act]) manifest.assets.actions[act] = {}
      if (!manifest.assets.overrides[act]) manifest.assets.overrides[act] = {}
      if (!manifest.calibrations) manifest.calibrations = createEmptyCalibrationMap()
      if (!manifest.calibrations.actions) manifest.calibrations.actions = {}
      manifest.calibrations.actions[act] = {}
      if (!manifest.actionOffsets) manifest.actionOffsets = {}
      manifest.actionOffsets[act] = {}

      for (const d of dirsToRestore) {
        const srcStrip = path.join(dirsSrc, `${d}_strip.png`)
        if (!fs.existsSync(srcStrip)) continue
        const stripRel = `actions/${actSeg}/${d}_strip.png`
        const videoRel = `actions/${actSeg}/${d}_raw.mp4`
        const stripAbs = assertInsideDir(dir, path.join(dir, stripRel))
        const videoAbs = assertInsideDir(dir, path.join(dir, videoRel))
        fs.mkdirSync(path.dirname(stripAbs), { recursive: true })
        const rawBuf = fs.readFileSync(srcStrip)
        fs.writeFileSync(stripAbs, rawBuf)

        const dMeta = ctx?.dirMeta?.[d]
        const srcMp4 = path.join(dirsSrc, `${d}_raw.mp4`)
        let restoredVideo: string | undefined
        if (fs.existsSync(srcMp4)) {
          fs.copyFileSync(srcMp4, videoAbs)
          restoredVideo = videoRel
        } else if (fs.existsSync(videoAbs)) {
          // Avoid leaking stale MP4 from another engine onto a non-video NB3 Take
          try {
            fs.unlinkSync(videoAbs)
          } catch {
            // ignore
          }
        }

        const srcBaked = path.join(snapDir, 'baked', `${d}_baked.png`)
        let restoredBakedRel: string | undefined
        if (fs.existsSync(srcBaked) && dMeta?.bakedProcessHash) {
          restoredBakedRel = `baked/actions/${actSeg}/${d}_baked.png`
          const bakedAbs = assertInsideDir(dir, path.join(dir, restoredBakedRel))
          fs.mkdirSync(path.dirname(bakedAbs), { recursive: true })
          fs.copyFileSync(srcBaked, bakedAbs)
        }

        const resolvedChroma =
          dMeta?.chromaHex ??
          snap.chromaHex ??
          detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
        manifest.assets.actions[act][d] = {
          file: stripRel,
          cols: dMeta?.cols ?? snap.cols ?? 8,
          rows: dMeta?.rows ?? snap.rows ?? 1,
          frameCount: dMeta?.frameCount ?? snap.frameCount ?? 8,
          videoFile: restoredVideo,
          startNorm: dMeta?.startNorm,
          periodNorm: dMeta?.periodNorm,
          chromaHex: resolvedChroma,
          walkEngine: dMeta?.walkEngine ?? snap.walkEngine,
          videoResolution: dMeta?.videoResolution ?? snap.videoResolution,
          bakedFile: restoredBakedRel,
          bakedProcessHash: restoredBakedRel ? dMeta?.bakedProcessHash : undefined,
          bakedFrameSize: restoredBakedRel ? dMeta?.bakedFrameSize : undefined,
        }

        // Restore per-dir overrides
        const ovSrcDir = path.join(snapDir, 'overrides', d)
        manifest.assets.overrides[act][d] = {}
        if (fs.existsSync(ovSrcDir)) {
          for (const fname of fs.readdirSync(ovSrcDir)) {
            const m = /^f(\d+)\.png$/.exec(fname)
            if (!m) continue
            const fIdx = Number(m[1])
            const ovRel = `actions/${actSeg}/overrides/${d}_f${fIdx}.png`
            const ovAbs = assertInsideDir(dir, path.join(dir, ovRel))
            fs.mkdirSync(path.dirname(ovAbs), { recursive: true })
            fs.copyFileSync(path.join(ovSrcDir, fname), ovAbs)
            manifest.assets.overrides[act][d]![fIdx] = ovRel
          }
        }

        if (ctx?.actionCalibrations?.[d]) {
          manifest.calibrations.actions[act]![d] = ctx.actionCalibrations[d]
        }
        if (ctx?.actionOffsets?.[d]) {
          manifest.actionOffsets[act]![d] = ctx.actionOffsets[d]
        }
      }

      // Restore batch-level workflow context so downstream generation/editing continues seamlessly!
      if (snap.walkEngine) manifest.config.walkEngine = snap.walkEngine
      if (snap.videoResolution) manifest.config.videoResolution = snap.videoResolution
      if (snap.frameCount === 4 || snap.frameCount === 6 || snap.frameCount === 8) {
        manifest.config.walkFrameCount = snap.frameCount
      }
      if (ctx?.actionFps) manifest.actionFps[act] = ctx.actionFps
      if (ctx?.actionCanvasScale) {
        manifest.config.actionCanvasScales = {
          ...(manifest.config.actionCanvasScales || {}),
          [act]: ctx.actionCanvasScale,
        }
      }
      if (ctx?.choreography) {
        manifest.config.actionChoreographies = {
          ...(manifest.config.actionChoreographies || {}),
          [act]: ctx.choreography,
        }
      }
      if (ctx?.matchAnchorColorDirs && manifest.processConfig) {
        manifest.processConfig = {
          ...manifest.processConfig,
          matchAnchorColorDirs: { ...ctx.matchAnchorColorDirs },
        }
      }
      setActiveVersionIdForSlot(manifest, 'action_batch', snap.id, act)
      return writeManifestToDir(dir, manifest)
    }

    const payloadPng = path.join(snapDir, 'payload.png')
    const payloadMp4 = path.join(snapDir, 'payload.mp4')
    const bakedPng = path.join(snapDir, 'baked.png')
    if (!fs.existsSync(payloadPng)) {
      throw new Error('历史快照文件已损坏或缺失。')
    }

    if (snap.kind === 'master') {
      const masterPath = path.join(dir, 'master.png')
      if (hasTrackedActive) {
        syncActiveVersionSnapshotInPlace(dir, manifest, currentActiveId!)
      } else if (fs.existsSync(masterPath)) {
        const curBakedAbs = manifest.assets.bakedMaster?.file
          ? assertInsideDir(dir, path.join(dir, manifest.assets.bakedMaster.file))
          : undefined
        createHistorySnapshot(dir, manifest, {
          kind: 'master',
          label: manifest.bible?.name ? `正面定妆 · ${manifest.bible.name}` : '正面定妆版本',
          sourcePngPath: masterPath,
          sourceBakedPngPath: curBakedAbs,
          bakedProcessHash: manifest.assets.bakedMaster?.processHash,
          bakedFrameSize: manifest.assets.bakedMaster?.frameSize,
          context: {
            masterInteractionId: manifest.masterInteractionId,
            bible: manifest.bible,
            chromaHex: manifest.chromaHex,
            masterCalibration: manifest.calibrations?.master,
            configPatch: {
              prompt: manifest.config.prompt,
              style: manifest.config.style,
              perspective: manifest.config.perspective,
              sourceRenderMode: manifest.config.sourceRenderMode,
            },
          },
        })
      }
      const rawBuf = fs.readFileSync(payloadPng)
      fs.writeFileSync(masterPath, rawBuf)
      if (fs.existsSync(bakedPng) && snap.bakedProcessHash) {
        const bRel = 'baked/master.png'
        const bAbs = assertInsideDir(dir, path.join(dir, bRel))
        fs.mkdirSync(path.dirname(bAbs), { recursive: true })
        fs.copyFileSync(bakedPng, bAbs)
        fs.copyFileSync(bakedPng, path.join(dir, 'preview.png'))
        manifest.assets.bakedMaster = {
          file: bRel,
          processHash: snap.bakedProcessHash,
          frameSize: snap.bakedFrameSize || manifest.processConfig.targetSize,
        }
      } else {
        fs.writeFileSync(path.join(dir, 'preview.png'), rawBuf)
        delete manifest.assets.bakedMaster
      }
      // Keep Step 2 South anchor synchronized with restored master portrait
      const southAnchorRel = 'anchors/S.png'
      const southAnchorAbs = assertInsideDir(dir, path.join(dir, southAnchorRel))
      fs.mkdirSync(path.dirname(southAnchorAbs), { recursive: true })
      fs.writeFileSync(southAnchorAbs, rawBuf)
      manifest.assets.anchors.S = southAnchorRel
      if (!manifest.assets.anchorChroma) manifest.assets.anchorChroma = {}
      manifest.assets.anchorChroma.S =
        snap.chromaHex ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
      manifest.assets.hasMaster = true

      // Restore full Master workflow context (bible, interaction chain, chromaHex, calibration, prompt/style)!
      if (ctx?.masterInteractionId !== undefined) {
        manifest.masterInteractionId = ctx.masterInteractionId
      }
      if (ctx?.bible) manifest.bible = ctx.bible
      if (ctx?.chromaHex) manifest.chromaHex = ctx.chromaHex
      if (ctx?.configPatch) {
        manifest.config = { ...manifest.config, ...ctx.configPatch }
      }
      if (!manifest.calibrations) manifest.calibrations = createEmptyCalibrationMap()
      if (ctx?.masterCalibration) {
        manifest.calibrations.master = ctx.masterCalibration
        manifest.calibrations.anchors.S = ctx.masterCalibration
      } else {
        delete manifest.calibrations.master
        if (manifest.calibrations.anchors) delete manifest.calibrations.anchors.S
      }
    } else if (snap.kind === 'anchor' && snap.direction) {
      const dirCode = assertValidDirection(snap.direction)
      const rel = `anchors/${dirCode}.png`
      const absPath = assertInsideDir(dir, path.join(dir, rel))
      if (hasTrackedActive) {
        syncActiveVersionSnapshotInPlace(dir, manifest, currentActiveId!)
      } else if (fs.existsSync(absPath)) {
        const curBaked = manifest.assets.bakedAnchors?.[dirCode]
        const curBakedAbs = curBaked?.file
          ? assertInsideDir(dir, path.join(dir, curBaked.file))
          : undefined
        createHistorySnapshot(dir, manifest, {
          kind: 'anchor',
          direction: dirCode,
          label: `${dirCode} 方向锚点`,
          sourcePngPath: absPath,
          sourceBakedPngPath: curBakedAbs,
          bakedProcessHash: curBaked?.processHash,
          bakedFrameSize: curBaked?.frameSize,
          chromaHex: manifest.assets.anchorChroma?.[dirCode],
          context: {
            anchorCalibration: manifest.calibrations?.anchors?.[dirCode],
            backBiblePatch:
              dirCode === 'N' && manifest.bible
                ? {
                    backDesign: manifest.bible.backDesign,
                    outfitDetails: manifest.bible.outfitDetails,
                  }
                : undefined,
          },
        })
      }
      fs.mkdirSync(path.dirname(absPath), { recursive: true })
      const rawBuf = fs.readFileSync(payloadPng)
      fs.writeFileSync(absPath, rawBuf)
      manifest.assets.anchors[dirCode] = rel
      if (!manifest.assets.anchorChroma) manifest.assets.anchorChroma = {}
      manifest.assets.anchorChroma[dirCode] =
        snap.chromaHex ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
      if (!manifest.assets.bakedAnchors) manifest.assets.bakedAnchors = {}
      if (fs.existsSync(bakedPng) && snap.bakedProcessHash) {
        const bRel = `baked/anchors/${dirCode}.png`
        const bAbs = assertInsideDir(dir, path.join(dir, bRel))
        fs.mkdirSync(path.dirname(bAbs), { recursive: true })
        fs.copyFileSync(bakedPng, bAbs)
        manifest.assets.bakedAnchors[dirCode] = {
          file: bRel,
          processHash: snap.bakedProcessHash,
          frameSize: snap.bakedFrameSize || manifest.processConfig.targetSize,
        }
      } else {
        delete manifest.assets.bakedAnchors[dirCode]
      }
      if (!manifest.calibrations) manifest.calibrations = createEmptyCalibrationMap()
      if (ctx?.anchorCalibration) {
        manifest.calibrations.anchors[dirCode] = ctx.anchorCalibration
      } else if (manifest.calibrations.anchors) {
        delete manifest.calibrations.anchors[dirCode]
      }
      if (dirCode === 'N' && ctx?.backBiblePatch && manifest.bible) {
        if (ctx.backBiblePatch.backDesign !== undefined) {
          manifest.bible.backDesign = ctx.backBiblePatch.backDesign
        }
        if (ctx.backBiblePatch.outfitDetails !== undefined) {
          manifest.bible.outfitDetails = ctx.backBiblePatch.outfitDetails
        }
      }
    } else if (snap.kind === 'action_dir' && snap.actionType && snap.direction) {
      const dirCode = assertValidDirection(snap.direction)
      const act = snap.actionType
      const actSeg = sanitizeActionSegment(act)
      const stripRel = `actions/${actSeg}/${dirCode}_strip.png`
      const videoRel = `actions/${actSeg}/${dirCode}_raw.mp4`
      const stripAbs = assertInsideDir(dir, path.join(dir, stripRel))
      const videoAbs = assertInsideDir(dir, path.join(dir, videoRel))
      const prevRef = manifest.assets.actions[act]?.[dirCode]

      if (hasTrackedActive) {
        syncActiveVersionSnapshotInPlace(dir, manifest, currentActiveId!)
      } else if (fs.existsSync(stripAbs)) {
        const curBakedAbs = prevRef?.bakedFile
          ? assertInsideDir(dir, path.join(dir, prevRef.bakedFile))
          : undefined
        createHistorySnapshot(dir, manifest, {
          kind: 'action_dir',
          actionType: act,
          direction: dirCode,
          cols: prevRef?.cols ?? snap.cols ?? 8,
          rows: prevRef?.rows ?? snap.rows ?? 1,
          frameCount: prevRef?.frameCount ?? snap.frameCount ?? 8,
          label: `${act} · ${dirCode} (${prevRef?.walkEngine === 'nb3_mocap_strip' ? 'NB3 动捕' : 'AI 视频'})`,
          sourcePngPath: stripAbs,
          sourceVideoPath: fs.existsSync(videoAbs) ? videoAbs : undefined,
          sourceBakedPngPath: curBakedAbs,
          bakedProcessHash: prevRef?.bakedProcessHash,
          bakedFrameSize: prevRef?.bakedFrameSize,
          sourceOverrideFiles: manifest.assets.overrides?.[act]?.[dirCode],
          chromaHex: prevRef?.chromaHex,
          walkEngine: prevRef?.walkEngine,
          videoResolution: prevRef?.videoResolution,
          context: {
            startNorm: prevRef?.startNorm,
            periodNorm: prevRef?.periodNorm,
            actionCalibration: manifest.calibrations?.actions?.[act]?.[dirCode],
            dirOffsets: manifest.actionOffsets?.[act]?.[dirCode],
            matchAnchorColorDirs: manifest.processConfig?.matchAnchorColorDirs
              ? { [dirCode]: Boolean(manifest.processConfig.matchAnchorColorDirs[dirCode]) }
              : undefined,
          },
        })
      }

      fs.mkdirSync(path.dirname(stripAbs), { recursive: true })
      const rawBuf = fs.readFileSync(payloadPng)
      fs.writeFileSync(stripAbs, rawBuf)
      let restoredVideo: string | undefined
      if (fs.existsSync(payloadMp4)) {
        fs.copyFileSync(payloadMp4, videoAbs)
        restoredVideo = videoRel
      } else if (fs.existsSync(videoAbs)) {
        try {
          fs.unlinkSync(videoAbs)
        } catch {
          // ignore
        }
      }
      let restoredBakedRel: string | undefined
      if (fs.existsSync(bakedPng) && snap.bakedProcessHash) {
        restoredBakedRel = `baked/actions/${actSeg}/${dirCode}_baked.png`
        const bAbs = assertInsideDir(dir, path.join(dir, restoredBakedRel))
        fs.mkdirSync(path.dirname(bAbs), { recursive: true })
        fs.copyFileSync(bakedPng, bAbs)
      }
      if (!manifest.assets.actions[act]) manifest.assets.actions[act] = {}
      const resolvedChroma =
        snap.chromaHex ?? detectPngChromaSource(rawBuf, manifest.chromaHex || '#FF00FF')
      manifest.assets.actions[act][dirCode] = {
        file: stripRel,
        cols: snap.cols ?? prevRef?.cols ?? 8,
        rows: snap.rows ?? prevRef?.rows ?? 1,
        frameCount: snap.frameCount ?? prevRef?.frameCount ?? 8,
        videoFile: restoredVideo,
        startNorm: ctx?.startNorm,
        periodNorm: ctx?.periodNorm,
        chromaHex: resolvedChroma,
        walkEngine: snap.walkEngine ?? prevRef?.walkEngine,
        videoResolution: snap.videoResolution ?? prevRef?.videoResolution,
        bakedFile: restoredBakedRel,
        bakedProcessHash: restoredBakedRel ? snap.bakedProcessHash : undefined,
        bakedFrameSize: restoredBakedRel ? snap.bakedFrameSize : undefined,
      }

      // Restore per-dir overrides if snap had them
      const ovSrcDir = path.join(snapDir, 'overrides')
      if (!manifest.assets.overrides[act]) manifest.assets.overrides[act] = {}
      manifest.assets.overrides[act][dirCode] = {}
      if (fs.existsSync(ovSrcDir)) {
        for (const fname of fs.readdirSync(ovSrcDir)) {
          const m = /^f(\d+)\.png$/.exec(fname)
          if (!m) continue
          const fIdx = Number(m[1])
          const ovRel = `actions/${actSeg}/overrides/${dirCode}_f${fIdx}.png`
          const ovAbs = assertInsideDir(dir, path.join(dir, ovRel))
          fs.mkdirSync(path.dirname(ovAbs), { recursive: true })
          fs.copyFileSync(path.join(ovSrcDir, fname), ovAbs)
          manifest.assets.overrides[act][dirCode]![fIdx] = ovRel
        }
      }

      // Restore per-dir calibration, offsets & brightness toggle!
      if (!manifest.calibrations) manifest.calibrations = createEmptyCalibrationMap()
      if (!manifest.calibrations.actions[act]) manifest.calibrations.actions[act] = {}
      if (ctx?.actionCalibration) {
        manifest.calibrations.actions[act]![dirCode] = ctx.actionCalibration
      } else {
        delete manifest.calibrations.actions[act]![dirCode]
      }
      if (!manifest.actionOffsets) manifest.actionOffsets = {}
      if (!manifest.actionOffsets[act]) manifest.actionOffsets[act] = {}
      if (ctx?.dirOffsets) {
        manifest.actionOffsets[act]![dirCode] = ctx.dirOffsets
      } else {
        delete manifest.actionOffsets[act]![dirCode]
      }
      if (ctx?.matchAnchorColorDirs && dirCode in ctx.matchAnchorColorDirs && manifest.processConfig) {
        manifest.processConfig = {
          ...manifest.processConfig,
          matchAnchorColorDirs: {
            ...(manifest.processConfig.matchAnchorColorDirs || {}),
            [dirCode]: Boolean(ctx.matchAnchorColorDirs[dirCode]),
          },
        }
      }
    }

    setActiveVersionIdForSlot(manifest, snap.kind, snap.id, snap.actionType, snap.direction)
    return writeManifestToDir(dir, manifest)
  }

  const createManualMasterSnapshot = (id: string, label?: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    const masterPath = path.join(dir, 'master.png')
    if (!fs.existsSync(masterPath)) {
      throw new Error('当前角色尚未生成正面定妆图，无法创建手动留档。')
    }
    const bakedMasterAbs = manifest.assets.bakedMaster?.file
      ? assertInsideDir(dir, path.join(dir, manifest.assets.bakedMaster.file))
      : undefined
    const created = createHistorySnapshot(dir, manifest, {
      kind: 'master',
      label: label?.trim() || '手动快照 · 正面定妆',
      sourcePngPath: masterPath,
      sourceBakedPngPath: bakedMasterAbs,
      bakedProcessHash: manifest.assets.bakedMaster?.processHash,
      bakedFrameSize: manifest.assets.bakedMaster?.frameSize,
      context: {
        masterInteractionId: manifest.masterInteractionId,
        bible: manifest.bible,
        chromaHex: manifest.chromaHex,
        masterCalibration: manifest.calibrations?.master,
        configPatch: {
          prompt: manifest.config.prompt,
          style: manifest.config.style,
          perspective: manifest.config.perspective,
          sourceRenderMode: manifest.config.sourceRenderMode,
        },
      },
    })
    if (created) setActiveVersionIdForSlot(manifest, 'master', created.id)
    return writeManifestToDir(dir, manifest)
  }

  const deleteHistorySnapshot = (id: string, snapshotId: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    const target = manifest.history.find((h) => h.id === snapshotId)
    if (target && isActiveHistoryEntry(manifest, target)) {
      throw new Error('当前正在使用的版本不能删除，请先切换到其他版本后再删除。')
    }

    manifest.history = manifest.history.filter((h) => h.id !== snapshotId)
    try {
      const snapDir = assertInsideDir(dir, path.join(dir, 'history', sanitizeId(snapshotId, 'snap')))
      if (fs.existsSync(snapDir)) fs.rmSync(snapDir, { recursive: true, force: true })
    } catch {
      // ignore missing dir
    }
    return writeManifestToDir(dir, manifest)
  }

  // --- Safe Binary Asset Reader (for GET /api/projects/:id/asset/*) ---

  const resolveProjectAssetFile = (
    id: string,
    relativeAssetPath: string
  ): { absPath: string; mimeType: string } | null => {
    const { dir } = getProjectDir(id)
    const normalized = relativeAssetPath.replace(/^\/+/, '')
    if (!normalized || normalized.includes('..') || normalized.includes('\\')) return null
    const absPath = assertInsideDir(dir, path.join(dir, normalized))
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null
    const lower = absPath.toLowerCase()
    const mimeType = lower.endsWith('.mp4')
      ? 'video/mp4'
      : lower.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'image/png'
    return { absPath, mimeType }
  }

  // --- One-Click Local Game Engine Sync Export ---

  const syncExportToDisk = (params: {
    projectId?: string | null
    targetDir: string
    createSubfolder: boolean
    subfolderSlug: string
    files: SyncExportFilePayload[]
  }): SyncExportResult => {
    const baseDir = validateSyncTargetDir(params.targetDir)
    const safeSlug = sanitizeSubfolderSlug(params.subfolderSlug || params.projectId || 'pixel_hero')
    const outputDir = params.createSubfolder
      ? assertInsideDir(baseDir, path.join(baseDir, safeSlug))
      : baseDir

    if (!Array.isArray(params.files) || params.files.length === 0) {
      throw new Error('没有可同步导出的文件。')
    }

    fs.mkdirSync(outputDir, { recursive: true })
    const writtenFiles: { relativePath: string; bytes: number }[] = []

    for (const f of params.files) {
      const rel = f.relativePath.replace(/^\/+/, '').replace(/\\/g, '/')
      if (!rel || rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
        throw new Error(`非法导出子路径：${f.relativePath}`)
      }
      const absTarget = assertInsideDir(outputDir, path.join(outputDir, rel))
      const buf =
        f.encoding === 'base64' ? decodeDataUrlOrBase64(f.content) : Buffer.from(f.content, 'utf8')
      atomicWriteFile(absTarget, buf)
      writtenFiles.push({ relativePath: rel, bytes: buf.length })
    }

    const syncedAt = new Date().toISOString()

    // Record sync timestamp & destination back onto the character manifest if saved
    if (params.projectId) {
      try {
        const { dir } = getProjectDir(params.projectId)
        const m = readManifestFromDir(dir)
        if (m) {
          m.lastSyncedAt = syncedAt
          m.lastSyncedDir = outputDir
          writeManifestToDir(dir, m)
        }
      } catch {
        // Non-fatal if exporting directly from an unsaved demo preset
      }
    }

    return {
      ok: true,
      outputDir,
      writtenFiles,
      syncedAt,
    }
  }

  return {
    getStudioConfig,
    updateStudioConfig,
    listProjects,
    createProject,
    loadProject,
    updateProjectMetadata,
    duplicateProject,
    deleteProject,
    saveProjectMaster,
    saveProjectTurnaround,
    saveProjectAnchor,
    saveProjectActionDir,
    saveBakedAsset,
    saveProjectOverride,
    saveProjectVariant,
    deleteProjectVariant,
    forkVariantToProject,
    createManualMasterSnapshot,
    createTurnaroundBatchSnapshot,
    createActionBatchSnapshot,
    toggleHistoryStar,
    restoreHistorySnapshot,
    deleteHistorySnapshot,
    resolveProjectAssetFile,
    syncExportToDisk,
    saveBundleAuditSheetPng,
    resolveBundleAuditSheetPath,
  }
}

// Default singleton backed by `<repo>/projects/`
const defaultStore = createProjectStore()

export const getStudioConfig = defaultStore.getStudioConfig
export const updateStudioConfig = defaultStore.updateStudioConfig
export const listProjects = defaultStore.listProjects
export const createProject = defaultStore.createProject
export const loadProject = defaultStore.loadProject
export const updateProjectMetadata = defaultStore.updateProjectMetadata
export const duplicateProject = defaultStore.duplicateProject
export const deleteProject = defaultStore.deleteProject
export const saveProjectMaster = defaultStore.saveProjectMaster
export const saveProjectTurnaround = defaultStore.saveProjectTurnaround
export const saveProjectAnchor = defaultStore.saveProjectAnchor
export const saveProjectActionDir = defaultStore.saveProjectActionDir
export const saveBakedAsset = defaultStore.saveBakedAsset
export const saveProjectOverride = defaultStore.saveProjectOverride
export const saveProjectVariant = defaultStore.saveProjectVariant
export const deleteProjectVariant = defaultStore.deleteProjectVariant
export const forkVariantToProject = defaultStore.forkVariantToProject
export const createManualMasterSnapshot = defaultStore.createManualMasterSnapshot
export const createTurnaroundBatchSnapshot = defaultStore.createTurnaroundBatchSnapshot
export const createActionBatchSnapshot = defaultStore.createActionBatchSnapshot
export const toggleHistoryStar = defaultStore.toggleHistoryStar
export const restoreHistorySnapshot = defaultStore.restoreHistorySnapshot
export const deleteHistorySnapshot = defaultStore.deleteHistorySnapshot
export const resolveProjectAssetFile = defaultStore.resolveProjectAssetFile
export const syncExportToDisk = defaultStore.syncExportToDisk
export const saveBundleAuditSheetPng = defaultStore.saveBundleAuditSheetPng
export const resolveBundleAuditSheetPath = defaultStore.resolveBundleAuditSheetPath
