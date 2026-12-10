/**
 * Zero-cost local RPG Prop, Equipment & Skill Icon renderer & atlas exporter (`$0`).
 * Shared across Phase 2 (`体模与装扮`) and Phase 4 (`道具与图标工坊`) so every item icon
 * follows identical tight-alpha centering, rarity framing, silhouette QA, and atlas packing rules.
 */

import JSZip from 'jszip'
import type { SyncExportFilePayload } from '@shared/types'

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

/**
 * Pure helper: convert a target bitmap pixel dimension into exact 1:1 physical CSS pixels on HiDPI/Retina screens.
 * Example: a 128x128 bitmap displayed at 64x64 CSS px on a 2x Retina display renders 1:1 physical pixels with zero blur.
 */
export function getRetinaPhysicalCssSize(pixelSize: number, dpr = 1): number {
  const safeDpr = Math.max(1, Math.min(4, Number.isFinite(dpr) ? dpr : 1))
  return Math.max(8, Math.round((pixelSize / safeDpr) * 100) / 100)
}

/**
 * Pure helper: alpha-safe 3x3 unsharp mask (Photoshop "Bicubic Sharper" style) for downscaled HD-2D icons.
 * Only blends opaque/semi-opaque neighbors (`alpha >= 32`) so transparent icon silhouettes never develop dark or bright halos.
 */
export function applyGentleIconUnsharpMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number
): void {
  if (amount <= 0.001 || width < 3 || height < 3) return
  const src = new Uint8ClampedArray(rgba)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4
      const ca = src[idx + 3]
      if (ca < 32) continue

      let sumR = 0
      let sumG = 0
      let sumB = 0
      let weightSum = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nIdx = ((y + dy) * width + (x + dx)) * 4
          const na = src[nIdx + 3]
          if (na < 32) continue
          const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1
          sumR += src[nIdx] * w
          sumG += src[nIdx + 1] * w
          sumB += src[nIdx + 2] * w
          weightSum += w
        }
      }
      if (weightSum <= 0) continue
      const blurR = sumR / weightSum
      const blurG = sumG / weightSum
      const blurB = sumB / weightSum

      const r = Math.round(src[idx] + (src[idx] - blurR) * amount)
      const g = Math.round(src[idx + 1] + (src[idx + 1] - blurG) * amount)
      const b = Math.round(src[idx + 2] + (src[idx + 2] - blurB) * amount)
      rgba[idx] = r < 0 ? 0 : r > 255 ? 255 : r
      rgba[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g
      rgba[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b
    }
  }
}

/**
 * Progressive multi-step halving downscaler for crisp HD-2D icons.
 * Avoids Canvas2D's muddy single-step 8x/16x reduction by halving iteratively until within 2x of target.
 */
