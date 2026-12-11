/**
 * Browser Canvas adapter over pure `pixelCore` routines.
 * Converts between Data URLs, HTMLImageElement, HTMLCanvasElement, and PixelBuffer.
 */

import {
  DIRECTIONS_8,
  MIRROR_SOURCE,
  type AssetChromaSource,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
  type PixelProcessConfig,
  type SpriteCalibrationAnchor,
} from '@shared/types'
import {
  composeSpriteSheet,
  createPixelBuffer,
  mirrorHorizontal,
  processSpriteBatch,
  shiftPixelBuffer,
  sliceGridBuffer,
  type PixelBuffer,
} from '@shared/pixelCore'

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
    data: imgData.data,
  }
}

/**
 * Decode an image URL directly into a PixelBuffer using off-main-thread `createImageBitmap`
 * (avoids giant base64 `data:` strings and intermediate pixel array copies).
 */
export async function loadUrlToPixelBuffer(
  url: string,
  signal?: AbortSignal
): Promise<PixelBuffer> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  if (typeof createImageBitmap === 'function') {
    try {
      const resp = await fetch(url, { signal })
      if (!resp.ok) throw new Error(`加载资产文件失败 (${resp.status})`)
      const blob = await resp.blob()
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const bitmap = await createImageBitmap(blob)
      try {
        const canvas = document.createElement('canvas')
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(bitmap, 0, 0)
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
        return { width: canvas.width, height: canvas.height, data: imgData.data }
      } finally {
        bitmap.close()
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err
      }
      // Fall back cleanly to HTMLImageElement decode
    }
  }
  return dataUrlToPixelBuffer(url)
}

/**
 * Decode a sprite strip/grid URL directly into per-cell PixelBuffers using `createImageBitmap`
 * and per-cell `getImageData` (zero base64 string bloat, zero giant full-strip RGBA copy!).
 */
export async function loadAndSliceUrlToBuffers(
  url: string,
  cols: number,
  rows: number,
  signal?: AbortSignal
): Promise<PixelBuffer[]> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const safeCols = Math.max(1, cols)
  const safeRows = Math.max(1, rows)
  let source: CanvasImageSource
  let srcW = 0
  let srcH = 0
  let bitmapToClose: ImageBitmap | null = null

  if (typeof createImageBitmap === 'function' && !url.startsWith('data:')) {
    try {
      const resp = await fetch(url, { signal })
      if (!resp.ok) throw new Error(`加载资产文件失败 (${resp.status})`)
      const blob = await resp.blob()
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      bitmapToClose = await createImageBitmap(blob)
      source = bitmapToClose
      srcW = bitmapToClose.width
      srcH = bitmapToClose.height
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err
      }
      const img = await loadImage(url)
      source = img
      srcW = img.naturalWidth
      srcH = img.naturalHeight
    }
  } else {
    const img = await loadImage(url)
    source = img
    srcW = img.naturalWidth
    srcH = img.naturalHeight
  }

  try {
    const fw = Math.floor(srcW / safeCols)
    const fh = Math.floor(srcH / safeRows)
    if (fw <= 0 || fh <= 0) return []
    // Reuse ONE single cell-sized canvas instead of allocating a 6144x768 full-strip canvas!
    const canvas = document.createElement('canvas')
    canvas.width = fw
    canvas.height = fh
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingEnabled = false
    const frames: PixelBuffer[] = []
    for (let r = 0; r < safeRows; r++) {
      for (let c = 0; c < safeCols; c++) {
        ctx.clearRect(0, 0, fw, fh)
        ctx.drawImage(source, c * fw, r * fh, fw, fh, 0, 0, fw, fh)
        const imgData = ctx.getImageData(0, 0, fw, fh)
        frames.push({ width: fw, height: fh, data: imgData.data })
      }
    }
    return frames
  } finally {
    bitmapToClose?.close()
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
  return loadAndSliceUrlToBuffers(dataUrl, cols, rows)
}

