/**
 * Folder-based local Prop & Icon Workshop asset store (`games/<gameId>/props/<propId>/`)
 * backed by the unified `versionStore` + `fsUtils` + `syncExport`.
 *
 * Disk layout inside `<propsRoot>/<propId>/`:
 * - `asset.json`                    (persisted `PersistedPropRecord`: category, framing, rarity, VFX grid, variants meta, lineage)
 * - `versions.json`                 (active pointers & version metadata managed by `versionStore`)
 * - `v/<versionId>/image.png`       (immutable raw PNG payloads with per-version `chromaSource`)
 *
 * Slot naming (strictly aligned with `plan1.md`, `versionStore.ts`, and `VersionPanel.tsx`):
 * - `base`                          Main prop / inventory icon / skill icon / VFX sprite sheet (`image.png`)
 * - `variant:<variantId>`           State / rarity / palette variant (`image.png`)
 * - `reference`                     Optional uploaded user design reference (`image.png`)
 */

import fs from 'node:fs'
import path from 'node:path'
import type { PropProgress } from '../../shared/pipelines.js'
import type {
  AssetChromaSource,
  AssetLineageEntry,
  PerspectiveMode,
  PropIconAsset,
  PropIconCategory,
  PropIconReadabilityAudit,
  PropIconVariant,
  PropRarityTier,
  SkillIconFraming,
  SyncExportFilePayload,
  SyncExportResult,
  VersionEntry,
  VersionMeta,
} from '../../shared/types.js'
import {
  buildCommonVersionInfo,
  createAssetStoreBase,
  pickPrimaryVersionFile,
} from './assetStoreBase.js'
import { deduplicateLineage, resolvePngBuffer, sanitizeId } from './fsUtils.js'
import { syncFilesToDisk } from './syncExport.js'

const DEFAULT_PROPS_DIR = path.join(process.cwd(), 'props')

// ============================================================================
// Slot Naming (Single Source of Truth)
// ============================================================================

export const PROP_BASE_SLOT = 'base' as const
export const PROP_REFERENCE_SLOT = 'reference' as const

export type PropVariantSlot = `variant:${string}`
export type PropSlot = typeof PROP_BASE_SLOT | typeof PROP_REFERENCE_SLOT | PropVariantSlot

export function sanitizePropId(raw: string): string {
  return sanitizeId(raw, 'prop', 48)
}

export function sanitizePropVariantId(raw: string): string {
  return sanitizeId(raw, 'var', 48)
}

export function propVariantSlot(variantId: string): PropVariantSlot {
  return `variant:${sanitizePropVariantId(variantId)}`
}

export type ParsedPropSlot =
  | { kind: 'base' }
  | { kind: 'reference' }
  | { kind: 'variant'; variantId: string }

export function parsePropSlot(slot: string): ParsedPropSlot | null {
  if (slot === PROP_BASE_SLOT) return { kind: 'base' }
  if (slot === PROP_REFERENCE_SLOT) return { kind: 'reference' }
  if (slot.startsWith('variant:')) {
    const variantId = slot.slice('variant:'.length).trim()
    return variantId ? { kind: 'variant', variantId } : null
  }
  return null
}

// ============================================================================
// Domain Types, Views & Progress Summarizer
// ============================================================================

/** Structurally compatible with `VersionPanelEntry` in `src/components/VersionPanel.tsx` */
export interface PropVersionInfo {
  id: string
  slot: string
  number: number
  label: string
  createdAt: string
  starred: boolean
  isActive: boolean
  jobId?: string
  chromaSource?: AssetChromaSource
  imageUrl?: string
  previewUrl?: string
  interactionId?: string
  variantId?: string
  variantLabel?: string
  badges?: string[]
  meta?: VersionMeta
}

export interface PropVariantView extends PropIconVariant {
  slot: PropVariantSlot
  versionId: string | null
  chromaSource?: AssetChromaSource
  versionCount: number
  updatedAt: string
}

export interface PropActiveVersionMap {
  base?: string
  reference?: string
  variants: Record<string, string>
}

export interface PropView extends Omit<PropIconAsset, 'variants'> {
  activeBaseVersionId: string | null
  chromaSource?: AssetChromaSource
  activeReferenceVersionId: string | null
  referenceImageUrl?: string
  variants: PropVariantView[]
  hasInspected: boolean
  hasExported: boolean
  lastSyncedAt?: string
  lastSyncedDir?: string
  lineage: AssetLineageEntry[]
  progress: PropProgress
  activeVersions: PropActiveVersionMap
  versions: PropVersionInfo[]
}

