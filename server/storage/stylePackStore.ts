/**
 * Folder-based local Game Style Pack store (`styles/<id>/`).
 * Stores structured Style Bible, Capabilities, and optional inheritance diffs (`style.json`)
 * separately from generated neutral benchmark anchor PNGs (`benchmarks/<slot>.png`).
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  buildStyleBibleFromFusion,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_HD_WORLD_METRICS,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_WORLD_METRICS,
  DEFAULT_STYLE_FUSION,
  DEFAULT_STYLE_TECH_SPECS,
  normalizeStyleCapabilities,
  resolveEffectiveStylePack,
  resolveWorldMetrics,
  type StyleBenchmarkQA,
  type StyleBenchmarkSample,
  type StyleBenchmarkSlot,
  type StyleBible,
  type StyleCapabilities,
  type StyleFusionSpec,
  type StylePack,
  type StylePackOverrides,
  type StylePackRefInfo,
  type StylePackStatus,
  type StylePackSummary,
  type StyleTechSpecs,
} from '../../shared/types.js'
import { recordAssetFileSnapshot } from './historyUtils.js'

const DEFAULT_STYLES_DIR = path.join(process.cwd(), 'styles')
const MAX_INHERITANCE_DEPTH = 6

export function sanitizeStylePackId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || `style_${Date.now().toString(36)}`
}

function atomicWriteFile(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, filePath)
}

function decodeDataUrlOrBase64(dataUrlOrB64: string): Buffer {
  const commaIdx = dataUrlOrB64.indexOf(',')
  const payload =
    dataUrlOrB64.startsWith('data:') && commaIdx >= 0
      ? dataUrlOrB64.slice(commaIdx + 1)
      : dataUrlOrB64
  return Buffer.from(payload, 'base64')
}

function stripUndefinedOrNullKeys<T extends Record<string, unknown>>(obj?: T | null): Partial<T> | undefined {
  if (!obj || typeof obj !== 'object') return undefined
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue
    out[k] = v
  }
  return Object.keys(out).length > 0 ? (out as Partial<T>) : undefined
}

function cleanStylePackOverrides(raw?: StylePackOverrides | null): StylePackOverrides | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const fusion = stripUndefinedOrNullKeys(raw.fusion as Record<string, unknown> | undefined) as
    | StylePackOverrides['fusion']
    | undefined
  if (fusion) {
    // Structural chassis artRoute cannot be overridden on derived packs
    delete (fusion as Record<string, unknown>).artRoute
  }

  let techSpecs: StylePackOverrides['techSpecs'] | undefined
  if (raw.techSpecs && typeof raw.techSpecs === 'object') {
    const { worldMetrics, ...restTech } = raw.techSpecs
    const cleanedRest = stripUndefinedOrNullKeys(restTech as Record<string, unknown>) || {}
    delete (cleanedRest as Record<string, unknown>).perspective
    delete (cleanedRest as Record<string, unknown>).sourceRenderMode
    const cleanedWm = stripUndefinedOrNullKeys(worldMetrics as Record<string, unknown> | undefined)
    if (Object.keys(cleanedRest).length > 0 || cleanedWm) {
      techSpecs = {
        ...(cleanedRest as Omit<NonNullable<StylePackOverrides['techSpecs']>, 'worldMetrics'>),
        ...(cleanedWm ? { worldMetrics: cleanedWm } : {}),
      }
    }
  }

  const bible = stripUndefinedOrNullKeys(raw.bible as Record<string, unknown> | undefined) as
    | StylePackOverrides['bible']
    | undefined
  if (bible?.excludedContentTags && Array.isArray(bible.excludedContentTags)) {
    bible.excludedContentTags = bible.excludedContentTags
      .map((t) => String(t).trim())
      .filter(Boolean)
  }

  const capabilities = stripUndefinedOrNullKeys(
    raw.capabilities as Record<string, unknown> | undefined
  ) as StylePackOverrides['capabilities'] | undefined
  if (capabilities) {
    delete (capabilities as Record<string, unknown>).outputMode
    delete (capabilities as Record<string, unknown>).upscaleMode
  }

  const out: StylePackOverrides = {}
  if (fusion && Object.keys(fusion).length > 0) out.fusion = fusion
  if (techSpecs && Object.keys(techSpecs).length > 0) out.techSpecs = techSpecs
  if (bible && Object.keys(bible).length > 0) out.bible = bible
  if (capabilities && Object.keys(capabilities).length > 0) out.capabilities = capabilities
  return Object.keys(out).length > 0 ? out : {}
}

export interface StylePackPatch {
  name?: string
  status?: StylePackStatus
  fusion?: StyleFusionSpec
  techSpecs?: StyleTechSpecs
  bible?: StyleBible
  capabilities?: Partial<StyleCapabilities>
  overrides?: StylePackOverrides
  lastAudit?: StyleBenchmarkQA | null
  sourceSummary?: string
}

export interface StylePackGuardContext {
  referencedGames?: StylePackRefInfo[]
}

export interface StylePackStoreOptions {
  seedStarters?: boolean
}

export function createStylePackStore(
  rootDir = DEFAULT_STYLES_DIR,
  options: StylePackStoreOptions = {}
) {
  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getPackDir = (id: string) => {
    const safeId = sanitizeStylePackId(id)
    const dir = path.resolve(rootDir, safeId)
    const resolvedRoot = path.resolve(rootDir)
    if (!dir.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new Error('非法风格包路径')
    }
    return { safeId, dir }
  }

  const manifestPathFor = (dir: string) => path.join(dir, 'style.json')

  const hydrateOwnUrls = (pack: StylePack): StylePack => {
    const ver = encodeURIComponent(pack.updatedAt)
    const hydrated: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}
    for (const [slot, sample] of Object.entries(pack.benchmarks || {}) as [
      StyleBenchmarkSlot,
      StyleBenchmarkSample | undefined,
    ][]) {
      if (!sample) continue
      hydrated[slot] = {
        ...sample,
        imageUrl: `/api/style-packs/${encodeURIComponent(pack.id)}/asset/${sample.file}?v=${ver}`,
      }
    }
    return { ...pack, benchmarks: hydrated }
  }

  const readRawPackFromDir = (dir: string): StylePack | null => {
    const mPath = manifestPathFor(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<StylePack>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeStylePackId(String(parsed.id || path.basename(dir)))
      const fusion: StyleFusionSpec = {
        ...DEFAULT_STYLE_FUSION,
        ...(parsed.fusion || {}),
      }
      const isPixel = fusion.artRoute === 'pixel'
      const techSpecs: StyleTechSpecs = {
        ...DEFAULT_STYLE_TECH_SPECS,
        sourceRenderMode: isPixel ? 'native_pixel' : 'hd_2d_art',
        defaultSpriteSize: isPixel ? 96 : 256,
        tileUnitPx: isPixel ? 32 : 64,
        ...(parsed.techSpecs || {}),
      }
      techSpecs.worldMetrics = resolveWorldMetrics({ fusion, techSpecs }, isPixel)
      const defaultBible = buildStyleBibleFromFusion(fusion, techSpecs)
      const bible: StyleBible = {
        ...defaultBible,
        ...(parsed.bible || {}),
        excludedContentTags: Array.isArray(parsed.bible?.excludedContentTags)
          ? parsed.bible!.excludedContentTags.map((t) => String(t).trim()).filter(Boolean)
          : [],
      }
      const capabilities = normalizeStyleCapabilities(
        fusion.artRoute,
        parsed.capabilities,
        techSpecs.defaultSpriteSize
      )
      const parentStylePackId =
        typeof parsed.parentStylePackId === 'string' && parsed.parentStylePackId.trim()
          ? sanitizeStylePackId(parsed.parentStylePackId)
          : null

      const pack: StylePack = {
        version: 1,
        id,
        name: String(parsed.name || '未命名风格包'),
        status: parsed.status === 'locked' ? 'locked' : 'draft',
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        parentStylePackId,
        ...(parentStylePackId ? { overrides: cleanStylePackOverrides(parsed.overrides) || {} } : {}),
        fusion,
        techSpecs,
        bible,
        capabilities,
        benchmarks: parsed.benchmarks || {},
        lastAudit: parsed.lastAudit ?? null,
        sourceSummary: parsed.sourceSummary,
      }
      return hydrateOwnUrls(pack)
    } catch (err) {
      console.error(`[stylePackStore] Failed to parse style pack at ${mPath}:`, err)
      return null
    }
  }

  const readAllRawPacksMap = (): Map<string, StylePack> => {
    ensureRoot()
    const map = new Map<string, StylePack>()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const pack = readRawPackFromDir(path.join(rootDir, ent.name))
      if (pack) map.set(pack.id, pack)
    }
    return map
  }

  const writeRawPackToDir = (dir: string, pack: StylePack): StylePack => {
    const cleanedBenchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}
    for (const [slot, sample] of Object.entries(pack.benchmarks || {}) as [
      StyleBenchmarkSlot,
      StyleBenchmarkSample | undefined,
    ][]) {
      if (!sample) continue
      const { imageUrl: _omit, ...persisted } = sample
      cleanedBenchmarks[slot] = persisted
    }
    const {
      parentStylePackName: _pName,
      ancestorChain: _anc,
      inheritedBenchmarkSlots: _inh,
      referencedGames: _refG,
      childStylePacks: _chS,
      ...persistable
    } = pack
    const toWrite: StylePack = {
      ...persistable,
      updatedAt: new Date().toISOString(),
      benchmarks: cleanedBenchmarks,
    }
    if (!toWrite.parentStylePackId) {
      delete toWrite.parentStylePackId
      delete toWrite.overrides
    } else {
      toWrite.overrides = cleanStylePackOverrides(toWrite.overrides) || {}
    }
    atomicWriteFile(manifestPathFor(dir), `${JSON.stringify(toWrite, null, 2)}\n`)
    return hydrateOwnUrls(toWrite)
  }

  const findDirectChildrenInMap = (
    id: string,
    allMap: ReadonlyMap<string, StylePack>
  ): StylePackRefInfo[] => {
    const out: StylePackRefInfo[] = []
    for (const p of allMap.values()) {
      if (p.parentStylePackId === id) {
        out.push({ id: p.id, name: p.name })
      }
    }
    return out
  }

  const resolvePackWithMeta = (
    raw: StylePack,
    allMap: ReadonlyMap<string, StylePack>,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack => {
    const resolved = resolveEffectiveStylePack(raw, allMap, MAX_INHERITANCE_DEPTH)
    const childStylePacks = findDirectChildrenInMap(raw.id, allMap)
    const referencedGames = referencedGamesLookup ? referencedGamesLookup(raw.id) : []
    return {
      ...resolved,
      childStylePacks,
      referencedGames,
    }
  }

  const toSummary = (pack: StylePack): StylePackSummary => {
    const neutral = pack.benchmarks.neutral_char
    const fallbackSample =
      neutral ||
      pack.benchmarks.contrast_char ||
      pack.benchmarks.scene_tile ||
      pack.benchmarks.prop_item ||
      pack.benchmarks.ui_frame
    const benchmarkCount = Object.values(pack.benchmarks || {}).filter(Boolean).length
    const capabilities = normalizeStyleCapabilities(
      pack.fusion.artRoute,
      pack.capabilities,
      pack.techSpecs.defaultSpriteSize
    )
    return {
      id: pack.id,
      name: pack.name,
      status: pack.status,
      parentStylePackId: pack.parentStylePackId ?? null,
      parentStylePackName: pack.parentStylePackName ?? null,
      artRoute: pack.fusion.artRoute,
      primaryMedium: pack.fusion.primaryMedium,
      primaryGenre: pack.fusion.primaryGenre,
      perspective: pack.techSpecs.perspective,
      defaultSpriteSize: pack.techSpecs.defaultSpriteSize,
      capabilities,
      referencedGameCount: pack.referencedGames?.length ?? 0,
      childStyleCount: pack.childStylePacks?.length ?? 0,
      updatedAt: pack.updatedAt,
      hasNeutralAnchor: Boolean(neutral),
      benchmarkCount,
      previewUrl: fallbackSample?.imageUrl,
    }
  }

  const ensureStarterStylePacks = (): void => {
    const existing = readAllRawPacksMap()
    if (existing.size > 0) return

    const hdFusion: StyleFusionSpec = {
      ...DEFAULT_STYLE_FUSION,
      artRoute: 'hd_2d',
      primaryMedium: 'anime_cel',
      primaryGenre: 'medieval_fantasy',
      lightingAngle: 'top_left_45',
      mood: 'vibrant_heroic',
    }
    const hdTech: StyleTechSpecs = {
      perspective: 'topdown_34',
      sourceRenderMode: 'hd_2d_art',
      defaultSpriteSize: 256,
      tileUnitPx: 64,
      worldMetrics: { ...DEFAULT_HD_WORLD_METRICS },
    }
    createStylePack({
      id: 'starter_hd_anime_fantasy',
      name: '日系赛璐璐 · 奇幻高清 2D',
      status: 'locked',
      fusion: hdFusion,
      techSpecs: hdTech,
      bible: buildStyleBibleFromFusion(hdFusion, hdTech),
      capabilities: { ...DEFAULT_HD_STYLE_CAPABILITIES },
      sourceSummary: '官方预置开箱风格',
    })

    const pxFusion: StyleFusionSpec = {
      ...DEFAULT_STYLE_FUSION,
      artRoute: 'pixel',
      primaryMedium: 'pixel_hd2d',
      primaryGenre: 'medieval_fantasy',
      lightingAngle: 'top_left_45',
      mood: 'vibrant_heroic',
    }
    const pxTech: StyleTechSpecs = {
      perspective: 'topdown_34',
      sourceRenderMode: 'native_pixel',
      defaultSpriteSize: 96,
      tileUnitPx: 32,
      worldMetrics: { ...DEFAULT_PIXEL_WORLD_METRICS },
    }
    createStylePack({
      id: 'starter_pixel_hd2d',
      name: 'HD-2D · 奇幻像素 RPG',
      status: 'locked',
      fusion: pxFusion,
      techSpecs: pxTech,
      bible: buildStyleBibleFromFusion(pxFusion, pxTech),
      capabilities: { ...DEFAULT_PIXEL_STYLE_CAPABILITIES },
      sourceSummary: '官方预置开箱风格',
    })
  }

  const listStylePacks = (
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackSummary[] => {
    if (options.seedStarters) ensureStarterStylePacks()
    const allMap = readAllRawPacksMap()
    const out: StylePackSummary[] = []
    for (const raw of allMap.values()) {
      const resolved = resolvePackWithMeta(raw, allMap, referencedGamesLookup)
      out.push(toSummary(resolved))
    }
    out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return out
  }

  const loadStylePack = (
    id: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack | null => {
    if (options.seedStarters) ensureStarterStylePacks()
    const allMap = readAllRawPacksMap()
    const safeId = sanitizeStylePackId(id)
    const raw = allMap.get(safeId)
    if (!raw) return null
    return resolvePackWithMeta(raw, allMap, referencedGamesLookup)
  }

  const findChildStylePacks = (id: string): StylePackRefInfo[] => {
    const allMap = readAllRawPacksMap()
    return findDirectChildrenInMap(sanitizeStylePackId(id), allMap)
  }

  const allocateUniquePackId = (rawNameOrId: string): { safeId: string; dir: string } => {
    const baseId = sanitizeStylePackId(rawNameOrId || 'style')
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    return getPackDir(candidate)
  }

  const createStylePack = (params: {
    id?: string
    name: string
    status?: StylePackStatus
    fusion?: StyleFusionSpec
    techSpecs?: StyleTechSpecs
    bible?: StyleBible
    capabilities?: Partial<StyleCapabilities>
    sourceSummary?: string
  }): StylePack => {
    ensureRoot()
    const { safeId, dir } = allocateUniquePackId(params.id || params.name || 'style')
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()
    const fusion: StyleFusionSpec = { ...DEFAULT_STYLE_FUSION, ...(params.fusion || {}) }
    const isPixel = fusion.artRoute === 'pixel'
    const techSpecs: StyleTechSpecs = {
      ...DEFAULT_STYLE_TECH_SPECS,
      sourceRenderMode: isPixel ? 'native_pixel' : 'hd_2d_art',
      defaultSpriteSize: isPixel ? 96 : 256,
      tileUnitPx: isPixel ? 32 : 64,
      ...(params.techSpecs || {}),
    }
    techSpecs.worldMetrics = resolveWorldMetrics({ fusion, techSpecs }, isPixel)
    const capabilities = normalizeStyleCapabilities(
      fusion.artRoute,
      params.capabilities,
      techSpecs.defaultSpriteSize
    )
    if (!capabilities.allowedSpriteSizes.includes(techSpecs.defaultSpriteSize)) {
      techSpecs.defaultSpriteSize = capabilities.allowedSpriteSizes[0]
    }
    const bible: StyleBible = params.bible
      ? {
          ...buildStyleBibleFromFusion(fusion, techSpecs),
          ...params.bible,
          excludedContentTags: (params.bible.excludedContentTags || [])
            .map((t) => t.trim())
            .filter(Boolean),
        }
      : buildStyleBibleFromFusion(fusion, techSpecs)

    const pack: StylePack = {
      version: 1,
      id: safeId,
      name: params.name.trim() || '未命名风格包',
      status: params.status === 'locked' ? 'locked' : 'draft',
      createdAt: now,
      updatedAt: now,
      fusion,
      techSpecs,
      bible,
      capabilities,
      benchmarks: {},
      lastAudit: null,
      sourceSummary: params.sourceSummary,
    }
    writeRawPackToDir(dir, pack)
    return loadStylePack(safeId) || pack
  }

  /**
   * Create a derived child StylePack inheriting live from `parentId`.
   * Starts with empty `overrides` so all parent fields & neutral benchmark anchor
   * are inherited immediately without copying or mutating the parent.
   */
  const deriveStylePack = (
    parentId: string,
    params: { name?: string; overrides?: StylePackOverrides } = {}
  ): StylePack => {
    ensureRoot()
    const allMap = readAllRawPacksMap()
    const safeParentId = sanitizeStylePackId(parentId)
    const rawParent = allMap.get(safeParentId)
    if (!rawParent) throw new Error(`父风格包 "${parentId}" 不存在。`)

    // Enforce max inheritance depth & cycle safety
    const resolvedParent = resolveEffectiveStylePack(rawParent, allMap, MAX_INHERITANCE_DEPTH)
    if ((resolvedParent.ancestorChain?.length ?? 0) >= MAX_INHERITANCE_DEPTH - 1) {
      throw new Error(`风格继承层级不能超过 ${MAX_INHERITANCE_DEPTH} 层，请改为「独立复制」或先脱离继承。`)
    }

    const childName = params.name?.trim() || `${resolvedParent.name} · 派生版`
    const { safeId, dir } = allocateUniquePackId(childName)
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()
    const overrides = cleanStylePackOverrides(params.overrides) || {}

    const draftChild: StylePack = {
      version: 1,
      id: safeId,
      name: childName,
      status: 'locked',
      createdAt: now,
      updatedAt: now,
      parentStylePackId: resolvedParent.id,
      overrides,
      fusion: { ...resolvedParent.fusion },
      techSpecs: { ...resolvedParent.techSpecs },
      bible: {
        ...resolvedParent.bible,
        excludedContentTags: [...(resolvedParent.bible.excludedContentTags || [])],
      },
      capabilities: normalizeStyleCapabilities(
        resolvedParent.fusion.artRoute,
        resolvedParent.capabilities,
        resolvedParent.techSpecs.defaultSpriteSize
      ),
      benchmarks: {},
      lastAudit: null,
      sourceSummary: `继承自「${resolvedParent.name}」`,
    }

    const effective = resolveEffectiveStylePack(draftChild, allMap, MAX_INHERITANCE_DEPTH)
    writeRawPackToDir(dir, {
      ...draftChild,
      fusion: effective.fusion,
      techSpecs: effective.techSpecs,
      bible: effective.bible,
      capabilities: effective.capabilities,
      benchmarks: {},
    })
    return loadStylePack(safeId) || effective
  }

  /**
   * Create a completely independent clone of `sourceId` (flattened, zero parent linkage).
   * Allows changing structural chassis (`artRoute` / `perspective`) freely on the new pack.
   */
  const cloneStylePack = (
    sourceId: string,
    params: { name?: string } = {}
  ): StylePack => {
    ensureRoot()
    const allMap = readAllRawPacksMap()
    const safeSourceId = sanitizeStylePackId(sourceId)
    const rawSource = allMap.get(safeSourceId)
    if (!rawSource) throw new Error(`源风格包 "${sourceId}" 不存在。`)

    const resolved = resolveEffectiveStylePack(rawSource, allMap, MAX_INHERITANCE_DEPTH)
    const cloneName = params.name?.trim() || `${resolved.name} · 副本`
    const { safeId, dir } = allocateUniquePackId(cloneName)
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()

    // Copy any effective benchmark images (including inherited ones) into the clone's own folder
    const copiedBenchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}
    for (const [slot, sample] of Object.entries(resolved.benchmarks || {}) as [
      StyleBenchmarkSlot,
      StyleBenchmarkSample | undefined,
    ][]) {
      if (!sample?.file) continue
      const ownerId = findBenchmarkOwnerId(safeSourceId, slot, allMap)
      if (!ownerId) continue
      const srcAbs = resolveStyleAssetPath(ownerId, sample.file)
      if (!srcAbs || !fs.existsSync(srcAbs)) continue
      const dstRel = `benchmarks/${slot}.png`
      const dstAbs = path.join(dir, dstRel)
      fs.mkdirSync(path.dirname(dstAbs), { recursive: true })
      fs.copyFileSync(srcAbs, dstAbs)
      copiedBenchmarks[slot] = {
        slot,
        labelZh: sample.labelZh,
        prompt: sample.prompt,
        file: dstRel,
        updatedAt: now,
      }
    }

    const cloned: StylePack = {
      version: 1,
      id: safeId,
      name: cloneName,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      fusion: { ...resolved.fusion },
      techSpecs: {
        ...resolved.techSpecs,
        worldMetrics: resolveWorldMetrics(resolved, resolved.fusion.artRoute === 'pixel'),
      },
      bible: {
        ...resolved.bible,
        excludedContentTags: [...(resolved.bible.excludedContentTags || [])],
      },
      capabilities: normalizeStyleCapabilities(
        resolved.fusion.artRoute,
        resolved.capabilities,
        resolved.techSpecs.defaultSpriteSize
      ),
      benchmarks: copiedBenchmarks,
      lastAudit: resolved.lastAudit ?? null,
      sourceSummary: `独立复制自「${resolved.name}」`,
    }

    writeRawPackToDir(dir, cloned)
    return loadStylePack(safeId) || cloned
  }

  /**
   * Flatten a derived child StylePack into a standalone independent StylePack,
   * copying any inherited benchmark assets so parent changes no longer affect it.
   */
  const detachStylePack = (
    id: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack => {
    ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId, dir } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    if (!raw.parentStylePackId) {
      return resolvePackWithMeta(raw, allMap, referencedGamesLookup)
    }

    const resolved = resolveEffectiveStylePack(raw, allMap, MAX_INHERITANCE_DEPTH)
    const nextBenchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {
      ...(raw.benchmarks || {}),
    }

    for (const slot of resolved.inheritedBenchmarkSlots || []) {
      const sample = resolved.benchmarks[slot]
      if (!sample?.file) continue
      const ownerId = findBenchmarkOwnerId(safeId, slot, allMap)
      if (!ownerId || ownerId === safeId) continue
      const srcAbs = resolveStyleAssetPath(ownerId, sample.file)
      if (!srcAbs || !fs.existsSync(srcAbs)) continue
      const dstRel = `benchmarks/${slot}.png`
      const dstAbs = path.join(dir, dstRel)
      fs.mkdirSync(path.dirname(dstAbs), { recursive: true })
      fs.copyFileSync(srcAbs, dstAbs)
      nextBenchmarks[slot] = {
        slot,
        labelZh: sample.labelZh,
        prompt: sample.prompt,
        file: dstRel,
        updatedAt: new Date().toISOString(),
      }
    }

    const detached: StylePack = {
      ...raw,
      parentStylePackId: null,
      overrides: undefined,
      fusion: { ...resolved.fusion },
      techSpecs: { ...resolved.techSpecs },
      bible: {
        ...resolved.bible,
        excludedContentTags: [...(resolved.bible.excludedContentTags || [])],
      },
      capabilities: normalizeStyleCapabilities(
        resolved.fusion.artRoute,
        resolved.capabilities,
        resolved.techSpecs.defaultSpriteSize
      ),
      benchmarks: nextBenchmarks,
      sourceSummary: raw.parentStylePackName
        ? `原继承自「${raw.parentStylePackName}」· 已独立`
        : raw.sourceSummary,
    }
    writeRawPackToDir(dir, detached)
    return loadStylePack(safeId, referencedGamesLookup) || detached
  }

  const updateStylePack = (
    id: string,
    patch: StylePackPatch,
    guard?: StylePackGuardContext,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack => {
    ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId, dir } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const resolvedBefore = resolveEffectiveStylePack(raw, allMap, MAX_INHERITANCE_DEPTH)
    const directChildren = findDirectChildrenInMap(safeId, allMap)
    const referencedGames =
      guard?.referencedGames ?? (referencedGamesLookup ? referencedGamesLookup(safeId) : [])
    const isDerived = Boolean(raw.parentStylePackId)
    const isChassisLocked = isDerived || directChildren.length > 0 || referencedGames.length > 0

    if (isChassisLocked) {
      if (patch.fusion?.artRoute && patch.fusion.artRoute !== resolvedBefore.fusion.artRoute) {
        throw new Error(
          isDerived
            ? '派生子风格必须与父风格保持相同「高清 2D / 像素」路线；如需切换路线请先点「脱离继承」或「独立复制」。'
            : `风格包「${raw.name}」正被游戏项目或子风格引用，不能切换「高清 2D / 像素」路线；请点击「独立复制」新建风格。`
        )
      }
      if (
        patch.techSpecs?.perspective &&
        patch.techSpecs.perspective !== resolvedBefore.techSpecs.perspective
      ) {
        throw new Error(
          isDerived
            ? '派生子风格必须与父风格保持相同镜头视角；如需切换视角请先点「脱离继承」或「独立复制」。'
            : `风格包「${raw.name}」正被游戏项目或子风格引用，不能修改镜头视角；请点击「独立复制」新建风格。`
        )
      }
    }

    if (patch.name !== undefined) raw.name = patch.name.trim() || raw.name
    if (patch.status !== undefined) raw.status = patch.status === 'locked' ? 'locked' : 'draft'
    if (patch.lastAudit !== undefined) raw.lastAudit = patch.lastAudit
    if (patch.sourceSummary !== undefined) raw.sourceSummary = patch.sourceSummary

    if (isDerived) {
      let nextOverrides: StylePackOverrides = cleanStylePackOverrides(raw.overrides) || {}
      if (patch.overrides !== undefined) {
        nextOverrides = cleanStylePackOverrides(patch.overrides) || {}
      } else {
        // Support partial updates (e.g., AI bible refinement) by recording diff against parent
        const parentRaw = raw.parentStylePackId ? allMap.get(raw.parentStylePackId) : null
        const resolvedParent = parentRaw
          ? resolveEffectiveStylePack(parentRaw, allMap, MAX_INHERITANCE_DEPTH)
          : null

        if (patch.bible && resolvedParent) {
          const bibleOv: Partial<StyleBible> = { ...(nextOverrides.bible || {}) }
          for (const key of Object.keys(patch.bible) as (keyof StyleBible)[]) {
            const val = patch.bible[key]
            if (val === undefined) continue
            if (key === 'excludedContentTags' && Array.isArray(val)) {
              const cleaned = val.map((t) => String(t).trim()).filter(Boolean)
              if (JSON.stringify(cleaned) !== JSON.stringify(resolvedParent.bible.excludedContentTags)) {
                bibleOv.excludedContentTags = cleaned
              } else {
                delete bibleOv.excludedContentTags
              }
            } else if (val !== resolvedParent.bible[key]) {
              ;(bibleOv as Record<string, unknown>)[key] = val
            } else {
              delete bibleOv[key]
            }
          }
          nextOverrides = cleanStylePackOverrides({ ...nextOverrides, bible: bibleOv }) || {}
        }
        if (patch.capabilities) {
          nextOverrides =
            cleanStylePackOverrides({
              ...nextOverrides,
              capabilities: { ...(nextOverrides.capabilities || {}), ...patch.capabilities },
            }) || {}
        }
      }

      raw.overrides = nextOverrides
      const effective = resolveEffectiveStylePack(raw, allMap, MAX_INHERITANCE_DEPTH)
      raw.fusion = effective.fusion
      raw.techSpecs = effective.techSpecs
      raw.bible = effective.bible
      raw.capabilities = effective.capabilities
      writeRawPackToDir(dir, raw)
      return loadStylePack(safeId, referencedGamesLookup) || effective
    }

    // Root StylePack update
    if (patch.fusion !== undefined) {
      raw.fusion = { ...raw.fusion, ...patch.fusion }
    }
    const isPixel = raw.fusion.artRoute === 'pixel'
    if (patch.techSpecs !== undefined) {
      raw.techSpecs = {
        ...raw.techSpecs,
        ...patch.techSpecs,
        sourceRenderMode: isPixel ? 'native_pixel' : 'hd_2d_art',
      }
    } else {
      raw.techSpecs = {
        ...raw.techSpecs,
        sourceRenderMode: isPixel ? 'native_pixel' : 'hd_2d_art',
      }
    }
    raw.techSpecs.worldMetrics = resolveWorldMetrics(
      { fusion: raw.fusion, techSpecs: raw.techSpecs },
      isPixel
    )
    raw.techSpecs.tileUnitPx = raw.techSpecs.worldMetrics.tileUnitPx

    const mergedCaps = patch.capabilities
      ? { ...(raw.capabilities || {}), ...patch.capabilities }
      : raw.capabilities
    raw.capabilities = normalizeStyleCapabilities(
      raw.fusion.artRoute,
      mergedCaps,
      raw.techSpecs.defaultSpriteSize
    )
    if (!raw.capabilities.allowedSpriteSizes.includes(raw.techSpecs.defaultSpriteSize)) {
      raw.techSpecs.defaultSpriteSize = raw.capabilities.allowedSpriteSizes[0]
    }

    if (patch.bible !== undefined) {
      raw.bible = {
        ...raw.bible,
        ...patch.bible,
        excludedContentTags: Array.isArray(patch.bible.excludedContentTags)
          ? patch.bible.excludedContentTags.map((t) => String(t).trim()).filter(Boolean)
          : raw.bible.excludedContentTags,
      }
    }

    writeRawPackToDir(dir, raw)
    return loadStylePack(safeId, referencedGamesLookup) || raw
  }

  const deleteStylePack = (id: string, guard?: StylePackGuardContext): boolean => {
    ensureRoot()
    const { safeId, dir } = getPackDir(id)
    if (!fs.existsSync(dir)) return false

    const referencedGames = guard?.referencedGames || []
    if (referencedGames.length > 0) {
      const names = referencedGames.map((g) => `「${g.name}」`).join('、')
      throw new Error(`无法删除风格包：正被游戏项目 ${names} 引用，请先删除对应项目。`)
    }
    const children = findChildStylePacks(safeId)
    if (children.length > 0) {
      const names = children.map((c) => `「${c.name}」`).join('、')
      throw new Error(
        `无法删除风格包：正被子风格 ${names} 继承，请先将子风格「脱离继承」或删除子风格。`
      )
    }

    fs.rmSync(dir, { recursive: true, force: true })
    return true
  }

  const saveStyleBenchmarkImage = (
    id: string,
    slot: StyleBenchmarkSlot,
    imageDataUrl: string,
    meta: { labelZh: string; prompt: string },
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack => {
    ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const relFile = `benchmarks/${slot}.png`
    const absPath = path.join(dir, relFile)
    recordAssetFileSnapshot(dir, relFile, '重刷风格试样前自动留档')
    atomicWriteFile(absPath, decodeDataUrlOrBase64(imageDataUrl))
    raw.benchmarks[slot] = {
      slot,
      labelZh: meta.labelZh,
      prompt: meta.prompt,
      file: relFile,
      updatedAt: new Date().toISOString(),
    }
    writeRawPackToDir(dir, raw)
    return loadStylePack(safeId, referencedGamesLookup) || raw
  }

  const findBenchmarkOwnerId = (
    id: string,
    slot: StyleBenchmarkSlot,
    allMap?: ReadonlyMap<string, StylePack>
  ): string | null => {
    const map = allMap || readAllRawPacksMap()
    const visited = new Set<string>()
    let curId: string | null = sanitizeStylePackId(id)
    while (curId && !visited.has(curId) && visited.size <= MAX_INHERITANCE_DEPTH) {
      visited.add(curId)
      const p = map.get(curId)
      if (!p) return null
      if (p.benchmarks?.[slot]?.file) return p.id
      curId = p.parentStylePackId || null
    }
    return null
  }

  const readStyleAnchorDataUrl = (
    id: string,
    slot: StyleBenchmarkSlot = 'neutral_char'
  ): string | null => {
    ensureRoot()
    try {
      const allMap = readAllRawPacksMap()
      const ownerId = findBenchmarkOwnerId(id, slot, allMap)
      if (!ownerId) return null
      const owner = allMap.get(ownerId)
      const rel = owner?.benchmarks?.[slot]?.file
      if (!rel) return null
      const abs = resolveStyleAssetPath(ownerId, rel)
      if (!abs || !fs.existsSync(abs)) return null
      const buf = fs.readFileSync(abs)
      return `data:image/png;base64,${buf.toString('base64')}`
    } catch {
      return null
    }
  }

  const resolveStyleAssetPath = (id: string, relPath: string): string | null => {
    try {
      const { dir } = getPackDir(id)
      const normalized = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '')
      const abs = path.resolve(dir, normalized)
      if (!abs.startsWith(`${dir}${path.sep}`)) return null
      return abs
    } catch {
      return null
    }
  }

  return {
    ensureStarterStylePacks,
    listStylePacks,
    loadStylePack,
    findChildStylePacks,
    createStylePack,
    deriveStylePack,
    cloneStylePack,
    detachStylePack,
    updateStylePack,
    deleteStylePack,
    saveStyleBenchmarkImage,
    readStyleAnchorDataUrl,
    resolveStyleAssetPath,
  }
}

export type StylePackStore = ReturnType<typeof createStylePackStore>

export const defaultStyleStore = createStylePackStore(DEFAULT_STYLES_DIR, { seedStarters: true })

export const ensureStarterStylePacks = defaultStyleStore.ensureStarterStylePacks
export const listStylePacks = defaultStyleStore.listStylePacks
export const loadStylePack = defaultStyleStore.loadStylePack
export const findChildStylePacks = defaultStyleStore.findChildStylePacks
export const createStylePack = defaultStyleStore.createStylePack
export const deriveStylePack = defaultStyleStore.deriveStylePack
export const cloneStylePack = defaultStyleStore.cloneStylePack
export const detachStylePack = defaultStyleStore.detachStylePack
export const updateStylePack = defaultStyleStore.updateStylePack
export const deleteStylePack = defaultStyleStore.deleteStylePack
export const saveStyleBenchmarkImage = defaultStyleStore.saveStyleBenchmarkImage
export const readStyleAnchorDataUrl = defaultStyleStore.readStyleAnchorDataUrl
export const resolveStyleAssetPath = defaultStyleStore.resolveStyleAssetPath
