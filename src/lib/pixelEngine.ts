/**
 * Browser Canvas adapter over pure `pixelCore` routines.
 * Converts between Data URLs, HTMLImageElement, HTMLCanvasElement, and PixelBuffer.
 */

import {
  DIRECTIONS_8,
  MIRROR_SOURCE,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
  type PixelProcessConfig,
} from '@shared/types'
import {
  composeSpriteSheet,
  createPixelBuffer,
  mirrorHorizontal,
  processSpriteBatch,
  shiftPixelBuffer,
  sliceGridBuffer,
  type PixelBuffer,
} from './pixelCore'

export async function dataUrlToPixelBuffer(dataUrl: string): Promise<PixelBuffer> {
  const img = await loadImage(dataUrl)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(img, 0, 0)
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
  return {
    width: canvas.width,
    height: canvas.height,
    data: new Uint8ClampedArray(imgData.data),
  }
}

export function pixelBufferToDataUrl(buf: PixelBuffer): string {
  const canvas = pixelBufferToCanvas(buf)
  return canvas.toDataURL('image/png')
}

// WeakMap cache avoids redundant ImageData copies & Canvas2D putImageData uploads
// whenever the same immutable PixelBuffer is drawn across 64 matrix cells, previews, or exports.
const pixelBufferCanvasCache = new WeakMap<PixelBuffer, HTMLCanvasElement>()

export function pixelBufferToCanvas(buf: PixelBuffer): HTMLCanvasElement {
  const cached = pixelBufferCanvasCache.get(buf)
  if (cached && cached.width === buf.width && cached.height === buf.height) {
    return cached
  }
  const canvas = document.createElement('canvas')
  canvas.width = buf.width
  canvas.height = buf.height
  const ctx = canvas.getContext('2d')!
  const imgData = new ImageData(new Uint8ClampedArray(buf.data), buf.width, buf.height)
  ctx.putImageData(imgData, 0, 0)
  pixelBufferCanvasCache.set(buf, canvas)
  return canvas
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('无法解码图像数据'))
    img.src = src
  })
}

export async function sliceDataUrlToBuffers(
  dataUrl: string,
  cols: number,
  rows: number
): Promise<PixelBuffer[]> {
  const buf = await dataUrlToPixelBuffer(dataUrl)
  return sliceGridBuffer(buf, cols, rows)
}

/**
 * Given raw per-direction walk strips (or already-sliced raw frame buffers),
 * run the full true-pixel pipeline across ALL 8 directions with shared height & palette lock,
 * apply 5+Mirror symmetry if enabled, and apply user per-frame manual pixel offsets.
 */
