import {
  buildStyleArtBibleMarkdown,
  STYLE_ASSET_CATEGORIES,
  STYLE_BENCHMARK_META_BY_SLOT,
  STYLE_BENCHMARK_SLOT_METAS,
  STYLE_BENCHMARK_SLOTS as SHARED_STYLE_BENCHMARK_SLOTS,
  STYLE_CATEGORY_BY_ID,
  type StyleBenchmarkSlotMeta,
} from '@shared/styleTagPresets'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_HD_WORLD_METRICS,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_WORLD_METRICS,
  normalizeStyleCapabilities,
  type PerspectiveMode,
  type StyleArtRoute,
  type StyleAssetCategory,
  type StyleAutoLoopConfig,
  type StyleAutoLoopStopReason,
  type StyleBenchmarkSlot,
  type StyleCapabilities,
  type StyleDimensionId,
  type StyleIterationRound,
  type StylePack,
  type StylePackOverrides,
  type StyleReferenceCategory,
  type StyleTag,
  type StyleTagStrength,
  type StyleTechSpecs,
  type WorldMetricsSpec,
} from '@shared/types'

export { buildStyleArtBibleMarkdown }

export type OverrideRevertSection =
  | 'tags'
  | 'blacklist'
  | 'techSpecs'
  | 'capabilities'
  | 'categoryRules'

export interface BenchmarkSlotUiMeta extends StyleBenchmarkSlotMeta {
  badgeCls: string
}

const BENCHMARK_SLOT_BADGE_CLS: Readonly<Record<StyleBenchmarkSlot, string>> = {
  portrait: 'border-pink-500/35 bg-pink-500/12 text-pink-200',
  neutral_char: 'border-cyan-500/35 bg-cyan-500/12 text-cyan-200',
  contrast_char: 'border-amber-500/35 bg-amber-500/12 text-amber-200',
  scene_tile: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200',
  prop_item: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-200',
  icon_item: 'border-sky-500/35 bg-sky-500/12 text-sky-200',
  ui_frame: 'border-violet-500/35 bg-violet-500/12 text-violet-200',
}

export const STYLE_BENCHMARK_SLOTS: readonly BenchmarkSlotUiMeta[] =
  STYLE_BENCHMARK_SLOT_METAS.map((meta) => ({
    ...meta,
    badgeCls: BENCHMARK_SLOT_BADGE_CLS[meta.slot],
  }))

export const BENCHMARK_SLOT_BY_ID: Readonly<Record<StyleBenchmarkSlot, BenchmarkSlotUiMeta>> =
  Object.fromEntries(STYLE_BENCHMARK_SLOTS.map((m) => [m.slot, m])) as Record<
    StyleBenchmarkSlot,
    BenchmarkSlotUiMeta
  >

export const STYLE_BENCHMARK_SLOT_IDS: readonly StyleBenchmarkSlot[] = SHARED_STYLE_BENCHMARK_SLOTS

export const PERSPECTIVE_OPTIONS: readonly PerspectiveMode[] = [
  'topdown_34',
  'isometric',
  'rpg_classic',
] as const

export const TAG_STRENGTH_LABELS_ZH: Readonly<Record<StyleTagStrength, string>> = {
  dominant: '主导',
  notable: '明显',
  subtle: '点缀',
}

export const TAG_STRENGTH_ORDER: readonly StyleTagStrength[] = [
  'dominant',
  'notable',
  'subtle',
] as const

export function nextTagStrength(cur: StyleTagStrength): StyleTagStrength {
  const idx = TAG_STRENGTH_ORDER.indexOf(cur)
  return TAG_STRENGTH_ORDER[(idx + 1) % TAG_STRENGTH_ORDER.length]
}

export function isPixelCategoryRender(
  pack: Pick<StylePack, 'techSpecs'>,
  category: StyleAssetCategory
): boolean {
  if (pack.techSpecs.artRoute !== 'pixel') return false
  if (category === 'portrait' && pack.techSpecs.portraitRoute === 'hd_illustration') {
    return false
  }
  return true
}