export interface PropSummary extends Omit<PropIconAsset, 'variants'> {
  previewUrl?: string
  activeBaseVersionId: string | null
  chromaSource?: AssetChromaSource
  hasBase: boolean
  variantCount: number
  variants: PropVariantView[]
  versionCount: number
  hasInspected: boolean
  hasExported: boolean
  lastSyncedAt?: string
  lineage: AssetLineageEntry[]
  progress: PropProgress
}

export function summarizePropProgress(prop: {
  activeBaseVersionId?: string | null
  imageUrl?: string
  hasInspected?: boolean
  lastAudit?: PropIconReadabilityAudit | null
  hasExported?: boolean
  lastSyncedAt?: string
}): PropProgress {
  return {
    hasProps: Boolean(prop.activeBaseVersionId || prop.imageUrl),
    hasInspected: Boolean(prop.hasInspected || prop.lastAudit),
    hasExported: Boolean(prop.hasExported || prop.lastSyncedAt),
  }
}

// ============================================================================
// Input / Mutation Parameter Types
// ============================================================================

export interface CreatePropAssetInput {
  id?: string
  name: string
  category: PropIconCategory
  framing?: SkillIconFraming
  rarityHint?: PropRarityTier
  worldHeightRatio?: number
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  fps?: number
  prompt?: string
  paletteNote?: string
  stylePackId?: string | null
  perspective?: PerspectiveMode
  isPixelStyle?: boolean
  pngBuffer?: Buffer
  imageDataUrl?: string
  imageLabel?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  referencePngBuffer?: Buffer
  referenceImageDataUrl?: string
  lastAudit?: PropIconReadabilityAudit | null
  lineage?: AssetLineageEntry[]
}

export interface UpdatePropAssetPatch {
  name?: string
  category?: PropIconCategory
  framing?: SkillIconFraming
  rarityHint?: PropRarityTier
  prompt?: string
  paletteNote?: string | null
  stylePackId?: string | null
  perspective?: PerspectiveMode
  isPixelStyle?: boolean
  worldHeightRatio?: number
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  fps?: number
  lastAudit?: PropIconReadabilityAudit | null
  hasInspected?: boolean
  hasExported?: boolean
  lineage?: AssetLineageEntry[]
}

export interface SavePropBaseVersionParams {
  pngBuffer?: Buffer
  imageDataUrl?: string
  label?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
  activate?: boolean
  category?: PropIconCategory
  framing?: SkillIconFraming
  rarityHint?: PropRarityTier
  worldHeightRatio?: number
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  fps?: number
  prompt?: string
  paletteNote?: string
  extraMeta?: Record<string, unknown>
}

export interface SavePropReferenceVersionParams {
  pngBuffer?: Buffer
  imageDataUrl?: string
  label?: string
  jobId?: string
  activate?: boolean
}

export interface SavePropVariantVersionParams {
  variantId?: string
  label?: string
  prompt?: string
  pngBuffer?: Buffer
  imageDataUrl?: string
  versionLabel?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
  activate?: boolean
  extraMeta?: Record<string, unknown>
}

export interface PropSyncExportParams {
  targetDir: string
  createSubfolder: boolean
  subfolderSlug?: string
  files: SyncExportFilePayload[]
}

export interface PropStoreOptions {
  gameId?: string
  versionLimits?: Record<string, number>
}

// ============================================================================
// Persisted Disk Manifest (`asset.json`)
// ============================================================================

interface PersistedPropVariantMeta {
  id: string
  label: string
  prompt: string
  createdAt: string
  updatedAt: string
}

interface PersistedPropRecord {
  version: 2
  id: string
  name: string
  category: PropIconCategory
  framing: SkillIconFraming
  rarityHint: PropRarityTier
  worldHeightRatio?: number
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  fps?: number
  prompt: string
  paletteNote?: string
  stylePackId: string | null
  perspective: PerspectiveMode
  isPixelStyle: boolean
  variants: PersistedPropVariantMeta[]
  lastAudit: PropIconReadabilityAudit | null
  hasInspected: boolean
  hasExported: boolean
  lastSyncedAt?: string
  lastSyncedDir?: string
  lineage: AssetLineageEntry[]
  createdAt: string
  updatedAt: string
}

function normalizeCategory(raw: unknown): PropIconCategory {
  if (
    raw === 'world_prop' ||
    raw === 'inventory_icon' ||
    raw === 'skill_icon' ||
    raw === 'vfx_sheet'
  ) {
    return raw
  }
  return 'inventory_icon'
}

function normalizeFraming(raw: unknown, category: PropIconCategory): SkillIconFraming {
  if (category !== 'skill_icon') return 'transparent_emblem'
  return raw === 'transparent_emblem' ? 'transparent_emblem' : 'full_bleed'
}

