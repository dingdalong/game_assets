/**
 * Character asset store (`games/<gameId>/characters/<charId>/`) built on top of the unified
 * `versionStore` + `fsUtils` + `syncExport`.
 *
 * Disk layout:
 * - `<charactersRoot>/<charId>/asset.json`         (`CharacterRecord`)
 * - `<charactersRoot>/<charId>/versions.json`      (active pointers & version metadata)
 * - `<charactersRoot>/<charId>/v/<versionId>/...`  (immutable raw PNGs, MP4s, overrides, baked cache)
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  actionBatchSlot,
  actionDirSlot,
  anchorsBatchSlot,
  anchorSlot,
  buildImmutableAssetUrl,
  createDefaultCharacterProcessConfig,
  isDirection8,
  masterSlot,
  parseCharacterSlot,
  summarizeCharacterProgress,
  variantSlot,
  type CharacterActionChoreography,
  type CharacterActionDirAssetView,
  type CharacterActiveVersionMap,
  type CharacterAnchorAssetView,
  type CharacterChoreographyMap,
  type CharacterMasterAssetView,
  type CharacterRecord,
  type CharacterSingleSlot,
  type CharacterSlot,
  type CharacterSummary,
  type CharacterVariantView,
  type CharacterVersionInfo,
  type CharacterView,
} from '../../shared/character.js'
import {
  clampProcessConfigToCapabilities,
  CORE_STUDIO_ACTION_FPS,
  createEmptyCalibrationMap,
  DIRECTIONS_8,
  normalizePinnedActions,
  type ActionFramingProfile,
  type ActionType,
  type AssetChromaSource,
  type AssetLineageEntry,
  type CharacterBible,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type CharacterVariantKind,
  type ChromaKeyColor,
  type Direction8,
  type FrameOffset,
  type GeminiVideoResolution,
  type MasterEntryAuditReport,
  type PixelProcessConfig,
  type QAFrameReport,
  type SpriteCalibrationAnchor,
  type SpriteSize,
  type StyleCapabilities,
  type SyncExportFilePayload,
  type SyncExportResult,
  type VersionEntry,
  type VersionMeta,
  type WalkEngineMode,
} from '../../shared/types.js'
import {
  assertInsideDir,
  assertSafeResourceId,
  atomicWriteJson,
  sanitizeId,
} from './fsUtils.js'
import { syncFilesToDisk } from './syncExport.js'
import {
  createVersionStore,
  extractFirstFramePngBuffer,
  type VersionStore,
} from './versionStore.js'

export { buildImmutableAssetUrl }

const ASSET_MANIFEST_FILE = 'asset.json'

export interface ResolvedCapabilitiesContext {
  capabilities: StyleCapabilities
  defaultSpriteSize?: SpriteSize
}

export interface CharacterStoreOptions {
  /** Game ID used when building immutable `/api/assets/character/...` URLs */
  gameId?: string
  /** Optional resolver returning the game's locked StyleCapabilities for write-time clamping */
  resolveCapabilities?: () => ResolvedCapabilitiesContext | null
  /** Optional custom per-slot retention limits passed to versionStore */
  versionLimits?: Record<string, number>
}

export interface CreateCharacterInput {
  id?: string
  name: string
  tags?: string[]
  config: CharacterConfig
  bible?: CharacterBible | null
  chromaHex?: ChromaKeyColor
  processConfig?: PixelProcessConfig
  pinnedActions?: ActionType[]
  actionFps?: Record<ActionType, number>
  choreography?: CharacterChoreographyMap
  lineage?: AssetLineageEntry[]
  /** Optional initial master PNG buffer (e.g. when creating directly from a modular composite) */
  initialMasterPngBuffer?: Buffer
  initialMasterLabel?: string
  initialMasterInteractionId?: string
  /** Optional explicit capabilities override (defaults to store's resolveCapabilities) */
  capabilities?: StyleCapabilities
  defaultSpriteSize?: SpriteSize
}

export interface UpdateCharacterConfigPatch {
  name?: string
  tags?: string[]
  config?: Partial<CharacterConfig>
  processConfig?: Partial<PixelProcessConfig>
  chromaHex?: ChromaKeyColor
  pinnedActions?: ActionType[]
  actionFps?: Record<ActionType, number>
}

export interface UpdateCharacterDraftPatch extends UpdateCharacterConfigPatch {
  bible?: CharacterBible | null
  calibrations?: Partial<CharacterCalibrationMap>
  actionOffsets?: Record<string, Record<string, FrameOffset[] | null>>
}

export interface UpdateCharacterConfigOptions {
  capabilities?: StyleCapabilities
  defaultSpriteSize?: SpriteSize
}

export interface UpdateChoreographyPatch extends Partial<CharacterActionChoreography> {
  /** Optional extracted hero peak frame PNG buffer stored inside `v/<heroPeakVersionId>/hero_peak.png` */
  heroPeakPngBuffer?: Buffer
}

export type UpdateRulerPatch =
  | {
      scope: 'master'
      calibration: SpriteCalibrationAnchor | null
    }
  | {
      scope: 'anchor'
      direction: Direction8
      calibration: SpriteCalibrationAnchor | null
    }
  | {
      scope: 'action'
      actionType: ActionType
      direction: Direction8
      calibration: SpriteCalibrationAnchor | null
    }
  | {
      scope: 'batch'
      calibrations: Partial<CharacterCalibrationMap>
    }

export interface UpdateOffsetsParams {
  actionType: ActionType
  direction: Direction8
  offsets: FrameOffset[] | null
}

export interface UpdateFrameOverrideParams {
  actionType: ActionType
  direction: Direction8
  frameIdx: number
  pngBuffer: Buffer | null
  versionId?: string
}

export interface CommitBakeParams {
  slot: CharacterSingleSlot
  versionId?: string
  processHash: string
  pngBuffer: Buffer
  frameSize: number
  cols?: number
  rows?: number
  frameCount?: number
}

export interface SaveMasterVersionParams {
  pngBuffer: Buffer
  label?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  bible?: CharacterBible | null
  fallbackChroma?: AssetChromaSource
}

export interface SaveAnchorVersionParams {
  direction: Direction8
  pngBuffer: Buffer
  label?: string
  jobId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
}

export interface CreateAnchorsBatchParams {
  /** Direction -> existing `anchor:<D>` versionId */
  members: Partial<Record<Direction8, string>>
  label?: string
  jobId?: string
}

export interface SaveActionDirVersionParams {
  actionType: ActionType
  direction: Direction8
  stripBuffer: Buffer
  cols: number
  rows: number
  frameCount: number
  videoBuffer?: Buffer
  startNorm?: number
  periodNorm?: number
  walkEngine?: WalkEngineMode
  videoResolution?: GeminiVideoResolution
  framingProfile?: ActionFramingProfile
  chromaSource?: AssetChromaSource
  label?: string
  jobId?: string
  fallbackChroma?: AssetChromaSource
}

export interface CreateActionBatchParams {
  actionType: ActionType
  /** Direction -> existing `action:<act>:<D>` versionId */
  members: Partial<Record<Direction8, string>>
  label?: string
  jobId?: string
}

export interface SaveVariantVersionParams {
  variantId?: string
  kind: CharacterVariantKind
  label: string
  prompt: string
  pngBuffer: Buffer
  jobId?: string
}

