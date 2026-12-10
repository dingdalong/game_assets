/**
 * Zero-cost local RPG Equipment Icon renderer & exporter (`$0`).
 * Tightly crops transparent margins of any standalone modular equipment PNG,
 * centers it with clean breathing padding inside a square icon canvas (`32/64/128/256/1024px`),
 * optionally composites an RPG rarity slot frame, and exports crisp lossless PNGs.
 */

export type IconRarityFrame = 'none' | 'common' | 'rare' | 'epic' | 'legendary'
export type IconExportSize = 32 | 64 | 128 | 256 | 1024

export const ICON_RARITY_FRAMES: readonly {
  id: IconRarityFrame
  label: string
  bgStart: string
  bgEnd: string
  border: string
  glow: string
}[] = [
  { id: 'none', label: '透明底', bgStart: '', bgEnd: '', border: '', glow: '' },
  {
    id: 'common',
    label: '普通灰',
    bgStart: '#232938',
    bgEnd: '#121621',
    border: '#64748b',
    glow: 'rgba(148,163,184,0.22)',
  },
  {
    id: 'rare',
    label: '精良蓝',
    bgStart: '#152d4a',
    bgEnd: '#0c1626',
    border: '#38bdf8',
    glow: 'rgba(56,189,248,0.28)',
  },
  {
    id: 'epic',
    label: '史诗紫',
    bgStart: '#2d1a47',
    bgEnd: '#130d21',
    border: '#c084fc',
    glow: 'rgba(192,132,252,0.3)',
  },
  {
    id: 'legendary',
    label: '传说金',
    bgStart: '#3d2a12',
    bgEnd: '#1a1209',
    border: '#f59e0b',
    glow: 'rgba(245,158,11,0.34)',
  },
] as const

export interface AlphaBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

/**
 * Pure helper: compute tight bounding box of non-transparent pixels (`alpha >= threshold`).
 * Falls back to full image dimensions if completely transparent.
 */
export function computeTightAlphaBounds(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  alphaThreshold = 16
): AlphaBounds {
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4
    for (let x = 0; x < width; x++) {
      if (rgba[rowOff + x * 4 + 3] >= alphaThreshold) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1, width, height }
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  }
}

/**
 * Pure helper: compute centered destination rectangle inside a square `targetSize x targetSize`
 * icon canvas with balanced breathing margin (`paddingRatio`, default 10%).
 */
export function computeCenteredSquareIconRect(
  bounds: Pick<AlphaBounds, 'width' | 'height'>,
  targetSize: number,
  paddingRatio = 0.1
): { dx: number; dy: number; dw: number; dh: number } {
  const usable = Math.max(1, targetSize * (1 - paddingRatio * 2))
  const scale = Math.min(usable / Math.max(1, bounds.width), usable / Math.max(1, bounds.height))
  const dw = Math.max(1, Math.round(bounds.width * scale))
  const dh = Math.max(1, Math.round(bounds.height * scale))
  const dx = Math.round((targetSize - dw) / 2)
  const dy = Math.round((targetSize - dh) / 2)
  return { dx, dy, dw, dh }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('加载装备图片失败'))
    img.src = src
  })
}

interface CachedIconSource {
  canvas: HTMLCanvasElement
  bounds: AlphaBounds
}

const MAX_ICON_SOURCE_CACHE = 48
const iconSourceCache = new Map<string, Promise<CachedIconSource>>()

/**
 * Decode & compute tight alpha bounds ONCE per `(imageUrl, maxScanDim)` and cache the cropped
 * working canvas. Concurrent `Promise.all([128, 64, 32])` calls share a single decode + scan,
 * and preview sizes (`<= 256px`) scan at `<= 256×256` (16× fewer pixels than 1024×1024).
 */
