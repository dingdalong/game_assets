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

export function pixelBufferToCanvas(buf: PixelBuffer): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = buf.width
  canvas.height = buf.height
  const ctx = canvas.getContext('2d')!
  const imgData = new ImageData(new Uint8ClampedArray(buf.data), buf.width, buf.height)
  ctx.putImageData(imgData, 0, 0)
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
    offsets,
    manualOverrides,
  } = params

  // Collect canonical raw frames first so height & palette lock are globally consistent
  const canonicalDirs: Direction8[] =
    directionMode === 'mirror_5' ? ['S', 'SE', 'E', 'NE', 'N'] : [...DIRECTIONS_8]

  const flatRaw: PixelBuffer[] = []
  const groupIds: string[] = []
  const indexMap: { dir: Direction8; frameIdx: number }[] = []

  for (const dir of canonicalDirs) {
    const frames = rawFramesByDir[dir]
    if (!frames || frames.length === 0) continue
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

  const { frames: processedFlat, palette } = processSpriteBatch(flatRaw, processConfig, groupIds, {
    actionPreserveVerticalArc,
  })

  const framesByDir = {} as Record<Direction8, PixelBuffer[]>
  const emptyFrame = createPixelBuffer(processConfig.targetSize, processConfig.targetSize)

  for (const dir of DIRECTIONS_8) {
    framesByDir[dir] = Array.from({ length: frameCount }, () => emptyFrame)
  }

  indexMap.forEach(({ dir, frameIdx }, flatIdx) => {
    framesByDir[dir][frameIdx] = processedFlat[flatIdx]
  })

  // Fill mirrored directions in 5+Mirror mode AND as a live fallback in full_8 mode
  // whenever SW/W/NW haven't been independently generated yet (prevents blank rows on mode switch!).
  for (const [targetDir, sourceDir] of Object.entries(MIRROR_SOURCE) as [
    Direction8,
    Direction8,
  ][]) {
    const hasIndependentRaw = Boolean(rawFramesByDir[targetDir] && rawFramesByDir[targetDir]!.length > 0)
    if ((directionMode === 'mirror_5' || !hasIndependentRaw) && framesByDir[sourceDir]) {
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

  const sheetRows = DIRECTIONS_8.map((d) => framesByDir[d])
  const masterSheet = composeSpriteSheet(sheetRows)

  return { framesByDir, masterSheet, palette }
}
