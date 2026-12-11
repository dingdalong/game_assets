/**
 * Folder-based local Modular Character Asset store (`games/<gameId>/modular/`),
 * backed by the unified `versionStore` (`v/<versionId>/image.png` + `chromaSource`)
 * and cross-asset `lineage` metadata for generic registry delete protection.
 *
 * Disk layout:
 * - `<modularRoot>/bodies/<id>/asset.json`, `versions.json`, `v/<versionId>/...`
 * - `<modularRoot>/parts/<id>/asset.json`, `versions.json`, `v/<versionId>/...`
 * - `<modularRoot>/composites/<id>/asset.json`, `versions.json`, `v/<versionId>/...`
 *
 * Asset IDs are kept unique across all three sub-kinds so immutable URLs
 * (`/api/assets/modular/<id>/v/<versionId>/<relPath>?gameId=<gameId>`) and
 * registry lookups resolve unambiguously.
 */

import fs from 'node:fs'
import path from 'node:path'
import { buildImmutableAssetUrl } from '../../shared/character.js'
import type { ModularProgress } from '../../shared/pipelines.js'
import {
  defaultScaleClassForBodyType,
  MODULAR_PART_SLOTS,
  type AssetChromaSource,
  type AssetLineageEntry,
  type CharacterBible,
  type CharacterScaleClass,
  type ChromaKeyColor,
  type ModularBaseBody,
  type ModularBodyType,
  type ModularComposeMode,
  type ModularCompositeRecord,
  type ModularEquipmentPart,
  type ModularFusionAudit,
  type ModularPartSlot,
  type ModularRecipe,
  type VersionEntry,
  type VersionMeta,
} from '../../shared/types.js'
import { buildCommonVersionInfo, pickPrimaryVersionFile } from './assetStoreBase.js'
import {
  assertInsideDir,
  assertSafeResourceId,
  atomicWriteJson,
  deduplicateLineage,
  sanitizeId,
} from './fsUtils.js'
import { createVersionStore, type VersionStore } from './versionStore.js'

const DEFAULT_MODULAR_DIR = path.join(process.cwd(), 'modular')
const VALID_SLOTS = new Set<string>(MODULAR_PART_SLOTS)
const ASSET_MANIFEST_FILE = 'asset.json'

export const MODULAR_IMAGE_SLOT = 'image'
export const MODULAR_REFERENCE_SLOT = 'reference'

export type ModularAssetSubKind = 'body' | 'part' | 'composite'
export type ModularAssetDirKind = 'bodies' | 'parts' | 'composites'

export interface ModularVersionInfo {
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
}

export interface ModularBaseBodyView extends ModularBaseBody {
  subKind: 'body'
  activeVersionId: string | null
  chromaSource?: AssetChromaSource
  referenceImageUrl?: string
  versionCount: number
  versions: ModularVersionInfo[]
  lineage: AssetLineageEntry[]
}

export interface ModularEquipmentPartView extends ModularEquipmentPart {
  subKind: 'part'
  activeVersionId: string | null
  chromaSource?: AssetChromaSource
  referenceImageUrl?: string
  versionCount: number
  versions: ModularVersionInfo[]
  lineage: AssetLineageEntry[]
}

export interface ModularCompositeView extends ModularCompositeRecord {
  subKind: 'composite'
  activeVersionId: string | null
  chromaSource?: AssetChromaSource
  versionCount: number
  versions: ModularVersionInfo[]
  lineage: AssetLineageEntry[]
}

export type ModularAssetView =
  | ModularBaseBodyView
  | ModularEquipmentPartView
  | ModularCompositeView

export interface ModularOverview {
  bodies: ModularBaseBodyView[]
  parts: ModularEquipmentPartView[]
  composites: ModularCompositeView[]
  progress: ModularProgress
}

export interface CreateBaseBodyInput {
  id?: string
  name: string
  stylePackId?: string | null
  bodyType: ModularBodyType
  scaleClass?: CharacterScaleClass
  heightScale?: number
  prompt?: string
  skinTone?: string
  hairStyle?: string
  sourceSummary?: string
  lineage?: AssetLineageEntry[]
}

export interface UpdateBaseBodyPatch {
  name?: string
  stylePackId?: string | null
  bodyType?: ModularBodyType
  scaleClass?: CharacterScaleClass
  heightScale?: number
  prompt?: string
  skinTone?: string
  hairStyle?: string
  sourceSummary?: string
}

export interface CreateEquipmentPartInput {
  id?: string
  name: string
  slot: ModularPartSlot
  stylePackId?: string | null
  prompt?: string
  paletteNote?: string
  sourceSummary?: string
  extractedFromCharacterId?: string | null
  extractedFromCharacterName?: string
  lineage?: AssetLineageEntry[]
}

export interface UpdateEquipmentPartPatch {
  name?: string
  slot?: ModularPartSlot
  stylePackId?: string | null
  prompt?: string
  paletteNote?: string
  sourceSummary?: string
}

export interface CreateModularCompositeInput {
  id?: string
  name: string
  mode: ModularComposeMode
  stylePackId?: string | null
  interactionId: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  recipe: ModularRecipe
  audit: ModularFusionAudit | null
  linkedCharacterId?: string | null
  sourceCharacterId?: string | null
  sourceCharacterName?: string
  lineage?: AssetLineageEntry[]
}

export interface UpdateModularCompositePatch {
  name?: string
  stylePackId?: string | null
  linkedCharacterId?: string | null
}

export interface SaveModularImageVersionParams {
  pngBuffer: Buffer
  filename?: string
  label?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
  slot?: string
  activate?: boolean
  extraMeta?: Record<string, unknown>
}