export function buildProcessed8DirWalk(params: {
  rawFramesByDir: Partial<Record<Direction8, PixelBuffer[]>>
  directionMode: DirectionMode
  frameCount: number
  processConfig: PixelProcessConfig
  actionPreserveVerticalArc?: boolean
  /** Static processed 8-direction anchors used to fill any ungenerated directions (prevents blank cells/preview) */
  fallbackAnchors?: Partial<Record<Direction8, PixelBuffer>>
  /** Skip allocating the 8xN composed master sprite sheet when only per-frame preview buffers are needed */
  skipMasterSheet?: boolean
  offsets?: Partial<Record<Direction8, FrameOffset[]>>
  manualOverrides?: Partial<Record<Direction8, Record<number, PixelBuffer>>>
}): {
  framesByDir: Record<Direction8, PixelBuffer[]>
  masterSheet: PixelBuffer
  palette: string[]
} {
  const {
    rawFramesByDir,
    directionMode,
    frameCount,
    processConfig,
    actionPreserveVerticalArc = false,
    fallbackAnchors,
    skipMasterSheet = false,
    offsets,
    manualOverrides,
  } = params

  // Collect canonical raw frames first so height & palette lock are globally consistent
  const canonicalDirs: Direction8[] =
    directionMode === 'mirror_5' ? ['S', 'SE', 'E', 'NE', 'N'] : [...DIRECTIONS_8]

  const flatRaw: PixelBuffer[] = []
  const groupIds: string[] = []
  const indexMap: { dir: Direction8; frameIdx: number }[] = []
  const hasRawDir = new Set<Direction8>()

  for (const dir of canonicalDirs) {
    const frames = rawFramesByDir[dir]
    if (!frames || frames.length === 0) continue
    hasRawDir.add(dir)
    for (let i = 0; i < frameCount; i++) {
      // Subsample evenly across the full cycle when displaying fewer frames (e.g. 8 -> 4 picks 0,2,4,6)
      const srcIdx =
        frames.length >= frameCount
          ? Math.floor((i * frames.length) / frameCount)
          : i % frames.length
      flatRaw.push(frames[srcIdx])
      groupIds.push(dir)
      indexMap.push({ dir, frameIdx: i })
    }
  }

  const { frames: processedFlat, palette } =
    flatRaw.length > 0
      ? processSpriteBatch(flatRaw, processConfig, groupIds, {
          actionPreserveVerticalArc,
        })
      : { frames: [] as PixelBuffer[], palette: [] as string[] }

  const framesByDir = {} as Record<Direction8, PixelBuffer[]>
  const emptyFrame = createPixelBuffer(processConfig.targetSize, processConfig.targetSize)
  const resolveStaticFallback = (dir: Direction8): PixelBuffer => {
    const candidate = fallbackAnchors?.[dir] || fallbackAnchors?.S
    if (
      candidate &&
      candidate.width === processConfig.targetSize &&
      candidate.height === processConfig.targetSize
    ) {
      return candidate
    }
    return emptyFrame
  }

  for (const dir of DIRECTIONS_8) {
    const fallback = resolveStaticFallback(dir)
    framesByDir[dir] = Array.from({ length: frameCount }, () => fallback)
  }

  indexMap.forEach(({ dir, frameIdx }, flatIdx) => {
    framesByDir[dir][frameIdx] = processedFlat[flatIdx]
  })

  // Mirror SW/W/NW from SE/E/NE when their canonical source has real action frames:
  // - Always in `mirror_5` mode
  // - In `full_8` mode only when neither independent raw frames nor a static 8-dir fallback anchor exist for `targetDir`
  for (const [targetDir, sourceDir] of Object.entries(MIRROR_SOURCE) as [
    Direction8,
    Direction8,
  ][]) {
    if (!hasRawDir.has(sourceDir) || !framesByDir[sourceDir]) continue
    const hasIndependentRaw = hasRawDir.has(targetDir)
    const hasStaticTargetAnchor = Boolean(
      fallbackAnchors?.[targetDir] &&
        fallbackAnchors[targetDir]!.width === processConfig.targetSize &&
        fallbackAnchors[targetDir]!.height === processConfig.targetSize
    )
    if (directionMode === 'mirror_5' || (!hasIndependentRaw && !hasStaticTargetAnchor)) {
      framesByDir[targetDir] = framesByDir[sourceDir].map((f) => mirrorHorizontal(f))
    }
  }

  // Apply manual pixel edits & fine offset nudges on top
  for (const dir of DIRECTIONS_8) {
    const dirOffsets = offsets?.[dir]
    const dirManual = manualOverrides?.[dir]
    framesByDir[dir] = framesByDir[dir].map((frame, i) => {
      let cur = dirManual?.[i] ?? frame
      const off = dirOffsets?.[i]
      if (off && (off.dx !== 0 || off.dy !== 0)) {
        cur = shiftPixelBuffer(cur, off.dx, off.dy)
      }
      return cur
    })
  }

  const masterSheet = skipMasterSheet
    ? emptyFrame
    : composeSpriteSheet(DIRECTIONS_8.map((d) => framesByDir[d]))

  return { framesByDir, masterSheet, palette }
}
