/**
 * Unified version & batch store shared across all asset workshops (Phase 1–5).
 *
 * Disk layout inside `<assetDir>/`:
 * - `asset.json`                    (managed by domain store, e.g. characterStore)
 * - `versions.json`                 (active pointers, monotonic counters, entry index)
 * - `v/<versionId>/<files>`         (immutable raw payload files)
 * - `v/<versionId>/overrides/`      (per-frame manual overrides)
 * - `v/<versionId>/baked/<hash>.png`(single latest post-processed baked cache)
 *
 * Switching or restoring a version only moves pointers in `versions.json` —
 * payload files inside `v/<versionId>/` are never overwritten or lost.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'
import type {
  AssetChromaSource,
  VersionBakedInfo,
  VersionEntry,
  VersionMeta,
} from '../../shared/types.js'
import {
  assertInsideDir,
  atomicWriteFile,
  atomicWriteJson,
  resolveInsideDir,
} from './fsUtils.js'

export type { VersionBakedInfo, VersionEntry, VersionMeta }

/**
 * Default unstarred retention limits per slot or slot prefix.
 * Starred versions, active versions, and versions referenced by kept batches are never evicted.
 */
export const SLOT_VERSION_LIMITS: Record<string, number> = {
  master: 10,
  anchors: 6,
  anchor: 6,
  actions: 8,
  action: 6,
  variant: 12,
  // Phase 2–5 workshops
  tile: 6,
  autotile: 6,
  layer: 6,
  layers: 6,
  relight: 6,
  base: 10,
  image: 10,
  benchmark: 6,
}

const DEFAULT_SLOT_LIMIT = 6
const VERSIONS_MANIFEST_FILE = 'versions.json'
const VERSIONS_DIR_NAME = 'v'
const SAFE_VERSION_ID_RE = /^[a-zA-Z0-9_-]+$/

function generateVersionId(): string {
  const ts = Date.now().toString(36)
  const rand = crypto.randomBytes(4).toString('hex')
  return `v_${ts}_${rand}`
}

/**
 * Resolve the unstarred retention cap for a slot (exact match -> prefix before `:` -> default 6).
 */
export function resolveSlotVersionLimit(
  slot: string,
  customLimits?: Record<string, number>
): number {
  if (customLimits) {
    if (typeof customLimits[slot] === 'number') return Math.max(1, Math.floor(customLimits[slot]))
    const colonIdx = slot.indexOf(':')
    if (colonIdx > 0) {
      const prefix = slot.slice(0, colonIdx)
      if (typeof customLimits[prefix] === 'number') {
        return Math.max(1, Math.floor(customLimits[prefix]))
      }
    }
  }
  if (typeof SLOT_VERSION_LIMITS[slot] === 'number') return SLOT_VERSION_LIMITS[slot]
  const colonIdx = slot.indexOf(':')
  if (colonIdx > 0) {
    const prefix = slot.slice(0, colonIdx)
    if (typeof SLOT_VERSION_LIMITS[prefix] === 'number') return SLOT_VERSION_LIMITS[prefix]
  }
  return DEFAULT_SLOT_LIMIT
}

/**
 * Pure Node ($0) border-pixel chroma detector for any PNG buffer.
 * Samples 4 corners + 4 edge midpoints to determine whether the asset uses native transparency
 * or a green/magenta/cyan backdrop so every version preserves its exact chroma key independently.
 */
