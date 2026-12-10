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
  type ActionType,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
  type PixelProcessConfig,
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
  dataUrlToPixelBuffer,
  pixelBufferToCanvas,
  sliceDataUrlToBuffers,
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
  config: Pick<CharacterConfig, 'directionMode' | 'walkFrameCount'>
  processConfig: PixelProcessConfig
  chromaHex: ChromaKeyColor
  rawMasterBuf: PixelBuffer | null
  rawAnchors: Partial<Record<Direction8, PixelBuffer>>
  rawActionFrames: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>>
  actionFps?: Partial<Record<ActionType, number>>
  actionOffsets?: Partial<Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>>
  actionManualOverrides?: Partial<
    Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
  >
}): PlayableCharacterRuntime {
  const {
    projectId,
    name,
    config,
    processConfig,
    chromaHex,
    rawMasterBuf,
    rawAnchors,
    rawActionFrames,
    actionFps = {},
    actionOffsets = {},
    actionManualOverrides = {},
  } = params

  const resolvedProcess: PixelProcessConfig = {
    ...processConfig,
    chromaHex: processConfig.chromaHex === 'auto' ? chromaHex : processConfig.chromaHex,
  }

  const processedMaster = rawMasterBuf
    ? (processSpriteBatch([rawMasterBuf], resolvedProcess).frames[0] ?? null)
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
    const { frames } = processSpriteBatch(rawAnchorList, resolvedProcess, dirList)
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

  const buildStatePool = (state: PreviewActionState): PlayableActionPool => {
    const rawMap = rawActionFrames[state]
    const hasFrames = Boolean(
      rawMap && Object.values(rawMap).some((arr) => arr && arr.length > 0)
    )
    const framesByDir = hasFrames
      ? buildProcessed8DirWalk({
          rawFramesByDir: rawMap || {},
          directionMode: config.directionMode,
          frameCount: config.walkFrameCount,
          processConfig: resolvedProcess,
          fallbackAnchors: staticAnchors8Dir,
          skipMasterSheet: true,
          offsets: actionOffsets[state],
          manualOverrides: actionManualOverrides[state],
        }).framesByDir
      : buildStaticFrames()
    return {
      framesByDir,
      animatedDirs: resolveAnimatedDirections(rawMap, config.directionMode),
      fps: actionFps[state] ?? CORE_STUDIO_ACTION_FPS[state],
    }
  }

  const pools: Record<PreviewActionState, PlayableActionPool> = {
    walk: buildStatePool('walk'),
    idle: buildStatePool('idle'),
    attack: buildStatePool('attack'),
  }

  const sampleFrame =
    pools.walk.framesByDir.S?.[0] ||
    pools.idle.framesByDir.S?.[0] ||
    staticAnchors8Dir.S ||
    blank

  return {
    projectId,
    name,
    frameSize: sampleFrame.width || resolvedProcess.targetSize,
    frameCount: config.walkFrameCount,
    isHdSmooth: resolvedProcess.outputMode === 'hd_smooth',
    footMarginPx: resolvedProcess.footMarginPx,
    pools,
  }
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
        const bbox = getOpaqueBBox(b)
        const floorY = Math.max(1, b.height - 1 - footMarginPx)
        const lift = bbox
          ? Math.max(0, Math.min(1, (floorY - bbox.maxY) / Math.max(1, b.height * 0.45)))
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

  const footPadLogical =
    (isHdSmooth && frameSize >= 256 ? 4 : 2) * (drawH / Math.max(1, frameSize))
  const drawX = Math.round((x - drawW / 2) * dpr) / dpr
  const drawY = Math.round((y - drawH + footPadLogical) * dpr) / dpr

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
    ctx.drawImage(sprite, drawX, drawY, drawW, drawH)
  }

  if (showHitbox) {
    ctx.strokeStyle = '#22D3EE'
    ctx.lineWidth = 1.5
    ctx.strokeRect(drawX + 0.5, drawY + 0.5, drawW - 1, drawH - 1)
    ctx.fillStyle = '#F59E0B'
    ctx.fillRect(x - 2, y - 2, 4, 4)
  }
}

async function fetchUrlAsDataUrl(url: string): Promise<string> {
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  const blob = await resp.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(blob)
  })
}

