/**
 * Folder-based local Game Style Pack store (`styles/<id>/`) backed by the unified `versionStore`.
 *
 * Disk layout inside `styles/<id>/`:
 * - `style.json`                   (compatible StylePack JSON: Style Bible, Capabilities, inheritance diffs)
 * - `versions.json`                (active pointers & version metadata for benchmarks & references)
 * - `v/<versionId>/image.<ext>`    (immutable benchmark PNGs `benchmark:<slot>` & references `reference:<refId>`)
 *
 * Existing `styles/<id>/style.json` files remain 100% readable so bound Game Projects continue
 * working without data loss; newly generated benchmarks & uploaded references are stored in `versionStore`
 * and served via immutable URLs `/api/assets/style/<id>/v/<versionId>/<relPath>?scope=styles`.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { buildImmutableAssetUrl } from '../../shared/character.js'
import type { StyleProgress } from '../../shared/pipelines.js'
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
  type AssetChromaSource,
  type AssetLineageEntry,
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
  type VersionEntry,
  type VersionMeta,
} from '../../shared/types.js'
import type {
  AssetListSummary,
  AssetRegistryEntry,
  AssetScopeContext,
} from '../assets/registry.js'
import {
  assertInsideDir,
  atomicWriteJson,
  decodeDataUrl,
  sanitizeId,
} from './fsUtils.js'
import { createVersionStore, type VersionStore } from './versionStore.js'

const DEFAULT_STYLES_DIR = path.join(process.cwd(), 'styles')
const MAX_INHERITANCE_DEPTH = 6

export const STYLE_BENCHMARK_SLOTS: readonly StyleBenchmarkSlot[] = [
  'neutral_char',
  'contrast_char',
  'scene_tile',
  'prop_item',
  'ui_frame',
] as const

export const STYLE_BENCHMARK_LABELS_ZH: Record<StyleBenchmarkSlot, string> = {
  neutral_char: '中立标杆角色',
  contrast_char: '反差防抄检验',
  scene_tile: '无缝场景地砖',
  prop_item: '道具与拾取物',
  ui_frame: 'UI 弹窗边框',
}

export type StyleBenchmarkVersionSlot = `benchmark:${StyleBenchmarkSlot}`
export type StyleReferenceVersionSlot = `reference:${string}`
export type StyleVersionSlot = StyleBenchmarkVersionSlot | StyleReferenceVersionSlot

export function isStyleBenchmarkSlot(value: string): value is StyleBenchmarkSlot {
  return (STYLE_BENCHMARK_SLOTS as readonly string[]).includes(value)
}

export function styleBenchmarkSlot(slot: StyleBenchmarkSlot): StyleBenchmarkVersionSlot {
  return `benchmark:${slot}`
}

export function styleReferenceSlot(refId: string): StyleReferenceVersionSlot {
  return `reference:${refId}`
}

export type ParsedStyleVersionSlot =
  | { kind: 'benchmark'; benchmarkSlot: StyleBenchmarkSlot }
  | { kind: 'reference'; refId: string }

export function parseStyleVersionSlot(slot: string): ParsedStyleVersionSlot | null {
  if (slot.startsWith('benchmark:')) {
    const raw = slot.slice('benchmark:'.length)
    return isStyleBenchmarkSlot(raw) ? { kind: 'benchmark', benchmarkSlot: raw } : null
  }
  if (slot.startsWith('reference:')) {
    const refId = slot.slice('reference:'.length).trim()
    return refId ? { kind: 'reference', refId } : null
  }
  return null
}

/**
 * Summarize Style Lab pipeline progress aligned with `shared/pipelines.ts` (`STYLE_STEPS`).
 */
export function summarizeStyleProgress(
  pack: Pick<StylePack, 'name' | 'status' | 'fusion' | 'bible' | 'benchmarks'>
): StyleProgress {
  const hasConfig = Boolean(
    pack.name?.trim() &&
      pack.fusion?.artRoute &&
      pack.fusion?.primaryMedium &&
      pack.bible?.renderingCraft?.trim()
  )
  const hasBenchmark = Object.values(pack.benchmarks || {}).some((sample) =>
    Boolean(sample && sample.imageUrl)
  )
  const isLocked = pack.status === 'locked'
  return {
    hasConfig,
    hasBenchmark,
    isLocked,
  }
}

export interface StyleReferenceView {
  refId: string
  slot: StyleReferenceVersionSlot
  versionId: string
  label: string
  imageUrl: string
  mimeType: string
  chromaSource: AssetChromaSource
  createdAt: string
}