export function detectPngChromaSource(
  pngBuf: Buffer | Uint8Array,
  fallback: AssetChromaSource = '#FF00FF'
): AssetChromaSource {
  try {
    const buf = Buffer.isBuffer(pngBuf) ? pngBuf : Buffer.from(pngBuf)
    const png = PNG.sync.read(buf)
    const { width: w, height: h, data } = png
    if (w < 2 || h < 2) return fallback
    const pts: Array<[number, number]> = [
      [0, 0],
      [w - 1, 0],
      [0, h - 1],
      [w - 1, h - 1],
      [Math.floor(w / 2), 0],
      [Math.floor(w / 2), h - 1],
      [0, Math.floor(h / 2)],
      [w - 1, Math.floor(h / 2)],
    ]
    let transparentPts = 0
    let opaquePts = 0
    let sR = 0
    let sG = 0
    let sB = 0
    for (const [x, y] of pts) {
      const o = (y * w + x) * 4
      const a = data[o + 3]
      if (a < 24) {
        transparentPts++
      } else {
        opaquePts++
        sR += data[o]
        sG += data[o + 1]
        sB += data[o + 2]
      }
    }
    if (transparentPts >= 5) return 'transparent'
    if (opaquePts === 0) return fallback
    const r = sR / opaquePts
    const g = sG / opaquePts
    const b = sB / opaquePts
    if (g >= 140 && g - Math.max(r, b) >= 45) return '#00FF00'
    if (r >= 140 && b >= 140 && Math.min(r, b) - g >= 45) return '#FF00FF'
    if (g >= 140 && b >= 140 && Math.min(g, b) - r >= 45) return '#00FFFF'
    return fallback
  } catch {
    return fallback
  }
}

/**
 * Crop frame 0 out of a horizontal sprite strip PNG so version-picker thumbnails stay square and readable.
 */
export function extractFirstFramePngBuffer(stripBuf: Buffer | Uint8Array, cols: number): Buffer {
  const buf = Buffer.isBuffer(stripBuf) ? stripBuf : Buffer.from(stripBuf)
  if (cols <= 1) return buf
  try {
    const src = PNG.sync.read(buf)
    const fw = Math.floor(src.width / cols)
    const fh = src.height
    if (fw < 8 || fh < 8 || fw >= src.width) return buf
    const out = new PNG({ width: fw, height: fh })
    for (let y = 0; y < fh; y++) {
      const srcStart = y * src.width * 4
      const dstStart = y * fw * 4
      src.data.copy(out.data, dstStart, srcStart, srcStart + fw * 4)
    }
    return PNG.sync.write(out)
  } catch {
    return buf
  }
}

