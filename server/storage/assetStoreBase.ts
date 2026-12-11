/**
 * Unified storage base shared across all 6 asset stores (`character`, `modular`, `scene`,
 * `prop`, `ui`, `style`). Centralizes directory safety, `asset.json` persistence,
 * `versionStore` wiring, immutable `/api/assets/...` URL generation, active/version file
 * resolution, star/delete version operations, and engine `syncExport`.
 */

import fs from 'node:fs'
import path from 'node:path'
import { buildImmutableAssetUrl } from '../../shared/character.js'
import type {
  AssetChromaSource,
  AssetKind,
  SyncExportFilePayload,
  SyncExportResult,
  VersionEntry,
  VersionMeta,
} from '../../shared/types.js'
import {
  assertInsideDir,
  assertSafeResourceId,
  atomicWriteJson,
  hasUnsafeRawId,
  sanitizeId,
} from './fsUtils.js'
import { syncFilesToDisk } from './syncExport.js'
import { createVersionStore, type VersionStore } from './versionStore.js'

export const DEFAULT_ASSET_MANIFEST_FILE = 'asset.json'

export interface AssetStoreBaseRecord {
  id: string
  updatedAt: string
  lastSyncedAt?: string
  lastSyncedDir?: string
}

export interface AssetSyncExportParams {
  targetDir: string
  createSubfolder: boolean
  subfolderSlug?: string
  files: SyncExportFilePayload[]
}

export interface CommonAssetVersionInfo {
  id: string
  slot: string
  number: number
  label: string
  createdAt: string
  starred: boolean
  isActive: boolean
  jobId?: string
  chromaSource?: AssetChromaSource
  previewUrl?: string
  isBatch: boolean
  memberCount?: number
  files: Record<string, string>
}

export interface AssetStoreBaseOptions<
  TRecord extends AssetStoreBaseRecord,
  TView,
  TMeta extends VersionMeta = VersionMeta,
> {
  kind: AssetKind
  rootDir: string
  gameId?: string
  idPrefix: string
  maxIdLength?: number
  entityLabel: string
  dirErrorLabel?: string
  versionLimits?: Record<string, number>
  manifestFilename?: string
  defaultSyncSlug?: string
  /** Optional transform run right before persisting `asset.json` (e.g. lineage dedup / version tag). */
  prepareRecordForWrite?: (record: TRecord) => TRecord
  /** Optional hook run inside `syncExport.onSynced` (defaults to setting `lastSyncedAt` & `lastSyncedDir`). */
  onSyncedRecord?: (
    record: TRecord,
    info: { outputDir: string; syncedAt: string }
  ) => TRecord
  readRecordFromDir: (dir: string) => TRecord | null
  hydrateView: (dir: string, record: TRecord) => TView
}

export function pickPrimaryVersionFile(
  entry: VersionEntry<VersionMeta>,
  preferredKey = 'image'
): string | null {
  if (entry.files[preferredKey]) return entry.files[preferredKey]
  if (entry.files.image) return entry.files.image
  if (entry.files.normals) return entry.files.normals
  if (entry.files.svg) return entry.files.svg
  if (entry.files.strip) return entry.files.strip
  const first = Object.values(entry.files)[0]
  return first || null
}

export function buildCommonVersionInfo<TMeta extends VersionMeta = VersionMeta>(
  id: string,
  entry: VersionEntry<TMeta>,
  activeMap: Record<string, string>,
  assetUrl: (id: string, versionId: string, relPath: string) => string,
  options?: {
    preferredPreviewKey?: string
    fallbackBatchPreview?: () => string | undefined
  }
): CommonAssetVersionInfo {
  let previewUrl: string | undefined
  const previewRel =
    (options?.preferredPreviewKey && entry.files[options.preferredPreviewKey]) ||
    entry.files.preview ||
    entry.files.image ||
    entry.files.recomposited ||
    entry.files.svg ||
    Object.values(entry.files)[0]

  if (previewRel) {
    previewUrl = assetUrl(id, entry.id, previewRel)
  } else if (options?.fallbackBatchPreview) {
    previewUrl = options.fallbackBatchPreview()
  }

  return {
    id: entry.id,
    slot: entry.slot,
    number: entry.number,
    label: entry.label,
    createdAt: entry.createdAt,
    starred: entry.starred,
    isActive: activeMap[entry.slot] === entry.id,
    ...(entry.jobId ? { jobId: entry.jobId } : {}),
    ...(entry.meta.chromaSource ? { chromaSource: entry.meta.chromaSource } : {}),
    ...(previewUrl ? { previewUrl } : {}),
    isBatch: Boolean(entry.members),
    ...(entry.members ? { memberCount: Object.keys(entry.members).length } : {}),
    files: { ...entry.files },
  }
}

