/**
 * Zero-cost local 9-Slice UI Renderer, 4-State Button Generator & Godot 4 / Unity Engine Exporter (`$0`).
 * - Tightly crops transparent margins around generated UI frames so 9-slice margins align cleanly to frame edges.
 * - Renders true 9-patch Canvas2D stretching (4 unstretched corners + 4 cleanly stretched edges + 1 center).
 * - Derives all 4 commercial button states (`normal`, `hover`, `pressed`, `disabled`) locally at `$0`.
 * - Exports Godot 4 `StyleBoxTexture` `.tres` files + Unity Sprite 9-Slice `Vector4(left, bottom, right, top)` JSON +
 *   cropped PNGs + editable Nano Banana 3 `.svg` files as `.ZIP` or direct disk sync.
 */

import JSZip from 'jszip'
import type { NineSliceMargins, SyncExportFilePayload, UiAsset } from '@shared/types'
import { computeTightAlphaBounds } from './iconExport'

export type UiButtonState = 'normal' | 'hover' | 'pressed' | 'disabled'

export interface PixelNineSliceMargins {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * Pure helper: convert normalized 9-slice ratios (0.04..0.44) into exact integer pixel borders
 * for a given cropped UI texture width & height (guarantees left+right < width and top+bottom < height).
 */
export function resolvePixelNineSliceMargins(
  width: number,
  height: number,
  margins: NineSliceMargins
): PixelNineSliceMargins {
  const w = Math.max(4, Math.round(width))
  const h = Math.max(4, Math.round(height))
  const maxX = Math.max(1, Math.floor((w - 2) / 2))
  const maxY = Math.max(1, Math.floor((h - 2) / 2))
  return {
    left: Math.max(1, Math.min(maxX, Math.round(w * margins.left))),
    right: Math.max(1, Math.min(maxX, Math.round(w * margins.right))),
    top: Math.max(1, Math.min(maxY, Math.round(h * margins.top))),
    bottom: Math.max(1, Math.min(maxY, Math.round(h * margins.bottom))),
  }
}

/**
 * Pure helper: generate a ready-to-use Godot 4 `StyleBoxTexture` `.tres` resource referencing
 * the exported PNG and exact 9-slice `texture_margin_*` coordinates.
 */
export function buildGodot4StyleBoxTextureTres(params: {
  textureFilename: string
  pixelMargins: PixelNineSliceMargins
  contentPaddingPx?: number
}): string {
  const { textureFilename, pixelMargins, contentPaddingPx = 12 } = params
  return `[gd_resource type="StyleBoxTexture" load_steps=2 format=3]

[ext_resource type="Texture2D" path="res://${textureFilename}" id="1_ui"]

[resource]
content_margin_left = ${contentPaddingPx}.0
content_margin_top = ${contentPaddingPx}.0
content_margin_right = ${contentPaddingPx}.0
content_margin_bottom = ${contentPaddingPx}.0
texture = ExtResource("1_ui")
texture_margin_left = ${pixelMargins.left}.0
texture_margin_top = ${pixelMargins.top}.0
texture_margin_right = ${pixelMargins.right}.0
texture_margin_bottom = ${pixelMargins.bottom}.0
axis_stretch_horizontal = 0
axis_stretch_vertical = 0
`
}

/**
 * Pure helper: build a Unity Sprite Importer 9-Slice border config (`Vector4(left, bottom, right, top)`).
 */
export function buildUnityNineSliceManifest(
  entries: Array<{
    id: string
    name: string
    category: string
    textureFile: string
    svgFile?: string
    width: number
    height: number
    pixelMargins: PixelNineSliceMargins
  }>
) {
  return {
    generator: 'PixelForge Studio · UI Workshop (Phase 5)',
    generatedAt: new Date().toISOString(),
    unityNote:
      'In Unity Sprite Editor, set Border (L, B, R, T) to spriteBorderLBRT and Image.type = Image.Type.Sliced.',
    godotNote:
      'Import accompanying *_stylebox.tres directly onto Godot 4 PanelContainer / Button / NinePatchRect.',
    assets: entries.map((e) => ({
      id: e.id,
      name: e.name,
      category: e.category,
      textureFile: e.textureFile,
      svgFile: e.svgFile || null,
      croppedSize: { width: e.width, height: e.height },
      godotTextureMargins: e.pixelMargins,
      unitySpriteBorderLBRT: {
        left: e.pixelMargins.left,
        bottom: e.pixelMargins.bottom,
        right: e.pixelMargins.right,
        top: e.pixelMargins.top,
      },
    })),
  }
}

interface CachedCroppedUi {
  canvas: HTMLCanvasElement
  width: number
  height: number
}

const MAX_UI_CACHE = 32
const croppedUiCache = new Map<string, Promise<CachedCroppedUi>>()

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('加载 UI 图片失败'))
    img.src = src
  })
}