function inferMimeType(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.mp4')) return 'video/mp4'
  if (lower.endsWith('.webm')) return 'video/webm'
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8'
  if (lower.endsWith('.glb')) return 'model/gltf-binary'
  if (lower.endsWith('.bvh')) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

export type VersionFileInput =
  | Buffer
  | Uint8Array
  | {
      filename: string
      data: Buffer | Uint8Array
    }

export interface AddVersionParams<TMeta extends VersionMeta = VersionMeta> {
  slot: string
  label: string
  files: Record<string, VersionFileInput>
  meta?: TMeta
  jobId?: string
  /** Whether to activate this new version immediately (default: true) */
  activate?: boolean
  /** Fallback chroma key when PNG border detection is inconclusive (default: '#FF00FF') */
  fallbackChroma?: AssetChromaSource
}

export interface AddBatchVersionParams<TMeta extends VersionMeta = VersionMeta> {
  slot: string
  label: string
  /** Member slot -> existing versionId */
  members: Record<string, string>
  files?: Record<string, VersionFileInput>
  meta?: TMeta
  jobId?: string
  /** Whether to activate this batch and all its member pointers immediately (default: true) */
  activate?: boolean
}

export interface PutFileOptions {
  /** Optional logical key in `entry.files` to record/update */
  fileKey?: string
  /** Force chroma detection on this PNG file into `entry.meta.chromaSource` */
  detectChroma?: boolean
  fallbackChroma?: AssetChromaSource
}

export interface PutBakedParams {
  processHash: string
  pngBuffer: Buffer | Uint8Array
  frameSize: number
  cols?: number
  rows?: number
  frameCount?: number
}

export interface VersionStoreOptions {
  /** Override per-slot or per-prefix unstarred retention limits */
  limits?: Record<string, number>
}

interface VersionStoreManifest<TMeta extends VersionMeta = VersionMeta> {
  version: 1
  active: Record<string, string>
  counters: Record<string, number>
  entries: VersionEntry<TMeta>[]
}

function emptyManifest<TMeta extends VersionMeta>(): VersionStoreManifest<TMeta> {
  return {
    version: 1,
    active: {},
    counters: {},
    entries: [],
  }
}

function normalizeFileInput(
  key: string,
  input: VersionFileInput
): { relPath: string; data: Buffer } {
  if (input instanceof Uint8Array) {
    const buf = Buffer.isBuffer(input) ? input : Buffer.from(input)
    return { relPath: key.replace(/^\/+/, ''), data: buf }
  }
  const buf = Buffer.isBuffer(input.data) ? input.data : Buffer.from(input.data)
  return { relPath: input.filename.replace(/^\/+/, ''), data: buf }
}

function findPrimaryPngForChroma(
  normalizedFiles: Array<{ key: string; relPath: string; data: Buffer }>
): Buffer | null {
  const byPriority = normalizedFiles.find(
    (f) => (f.key === 'image' || f.key === 'strip') && f.relPath.toLowerCase().endsWith('.png')
  )
  if (byPriority) return byPriority.data

  const fallbackPng = normalizedFiles.find((f) => {
    const lower = f.relPath.toLowerCase()
    return (
      lower.endsWith('.png') &&
      lower !== 'preview.png' &&
      !lower.startsWith('baked/') &&
      !lower.startsWith('overrides/')
    )
  })
  return fallbackPng ? fallbackPng.data : null
}

function assertValidVersionId(versionId: string): string {
  if (
    typeof versionId !== 'string' ||
    !versionId ||
    !SAFE_VERSION_ID_RE.test(versionId)
  ) {
    throw new Error('访问路径越界，已拒绝操作。')
  }
  return versionId
}

export function createVersionStore<TMeta extends VersionMeta = VersionMeta>(
  assetDir: string,
  options: VersionStoreOptions = {}
) {
  const rootDir = path.resolve(assetDir)
  const manifestPath = path.join(rootDir, VERSIONS_MANIFEST_FILE)
  const versionsRootDir = path.join(rootDir, VERSIONS_DIR_NAME)

  const readManifest = (): VersionStoreManifest<TMeta> => {
    if (!fs.existsSync(manifestPath)) return emptyManifest<TMeta>()
    try {
      const parsed = JSON.parse(
        fs.readFileSync(manifestPath, 'utf8')
      ) as Partial<VersionStoreManifest<TMeta>>
      if (!parsed || typeof parsed !== 'object') return emptyManifest<TMeta>()
      return {
        version: 1,
        active: parsed.active && typeof parsed.active === 'object' ? { ...parsed.active } : {},
        counters:
          parsed.counters && typeof parsed.counters === 'object' ? { ...parsed.counters } : {},
        entries: Array.isArray(parsed.entries) ? [...parsed.entries] : [],
      }
    } catch (err) {
      console.error(`[versionStore] Failed to read ${manifestPath}:`, err)
      return emptyManifest<TMeta>()
    }
  }

  const writeManifest = (manifest: VersionStoreManifest<TMeta>): void => {
    fs.mkdirSync(rootDir, { recursive: true })
    atomicWriteJson(manifestPath, manifest)
  }

  const getVersionDir = (versionId: string): string => {
    const safeId = assertValidVersionId(versionId)
    return assertInsideDir(versionsRootDir, path.join(versionsRootDir, safeId))
  }

  const nextVersionNumber = (manifest: VersionStoreManifest<TMeta>, slot: string): number => {
    let maxSeen = manifest.counters[slot] ?? 0
    for (const entry of manifest.entries) {
      if (entry.slot === slot && entry.number > maxSeen) {
        maxSeen = entry.number
      }
    }
    const next = maxSeen + 1
    manifest.counters[slot] = next
    return next
  }

  /**
   * When a single slot changes its active pointer, any currently active batch
   * that referenced a different version for that slot is no longer the exact active batch.
   */
  const clearDivergedActiveBatches = (
    manifest: VersionStoreManifest<TMeta>,
    singleSlot: string,
    newVersionId: string
  ): void => {
    for (const [activeSlot, activeId] of Object.entries(manifest.active)) {
      if (activeSlot === singleSlot) continue
      const entry = manifest.entries.find((e) => e.id === activeId)
      if (entry?.members && singleSlot in entry.members && entry.members[singleSlot] !== newVersionId) {
        delete manifest.active[activeSlot]
      }
    }
  }

  const cleanupOrphanVersionDirs = (manifest: VersionStoreManifest<TMeta>): number => {
    if (!fs.existsSync(versionsRootDir)) return 0
    const knownIds = new Set(manifest.entries.map((e) => e.id))
    let removed = 0
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(versionsRootDir, { withFileTypes: true })
    } catch (err) {
      console.error(`[versionStore] Failed to scan orphan version dirs in ${versionsRootDir}:`, err)
      return 0
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || knownIds.has(ent.name)) continue
      try {
        const orphanDir = assertInsideDir(versionsRootDir, path.join(versionsRootDir, ent.name))
        fs.rmSync(orphanDir, { recursive: true, force: true })
        removed++
      } catch (err) {
        console.error(`[versionStore] Failed to remove orphan version dir ${ent.name}:`, err)
      }
    }
    return removed
  }

  /**
   * Two-phase retention pruning (Revision 11):
   * 1. Prune unstarred, non-active BATCH versions exceeding their slot cap FIRST,
   *    releasing stale member references.
   * 2. Collect all member version IDs still referenced by retained batches.
   * 3. Prune unstarred, non-active, non-batch-referenced SINGLE versions exceeding their slot cap.
   * 4. Sweep any unreferenced orphan directories inside `v/`.
   */
  const pruneManifest = (manifest: VersionStoreManifest<TMeta>): void => {
    const activeIds = new Set(Object.values(manifest.active))
    const batchEntries = manifest.entries.filter((e) => Boolean(e.members))
    const singleEntries = manifest.entries.filter((e) => !e.members)

    // Phase 1: Prune batches
    const keptBatchIds = new Set<string>()
    const evictedIds: string[] = []
    const batchSlotCounts = new Map<string, number>()

    for (const entry of batchEntries) {
      if (!entry.starred && activeIds.has(entry.id)) {
        batchSlotCounts.set(entry.slot, (batchSlotCounts.get(entry.slot) ?? 0) + 1)
      }
    }

    for (const entry of batchEntries) {
      if (entry.starred || activeIds.has(entry.id)) {
        keptBatchIds.add(entry.id)
        continue
      }
      const cap = resolveSlotVersionLimit(entry.slot, options.limits)
      const seen = batchSlotCounts.get(entry.slot) ?? 0
      if (seen < cap) {
        batchSlotCounts.set(entry.slot, seen + 1)
        keptBatchIds.add(entry.id)
      } else {
        evictedIds.push(entry.id)
      }
    }

    // Phase 2: Collect member references from kept batches ONLY
    const referencedByKeptBatch = new Set<string>()
    for (const entry of batchEntries) {
      if (!keptBatchIds.has(entry.id) || !entry.members) continue
      for (const memberId of Object.values(entry.members)) {
        if (memberId) referencedByKeptBatch.add(memberId)
      }
    }

    // Phase 3: Prune single versions
    const keptSingleIds = new Set<string>()
    const singleSlotCounts = new Map<string, number>()

    for (const entry of singleEntries) {
      if (!entry.starred && (activeIds.has(entry.id) || referencedByKeptBatch.has(entry.id))) {
        singleSlotCounts.set(entry.slot, (singleSlotCounts.get(entry.slot) ?? 0) + 1)
      }
    }

    for (const entry of singleEntries) {
      if (entry.starred || activeIds.has(entry.id) || referencedByKeptBatch.has(entry.id)) {
        keptSingleIds.add(entry.id)
        continue
      }
      const cap = resolveSlotVersionLimit(entry.slot, options.limits)
      const seen = singleSlotCounts.get(entry.slot) ?? 0
      if (seen < cap) {
        singleSlotCounts.set(entry.slot, seen + 1)
        keptSingleIds.add(entry.id)
      } else {
        evictedIds.push(entry.id)
      }
    }

    if (evictedIds.length > 0) {
      const keptAll = new Set<string>([...keptBatchIds, ...keptSingleIds])
      manifest.entries = manifest.entries.filter((e) => keptAll.has(e.id))

      for (const id of evictedIds) {
        try {
          const dir = getVersionDir(id)
          if (fs.existsSync(dir)) {
            fs.rmSync(dir, { recursive: true, force: true })
          }
        } catch (err) {
          console.error(`[versionStore] Failed to remove evicted version ${id}:`, err)
        }
      }
    }

    cleanupOrphanVersionDirs(manifest)
  }

  const add = (params: AddVersionParams<TMeta>): VersionEntry<TMeta> => {
    const slot = String(params.slot || '').trim()
    if (!slot || slot.includes('\0')) {
      throw new Error('版本号槽位名称非法。')
    }
    const manifest = readManifest()
    const id = generateVersionId()
    const versionDir = getVersionDir(id)
    fs.mkdirSync(versionDir, { recursive: true })

    const normalizedFiles: Array<{ key: string; relPath: string; data: Buffer }> = []
    const filesRecord: Record<string, string> = {}

    try {
      for (const [key, rawInput] of Object.entries(params.files || {})) {
        const { relPath, data } = normalizeFileInput(key, rawInput)
        const absPath = resolveInsideDir(versionDir, relPath)
        atomicWriteFile(absPath, data)
        filesRecord[key] = relPath
        normalizedFiles.push({ key, relPath, data })
      }
    } catch (err) {
      try {
        if (fs.existsSync(versionDir)) fs.rmSync(versionDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup failure
      }
      throw err
    }

    const meta: TMeta = { ...(params.meta || ({} as TMeta)) }
    if (!meta.chromaSource) {
      const primaryPng = findPrimaryPngForChroma(normalizedFiles)
      if (primaryPng) {
        meta.chromaSource = detectPngChromaSource(primaryPng, params.fallbackChroma ?? '#FF00FF')
      }
    }

    const entry: VersionEntry<TMeta> = {
      id,
      slot,
      number: nextVersionNumber(manifest, slot),
      label: params.label.trim() || `${slot} v${(manifest.counters[slot] ?? 1)}`,
      createdAt: new Date().toISOString(),
      starred: false,
      ...(params.jobId ? { jobId: params.jobId } : {}),
      files: filesRecord,
      meta,
    }

    manifest.entries = [entry, ...manifest.entries]
    if (params.activate !== false) {
      manifest.active[slot] = entry.id
      clearDivergedActiveBatches(manifest, slot, entry.id)
    }
    pruneManifest(manifest)
    writeManifest(manifest)
    return entry
  }

  const addBatch = (params: AddBatchVersionParams<TMeta>): VersionEntry<TMeta> => {
    const slot = String(params.slot || '').trim()
    if (!slot || slot.includes('\0')) {
      throw new Error('批次槽位名称非法。')
    }
    const memberEntries = Object.entries(params.members || {}).filter(
      ([memberSlot, memberId]) => Boolean(memberSlot && memberId)
    )
    if (memberEntries.length === 0) {
      throw new Error('创建批次版本时至少需要包含一个成员版本。')
    }

    const manifest = readManifest()
    const existingIds = new Set(manifest.entries.map((e) => e.id))
    const normalizedMembers: Record<string, string> = {}
    for (const [memberSlot, memberId] of memberEntries) {
      if (!existingIds.has(memberId)) {
        throw new Error(`批次引用的成员版本不存在：${memberSlot} -> ${memberId}`)
      }
      normalizedMembers[memberSlot] = memberId
    }

    const id = generateVersionId()
    const filesRecord: Record<string, string> = {}
    if (params.files && Object.keys(params.files).length > 0) {
      const versionDir = getVersionDir(id)
      fs.mkdirSync(versionDir, { recursive: true })
      try {
        for (const [key, rawInput] of Object.entries(params.files)) {
          const { relPath, data } = normalizeFileInput(key, rawInput)
          const absPath = resolveInsideDir(versionDir, relPath)
          atomicWriteFile(absPath, data)
          filesRecord[key] = relPath
        }
      } catch (err) {
        try {
          if (fs.existsSync(versionDir)) fs.rmSync(versionDir, { recursive: true, force: true })
        } catch {
          // ignore cleanup failure
        }
        throw err
      }
    }

    const entry: VersionEntry<TMeta> = {
      id,
      slot,
      number: nextVersionNumber(manifest, slot),
      label: params.label.trim() || `${slot} 批次`,
      createdAt: new Date().toISOString(),
      starred: false,
      ...(params.jobId ? { jobId: params.jobId } : {}),
      files: filesRecord,
      meta: { ...(params.meta || ({} as TMeta)) },
      members: normalizedMembers,
    }

    manifest.entries = [entry, ...manifest.entries]
    if (params.activate !== false) {
      manifest.active[slot] = entry.id
      for (const [memberSlot, memberId] of Object.entries(normalizedMembers)) {
        manifest.active[memberSlot] = memberId
      }
    }
    pruneManifest(manifest)
    writeManifest(manifest)
    return entry
  }

  const activate = (versionId: string): VersionEntry<TMeta> => {
    const manifest = readManifest()
    const entry = manifest.entries.find((e) => e.id === versionId)
    if (!entry) {
      throw new Error(`未找到指定版本：${versionId}`)
    }

    manifest.active[entry.slot] = entry.id
    if (entry.members) {
      const existingIds = new Set(manifest.entries.map((e) => e.id))
      for (const [memberSlot, memberId] of Object.entries(entry.members)) {
        if (existingIds.has(memberId)) {
          manifest.active[memberSlot] = memberId
        }
      }
    } else {
      clearDivergedActiveBatches(manifest, entry.slot, entry.id)
    }

    pruneManifest(manifest)
    writeManifest(manifest)
    return entry
  }

  /**
   * Remove stale active pointers matching `predicate` (e.g. obsolete `layer:<oldId>` / `relight:<oldId>`
   * after scene re-decomposition) and immediately run retention pruning so evicted batches no longer
   * leave permanently pinned zombie versions.
   */
  const deactivateStaleSlots = (predicate: (slot: string) => boolean): string[] => {
    const manifest = readManifest()
    const removed: string[] = []
    for (const slot of Object.keys(manifest.active)) {
      if (predicate(slot)) {
        delete manifest.active[slot]
        removed.push(slot)
      }
    }
    pruneManifest(manifest)
    if (removed.length > 0 || fs.existsSync(manifestPath)) {
      writeManifest(manifest)
    }
    return removed
  }

  const updateMeta = (
    versionId: string,
    patch: Partial<TMeta> | ((prev: TMeta) => TMeta)
  ): VersionEntry<TMeta> => {
    const manifest = readManifest()
    const entry = manifest.entries.find((e) => e.id === versionId)
    if (!entry) {
      throw new Error(`未找到指定版本：${versionId}`)
    }
    entry.meta = typeof patch === 'function' ? patch(entry.meta) : { ...entry.meta, ...patch }
    writeManifest(manifest)
    return entry
  }

  const putFile = (
    versionId: string,
    relPath: string,
    data: Buffer | Uint8Array,
    putOptions: PutFileOptions = {}
  ): VersionEntry<TMeta> => {
    const manifest = readManifest()
    const entry = manifest.entries.find((e) => e.id === versionId)
    if (!entry) {
      throw new Error(`未找到指定版本：${versionId}`)
    }
    const versionDir = getVersionDir(entry.id)
    const normalizedRel = relPath.replace(/^\/+/, '')
    const absPath = resolveInsideDir(versionDir, normalizedRel)
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
    atomicWriteFile(absPath, buf)

    if (putOptions.fileKey) {
      entry.files[putOptions.fileKey] = normalizedRel
    }

    const lowerRel = normalizedRel.toLowerCase()
    const shouldDetectChroma =
      putOptions.detectChroma ||
      (!entry.meta.chromaSource &&
        lowerRel.endsWith('.png') &&
        lowerRel !== 'preview.png' &&
        !lowerRel.startsWith('baked/') &&
        !lowerRel.startsWith('overrides/'))
    if (shouldDetectChroma) {
      entry.meta = {
        ...entry.meta,
        chromaSource: detectPngChromaSource(buf, putOptions.fallbackChroma ?? '#FF00FF'),
      }
    }

    writeManifest(manifest)
    return entry
  }

  const deleteFile = (
    versionId: string,
    relPath: string,
    fileKey?: string
  ): VersionEntry<TMeta> => {
    const manifest = readManifest()
    const entry = manifest.entries.find((e) => e.id === versionId)
    if (!entry) {
      throw new Error(`未找到指定版本：${versionId}`)
    }
    const versionDir = getVersionDir(entry.id)
    const absPath = resolveInsideDir(versionDir, relPath)
    if (fs.existsSync(absPath)) {
      fs.unlinkSync(absPath)
    }
    if (fileKey) {
      delete entry.files[fileKey]
    }
    writeManifest(manifest)
    return entry
  }

  /**
   * Persist a post-processed baked PNG inside `v/<versionId>/baked/<hash>.png`.
   * Automatically removes any stale hash PNGs in that version's `baked/` directory
   * so each version keeps only its single latest baked artifact.
   */
  const putBaked = (versionId: string, params: PutBakedParams): VersionEntry<TMeta> => {
    const manifest = readManifest()
    const entry = manifest.entries.find((e) => e.id === versionId)
    if (!entry) {
      throw new Error(`未找到指定版本：${versionId}`)
    }
    const versionDir = getVersionDir(entry.id)
    const digest = crypto
      .createHash('sha256')
      .update(params.processHash)
      .digest('hex')
      .slice(0, 16)
    const fileName = `${digest}.png`
    const relPath = `baked/${fileName}`
    const bakedDir = assertInsideDir(versionDir, path.join(versionDir, 'baked'))
    const absPath = resolveInsideDir(versionDir, relPath)

    const buf = Buffer.isBuffer(params.pngBuffer) ? params.pngBuffer : Buffer.from(params.pngBuffer)
    atomicWriteFile(absPath, buf)

    // Remove all older baked hash files for this version (retain only the latest)
    if (fs.existsSync(bakedDir)) {
      for (const ent of fs.readdirSync(bakedDir, { withFileTypes: true })) {
        if (!ent.isFile() || ent.name === fileName) continue
        try {
          fs.unlinkSync(assertInsideDir(bakedDir, path.join(bakedDir, ent.name)))
        } catch {
          // ignore cleanup failure
        }
      }
    }

    const bakedInfo: VersionBakedInfo = {
      file: relPath,
      processHash: params.processHash,
      frameSize: params.frameSize,
      ...(typeof params.cols === 'number' ? { cols: params.cols } : {}),
      ...(typeof params.rows === 'number' ? { rows: params.rows } : {}),
      ...(typeof params.frameCount === 'number' ? { frameCount: params.frameCount } : {}),
      updatedAt: new Date().toISOString(),
    }
    entry.meta = {
      ...entry.meta,
      baked: bakedInfo,
    }

    writeManifest(manifest)
    return entry
  }

  const star = (versionId: string, starred?: boolean): VersionEntry<TMeta> => {
    const manifest = readManifest()
    const entry = manifest.entries.find((e) => e.id === versionId)
    if (!entry) {
      throw new Error(`未找到指定版本：${versionId}`)
    }
    const nextStarred = typeof starred === 'boolean' ? starred : !entry.starred
    entry.starred = nextStarred
    if (!nextStarred) {
      pruneManifest(manifest)
    }
    writeManifest(manifest)
    return entry
  }

  const remove = (versionId: string): VersionEntry<TMeta> => {
    const manifest = readManifest()
    const entry = manifest.entries.find((e) => e.id === versionId)
    if (!entry) {
      throw new Error(`未找到指定版本：${versionId}`)
    }
    if (manifest.active[entry.slot] === entry.id) {
      throw new Error('当前正在使用的版本不能删除，请先切换到其他版本后再删除。')
    }
    if (entry.starred) {
      throw new Error('已星标保护的版本不能删除，请先取消星标后再删除。')
    }
    const referencingBatch = manifest.entries.find(
      (other) =>
        other.id !== entry.id &&
        other.members &&
        Object.values(other.members).includes(entry.id)
    )
    if (referencingBatch) {
      throw new Error(
        `该版本仍被批次「${referencingBatch.label}」引用，请先删除对应批次后再删除。`
      )
    }

    manifest.entries = manifest.entries.filter((e) => e.id !== entry.id)
    const dir = getVersionDir(entry.id)
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
    pruneManifest(manifest)
    writeManifest(manifest)
    return entry
  }

  /**
   * Remove an entire non-batch slot (e.g. deleting a character portrait variant) along with all its versions.
   * Refuses if any version in the slot is starred or referenced by a batch.
   */
  const removeSlot = (slot: string): number => {
    const manifest = readManifest()
    const targets = manifest.entries.filter((e) => e.slot === slot)
    if (targets.length === 0) return 0

    for (const target of targets) {
      if (target.starred) {
        throw new Error('该槽位存在已星标保护的版本，请先取消星标后再删除。')
      }
      const referencingBatch = manifest.entries.find(
        (other) =>
          other.slot !== slot &&
          other.members &&
          Object.values(other.members).includes(target.id)
      )
      if (referencingBatch) {
        throw new Error(
          `该槽位版本仍被批次「${referencingBatch.label}」引用，请先删除对应批次后再删除。`
        )
      }
    }

    const targetIds = new Set(targets.map((t) => t.id))
    delete manifest.active[slot]
    manifest.entries = manifest.entries.filter((e) => !targetIds.has(e.id))
    for (const target of targets) {
      const dir = getVersionDir(target.id)
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
    writeManifest(manifest)
    return targets.length
  }

  const list = (slot?: string): VersionEntry<TMeta>[] => {
    const manifest = readManifest()
    if (!slot) return manifest.entries
    return manifest.entries.filter((e) => e.slot === slot)
  }

  const active = (slot: string): VersionEntry<TMeta> | null => {
    const manifest = readManifest()
    const activeId = manifest.active[slot]
    if (!activeId) return null
    return manifest.entries.find((e) => e.id === activeId) ?? null
  }

  const get = (versionId: string): VersionEntry<TMeta> | null => {
    const manifest = readManifest()
    return manifest.entries.find((e) => e.id === versionId) ?? null
  }

  const getActiveMap = (): Record<string, string> => {
    return { ...readManifest().active }
  }

  const resolveFile = (
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null => {
    const versionDir = getVersionDir(versionId)
    const absPath = resolveInsideDir(versionDir, relPath)
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      return null
    }
    return {
      absPath,
      mimeType: inferMimeType(absPath),
    }
  }

  const cleanupOrphans = (): number => {
    const manifest = readManifest()
    return cleanupOrphanVersionDirs(manifest)
  }

  return {
    add,
    addBatch,
    activate,
    deactivateStaleSlots,
    cleanupOrphans,
    updateMeta,
    putFile,
    deleteFile,
    putBaked,
    star,
    remove,
    removeSlot,
    list,
    active,
    get,
    getActiveMap,
    resolveFile,
  }
}

export type VersionStore<TMeta extends VersionMeta = VersionMeta> = ReturnType<
  typeof createVersionStore<TMeta>
>
