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
import {
  assertInsideDir,
  atomicWriteJson,
  decodeDataUrl,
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
  extractedFromProjectId?: string | null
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
  linkedProjectId?: string | null
  sourceCharacterId?: string | null
  sourceCharacterName?: string
  lineage?: AssetLineageEntry[]
}

export interface UpdateModularCompositePatch {
  name?: string
  stylePackId?: string | null
  linkedProjectId?: string | null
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
  linkedProjectId?: string | null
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
  extractedFromProjectId: string | null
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
  linkedProjectId: string | null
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

function buildPartLineage(
  extractedFromProjectId: string | null | undefined,
  extractedFromCharacterName?: string,
  extra?: readonly AssetLineageEntry[]
): AssetLineageEntry[] {
  const entries: AssetLineageEntry[] = [...(extra || [])]
  if (extractedFromProjectId) {
    entries.push({
      ref: { kind: 'character', id: extractedFromProjectId, slot: 'master' },
      relation: 'extracted_from',
      label: extractedFromCharacterName
        ? `拆件自角色「${extractedFromCharacterName}」`
        : `拆件自角色 ${extractedFromProjectId}`,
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
  const trimmed = String(rawId || '').trim()
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new Error('非法模块化资产路径')
  }
  return trimmed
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

  const mapVersionEntries = (
    id: string,
    vStore: VersionStore<VersionMeta>
  ): {
    versions: ModularVersionInfo[]
    activeImage: VersionEntry<VersionMeta> | null
    activeReference: VersionEntry<VersionMeta> | null
  } => {
    const activeMap = vStore.getActiveMap()
    const entries = vStore.list()
    const activeImageId = activeMap[MODULAR_IMAGE_SLOT]
    const activeRefId = activeMap[MODULAR_REFERENCE_SLOT]
    let activeImage: VersionEntry<VersionMeta> | null = null
    let activeReference: VersionEntry<VersionMeta> | null = null

    const versions: ModularVersionInfo[] = entries.map((entry) => {
      const isActive = activeMap[entry.slot] === entry.id
      if (entry.slot === MODULAR_IMAGE_SLOT && entry.id === activeImageId) {
        activeImage = entry
      }
      if (entry.slot === MODULAR_REFERENCE_SLOT && entry.id === activeRefId) {
        activeReference = entry
      }
      const imgFile = entry.files.image || Object.values(entry.files)[0]
      const imageUrl = imgFile ? assetUrl(id, entry.id, imgFile) : undefined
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
      }
    })

    return { versions, activeImage, activeReference }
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
    } catch {
      return null
    }
  }

  const hydrateBodyView = (dir: string, rec: PersistedBodyRecord): ModularBaseBodyView => {
    const vStore = versionStoreForDir(dir)
    const { versions, activeImage, activeReference } = mapVersionEntries(rec.id, vStore)
    const imageFile = activeImage?.files.image || 'image.png'
    const imageUrl = activeImage ? assetUrl(rec.id, activeImage.id, imageFile) : undefined
    const refFile = activeReference?.files.image || (activeReference ? Object.values(activeReference.files)[0] : undefined)
    const referenceImageUrl =
      activeReference && refFile ? assetUrl(rec.id, activeReference.id, refFile) : undefined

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
      imageFile,
      ...(imageUrl ? { imageUrl } : {}),
      activeVersionId: activeImage?.id ?? null,
      ...(activeImage?.meta.chromaSource ? { chromaSource: activeImage.meta.chromaSource } : {}),
      ...(referenceImageUrl ? { referenceImageUrl } : {}),
      versionCount: versions.filter((v) => v.slot === MODULAR_IMAGE_SLOT).length,
      versions,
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
      const slot: ModularPartSlot = VALID_SLOTS.has(rawSlot)
        ? (rawSlot as ModularPartSlot)
        : 'outfit'
      const now = new Date().toISOString()
      const extractedFromProjectId = parsed.extractedFromProjectId
        ? String(parsed.extractedFromProjectId)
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
        extractedFromProjectId,
        lineage: buildPartLineage(extractedFromProjectId, undefined, parsed.lineage),
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
      }
    } catch {
      return null
    }
  }

  const hydratePartView = (dir: string, rec: PersistedPartRecord): ModularEquipmentPartView => {
    const vStore = versionStoreForDir(dir)
    const { versions, activeImage, activeReference } = mapVersionEntries(rec.id, vStore)
    const imageFile = activeImage?.files.image || 'image.png'
    const imageUrl = activeImage ? assetUrl(rec.id, activeImage.id, imageFile) : undefined
    const refFile = activeReference?.files.image || (activeReference ? Object.values(activeReference.files)[0] : undefined)
    const referenceImageUrl =
      activeReference && refFile ? assetUrl(rec.id, activeReference.id, refFile) : undefined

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
      extractedFromProjectId: rec.extractedFromProjectId,
      imageFile,
      ...(imageUrl ? { imageUrl } : {}),
      activeVersionId: activeImage?.id ?? null,
      ...(activeImage?.meta.chromaSource ? { chromaSource: activeImage.meta.chromaSource } : {}),
      ...(referenceImageUrl ? { referenceImageUrl } : {}),
      versionCount: versions.filter((v) => v.slot === MODULAR_IMAGE_SLOT).length,
      versions,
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
        linkedProjectId: parsed.linkedProjectId ? String(parsed.linkedProjectId) : null,
        lineage: buildCompositeLineage(parsed.recipe, null, undefined, parsed.lineage),
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
      }
    } catch {
      return null
    }
  }

  const hydrateCompositeView = (
    dir: string,
    rec: PersistedCompositeRecord
  ): ModularCompositeView => {
    const vStore = versionStoreForDir(dir)
    const { versions, activeImage } = mapVersionEntries(rec.id, vStore)
    const imageFile = activeImage?.files.image || 'image.png'
    const imageUrl = activeImage ? assetUrl(rec.id, activeImage.id, imageFile) : undefined

    return {
      version: 1,
      subKind: 'composite',
      id: rec.id,
      name: rec.name,
      mode: rec.mode,
      stylePackId: rec.stylePackId,
      imageFile,
      ...(imageUrl ? { imageUrl } : {}),
      interactionId: activeImage?.meta.interactionId || rec.interactionId,
      bible: rec.bible,
      chromaHex: rec.chromaHex,
      recipe: rec.recipe,
      audit: rec.audit,
      linkedProjectId: rec.linkedProjectId,
      activeVersionId: activeImage?.id ?? null,
      ...(activeImage?.meta.chromaSource ? { chromaSource: activeImage.meta.chromaSource } : {}),
      versionCount: versions.filter((v) => v.slot === MODULAR_IMAGE_SLOT).length,
      versions,
      lineage: rec.lineage,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    }
  }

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
      const dirKind = subKindToDirKind(subKind)
      const base = rootForDirKind(dirKind)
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

  const listBaseBodies = (stylePackId?: string | null): ModularBaseBodyView[] => {
    ensureRoots()
    const entries = fs.readdirSync(bodiesRoot, { withFileTypes: true })
    const items: ModularBaseBodyView[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const dir = path.join(bodiesRoot, ent.name)
      const rec = readBodyRecordFromDir(dir)
      if (!rec) continue
      if (stylePackId && rec.stylePackId !== stylePackId) continue
      items.push(hydrateBodyView(dir, rec))
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadBaseBody = (id: string): ModularBaseBodyView | null => {
    try {
      const { dir } = getItemDir('bodies', id)
      const rec = readBodyRecordFromDir(dir)
      return rec ? hydrateBodyView(dir, rec) : null
    } catch {
      return null
    }
  }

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
    const rawId = input.id || `body_${resolvedType}_${Date.now().toString(36)}`
    const safeId = allocateUniqueId(rawId, 'body')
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
      const vStore = versionStoreForDir(dir)
      vStore.add({
        slot: MODULAR_IMAGE_SLOT,
        label: initialImage.label?.trim() || `素体 · ${rec.name}`,
        files: {
          image: {
            filename: initialImage.filename || 'image.png',
            data: initialImage.pngBuffer,
          },
        },
        meta: initialImage.interactionId ? { interactionId: initialImage.interactionId } : {},
        jobId: initialImage.jobId,
        fallbackChroma: initialImage.fallbackChroma ?? 'transparent',
      })
    }

    return hydrateBodyView(dir, rec)
  }

  const saveBaseBody = (
    input: CreateBaseBodyInput,
    imageDataUrl: string,
    opts?: { label?: string; jobId?: string; interactionId?: string }
  ): ModularBaseBodyView => {
    return createBaseBody(input, {
      pngBuffer: decodeDataUrl(imageDataUrl),
      label: opts?.label,
      jobId: opts?.jobId,
      interactionId: opts?.interactionId,
    })
  }

  const saveBodyImageVersion = (
    id: string,
    params: SaveModularImageVersionParams
  ): { view: ModularBaseBodyView; version: VersionEntry<VersionMeta> } => {
    const { dir } = getItemDir('bodies', id)
    const rec = readBodyRecordFromDir(dir)
    if (!rec) throw new Error('素体不存在')
    const vStore = versionStoreForDir(dir)
    const version = vStore.add({
      slot: params.slot || MODULAR_IMAGE_SLOT,
      label: params.label?.trim() || `素体 · ${rec.name}`,
      files: {
        image: {
          filename: params.filename || 'image.png',
          data: params.pngBuffer,
        },
      },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        ...(params.extraMeta ? { extra: params.extraMeta } : {}),
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })
    const updated: PersistedBodyRecord = { ...rec, updatedAt: new Date().toISOString() }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), updated)
    return { view: hydrateBodyView(dir, updated), version }
  }

  const updateBaseBody = (id: string, patch: UpdateBaseBodyPatch): ModularBaseBodyView => {
    const { dir } = getItemDir('bodies', id)
    const rec = readBodyRecordFromDir(dir)
    if (!rec) throw new Error('素体不存在')
    const updated: PersistedBodyRecord = {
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
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), updated)
    return hydrateBodyView(dir, updated)
  }

  const replaceBodyImage = (
    id: string,
    imageDataUrl: string,
    label = '更新素体图像'
  ): ModularBaseBodyView => {
    return saveBodyImageVersion(id, {
      pngBuffer: decodeDataUrl(imageDataUrl),
      label,
    }).view
  }

  const deleteBaseBody = (id: string): boolean => {
    try {
      const { dir } = getItemDir('bodies', id)
      if (!fs.existsSync(dir)) return false
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  const readBaseBodyBuffer = (
    id: string,
    versionId?: string
  ): { buffer: Buffer; mimeType: string; versionId: string } | null => {
    try {
      const { dir } = getItemDir('bodies', id)
      if (!fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) return null
      const vStore = versionStoreForDir(dir)
      const entry = versionId ? vStore.get(versionId) : vStore.active(MODULAR_IMAGE_SLOT)
      if (!entry) return null
      const rel = entry.files.image || Object.values(entry.files)[0]
      if (!rel) return null
      const resolved = vStore.resolveFile(entry.id, rel)
      if (!resolved) return null
      return {
        buffer: fs.readFileSync(resolved.absPath),
        mimeType: resolved.mimeType,
        versionId: entry.id,
      }
    } catch {
      return null
    }
  }

  const readBaseBodyDataUrl = (id: string, versionId?: string): string | null => {
    const res = readBaseBodyBuffer(id, versionId)
    if (!res) return null
    return `data:${res.mimeType};base64,${res.buffer.toString('base64')}`
  }

  // --- Equipment Parts (`parts/<id>/`) ---

  const listEquipmentParts = (filter?: {
    stylePackId?: string | null
    slot?: ModularPartSlot
  }): ModularEquipmentPartView[] => {
    ensureRoots()
    const entries = fs.readdirSync(partsRoot, { withFileTypes: true })
    const items: ModularEquipmentPartView[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const dir = path.join(partsRoot, ent.name)
      const rec = readPartRecordFromDir(dir)
      if (!rec) continue
      if (filter?.stylePackId && rec.stylePackId !== filter.stylePackId) continue
      if (filter?.slot && rec.slot !== filter.slot) continue
      items.push(hydratePartView(dir, rec))
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadEquipmentPart = (id: string): ModularEquipmentPartView | null => {
    try {
      const { dir } = getItemDir('parts', id)
      const rec = readPartRecordFromDir(dir)
      return rec ? hydratePartView(dir, rec) : null
    } catch {
      return null
    }
  }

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
    const rawId = input.id || `part_${slot}_${Date.now().toString(36)}`
    const safeId = allocateUniqueId(rawId, 'part')
    const { dir } = getItemDir('parts', safeId)
    fs.mkdirSync(dir, { recursive: true })

    const now = new Date().toISOString()
    const extractedFromProjectId = input.extractedFromProjectId ?? null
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
      extractedFromProjectId,
      lineage: buildPartLineage(
        extractedFromProjectId,
        input.extractedFromCharacterName,
        input.lineage
      ),
      createdAt: now,
      updatedAt: now,
    }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), rec)

    if (initialImage) {
      const vStore = versionStoreForDir(dir)
      vStore.add({
        slot: MODULAR_IMAGE_SLOT,
        label: initialImage.label?.trim() || `装备 · ${rec.name}`,
        files: {
          image: {
            filename: initialImage.filename || 'image.png',
            data: initialImage.pngBuffer,
          },
        },
        meta: initialImage.interactionId ? { interactionId: initialImage.interactionId } : {},
        jobId: initialImage.jobId,
        fallbackChroma: initialImage.fallbackChroma ?? 'transparent',
      })
    }

    return hydratePartView(dir, rec)
  }

  const saveEquipmentPart = (
    input: CreateEquipmentPartInput,
    imageDataUrl: string,
    opts?: { label?: string; jobId?: string; interactionId?: string }
  ): ModularEquipmentPartView => {
    return createEquipmentPart(input, {
      pngBuffer: decodeDataUrl(imageDataUrl),
      label: opts?.label,
      jobId: opts?.jobId,
      interactionId: opts?.interactionId,
    })
  }

  const savePartImageVersion = (
    id: string,
    params: SaveModularImageVersionParams
  ): { view: ModularEquipmentPartView; version: VersionEntry<VersionMeta> } => {
    const { dir } = getItemDir('parts', id)
    const rec = readPartRecordFromDir(dir)
    if (!rec) throw new Error('装备件不存在')
    const vStore = versionStoreForDir(dir)
    const version = vStore.add({
      slot: params.slot || MODULAR_IMAGE_SLOT,
      label: params.label?.trim() || `装备 · ${rec.name}`,
      files: {
        image: {
          filename: params.filename || 'image.png',
          data: params.pngBuffer,
        },
      },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        ...(params.extraMeta ? { extra: params.extraMeta } : {}),
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })
    const updated: PersistedPartRecord = { ...rec, updatedAt: new Date().toISOString() }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), updated)
    return { view: hydratePartView(dir, updated), version }
  }

  const updateEquipmentPart = (
    id: string,
    patch: UpdateEquipmentPartPatch
  ): ModularEquipmentPartView => {
    const { dir } = getItemDir('parts', id)
    const rec = readPartRecordFromDir(dir)
    if (!rec) throw new Error('装备件不存在')
    const nextSlot = patch.slot && VALID_SLOTS.has(patch.slot) ? patch.slot : rec.slot
    const updated: PersistedPartRecord = {
      ...rec,
      name: patch.name !== undefined ? patch.name.trim() || rec.name : rec.name,
      slot: nextSlot,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : rec.stylePackId,
      prompt: patch.prompt ?? rec.prompt,
      paletteNote: patch.paletteNote !== undefined ? patch.paletteNote : rec.paletteNote,
      sourceSummary: patch.sourceSummary !== undefined ? patch.sourceSummary : rec.sourceSummary,
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), updated)
    return hydratePartView(dir, updated)
  }

  const replacePartImage = (
    id: string,
    imageDataUrl: string,
    label = '更新装备图像'
  ): ModularEquipmentPartView => {
    return savePartImageVersion(id, {
      pngBuffer: decodeDataUrl(imageDataUrl),
      label,
    }).view
  }

  const deleteEquipmentPart = (id: string): boolean => {
    try {
      const { dir } = getItemDir('parts', id)
      if (!fs.existsSync(dir)) return false
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  const readEquipmentPartBuffer = (
    id: string,
    versionId?: string
  ): { buffer: Buffer; mimeType: string; versionId: string } | null => {
    try {
      const { dir } = getItemDir('parts', id)
      if (!fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) return null
      const vStore = versionStoreForDir(dir)
      const entry = versionId ? vStore.get(versionId) : vStore.active(MODULAR_IMAGE_SLOT)
      if (!entry) return null
      const rel = entry.files.image || Object.values(entry.files)[0]
      if (!rel) return null
      const resolved = vStore.resolveFile(entry.id, rel)
      if (!resolved) return null
      return {
        buffer: fs.readFileSync(resolved.absPath),
        mimeType: resolved.mimeType,
        versionId: entry.id,
      }
    } catch {
      return null
    }
  }

  const readEquipmentPartDataUrl = (id: string, versionId?: string): string | null => {
    const res = readEquipmentPartBuffer(id, versionId)
    if (!res) return null
    return `data:${res.mimeType};base64,${res.buffer.toString('base64')}`
  }

  // --- Composites (`composites/<id>/`) ---

  const listComposites = (stylePackId?: string | null): ModularCompositeView[] => {
    ensureRoots()
    const entries = fs.readdirSync(compositesRoot, { withFileTypes: true })
    const items: ModularCompositeView[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const dir = path.join(compositesRoot, ent.name)
      const rec = readCompositeRecordFromDir(dir)
      if (!rec) continue
      if (stylePackId && rec.stylePackId !== stylePackId) continue
      items.push(hydrateCompositeView(dir, rec))
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadComposite = (id: string): ModularCompositeView | null => {
    try {
      const { dir } = getItemDir('composites', id)
      const rec = readCompositeRecordFromDir(dir)
      return rec ? hydrateCompositeView(dir, rec) : null
    } catch {
      return null
    }
  }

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
    const rawId =
      input.id || `comp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
    const safeId = allocateUniqueId(rawId, 'composite')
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
      linkedProjectId: input.linkedProjectId ?? null,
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

    const vStore = versionStoreForDir(dir)
    vStore.add({
      slot: MODULAR_IMAGE_SLOT,
      label:
        initialImage.label?.trim() ||
        (rec.mode === 'swap_slot' ? `局部换装 · ${rec.name}` : `融合定妆 · ${rec.name}`),
      files: {
        image: {
          filename: initialImage.filename || 'image.png',
          data: initialImage.pngBuffer,
        },
      },
      meta: {
        ...(rec.interactionId ? { interactionId: rec.interactionId } : {}),
      },
      jobId: initialImage.jobId,
      fallbackChroma: initialImage.fallbackChroma ?? 'transparent',
    })

    return hydrateCompositeView(dir, rec)
  }

  const saveComposite = (
    input: CreateModularCompositeInput,
    imageDataUrl: string,
    opts?: { label?: string; jobId?: string }
  ): ModularCompositeView => {
    return createComposite(input, {
      pngBuffer: decodeDataUrl(imageDataUrl),
      label: opts?.label,
      jobId: opts?.jobId,
    })
  }

  const saveCompositeVersion = (
    id: string,
    params: SaveCompositeVersionParams
  ): { view: ModularCompositeView; version: VersionEntry<VersionMeta> } => {
    const { dir } = getItemDir('composites', id)
    const rec = readCompositeRecordFromDir(dir)
    if (!rec) throw new Error('融合定妆记录不存在')

    const vStore = versionStoreForDir(dir)
    const mode = params.mode ?? rec.mode
    const version = vStore.add({
      slot: MODULAR_IMAGE_SLOT,
      label:
        params.label?.trim() ||
        (mode === 'swap_slot' ? `局部换装 · ${rec.name}` : `融合定妆 · ${rec.name}`),
      files: {
        image: {
          filename: 'image.png',
          data: params.pngBuffer,
        },
      },
      meta: {
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
      },
      jobId: params.jobId,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })

    const updated: PersistedCompositeRecord = {
      ...rec,
      mode,
      interactionId: params.interactionId,
      bible: params.bible,
      chromaHex: params.chromaHex,
      recipe: params.recipe,
      audit: params.audit,
      linkedProjectId:
        params.linkedProjectId !== undefined ? params.linkedProjectId : rec.linkedProjectId,
      lineage: buildCompositeLineage(
        params.recipe,
        params.sourceCharacterId,
        params.sourceCharacterName
      ),
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), updated)
    return { view: hydrateCompositeView(dir, updated), version }
  }

  const updateComposite = (
    id: string,
    patch: UpdateModularCompositePatch
  ): ModularCompositeView => {
    const { dir } = getItemDir('composites', id)
    const rec = readCompositeRecordFromDir(dir)
    if (!rec) throw new Error('融合定妆记录不存在')
    const updated: PersistedCompositeRecord = {
      ...rec,
      name: patch.name !== undefined ? patch.name.trim() || rec.name : rec.name,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : rec.stylePackId,
      linkedProjectId:
        patch.linkedProjectId !== undefined ? patch.linkedProjectId : rec.linkedProjectId,
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), updated)
    return hydrateCompositeView(dir, updated)
  }

  const replaceCompositeImage = (
    id: string,
    imageDataUrl: string,
    label = '更新融合定妆图像'
  ): ModularCompositeView => {
    const { dir } = getItemDir('composites', id)
    const rec = readCompositeRecordFromDir(dir)
    if (!rec) throw new Error('融合定妆记录不存在')
    const vStore = versionStoreForDir(dir)
    vStore.add({
      slot: MODULAR_IMAGE_SLOT,
      label,
      files: {
        image: {
          filename: 'image.png',
          data: decodeDataUrl(imageDataUrl),
        },
      },
      meta: rec.interactionId ? { interactionId: rec.interactionId } : {},
      fallbackChroma: 'transparent',
    })
    const updated: PersistedCompositeRecord = { ...rec, updatedAt: new Date().toISOString() }
    atomicWriteJson(path.join(dir, ASSET_MANIFEST_FILE), updated)
    return hydrateCompositeView(dir, updated)
  }

  const deleteComposite = (id: string): boolean => {
    try {
      const { dir } = getItemDir('composites', id)
      if (!fs.existsSync(dir)) return false
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  const readCompositeBuffer = (
    id: string,
    versionId?: string
  ): { buffer: Buffer; mimeType: string; versionId: string } | null => {
    try {
      const { dir } = getItemDir('composites', id)
      if (!fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) return null
      const vStore = versionStoreForDir(dir)
      const entry = versionId ? vStore.get(versionId) : vStore.active(MODULAR_IMAGE_SLOT)
      if (!entry) return null
      const rel = entry.files.image || Object.values(entry.files)[0]
      if (!rel) return null
      const resolved = vStore.resolveFile(entry.id, rel)
      if (!resolved) return null
      return {
        buffer: fs.readFileSync(resolved.absPath),
        mimeType: resolved.mimeType,
        versionId: entry.id,
      }
    } catch {
      return null
    }
  }

  const readCompositeDataUrl = (id: string, versionId?: string): string | null => {
    const res = readCompositeBuffer(id, versionId)
    if (!res) return null
    return `data:${res.mimeType};base64,${res.buffer.toString('base64')}`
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

  const listAllAssets = (): ModularAssetView[] => {
    return [...listBaseBodies(), ...listEquipmentParts(), ...listComposites()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    )
  }

  const getOverview = (): ModularOverview => {
    const bodies = listBaseBodies()
    const parts = listEquipmentParts()
    const composites = listComposites()
    return {
      bodies,
      parts,
      composites,
      progress: summarizeModularProgress({ bodies, parts, composites }),
    }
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
    if (loc.subKind === 'body') return deleteBaseBody(loc.id)
    if (loc.subKind === 'part') return deleteEquipmentPart(loc.id)
    return deleteComposite(loc.id)
  }

  const touchManifestUpdatedAt = (loc: { subKind: ModularAssetSubKind; dir: string }) => {
    const now = new Date().toISOString()
    if (loc.subKind === 'body') {
      const rec = readBodyRecordFromDir(loc.dir)
      if (rec) atomicWriteJson(path.join(loc.dir, ASSET_MANIFEST_FILE), { ...rec, updatedAt: now })
    } else if (loc.subKind === 'part') {
      const rec = readPartRecordFromDir(loc.dir)
      if (rec) atomicWriteJson(path.join(loc.dir, ASSET_MANIFEST_FILE), { ...rec, updatedAt: now })
    } else {
      const rec = readCompositeRecordFromDir(loc.dir)
      if (rec) atomicWriteJson(path.join(loc.dir, ASSET_MANIFEST_FILE), { ...rec, updatedAt: now })
    }
  }

  const saveAssetImageVersion = (
    id: string,
    params: SaveModularImageVersionParams,
    preferredSubKind?: ModularAssetSubKind
  ): { view: ModularAssetView; version: VersionEntry<VersionMeta> } => {
    const loc = locateAsset(id, preferredSubKind)
    if (!loc) throw new Error(`体模资产 "${id}" 不存在。`)
    if (loc.subKind === 'body') return saveBodyImageVersion(loc.id, params)
    if (loc.subKind === 'part') return savePartImageVersion(loc.id, params)

    const vStore = versionStoreForDir(loc.dir)
    const version = vStore.add({
      slot: params.slot || MODULAR_IMAGE_SLOT,
      label: params.label?.trim() || '上传/更新图像',
      files: {
        image: {
          filename: params.filename || 'image.png',
          data: params.pngBuffer,
        },
      },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        ...(params.extraMeta ? { extra: params.extraMeta } : {}),
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })
    touchManifestUpdatedAt(loc)
    return { view: getAsset(loc.id, loc.subKind)!, version }
  }

  const saveReferenceImage = (
    id: string,
    params: { pngBuffer: Buffer; filename?: string; label?: string },
    preferredSubKind?: ModularAssetSubKind
  ): { view: ModularAssetView; version: VersionEntry<VersionMeta> } => {
    return saveAssetImageVersion(
      id,
      {
        pngBuffer: params.pngBuffer,
        filename: params.filename || 'reference.png',
        label: params.label || '上传参考图',
        slot: MODULAR_REFERENCE_SLOT,
      },
      preferredSubKind
    )
  }

  const activateVersion = (
    id: string,
    versionId: string,
    preferredSubKind?: ModularAssetSubKind
  ): ModularAssetView => {
    const loc = locateAsset(id, preferredSubKind)
    if (!loc) throw new Error(`体模资产 "${id}" 不存在。`)
    const vStore = versionStoreForDir(loc.dir)
    vStore.activate(versionId)
    touchManifestUpdatedAt(loc)
    return getAsset(loc.id, loc.subKind)!
  }

  const starVersion = (
    id: string,
    versionId: string,
    starred?: boolean,
    preferredSubKind?: ModularAssetSubKind
  ): ModularAssetView => {
    const loc = locateAsset(id, preferredSubKind)
    if (!loc) throw new Error(`体模资产 "${id}" 不存在。`)
    const vStore = versionStoreForDir(loc.dir)
    vStore.star(versionId, starred)
    return getAsset(loc.id, loc.subKind)!
  }

  const deleteVersion = (
    id: string,
    versionId: string,
    preferredSubKind?: ModularAssetSubKind
  ): ModularAssetView => {
    const loc = locateAsset(id, preferredSubKind)
    if (!loc) throw new Error(`体模资产 "${id}" 不存在。`)
    const vStore = versionStoreForDir(loc.dir)
    vStore.remove(versionId)
    touchManifestUpdatedAt(loc)
    return getAsset(loc.id, loc.subKind)!
  }

  const getVersionStore = (
    id: string,
    preferredSubKind?: ModularAssetSubKind
  ): VersionStore<VersionMeta> | null => {
    const loc = locateAsset(id, preferredSubKind)
    if (!loc) return null
    return versionStoreForDir(loc.dir)
  }

  const resolveVersionFile = (
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null => {
    const loc = locateAsset(id)
    if (!loc) return null
    return versionStoreForDir(loc.dir).resolveFile(versionId, relPath)
  }

  const resolveActiveImageFile = (
    kind: ModularAssetDirKind | ModularAssetSubKind,
    id: string
  ): { absPath: string; mimeType: string; versionId: string } | null => {
    try {
      const dirKind = normalizeDirKind(kind)
      const { dir } = getItemDir(dirKind, id)
      if (!fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) return null
      const vStore = versionStoreForDir(dir)
      const active = vStore.active(MODULAR_IMAGE_SLOT)
      if (!active) return null
      const rel = active.files.image || Object.values(active.files)[0]
      if (!rel) return null
      const resolved = vStore.resolveFile(active.id, rel)
      if (!resolved) return null
      return { ...resolved, versionId: active.id }
    } catch {
      return null
    }
  }

  const countModularSnapshots = (
    kind: ModularAssetDirKind | ModularAssetSubKind,
    id: string
  ): number => {
    try {
      const dirKind = normalizeDirKind(kind)
      const { dir } = getItemDir(dirKind, id)
      if (!fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) return 0
      return versionStoreForDir(dir).list(MODULAR_IMAGE_SLOT).length
    } catch {
      return 0
    }
  }

  const restoreModularSnapshot = (
    kind: ModularAssetDirKind | ModularAssetSubKind,
    id: string
  ): boolean => {
    try {
      const dirKind = normalizeDirKind(kind)
      const { dir } = getItemDir(dirKind, id)
      if (!fs.existsSync(path.join(dir, ASSET_MANIFEST_FILE))) return false
      const vStore = versionStoreForDir(dir)
      const activeId = vStore.active(MODULAR_IMAGE_SLOT)?.id
      const prev = vStore.list(MODULAR_IMAGE_SLOT).find((e) => e.id !== activeId)
      if (!prev) return false
      vStore.activate(prev.id)
      const subKind: ModularAssetSubKind =
        dirKind === 'bodies' ? 'body' : dirKind === 'parts' ? 'part' : 'composite'
      touchManifestUpdatedAt({ subKind, dir })
      return true
    } catch {
      return false
    }
  }

  return {
    listBaseBodies,
    loadBaseBody,
    createBaseBody,
    saveBaseBody,
    saveBodyImageVersion,
    updateBaseBody,
    replaceBodyImage,
    deleteBaseBody,
    readBaseBodyBuffer,
    readBaseBodyDataUrl,
    listEquipmentParts,
    loadEquipmentPart,
    createEquipmentPart,
    saveEquipmentPart,
    savePartImageVersion,
    updateEquipmentPart,
    replacePartImage,
    deleteEquipmentPart,
    readEquipmentPartBuffer,
    readEquipmentPartDataUrl,
    listComposites,
    loadComposite,
    createComposite,
    saveComposite,
    saveCompositeVersion,
    updateComposite,
    replaceCompositeImage,
    deleteComposite,
    readCompositeBuffer,
    readCompositeDataUrl,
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
    countModularSnapshots,
    restoreModularSnapshot,
  }
}

export type ModularStore = ReturnType<typeof createModularStore>

const defaultStore = createModularStore()

export const listBaseBodies = defaultStore.listBaseBodies
export const loadBaseBody = defaultStore.loadBaseBody
export const createBaseBody = defaultStore.createBaseBody
export const saveBaseBody = defaultStore.saveBaseBody
export const updateBaseBody = defaultStore.updateBaseBody
export const replaceBodyImage = defaultStore.replaceBodyImage
export const deleteBaseBody = defaultStore.deleteBaseBody
export const readBaseBodyBuffer = defaultStore.readBaseBodyBuffer
export const readBaseBodyDataUrl = defaultStore.readBaseBodyDataUrl
export const listEquipmentParts = defaultStore.listEquipmentParts
export const loadEquipmentPart = defaultStore.loadEquipmentPart
export const createEquipmentPart = defaultStore.createEquipmentPart
export const saveEquipmentPart = defaultStore.saveEquipmentPart
export const updateEquipmentPart = defaultStore.updateEquipmentPart
export const replacePartImage = defaultStore.replacePartImage
export const deleteEquipmentPart = defaultStore.deleteEquipmentPart
export const readEquipmentPartBuffer = defaultStore.readEquipmentPartBuffer
export const readEquipmentPartDataUrl = defaultStore.readEquipmentPartDataUrl
export const listComposites = defaultStore.listComposites
export const loadComposite = defaultStore.loadComposite
export const createComposite = defaultStore.createComposite
export const saveComposite = defaultStore.saveComposite
export const updateComposite = defaultStore.updateComposite
export const replaceCompositeImage = defaultStore.replaceCompositeImage
export const deleteComposite = defaultStore.deleteComposite
export const readCompositeBuffer = defaultStore.readCompositeBuffer
export const readCompositeDataUrl = defaultStore.readCompositeDataUrl
export const countModularSnapshots = defaultStore.countModularSnapshots
export const restoreModularSnapshot = defaultStore.restoreModularSnapshot
