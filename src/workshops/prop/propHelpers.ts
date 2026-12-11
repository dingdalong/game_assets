import JSZip from 'jszip'
import {
  PROP_ICON_CATEGORY_META,
  type ModularEquipmentPart,
  type PropIconAsset,
  type PropIconCategory,
  type PropRarityTier,
  type ScenePropCutout,
  type SyncExportFilePayload,
} from '@shared/types'
import {
  buildIconPackExportFiles,
  computeIconAtlasLayout,
  type IconAtlasLayout,
  type IconExportSize,
  type IconPackExportItem,
  type IconRarityFrame,
} from '@/lib/iconExport'

// ============================================================================
// Constants & Shared Types
// ============================================================================

export const PROP_CATEGORY_ORDER: readonly PropIconCategory[] = [
  'world_prop',
  'inventory_icon',
  'skill_icon',
  'vfx_sheet',
] as const

export const PROP_EXPORT_SIZES: readonly IconExportSize[] = [32, 64, 128, 256, 1024] as const

export const PROP_RARITY_LABELS_ZH: Record<PropRarityTier, string> = {
  none: '透明底',
  common: '普通灰',
  rare: '精良蓝',
  epic: '史诗紫',
  legendary: '传说金',
}

export interface UnifiedIconEntry {
  uid: string
  exportId: string
  name: string
  source: 'prop_workshop' | 'prop_variant' | 'modular_part' | 'scene_prop'
  sourceLabel: string
  category: PropIconCategory
  imageUrl: string
  rarity: IconRarityFrame
  fullBleed: boolean
  pixelCrisp: boolean
  stylePackId: string | null
  /** Original prop ID when `source` is `prop_workshop` or `prop_variant` */
  propId?: string
  /** Original variant ID when `source` is `prop_variant` */
  variantId?: string
}

export interface ScenePropSourceEntry {
  sceneId: string
  sceneName: string
  stylePackId: string | null
  prop: ScenePropCutout
}

export interface QuickVariantSuggestion {
  label: string
  prompt: string
}

export const PROP_QUICK_VARIANT_RECOLORS: readonly QuickVariantSuggestion[] = [
  {
    label: '传说金强化',
    prompt: '高阶传说强化版：主体保持相同造型与角度，表面镶嵌精致暖金符文边饰并透出克制圣光高光',
  },
  {
    label: '冰霜换色',
    prompt: '冰霜元素换色变体：保持完全一致的轮廓与构图，整体配色切换为清冽冰蓝、霜白高光与寒冰结晶质感',
  },
  {
    label: '暗影紫炎',
    prompt: '暗影紫炎换色变体：保持轮廓与角度不变，材质切换为深曜石暗紫并带微弱洋红/紫罗兰符文微光',
  },
] as const

// ============================================================================
// L-013 Retina / HiDPI Bitmap Sizing Helpers
// ============================================================================

/**
 * Clamp `window.devicePixelRatio` to a safe finite range `[1, 3]`.
 */
export function clampDevicePixelRatio(rawDpr?: number): number {
  if (typeof rawDpr !== 'number' || !Number.isFinite(rawDpr)) return 1
  return Math.max(1, Math.min(3, rawDpr))
}

/**
 * Strictly obeys L-013 Retina rule 3:
 * A simulated fixed CSS icon slot (e.g. `64px` RPG backpack slot or `64px` focus card)
 * MUST generate a bitmap with physical pixels `>= slotCssPx * dpr` via progressive halving
 * downsampling — never stretching a `32px`/`64px` thumbnail blurry on 2×/3× Retina displays.
 */
export function resolveRetinaSlotBitmapSize(slotCssPx: number, dpr = 1): IconExportSize {
  const safeCss = Math.max(16, Math.round(slotCssPx))
  const safeDpr = clampDevicePixelRatio(dpr)
  const needed = Math.ceil(safeCss * safeDpr)
  if (needed <= 32) return 32
  if (needed <= 64) return 64
  if (needed <= 128) return 128
  if (needed <= 256) return 256
  return 1024
}

// ============================================================================
// Unified Cross-Workshop Icon Pool
// ============================================================================

/**
 * Aggregate non-VFX icons across the current Game Project:
 * - Prop Workshop assets & their state/recolor variants
 * - Modular Workshop equipment parts
 * - Scene Workshop extracted objects
 *
 * Excludes `vfx_sheet` wide horizontal sprite strips (handled by the dedicated VFX loop player & exporter).
 */
