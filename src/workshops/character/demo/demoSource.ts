/**
 * Pure-browser Demo Mode Data Source (`/demo/character/*`).
 * Converts pre-generated real AI demo suites (`/demo/<id>/manifest.json`) OR procedural
 * fallback suites (`generateDemoPack`) into an exact isomorphic `CharacterView` + decoded
 * raw `PixelBuffer` bundle so all 5 steps (Master / Anchors / Actions / Refine / Playtest)
 * and Export run through the exact same components as server-backed characters.
 */

import {
  CANONICAL_5,
  CORE_STUDIO_ACTION_FPS,
  CORE_STUDIO_ACTIONS,
  createEmptyCalibrationMap,
  DIRECTIONS_8,
  type ActionType,
  type AssetChromaSource,
  type CharacterConfig,
  type Direction8,
  type MasterEntryAuditReport,
  type PixelProcessConfig,
} from '@shared/types'
import {
  actionBatchSlot,
  actionDirSlot,
  anchorsBatchSlot,
  anchorSlot,
  masterSlot,
  summarizeCharacterProgress,
  type CharacterActionDirAssetView,
  type CharacterAnchorAssetView,
  type CharacterVersionInfo,
  type CharacterView,
} from '@shared/character'
import {
  composeSpriteSheet,
  getOpaqueBBox,
  hasNativeTransparentBorder,
  type PixelBuffer,
} from '@shared/pixelCore'
import {
  loadRealAiDemoSuite,
  REAL_AI_DEMO_IDS,
  type LoadedDemoSuite,
} from '@/lib/demoAssetLoader'
import { DEMO_PRESETS, generateDemoPack, type DemoPreset } from '@/lib/demoSprites'
import { pixelBufferToDataUrl } from '@/lib/pixelEngine'
import { buildDemoProcessConfig } from '../constants'
import type { DemoLocalEdits } from './demoStore'

export interface DemoCharacterBundle {
  preset: DemoPreset
  view: CharacterView
  rawMasterBuf: PixelBuffer
  rawAnchors: Partial<Record<Direction8, PixelBuffer>>
  rawActionFrames: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>>
}

export interface BuildDemoCharacterViewInput {
  preset: DemoPreset
  loadedSuite?: LoadedDemoSuite | null
  /** Optional procedural buffers when `loadedSuite` is null (also used by Node unit tests) */
  proceduralPack?: {
    chromaHex?: '#FF00FF' | '#00FF00' | '#00FFFF'
    rawMaster: PixelBuffer
    rawAnchors: Record<Direction8, PixelBuffer>
    rawWalkFrames: Record<Direction8, PixelBuffer[]>
  } | null
  /** Optional URL resolver for buffers (defaults to `pixelBufferToDataUrl` in browser, placeholder in Node tests) */
  bufferToUrl?: (buf: PixelBuffer, key: string) => string
  edits?: DemoLocalEdits | null
}

function defaultBufferToUrl(buf: PixelBuffer, key: string): string {
  if (typeof document !== 'undefined') {
    return pixelBufferToDataUrl(buf)
  }
  return `demo://${key}`
}

/**
 * Pure deterministic converter turning either a real pre-generated Gemini showcase suite
 * or a procedural `DemoPreset` pack into a server-isomorphic `CharacterView` + raw buffers.
 */
