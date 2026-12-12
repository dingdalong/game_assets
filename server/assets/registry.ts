/**
 * Unified asset kind registry driving immutable static asset serving (`assetRoutes.ts`),
 * cross-asset lineage lookup, and registry-driven Bundle Hub operations across all workshops.
 *
 * Registers `character`, `modular`, `style`, `scene`, `prop`, and `ui`.
 * Every Bundle Hub operation (manifest collection, rename, lineage-protected delete,
 * non-destructive previous-version restore, upscale source resolution & version commit)
 * dispatches polymorphically through the registered entry for `AssetKind` with zero switches.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  buildImmutableAssetUrl,
  portraitSlot,
  type CharacterSingleSlot,
} from '../../shared/character.js'
import type { JobScope } from '../../shared/jobs.js'
import type { WorkshopKind } from '../../shared/pipelines.js'
import {
  getModularPartSlotMeta,
  PROP_ICON_CATEGORY_META,
  UI_CATEGORY_META,
  type AssetChromaSource,
  type AssetKind,
  type AssetLineageEntry,
  type AssetRef,
  type AssetUpscaleTargetSize,
  type BundleLineageRef,
  type BundleManifest,
  type BundleManifestEntry,
  type BundleOrphanCharacter,
  type BundleWorkshopKind,
  type Direction8,
  type VersionEntry,
  type VersionMeta,
} from '../../shared/types.js'
import { inspectPngFileMetrics, inspectPngMetrics } from '../services/bundleDirector.js'
import { createCharacterStore, type CharacterStore } from '../storage/characterStore.js'
import {
  assertInsideDir,
  atomicWriteJson,
  hasUnsafeRawId,
  sanitizeId,
} from '../storage/fsUtils.js'
import { findGamesReferencingStylePack } from '../storage/gameProjectStore.js'
import {
  createModularStore,
  MODULAR_IMAGE_SLOT,
  type ModularStore,
} from '../storage/modularStore.js'
import {
  createPropStore,
  PROP_BASE_SLOT,
  propVariantSlot,
  type PropSlot,
  type PropStore,
} from '../storage/propStore.js'
import {
  createSceneStore,
  SCENE_LAYERS_BATCH_SLOT,
  SCENE_MASTER_SLOT,
  SCENE_TILE_SLOT,
  sceneObjectSlot,
  type SceneSingleSlot,
  type SceneStore,
} from '../storage/sceneStore.js'
import { createStyleAssetRegistryEntry } from '../storage/stylePackStore.js'
import {
  createUiStore,
  UI_BASE_SLOT,
  type UiSlot,
  type UiStore,
} from '../storage/uiStore.js'
import { createVersionStore, type VersionStore } from '../storage/versionStore.js'

const DEFAULT_GAMES_DIR = path.join(process.cwd(), 'games')
const BUNDLE_AUDIT_DIR_NAME = '_bundle_audit'
const BUNDLE_AUDIT_ASSET_ID = 'audit'
const BUNDLE_AUDIT_SHEET_SLOT = 'sheet'
const BUNDLE_AUDIT_UPLOAD_SLOT = 'upload'
const BUNDLE_EXPORT_META_FILE = 'export_meta.json'

const GAME_WORKSHOP_ORDER: readonly BundleWorkshopKind[] = [
  'character',
  'modular',
  'scene',
  'prop',
  'ui',
] as const

export interface AssetScopeContext {
  scope: JobScope
  gamesRootDir?: string
  stylesRootDir?: string
}

export interface AssetListSummary {
  id: string
  name: string
  updatedAt: string
  previewUrl?: string
  lineage?: AssetLineageEntry[]
}

export interface RawManifestSlotEntry {
  ref: AssetRef & { slot: string }
  subKind: string
  name: string
  categoryLabel: string
  imageUrl: string
  activeVersionId: string | null
  chromaSource?: AssetChromaSource
  absPath: string | null
  hasSvg?: boolean
  versionCount: number
  canRestorePrevious: boolean
  lineage: AssetLineageEntry[]
  href: string
  updatedAt: string
}

export interface ResolvedActiveImageInfo {
  name: string
  categoryLabel: string
  /** Optional workshop sub-kind (e.g. modular `'body' | 'part' | 'composite'`) for aligned lock paths */
  subKind?: string
  versionId: string
  absPath: string
  mimeType: string
  chromaSource?: AssetChromaSource
  href: string
}

export interface ResolvedUpscaleSource extends ResolvedActiveImageInfo {
  ref: AssetRef & { slot: string }
  buffer: Buffer
  width: number
  height: number
  hasAlphaBorder: boolean
}

export interface CommitUpscaledVersionMeta {
  label: string
  targetSize: AssetUpscaleTargetSize
  mode: 'ai_nb3' | 'pixel_nearest'
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
}

export interface CommittedUpscaledVersion {
  ref: AssetRef & { slot: string }
  versionId: string
  imageUrl: string
  chromaSource?: AssetChromaSource
}