export function createAssetStoreBase<
  TRecord extends AssetStoreBaseRecord,
  TView,
  TMeta extends VersionMeta = VersionMeta,
>(options: AssetStoreBaseOptions<TRecord, TView, TMeta>) {
  const rootDir = path.resolve(options.rootDir)
  const manifestFilename = options.manifestFilename ?? DEFAULT_ASSET_MANIFEST_FILE
  const maxIdLength = options.maxIdLength ?? 48
  const dirErrorLabel = options.dirErrorLabel ?? `${options.entityLabel}目录路径`

  const ensureRoot = (): void => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const manifestPathFor = (dir: string): string => path.join(dir, manifestFilename)

  const getAssetDir = (rawId: string): { safeId: string; dir: string } => {
    const safeRaw = assertSafeResourceId(rawId, dirErrorLabel)
    const safeId = sanitizeId(safeRaw, options.idPrefix, maxIdLength)
    const dir = assertInsideDir(rootDir, path.join(rootDir, safeId), {
      errorMessage: `非法${dirErrorLabel}，已拒绝操作。`,
    })
    return { safeId, dir }
  }

  const versionStoreForDir = (dir: string): VersionStore<TMeta> =>
    createVersionStore<TMeta>(dir, { limits: options.versionLimits })

  const assetUrl = (id: string, versionId: string, relPath: string): string =>
    buildImmutableAssetUrl(options.gameId, options.kind, id, versionId, relPath)

  const writeRecordToDir = (dir: string, record: TRecord): TRecord => {
    const prepared = options.prepareRecordForWrite ? options.prepareRecordForWrite(record) : record
    const next: TRecord = {
      ...prepared,
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(manifestPathFor(dir), next)
    return next
  }

  const requireRecord = (id: string): { safeId: string; dir: string; record: TRecord } => {
    ensureRoot()
    const { safeId, dir } = getAssetDir(id)
    const record = options.readRecordFromDir(dir)
    if (!record) {
      throw new Error(`${options.entityLabel} "${id}" 不存在。`)
    }
    return { safeId, dir, record }
  }

  const allocateUniqueDir = (rawId: string): { safeId: string; dir: string } => {
    ensureRoot()
    const baseId = sanitizeId(rawId, options.idPrefix, maxIdLength)
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    const dir = assertInsideDir(rootDir, path.join(rootDir, candidate), {
      errorMessage: `非法${dirErrorLabel}，已拒绝操作。`,
    })
    return { safeId: candidate, dir }
  }

  const getView = (id: string): TView | null => {
    try {
      ensureRoot()
      const { dir } = getAssetDir(id)
      const record = options.readRecordFromDir(dir)
      return record ? options.hydrateView(dir, record) : null
    } catch {
      return null
    }
  }

  const listAssetDirs = (): string[] => {
    ensureRoot()
    const dirs: string[] = []
    for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue
      dirs.push(path.join(rootDir, ent.name))
    }
    return dirs
  }

  const deleteAssetDir = (id: string, logTag: string): boolean => {
    try {
      const { dir } = getAssetDir(id)
      if (!fs.existsSync(dir)) return false
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch (err) {
      console.error(`[${logTag}] Failed to delete ${options.kind} "${id}":`, err)
      return false
    }
  }

  const getVersionStore = (id: string): VersionStore<TMeta> | null => {
    try {
      ensureRoot()
      const { dir } = getAssetDir(id)
      if (!fs.existsSync(manifestPathFor(dir))) return null
      return versionStoreForDir(dir)
    } catch {
      return null
    }
  }

  const countSlotVersions = (id: string, slot: string): number => {
    const vStore = getVersionStore(id)
    if (!vStore) return 0
    return vStore.list(slot).length
  }

  const starVersion = (id: string, versionId: string, starred?: boolean): TView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    vStore.star(versionId, starred)
    const saved = writeRecordToDir(dir, record)
    return options.hydrateView(dir, saved)
  }

  const deleteVersion = (id: string, versionId: string): TView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    vStore.remove(versionId)
    const saved = writeRecordToDir(dir, record)
    return options.hydrateView(dir, saved)
  }

  const resolveAssetFile = (
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null => {
    if (hasUnsafeRawId(id)) {
      throw new Error(`非法${dirErrorLabel}（访问路径越界），已拒绝操作。`)
    }
    ensureRoot()
    const { dir } = getAssetDir(id)
    if (!fs.existsSync(manifestPathFor(dir))) return null
    return versionStoreForDir(dir).resolveFile(versionId, relPath)
  }

  const resolveActiveFile = (
    id: string,
    slot: string,
    fileKey = 'image'
  ): {
    versionId: string
    relPath: string
    absPath: string
    mimeType: string
    entry: VersionEntry<TMeta>
  } | null => {
    const vStore = getVersionStore(id)
    if (!vStore) return null
    const entry = vStore.active(slot)
    if (!entry) return null
    const relPath = pickPrimaryVersionFile(entry, fileKey)
    if (!relPath) return null
    const resolved = vStore.resolveFile(entry.id, relPath)
    if (!resolved) return null
    return {
      versionId: entry.id,
      relPath,
      absPath: resolved.absPath,
      mimeType: resolved.mimeType,
      entry,
    }
  }

  const readActiveFileBuffer = (
    id: string,
    slot: string,
    fileKey = 'image'
  ): {
    versionId: string
    buffer: Buffer
    mimeType: string
    entry: VersionEntry<TMeta>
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
    slot: string,
    fileKey = 'image'
  ): string | null => {
    const loaded = readActiveFileBuffer(id, slot, fileKey)
    if (!loaded) return null
    return `data:${loaded.mimeType};base64,${loaded.buffer.toString('base64')}`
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

  const syncExport = (
    id: string | null | undefined,
    params: AssetSyncExportParams
  ): SyncExportResult => {
    let fallbackSlug = options.defaultSyncSlug || options.idPrefix
    if (id) {
      fallbackSlug = id
      try {
        const { dir } = getAssetDir(id)
        const rec = options.readRecordFromDir(dir)
        if (rec) {
          fallbackSlug = (rec as unknown as { name?: string }).name || rec.id
        }
      } catch {
        // Non-fatal fallback for unsaved/demo IDs
      }
    }
    return syncFilesToDisk({
      targetDir: params.targetDir,
      createSubfolder: params.createSubfolder,
      subfolderSlug: params.subfolderSlug || fallbackSlug,
      files: params.files,
      onSynced: id
        ? (info) => {
            try {
              const { dir } = getAssetDir(id)
              const record = options.readRecordFromDir(dir)
              if (record) {
                const updated = options.onSyncedRecord
                  ? options.onSyncedRecord(record, info)
                  : {
                      ...record,
                      lastSyncedAt: info.syncedAt,
                      lastSyncedDir: info.outputDir,
                    }
                writeRecordToDir(dir, updated)
              }
            } catch (err) {
              console.warn(
                `[assetStoreBase] Non-fatal syncExport metadata update skipped for ${options.kind} "${id}":`,
                err
              )
            }
          }
        : undefined,
    })
  }

  return {
    rootDir,
    ensureRoot,
    manifestPathFor,
    getAssetDir,
    allocateUniqueDir,
    getView,
    versionStoreForDir,
    assetUrl,
    writeRecordToDir,
    requireRecord,
    listAssetDirs,
    deleteAssetDir,
    getVersionStore,
    countSlotVersions,
    starVersion,
    deleteVersion,
    resolveAssetFile,
    resolveActiveFile,
    readActiveFileBuffer,
    readActiveFileDataUrl,
    resolveVersionFileBuffer,
    syncExport,
  }
}

export type AssetStoreBase<
  TRecord extends AssetStoreBaseRecord,
  TView,
  TMeta extends VersionMeta = VersionMeta,
> = ReturnType<typeof createAssetStoreBase<TRecord, TView, TMeta>>