/**
 * Tightly crop transparent outer padding of a generated UI PNG ONCE and cache the resulting
 * cropped canvas (bounds scanned at <= 512px max dimension, then cropped at crisp target width).
 */
export function getCroppedUiCanvas(
  imageUrl: string,
  maxOutputDim = 1024,
  pixelCrisp = false
): Promise<CachedCroppedUi> {
  const key = `${imageUrl}|${maxOutputDim}|${pixelCrisp ? 1 : 0}`
  const existing = croppedUiCache.get(key)
  if (existing) {
    croppedUiCache.delete(key)
    croppedUiCache.set(key, existing)
    return existing
  }

  const task = loadHtmlImage(imageUrl)
    .then((img) => {
      const natW = img.naturalWidth || img.width
      const natH = img.naturalHeight || img.height
      const scanScale = Math.max(natW, natH) > 512 ? 512 / Math.max(natW, natH) : 1
      const scanW = Math.max(1, Math.round(natW * scanScale))
      const scanH = Math.max(1, Math.round(natH * scanScale))

      const scanCanvas = document.createElement('canvas')
      scanCanvas.width = scanW
      scanCanvas.height = scanH
      const sctx = scanCanvas.getContext('2d', { willReadFrequently: true })!
      sctx.drawImage(img, 0, 0, scanW, scanH)
      const bounds = computeTightAlphaBounds(
        sctx.getImageData(0, 0, scanW, scanH).data,
        scanW,
        scanH,
        18
      )

      const srcX = Math.max(0, Math.floor(bounds.minX / scanScale))
      const srcY = Math.max(0, Math.floor(bounds.minY / scanScale))
      const srcW = Math.max(4, Math.min(natW - srcX, Math.ceil(bounds.width / scanScale)))
      const srcH = Math.max(4, Math.min(natH - srcY, Math.ceil(bounds.height / scanScale)))

      const outScale =
        maxOutputDim > 0 && Math.max(srcW, srcH) > maxOutputDim
          ? maxOutputDim / Math.max(srcW, srcH)
          : 1
      const outW = Math.max(4, Math.round(srcW * outScale))
      const outH = Math.max(4, Math.round(srcH * outScale))

      const out = document.createElement('canvas')
      out.width = outW
      out.height = outH
      const octx = out.getContext('2d')!
      octx.imageSmoothingEnabled = !pixelCrisp
      if (!pixelCrisp) octx.imageSmoothingQuality = 'high'
      octx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outW, outH)

      return { canvas: out, width: outW, height: outH }
    })
    .catch((err) => {
      croppedUiCache.delete(key)
      throw err
    })

  croppedUiCache.set(key, task)
  if (croppedUiCache.size > MAX_UI_CACHE) {
    const oldest = croppedUiCache.keys().next().value
    if (oldest !== undefined) croppedUiCache.delete(oldest)
  }
  return task
}

/**
 * Derive one of the 4 standard engine button states (`normal / hover / pressed / disabled`)
 * locally at `$0` from a tightly cropped base button canvas.
 */