export interface StyleBenchmarkAssetView extends StyleBenchmarkSample {
  /** Active version ID inside `versionStore` (self or inherited ancestor) */
  versionId?: string
  /** Style pack ID that owns this benchmark file (self or ancestor) */
  ownerStylePackId?: string
  /** Whether inherited from a parent/ancestor StylePack */
  inherited?: boolean
  /** Detected backdrop chroma key of this version's raw PNG */
  chromaSource?: AssetChromaSource
}

/**
 * Version DTO structurally compatible with `VersionPanelEntry` (`src/components/VersionPanel.tsx`).
 */
export interface StyleVersionInfo {
  id: string
  slot: string
  benchmarkSlot?: StyleBenchmarkSlot
  number: number
  label: string
  createdAt: string
  starred: boolean
  isActive: boolean
  jobId?: string
  imageUrl: string
  previewUrl: string
  chromaSource: AssetChromaSource
  prompt?: string
  meta: VersionMeta
}

export interface StylePackSummaryWithProgress extends StylePackSummary {
  progress: StyleProgress
  referenceCount: number
  isChassisLocked: boolean
}

export interface StylePackView extends StylePack {
  benchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkAssetView>>
  /** Active reference images attached to this style pack (`reference:<refId>` slots) */
  references: StyleReferenceView[]
  /** Own benchmark version history across all `benchmark:<slot>` slots (newest first) */
  versions: StyleVersionInfo[]
  /** Active versionId per own `benchmark:<slot>` */
  activeVersions: Record<string, string>
  /** Pipeline progress for `STYLE_STEPS` (`configure` -> `benchmark` -> `lock`) */
  progress: StyleProgress
  /** Whether structural chassis (`artRoute`/`perspective`) is locked by derivation, children, or games */
  isChassisLocked: boolean
  /** Resolved normalized capabilities */
  capabilities: StyleCapabilities
}

export interface SaveStyleBenchmarkVersionParams {
  slot: StyleBenchmarkSlot
  pngBuffer: Buffer
  labelZh: string
  prompt: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
}

export interface AddStyleReferenceParams {
  buffer: Buffer
  mimeType?: string
  extension?: string
  label?: string
  refId?: string
}

export function sanitizeStylePackId(raw: string): string {
  return sanitizeId(raw, 'style', 48)
}

function hasUnsafeRawId(raw: string): boolean {
  const trimmed = String(raw || '').trim()
  return (
    !trimmed ||
    trimmed.startsWith('.') ||
    trimmed.startsWith('_') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  )
}

function inferImageExtension(mimeType?: string, explicitExt?: string): string {
  const cleanExt = explicitExt ? explicitExt.trim().toLowerCase() : ''
  if (cleanExt === '.png' || cleanExt === '.jpg' || cleanExt === '.jpeg' || cleanExt === '.webp' || cleanExt === '.gif') {
    return cleanExt === '.jpeg' ? '.jpg' : cleanExt
  }
  const mime = (mimeType || '').toLowerCase()
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg'
  if (mime.includes('webp')) return '.webp'
  if (mime.includes('gif')) return '.gif'
  return '.png'
}

function inferImageMimeFromRelPath(relPath: string): string {
  const lower = relPath.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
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
  /** Optional custom per-slot retention limits passed to versionStore */
  versionLimits?: Record<string, number>
}

