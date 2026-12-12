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
  portraitSlot,
  summarizeCharacterProgress,
  variantSlot,
  type CharacterActionChoreography,
  type CharacterActionDirAssetView,
  type CharacterActiveVersionMap,
  type CharacterAnchorAssetView,
  type CharacterChoreographyMap,
  type CharacterMasterAssetView,
  type CharacterPortraitView,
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
  type CharacterPortraitKind,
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
  type ActionEngineMode,
} from '../../shared/types.js'
import {
  createAssetStoreBase,
  pickPrimaryVersionFile,
} from './assetStoreBase.js'
import { assertSafeResourceId, sanitizeId } from './fsUtils.js'
import { extractFirstFramePngBuffer, type VersionStore } from './versionStore.js'

export { buildImmutableAssetUrl }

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
  actionEngine?: ActionEngineMode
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

export interface SavePortraitVersionParams {
  portraitId?: string
  kind: CharacterPortraitKind
  label: string
  prompt: string
  pngBuffer: Buffer
  jobId?: string
  interactionId?: string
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

  const readRecordFromDir = (dir: string): CharacterRecord | null => {
    const mPath = path.join(dir, 'asset.json')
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
    let actionEngine = entry.meta.actionEngine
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
        if (previewRel) previewUrl = base.assetUrl(charId, pe.id, previewRel)
        actionEngine ??= pe.meta.actionEngine
        videoResolution ??= pe.meta.videoResolution
        cols ??= pe.meta.cols
        rows ??= pe.meta.rows
        frameCount ??= pe.meta.frameCount
        chromaSource ??= pe.meta.chromaSource
      }
      if (!hasVideo) {
        hasVideo = memberList.some((m) => Boolean(m.entry.meta.hasVideo || m.entry.files.video))
      }
    } else {
      const primaryRel = entry.files.image || entry.files.strip
      if (primaryRel) imageUrl = base.assetUrl(charId, entry.id, primaryRel)
      if (baked?.file) bakedUrl = base.assetUrl(charId, entry.id, baked.file)
      if (entry.files.video) videoUrl = base.assetUrl(charId, entry.id, entry.files.video)

      const previewRel =
        entry.files.preview ||
        (parsed?.kind !== 'action_dir' ? baked?.file : undefined) ||
        primaryRel
      if (previewRel) previewUrl = base.assetUrl(charId, entry.id, previewRel)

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
      ...(actionEngine ? { actionEngine } : {}),
      ...(videoResolution ? { videoResolution } : {}),
      ...(entry.meta.startNorm !== undefined ? { startNorm: entry.meta.startNorm } : {}),
      ...(entry.meta.periodNorm !== undefined ? { periodNorm: entry.meta.periodNorm } : {}),
      ...(hasVideo ? { hasVideo: true } : {}),
      ...(entry.members ? { members: { ...entry.members } } : {}),
      ...(directions ? { directions } : {}),
      ...(entry.meta.variantId ? { variantId: entry.meta.variantId } : {}),
      ...(entry.meta.variantKind ? { variantKind: entry.meta.variantKind } : {}),
      ...(entry.meta.variantPrompt ? { variantPrompt: entry.meta.variantPrompt } : {}),
      ...(entry.meta.portraitId ? { portraitId: entry.meta.portraitId } : {}),
      ...(entry.meta.portraitKind ? { portraitKind: entry.meta.portraitKind } : {}),
      ...(entry.meta.portraitPrompt ? { portraitPrompt: entry.meta.portraitPrompt } : {}),
    }
  }

  const hydrateView = (dir: string, record: CharacterRecord): CharacterView => {
    const vStore = base.versionStoreForDir(dir)
    const allEntries = vStore.list()
    const activeMap = vStore.getActiveMap()
    const entryById = new Map(allEntries.map((e) => [e.id, e]))

    let master: CharacterMasterAssetView | null = null
    const masterId = activeMap[masterSlot()]
    const masterEntry = masterId ? entryById.get(masterId) : undefined
    if (masterEntry) {
      const imgRel = masterEntry.files.image || 'image.png'
      const baked = masterEntry.meta.baked
      master = {
        versionId: masterEntry.id,
        imageUrl: base.assetUrl(record.id, masterEntry.id, imgRel),
        previewUrl: base.assetUrl(record.id, masterEntry.id, baked?.file || imgRel),
        chromaSource: masterEntry.meta.chromaSource || record.chromaHex,
        ...(baked?.file ? { bakedUrl: base.assetUrl(record.id, masterEntry.id, baked.file) } : {}),
        ...(baked?.processHash ? { bakedProcessHash: baked.processHash } : {}),
        ...(baked?.frameSize ? { bakedFrameSize: baked.frameSize } : {}),
        createdAt: masterEntry.createdAt,
      }
    }

    const anchors: Partial<Record<Direction8, CharacterAnchorAssetView>> = {}
    const actions: Record<ActionType, Partial<Record<Direction8, CharacterActionDirAssetView>>> = {}
    const portraits: CharacterPortraitView[] = []
    const variants: CharacterVariantView[] = []
    const activeVersions: CharacterActiveVersionMap = {
      ...(masterEntry ? { master: masterEntry.id } : {}),
      portraits: {},
      ...(activeMap[anchorsBatchSlot()] ? { anchorsBatch: activeMap[anchorsBatchSlot()] } : {}),
      anchors: {},
      actionBatches: {},
      actionDirs: {},
    }

    for (const [slot, verId] of Object.entries(activeMap)) {
      const parsed = parseCharacterSlot(slot)
      const entry = parsed ? entryById.get(verId) : undefined
      if (!parsed || !entry) continue

      if (parsed.kind === 'anchor') {
        const imgRel = entry.files.image || 'image.png'
        const baked = entry.meta.baked
        activeVersions.anchors[parsed.direction] = entry.id
        anchors[parsed.direction] = {
          direction: parsed.direction,
          versionId: entry.id,
          imageUrl: base.assetUrl(record.id, entry.id, imgRel),
          previewUrl: base.assetUrl(record.id, entry.id, baked?.file || imgRel),
          chromaSource: entry.meta.chromaSource || record.chromaHex,
          ...(baked?.file ? { bakedUrl: base.assetUrl(record.id, entry.id, baked.file) } : {}),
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
          if (rel) overrideUrls[Number(idxStr)] = base.assetUrl(record.id, entry.id, rel)
        }
        actions[parsed.actionType] ??= {}
        activeVersions.actionDirs[parsed.actionType] ??= {}
        activeVersions.actionDirs[parsed.actionType][parsed.direction] = entry.id
        actions[parsed.actionType][parsed.direction] = {
          actionType: parsed.actionType,
          direction: parsed.direction,
          versionId: entry.id,
          stripUrl: base.assetUrl(record.id, entry.id, stripRel),
          previewUrl: base.assetUrl(record.id, entry.id, previewRel),
          cols: entry.meta.cols ?? 4,
          rows: entry.meta.rows ?? 1,
          frameCount: entry.meta.frameCount ?? entry.meta.cols ?? 4,
          chromaSource: entry.meta.chromaSource || record.chromaHex,
          ...(entry.meta.actionEngine ? { actionEngine: entry.meta.actionEngine } : {}),
          ...(entry.meta.videoResolution ? { videoResolution: entry.meta.videoResolution } : {}),
          ...(entry.files.video ? { videoUrl: base.assetUrl(record.id, entry.id, entry.files.video) } : {}),
          ...(entry.meta.startNorm !== undefined ? { startNorm: entry.meta.startNorm } : {}),
          ...(entry.meta.periodNorm !== undefined ? { periodNorm: entry.meta.periodNorm } : {}),
          ...(entry.meta.framingProfile ? { framingProfile: entry.meta.framingProfile } : {}),
          ...(baked?.file ? { bakedUrl: base.assetUrl(record.id, entry.id, baked.file) } : {}),
          ...(baked?.processHash ? { bakedProcessHash: baked.processHash } : {}),
          ...(baked?.frameSize ? { bakedFrameSize: baked.frameSize } : {}),
          overrideUrls,
          createdAt: entry.createdAt,
        }
      } else if (parsed.kind === 'portrait') {
        const pId = entry.meta.portraitId || parsed.portraitId
        const pKind: CharacterPortraitKind =
          entry.meta.portraitKind === 'full_body' || entry.meta.portraitKind === 'expression'
            ? entry.meta.portraitKind
            : 'bust'
        const imgUrl = base.assetUrl(record.id, entry.id, entry.files.image || 'image.png')
        activeVersions.portraits ??= {}
        activeVersions.portraits[pId] = entry.id
        portraits.push({
          id: pId,
          versionId: entry.id,
          kind: pKind,
          label: entry.meta.portraitLabel || entry.label,
          prompt: entry.meta.portraitPrompt || '',
          imageUrl: imgUrl,
          previewUrl: imgUrl,
          chromaSource: entry.meta.chromaSource || 'transparent',
          createdAt: entry.createdAt,
        })
      } else if (parsed.kind === 'variant') {
        variants.push({
          id: entry.meta.variantId || parsed.variantId,
          versionId: entry.id,
          kind: entry.meta.variantKind === 'palette_swap' ? 'palette_swap' : 'expression',
          label: entry.meta.variantLabel || entry.label,
          prompt: entry.meta.variantPrompt || '',
          imageUrl: base.assetUrl(record.id, entry.id, entry.files.image || 'image.png'),
          chromaSource: entry.meta.chromaSource || record.chromaHex,
          createdAt: entry.createdAt,
        })
      }
    }

    const portraitOrder: Record<CharacterPortraitKind, number> = {
      full_body: 0,
      bust: 1,
      expression: 2,
    }
    portraits.sort(
      (a, b) =>
        portraitOrder[a.kind] - portraitOrder[b.kind] || b.createdAt.localeCompare(a.createdAt)
    )
    variants.sort((a, b) => b.createdAt.localeCompare(a.createdAt))

    const versions: CharacterVersionInfo[] = allEntries.map((entry) =>
      buildVersionInfo(record.id, entry, activeMap, entryById)
    )

    const actionsWithFrames = Object.entries(actions)
      .filter(([, dirMap]) => Object.keys(dirMap || {}).length > 0)
      .map(([act]) => act)

    const tempView: CharacterView = {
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
      portraits,
      anchors,
      actions,
      variants,
      activeVersions,
      versions,
      progress: { hasMaster: false, hasAnchors: false, hasActions: false },
    }
    tempView.progress = summarizeCharacterProgress(tempView)
    return tempView
  }

  const base = createAssetStoreBase<CharacterRecord, CharacterView>({
    kind: 'character',
    rootDir: charactersRootDir,
    gameId: options.gameId,
    idPrefix: 'char',
    maxIdLength: 64,
    entityLabel: '角色',
    dirErrorLabel: '角色目录路径',
    versionLimits: {
      portrait: 12,
      ...(options.versionLimits || {}),
    },
    defaultSyncSlug: 'pixel_hero',
    prepareRecordForWrite: (record) => ({ ...record, version: 3 }),
    readRecordFromDir,
    hydrateView,
  })

  const toSummary = (dir: string, record: CharacterRecord): CharacterSummary => {
    const vStore = base.versionStoreForDir(dir)
    const allEntries = vStore.list()
    const activeMap = vStore.getActiveMap()
    const entryById = new Map(allEntries.map((e) => [e.id, e]))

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
      ? base.assetUrl(record.id, masterEntry.id, masterEntry.files.image || 'image.png')
      : undefined
    let primaryPortraitEntry: VersionEntry<VersionMeta> | undefined
    for (const [slot, verId] of Object.entries(activeMap)) {
      if (!slot.startsWith('portrait:')) continue
      const entry = entryById.get(verId)
      if (!entry) continue
      if (
        !primaryPortraitEntry ||
        (entry.meta.portraitKind === 'full_body' &&
          primaryPortraitEntry.meta.portraitKind !== 'full_body')
      ) {
        primaryPortraitEntry = entry
      }
    }
    const portraitUrl = primaryPortraitEntry
      ? base.assetUrl(
          record.id,
          primaryPortraitEntry.id,
          primaryPortraitEntry.files.image || 'image.png'
        )
      : undefined
    const previewUrl = masterEntry
      ? base.assetUrl(
          record.id,
          masterEntry.id,
          masterEntry.meta.baked?.file || masterEntry.files.image || 'image.png'
        )
      : portraitUrl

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
      progress: summarizeCharacterProgress(record, { activeSlots: activeMap, hasOverrides }),
      actionCounts,
      versionCount: allEntries.length,
      previewUrl,
      masterUrl,
      portraitUrl,
      lastSyncedAt: record.lastSyncedAt,
      lastSyncedDir: record.lastSyncedDir,
    }
  }

  // --- CRUD ---

  const list = (): CharacterSummary[] => {
    const out: CharacterSummary[] = []
    for (const dir of base.listAssetDirs()) {
      const record = readRecordFromDir(dir)
      if (record) out.push(toSummary(dir, record))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const get = (id: string): CharacterRecord | null => {
    base.ensureRoot()
    return readRecordFromDir(base.getAssetDir(id).dir)
  }

  const getView = (id: string): CharacterView | null => {
    base.ensureRoot()
    const { dir } = base.getAssetDir(id)
    const record = readRecordFromDir(dir)
    return record ? hydrateView(dir, record) : null
  }

  const create = (input: CreateCharacterInput): CharacterView => {
    const { safeId, dir } = base.allocateUniqueDir(input.id || input.name || 'char')
    fs.mkdirSync(dir, { recursive: true })

    const capsCtx = resolveCaps({
      capabilities: input.capabilities,
      defaultSpriteSize: input.defaultSpriteSize,
    })
    const initialProcessConfig = clampProcessConfig(
      input.processConfig ||
        createDefaultCharacterProcessConfig(capsCtx?.capabilities, capsCtx?.defaultSpriteSize),
      { capabilities: input.capabilities, defaultSpriteSize: input.defaultSpriteSize }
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

    const saved = base.writeRecordToDir(dir, record)
    if (input.initialMasterPngBuffer) {
      base.versionStoreForDir(dir).add({
        slot: masterSlot(),
        label: input.initialMasterLabel?.trim() || '初始定妆图',
        files: { image: { filename: 'image.png', data: input.initialMasterPngBuffer } },
        meta: input.initialMasterInteractionId
          ? { interactionId: input.initialMasterInteractionId }
          : {},
        fallbackChroma: saved.chromaHex,
      })
    }
    return hydrateView(dir, saved)
  }

  const rename = (id: string, name: string): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    const trimmed = name.trim()
    if (!trimmed) throw new Error('角色名称不能为空。')
    record.name = trimmed
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const duplicate = (sourceId: string, newName?: string): CharacterView => {
    const { dir: srcDir, record: srcRecord } = base.requireRecord(sourceId)
    const targetName = newName?.trim() || `${srcRecord.name} 副本`
    const { safeId, dir: dstDir } = base.allocateUniqueDir(`${srcRecord.id}_copy`)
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
    return hydrateView(dstDir, base.writeRecordToDir(dstDir, cloned))
  }

  const deleteCharacter = (id: string): boolean => {
    const safeId = assertSafeCharId(id)
    base.ensureRoot()
    const { dir } = base.getAssetDir(safeId)
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    return true
  }

  // --- Shared Field-Patch Helpers (Draft vs Job Isolation) ---

  const applyConfigPatchToRecord = (
    record: CharacterRecord,
    patch: UpdateCharacterConfigPatch,
    updateOptions?: UpdateCharacterConfigOptions
  ): void => {
    if (patch.name !== undefined) record.name = patch.name.trim() || record.name
    if (patch.tags !== undefined) record.tags = patch.tags.map(String)
    if (patch.config !== undefined) record.config = { ...record.config, ...patch.config }
    if (patch.processConfig !== undefined) {
      record.processConfig = clampProcessConfig(
        { ...record.processConfig, ...patch.processConfig },
        updateOptions
      )
    }
    if (patch.chromaHex !== undefined) record.chromaHex = patch.chromaHex
    if (patch.pinnedActions !== undefined) {
      record.pinnedActions = normalizePinnedActions(patch.pinnedActions)
    }
    if (patch.actionFps !== undefined) record.actionFps = { ...record.actionFps, ...patch.actionFps }
  }

  const applyBatchCalibrationsToRecord = (
    record: CharacterRecord,
    vStore: VersionStore<VersionMeta>,
    cal: Partial<CharacterCalibrationMap>
  ): void => {
    if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()
    if ('master' in cal) {
      record.calibrations.master = cal.master
      const activeMaster = vStore.active(masterSlot())
      if (activeMaster) vStore.updateMeta(activeMaster.id, { calibration: cal.master })
    }
    if (cal.anchors) {
      record.calibrations.anchors = { ...record.calibrations.anchors, ...cal.anchors }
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
        record.calibrations.actions[act] = {
          ...(record.calibrations.actions[act] || {}),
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

  const updateConfig = (
    id: string,
    patch: UpdateCharacterConfigPatch,
    updateOptions?: UpdateCharacterConfigOptions
  ): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    applyConfigPatchToRecord(record, patch, updateOptions)
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const updateBible = (
    id: string,
    bible: CharacterBible | null,
    bibleOptions?: { chromaHex?: ChromaKeyColor }
  ): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    record.bible = bible
    if (bibleOptions?.chromaHex) record.chromaHex = bibleOptions.chromaHex
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const updateChoreography = (
    id: string,
    actionType: ActionType,
    patch: UpdateChoreographyPatch
  ): CharacterView => {
    const act = sanitizeActionName(actionType)
    const { dir, record } = base.requireRecord(id)
    const prev: CharacterActionChoreography = record.choreography[act] || {
      vfxMode: 'unified_baked_vfx',
    }
    const { heroPeakPngBuffer, ...restPatch } = patch
    const next: CharacterActionChoreography = { ...prev, ...restPatch }

    if (heroPeakPngBuffer) {
      const vStore = base.versionStoreForDir(dir)
      const targetVerId =
        next.heroPeakVersionId ||
        (next.heroDirection ? vStore.active(actionDirSlot(act, next.heroDirection))?.id : undefined)
      if (!targetVerId) {
        throw new Error('保存英雄峰值帧前请指定所属的英雄方向版本 ID。')
      }
      vStore.putFile(targetVerId, 'hero_peak.png', heroPeakPngBuffer, { fileKey: 'heroPeak' })
      next.heroPeakVersionId = targetVerId
      next.heroPeakFile = 'hero_peak.png'
      next.heroPeakUpdatedAt = new Date().toISOString()
    }

    record.choreography = { ...record.choreography, [act]: next }
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const updateRuler = (id: string, patch: UpdateRulerPatch): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    const vStore = base.versionStoreForDir(dir)
    if (!record.calibrations) record.calibrations = createEmptyCalibrationMap()

    if (patch.scope === 'master') {
      if (patch.calibration) record.calibrations.master = patch.calibration
      else delete record.calibrations.master
      const activeMaster = vStore.active(masterSlot())
      if (activeMaster) vStore.updateMeta(activeMaster.id, { calibration: patch.calibration ?? undefined })
    } else if (patch.scope === 'anchor') {
      const dirCode = assertValidDirection(patch.direction)
      record.calibrations.anchors ??= {}
      if (patch.calibration) record.calibrations.anchors[dirCode] = patch.calibration
      else delete record.calibrations.anchors[dirCode]
      const activeAnchor = vStore.active(anchorSlot(dirCode))
      if (activeAnchor) vStore.updateMeta(activeAnchor.id, { calibration: patch.calibration ?? undefined })
    } else if (patch.scope === 'action') {
      const act = sanitizeActionName(patch.actionType)
      const dirCode = assertValidDirection(patch.direction)
      record.calibrations.actions ??= {}
      record.calibrations.actions[act] ??= {}
      if (patch.calibration) record.calibrations.actions[act][dirCode] = patch.calibration
      else delete record.calibrations.actions[act][dirCode]
      const activeAction = vStore.active(actionDirSlot(act, dirCode))
      if (activeAction) vStore.updateMeta(activeAction.id, { calibration: patch.calibration ?? undefined })
    } else if (patch.scope === 'batch') {
      applyBatchCalibrationsToRecord(record, vStore, patch.calibrations)
    }

    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const updateOffsets = (id: string, params: UpdateOffsetsParams): CharacterView => {
    const act = sanitizeActionName(params.actionType)
    const dirCode = assertValidDirection(params.direction)
    const { dir, record } = base.requireRecord(id)
    record.actionOffsets ??= {}
    record.actionOffsets[act] ??= {}
    if (params.offsets && params.offsets.length > 0) {
      record.actionOffsets[act][dirCode] = params.offsets
    } else {
      delete record.actionOffsets[act][dirCode]
    }
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const applyDraftPatch = (
    id: string,
    patch: UpdateCharacterDraftPatch,
    updateOptions?: UpdateCharacterConfigOptions
  ): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    applyConfigPatchToRecord(record, patch, updateOptions)
    if (patch.bible !== undefined) record.bible = patch.bible
    if (patch.calibrations !== undefined) {
      applyBatchCalibrationsToRecord(record, base.versionStoreForDir(dir), patch.calibrations)
    }
    if (patch.actionOffsets !== undefined) {
      record.actionOffsets ??= {}
      for (const [rawAction, dirMap] of Object.entries(patch.actionOffsets)) {
        const act = sanitizeActionName(rawAction)
        record.actionOffsets[act] ??= {}
        for (const [rawDir, offsets] of Object.entries(dirMap)) {
          const dirCode = assertValidDirection(rawDir)
          if (offsets && offsets.length > 0) record.actionOffsets[act][dirCode] = offsets
          else delete record.actionOffsets[act][dirCode]
        }
      }
    }
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const updateFrameOverride = (id: string, params: UpdateFrameOverrideParams): CharacterView => {
    const act = sanitizeActionName(params.actionType)
    const dirCode = assertValidDirection(params.direction)
    const frameIdx = Math.max(0, Math.min(64, Math.floor(params.frameIdx)))
    const { dir, record } = base.requireRecord(id)
    const vStore = base.versionStoreForDir(dir)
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
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const commitBake = (
    id: string,
    params: CommitBakeParams
  ): { view: CharacterView; versionId: string; bakedUrl: string } => {
    const { dir, record } = base.requireRecord(id)
    const vStore = base.versionStoreForDir(dir)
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
    const saved = base.writeRecordToDir(dir, record)
    return {
      view: hydrateView(dir, saved),
      versionId: updated.id,
      bakedUrl: base.assetUrl(record.id, updated.id, bakedRel),
    }
  }

  const updateMasterEntryAudit = (
    id: string,
    report: MasterEntryAuditReport | null
  ): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    record.masterEntryAudit = report
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const updateQaReport = (id: string, report: QAFrameReport | null): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    record.lastQaReport = report
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  // --- Versioned Asset Writers (Called by Jobs & Mutations) ---

  const saveMasterVersion = (
    id: string,
    params: SaveMasterVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    if (params.bible !== undefined) record.bible = params.bible
    if (params.interactionId !== undefined) record.masterInteractionId = params.interactionId

    const version = base.versionStoreForDir(dir).add({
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
    if (record.calibrations) delete record.calibrations.master
    record.masterEntryAudit = null
    return { view: hydrateView(dir, base.writeRecordToDir(dir, record)), version }
  }

  const saveAnchorVersion = (
    id: string,
    params: SaveAnchorVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const dirCode = assertValidDirection(params.direction)
    const { dir, record } = base.requireRecord(id)
    const version = base.versionStoreForDir(dir).add({
      slot: anchorSlot(dirCode),
      label: params.label?.trim() || `${dirCode} 方向锚点`,
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: params.chromaSource ? { chromaSource: params.chromaSource } : {},
      jobId: params.jobId,
      fallbackChroma: params.fallbackChroma ?? record.chromaHex,
    })
    if (record.calibrations?.anchors) delete record.calibrations.anchors[dirCode]
    return { view: hydrateView(dir, base.writeRecordToDir(dir, record)), version }
  }

  const createAnchorsBatch = (
    id: string,
    params: CreateAnchorsBatchParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const members: Record<string, string> = {}
    for (const d of DIRECTIONS_8) {
      if (params.members[d]) members[anchorSlot(d)] = params.members[d]!
    }
    const count = Object.keys(members).length
    if (count === 0) throw new Error('创建锚点批次时至少需要包含一个方向的锚点版本。')
    const version = base.versionStoreForDir(dir).addBatch({
      slot: anchorsBatchSlot(),
      label: params.label?.trim() || `锚点批次 (${count}向)`,
      members,
      jobId: params.jobId,
    })
    return { view: hydrateView(dir, base.writeRecordToDir(dir, record)), version }
  }

  const saveActionDirVersion = (
    id: string,
    params: SaveActionDirVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const act = sanitizeActionName(params.actionType)
    const dirCode = assertValidDirection(params.direction)
    const { dir, record } = base.requireRecord(id)
    const previewBuf =
      params.cols > 1 ? extractFirstFramePngBuffer(params.stripBuffer, params.cols) : params.stripBuffer

    const files: Record<string, { filename: string; data: Buffer }> = {
      strip: { filename: 'strip.png', data: params.stripBuffer },
      preview: { filename: 'preview.png', data: previewBuf },
      ...(params.videoBuffer ? { video: { filename: 'video.mp4', data: params.videoBuffer } } : {}),
    }
    const engineLabel =
      params.actionEngine === 'nb3_mocap_strip'
        ? 'NB3 动捕'
        : params.actionEngine === 'keyframe_image'
          ? 'AI 静图'
          : 'AI 视频'

    const version = base.versionStoreForDir(dir).add({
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
        ...(params.actionEngine ? { actionEngine: params.actionEngine } : {}),
        ...(params.videoResolution ? { videoResolution: params.videoResolution } : {}),
        ...(params.framingProfile ? { framingProfile: params.framingProfile } : {}),
      },
      jobId: params.jobId,
      fallbackChroma: params.fallbackChroma ?? record.chromaHex,
    })

    if (record.calibrations?.actions?.[act]) delete record.calibrations.actions[act][dirCode]
    record.pinnedActions = normalizePinnedActions(record.pinnedActions, [act])
    return { view: hydrateView(dir, base.writeRecordToDir(dir, record)), version }
  }

  const createActionBatch = (
    id: string,
    params: CreateActionBatchParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta> } => {
    const act = sanitizeActionName(params.actionType)
    const { dir, record } = base.requireRecord(id)
    const members: Record<string, string> = {}
    for (const d of DIRECTIONS_8) {
      if (params.members[d]) members[actionDirSlot(act, d)] = params.members[d]!
    }
    const count = Object.keys(members).length
    if (count === 0) throw new Error(`创建动作「${act}」批次时至少需要包含一个方向版本。`)
    const version = base.versionStoreForDir(dir).addBatch({
      slot: actionBatchSlot(act),
      label: params.label?.trim() || `${act} 批次 (${count}向)`,
      members,
      jobId: params.jobId,
    })
    return { view: hydrateView(dir, base.writeRecordToDir(dir, record)), version }
  }

  const saveVariantVersion = (
    id: string,
    params: SaveVariantVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta>; variant: CharacterVariantView } => {
    const { dir, record } = base.requireRecord(id)
    const varKind: CharacterVariantKind =
      params.kind === 'palette_swap' ? 'palette_swap' : 'expression'
    const variantId = sanitizeId(
      params.variantId ||
        `${varKind === 'palette_swap' ? 'skin' : 'expr'}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      'var',
      48
    )
    const label = params.label.trim() || (varKind === 'palette_swap' ? '阵营换色' : '表情差分')
    const version = base.versionStoreForDir(dir).add({
      slot: variantSlot(variantId),
      label,
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: { variantId, variantKind: varKind, variantLabel: label, variantPrompt: params.prompt.trim() },
      jobId: params.jobId,
      fallbackChroma: record.chromaHex,
    })
    const view = hydrateView(dir, base.writeRecordToDir(dir, record))
    const variant = view.variants.find((v) => v.id === variantId) || {
      id: variantId,
      versionId: version.id,
      kind: varKind,
      label,
      prompt: params.prompt.trim(),
      imageUrl: base.assetUrl(record.id, version.id, 'image.png'),
      chromaSource: version.meta.chromaSource || record.chromaHex,
      createdAt: version.createdAt,
    }
    return { view, version, variant }
  }

  const deleteVariant = (id: string, variantId: string): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    base.versionStoreForDir(dir).removeSlot(variantSlot(sanitizeId(variantId, 'var', 48)))
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const savePortraitVersion = (
    id: string,
    params: SavePortraitVersionParams
  ): { view: CharacterView; version: VersionEntry<VersionMeta>; portrait: CharacterPortraitView } => {
    const { dir, record } = base.requireRecord(id)
    const kind: CharacterPortraitKind =
      params.kind === 'full_body' || params.kind === 'expression' ? params.kind : 'bust'
    const defaultId =
      kind === 'full_body'
        ? 'full_body'
        : kind === 'bust'
          ? 'bust'
          : `expr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
    const portraitId = sanitizeId(params.portraitId || defaultId, 'portrait', 48)
    const label =
      params.label.trim() ||
      (kind === 'full_body' ? '全身立绘' : kind === 'bust' ? '半身立绘' : '表情立绘')
    const version = base.versionStoreForDir(dir).add({
      slot: portraitSlot(portraitId),
      label,
      files: { image: { filename: 'image.png', data: params.pngBuffer } },
      meta: {
        chromaSource: 'transparent',
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        portraitId,
        portraitKind: kind,
        portraitLabel: label,
        portraitPrompt: params.prompt.trim(),
      },
      jobId: params.jobId,
      fallbackChroma: 'transparent',
    })
    const view = hydrateView(dir, base.writeRecordToDir(dir, record))
    const portrait = view.portraits.find((p) => p.id === portraitId) || {
      id: portraitId,
      versionId: version.id,
      kind,
      label,
      prompt: params.prompt.trim(),
      imageUrl: base.assetUrl(record.id, version.id, 'image.png'),
      previewUrl: base.assetUrl(record.id, version.id, 'image.png'),
      chromaSource: version.meta.chromaSource || 'transparent',
      createdAt: version.createdAt,
    }
    return { view, version, portrait }
  }

  const deletePortrait = (id: string, portraitId: string): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    base.versionStoreForDir(dir).removeSlot(portraitSlot(sanitizeId(portraitId, 'portrait', 48)))
    return hydrateView(dir, base.writeRecordToDir(dir, record))
  }

  const readPrimaryPortraitDataUrl = (
    id: string,
    preferPortraitId?: string | null
  ): { portraitId: string; kind: CharacterPortraitKind; versionId: string; dataUrl: string } | null => {
    const view = getView(id)
    if (!view || view.portraits.length === 0) return null
    const chosen =
      (preferPortraitId ? view.portraits.find((p) => p.id === preferPortraitId) : undefined) ||
      view.portraits.find((p) => p.kind === 'full_body') ||
      view.portraits.find((p) => p.kind === 'bust') ||
      view.portraits[0]
    if (!chosen) return null
    const buf = readActiveFileBuffer(id, portraitSlot(chosen.id))
    if (!buf) return null
    return {
      portraitId: chosen.id,
      kind: chosen.kind,
      versionId: buf.versionId,
      dataUrl: `data:${buf.mimeType};base64,${buf.buffer.toString('base64')}`,
    }
  }

  const forkVariant = (id: string, variantId: string, newName?: string): CharacterView => {
    const { dir, record } = base.requireRecord(id)
    const vStore = base.versionStoreForDir(dir)
    const safeVariantId = sanitizeId(variantId, 'var', 48)
    const varEntry = vStore.active(variantSlot(safeVariantId))
    if (!varEntry) throw new Error(`未找到角色变体：${variantId}`)
    const resolved = vStore.resolveFile(varEntry.id, varEntry.files.image || 'image.png')
    if (!resolved) throw new Error('角色变体图片文件缺失，无法派生新角色。')
    const varLabel = varEntry.meta.variantLabel || varEntry.label
    const varPrompt = varEntry.meta.variantPrompt || ''
    const derivedName = newName?.trim() || `${record.name} · ${varLabel}`

    return create({
      id: sanitizeId(`${record.id}_${safeVariantId}`, 'char', 64),
      name: derivedName,
      tags: Array.from(new Set([...(record.tags || []), varLabel])),
      config: { ...record.config, prompt: `${record.config.prompt} (${varLabel}: ${varPrompt})`.trim() },
      bible: record.bible ? { ...record.bible, name: derivedName } : null,
      chromaHex: record.chromaHex,
      processConfig: record.processConfig,
      pinnedActions: record.pinnedActions,
      actionFps: record.actionFps,
      initialMasterPngBuffer: fs.readFileSync(resolved.absPath),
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
    const { dir, record } = base.requireRecord(id)
    const vStore = base.versionStoreForDir(dir)
    const activated = vStore.activate(versionId)
    const parsed = parseCharacterSlot(activated.slot)

    if (parsed?.kind === 'master') {
      if (activated.meta.interactionId !== undefined) record.masterInteractionId = activated.meta.interactionId
      record.calibrations ??= createEmptyCalibrationMap()
      if (activated.meta.calibration) record.calibrations.master = activated.meta.calibration
      else delete record.calibrations.master
    } else if (parsed?.kind === 'anchor') {
      record.calibrations ??= createEmptyCalibrationMap()
      if (activated.meta.calibration) record.calibrations.anchors[parsed.direction] = activated.meta.calibration
      else delete record.calibrations.anchors[parsed.direction]
    } else if (parsed?.kind === 'action_dir') {
      record.calibrations ??= createEmptyCalibrationMap()
      record.calibrations.actions[parsed.actionType] ??= {}
      if (activated.meta.calibration) {
        record.calibrations.actions[parsed.actionType][parsed.direction] = activated.meta.calibration
      } else {
        delete record.calibrations.actions[parsed.actionType][parsed.direction]
      }
    } else if (parsed?.kind === 'anchors' && activated.members) {
      record.calibrations ??= createEmptyCalibrationMap()
      for (const [mSlot, mId] of Object.entries(activated.members)) {
        const mParsed = parseCharacterSlot(mSlot)
        if (mParsed?.kind !== 'anchor') continue
        const mEntry = vStore.get(mId)
        if (mEntry?.meta.calibration) record.calibrations.anchors[mParsed.direction] = mEntry.meta.calibration
        else delete record.calibrations.anchors[mParsed.direction]
      }
    } else if (parsed?.kind === 'action_batch' && activated.members) {
      record.calibrations ??= createEmptyCalibrationMap()
      record.calibrations.actions[parsed.actionType] ??= {}
      for (const [mSlot, mId] of Object.entries(activated.members)) {
        const mParsed = parseCharacterSlot(mSlot)
        if (mParsed?.kind !== 'action_dir') continue
        const mEntry = vStore.get(mId)
        if (mEntry?.meta.calibration) {
          record.calibrations.actions[mParsed.actionType][mParsed.direction] = mEntry.meta.calibration
        } else {
          delete record.calibrations.actions[mParsed.actionType][mParsed.direction]
        }
      }
    }
    return hydrateView(dir, base.writeRecordToDir(dir, record))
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
    const { dir } = base.getAssetDir(id)
    if (!fs.existsSync(base.manifestPathFor(dir))) return null
    const vStore = base.versionStoreForDir(dir)
    const entry = vStore.active(slot)
    const relPath = entry ? pickPrimaryVersionFile(entry, fileKey) : null
    const resolved = entry && relPath ? vStore.resolveFile(entry.id, relPath) : null
    return entry && resolved
      ? { versionId: entry.id, absPath: resolved.absPath, mimeType: resolved.mimeType, entry }
      : null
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
    return resolved
      ? {
          versionId: resolved.versionId,
          buffer: fs.readFileSync(resolved.absPath),
          mimeType: resolved.mimeType,
          entry: resolved.entry,
        }
      : null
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
    savePortraitVersion,
    deletePortrait,
    readPrimaryPortraitDataUrl,
    activateVersion,
    starVersion: base.starVersion,
    deleteVersion: base.deleteVersion,
    getVersionStore: base.getVersionStore,
    resolveAssetFile: base.resolveAssetFile,
    resolveActiveFile,
    readActiveFileBuffer,
    syncExport: (id: string | null | undefined, params: CharacterSyncExportParams) =>
      base.syncExport(id, params),
  }
}

export type CharacterStore = ReturnType<typeof createCharacterStore>