function renderCroppedRegionHighQuality(params: {
  source: HTMLImageElement | HTMLCanvasElement
  sx: number
  sy: number
  sw: number
  sh: number
  dw: number
  dh: number
  pixelCrisp: boolean
  sharpenAmount?: number
}): HTMLCanvasElement {
  const { source, sx, sy, sw, sh, dw, dh, pixelCrisp, sharpenAmount = 0 } = params
  if (pixelCrisp) {
    const out = document.createElement('canvas')
    out.width = dw
    out.height = dh
    const ctx = out.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, dw, dh)
    return out
  }

  // Step 1: Isolate exact tight crop region at native resolution (or at most 2x intermediate if huge)
  let curW = Math.max(dw, Math.round(sw))
  let curH = Math.max(dh, Math.round(sh))
  let cur = document.createElement('canvas')
  cur.width = curW
  cur.height = curH
  const initCtx = cur.getContext('2d')!
  initCtx.imageSmoothingEnabled = true
  initCtx.imageSmoothingQuality = 'high'
  initCtx.drawImage(source, sx, sy, sw, sh, 0, 0, curW, curH)

  // Step 2: Progressive halving whenever remaining ratio exceeds 2x
  while (curW > dw * 2 || curH > dh * 2) {
    const nextW = Math.max(dw, Math.round(curW / 2))
    const nextH = Math.max(dh, Math.round(curH / 2))
    const next = document.createElement('canvas')
    next.width = nextW
    next.height = nextH
    const nCtx = next.getContext('2d')!
    nCtx.imageSmoothingEnabled = true
    nCtx.imageSmoothingQuality = 'high'
    nCtx.drawImage(cur, 0, 0, curW, curH, 0, 0, nextW, nextH)
    cur = next
    curW = nextW
    curH = nextH
  }

  // Step 3: Final exact pass to `(dw, dh)` + gentle alpha-safe micro-sharpen
  if (curW !== dw || curH !== dh) {
    const finalCanvas = document.createElement('canvas')
    finalCanvas.width = dw
    finalCanvas.height = dh
    const fCtx = finalCanvas.getContext('2d', { willReadFrequently: sharpenAmount > 0 })!
    fCtx.imageSmoothingEnabled = true
    fCtx.imageSmoothingQuality = 'high'
    fCtx.drawImage(cur, 0, 0, curW, curH, 0, 0, dw, dh)
    cur = finalCanvas
  }

  if (sharpenAmount > 0 && dw >= 16 && dh >= 16) {
    const ctx = cur.getContext('2d', { willReadFrequently: true })!
    const imgData = ctx.getImageData(0, 0, dw, dh)
    applyGentleIconUnsharpMask(imgData.data, dw, dh, sharpenAmount)
    ctx.putImageData(imgData, 0, 0)
  }

  return cur
}

interface CachedIconSource {
  img: HTMLImageElement
  nativeWidth: number
  nativeHeight: number
  nativeBounds: AlphaBounds
}

const MAX_ICON_SOURCE_CACHE = 48
const iconSourceCache = new Map<string, Promise<CachedIconSource>>()

/**
 * Decode ONCE per `imageUrl`, measure tight alpha bounds on a fast 256px scan, and map those bounds
 * back onto the full native `HTMLImageElement` resolution so every size (`32/64/128/256/1024px`)
 * downsamples directly from crisp native pixels with zero double-resampling blur!
 */
function getCachedIconSource(imageUrl: string): Promise<CachedIconSource> {
  const existing = iconSourceCache.get(imageUrl)
  if (existing) {
    iconSourceCache.delete(imageUrl)
    iconSourceCache.set(imageUrl, existing)
    return existing
  }

  const task = loadHtmlImage(imageUrl)
    .then((img) => {
      const natW = img.naturalWidth || img.width
      const natH = img.naturalHeight || img.height
      const maxDim = Math.max(natW, natH)
      const scanScale = maxDim > 256 ? 256 / maxDim : 1
      const sw = Math.max(1, Math.round(natW * scanScale))
      const sh = Math.max(1, Math.round(natH * scanScale))
      const scanCanvas = document.createElement('canvas')
      scanCanvas.width = sw
      scanCanvas.height = sh
      const sCtx = scanCanvas.getContext('2d', { willReadFrequently: true })!
      sCtx.imageSmoothingEnabled = true
      sCtx.imageSmoothingQuality = 'medium'
      sCtx.drawImage(img, 0, 0, sw, sh)
      const imgData = sCtx.getImageData(0, 0, sw, sh)
      const scanBounds = computeTightAlphaBounds(imgData.data, sw, sh)

      const invX = natW / sw
      const invY = natH / sh
      const pad = scanScale < 1 ? Math.ceil(invX) : 0
      const minX = Math.max(0, Math.floor(scanBounds.minX * invX) - pad)
      const minY = Math.max(0, Math.floor(scanBounds.minY * invY) - pad)
      const maxX = Math.min(natW - 1, Math.ceil((scanBounds.maxX + 1) * invX) - 1 + pad)
      const maxY = Math.min(natH - 1, Math.ceil((scanBounds.maxY + 1) * invY) - 1 + pad)

      return {
        img,
        nativeWidth: natW,
        nativeHeight: natH,
        nativeBounds: {
          minX,
          minY,
          maxX,
          maxY,
          width: Math.max(1, maxX - minX + 1),
          height: Math.max(1, maxY - minY + 1),
        },
      }
    })
    .catch((err) => {
      iconSourceCache.delete(imageUrl)
      throw err
    })

  iconSourceCache.set(imageUrl, task)
  if (iconSourceCache.size > MAX_ICON_SOURCE_CACHE) {
    const oldestKey = iconSourceCache.keys().next().value
    if (oldestKey !== undefined) iconSourceCache.delete(oldestKey)
  }
  return task
}