export function isPixelBenchmarkSlot(
  pack: Pick<StylePack, 'techSpecs'>,
  slot: StyleBenchmarkSlot
): boolean {
  const meta = STYLE_BENCHMARK_META_BY_SLOT[slot]
  return isPixelCategoryRender(pack, meta.category)
}

export function countPackOverrides(ov?: StylePackOverrides | null): number {
  if (!ov) return 0
  let total = 0
  if (ov.tags) {
    total += ov.tags.added?.length ?? 0
    total += ov.tags.updated ? Object.keys(ov.tags.updated).length : 0
    total += ov.tags.removedIds?.length ?? 0
  }
  if (ov.excludedContentTags) total += 1
  if (ov.techSpecs) total += Object.keys(ov.techSpecs).length
  if (ov.categoryRuleOverrides) total += Object.keys(ov.categoryRuleOverrides).length
  if (ov.capabilities) total += Object.keys(ov.capabilities).length
  return total
}

export function hasTagOverrides(ov?: StylePackOverrides | null): boolean {
  if (!ov?.tags) return false
  return Boolean(
    (ov.tags.added && ov.tags.added.length > 0) ||
      (ov.tags.updated && Object.keys(ov.tags.updated).length > 0) ||
      (ov.tags.removedIds && ov.tags.removedIds.length > 0)
  )
}

export function isStyleChassisLocked(pack: StylePack): boolean {
  return (
    Boolean(pack.parentStylePackId) ||
    (pack.referencedGames?.length ?? 0) > 0 ||
    (pack.childStylePacks?.length ?? 0) > 0
  )
}

export function isStyleReferenced(pack: StylePack): boolean {
  return (pack.referencedGames?.length ?? 0) > 0 || (pack.childStylePacks?.length ?? 0) > 0
}

/**
 * Format `benchmark:<slot>`, `reference:<id>`, or `iteration:<key>` version slots into
 * concise Chinese labels for `VersionPanel` and `VersionQuickPopover`.
 */
export function formatStyleVersionSlotLabel(slot: string): string {
  if (slot.startsWith('benchmark:')) {
    const key = slot.slice('benchmark:'.length)
    const meta = BENCHMARK_SLOT_BY_ID[key as StyleBenchmarkSlot]
    if (meta) return `试样 · ${meta.labelZh}`
    if (key === 'character') return '试样 · 小人 · 中立标杆'
    if (key === 'scene') return '试样 · 场景无缝地砖'
    if (key === 'prop') return '试样 · 场景道具样本'
    if (key === 'ui') return '试样 · UI 弹窗边框'
    return `试样 · ${key}`
  }
  if (slot.startsWith('reference:')) {
    return `参考图 · ${slot.slice('reference:'.length)}`
  }
  if (slot.startsWith('iteration:')) {
    const key = slot.slice('iteration:'.length)
    const catMatch = (Object.keys(STYLE_CATEGORY_BY_ID) as StyleAssetCategory[]).find((c) =>
      key.includes(`_${c}_`)
    )
    const roundMatch = key.match(/^(?:auto_)?r(\d+)_/)
    const roundText = roundMatch ? `第 ${roundMatch[1]} 轮` : '打磨'
    const catText = catMatch ? ` · ${STYLE_CATEGORY_BY_ID[catMatch].shortLabel}` : ''
    return `打磨样本 · ${roundText}${catText}`
  }
  if (slot.startsWith('brainstorm:')) {
    return '无图发散 · 方向预览'
  }
  if (slot.startsWith('explore:')) {
    return '微变体探索 · 候选图'
  }
  if (slot === 'pitch:mockup_16_9') {
    return '立项样张 · 16:9 游戏效果图'
  }
  if (slot === 'pitch:key_visual') {
    return '立项样张 · 16:9 主视觉 KV'
  }
  return slot
}

/**
 * Order a flat list of StylePack summaries/records into parent-first inheritance tree order
 * while guarding against any cycle or orphaned parent reference.
 */
export function orderStylePacksAsTree<
  T extends { id: string; parentStylePackId?: string | null },
