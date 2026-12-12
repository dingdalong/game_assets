/**
 * Folder-based local Game Style Pack store (`styles/<id>/`) backed by the unified `versionStore`.
 *
 * Disk layout inside `styles/<id>/`:
 * - `style.json`                     (v2 Tag-based StylePack JSON: techSpecs, tags, excludedContentTags,
 *                                     categoryRuleOverrides, referenceCategories, iterations, capabilities,
 *                                     and sparse tag/field overrides for derived children)
 * - `versions.json`                  (active pointers & version metadata for benchmarks, references, iterations)
 * - `v/<versionId>/image.<ext>`      (immutable PNG/JPG/WebP assets served via `/api/assets/style/<id>/v/...`)
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { StyleProgress } from '../../shared/pipelines.js'
import {
  createStarterHdAnimeTags,
  createStarterPixelHd2dTags,
  STYLE_BENCHMARK_META_BY_SLOT,
  STYLE_BENCHMARK_SLOTS,
} from '../../shared/styleTagPresets.js'
import {
  computeStyleTagOverrides,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_HD_WORLD_METRICS,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_WORLD_METRICS,
  DEFAULT_STYLE_TECH_SPECS,
  extractStyleMediumLabels,
  normalizeStyleCapabilities,
  resolveEffectiveStylePack,
  resolveWorldMetrics,
  type AssetChromaSource,
  type AssetLineageEntry,
  type PerspectiveMode,
  type StyleArtRoute,
  type StyleAssetCategory,
  type StyleAutoLoopSummary,
  type StyleBenchmarkQA,
  type StyleBenchmarkSample,
  type StyleBenchmarkSlot,
  type StyleCapabilities,
  type StyleDirectionProposal,
  type StyleExploreRound,
  type StyleExploreVariant,
  type StyleExploreVote,
  type StyleIterationRound,
  type StylePack,
  type StylePackOverrides,
  type StylePackRefInfo,
  type StylePackStatus,
  type StylePackSummary,
  type StylePitchSample,
  type StylePitchSlot,
  type StylePortraitRoute,
  type StyleReferenceCategory,
  type StyleTag,
  type StyleTagOverrides,
  type StyleTechSpecs,
  type VersionEntry,
  type VersionMeta,
} from '../../shared/types.js'
import {
  applyExploreTagChangesPreservingLocked,
  mergeExtractedTagsPreservingLocked,
} from '../services/styleDirector.js'
import type {
  AssetListSummary,
  AssetRegistryEntry,
  AssetScopeContext,
} from '../assets/registry.js'
import {
  buildCommonVersionInfo,
  createAssetStoreBase,
  pickPrimaryVersionFile,
} from './assetStoreBase.js'
import {
  assertInsideDir,
  atomicWriteJson,
  hasUnsafeRawId,
  sanitizeId,
} from './fsUtils.js'

export { STYLE_BENCHMARK_SLOTS }

const DEFAULT_STYLES_DIR = path.join(process.cwd(), 'styles')
const VALID_PERSPECTIVES = new Set<PerspectiveMode>([
  'rpg_classic',
  'topdown_34',
  'isometric',
])

function sanitizePerspective(
  raw: unknown,
  fallback: PerspectiveMode = DEFAULT_STYLE_TECH_SPECS.perspective
): PerspectiveMode {
  return typeof raw === 'string' && VALID_PERSPECTIVES.has(raw as PerspectiveMode)
    ? (raw as PerspectiveMode)
    : fallback
}

function sanitizePortraitRoute(
  raw: unknown,
  fallback: StylePortraitRoute = 'match_game'
): StylePortraitRoute {
  if (raw === 'hd_illustration' || raw === 'match_game') return raw
  return fallback
}

export function assertStylePackEditable(
  pack: Pick<StylePack, 'name' | 'status'>,
  actionLabel = '直接修改'
): void {
  if (pack.status === 'locked') {
    throw new Error(
      `风格包「${pack.name}」已锁定为正式基准，无法${actionLabel}；请先在「锁定」步骤点击「解锁继续微调」。`
    )
  }
}

function buildTagDedupKey(
  dimension: StyleTag['dimension'],
  label: string,
  categories?: StyleAssetCategory[]
): string {
  const cats = categories && categories.length > 0 ? [...categories].sort().join(',') : '*'
  return `${dimension}::${label.trim().toLowerCase()}::${cats}`
}

function revertExploreVariantTagsPreservingLocked(
  currentTags: StyleTag[],
  tagsBeforeLike: StyleTag[],
  tagChanges: StyleExploreVariant['tagChanges']
): StyleTag[] {
  const beforeById = new Map(tagsBeforeLike.map((t) => [t.id, t]))
  const addedKeys = new Set<string>()
  const updatedIds = new Set<string>()
  const removedIds = new Set<string>()

  for (const ch of tagChanges) {
    if (ch.action === 'add' && ch.proposedTag?.label) {
      addedKeys.add(buildTagDedupKey(ch.dimension, ch.proposedTag.label, ch.proposedTag.categories))
    } else if (ch.action === 'update' && ch.targetTagId) {
      updatedIds.add(ch.targetTagId)
    } else if (ch.action === 'remove' && ch.targetTagId) {
      removedIds.add(ch.targetTagId)
    }
  }

  const out: StyleTag[] = []
  for (const tag of currentTags) {
    if (tag.locked) {
      out.push({ ...tag, ...(tag.categories ? { categories: [...tag.categories] } : {}) })
      continue
    }
    const key = buildTagDedupKey(tag.dimension, tag.label, tag.categories)
    if (addedKeys.has(key) && !beforeById.has(tag.id)) {
      continue
    }
    if (updatedIds.has(tag.id)) {
      const prev = beforeById.get(tag.id)
      if (prev) {
        out.push({ ...prev, ...(prev.categories ? { categories: [...prev.categories] } : {}) })
        continue
      }
    }
    out.push({ ...tag, ...(tag.categories ? { categories: [...tag.categories] } : {}) })
  }

  const presentIds = new Set(out.map((t) => t.id))
  for (const remId of removedIds) {
    if (presentIds.has(remId)) continue
    const prev = beforeById.get(remId)
    if (prev) {
      out.push({ ...prev, ...(prev.categories ? { categories: [...prev.categories] } : {}) })
      presentIds.add(prev.id)
    }
  }

  return out
}

const MAX_INHERITANCE_DEPTH = 6

export const STYLE_BENCHMARK_LABELS_ZH: Record<StyleBenchmarkSlot, string> = Object.fromEntries(
  STYLE_BENCHMARK_SLOTS.map((slot) => [slot, STYLE_BENCHMARK_META_BY_SLOT[slot].labelZh])
) as Record<StyleBenchmarkSlot, string>

export const STYLE_PITCH_SLOTS: readonly StylePitchSlot[] = [
  'mockup_16_9',
  'key_visual',
] as const

export const STYLE_PITCH_LABELS_ZH: Record<StylePitchSlot, string> = {
  mockup_16_9: '16:9 游戏效果图',
  key_visual: '16:9 主视觉 KV',
}

export type StyleBenchmarkVersionSlot = `benchmark:${StyleBenchmarkSlot}`
export type StyleReferenceVersionSlot = `reference:${string}`
export type StyleIterationVersionSlot = `iteration:${string}`
export type StyleBrainstormVersionSlot = `brainstorm:${string}`
export type StyleExploreVersionSlot = `explore:${string}`
export type StylePitchVersionSlot = `pitch:${StylePitchSlot}`
export type StyleVersionSlot =
  | StyleBenchmarkVersionSlot
  | StyleReferenceVersionSlot
  | StyleIterationVersionSlot
  | StyleBrainstormVersionSlot
  | StyleExploreVersionSlot
  | StylePitchVersionSlot

export function isStyleBenchmarkSlot(value: string): value is StyleBenchmarkSlot {
  return (STYLE_BENCHMARK_SLOTS as readonly string[]).includes(value)
}

export function isStylePitchSlot(value: string): value is StylePitchSlot {
  return (STYLE_PITCH_SLOTS as readonly string[]).includes(value)
}

export function styleBenchmarkSlot(slot: StyleBenchmarkSlot): StyleBenchmarkVersionSlot {
  return `benchmark:${slot}`
}

export function styleReferenceSlot(refId: string): StyleReferenceVersionSlot {
  return `reference:${refId}`
}

export function styleIterationSlot(roundId: string, sampleKey: string): StyleIterationVersionSlot {
  return `iteration:${sanitizeId(roundId, 'r', 32)}_${sanitizeId(sampleKey, 's', 32)}`
}

export function styleBrainstormSlot(proposalId: string): StyleBrainstormVersionSlot {
  return `brainstorm:${sanitizeId(proposalId, 'dir', 48)}`
}

export function styleExploreSlot(roundId: string, variantId: string): StyleExploreVersionSlot {
  return `explore:${sanitizeId(roundId, 'ex', 28)}_${sanitizeId(variantId, 'v', 28)}`
}

export function stylePitchSlot(slot: StylePitchSlot): StylePitchVersionSlot {
  return `pitch:${slot}`
}

export type ParsedStyleVersionSlot =
  | { kind: 'benchmark'; benchmarkSlot: StyleBenchmarkSlot }
  | { kind: 'reference'; refId: string }
  | { kind: 'iteration'; key: string }
  | { kind: 'brainstorm'; proposalId: string }
  | { kind: 'explore'; key: string }
  | { kind: 'pitch'; pitchSlot: StylePitchSlot }

export function parseStyleVersionSlot(slot: string): ParsedStyleVersionSlot | null {
  if (slot.startsWith('benchmark:')) {
    const raw = slot.slice('benchmark:'.length)
    return isStyleBenchmarkSlot(raw) ? { kind: 'benchmark', benchmarkSlot: raw } : null
  }
  if (slot.startsWith('reference:')) {
    const refId = slot.slice('reference:'.length).trim()
    return refId ? { kind: 'reference', refId } : null
  }
  if (slot.startsWith('iteration:')) {
    const key = slot.slice('iteration:'.length).trim()
    return key ? { kind: 'iteration', key } : null
  }
  if (slot.startsWith('brainstorm:')) {
    const proposalId = slot.slice('brainstorm:'.length).trim()
    return proposalId ? { kind: 'brainstorm', proposalId } : null
  }
  if (slot.startsWith('explore:')) {
    const key = slot.slice('explore:'.length).trim()
    return key ? { kind: 'explore', key } : null
  }
  if (slot.startsWith('pitch:')) {
    const raw = slot.slice('pitch:'.length)
    return isStylePitchSlot(raw) ? { kind: 'pitch', pitchSlot: raw } : null
  }
  return null
}

/**
 * Summarize Style Lab 5-step pipeline progress aligned with `shared/pipelines.ts` (`STYLE_STEPS`).
 */