export function renderButtonStateCanvas(
  base: HTMLCanvasElement,
  state: UiButtonState
): HTMLCanvasElement {
  const out = document.createElement('canvas')
  out.width = base.width
  out.height = base.height
  const ctx = out.getContext('2d')!

  if (state === 'normal') {
    ctx.drawImage(base, 0, 0)
    return out
  }
  if (state === 'hover') {
    ctx.filter = 'brightness(1.16) saturate(1.12)'
    ctx.drawImage(base, 0, 0)
    ctx.filter = 'none'
    return out
  }
  if (state === 'pressed') {
    ctx.filter = 'brightness(0.86) contrast(1.08)'
    ctx.drawImage(base, 0, 2)
    ctx.filter = 'none'
    return out
  }
  // disabled
  ctx.filter = 'grayscale(0.92) brightness(0.68) opacity(0.75)'
  ctx.drawImage(base, 0, 0)
  ctx.filter = 'none'
  return out
}

/**
 * True 9-Slice (Nine-Patch) Canvas2D renderer:
 * Draws all 4 corners at crisp unstretched proportions while stretching ONLY the 4 edge strips
 * and center region to arbitrary `(targetW, targetH)`!
 */
export function drawNineSliceOnCanvas(
  ctx: CanvasRenderingContext2D,
  src: HTMLCanvasElement,
  targetW: number,
  targetH: number,
  margins: NineSliceMargins,
  opts?: { pixelCrisp?: boolean; cornerScale?: number }
): void {
  const sw = src.width
  const sh = src.height
  if (sw < 4 || sh < 4 || targetW < 4 || targetH < 4) return

  const pm = resolvePixelNineSliceMargins(sw, sh, margins)
  const smw = Math.max(1, sw - pm.left - pm.right)
  const smh = Math.max(1, sh - pm.top - pm.bottom)

  // Scale corner thickness proportionally so corners never overlap when target box is compact
  const userCornerScale = opts?.cornerScale ?? 1
  const naturalCornerScale = Math.min(
    userCornerScale,
    targetW / Math.max(1, (pm.left + pm.right) * 1.15),
    targetH / Math.max(1, (pm.top + pm.bottom) * 1.15)
  )
  const dl = Math.max(1, Math.round(pm.left * naturalCornerScale))
  const dr = Math.max(1, Math.round(pm.right * naturalCornerScale))
  const dt = Math.max(1, Math.round(pm.top * naturalCornerScale))
  const db = Math.max(1, Math.round(pm.bottom * naturalCornerScale))
  const dmw = Math.max(0, targetW - dl - dr)
  const dmh = Math.max(0, targetH - dt - db)

  const smooth = !(opts?.pixelCrisp ?? false)
  ctx.imageSmoothingEnabled = smooth
  if (smooth) ctx.imageSmoothingQuality = 'high'

  // 4 Corners (unstretched aspect!)
  ctx.drawImage(src, 0, 0, pm.left, pm.top, 0, 0, dl, dt)
  ctx.drawImage(src, sw - pm.right, 0, pm.right, pm.top, targetW - dr, 0, dr, dt)
  ctx.drawImage(src, 0, sh - pm.bottom, pm.left, pm.bottom, 0, targetH - db, dl, db)
  ctx.drawImage(
    src,
    sw - pm.right,
    sh - pm.bottom,
    pm.right,
    pm.bottom,
    targetW - dr,
    targetH - db,
    dr,
    db
  )

  // Top & Bottom horizontal edges
  if (dmw > 0) {
    ctx.drawImage(src, pm.left, 0, smw, pm.top, dl, 0, dmw, dt)
    ctx.drawImage(src, pm.left, sh - pm.bottom, smw, pm.bottom, dl, targetH - db, dmw, db)
  }

  // Left & Right vertical edges
  if (dmh > 0) {
    ctx.drawImage(src, 0, pm.top, pm.left, smh, 0, dt, dl, dmh)
    ctx.drawImage(src, sw - pm.right, pm.top, pm.right, smh, targetW - dr, dt, dr, dmh)
  }

  // Center fill
  if (dmw > 0 && dmh > 0) {
    ctx.drawImage(src, pm.left, pm.top, smw, smh, dl, dt, dmw, dmh)
  }
}

