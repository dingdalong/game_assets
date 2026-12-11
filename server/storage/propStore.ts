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
import { buildImmutableAssetUrl } from '../../shared/character.js'
import type { PropProgress } from '../../shared/pipelines.js'
import type {
  AssetChromaSource,
  AssetKind,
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
import { syncFilesToDisk } from './syncExport.js'
import { createVersionStore, type VersionStore } from './versionStore.js'

const DEFAULT_PROPS_DIR = path.join(process.cwd(), 'props')
const DEFAULT_GAMES_DIR = path.join(process.cwd(), 'games')
const ASSET_MANIFEST_FILE = 'asset.json'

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

function assertSafeLookupId(raw: string): string {
  const trimmed = String(raw || '').trim()
  if (hasUnsafeRawId(trimmed)) {
    throw new Error('非法道具目录路径，已拒绝操作。')
  }
  return trimmed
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

function deduplicateLineage(entries: readonly AssetLineageEntry[]): AssetLineageEntry[] {
  const seen = new Set<string>()
  const out: AssetLineageEntry[] = []
  for (const entry of entries) {
    if (!entry?.ref?.kind || !entry?.ref?.id) continue
    const key = `${entry.ref.kind}:${entry.ref.id}:${entry.ref.slot ?? ''}:${entry.relation}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      ref: {
        kind: entry.ref.kind,
        id: entry.ref.id,
        ...(entry.ref.slot ? { slot: entry.ref.slot } : {}),
      },
      relation: entry.relation,
      ...(entry.label ? { label: entry.label } : {}),
    })
  }
  return out
}

function resolvePngBuffer(input: { pngBuffer?: Buffer; imageDataUrl?: string }): Buffer {
  if (input.pngBuffer && Buffer.isBuffer(input.pngBuffer) && input.pngBuffer.length > 0) {
    return input.pngBuffer
  }
  if (input.imageDataUrl && input.imageDataUrl.trim()) {
    const decoded = decodeDataUrl(input.imageDataUrl)
    if (decoded.length > 0) return decoded
  }
  throw new Error('缺少有效的图像数据。')
}

// ============================================================================
// Prop Store Factory
// ============================================================================

export function createPropStore(
  rootDir = DEFAULT_PROPS_DIR,
  options: PropStoreOptions = {}
) {
  const resolvedRoot = path.resolve(rootDir)
  const gameId = options.gameId

  const ensureRoot = () => {
    fs.mkdirSync(resolvedRoot, { recursive: true })
  }

  const getPropDirForCreate = (rawId: string): { safeId: string; dir: string } => {
    const safeId = sanitizePropId(rawId)
    const dir = assertInsideDir(resolvedRoot, path.join(resolvedRoot, safeId), {
      errorMessage: '非法道具目录路径，已拒绝操作。',
    })
    return { safeId, dir }
  }

  const getPropDirForLookup = (rawId: string): { safeId: string; dir: string } => {
    const safeRaw = assertSafeLookupId(rawId)
    const safeId = sanitizePropId(safeRaw)
    const dir = assertInsideDir(resolvedRoot, path.join(resolvedRoot, safeId), {
      errorMessage: '非法道具目录路径，已拒绝操作。',
    })
    return { safeId, dir }
  }

  const manifestPathFor = (dir: string) => path.join(dir, ASSET_MANIFEST_FILE)

  const versionStoreForDir = (dir: string): VersionStore<VersionMeta> =>
    createVersionStore<VersionMeta>(dir, { limits: options.versionLimits })

  const assetUrl = (propId: string, versionId: string, relPath: string): string =>
    buildImmutableAssetUrl(gameId, 'prop', propId, versionId, relPath)

  const readRecordFromDir = (dir: string): PersistedPropRecord | null => {
    const mPath = manifestPathFor(dir)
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
            .map((v) => {
              const varId = sanitizePropVariantId(String(v.id || 'var'))
              return {
                id: varId,
                label: String(v.label || '状态变体'),
                prompt: String(v.prompt || ''),
                createdAt: String(v.createdAt || now),
                updatedAt: String(v.updatedAt || v.createdAt || now),
              }
            })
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

  const writeRecordToDir = (dir: string, record: PersistedPropRecord): PersistedPropRecord => {
    const next: PersistedPropRecord = {
      ...record,
      version: 2,
      lineage: deduplicateLineage(record.lineage || []),
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(manifestPathFor(dir), next)
    return next
  }

  const requireRecord = (
    id: string
  ): { safeId: string; dir: string; record: PersistedPropRecord } => {
    ensureRoot()
    const { safeId, dir } = getPropDirForLookup(id)
    const record = readRecordFromDir(dir)
    if (!record) {
      throw new Error(`道具资产 "${id}" 不存在。`)
    }
    return { safeId, dir, record }
  }

  const hydrateView = (dir: string, record: PersistedPropRecord): PropView => {
    const vStore = versionStoreForDir(dir)
    const activeMap = vStore.getActiveMap()
    const entries = vStore.list()

    const activeBaseEntry = vStore.active(PROP_BASE_SLOT)
    const activeBaseRel =
      activeBaseEntry?.files.image ||
      (activeBaseEntry ? Object.values(activeBaseEntry.files)[0] : undefined)
    const baseFile = activeBaseEntry && activeBaseRel ? `v/${activeBaseEntry.id}/${activeBaseRel}` : ''
    const baseImageUrl =
      activeBaseEntry && activeBaseRel
        ? assetUrl(record.id, activeBaseEntry.id, activeBaseRel)
        : undefined

    const activeRefEntry = vStore.active(PROP_REFERENCE_SLOT)
    const activeRefRel =
      activeRefEntry?.files.image ||
      (activeRefEntry ? Object.values(activeRefEntry.files)[0] : undefined)
    const referenceImageUrl =
      activeRefEntry && activeRefRel
        ? assetUrl(record.id, activeRefEntry.id, activeRefRel)
        : undefined

    const variantLabelById = new Map<string, string>()
    for (const v of record.variants) {
      variantLabelById.set(v.id, v.label)
    }

    const activeVariantsMap: Record<string, string> = {}
    const variants: PropVariantView[] = record.variants.map((vMeta) => {
      const slot = propVariantSlot(vMeta.id)
      const slotVersions = entries.filter((e) => e.slot === slot)
      const activeVarEntry = vStore.active(slot)
      const varRel =
        activeVarEntry?.files.image ||
        (activeVarEntry ? Object.values(activeVarEntry.files)[0] : undefined)
      if (activeVarEntry) {
        activeVariantsMap[vMeta.id] = activeVarEntry.id
      }
      return {
        id: vMeta.id,
        label: vMeta.label,
        prompt: vMeta.prompt,
        file: activeVarEntry && varRel ? `v/${activeVarEntry.id}/${varRel}` : '',
        ...(activeVarEntry && varRel
          ? { imageUrl: assetUrl(record.id, activeVarEntry.id, varRel) }
          : {}),
        slot,
        versionId: activeVarEntry?.id ?? null,
        ...(activeVarEntry?.meta.chromaSource
          ? { chromaSource: activeVarEntry.meta.chromaSource }
          : {}),
        versionCount: slotVersions.length,
        createdAt: vMeta.createdAt,
        updatedAt: vMeta.updatedAt,
      }
    })

    const versions: PropVersionInfo[] = entries.map((entry) => {
      const parsed = parsePropSlot(entry.slot)
      const isActive = activeMap[entry.slot] === entry.id
      const imgFile = entry.files.image || Object.values(entry.files)[0]
      const imageUrl = imgFile ? assetUrl(record.id, entry.id, imgFile) : undefined
      const variantId = parsed?.kind === 'variant' ? parsed.variantId : undefined
      const variantLabel = variantId
        ? variantLabelById.get(variantId) ?? entry.meta.variantLabel
        : undefined
      const badges: string[] = []
      if (parsed?.kind === 'base') badges.push('主图')
      else if (parsed?.kind === 'variant') badges.push(variantLabel || `变体 ${variantId}`)
      else if (parsed?.kind === 'reference') badges.push('参考图')
      return {
        id: entry.id,
        slot: entry.slot,
        number: entry.number,
        label: entry.label,
        createdAt: entry.createdAt,
        starred: entry.starred,
        isActive,
        ...(entry.jobId ? { jobId: entry.jobId } : {}),
        ...(entry.meta.chromaSource ? { chromaSource: entry.meta.chromaSource } : {}),
        ...(imageUrl ? { imageUrl, previewUrl: imageUrl } : {}),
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
    ensureRoot()
    const entries = fs.readdirSync(resolvedRoot, { withFileTypes: true })
    const out: PropSummary[] = []
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue
      const dir = path.join(resolvedRoot, ent.name)
      const rec = readRecordFromDir(dir)
      if (!rec) continue
      if (filter?.category && rec.category !== filter.category) continue
      out.push(toSummary(hydrateView(dir, rec)))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const getView = (id: string): PropView | null => {
    try {
      const { dir } = getPropDirForLookup(id)
      const rec = readRecordFromDir(dir)
      if (!rec) return null
      return hydrateView(dir, rec)
    } catch {
      return null
    }
  }

  const create = (input: CreatePropAssetInput): PropView => {
    ensureRoot()
    const category = normalizeCategory(input.category)
    const framing = normalizeFraming(input.framing, category)
    const baseId = sanitizePropId(
      input.id ||
        `${category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
    )
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(resolvedRoot, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    const { safeId, dir } = getPropDirForCreate(candidate)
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

    const vStore = versionStoreForDir(dir)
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

    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const update = (id: string, patch: UpdatePropAssetPatch): PropView => {
    const { dir, record } = requireRecord(id)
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
    const saved = writeRecordToDir(dir, merged)
    return hydrateView(dir, saved)
  }

  const rename = (id: string, name: string): PropView => {
    const trimmed = name.trim()
    if (!trimmed) {
      throw new Error('道具名称不能为空。')
    }
    return update(id, { name: trimmed })
  }

  const deleteProp = (id: string): boolean => {
    try {
      const { dir } = getPropDirForLookup(id)
      if (!fs.existsSync(dir)) return false
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  // ============================================================================
  // Versioned Asset Writes (`base`, `reference`, `variant:<id>`)
  // ============================================================================

  const saveBaseVersion = (
    id: string,
    params: SavePropBaseVersionParams
  ): { view: PropView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = requireRecord(id)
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

    const vStore = versionStoreForDir(dir)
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

    const saved = writeRecordToDir(dir, {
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
    const { dir, record } = requireRecord(id)
    const pngBuffer = resolvePngBuffer(params)
    const vStore = versionStoreForDir(dir)
    const version = vStore.add({
      slot: PROP_REFERENCE_SLOT,
      label: params.label?.trim() || '上传参考图',
      files: {
        image: { filename: 'image.png', data: pngBuffer },
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: 'transparent',
    })
    const saved = writeRecordToDir(dir, record)
    return { view: hydrateView(dir, saved), version }
  }

  const saveVariantVersion = (
    id: string,
    params: SavePropVariantVersionParams
  ): { view: PropView; variant: PropVariantView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = requireRecord(id)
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

    const vStore = versionStoreForDir(dir)
    const version = vStore.add({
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

    const saved = writeRecordToDir(dir, {
      ...record,
      variants: nextVariants,
    })
    const view = hydrateView(dir, saved)
    const variant = view.variants.find((v) => v.id === variantId)!
    return { view, variant, version }
  }

  const deleteVariant = (id: string, variantId: string): PropView => {
    const { dir, record } = requireRecord(id)
    const safeVarId = sanitizePropVariantId(variantId)
    const target = record.variants.find((v) => v.id === safeVarId || v.id === variantId)
    const vStore = versionStoreForDir(dir)
    if (target) {
      vStore.removeSlot(propVariantSlot(target.id))
    } else {
      vStore.removeSlot(propVariantSlot(safeVarId))
    }
    const saved = writeRecordToDir(dir, {
      ...record,
      variants: record.variants.filter((v) => v.id !== safeVarId && v.id !== variantId),
    })
    return hydrateView(dir, saved)
  }

  // ============================================================================
  // Lineage Management
  // ============================================================================

  const addLineage = (id: string, entry: AssetLineageEntry): PropView => {
    const { dir, record } = requireRecord(id)
    const saved = writeRecordToDir(dir, {
      ...record,
      lineage: deduplicateLineage([...record.lineage, entry]),
    })
    return hydrateView(dir, saved)
  }

  const removeLineage = (
    id: string,
    predicate: { kind: AssetKind; id: string; slot?: string; relation?: string }
  ): PropView => {
    const { dir, record } = requireRecord(id)
    const nextLineage = record.lineage.filter((item) => {
      if (item.ref.kind !== predicate.kind || item.ref.id !== predicate.id) return true
      if (predicate.slot && item.ref.slot !== predicate.slot) return true
      if (predicate.relation && item.relation !== predicate.relation) return true
      return false
    })
    const saved = writeRecordToDir(dir, { ...record, lineage: nextLineage })
    return hydrateView(dir, saved)
  }

  // ============================================================================
  // Version Management (`activateVersion` / `starVersion` / `deleteVersion`)
  // ============================================================================

  const activateVersion = (id: string, versionId: string): PropView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    const entry = vStore.activate(versionId)
    const parsed = parsePropSlot(entry.slot)
    const now = new Date().toISOString()

    let nextRecord: PersistedPropRecord = { ...record }
    if (parsed?.kind === 'base' && nextRecord.category === 'vfx_sheet') {
      const extra = entry.meta.extra || {}
      if (typeof entry.meta.cols === 'number') nextRecord.sheetCols = entry.meta.cols
      if (typeof entry.meta.rows === 'number') nextRecord.sheetRows = entry.meta.rows
      if (typeof entry.meta.frameCount === 'number') nextRecord.frameCount = entry.meta.frameCount
      if (typeof extra.fps === 'number') nextRecord.fps = extra.fps
    } else if (parsed?.kind === 'variant') {
      const exists = nextRecord.variants.some((v) => v.id === parsed.variantId)
      if (!exists) {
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

    const saved = writeRecordToDir(dir, nextRecord)
    return hydrateView(dir, saved)
  }

  const starVersion = (id: string, versionId: string, starred?: boolean): PropView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    vStore.star(versionId, starred)
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const deleteVersion = (id: string, versionId: string): PropView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    vStore.remove(versionId)
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const countSlotVersions = (id: string, slot: PropSlot): number => {
    try {
      const { dir } = getPropDirForLookup(id)
      if (!fs.existsSync(manifestPathFor(dir))) return 0
      return versionStoreForDir(dir).list(slot).length
    } catch {
      return 0
    }
  }

  const restorePreviousSlotVersion = (id: string, slot: PropSlot): PropView | null => {
    try {
      const { dir, record } = requireRecord(id)
      const vStore = versionStoreForDir(dir)
      const listInSlot = vStore.list(slot)
      if (listInSlot.length < 2) return null
      const activeId = vStore.getActiveMap()[slot]
      const target = listInSlot.find((e) => e.id !== activeId)
      if (!target) return null
      return activateVersion(record.id, target.id)
    } catch {
      return null
    }
  }

  // ============================================================================
  // File Resolution & Buffer Reads
  // ============================================================================

  const getVersionStore = (id: string): VersionStore<VersionMeta> | null => {
    try {
      const { dir } = getPropDirForLookup(id)
      if (!fs.existsSync(manifestPathFor(dir))) return null
      return versionStoreForDir(dir)
    } catch {
      return null
    }
  }

  const resolveAssetFile = (
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null => {
    const vStore = getVersionStore(id)
    if (!vStore) return null
    return vStore.resolveFile(versionId, relPath)
  }

  const resolveActiveFile = (
    id: string,
    slot: PropSlot,
    fileKey = 'image'
  ): {
    versionId: string
    absPath: string
    mimeType: string
    entry: VersionEntry<VersionMeta>
  } | null => {
    const vStore = getVersionStore(id)
    if (!vStore) return null
    const entry = vStore.active(slot)
    if (!entry) return null
    const relPath = entry.files[fileKey] || entry.files.image || Object.values(entry.files)[0]
    if (!relPath) return null
    const resolved = vStore.resolveFile(entry.id, relPath)
    if (!resolved) return null
    return {
      versionId: entry.id,
      absPath: resolved.absPath,
      mimeType: resolved.mimeType,
      entry,
    }
  }

  const readActiveFileBuffer = (
    id: string,
    slot: PropSlot,
    fileKey = 'image'
  ): {
    versionId: string
    buffer: Buffer
    mimeType: string
    entry: VersionEntry<VersionMeta>
  } | null => {
    const resolved = resolveActiveFile(id, slot, fileKey)
    if (!resolved) return null
    return {
      versionId: resolved.versionId,
      buffer: fs.readFileSync(resolved.absPath),
      mimeType: resolved.mimeType,
      entry: resolved.entry,
    }
  }

  const readActiveFileDataUrl = (
    id: string,
    slot: PropSlot,
    fileKey = 'image'
  ): string | null => {
    const read = readActiveFileBuffer(id, slot, fileKey)
    if (!read) return null
    return `data:${read.mimeType};base64,${read.buffer.toString('base64')}`
  }

  const resolveVersionFileBuffer = (
    id: string,
    versionId: string,
    relPath: string
  ): { buffer: Buffer; mimeType: string } | null => {
    const resolved = resolveAssetFile(id, versionId, relPath)
    if (!resolved) return null
    return {
      buffer: fs.readFileSync(resolved.absPath),
      mimeType: resolved.mimeType,
    }
  }

  // ============================================================================
  // Sync Export (`syncExport.ts`)
  // ============================================================================

  const syncExport = (id: string, params: PropSyncExportParams): SyncExportResult => {
    const { dir, record } = requireRecord(id)
    return syncFilesToDisk({
      targetDir: params.targetDir,
      createSubfolder: params.createSubfolder,
      subfolderSlug: params.subfolderSlug || record.name || record.id,
      files: params.files,
      onSynced: ({ outputDir, syncedAt }) => {
        const latest = readRecordFromDir(dir)
        if (latest) {
          writeRecordToDir(dir, {
            ...latest,
            hasExported: true,
            lastSyncedAt: syncedAt,
            lastSyncedDir: outputDir,
          })
        }
      },
    })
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
            const { dir } = getPropDirForLookup(propId)
            const latest = readRecordFromDir(dir)
            if (latest) {
              writeRecordToDir(dir, {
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

  // ============================================================================
  // Compatible Transition Helpers (for `gameProjectStore` / `bundleRoutes` until Phase 5)
  // ============================================================================

  const mapLegacyRelPathToSlot = (dir: string, relPath: string): PropSlot | null => {
    const clean = relPath.replace(/^\/+/, '').replace(/\\/g, '/')
    if (clean.includes('..') || clean.includes('\0')) return null
    if (clean.startsWith('v/')) {
      const parts = clean.split('/')
      const versionId = parts[1]
      if (!versionId) return null
      const entry = versionStoreForDir(dir).get(versionId)
      if (!entry) return null
      return entry.slot as PropSlot
    }
    if (clean === 'base.png' || clean === PROP_BASE_SLOT) return PROP_BASE_SLOT
    if (clean === 'reference.png' || clean === PROP_REFERENCE_SLOT) return PROP_REFERENCE_SLOT
    const varMatch = clean.match(/^variants\/([^/]+)\.png$/)
    if (varMatch) return propVariantSlot(varMatch[1])
    if (clean.startsWith('variant:')) return propVariantSlot(clean.slice('variant:'.length))
    return null
  }

  const resolveAssetPath = (id: string, relPath: string): string | null => {
    try {
      if (!relPath || relPath.includes('..') || relPath.includes('\\') || relPath.includes('\0')) {
        return null
      }
      const { dir } = getPropDirForLookup(id)
      const record = readRecordFromDir(dir)
      if (!record) return null
      const clean = relPath.replace(/^\/+/, '')

      if (clean.startsWith('v/')) {
        const slashIdx = clean.indexOf('/', 2)
        if (slashIdx <= 2) return null
        const versionId = clean.slice(2, slashIdx)
        const innerRel = clean.slice(slashIdx + 1)
        const resolved = versionStoreForDir(dir).resolveFile(versionId, innerRel)
        return resolved ? resolved.absPath : null
      }

      const slot = mapLegacyRelPathToSlot(dir, clean)
      if (!slot) return null
      return resolveActiveFile(record.id, slot)?.absPath ?? null
    } catch {
      return null
    }
  }

  const readBaseImageDataUrl = (id: string): string | null =>
    readActiveFileDataUrl(id, PROP_BASE_SLOT)

  const replacePropImage = (
    id: string,
    imageDataUrl: string,
    label = '超分/覆盖道具主图'
  ): PropView => {
    return saveBaseVersion(id, { imageDataUrl, label }).view
  }

  const replaceVariantImage = (
    id: string,
    variantId: string,
    imageDataUrl: string,
    label = '超分/覆盖变体图'
  ): PropView => {
    const existing = getView(id)
    if (!existing) throw new Error('道具资产不存在')
    const target = existing.variants.find((v) => v.id === variantId)
    if (!target) throw new Error('道具变体不存在')
    return saveVariantVersion(id, {
      variantId: target.id,
      label: target.label,
      prompt: target.prompt,
      imageDataUrl,
      versionLabel: label,
    }).view
  }

  const addVariant = (
    id: string,
    params: { label: string; prompt: string; imageDataUrl: string }
  ): PropView => {
    return saveVariantVersion(id, {
      label: params.label,
      prompt: params.prompt,
      imageDataUrl: params.imageDataUrl,
    }).view
  }

  const countPropSnapshots = (id: string, targetFile = 'base.png'): number => {
    try {
      const { dir } = getPropDirForLookup(id)
      if (!fs.existsSync(manifestPathFor(dir))) return 0
      const slot = mapLegacyRelPathToSlot(dir, targetFile)
      if (!slot) return 0
      return versionStoreForDir(dir).list(slot).length
    } catch {
      return 0
    }
  }

  const restorePropSnapshot = (id: string, targetFile = 'base.png'): PropView | null => {
    try {
      const { dir, record } = requireRecord(id)
      const slot = mapLegacyRelPathToSlot(dir, targetFile)
      if (!slot) return null
      return restorePreviousSlotVersion(record.id, slot)
    } catch {
      return null
    }
  }

  return {
    // Primary Phase 4 API
    list,
    getView,
    create,
    update,
    rename,
    deleteProp,
    saveBaseVersion,
    saveReferenceVersion,
    saveVariantVersion,
    deleteVariant,
    addLineage,
    removeLineage,
    activateVersion,
    starVersion,
    deleteVersion,
    countSlotVersions,
    restorePreviousSlotVersion,
    getVersionStore,
    resolveAssetFile,
    resolveActiveFile,
    readActiveFileBuffer,
    readActiveFileDataUrl,
    resolveVersionFileBuffer,
    syncExport,
    syncBatchExport,

    // Compatible aliases & transition helpers
    listProps: list,
    loadProp: getView,
    createProp: create,
    updateProp: update,
    replacePropImage,
    replaceVariantImage,
    countPropSnapshots,
    restorePropSnapshot,
    addVariant,
    resolveAssetPath,
    readBaseImageDataUrl,
  }
}

export type PropStore = ReturnType<typeof createPropStore>

export const propStore = createPropStore()

// ============================================================================
// Asset Registry Entry Export (for `server/assets/registry.ts`)
// ============================================================================

function getPropStoreForAssetContext(ctx: AssetScopeContext): PropStore {
  if (ctx.scope.kind !== 'game') {
    throw new Error('道具资产必须指定游戏项目作用域（gameId）。')
  }
  const gamesRoot = path.resolve(ctx.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const safeGameId = sanitizeId(ctx.scope.gameId, 'game', 48)
  const gameDir = assertInsideDir(gamesRoot, path.join(gamesRoot, safeGameId), {
    errorMessage: '非法游戏项目目录路径。',
  })
  const propsDir = assertInsideDir(gameDir, path.join(gameDir, 'props'), {
    errorMessage: '非法道具目录路径。',
  })
  return createPropStore(propsDir, { gameId: safeGameId })
}

export function createPropAssetRegistryEntry(): AssetRegistryEntry {
  return {
    kind: 'prop',
    workshop: 'prop',
    label: '道具与图标',
    scopeKind: 'game',
    primarySlot: PROP_BASE_SLOT,
    exportSlots: [PROP_BASE_SLOT],
    store: {
      list(ctx): AssetListSummary[] {
        const store = getPropStoreForAssetContext(ctx)
        return store.list().map((summary) => ({
          id: summary.id,
          name: summary.name,
          updatedAt: summary.updatedAt,
          previewUrl: summary.previewUrl,
          lineage: summary.lineage || [],
        }))
      },
      exists(ctx, id) {
        if (hasUnsafeRawId(id)) return false
        return Boolean(getPropStoreForAssetContext(ctx).getView(id))
      },
      rename(ctx, id, name) {
        return getPropStoreForAssetContext(ctx).rename(id, name)
      },
      remove(ctx, id) {
        return getPropStoreForAssetContext(ctx).deleteProp(id)
      },
      resolveVersionFile(ctx, id, versionId, relPath) {
        return getPropStoreForAssetContext(ctx).resolveAssetFile(id, versionId, relPath)
      },
      getVersionStore(ctx, id) {
        return getPropStoreForAssetContext(ctx).getVersionStore(id)
      },
    },
  }
}

export const propAssetRegistryEntry: AssetRegistryEntry = createPropAssetRegistryEntry()
