import {
  buildStyleBibleFromFusion,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  getStyleMediumMeta,
  normalizeStyleCapabilities,
  type PerspectiveMode,
  type StyleArtRoute,
  type StyleBenchmarkSlot,
  type StyleBible,
  type StyleCapabilities,
  type StyleFusionSpec,
  type StylePack,
  type StylePackOverrides,
  type StyleTechSpecs,
  type WorldMetricsSpec,
} from '@shared/types'

export type OverrideRevertSection =
  | 'medium'
  | 'genre'
  | 'mood_lighting'
  | 'techSpecs'
  | 'bible'
  | 'capabilities'
  | 'blacklist'

export interface BenchmarkSlotMeta {
  slot: StyleBenchmarkSlot
  labelZh: string
  shortLabel: string
  badge: string
  badgeCls: string
  promptLabel: string
  placeholder: string
}

export const STYLE_BENCHMARK_SLOTS: readonly BenchmarkSlotMeta[] = [
  {
    slot: 'neutral_char',
    labelZh: '中立标杆角色',
    shortLabel: '中立角色',
    badge: '角色画风锚点',
    badgeCls: 'border-cyan-500/35 bg-cyan-500/12 text-cyan-200',
    promptLabel: '中立标杆角色（建议保持素朴无特色）',
    placeholder: '朴素中性灰褐旅人（短棕发、素布外衣与简朴皮靴，无华丽配色或标志装备）',
  },
  {
    slot: 'contrast_char',
    labelZh: '反差防抄检验',
    shortLabel: '反差角色',
    badge: '防抄反差测试',
    badgeCls: 'border-amber-500/35 bg-amber-500/12 text-amber-200',
    promptLabel: '反差防抄测试角色（越不像原图越能测出是否串味）',
    placeholder: '戴圆框铜眼镜的绿皮矮人炼金术士（补丁橄榄色马甲，手持琥珀药瓶）',
  },
  {
    slot: 'scene_tile',
    labelZh: '无缝场景地砖',
    shortLabel: '场景地砖',
    badge: '场景降对比地砖',
    badgeCls: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200',
    promptLabel: '无缝地面切片描述',
    placeholder: '风化石板路与细碎青苔无缝地面贴图',
  },
  {
    slot: 'prop_item',
    labelZh: '道具与拾取物',
    shortLabel: '道具材质',
    badge: '道具材质样本',
    badgeCls: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-200',
    promptLabel: '道具 / 拾取物描述',
    placeholder: '铁箍木箱与密封玻璃药水瓶',
  },
  {
    slot: 'ui_frame',
    labelZh: 'UI 弹窗边框',
    shortLabel: 'UI 边框',
    badge: 'UI 平视九宫格',
    badgeCls: 'border-violet-500/35 bg-violet-500/12 text-violet-200',
    promptLabel: 'UI 弹窗边框描述',
    placeholder: '对称花纹空矩形九宫格状态窗边框（内部留空无文字）',
  },
] as const

export const BENCHMARK_SLOT_BY_ID: Readonly<Record<StyleBenchmarkSlot, BenchmarkSlotMeta>> =
  Object.fromEntries(STYLE_BENCHMARK_SLOTS.map((m) => [m.slot, m])) as Record<
    StyleBenchmarkSlot,
    BenchmarkSlotMeta
  >

export const PERSPECTIVE_OPTIONS: readonly PerspectiveMode[] = [
  'topdown_34',
  'isometric',
  'rpg_classic',
] as const

export const BIBLE_ADVANCED_FIELDS: readonly {
  id: Exclude<keyof StyleBible, 'excludedContentTags'>
  label: string
}[] = [
  { id: 'proportionAndScale', label: '头身比例与颗粒尺度' },
  { id: 'materialLanguage', label: '材质高光画法' },
  { id: 'valueHierarchy', label: '角色 vs 场景 vs UI 明度分层' },
  { id: 'colorDiscipline', label: '色彩饱和度与阴影色温纪律' },
  { id: 'negativeStyleRules', label: '画风禁止项' },
] as const