export function buildDemoCharacterBundle(input: BuildDemoCharacterViewInput): DemoCharacterBundle {
  const { preset, loadedSuite, edits } = input
  const bufferToUrl = input.bufferToUrl ?? defaultBufferToUrl

  const now = loadedSuite?.manifest.generatedAt || '2026-01-01T00:00:00.000Z'
  const charId = `demo:${preset.id}`

  let chromaHex = loadedSuite?.manifest.chromaHex ?? preset.bible.recommendedChromaHex
  let rawMasterBuf: PixelBuffer
  let masterUrl: string
  let rawAnchors: Partial<Record<Direction8, PixelBuffer>> = {}
  let anchorUrls: Partial<Record<Direction8, string>> = {}
  let rawWalkFrames: Partial<Record<Direction8, PixelBuffer[]>> = {}
  let walkStripUrls: Partial<
    Record<Direction8, { url: string; cols: number; rows: number; frameCount: number }>
  > = {}
  let baseConfig: CharacterConfig

  if (loadedSuite) {
    const manifest = loadedSuite.manifest
    chromaHex = manifest.chromaHex
    rawMasterBuf = loadedSuite.rawMasterBuf
    masterUrl = loadedSuite.rawMasterDataUrl
    rawAnchors = { ...loadedSuite.rawAnchors }
    anchorUrls = { ...loadedSuite.rawAnchorsDataUrl }
    rawWalkFrames = { ...loadedSuite.rawWalkFrames }

    const basePath = `/demo/${manifest.id}`
    for (const dir of DIRECTIONS_8) {
      const stripMeta = manifest.files.actionStrips[dir]
      const frames = rawWalkFrames[dir]
      if (stripMeta && frames && frames.length > 0) {
        walkStripUrls[dir] = {
          url: `${basePath}/${stripMeta.file}`,
          cols: stripMeta.cols,
          rows: stripMeta.rows,
          frameCount: stripMeta.frameCount,
        }
      }
    }
    baseConfig = {
      ...manifest.config,
      prompt: manifest.config.prompt || preset.prompt,
      spriteSize: manifest.config.spriteSize || preset.recommendedSize,
      actionFrameCount: manifest.config.actionFrameCount || preset.recommendedFrames,
      scaleClass: manifest.config.scaleClass || 'standard',
      heightScale: manifest.config.heightScale ?? 1.0,
    }
  } else {
    const pack =
      input.proceduralPack ??
      generateDemoPack(preset.id, preset.recommendedFrames, preset.recommendedSize)
    chromaHex =
      ('chromaHex' in pack && pack.chromaHex ? pack.chromaHex : null) ??
      preset.bible.recommendedChromaHex
    rawMasterBuf = pack.rawMaster
    masterUrl = bufferToUrl(pack.rawMaster, `${preset.id}/master.png`)
    for (const dir of DIRECTIONS_8) {
      rawAnchors[dir] = pack.rawAnchors[dir]
      anchorUrls[dir] = bufferToUrl(pack.rawAnchors[dir], `${preset.id}/anchor_${dir}.png`)
      const frames = pack.rawWalkFrames[dir]
      rawWalkFrames[dir] = frames
      const sheet = composeSpriteSheet([frames])
      walkStripUrls[dir] = {
        url: bufferToUrl(sheet, `${preset.id}/walk_${dir}.png`),
        cols: frames.length,
        rows: 1,
        frameCount: frames.length,
      }
    }
    baseConfig = {
      prompt: preset.prompt,
      style: preset.style,
      perspective: 'topdown_34',
      spriteSize: preset.recommendedSize,
      directionMode: 'mirror_5',
      actionFrameCount: preset.recommendedFrames,
      actionEngine: preset.recommendedFrames === 8 ? 'video_omni' : 'keyframe_image',
      videoResolution: '720p',
      sourceRenderMode: 'native_pixel',
      useMultiViewVideoRef: true,
      useMotionTemplate: true,
      motionRenderStyle: 'openpose',
      referenceImageDataUrl: null,
      scaleClass: 'standard',
      heightScale: 1.0,
    }
  }

  const baseProcessConfig: PixelProcessConfig = buildDemoProcessConfig(preset.id)
  const resolvedConfig = edits?.config ?? baseConfig
  const resolvedProcessConfig = edits?.processConfig ?? baseProcessConfig
  const resolvedBible = edits?.bible !== undefined ? edits.bible : preset.bible
  const resolvedName = edits?.name ?? resolvedBible?.name ?? preset.title
  const resolvedCalibrations = edits?.calibrations ?? createEmptyCalibrationMap()
  const resolvedOffsets = edits?.actionOffsets ?? {}
  const resolvedFps: Record<ActionType, number> = {
    ...CORE_STUDIO_ACTION_FPS,
    ...(edits?.actionFps ?? {}),
  }

  const masterChroma: AssetChromaSource = hasNativeTransparentBorder(rawMasterBuf)
    ? 'transparent'
    : chromaHex
  const masterVersionId = `demo_${preset.id}_master_v1`
  const anchorsBatchVersionId = `demo_${preset.id}_anchors_batch_v1`
  const walkBatchVersionId = `demo_${preset.id}_walk_batch_v1`

  const versions: CharacterVersionInfo[] = [
    {
      id: masterVersionId,
      slot: masterSlot(),
      number: 1,
      label: `${preset.title} · 演示定妆`,
      createdAt: now,
      starred: true,
      isActive: true,
      chromaSource: masterChroma,
      previewUrl: masterUrl,
      imageUrl: masterUrl,
    },
  ]

  const anchors: Partial<Record<Direction8, CharacterAnchorAssetView>> = {}
  const activeAnchorVersions: Partial<Record<Direction8, string>> = {}
  const anchorBatchMembers: Record<string, string> = {}

  for (const dir of DIRECTIONS_8) {
    const buf = rawAnchors[dir]
    const url = anchorUrls[dir]
    if (!buf || !url) continue
    const vid = `demo_${preset.id}_anchor_${dir}_v1`
    const dirChroma: AssetChromaSource = hasNativeTransparentBorder(buf) ? 'transparent' : chromaHex
    anchors[dir] = {
      direction: dir,
      versionId: vid,
      imageUrl: url,
      previewUrl: url,
      chromaSource: dirChroma,
      createdAt: now,
    }
    activeAnchorVersions[dir] = vid
    anchorBatchMembers[anchorSlot(dir)] = vid
    versions.push({
      id: vid,
      slot: anchorSlot(dir),
      number: 1,
      label: `${dir} 方向锚点`,
      createdAt: now,
      starred: false,
      isActive: true,
      chromaSource: dirChroma,
      previewUrl: url,
      imageUrl: url,
      directions: [dir],
    })
  }

  versions.push({
    id: anchorsBatchVersionId,
    slot: anchorsBatchSlot(),
    number: 1,
    label: '演示 8 向锚点批次',
    createdAt: now,
    starred: true,
    isActive: true,
    members: anchorBatchMembers,
    directions: Object.keys(anchors) as Direction8[],
  })

  const walkActions: Partial<Record<Direction8, CharacterActionDirAssetView>> = {}
  const activeWalkVersions: Partial<Record<Direction8, string>> = {}
  const walkBatchMembers: Record<string, string> = {}

  const walkDirs =
    resolvedConfig.directionMode === 'mirror_5'
      ? (CANONICAL_5.filter((d) => Boolean(rawWalkFrames[d]?.length)) as Direction8[])
      : (DIRECTIONS_8.filter((d) => Boolean(rawWalkFrames[d]?.length)) as Direction8[])

  for (const dir of walkDirs) {
    const frames = rawWalkFrames[dir]
    const strip = walkStripUrls[dir]
    if (!frames || frames.length === 0 || !strip) continue
    const vid = `demo_${preset.id}_walk_${dir}_v1`
    const dirChroma: AssetChromaSource = hasNativeTransparentBorder(frames[0])
      ? 'transparent'
      : chromaHex

    const overrideUrls: Record<number, string> = {}
    if (edits?.frameOverrides) {
      for (const [k, ovBuf] of Object.entries(edits.frameOverrides)) {
        const prefix = `walk:${dir}:`
        if (k.startsWith(prefix)) {
          const idx = Number(k.slice(prefix.length))
          if (Number.isInteger(idx) && idx >= 0) {
            overrideUrls[idx] = bufferToUrl(ovBuf, `${preset.id}/override_${k}.png`)
          }
        }
      }
    }

    walkActions[dir] = {
      actionType: 'walk',
      direction: dir,
      versionId: vid,
      stripUrl: strip.url,
      previewUrl: strip.url,
      cols: strip.cols,
      rows: strip.rows,
      frameCount: strip.frameCount,
      chromaSource: dirChroma,
      actionEngine: resolvedConfig.actionEngine,
      overrideUrls,
      createdAt: now,
    }
    activeWalkVersions[dir] = vid
    walkBatchMembers[actionDirSlot('walk', dir)] = vid
    versions.push({
      id: vid,
      slot: actionDirSlot('walk', dir),
      number: 1,
      label: `行走 · ${dir}`,
      createdAt: now,
      starred: false,
      isActive: true,
      chromaSource: dirChroma,
      previewUrl: strip.url,
      imageUrl: strip.url,
      cols: strip.cols,
      rows: strip.rows,
      frameCount: strip.frameCount,
      actionEngine: resolvedConfig.actionEngine,
      directions: [dir],
    })
  }

  if (Object.keys(walkBatchMembers).length > 0) {
    versions.push({
      id: walkBatchVersionId,
      slot: actionBatchSlot('walk'),
      number: 1,
      label: '演示行走批次',
      createdAt: now,
      starred: true,
      isActive: true,
      members: walkBatchMembers,
      directions: Object.keys(walkActions) as Direction8[],
    })
  }

  const baseView: Omit<CharacterView, 'progress'> = {
    id: charId,
    name: resolvedName,
    tags: ['演示范例', preset.tier === 'hd' ? 'HD-2D' : '经典复古'],
    createdAt: now,
    updatedAt: now,
    isDemo: true,
    config: resolvedConfig,
    bible: resolvedBible,
    chromaHex,
    processConfig: resolvedProcessConfig,
    pinnedActions: [...CORE_STUDIO_ACTIONS],
    actionFps: resolvedFps,
    choreography: {},
    actionOffsets: resolvedOffsets,
    calibrations: resolvedCalibrations,
    masterEntryAudit: edits?.masterEntryAudit ?? null,
    lastQaReport: edits?.lastQaReport ?? null,
    lineage: [],
    master: {
      versionId: masterVersionId,
      imageUrl: masterUrl,
      previewUrl: masterUrl,
      chromaSource: masterChroma,
      createdAt: now,
    },
    portraits: [],
    anchors,
    actions: {
      walk: walkActions,
    },
    variants: [],
    activeVersions: {
      master: masterVersionId,
      portraits: {},
      anchorsBatch: anchorsBatchVersionId,
      anchors: activeAnchorVersions,
      actionBatches: Object.keys(walkBatchMembers).length > 0 ? { walk: walkBatchVersionId } : {},
      actionDirs: { walk: activeWalkVersions },
    },
    versions,
  }

  const view: CharacterView = {
    ...baseView,
    progress: summarizeCharacterProgress(baseView as CharacterView),
  }

  return {
    preset,
    view,
    rawMasterBuf,
    rawAnchors,
    rawActionFrames: {
      walk: rawWalkFrames,
    },
  }
}