export function summarizeStyleProgress(
  pack: Pick<
    StylePack,
    'name' | 'status' | 'tags' | 'iterations' | 'exploreRounds' | 'benchmarks' | 'pitchAssets'
  >
): StyleProgress {
  const hasStart = Boolean(pack.name?.trim() && (pack.tags?.length ?? 0) > 0)
  const hasIterated = (pack.iterations?.length ?? 0) > 0 || (pack.exploreRounds?.length ?? 0) > 0
  const hasBenchmark = Object.values(pack.benchmarks || {}).some((sample) =>
    Boolean(sample && sample.imageUrl)
  )
  const isLocked = pack.status === 'locked'
  const hasPitch = Object.values(pack.pitchAssets || {}).some((sample) =>
    Boolean(sample && sample.imageUrl)
  )
  return {
    hasStart,
    hasIterated,
    hasBenchmark,
    isLocked,
    hasPitch,
  }
}

export interface StyleReferenceView {
  refId: string
  slot: StyleReferenceVersionSlot
  versionId: string
  label: string
  category: StyleReferenceCategory
  imageUrl: string
  mimeType: string
  chromaSource: AssetChromaSource
  createdAt: string
}

export interface StyleBenchmarkAssetView extends StyleBenchmarkSample {
  versionId?: string
  ownerStylePackId?: string
  inherited?: boolean
  chromaSource?: AssetChromaSource
}

export interface StyleVersionInfo {
  id: string
  slot: string
  benchmarkSlot?: StyleBenchmarkSlot
  pitchSlot?: StylePitchSlot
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
  references: StyleReferenceView[]
  versions: StyleVersionInfo[]
  activeVersions: Record<string, string>
  progress: StyleProgress
  isChassisLocked: boolean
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

export interface SaveStyleIterationImageParams {
  roundId: string
  sampleKey: string
  category: StyleAssetCategory
  labelZh: string
  subjectPrompt: string
  pngBuffer: Buffer
  jobId?: string
  interactionId?: string
}

export interface AddStyleReferenceParams {
  buffer: Buffer
  mimeType?: string
  extension?: string
  label?: string
  category?: StyleReferenceCategory
  refId?: string
}

/** Internal persisted shape inside `style.json` (extends public `StylePack` with reference categories map). */
interface PersistedStylePack extends StylePack {
  referenceCategories?: Record<string, StyleReferenceCategory>
}

export function sanitizeStylePackId(raw: string): string {
  return sanitizeId(raw, 'style', 48)
}

function inferImageExtension(mimeType?: string, explicitExt?: string): string {
  const cleanExt = explicitExt ? explicitExt.trim().toLowerCase() : ''
  if (
    cleanExt === '.png' ||
    cleanExt === '.jpg' ||
    cleanExt === '.jpeg' ||
    cleanExt === '.webp' ||
    cleanExt === '.gif'
  ) {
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

function sanitizeReferenceCategory(raw: unknown): StyleReferenceCategory {
  if (
    raw === 'portrait' ||
    raw === 'character' ||
    raw === 'scene' ||
    raw === 'prop' ||
    raw === 'icon' ||
    raw === 'ui' ||
    raw === 'auto'
  ) {
    return raw
  }
  return 'auto'
}

function stripUndefinedOrNullKeys<T extends Record<string, unknown>>(
  obj?: T | null
): Partial<T> | undefined {
  if (!obj || typeof obj !== 'object') return undefined
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue
    out[k] = v
  }
  return Object.keys(out).length > 0 ? (out as Partial<T>) : undefined
}

function cleanStyleTag(raw: StyleTag): StyleTag | null {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id || '').trim()
  const label = String(raw.label || '').trim()
  const promptEn = String(raw.promptEn || '').trim()
  if (!id || !label || !promptEn) return null
  const cats = Array.isArray(raw.categories)
    ? Array.from(new Set(raw.categories.filter(Boolean)))
    : undefined
  return {
    id,
    dimension: raw.dimension,
    label,
    promptEn,
    strength: raw.strength || 'notable',
    locked: Boolean(raw.locked),
    source: raw.source || 'user',
    ...(cats && cats.length > 0 ? { categories: cats } : {}),
  }
}

function cleanStyleTagOverrides(raw?: StyleTagOverrides | null): StyleTagOverrides | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const added = Array.isArray(raw.added)
    ? raw.added.map(cleanStyleTag).filter((t): t is StyleTag => Boolean(t))
    : []
  const removedIds = Array.isArray(raw.removedIds)
    ? Array.from(new Set(raw.removedIds.map((id) => String(id).trim()).filter(Boolean)))
    : []
  const updated: Record<string, Partial<Omit<StyleTag, 'id'>>> = {}
  if (raw.updated && typeof raw.updated === 'object') {
    for (const [id, patch] of Object.entries(raw.updated)) {
      if (!id || !patch || typeof patch !== 'object') continue
      const cleaned = stripUndefinedOrNullKeys(patch as Record<string, unknown>) as
        | Partial<Omit<StyleTag, 'id'>>
        | undefined
      if (cleaned && Object.keys(cleaned).length > 0) {
        updated[id] = cleaned
      }
    }
  }
  const out: StyleTagOverrides = {}
  if (added.length > 0) out.added = added
  if (Object.keys(updated).length > 0) out.updated = updated
  if (removedIds.length > 0) out.removedIds = removedIds
  return Object.keys(out).length > 0 ? out : undefined
}