export interface SaveCompositeVersionParams {
  pngBuffer: Buffer
  mode?: ModularComposeMode
  interactionId: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  recipe: ModularRecipe
  audit: ModularFusionAudit | null
  linkedCharacterId?: string | null
  sourceCharacterId?: string | null
  sourceCharacterName?: string
  label?: string
  jobId?: string
  fallbackChroma?: AssetChromaSource
}

interface PersistedBodyRecord {
  version: 2
  subKind: 'body'
  id: string
  name: string
  stylePackId: string | null
  bodyType: ModularBodyType
  scaleClass: CharacterScaleClass
  heightScale: number
  prompt: string
  skinTone?: string
  hairStyle?: string
  sourceSummary?: string
  lineage: AssetLineageEntry[]
  createdAt: string
  updatedAt: string
}

interface PersistedPartRecord {
  version: 2
  subKind: 'part'
  id: string
  name: string
  slot: ModularPartSlot
  stylePackId: string | null
  prompt: string
  paletteNote?: string
  sourceSummary?: string
  extractedFromCharacterId: string | null
  lineage: AssetLineageEntry[]
  createdAt: string
  updatedAt: string
}

interface PersistedCompositeRecord {
  version: 2
  subKind: 'composite'
  id: string
  name: string
  mode: ModularComposeMode
  stylePackId: string | null
  interactionId: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  recipe: ModularRecipe
  audit: ModularFusionAudit | null
  linkedCharacterId: string | null
  lineage: AssetLineageEntry[]
  createdAt: string
  updatedAt: string
}

export function sanitizeModularId(
  raw: string,
  prefix: 'body' | 'part' | 'composite'
): string {
  return sanitizeId(raw, prefix, 48)
}

export function summarizeModularProgress(data: {
  bodies: readonly { activeVersionId?: string | null; imageUrl?: string }[]
  parts: readonly { activeVersionId?: string | null; imageUrl?: string }[]
  composites: readonly { activeVersionId?: string | null; imageUrl?: string }[]
}): ModularProgress {
  return {
    hasBodies: data.bodies.some((b) => Boolean(b.activeVersionId || b.imageUrl)),
    hasParts: data.parts.some((p) => Boolean(p.activeVersionId || p.imageUrl)),
    hasComposites: data.composites.some((c) => Boolean(c.activeVersionId || c.imageUrl)),
  }
}

function normalizeDirKind(kind: ModularAssetDirKind | ModularAssetSubKind): ModularAssetDirKind {
  if (kind === 'body' || kind === 'bodies') return 'bodies'
  if (kind === 'part' || kind === 'parts') return 'parts'
  return 'composites'
}

function subKindToDirKind(subKind: ModularAssetSubKind): ModularAssetDirKind {
  return subKind === 'body' ? 'bodies' : subKind === 'part' ? 'parts' : 'composites'
}

function subKindToPrefix(subKind: ModularAssetSubKind): 'body' | 'part' | 'composite' {
  return subKind
}

function buildPartLineage(
  extractedFromCharacterId: string | null | undefined,
  extractedFromCharacterName?: string,
  extra?: readonly AssetLineageEntry[]
): AssetLineageEntry[] {
  const entries: AssetLineageEntry[] = [...(extra || [])]
  if (extractedFromCharacterId) {
    entries.push({
      ref: { kind: 'character', id: extractedFromCharacterId, slot: 'master' },
      relation: 'extracted_from',
      label: extractedFromCharacterName
        ? `拆件自角色「${extractedFromCharacterName}」`
        : `拆件自角色 ${extractedFromCharacterId}`,
    })
  }
  return deduplicateLineage(entries)
}

function buildCompositeLineage(
  recipe: ModularRecipe,
  sourceCharacterId?: string | null,
  sourceCharacterName?: string,
  extra?: readonly AssetLineageEntry[]
): AssetLineageEntry[] {
  const entries: AssetLineageEntry[] = [...(extra || [])]
  if (recipe.baseBodyId) {
    entries.push({
      ref: { kind: 'modular', id: recipe.baseBodyId, slot: 'body' },
      relation: 'uses_body',
      label: recipe.baseBodyName ? `使用素体「${recipe.baseBodyName}」` : '使用素体',
    })
  }
  for (const [slot, partId] of Object.entries(recipe.equippedPartIds || {})) {
    if (!partId) continue
    const summaryName = recipe.equippedPartSummaries?.[slot as ModularPartSlot]?.name
    entries.push({
      ref: { kind: 'modular', id: partId, slot: 'part' },
      relation: 'equips_part',
      label: summaryName ? `穿戴装备「${summaryName}」` : '穿戴装备',
    })
  }
  if (sourceCharacterId) {
    entries.push({
      ref: { kind: 'character', id: sourceCharacterId, slot: 'master' },
      relation: 'swapped_from',
      label: sourceCharacterName
        ? `局部换装自角色「${sourceCharacterName}」`
        : `局部换装自角色 ${sourceCharacterId}`,
    })
  }
  return deduplicateLineage(entries)
}

function assertSafeAssetId(rawId: string): string {
  return assertSafeResourceId(rawId, '模块化资产路径')
}

export interface ModularStoreOptions {
  gameId?: string
  versionLimits?: Record<string, number>
}