export function createStylePackStore(
  rootDir = DEFAULT_STYLES_DIR,
  options: StylePackStoreOptions = {}
) {
  const resolvedRootDir = path.resolve(rootDir)

  const ensureRoot = () => {
    fs.mkdirSync(resolvedRootDir, { recursive: true })
  }

  const getPackDir = (id: string) => {
    const safeId = sanitizeStylePackId(id)
    const dir = assertInsideDir(resolvedRootDir, path.join(resolvedRootDir, safeId), {
      errorMessage: '非法风格包路径',
    })
    return { safeId, dir }
  }

  const manifestPathFor = (dir: string) => path.join(dir, 'style.json')

  const getVersionStoreForDir = (dir: string): VersionStore<VersionMeta> =>
    createVersionStore<VersionMeta>(dir, {
      limits: {
        benchmark: 6,
        reference: 12,
        ...(options.versionLimits || {}),
      },
    })

  const getVersionStore = (id: string): VersionStore<VersionMeta> | null => {
    if (hasUnsafeRawId(id)) return null
    try {
      const { dir } = getPackDir(id)
      if (!fs.existsSync(manifestPathFor(dir))) return null
      return getVersionStoreForDir(dir)
    } catch {
      return null
    }
  }

  const hydrateOwnBenchmarks = (pack: StylePack, dir: string): StylePack => {
    const vStore = getVersionStoreForDir(dir)
    const hydrated: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}

    for (const slot of STYLE_BENCHMARK_SLOTS) {
      const active = vStore.active(styleBenchmarkSlot(slot))
      const rawSample = pack.benchmarks?.[slot]

      if (active) {
        const rel = active.files.image || Object.values(active.files)[0] || 'image.png'
        const extra = (active.meta.extra || {}) as Record<string, unknown>
        hydrated[slot] = {
          slot,
          labelZh: String(
            extra.labelZh || rawSample?.labelZh || active.label || STYLE_BENCHMARK_LABELS_ZH[slot]
          ),
          prompt: String(extra.prompt ?? rawSample?.prompt ?? ''),
          file: `v/${active.id}/${rel}`,
          imageUrl: buildImmutableAssetUrl(null, 'style', pack.id, active.id, rel),
          updatedAt: active.createdAt,
        }
        continue
      }

      // Preserve readable legacy disk file pointer without emitting a broken `/api/style-packs/` URL
      if (rawSample?.file) {
        const legacyAbs = resolveStyleAssetPath(pack.id, rawSample.file)
        if (legacyAbs && fs.existsSync(legacyAbs)) {
          hydrated[slot] = {
            slot,
            labelZh: rawSample.labelZh || STYLE_BENCHMARK_LABELS_ZH[slot],
            prompt: rawSample.prompt || '',
            file: rawSample.file,
            updatedAt: rawSample.updatedAt || pack.updatedAt,
          }
        }
      }
    }

    return { ...pack, benchmarks: hydrated }
  }

  const listReferencesForDir = (packId: string, dir: string): StyleReferenceView[] => {
    const vStore = getVersionStoreForDir(dir)
    const activeMap = vStore.getActiveMap()
    const out: StyleReferenceView[] = []

    for (const entry of vStore.list()) {
      const parsed = parseStyleVersionSlot(entry.slot)
      if (!parsed || parsed.kind !== 'reference') continue
      if (activeMap[entry.slot] !== entry.id) continue

      const rel = entry.files.image || Object.values(entry.files)[0]
      if (!rel) continue
      const extra = (entry.meta.extra || {}) as Record<string, unknown>
      out.push({
        refId: parsed.refId,
        slot: entry.slot as StyleReferenceVersionSlot,
        versionId: entry.id,
        label: String(extra.label || entry.label || parsed.refId),
        imageUrl: buildImmutableAssetUrl(null, 'style', packId, entry.id, rel),
        mimeType: String(extra.mimeType || inferImageMimeFromRelPath(rel)),
        chromaSource: entry.meta.chromaSource ?? 'transparent',
        createdAt: entry.createdAt,
      })
    }

    out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return out
  }

  const listBenchmarkVersionsForDir = (
    packId: string,
    dir: string
  ): { versions: StyleVersionInfo[]; activeVersions: Record<string, string> } => {
    const vStore = getVersionStoreForDir(dir)
    const activeMap = vStore.getActiveMap()
    const activeVersions: Record<string, string> = {}
    const versions: StyleVersionInfo[] = []

    for (const [slot, verId] of Object.entries(activeMap)) {
      if (slot.startsWith('benchmark:') && verId) {
        activeVersions[slot] = verId
      }
    }

    for (const entry of vStore.list()) {
      const parsed = parseStyleVersionSlot(entry.slot)
      if (!parsed || parsed.kind !== 'benchmark') continue

      const rel = entry.files.image || Object.values(entry.files)[0] || 'image.png'
      const url = buildImmutableAssetUrl(null, 'style', packId, entry.id, rel)
      const extra = (entry.meta.extra || {}) as Record<string, unknown>

      versions.push({
        id: entry.id,
        slot: entry.slot,
        benchmarkSlot: parsed.benchmarkSlot,
        number: entry.number,
        label: entry.label,
        createdAt: entry.createdAt,
        starred: entry.starred,
        isActive: activeVersions[entry.slot] === entry.id,
        ...(entry.jobId ? { jobId: entry.jobId } : {}),
        imageUrl: url,
        previewUrl: url,
        chromaSource: entry.meta.chromaSource ?? 'transparent',
        ...(typeof extra.prompt === 'string' ? { prompt: extra.prompt } : {}),
        meta: entry.meta,
      })
    }

    return { versions, activeVersions }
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
      return hydrateOwnBenchmarks(pack, dir)
    } catch (err) {
      console.error(`[stylePackStore] Failed to parse style pack at ${mPath}:`, err)
      return null
    }
  }

  const readAllRawPacksMap = (): Map<string, StylePack> => {
    ensureRoot()
    const map = new Map<string, StylePack>()
    const entries = fs.readdirSync(resolvedRootDir, { withFileTypes: true })
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue
      const pack = readRawPackFromDir(path.join(resolvedRootDir, ent.name))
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
    atomicWriteJson(manifestPathFor(dir), toWrite)
    return hydrateOwnBenchmarks(toWrite, dir)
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

  const toSummary = (pack: StylePack): StylePackSummaryWithProgress => {
    const neutral = pack.benchmarks.neutral_char
    const fallbackSample =
      neutral ||
      pack.benchmarks.contrast_char ||
      pack.benchmarks.scene_tile ||
      pack.benchmarks.prop_item ||
      pack.benchmarks.ui_frame
    const benchmarkCount = Object.values(pack.benchmarks || {}).filter((s) =>
      Boolean(s && (s.imageUrl || s.file))
    ).length
    const capabilities = normalizeStyleCapabilities(
      pack.fusion.artRoute,
      pack.capabilities,
      pack.techSpecs.defaultSpriteSize
    )
    const { dir } = getPackDir(pack.id)
    const referenceCount = fs.existsSync(dir) ? listReferencesForDir(pack.id, dir).length : 0
    const isChassisLocked =
      Boolean(pack.parentStylePackId) ||
      (pack.childStylePacks?.length ?? 0) > 0 ||
      (pack.referencedGames?.length ?? 0) > 0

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
      progress: summarizeStyleProgress(pack),
      referenceCount,
      isChassisLocked,
    }
  }

  const buildViewFromMap = (
    raw: StylePack,
    allMap: ReadonlyMap<string, StylePack>,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    const resolved = resolvePackWithMeta(raw, allMap, referencedGamesLookup)
    const { dir } = getPackDir(raw.id)
    const inheritedSet = new Set<StyleBenchmarkSlot>(resolved.inheritedBenchmarkSlots || [])
    const benchmarkViews: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkAssetView>> = {}

    for (const slot of STYLE_BENCHMARK_SLOTS) {
      const sample = resolved.benchmarks[slot]
      if (!sample) continue
      const ownerId = findBenchmarkOwnerId(raw.id, slot, allMap)
      const ownerActive = ownerId
        ? getVersionStore(ownerId)?.active(styleBenchmarkSlot(slot)) ?? null
        : null
      benchmarkViews[slot] = {
        ...sample,
        ...(ownerActive ? { versionId: ownerActive.id } : {}),
        ...(ownerId ? { ownerStylePackId: ownerId } : {}),
        inherited: inheritedSet.has(slot),
        ...(ownerActive?.meta.chromaSource
          ? { chromaSource: ownerActive.meta.chromaSource }
          : {}),
      }
    }

    const references = listReferencesForDir(raw.id, dir)
    const { versions, activeVersions } = listBenchmarkVersionsForDir(raw.id, dir)
    const capabilities = normalizeStyleCapabilities(
      resolved.fusion.artRoute,
      resolved.capabilities,
      resolved.techSpecs.defaultSpriteSize
    )
    const isChassisLocked =
      Boolean(raw.parentStylePackId) ||
      (resolved.childStylePacks?.length ?? 0) > 0 ||
      (resolved.referencedGames?.length ?? 0) > 0

    return {
      ...resolved,
      capabilities,
      benchmarks: benchmarkViews,
      references,
      versions,
      activeVersions,
      progress: summarizeStyleProgress(resolved),
      isChassisLocked,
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
  ): StylePackSummaryWithProgress[] => {
    if (options.seedStarters) ensureStarterStylePacks()
    const allMap = readAllRawPacksMap()
    const out: StylePackSummaryWithProgress[] = []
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

  const getView = (
    id: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView | null => {
    if (options.seedStarters) ensureStarterStylePacks()
    const allMap = readAllRawPacksMap()
    const safeId = sanitizeStylePackId(id)
    const raw = allMap.get(safeId)
    if (!raw) return null
    return buildViewFromMap(raw, allMap, referencedGamesLookup)
  }

  const findChildStylePacks = (id: string): StylePackRefInfo[] => {
    const allMap = readAllRawPacksMap()
    return findDirectChildrenInMap(sanitizeStylePackId(id), allMap)
  }

  const allocateUniquePackId = (rawNameOrId: string): { safeId: string; dir: string } => {
    const baseId = sanitizeStylePackId(rawNameOrId || 'style')
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(resolvedRootDir, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    return getPackDir(candidate)
  }

  const readBenchmarkFileBufferForOwner = (
    ownerId: string,
    slot: StyleBenchmarkSlot,
    fallbackRelFile?: string
  ): { buffer: Buffer; chromaSource?: AssetChromaSource } | null => {
    const vStore = getVersionStore(ownerId)
    const active = vStore?.active(styleBenchmarkSlot(slot))
    if (active && vStore) {
      const rel = active.files.image || Object.values(active.files)[0]
      if (rel) {
        const resolved = vStore.resolveFile(active.id, rel)
        if (resolved) {
          return {
            buffer: fs.readFileSync(resolved.absPath),
            chromaSource: active.meta.chromaSource,
          }
        }
      }
    }
    if (fallbackRelFile) {
      const abs = resolveStyleAssetPath(ownerId, fallbackRelFile)
      if (abs && fs.existsSync(abs)) {
        return { buffer: fs.readFileSync(abs) }
      }
    }
    return null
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
   * Starts with sparse `overrides` so all parent fields & neutral benchmark anchor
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
   * Copies effective benchmark images & references into the clone's own `versionStore`
   * so structural chassis (`artRoute` / `perspective`) can be changed freely.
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
    const cloneVStore = getVersionStoreForDir(dir)

    const copiedBenchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}
    for (const [slot, sample] of Object.entries(resolved.benchmarks || {}) as [
      StyleBenchmarkSlot,
      StyleBenchmarkSample | undefined,
    ][]) {
      if (!sample) continue
      const ownerId = findBenchmarkOwnerId(safeSourceId, slot, allMap)
      if (!ownerId) continue
      const srcData = readBenchmarkFileBufferForOwner(ownerId, slot, sample.file)
      if (!srcData) continue
      const entry = cloneVStore.add({
        slot: styleBenchmarkSlot(slot),
        label: sample.labelZh || STYLE_BENCHMARK_LABELS_ZH[slot],
        files: { image: { filename: 'image.png', data: srcData.buffer } },
        meta: {
          ...(srcData.chromaSource ? { chromaSource: srcData.chromaSource } : {}),
          extra: {
            benchmarkSlot: slot,
            labelZh: sample.labelZh || STYLE_BENCHMARK_LABELS_ZH[slot],
            prompt: sample.prompt || '',
          },
        },
        fallbackChroma: 'transparent',
      })
      copiedBenchmarks[slot] = {
        slot,
        labelZh: sample.labelZh,
        prompt: sample.prompt,
        file: `v/${entry.id}/${entry.files.image}`,
        updatedAt: entry.createdAt,
      }
    }

    // Copy own active reference images into the clone's versionStore
    const { dir: sourceDir } = getPackDir(safeSourceId)
    const sourceVStore = getVersionStoreForDir(sourceDir)
    for (const ref of listReferencesForDir(safeSourceId, sourceDir)) {
      const srcEntry = sourceVStore.get(ref.versionId)
      const rel = srcEntry?.files.image || (srcEntry ? Object.values(srcEntry.files)[0] : undefined)
      const resolvedFile = rel ? sourceVStore.resolveFile(ref.versionId, rel) : null
      if (!resolvedFile) continue
      const ext = inferImageExtension(ref.mimeType, path.extname(rel!))
      cloneVStore.add({
        slot: styleReferenceSlot(ref.refId),
        label: ref.label,
        files: { image: { filename: `image${ext}`, data: fs.readFileSync(resolvedFile.absPath) } },
        meta: {
          chromaSource: ref.chromaSource,
          extra: {
            refId: ref.refId,
            label: ref.label,
            mimeType: ref.mimeType,
          },
        },
        fallbackChroma: 'transparent',
      })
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
   * materializing any inherited benchmark assets into its own `versionStore`.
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
    const ownVStore = getVersionStoreForDir(dir)
    const nextBenchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {
      ...(raw.benchmarks || {}),
    }

    for (const slot of resolved.inheritedBenchmarkSlots || []) {
      const sample = resolved.benchmarks[slot]
      if (!sample) continue
      const ownerId = findBenchmarkOwnerId(safeId, slot, allMap)
      if (!ownerId || ownerId === safeId) continue
      const srcData = readBenchmarkFileBufferForOwner(ownerId, slot, sample.file)
      if (!srcData) continue
      const entry = ownVStore.add({
        slot: styleBenchmarkSlot(slot),
        label: sample.labelZh || STYLE_BENCHMARK_LABELS_ZH[slot],
        files: { image: { filename: 'image.png', data: srcData.buffer } },
        meta: {
          ...(srcData.chromaSource ? { chromaSource: srcData.chromaSource } : {}),
          extra: {
            benchmarkSlot: slot,
            labelZh: sample.labelZh || STYLE_BENCHMARK_LABELS_ZH[slot],
            prompt: sample.prompt || '',
          },
        },
        fallbackChroma: 'transparent',
      })
      nextBenchmarks[slot] = {
        slot,
        labelZh: sample.labelZh,
        prompt: sample.prompt,
        file: `v/${entry.id}/${entry.files.image}`,
        updatedAt: entry.createdAt,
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
      sourceSummary: resolved.parentStylePackName
        ? `原继承自「${resolved.parentStylePackName}」· 已独立`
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
        const parentRaw = raw.parentStylePackId ? allMap.get(raw.parentStylePackId) : null
        const resolvedParent = parentRaw
          ? resolveEffectiveStylePack(parentRaw, allMap, MAX_INHERITANCE_DEPTH)
          : null

        if (patch.fusion && resolvedParent) {
          const fusionOv: Record<string, unknown> = { ...(nextOverrides.fusion || {}) }
          for (const key of Object.keys(patch.fusion) as (keyof StyleFusionSpec)[]) {
            if (key === 'artRoute') continue
            const val = patch.fusion[key]
            if (val === undefined) continue
            if (val !== resolvedParent.fusion[key]) {
              fusionOv[key] = val
            } else {
              delete fusionOv[key]
            }
          }
          nextOverrides =
            cleanStylePackOverrides({
              ...nextOverrides,
              fusion: fusionOv as StylePackOverrides['fusion'],
            }) || {}
        }

        if (patch.techSpecs && resolvedParent) {
          const techOv: Record<string, unknown> = { ...(nextOverrides.techSpecs || {}) }
          for (const key of Object.keys(patch.techSpecs) as (keyof StyleTechSpecs)[]) {
            if (key === 'perspective' || key === 'sourceRenderMode') continue
            const val = patch.techSpecs[key]
            if (val === undefined) continue
            if (JSON.stringify(val) !== JSON.stringify(resolvedParent.techSpecs[key])) {
              techOv[key] = val
            } else {
              delete techOv[key]
            }
          }
          nextOverrides =
            cleanStylePackOverrides({
              ...nextOverrides,
              techSpecs: techOv as StylePackOverrides['techSpecs'],
            }) || {}
        }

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

  /**
   * Persist a new benchmark PNG into `versionStore` slot `benchmark:<slot>` with automatic
   * `chromaSource` detection, and sync `style.json` benchmark metadata.
   */
  const saveBenchmarkVersion = (
    id: string,
    params: SaveStyleBenchmarkVersionParams,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): { view: StylePackView; version: VersionEntry<VersionMeta> } => {
    ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    const labelZh = params.labelZh?.trim() || STYLE_BENCHMARK_LABELS_ZH[params.slot]
    const prompt = params.prompt?.trim() || ''

    const version = vStore.add({
      slot: styleBenchmarkSlot(params.slot),
      label: labelZh,
      files: {
        image: { filename: 'image.png', data: params.pngBuffer },
      },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: {
          benchmarkSlot: params.slot,
          labelZh,
          prompt,
        },
      },
      jobId: params.jobId,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })

    raw.benchmarks[params.slot] = {
      slot: params.slot,
      labelZh,
      prompt,
      file: `v/${version.id}/${version.files.image}`,
      updatedAt: version.createdAt,
    }
    writeRawPackToDir(dir, raw)

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return { view, version }
  }

  const saveStyleBenchmarkImage = (
    id: string,
    slot: StyleBenchmarkSlot,
    imageDataUrl: string,
    meta: { labelZh: string; prompt: string },
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack => {
    saveBenchmarkVersion(
      id,
      {
        slot,
        pngBuffer: decodeDataUrl(imageDataUrl),
        labelZh: meta.labelZh,
        prompt: meta.prompt,
      },
      referencedGamesLookup
    )
    const { safeId } = getPackDir(id)
    const loaded = loadStylePack(safeId, referencedGamesLookup)
    if (!loaded) throw new Error(`风格包 "${id}" 不存在。`)
    return loaded
  }

  /**
   * Store a reference image inside `versionStore` slot `reference:<refId>` so it is served via
   * immutable `/api/assets/style/<id>/v/<versionId>/<relPath>?scope=styles`.
   */
  const addReferenceImage = (
    id: string,
    params: AddStyleReferenceParams,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): { view: StylePackView; reference: StyleReferenceView } => {
    ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    const refId = params.refId
      ? sanitizeId(params.refId, 'ref', 48)
      : `ref_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
    const ext = inferImageExtension(params.mimeType, params.extension)
    const filename = `image${ext}`
    const mimeType = params.mimeType || inferImageMimeFromRelPath(filename)
    const label = params.label?.trim() || `参考图 ${listReferencesForDir(safeId, dir).length + 1}`

    const version = vStore.add({
      slot: styleReferenceSlot(refId),
      label,
      files: {
        image: { filename, data: params.buffer },
      },
      meta: {
        extra: {
          refId,
          label,
          mimeType,
        },
      },
      fallbackChroma: 'transparent',
    })

    writeRawPackToDir(dir, raw)
    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)

    const reference: StyleReferenceView = {
      refId,
      slot: styleReferenceSlot(refId),
      versionId: version.id,
      label,
      imageUrl: buildImmutableAssetUrl(null, 'style', safeId, version.id, version.files.image),
      mimeType,
      chromaSource: version.meta.chromaSource ?? 'transparent',
      createdAt: version.createdAt,
    }
    return { view, reference }
  }

  const removeReferenceImage = (
    id: string,
    refId: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const safeRefId = sanitizeId(refId, 'ref', 48)
    const slot = styleReferenceSlot(safeRefId)
    const vStore = getVersionStoreForDir(dir)
    const entries = vStore.list(slot)
    if (entries.length === 0) {
      throw new Error(`未找到参考图 "${refId}"。`)
    }
    for (const entry of entries) {
      if (entry.starred) {
        vStore.star(entry.id, false)
      }
    }
    vStore.removeSlot(slot)
    writeRawPackToDir(dir, raw)

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const listReferences = (id: string): StyleReferenceView[] => {
    if (hasUnsafeRawId(id)) return []
    try {
      const { safeId, dir } = getPackDir(id)
      if (!fs.existsSync(manifestPathFor(dir))) return []
      return listReferencesForDir(safeId, dir)
    } catch {
      return []
    }
  }

  const readReferenceDataUrl = (id: string, refId: string): string | null => {
    const vStore = getVersionStore(id)
    if (!vStore) return null
    const safeRefId = sanitizeId(refId, 'ref', 48)
    const active = vStore.active(styleReferenceSlot(safeRefId))
    if (!active) return null
    const rel = active.files.image || Object.values(active.files)[0]
    if (!rel) return null
    const resolved = vStore.resolveFile(active.id, rel)
    if (!resolved) return null
    const buf = fs.readFileSync(resolved.absPath)
    return `data:${resolved.mimeType};base64,${buf.toString('base64')}`
  }

  const activateVersion = (
    id: string,
    versionId: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    const entry = vStore.activate(versionId)
    const parsed = parseStyleVersionSlot(entry.slot)
    if (parsed?.kind === 'benchmark') {
      const rel = entry.files.image || Object.values(entry.files)[0] || 'image.png'
      const extra = (entry.meta.extra || {}) as Record<string, unknown>
      raw.benchmarks[parsed.benchmarkSlot] = {
        slot: parsed.benchmarkSlot,
        labelZh: String(
          extra.labelZh || entry.label || STYLE_BENCHMARK_LABELS_ZH[parsed.benchmarkSlot]
        ),
        prompt: String(extra.prompt ?? raw.benchmarks[parsed.benchmarkSlot]?.prompt ?? ''),
        file: `v/${entry.id}/${rel}`,
        updatedAt: entry.createdAt,
      }
    }
    writeRawPackToDir(dir, raw)

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const starVersion = (
    id: string,
    versionId: string,
    starred?: boolean,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    vStore.star(versionId, starred)
    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const deleteVersion = (
    id: string,
    versionId: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    vStore.remove(versionId)
    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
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
      const active = getVersionStore(p.id)?.active(styleBenchmarkSlot(slot))
      if (active || p.benchmarks?.[slot]?.file) return p.id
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
      const srcData = readBenchmarkFileBufferForOwner(ownerId, slot, owner?.benchmarks?.[slot]?.file)
      if (!srcData) return null
      return `data:image/png;base64,${srcData.buffer.toString('base64')}`
    } catch {
      return null
    }
  }

  const resolveStyleAssetPath = (id: string, relPath: string): string | null => {
    try {
      const { dir } = getPackDir(id)
      const normalized = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '')
      return assertInsideDir(dir, path.resolve(dir, normalized))
    } catch {
      return null
    }
  }

  const resolveAssetFile = (
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null => {
    if (hasUnsafeRawId(id)) {
      throw new Error('访问路径越界，已拒绝操作。')
    }
    const vStore = getVersionStore(id)
    if (!vStore) return null
    return vStore.resolveFile(versionId, relPath)
  }

  return {
    ensureStarterStylePacks,
    listStylePacks,
    loadStylePack,
    getView,
    getVersionStore,
    findChildStylePacks,
    createStylePack,
    deriveStylePack,
    cloneStylePack,
    detachStylePack,
    updateStylePack,
    deleteStylePack,
    saveBenchmarkVersion,
    saveStyleBenchmarkImage,
    addReferenceImage,
    removeReferenceImage,
    listReferences,
    readReferenceDataUrl,
    activateVersion,
    starVersion,
    deleteVersion,
    readStyleAnchorDataUrl,
    resolveStyleAssetPath,
    resolveAssetFile,
  }
}

export type StylePackStore = ReturnType<typeof createStylePackStore>

export const defaultStyleStore = createStylePackStore(DEFAULT_STYLES_DIR, { seedStarters: true })

export const ensureStarterStylePacks = defaultStyleStore.ensureStarterStylePacks
export const listStylePacks = defaultStyleStore.listStylePacks
export const loadStylePack = defaultStyleStore.loadStylePack
export const getStylePackView = defaultStyleStore.getView
export const findChildStylePacks = defaultStyleStore.findChildStylePacks
export const createStylePack = defaultStyleStore.createStylePack
export const deriveStylePack = defaultStyleStore.deriveStylePack
export const cloneStylePack = defaultStyleStore.cloneStylePack
export const detachStylePack = defaultStyleStore.detachStylePack
export const updateStylePack = defaultStyleStore.updateStylePack
export const deleteStylePack = defaultStyleStore.deleteStylePack
export const saveBenchmarkVersion = defaultStyleStore.saveBenchmarkVersion
export const saveStyleBenchmarkImage = defaultStyleStore.saveStyleBenchmarkImage
export const addReferenceImage = defaultStyleStore.addReferenceImage
export const removeReferenceImage = defaultStyleStore.removeReferenceImage
export const readReferenceDataUrl = defaultStyleStore.readReferenceDataUrl
export const readStyleAnchorDataUrl = defaultStyleStore.readStyleAnchorDataUrl
export const resolveStyleAssetPath = defaultStyleStore.resolveStyleAssetPath
export const resolveStyleAssetFile = defaultStyleStore.resolveAssetFile

// ============================================================================
// Asset Registry Entry Export (for `server/assets/registry.ts`)
// ============================================================================

export interface StyleAssetRegistryOptions {
  findGamesReferencingStylePack?: (stylePackId: string) => StylePackRefInfo[]
}

function getStyleStoreForAssetContext(ctx: AssetScopeContext): StylePackStore {
  if (ctx.scope.kind !== 'styles') {
    throw new Error('风格资产必须指定全局风格作用域（?scope=styles）。')
  }
  if (!ctx.stylesRootDir) return defaultStyleStore
  return createStylePackStore(path.resolve(ctx.stylesRootDir), { seedStarters: false })
}

export function createStyleAssetRegistryEntry(
  options: StyleAssetRegistryOptions = {}
): AssetRegistryEntry {
  return {
    kind: 'style',
    workshop: 'style',
    label: '风格包',
    scopeKind: 'styles',
    primarySlot: styleBenchmarkSlot('neutral_char'),
    exportSlots: STYLE_BENCHMARK_SLOTS.map(styleBenchmarkSlot),
    store: {
      list(ctx): AssetListSummary[] {
        const store = getStyleStoreForAssetContext(ctx)
        return store.listStylePacks(options.findGamesReferencingStylePack).map((summary) => {
          const lineage: AssetLineageEntry[] = summary.parentStylePackId
            ? [
                {
                  ref: { kind: 'style', id: summary.parentStylePackId },
                  relation: 'derived_from',
                  label: summary.parentStylePackName ?? summary.parentStylePackId,
                },
              ]
            : []
          return {
            id: summary.id,
            name: summary.name,
            updatedAt: summary.updatedAt,
            previewUrl: summary.previewUrl,
            lineage,
          }
        })
      },
      exists(ctx, id) {
        if (hasUnsafeRawId(id)) return false
        return Boolean(getStyleStoreForAssetContext(ctx).loadStylePack(id))
      },
      rename(ctx, id, name) {
        return getStyleStoreForAssetContext(ctx).updateStylePack(
          id,
          { name },
          { referencedGames: options.findGamesReferencingStylePack?.(id) },
          options.findGamesReferencingStylePack
        )
      },
      remove(ctx, id) {
        return getStyleStoreForAssetContext(ctx).deleteStylePack(id, {
          referencedGames: options.findGamesReferencingStylePack?.(id),
        })
      },
      resolveVersionFile(ctx, id, versionId, relPath) {
        return getStyleStoreForAssetContext(ctx).resolveAssetFile(id, versionId, relPath)
      },
      getVersionStore(ctx, id) {
        return getStyleStoreForAssetContext(ctx).getVersionStore(id)
      },
    },
  }
}

export const styleAssetRegistryEntry: AssetRegistryEntry = createStyleAssetRegistryEntry()