export interface AssetStoreAdapter {
  list(ctx: AssetScopeContext): AssetListSummary[]
  exists(ctx: AssetScopeContext, id: string, slot?: string): boolean
  rename?(ctx: AssetScopeContext, id: string, name: string, slot?: string): unknown
  remove?(ctx: AssetScopeContext, id: string, slot?: string): boolean
  resolveVersionFile(
    ctx: AssetScopeContext,
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null
  getVersionStore?(ctx: AssetScopeContext, id: string): VersionStore<VersionMeta> | null
  listManifestEntries?(ctx: AssetScopeContext): RawManifestSlotEntry[]
  listOrphans?(ctx: AssetScopeContext): BundleOrphanCharacter[]
  activateVersion?(ctx: AssetScopeContext, id: string, versionId: string): unknown
  resolveActiveImage?(
    ctx: AssetScopeContext,
    id: string,
    slot: string,
    versionId?: string | null
  ): ResolvedActiveImageInfo | null
  commitUpscaledVersion?(
    ctx: AssetScopeContext,
    id: string,
    slot: string,
    pngBuffer: Buffer,
    meta: CommitUpscaledVersionMeta
  ): CommittedUpscaledVersion
}

export interface AssetRegistryEntry {
  kind: AssetKind
  workshop: WorkshopKind
  label: string
  /** Whether assets of this kind live inside `games/<gameId>/` or global `styles/` */
  scopeKind: 'game' | 'styles'
  store: AssetStoreAdapter
  primarySlot: string
  exportSlots: readonly string[]
}

export interface DownstreamLineageMatch {
  ref: AssetRef
  name: string
  relation: string
  label?: string
}

export type RemoveAssetResult =
  | {
      ok: true
      deleted: true
      ref: AssetRef & { slot: string }
      blockedBy: []
      message: string
    }
  | {
      ok: false
      deleted: false
      ref: AssetRef & { slot: string }
      blockedBy: DownstreamLineageMatch[]
      message: string
    }

export interface RestorePreviousVersionResult {
  ref: AssetRef & { slot: string }
  previousVersionId: string | null
  activeVersionId: string
  activeVersionNumber: number
  activeVersionLabel: string
  chromaSource?: AssetChromaSource
  imageUrl: string
  versionCount: number
}

export interface BundleExportMeta {
  lastSyncedAt: string
  lastSyncedDir: string
}

const registry = new Map<AssetKind, AssetRegistryEntry>()

function resolveGameDirForContext(ctx: AssetScopeContext): {
  safeGameId: string
  gameDir: string
} {
  if (ctx.scope.kind !== 'game' || !ctx.scope.gameId) {
    throw new Error('该操作必须指定游戏项目作用域（gameId）。')
  }
  const gamesRoot = path.resolve(ctx.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const safeGameId = sanitizeId(ctx.scope.gameId, 'game', 48)
  const gameDir = assertInsideDir(gamesRoot, path.join(gamesRoot, safeGameId), {
    errorMessage: '非法游戏项目目录路径。',
  })
  return { safeGameId, gameDir }
}

function getBundleAuditVersionStore(ctx: AssetScopeContext): {
  safeGameId: string
  auditDir: string
  vStore: VersionStore<VersionMeta>
} {
  const { safeGameId, gameDir } = resolveGameDirForContext(ctx)
  const auditDir = assertInsideDir(gameDir, path.join(gameDir, BUNDLE_AUDIT_DIR_NAME), {
    errorMessage: '非法整包体检目录路径。',
  })
  return {
    safeGameId,
    auditDir,
    vStore: createVersionStore<VersionMeta>(auditDir, {
      limits: {
        [BUNDLE_AUDIT_SHEET_SLOT]: 6,
        [BUNDLE_AUDIT_UPLOAD_SLOT]: 4,
      },
    }),
  }
}

export interface StaticAssetResolverEntry {
  kind: 'bundle'
  workshop: 'bundle'
  label: string
  scopeKind: 'game'
  primarySlot: string
  exportSlots: readonly string[]
  store: AssetStoreAdapter
}

/**
 * Internal read-only resolver for immutable Bundle Audit contact sheets served via
 * `GET /api/assets/bundle/audit/v/<versionId>/<relPath>?gameId=<gameId>`.
 * Kept outside `registry` Map so `listAssetRegistryEntries()` stays strictly the 6 AssetKinds.
 */
const bundleAuditStaticEntry: StaticAssetResolverEntry = {
  kind: 'bundle',
  workshop: 'bundle',
  label: '整包巡检图',
  scopeKind: 'game',
  primarySlot: BUNDLE_AUDIT_SHEET_SLOT,
  exportSlots: [BUNDLE_AUDIT_SHEET_SLOT],
  store: {
    list: () => [],
    exists: (_ctx, id) => id === BUNDLE_AUDIT_ASSET_ID,
    resolveVersionFile(ctx, id, versionId, relPath) {
      if (id !== BUNDLE_AUDIT_ASSET_ID) return null
      const { auditDir, vStore } = getBundleAuditVersionStore(ctx)
      if (!fs.existsSync(auditDir)) return null
      return vStore.resolveFile(versionId, relPath)
    },
  },
}

export function createGameAssetScope(
  gameId: string,
  gamesRootDir?: string
): AssetScopeContext {
  return {
    scope: { kind: 'game', gameId },
    ...(gamesRootDir ? { gamesRootDir } : {}),
  }
}

export function bundleEntryKey(ref: AssetRef): string {
  return `${ref.kind}:${ref.id}:${ref.slot ?? ''}`
}

export function registerAssetKind(entry: AssetRegistryEntry): void {
  registry.set(entry.kind, entry)
}

export function getAssetRegistryEntry(
  kind: string
): AssetRegistryEntry | StaticAssetResolverEntry | undefined {
  if (kind === 'bundle') return bundleAuditStaticEntry
  return registry.get(kind as AssetKind)
}

export function listAssetRegistryEntries(): AssetRegistryEntry[] {
  return Array.from(registry.values())
}

function requireRegisteredEntry(kind: AssetKind): AssetRegistryEntry {
  const entry = registry.get(kind)
  if (!entry) {
    throw new Error(`未注册的资产类型：${String(kind)}`)
  }
  return entry
}

function normalizeRef(ref: AssetRef): {
  entry: AssetRegistryEntry
  normalized: AssetRef & { slot: string }
} {
  const entry = requireRegisteredEntry(ref.kind)
  const id = String(ref.id || '').trim()
  if (hasUnsafeRawId(id)) {
    throw new Error('非法的资产 ID，已拒绝操作。')
  }
  const slot = ref.slot?.trim() || entry.primarySlot
  if (!slot || slot.includes('\0') || slot.includes('..') || slot.includes('\\')) {
    throw new Error('非法的资产槽位标识，已拒绝操作。')
  }
  return {
    entry,
    normalized: { kind: entry.kind, id, slot },
  }
}

function isWholeAssetSlot(entry: AssetRegistryEntry, slot?: string): boolean {
  return !slot || slot === entry.primarySlot
}

/**
 * Find every registered asset inside the same scope whose `lineage` references `target`.
 * Whole-asset queries (omitted slot or `primarySlot`) match any slot recorded in upstream links
 * (e.g. `modular/image` matches `modular/<id>/body` and `scene/master` matches `scene/<id>/object:<obj>`).
 */
export function findDownstreamLineage(
  ctx: AssetScopeContext,
  target: AssetRef
): DownstreamLineageMatch[] {
  const targetEntry = registry.get(target.kind)
  const wholeAsset = targetEntry ? isWholeAssetSlot(targetEntry, target.slot) : !target.slot
  const matches: DownstreamLineageMatch[] = []
  const seen = new Set<string>()

  for (const entry of registry.values()) {
    if (entry.scopeKind !== ctx.scope.kind) continue
    for (const item of entry.store.list(ctx)) {
      for (const link of item.lineage || []) {
        if (link.ref.kind !== target.kind || link.ref.id !== target.id) continue
        if (!wholeAsset && target.slot && link.ref.slot && link.ref.slot !== target.slot) {
          continue
        }
        const dedupeKey = `${entry.kind}:${item.id}:${link.relation}:${link.label ?? ''}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        matches.push({
          ref: { kind: entry.kind, id: item.id },
          name: item.name,
          relation: link.relation,
          ...(link.label ? { label: link.label } : {}),
        })
      }
    }
  }
  return matches
}

/**
 * Filter `findDownstreamLineage` down to true blocking downstream dependents
 * (excludes self-links and upstream forward back-pointers such as `promoted_to_prop`).
 */
export function findBlockingDownstreamLineage(
  ctx: AssetScopeContext,
  target: AssetRef
): DownstreamLineageMatch[] {
  return findDownstreamLineage(ctx, target).filter((match) => {
    if (match.ref.kind === target.kind && match.ref.id === target.id) return false
    if (target.kind === 'prop' && match.relation === 'promoted_to_prop') return false
    return true
  })
}

function resolveVersionImageFile(
  vStore: VersionStore<VersionMeta>,
  slot: string,
  versionId?: string | null
): { entry: VersionEntry<VersionMeta>; absPath: string; mimeType: string; relPath: string } | null {
  let entry: VersionEntry<VersionMeta> | null = null
  if (versionId) {
    const candidate = vStore.get(versionId)
    if (candidate && candidate.slot === slot) {
      entry = candidate
    }
  }
  if (!entry) {
    entry = vStore.active(slot)
  }
  if (!entry) return null
  const relPath = entry.files.image || entry.files.strip || Object.values(entry.files)[0]
  if (!relPath) return null
  const resolved = vStore.resolveFile(entry.id, relPath)
  if (!resolved) return null
  return {
    entry,
    absPath: resolved.absPath,
    mimeType: resolved.mimeType,
    relPath,
  }
}

// ============================================================================
// High-Level Registry-Driven Operations (Zero Switches)
// ============================================================================

function toBundleLineageRef(
  match: DownstreamLineageMatch,
  nameByAssetKey: ReadonlyMap<string, string>
): BundleLineageRef {
  const workshop =
    match.ref.kind === 'style' ? 'style' : (match.ref.kind as BundleWorkshopKind)
  const resolvedName =
    match.name || nameByAssetKey.get(`${match.ref.kind}:${match.ref.id}`) || match.ref.id
  return {
    ref: match.ref,
    workshop,
    name: resolvedName,
    relation: match.relation,
    ...(match.label ? { label: match.label } : {}),
  }
}

export function listEntries(
  ctx: AssetScopeContext,
  kind: BundleWorkshopKind
): BundleManifestEntry[] {
  const entry = requireRegisteredEntry(kind)
  if (entry.scopeKind !== ctx.scope.kind) return []
  const rawList = entry.store.listManifestEntries?.(ctx) ?? []
  const nameByAssetKey = new Map<string, string>()
  for (const reg of registry.values()) {
    if (reg.scopeKind !== ctx.scope.kind) continue
    for (const item of reg.store.list(ctx)) {
      nameByAssetKey.set(`${reg.kind}:${item.id}`, item.name)
    }
  }

  return rawList.map((raw) => {
    const metrics = inspectPngFileMetrics(raw.absPath)
    const downstream = findBlockingDownstreamLineage(ctx, raw.ref)
    const downstreamRefs = downstream.map((m) => toBundleLineageRef(m, nameByAssetKey))
    const upstreamRefs: BundleLineageRef[] = (raw.lineage || []).map((link) => {
      const workshop =
        link.ref.kind === 'style' ? 'style' : (link.ref.kind as BundleWorkshopKind)
      return {
        ref: link.ref,
        workshop,
        name: nameByAssetKey.get(`${link.ref.kind}:${link.ref.id}`) || link.label || link.ref.id,
        relation: link.relation,
        ...(link.label ? { label: link.label } : {}),
      }
    })

    return {
      key: bundleEntryKey(raw.ref),
      ref: raw.ref,
      kind,
      workshop: kind,
      subKind: raw.subKind,
      name: raw.name,
      categoryLabel: raw.categoryLabel,
      imageUrl: raw.imageUrl,
      activeVersionId: raw.activeVersionId,
      ...(raw.chromaSource ? { chromaSource: raw.chromaSource } : {}),
      width: metrics.width,
      height: metrics.height,
      hasAlphaBorder: metrics.hasAlphaBorder,
      ...(raw.hasSvg !== undefined ? { hasSvg: raw.hasSvg } : {}),
      versionCount: raw.versionCount,
      canRestorePrevious: raw.canRestorePrevious,
      downstreamCount: downstreamRefs.length,
      downstreamRefs,
      upstreamRefs,
      href: raw.href,
      updatedAt: raw.updatedAt,
    }
  })
}

export function listManifest(ctx: AssetScopeContext): {
  items: BundleManifestEntry[]
  orphanCharacters: BundleOrphanCharacter[]
  counts: BundleManifest['counts']
} {
  const items: BundleManifestEntry[] = []
  const orphanCharacters: BundleOrphanCharacter[] = []
  const counts: BundleManifest['counts'] = {
    character: 0,
    modular: 0,
    scene: 0,
    prop: 0,
    ui: 0,
    total: 0,
  }

  for (const kind of GAME_WORKSHOP_ORDER) {
    const entry = registry.get(kind)
    if (!entry || entry.scopeKind !== ctx.scope.kind) continue
    const kindItems = listEntries(ctx, kind)
    counts[kind] = kindItems.length
    items.push(...kindItems)
    if (entry.store.listOrphans) {
      orphanCharacters.push(...entry.store.listOrphans(ctx))
    }
  }

  counts.total = items.length
  return { items, orphanCharacters, counts }
}

export function getSummary(
  ctx: AssetScopeContext,
  ref: AssetRef
): BundleManifestEntry | null {
  const { entry, normalized } = normalizeRef(ref)
  if (entry.scopeKind !== 'game') return null
  const entries = listEntries(ctx, entry.kind as BundleWorkshopKind)
  return (
    entries.find(
      (item) => item.ref.id === normalized.id && item.ref.slot === normalized.slot
    ) ?? null
  )
}

export function renameAsset(
  ctx: AssetScopeContext,
  ref: AssetRef,
  name: string
): { ref: AssetRef & { slot: string }; name: string } {
  const trimmed = String(name || '').trim()
  if (!trimmed) {
    throw new Error('新名称不能为空。')
  }
  const { entry, normalized } = normalizeRef(ref)
  if (!entry.store.exists(ctx, normalized.id, normalized.slot)) {
    throw new Error(`未找到目标${entry.label}资产 "${normalized.id}"。`)
  }
  if (!entry.store.rename) {
    throw new Error(`${entry.label}资产暂不支持直接重命名。`)
  }
  entry.store.rename(ctx, normalized.id, trimmed, normalized.slot)
  return { ref: normalized, name: trimmed }
}

export function removeAsset(
  ctx: AssetScopeContext,
  ref: AssetRef,
  options?: { force?: boolean }
): RemoveAssetResult {
  const { entry, normalized } = normalizeRef(ref)
  if (!entry.store.exists(ctx, normalized.id, normalized.slot)) {
    throw new Error(`未找到目标${entry.label}资产 "${normalized.id}"。`)
  }
  if (!entry.store.remove) {
    throw new Error(`${entry.label}资产暂不支持直接删除。`)
  }

  const downstream = findBlockingDownstreamLineage(ctx, normalized)
  if (downstream.length > 0 && !options?.force) {
    const previewNames = downstream
      .map((d) => `「${d.name}」`)
      .slice(0, 3)
      .join('、')
    const suffix = downstream.length > 3 ? ` 等 ${downstream.length} 项` : ''
    return {
      ok: false,
      deleted: false,
      ref: normalized,
      blockedBy: downstream,
      message: `删除保护：该资产正被下游资产 ${previewNames}${suffix} 引用，请先确认是否强制删除。`,
    }
  }

  const removed = entry.store.remove(ctx, normalized.id, normalized.slot)
  if (!removed) {
    throw new Error(`未找到目标${entry.label}资产 "${normalized.id}"。`)
  }

  return {
    ok: true,
    deleted: true,
    ref: normalized,
    blockedBy: [],
    message: `已永久删除${entry.label}资产。`,
  }
}

/**
 * Non-destructively restore a slot's active pointer in `versionStore` to the previous version.
 * Steps backwards through newest-first history (`entries[activeIdx + 1]`) and wraps to the
 * newest alternate version when already at the oldest entry, preserving every version file and
 * each version's own `chromaSource`. Fixes character `master` previous-version restore cleanly.
 */
export function restorePreviousVersion(
  ctx: AssetScopeContext,
  ref: AssetRef
): RestorePreviousVersionResult {
  const { entry, normalized } = normalizeRef(ref)
  if (!entry.store.exists(ctx, normalized.id, normalized.slot)) {
    throw new Error(`未找到目标${entry.label}资产 "${normalized.id}"。`)
  }
  const vStore = entry.store.getVersionStore?.(ctx, normalized.id)
  if (!vStore) {
    throw new Error(`目标${entry.label}资产未启用版本库，无法恢复上一版。`)
  }

  const slotEntries = vStore.list(normalized.slot)
  if (slotEntries.length < 2) {
    throw new Error('该资产当前槽位暂无可恢复的上一版本。')
  }

  const currentActive = vStore.active(normalized.slot)
  const activeIdx = currentActive
    ? slotEntries.findIndex((item) => item.id === currentActive.id)
    : -1
  const target =
    activeIdx >= 0 && activeIdx + 1 < slotEntries.length
      ? slotEntries[activeIdx + 1]
      : slotEntries.find((item) => item.id !== currentActive?.id)

  if (!target) {
    throw new Error('该资产当前槽位暂无可恢复的上一版本。')
  }

  if (entry.store.activateVersion) {
    entry.store.activateVersion(ctx, normalized.id, target.id)
  } else {
    vStore.activate(target.id)
  }

  const relPath = target.files.image || target.files.strip || Object.values(target.files)[0] || 'image.png'
  const gameId = ctx.scope.kind === 'game' ? ctx.scope.gameId : null
  const imageUrl = buildImmutableAssetUrl(gameId, entry.kind, normalized.id, target.id, relPath)

  return {
    ref: normalized,
    previousVersionId: currentActive?.id ?? null,
    activeVersionId: target.id,
    activeVersionNumber: target.number,
    activeVersionLabel: target.label,
    ...(target.meta.chromaSource ? { chromaSource: target.meta.chromaSource } : {}),
    imageUrl,
    versionCount: slotEntries.length,
  }
}

export function resolveForUpscale(
  ctx: AssetScopeContext,
  ref: AssetRef,
  versionId?: string | null
): ResolvedUpscaleSource {
  const { entry, normalized } = normalizeRef(ref)
  const resolved = entry.store.resolveActiveImage?.(ctx, normalized.id, normalized.slot, versionId)
  if (!resolved || !fs.existsSync(resolved.absPath)) {
    throw new Error(`未找到 ${entry.label} "${normalized.id}" (${normalized.slot}) 对应的源图文件，无法执行超分。`)
  }
  const buffer = fs.readFileSync(resolved.absPath)
  const metrics = inspectPngMetrics(buffer)
  if (metrics.width <= 0 || metrics.height <= 0) {
    throw new Error('源 PNG 无法解析或尺寸异常，无法执行超分。')
  }
  return {
    ref: normalized,
    ...resolved,
    buffer,
    width: metrics.width,
    height: metrics.height,
    hasAlphaBorder: metrics.hasAlphaBorder,
  }
}

export function commitUpscaledVersion(
  ctx: AssetScopeContext,
  ref: AssetRef,
  pngBuffer: Buffer,
  meta: CommitUpscaledVersionMeta
): CommittedUpscaledVersion {
  const { entry, normalized } = normalizeRef(ref)
  if (!entry.store.commitUpscaledVersion) {
    throw new Error(`${entry.label}资产暂不支持写回超分版本。`)
  }
  return entry.store.commitUpscaledVersion(ctx, normalized.id, normalized.slot, pngBuffer, meta)
}

export function cleanupOrphanCharacters(ctx: AssetScopeContext): {
  deletedCount: number
  deletedIds: string[]
} {
  const charEntry = requireRegisteredEntry('character')
  const orphans = charEntry.store.listOrphans?.(ctx) ?? []
  const deletedIds: string[] = []
  for (const orphan of orphans) {
    if (charEntry.store.remove?.(ctx, orphan.id)) {
      deletedIds.push(orphan.id)
    }
  }
  return {
    deletedCount: deletedIds.length,
    deletedIds,
  }
}

// ============================================================================
// Bundle Audit Sheet & Export Marker Storage (`games/<gameId>/_bundle_audit/`)
// ============================================================================

export function saveBundleAuditSheet(
  ctx: AssetScopeContext,
  pngBuffer: Buffer,
  meta?: { label?: string; jobId?: string }
): { versionId: string; url: string } {
  const { safeGameId, vStore } = getBundleAuditVersionStore(ctx)
  const entry = vStore.add({
    slot: BUNDLE_AUDIT_SHEET_SLOT,
    label: meta?.label || '跨资产风格体检总览图',
    files: {
      image: {
        filename: 'sheet.png',
        data: pngBuffer,
      },
    },
    jobId: meta?.jobId,
    fallbackChroma: 'transparent',
  })
  const url = `/api/assets/bundle/${BUNDLE_AUDIT_ASSET_ID}/v/${encodeURIComponent(entry.id)}/sheet.png?gameId=${encodeURIComponent(safeGameId)}`
  return { versionId: entry.id, url }
}

export function saveBundleUploadedSheet(
  ctx: AssetScopeContext,
  pngBuffer: Buffer,
  meta?: { label?: string; jobId?: string }
): { versionId: string; absPath: string } {
  const { vStore } = getBundleAuditVersionStore(ctx)
  const entry = vStore.add({
    slot: BUNDLE_AUDIT_UPLOAD_SLOT,
    label: meta?.label || '自定义上传体检拼图',
    files: {
      image: {
        filename: 'sheet.png',
        data: pngBuffer,
      },
    },
    jobId: meta?.jobId,
    fallbackChroma: 'transparent',
  })
  const resolved = vStore.resolveFile(entry.id, 'sheet.png')
  if (!resolved) {
    throw new Error('保存上传体检拼图失败。')
  }
  return { versionId: entry.id, absPath: resolved.absPath }
}

export function readBundleAuditSheetBuffer(
  ctx: AssetScopeContext,
  versionId: string,
  relPath = 'sheet.png'
): { buffer: Buffer; mimeType: string } | null {
  const { auditDir, vStore } = getBundleAuditVersionStore(ctx)
  if (!fs.existsSync(auditDir)) return null
  const resolved = vStore.resolveFile(versionId, relPath)
  if (!resolved) return null
  return {
    buffer: fs.readFileSync(resolved.absPath),
    mimeType: resolved.mimeType,
  }
}

export function writeBundleExportMeta(ctx: AssetScopeContext, meta: BundleExportMeta): void {
  const { auditDir } = getBundleAuditVersionStore(ctx)
  fs.mkdirSync(auditDir, { recursive: true })
  atomicWriteJson(path.join(auditDir, BUNDLE_EXPORT_META_FILE), meta)
}

export function readBundleExportMeta(ctx: AssetScopeContext): BundleExportMeta | null {
  try {
    const { auditDir } = getBundleAuditVersionStore(ctx)
    const metaPath = path.join(auditDir, BUNDLE_EXPORT_META_FILE)
    if (!fs.existsSync(metaPath)) return null
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<BundleExportMeta>
    if (typeof parsed.lastSyncedAt === 'string' && typeof parsed.lastSyncedDir === 'string') {
      return {
        lastSyncedAt: parsed.lastSyncedAt,
        lastSyncedDir: parsed.lastSyncedDir,
      }
    }
    return null
  } catch (err) {
    console.error('[registry] Failed to read bundle export meta:', err)
    return null
  }
}

// ============================================================================
// Unified Game Asset Adapter Factory (`character`, `modular`, `scene`, `prop`, `ui`)
// ============================================================================

interface CommonVersionedStore {
  getVersionStore: (id: string) => VersionStore<VersionMeta> | null
  activateVersion: (id: string, versionId: string) => unknown
}

interface GameAssetAdapterSpec<TStore extends CommonVersionedStore> {
  kind: BundleWorkshopKind
  label: string
  subdir: string
  dirErrorMessage: string
  primarySlot: string
  exportSlots: readonly string[]
  createStore: (dir: string, safeGameId: string) => TStore
  list: (store: TStore) => AssetListSummary[]
  hasAsset: (store: TStore, id: string, slot?: string) => boolean
  rename: (store: TStore, id: string, name: string, slot?: string) => unknown
  remove: (store: TStore, id: string, slot?: string) => boolean
  resolveVersionFile: (
    store: TStore,
    id: string,
    versionId: string,
    relPath: string
  ) => { absPath: string; mimeType: string } | null
  listManifestEntries: (store: TStore, safeGameId: string) => RawManifestSlotEntry[]
  listOrphans?: (store: TStore) => BundleOrphanCharacter[]
  describeActiveImage: (
    store: TStore,
    safeGameId: string,
    id: string,
    slot: string,
    entry: VersionEntry<VersionMeta>
  ) => {
    name: string
    categoryLabel: string
    subKind?: string
    chromaSource?: AssetChromaSource
    href: string
  } | null
  commitUpscaledVersion: (
    store: TStore,
    safeGameId: string,
    id: string,
    slot: string,
    pngBuffer: Buffer,
    meta: CommitUpscaledVersionMeta
  ) => CommittedUpscaledVersion
}

function createGameAssetAdapter<TStore extends CommonVersionedStore>(
  spec: GameAssetAdapterSpec<TStore>
): AssetRegistryEntry {
  const getScopedStore = (ctx: AssetScopeContext): { safeGameId: string; store: TStore } => {
    const { safeGameId, gameDir } = resolveGameDirForContext(ctx)
    const dir = assertInsideDir(gameDir, path.join(gameDir, spec.subdir), {
      errorMessage: spec.dirErrorMessage,
    })
    return { safeGameId, store: spec.createStore(dir, safeGameId) }
  }

  return {
    kind: spec.kind,
    workshop: spec.kind,
    label: spec.label,
    scopeKind: 'game',
    primarySlot: spec.primarySlot,
    exportSlots: spec.exportSlots,
    store: {
      list: (ctx) => spec.list(getScopedStore(ctx).store),
      exists: (ctx, id, slot) => {
        if (hasUnsafeRawId(id)) return false
        return spec.hasAsset(getScopedStore(ctx).store, id, slot)
      },
      rename: (ctx, id, name, slot) => spec.rename(getScopedStore(ctx).store, id, name, slot),
      remove: (ctx, id, slot) => spec.remove(getScopedStore(ctx).store, id, slot),
      resolveVersionFile: (ctx, id, versionId, relPath) =>
        spec.resolveVersionFile(getScopedStore(ctx).store, id, versionId, relPath),
      getVersionStore: (ctx, id) => getScopedStore(ctx).store.getVersionStore(id),
      activateVersion: (ctx, id, versionId) =>
        getScopedStore(ctx).store.activateVersion(id, versionId),
      listManifestEntries: (ctx) => {
        const { safeGameId, store } = getScopedStore(ctx)
        return spec.listManifestEntries(store, safeGameId)
      },
      ...(spec.listOrphans
        ? { listOrphans: (ctx: AssetScopeContext) => spec.listOrphans!(getScopedStore(ctx).store) }
        : {}),
      resolveActiveImage(ctx, id, slot, versionId) {
        const { safeGameId, store } = getScopedStore(ctx)
        const vStore = store.getVersionStore(id)
        if (!vStore) return null
        const targetSlot = slot || spec.primarySlot
        const resolved = resolveVersionImageFile(vStore, targetSlot, versionId)
        if (!resolved) return null
        const desc = spec.describeActiveImage(store, safeGameId, id, targetSlot, resolved.entry)
        if (!desc) return null
        return {
          ...desc,
          versionId: resolved.entry.id,
          absPath: resolved.absPath,
          mimeType: resolved.mimeType,
        }
      },
      commitUpscaledVersion(ctx, id, slot, pngBuffer, meta) {
        const { safeGameId, store } = getScopedStore(ctx)
        return spec.commitUpscaledVersion(
          store,
          safeGameId,
          id,
          slot || spec.primarySlot,
          pngBuffer,
          meta
        )
      },
    },
  }
}

function workshopHref(safeGameId: string, workshop: BundleWorkshopKind, id: string, step: string) {
  return `/g/${encodeURIComponent(safeGameId)}/${workshop}/${encodeURIComponent(id)}/${step}`
}

function buildUpscaleResult(
  safeGameId: string,
  kind: BundleWorkshopKind,
  id: string,
  slot: string,
  version: VersionEntry<VersionMeta>,
  imageUrl?: string
): CommittedUpscaledVersion {
  return {
    ref: { kind, id, slot },
    versionId: version.id,
    imageUrl:
      imageUrl ||
      buildImmutableAssetUrl(safeGameId, kind, id, version.id, version.files.image || 'image.png'),
    chromaSource: version.meta.chromaSource,
  }
}

// ============================================================================
// Registered Asset Kinds (5 Game-Scoped Workshops + 1 Global Style Scope)
// ============================================================================

registerAssetKind(
  createGameAssetAdapter<CharacterStore>({
    kind: 'character',
    label: '角色',
    subdir: 'characters',
    dirErrorMessage: '非法角色目录路径。',
    primarySlot: 'master',
    exportSlots: ['master', 'portraits', 'anchors', 'actions'],
    createStore: (dir, gameId) => createCharacterStore(dir, { gameId }),
    list: (store) =>
      store.list().map((s) => ({
        id: s.id,
        name: s.name,
        updatedAt: s.updatedAt,
        previewUrl: s.previewUrl,
        lineage: store.get(s.id)?.lineage || [],
      })),
    hasAsset: (store, id, slot) => {
      if (!store.getView(id)) return false
      if (!slot || slot === 'master') return true
      return (store.getVersionStore(id)?.list(slot).length ?? 0) > 0
    },
    rename: (store, id, name) => store.rename(id, name),
    remove: (store, id, slot) => {
      if (slot?.startsWith('variant:')) {
        store.deleteVariant(id, slot.slice('variant:'.length))
        return true
      }
      if (slot?.startsWith('portrait:')) {
        store.deletePortrait(id, slot.slice('portrait:'.length))
        return true
      }
      return store.deleteCharacter(id)
    },
    resolveVersionFile: (store, id, versionId, relPath) =>
      store.resolveAssetFile(id, versionId, relPath),
    listManifestEntries: (store, safeGameId) => {
      const out: RawManifestSlotEntry[] = []
      for (const summary of store.list()) {
        const view = store.getView(summary.id)
        if (!view) continue
        const vStore = store.getVersionStore(summary.id)

        // 1) Active Master sprite
        const resolvedMaster = view.master ? store.resolveActiveFile(summary.id, 'master') : null
        if (view.master && resolvedMaster && fs.existsSync(resolvedMaster.absPath)) {
          const versionCount = vStore?.list('master').length ?? 0
          out.push({
            ref: { kind: 'character', id: summary.id, slot: 'master' },
            subKind: 'master',
            name: summary.name,
            categoryLabel: '角色定妆原图',
            imageUrl: view.master.imageUrl || summary.masterUrl || summary.previewUrl || '',
            activeVersionId: view.master.versionId,
            chromaSource: view.master.chromaSource,
            absPath: resolvedMaster.absPath,
            versionCount,
            canRestorePrevious: versionCount >= 2,
            lineage: view.lineage || [],
            href: workshopHref(safeGameId, 'character', summary.id, 'master'),
            updatedAt: summary.updatedAt,
          })
        }

        // 2) Active Character Portraits (`portrait:<id>`)
        for (const portrait of view.portraits || []) {
          const pSlot = portraitSlot(portrait.id)
          const resolvedPortrait = store.resolveActiveFile(summary.id, pSlot)
          if (!resolvedPortrait || !fs.existsSync(resolvedPortrait.absPath)) continue
          const versionCount = vStore?.list(pSlot).length ?? 0
          out.push({
            ref: { kind: 'character', id: summary.id, slot: pSlot },
            subKind: 'portrait',
            name: `${summary.name} · ${portrait.label}`,
            categoryLabel: '角色立绘',
            imageUrl: portrait.imageUrl || portrait.previewUrl || '',
            activeVersionId: portrait.versionId,
            chromaSource: portrait.chromaSource || 'transparent',
            absPath: resolvedPortrait.absPath,
            versionCount,
            canRestorePrevious: versionCount >= 2,
            lineage: view.lineage || [],
            href: workshopHref(safeGameId, 'character', summary.id, 'portrait'),
            updatedAt: portrait.createdAt || summary.updatedAt,
          })
        }
      }
      return out
    },
    listOrphans: (store) => {
      const orphans: BundleOrphanCharacter[] = []
      for (const summary of store.list()) {
        const view = store.getView(summary.id)
        if (!view) continue
        const resolved = store.resolveActiveFile(summary.id, 'master')
        const hasMasterFile = Boolean(view.master && resolved && fs.existsSync(resolved.absPath))
        const hasAnyAnchor = Object.keys(view.anchors || {}).length > 0
        const hasAnyPortrait = (view.portraits?.length ?? 0) > 0
        if (!hasMasterFile && !hasAnyAnchor && !hasAnyPortrait) {
          orphans.push({
            id: summary.id,
            name: summary.name,
            reason: '缺少正面定妆图、角色立绘且无任何 8 向锚点',
            updatedAt: summary.updatedAt,
          })
        }
      }
      return orphans
    },
    describeActiveImage: (store, safeGameId, id, slot, entry) => {
      const view = store.getView(id)
      if (!view) return null
      if (slot.startsWith('portrait:')) {
        const pid = slot.slice('portrait:'.length)
        const portrait = (view.portraits || []).find((p) => p.id === pid)
        return {
          name: portrait ? `${view.name} · ${portrait.label}` : view.name,
          categoryLabel: '角色立绘',
          chromaSource: entry.meta.chromaSource ?? portrait?.chromaSource ?? 'transparent',
          href: workshopHref(safeGameId, 'character', view.id, 'portrait'),
        }
      }
      return {
        name: view.name,
        categoryLabel: slot === 'master' ? '角色定妆原图' : `角色 (${slot})`,
        chromaSource: entry.meta.chromaSource ?? view.chromaHex,
        href: workshopHref(safeGameId, 'character', view.id, 'master'),
      }
    },
    commitUpscaledVersion: (store, safeGameId, id, slot, pngBuffer, meta) => {
      if (slot === 'master') {
        const saved = store.saveMasterVersion(id, {
          pngBuffer,
          label: meta.label,
          jobId: meta.jobId,
          interactionId: meta.interactionId,
          chromaSource: meta.chromaSource,
          fallbackChroma: meta.fallbackChroma,
        })
        return buildUpscaleResult(safeGameId, 'character', id, 'master', saved.version, saved.view.master?.imageUrl)
      }
      if (slot.startsWith('anchor:')) {
        const saved = store.saveAnchorVersion(id, {
          direction: slot.slice('anchor:'.length) as Direction8,
          pngBuffer,
          label: meta.label,
          jobId: meta.jobId,
          chromaSource: meta.chromaSource,
          fallbackChroma: meta.fallbackChroma,
        })
        return buildUpscaleResult(safeGameId, 'character', id, slot, saved.version)
      }
      const vStore = store.getVersionStore(id)
      if (!vStore) throw new Error(`角色 "${id}" 不存在。`)
      if (slot.startsWith('portrait:')) {
        const pid = slot.slice('portrait:'.length)
        const prevEntry = vStore.active(slot as CharacterSingleSlot)
        const view = store.getView(id)
        const prevPortrait = (view?.portraits || []).find((p) => p.id === pid)
        const added = vStore.add({
          slot: slot as CharacterSingleSlot,
          label: meta.label,
          files: { image: { filename: 'image.png', data: pngBuffer } },
          meta: {
            portraitId: prevEntry?.meta.portraitId ?? prevPortrait?.id ?? pid,
            portraitKind: prevEntry?.meta.portraitKind ?? prevPortrait?.kind ?? 'bust',
            portraitLabel: prevEntry?.meta.portraitLabel ?? prevPortrait?.label ?? meta.label,
            portraitPrompt: prevEntry?.meta.portraitPrompt ?? prevPortrait?.prompt ?? '',
            ...(meta.chromaSource ? { chromaSource: meta.chromaSource } : {}),
            ...(meta.interactionId ? { interactionId: meta.interactionId } : {}),
          },
          jobId: meta.jobId,
          fallbackChroma: meta.fallbackChroma ?? 'transparent',
        })
        return buildUpscaleResult(safeGameId, 'character', id, slot, added)
      }
      const added = vStore.add({
        slot: slot as CharacterSingleSlot,
        label: meta.label,
        files: { image: { filename: 'image.png', data: pngBuffer } },
        meta: {
          ...(meta.chromaSource ? { chromaSource: meta.chromaSource } : {}),
          ...(meta.interactionId ? { interactionId: meta.interactionId } : {}),
        },
        jobId: meta.jobId,
        fallbackChroma: meta.fallbackChroma,
      })
      return buildUpscaleResult(safeGameId, 'character', id, slot, added)
    },
  })
)

registerAssetKind(
  createGameAssetAdapter<ModularStore>({
    kind: 'modular',
    label: '体模装备',
    subdir: 'modular',
    dirErrorMessage: '非法体模装备目录路径。',
    primarySlot: MODULAR_IMAGE_SLOT,
    exportSlots: [MODULAR_IMAGE_SLOT],
    createStore: (dir, gameId) => createModularStore(dir, { gameId }),
    list: (store) =>
      store.listAllAssets().map((a) => ({
        id: a.id,
        name: a.name,
        updatedAt: a.updatedAt,
        previewUrl: a.imageUrl,
        lineage: a.lineage || [],
      })),
    hasAsset: (store, id) => Boolean(store.locateAsset(id)),
    rename: (store, id, name) => store.renameAsset(id, name),
    remove: (store, id) => store.deleteAsset(id),
    resolveVersionFile: (store, id, versionId, relPath) =>
      store.resolveVersionFile(id, versionId, relPath),
    listManifestEntries: (store, safeGameId) => {
      const out: RawManifestSlotEntry[] = []
      for (const asset of store.listAllAssets()) {
        const resolved = store.resolveActiveImageFile(asset.subKind, asset.id)
        if (!resolved || !fs.existsSync(resolved.absPath)) continue
        const versionCount = store.getVersionStore(asset.id)?.list(MODULAR_IMAGE_SLOT).length ?? 0
        const categoryLabel =
          asset.subKind === 'body'
            ? '标准素体'
            : asset.subKind === 'part'
              ? getModularPartSlotMeta(asset.slot)?.label || '装备件'
              : asset.mode === 'swap_slot'
                ? '局部换装定妆'
                : '融合定妆'
        const step =
          asset.subKind === 'body' ? 'bodies' : asset.subKind === 'part' ? 'parts' : 'compose'
        out.push({
          ref: { kind: 'modular', id: asset.id, slot: MODULAR_IMAGE_SLOT },
          subKind: asset.subKind,
          name: asset.name,
          categoryLabel,
          imageUrl: asset.imageUrl || '',
          activeVersionId: asset.activeVersionId,
          chromaSource: asset.chromaSource,
          absPath: resolved.absPath,
          versionCount,
          canRestorePrevious: versionCount >= 2,
          lineage: asset.lineage || [],
          href: workshopHref(safeGameId, 'modular', asset.id, step),
          updatedAt: asset.updatedAt,
        })
      }
      return out
    },
    describeActiveImage: (store, safeGameId, id, _slot, entry) => {
      const asset = store.getAsset(id)
      if (!asset) return null
      const step =
        asset.subKind === 'body' ? 'bodies' : asset.subKind === 'part' ? 'parts' : 'compose'
      const categoryLabel =
        asset.subKind === 'body'
          ? '标准素体'
          : asset.subKind === 'part'
            ? getModularPartSlotMeta(asset.slot)?.label || '装备件'
            : '融合定妆'
      return {
        name: asset.name,
        categoryLabel,
        subKind: asset.subKind,
        chromaSource: entry.meta.chromaSource ?? asset.chromaSource,
        href: workshopHref(safeGameId, 'modular', asset.id, step),
      }
    },
    commitUpscaledVersion: (store, safeGameId, id, slot, pngBuffer, meta) => {
      const saved = store.saveAssetImageVersion(id, {
        pngBuffer,
        label: meta.label,
        jobId: meta.jobId,
        interactionId: meta.interactionId,
        chromaSource: meta.chromaSource,
        fallbackChroma: meta.fallbackChroma ?? 'transparent',
        slot,
      })
      return buildUpscaleResult(safeGameId, 'modular', id, slot, saved.version, saved.view.imageUrl)
    },
  })
)

registerAssetKind(
  createStyleAssetRegistryEntry({
    findGamesReferencingStylePack,
  })
)

registerAssetKind(
  createGameAssetAdapter<SceneStore>({
    kind: 'scene',
    label: '场景',
    subdir: 'scenes',
    dirErrorMessage: '非法场景目录路径。',
    primarySlot: SCENE_MASTER_SLOT,
    exportSlots: [SCENE_MASTER_SLOT, SCENE_TILE_SLOT, SCENE_LAYERS_BATCH_SLOT],
    createStore: (dir, gameId) => createSceneStore(dir, { gameId }),
    list: (store) =>
      store.list().map((s) => ({
        id: s.id,
        name: s.name,
        updatedAt: s.updatedAt,
        previewUrl: s.previewUrl,
        lineage: s.lineage || [],
      })),
    hasAsset: (store, id, slot) => {
      const scene = store.getView(id)
      if (!scene) return false
      if (!slot || slot === SCENE_MASTER_SLOT) return true
      if (slot === SCENE_TILE_SLOT) return Boolean(scene.activeTileVersionId || scene.tileUrl)
      if (slot.startsWith('object:')) {
        return (scene.extractedObjects || []).some((obj) => obj.id === slot.slice('object:'.length))
      }
      return (store.getVersionStore(id)?.list(slot).length ?? 0) > 0
    },
    rename: (store, id, name, slot) =>
      slot?.startsWith('object:')
        ? store.updateExtractedObject(id, slot.slice('object:'.length), { name })
        : store.rename(id, name),
    remove: (store, id, slot) => {
      if (slot?.startsWith('object:')) {
        store.deleteExtractedObject(id, slot.slice('object:'.length))
        return true
      }
      if (slot === SCENE_TILE_SLOT) {
        return (store.getVersionStore(id)?.removeSlot(SCENE_TILE_SLOT) ?? 0) > 0
      }
      return store.deleteScene(id)
    },
    resolveVersionFile: (store, id, versionId, relPath) =>
      store.resolveAssetFile(id, versionId, relPath),
    listManifestEntries: (store, safeGameId) => {
      const out: RawManifestSlotEntry[] = []
      for (const summary of store.list()) {
        const scene = store.getView(summary.id)
        if (!scene) continue

        const masterResolved = store.resolveActiveFile(scene.id, SCENE_MASTER_SLOT)
        if (masterResolved && scene.masterUrl && fs.existsSync(masterResolved.absPath)) {
          const count = store.countSlotVersions(scene.id, SCENE_MASTER_SLOT)
          out.push({
            ref: { kind: 'scene', id: scene.id, slot: SCENE_MASTER_SLOT },
            subKind: 'master',
            name: `${scene.name} · 主场景`,
            categoryLabel: `场景定调 (${scene.aspectRatio})`,
            imageUrl: scene.masterUrl,
            activeVersionId: scene.activeMasterVersionId,
            chromaSource: scene.masterChromaSource,
            absPath: masterResolved.absPath,
            versionCount: count,
            canRestorePrevious: count >= 2,
            lineage: scene.lineage || [],
            href: workshopHref(safeGameId, 'scene', scene.id, 'master'),
            updatedAt: scene.updatedAt,
          })
        }

        const tileResolved = store.resolveActiveFile(scene.id, SCENE_TILE_SLOT)
        if (tileResolved && scene.tileUrl && fs.existsSync(tileResolved.absPath)) {
          const count = store.countSlotVersions(scene.id, SCENE_TILE_SLOT)
          out.push({
            ref: { kind: 'scene', id: scene.id, slot: SCENE_TILE_SLOT },
            subKind: 'tile',
            name: `${scene.name} · 无缝地砖`,
            categoryLabel: '无缝地砖',
            imageUrl: scene.tileUrl,
            activeVersionId: scene.activeTileVersionId,
            chromaSource: scene.tileChromaSource,
            absPath: tileResolved.absPath,
            versionCount: count,
            canRestorePrevious: count >= 2,
            lineage: [
              {
                ref: { kind: 'scene', id: scene.id, slot: SCENE_MASTER_SLOT },
                relation: 'tile_of',
                label: scene.name,
              },
            ],
            href: workshopHref(safeGameId, 'scene', scene.id, 'master'),
            updatedAt: scene.updatedAt,
          })
        }

        for (const obj of scene.extractedObjects || []) {
          if (!obj.imageUrl) continue
          const objSlot = sceneObjectSlot(obj.id)
          const objResolved = store.resolveActiveFile(scene.id, objSlot)
          if (!objResolved || !fs.existsSync(objResolved.absPath)) continue
          const count = store.countSlotVersions(scene.id, objSlot)
          out.push({
            ref: { kind: 'scene', id: scene.id, slot: objSlot },
            subKind: 'object',
            name: obj.name,
            categoryLabel: '场景提取物件',
            imageUrl: obj.imageUrl,
            activeVersionId: obj.versionId,
            chromaSource: obj.chromaSource,
            absPath: objResolved.absPath,
            versionCount: count,
            canRestorePrevious: count >= 2,
            lineage: [
              {
                ref: { kind: 'scene', id: scene.id, slot: SCENE_MASTER_SLOT },
                relation: 'extracted_from_scene',
                label: scene.name,
              },
            ],
            href: workshopHref(safeGameId, 'scene', scene.id, 'layers'),
            updatedAt: obj.updatedAt || obj.createdAt || scene.updatedAt,
          })
        }
      }
      return out
    },
    describeActiveImage: (store, safeGameId, id, slot, entry) => {
      const scene = store.getView(id)
      if (!scene) return null
      let name = scene.name
      let categoryLabel = `场景定调 (${scene.aspectRatio})`
      let step = 'master'
      if (slot === SCENE_TILE_SLOT) {
        name = `${scene.name} · 无缝地砖`
        categoryLabel = '无缝地砖'
      } else if (slot.startsWith('object:')) {
        const objId = slot.slice('object:'.length)
        name = (scene.extractedObjects || []).find((item) => item.id === objId)?.name || objId
        categoryLabel = '场景提取物件'
        step = 'layers'
      }
      return {
        name,
        categoryLabel,
        chromaSource: entry.meta.chromaSource,
        href: workshopHref(safeGameId, 'scene', scene.id, step),
      }
    },
    commitUpscaledVersion: (store, safeGameId, id, slot, pngBuffer, meta) => {
      if (slot === SCENE_MASTER_SLOT) {
        const saved = store.saveMasterVersion(id, {
          pngBuffer,
          label: meta.label,
          jobId: meta.jobId,
          interactionId: meta.interactionId,
          chromaSource: meta.chromaSource,
          fallbackChroma: meta.fallbackChroma,
        })
        return buildUpscaleResult(safeGameId, 'scene', id, SCENE_MASTER_SLOT, saved.version, saved.view.masterUrl)
      }
      if (slot === SCENE_TILE_SLOT) {
        const saved = store.saveTileVersion(id, {
          pngBuffer,
          label: meta.label,
          jobId: meta.jobId,
          interactionId: meta.interactionId,
          chromaSource: meta.chromaSource,
          fallbackChroma: meta.fallbackChroma,
        })
        return buildUpscaleResult(safeGameId, 'scene', id, SCENE_TILE_SLOT, saved.version, saved.view.tileUrl)
      }
      if (slot.startsWith('object:')) {
        const saved = store.replaceExtractedObjectImage(id, slot.slice('object:'.length), {
          pngBuffer,
          label: meta.label,
          jobId: meta.jobId,
          chromaSource: meta.chromaSource,
        })
        return buildUpscaleResult(safeGameId, 'scene', id, slot, saved.version, saved.object.imageUrl)
      }
      const vStore = store.getVersionStore(id)
      if (!vStore) throw new Error(`场景 "${id}" 不存在。`)
      const added = vStore.add({
        slot: slot as SceneSingleSlot,
        label: meta.label,
        files: { image: { filename: 'image.png', data: pngBuffer } },
        meta: {
          ...(meta.chromaSource ? { chromaSource: meta.chromaSource } : {}),
          ...(meta.interactionId ? { interactionId: meta.interactionId } : {}),
        },
        jobId: meta.jobId,
        fallbackChroma: meta.fallbackChroma,
      })
      return buildUpscaleResult(safeGameId, 'scene', id, slot, added)
    },
  })
)

registerAssetKind(
  createGameAssetAdapter<PropStore>({
    kind: 'prop',
    label: '道具与图标',
    subdir: 'props',
    dirErrorMessage: '非法道具目录路径。',
    primarySlot: PROP_BASE_SLOT,
    exportSlots: [PROP_BASE_SLOT],
    createStore: (dir, gameId) => createPropStore(dir, { gameId }),
    list: (store) =>
      store.list().map((s) => ({
        id: s.id,
        name: s.name,
        updatedAt: s.updatedAt,
        previewUrl: s.previewUrl,
        lineage: s.lineage || [],
      })),
    hasAsset: (store, id, slot) => {
      const prop = store.getView(id)
      if (!prop) return false
      if (!slot || slot === PROP_BASE_SLOT) return true
      if (slot.startsWith('variant:')) {
        return (prop.variants || []).some((v) => v.id === slot.slice('variant:'.length))
      }
      return (store.getVersionStore(id)?.list(slot).length ?? 0) > 0
    },
    rename: (store, id, name, slot) => {
      if (slot?.startsWith('variant:')) {
        throw new Error('道具状态变体暂不支持直接重命名，请重命名所属主道具或在道具工坊中调整。')
      }
      return store.rename(id, name)
    },
    remove: (store, id, slot) => {
      if (slot?.startsWith('variant:')) {
        store.deleteVariant(id, slot.slice('variant:'.length))
        return true
      }
      return store.deleteProp(id)
    },
    resolveVersionFile: (store, id, versionId, relPath) =>
      store.resolveAssetFile(id, versionId, relPath),
    listManifestEntries: (store, safeGameId) => {
      const out: RawManifestSlotEntry[] = []
      for (const prop of store.list()) {
        const resolvedBase = store.resolveActiveFile(prop.id, PROP_BASE_SLOT)
        if (resolvedBase && fs.existsSync(resolvedBase.absPath)) {
          const count = store.countSlotVersions(prop.id, PROP_BASE_SLOT)
          out.push({
            ref: { kind: 'prop', id: prop.id, slot: PROP_BASE_SLOT },
            subKind: 'base',
            name: prop.name,
            categoryLabel: PROP_ICON_CATEGORY_META[prop.category]?.shortLabel || '道具/图标',
            imageUrl: prop.imageUrl || '',
            activeVersionId: prop.activeBaseVersionId,
            chromaSource: prop.chromaSource,
            absPath: resolvedBase.absPath,
            versionCount: count,
            canRestorePrevious: count >= 2,
            lineage: prop.lineage || [],
            href: workshopHref(safeGameId, 'prop', prop.id, 'create'),
            updatedAt: prop.updatedAt,
          })
        }
        for (const variant of prop.variants || []) {
          const vSlot = propVariantSlot(variant.id)
          const vResolved = store.resolveActiveFile(prop.id, vSlot)
          if (!vResolved || !fs.existsSync(vResolved.absPath)) continue
          const count = store.countSlotVersions(prop.id, vSlot)
          out.push({
            ref: { kind: 'prop', id: prop.id, slot: vSlot },
            subKind: 'variant',
            name: `${prop.name} · ${variant.label}`,
            categoryLabel: '道具状态变体',
            imageUrl: variant.imageUrl || '',
            activeVersionId: variant.versionId,
            chromaSource: variant.chromaSource,
            absPath: vResolved.absPath,
            versionCount: count,
            canRestorePrevious: count >= 2,
            lineage: [
              {
                ref: { kind: 'prop', id: prop.id, slot: PROP_BASE_SLOT },
                relation: 'variant_of',
                label: prop.name,
              },
            ],
            href: workshopHref(safeGameId, 'prop', prop.id, 'create'),
            updatedAt: variant.updatedAt || variant.createdAt || prop.updatedAt,
          })
        }
      }
      return out
    },
    describeActiveImage: (store, safeGameId, id, slot, entry) => {
      const prop = store.getView(id)
      if (!prop) return null
      let name = prop.name
      let categoryLabel = PROP_ICON_CATEGORY_META[prop.category]?.shortLabel || '道具/图标'
      if (slot.startsWith('variant:')) {
        const varId = slot.slice('variant:'.length)
        const variant = (prop.variants || []).find((v) => v.id === varId)
        name = variant ? `${prop.name} · ${variant.label}` : `${prop.name} · ${varId}`
        categoryLabel = '道具状态变体'
      }
      return {
        name,
        categoryLabel,
        chromaSource: entry.meta.chromaSource ?? prop.chromaSource,
        href: workshopHref(safeGameId, 'prop', prop.id, 'create'),
      }
    },
    commitUpscaledVersion: (store, safeGameId, id, slot, pngBuffer, meta) => {
      if (slot === PROP_BASE_SLOT) {
        const saved = store.saveBaseVersion(id, {
          pngBuffer,
          label: meta.label,
          jobId: meta.jobId,
          interactionId: meta.interactionId,
          chromaSource: meta.chromaSource,
          fallbackChroma: meta.fallbackChroma ?? 'transparent',
        })
        return buildUpscaleResult(safeGameId, 'prop', id, PROP_BASE_SLOT, saved.version, saved.view.imageUrl)
      }
      if (slot.startsWith('variant:')) {
        const variantId = slot.slice('variant:'.length)
        const existing = store.getView(id)
        if (!existing) throw new Error(`道具/图标资产 "${id}" 不存在。`)
        const variant = existing.variants.find((v) => v.id === variantId)
        if (!variant) throw new Error(`道具变体 "${variantId}" 不存在。`)
        const saved = store.saveVariantVersion(id, {
          variantId: variant.id,
          label: variant.label,
          prompt: variant.prompt,
          pngBuffer,
          versionLabel: meta.label,
          jobId: meta.jobId,
          interactionId: meta.interactionId,
          chromaSource: meta.chromaSource,
          fallbackChroma: meta.fallbackChroma ?? 'transparent',
        })
        return buildUpscaleResult(safeGameId, 'prop', id, slot, saved.version, saved.variant.imageUrl)
      }
      throw new Error(`不支持超分道具槽位：${slot}`)
    },
  })
)

registerAssetKind(
  createGameAssetAdapter<UiStore>({
    kind: 'ui',
    label: 'UI 组件',
    subdir: 'ui_assets',
    dirErrorMessage: '非法 UI 资产目录路径。',
    primarySlot: UI_BASE_SLOT,
    exportSlots: [UI_BASE_SLOT],
    createStore: (dir, gameId) => createUiStore(dir, { gameId }),
    list: (store) =>
      store.list().map((s) => ({
        id: s.id,
        name: s.name,
        updatedAt: s.updatedAt,
        previewUrl: s.previewUrl,
        lineage: s.lineage || [],
      })),
    hasAsset: (store, id, slot) => {
      if (!store.get(id)) return false
      if (!slot || slot === UI_BASE_SLOT) return true
      return (store.getVersionStore(id)?.list(slot).length ?? 0) > 0
    },
    rename: (store, id, name) => store.rename(id, name),
    remove: (store, id) => store.deleteUiAsset(id),
    resolveVersionFile: (store, id, versionId, relPath) =>
      store.resolveAssetFile(id, versionId, relPath),
    listManifestEntries: (store, safeGameId) => {
      const out: RawManifestSlotEntry[] = []
      for (const ui of store.list()) {
        const resolved = store.resolveActiveFile(ui.id, UI_BASE_SLOT)
        if (!resolved || !fs.existsSync(resolved.absPath)) continue
        const count = store.countBaseVersions(ui.id)
        out.push({
          ref: { kind: 'ui', id: ui.id, slot: UI_BASE_SLOT },
          subKind: 'base',
          name: ui.name,
          categoryLabel: UI_CATEGORY_META[ui.category]?.shortLabel || 'UI 组件',
          imageUrl: ui.imageUrl || '',
          activeVersionId: ui.activeVersionId,
          chromaSource: ui.chromaSource,
          absPath: resolved.absPath,
          hasSvg: ui.hasSvg,
          versionCount: count,
          canRestorePrevious: count >= 2,
          lineage: ui.lineage || [],
          href: workshopHref(safeGameId, 'ui', ui.id, 'create'),
          updatedAt: ui.updatedAt,
        })
      }
      return out
    },
    describeActiveImage: (store, safeGameId, id, _slot, entry) => {
      const ui = store.get(id)
      if (!ui) return null
      return {
        name: ui.name,
        categoryLabel: UI_CATEGORY_META[ui.category]?.shortLabel || 'UI 组件',
        chromaSource: entry.meta.chromaSource ?? ui.chromaSource,
        href: workshopHref(safeGameId, 'ui', ui.id, 'create'),
      }
    },
    commitUpscaledVersion: (store, safeGameId, id, slot, pngBuffer, meta) => {
      const existing = store.get(id)
      if (!existing) throw new Error(`UI 资产 "${id}" 不存在。`)
      if (slot !== UI_BASE_SLOT) throw new Error(`不支持超分 UI 槽位：${slot}`)
      const saved = store.saveBaseVersion(id, {
        pngBuffer,
        outputMode: 'png_rgba',
        aspectRatio: existing.aspectRatio,
        applySuggestedMargins: false,
        label: meta.label,
        jobId: meta.jobId,
        interactionId: meta.interactionId,
      })
      return buildUpscaleResult(safeGameId, 'ui', id, UI_BASE_SLOT, saved.version, saved.view.imageUrl)
    },
  })
)
