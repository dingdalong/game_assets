/**
 * Unified Playable Character Animation Runtime (Single Source of Truth).
 * Shared across `角色工坊` (`AnimationStudioStage`), `场景工坊` (`SceneWorkshopStage`),
 * and future `UI 工坊` HUD previews so every workshop renders identical 8-direction
 * walk/idle/attack animations, foot-baseline shadows, mirroring, and static 8-dir fallback.
 */

import {
  CANONICAL_5,
  CORE_STUDIO_ACTION_FPS,
  DIRECTIONS_8,
  MIRROR_SOURCE,
  computeBakedProcessHash,
  computeCanonicalBodyPx,
  resolveActionCanvasScale,
  resolveWorldMetrics,
  type ActionType,
  type AssetChromaSource,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
  type PixelProcessConfig,
  type WorldMetricsSpec,
} from '@shared/types'
import { apiLoadProject } from './api'
import {
  createPixelBuffer,
  getOpaqueBBox,
  mirrorHorizontal,
  processSpriteBatch,
  type PixelBuffer,
} from './pixelCore'
import {
  buildProcessed8DirWalk,
  loadAndSliceUrlToBuffers,
  loadUrlToPixelBuffer,
  pixelBufferToCanvas,
} from './pixelEngine'
import { resolveAnimatedDirections, type PreviewActionState } from './previewState'

export interface PlayableActionPool {
  framesByDir: Record<Direction8, PixelBuffer[]>
  animatedDirs: Direction8[]
  fps: number
}

export interface PlayableCharacterRuntime {
  projectId: string | null
  name: string
  frameSize: number
  frameCount: number
  isHdSmooth: boolean
  footMarginPx: number
  /** Character height multiplier relative to 1.0x standard adult hero */
  heightScale: number
  /** Locked head-to-foot body height in pixels inside standard `frameSize` */
  canonicalBodyPx: number
  /** WorldMetricsSpec used to lock character body scale */
  worldMetrics: WorldMetricsSpec
  /** Per-action frame size (supports 1.5x/2x expanded combat canvases while preserving identical body height) */
  actionFrameSizes: Record<PreviewActionState, number>
  pools: Record<PreviewActionState, PlayableActionPool>
}

export interface CompiledRuntimeCanvases {
  canvases: Record<PreviewActionState, Record<Direction8, HTMLCanvasElement[]>>
  lifts: Record<PreviewActionState, Record<Direction8, number[]>>
  animatedSets: Record<PreviewActionState, Set<Direction8>>
}

export const DIR_TO_VEC: Record<Direction8, { dx: number; dy: number }> = {
  S: { dx: 0, dy: 1 },
  SW: { dx: -0.7071, dy: 0.7071 },
  W: { dx: -1, dy: 0 },
  NW: { dx: -0.7071, dy: -0.7071 },
  N: { dx: 0, dy: -1 },
  NE: { dx: 0.7071, dy: -0.7071 },
  E: { dx: 1, dy: 0 },
  SE: { dx: 0.7071, dy: 0.7071 },
}

export { resolveAnimatedDirections }

/**
 * Pure deterministic builder converting raw character assets + post-process settings into a
 * unified 3-state (`walk`/`idle`/`attack`) × 8-direction `PlayableCharacterRuntime`.
 * Unanimated directions seamlessly fall back to static 8-direction anchors (zero blanks).
 */