>(packs: readonly T[]): Array<{ pack: T; depth: number }> {
  const byId = new Map(packs.map((p) => [p.id, p]))
  const roots = packs.filter((p) => !p.parentStylePackId || !byId.has(p.parentStylePackId))
  const childrenByParent = new Map<string, T[]>()

  for (const p of packs) {
    if (p.parentStylePackId && byId.has(p.parentStylePackId)) {
      const list = childrenByParent.get(p.parentStylePackId)
      if (list) {
        list.push(p)
      } else {
        childrenByParent.set(p.parentStylePackId, [p])
      }
    }
  }

  const ordered: Array<{ pack: T; depth: number }> = []
  const visited = new Set<string>()
  const visit = (pack: T, depth: number) => {
    if (visited.has(pack.id)) return
    visited.add(pack.id)
    ordered.push({ pack, depth })
    for (const child of childrenByParent.get(pack.id) ?? []) {
      visit(child, depth + 1)
    }
  }

  for (const r of roots) visit(r, 0)
  for (const p of packs) visit(p, 0)
  return ordered
}

// ============================================================================
// Pure Tag & TechSpecs Draft Patch Helpers
// ============================================================================

export function createStyleTagId(dimension: StyleDimensionId): string {
  const rand = Math.random().toString(36).slice(2, 7)
  return `tag_${dimension}_${Date.now().toString(36)}_${rand}`
}

export function createCustomStyleTag(params: {
  id?: string
  dimension: StyleDimensionId
  label: string
  promptEn?: string
  strength?: StyleTagStrength
  categories?: StyleAssetCategory[]
  source?: StyleTag['source']
  locked?: boolean
}): StyleTag | null {
  const label = params.label.trim()
  if (!label) return null
  const promptEn = (params.promptEn || '').trim() || label
  const categories =
    params.categories && params.categories.length > 0
      ? Array.from(new Set(params.categories))
      : undefined
  return {
    id: params.id || createStyleTagId(params.dimension),
    dimension: params.dimension,
    label,
    promptEn,
    strength: params.strength ?? 'notable',
    ...(categories ? { categories } : {}),
    locked: Boolean(params.locked),
    source: params.source ?? 'user',
  }
}

export function applyTagAdd(prev: StylePack, tag: StyleTag): StylePack {
  const exists = prev.tags.some(
    (t) =>
      t.id === tag.id ||
      (t.dimension === tag.dimension && t.label.trim().toLowerCase() === tag.label.trim().toLowerCase())
  )
  if (exists) return prev
  return {
    ...prev,
    tags: [...prev.tags, tag],
  }
}

export function applyTagUpdate(
  prev: StylePack,
  tagId: string,
  patch: Partial<Omit<StyleTag, 'id'>>
): StylePack {
  let changed = false
  const nextTags = prev.tags.map((t) => {
    if (t.id !== tagId) return t
    changed = true
    const nextCats =
      'categories' in patch
        ? patch.categories && patch.categories.length > 0
          ? Array.from(new Set(patch.categories))
          : undefined
        : t.categories
    const updated: StyleTag = {
      ...t,
      ...patch,
      id: t.id,
      label: patch.label !== undefined ? patch.label.trim() || t.label : t.label,
      promptEn: patch.promptEn !== undefined ? patch.promptEn.trim() || t.promptEn : t.promptEn,
    }
    if (nextCats) {
      updated.categories = nextCats
    } else {
      delete updated.categories
    }
    return updated
  })
  return changed ? { ...prev, tags: nextTags } : prev
}

export function applyTagRemove(prev: StylePack, tagId: string): StylePack {
  const target = prev.tags.find((t) => t.id === tagId)
  if (!target || target.locked) return prev
  return {
    ...prev,
    tags: prev.tags.filter((t) => t.id !== tagId),
  }
}

export function applyTagToggleLock(prev: StylePack, tagId: string): StylePack {
  return applyTagUpdate(prev, tagId, {
    locked: !prev.tags.find((t) => t.id === tagId)?.locked,
  })
}

export function applySetAllTagsLocked(prev: StylePack, locked: boolean): StylePack {
  return {
    ...prev,
    tags: prev.tags.map((t) => ({ ...t, locked })),
  }
}