function normalizeRarity(raw: unknown): PropRarityTier {
  if (
    raw === 'none' ||
    raw === 'common' ||
    raw === 'rare' ||
    raw === 'epic' ||
    raw === 'legendary'
  ) {
    return raw
  }
  return 'rare'
}

function clampWorldHeightRatio(raw: unknown, category: PropIconCategory): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Number(Math.max(0.15, Math.min(3.5, raw)).toFixed(3))
  }
  return category === 'world_prop' ? 0.55 : undefined
}

// ============================================================================
// Prop Store Factory
// ============================================================================

export function createPropStore(
  rootDir = DEFAULT_PROPS_DIR,
  options: PropStoreOptions = {}
) {
  const readRecordFromDir = (dir: string): PersistedPropRecord | null => {
    const mPath = path.join(dir, 'asset.json')
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<PersistedPropRecord>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizePropId(String(parsed.id || path.basename(dir)))
      const category = normalizeCategory(parsed.category)
      const framing = normalizeFraming(parsed.framing, category)
      const rarityHint = normalizeRarity(parsed.rarityHint)
      const now = new Date().toISOString()

      const variants: PersistedPropVariantMeta[] = Array.isArray(parsed.variants)
        ? (parsed.variants as unknown[])
            .filter((v): v is Partial<PersistedPropVariantMeta> =>
              Boolean(v && typeof v === 'object')
            )
            .map((v) => ({
              id: sanitizePropVariantId(String(v.id || 'var')),
              label: String(v.label || '状态变体'),
              prompt: String(v.prompt || ''),
              createdAt: String(v.createdAt || now),
              updatedAt: String(v.updatedAt || v.createdAt || now),
            }))
        : []

      return {
        version: 2,
        id,
        name: String(parsed.name || '未命名道具'),
        category,
        framing,
        rarityHint,
        worldHeightRatio: clampWorldHeightRatio(parsed.worldHeightRatio, category),
        sheetCols:
          category === 'vfx_sheet'
            ? Math.max(2, Math.min(16, Math.round(Number(parsed.sheetCols) || 6)))
            : undefined,
        sheetRows:
          category === 'vfx_sheet'
            ? Math.max(1, Math.min(4, Math.round(Number(parsed.sheetRows) || 1)))
            : undefined,
        frameCount:
          category === 'vfx_sheet'
            ? Math.max(2, Math.min(16, Math.round(Number(parsed.frameCount) || 6)))
            : undefined,
        fps:
          category === 'vfx_sheet'
            ? Math.max(4, Math.min(24, Math.round(Number(parsed.fps) || 10)))
            : undefined,
        prompt: String(parsed.prompt || ''),
        paletteNote: parsed.paletteNote ? String(parsed.paletteNote) : undefined,
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        perspective: (parsed.perspective as PerspectiveMode) || 'topdown_34',
        isPixelStyle: Boolean(parsed.isPixelStyle),
        variants,
        lastAudit: parsed.lastAudit ?? null,
        hasInspected: Boolean(parsed.hasInspected || parsed.lastAudit),
        hasExported: Boolean(parsed.hasExported || parsed.lastSyncedAt),
        ...(parsed.lastSyncedAt ? { lastSyncedAt: String(parsed.lastSyncedAt) } : {}),
        ...(parsed.lastSyncedDir ? { lastSyncedDir: String(parsed.lastSyncedDir) } : {}),
        lineage: Array.isArray(parsed.lineage) ? deduplicateLineage(parsed.lineage) : [],
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
      }
    } catch (err) {
      console.error(`[propStore] Failed to parse asset manifest at ${mPath}:`, err)
      return null
    }
  }

  const hydrateView = (dir: string, record: PersistedPropRecord): PropView => {
    const vStore = base.versionStoreForDir(dir)
    const activeMap = vStore.getActiveMap()
    const entries = vStore.list()

    const activeBaseEntry = vStore.active(PROP_BASE_SLOT)
    const activeBaseRel = activeBaseEntry ? pickPrimaryVersionFile(activeBaseEntry) : null
    const baseFile = activeBaseEntry && activeBaseRel ? `v/${activeBaseEntry.id}/${activeBaseRel}` : ''
    const baseImageUrl =
      activeBaseEntry && activeBaseRel
        ? base.assetUrl(record.id, activeBaseEntry.id, activeBaseRel)
        : undefined

    const activeRefEntry = vStore.active(PROP_REFERENCE_SLOT)
    const activeRefRel = activeRefEntry ? pickPrimaryVersionFile(activeRefEntry) : null
    const referenceImageUrl =
      activeRefEntry && activeRefRel
        ? base.assetUrl(record.id, activeRefEntry.id, activeRefRel)
        : undefined

    const variantLabelById = new Map(record.variants.map((v) => [v.id, v.label]))

    const activeVariantsMap: Record<string, string> = {}
    const variants: PropVariantView[] = record.variants.map((vMeta) => {
      const slot = propVariantSlot(vMeta.id)
      const activeVarEntry = vStore.active(slot)
      const varRel = activeVarEntry ? pickPrimaryVersionFile(activeVarEntry) : null
      if (activeVarEntry) activeVariantsMap[vMeta.id] = activeVarEntry.id
      return {
        id: vMeta.id,
        label: vMeta.label,
        prompt: vMeta.prompt,
        file: activeVarEntry && varRel ? `v/${activeVarEntry.id}/${varRel}` : '',
        ...(activeVarEntry && varRel
          ? { imageUrl: base.assetUrl(record.id, activeVarEntry.id, varRel) }
          : {}),
        slot,
        versionId: activeVarEntry?.id ?? null,
        ...(activeVarEntry?.meta.chromaSource
          ? { chromaSource: activeVarEntry.meta.chromaSource }
          : {}),
        versionCount: entries.filter((e) => e.slot === slot).length,
        createdAt: vMeta.createdAt,
        updatedAt: vMeta.updatedAt,
      }
    })

    const versions: PropVersionInfo[] = entries.map((entry) => {
      const common = buildCommonVersionInfo(record.id, entry, activeMap, base.assetUrl)
      const parsed = parsePropSlot(entry.slot)
      const variantId = parsed?.kind === 'variant' ? parsed.variantId : undefined
      const variantLabel = variantId
        ? variantLabelById.get(variantId) ?? entry.meta.variantLabel
        : undefined
      const badges: string[] = []
      if (parsed?.kind === 'base') badges.push('主图')
      else if (parsed?.kind === 'variant') badges.push(variantLabel || `变体 ${variantId}`)
      else if (parsed?.kind === 'reference') badges.push('参考图')
      return {
        id: common.id,
        slot: common.slot,
        number: common.number,
        label: common.label,
        createdAt: common.createdAt,
        starred: common.starred,
        isActive: common.isActive,
        ...(common.jobId ? { jobId: common.jobId } : {}),
        ...(common.chromaSource ? { chromaSource: common.chromaSource } : {}),
        ...(common.previewUrl ? { imageUrl: common.previewUrl, previewUrl: common.previewUrl } : {}),
        ...(entry.meta.interactionId ? { interactionId: entry.meta.interactionId } : {}),
        ...(variantId ? { variantId } : {}),
        ...(variantLabel ? { variantLabel } : {}),
        ...(badges.length > 0 ? { badges } : {}),
        meta: entry.meta,
      }
    })

    const activeVersions: PropActiveVersionMap = {
      ...(activeBaseEntry ? { base: activeBaseEntry.id } : {}),
      ...(activeRefEntry ? { reference: activeRefEntry.id } : {}),
      variants: activeVariantsMap,
    }

    const progress = summarizePropProgress({
      activeBaseVersionId: activeBaseEntry?.id ?? null,
      imageUrl: baseImageUrl,
      hasInspected: record.hasInspected,
      lastAudit: record.lastAudit,
      hasExported: record.hasExported,
      lastSyncedAt: record.lastSyncedAt,
    })

    return {
      version: 1,
      id: record.id,
      name: record.name,
      category: record.category,
      framing: record.framing,
      rarityHint: record.rarityHint,
      worldHeightRatio: record.worldHeightRatio,
      sheetCols: record.sheetCols,
      sheetRows: record.sheetRows,
      frameCount: record.frameCount,
      fps: record.fps,
      prompt: record.prompt,
      ...(record.paletteNote ? { paletteNote: record.paletteNote } : {}),
      stylePackId: record.stylePackId,
      perspective: record.perspective,
      isPixelStyle: record.isPixelStyle,
      file: baseFile,
      ...(baseImageUrl ? { imageUrl: baseImageUrl } : {}),
      activeBaseVersionId: activeBaseEntry?.id ?? null,
      ...(activeBaseEntry?.meta.chromaSource
        ? { chromaSource: activeBaseEntry.meta.chromaSource }
        : {}),
      activeReferenceVersionId: activeRefEntry?.id ?? null,
      ...(referenceImageUrl ? { referenceImageUrl } : {}),
      variants,
      lastAudit: record.lastAudit,
      hasInspected: record.hasInspected,
      hasExported: record.hasExported,
      ...(record.lastSyncedAt ? { lastSyncedAt: record.lastSyncedAt } : {}),
      ...(record.lastSyncedDir ? { lastSyncedDir: record.lastSyncedDir } : {}),
      lineage: record.lineage,
      progress,
      activeVersions,
      versions,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  const base = createAssetStoreBase<PersistedPropRecord, PropView>({
    kind: 'prop',
    rootDir,
    gameId: options.gameId,
    idPrefix: 'prop',
    entityLabel: '道具资产',
    dirErrorLabel: '道具目录路径',
    versionLimits: options.versionLimits,
    prepareRecordForWrite: (record) => ({
      ...record,
      version: 2,
      lineage: deduplicateLineage(record.lineage || []),
    }),
    onSyncedRecord: (record, { outputDir, syncedAt }) => ({
      ...record,
      hasExported: true,
      lastSyncedAt: syncedAt,
      lastSyncedDir: outputDir,
    }),
    readRecordFromDir,
    hydrateView,
  })

  const toSummary = (view: PropView): PropSummary => ({
    version: 1,
    id: view.id,
    name: view.name,
    category: view.category,
    framing: view.framing,
    rarityHint: view.rarityHint,
    worldHeightRatio: view.worldHeightRatio,
    sheetCols: view.sheetCols,
    sheetRows: view.sheetRows,
    frameCount: view.frameCount,
    fps: view.fps,
    prompt: view.prompt,
    ...(view.paletteNote ? { paletteNote: view.paletteNote } : {}),
    stylePackId: view.stylePackId,
    perspective: view.perspective,
    isPixelStyle: view.isPixelStyle,
    file: view.file,
    ...(view.imageUrl ? { imageUrl: view.imageUrl, previewUrl: view.imageUrl } : {}),
    activeBaseVersionId: view.activeBaseVersionId,
    ...(view.chromaSource ? { chromaSource: view.chromaSource } : {}),
    hasBase: Boolean(view.activeBaseVersionId && view.imageUrl),
    variantCount: view.variants.length,
    variants: view.variants,
    versionCount: view.versions.length,
    lastAudit: view.lastAudit,
    hasInspected: view.hasInspected,
    hasExported: view.hasExported,
    ...(view.lastSyncedAt ? { lastSyncedAt: view.lastSyncedAt } : {}),
    lineage: view.lineage,
    progress: view.progress,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  })

  // ============================================================================
  // Primary CRUD Operations
  // ============================================================================

  const list = (filter?: { category?: PropIconCategory }): PropSummary[] => {
    const out: PropSummary[] = []
    for (const dir of base.listAssetDirs()) {
      const rec = readRecordFromDir(dir)
      if (!rec) continue
      if (filter?.category && rec.category !== filter.category) continue
      out.push(toSummary(hydrateView(dir, rec)))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const create = (input: CreatePropAssetInput): PropView => {
    const category = normalizeCategory(input.category)
    const framing = normalizeFraming(input.framing, category)
    const { safeId, dir } = base.allocateUniqueDir(
      input.id ||
        `${category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
    )
    fs.mkdirSync(dir, { recursive: true })

    const now = new Date().toISOString()
    const record: PersistedPropRecord = {
      version: 2,
      id: safeId,
      name: input.name?.trim() || '新建道具图标',
      category,
      framing,
      rarityHint: normalizeRarity(input.rarityHint),
      worldHeightRatio: clampWorldHeightRatio(input.worldHeightRatio, category),
      sheetCols:
        category === 'vfx_sheet'
          ? Math.max(2, Math.min(16, Math.round(input.sheetCols || input.frameCount || 6)))
          : undefined,
      sheetRows:
        category === 'vfx_sheet'
          ? Math.max(1, Math.min(4, Math.round(input.sheetRows || 1)))
          : undefined,
      frameCount:
        category === 'vfx_sheet'
          ? Math.max(2, Math.min(16, Math.round(input.frameCount || input.sheetCols || 6)))
          : undefined,
      fps:
        category === 'vfx_sheet'
          ? Math.max(4, Math.min(24, Math.round(input.fps || 10)))
          : undefined,
      prompt: (input.prompt ?? '').trim(),
      paletteNote: input.paletteNote?.trim() || undefined,
      stylePackId: input.stylePackId ?? null,
      perspective: input.perspective || 'topdown_34',
      isPixelStyle: Boolean(input.isPixelStyle),
      variants: [],
      lastAudit: input.lastAudit ?? null,
      hasInspected: Boolean(input.lastAudit),
      hasExported: false,
      lineage: Array.isArray(input.lineage) ? deduplicateLineage(input.lineage) : [],
      createdAt: now,
      updatedAt: now,
    }

    const vStore = base.versionStoreForDir(dir)
    if (input.pngBuffer || input.imageDataUrl) {
      const pngBuffer = resolvePngBuffer({
        pngBuffer: input.pngBuffer,
        imageDataUrl: input.imageDataUrl,
      })
      vStore.add({
        slot: PROP_BASE_SLOT,
        label: input.imageLabel?.trim() || `初始主图 · ${record.name}`,
        files: {
          image: { filename: 'image.png', data: pngBuffer },
        },
        meta: {
          ...(input.chromaSource ? { chromaSource: input.chromaSource } : {}),
          ...(input.interactionId ? { interactionId: input.interactionId } : {}),
          ...(category === 'vfx_sheet'
            ? {
                cols: record.sheetCols,
                rows: record.sheetRows,
                frameCount: record.frameCount,
              }
            : {}),
        },
        jobId: input.jobId,
        activate: true,
        fallbackChroma: 'transparent',
      })
    }

    if (input.referencePngBuffer || input.referenceImageDataUrl) {
      const refBuf = resolvePngBuffer({
        pngBuffer: input.referencePngBuffer,
        imageDataUrl: input.referenceImageDataUrl,
      })
      vStore.add({
        slot: PROP_REFERENCE_SLOT,
        label: '参考图',
        files: {
          image: { filename: 'image.png', data: refBuf },
        },
        activate: true,
        fallbackChroma: 'transparent',
      })
    }

    const saved = base.writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const update = (id: string, patch: UpdatePropAssetPatch): PropView => {
    const { dir, record } = base.requireRecord(id)
    const nextCategory =
      patch.category !== undefined ? normalizeCategory(patch.category) : record.category
    const nextFraming =
      patch.framing !== undefined || patch.category !== undefined
        ? normalizeFraming(patch.framing ?? record.framing, nextCategory)
        : record.framing

    const merged: PersistedPropRecord = {
      ...record,
      name: patch.name !== undefined ? patch.name.trim() || record.name : record.name,
      category: nextCategory,
      framing: nextFraming,
      rarityHint:
        patch.rarityHint !== undefined ? normalizeRarity(patch.rarityHint) : record.rarityHint,
      prompt: patch.prompt !== undefined ? patch.prompt.trim() : record.prompt,
      paletteNote:
        patch.paletteNote !== undefined
          ? patch.paletteNote?.trim() || undefined
          : record.paletteNote,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : record.stylePackId,
      perspective: patch.perspective !== undefined ? patch.perspective : record.perspective,
      isPixelStyle: patch.isPixelStyle !== undefined ? patch.isPixelStyle : record.isPixelStyle,
      worldHeightRatio:
        patch.worldHeightRatio !== undefined
          ? clampWorldHeightRatio(patch.worldHeightRatio, nextCategory)
          : patch.category !== undefined
            ? clampWorldHeightRatio(record.worldHeightRatio, nextCategory)
            : record.worldHeightRatio,
      sheetCols:
        nextCategory === 'vfx_sheet'
          ? Math.max(
              2,
              Math.min(16, Math.round(patch.sheetCols ?? record.sheetCols ?? patch.frameCount ?? 6))
            )
          : undefined,
      sheetRows:
        nextCategory === 'vfx_sheet'
          ? Math.max(1, Math.min(4, Math.round(patch.sheetRows ?? record.sheetRows ?? 1)))
          : undefined,
      frameCount:
        nextCategory === 'vfx_sheet'
          ? Math.max(
              2,
              Math.min(16, Math.round(patch.frameCount ?? record.frameCount ?? patch.sheetCols ?? 6))
            )
          : undefined,
      fps:
        nextCategory === 'vfx_sheet'
          ? Math.max(4, Math.min(24, Math.round(patch.fps ?? record.fps ?? 10)))
          : undefined,
      lastAudit: patch.lastAudit !== undefined ? patch.lastAudit : record.lastAudit,
      hasInspected:
        patch.hasInspected !== undefined
          ? Boolean(patch.hasInspected)
          : patch.lastAudit
            ? true
            : record.hasInspected,
      hasExported:
        patch.hasExported !== undefined ? Boolean(patch.hasExported) : record.hasExported,
      lineage:
        patch.lineage !== undefined ? deduplicateLineage(patch.lineage) : record.lineage,
    }
    const saved = base.writeRecordToDir(dir, merged)
    return hydrateView(dir, saved)
  }

  const rename = (id: string, name: string): PropView => {
    const trimmed = name.trim()
    if (!trimmed) {
      throw new Error('道具名称不能为空。')
    }
    return update(id, { name: trimmed })
  }

  const deleteProp = (id: string): boolean => base.deleteAssetDir(id, 'propStore')

  // ============================================================================
  // Versioned Asset Writes (`base`, `reference`, `variant:<id>`)
  // ============================================================================

  const saveBaseVersion = (
    id: string,
    params: SavePropBaseVersionParams
  ): { view: PropView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const pngBuffer = resolvePngBuffer(params)
    const nextCategory =
      params.category !== undefined ? normalizeCategory(params.category) : record.category
    const nextFraming =
      params.framing !== undefined || params.category !== undefined
        ? normalizeFraming(params.framing ?? record.framing, nextCategory)
        : record.framing

    const nextSheetCols =
      nextCategory === 'vfx_sheet'
        ? Math.max(
            2,
            Math.min(16, Math.round(params.sheetCols ?? params.frameCount ?? record.sheetCols ?? 6))
          )
        : undefined
    const nextSheetRows =
      nextCategory === 'vfx_sheet'
        ? Math.max(1, Math.min(4, Math.round(params.sheetRows ?? record.sheetRows ?? 1)))
        : undefined
    const nextFrameCount =
      nextCategory === 'vfx_sheet'
        ? Math.max(
            2,
            Math.min(16, Math.round(params.frameCount ?? params.sheetCols ?? record.frameCount ?? 6))
          )
        : undefined
    const nextFps =
      nextCategory === 'vfx_sheet'
        ? Math.max(4, Math.min(24, Math.round(params.fps ?? record.fps ?? 10)))
        : undefined

    const vStore = base.versionStoreForDir(dir)
    const version = vStore.add({
      slot: PROP_BASE_SLOT,
      label: params.label?.trim() || `主图 · ${record.name}`,
      files: {
        image: { filename: 'image.png', data: pngBuffer },
      },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        ...(nextCategory === 'vfx_sheet'
          ? {
              cols: nextSheetCols,
              rows: nextSheetRows,
              frameCount: nextFrameCount,
            }
          : {}),
        ...(params.extraMeta || nextCategory === 'vfx_sheet'
          ? {
              extra: {
                ...(params.extraMeta || {}),
                ...(nextCategory === 'vfx_sheet'
                  ? {
                      sheetCols: nextSheetCols,
                      sheetRows: nextSheetRows,
                      frameCount: nextFrameCount,
                      fps: nextFps,
                    }
                  : {}),
              },
            }
          : {}),
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })

    const saved = base.writeRecordToDir(dir, {
      ...record,
      category: nextCategory,
      framing: nextFraming,
      ...(params.rarityHint !== undefined ? { rarityHint: normalizeRarity(params.rarityHint) } : {}),
      ...(params.worldHeightRatio !== undefined
        ? { worldHeightRatio: clampWorldHeightRatio(params.worldHeightRatio, nextCategory) }
        : {}),
      ...(params.prompt !== undefined ? { prompt: params.prompt.trim() } : {}),
      ...(params.paletteNote !== undefined
        ? { paletteNote: params.paletteNote.trim() || undefined }
        : {}),
      sheetCols: nextSheetCols,
      sheetRows: nextSheetRows,
      frameCount: nextFrameCount,
      fps: nextFps,
    })

    return { view: hydrateView(dir, saved), version }
  }

  const saveReferenceVersion = (
    id: string,
    params: SavePropReferenceVersionParams
  ): { view: PropView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const pngBuffer = resolvePngBuffer(params)
    const version = base.versionStoreForDir(dir).add({
      slot: PROP_REFERENCE_SLOT,
      label: params.label?.trim() || '上传参考图',
      files: {
        image: { filename: 'image.png', data: pngBuffer },
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: 'transparent',
    })
    const saved = base.writeRecordToDir(dir, record)
    return { view: hydrateView(dir, saved), version }
  }

  const saveVariantVersion = (
    id: string,
    params: SavePropVariantVersionParams
  ): { view: PropView; variant: PropVariantView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const pngBuffer = resolvePngBuffer(params)
    const now = new Date().toISOString()

    const requestedId = params.variantId ? sanitizePropVariantId(params.variantId) : null
    const existingMeta = requestedId
      ? record.variants.find((v) => v.id === requestedId || v.id === params.variantId)
      : undefined

    let variantId: string
    if (existingMeta) {
      variantId = existingMeta.id
    } else if (requestedId) {
      variantId = requestedId
    } else {
      const baseVarId = sanitizePropVariantId(
        `var_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
      )
      variantId = baseVarId
      let suffix = 2
      const used = new Set(record.variants.map((v) => v.id))
      while (used.has(variantId)) {
        variantId = `${baseVarId}_${suffix++}`
      }
    }

    const label = params.label?.trim() || existingMeta?.label || '交互状态变体'
    const prompt = params.prompt !== undefined ? params.prompt.trim() : existingMeta?.prompt || ''
    const slot = propVariantSlot(variantId)

    const version = base.versionStoreForDir(dir).add({
      slot,
      label: params.versionLabel?.trim() || label,
      files: {
        image: { filename: 'image.png', data: pngBuffer },
      },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        variantId,
        variantLabel: label,
        variantPrompt: prompt,
        ...(params.extraMeta ? { extra: params.extraMeta } : {}),
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })

    const nextMeta: PersistedPropVariantMeta = {
      id: variantId,
      label,
      prompt,
      createdAt: existingMeta?.createdAt || now,
      updatedAt: now,
    }
    const nextVariants = existingMeta
      ? record.variants.map((v) => (v.id === variantId ? nextMeta : v))
      : [...record.variants, nextMeta]

    const saved = base.writeRecordToDir(dir, {
      ...record,
      variants: nextVariants,
    })
    const view = hydrateView(dir, saved)
    const variant = view.variants.find((v) => v.id === variantId)!
    return { view, variant, version }
  }

  const deleteVariant = (id: string, variantId: string): PropView => {
    const { dir, record } = base.requireRecord(id)
    const safeVarId = sanitizePropVariantId(variantId)
    const target = record.variants.find((v) => v.id === safeVarId || v.id === variantId)
    base.versionStoreForDir(dir).removeSlot(propVariantSlot(target ? target.id : safeVarId))
    const saved = base.writeRecordToDir(dir, {
      ...record,
      variants: record.variants.filter((v) => v.id !== safeVarId && v.id !== variantId),
    })
    return hydrateView(dir, saved)
  }

  const activateVersion = (id: string, versionId: string): PropView => {
    const { dir, record } = base.requireRecord(id)
    const entry = base.versionStoreForDir(dir).activate(versionId)
    const parsed = parsePropSlot(entry.slot)
    const now = new Date().toISOString()

    const nextRecord: PersistedPropRecord = { ...record }
    if (parsed?.kind === 'base' && nextRecord.category === 'vfx_sheet') {
      const extra = entry.meta.extra || {}
      if (typeof entry.meta.cols === 'number') nextRecord.sheetCols = entry.meta.cols
      if (typeof entry.meta.rows === 'number') nextRecord.sheetRows = entry.meta.rows
      if (typeof entry.meta.frameCount === 'number') nextRecord.frameCount = entry.meta.frameCount
      if (typeof extra.fps === 'number') nextRecord.fps = extra.fps
    } else if (parsed?.kind === 'variant') {
      if (!nextRecord.variants.some((v) => v.id === parsed.variantId)) {
        nextRecord.variants = [
          ...nextRecord.variants,
          {
            id: parsed.variantId,
            label: entry.meta.variantLabel || entry.label || '状态变体',
            prompt: entry.meta.variantPrompt || '',
            createdAt: entry.createdAt,
            updatedAt: now,
          },
        ]
      }
    }

    const saved = base.writeRecordToDir(dir, nextRecord)
    return hydrateView(dir, saved)
  }

  const syncBatchExport = (
    params: PropSyncExportParams & { propIds?: string[] }
  ): SyncExportResult => {
    return syncFilesToDisk({
      targetDir: params.targetDir,
      createSubfolder: params.createSubfolder,
      subfolderSlug: params.subfolderSlug || 'props_atlas',
      files: params.files,
      onSynced: ({ outputDir, syncedAt }) => {
        const ids = Array.isArray(params.propIds) ? params.propIds : []
        for (const propId of ids) {
          try {
            const { dir } = base.getAssetDir(propId)
            const latest = readRecordFromDir(dir)
            if (latest) {
              base.writeRecordToDir(dir, {
                ...latest,
                hasExported: true,
                lastSyncedAt: syncedAt,
                lastSyncedDir: outputDir,
              })
            }
          } catch {
            // Skip invalid/missing IDs in batch metadata update
          }
        }
      },
    })
  }

  return {
    list,
    getView: base.getView,
    create,
    update,
    rename,
    deleteProp,
    saveBaseVersion,
    saveReferenceVersion,
    saveVariantVersion,
    deleteVariant,
    activateVersion,
    starVersion: base.starVersion,
    deleteVersion: base.deleteVersion,
    countSlotVersions: (id: string, slot: PropSlot) => base.countSlotVersions(id, slot),
    getVersionStore: base.getVersionStore,
    resolveAssetFile: base.resolveAssetFile,
    resolveActiveFile: (id: string, slot: PropSlot, fileKey = 'image') =>
      base.resolveActiveFile(id, slot, fileKey),
    readActiveFileBuffer: (id: string, slot: PropSlot, fileKey = 'image') =>
      base.readActiveFileBuffer(id, slot, fileKey),
    readActiveFileDataUrl: (id: string, slot: PropSlot, fileKey = 'image') =>
      base.readActiveFileDataUrl(id, slot, fileKey),
    resolveVersionFileBuffer: base.resolveVersionFileBuffer,
    syncExport: (id: string, params: PropSyncExportParams) => base.syncExport(id, params),
    syncBatchExport,
  }
}

export type PropStore = ReturnType<typeof createPropStore>