export function buildPlayableCharacterRuntime(params: {
  projectId: string | null
  name: string
  config: Pick<CharacterConfig, 'directionMode' | 'walkFrameCount' | 'heightScale' | 'actionCanvasScales'>
  processConfig: PixelProcessConfig
  chromaHex: ChromaKeyColor
  worldMetrics?: WorldMetricsSpec
  rawMasterBuf: PixelBuffer | null
  rawAnchors: Partial<Record<Direction8, PixelBuffer>>
  rawActionFrames: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>>
  actionFps?: Partial<Record<ActionType, number>>
  actionOffsets?: Partial<Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>>
  actionManualOverrides?: Partial<
    Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
  >
  calibrations?: CharacterCalibrationMap
  anchorChroma?: Partial<Record<Direction8, AssetChromaSource>>
  actionChroma?: Partial<Record<ActionType, Partial<Record<Direction8, AssetChromaSource>>>>
  preBakedActions?: Partial<Record<PreviewActionState, Partial<Record<Direction8, PixelBuffer[]>>>>
}): PlayableCharacterRuntime {
  const {
    projectId,
    name,
    config,
    processConfig,
    chromaHex: _projectChromaHex,
    worldMetrics,
    rawMasterBuf,
    rawAnchors,
    rawActionFrames,
    actionFps = {},
    actionOffsets = {},
    actionManualOverrides = {},
    calibrations,
    anchorChroma,
    actionChroma,
    preBakedActions,
  } = params
  void _projectChromaHex

  // Keep `chromaHex === 'auto'` so each frame uses its own recorded chroma / border pixels (never mismatches old green vs magenta!)
  const resolvedProcess: PixelProcessConfig = processConfig
  const resolvedMetrics =
    worldMetrics ?? resolveWorldMetrics(null, resolvedProcess.outputMode !== 'hd_smooth')
  const heightScale =
    typeof config.heightScale === 'number' && Number.isFinite(config.heightScale)
      ? Math.max(0.35, Math.min(2.0, config.heightScale))
      : 1.0
  const canonicalBodyPx = computeCanonicalBodyPx(
    resolvedProcess.targetSize,
    resolvedMetrics,
    heightScale
  )

  const masterCal = calibrations?.master || calibrations?.anchors?.S
  const processedMaster = rawMasterBuf
    ? (processSpriteBatch([rawMasterBuf], resolvedProcess, ['S'], {
        fixedTargetBodyPx: canonicalBodyPx,
        calibrationsByGroup: masterCal ? { S: masterCal } : undefined,
      }).frames[0] ?? null)
    : null

  const anchorsEffectiveMode: DirectionMode =
    config.directionMode === 'full_8' && Boolean(rawAnchors.SW || rawAnchors.W || rawAnchors.NW)
      ? 'full_8'
      : 'mirror_5'

  const canonicalDirs: Direction8[] =
    anchorsEffectiveMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
  const rawAnchorList: PixelBuffer[] = []
  const dirList: Direction8[] = []
  for (const dir of canonicalDirs) {
    const buf = rawAnchors[dir]
    if (buf) {
      rawAnchorList.push(buf)
      dirList.push(dir)
    }
  }

  const processedAnchors: Partial<Record<Direction8, PixelBuffer>> = {}
  if (rawAnchorList.length > 0) {
    const { frames } = processSpriteBatch(rawAnchorList, resolvedProcess, dirList, {
      fixedTargetBodyPx: canonicalBodyPx,
      calibrationsByGroup: calibrations?.anchors,
      chromaHexByGroup: anchorChroma,
    })
    dirList.forEach((d, idx) => {
      processedAnchors[d] = frames[idx]
    })
    for (const [targetDir, srcDir] of Object.entries(MIRROR_SOURCE) as [Direction8, Direction8][]) {
      if ((anchorsEffectiveMode === 'mirror_5' || !processedAnchors[targetDir]) && processedAnchors[srcDir]) {
        processedAnchors[targetDir] = mirrorHorizontal(processedAnchors[srcDir]!)
      }
    }
  }

  const staticAnchors8Dir: Partial<Record<Direction8, PixelBuffer>> = {}
  const masterFallback = processedAnchors.S || processedMaster || undefined
  for (const dir of DIRECTIONS_8) {
    const buf = processedAnchors[dir] || masterFallback
    if (buf) staticAnchors8Dir[dir] = buf
  }

  const blank = createPixelBuffer(resolvedProcess.targetSize, resolvedProcess.targetSize)
  const buildStaticFrames = (): Record<Direction8, PixelBuffer[]> => {
    const framesByDir = {} as Record<Direction8, PixelBuffer[]>
    for (const d of DIRECTIONS_8) {
      const anchor = staticAnchors8Dir[d] || blank
      framesByDir[d] = Array.from({ length: config.walkFrameCount }, () => anchor)
    }
    return framesByDir
  }

  const actionFrameSizes: Record<PreviewActionState, number> = {
    walk: resolvedProcess.targetSize,
    idle: resolvedProcess.targetSize,
    attack: resolvedProcess.targetSize,
  }

  const buildStatePool = (state: PreviewActionState): PlayableActionPool => {
    const bakedMap = preBakedActions?.[state]
    const rawMap = rawActionFrames[state]
    const hasBakedAll = Boolean(
      bakedMap &&
        DIRECTIONS_8.every((d) => {
          const hasRaw = Boolean(rawMap?.[d]?.length)
          return !hasRaw || Boolean(bakedMap[d]?.length)
        }) &&
        Object.values(bakedMap).some((arr) => arr && arr.length > 0)
    )
    const hasFrames =
      hasBakedAll ||
      Boolean(rawMap && Object.values(rawMap).some((arr) => arr && arr.length > 0))
    const scaleMult = resolveActionCanvasScale(state, config.actionCanvasScales)
    const stateTargetSize = Math.round(resolvedProcess.targetSize * scaleMult)
    actionFrameSizes[state] = hasFrames ? stateTargetSize : resolvedProcess.targetSize
    const stateProcess: PixelProcessConfig =
      stateTargetSize === resolvedProcess.targetSize
        ? resolvedProcess
        : { ...resolvedProcess, targetSize: stateTargetSize }
    let framesByDir: Record<Direction8, PixelBuffer[]>
    if (hasBakedAll && bakedMap) {
      framesByDir = buildStaticFrames()
      for (const dir of DIRECTIONS_8) {
        if (bakedMap[dir]?.length) framesByDir[dir] = bakedMap[dir]!
      }
      for (const [targetDir, sourceDir] of Object.entries(MIRROR_SOURCE) as [
        Direction8,
        Direction8,
      ][]) {
        if (
          config.directionMode === 'mirror_5' &&
          bakedMap[sourceDir]?.length &&
          !bakedMap[targetDir]?.length
        ) {
          framesByDir[targetDir] = bakedMap[sourceDir]!.map((f) => mirrorHorizontal(f))
        }
      }
    } else if (hasFrames) {
      framesByDir = buildProcessed8DirWalk({
        rawFramesByDir: rawMap || {},
        directionMode: config.directionMode,
        frameCount: config.walkFrameCount,
        processConfig: stateProcess,
        fixedTargetBodyPx: canonicalBodyPx,
        fallbackAnchors: staticAnchors8Dir,
        calibrationsByDir: calibrations?.actions?.[state],
        chromaHexByDir: actionChroma?.[state],
        skipMasterSheet: true,
        offsets: actionOffsets[state],
        manualOverrides: actionManualOverrides[state],
      }).framesByDir
    } else {
      framesByDir = buildStaticFrames()
    }
    const animatedSource = hasBakedAll && bakedMap ? bakedMap : rawMap
    return {
      framesByDir,
      animatedDirs: resolveAnimatedDirections(animatedSource, config.directionMode),
      fps: actionFps[state] ?? CORE_STUDIO_ACTION_FPS[state],
    }
  }

  const pools: Record<PreviewActionState, PlayableActionPool> = {
    walk: buildStatePool('walk'),
    idle: buildStatePool('idle'),
    attack: buildStatePool('attack'),
  }

  return {
    projectId,
    name,
    frameSize: resolvedProcess.targetSize,
    frameCount: config.walkFrameCount,
    isHdSmooth: resolvedProcess.outputMode === 'hd_smooth',
    footMarginPx: resolvedProcess.footMarginPx,
    heightScale,
    canonicalBodyPx,
    worldMetrics: resolvedMetrics,
    actionFrameSizes,
    pools,
  }
}