const runtimeCache = new Map<string, PlayableCharacterRuntime>()

/**
 * Hydrate ANY saved character project from disk into a full 3-state 8-direction
 * `PlayableCharacterRuntime` (cached by `projectId:updatedAt`).
 */
export async function loadSavedCharacterRuntime(
  projectId: string,
  updatedAtHint?: string
): Promise<PlayableCharacterRuntime> {
  const hintKey = updatedAtHint ? `${projectId}:${updatedAtHint}` : null
  if (hintKey && runtimeCache.has(hintKey)) {
    return runtimeCache.get(hintKey)!
  }

  const manifest = await apiLoadProject(projectId)
  const exactKey = `${manifest.id}:${manifest.updatedAt}`
  if (runtimeCache.has(exactKey)) {
    return runtimeCache.get(exactKey)!
  }

  const assetBase = `/api/projects/${encodeURIComponent(manifest.id)}/asset`
  const ver = encodeURIComponent(manifest.updatedAt)

  let rawMasterBuf: PixelBuffer | null = null
  if (manifest.assets.hasMaster) {
    try {
      const url = await fetchUrlAsDataUrl(`${assetBase}/master.png?v=${ver}`)
      rawMasterBuf = await dataUrlToPixelBuffer(url)
    } catch {
      // fallback cleanly
    }
  }

  const rawAnchors: Partial<Record<Direction8, PixelBuffer>> = {}
  await Promise.all(
    (Object.entries(manifest.assets.anchors || {}) as [Direction8, string][]).map(
      async ([dir, rel]) => {
        if (!rel) return
        try {
          const url = await fetchUrlAsDataUrl(`${assetBase}/${rel}?v=${ver}`)
          rawAnchors[dir] = await dataUrlToPixelBuffer(url)
        } catch {
          // ignore missing anchor
        }
      }
    )
  )

  const coreActions: PreviewActionState[] = ['walk', 'idle', 'attack']
  const rawActionFrames: Partial<Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>> = {
    walk: {},
    idle: {},
    attack: {},
  }
  const actionTasks: Promise<void>[] = []
  for (const act of coreActions) {
    const dirMap = manifest.assets.actions?.[act] || {}
    for (const [dir, ref] of Object.entries(dirMap) as [
      Direction8,
      NonNullable<(typeof dirMap)[Direction8]>,
    ][]) {
      if (!ref) continue
      actionTasks.push(
        (async () => {
          try {
            const stripUrl = await fetchUrlAsDataUrl(`${assetBase}/${ref.file}?v=${ver}`)
            const tiles = await sliceDataUrlToBuffers(stripUrl, ref.cols, ref.rows)
            rawActionFrames[act]![dir] = tiles.slice(0, ref.frameCount)
          } catch {
            // skip unreadable strip
          }
        })()
      )
    }
  }
  await Promise.all(actionTasks)

  const rawOverrides: Partial<
    Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
  > = { walk: {}, idle: {}, attack: {} }
  const overrideTasks: Promise<void>[] = []
  for (const act of coreActions) {
    const dirMap = manifest.assets.overrides?.[act] || {}
    for (const [dir, frameMap] of Object.entries(dirMap) as [Direction8, Record<number, string>][]) {
      if (!rawOverrides[act]![dir]) rawOverrides[act]![dir] = {}
      for (const [idxStr, rel] of Object.entries(frameMap || {})) {
        const fIdx = Number(idxStr)
        overrideTasks.push(
          (async () => {
            try {
              const url = await fetchUrlAsDataUrl(`${assetBase}/${rel}?v=${ver}`)
              rawOverrides[act]![dir]![fIdx] = await dataUrlToPixelBuffer(url)
            } catch {
              // skip missing override
            }
          })()
        )
      }
    }
  }
  await Promise.all(overrideTasks)

  const runtime = buildPlayableCharacterRuntime({
    projectId: manifest.id,
    name: manifest.name,
    config: manifest.config,
    processConfig: manifest.processConfig,
    chromaHex: manifest.chromaHex,
    rawMasterBuf,
    rawAnchors,
    rawActionFrames,
    actionFps: manifest.actionFps,
    actionOffsets: manifest.actionOffsets,
    actionManualOverrides: rawOverrides,
  })

  runtimeCache.set(exactKey, runtime)
  return runtime
}