export function applyTechSpecsPatch(
  prev: StylePack,
  techPatch: Partial<StyleTechSpecs>
): StylePack {
  const locked = isStyleChassisLocked(prev)
  const safePatch: Partial<StyleTechSpecs> = { ...techPatch }
  if (locked) {
    delete safePatch.artRoute
    delete safePatch.perspective
    delete safePatch.sourceRenderMode
  }

  const routeChanged =
    safePatch.artRoute !== undefined && safePatch.artRoute !== prev.techSpecs.artRoute
  const nextArtRoute: StyleArtRoute = safePatch.artRoute ?? prev.techSpecs.artRoute
  const isPixel = nextArtRoute === 'pixel'

  const nextTech: StyleTechSpecs = {
    ...prev.techSpecs,
    ...(routeChanged
      ? {
          artRoute: nextArtRoute,
          portraitRoute: isPixel ? prev.techSpecs.portraitRoute : 'match_game',
          sourceRenderMode: isPixel ? 'native_pixel' : 'hd_2d_art',
          defaultSpriteSize: isPixel ? 96 : 256,
          tileUnitPx: isPixel ? 32 : 64,
          worldMetrics: isPixel
            ? { ...DEFAULT_PIXEL_WORLD_METRICS }
            : { ...DEFAULT_HD_WORLD_METRICS },
        }
      : {}),
    ...safePatch,
  }

  if (safePatch.worldMetrics) {
    nextTech.worldMetrics = {
      ...(nextTech.worldMetrics || (isPixel ? DEFAULT_PIXEL_WORLD_METRICS : DEFAULT_HD_WORLD_METRICS)),
      ...safePatch.worldMetrics,
    }
    if (safePatch.worldMetrics.tileUnitPx !== undefined) {
      nextTech.tileUnitPx = safePatch.worldMetrics.tileUnitPx
    }
  } else if (safePatch.tileUnitPx !== undefined && nextTech.worldMetrics) {
    nextTech.worldMetrics = {
      ...nextTech.worldMetrics,
      tileUnitPx: safePatch.tileUnitPx,
    }
  }

  const nextCaps = normalizeStyleCapabilities(
    nextArtRoute,
    routeChanged ? undefined : prev.capabilities,
    nextTech.defaultSpriteSize
  )
  if (!nextCaps.allowedSpriteSizes.includes(nextTech.defaultSpriteSize)) {
    nextTech.defaultSpriteSize = nextCaps.allowedSpriteSizes[0]
  }

  if (!prev.parentStylePackId) {
    return {
      ...prev,
      techSpecs: nextTech,
      capabilities: nextCaps,
    }
  }

  const prevOv = prev.overrides || {}
  const nextTechOv: StylePackOverrides['techSpecs'] = { ...(prevOv.techSpecs || {}) }
  for (const [k, v] of Object.entries(safePatch)) {
    if (k === 'artRoute' || k === 'perspective' || k === 'sourceRenderMode' || v === undefined) {
      continue
    }
    if (k === 'worldMetrics' && v && typeof v === 'object') {
      nextTechOv.worldMetrics = {
        ...(nextTechOv.worldMetrics || {}),
        ...(v as Partial<WorldMetricsSpec>),
      }
    } else {
      ;(nextTechOv as Record<string, unknown>)[k] = v
    }
  }

  return {
    ...prev,
    techSpecs: nextTech,
    capabilities: nextCaps,
    overrides: {
      ...prevOv,
      ...(Object.keys(nextTechOv).length > 0 ? { techSpecs: nextTechOv } : {}),
    },
  }
}