/** Center-horizontally and bottom-align a smaller static anchor onto an expanded (e.g. 1.5x attack) square canvas */
function padAnchorFootAligned(src: PixelBuffer, targetSize: number): PixelBuffer {
  if (src.width === targetSize && src.height === targetSize) return src
  const out = createPixelBuffer(targetSize, targetSize)
  const ox = Math.round((targetSize - src.width) / 2)
  const oy = targetSize - src.height
  for (let y = 0; y < src.height; y++) {
    const ty = oy + y
    if (ty < 0 || ty >= targetSize) continue
    for (let x = 0; x < src.width; x++) {
      const tx = ox + x
      if (tx < 0 || tx >= targetSize) continue
      const sp = (y * src.width + x) * 4
      const dp = (ty * targetSize + tx) * 4
      out.data[dp] = src.data[sp]
      out.data[dp + 1] = src.data[sp + 1]
      out.data[dp + 2] = src.data[sp + 2]
      out.data[dp + 3] = src.data[sp + 3]
    }
  }
  return out
}

interface WalkBuildCacheEntry {
  rawFramesByDir: Partial<Record<Direction8, PixelBuffer[]>>
  directionMode: DirectionMode
  frameCount: number
  processConfig: PixelProcessConfig
  actionPreserveVerticalArc: boolean
  fixedTargetBodyPx: number | undefined
  fallbackAnchors: Partial<Record<Direction8, PixelBuffer>> | undefined
  calibrationsByDir: Partial<Record<Direction8, SpriteCalibrationAnchor>> | undefined
  chromaHexByDir: Partial<Record<Direction8, AssetChromaSource>> | undefined
  skipMasterSheet: boolean
  offsets: Partial<Record<Direction8, FrameOffset[]>> | undefined
  manualOverrides: Partial<Record<Direction8, Record<number, PixelBuffer>>> | undefined
  result: {
    framesByDir: Record<Direction8, PixelBuffer[]>
    masterSheet: PixelBuffer
    palette: string[]
    scaleClamped: boolean
  }
}

// 4-slot exact-input memo cache (prevents React <StrictMode> dev double-invocations of `useMemo`
// from recomputing 64-frame chroma + Lanczos3 batches twice back-to-back on every load/slider edit!).
const walkBuildCache: WalkBuildCacheEntry[] = []

