import JSZip from 'jszip'
import {
  estimateImageUnitUsd,
  estimateSvgLayeringUnitUsd,
  UI_CATEGORY_META,
  type GeminiImageSize,
  type NineSliceMargins,
  type SyncExportFilePayload,
  type UiAsset,
  type UiOutputMode,
} from '@shared/types'
import type { UiProgress } from '@shared/pipelines'
import {
  buildGodot4StyleBoxTextureTres,
  buildUiPackExportFiles,
  buildUnityNineSliceManifest,
  getCroppedUiCanvas,
  renderButtonStateCanvas,
  resolvePixelNineSliceMargins,
  type PixelNineSliceMargins,
  type UiButtonState,
} from '@/lib/uiExport'

export function formatUiError(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

export function slugifyUiSegment(raw: string, fallback = 'ui_asset'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || fallback
}

export function toCssVarSlug(raw: string, fallback = 'ui'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return cleaned || fallback
}

export function formatUiSlotLabel(slot: string): string {
  if (slot === 'base') return 'UI 主图'
  if (slot === 'reference') return '参考图'
  if (slot === 'svg') return '矢量 SVG'
  if (slot.startsWith('variant:')) {
    return `样式差分 · ${slot.slice('variant:'.length)}`
  }
  return slot
}

export function resolveUiAssetProgress(
  asset: Pick<UiAsset, 'imageUrl' | 'lastAudit'> & {
    progress?: UiProgress
    hasPreviewed?: boolean
    hasExported?: boolean
  }
): UiProgress {
  if (asset.progress) return asset.progress
  return {
    hasAssets: Boolean(asset.imageUrl),
    hasPreviewed: Boolean(asset.hasPreviewed || asset.lastAudit),
    hasExported: Boolean(asset.hasExported),
  }
}

export interface UiModeCostSummary {
  rasterUsd: number
  svgUsd: number
  activeUsd: number
  ratio: number
  isHighCostSvg: boolean
}

export function getUiModeCostSummary(
  outputMode: UiOutputMode,
  imageSize: GeminiImageSize
): UiModeCostSummary {
  const rasterUsd = estimateImageUnitUsd(imageSize)
  const svgUsd = estimateSvgLayeringUnitUsd(imageSize)
  const activeUsd = outputMode === 'svg_layering' ? svgUsd : rasterUsd
  const ratio = rasterUsd > 0 ? Math.max(1, Math.round(svgUsd / rasterUsd)) : 1
  return {
    rasterUsd,
    svgUsd,
    activeUsd,
    ratio,
    isHighCostSvg: outputMode === 'svg_layering',
  }
}

/**
 * Clamp and compute a single normalized 9-slice edge margin from pointer coordinates
 * on an interactive guide-line editor, preventing opposite guides from crossing.
 */
export function computeNineSliceDragMargin(params: {
  edge: keyof NineSliceMargins
  pointerClientCoord: number
  rectStart: number
  rectSize: number
  current: NineSliceMargins
}): NineSliceMargins {
  const { edge, pointerClientCoord, rectStart, rectSize, current } = params
  if (!Number.isFinite(rectSize) || rectSize <= 4) return current

  const rawNorm =
    edge === 'left' || edge === 'top'
      ? (pointerClientCoord - rectStart) / rectSize
      : (rectStart + rectSize - pointerClientCoord) / rectSize

  const oppositeKey: keyof NineSliceMargins =
    edge === 'left'
      ? 'right'
      : edge === 'right'
        ? 'left'
        : edge === 'top'
          ? 'bottom'
          : 'top'

  const maxAllowed = Math.min(0.44, Math.max(0.04, 0.92 - current[oppositeKey]))
  const clamped = Number(Math.max(0.04, Math.min(maxAllowed, rawNorm)).toFixed(3))

  return {
    ...current,
    [edge]: clamped,
  }
}

/**
 * Pure helper: generate a Unity TextureImporter `.png.meta` YAML sidecar with pre-configured
 * 9-Slice `spriteBorder: {x: left, y: bottom, z: right, w: top}` and `filterMode` (Point for pixel art).
 */
export function buildUnitySpriteMeta(params: {
  assetId: string
  pixelMargins: PixelNineSliceMargins
  isPixelStyle?: boolean
}): string {
  const { assetId, pixelMargins, isPixelStyle = false } = params
  // Deterministic 32-hex pseudo-GUID derived from assetId (stable across re-exports)
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  let h3 = 0x243f6a88
  let h4 = 0xb7e15162
  for (let i = 0; i < assetId.length; i++) {
    const c = assetId.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0
    h3 = Math.imul(h3 ^ (c * 31), 0xc2b2ae35) >>> 0
    h4 = Math.imul(h4 ^ (c * 17 + i), 0x27d4eb2f) >>> 0
  }
  const guid = [h1, h2, h3, h4].map((n) => n.toString(16).padStart(8, '0')).join('')

  return `fileFormatVersion: 2
guid: ${guid}
TextureImporter:
  internalIDToNameTable: []
  externalObjects: {}
  serializedVersion: 12
  mipmaps:
    mipMapMode: 0
    enableMipMap: 0
  textureType: 8
  spriteMode: 1
  spritePixelsToUnits: 100
  spriteBorder: {x: ${pixelMargins.left}, y: ${pixelMargins.bottom}, z: ${pixelMargins.right}, w: ${pixelMargins.top}}
  spriteGenerateFallbackPhysicsShape: 0
  alphaIsTransparency: 1
  textureSettings:
    serializedVersion: 2
    filterMode: ${isPixelStyle ? 0 : 1}
    wrapU: 1
    wrapV: 1
`
}

/**
 * Pure helper: build CSS custom properties + `border-image` utility snippet for a single UI asset.
 */
export function buildSingleUiCssSnippet(params: {
  asset: Pick<UiAsset, 'id' | 'name' | 'category' | 'isPixelStyle'>
  textureFile: string
  pixelMargins: PixelNineSliceMargins
}): string {
  const { asset, textureFile, pixelMargins } = params
  const slug = toCssVarSlug(asset.id, 'ui')
  const { top, right, bottom, left } = pixelMargins
  return `/* ${asset.name} (${UI_CATEGORY_META[asset.category].shortLabel}) */
:root {
  --pf-ui-${slug}-image: url('./${textureFile}');
  --pf-ui-${slug}-slice-top: ${top}px;
  --pf-ui-${slug}-slice-right: ${right}px;
  --pf-ui-${slug}-slice-bottom: ${bottom}px;
  --pf-ui-${slug}-slice-left: ${left}px;
  --pf-ui-${slug}-slice: ${top} ${right} ${bottom} ${left} fill;
}

.pf-ui-${slug} {
  border-style: solid;
  border-width: ${top}px ${right}px ${bottom}px ${left}px;
  border-image-source: var(--pf-ui-${slug}-image);
  border-image-slice: var(--pf-ui-${slug}-slice);
  border-image-repeat: stretch;${asset.isPixelStyle ? '\n  image-rendering: pixelated;' : ''}
}
`
}

/**
 * Pure helper: build a combined CSS custom properties & 9-slice stylesheet for a UI Kit bundle.
 */
export function buildUiKitCssVariables(
  entries: Array<{
    asset: Pick<UiAsset, 'id' | 'name' | 'category' | 'isPixelStyle'>
    textureFile: string
    pixelMargins: PixelNineSliceMargins
  }>
): string {
  const header = `/* PixelForge Studio · 9-Slice UI Kit CSS Variables & border-image Rules */\n\n`
  if (entries.length === 0) return `${header}:root {}\n`

  const rootLines: string[] = [':root {']
  const classBlocks: string[] = []

  for (const entry of entries) {
    const slug = toCssVarSlug(entry.asset.id, 'ui')
    const { top, right, bottom, left } = entry.pixelMargins
    rootLines.push(`  /* ${entry.asset.name} */`)
    rootLines.push(`  --pf-ui-${slug}-image: url('./${entry.textureFile}');`)
    rootLines.push(`  --pf-ui-${slug}-slice-top: ${top}px;`)
    rootLines.push(`  --pf-ui-${slug}-slice-right: ${right}px;`)
    rootLines.push(`  --pf-ui-${slug}-slice-bottom: ${bottom}px;`)
    rootLines.push(`  --pf-ui-${slug}-slice-left: ${left}px;`)
    rootLines.push(`  --pf-ui-${slug}-slice: ${top} ${right} ${bottom} ${left} fill;`)

    classBlocks.push(
      `.pf-ui-${slug} {
  border-style: solid;
  border-width: ${top}px ${right}px ${bottom}px ${left}px;
  border-image-source: var(--pf-ui-${slug}-image);
  border-image-slice: var(--pf-ui-${slug}-slice);
  border-image-repeat: stretch;${entry.asset.isPixelStyle ? '\n  image-rendering: pixelated;' : ''}
}`
    )
  }
  rootLines.push('}')

  return `${header}${rootLines.join('\n')}\n\n${classBlocks.join('\n\n')}\n`
}

/**
 * Build a complete commercial UI Kit export file set:
 * - Cropped PNGs + 4-state button PNGs
 * - Godot 4 `StyleBoxTexture` `.tres`
 * - Unity `.png.meta` sidecar + `ui_nine_slice_manifest.json`
 * - Editable `.svg` (when generated via `svg_layering`)
 * - CSS 9-Slice variables (`ui_variables.css`)
 */
export async function buildUiKitExportFiles(params: {
  assets: UiAsset[]
  maxDim?: 256 | 512 | 1024
  includeButtonStates?: boolean
  includeUnityMeta?: boolean
  includeCssVariables?: boolean
}): Promise<SyncExportFilePayload[]> {
  const {
    assets,
    maxDim = 512,
    includeButtonStates = true,
    includeUnityMeta = true,
    includeCssVariables = true,
  } = params

  const baseFiles = await buildUiPackExportFiles({
    assets,
    maxDim,
    includeButtonStates,
  })

  const extraFiles: SyncExportFilePayload[] = []
  const cssEntries: Array<{
    asset: Pick<UiAsset, 'id' | 'name' | 'category' | 'isPixelStyle'>
    textureFile: string
    pixelMargins: PixelNineSliceMargins
  }> = []

  for (const asset of assets) {
    if (!asset.imageUrl) continue
    const cropped = await getCroppedUiCanvas(asset.imageUrl, maxDim, asset.isPixelStyle)
    const pixelMargins = resolvePixelNineSliceMargins(
      cropped.width,
      cropped.height,
      asset.sliceMargins
    )
    const texRel = `ui/${asset.id}.png`

    if (includeUnityMeta) {
      extraFiles.push({
        relativePath: `${texRel}.meta`,
        encoding: 'utf8',
        content: buildUnitySpriteMeta({
          assetId: asset.id,
          pixelMargins,
          isPixelStyle: asset.isPixelStyle,
        }),
      })
      if (includeButtonStates && asset.category === 'button') {
        for (const state of ['hover', 'pressed', 'disabled'] as UiButtonState[]) {
          extraFiles.push({
            relativePath: `ui/${asset.id}_${state}.png.meta`,
            encoding: 'utf8',
            content: buildUnitySpriteMeta({
              assetId: `${asset.id}_${state}`,
              pixelMargins,
              isPixelStyle: asset.isPixelStyle,
            }),
          })
        }
      }
    }

    if (includeCssVariables) {
      cssEntries.push({ asset, textureFile: texRel, pixelMargins })
    }
  }

  if (includeCssVariables && cssEntries.length > 0) {
    extraFiles.push({
      relativePath: 'ui_variables.css',
      encoding: 'utf8',
      content: buildUiKitCssVariables(cssEntries),
    })
  }

  return [...baseFiles, ...extraFiles]
}

export async function exportUiKitZipBlob(params: {
  assets: UiAsset[]
  maxDim?: 256 | 512 | 1024
  includeButtonStates?: boolean
  includeUnityMeta?: boolean
  includeCssVariables?: boolean
}): Promise<Blob> {
  const files = await buildUiKitExportFiles(params)
  return packageSyncFilesToZipBlob(files)
}

export async function packageSyncFilesToZipBlob(files: SyncExportFilePayload[]): Promise<Blob> {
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

export async function exportSingleCroppedPngBlob(
  asset: UiAsset,
  maxDim: 256 | 512 | 1024 = 1024,
  buttonState: UiButtonState = 'normal'
): Promise<{ blob: Blob; width: number; height: number; pixelMargins: PixelNineSliceMargins }> {
  if (!asset.imageUrl) {
    throw new Error('该 UI 组件暂无主图')
  }
  const cropped = await getCroppedUiCanvas(asset.imageUrl, maxDim, asset.isPixelStyle)
  const targetCanvas =
    buttonState === 'normal'
      ? cropped.canvas
      : renderButtonStateCanvas(cropped.canvas, buttonState)
  const blob = await new Promise<Blob>((resolve, reject) => {
    targetCanvas.toBlob((b) => {
      if (b) resolve(b)
      else reject(new Error('导出 PNG 失败'))
    }, 'image/png')
  })
  const pixelMargins = resolvePixelNineSliceMargins(
    cropped.width,
    cropped.height,
    asset.sliceMargins
  )
  return { blob, width: cropped.width, height: cropped.height, pixelMargins }
}

export function buildSingleAssetGodotTres(
  asset: UiAsset,
  refDim: 256 | 512 | 1024 = 512
): string {
  const aspectH =
    asset.aspectRatio === '4:1'
      ? Math.round(refDim * 0.25)
      : asset.aspectRatio === '16:9'
        ? Math.round(refDim * (9 / 16))
        : asset.aspectRatio === '4:3'
          ? Math.round(refDim * 0.75)
          : refDim
  const pm = resolvePixelNineSliceMargins(refDim, aspectH, asset.sliceMargins)
  return buildGodot4StyleBoxTextureTres({
    textureFilename: `ui/${asset.id}.png`,
    pixelMargins: pm,
    contentPaddingPx: asset.category === 'panel' ? 16 : 8,
  })
}

export function buildSingleAssetUnityManifestJson(
  asset: UiAsset,
  width: number,
  height: number
): string {
  const pm = resolvePixelNineSliceMargins(width, height, asset.sliceMargins)
  const manifest = buildUnityNineSliceManifest([
    {
      id: asset.id,
      name: asset.name,
      category: asset.category,
      textureFile: `ui/${asset.id}.png`,
      svgFile: asset.svgUrl ? `ui/${asset.id}.svg` : undefined,
      width,
      height,
      pixelMargins: pm,
    },
  ])
  return `${JSON.stringify(manifest, null, 2)}\n`
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

export function triggerUrlDownload(url: string, filename: string): void {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}