export function applyCapabilitiesPatch(
  prev: StylePack,
  capPatch: Partial<Omit<StyleCapabilities, 'outputMode' | 'upscaleMode'>>
): StylePack {
  const artRoute = prev.techSpecs.artRoute
  const curCaps = normalizeStyleCapabilities(
    artRoute,
    prev.capabilities,
    prev.techSpecs.defaultSpriteSize
  )
  const nextCaps = normalizeStyleCapabilities(
    artRoute,
    { ...curCaps, ...capPatch },
    prev.techSpecs.defaultSpriteSize
  )
  const nextDefaultSize = nextCaps.allowedSpriteSizes.includes(prev.techSpecs.defaultSpriteSize)
    ? prev.techSpecs.defaultSpriteSize
    : nextCaps.allowedSpriteSizes[0]
  const nextTech: StyleTechSpecs =
    nextDefaultSize === prev.techSpecs.defaultSpriteSize
      ? prev.techSpecs
      : { ...prev.techSpecs, defaultSpriteSize: nextDefaultSize }

  if (!prev.parentStylePackId) {
    return {
      ...prev,
      techSpecs: nextTech,
      capabilities: nextCaps,
    }
  }

  const prevOv = prev.overrides || {}
  const nextCapOv = { ...(prevOv.capabilities || {}), ...capPatch }
  const nextTechOv =
    nextDefaultSize !== prev.techSpecs.defaultSpriteSize
      ? { ...(prevOv.techSpecs || {}), defaultSpriteSize: nextDefaultSize }
      : prevOv.techSpecs

  return {
    ...prev,
    techSpecs: nextTech,
    capabilities: nextCaps,
    overrides: {
      ...prevOv,
      capabilities: nextCapOv,
      ...(nextTechOv ? { techSpecs: nextTechOv } : {}),
    },
  }
}

export function getEditableRouteDefaultCapabilities(
  artRoute: StyleArtRoute
): Partial<Omit<StyleCapabilities, 'outputMode' | 'upscaleMode'>> {
  const defaults =
    artRoute === 'pixel' ? DEFAULT_PIXEL_STYLE_CAPABILITIES : DEFAULT_HD_STYLE_CAPABILITIES
  const { outputMode: _om, upscaleMode: _um, ...editableDefaults } = defaults
  return editableDefaults
}

export function buildRevertedOverrides(
  pack: StylePack,
  section: OverrideRevertSection
): StylePackOverrides {
  const prevOv = pack.overrides || {}
  const nextOv: StylePackOverrides = {
    tags: prevOv.tags ? { ...prevOv.tags } : undefined,
    excludedContentTags: prevOv.excludedContentTags ? [...prevOv.excludedContentTags] : undefined,
    techSpecs: prevOv.techSpecs ? { ...prevOv.techSpecs } : undefined,
    categoryRuleOverrides: prevOv.categoryRuleOverrides
      ? { ...prevOv.categoryRuleOverrides }
      : undefined,
    capabilities: prevOv.capabilities ? { ...prevOv.capabilities } : undefined,
  }

  if (section === 'tags') {
    delete nextOv.tags
  } else if (section === 'blacklist') {
    delete nextOv.excludedContentTags
  } else if (section === 'techSpecs') {
    delete nextOv.techSpecs
  } else if (section === 'categoryRules') {
    delete nextOv.categoryRuleOverrides
  } else if (section === 'capabilities') {
    delete nextOv.capabilities
  }

  if (nextOv.techSpecs && Object.keys(nextOv.techSpecs).length === 0) delete nextOv.techSpecs
  if (nextOv.categoryRuleOverrides && Object.keys(nextOv.categoryRuleOverrides).length === 0) {
    delete nextOv.categoryRuleOverrides
  }
  if (nextOv.capabilities && Object.keys(nextOv.capabilities).length === 0) {
    delete nextOv.capabilities
  }
  return nextOv
}

export function applyBlacklistTagAdd(prev: StylePack, raw: string): StylePack {
  const tag = raw.trim()
  if (!tag || prev.excludedContentTags.includes(tag)) return prev
  const nextTags = [...prev.excludedContentTags, tag]
  return {
    ...prev,
    excludedContentTags: nextTags,
    ...(prev.parentStylePackId
      ? {
          overrides: {
            ...(prev.overrides || {}),
            excludedContentTags: nextTags,
          },
        }
      : {}),
  }
}

export function applyBlacklistTagRemove(prev: StylePack, tag: string): StylePack {
  const nextTags = prev.excludedContentTags.filter((t) => t !== tag)
  return {
    ...prev,
    excludedContentTags: nextTags,
    ...(prev.parentStylePackId
      ? {
          overrides: {
            ...(prev.overrides || {}),
            excludedContentTags: nextTags,
          },
        }
      : {}),
  }
}