export interface IconAtlasFrameRect {
  x: number
  y: number
  w: number
  h: number
}

export interface IconAtlasLayout {
  cols: number
  rows: number
  cellSize: number
  paddingPx: number
  sheetWidth: number
  sheetHeight: number
  frames: Record<
    string,
    {
      frame: IconAtlasFrameRect
      sourceSize: { w: number; h: number }
      trimmed: false
      rotated: false
    }
  >
}

/**
 * Pure deterministic grid atlas packer for RPG icon sheets (TexturePacker / Godot / Unity compatible).
 */
export function computeIconAtlasLayout(
  ids: readonly string[],
  cellSize: number,
  paddingPx = 2
): IconAtlasLayout {
  const count = Math.max(1, ids.length)
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)))
  const rows = Math.max(1, Math.ceil(count / cols))
  const pad = Math.max(0, Math.round(paddingPx))
  const stride = cellSize + pad
  const sheetWidth = cols * stride + pad
  const sheetHeight = rows * stride + pad

  const frames: IconAtlasLayout['frames'] = {}
  ids.forEach((id, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    frames[id] = {
      frame: {
        x: pad + col * stride,
        y: pad + row * stride,
        w: cellSize,
        h: cellSize,
      },
      sourceSize: { w: cellSize, h: cellSize },
      trimmed: false,
      rotated: false,
    }
  })

  return { cols, rows, cellSize, paddingPx: pad, sheetWidth, sheetHeight, frames }
}

export interface RenderIconParams {
  imageUrl: string
  size: IconExportSize
  rarity?: IconRarityFrame
  pixelCrisp?: boolean
  paddingRatio?: number
  /** WorldMetrics Layer 3 icon fill ratio [0.6..0.92] (overrides paddingRatio as `(1 - fillRatio) / 2`) */
  fillRatio?: number
  /** Full-bleed opaque skill icon: clips cleanly inside the rounded slot instead of shrinking */
  fullBleed?: boolean
  /** AAA Black-Fill Silhouette Blind Test: fills opaque silhouette solid black over light paper */
  silhouetteMode?: boolean
}

function drawRarityFrameBackground(
  ctx: CanvasRenderingContext2D,
  size: number,
  frameMeta: (typeof ICON_RARITY_FRAMES)[number]
) {
  const radius = Math.max(2, Math.round(size * 0.12))
  const grad = ctx.createLinearGradient(0, 0, 0, size)
  grad.addColorStop(0, frameMeta.bgStart)
  grad.addColorStop(1, frameMeta.bgEnd)
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.roundRect(1, 1, size - 2, size - 2, radius)
  ctx.fill()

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
}