// WeakMap cache of immutable frame bottom-foot Y (`getOpaqueBBox(b)?.maxY ?? null`) so mounting
// AnimationStudioStage or PlayableCharacterCanvas never rescans 192 frames (16M+ pixels!) on tab switch.
const frameOpaqueMaxYCache = new WeakMap<PixelBuffer, number | null>()

function getCachedOpaqueMaxY(buf: PixelBuffer): number | null {
  if (frameOpaqueMaxYCache.has(buf)) {
    return frameOpaqueMaxYCache.get(buf) ?? null
  }
  const bbox = getOpaqueBBox(buf)
  const maxY = bbox ? bbox.maxY : null
  frameOpaqueMaxYCache.set(buf, maxY)
  return maxY
}

/**
 * Pre-convert all 3 action pools of a `PlayableCharacterRuntime` into deduplicated offscreen
 * HTMLCanvases + normalized vertical jump lift ratios + animated direction sets.
 */
export function compileRuntimeCanvases(
  pools: Record<PreviewActionState, PlayableActionPool>,
  footMarginPx: number
): CompiledRuntimeCanvases {
  const canvasCache = new Map<PixelBuffer, HTMLCanvasElement>()
  const liftCache = new Map<PixelBuffer, number>()

  const convertPool = (pool: PlayableActionPool) => {
    const canvases = {} as Record<Direction8, HTMLCanvasElement[]>
    const lifts = {} as Record<Direction8, number[]>
    for (const dir of DIRECTIONS_8) {
      const bufs = pool.framesByDir[dir] || []
      canvases[dir] = bufs.map((b) => {
        let c = canvasCache.get(b)
        if (!c) {
          c = pixelBufferToCanvas(b)
          canvasCache.set(b, c)
        }
        return c
      })
      lifts[dir] = bufs.map((b) => {
        const cached = liftCache.get(b)
        if (cached !== undefined) return cached
        const maxY = getCachedOpaqueMaxY(b)
        const floorY = Math.max(1, b.height - 1 - footMarginPx)
        const lift =
          maxY !== null
            ? Math.max(0, Math.min(1, (floorY - maxY) / Math.max(1, b.height * 0.45)))
            : 0
        liftCache.set(b, lift)
        return lift
      })
    }
    return { canvases, lifts, animatedSet: new Set<Direction8>(pool.animatedDirs) }
  }

  const idle = convertPool(pools.idle)
  const walk = convertPool(pools.walk)
  const attack = convertPool(pools.attack)
  return {
    canvases: {
      idle: idle.canvases,
      walk: walk.canvases,
      attack: attack.canvases,
    },
    lifts: {
      idle: idle.lifts,
      walk: walk.lifts,
      attack: attack.lifts,
    },
    animatedSets: {
      idle: idle.animatedSet,
      walk: walk.animatedSet,
      attack: attack.animatedSet,
    },
  }
}