function shallowEqualProcessConfig(a: PixelProcessConfig, b: PixelProcessConfig): boolean {
  if (a === b) return true
  if (
    a.outputMode !== b.outputMode ||
    a.removeBackground !== b.removeBackground ||
    a.chromaHex !== b.chromaHex ||
    a.chromaTolerance !== b.chromaTolerance ||
    a.despillStrength !== b.despillStrength ||
    a.matchAnchorColor !== b.matchAnchorColor ||
    a.quantizeToGrid !== b.quantizeToGrid ||
    a.targetSize !== b.targetSize ||
    a.sampleMethod !== b.sampleMethod ||
    a.lockGlobalPalette !== b.lockGlobalPalette ||
    a.maxColors !== b.maxColors ||
    a.alignFeetBaseline !== b.alignFeetBaseline ||
    a.verticalAlignMode !== b.verticalAlignMode ||
    a.footMarginPx !== b.footMarginPx ||
    a.addOutline !== b.addOutline ||
    a.outlineColor !== b.outlineColor
  ) {
    return false
  }
  const ad = a.matchAnchorColorDirs
  const bd = b.matchAnchorColorDirs
  if (ad === bd) return true
  for (const dir of DIRECTIONS_8) {
    if (Boolean(ad?.[dir]) !== Boolean(bd?.[dir])) return false
  }
  return true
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
  /** Absolute head-to-foot body height lock in pixels (prevents cross-action size drift) */
  fixedTargetBodyPx?: number
  /** Static processed 8-direction anchors used to fill any ungenerated directions (prevents blank cells/preview) */
  fallbackAnchors?: Partial<Record<Direction8, PixelBuffer>>
  /** Persisted AI vision or manual ruler calibrations per direction for this action */
  calibrationsByDir?: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  /** True recorded chroma source per direction (`#00FF00` / `#FF00FF` / `#00FFFF` / `'transparent'`) */
  chromaHexByDir?: Partial<Record<Direction8, AssetChromaSource>>
  /** Skip allocating the 8xN composed master sprite sheet when only per-frame preview buffers are needed */
  skipMasterSheet?: boolean
  offsets?: Partial<Record<Direction8, FrameOffset[]>>
  manualOverrides?: Partial<Record<Direction8, Record<number, PixelBuffer>>>
}): {
  framesByDir: Record<Direction8, PixelBuffer[]>
  masterSheet: PixelBuffer
  palette: string[]
  scaleClamped: boolean
} {
  const {
    rawFramesByDir,
    directionMode,
    frameCount,
    processConfig,
    actionPreserveVerticalArc = false,
    fixedTargetBodyPx,
    fallbackAnchors,
    calibrationsByDir,
    chromaHexByDir,
    skipMasterSheet = false,
    offsets,
    manualOverrides,
  } = params

  for (let i = walkBuildCache.length - 1; i >= 0; i--) {
    const c = walkBuildCache[i]
    if (
      c.rawFramesByDir === rawFramesByDir &&
      c.directionMode === directionMode &&
      c.frameCount === frameCount &&
      c.actionPreserveVerticalArc === actionPreserveVerticalArc &&
      c.fixedTargetBodyPx === fixedTargetBodyPx &&
      c.fallbackAnchors === fallbackAnchors &&
      c.calibrationsByDir === calibrationsByDir &&
      c.chromaHexByDir === chromaHexByDir &&
      c.skipMasterSheet === skipMasterSheet &&
      c.offsets === offsets &&
      c.manualOverrides === manualOverrides &&
      shallowEqualProcessConfig(c.processConfig, processConfig)
    ) {
      return c.result
    }
  }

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

  const {
    frames: processedFlat,
    palette,
    scaleClamped = false,
  } =
    flatRaw.length > 0
      ? processSpriteBatch(flatRaw, processConfig, groupIds, {
          actionPreserveVerticalArc,
          fixedTargetBodyPx,
          referenceAnchorsByGroup: fallbackAnchors,
          calibrationsByGroup: calibrationsByDir,
          chromaHexByGroup: chromaHexByDir,
        })
      : { frames: [] as PixelBuffer[], palette: [] as string[], scaleClamped: false }

  const framesByDir = {} as Record<Direction8, PixelBuffer[]>
  const emptyFrame = createPixelBuffer(processConfig.targetSize, processConfig.targetSize)
  const resolveStaticFallback = (dir: Direction8): PixelBuffer => {
    const candidate = fallbackAnchors?.[dir] || fallbackAnchors?.S
    if (candidate) {
      if (
        candidate.width === processConfig.targetSize &&
        candidate.height === processConfig.targetSize
      ) {
        return candidate
      }
      if (candidate.width <= processConfig.targetSize && candidate.height <= processConfig.targetSize) {
        return padAnchorFootAligned(candidate, processConfig.targetSize)
      }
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
        fallbackAnchors[targetDir]!.width <= processConfig.targetSize &&
        fallbackAnchors[targetDir]!.height <= processConfig.targetSize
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

  const result = { framesByDir, masterSheet, palette, scaleClamped }
  walkBuildCache.push({
    rawFramesByDir,
    directionMode,
    frameCount,
    processConfig,
    actionPreserveVerticalArc,
    fixedTargetBodyPx,
    fallbackAnchors,
    calibrationsByDir,
    chromaHexByDir,
    skipMasterSheet,
    offsets,
    manualOverrides,
    result,
  })
  if (walkBuildCache.length > 4) {
    walkBuildCache.shift()
  }
  return result
}