function drawRarityFrameBorder(
  ctx: CanvasRenderingContext2D,
  size: number,
  frameMeta: (typeof ICON_RARITY_FRAMES)[number]
) {
  const radius = Math.max(2, Math.round(size * 0.12))
  const lw = Math.max(1, Math.round(size / 32))
  ctx.strokeStyle = frameMeta.border
  ctx.lineWidth = lw
  ctx.beginPath()
  ctx.roundRect(lw / 2, lw / 2, size - lw, size - lw, radius)
  ctx.stroke()

  // Colorblind-safe geometric corner accents for Epic & Legendary tiers
  if (size >= 48 && (frameMeta.id === 'epic' || frameMeta.id === 'legendary')) {
    const pip = Math.max(2, Math.round(size * 0.06))
    const inset = lw + Math.max(2, Math.round(size * 0.04))
    ctx.fillStyle = frameMeta.border
    const corners = [
      [inset, inset],
      [size - inset - pip, inset],
      [inset, size - inset - pip],
      [size - inset - pip, size - inset - pip],
    ]
    for (const [cx, cy] of corners) {
      if (frameMeta.id === 'legendary') {
        const half = pip / 2
        ctx.beginPath()
        ctx.moveTo(cx + half, cy - 1)
        ctx.lineTo(cx + pip + 1, cy + half)
        ctx.lineTo(cx + half, cy + pip + 1)
        ctx.lineTo(cx - 1, cy + half)
        ctx.closePath()
        ctx.fill()
      } else {
        ctx.fillRect(cx, cy, pip, pip)
      }
    }
  }
}

/**
 * Render an equipment/prop/skill image into a crisp square `<canvas>` (`32/64/128/256/1024px`)
 * with tight alpha centering, optional RPG rarity frame, full-bleed skill clipping, or AAA silhouette test.
 */