export function buildUnifiedIconEntries(params: {
  propsList: readonly PropIconAsset[]
  modularParts?: readonly ModularEquipmentPart[]
  sceneProps?: readonly ScenePropSourceEntry[]
  isPixelStyle?: boolean
}): UnifiedIconEntry[] {
  const { propsList, modularParts = [], sceneProps = [], isPixelStyle = false } = params
  const out: UnifiedIconEntry[] = []
  const seenUids = new Set<string>()

  const pushUnique = (entry: UnifiedIconEntry) => {
    if (seenUids.has(entry.uid)) return
    seenUids.add(entry.uid)
    out.push(entry)
  }

  for (const p of propsList) {
    if (p.category === 'vfx_sheet') continue
    if (p.imageUrl) {
      pushUnique({
        uid: `prop:${p.id}`,
        exportId: p.id,
        name: p.name,
        source: 'prop_workshop',
        sourceLabel: PROP_ICON_CATEGORY_META[p.category].shortLabel,
        category: p.category,
        imageUrl: p.imageUrl,
        rarity: p.rarityHint,
        fullBleed: p.category === 'skill_icon' && p.framing === 'full_bleed',
        pixelCrisp: p.isPixelStyle,
        stylePackId: p.stylePackId,
        propId: p.id,
      })
    }
    for (const v of p.variants || []) {
      if (!v.imageUrl) continue
      pushUnique({
        uid: `propvar:${p.id}:${v.id}`,
        exportId: `${p.id}_${v.id}`,
        name: `${p.name} · ${v.label}`,
        source: 'prop_variant',
        sourceLabel: '状态变体',
        category: p.category,
        imageUrl: v.imageUrl,
        rarity: p.rarityHint,
        fullBleed: p.category === 'skill_icon' && p.framing === 'full_bleed',
        pixelCrisp: p.isPixelStyle,
        stylePackId: p.stylePackId,
        propId: p.id,
        variantId: v.id,
      })
    }
  }

  for (const part of modularParts) {
    if (!part.imageUrl) continue
    pushUnique({
      uid: `part:${part.id}`,
      exportId: part.id,
      name: part.name,
      source: 'modular_part',
      sourceLabel: '装备拆件',
      category: 'inventory_icon',
      imageUrl: part.imageUrl,
      rarity: 'rare',
      fullBleed: false,
      pixelCrisp: isPixelStyle,
      stylePackId: part.stylePackId,
    })
  }

  for (const entry of sceneProps) {
    if (!entry.prop.imageUrl) continue
    pushUnique({
      uid: `sceneprop:${entry.sceneId}:${entry.prop.id}`,
      exportId: `${entry.sceneId}_${entry.prop.id}`,
      name: entry.prop.name,
      source: 'scene_prop',
      sourceLabel: '场景物件',
      category: 'world_prop',
      imageUrl: entry.prop.imageUrl,
      rarity: 'none',
      fullBleed: false,
      pixelCrisp: isPixelStyle,
      stylePackId: entry.stylePackId,
    })
  }

  return out
}

// ============================================================================
// Slot Labeling & Formatting
// ============================================================================

export function formatPropSlotLabel(
  slot: string,
  variantLabelById?: Readonly<Record<string, string>>
): string {
  if (slot === 'base') return '主图（默认态）'
  if (slot === 'reference') return '设计参考图'
  if (slot.startsWith('variant:')) {
    const vid = slot.slice('variant:'.length)
    const label = variantLabelById?.[vid]
    return label ? `变体 · ${label}` : `变体 · ${vid}`
  }
  return slot
}

export function formatPropError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return String(err || '操作失败')
}

export function slugifyPropSegment(raw: string, fallback = 'prop'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || fallback
}

// ============================================================================
// Godot 4 `.tres` Resource Generators (AtlasTexture & VFX SpriteFrames)
// ============================================================================

/**
 * Generate a Godot 4 `AtlasTexture` `.tres` resource pointing to a specific frame rect inside a packed icon atlas.
 */
export function buildGodot4AtlasIconTres(params: {
  atlasPngFilename: string
  x: number
  y: number
  w: number
  h: number
}): string {
  return `[gd_resource type="AtlasTexture" load_steps=2 format=3]

[ext_resource type="Texture2D" path="res://${params.atlasPngFilename}" id="1"]

[resource]
atlas = ExtResource("1")
region = Rect2(${params.x}, ${params.y}, ${params.w}, ${params.h})
`
}

/**
 * Generate per-icon Godot 4 `AtlasTexture` `.tres` files for every frame in an `IconAtlasLayout`.
 */