export function summarizeStyleCapabilitiesPills(
  artRoute: StyleArtRoute,
  rawCaps?: Partial<StyleCapabilities> | null,
  defaultSpriteSize?: StyleTechSpecs['defaultSpriteSize']
): string[] {
  const caps = normalizeStyleCapabilities(artRoute, rawCaps, defaultSpriteSize)
  const pills: string[] = [`尺寸 ${caps.allowedSpriteSizes.join('/')}`]
  if (artRoute === 'pixel') {
    if (caps.allowGlobalPaletteLock) pills.push(`锁色板 ≤${caps.maxPaletteColorsCap}`)
    if (caps.allowAutoOutline) pills.push('1px描边')
    pills.push('整数放大')
  } else {
    pills.push('AI超分 2K/4K')
  }
  if (caps.allowUiSvgLayering) pills.push('UI矢量SVG')
  if (caps.allowSceneRelight) pills.push('2.5D打光')
  if (caps.allowGlobalLut) pills.push('全局LUT')
  return pills
}

/**
 * Downscale a user-selected reference image to <= `maxSide` PNG Blob for binary upload
 * (`POST /api/uploads?scope=styles`), preventing oversized raw camera/concept files.
 */
export async function downscaleImageFileToPngBlob(
  file: File,
  maxSide = 1024
): Promise<{ blob: Blob; filename: string }> {
  const safeBaseName = (file.name || 'reference').replace(/\.[^.]+$/, '')
  const pngFilename = `${safeBaseName}.png`

  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return { blob: file, filename: file.name || pngFilename }
  }

  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(file)
    if (bitmap.width <= maxSide && bitmap.height <= maxSide && file.type === 'image/png') {
      return { blob: file, filename: file.name || pngFilename }
    }
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { blob: file, filename: file.name || pngFilename }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, width, height)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    )
    if (!blob) return { blob: file, filename: file.name || pngFilename }
    return { blob, filename: pngFilename }
  } catch {
    return { blob: file, filename: file.name || pngFilename }
  } finally {
    bitmap?.close()
  }
}

/**
 * L-013 Retina physical CSS cap: returns `floor(naturalPx / dpr)` so a 1:1 physical-pixel
 * preview on 2× Retina never stretches a bitmap beyond its native pixels.
 */
export function computeRetinaPhysicalCssPx(naturalPx: number, dpr?: number): number {
  const ratio =
    typeof dpr === 'number' && Number.isFinite(dpr) && dpr >= 1
      ? dpr
      : typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? Math.max(1, window.devicePixelRatio)
        : 1
  return Math.max(1, Math.floor(naturalPx / ratio))
}

// ============================================================================
// Auto Mode Config Validation, Best-Round Lookup & Rules Summary Helpers
// ============================================================================

export const AUTO_STOP_REASON_LABELS: Readonly<
  Record<StyleAutoLoopStopReason, { label: string; cls: string }>