export async function renderEquipmentIconCanvas(params: RenderIconParams): Promise<HTMLCanvasElement> {
  const {
    imageUrl,
    size,
    rarity = 'none',
    pixelCrisp = false,
    fillRatio,
    paddingRatio: rawPaddingRatio = 0.1,
    fullBleed = false,
    silhouetteMode = false,
  } = params
  const paddingRatio =
    typeof fillRatio === 'number' && Number.isFinite(fillRatio)
      ? Math.max(0.04, Math.min(0.22, (1 - Math.max(0.56, Math.min(0.92, fillRatio))) / 2))
      : rawPaddingRatio

  const { img, nativeWidth, nativeHeight, nativeBounds: bounds } = await getCachedIconSource(
    imageUrl
  )
  const sharpenAmount = pixelCrisp ? 0 : size <= 64 ? 0.34 : size <= 128 ? 0.26 : size <= 256 ? 0.16 : 0

  const out = document.createElement('canvas')
  out.width = size
  out.height = size
  const ctx = out.getContext('2d')!

  const frameMeta = ICON_RARITY_FRAMES.find((f) => f.id === rarity)
  const radius = Math.max(2, Math.round(size * 0.12))

  if (silhouetteMode) {
    // High-contrast light neutral test paper so solid black silhouette jumps immediately at 32px
    ctx.fillStyle = '#E2E8F0'
    ctx.beginPath()
    ctx.roundRect(0, 0, size, size, radius)
    ctx.fill()

    const sil = document.createElement('canvas')
    sil.width = size
    sil.height = size
    const sctx = sil.getContext('2d')!
    sctx.imageSmoothingEnabled = !pixelCrisp
    if (!pixelCrisp) sctx.imageSmoothingQuality = 'high'

    if (fullBleed) {
      // For opaque full-bleed skill icons, threshold luminance to inspect dominant bright focal shape
      const crispFull = renderCroppedRegionHighQuality({
        source: img,
        sx: 0,
        sy: 0,
        sw: nativeWidth,
        sh: nativeHeight,
        dw: size,
        dh: size,
        pixelCrisp,
      })
      sctx.drawImage(crispFull, 0, 0)
      const data = sctx.getImageData(0, 0, size, size)
      const px = data.data
      for (let i = 0; i < px.length; i += 4) {
        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
        const on = px[i + 3] >= 32 && lum >= 105
        px[i] = on ? 11 : 226
        px[i + 1] = on ? 14 : 232
        px[i + 2] = on ? 20 : 240
        px[i + 3] = 255
      }
      sctx.putImageData(data, 0, 0)
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(0, 0, size, size, radius)
      ctx.clip()
      ctx.drawImage(sil, 0, 0)
      ctx.restore()
    } else {
      const rect = computeCenteredSquareIconRect(bounds, size, paddingRatio)
      const crispCrop = renderCroppedRegionHighQuality({
        source: img,
        sx: bounds.minX,
        sy: bounds.minY,
        sw: bounds.width,
        sh: bounds.height,
        dw: rect.dw,
        dh: rect.dh,
        pixelCrisp,
      })
      sctx.drawImage(crispCrop, rect.dx, rect.dy)
      sctx.globalCompositeOperation = 'source-in'
      sctx.fillStyle = '#0B0E14'
      sctx.fillRect(0, 0, size, size)
      ctx.drawImage(sil, 0, 0)
    }
    return out
  }

  if (frameMeta && frameMeta.id !== 'none' && !fullBleed) {
    drawRarityFrameBackground(ctx, size, frameMeta)
  }

  ctx.imageSmoothingEnabled = !pixelCrisp
  if (!pixelCrisp) {
    ctx.imageSmoothingQuality = 'high'
  }

  if (fullBleed) {
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(1, 1, size - 2, size - 2, radius)
    ctx.clip()
    const scale = Math.max(size / Math.max(1, nativeWidth), size / Math.max(1, nativeHeight))
    const dw = Math.max(1, Math.round(nativeWidth * scale))
    const dh = Math.max(1, Math.round(nativeHeight * scale))
    const crispFull = renderCroppedRegionHighQuality({
      source: img,
      sx: 0,
      sy: 0,
      sw: nativeWidth,
      sh: nativeHeight,
      dw,
      dh,
      pixelCrisp,
      sharpenAmount,
    })
    ctx.drawImage(crispFull, Math.round((size - dw) / 2), Math.round((size - dh) / 2))
    ctx.restore()
  } else {
    const rect = computeCenteredSquareIconRect(bounds, size, paddingRatio)
    const crispCrop = renderCroppedRegionHighQuality({
      source: img,
      sx: bounds.minX,
      sy: bounds.minY,
      sw: bounds.width,
      sh: bounds.height,
      dw: rect.dw,
      dh: rect.dh,
      pixelCrisp,
      sharpenAmount,
    })
    ctx.drawImage(crispCrop, rect.dx, rect.dy)
  }

  if (frameMeta && frameMeta.id !== 'none') {
    drawRarityFrameBorder(ctx, size, frameMeta)
  }

  return out
}

/**
 * Render an equipment/prop/skill image into a crisp square icon PNG data URL (`32/64/128/256/1024px`)
 * with tight alpha centering and optional RPG rarity frame.
 */
export async function renderEquipmentIconDataUrl(params: RenderIconParams): Promise<string> {
  const canvas = await renderEquipmentIconCanvas(params)
  return canvas.toDataURL('image/png')
}

export interface IconPackExportItem {
  id: string
  name: string
  category: string
  imageUrl: string
  rarity?: IconRarityFrame
  fullBleed?: boolean
  pixelCrisp?: boolean
}

function stripDataUrlPrefix(dataUrl: string): string {
  const idx = dataUrl.indexOf(',')
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl
}

/**
 * Build a multi-size RPG icon bundle (individual PNGs per size + packed sprite atlas PNG +
 * TexturePacker/Godot/Unity JSON atlas + manifest.json) ready for ZIP download OR local disk sync.
 */