/**
 * Pure-browser $0 entry audit for demo mode (checks alpha edges, framing & foot padding locally).
 */
export function runLocalDemoMasterAudit(buf: PixelBuffer): MasterEntryAuditReport {
  const bbox = getOpaqueBBox(buf)
  const totalPixels = Math.max(1, buf.width * buf.height)
  let opaqueCount = 0
  for (let i = 3; i < buf.data.length; i += 4) {
    if (buf.data[i] >= 128) opaqueCount++
  }
  const opaqueFillRatio = opaqueCount / totalPixels
  const touchesTop = bbox ? bbox.minY <= 1 : false
  const touchesBottom = bbox ? bbox.maxY >= buf.height - 2 : false
  const touchesLeft = bbox ? bbox.minX <= 1 : false
  const touchesRight = bbox ? bbox.maxX >= buf.width - 2 : false
  const clipped = touchesTop || touchesBottom || touchesLeft || touchesRight
  const issues: MasterEntryAuditReport['issues'] = []
  if (clipped) {
    issues.push({
      severity: 'major',
      category: 'framing',
      description: '角色外轮廓贴近画布边缘，建议在「精修校准」微调标尺或留出脚底留边。',
    })
  }
  return {
    passed: !clipped,
    strictPass: !clipped,
    artQualityScore: 94,
    anchorReadinessScore: 95,
    framingScore: clipped ? 76 : 96,
    pixelStats: {
      width: buf.width,
      height: buf.height,
      hasNativeAlpha: hasNativeTransparentBorder(buf),
      touchesCanvasEdge: clipped,
      opaqueFillRatio: Number(opaqueFillRatio.toFixed(3)),
      semiHaloRatio: 0,
    },
    issues,
    summary: clipped
      ? '本地演示体检：主体略贴近画布边缘，可在动作工坊第 ③ 步精修标尺或调整脚底留边。'
      : '本地演示体检通过：主体居中完整、脚底留白充足，适合直接进行 8 向锚点、精修与试玩导出。',
    auditedAt: new Date().toISOString(),
  }
}

/**
 * Loads a DemoPreset (preferring pre-generated real AI PNGs under `/demo/<id>/` when available,
 * gracefully falling back to deterministic procedural sprites) and returns an isomorphic bundle.
 */
export async function loadDemoCharacterBundle(
  presetId: string,
  edits?: DemoLocalEdits | null
): Promise<DemoCharacterBundle> {
  const preset = DEMO_PRESETS.find((p) => p.id === presetId) ?? DEMO_PRESETS[0]
  let loadedSuite: LoadedDemoSuite | null = null
  if (REAL_AI_DEMO_IDS.has(preset.id)) {
    loadedSuite = await loadRealAiDemoSuite(preset.id).catch(() => null)
  }
  return buildDemoCharacterBundle({
    preset,
    loadedSuite,
    edits,
  })
}