> = {
  target_reached: {
    label: '已达目标分数',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  },
  max_rounds: {
    label: '达到轮次上限',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  max_budget: {
    label: '达到预算上限',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  max_stale_rounds: {
    label: '连续无提升早停',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  no_applicable_suggestions: {
    label: '无更多未锁建议',
    cls: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
  },
  cancelled: {
    label: '已手动停止',
    cls: 'border-slate-600 bg-slate-800 text-slate-300',
  },
  interrupted: {
    label: '中途中断（可重试）',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  error: {
    label: '中途出错停止',
    cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
  },
}

export type NullableNumberParseResult =
  | { ok: true; value: number | null }
  | { ok: false; error: string }

/**
 * Parse a free-form numeric text input where empty string means `null` (unlimited).
 * Validates strictly without snapping mid-typing so decimals like `0.2` and large values like `250` work cleanly.
 */
export function parseNullableNumberInput(
  raw: string,
  opts: {
    min: number
    max?: number
    integer?: boolean
    decimals?: number
    label: string
  }
): NullableNumberParseResult {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: true, value: null }
  }
  const num = Number(trimmed)
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${opts.label}请输入有效数字，或留空表示不设上限` }
  }
  if (opts.integer && !Number.isInteger(num)) {
    return { ok: false, error: `${opts.label}请输入正整数` }
  }
  if (num < opts.min) {
    return { ok: false, error: `${opts.label}不能小于 ${opts.min}` }
  }
  if (opts.max !== undefined && num > opts.max) {
    return { ok: false, error: `${opts.label}不能大于 ${opts.max}` }
  }
  const normalized =
    opts.integer
      ? Math.round(num)
      : opts.decimals !== undefined
        ? Number(num.toFixed(opts.decimals))
        : num
  return { ok: true, value: normalized }
}

/**
 * Pick the most represented labeled reference category as the default iteration/explore category
 * (falling back to `'character'` when no labeled references exist).
 */
export function pickDefaultStyleCategory(
  references: readonly { category: StyleReferenceCategory }[]
): StyleAssetCategory {
  const counts = new Map<StyleAssetCategory, number>()
  for (const r of references) {
    if (r.category !== 'auto') {
      counts.set(r.category, (counts.get(r.category) ?? 0) + 1)
    }
  }
  let best: StyleAssetCategory = 'character'
  let bestCount = 0
  for (const cat of STYLE_ASSET_CATEGORIES) {
    const c = counts.get(cat.id) ?? 0
    if (c > bestCount) {
      bestCount = c
      best = cat.id
    }
  }
  return best
}

/**
 * Pick the highest-scoring historical iteration round for best-round highlight & jump-to-review.
 * When `opts.preferCsd` is true (pure-CSD Auto mode), ranks by CSD score first and breaks ties
 * by Gemini `overallScore`, then most recent `roundNumber`; otherwise ranks by `overallScore` first.
 */
export function findBestIterationRound(
  rounds: readonly StyleIterationRound[],
  opts?: { preferCsd?: boolean }
): StyleIterationRound | null {
  const preferCsd = Boolean(opts?.preferCsd)
  let best: StyleIterationRound | null = null
  for (const round of rounds) {
    if (!best) {
      best = round
      continue
    }
    const curCsd = typeof round.csdAvgScore === 'number' ? round.csdAvgScore : -1
    const bestCsd = typeof best.csdAvgScore === 'number' ? best.csdAvgScore : -1
    if (preferCsd) {
      if (
        curCsd > bestCsd ||
        (curCsd === bestCsd && round.overallScore > best.overallScore) ||
        (curCsd === bestCsd &&
          round.overallScore === best.overallScore &&
          round.roundNumber > best.roundNumber)
      ) {
        best = round
      }
      continue
    }
    if (round.overallScore > best.overallScore) {
      best = round
      continue
    }
    if (round.overallScore === best.overallScore) {
      if (curCsd > bestCsd || (curCsd === bestCsd && round.roundNumber > best.roundNumber)) {
        best = round
      }
    }
  }
  return best
}

/**
 * Build a concise one-line human-readable preview of the active Auto Mode stages and stop conditions.
 */
export function formatAutoLoopRulesSummary(
  config: StyleAutoLoopConfig,
  opts?: { autoCategoryHint?: boolean }
): string {
  const stages: string[] = []
  if (config.autoExtractFirst) stages.push('反推参考图')
  const catDesc =
    config.categories.length > 0
      ? config.categories.map((c) => STYLE_CATEGORY_BY_ID[c].shortLabel).join('+')
      : opts?.autoCategoryHint
        ? '自动识别品类'
        : '选定品类'
  stages.push(`循环打磨(${catDesc})`)
  if (config.autoRunBenchmark) {
    stages.push(config.benchmarkMode === 'character_pair' ? '双角色快测试样' : '7槽试样体检')
  }

  const limits: string[] = [
    config.targetOverallScore != null ? `Gemini ≥${config.targetOverallScore}` : 'Gemini 不限',
    config.targetCsdScore != null ? `CSD ≥${config.targetCsdScore}` : 'CSD 不限',
    config.maxRounds != null ? `≤${config.maxRounds} 轮` : '轮次不限',
    config.maxBudgetUsd != null ? `≤$${config.maxBudgetUsd.toFixed(2)}` : '预算不限',
    config.maxStaleRounds != null ? `连续 ${config.maxStaleRounds} 轮无提升早停` : '无提升不早停',
  ]

  return `流程：${stages.join(' → ')} ｜ 条件：${limits.join(' · ')}`
}