export interface CharacterSyncExportParams {
  targetDir: string
  createSubfolder: boolean
  subfolderSlug?: string
  files: SyncExportFilePayload[]
}

function assertValidDirection(dir: string): Direction8 {
  if (!isDirection8(dir)) {
    throw new Error(`非法方向标识：${dir}`)
  }
  return dir
}

function sanitizeActionName(raw: string): ActionType {
  const cleaned = sanitizeId(raw, 'action', 48)
  if (!cleaned) throw new Error('动作名称非法。')
  return cleaned
}

function normalizeChoreographyMap(raw: unknown): CharacterChoreographyMap {
  if (!raw || typeof raw !== 'object') return {}
  const out: CharacterChoreographyMap = {}
  for (const [act, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue
    const spec = val as Partial<CharacterActionChoreography>
    out[act] = {
      vfxMode: spec.vfxMode === 'pure_no_vfx' ? 'pure_no_vfx' : 'unified_baked_vfx',
      ...(typeof spec.vfxPrompt === 'string' ? { vfxPrompt: spec.vfxPrompt } : {}),
      ...(spec.heroDirection !== undefined ? { heroDirection: spec.heroDirection } : {}),
      ...(spec.heroPeakFrameIndex !== undefined
        ? { heroPeakFrameIndex: spec.heroPeakFrameIndex }
        : {}),
      ...(typeof spec.heroPeakVersionId === 'string'
        ? { heroPeakVersionId: spec.heroPeakVersionId }
        : {}),
      ...(typeof spec.heroPeakFile === 'string' ? { heroPeakFile: spec.heroPeakFile } : {}),
      ...(typeof spec.heroPeakUpdatedAt === 'string'
        ? { heroPeakUpdatedAt: spec.heroPeakUpdatedAt }
        : {}),
    }
  }
  return out
}

export function assertSafeCharId(rawId: string): string {
  return assertSafeResourceId(rawId, '角色 ID')
}

export function createCharacterStore(
  charactersRootDir: string,
  options: CharacterStoreOptions = {}
) {
  const rootDir = path.resolve(charactersRootDir)
  const gameId = options.gameId

  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getCharDir = (rawId: string): { safeId: string; dir: string } => {
    const safeRaw = assertSafeCharId(rawId)
    const safeId = sanitizeId(safeRaw, 'char', 64)
    const dir = assertInsideDir(rootDir, path.join(rootDir, safeId), {
      errorMessage: '非法角色目录路径，已拒绝操作。',
    })
    return { safeId, dir }
  }

  const manifestPathFor = (dir: string) => path.join(dir, ASSET_MANIFEST_FILE)

  const versionStoreForDir = (dir: string): VersionStore<VersionMeta> =>
    createVersionStore<VersionMeta>(dir, { limits: options.versionLimits })

  const resolveCaps = (
    override?: UpdateCharacterConfigOptions
  ): ResolvedCapabilitiesContext | null => {
    if (override?.capabilities) {
      return {
        capabilities: override.capabilities,
        defaultSpriteSize: override.defaultSpriteSize,
      }
    }
    return options.resolveCapabilities?.() ?? null
  }

  const clampProcessConfig = (
    cfg: PixelProcessConfig,
    override?: UpdateCharacterConfigOptions
  ): PixelProcessConfig => {
    const resolved = resolveCaps(override)
    if (!resolved) return cfg
    return clampProcessConfigToCapabilities(
      cfg,
      resolved.capabilities,
      resolved.defaultSpriteSize
    )
  }

  const assetUrl = (charId: string, versionId: string, relPath: string): string =>
    buildImmutableAssetUrl(gameId, 'character', charId, versionId, relPath)

  const readRecordFromDir = (dir: string): CharacterRecord | null => {
    const mPath = manifestPathFor(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<CharacterRecord>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeId(String(parsed.id || path.basename(dir)), 'char', 64)
      const now = new Date().toISOString()
      return {
        version: 3,
        id,
        name: String(parsed.name || parsed.bible?.name || '未命名角色'),
        tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
        config: parsed.config as CharacterConfig,
        bible: parsed.bible ?? null,
        chromaHex: (parsed.chromaHex as ChromaKeyColor) || '#FF00FF',
        processConfig:
          parsed.processConfig || createDefaultCharacterProcessConfig(resolveCaps()?.capabilities),
        pinnedActions: normalizePinnedActions(parsed.pinnedActions),
        actionFps: { ...CORE_STUDIO_ACTION_FPS, ...(parsed.actionFps || {}) },
        choreography: normalizeChoreographyMap(parsed.choreography),
        actionOffsets: parsed.actionOffsets || {},
        calibrations: parsed.calibrations
          ? {
              master: parsed.calibrations.master,
              anchors: parsed.calibrations.anchors || {},
              actions: parsed.calibrations.actions || {},
            }
          : createEmptyCalibrationMap(),
        masterInteractionId: parsed.masterInteractionId,
        masterEntryAudit: parsed.masterEntryAudit ?? null,
        lastQaReport: parsed.lastQaReport ?? null,
        lineage: Array.isArray(parsed.lineage) ? parsed.lineage : [],
        lastSyncedAt: parsed.lastSyncedAt,
        lastSyncedDir: parsed.lastSyncedDir,
      }
    } catch (err) {
      console.error(`[characterStore] Failed to parse asset manifest at ${mPath}:`, err)
      return null
    }
  }

  const writeRecordToDir = (dir: string, record: CharacterRecord): CharacterRecord => {
    const next: CharacterRecord = {
      ...record,
      version: 3,
      updatedAt: new Date().toISOString(),
    }
    atomicWriteJson(manifestPathFor(dir), next)
    return next
  }

  const requireRecord = (id: string): { safeId: string; dir: string; record: CharacterRecord } => {
    ensureRoot()
    const { safeId, dir } = getCharDir(id)
    const record = readRecordFromDir(dir)
    if (!record) {
      throw new Error(`角色 "${id}" 不存在。`)
    }
    return { safeId, dir, record }
  }

  const buildVersionInfo = (
    charId: string,
    entry: VersionEntry<VersionMeta>,
    activeMap: Record<string, string>,
    entryById: ReadonlyMap<string, VersionEntry<VersionMeta>>
  ): CharacterVersionInfo => {
    const parsed = parseCharacterSlot(entry.slot)
    const isActive = activeMap[entry.slot] === entry.id
    const baked = entry.meta.baked

    let imageUrl: string | undefined
    let previewUrl: string | undefined
    let videoUrl: string | undefined
    let bakedUrl: string | undefined
    let directions: Direction8[] | undefined
    let walkEngine = entry.meta.walkEngine
    let videoResolution = entry.meta.videoResolution
    let hasVideo = Boolean(entry.meta.hasVideo || entry.files.video)
    let cols = entry.meta.cols
    let rows = entry.meta.rows
    let frameCount = entry.meta.frameCount
    let chromaSource = entry.meta.chromaSource

    if (entry.members) {
      const memberList: Array<{ dir?: Direction8; entry: VersionEntry<VersionMeta> }> = []
      const dirSet = new Set<Direction8>()
      for (const [mSlot, mId] of Object.entries(entry.members)) {
        const mEntry = entryById.get(mId)
        const mParsed = parseCharacterSlot(mSlot)
        const dir =
          mParsed?.kind === 'anchor' || mParsed?.kind === 'action_dir'
            ? mParsed.direction
            : undefined
        if (dir) dirSet.add(dir)
        if (mEntry) memberList.push({ dir, entry: mEntry })
      }
      if (dirSet.size > 0) {
        directions = DIRECTIONS_8.filter((d) => dirSet.has(d))
      }

      const preferred =
        memberList.find((m) => m.dir === 'E') ??
        memberList.find((m) => m.dir === 'S') ??
        memberList[0]
      if (preferred) {
        const pe = preferred.entry
        const previewRel =
          pe.meta.baked?.file || pe.files.preview || pe.files.image || pe.files.strip
        if (previewRel) {
          previewUrl = assetUrl(charId, pe.id, previewRel)
        }
        if (!walkEngine) walkEngine = pe.meta.walkEngine
        if (!videoResolution) videoResolution = pe.meta.videoResolution
        if (cols === undefined) cols = pe.meta.cols
        if (rows === undefined) rows = pe.meta.rows
        if (frameCount === undefined) frameCount = pe.meta.frameCount
        if (!chromaSource) chromaSource = pe.meta.chromaSource
      }
      if (!hasVideo) {
        hasVideo = memberList.some((m) => Boolean(m.entry.meta.hasVideo || m.entry.files.video))
      }
    } else {
      const primaryRel = entry.files.image || entry.files.strip
      if (primaryRel) imageUrl = assetUrl(charId, entry.id, primaryRel)
      if (baked?.file) bakedUrl = assetUrl(charId, entry.id, baked.file)
      if (entry.files.video) videoUrl = assetUrl(charId, entry.id, entry.files.video)

      const previewRel =
        entry.files.preview ||
        (parsed?.kind !== 'action_dir' ? baked?.file : undefined) ||
        primaryRel
      if (previewRel) previewUrl = assetUrl(charId, entry.id, previewRel)

      if (parsed?.kind === 'anchor' || parsed?.kind === 'action_dir') {
        directions = [parsed.direction]
      }
    }

    return {
      id: entry.id,
      slot: entry.slot as CharacterSlot,
      number: entry.number,
      label: entry.label,
      createdAt: entry.createdAt,
      starred: entry.starred,
      isActive,
      ...(entry.jobId ? { jobId: entry.jobId } : {}),
      ...(chromaSource ? { chromaSource } : {}),
      ...(previewUrl ? { previewUrl } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      ...(videoUrl ? { videoUrl } : {}),
      ...(bakedUrl ? { bakedUrl } : {}),
      ...(baked?.processHash ? { bakedProcessHash: baked.processHash } : {}),
      ...(baked?.frameSize ? { bakedFrameSize: baked.frameSize } : {}),
      ...(cols !== undefined ? { cols } : {}),
      ...(rows !== undefined ? { rows } : {}),
      ...(frameCount !== undefined ? { frameCount } : {}),
      ...(walkEngine ? { walkEngine } : {}),
      ...(videoResolution ? { videoResolution } : {}),
      ...(entry.meta.startNorm !== undefined ? { startNorm: entry.meta.startNorm } : {}),
      ...(entry.meta.periodNorm !== undefined ? { periodNorm: entry.meta.periodNorm } : {}),
      ...(hasVideo ? { hasVideo: true } : {}),
      ...(entry.members ? { members: { ...entry.members } } : {}),
      ...(directions ? { directions } : {}),
      ...(entry.meta.variantId ? { variantId: entry.meta.variantId } : {}),
      ...(entry.meta.variantKind ? { variantKind: entry.meta.variantKind } : {}),
      ...(entry.meta.variantPrompt ? { variantPrompt: entry.meta.variantPrompt } : {}),
    }
  }

  const hydrateView = (dir: string, record: CharacterRecord): CharacterView => {
    const vStore = versionStoreForDir(dir)
    const allEntries = vStore.list()
    const activeMap = vStore.getActiveMap()
    const entryById = new Map<string, VersionEntry<VersionMeta>>()
    for (const e of allEntries) entryById.set(e.id, e)

    // Master
    let master: CharacterMasterAssetView | null = null
    const masterId = activeMap[masterSlot()]
    const masterEntry = masterId ? entryById.get(masterId) : undefined
    if (masterEntry) {
      const imgRel = masterEntry.files.image || 'image.png'
      const baked = masterEntry.meta.baked
      master = {
        versionId: masterEntry.id,
        imageUrl: assetUrl(record.id, masterEntry.id, imgRel),
        previewUrl: assetUrl(record.id, masterEntry.id, baked?.file || imgRel),
        chromaSource: masterEntry.meta.chromaSource || record.chromaHex,
        ...(baked?.file ? { bakedUrl: assetUrl(record.id, masterEntry.id, baked.file) } : {}),
        ...(baked?.processHash ? { bakedProcessHash: baked.processHash } : {}),
        ...(baked?.frameSize ? { bakedFrameSize: baked.frameSize } : {}),
        createdAt: masterEntry.createdAt,
      }
    }

    // Anchors, Actions, Variants
    const anchors: Partial<Record<Direction8, CharacterAnchorAssetView>> = {}
    const actions: Record<ActionType, Partial<Record<Direction8, CharacterActionDirAssetView>>> = {}
    const variants: CharacterVariantView[] = []
    const activeVersions: CharacterActiveVersionMap = {
      ...(masterEntry ? { master: masterEntry.id } : {}),
      ...(activeMap[anchorsBatchSlot()] ? { anchorsBatch: activeMap[anchorsBatchSlot()] } : {}),
      anchors: {},
      actionBatches: {},
      actionDirs: {},
    }

    for (const [slot, verId] of Object.entries(activeMap)) {
      const parsed = parseCharacterSlot(slot)
      if (!parsed) continue
      const entry = entryById.get(verId)
      if (!entry) continue

      if (parsed.kind === 'anchor') {
        const imgRel = entry.files.image || 'image.png'
        const baked = entry.meta.baked
        activeVersions.anchors[parsed.direction] = entry.id
        anchors[parsed.direction] = {
          direction: parsed.direction,
          versionId: entry.id,
          imageUrl: assetUrl(record.id, entry.id, imgRel),
          previewUrl: assetUrl(record.id, entry.id, baked?.file || imgRel),
          chromaSource: entry.meta.chromaSource || record.chromaHex,
          ...(baked?.file ? { bakedUrl: assetUrl(record.id, entry.id, baked.file) } : {}),
          ...(baked?.processHash ? { bakedProcessHash: baked.processHash } : {}),
          ...(baked?.frameSize ? { bakedFrameSize: baked.frameSize } : {}),
          createdAt: entry.createdAt,
        }
      } else if (parsed.kind === 'action_batch') {
        activeVersions.actionBatches[parsed.actionType] = entry.id
      } else if (parsed.kind === 'action_dir') {
        const stripRel = entry.files.strip || entry.files.image || 'strip.png'
        const previewRel = entry.files.preview || stripRel
        const baked = entry.meta.baked
        const overrideUrls: Record<number, string> = {}
        for (const [idxStr, rel] of Object.entries(entry.meta.overrides || {})) {
          if (rel) {
            overrideUrls[Number(idxStr)] = assetUrl(record.id, entry.id, rel)
          }
        }
        if (!actions[parsed.actionType]) actions[parsed.actionType] = {}
        if (!activeVersions.actionDirs[parsed.actionType]) {
          activeVersions.actionDirs[parsed.actionType] = {}
        }
        activeVersions.actionDirs[parsed.actionType][parsed.direction] = entry.id
        actions[parsed.actionType][parsed.direction] = {
          actionType: parsed.actionType,
          direction: parsed.direction,
          versionId: entry.id,
          stripUrl: assetUrl(record.id, entry.id, stripRel),
          previewUrl: assetUrl(record.id, entry.id, previewRel),
          cols: entry.meta.cols ?? 4,
          rows: entry.meta.rows ?? 1,
          frameCount: entry.meta.frameCount ?? entry.meta.cols ?? 4,
          chromaSource: entry.meta.chromaSource || record.chromaHex,
          ...(entry.meta.walkEngine ? { walkEngine: entry.meta.walkEngine } : {}),
          ...(entry.meta.videoResolution ? { videoResolution: entry.meta.videoResolution } : {}),
          ...(entry.files.video ? { videoUrl: assetUrl(record.id, entry.id, entry.files.video) } : {}),
          ...(entry.meta.startNorm !== undefined ? { startNorm: entry.meta.startNorm } : {}),
          ...(entry.meta.periodNorm !== undefined ? { periodNorm: entry.meta.periodNorm } : {}),
          ...(entry.meta.framingProfile ? { framingProfile: entry.meta.framingProfile } : {}),
          ...(baked?.file ? { bakedUrl: assetUrl(record.id, entry.id, baked.file) } : {}),
          ...(baked?.processHash ? { bakedProcessHash: baked.processHash } : {}),
          ...(baked?.frameSize ? { bakedFrameSize: baked.frameSize } : {}),
          overrideUrls,
          createdAt: entry.createdAt,
        }
      } else if (parsed.kind === 'variant') {
        const imgRel = entry.files.image || 'image.png'
        variants.push({
          id: entry.meta.variantId || parsed.variantId,
          versionId: entry.id,
          kind: entry.meta.variantKind === 'palette_swap' ? 'palette_swap' : 'expression',
          label: entry.meta.variantLabel || entry.label,
          prompt: entry.meta.variantPrompt || '',
          imageUrl: assetUrl(record.id, entry.id, imgRel),
          chromaSource: entry.meta.chromaSource || record.chromaHex,
          createdAt: entry.createdAt,
        })
      }
    }

    variants.sort((a, b) => b.createdAt.localeCompare(a.createdAt))

    const versions: CharacterVersionInfo[] = allEntries.map((entry) =>
      buildVersionInfo(record.id, entry, activeMap, entryById)
    )

    const actionsWithFrames = Object.entries(actions)
      .filter(([, dirMap]) => Object.keys(dirMap || {}).length > 0)
      .map(([act]) => act)

    const viewWithoutProgress: Omit<CharacterView, 'progress'> = {
      id: record.id,
      name: record.name,
      tags: record.tags,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      config: record.config,
      bible: record.bible,
      chromaHex: record.chromaHex,
      processConfig: record.processConfig,
      pinnedActions: normalizePinnedActions(record.pinnedActions, actionsWithFrames),
      actionFps: record.actionFps,
      choreography: record.choreography,
      actionOffsets: record.actionOffsets,
      calibrations: record.calibrations,
      masterInteractionId: record.masterInteractionId,
      masterEntryAudit: record.masterEntryAudit ?? null,
      lastQaReport: record.lastQaReport ?? null,
      lineage: record.lineage || [],
      lastSyncedAt: record.lastSyncedAt,
      lastSyncedDir: record.lastSyncedDir,
      master,
      anchors,
      actions,
      variants,
      activeVersions,
      versions,
    }

    const tempView: CharacterView = {
      ...viewWithoutProgress,
      progress: { hasMaster: false, hasAnchors: false, hasActions: false },
    }
    tempView.progress = summarizeCharacterProgress(tempView)
    return tempView
  }

  const toSummary = (dir: string, record: CharacterRecord): CharacterSummary => {
    const vStore = versionStoreForDir(dir)
    const allEntries = vStore.list()
    const activeMap = vStore.getActiveMap()
    const entryById = new Map<string, VersionEntry<VersionMeta>>()
    for (const e of allEntries) entryById.set(e.id, e)

    const actionCounts: Record<string, number> = {}
    let hasOverrides = false

    for (const [slot, verId] of Object.entries(activeMap)) {
      const parsed = parseCharacterSlot(slot)
      if (!parsed || parsed.kind !== 'action_dir') continue
      const entry = entryById.get(verId)
      if (!entry) continue
      actionCounts[parsed.actionType] = (actionCounts[parsed.actionType] ?? 0) + 1
      if (!hasOverrides && Object.keys(entry.meta.overrides || {}).length > 0) {
        hasOverrides = true
      }
    }

    const masterEntry = activeMap.master ? entryById.get(activeMap.master) : undefined
    const masterUrl = masterEntry
      ? assetUrl(record.id, masterEntry.id, masterEntry.files.image || 'image.png')
      : undefined
    const previewUrl = masterEntry
      ? assetUrl(
          record.id,
          masterEntry.id,
          masterEntry.meta.baked?.file || masterEntry.files.image || 'image.png'
        )
      : undefined

    const progress = summarizeCharacterProgress(record, {
      activeSlots: activeMap,
      hasOverrides,
    })

    return {
      id: record.id,
      name: record.name,
      tags: record.tags,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      spriteSize: record.config?.spriteSize || 96,
      directionMode: record.config?.directionMode || 'mirror_5',
      stylePackId: record.config?.stylePackId ?? null,
      hasModularRecipe: Boolean(record.config?.modularRecipe?.baseBodyId),
      progress,
      actionCounts,
      versionCount: allEntries.length,
      historyCount: allEntries.length,
      previewUrl,
      masterUrl,
      lastSyncedAt: record.lastSyncedAt,
      lastSyncedDir: record.lastSyncedDir,
    }
  }

  // --- CRUD ---

  const list = (): CharacterSummary[] => {
    ensureRoot()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const out: CharacterSummary[] = []
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue
      const dir = path.join(rootDir, ent.name)
      const record = readRecordFromDir(dir)
      if (record) out.push(toSummary(dir, record))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const get = (id: string): CharacterRecord | null => {
    ensureRoot()
    const { dir } = getCharDir(id)
    return readRecordFromDir(dir)
  }

  const getView = (id: string): CharacterView | null => {
    ensureRoot()
    const { dir } = getCharDir(id)
    const record = readRecordFromDir(dir)
    if (!record) return null
    return hydrateView(dir, record)
  }

  const create = (input: CreateCharacterInput): CharacterView => {
    ensureRoot()
    const baseId = sanitizeId(input.id || input.name || 'char', 'char', 64)
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    const { safeId, dir } = getCharDir(candidate)
    fs.mkdirSync(dir, { recursive: true })

    const capsCtx = resolveCaps({
      capabilities: input.capabilities,
      defaultSpriteSize: input.defaultSpriteSize,
    })
    const initialProcessConfig = clampProcessConfig(
      input.processConfig ||
        createDefaultCharacterProcessConfig(capsCtx?.capabilities, capsCtx?.defaultSpriteSize),
      {
        capabilities: input.capabilities,
        defaultSpriteSize: input.defaultSpriteSize,
      }
    )

    const now = new Date().toISOString()
    const record: CharacterRecord = {
      version: 3,
      id: safeId,
      name: input.name?.trim() || '未命名角色',
      tags: Array.isArray(input.tags) ? input.tags.map(String) : [],
      createdAt: now,
      updatedAt: now,
      config: input.config,
      bible: input.bible ?? null,
      chromaHex: input.chromaHex || input.bible?.recommendedChromaHex || '#FF00FF',
      processConfig: initialProcessConfig,
      pinnedActions: normalizePinnedActions(input.pinnedActions),
      actionFps: { ...CORE_STUDIO_ACTION_FPS, ...(input.actionFps || {}) },
      choreography: normalizeChoreographyMap(input.choreography),
      actionOffsets: {},
      calibrations: createEmptyCalibrationMap(),
      masterInteractionId: input.initialMasterInteractionId,
      masterEntryAudit: null,
      lastQaReport: null,
      lineage: Array.isArray(input.lineage) ? [...input.lineage] : [],
    }

    const saved = writeRecordToDir(dir, record)

    if (input.initialMasterPngBuffer) {
      const vStore = versionStoreForDir(dir)
      vStore.add({
        slot: masterSlot(),
        label: input.initialMasterLabel?.trim() || '初始定妆图',
        files: { image: { filename: 'image.png', data: input.initialMasterPngBuffer } },
        meta: {
          ...(input.initialMasterInteractionId
            ? { interactionId: input.initialMasterInteractionId }
            : {}),
        },
        fallbackChroma: saved.chromaHex,
      })
    }

    return hydrateView(dir, saved)
  }

  const rename = (id: string, name: string): CharacterView => {
    const { dir, record } = requireRecord(id)
    const trimmed = name.trim()
    if (!trimmed) throw new Error('角色名称不能为空。')
    record.name = trimmed
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const duplicate = (sourceId: string, newName?: string): CharacterView => {
    const { dir: srcDir, record: srcRecord } = requireRecord(sourceId)
    const targetName = newName?.trim() || `${srcRecord.name} 副本`
    const baseId = sanitizeId(`${srcRecord.id}_copy`, 'char', 64)
    let candidate = baseId
    let n = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${n++}`
    }
    const { safeId, dir: dstDir } = getCharDir(candidate)
    fs.cpSync(srcDir, dstDir, { recursive: true })

    const now = new Date().toISOString()
    const cloned: CharacterRecord = {
      ...srcRecord,
      id: safeId,
      name: targetName,
      createdAt: now,
      updatedAt: now,
      lastSyncedAt: undefined,
      lastSyncedDir: undefined,
      lineage: [
        ...(srcRecord.lineage || []),
        {
          ref: { kind: 'character', id: srcRecord.id },
          relation: 'duplicated_from',
          label: `复制自 ${srcRecord.name}`,
        },
      ],
    }
    const saved = writeRecordToDir(dstDir, cloned)
    return hydrateView(dstDir, saved)
  }

  const deleteCharacter = (id: string): boolean => {
    ensureRoot()
    const { dir } = getCharDir(id)
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    return true
  }

  // --- Separated Field-Specific Writers (Draft vs Job Isolation) ---

  /**
   * Update user-editable character metadata (`name`, `tags`, `config`, `processConfig`,
   * `chromaHex`, `pinnedActions`, `actionFps`).
   * Strictly clamps `processConfig` to the locked StylePack's `StyleCapabilities`,
   * and NEVER overwrites task-owned `choreography`, `calibrations`, `bible`, or audit reports.
   */
  const updateConfig = (
    id: string,
    patch: UpdateCharacterConfigPatch,
    updateOptions?: UpdateCharacterConfigOptions
  ): CharacterView => {
    const { dir, record } = requireRecord(id)

    if (patch.name !== undefined) {
      record.name = patch.name.trim() || record.name
    }
    if (patch.tags !== undefined) {
      record.tags = patch.tags.map(String)
    }
    if (patch.config !== undefined) {
      record.config = {
        ...record.config,
        ...patch.config,
      }
    }
    if (patch.processConfig !== undefined) {
      const merged: PixelProcessConfig = {
        ...record.processConfig,
        ...patch.processConfig,
      }
      record.processConfig = clampProcessConfig(merged, updateOptions)
    }
    if (patch.chromaHex !== undefined) {
      record.chromaHex = patch.chromaHex
    }
    if (patch.pinnedActions !== undefined) {
      record.pinnedActions = normalizePinnedActions(patch.pinnedActions)
    }
    if (patch.actionFps !== undefined) {
      record.actionFps = {
        ...record.actionFps,
        ...patch.actionFps,
      }
    }

    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const updateBible = (
    id: string,
    bible: CharacterBible | null,
    bibleOptions?: { chromaHex?: ChromaKeyColor }
  ): CharacterView => {
    const { dir, record } = requireRecord(id)
    record.bible = bible
    if (bibleOptions?.chromaHex) {
      record.chromaHex = bibleOptions.chromaHex
    }
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const updateChoreography = (
    id: string,
    actionType: ActionType,
    patch: UpdateChoreographyPatch
  ): CharacterView => {
    const act = sanitizeActionName(actionType)
    const { dir, record } = requireRecord(id)
    const prev: CharacterActionChoreography = record.choreography[act] || {
      vfxMode: 'unified_baked_vfx',
    }
    const { heroPeakPngBuffer, ...restPatch } = patch
    const next: CharacterActionChoreography = {
      ...prev,
      ...restPatch,
    }

    if (heroPeakPngBuffer) {
      const vStore = versionStoreForDir(dir)
      const targetVerId =
        next.heroPeakVersionId ||
        (next.heroDirection ? vStore.active(actionDirSlot(act, next.heroDirection))?.id : undefined)
      if (!targetVerId) {
        throw new Error('保存英雄峰值帧前请指定所属的英雄方向版本 ID。')
      }
      vStore.putFile(targetVerId, 'hero_peak.png', heroPeakPngBuffer, {
        fileKey: 'heroPeak',
      })
      next.heroPeakVersionId = targetVerId
      next.heroPeakFile = 'hero_peak.png'
      next.heroPeakUpdatedAt = new Date().toISOString()
    }

    record.choreography = {
      ...record.choreography,
      [act]: next,
    }
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const updateRuler = (id: string, patch: UpdateRulerPatch): CharacterView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()

    if (patch.scope === 'master') {
      if (patch.calibration) {
        record.calibrations.master = patch.calibration
      } else {
        delete record.calibrations.master
      }
      const activeMaster = vStore.active(masterSlot())
      if (activeMaster) {
        vStore.updateMeta(activeMaster.id, { calibration: patch.calibration ?? undefined })
      }
    } else if (patch.scope === 'anchor') {
      const dirCode = assertValidDirection(patch.direction)
      if (!record.calibrations.anchors) record.calibrations.anchors = {}
      if (patch.calibration) {
        record.calibrations.anchors[dirCode] = patch.calibration
      } else {
        delete record.calibrations.anchors[dirCode]
      }
      const activeAnchor = vStore.active(anchorSlot(dirCode))
      if (activeAnchor) {
        vStore.updateMeta(activeAnchor.id, { calibration: patch.calibration ?? undefined })
      }
    } else if (patch.scope === 'action') {
      const act = sanitizeActionName(patch.actionType)
      const dirCode = assertValidDirection(patch.direction)
      if (!record.calibrations.actions) record.calibrations.actions = {}
      if (!record.calibrations.actions[act]) record.calibrations.actions[act] = {}
      if (patch.calibration) {
        record.calibrations.actions[act][dirCode] = patch.calibration
      } else {
        delete record.calibrations.actions[act][dirCode]
      }
      const activeAction = vStore.active(actionDirSlot(act, dirCode))
      if (activeAction) {
        vStore.updateMeta(activeAction.id, { calibration: patch.calibration ?? undefined })
      }
    } else if (patch.scope === 'batch') {
      const cal = patch.calibrations
      if ('master' in cal) {
        record.calibrations.master = cal.master
        const activeMaster = vStore.active(masterSlot())
        if (activeMaster) vStore.updateMeta(activeMaster.id, { calibration: cal.master })
      }
      if (cal.anchors) {
        record.calibrations.anchors = {
          ...record.calibrations.anchors,
          ...cal.anchors,
        }
        for (const [d, anchorCal] of Object.entries(cal.anchors) as [
          Direction8,
          SpriteCalibrationAnchor | undefined,
        ][]) {
          const activeAnchor = vStore.active(anchorSlot(d))
          if (activeAnchor) vStore.updateMeta(activeAnchor.id, { calibration: anchorCal })
        }
      }
      if (cal.actions) {
        for (const [act, dirMap] of Object.entries(cal.actions)) {
          if (!record.calibrations.actions[act]) record.calibrations.actions[act] = {}
          record.calibrations.actions[act] = {
            ...record.calibrations.actions[act],
            ...(dirMap || {}),
          }
          for (const [d, actCal] of Object.entries(dirMap || {}) as [
            Direction8,
            SpriteCalibrationAnchor | undefined,
          ][]) {
            const activeAct = vStore.active(actionDirSlot(act, d))
            if (activeAct) vStore.updateMeta(activeAct.id, { calibration: actCal })
          }
        }
      }
    }

    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const updateOffsets = (id: string, params: UpdateOffsetsParams): CharacterView => {
    const act = sanitizeActionName(params.actionType)
    const dirCode = assertValidDirection(params.direction)
    const { dir, record } = requireRecord(id)

    if (!record.actionOffsets) record.actionOffsets = {}
    if (!record.actionOffsets[act]) record.actionOffsets[act] = {}
    if (params.offsets && params.offsets.length > 0) {
      record.actionOffsets[act][dirCode] = params.offsets
    } else {
      delete record.actionOffsets[act][dirCode]
    }

    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  /**
   * Atomically apply a combined character draft patch (config, processConfig, bible, calibrations,
   * and multi-action/direction offsets) in a single `asset.json` disk write.
   */
  const applyDraftPatch = (
    id: string,
    patch: UpdateCharacterDraftPatch,
    updateOptions?: UpdateCharacterConfigOptions
  ): CharacterView => {
    const { dir, record } = requireRecord(id)

    if (patch.name !== undefined) {
      record.name = patch.name.trim() || record.name
    }
    if (patch.tags !== undefined) {
      record.tags = patch.tags.map(String)
    }
    if (patch.config !== undefined) {
      record.config = {
        ...record.config,
        ...patch.config,
      }
    }
    if (patch.processConfig !== undefined) {
      const merged: PixelProcessConfig = {
        ...record.processConfig,
        ...patch.processConfig,
      }
      record.processConfig = clampProcessConfig(merged, updateOptions)
    }
    if (patch.chromaHex !== undefined) {
      record.chromaHex = patch.chromaHex
    }
    if (patch.pinnedActions !== undefined) {
      record.pinnedActions = normalizePinnedActions(patch.pinnedActions)
    }
    if (patch.actionFps !== undefined) {
      record.actionFps = {
        ...record.actionFps,
        ...patch.actionFps,
      }
    }
    if (patch.bible !== undefined) {
      record.bible = patch.bible
    }
    if (patch.calibrations !== undefined) {
      const vStore = versionStoreForDir(dir)
      if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()
      const cal = patch.calibrations
      if ('master' in cal) {
        record.calibrations.master = cal.master
        const activeMaster = vStore.active(masterSlot())
        if (activeMaster) vStore.updateMeta(activeMaster.id, { calibration: cal.master })
      }
      if (cal.anchors) {
        record.calibrations.anchors = {
          ...record.calibrations.anchors,
          ...cal.anchors,
        }
        for (const [d, anchorCal] of Object.entries(cal.anchors) as [
          Direction8,
          SpriteCalibrationAnchor | undefined,
        ][]) {
          const activeAnchor = vStore.active(anchorSlot(d))
          if (activeAnchor) vStore.updateMeta(activeAnchor.id, { calibration: anchorCal })
        }
      }
      if (cal.actions) {
        for (const [act, dirMap] of Object.entries(cal.actions)) {
          if (!record.calibrations.actions[act]) record.calibrations.actions[act] = {}
          record.calibrations.actions[act] = {
            ...record.calibrations.actions[act],
            ...(dirMap || {}),
          }
          for (const [d, actCal] of Object.entries(dirMap || {}) as [
            Direction8,
            SpriteCalibrationAnchor | undefined,
          ][]) {
            const activeAct = vStore.active(actionDirSlot(act, d))
            if (activeAct) vStore.updateMeta(activeAct.id, { calibration: actCal })
          }
        }
      }
    }
    if (patch.actionOffsets !== undefined) {
      if (!record.actionOffsets) record.actionOffsets = {}
      for (const [rawAction, dirMap] of Object.entries(patch.actionOffsets)) {
        const act = sanitizeActionName(rawAction)
        if (!record.actionOffsets[act]) record.actionOffsets[act] = {}
        for (const [rawDir, offsets] of Object.entries(dirMap)) {
          const dirCode = assertValidDirection(rawDir)
          if (offsets && offsets.length > 0) {
            record.actionOffsets[act][dirCode] = offsets
          } else {
            delete record.actionOffsets[act][dirCode]
          }
        }
      }
    }

    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const updateFrameOverride = (id: string, params: UpdateFrameOverrideParams): CharacterView => {
    const act = sanitizeActionName(params.actionType)
    const dirCode = assertValidDirection(params.direction)
    const frameIdx = Math.max(0, Math.min(64, Math.floor(params.frameIdx)))
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    const slot = actionDirSlot(act, dirCode)

    const targetEntry = params.versionId ? vStore.get(params.versionId) : vStore.active(slot)
    if (!targetEntry || targetEntry.slot !== slot) {
      throw new Error(`未找到动作「${act} · ${dirCode}」的有效版本，无法写入单帧改图。`)
    }

    const relPath = `overrides/f${frameIdx}.png`
    const nextOverrides: Record<number, string> = { ...(targetEntry.meta.overrides || {}) }
    if (params.pngBuffer) {
      vStore.putFile(targetEntry.id, relPath, params.pngBuffer)
      nextOverrides[frameIdx] = relPath
    } else {
      vStore.deleteFile(targetEntry.id, relPath)
      delete nextOverrides[frameIdx]
    }

    vStore.updateMeta(targetEntry.id, {
      overrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
    })

    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const commitBake = (
    id: string,
    params: CommitBakeParams
  ): { view: CharacterView; versionId: string; bakedUrl: string } => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    const targetEntry = params.versionId
      ? vStore.get(params.versionId)
      : vStore.active(params.slot)
    if (!targetEntry || targetEntry.slot !== params.slot) {
      throw new Error(`未找到槽位「${params.slot}」的有效版本，无法保存烘焙缓存。`)
    }

    const updated = vStore.putBaked(targetEntry.id, {
      processHash: params.processHash,
      pngBuffer: params.pngBuffer,
      frameSize: params.frameSize,
      cols: params.cols,
      rows: params.rows,
      frameCount: params.frameCount,
    })
    const bakedRel = updated.meta.baked!.file
    const saved = writeRecordToDir(dir, record)
    return {
      view: hydrateView(dir, saved),
      versionId: updated.id,
      bakedUrl: assetUrl(record.id, updated.id, bakedRel),
    }
  }

  const updateMasterEntryAudit = (
    id: string,
    report: MasterEntryAuditReport | null
  ): CharacterView => {
    const { dir, record } = requireRecord(id)
    record.masterEntryAudit = report
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const updateQaReport = (id: string, report: QAFrameReport | null): CharacterView => {
    const { dir, record } = requireRecord(id)
    record.lastQaReport = report
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  // --- Versioned Asset Writers (Called by Jobs & Mutations) ---

  const saveMasterVersion = (
    id: string,
    params: SaveMasterVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)

    if (params.bible !== undefined) {
      record.bible = params.bible
    }
    if (params.interactionId !== undefined) {
      record.masterInteractionId = params.interactionId
    }

    const version = vStore.add({
      slot: masterSlot(),
      label:
        params.label?.trim() ||
        (record.bible?.name ? `正面定妆 · ${record.bible.name}` : '正面定妆'),
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
      },
      jobId: params.jobId,
      fallbackChroma: params.fallbackChroma ?? record.chromaHex,
    })

    // Invalidate stale master calibration & entry audit on new master pixels
    if (record.calibrations) {
      delete record.calibrations.master
    }
    record.masterEntryAudit = null

    const saved = writeRecordToDir(dir, record)
    return { view: hydrateView(dir, saved), version }
  }

  const saveAnchorVersion = (
    id: string,
    params: SaveAnchorVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const dirCode = assertValidDirection(params.direction)
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)

    const version = vStore.add({
      slot: anchorSlot(dirCode),
      label: params.label?.trim() || `${dirCode} 方向锚点`,
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
      },
      jobId: params.jobId,
      fallbackChroma: params.fallbackChroma ?? record.chromaHex,
    })

    if (record.calibrations?.anchors) {
      delete record.calibrations.anchors[dirCode]
    }

    const saved = writeRecordToDir(dir, record)
    return { view: hydrateView(dir, saved), version }
  }

  const createAnchorsBatch = (
    id: string,
    params: CreateAnchorsBatchParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)

    const members: Record<string, string> = {}
    let count = 0
    for (const d of DIRECTIONS_8) {
      const verId = params.members[d]
      if (verId) {
        members[anchorSlot(d)] = verId
        count++
      }
    }
    if (count === 0) {
      throw new Error('创建锚点批次时至少需要包含一个方向的锚点版本。')
    }

    const version = vStore.addBatch({
      slot: anchorsBatchSlot(),
      label: params.label?.trim() || `锚点批次 (${count}向)`,
      members,
      jobId: params.jobId,
    })

    const saved = writeRecordToDir(dir, record)
    return { view: hydrateView(dir, saved), version }
  }

  const saveActionDirVersion = (
    id: string,
    params: SaveActionDirVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const act = sanitizeActionName(params.actionType)
    const dirCode = assertValidDirection(params.direction)
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)

    const previewBuf =
      params.cols > 1
        ? extractFirstFramePngBuffer(params.stripBuffer, params.cols)
        : params.stripBuffer

    const files: Record<string, { filename: string; data: Buffer }> = {
      strip: { filename: 'strip.png', data: params.stripBuffer },
      preview: { filename: 'preview.png', data: previewBuf },
    }
    if (params.videoBuffer) {
      files.video = { filename: 'video.mp4', data: params.videoBuffer }
    }

    const engineLabel =
      params.walkEngine === 'nb3_mocap_strip'
        ? 'NB3 动捕'
        : params.walkEngine === 'keyframe_image'
          ? 'AI 静图'
          : 'AI 视频'

    const version = vStore.add({
      slot: actionDirSlot(act, dirCode),
      label: params.label?.trim() || `${act} · ${dirCode} (${engineLabel})`,
      files,
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        cols: params.cols,
        rows: params.rows,
        frameCount: params.frameCount,
        hasVideo: Boolean(params.videoBuffer),
        ...(params.startNorm !== undefined ? { startNorm: params.startNorm } : {}),
        ...(params.periodNorm !== undefined ? { periodNorm: params.periodNorm } : {}),
        ...(params.walkEngine ? { walkEngine: params.walkEngine } : {}),
        ...(params.videoResolution ? { videoResolution: params.videoResolution } : {}),
        ...(params.framingProfile ? { framingProfile: params.framingProfile } : {}),
      },
      jobId: params.jobId,
      fallbackChroma: params.fallbackChroma ?? record.chromaHex,
    })

    if (record.calibrations?.actions?.[act]) {
      delete record.calibrations.actions[act][dirCode]
    }
    record.pinnedActions = normalizePinnedActions(record.pinnedActions, [act])

    const saved = writeRecordToDir(dir, record)
    return { view: hydrateView(dir, saved), version }
  }

  const createActionBatch = (
    id: string,
    params: CreateActionBatchParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const act = sanitizeActionName(params.actionType)
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)

    const members: Record<string, string> = {}
    let count = 0
    for (const d of DIRECTIONS_8) {
      const verId = params.members[d]
      if (verId) {
        members[actionDirSlot(act, d)] = verId
        count++
      }
    }
    if (count === 0) {
      throw new Error(`创建动作「${act}」批次时至少需要包含一个方向版本。`)
    }

    const version = vStore.addBatch({
      slot: actionBatchSlot(act),
      label: params.label?.trim() || `${act} 批次 (${count}向)`,
      members,
      jobId: params.jobId,
    })

    const saved = writeRecordToDir(dir, record)
    return { view: hydrateView(dir, saved), version }
  }

  const saveVariantVersion = (
    id: string,
    params: SaveVariantVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta>; variant: CharacterVariantView } => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)

    const varKind: CharacterVariantKind =
      params.kind === 'palette_swap' ? 'palette_swap' : 'expression'
    const variantId = sanitizeId(
      params.variantId ||
        `${varKind === 'palette_swap' ? 'skin' : 'expr'}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      'var',
      48
    )
    const label = params.label.trim() || (varKind === 'palette_swap' ? '阵营换色' : '表情差分')

    const version = vStore.add({
      slot: variantSlot(variantId),
      label,
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: {
        variantId,
        variantKind: varKind,
        variantLabel: label,
        variantPrompt: params.prompt.trim(),
      },
      jobId: params.jobId,
      fallbackChroma: record.chromaHex,
    })

    const saved = writeRecordToDir(dir, record)
    const view = hydrateView(dir, saved)
    const variant = view.variants.find((v) => v.id === variantId) || {
      id: variantId,
      versionId: version.id,
      kind: varKind,
      label,
      prompt: params.prompt.trim(),
      imageUrl: assetUrl(record.id, version.id, 'image.png'),
      chromaSource: version.meta.chromaSource || record.chromaHex,
      createdAt: version.createdAt,
    }
    return { view, version, variant }
  }

  const deleteVariant = (id: string, variantId: string): CharacterView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    const safeVariantId = sanitizeId(variantId, 'var', 48)
    vStore.removeSlot(variantSlot(safeVariantId))
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const forkVariant = (id: string, variantId: string, newName?: string): CharacterView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    const safeVariantId = sanitizeId(variantId, 'var', 48)
    const varEntry = vStore.active(variantSlot(safeVariantId))
    if (!varEntry) {
      throw new Error(`未找到角色变体：${variantId}`)
    }
    const imgRel = varEntry.files.image || 'image.png'
    const resolved = vStore.resolveFile(varEntry.id, imgRel)
    if (!resolved) {
      throw new Error('角色变体图片文件缺失，无法派生新角色。')
    }
    const variantBuf = fs.readFileSync(resolved.absPath)
    const varLabel = varEntry.meta.variantLabel || varEntry.label
    const varPrompt = varEntry.meta.variantPrompt || ''
    const derivedName = newName?.trim() || `${record.name} · ${varLabel}`

    return create({
      id: sanitizeId(`${record.id}_${safeVariantId}`, 'char', 64),
      name: derivedName,
      tags: Array.from(new Set([...(record.tags || []), varLabel])),
      config: {
        ...record.config,
        prompt: `${record.config.prompt} (${varLabel}: ${varPrompt})`.trim(),
      },
      bible: record.bible ? { ...record.bible, name: derivedName } : null,
      chromaHex: record.chromaHex,
      processConfig: record.processConfig,
      pinnedActions: record.pinnedActions,
      actionFps: record.actionFps,
      initialMasterPngBuffer: variantBuf,
      initialMasterLabel: `派生自 ${record.name} (${varLabel})`,
      lineage: [
        {
          ref: { kind: 'character', id: record.id, slot: variantSlot(safeVariantId) },
          relation: 'forked_from_variant',
          label: `派生自 ${record.name} · ${varLabel}`,
        },
      ],
    })
  }

  // --- Version Pointer & Lifecycle Operations ---

  const activateVersion = (id: string, versionId: string): CharacterView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    const activated = vStore.activate(versionId)
    const parsed = parseCharacterSlot(activated.slot)

    if (parsed?.kind === 'master') {
      if (activated.meta.interactionId !== undefined) {
        record.masterInteractionId = activated.meta.interactionId
      }
      if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()
      if (activated.meta.calibration) {
        record.calibrations.master = activated.meta.calibration
      } else {
        delete record.calibrations.master
      }
    } else if (parsed?.kind === 'anchor') {
      if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()
      if (activated.meta.calibration) {
        record.calibrations.anchors[parsed.direction] = activated.meta.calibration
      } else {
        delete record.calibrations.anchors[parsed.direction]
      }
    } else if (parsed?.kind === 'action_dir') {
      if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()
      if (!record.calibrations.actions[parsed.actionType]) {
        record.calibrations.actions[parsed.actionType] = {}
      }
      if (activated.meta.calibration) {
        record.calibrations.actions[parsed.actionType][parsed.direction] =
          activated.meta.calibration
      } else {
        delete record.calibrations.actions[parsed.actionType][parsed.direction]
      }
    } else if (parsed?.kind === 'anchors' && activated.members) {
      if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()
      for (const [mSlot, mId] of Object.entries(activated.members)) {
        const mParsed = parseCharacterSlot(mSlot)
        if (mParsed?.kind !== 'anchor') continue
        const mEntry = vStore.get(mId)
        if (mEntry?.meta.calibration) {
          record.calibrations.anchors[mParsed.direction] = mEntry.meta.calibration
        } else {
          delete record.calibrations.anchors[mParsed.direction]
        }
      }
    } else if (parsed?.kind === 'action_batch' && activated.members) {
      if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()
      if (!record.calibrations.actions[parsed.actionType]) {
        record.calibrations.actions[parsed.actionType] = {}
      }
      for (const [mSlot, mId] of Object.entries(activated.members)) {
        const mParsed = parseCharacterSlot(mSlot)
        if (mParsed?.kind !== 'action_dir') continue
        const mEntry = vStore.get(mId)
        if (mEntry?.meta.calibration) {
          record.calibrations.actions[mParsed.actionType][mParsed.direction] =
            mEntry.meta.calibration
        } else {
          delete record.calibrations.actions[mParsed.actionType][mParsed.direction]
        }
      }
    }

    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const starVersion = (id: string, versionId: string, starred?: boolean): CharacterView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    vStore.star(versionId, starred)
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const deleteVersion = (id: string, versionId: string): CharacterView => {
    const { dir, record } = requireRecord(id)
    const vStore = versionStoreForDir(dir)
    vStore.remove(versionId)
    const saved = writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  // --- File Resolution & Readers ---

  const getVersionStore = (id: string): VersionStore<VersionMeta> | null => {
    ensureRoot()
    const { dir } = getCharDir(id)
    if (!fs.existsSync(manifestPathFor(dir))) return null
    return versionStoreForDir(dir)
  }

  const resolveAssetFile = (
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null => {
    const { dir } = getCharDir(id)
    if (!fs.existsSync(manifestPathFor(dir))) return null
    return versionStoreForDir(dir).resolveFile(versionId, relPath)
  }

  const resolveActiveFile = (
    id: string,
    slot: CharacterSingleSlot,
    fileKey?: string
  ): {
    versionId: string
    absPath: string
    mimeType: string
    entry: VersionEntry<VersionMeta>
  } | null => {
    const { dir } = getCharDir(id)
    if (!fs.existsSync(manifestPathFor(dir))) return null
    const vStore = versionStoreForDir(dir)
    const entry = vStore.active(slot)
    if (!entry) return null
    const relPath =
      (fileKey ? entry.files[fileKey] : undefined) ||
      entry.files.image ||
      entry.files.strip ||
      Object.values(entry.files)[0]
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
    slot: CharacterSingleSlot,
    fileKey?: string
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

  // --- Sync Export ---

  const syncExport = (
    id: string | null | undefined,
    params: CharacterSyncExportParams
  ): SyncExportResult => {
    return syncFilesToDisk({
      targetDir: params.targetDir,
      createSubfolder: params.createSubfolder,
      subfolderSlug: params.subfolderSlug || id || 'pixel_hero',
      files: params.files,
      onSynced: id
        ? ({ outputDir, syncedAt }) => {
            try {
              const { dir } = getCharDir(id)
              const record = readRecordFromDir(dir)
              if (record) {
                record.lastSyncedAt = syncedAt
                record.lastSyncedDir = outputDir
                writeRecordToDir(dir, record)
              }
            } catch {
              // Non-fatal if exporting from an unsaved/demo character
            }
          }
        : undefined,
    })
  }

  return {
    list,
    get,
    getView,
    create,
    rename,
    duplicate,
    deleteCharacter,
    updateConfig,
    updateBible,
    updateChoreography,
    updateRuler,
    updateOffsets,
    applyDraftPatch,
    updateFrameOverride,
    commitBake,
    updateMasterEntryAudit,
    updateQaReport,
    saveMasterVersion,
    saveAnchorVersion,
    createAnchorsBatch,
    saveActionDirVersion,
    createActionBatch,
    saveVariantVersion,
    deleteVariant,
    forkVariant,
    activateVersion,
    starVersion,
    deleteVersion,
    getVersionStore,
    resolveAssetFile,
    resolveActiveFile,
    readActiveFileBuffer,
    syncExport,
  }
}

export type CharacterStore = ReturnType<typeof createCharacterStore>