function cleanStylePackOverrides(raw?: StylePackOverrides | null): StylePackOverrides | undefined {
  if (!raw || typeof raw !== 'object') return undefined

  let techSpecs: StylePackOverrides['techSpecs'] | undefined
  if (raw.techSpecs && typeof raw.techSpecs === 'object') {
    const { worldMetrics, ...restTech } = raw.techSpecs
    const cleanedRest = stripUndefinedOrNullKeys(restTech as Record<string, unknown>) || {}
    delete (cleanedRest as Record<string, unknown>).artRoute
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

  const tags = cleanStyleTagOverrides(raw.tags)
  const excludedContentTags = Array.isArray(raw.excludedContentTags)
    ? Array.from(new Set(raw.excludedContentTags.map((t) => String(t).trim()).filter(Boolean)))
    : undefined

  let categoryRuleOverrides: Partial<Record<StyleAssetCategory, string>> | undefined
  if (raw.categoryRuleOverrides && typeof raw.categoryRuleOverrides === 'object') {
    const cleanedCats: Partial<Record<StyleAssetCategory, string>> = {}
    for (const [k, v] of Object.entries(raw.categoryRuleOverrides)) {
      if (typeof v === 'string' && v.trim()) {
        cleanedCats[k as StyleAssetCategory] = v.trim()
      }
    }
    if (Object.keys(cleanedCats).length > 0) categoryRuleOverrides = cleanedCats
  }

  const capabilities = stripUndefinedOrNullKeys(
    raw.capabilities as Record<string, unknown> | undefined
  ) as StylePackOverrides['capabilities'] | undefined
  if (capabilities) {
    delete (capabilities as Record<string, unknown>).outputMode
    delete (capabilities as Record<string, unknown>).upscaleMode
  }

  const out: StylePackOverrides = {}
  if (techSpecs && Object.keys(techSpecs).length > 0) out.techSpecs = techSpecs
  if (tags) out.tags = tags
  if (excludedContentTags !== undefined) out.excludedContentTags = excludedContentTags
  if (categoryRuleOverrides) out.categoryRuleOverrides = categoryRuleOverrides
  if (capabilities && Object.keys(capabilities).length > 0) out.capabilities = capabilities
  return Object.keys(out).length > 0 ? out : {}
}

export interface StylePackPatch {
  name?: string
  status?: StylePackStatus
  techSpecs?: StyleTechSpecs
  tags?: StyleTag[]
  excludedContentTags?: string[]
  categoryRuleOverrides?: Partial<Record<StyleAssetCategory, string>>
  iterations?: StyleIterationRound[]
  brainstormProposals?: StyleDirectionProposal[]
  exploreRounds?: StyleExploreRound[]
  lastAutoLoop?: StyleAutoLoopSummary | null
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
  versionLimits?: Record<string, number>
}

export function createStylePackStore(
  rootDir = DEFAULT_STYLES_DIR,
  options: StylePackStoreOptions = {}
) {
  const base = createAssetStoreBase<PersistedStylePack, PersistedStylePack>({
    kind: 'style',
    rootDir,
    idPrefix: 'style',
    entityLabel: '风格包',
    dirErrorLabel: '风格包路径',
    manifestFilename: 'style.json',
    versionLimits: {
      benchmark: 6,
      reference: 16,
      iteration: 48,
      brainstorm: 24,
      explore: 48,
      pitch: 12,
      ...(options.versionLimits || {}),
    },
    readRecordFromDir: () => null,
    hydrateView: (_dir, rec) => rec,
  })

  const getPackDir = (id: string) => base.getAssetDir(id)
  const getVersionStoreForDir = base.versionStoreForDir

  const resolveLegacyFileInPack = (id: string, relPath: string): string | null => {
    try {
      const { dir } = getPackDir(id)
      const normalized = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '')
      return assertInsideDir(dir, path.resolve(dir, normalized))
    } catch {
      return null
    }
  }

  const hydrateOwnBenchmarks = (pack: PersistedStylePack, dir: string): PersistedStylePack => {
    const vStore = getVersionStoreForDir(dir)
    const hydrated: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}

    for (const slot of STYLE_BENCHMARK_SLOTS) {
      const active = vStore.active(styleBenchmarkSlot(slot))
      const rawSample = pack.benchmarks?.[slot]

      if (active) {
        const rel = pickPrimaryVersionFile(active) || 'image.png'
        const extra = (active.meta.extra || {}) as Record<string, unknown>
        hydrated[slot] = {
          slot,
          labelZh: String(
            extra.labelZh || rawSample?.labelZh || active.label || STYLE_BENCHMARK_LABELS_ZH[slot]
          ),
          prompt: String(extra.prompt ?? rawSample?.prompt ?? ''),
          file: `v/${active.id}/${rel}`,
          imageUrl: base.assetUrl(pack.id, active.id, rel),
          updatedAt: active.createdAt,
        }
        continue
      }

      if (rawSample?.file) {
        const legacyAbs = resolveLegacyFileInPack(pack.id, rawSample.file)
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

    const hydratedPitch: Partial<Record<StylePitchSlot, StylePitchSample>> = {}
    for (const slot of STYLE_PITCH_SLOTS) {
      const active = vStore.active(stylePitchSlot(slot))
      const rawPitch = pack.pitchAssets?.[slot]
      if (active) {
        const rel = pickPrimaryVersionFile(active) || 'image.png'
        const extra = (active.meta.extra || {}) as Record<string, unknown>
        hydratedPitch[slot] = {
          slot,
          labelZh: String(
            extra.labelZh || rawPitch?.labelZh || active.label || STYLE_PITCH_LABELS_ZH[slot]
          ),
          prompt: String(extra.prompt ?? rawPitch?.prompt ?? ''),
          characterIds: Array.isArray(extra.characterIds)
            ? extra.characterIds.map(String)
            : extra.characterIds === null
              ? []
              : rawPitch?.characterIds,
          gameId:
            'gameId' in extra
              ? typeof extra.gameId === 'string'
                ? extra.gameId
                : null
              : rawPitch?.gameId ?? null,
          versionId: active.id,
          file: `v/${active.id}/${rel}`,
          imageUrl: base.assetUrl(pack.id, active.id, rel),
          updatedAt: active.createdAt,
        }
      }
    }

    return {
      ...pack,
      benchmarks: hydrated,
      ...(Object.keys(hydratedPitch).length > 0 ? { pitchAssets: hydratedPitch } : {}),
    }
  }

  const listReferencesForDir = (
    packId: string,
    dir: string,
    categoryMap?: Record<string, StyleReferenceCategory>
  ): StyleReferenceView[] => {
    const vStore = getVersionStoreForDir(dir)
    const activeMap = vStore.getActiveMap()
    const out: StyleReferenceView[] = []

    for (const entry of vStore.list()) {
      const parsed = parseStyleVersionSlot(entry.slot)
      if (!parsed || parsed.kind !== 'reference' || activeMap[entry.slot] !== entry.id) continue
      const rel = pickPrimaryVersionFile(entry)
      if (!rel) continue
      const extra = (entry.meta.extra || {}) as Record<string, unknown>
      const cat = sanitizeReferenceCategory(categoryMap?.[parsed.refId] ?? extra.category)
      out.push({
        refId: parsed.refId,
        slot: entry.slot as StyleReferenceVersionSlot,
        versionId: entry.id,
        label: String(extra.label || entry.label || parsed.refId),
        category: cat,
        imageUrl: base.assetUrl(packId, entry.id, rel),
        mimeType: String(extra.mimeType || inferImageMimeFromRelPath(rel)),
        chromaSource: entry.meta.chromaSource ?? 'transparent',
        createdAt: entry.createdAt,
      })
    }

    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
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
      if ((slot.startsWith('benchmark:') || slot.startsWith('pitch:')) && verId) {
        activeVersions[slot] = verId
      }
    }

    for (const entry of vStore.list()) {
      const parsed = parseStyleVersionSlot(entry.slot)
      if (!parsed || (parsed.kind !== 'benchmark' && parsed.kind !== 'pitch')) continue
      const common = buildCommonVersionInfo(packId, entry, activeVersions, base.assetUrl)
      const url = common.previewUrl || base.assetUrl(packId, entry.id, 'image.png')
      const extra = (entry.meta.extra || {}) as Record<string, unknown>
      versions.push({
        id: common.id,
        slot: common.slot,
        ...(parsed.kind === 'benchmark' ? { benchmarkSlot: parsed.benchmarkSlot } : {}),
        ...(parsed.kind === 'pitch' ? { pitchSlot: parsed.pitchSlot } : {}),
        number: common.number,
        label: common.label,
        createdAt: common.createdAt,
        starred: common.starred,
        isActive: common.isActive,
        ...(common.jobId ? { jobId: common.jobId } : {}),
        imageUrl: url,
        previewUrl: url,
        chromaSource: common.chromaSource ?? 'transparent',
        ...(typeof extra.prompt === 'string' ? { prompt: extra.prompt } : {}),
        meta: entry.meta,
      })
    }

    return { versions, activeVersions }
  }

  const readRawPackFromDir = (dir: string): PersistedStylePack | null => {
    const mPath = base.manifestPathFor(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<PersistedStylePack>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeStylePackId(String(parsed.id || path.basename(dir)))
      const rawArtRoute = parsed.techSpecs?.artRoute === 'pixel' ? 'pixel' : 'hd_2d'
      const isPixel = rawArtRoute === 'pixel'
      const techSpecs: StyleTechSpecs = {
        ...DEFAULT_STYLE_TECH_SPECS,
        artRoute: rawArtRoute,
        portraitRoute: sanitizePortraitRoute(parsed.techSpecs?.portraitRoute, 'match_game'),
        perspective: sanitizePerspective(
          parsed.techSpecs?.perspective,
          DEFAULT_STYLE_TECH_SPECS.perspective
        ),
        sourceRenderMode: isPixel ? 'native_pixel' : 'hd_2d_art',
        defaultSpriteSize: isPixel ? 96 : 256,
        tileUnitPx: isPixel ? 32 : 64,
        ...(parsed.techSpecs || {}),
      }
      techSpecs.artRoute = rawArtRoute
      techSpecs.portraitRoute = sanitizePortraitRoute(techSpecs.portraitRoute, 'match_game')
      techSpecs.perspective = sanitizePerspective(
        techSpecs.perspective,
        DEFAULT_STYLE_TECH_SPECS.perspective
      )
      techSpecs.sourceRenderMode = isPixel ? 'native_pixel' : 'hd_2d_art'
      techSpecs.worldMetrics = resolveWorldMetrics({ techSpecs }, isPixel)

      const tags = Array.isArray(parsed.tags)
        ? parsed.tags.map(cleanStyleTag).filter((t): t is StyleTag => Boolean(t))
        : []
      const excludedContentTags = Array.isArray(parsed.excludedContentTags)
        ? Array.from(
            new Set(parsed.excludedContentTags.map((t) => String(t).trim()).filter(Boolean))
          )
        : []

      const capabilities = normalizeStyleCapabilities(
        techSpecs.artRoute,
        parsed.capabilities,
        techSpecs.defaultSpriteSize
      )
      const parentStylePackId =
        typeof parsed.parentStylePackId === 'string' && parsed.parentStylePackId.trim()
          ? sanitizeStylePackId(parsed.parentStylePackId)
          : null

      const referenceCategories: Record<string, StyleReferenceCategory> = {}
      if (parsed.referenceCategories && typeof parsed.referenceCategories === 'object') {
        for (const [k, v] of Object.entries(parsed.referenceCategories)) {
          referenceCategories[k] = sanitizeReferenceCategory(v)
        }
      }

      const pack: PersistedStylePack = {
        version: 2,
        id,
        name: String(parsed.name || '未命名风格包'),
        status: parsed.status === 'locked' ? 'locked' : 'draft',
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        parentStylePackId,
        ...(parentStylePackId ? { overrides: cleanStylePackOverrides(parsed.overrides) || {} } : {}),
        techSpecs,
        tags,
        excludedContentTags,
        ...(parsed.categoryRuleOverrides ? { categoryRuleOverrides: parsed.categoryRuleOverrides } : {}),
        ...(Array.isArray(parsed.iterations) ? { iterations: parsed.iterations } : {}),
        ...(Array.isArray(parsed.brainstormProposals)
          ? { brainstormProposals: parsed.brainstormProposals }
          : {}),
        ...(Array.isArray(parsed.exploreRounds) ? { exploreRounds: parsed.exploreRounds } : {}),
        ...(parsed.lastAutoLoop !== undefined ? { lastAutoLoop: parsed.lastAutoLoop } : {}),
        ...(parsed.pitchAssets ? { pitchAssets: parsed.pitchAssets } : {}),
        capabilities,
        benchmarks: parsed.benchmarks || {},
        lastAudit: parsed.lastAudit ?? null,
        sourceSummary: parsed.sourceSummary,
        ...(Object.keys(referenceCategories).length > 0 ? { referenceCategories } : {}),
      }
      return hydrateOwnBenchmarks(pack, dir)
    } catch (err) {
      console.error(`[stylePackStore] Failed to parse style pack at ${mPath}:`, err)
      return null
    }
  }

  const readAllRawPacksMap = (): Map<string, PersistedStylePack> => {
    const map = new Map<string, PersistedStylePack>()
    for (const dir of base.listAssetDirs()) {
      const pack = readRawPackFromDir(dir)
      if (pack) map.set(pack.id, pack)
    }
    return map
  }

  const writeRawPackToDir = (dir: string, pack: PersistedStylePack): PersistedStylePack => {
    const cleanedBenchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}
    for (const [slot, sample] of Object.entries(pack.benchmarks || {}) as [
      StyleBenchmarkSlot,
      StyleBenchmarkSample | undefined,
    ][]) {
      if (!sample) continue
      const { imageUrl: _omit, ...persisted } = sample
      cleanedBenchmarks[slot] = persisted
    }
    const cleanedPitch: Partial<Record<StylePitchSlot, StylePitchSample>> = {}
    for (const [slot, sample] of Object.entries(pack.pitchAssets || {}) as [
      StylePitchSlot,
      StylePitchSample | undefined,
    ][]) {
      if (!sample) continue
      const { imageUrl: _omit, ...persisted } = sample
      cleanedPitch[slot] = persisted
    }
    const {
      parentStylePackName: _pName,
      ancestorChain: _anc,
      inheritedBenchmarkSlots: _inh,
      referencedGames: _refG,
      childStylePacks: _chS,
      ...persistable
    } = pack
    const toWrite: PersistedStylePack = {
      ...persistable,
      version: 2,
      updatedAt: new Date().toISOString(),
      benchmarks: cleanedBenchmarks,
      ...(Object.keys(cleanedPitch).length > 0 ? { pitchAssets: cleanedPitch } : {}),
    }
    if (Object.keys(cleanedPitch).length === 0) {
      delete toWrite.pitchAssets
    }
    if (!toWrite.parentStylePackId) {
      delete toWrite.parentStylePackId
      delete toWrite.overrides
    } else {
      toWrite.overrides = cleanStylePackOverrides(toWrite.overrides) || {}
    }
    atomicWriteJson(base.manifestPathFor(dir), toWrite)
    return hydrateOwnBenchmarks(toWrite, dir)
  }

  const stripInternalFields = (pack: PersistedStylePack): StylePack => {
    const { referenceCategories: _omitRefCats, ...pub } = pack
    return pub
  }

  const findDirectChildrenInMap = (
    id: string,
    allMap: ReadonlyMap<string, PersistedStylePack>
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
    raw: PersistedStylePack,
    allMap: ReadonlyMap<string, PersistedStylePack>,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack => {
    const resolved = resolveEffectiveStylePack(stripInternalFields(raw), allMap, MAX_INHERITANCE_DEPTH)
    const childStylePacks = findDirectChildrenInMap(raw.id, allMap)
    const referencedGames = referencedGamesLookup ? referencedGamesLookup(raw.id) : []
    return {
      ...resolved,
      childStylePacks,
      referencedGames,
    }
  }

  const toSummary = (
    pack: StylePack,
    raw?: PersistedStylePack
  ): StylePackSummaryWithProgress => {
    const neutral = pack.benchmarks.neutral_char
    const fallbackSample =
      neutral ||
      pack.benchmarks.portrait ||
      pack.benchmarks.contrast_char ||
      pack.benchmarks.scene_tile ||
      pack.benchmarks.prop_item ||
      pack.benchmarks.icon_item ||
      pack.benchmarks.ui_frame
    const benchmarkCount = Object.values(pack.benchmarks || {}).filter((s) =>
      Boolean(s && (s.imageUrl || s.file))
    ).length
    const capabilities = normalizeStyleCapabilities(
      pack.techSpecs.artRoute,
      pack.capabilities,
      pack.techSpecs.defaultSpriteSize
    )
    const { dir } = getPackDir(pack.id)
    const referenceCount = fs.existsSync(dir)
      ? listReferencesForDir(pack.id, dir, raw?.referenceCategories).length
      : 0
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
      artRoute: pack.techSpecs.artRoute,
      portraitRoute: pack.techSpecs.portraitRoute ?? 'match_game',
      mediumLabels: extractStyleMediumLabels(pack.tags, 3),
      tagCount: pack.tags.length,
      iterationCount: pack.iterations?.length ?? 0,
      perspective: pack.techSpecs.perspective,
      defaultSpriteSize: pack.techSpecs.defaultSpriteSize,
      capabilities,
      referencedGameCount: pack.referencedGames?.length ?? 0,
      childStyleCount: pack.childStylePacks?.length ?? 0,
      updatedAt: pack.updatedAt,
      hasNeutralAnchor: Boolean(neutral),
      benchmarkCount,
      pitchCount: Object.values(pack.pitchAssets || {}).filter((s) =>
        Boolean(s && (s.imageUrl || s.file))
      ).length,
      previewUrl: fallbackSample?.imageUrl,
      progress: summarizeStyleProgress(pack),
      referenceCount,
      isChassisLocked,
    }
  }

  const findBenchmarkOwnerId = (
    id: string,
    slot: StyleBenchmarkSlot,
    allMap?: ReadonlyMap<string, PersistedStylePack>
  ): string | null => {
    const map = allMap || readAllRawPacksMap()
    const visited = new Set<string>()
    let curId: string | null = sanitizeStylePackId(id)
    while (curId && !visited.has(curId) && visited.size <= MAX_INHERITANCE_DEPTH) {
      visited.add(curId)
      const p = map.get(curId)
      if (!p) return null
      if (base.getVersionStore(p.id)?.active(styleBenchmarkSlot(slot)) || p.benchmarks?.[slot]?.file) {
        return p.id
      }
      curId = p.parentStylePackId || null
    }
    return null
  }

  const buildViewFromMap = (
    raw: PersistedStylePack,
    allMap: ReadonlyMap<string, PersistedStylePack>,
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
        ? base.getVersionStore(ownerId)?.active(styleBenchmarkSlot(slot)) ?? null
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

    const references = listReferencesForDir(raw.id, dir, raw.referenceCategories)
    const { versions, activeVersions } = listBenchmarkVersionsForDir(raw.id, dir)
    const capabilities = normalizeStyleCapabilities(
      resolved.techSpecs.artRoute,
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

    createStylePack({
      id: 'starter_hd_anime_fantasy',
      name: '日系赛璐璐 · 奇幻高清 2D',
      status: 'locked',
      techSpecs: {
        artRoute: 'hd_2d',
        portraitRoute: 'match_game',
        perspective: 'topdown_34',
        sourceRenderMode: 'hd_2d_art',
        defaultSpriteSize: 256,
        tileUnitPx: 64,
        worldMetrics: { ...DEFAULT_HD_WORLD_METRICS },
      },
      tags: createStarterHdAnimeTags(),
      excludedContentTags: [],
      capabilities: { ...DEFAULT_HD_STYLE_CAPABILITIES },
      sourceSummary: '官方预置开箱风格（标签版）',
    })

    createStylePack({
      id: 'starter_pixel_hd2d',
      name: 'HD-2D · 奇幻像素 RPG',
      status: 'locked',
      techSpecs: {
        artRoute: 'pixel',
        portraitRoute: 'hd_illustration',
        perspective: 'topdown_34',
        sourceRenderMode: 'native_pixel',
        defaultSpriteSize: 96,
        tileUnitPx: 32,
        worldMetrics: { ...DEFAULT_PIXEL_WORLD_METRICS },
      },
      tags: createStarterPixelHd2dTags(),
      excludedContentTags: [],
      capabilities: { ...DEFAULT_PIXEL_STYLE_CAPABILITIES },
      sourceSummary: '官方预置开箱风格（标签版 · 像素小人 + 高清立绘双路线）',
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
      out.push(toSummary(resolved, raw))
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

  const findChildStylePacks = (id: string): StylePackRefInfo[] =>
    findDirectChildrenInMap(sanitizeStylePackId(id), readAllRawPacksMap())

  const readBenchmarkFileBufferForOwner = (
    ownerId: string,
    slot: StyleBenchmarkSlot,
    fallbackRelFile?: string
  ): { buffer: Buffer; chromaSource?: AssetChromaSource } | null => {
    const loaded = base.readActiveFileBuffer(ownerId, styleBenchmarkSlot(slot))
    if (loaded) return { buffer: loaded.buffer, chromaSource: loaded.entry.meta.chromaSource }
    if (fallbackRelFile) {
      const abs = resolveLegacyFileInPack(ownerId, fallbackRelFile)
      if (abs && fs.existsSync(abs)) return { buffer: fs.readFileSync(abs) }
    }
    return null
  }

  const createStylePack = (params: {
    id?: string
    name: string
    status?: StylePackStatus
    techSpecs?: Partial<StyleTechSpecs>
    tags?: StyleTag[]
    excludedContentTags?: string[]
    categoryRuleOverrides?: Partial<Record<StyleAssetCategory, string>>
    capabilities?: Partial<StyleCapabilities>
    sourceSummary?: string
  }): StylePack => {
    const { safeId, dir } = base.allocateUniqueDir(params.id || params.name || 'style')
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()
    const artRoute = params.techSpecs?.artRoute === 'pixel' ? 'pixel' : 'hd_2d'
    const isPixel = artRoute === 'pixel'
    const techSpecs: StyleTechSpecs = {
      ...DEFAULT_STYLE_TECH_SPECS,
      artRoute,
      portraitRoute: sanitizePortraitRoute(params.techSpecs?.portraitRoute, 'match_game'),
      perspective: sanitizePerspective(
        params.techSpecs?.perspective,
        DEFAULT_STYLE_TECH_SPECS.perspective
      ),
      sourceRenderMode: isPixel ? 'native_pixel' : 'hd_2d_art',
      defaultSpriteSize: isPixel ? 96 : 256,
      tileUnitPx: isPixel ? 32 : 64,
      ...(params.techSpecs || {}),
    }
    techSpecs.artRoute = artRoute
    techSpecs.portraitRoute = sanitizePortraitRoute(techSpecs.portraitRoute, 'match_game')
    techSpecs.perspective = sanitizePerspective(
      techSpecs.perspective,
      DEFAULT_STYLE_TECH_SPECS.perspective
    )
    techSpecs.sourceRenderMode = isPixel ? 'native_pixel' : 'hd_2d_art'
    techSpecs.worldMetrics = resolveWorldMetrics({ techSpecs }, isPixel)

    const capabilities = normalizeStyleCapabilities(
      techSpecs.artRoute,
      params.capabilities,
      techSpecs.defaultSpriteSize
    )
    if (!capabilities.allowedSpriteSizes.includes(techSpecs.defaultSpriteSize)) {
      techSpecs.defaultSpriteSize = capabilities.allowedSpriteSizes[0]
    }

    const tags = Array.isArray(params.tags)
      ? params.tags.map(cleanStyleTag).filter((t): t is StyleTag => Boolean(t))
      : []
    const excludedContentTags = Array.isArray(params.excludedContentTags)
      ? Array.from(new Set(params.excludedContentTags.map((t) => t.trim()).filter(Boolean)))
      : []

    const pack: PersistedStylePack = {
      version: 2,
      id: safeId,
      name: params.name.trim() || '未命名风格包',
      status: params.status === 'locked' ? 'locked' : 'draft',
      createdAt: now,
      updatedAt: now,
      techSpecs,
      tags,
      excludedContentTags,
      ...(params.categoryRuleOverrides ? { categoryRuleOverrides: params.categoryRuleOverrides } : {}),
      capabilities,
      benchmarks: {},
      lastAudit: null,
      sourceSummary: params.sourceSummary,
    }
    writeRawPackToDir(dir, pack)
    return loadStylePack(safeId) || stripInternalFields(pack)
  }

  /**
   * Create a derived child StylePack inheriting live from `parentId`.
   * Tag modifications are stored as sparse `StyleTagOverrides` (`added`/`updated`/`removedIds`).
   */
  const deriveStylePack = (
    parentId: string,
    params: { name?: string; overrides?: StylePackOverrides } = {}
  ): StylePack => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const safeParentId = sanitizeStylePackId(parentId)
    const rawParent = allMap.get(safeParentId)
    if (!rawParent) throw new Error(`父风格包 "${parentId}" 不存在。`)

    const resolvedParent = resolveEffectiveStylePack(
      stripInternalFields(rawParent),
      allMap,
      MAX_INHERITANCE_DEPTH
    )
    if ((resolvedParent.ancestorChain?.length ?? 0) >= MAX_INHERITANCE_DEPTH - 1) {
      throw new Error(
        `风格继承层级不能超过 ${MAX_INHERITANCE_DEPTH} 层，请改为「独立复制」或先脱离继承。`
      )
    }

    const childName = params.name?.trim() || `${resolvedParent.name} · 派生版`
    const { safeId, dir } = base.allocateUniqueDir(childName)
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()
    const overrides = cleanStylePackOverrides(params.overrides) || {}

    const draftChild: PersistedStylePack = {
      version: 2,
      id: safeId,
      name: childName,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      parentStylePackId: resolvedParent.id,
      overrides,
      techSpecs: { ...resolvedParent.techSpecs },
      tags: resolvedParent.tags.map((t) => ({
        ...t,
        ...(t.categories ? { categories: [...t.categories] } : {}),
      })),
      excludedContentTags: [...resolvedParent.excludedContentTags],
      ...(resolvedParent.categoryRuleOverrides
        ? { categoryRuleOverrides: { ...resolvedParent.categoryRuleOverrides } }
        : {}),
      capabilities: normalizeStyleCapabilities(
        resolvedParent.techSpecs.artRoute,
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
      techSpecs: effective.techSpecs,
      tags: effective.tags,
      excludedContentTags: effective.excludedContentTags,
      capabilities: effective.capabilities,
      benchmarks: {},
    })
    return loadStylePack(safeId) || effective
  }

  /**
   * Create a completely independent clone of `sourceId` (flattened, zero parent linkage).
   */
  const cloneStylePack = (sourceId: string, params: { name?: string } = {}): StylePack => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const safeSourceId = sanitizeStylePackId(sourceId)
    const rawSource = allMap.get(safeSourceId)
    if (!rawSource) throw new Error(`源风格包 "${sourceId}" 不存在。`)

    const resolved = resolveEffectiveStylePack(
      stripInternalFields(rawSource),
      allMap,
      MAX_INHERITANCE_DEPTH
    )
    const cloneName = params.name?.trim() || `${resolved.name} · 副本`
    const { safeId, dir } = base.allocateUniqueDir(cloneName)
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

    const { dir: sourceDir } = getPackDir(safeSourceId)
    const sourceVStore = getVersionStoreForDir(sourceDir)
    const copiedRefCats: Record<string, StyleReferenceCategory> = {}
    for (const ref of listReferencesForDir(safeSourceId, sourceDir, rawSource.referenceCategories)) {
      const srcEntry = sourceVStore.get(ref.versionId)
      const rel =
        srcEntry?.files.image || (srcEntry ? Object.values(srcEntry.files)[0] : undefined)
      const resolvedFile = rel ? sourceVStore.resolveFile(ref.versionId, rel) : null
      if (!resolvedFile) continue
      const ext = inferImageExtension(ref.mimeType, path.extname(rel!))
      cloneVStore.add({
        slot: styleReferenceSlot(ref.refId),
        label: ref.label,
        files: {
          image: { filename: `image${ext}`, data: fs.readFileSync(resolvedFile.absPath) },
        },
        meta: {
          chromaSource: ref.chromaSource,
          extra: {
            refId: ref.refId,
            label: ref.label,
            category: ref.category,
            mimeType: ref.mimeType,
          },
        },
        fallbackChroma: 'transparent',
      })
      copiedRefCats[ref.refId] = ref.category
    }

    const cloned: PersistedStylePack = {
      version: 2,
      id: safeId,
      name: cloneName,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      techSpecs: {
        ...resolved.techSpecs,
        worldMetrics: resolveWorldMetrics(resolved, resolved.techSpecs.artRoute === 'pixel'),
      },
      tags: resolved.tags.map((t) => ({
        ...t,
        ...(t.categories ? { categories: [...t.categories] } : {}),
      })),
      excludedContentTags: [...resolved.excludedContentTags],
      ...(resolved.categoryRuleOverrides
        ? { categoryRuleOverrides: { ...resolved.categoryRuleOverrides } }
        : {}),
      capabilities: normalizeStyleCapabilities(
        resolved.techSpecs.artRoute,
        resolved.capabilities,
        resolved.techSpecs.defaultSpriteSize
      ),
      benchmarks: copiedBenchmarks,
      lastAudit: resolved.lastAudit ?? null,
      sourceSummary: `独立复制自「${resolved.name}」`,
      ...(Object.keys(copiedRefCats).length > 0 ? { referenceCategories: copiedRefCats } : {}),
    }

    writeRawPackToDir(dir, cloned)
    return loadStylePack(safeId) || stripInternalFields(cloned)
  }

  /**
   * Flatten a derived child StylePack into a standalone independent StylePack.
   */
  const detachStylePack = (
    id: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId, dir } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    if (!raw.parentStylePackId) {
      return resolvePackWithMeta(raw, allMap, referencedGamesLookup)
    }

    const resolved = resolveEffectiveStylePack(
      stripInternalFields(raw),
      allMap,
      MAX_INHERITANCE_DEPTH
    )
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

    const detached: PersistedStylePack = {
      ...raw,
      parentStylePackId: null,
      overrides: undefined,
      techSpecs: { ...resolved.techSpecs },
      tags: resolved.tags.map((t) => ({
        ...t,
        ...(t.categories ? { categories: [...t.categories] } : {}),
      })),
      excludedContentTags: [...resolved.excludedContentTags],
      ...(resolved.categoryRuleOverrides
        ? { categoryRuleOverrides: { ...resolved.categoryRuleOverrides } }
        : {}),
      capabilities: normalizeStyleCapabilities(
        resolved.techSpecs.artRoute,
        resolved.capabilities,
        resolved.techSpecs.defaultSpriteSize
      ),
      benchmarks: nextBenchmarks,
      sourceSummary: resolved.parentStylePackName
        ? `原继承自「${resolved.parentStylePackName}」· 已独立`
        : raw.sourceSummary,
    }
    writeRawPackToDir(dir, detached)
    return loadStylePack(safeId, referencedGamesLookup) || stripInternalFields(detached)
  }

  const updateStylePack = (
    id: string,
    patch: StylePackPatch,
    guard?: StylePackGuardContext,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePack => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId, dir } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const resolvedBefore = resolveEffectiveStylePack(
      stripInternalFields(raw),
      allMap,
      MAX_INHERITANCE_DEPTH
    )
    const directChildren = findDirectChildrenInMap(safeId, allMap)
    const referencedGames =
      guard?.referencedGames ?? (referencedGamesLookup ? referencedGamesLookup(safeId) : [])
    const isDerived = Boolean(raw.parentStylePackId)
    const isChassisLocked = isDerived || directChildren.length > 0 || referencedGames.length > 0

    const isPureUnlock =
      patch.status === 'draft' &&
      patch.name === undefined &&
      patch.techSpecs === undefined &&
      patch.tags === undefined &&
      patch.excludedContentTags === undefined &&
      patch.categoryRuleOverrides === undefined &&
      patch.capabilities === undefined &&
      patch.overrides === undefined &&
      patch.lastAudit === undefined &&
      patch.sourceSummary === undefined &&
      patch.iterations === undefined &&
      patch.exploreRounds === undefined &&
      patch.brainstormProposals === undefined &&
      patch.lastAutoLoop === undefined

    if (raw.status === 'locked' && !isPureUnlock) {
      assertStylePackEditable(raw, '修改风格标签、参数或配置')
    }

    if (isChassisLocked) {
      if (
        patch.techSpecs?.artRoute &&
        patch.techSpecs.artRoute !== resolvedBefore.techSpecs.artRoute
      ) {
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
    if (patch.iterations !== undefined) raw.iterations = patch.iterations
    if (patch.brainstormProposals !== undefined) raw.brainstormProposals = patch.brainstormProposals
    if (patch.exploreRounds !== undefined) raw.exploreRounds = patch.exploreRounds
    if (patch.lastAutoLoop !== undefined) raw.lastAutoLoop = patch.lastAutoLoop

    if (isDerived) {
      let nextOverrides: StylePackOverrides = cleanStylePackOverrides(raw.overrides) || {}
      if (patch.overrides !== undefined) {
        nextOverrides = cleanStylePackOverrides(patch.overrides) || {}
      } else {
        const parentRaw = raw.parentStylePackId ? allMap.get(raw.parentStylePackId) : null
        const resolvedParent = parentRaw
          ? resolveEffectiveStylePack(stripInternalFields(parentRaw), allMap, MAX_INHERITANCE_DEPTH)
          : null

        if (patch.techSpecs && resolvedParent) {
          const techOv: Record<string, unknown> = { ...(nextOverrides.techSpecs || {}) }
          for (const key of Object.keys(patch.techSpecs) as (keyof StyleTechSpecs)[]) {
            if (key === 'artRoute' || key === 'perspective' || key === 'sourceRenderMode') continue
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

        if (patch.tags !== undefined && resolvedParent) {
          const cleaned = patch.tags
            .map(cleanStyleTag)
            .filter((t): t is StyleTag => Boolean(t))
          const tagOv = computeStyleTagOverrides(resolvedParent.tags, cleaned)
          nextOverrides =
            cleanStylePackOverrides({
              ...nextOverrides,
              tags: tagOv,
            }) || {}
        }

        if (patch.excludedContentTags !== undefined && resolvedParent) {
          const cleaned = Array.from(
            new Set(patch.excludedContentTags.map((t) => String(t).trim()).filter(Boolean))
          )
          const sameAsParent =
            JSON.stringify(cleaned) === JSON.stringify(resolvedParent.excludedContentTags)
          const nextExcluded = sameAsParent ? undefined : cleaned
          nextOverrides =
            cleanStylePackOverrides({
              ...nextOverrides,
              excludedContentTags: nextExcluded,
            }) || {}
        }

        if (patch.categoryRuleOverrides !== undefined) {
          nextOverrides =
            cleanStylePackOverrides({
              ...nextOverrides,
              categoryRuleOverrides: patch.categoryRuleOverrides,
            }) || {}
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
      const effective = resolveEffectiveStylePack(
        stripInternalFields(raw),
        allMap,
        MAX_INHERITANCE_DEPTH
      )
      raw.techSpecs = effective.techSpecs
      raw.tags = effective.tags
      raw.excludedContentTags = effective.excludedContentTags
      raw.categoryRuleOverrides = effective.categoryRuleOverrides
      raw.capabilities = effective.capabilities
      writeRawPackToDir(dir, raw)
      return loadStylePack(safeId, referencedGamesLookup) || effective
    }

    // Root StylePack update
    if (patch.techSpecs !== undefined) {
      const nextArtRoute: StyleArtRoute =
        patch.techSpecs.artRoute !== undefined
          ? patch.techSpecs.artRoute === 'pixel'
            ? 'pixel'
            : 'hd_2d'
          : raw.techSpecs.artRoute
      const nextPortraitRoute = sanitizePortraitRoute(
        patch.techSpecs.portraitRoute,
        raw.techSpecs.portraitRoute ?? 'match_game'
      )
      const nextPerspective = sanitizePerspective(
        patch.techSpecs.perspective,
        raw.techSpecs.perspective
      )
      raw.techSpecs = {
        ...raw.techSpecs,
        ...patch.techSpecs,
        artRoute: nextArtRoute,
        portraitRoute: nextPortraitRoute,
        perspective: nextPerspective,
        sourceRenderMode: nextArtRoute === 'pixel' ? 'native_pixel' : 'hd_2d_art',
      }
    }
    const isPixel = raw.techSpecs.artRoute === 'pixel'
    raw.techSpecs.sourceRenderMode = isPixel ? 'native_pixel' : 'hd_2d_art'
    raw.techSpecs.worldMetrics = resolveWorldMetrics({ techSpecs: raw.techSpecs }, isPixel)
    raw.techSpecs.tileUnitPx = raw.techSpecs.worldMetrics.tileUnitPx

    const mergedCaps = patch.capabilities
      ? { ...(raw.capabilities || {}), ...patch.capabilities }
      : raw.capabilities
    raw.capabilities = normalizeStyleCapabilities(
      raw.techSpecs.artRoute,
      mergedCaps,
      raw.techSpecs.defaultSpriteSize
    )
    if (!raw.capabilities.allowedSpriteSizes.includes(raw.techSpecs.defaultSpriteSize)) {
      raw.techSpecs.defaultSpriteSize = raw.capabilities.allowedSpriteSizes[0]
    }

    if (patch.tags !== undefined) {
      raw.tags = patch.tags.map(cleanStyleTag).filter((t): t is StyleTag => Boolean(t))
    }
    if (patch.excludedContentTags !== undefined) {
      raw.excludedContentTags = Array.from(
        new Set(patch.excludedContentTags.map((t) => String(t).trim()).filter(Boolean))
      )
    }
    if (patch.categoryRuleOverrides !== undefined) {
      raw.categoryRuleOverrides = patch.categoryRuleOverrides
    }

    writeRawPackToDir(dir, raw)
    return loadStylePack(safeId, referencedGamesLookup) || stripInternalFields(raw)
  }

  const deleteStylePack = (id: string, guard?: StylePackGuardContext): boolean => {
    base.ensureRoot()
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

  const saveBenchmarkVersion = (
    id: string,
    params: SaveStyleBenchmarkVersionParams,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): { view: StylePackView; version: VersionEntry<VersionMeta> } => {
    base.ensureRoot()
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

  /**
   * Persist one restoration iteration candidate image into its own isolated `iteration:<roundId>_<key>`
   * slot inside `versionStore` so older rounds are never evicted by the default 6-version cap.
   */
  const saveIterationSampleImage = (
    id: string,
    params: SaveStyleIterationImageParams
  ): { version: VersionEntry<VersionMeta>; slot: string; imageUrl: string } => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    const slot = styleIterationSlot(params.roundId, params.sampleKey)
    const version = vStore.add({
      slot,
      label: params.labelZh,
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: {
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: {
          roundId: params.roundId,
          sampleKey: params.sampleKey,
          category: params.category,
          labelZh: params.labelZh,
          subjectPrompt: params.subjectPrompt,
        },
      },
      jobId: params.jobId,
      fallbackChroma: 'transparent',
    })
    return {
      version,
      slot,
      imageUrl: base.assetUrl(safeId, version.id, version.files.image),
    }
  }

  const appendIterationRound = (
    id: string,
    round: StyleIterationRound,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const existing = Array.isArray(raw.iterations) ? [...raw.iterations] : []
    const idx = existing.findIndex((r) => r.id === round.id)
    if (idx >= 0) {
      existing[idx] = round
    } else {
      existing.push(round)
    }
    raw.iterations = existing
    writeRawPackToDir(dir, raw)

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  /**
   * Accept or reject a tag suggestion from a stored iteration round.
   * Accepting mutates `tags` (and computes sparse overrides if derived) while enforcing `locked: true`.
   */
  const decideIterationSuggestion = (
    id: string,
    params: { roundId: string; suggestionId: string; decision: 'accepted' | 'rejected' },
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId, dir } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    assertStylePackEditable(raw, '采纳或拒绝打磨建议')

    const rounds = Array.isArray(raw.iterations) ? raw.iterations.map((r) => ({ ...r })) : []
    const roundIdx = rounds.findIndex((r) => r.id === params.roundId)
    if (roundIdx < 0) throw new Error(`未找到打磨轮次 "${params.roundId}"。`)

    const round = rounds[roundIdx]
    const suggestions = round.suggestions.map((s) => ({ ...s }))
    const sugIdx = suggestions.findIndex((s) => s.id === params.suggestionId)
    if (sugIdx < 0) throw new Error(`未找到标签建议 "${params.suggestionId}"。`)

    const sug = suggestions[sugIdx]
    if (sug.status === params.decision) {
      const existingView = getView(safeId, referencedGamesLookup)
      if (!existingView) throw new Error(`风格包 "${safeId}" 加载失败。`)
      return existingView
    }

    const resolved = resolveEffectiveStylePack(
      stripInternalFields(raw),
      allMap,
      MAX_INHERITANCE_DEPTH
    )
    const nextTags: StyleTag[] = resolved.tags.map((t) => ({
      ...t,
      ...(t.categories ? { categories: [...t.categories] } : {}),
    }))

    if (params.decision === 'accepted') {
      if (sug.action === 'add' && sug.proposedTag) {
        const cleanLabel = sug.proposedTag.label.trim()
        const cleanPrompt = sug.proposedTag.promptEn.trim()
        const proposedCats =
          sug.proposedTag.categories && sug.proposedTag.categories.length > 0
            ? [...sug.proposedTag.categories]
            : undefined
        const addKey = buildTagDedupKey(sug.dimension, cleanLabel, proposedCats)
        const alreadyPresent = nextTags.some(
          (t) => buildTagDedupKey(t.dimension, t.label, t.categories) === addKey
        )
        if (!alreadyPresent && cleanLabel && cleanPrompt) {
          const newId = `tag_${sug.dimension}_${crypto.randomBytes(4).toString('hex')}`
          nextTags.push({
            id: newId,
            dimension: sug.dimension,
            label: cleanLabel,
            promptEn: cleanPrompt,
            strength: sug.proposedTag.strength,
            locked: false,
            source: 'iteration',
            ...(proposedCats ? { categories: proposedCats } : {}),
          })
        }
      } else if (sug.action === 'update' && sug.targetTagId && sug.proposedTag) {
        const targetIdx = nextTags.findIndex((t) => t.id === sug.targetTagId)
        if (targetIdx >= 0) {
          if (nextTags[targetIdx].locked) {
            throw new Error(`标签「${nextTags[targetIdx].label}」已锁定，无法自动修改。`)
          }
          nextTags[targetIdx] = {
            ...nextTags[targetIdx],
            dimension: sug.dimension,
            label: sug.proposedTag.label.trim(),
            promptEn: sug.proposedTag.promptEn.trim(),
            strength: sug.proposedTag.strength,
            source: 'iteration',
            categories:
              sug.proposedTag.categories && sug.proposedTag.categories.length > 0
                ? [...sug.proposedTag.categories]
                : undefined,
          }
        }
      } else if (sug.action === 'remove' && sug.targetTagId) {
        const target = nextTags.find((t) => t.id === sug.targetTagId)
        if (target?.locked) {
          throw new Error(`标签「${target.label}」已锁定，无法自动删除。`)
        }
        const filtered = nextTags.filter((t) => t.id !== sug.targetTagId)
        nextTags.length = 0
        nextTags.push(...filtered)
      }
    }

    suggestions[sugIdx] = { ...sug, status: params.decision }
    rounds[roundIdx] = { ...round, suggestions }

    updateStylePack(
      safeId,
      {
        iterations: rounds,
        ...(params.decision === 'accepted' ? { tags: nextTags } : {}),
      },
      { referencedGames: referencedGamesLookup?.(safeId) },
      referencedGamesLookup
    )

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  /**
   * Auto-accept all pending suggestions from an iteration round that do NOT touch `locked: true` tags.
   * Used by `style.autoIterate` to safely advance tag grammar while respecting user locks.
   */
  const autoAcceptUnlockedSuggestions = (
    id: string,
    roundId: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): { view: StylePackView; appliedCount: number; skippedLockedCount: number } => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    assertStylePackEditable(raw, '自动采纳打磨建议')

    const rounds = Array.isArray(raw.iterations) ? raw.iterations.map((r) => ({ ...r })) : []
    const roundIdx = rounds.findIndex((r) => r.id === roundId)
    if (roundIdx < 0) throw new Error(`未找到打磨轮次 "${roundId}"。`)

    const resolved = resolveEffectiveStylePack(
      stripInternalFields(raw),
      allMap,
      MAX_INHERITANCE_DEPTH
    )
    const nextTags: StyleTag[] = resolved.tags.map((t) => ({
      ...t,
      ...(t.categories ? { categories: [...t.categories] } : {}),
    }))

    let appliedCount = 0
    let skippedLockedCount = 0
    const nextSuggestions = rounds[roundIdx].suggestions.map((sug) => {
      if (sug.status !== 'pending') return sug

      if (sug.action === 'add' && sug.proposedTag) {
        const label = sug.proposedTag.label.trim()
        const promptEn = sug.proposedTag.promptEn.trim()
        if (!label || !promptEn) return sug
        const proposedCats =
          sug.proposedTag.categories && sug.proposedTag.categories.length > 0
            ? [...sug.proposedTag.categories]
            : undefined
        const addKey = buildTagDedupKey(sug.dimension, label, proposedCats)
        if (
          nextTags.some((t) => buildTagDedupKey(t.dimension, t.label, t.categories) === addKey)
        ) {
          return { ...sug, status: 'rejected' as const }
        }
        const newId = `tag_${sug.dimension}_${crypto.randomBytes(4).toString('hex')}`
        nextTags.push({
          id: newId,
          dimension: sug.dimension,
          label,
          promptEn,
          strength: sug.proposedTag.strength,
          locked: false,
          source: 'iteration',
          ...(proposedCats ? { categories: proposedCats } : {}),
        })
        appliedCount++
        return { ...sug, status: 'accepted' as const }
      }

      if (sug.action === 'update' && sug.targetTagId && sug.proposedTag) {
        const targetIdx = nextTags.findIndex((t) => t.id === sug.targetTagId)
        if (targetIdx < 0) return sug
        if (nextTags[targetIdx].locked) {
          skippedLockedCount++
          return sug
        }
        nextTags[targetIdx] = {
          ...nextTags[targetIdx],
          dimension: sug.dimension,
          label: sug.proposedTag.label.trim(),
          promptEn: sug.proposedTag.promptEn.trim(),
          strength: sug.proposedTag.strength,
          source: 'iteration',
          categories:
            sug.proposedTag.categories && sug.proposedTag.categories.length > 0
              ? [...sug.proposedTag.categories]
              : undefined,
        }
        appliedCount++
        return { ...sug, status: 'accepted' as const }
      }

      if (sug.action === 'remove' && sug.targetTagId) {
        const targetIdx = nextTags.findIndex((t) => t.id === sug.targetTagId)
        if (targetIdx < 0) return sug
        if (nextTags[targetIdx].locked) {
          skippedLockedCount++
          return sug
        }
        nextTags.splice(targetIdx, 1)
        appliedCount++
        return { ...sug, status: 'accepted' as const }
      }

      return sug
    })

    rounds[roundIdx] = { ...rounds[roundIdx], suggestions: nextSuggestions }

    if (appliedCount > 0) {
      updateStylePack(
        safeId,
        { iterations: rounds, tags: nextTags },
        { referencedGames: referencedGamesLookup?.(safeId) },
        referencedGamesLookup
      )
    }

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return { view, appliedCount, skippedLockedCount }
  }

  const saveBrainstormPreviewImage = (
    id: string,
    params: {
      proposalId: string
      title: string
      category: StyleAssetCategory
      pngBuffer: Buffer
      jobId?: string
      interactionId?: string
    }
  ): { version: VersionEntry<VersionMeta>; slot: string; imageUrl: string } => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    const slot = styleBrainstormSlot(params.proposalId)
    const version = vStore.add({
      slot,
      label: params.title,
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: {
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: {
          proposalId: params.proposalId,
          title: params.title,
          category: params.category,
        },
      },
      jobId: params.jobId,
      fallbackChroma: 'transparent',
    })
    return {
      version,
      slot,
      imageUrl: base.assetUrl(safeId, version.id, version.files.image),
    }
  }

  const saveBrainstormProposals = (
    id: string,
    proposals: StyleDirectionProposal[],
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    // Clean up replaced brainstorm preview slots so re-running brainstorm never leaks disk PNGs
    const nextProposalSlots = new Set(
      proposals.map((p) => p.slot || styleBrainstormSlot(p.id))
    )
    const vStore = getVersionStoreForDir(dir)
    for (const prev of raw.brainstormProposals || []) {
      const oldSlot = prev.slot || styleBrainstormSlot(prev.id)
      if (!nextProposalSlots.has(oldSlot)) {
        try {
          vStore.removeSlot(oldSlot)
        } catch {
          // Best-effort cleanup of replaced preview slot
        }
      }
    }

    raw.brainstormProposals = proposals
    writeRawPackToDir(dir, raw)
    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const applyBrainstormProposal = (
    id: string,
    proposalId: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    assertStylePackEditable(raw, '采用无图发散方向')

    const proposal = (raw.brainstormProposals || []).find((p) => p.id === proposalId)
    if (!proposal) throw new Error(`未找到发散方向 "${proposalId}"。`)

    const resolved = resolveEffectiveStylePack(
      stripInternalFields(raw),
      allMap,
      MAX_INHERITANCE_DEPTH
    )
    const mergedTags = mergeExtractedTagsPreservingLocked(resolved.tags, proposal.tags, false)
    const isChassisLocked =
      Boolean(raw.parentStylePackId) ||
      findDirectChildrenInMap(safeId, allMap).length > 0 ||
      (referencedGamesLookup?.(safeId).length ?? 0) > 0

    updateStylePack(
      safeId,
      {
        tags: mergedTags,
        ...(!isChassisLocked
          ? {
              techSpecs: {
                ...resolved.techSpecs,
                artRoute: proposal.artRoute,
                portraitRoute: proposal.portraitRoute,
                sourceRenderMode: proposal.artRoute === 'pixel' ? 'native_pixel' : 'hd_2d_art',
              },
            }
          : {}),
        lastAudit: null,
        sourceSummary: `无图发散采用方向「${proposal.title}」`,
      },
      { referencedGames: referencedGamesLookup?.(safeId) },
      referencedGamesLookup
    )

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const deriveFromBrainstormProposal = (
    id: string,
    params: { proposalId: string; name?: string },
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const proposal = (raw.brainstormProposals || []).find((p) => p.id === params.proposalId)
    if (!proposal) throw new Error(`未找到发散方向 "${params.proposalId}"。`)

    const resolvedParent = resolveEffectiveStylePack(
      stripInternalFields(raw),
      allMap,
      MAX_INHERITANCE_DEPTH
    )
    const mergedTags = mergeExtractedTagsPreservingLocked(resolvedParent.tags, proposal.tags, false)
    const tagOverrides = computeStyleTagOverrides(resolvedParent.tags, mergedTags)
    const parentPortraitRoute = resolvedParent.techSpecs.portraitRoute ?? 'match_game'
    const portraitRouteDiff =
      proposal.portraitRoute && proposal.portraitRoute !== parentPortraitRoute
        ? { portraitRoute: proposal.portraitRoute }
        : undefined
    const derived = deriveStylePack(safeId, {
      name: params.name?.trim() || `${resolvedParent.name} · ${proposal.title}`,
      overrides: {
        ...(tagOverrides ? { tags: tagOverrides } : {}),
        ...(portraitRouteDiff ? { techSpecs: portraitRouteDiff } : {}),
      },
    })

    const view = getView(derived.id, referencedGamesLookup)
    if (!view) throw new Error(`派生风格包 "${derived.id}" 加载失败。`)
    return view
  }

  const saveExploreVariantImage = (
    id: string,
    params: {
      roundId: string
      variantId: string
      title: string
      category: StyleAssetCategory
      pngBuffer: Buffer
      jobId?: string
      interactionId?: string
    }
  ): { version: VersionEntry<VersionMeta>; slot: string; imageUrl: string } => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    const slot = styleExploreSlot(params.roundId, params.variantId)
    const version = vStore.add({
      slot,
      label: params.title,
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: {
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: {
          roundId: params.roundId,
          variantId: params.variantId,
          title: params.title,
          category: params.category,
        },
      },
      jobId: params.jobId,
      fallbackChroma: 'transparent',
    })
    return {
      version,
      slot,
      imageUrl: base.assetUrl(safeId, version.id, version.files.image),
    }
  }

  const appendExploreRound = (
    id: string,
    round: StyleExploreRound,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const existing = Array.isArray(raw.exploreRounds) ? [...raw.exploreRounds] : []
    const idx = existing.findIndex((r) => r.id === round.id)
    if (idx >= 0) existing[idx] = round
    else existing.push(round)
    raw.exploreRounds = existing
    writeRawPackToDir(dir, raw)

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  /**
   * Vote on an explore micro-variant (`liked` / `disliked` / `null`).
   * Clicking `liked` merges the variant's 1-2 dimension tag diffs into `pack.tags` while protecting locked tags!
   */
  const voteExploreVariant = (
    id: string,
    params: { roundId: string; variantId: string; vote: StyleExploreVote },
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const allMap = readAllRawPacksMap()
    const { safeId } = getPackDir(id)
    const raw = allMap.get(safeId)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    assertStylePackEditable(raw, '投票或合并微变体标签')

    const rounds = Array.isArray(raw.exploreRounds) ? raw.exploreRounds.map((r) => ({ ...r })) : []
    const roundIdx = rounds.findIndex((r) => r.id === params.roundId)
    if (roundIdx < 0) throw new Error(`未找到微变体探索轮次 "${params.roundId}"。`)

    const variants = rounds[roundIdx].variants.map((v) => ({ ...v }))
    const varIdx = variants.findIndex((v) => v.id === params.variantId)
    if (varIdx < 0) throw new Error(`未找到探索变体 "${params.variantId}"。`)

    const target = variants[varIdx]
    const wasLiked = target.vote === 'liked'

    let nextTags: StyleTag[] | undefined
    let nextTagsBeforeLike = target.tagsBeforeLike
    if (params.vote === 'liked' && !wasLiked) {
      const resolved = resolveEffectiveStylePack(
        stripInternalFields(raw),
        allMap,
        MAX_INHERITANCE_DEPTH
      )
      nextTagsBeforeLike = resolved.tags.map((t) => ({
        ...t,
        ...(t.categories ? { categories: [...t.categories] } : {}),
      }))
      nextTags = applyExploreTagChangesPreservingLocked(resolved.tags, target.tagChanges)
    } else if (wasLiked && params.vote !== 'liked') {
      const resolved = resolveEffectiveStylePack(
        stripInternalFields(raw),
        allMap,
        MAX_INHERITANCE_DEPTH
      )
      if (target.tagsBeforeLike && target.tagsBeforeLike.length > 0) {
        nextTags = revertExploreVariantTagsPreservingLocked(
          resolved.tags,
          target.tagsBeforeLike,
          target.tagChanges
        )
      }
      nextTagsBeforeLike = undefined
    }

    variants[varIdx] = {
      ...target,
      vote: params.vote,
      ...(nextTagsBeforeLike ? { tagsBeforeLike: nextTagsBeforeLike } : { tagsBeforeLike: undefined }),
    }
    rounds[roundIdx] = { ...rounds[roundIdx], variants }

    updateStylePack(
      safeId,
      {
        exploreRounds: rounds,
        ...(nextTags ? { tags: nextTags } : {}),
      },
      { referencedGames: referencedGamesLookup?.(safeId) },
      referencedGamesLookup
    )

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const savePitchVersion = (
    id: string,
    params: {
      slot: StylePitchSlot
      pngBuffer: Buffer
      labelZh?: string
      prompt: string
      characterIds?: string[]
      gameId?: string | null
      jobId?: string
      interactionId?: string
    },
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): { view: StylePackView; version: VersionEntry<VersionMeta> } => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)

    const vStore = getVersionStoreForDir(dir)
    const labelZh = params.labelZh?.trim() || STYLE_PITCH_LABELS_ZH[params.slot]
    const prompt = params.prompt?.trim() || ''

    const version = vStore.add({
      slot: stylePitchSlot(params.slot),
      label: labelZh,
      files: {
        image: { filename: 'image.png', data: params.pngBuffer },
      },
      meta: {
        chromaSource: 'transparent',
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: {
          pitchSlot: params.slot,
          labelZh,
          prompt,
          characterIds: params.characterIds ? [...params.characterIds] : [],
          gameId: params.gameId ?? null,
        },
      },
      jobId: params.jobId,
      fallbackChroma: 'transparent',
    })

    raw.pitchAssets = {
      ...(raw.pitchAssets || {}),
      [params.slot]: {
        slot: params.slot,
        labelZh,
        prompt,
        characterIds: params.characterIds ? [...params.characterIds] : [],
        gameId: params.gameId ?? null,
        versionId: version.id,
        file: `v/${version.id}/${version.files.image}`,
        updatedAt: version.createdAt,
      },
    }
    writeRawPackToDir(dir, raw)

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return { view, version }
  }

  const addReferenceImage = (
    id: string,
    params: AddStyleReferenceParams,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): { view: StylePackView; reference: StyleReferenceView } => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    assertStylePackEditable(raw, '上传参考图')

    const vStore = getVersionStoreForDir(dir)
    const refId = params.refId
      ? sanitizeId(params.refId, 'ref', 48)
      : `ref_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
    const ext = inferImageExtension(params.mimeType, params.extension)
    const filename = `image${ext}`
    const mimeType = params.mimeType || inferImageMimeFromRelPath(filename)
    const label =
      params.label?.trim() ||
      `参考图 ${listReferencesForDir(safeId, dir, raw.referenceCategories).length + 1}`
    const category = sanitizeReferenceCategory(params.category)

    const version = vStore.add({
      slot: styleReferenceSlot(refId),
      label,
      files: { image: { filename, data: params.buffer } },
      meta: { extra: { refId, label, category, mimeType } },
      fallbackChroma: 'transparent',
    })

    raw.referenceCategories = {
      ...(raw.referenceCategories || {}),
      [refId]: category,
    }
    writeRawPackToDir(dir, raw)
    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)

    return {
      view,
      reference: {
        refId,
        slot: styleReferenceSlot(refId),
        versionId: version.id,
        label,
        category,
        imageUrl: base.assetUrl(safeId, version.id, version.files.image),
        mimeType,
        chromaSource: version.meta.chromaSource ?? 'transparent',
        createdAt: version.createdAt,
      },
    }
  }

  const updateReferenceCategory = (
    id: string,
    refId: string,
    category: StyleReferenceCategory,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    assertStylePackEditable(raw, '修改参考图品类')
    const safeRefId = sanitizeId(refId, 'ref', 48)
    const refs = listReferencesForDir(safeId, dir, raw.referenceCategories)
    if (!refs.some((r) => r.refId === safeRefId)) {
      throw new Error(`未找到参考图 "${refId}"。`)
    }
    raw.referenceCategories = {
      ...(raw.referenceCategories || {}),
      [safeRefId]: sanitizeReferenceCategory(category),
    }
    writeRawPackToDir(dir, raw)
    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const updateReferenceCategoriesBatch = (
    id: string,
    updates: Readonly<Record<string, StyleReferenceCategory>>,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    const nextMap = { ...(raw.referenceCategories || {}) }
    for (const [refId, cat] of Object.entries(updates)) {
      nextMap[sanitizeId(refId, 'ref', 48)] = sanitizeReferenceCategory(cat)
    }
    raw.referenceCategories = nextMap
    writeRawPackToDir(dir, raw)
    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const removeReferenceImage = (
    id: string,
    refId: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    assertStylePackEditable(raw, '删除参考图')

    const safeRefId = sanitizeId(refId, 'ref', 48)
    const slot = styleReferenceSlot(safeRefId)
    const vStore = getVersionStoreForDir(dir)
    const entries = vStore.list(slot)
    if (entries.length === 0) throw new Error(`未找到参考图 "${refId}"。`)
    for (const entry of entries) {
      if (entry.starred) vStore.star(entry.id, false)
    }
    vStore.removeSlot(slot)
    if (raw.referenceCategories) {
      delete raw.referenceCategories[safeRefId]
    }
    writeRawPackToDir(dir, raw)

    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const listReferences = (id: string): StyleReferenceView[] => {
    if (hasUnsafeRawId(id)) return []
    try {
      const { safeId, dir } = getPackDir(id)
      const raw = readRawPackFromDir(dir)
      if (!raw) return []
      return listReferencesForDir(safeId, dir, raw.referenceCategories)
    } catch {
      return []
    }
  }

  const readReferenceDataUrl = (id: string, refId: string): string | null =>
    base.readActiveFileDataUrl(id, styleReferenceSlot(sanitizeId(refId, 'ref', 48)))

  const readReferenceBuffers = (
    id: string,
    filterCategory?: StyleAssetCategory
  ): Array<{
    refId: string
    label: string
    category: StyleReferenceCategory
    buffer: Buffer
    mimeType: string
    extension: string
    dataUrl: string
  }> => {
    const refs = listReferences(id)
    const out: Array<{
      refId: string
      label: string
      category: StyleReferenceCategory
      buffer: Buffer
      mimeType: string
      extension: string
      dataUrl: string
    }> = []
    for (const ref of refs) {
      if (filterCategory && ref.category !== filterCategory) continue
      const loaded = base.readActiveFileBuffer(id, styleReferenceSlot(ref.refId))
      if (!loaded) continue
      const ext = inferImageExtension(loaded.mimeType, path.extname(loaded.entry.files.image || ''))
      out.push({
        refId: ref.refId,
        label: ref.label,
        category: ref.category,
        buffer: loaded.buffer,
        mimeType: loaded.mimeType,
        extension: ext,
        dataUrl: `data:${loaded.mimeType};base64,${loaded.buffer.toString('base64')}`,
      })
    }
    return out
  }

  const mutatePackVersion = (
    id: string,
    referencedGamesLookup: ((stylePackId: string) => StylePackRefInfo[]) | undefined,
    fn: (
      dir: string,
      raw: PersistedStylePack,
      vStore: ReturnType<typeof getVersionStoreForDir>
    ) => void
  ): StylePackView => {
    base.ensureRoot()
    const { safeId, dir } = getPackDir(id)
    const raw = readRawPackFromDir(dir)
    if (!raw) throw new Error(`风格包 "${id}" 不存在。`)
    fn(dir, raw, getVersionStoreForDir(dir))
    const view = getView(safeId, referencedGamesLookup)
    if (!view) throw new Error(`风格包 "${safeId}" 加载失败。`)
    return view
  }

  const activateVersion = (
    id: string,
    versionId: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView =>
    mutatePackVersion(id, referencedGamesLookup, (dir, raw, vStore) => {
      const targetEntry = vStore.get(versionId)
      const targetParsed = targetEntry ? parseStyleVersionSlot(targetEntry.slot) : null
      if (raw.status === 'locked' && targetParsed?.kind !== 'pitch') {
        assertStylePackEditable(raw, '切换样板或参考图版本')
      }
      const entry = vStore.activate(versionId)
      const parsed = parseStyleVersionSlot(entry.slot)
      if (parsed?.kind === 'benchmark') {
        const rel = pickPrimaryVersionFile(entry) || 'image.png'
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
      } else if (parsed?.kind === 'pitch') {
        const rel = pickPrimaryVersionFile(entry) || 'image.png'
        const extra = (entry.meta.extra || {}) as Record<string, unknown>
        raw.pitchAssets = {
          ...(raw.pitchAssets || {}),
          [parsed.pitchSlot]: {
            slot: parsed.pitchSlot,
            labelZh: String(
              extra.labelZh || entry.label || STYLE_PITCH_LABELS_ZH[parsed.pitchSlot]
            ),
            prompt: String(extra.prompt ?? raw.pitchAssets?.[parsed.pitchSlot]?.prompt ?? ''),
            characterIds: Array.isArray(extra.characterIds)
              ? extra.characterIds.map(String)
              : [],
            gameId:
              'gameId' in extra
                ? typeof extra.gameId === 'string'
                  ? extra.gameId
                  : null
                : null,
            versionId: entry.id,
            file: `v/${entry.id}/${rel}`,
            updatedAt: entry.createdAt,
          },
        }
      }
      writeRawPackToDir(dir, raw)
    })

  const starVersion = (
    id: string,
    versionId: string,
    starred?: boolean,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView =>
    mutatePackVersion(id, referencedGamesLookup, (_dir, _raw, vStore) => {
      vStore.star(versionId, starred)
    })

  const deleteVersion = (
    id: string,
    versionId: string,
    referencedGamesLookup?: (stylePackId: string) => StylePackRefInfo[]
  ): StylePackView =>
    mutatePackVersion(id, referencedGamesLookup, (_dir, raw, vStore) => {
      const targetEntry = vStore.get(versionId)
      const targetParsed = targetEntry ? parseStyleVersionSlot(targetEntry.slot) : null
      if (raw.status === 'locked' && targetParsed?.kind !== 'pitch') {
        assertStylePackEditable(raw, '删除样板或参考图版本')
      }
      vStore.remove(versionId)
    })

  const readStyleAnchorDataUrl = (
    id: string,
    slot: StyleBenchmarkSlot = 'neutral_char'
  ): string | null => {
    base.ensureRoot()
    try {
      const allMap = readAllRawPacksMap()
      const ownerId = findBenchmarkOwnerId(id, slot, allMap)
      if (!ownerId) return null
      const owner = allMap.get(ownerId)
      const srcData = readBenchmarkFileBufferForOwner(ownerId, slot, owner?.benchmarks?.[slot]?.file)
      return srcData ? `data:image/png;base64,${srcData.buffer.toString('base64')}` : null
    } catch {
      return null
    }
  }

  return {
    listStylePacks,
    loadStylePack,
    getView,
    getVersionStore: base.getVersionStore,
    createStylePack,
    deriveStylePack,
    cloneStylePack,
    detachStylePack,
    updateStylePack,
    deleteStylePack,
    saveBenchmarkVersion,
    saveIterationSampleImage,
    appendIterationRound,
    decideIterationSuggestion,
    autoAcceptUnlockedSuggestions,
    saveBrainstormPreviewImage,
    saveBrainstormProposals,
    applyBrainstormProposal,
    deriveFromBrainstormProposal,
    saveExploreVariantImage,
    appendExploreRound,
    voteExploreVariant,
    savePitchVersion,
    addReferenceImage,
    updateReferenceCategory,
    updateReferenceCategoriesBatch,
    removeReferenceImage,
    listReferences,
    readReferenceDataUrl,
    readReferenceBuffers,
    activateVersion,
    starVersion,
    deleteVersion,
    readStyleAnchorDataUrl,
    resolveAssetFile: base.resolveAssetFile,
  }
}

export type StylePackStore = ReturnType<typeof createStylePackStore>

export const defaultStyleStore = createStylePackStore(DEFAULT_STYLES_DIR, { seedStarters: true })

export const loadStylePack = defaultStyleStore.loadStylePack
export const readStyleAnchorDataUrl = defaultStyleStore.readStyleAnchorDataUrl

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
    exportSlots: [
      ...STYLE_BENCHMARK_SLOTS.map(styleBenchmarkSlot),
      ...STYLE_PITCH_SLOTS.map(stylePitchSlot),
    ],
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