export function buildGodot4IconAtlasTresFiles(
  atlasPngFilename: string,
  layout: IconAtlasLayout,
  sizePx: number
): SyncExportFilePayload[] {
  const files: SyncExportFilePayload[] = []
  for (const [id, meta] of Object.entries(layout.frames)) {
    const { x, y, w, h } = meta.frame
    files.push({
      relativePath: `godot_tres_${sizePx}px/${slugifyPropSegment(id, 'icon')}.tres`,
      encoding: 'utf8',
      content: buildGodot4AtlasIconTres({
        atlasPngFilename,
        x,
        y,
        w,
        h,
      }),
    })
  }
  return files
}

/**
 * Generate a Godot 4 `SpriteFrames` `.tres` resource for a single-row or grid soft-alpha VFX sprite sheet.
 */
export function buildGodot4VfxSpriteFramesTres(params: {
  pngFilename: string
  cols: number
  rows?: number
  frameCount?: number
  fps?: number
  frameWidth?: number
  frameHeight?: number
}): string {
  const cols = Math.max(2, Math.round(params.cols))
  const rows = Math.max(1, Math.round(params.rows ?? 1))
  const totalFrames = Math.max(2, Math.min(cols * rows, Math.round(params.frameCount ?? cols * rows)))
  const fps = Math.max(4, Math.min(60, Math.round(params.fps ?? 10)))
  const fw = Math.max(16, Math.round(params.frameWidth ?? 256))
  const fh = Math.max(16, Math.round(params.frameHeight ?? 256))

  const subResources: string[] = []
  const frameEntries: string[] = []

  for (let i = 0; i < totalFrames; i++) {
    const c = i % cols
    const r = Math.floor(i / cols)
    const subId = `AtlasTexture_f${i}`
    subResources.push(
      `[sub_resource type="AtlasTexture" id="${subId}"]\natlas = ExtResource("1")\nregion = Rect2(${c * fw}, ${r * fh}, ${fw}, ${fh})`
    )
    frameEntries.push(`{\n"duration": 1.0,\n"texture": SubResource("${subId}")\n}`)
  }

  return `[gd_resource type="SpriteFrames" load_steps=${totalFrames + 2} format=3]

[ext_resource type="Texture2D" path="res://${params.pngFilename}" id="1"]

${subResources.join('\n\n')}

[resource]
animations = [{
"frames": [${frameEntries.join(', ')}],
"loop": true,
"name": &"default",
"speed": ${fps.toFixed(1)}
}]
`
}

// ============================================================================
// Browser Download, Base64 Fetch & Export Packing Helpers
// ============================================================================

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const resp = await fetch(dataUrl)
  return resp.blob()
}

export async function fetchUrlAsBase64(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url)
    if (!resp.ok) return null
    const blob = await resp.blob()
    const buf = await blob.arrayBuffer()
    const bytes = new Uint8Array(buf)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    }
    return btoa(bin)
  } catch {
    return null
  }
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