/**
 * Shared canvas renderer for one playable character frame: contact ground shadow (reacting to jump
 * lift), feet-aligned sprite draw (smooth HD or crisp nearest-neighbor pixel), and optional hitbox.
 */
export function drawCharacterFrameOnCanvas(
  ctx: CanvasRenderingContext2D,
  params: {
    sprite?: HTMLCanvasElement
    x: number
    y: number
    drawW: number
    drawH: number
    frameSize: number
    dpr: number
    isHdSmooth: boolean
    liftNorm?: number
    showShadow?: boolean
    showHitbox?: boolean
  }
): void {
  const {
    sprite,
    x,
    y,
    drawW,
    drawH,
    frameSize,
    dpr,
    isHdSmooth,
    liftNorm = 0,
    showShadow = true,
    showHitbox = false,
  } = params

  // If this action uses an expanded 1.5x/2x square canvas (e.g. wide spear/slash 384px or 512px vs standard 256px),
  // scale draw box proportionally so the character's physical head-to-foot body size stays 100% locked!
  const spriteRatio = sprite && frameSize > 0 ? sprite.width / frameSize : 1
  const effDrawW = drawW * spriteRatio
  const effDrawH = drawH * spriteRatio
  const footPadLogical =
    (isHdSmooth && frameSize >= 256 ? 4 : 2) * (drawH / Math.max(1, frameSize))
  const drawX = Math.round((x - effDrawW / 2) * dpr) / dpr
  const drawY = Math.round((y - effDrawH + footPadLogical) * dpr) / dpr

  if (showShadow) {
    const shScale = Math.max(0.45, 1 - liftNorm * 0.5)
    const shAlpha = Math.max(0.14, 0.36 - liftNorm * 0.2)
    ctx.fillStyle = `rgba(0, 0, 0, ${shAlpha.toFixed(3)})`
    ctx.beginPath()
    ctx.ellipse(x, y - 2, drawW * 0.27 * shScale, drawH * 0.09 * shScale, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  if (sprite) {
    ctx.imageSmoothingEnabled = isHdSmooth
    if (isHdSmooth) ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(sprite, drawX, drawY, effDrawW, effDrawH)
  }

  if (showHitbox) {
    ctx.strokeStyle = '#22D3EE'
    ctx.lineWidth = 1.5
    ctx.strokeRect(drawX + 0.5, drawY + 0.5, effDrawW - 1, effDrawH - 1)
    ctx.fillStyle = '#F59E0B'
    ctx.fillRect(x - 2, y - 2, 4, 4)
  }
}

const runtimeCache = new Map<string, PlayableCharacterRuntime>()

/**
 * Hydrate ANY saved character project from disk into a full 3-state 8-direction
 * `PlayableCharacterRuntime` (cached by `projectId:updatedAt`).
 */
export async function loadSavedCharacterRuntime(
  projectId: string,
  updatedAtHint?: string,
  worldMetrics?: WorldMetricsSpec
): Promise<PlayableCharacterRuntime> {
  const wmKey = worldMetrics
    ? `${worldMetrics.tileUnitPx}_${worldMetrics.heroHeightTiles}_${worldMetrics.heroBodyFillRatio}`
    : 'default'
  const hintKey = updatedAtHint ? `${projectId}:${updatedAtHint}:${wmKey}` : null
  if (hintKey && runtimeCache.has(hintKey)) {
    return runtimeCache.get(hintKey)!
  }

  const manifest = await apiLoadProject(projectId)
  const exactKey = `${manifest.id}:${manifest.updatedAt}:${wmKey}`
  if (runtimeCache.has(exactKey)) {
    return runtimeCache.get(exactKey)!
  }

  const assetBase = `/api/projects/${encodeURIComponent(manifest.id)}/asset`
  const ver = encodeURIComponent(manifest.updatedAt)

  let rawMasterBuf: PixelBuffer | null = null
  const rawAnchors: Partial<Record<Direction8, PixelBuffer>> = {}
  const coreActions: PreviewActionState[] = ['walk', 'idle', 'attack']
  const rawActionFrames: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>> = {
    walk: {},
    idle: {},
    attack: {},
  }
  const rawOverrides: Partial<
    Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
  > = { walk: {}, idle: {}, attack: {} }

  const allTasks: Promise<void>[] = []

  if (manifest.assets.hasMaster) {
    allTasks.push(
      loadUrlToPixelBuffer(`${assetBase}/master.png?v=${ver}`)
        .then((buf) => {
          rawMasterBuf = buf
        })
        .catch(() => {})
    )
  }

  for (const [dir, rel] of Object.entries(manifest.assets.anchors || {}) as [
    Direction8,
    string,
  ][]) {
    if (!rel) continue
    allTasks.push(
      loadUrlToPixelBuffer(`${assetBase}/${rel}?v=${ver}`)
        .then((buf) => {
          rawAnchors[dir] = buf
        })
        .catch(() => {})
    )
  }

  const resolvedMetrics =
    worldMetrics ?? resolveWorldMetrics(null, manifest.processConfig.outputMode !== 'hd_smooth')
  const heightScale =
    typeof manifest.config.heightScale === 'number' && Number.isFinite(manifest.config.heightScale)
      ? Math.max(0.35, Math.min(2.0, manifest.config.heightScale))
      : 1.0
  const canonicalBodyPx = computeCanonicalBodyPx(
    manifest.processConfig.targetSize,
    resolvedMetrics,
    heightScale
  )

  const preBakedActions: Partial<
    Record<PreviewActionState, Partial<Record<Direction8, PixelBuffer[]>>>
  > = { walk: {}, idle: {}, attack: {} }
  const actionChroma: Partial<Record<ActionType, Partial<Record<Direction8, AssetChromaSource>>>> = {
    walk: {},
    idle: {},
    attack: {},
  }

  for (const act of coreActions) {
    const dirMap = manifest.assets.actions?.[act] || {}
    const scaleMult = resolveActionCanvasScale(act, manifest.config.actionCanvasScales)
    const actTargetSize = Math.round(manifest.processConfig.targetSize * scaleMult)
    for (const [dir, ref] of Object.entries(dirMap) as [
      Direction8,
      NonNullable<(typeof dirMap)[Direction8]>,
    ][]) {
      if (!ref) continue
      if (ref.chromaHex) actionChroma[act]![dir] = ref.chromaHex
      const expectedHash = computeBakedProcessHash({
        processConfig: manifest.processConfig,
        canonicalBodyPx,
        targetSize: actTargetSize,
        calibration: manifest.calibrations?.actions?.[act]?.[dir] ?? null,
        offsets: manifest.actionOffsets?.[act]?.[dir],
        overrideKeys: Object.keys(manifest.assets.overrides?.[act]?.[dir] || {}).map(Number),
        matchAnchorColorDir: Boolean(manifest.processConfig.matchAnchorColorDirs?.[dir]),
      })
      if (ref.bakedFile && ref.bakedProcessHash === expectedHash) {
        allTasks.push(
          loadAndSliceUrlToBuffers(`${assetBase}/${ref.bakedFile}?v=${ver}`, ref.cols, ref.rows)
            .then((tiles) => {
              preBakedActions[act]![dir] = tiles.slice(0, ref.frameCount)
            })
            .catch(() => {})
        )
      } else {
        allTasks.push(
          loadAndSliceUrlToBuffers(`${assetBase}/${ref.file}?v=${ver}`, ref.cols, ref.rows)
            .then((tiles) => {
              rawActionFrames[act]![dir] = tiles.slice(0, ref.frameCount)
            })
            .catch(() => {})
        )
      }
    }
  }

  for (const act of coreActions) {
    const dirMap = manifest.assets.overrides?.[act] || {}
    for (const [dir, frameMap] of Object.entries(dirMap) as [
      Direction8,
      Record<number, string>,
    ][]) {
      if (!rawOverrides[act]![dir]) rawOverrides[act]![dir] = {}
      for (const [idxStr, rel] of Object.entries(frameMap || {})) {
        const fIdx = Number(idxStr)
        allTasks.push(
          loadUrlToPixelBuffer(`${assetBase}/${rel}?v=${ver}`)
            .then((buf) => {
              rawOverrides[act]![dir]![fIdx] = buf
            })
            .catch(() => {})
        )
      }
    }
  }

  await Promise.all(allTasks)

  const runtime = buildPlayableCharacterRuntime({
    projectId: manifest.id,
    name: manifest.name,
    config: manifest.config,
    processConfig: manifest.processConfig,
    chromaHex: manifest.chromaHex,
    worldMetrics,
    rawMasterBuf,
    rawAnchors,
    rawActionFrames,
    actionFps: manifest.actionFps,
    actionOffsets: manifest.actionOffsets,
    actionManualOverrides: rawOverrides,
    calibrations: manifest.calibrations,
    anchorChroma: manifest.assets.anchorChroma,
    actionChroma,
    preBakedActions,
  })

  runtimeCache.set(exactKey, runtime)
  return runtime
}