function stripDataUrlPrefix(dataUrl: string): string {
  const idx = dataUrl.indexOf(',')
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl
}

/**
 * Build a complete commercial Godot 4 + Unity 9-Slice UI pack:
 * - Tightly cropped PNG per UI asset (+ derived 4-state PNGs for `button` assets!)
 * - Accompanying editable `.svg` when asset was generated with Nano Banana 3 `svg_layering`
 * - Godot 4 `StyleBoxTexture` `.tres` files with exact `texture_margin_*` values
 * - Unity `unity_nine_slice_borders.json` manifest
 */
export async function buildUiPackExportFiles(params: {
  assets: UiAsset[]
  maxDim?: 256 | 512 | 1024
  includeButtonStates?: boolean
}): Promise<SyncExportFilePayload[]> {
  const { assets, maxDim = 512, includeButtonStates = true } = params
  const files: SyncExportFilePayload[] = []
  const manifestEntries: Parameters<typeof buildUnityNineSliceManifest>[0] = []

  for (const asset of assets) {
    if (!asset.imageUrl) continue
    const cropped = await getCroppedUiCanvas(asset.imageUrl, maxDim, asset.isPixelStyle)
    const pixelMargins = resolvePixelNineSliceMargins(
      cropped.width,
      cropped.height,
      asset.sliceMargins
    )
    const texRel = `ui/${asset.id}.png`
    files.push({
      relativePath: texRel,
      encoding: 'base64',
      content: stripDataUrlPrefix(cropped.canvas.toDataURL('image/png')),
    })

    // Godot 4 StyleBoxTexture .tres
    files.push({
      relativePath: `ui/${asset.id}_stylebox.tres`,
      encoding: 'utf8',
      content: buildGodot4StyleBoxTextureTres({
        textureFilename: texRel,
        pixelMargins,
        contentPaddingPx: asset.category === 'panel' ? 16 : 8,
      }),
    })

    // Auto-derived 4-state button textures & Godot StyleBoxes
    if (includeButtonStates && asset.category === 'button') {
      for (const state of ['hover', 'pressed', 'disabled'] as UiButtonState[]) {
        const stCanvas = renderButtonStateCanvas(cropped.canvas, state)
        const stRel = `ui/${asset.id}_${state}.png`
        files.push({
          relativePath: stRel,
          encoding: 'base64',
          content: stripDataUrlPrefix(stCanvas.toDataURL('image/png')),
        })
        files.push({
          relativePath: `ui/${asset.id}_${state}_stylebox.tres`,
          encoding: 'utf8',
          content: buildGodot4StyleBoxTextureTres({
            textureFilename: stRel,
            pixelMargins,
            contentPaddingPx: 8,
          }),
        })
      }
    }

    // Editable layered SVG (when produced via Nano Banana 3 svg_layering)
    let svgRel: string | undefined
    if (asset.svgUrl) {
      try {
        const resp = await fetch(asset.svgUrl)
        if (resp.ok) {
          const svgText = await resp.text()
          svgRel = `ui/${asset.id}.svg`
          files.push({
            relativePath: svgRel,
            encoding: 'utf8',
            content: svgText,
          })
        }
      } catch {
        // non-fatal
      }
    }

    manifestEntries.push({
      id: asset.id,
      name: asset.name,
      category: asset.category,
      textureFile: texRel,
      svgFile: svgRel,
      width: cropped.width,
      height: cropped.height,
      pixelMargins,
    })
  }

  files.push({
    relativePath: 'ui_nine_slice_manifest.json',
    encoding: 'utf8',
    content: `${JSON.stringify(buildUnityNineSliceManifest(manifestEntries), null, 2)}\n`,
  })

  return files
}

/** Package all selected UI 9-slice textures, SVG vectors, Godot .tres, and Unity border JSON into `.ZIP`. */
export async function exportUiPackZipBlob(params: {
  assets: UiAsset[]
  maxDim?: 256 | 512 | 1024
  includeButtonStates?: boolean
}): Promise<Blob> {
  const files = await buildUiPackExportFiles(params)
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