export async function packFilesToZipBlob(files: readonly SyncExportFilePayload[]): Promise<Blob> {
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

/**
 * Build batch multi-size icon atlas export files (individual PNGs + packed Atlas PNG + TexturePacker/Godot/Unity JSON
 * + Godot 4 `AtlasTexture` `.tres` + optional soft-alpha VFX sprite sheets & `SpriteFrames` `.tres`).
 */
export async function buildPropBatchAtlasExportFiles(params: {
  items: IconPackExportItem[]
  vfxSheets?: readonly PropIconAsset[]
  sizes: IconExportSize[]
  overrideRarity?: IconRarityFrame | 'per_item'
  includeAtlas?: boolean
  includeGodotTres?: boolean
}): Promise<SyncExportFilePayload[]> {
  const {
    items,
    vfxSheets = [],
    sizes,
    overrideRarity = 'per_item',
    includeAtlas = true,
    includeGodotTres = true,
  } = params

  const files: SyncExportFilePayload[] = []

  if (items.length > 0 && sizes.length > 0) {
    const baseFiles = await buildIconPackExportFiles({
      items,
      sizes,
      overrideRarity,
      includeAtlas,
    })
    files.push(...baseFiles)

    if (includeAtlas && includeGodotTres) {
      const uniqueSizes = Array.from(new Set(sizes)).sort((a, b) => a - b)
      for (const sz of uniqueSizes) {
        if (sz > 256) continue
        const layout = computeIconAtlasLayout(
          items.map((i) => i.id),
          sz,
          2
        )
        files.push(...buildGodot4IconAtlasTresFiles(`icons_atlas_${sz}px.png`, layout, sz))
      }
    }
  }

  for (const vfx of vfxSheets) {
    if (!vfx.imageUrl) continue
    const b64 = await fetchUrlAsBase64(vfx.imageUrl)
    if (!b64) continue
    const slug = slugifyPropSegment(vfx.id || vfx.name, 'vfx')
    const cols = Math.max(2, vfx.sheetCols || vfx.frameCount || 6)
    const rows = Math.max(1, vfx.sheetRows || 1)
    const frameCount = Math.max(2, vfx.frameCount || cols * rows)
    const fps = vfx.fps || 10
    const pngName = `${slug}_vfx_${frameCount}f.png`
    files.push({
      relativePath: `vfx/${pngName}`,
      encoding: 'base64',
      content: b64,
    })
    if (includeGodotTres) {
      files.push({
        relativePath: `vfx/${slug}_vfx.tres`,
        encoding: 'utf8',
        content: buildGodot4VfxSpriteFramesTres({
          pngFilename: pngName,
          cols,
          rows,
          frameCount,
          fps,
        }),
      })
    }
  }

  return files
}

/**
 * Build export files for a SINGLE prop/icon asset (used by the Right Inspector 「导出」 Tab, per plan1.md L77).
 */
export async function buildSinglePropExportFiles(params: {
  prop: PropIconAsset
  sizes: IconExportSize[]
  rarity: IconRarityFrame
  includeVariants?: boolean
  includeGodotTres?: boolean
}): Promise<SyncExportFilePayload[]> {
  const { prop, sizes, rarity, includeVariants = true, includeGodotTres = true } = params
  const slug = slugifyPropSegment(prop.id || prop.name, 'prop')

  if (prop.category === 'vfx_sheet') {
    const files: SyncExportFilePayload[] = []
    const cols = Math.max(2, prop.sheetCols || prop.frameCount || 6)
    const rows = Math.max(1, prop.sheetRows || 1)
    const frameCount = Math.max(2, prop.frameCount || cols * rows)
    const fps = prop.fps || 10

    if (prop.imageUrl) {
      const b64 = await fetchUrlAsBase64(prop.imageUrl)
      if (b64) {
        const pngName = `${slug}_vfx_${frameCount}f.png`
        files.push({ relativePath: pngName, encoding: 'base64', content: b64 })
        if (includeGodotTres) {
          files.push({
            relativePath: `${slug}_vfx.tres`,
            encoding: 'utf8',
            content: buildGodot4VfxSpriteFramesTres({
              pngFilename: pngName,
              cols,
              rows,
              frameCount,
              fps,
            }),
          })
        }
      }
    }

    if (includeVariants) {
      for (const v of prop.variants || []) {
        if (!v.imageUrl) continue
        const b64 = await fetchUrlAsBase64(v.imageUrl)
        if (!b64) continue
        const vSlug = `${slug}_${slugifyPropSegment(v.id, 'var')}`
        const vPng = `variants/${vSlug}_vfx_${frameCount}f.png`
        files.push({ relativePath: vPng, encoding: 'base64', content: b64 })
        if (includeGodotTres) {
          files.push({
            relativePath: `variants/${vSlug}_vfx.tres`,
            encoding: 'utf8',
            content: buildGodot4VfxSpriteFramesTres({
              pngFilename: `${vSlug}_vfx_${frameCount}f.png`,
              cols,
              rows,
              frameCount,
              fps,
            }),
          })
        }
      }
    }

    files.push({
      relativePath: `${slug}_vfx_manifest.json`,
      encoding: 'utf8',
      content: `${JSON.stringify(
        {
          id: prop.id,
          name: prop.name,
          category: prop.category,
          sheetCols: cols,
          sheetRows: rows,
          frameCount,
          fps,
          variants: (prop.variants || []).map((v) => ({ id: v.id, label: v.label })),
        },
        null,
        2
      )}\n`,
    })
    return files
  }

  const fullBleed = prop.category === 'skill_icon' && prop.framing === 'full_bleed'
  const items: IconPackExportItem[] = []
  if (prop.imageUrl) {
    items.push({
      id: slug,
      name: prop.name,
      category: prop.category,
      imageUrl: prop.imageUrl,
      rarity,
      fullBleed,
      pixelCrisp: prop.isPixelStyle,
    })
  }
  if (includeVariants) {
    for (const v of prop.variants || []) {
      if (!v.imageUrl) continue
      items.push({
        id: `${slug}_${slugifyPropSegment(v.id, 'var')}`,
        name: `${prop.name} · ${v.label}`,
        category: prop.category,
        imageUrl: v.imageUrl,
        rarity,
        fullBleed,
        pixelCrisp: prop.isPixelStyle,
      })
    }
  }

  if (items.length === 0) return []

  return buildPropBatchAtlasExportFiles({
    items,
    sizes,
    overrideRarity: rarity,
    includeAtlas: items.length > 1,
    includeGodotTres,
  })
}