export function countPackOverrides(ov?: StylePackOverrides | null): number {
  if (!ov) return 0
  let total = 0
  if (ov.fusion) total += Object.keys(ov.fusion).length
  if (ov.techSpecs) total += Object.keys(ov.techSpecs).length
  if (ov.bible) total += Object.keys(ov.bible).length
  if (ov.capabilities) total += Object.keys(ov.capabilities).length
  return total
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
 * Format `benchmark:<slot>` or `reference:<id>` version slots into concise Chinese labels
 * for `VersionPanel` and `VersionQuickPopover`.
 */
export function formatStyleVersionSlotLabel(slot: string): string {
  if (slot.startsWith('benchmark:')) {
    const key = slot.slice('benchmark:'.length)
    const meta = BENCHMARK_SLOT_BY_ID[key as StyleBenchmarkSlot]
    if (meta) return `试样 · ${meta.labelZh}`
    if (key === 'character') return '试样 · 中立标杆角色'
    if (key === 'scene') return '试样 · 无缝场景地砖'
    if (key === 'prop') return '试样 · 道具与拾取物'
    if (key === 'ui') return '试样 · UI 弹窗边框'
    return `试样 · ${key}`
  }
  if (slot.startsWith('reference:')) {
    return `参考图 · ${slot.slice('reference:'.length)}`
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

/**
 * Pure update for 3-layer fusion & techSpecs, automatically maintaining sparse `overrides`
 * on derived child StylePacks and enforcing structural chassis lock on `artRoute`/`perspective`.
 */
export function applyFusionAndTechPatch(
  prev: StylePack,
  fusionPatch: Partial<StyleFusionSpec>,
  techPatch?: Partial<StyleTechSpecs>,
  forceRecompileAllBible = false
): StylePack {
  const derived = Boolean(prev.parentStylePackId)
  const locked = isStyleChassisLocked(prev)
  const safeFusionPatch: Partial<StyleFusionSpec> = { ...fusionPatch }
  const safeTechPatch: Partial<StyleTechSpecs> = { ...(techPatch || {}) }
  if (locked) {
    delete safeFusionPatch.artRoute
    delete safeTechPatch.perspective
  }

  const nextFusion: StyleFusionSpec = { ...prev.fusion, ...safeFusionPatch }
  if (
    safeFusionPatch.artRoute &&
    getStyleMediumMeta(nextFusion.primaryMedium).route !== safeFusionPatch.artRoute
  ) {
    nextFusion.primaryMedium = safeFusionPatch.artRoute === 'pixel' ? 'pixel_hd2d' : 'anime_cel'
  }

  const nextTech: StyleTechSpecs = {
    ...prev.techSpecs,
    ...(safeFusionPatch.artRoute
      ? {
          sourceRenderMode: safeFusionPatch.artRoute === 'pixel' ? 'native_pixel' : 'hd_2d_art',
          defaultSpriteSize: safeFusionPatch.artRoute === 'pixel' ? 96 : 256,
          tileUnitPx: safeFusionPatch.artRoute === 'pixel' ? 32 : 64,
        }
      : {}),
    ...safeTechPatch,
  }

  const nextCaps = normalizeStyleCapabilities(
    nextFusion.artRoute,
    safeFusionPatch.artRoute ? undefined : prev.capabilities,
    nextTech.defaultSpriteSize
  )
  if (!nextCaps.allowedSpriteSizes.includes(nextTech.defaultSpriteSize)) {
    nextTech.defaultSpriteSize = nextCaps.allowedSpriteSizes[0]
  }

  const compiledBible = buildStyleBibleFromFusion(
    nextFusion,
    nextTech,
    prev.bible.excludedContentTags
  )

  if (!derived) {
    return {
      ...prev,
      fusion: nextFusion,
      techSpecs: nextTech,
      capabilities: nextCaps,
      bible: compiledBible,
    }
  }

  const prevOv = prev.overrides || {}
  const nextFusionOv: Partial<Omit<StyleFusionSpec, 'artRoute'>> = { ...(prevOv.fusion || {}) }
  for (const [k, v] of Object.entries(safeFusionPatch)) {
    if (k !== 'artRoute' && v !== undefined) {
      ;(nextFusionOv as Record<string, unknown>)[k] = v
    }
  }

  const nextTechOv: StylePackOverrides['techSpecs'] = { ...(prevOv.techSpecs || {}) }
  for (const [k, v] of Object.entries(safeTechPatch)) {
    if (k === 'perspective' || k === 'sourceRenderMode' || v === undefined) continue
    if (k === 'worldMetrics' && v && typeof v === 'object') {
      nextTechOv.worldMetrics = {
        ...(nextTechOv.worldMetrics || {}),
        ...(v as Partial<WorldMetricsSpec>),
      }
    } else {
      ;(nextTechOv as Record<string, unknown>)[k] = v
    }
  }

  const nextBible: StyleBible = forceRecompileAllBible ? compiledBible : { ...prev.bible }
  const nextBibleOv: Partial<StyleBible> = { ...(prevOv.bible || {}) }
  if (forceRecompileAllBible) {
    for (const k of Object.keys(compiledBible) as (keyof StyleBible)[]) {
      if (k === 'excludedContentTags') continue
      ;(nextBibleOv as Record<string, unknown>)[k] = compiledBible[k]
    }
  } else {
    const affectedBibleKeys = new Set<keyof StyleBible>()
    if (
      'primaryMedium' in safeFusionPatch ||
      'secondaryAccent' in safeFusionPatch ||
      'mediumPrimaryWeight' in safeFusionPatch
    ) {
      affectedBibleKeys.add('renderingCraft')
      affectedBibleKeys.add('lineworkRules')
      affectedBibleKeys.add('materialLanguage')
      affectedBibleKeys.add('negativeStyleRules')
    }
    if (
      'primaryGenre' in safeFusionPatch ||
      'secondaryGenre' in safeFusionPatch ||
      'genrePrimaryWeight' in safeFusionPatch
    ) {
      affectedBibleKeys.add('worldMotifs')
    }
    if ('lightingAngle' in safeFusionPatch) affectedBibleKeys.add('lightingAndShading')
    if ('mood' in safeFusionPatch) affectedBibleKeys.add('colorDiscipline')
    if (
      'defaultSpriteSize' in safeTechPatch ||
      'tileUnitPx' in safeTechPatch ||
      'worldMetrics' in safeTechPatch
    ) {
      affectedBibleKeys.add('proportionAndScale')
    }
    for (const bk of affectedBibleKeys) {
      ;(nextBible as unknown as Record<string, unknown>)[bk] = compiledBible[bk]
      ;(nextBibleOv as unknown as Record<string, unknown>)[bk] = compiledBible[bk]
    }
  }

  const nextOverrides: StylePackOverrides = {
    ...prevOv,
    ...(Object.keys(nextFusionOv).length > 0 ? { fusion: nextFusionOv } : {}),
    ...(Object.keys(nextTechOv).length > 0 ? { techSpecs: nextTechOv } : {}),
    ...(Object.keys(nextBibleOv).length > 0 ? { bible: nextBibleOv } : {}),
  }

  return {
    ...prev,
    fusion: nextFusion,
    techSpecs: nextTech,
    capabilities: nextCaps,
    bible: nextBible,
    overrides: nextOverrides,
  }
}

export function applyCapabilitiesPatch(
  prev: StylePack,
  capPatch: Partial<Omit<StyleCapabilities, 'outputMode' | 'upscaleMode'>>
): StylePack {
  const curCaps = normalizeStyleCapabilities(
    prev.fusion.artRoute,
    prev.capabilities,
    prev.techSpecs.defaultSpriteSize
  )
  const nextCaps = normalizeStyleCapabilities(
    prev.fusion.artRoute,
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
    fusion: prevOv.fusion ? { ...prevOv.fusion } : undefined,
    techSpecs: prevOv.techSpecs ? { ...prevOv.techSpecs } : undefined,
    bible: prevOv.bible ? { ...prevOv.bible } : undefined,
    capabilities: prevOv.capabilities ? { ...prevOv.capabilities } : undefined,
  }

  if (section === 'medium' && nextOv.fusion) {
    delete nextOv.fusion.primaryMedium
    delete nextOv.fusion.secondaryAccent
    delete nextOv.fusion.mediumPrimaryWeight
    if (nextOv.bible) {
      delete nextOv.bible.renderingCraft
      delete nextOv.bible.lineworkRules
      delete nextOv.bible.materialLanguage
      delete nextOv.bible.negativeStyleRules
    }
  } else if (section === 'genre' && nextOv.fusion) {
    delete nextOv.fusion.primaryGenre
    delete nextOv.fusion.secondaryGenre
    delete nextOv.fusion.genrePrimaryWeight
    if (nextOv.bible) delete nextOv.bible.worldMotifs
  } else if (section === 'mood_lighting' && nextOv.fusion) {
    delete nextOv.fusion.lightingAngle
    delete nextOv.fusion.mood
    if (nextOv.bible) {
      delete nextOv.bible.lightingAndShading
      delete nextOv.bible.colorDiscipline
    }
  } else if (section === 'techSpecs') {
    delete nextOv.techSpecs
    if (nextOv.bible) delete nextOv.bible.proportionAndScale
  } else if (section === 'bible') {
    if (nextOv.bible?.excludedContentTags) {
      nextOv.bible = { excludedContentTags: nextOv.bible.excludedContentTags }
    } else {
      delete nextOv.bible
    }
  } else if (section === 'blacklist' && nextOv.bible) {
    delete nextOv.bible.excludedContentTags
  } else if (section === 'capabilities') {
    delete nextOv.capabilities
  }

  if (nextOv.fusion && Object.keys(nextOv.fusion).length === 0) delete nextOv.fusion
  if (nextOv.techSpecs && Object.keys(nextOv.techSpecs).length === 0) delete nextOv.techSpecs
  if (nextOv.bible && Object.keys(nextOv.bible).length === 0) delete nextOv.bible
  if (nextOv.capabilities && Object.keys(nextOv.capabilities).length === 0) delete nextOv.capabilities
  return nextOv
}

export function applyBibleFieldPatch<K extends keyof StyleBible>(
  prev: StylePack,
  key: K,
  value: StyleBible[K]
): StylePack {
  return {
    ...prev,
    bible: {
      ...prev.bible,
      [key]: value,
    },
    ...(prev.parentStylePackId
      ? {
          overrides: {
            ...(prev.overrides || {}),
            bible: {
              ...(prev.overrides?.bible || {}),
              [key]: value,
            },
          },
        }
      : {}),
  }
}

export function applyBlacklistTagAdd(prev: StylePack, raw: string): StylePack {
  const tag = raw.trim()
  if (!tag || prev.bible.excludedContentTags.includes(tag)) return prev
  const nextTags = [...prev.bible.excludedContentTags, tag]
  return {
    ...prev,
    bible: {
      ...prev.bible,
      excludedContentTags: nextTags,
    },
    ...(prev.parentStylePackId
      ? {
          overrides: {
            ...(prev.overrides || {}),
            bible: {
              ...(prev.overrides?.bible || {}),
              excludedContentTags: nextTags,
            },
          },
        }
      : {}),
  }
}

export function applyBlacklistTagRemove(prev: StylePack, tag: string): StylePack {
  const nextTags = prev.bible.excludedContentTags.filter((t) => t !== tag)
  return {
    ...prev,
    bible: {
      ...prev.bible,
      excludedContentTags: nextTags,
    },
    ...(prev.parentStylePackId
      ? {
          overrides: {
            ...(prev.overrides || {}),
            bible: {
              ...(prev.overrides?.bible || {}),
              excludedContentTags: nextTags,
            },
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
