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
    paddingRatio = 0.1,
    fullBleed = false,
    silhouetteMode = false,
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
      sctx.drawImage(srcCanvas, 0, 0, size, size)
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
      sctx.drawImage(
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
    const iw = srcCanvas.width
    const ih = srcCanvas.height
    const scale = Math.max(size / Math.max(1, iw), size / Math.max(1, ih))
    const dw = Math.round(iw * scale)
    const dh = Math.round(ih * scale)
    ctx.drawImage(srcCanvas, Math.round((size - dw) / 2), Math.round((size - dh) / 2), dw, dh)
    ctx.restore()
  } else {
    const rect = computeCenteredSquareIconRect(bounds, size, paddingRatio)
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