export function createModularStore(
  rootDir = DEFAULT_MODULAR_DIR,
  options: ModularStoreOptions = {}
) {
  const resolvedRoot = path.resolve(rootDir)
  const bodiesRoot = path.join(resolvedRoot, 'bodies')
  const partsRoot = path.join(resolvedRoot, 'parts')
  const compositesRoot = path.join(resolvedRoot, 'composites')
  const gameId = options.gameId

  const ensureRoots = () => {
    fs.mkdirSync(bodiesRoot, { recursive: true })
    fs.mkdirSync(partsRoot, { recursive: true })
    fs.mkdirSync(compositesRoot, { recursive: true })
  }

  const rootForDirKind = (dirKind: ModularAssetDirKind): string => {
    if (dirKind === 'bodies') return bodiesRoot
    if (dirKind === 'parts') return partsRoot
    return compositesRoot
  }

  const getItemDir = (dirKind: ModularAssetDirKind, rawId: string) => {
    const safeRaw = assertSafeAssetId(rawId)
    const base = rootForDirKind(dirKind)
    const prefix = dirKind === 'bodies' ? 'body' : dirKind === 'parts' ? 'part' : 'composite'
    const safeId = sanitizeModularId(safeRaw, prefix)
    const dir = assertInsideDir(base, path.join(base, safeId), {
      errorMessage: '非法模块化资产路径',
    })
    return { safeId, dir }
  }

  const idExistsAnywhere = (candidateId: string): boolean => {
    return (
      fs.existsSync(path.join(bodiesRoot, candidateId)) ||
      fs.existsSync(path.join(partsRoot, candidateId)) ||
      fs.existsSync(path.join(compositesRoot, candidateId))
    )
  }

  const allocateUniqueId = (
    rawCandidate: string,
    subKind: ModularAssetSubKind
  ): string => {
    const baseId = sanitizeModularId(rawCandidate, subKindToPrefix(subKind))
    let candidate = baseId
    let suffix = 2
    while (idExistsAnywhere(candidate)) {
      candidate = `${baseId}_${suffix++}`
    }
    return candidate
  }

  const versionStoreForDir = (dir: string): VersionStore<VersionMeta> =>
    createVersionStore<VersionMeta>(dir, { limits: options.versionLimits })

  const assetUrl = (id: string, versionId: string, relPath: string): string =>
    buildImmutableAssetUrl(gameId, 'modular', id, versionId, relPath)

  const mapVersionEntries = (id: string, vStore: VersionStore<VersionMeta>) => {
    const activeMap = vStore.getActiveMap()
    const entries = vStore.list()
    const activeImageId = activeMap[MODULAR_IMAGE_SLOT]
    const activeRefId = activeMap[MODULAR_REFERENCE_SLOT]
    const activeImage: VersionEntry<VersionMeta> | null =
      entries.find((e) => e.slot === MODULAR_IMAGE_SLOT && e.id === activeImageId) ?? null
    const activeReference: VersionEntry<VersionMeta> | null =
      entries.find((e) => e.slot === MODULAR_REFERENCE_SLOT && e.id === activeRefId) ?? null

    const versions: ModularVersionInfo[] = entries.map((entry) => {
      const common = buildCommonVersionInfo(id, entry, activeMap, assetUrl)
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
      }
    })
    return { versions, activeImage, activeReference }
  }

  const hydrateCommonImageFields = (id: string, dir: string, includeRef = true) => {
    const { versions, activeImage, activeReference } = mapVersionEntries(id, versionStoreForDir(dir))
    const imageFile = activeImage?.files.image || 'image.png'
    const imageUrl = activeImage ? assetUrl(id, activeImage.id, imageFile) : undefined
    const refFile = includeRef && activeReference ? pickPrimaryVersionFile(activeReference) : null
    const referenceImageUrl =
      includeRef && activeReference && refFile
        ? assetUrl(id, activeReference.id, refFile)
        : undefined
    return {
      activeImage,
      imageFile,
      ...(imageUrl ? { imageUrl } : {}),
      activeVersionId: activeImage?.id ?? null,
      ...(activeImage?.meta.chromaSource ? { chromaSource: activeImage.meta.chromaSource } : {}),
      ...(referenceImageUrl ? { referenceImageUrl } : {}),
      versionCount: versions.filter((v) => v.slot === MODULAR_IMAGE_SLOT).length,
      versions,
    }
  }

  interface ModularEntityConfig<TRecord extends { id: string; name: string; stylePackId: string | null; updatedAt: string }, TView extends { updatedAt: string }> {
    dirKind: ModularAssetDirKind
    subKind: ModularAssetSubKind
    notFoundError: string
    defaultImageLabel: (rec: TRecord) => string
    readRecord: (dir: string) => TRecord | null
    hydrate: (dir: string, rec: TRecord) => TView
  }

  const createEntityCrud = <
    TRecord extends { id: string; name: string; stylePackId: string | null; updatedAt: string },
    TView extends { updatedAt: string },
  >(
    cfg: ModularEntityConfig<TRecord, TView>
  ) => {
    const root = rootForDirKind(cfg.dirKind)

    const list = (predicate?: (rec: TRecord) => boolean): TView[] => {
      ensureRoots()
      const items: TView[] = []
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue
        const dir = path.join(root, ent.name)
        const rec = cfg.readRecord(dir)
        if (!rec || (predicate && !predicate(rec))) continue
        items.push(cfg.hydrate(dir, rec))
      }
      return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    }

    const load = (id: string): TView | null => {
      try {
        const { dir } = getItemDir(cfg.dirKind, id)
        const rec = cfg.readRecord(dir)
        return rec ? cfg.hydrate(dir, rec) : null
      } catch {
        return null
      }
    }

    const requireEntity = (id: string): { dir: string; rec: TRecord } => {
      const { dir } = getItemDir(cfg.dirKind, id)
      const rec = cfg.readRecord(dir)
      if (!rec) throw new Error(cfg.notFoundError)
      return { dir, rec }
    }

    const writeAndHydrate = (dir: string, rec: TRecord): TView => {
      const updated = { ...rec, updatedAt: new Date().toISOString() }
      atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), updated)
      return cfg.hydrate(dir, updated)
    }

    const saveImageVersion = (
      id: string,
      params: SaveModularImageVersionParams
    ): { view: TView; version: VersionEntry<VersionMeta> } => {
      const { dir, rec } = requireEntity(id)
      const version = versionStoreForDir(dir).add({
        slot: params.slot || MODULAR_IMAGE_SLOT,
        label: params.label?.trim() || cfg.defaultImageLabel(rec),
        files: { image: { filename: params.filename || 'image.png', data: params.pngBuffer } },
        meta: {
          ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
          ...(params.interactionId ? { interactionId: params.interactionId } : {}),
          ...(params.extraMeta ? { extra: params.extraMeta } : {}),
        },
        jobId: params.jobId,
        activate: params.activate,
        fallbackChroma: params.fallbackChroma ?? 'transparent',
      })
      return { view: writeAndHydrate(dir, rec), version }
    }

    const remove = (id: string): boolean => {
      try {
        const { dir } = getItemDir(cfg.dirKind, id)
        if (!fs.existsSync(dir)) return false
        fs.rmSync(dir, { recursive: true, force: true })
        return true
      } catch (err) {
        console.error(`[modularStore] Failed to delete ${cfg.subKind} "${id}":`, err)
        return false
      }
    }

    const readBuffer = (
      id: string,
      versionId?: string
    ): { buffer: Buffer; mimeType: string; versionId: string } | null => {
      try {
        const { dir } = getItemDir(cfg.dirKind, id)
        if (!fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) return null
        const vStore = versionStoreForDir(dir)
        const entry = versionId ? vStore.get(versionId) : vStore.active(MODULAR_IMAGE_SLOT)
        const rel = entry ? pickPrimaryVersionFile(entry) : null
        const resolved = entry && rel ? vStore.resolveFile(entry.id, rel) : null
        if (!entry || !resolved) return null
        return {
          buffer: fs.readFileSync(resolved.absPath),
          mimeType: resolved.mimeType,
          versionId: entry.id,
        }
      } catch {
        return null
      }
    }

    const readDataUrl = (id: string, versionId?: string): string | null => {
      const res = readBuffer(id, versionId)
      return res ? `data:${res.mimeType};base64,${res.buffer.toString('base64')}` : null
    }

    return { list, load, requireEntity, writeAndHydrate, saveImageVersion, remove, readBuffer, readDataUrl }
  }

  const readBodyRecordFromDir = (dir: string): PersistedBodyRecord | null => {
    const metaPath = path.join(dir, ASSET_MANIFEST_FILE)
    if (!fs.existsSync(metaPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<PersistedBodyRecord>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeModularId(String(parsed.id || path.basename(dir)), 'body')
      const bodyType = (parsed.bodyType as ModularBodyType) || 'female_standard'
      const defScale = defaultScaleClassForBodyType(bodyType)
      const now = new Date().toISOString()
      return {
        version: 2,
        subKind: 'body',
        id,
        name: String(parsed.name || '未命名素体'),
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        bodyType,
        scaleClass: (parsed.scaleClass as CharacterScaleClass) || defScale.scaleClass,
        heightScale:
          typeof parsed.heightScale === 'number' && Number.isFinite(parsed.heightScale)
            ? Math.max(0.35, Math.min(2.0, parsed.heightScale))
            : defScale.heightScale,
        prompt: String(parsed.prompt || ''),
        skinTone: parsed.skinTone ? String(parsed.skinTone) : undefined,
        hairStyle: parsed.hairStyle ? String(parsed.hairStyle) : undefined,
        sourceSummary: parsed.sourceSummary ? String(parsed.sourceSummary) : undefined,
        lineage: Array.isArray(parsed.lineage) ? deduplicateLineage(parsed.lineage) : [],
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
      }
    } catch (err) {
      console.error(`[modularStore] Failed to parse body manifest ${metaPath}:`, err)
      return null
    }
  }

  const hydrateBodyView = (dir: string, rec: PersistedBodyRecord): ModularBaseBodyView => {
    const { activeImage: _ignored, ...img } = hydrateCommonImageFields(rec.id, dir, true)
    return {
      version: 1,
      subKind: 'body',
      id: rec.id,
      name: rec.name,
      stylePackId: rec.stylePackId,
      bodyType: rec.bodyType,
      scaleClass: rec.scaleClass,
      heightScale: rec.heightScale,
      prompt: rec.prompt,
      ...(rec.skinTone ? { skinTone: rec.skinTone } : {}),
      ...(rec.hairStyle ? { hairStyle: rec.hairStyle } : {}),
      ...(rec.sourceSummary ? { sourceSummary: rec.sourceSummary } : {}),
      ...img,
      lineage: rec.lineage,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    }
  }

  const readPartRecordFromDir = (dir: string): PersistedPartRecord | null => {
    const metaPath = path.join(dir, ASSET_MANIFEST_FILE)
    if (!fs.existsSync(metaPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<PersistedPartRecord>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeModularId(String(parsed.id || path.basename(dir)), 'part')
      const rawSlot = String(parsed.slot || 'outfit')
      const slot: ModularPartSlot = VALID_SLOTS.has(rawSlot) ? (rawSlot as ModularPartSlot) : 'outfit'
      const now = new Date().toISOString()
      const extractedFromCharacterId = parsed.extractedFromCharacterId
        ? String(parsed.extractedFromCharacterId)
        : null
      return {
        version: 2,
        subKind: 'part',
        id,
        name: String(parsed.name || '未命名装备'),
        slot,
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        prompt: String(parsed.prompt || ''),
        paletteNote: parsed.paletteNote ? String(parsed.paletteNote) : undefined,
        sourceSummary: parsed.sourceSummary ? String(parsed.sourceSummary) : undefined,
        extractedFromCharacterId,
        lineage: buildPartLineage(extractedFromCharacterId, undefined, parsed.lineage),
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
      }
    } catch (err) {
      console.error(`[modularStore] Failed to parse part manifest ${metaPath}:`, err)
      return null
    }
  }

  const hydratePartView = (dir: string, rec: PersistedPartRecord): ModularEquipmentPartView => {
    const { activeImage: _ignored, ...img } = hydrateCommonImageFields(rec.id, dir, true)
    return {
      version: 1,
      subKind: 'part',
      id: rec.id,
      name: rec.name,
      slot: rec.slot,
      stylePackId: rec.stylePackId,
      prompt: rec.prompt,
      ...(rec.paletteNote ? { paletteNote: rec.paletteNote } : {}),
      ...(rec.sourceSummary ? { sourceSummary: rec.sourceSummary } : {}),
      extractedFromCharacterId: rec.extractedFromCharacterId,
      ...img,
      lineage: rec.lineage,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    }
  }

  const readCompositeRecordFromDir = (dir: string): PersistedCompositeRecord | null => {
    const metaPath = path.join(dir, ASSET_MANIFEST_FILE)
    if (!fs.existsSync(metaPath)) return null
    try {
      const parsed = JSON.parse(
        fs.readFileSync(metaPath, 'utf8')
      ) as Partial<PersistedCompositeRecord>
      if (!parsed || typeof parsed !== 'object' || !parsed.bible || !parsed.recipe) return null
      const id = sanitizeModularId(String(parsed.id || path.basename(dir)), 'composite')
      const now = new Date().toISOString()
      return {
        version: 2,
        subKind: 'composite',
        id,
        name: String(parsed.name || parsed.bible.name || '体模融合定妆'),
        mode: parsed.mode === 'swap_slot' ? 'swap_slot' : 'full_dress',
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        interactionId: String(parsed.interactionId || ''),
        bible: parsed.bible,
        chromaHex: (parsed.chromaHex as ChromaKeyColor) || '#00FF00',
        recipe: parsed.recipe,
        audit: parsed.audit ?? null,
        linkedCharacterId: parsed.linkedCharacterId ? String(parsed.linkedCharacterId) : null,
        lineage: buildCompositeLineage(parsed.recipe, null, undefined, parsed.lineage),
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
      }
    } catch (err) {
      console.error(`[modularStore] Failed to parse composite manifest ${metaPath}:`, err)
      return null
    }
  }

  const hydrateCompositeView = (
    dir: string,
    rec: PersistedCompositeRecord
  ): ModularCompositeView => {
    const { activeImage, referenceImageUrl: _unusedRef, ...img } = hydrateCommonImageFields(
      rec.id,
      dir,
      false
    )
    return {
      version: 1,
      subKind: 'composite',
      id: rec.id,
      name: rec.name,
      mode: rec.mode,
      stylePackId: rec.stylePackId,
      ...img,
      interactionId: activeImage?.meta.interactionId || rec.interactionId,
      bible: rec.bible,
      chromaHex: rec.chromaHex,
      recipe: rec.recipe,
      audit: rec.audit,
      linkedCharacterId: rec.linkedCharacterId,
      lineage: rec.lineage,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    }
  }

  const bodyCrud = createEntityCrud({
    dirKind: 'bodies',
    subKind: 'body',
    notFoundError: '素体不存在',
    defaultImageLabel: (rec) => `素体 · ${rec.name}`,
    readRecord: readBodyRecordFromDir,
    hydrate: hydrateBodyView,
  })

  const partCrud = createEntityCrud({
    dirKind: 'parts',
    subKind: 'part',
    notFoundError: '装备件不存在',
    defaultImageLabel: (rec) => `装备 · ${rec.name}`,
    readRecord: readPartRecordFromDir,
    hydrate: hydratePartView,
  })

  const compositeCrud = createEntityCrud({
    dirKind: 'composites',
    subKind: 'composite',
    notFoundError: '融合定妆记录不存在',
    defaultImageLabel: (rec) =>
      rec.mode === 'swap_slot' ? `局部换装 · ${rec.name}` : `融合定妆 · ${rec.name}`,
    readRecord: readCompositeRecordFromDir,
    hydrate: hydrateCompositeView,
  })

  // --- Sub-kind discovery ---

  const locateAsset = (
    rawId: string,
    preferredSubKind?: ModularAssetSubKind
  ): { subKind: ModularAssetSubKind; id: string; dir: string } | null => {
    let safeRaw: string
    try {
      safeRaw = assertSafeAssetId(rawId)
    } catch {
      return null
    }

    const order: ModularAssetSubKind[] = preferredSubKind
      ? [
          preferredSubKind,
          ...(['body', 'part', 'composite'] as const).filter((k) => k !== preferredSubKind),
        ]
      : ['body', 'part', 'composite']

    for (const subKind of order) {
      const base = rootForDirKind(subKindToDirKind(subKind))
      const candidates = new Set<string>([safeRaw, sanitizeModularId(safeRaw, subKindToPrefix(subKind))])
      for (const candidate of candidates) {
        try {
          const dir = assertInsideDir(base, path.join(base, candidate), {
            errorMessage: '非法模块化资产路径',
          })
          if (fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) {
            return { subKind, id: candidate, dir }
          }
        } catch {
          // ignore unsafe candidate
        }
      }
    }
    return null
  }

  // --- Base Bodies (`bodies/<id>/`) ---

  const listBaseBodies = (stylePackId?: string | null): ModularBaseBodyView[] =>
    bodyCrud.list(stylePackId ? (rec) => rec.stylePackId === stylePackId : undefined)

  const createBaseBody = (
    input: CreateBaseBodyInput,
    initialImage?: {
      pngBuffer: Buffer
      filename?: string
      label?: string
      jobId?: string
      interactionId?: string
      fallbackChroma?: AssetChromaSource
    }
  ): ModularBaseBodyView => {
    ensureRoots()
    const resolvedType = input.bodyType || 'female_standard'
    const defScale = defaultScaleClassForBodyType(resolvedType)
    const safeId = allocateUniqueId(
      input.id || `body_${resolvedType}_${Date.now().toString(36)}`,
      'body'
    )
    const { dir } = getItemDir('bodies', safeId)
    fs.mkdirSync(dir, { recursive: true })

    const now = new Date().toISOString()
    const rec: PersistedBodyRecord = {
      version: 2,
      subKind: 'body',
      id: safeId,
      name: input.name.trim() || '新建标准素体',
      stylePackId: input.stylePackId ?? null,
      bodyType: resolvedType,
      scaleClass: input.scaleClass || defScale.scaleClass,
      heightScale:
        typeof input.heightScale === 'number' && Number.isFinite(input.heightScale)
          ? Math.max(0.35, Math.min(2.0, input.heightScale))
          : defScale.heightScale,
      prompt: input.prompt || '',
      skinTone: input.skinTone?.trim() || undefined,
      hairStyle: input.hairStyle?.trim() || undefined,
      sourceSummary: input.sourceSummary?.trim() || undefined,
      lineage: deduplicateLineage(input.lineage || []),
      createdAt: now,
      updatedAt: now,
    }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), rec)
    if (initialImage) {
      versionStoreForDir(dir).add({
        slot: MODULAR_IMAGE_SLOT,
        label: initialImage.label?.trim() || `素体 · ${rec.name}`,
        files: { image: { filename: initialImage.filename || 'image.png', data: initialImage.pngBuffer } },
        meta: initialImage.interactionId ? { interactionId: initialImage.interactionId } : {},
        jobId: initialImage.jobId,
        fallbackChroma: initialImage.fallbackChroma ?? 'transparent',
      })
    }
    return hydrateBodyView(dir, rec)
  }

  const updateBaseBody = (id: string, patch: UpdateBaseBodyPatch): ModularBaseBodyView => {
    const { dir, rec } = bodyCrud.requireEntity(id)
    return bodyCrud.writeAndHydrate(dir, {
      ...rec,
      name: patch.name !== undefined ? patch.name.trim() || rec.name : rec.name,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : rec.stylePackId,
      bodyType: patch.bodyType ?? rec.bodyType,
      scaleClass: patch.scaleClass ?? rec.scaleClass,
      heightScale:
        patch.heightScale !== undefined
          ? Math.max(0.35, Math.min(2.0, Number(patch.heightScale) || 1.0))
          : rec.heightScale,
      prompt: patch.prompt ?? rec.prompt,
      skinTone: patch.skinTone !== undefined ? patch.skinTone : rec.skinTone,
      hairStyle: patch.hairStyle !== undefined ? patch.hairStyle : rec.hairStyle,
      sourceSummary: patch.sourceSummary !== undefined ? patch.sourceSummary : rec.sourceSummary,
    })
  }

  // --- Equipment Parts (`parts/<id>/`) ---

  const listEquipmentParts = (filter?: {
    stylePackId?: string | null
    slot?: ModularPartSlot
  }): ModularEquipmentPartView[] =>
    partCrud.list((rec) => {
      if (filter?.stylePackId && rec.stylePackId !== filter.stylePackId) return false
      if (filter?.slot && rec.slot !== filter.slot) return false
      return true
    })

  const createEquipmentPart = (
    input: CreateEquipmentPartInput,
    initialImage?: {
      pngBuffer: Buffer
      filename?: string
      label?: string
      jobId?: string
      interactionId?: string
      fallbackChroma?: AssetChromaSource
    }
  ): ModularEquipmentPartView => {
    ensureRoots()
    const slot: ModularPartSlot = VALID_SLOTS.has(input.slot) ? input.slot : 'outfit'
    const safeId = allocateUniqueId(input.id || `part_${slot}_${Date.now().toString(36)}`, 'part')
    const { dir } = getItemDir('parts', safeId)
    fs.mkdirSync(dir, { recursive: true })

    const now = new Date().toISOString()
    const extractedFromCharacterId = input.extractedFromCharacterId ?? null
    const rec: PersistedPartRecord = {
      version: 2,
      subKind: 'part',
      id: safeId,
      name: input.name.trim() || '新建装备件',
      slot,
      stylePackId: input.stylePackId ?? null,
      prompt: input.prompt || '',
      paletteNote: input.paletteNote?.trim() || undefined,
      sourceSummary: input.sourceSummary?.trim() || undefined,
      extractedFromCharacterId,
      lineage: buildPartLineage(
        extractedFromCharacterId,
        input.extractedFromCharacterName,
        input.lineage
      ),
      createdAt: now,
      updatedAt: now,
    }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), rec)
    if (initialImage) {
      versionStoreForDir(dir).add({
        slot: MODULAR_IMAGE_SLOT,
        label: initialImage.label?.trim() || `装备 · ${rec.name}`,
        files: { image: { filename: initialImage.filename || 'image.png', data: initialImage.pngBuffer } },
        meta: initialImage.interactionId ? { interactionId: initialImage.interactionId } : {},
        jobId: initialImage.jobId,
        fallbackChroma: initialImage.fallbackChroma ?? 'transparent',
      })
    }
    return hydratePartView(dir, rec)
  }

  const updateEquipmentPart = (
    id: string,
    patch: UpdateEquipmentPartPatch
  ): ModularEquipmentPartView => {
    const { dir, rec } = partCrud.requireEntity(id)
    return partCrud.writeAndHydrate(dir, {
      ...rec,
      name: patch.name !== undefined ? patch.name.trim() || rec.name : rec.name,
      slot: patch.slot && VALID_SLOTS.has(patch.slot) ? patch.slot : rec.slot,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : rec.stylePackId,
      prompt: patch.prompt ?? rec.prompt,
      paletteNote: patch.paletteNote !== undefined ? patch.paletteNote : rec.paletteNote,
      sourceSummary: patch.sourceSummary !== undefined ? patch.sourceSummary : rec.sourceSummary,
    })
  }

  // --- Composites (`composites/<id>/`) ---

  const listComposites = (stylePackId?: string | null): ModularCompositeView[] =>
    compositeCrud.list(stylePackId ? (rec) => rec.stylePackId === stylePackId : undefined)

  const createComposite = (
    input: CreateModularCompositeInput,
    initialImage: {
      pngBuffer: Buffer
      filename?: string
      label?: string
      jobId?: string
      fallbackChroma?: AssetChromaSource
    }
  ): ModularCompositeView => {
    ensureRoots()
    const safeId = allocateUniqueId(
      input.id || `comp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      'composite'
    )
    const { dir } = getItemDir('composites', safeId)
    fs.mkdirSync(dir, { recursive: true })

    const now = new Date().toISOString()
    const rec: PersistedCompositeRecord = {
      version: 2,
      subKind: 'composite',
      id: safeId,
      name: input.name.trim() || input.bible.name || '体模融合定妆',
      mode: input.mode === 'swap_slot' ? 'swap_slot' : 'full_dress',
      stylePackId: input.stylePackId ?? null,
      interactionId: input.interactionId,
      bible: input.bible,
      chromaHex: input.chromaHex,
      recipe: input.recipe,
      audit: input.audit,
      linkedCharacterId: input.linkedCharacterId ?? null,
      lineage: buildCompositeLineage(
        input.recipe,
        input.sourceCharacterId,
        input.sourceCharacterName,
        input.lineage
      ),
      createdAt: now,
      updatedAt: now,
    }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), rec)
    versionStoreForDir(dir).add({
      slot: MODULAR_IMAGE_SLOT,
      label:
        initialImage.label?.trim() ||
        (rec.mode === 'swap_slot' ? `局部换装 · ${rec.name}` : `融合定妆 · ${rec.name}`),
      files: { image: { filename: initialImage.filename || 'image.png', data: initialImage.pngBuffer } },
      meta: rec.interactionId ? { interactionId: rec.interactionId } : {},
      jobId: initialImage.jobId,
      fallbackChroma: initialImage.fallbackChroma ?? 'transparent',
    })
    return hydrateCompositeView(dir, rec)
  }

  const saveCompositeVersion = (
    id: string,
    params: SaveCompositeVersionParams
  ): { view: ModularCompositeView; version: VersionEntry<VersionMeta> } => {
    const { dir, rec } = compositeCrud.requireEntity(id)
    const mode = params.mode ?? rec.mode
    const version = versionStoreForDir(dir).add({
      slot: MODULAR_IMAGE_SLOT,
      label:
        params.label?.trim() ||
        (mode === 'swap_slot' ? `局部换装 · ${rec.name}` : `融合定妆 · ${rec.name}`),
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: params.interactionId ? { interactionId: params.interactionId } : {},
      jobId: params.jobId,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })
    const view = compositeCrud.writeAndHydrate(dir, {
      ...rec,
      mode,
      interactionId: params.interactionId,
      bible: params.bible,
      chromaHex: params.chromaHex,
      recipe: params.recipe,
      audit: params.audit,
      linkedCharacterId:
        params.linkedCharacterId !== undefined ? params.linkedCharacterId : rec.linkedCharacterId,
      lineage: buildCompositeLineage(
        params.recipe,
        params.sourceCharacterId,
        params.sourceCharacterName
      ),
    })
    return { view, version }
  }

  const updateComposite = (
    id: string,
    patch: UpdateModularCompositePatch
  ): ModularCompositeView => {
    const { dir, rec } = compositeCrud.requireEntity(id)
    return compositeCrud.writeAndHydrate(dir, {
      ...rec,
      name: patch.name !== undefined ? patch.name.trim() || rec.name : rec.name,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : rec.stylePackId,
      linkedCharacterId:
        patch.linkedCharacterId !== undefined ? patch.linkedCharacterId : rec.linkedCharacterId,
    })
  }

  // --- Unified Asset & Version Operations (Registry / AssetRoutes / tRPC) ---

  const getAsset = (
    id: string,
    preferredSubKind?: ModularAssetSubKind
  ): ModularAssetView | null => {
    const loc = locateAsset(id, preferredSubKind)
    if (!loc) return null
    if (loc.subKind === 'body') {
      const rec = readBodyRecordFromDir(loc.dir)
      return rec ? hydrateBodyView(loc.dir, rec) : null
    }
    if (loc.subKind === 'part') {
      const rec = readPartRecordFromDir(loc.dir)
      return rec ? hydratePartView(loc.dir, rec) : null
    }
    const rec = readCompositeRecordFromDir(loc.dir)
    return rec ? hydrateCompositeView(loc.dir, rec) : null
  }

  const listAllAssets = (): ModularAssetView[] =>
    [...listBaseBodies(), ...listEquipmentParts(), ...listComposites()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    )

  const getOverview = (): ModularOverview => {
    const bodies = listBaseBodies()
    const parts = listEquipmentParts()
    const composites = listComposites()
    return { bodies, parts, composites, progress: summarizeModularProgress({ bodies, parts, composites }) }
  }

  const renameAsset = (id: string, name: string): ModularAssetView => {
    const loc = locateAsset(id)
    if (!loc) throw new Error(`体模资产 "${id}" 不存在。`)
    if (loc.subKind === 'body') return updateBaseBody(loc.id, { name })
    if (loc.subKind === 'part') return updateEquipmentPart(loc.id, { name })
    return updateComposite(loc.id, { name })
  }

  const deleteAsset = (id: string): boolean => {
    const loc = locateAsset(id)
    if (!loc) return false
    if (loc.subKind === 'body') return bodyCrud.remove(loc.id)
    if (loc.subKind === 'part') return partCrud.remove(loc.id)
    return compositeCrud.remove(loc.id)
  }

  const touchManifestUpdatedAt = (loc: { subKind: ModularAssetSubKind; dir: string }) => {
    const rec =
      loc.subKind === 'body'
        ? readBodyRecordFromDir(loc.dir)
        : loc.subKind === 'part'
          ? readPartRecordFromDir(loc.dir)
          : readCompositeRecordFromDir(loc.dir)
    if (rec) {
      atomicWriteJson(path.join(loc.dir, ASSET_MANIFEST_FILE), {
        ...rec,
        updatedAt: new Date().toISOString(),
      })
    }
  }

  const saveAssetImageVersion = (
    id: string,
    params: SaveModularImageVersionParams,
    preferredSubKind?: ModularAssetSubKind
  ): { view: ModularAssetView; version: VersionEntry<VersionMeta> } => {
    const loc = locateAsset(id, preferredSubKind)
    if (!loc) throw new Error(`体模资产 "${id}" 不存在。`)
    if (loc.subKind === 'body') return bodyCrud.saveImageVersion(loc.id, params)
    if (loc.subKind === 'part') return partCrud.saveImageVersion(loc.id, params)
    return compositeCrud.saveImageVersion(loc.id, params)
  }

  const saveReferenceImage = (
    id: string,
    params: { pngBuffer: Buffer; filename?: string; label?: string },
    preferredSubKind?: ModularAssetSubKind
  ): { view: ModularAssetView; version: VersionEntry<VersionMeta> } =>
    saveAssetImageVersion(
      id,
      {
        pngBuffer: params.pngBuffer,
        filename: params.filename || 'reference.png',
        label: params.label || '上传参考图',
        slot: MODULAR_REFERENCE_SLOT,
      },
      preferredSubKind
    )

  const mutateAssetVersion = (
    id: string,
    preferredSubKind: ModularAssetSubKind | undefined,
    touch: boolean,
    fn: (vStore: VersionStore<VersionMeta>) => void
  ): ModularAssetView => {
    const loc = locateAsset(id, preferredSubKind)
    if (!loc) throw new Error(`体模资产 "${id}" 不存在。`)
    fn(versionStoreForDir(loc.dir))
    if (touch) touchManifestUpdatedAt(loc)
    return getAsset(loc.id, loc.subKind)!
  }

  const activateVersion = (
    id: string,
    versionId: string,
    preferredSubKind?: ModularAssetSubKind
  ): ModularAssetView => mutateAssetVersion(id, preferredSubKind, true, (v) => v.activate(versionId))

  const starVersion = (
    id: string,
    versionId: string,
    starred?: boolean,
    preferredSubKind?: ModularAssetSubKind
  ): ModularAssetView =>
    mutateAssetVersion(id, preferredSubKind, false, (v) => v.star(versionId, starred))

  const deleteVersion = (
    id: string,
    versionId: string,
    preferredSubKind?: ModularAssetSubKind
  ): ModularAssetView => mutateAssetVersion(id, preferredSubKind, true, (v) => v.remove(versionId))

  const getVersionStore = (
    id: string,
    preferredSubKind?: ModularAssetSubKind
  ): VersionStore<VersionMeta> | null => {
    const loc = locateAsset(id, preferredSubKind)
    return loc ? versionStoreForDir(loc.dir) : null
  }

  const resolveVersionFile = (
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null => {
    const loc = locateAsset(id)
    return loc ? versionStoreForDir(loc.dir).resolveFile(versionId, relPath) : null
  }

  const resolveActiveImageFile = (
    kind: ModularAssetDirKind | ModularAssetSubKind,
    id: string
  ): { absPath: string; mimeType: string; versionId: string } | null => {
    try {
      const { dir } = getItemDir(normalizeDirKind(kind), id)
      if (!fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) return null
      const vStore = versionStoreForDir(dir)
      const active = vStore.active(MODULAR_IMAGE_SLOT)
      const rel = active ? pickPrimaryVersionFile(active) : null
      const resolved = active && rel ? vStore.resolveFile(active.id, rel) : null
      return active && resolved ? { ...resolved, versionId: active.id } : null
    } catch {
      return null
    }
  }

  return {
    listBaseBodies,
    loadBaseBody: bodyCrud.load,
    createBaseBody,
    saveBodyImageVersion: bodyCrud.saveImageVersion,
    updateBaseBody,
    deleteBaseBody: bodyCrud.remove,
    readBaseBodyDataUrl: bodyCrud.readDataUrl,
    listEquipmentParts,
    loadEquipmentPart: partCrud.load,
    createEquipmentPart,
    savePartImageVersion: partCrud.saveImageVersion,
    updateEquipmentPart,
    deleteEquipmentPart: partCrud.remove,
    readEquipmentPartDataUrl: partCrud.readDataUrl,
    listComposites,
    loadComposite: compositeCrud.load,
    createComposite,
    saveCompositeVersion,
    updateComposite,
    deleteComposite: compositeCrud.remove,
    readCompositeBuffer: compositeCrud.readBuffer,
    readCompositeDataUrl: compositeCrud.readDataUrl,
    locateAsset,
    getAsset,
    listAllAssets,
    getOverview,
    renameAsset,
    deleteAsset,
    saveAssetImageVersion,
    saveReferenceImage,
    activateVersion,
    starVersion,
    deleteVersion,
    getVersionStore,
    resolveVersionFile,
    resolveActiveImageFile,
  }
}

export type ModularStore = ReturnType<typeof createModularStore>