export async function buildIconPackExportFiles(params: {
  items: IconPackExportItem[]
  sizes: IconExportSize[]
  overrideRarity?: IconRarityFrame | 'per_item'
  includeAtlas?: boolean
}): Promise<SyncExportFilePayload[]> {
  const { items, sizes, overrideRarity = 'per_item', includeAtlas = true } = params
  const files: SyncExportFilePayload[] = []
  const uniqueSizes = Array.from(new Set(sizes)).sort((a, b) => a - b)

  for (const sz of uniqueSizes) {
    const renderedCanvases: { item: IconPackExportItem; canvas: HTMLCanvasElement }[] = []
    for (const item of items) {
      const rarity: IconRarityFrame =
        overrideRarity === 'per_item' ? item.rarity || 'none' : overrideRarity
      const canvas = await renderEquipmentIconCanvas({
        imageUrl: item.imageUrl,
        size: sz,
        rarity: sz === 1024 ? 'none' : rarity,
        pixelCrisp: item.pixelCrisp,
        fullBleed: item.fullBleed,
      })
      renderedCanvases.push({ item, canvas })
      files.push({
        relativePath: `icons_${sz}px/${item.id}.png`,
        encoding: 'base64',
        content: stripDataUrlPrefix(canvas.toDataURL('image/png')),
      })
    }

    if (includeAtlas && renderedCanvases.length > 0 && sz <= 256) {
      const layout = computeIconAtlasLayout(
        renderedCanvases.map((r) => r.item.id),
        sz,
        2
      )
      const atlasCanvas = document.createElement('canvas')
      atlasCanvas.width = layout.sheetWidth
      atlasCanvas.height = layout.sheetHeight
      const actx = atlasCanvas.getContext('2d')!
      actx.imageSmoothingEnabled = false
      for (const { item, canvas } of renderedCanvases) {
        const rect = layout.frames[item.id].frame
        actx.drawImage(canvas, rect.x, rect.y, rect.w, rect.h)
      }
      const atlasPngName = `icons_atlas_${sz}px.png`
      files.push({
        relativePath: atlasPngName,
        encoding: 'base64',
        content: stripDataUrlPrefix(atlasCanvas.toDataURL('image/png')),
      })
      const atlasJson = {
        frames: layout.frames,
        meta: {
          app: 'PixelForge Studio',
          image: atlasPngName,
          format: 'RGBA8888',
          size: { w: layout.sheetWidth, h: layout.sheetHeight },
          scale: '1',
        },
      }
      files.push({
        relativePath: `icons_atlas_${sz}px.json`,
        encoding: 'utf8',
        content: `${JSON.stringify(atlasJson, null, 2)}\n`,
      })
    }
  }

  const manifest = {
    generator: 'PixelForge Studio · Prop & Icon Workshop',
    generatedAt: new Date().toISOString(),
    sizes: uniqueSizes,
    itemCount: items.length,
    items: items.map((i) => ({
      id: i.id,
      name: i.name,
      category: i.category,
      rarity: overrideRarity === 'per_item' ? i.rarity || 'none' : overrideRarity,
      fullBleed: Boolean(i.fullBleed),
    })),
  }
  files.push({
    relativePath: 'icon_pack_manifest.json',
    encoding: 'utf8',
    content: `${JSON.stringify(manifest, null, 2)}\n`,
  })

  return files
}

/** Package multi-size icons + atlas PNG/JSON into a downloadable `.ZIP` Blob. */
export async function exportIconPackZipBlob(params: {
  items: IconPackExportItem[]
  sizes: IconExportSize[]
  overrideRarity?: IconRarityFrame | 'per_item'
  includeAtlas?: boolean
}): Promise<Blob> {
  const files = await buildIconPackExportFiles(params)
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

/** Trigger a browser download of a rendered equipment/prop/skill icon PNG */
export async function downloadEquipmentIconPng(params: {
  imageUrl: string
  filename: string
  size: IconExportSize
  rarity?: IconRarityFrame
  pixelCrisp?: boolean
  fullBleed?: boolean
}): Promise<void> {
  const dataUrl = await renderEquipmentIconDataUrl(params)
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = params.filename.endsWith('.png') ? params.filename : `${params.filename}.png`
  document.body.appendChild(a)
  a.click()
  a.remove()
}