function getCachedIconSource(
  imageUrl: string,
  maxScanDim: number,
  pixelCrisp: boolean
): Promise<CachedIconSource> {
  const key = `${imageUrl}|${maxScanDim}|${pixelCrisp ? 1 : 0}`
  const existing = iconSourceCache.get(key)
  if (existing) {
    // Refresh LRU order
    iconSourceCache.delete(key)
    iconSourceCache.set(key, existing)
    return existing
  }

  const task = loadHtmlImage(imageUrl)
    .then((img) => {
      const natW = img.naturalWidth || img.width
      const natH = img.naturalHeight || img.height
      const scale = maxScanDim > 0 && Math.max(natW, natH) > maxScanDim ? maxScanDim / Math.max(natW, natH) : 1
      const w = Math.max(1, Math.round(natW * scale))
      const h = Math.max(1, Math.round(natH * scale))
      const srcCanvas = document.createElement('canvas')
      srcCanvas.width = w
      srcCanvas.height = h
      const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true })!
      sCtx.imageSmoothingEnabled = !pixelCrisp
      if (!pixelCrisp) sCtx.imageSmoothingQuality = 'high'
      sCtx.drawImage(img, 0, 0, w, h)
      const imgData = sCtx.getImageData(0, 0, w, h)
      const bounds = computeTightAlphaBounds(imgData.data, w, h)
      return { canvas: srcCanvas, bounds }
    })
    .catch((err) => {
      iconSourceCache.delete(key)
      throw err
    })

  iconSourceCache.set(key, task)
  if (iconSourceCache.size > MAX_ICON_SOURCE_CACHE) {
    const oldestKey = iconSourceCache.keys().next().value
    if (oldestKey !== undefined) iconSourceCache.delete(oldestKey)
  }
  return task
}

/**
 * Render an equipment image into a crisp square icon PNG data URL (`32/64/128/256/1024px`)
 * with tight alpha centering and optional RPG rarity frame.
 */
export async function renderEquipmentIconDataUrl(params: {
  imageUrl: string
  size: IconExportSize
  rarity?: IconRarityFrame
  pixelCrisp?: boolean
  paddingRatio?: number
}): Promise<string> {
  const {
    imageUrl,
    size,
    rarity = 'none',
    pixelCrisp = false,
    paddingRatio = 0.1,
  } = params

  // Preview sizes (`32/64/128/256`) share a single cached 256px scan (16× fewer pixels than 1024px);
  // full 1024px download exports preserve full native resolution.
  const scanMaxDim = size <= 256 ? 256 : 0
  const { canvas: srcCanvas, bounds } = await getCachedIconSource(imageUrl, scanMaxDim, pixelCrisp)

  const out = document.createElement('canvas')
  out.width = size
  out.height = size
  const ctx = out.getContext('2d')!

  const frameMeta = ICON_RARITY_FRAMES.find((f) => f.id === rarity)
  if (frameMeta && frameMeta.id !== 'none') {
    const radius = Math.max(2, Math.round(size * 0.12))
    const grad = ctx.createLinearGradient(0, 0, 0, size)
    grad.addColorStop(0, frameMeta.bgStart)
    grad.addColorStop(1, frameMeta.bgEnd)
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.roundRect(1, 1, size - 2, size - 2, radius)
    ctx.fill()

    // Subtle centered radial glow behind item silhouette
    const radial = ctx.createRadialGradient(
      size * 0.5,
      size * 0.45,
      size * 0.05,
      size * 0.5,
      size * 0.5,
      size * 0.52
    )
    radial.addColorStop(0, frameMeta.glow)
    radial.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = radial
    ctx.fillRect(1, 1, size - 2, size - 2)

    ctx.strokeStyle = frameMeta.border
    ctx.lineWidth = Math.max(1, Math.round(size / 32))
    ctx.beginPath()
    ctx.roundRect(
      ctx.lineWidth / 2,
      ctx.lineWidth / 2,
      size - ctx.lineWidth,
      size - ctx.lineWidth,
      radius
    )
    ctx.stroke()
  }

  const rect = computeCenteredSquareIconRect(bounds, size, paddingRatio)
  ctx.imageSmoothingEnabled = !pixelCrisp
  if (!pixelCrisp) {
    ctx.imageSmoothingQuality = 'high'
  }
  ctx.drawImage(
    srcCanvas,
    bounds.minX,
    bounds.minY,
    bounds.width,
    bounds.height,
    rect.dx,
    rect.dy,
    rect.dw,
    rect.dh
  )

  return out.toDataURL('image/png')
}

/** Trigger a browser download of a rendered equipment icon PNG */
export async function downloadEquipmentIconPng(params: {
  imageUrl: string
  filename: string
  size: IconExportSize
  rarity?: IconRarityFrame
  pixelCrisp?: boolean
}): Promise<void> {
  const dataUrl = await renderEquipmentIconDataUrl(params)
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = params.filename.endsWith('.png') ? params.filename : `${params.filename}.png`
  document.body.appendChild(a)
  a.click()
  a.remove()
}
