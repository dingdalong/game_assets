/**
 * Folder-based local Scene Workshop asset store (`games/<gameId>/scenes/<sceneId>/`)
 * backed by the unified `versionStore` + `fsUtils` + `syncExport`.
 *
 * Disk layout inside `<scenesRoot>/<sceneId>/`:
 * - `asset.json`                    (persisted `SceneRecord`: prompts, plan, layer order/visibility, objects, lineage)
 * - `versions.json`                 (active pointers & version metadata managed by `versionStore`)
 * - `v/<versionId>/...`             (immutable raw PNG payloads, batch diagnostics, relight maps)
 *
 * Slot naming (strictly aligned with `plan1.md`, `versionStore.ts`, and `VersionPanel.tsx`):
 * - `master`                        Full-scene concept painting (`image.png`)
 * - `tile`                          Seamless ground tile (`image.png`)
 * - `autotile:<mode>`               Auto-tile kit per mode (`island_3x3` / `platform_3tile`, `auto_tile.png`)
 * - `layer:<layerId>`               Individual decomposed RGBA/opaque scene layer (`image.png`)
 * - `layers`                        Atomic batch referencing all `layer:<id>` versions + diagnostic sheets
 * - `relight:<layerId>`             Per-layer relight output (`image.png`) and/or PBR maps (`normals.png`, `depth_metal.png`);
 *                                   full-scene PBR maps use `relight:master`
 * - `object:<objectId>`             Standalone transparent extracted scene object (`image.png`)
 * - `_recomposite`                  Internal immutable slot for post-resplit / `$0` recomputeAudit sheets
 */

import fs from 'node:fs'
import path from 'node:path'
import type { SceneProgress } from '../../shared/pipelines.js'
import type {
  AssetChromaSource,
  AssetLineageEntry,
  PerspectiveMode,
  RelightMapsInfo,
  RelightMoodId,
  SceneAspectRatio,
  SceneAutoTileAsset,
  SceneAutoTileMode,
  SceneDecompositionPlan,
  SceneLayerAsset,
  SceneLayerRole,
  SceneProject,
  SceneProjectSummary,
  ScenePropCutout,
  SceneReadabilityAudit,
  SeamlessTileSeamMetrics,
  SyncExportFilePayload,
  VersionEntry,
  VersionMeta,
} from '../../shared/types.js'
import {
  buildCommonVersionInfo,
  createAssetStoreBase,
  pickPrimaryVersionFile,
} from './assetStoreBase.js'
import { deduplicateLineage, resolvePngBuffer, sanitizeId } from './fsUtils.js'
import type { VersionFileInput, VersionStore } from './versionStore.js'

const DEFAULT_SCENES_DIR = path.join(process.cwd(), 'scenes')

// ============================================================================
// Slot Naming (Single Source of Truth)
// ============================================================================

export const SCENE_MASTER_SLOT = 'master' as const
export const SCENE_TILE_SLOT = 'tile' as const
export const SCENE_LAYERS_BATCH_SLOT = 'layers' as const
export const SCENE_RELIGHT_MASTER_LAYER_ID = 'master' as const
const SCENE_RECOMPOSITE_INTERNAL_SLOT = '_recomposite' as const

export type SceneAutoTileSlot = `autotile:${SceneAutoTileMode}`
export type SceneLayerSlot = `layer:${string}`
export type SceneRelightSlot = `relight:${string}`
export type SceneObjectSlot = `object:${string}`

export type SceneSingleSlot =
  | typeof SCENE_MASTER_SLOT
  | typeof SCENE_TILE_SLOT
  | SceneAutoTileSlot
  | SceneLayerSlot
  | SceneRelightSlot
  | SceneObjectSlot

export type SceneBatchSlot = typeof SCENE_LAYERS_BATCH_SLOT
export type SceneSlot = SceneSingleSlot | SceneBatchSlot

export function sanitizeSceneId(raw: string): string {
  return sanitizeId(raw, 'scene', 48)
}

export function sanitizeSceneLayerId(raw: string): string {
  return sanitizeId(raw, 'layer', 48)
}

export function sanitizeSceneObjectId(raw: string): string {
  return sanitizeId(raw, 'obj', 48)
}

export function sceneAutoTileSlot(mode: SceneAutoTileMode): SceneAutoTileSlot {
  const safeMode: SceneAutoTileMode = mode === 'platform_3tile' ? 'platform_3tile' : 'island_3x3'
  return `autotile:${safeMode}`
}

export function sceneLayerSlot(layerId: string): SceneLayerSlot {
  return `layer:${sanitizeSceneLayerId(layerId)}`
}

export function sceneRelightSlot(layerId: string): SceneRelightSlot {
  const safeLayer =
    layerId === SCENE_RELIGHT_MASTER_LAYER_ID
      ? SCENE_RELIGHT_MASTER_LAYER_ID
      : sanitizeSceneLayerId(layerId)
  return `relight:${safeLayer}`
}

export function sceneObjectSlot(objectId: string): SceneObjectSlot {
  return `object:${sanitizeSceneObjectId(objectId)}`
}

export type ParsedSceneSlot =
  | { kind: 'master' }
  | { kind: 'tile' }
  | { kind: 'autotile'; mode: SceneAutoTileMode }
  | { kind: 'layers' }
  | { kind: 'layer'; layerId: string }
  | { kind: 'relight'; layerId: string }
  | { kind: 'object'; objectId: string }

export function parseSceneSlot(slot: string): ParsedSceneSlot | null {
  if (slot === SCENE_MASTER_SLOT) return { kind: 'master' }
  if (slot === SCENE_TILE_SLOT) return { kind: 'tile' }
  if (slot === SCENE_LAYERS_BATCH_SLOT) return { kind: 'layers' }
  if (slot.startsWith('autotile:')) {
    const raw = slot.slice('autotile:'.length)
    if (raw === 'island_3x3' || raw === 'platform_3tile') {
      return { kind: 'autotile', mode: raw }
    }
    return null
  }
  if (slot.startsWith('layer:')) {
    const layerId = slot.slice('layer:'.length).trim()
    return layerId ? { kind: 'layer', layerId } : null
  }
  if (slot.startsWith('relight:')) {
    const layerId = slot.slice('relight:'.length).trim()
    return layerId ? { kind: 'relight', layerId } : null
  }
  if (slot.startsWith('object:')) {
    const objectId = slot.slice('object:'.length).trim()
    return objectId ? { kind: 'object', objectId } : null
  }
  return null
}

// ============================================================================
// Domain Types & Views
// ============================================================================

/** Structurally compatible with `RelightAuditReport` in `AuditBanner.tsx` */
export interface SceneRelightAuditReport {
  passed: boolean
  normalQualityScore?: number
  depthConsistencyScore?: number
  metalnessAccuracyScore?: number
  overallScore?: number
  summary: string
  issues?: {
    severity: 'error' | 'warn' | 'info'
    channel?: 'normal' | 'depth' | 'metalness' | 'skin' | 'lighting' | string
    message: string
  }[]
  suggestions?: string[]
  auditedAt?: string
}

export interface SceneRelightSettings {
  moodId: RelightMoodId
  lanternOn?: boolean
  ambientIntensity?: number
  lightIntensity?: number
  parallaxStrength?: number
  walkableMinY?: number
  walkableMaxY?: number
}

export interface SceneRelightView {
  layerId: string
  versionId: string
  slot: SceneRelightSlot
  moodId?: string
  imageUrl?: string
  normalUrl?: string
  depthMetalUrl?: string
  chromaSource?: AssetChromaSource
  label: string
  createdAt: string
  jobId?: string
}

export interface SceneRelightMapsView extends RelightMapsInfo {
  versionId?: string
  chromaSource?: AssetChromaSource
}

export interface SceneAutoTileView extends SceneAutoTileAsset {
  versionId: string | null
  chromaSource?: AssetChromaSource
}

export interface SceneLayerView extends SceneLayerAsset {
  versionId: string | null
  chromaSource?: AssetChromaSource
  versionCount: number
  relight?: SceneRelightView | null
}

export interface SceneExtractedObjectView extends ScenePropCutout {
  versionId: string | null
  chromaSource?: AssetChromaSource
  placementMode?: 'centered' | 'placed'
  promotedPropId?: string | null
  promotedPropName?: string
  updatedAt: string
}

export interface SceneActiveVersionMap {
  master?: string
  tile?: string
  layersBatch?: string
  autoTiles: Partial<Record<SceneAutoTileMode, string>>
  layers: Record<string, string>
  relight: Record<string, string>
  objects: Record<string, string>
}

/** Structurally compatible with `VersionPanelEntry` in `src/components/VersionPanel.tsx` */
export interface SceneVersionInfo {
  id: string
  slot: string
  number: number
  label: string
  createdAt: string
  starred: boolean
  isActive: boolean
  isBatch?: boolean
  jobId?: string
  chromaSource?: AssetChromaSource
  imageUrl?: string
  previewUrl?: string
  normalUrl?: string
  depthMetalUrl?: string
  recompositedUrl?: string
  diffHeatmapUrl?: string
  partSegUrl?: string
  members?: Record<string, string>
  badges?: string[]
  layerId?: string
  moodId?: string
  autoTileMode?: SceneAutoTileMode
  objectId?: string
  layerCount?: number
  meta?: VersionMeta
}

export interface SceneView extends Omit<SceneProject, 'layers' | 'props' | 'autoTile' | 'relightMaps'> {
  masterChromaSource?: AssetChromaSource
  tileChromaSource?: AssetChromaSource
  activeMasterVersionId: string | null
  activeTileVersionId: string | null
  activeLayersBatchVersionId: string | null
  autoTile: SceneAutoTileView | null
  autoTiles: Partial<Record<SceneAutoTileMode, SceneAutoTileView>>
  relightMaps: SceneRelightMapsView | null
  layers: SceneLayerView[]
  /** Canonical Phase 3 extracted scene objects list */
  extractedObjects: SceneExtractedObjectView[]
  /** Alias of `extractedObjects` satisfying `SceneProject` / legacy callers */
  props: SceneExtractedObjectView[]
  /** Currently active `relight:<layerId>` entry per layer (including `'master'` when present) */
  relightLayers: Record<string, SceneRelightView>
  /** All saved relight outputs grouped by `moodId -> layerId -> latest entry` for multi-mood coexistence */
  relightByMood: Record<string, Record<string, SceneRelightView>>
  relightMood?: RelightMoodId
  relightSettings?: SceneRelightSettings
  relightAudit: SceneRelightAuditReport | null
  hasPlaytested: boolean
  lastSyncedAt?: string
  lastSyncedDir?: string
  lineage: AssetLineageEntry[]
  progress: SceneProgress
  activeVersions: SceneActiveVersionMap
  versions: SceneVersionInfo[]
}

export interface SceneSummary extends SceneProjectSummary {
  perspective: PerspectiveMode
  extractedObjectCount: number
  relightCount: number
  versionCount: number
  previewUrl?: string
  progress: SceneProgress
  lineage: AssetLineageEntry[]
  lastSyncedAt?: string
  createdAt: string
}

// ============================================================================
// Input / Mutation Parameter Types
// ============================================================================

export interface CreateSceneInput {
  id?: string
  name: string
  stylePackId?: string | null
  perspective?: PerspectiveMode
  aspectRatio?: SceneAspectRatio
  sceneHeightHeroes?: number
  tileSpanUnits?: number
  masterPrompt?: string
  tilePrompt?: string
  relightMood?: RelightMoodId
  relightSettings?: SceneRelightSettings
  lineage?: AssetLineageEntry[]
}

export interface SceneLayerUpdateInput {
  id: string
  index?: number
  label?: string
  role?: SceneLayerRole
  isOpaque?: boolean
  transparentRatio?: number
  parallaxSpeed?: number
  visible?: boolean
  inFrontOfCharacter?: boolean
  keepObjects?: string[]
  removeObjects?: string[]
  inpaintHint?: string
  semanticColorHex?: string
}

export interface UpdateScenePatch {
  name?: string
  stylePackId?: string | null
  perspective?: PerspectiveMode
  aspectRatio?: SceneAspectRatio
  sceneHeightHeroes?: number
  tileSpanUnits?: number
  masterPrompt?: string
  tilePrompt?: string
  activeAutoTileMode?: SceneAutoTileMode | null
  decompositionPlan?: SceneDecompositionPlan | null
  lastAudit?: SceneReadabilityAudit | null
  relightAudit?: SceneRelightAuditReport | null
  tileSeamMetrics?: SeamlessTileSeamMetrics | null
  relightMood?: RelightMoodId
  relightSettings?: Partial<SceneRelightSettings> | null
  hasPlaytested?: boolean
  layers?: SceneLayerUpdateInput[]
  lineage?: AssetLineageEntry[]
}

export interface SaveSceneMasterVersionParams {
  pngBuffer?: Buffer
  imageDataUrl?: string
  masterPrompt?: string
  aspectRatio?: SceneAspectRatio
  label?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
  activate?: boolean
  extraMeta?: Record<string, unknown>
}

export interface SaveSceneTileVersionParams {
  pngBuffer?: Buffer
  imageDataUrl?: string
  tilePrompt?: string
  tileSeamMetrics?: SeamlessTileSeamMetrics | null
  label?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
  activate?: boolean
  extraMeta?: Record<string, unknown>
}

export interface SaveSceneAutoTileVersionParams {
  mode: SceneAutoTileMode
  prompt: string
  cols?: number
  rows?: number
  pngBuffer?: Buffer
  imageDataUrl?: string
  label?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
  activate?: boolean
  extraMeta?: Record<string, unknown>
}

export interface SceneLayerMetaInput {
  id?: string
  index?: number
  label: string
  role: SceneLayerRole
  isOpaque: boolean
  transparentRatio: number
  parallaxSpeed: number
  visible?: boolean
  inFrontOfCharacter: boolean
  keepObjects?: string[]
  removeObjects?: string[]
  inpaintHint?: string
  semanticColorHex?: string
}

export interface SaveSceneLayerVersionParams extends SceneLayerMetaInput {
  pngBuffer?: Buffer
  imageDataUrl?: string
  labelVersion?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
  activate?: boolean
  recompositedPngBuffer?: Buffer | null
  diffHeatmapPngBuffer?: Buffer | null
  audit?: SceneReadabilityAudit | null
}

export interface ArchiveCurrentLayersOptions {
  label?: string
  jobId?: string
  /** Create a new batch even if an identical batch already exists (default: false) */
  force?: boolean
}

export interface CreateLayersBatchParams {
  /** Maps either `layer:<id>` or raw `<layerId>` to an existing `layer:<id>` versionId */
  members: Record<string, string>
  layers?: SceneLayerMetaInput[]
  label?: string
  jobId?: string
  decompositionPlan?: SceneDecompositionPlan | null
  recompositedPngBuffer?: Buffer | null
  diffHeatmapPngBuffer?: Buffer | null
  partSegPngBuffer?: Buffer | null
  audit?: SceneReadabilityAudit | null
  activate?: boolean
}

export interface SaveLayersBatchEntry extends SceneLayerMetaInput {
  pngBuffer?: Buffer
  imageDataUrl?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
}

export interface SaveLayersBatchOptions {
  label?: string
  jobId?: string
  /** Automatically archive any existing un-batched/current layers before saving the new batch (default: true) */
  archivePrevious?: boolean
  archiveLabel?: string
  decompositionPlan?: SceneDecompositionPlan | null
  recompositedPngBuffer?: Buffer | null
  diffHeatmapPngBuffer?: Buffer | null
  partSegPngBuffer?: Buffer | null
  audit?: SceneReadabilityAudit | null
  activate?: boolean
}

export interface SaveSceneRecompositeParams {
  recompositedPngBuffer: Buffer
  diffHeatmapPngBuffer?: Buffer | null
  audit?: SceneReadabilityAudit | null
  label?: string
  jobId?: string
}

export interface SaveSceneRelightVersionParams {
  /** Target layer ID (e.g. `'layer_0'`), or `'master'` for full-scene PBR relight maps */
  layerId: string
  /** Mood identifier (e.g. `'golden' | 'candle' | 'moon' | 'pbr' | string`) */
  moodId?: string
  /** Optional relit layer PNG */
  pngBuffer?: Buffer
  imageDataUrl?: string
  /** Optional tangent-space normal map PNG */
  normalPngBuffer?: Buffer
  /** Optional packed depth(R) + metalness(G) + skinFlag(B) PNG */
  depthMetalPngBuffer?: Buffer
  label?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
  activate?: boolean
  relightAudit?: SceneRelightAuditReport | null
  extraMeta?: Record<string, unknown>
}

export interface SaveSceneExtractedObjectParams {
  id?: string
  name: string
  prompt: string
  pngBuffer?: Buffer
  imageDataUrl?: string
  placementMode?: 'centered' | 'placed'
  promotedPropId?: string | null
  promotedPropName?: string
  label?: string
  jobId?: string
  interactionId?: string
  chromaSource?: AssetChromaSource
  fallbackChroma?: AssetChromaSource
}

export interface UpdateSceneExtractedObjectPatch {
  name?: string
  prompt?: string
  placementMode?: 'centered' | 'placed'
  promotedPropId?: string | null
  promotedPropName?: string
}

export interface SceneSyncExportParams {
  targetDir: string
  createSubfolder: boolean
  subfolderSlug?: string
  files: SyncExportFilePayload[]
}

export interface SceneStoreOptions {
  gameId?: string
  versionLimits?: Record<string, number>
}

// ============================================================================
// Persisted Disk Manifest (`asset.json`)
// ============================================================================

interface PersistedSceneLayerMeta {
  id: string
  index: number
  label: string
  role: SceneLayerRole
  isOpaque: boolean
  transparentRatio: number
  parallaxSpeed: number
  visible: boolean
  inFrontOfCharacter: boolean
  keepObjects?: string[]
  removeObjects?: string[]
  inpaintHint?: string
  semanticColorHex?: string
  updatedAt: string
}

interface PersistedSceneExtractedObject {
  id: string
  name: string
  prompt: string
  placementMode?: 'centered' | 'placed'
  promotedPropId?: string | null
  promotedPropName?: string
  createdAt: string
  updatedAt: string
}

interface PersistedSceneRecord {
  version: 2
  id: string
  name: string
  stylePackId: string | null
  perspective: PerspectiveMode
  aspectRatio: SceneAspectRatio
  sceneHeightHeroes?: number
  tileSpanUnits?: number
  masterPrompt: string
  tilePrompt: string
  activeAutoTileMode?: SceneAutoTileMode | null
  tileSeamMetrics?: SeamlessTileSeamMetrics | null
  decompositionPlan?: SceneDecompositionPlan | null
  layers: PersistedSceneLayerMeta[]
  extractedObjects: PersistedSceneExtractedObject[]
  lastAudit?: SceneReadabilityAudit | null
  relightMood?: RelightMoodId
  relightSettings?: SceneRelightSettings
  relightAudit?: SceneRelightAuditReport | null
  /** Latest `_recomposite` version ID produced after a single-layer resplit or `$0` audit */
  recompositeVersionId?: string | null
  /** `layers` batch version ID holding the active Stage 0 `part_seg.png` */
  partSegSourceBatchId?: string | null
  hasPlaytested?: boolean
  lineage: AssetLineageEntry[]
  lastSyncedAt?: string
  lastSyncedDir?: string
  createdAt: string
  updatedAt: string
}

// ============================================================================
// Pipeline Progress Summarizer (`shared/pipelines.ts` `SCENE_STEPS`)
// ============================================================================

export function summarizeSceneProgress(scene: {
  hasMaster?: boolean
  masterUrl?: string | null
  masterFile?: string | null
  activeMasterVersionId?: string | null
  layers?: readonly unknown[]
  layerCount?: number
  hasPlaytested?: boolean
  lastSyncedAt?: string | null
}): SceneProgress {
  const hasMaster = Boolean(
    scene.hasMaster || scene.activeMasterVersionId || scene.masterUrl || scene.masterFile
  )
  const hasLayers = Boolean(
    (Array.isArray(scene.layers) && scene.layers.length > 0) ||
      (typeof scene.layerCount === 'number' && scene.layerCount > 0)
  )
  const hasPlaytested = Boolean(scene.hasPlaytested || scene.lastSyncedAt)
  return {
    hasMaster,
    hasLayers,
    hasPlaytested,
  }
}

// ============================================================================
// Pure Internal Helpers
// ============================================================================

function normalizeRelightMood(raw: unknown): RelightMoodId | undefined {
  if (raw === 'off' || raw === 'golden' || raw === 'candle' || raw === 'moon') {
    return raw
  }
  return undefined
}

function normalizeLayerRole(raw: unknown): SceneLayerRole {
  if (
    raw === 'ground_base' ||
    raw === 'background' ||
    raw === 'midground' ||
    raw === 'foreground' ||
    raw === 'prop'
  ) {
    return raw
  }
  return 'midground'
}

function normalizePersistedLayer(
  raw: Partial<PersistedSceneLayerMeta>,
  fallbackIndex: number,
  now: string
): PersistedSceneLayerMeta {
  const id = sanitizeSceneLayerId(String(raw.id || `layer_${raw.index ?? fallbackIndex}`))
  return {
    id,
    index: typeof raw.index === 'number' && Number.isFinite(raw.index) ? raw.index : fallbackIndex,
    label: String(raw.label || id),
    role: normalizeLayerRole(raw.role),
    isOpaque: Boolean(raw.isOpaque),
    transparentRatio:
      typeof raw.transparentRatio === 'number' && Number.isFinite(raw.transparentRatio)
        ? Math.max(0, Math.min(1, raw.transparentRatio))
        : raw.isOpaque
          ? 0
          : 0.5,
    parallaxSpeed:
      typeof raw.parallaxSpeed === 'number' && Number.isFinite(raw.parallaxSpeed)
        ? raw.parallaxSpeed
        : 1,
    visible: raw.visible !== false,
    inFrontOfCharacter: Boolean(raw.inFrontOfCharacter),
    ...(Array.isArray(raw.keepObjects) ? { keepObjects: raw.keepObjects.map(String) } : {}),
    ...(Array.isArray(raw.removeObjects) ? { removeObjects: raw.removeObjects.map(String) } : {}),
    ...(typeof raw.inpaintHint === 'string' ? { inpaintHint: raw.inpaintHint } : {}),
    ...(typeof raw.semanticColorHex === 'string' ? { semanticColorHex: raw.semanticColorHex } : {}),
    updatedAt: String(raw.updatedAt || now),
  }
}

function normalizeExtractedObject(
  raw: Partial<PersistedSceneExtractedObject>,
  now: string
): PersistedSceneExtractedObject {
  const id = sanitizeSceneObjectId(String(raw.id || `obj_${Date.now().toString(36)}`))
  return {
    id,
    name: String(raw.name || '场景物件'),
    prompt: String(raw.prompt || ''),
    ...(raw.placementMode === 'placed' || raw.placementMode === 'centered'
      ? { placementMode: raw.placementMode }
      : {}),
    ...(raw.promotedPropId !== undefined
      ? { promotedPropId: raw.promotedPropId ? String(raw.promotedPropId) : null }
      : {}),
    ...(raw.promotedPropName ? { promotedPropName: String(raw.promotedPropName) } : {}),
    createdAt: String(raw.createdAt || now),
    updatedAt: String(raw.updatedAt || raw.createdAt || now),
  }
}

function sameStringRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (a[key] !== b[key]) return false
  }
  return true
}

function extractRelightMoodFromMeta(entry: VersionEntry<VersionMeta>): string {
  const rawMood = entry.meta.extra?.moodId
  if (typeof rawMood === 'string' && rawMood.trim()) return rawMood.trim()
  if (entry.files.normals || entry.files.depthMetal) return 'pbr'
  return 'default'
}

// ============================================================================
// Scene Store Factory
// ============================================================================

export function createSceneStore(
  rootDir = DEFAULT_SCENES_DIR,
  options: SceneStoreOptions = {}
) {
  const readRecordFromDir = (dir: string): PersistedSceneRecord | null => {
    const mPath = path.join(dir, 'asset.json')
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<PersistedSceneRecord> & {
        props?: Partial<PersistedSceneExtractedObject>[]
      }
      if (!parsed || typeof parsed !== 'object') return null
      const now = new Date().toISOString()
      const id = sanitizeSceneId(String(parsed.id || path.basename(dir)))
      const rawObjects = Array.isArray(parsed.extractedObjects)
        ? parsed.extractedObjects
        : Array.isArray(parsed.props)
          ? parsed.props
          : []
      const rawLayers = Array.isArray(parsed.layers) ? parsed.layers : []

      return {
        version: 2,
        id,
        name: String(parsed.name || '未命名场景'),
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        perspective: (parsed.perspective as PerspectiveMode) || 'topdown_34',
        aspectRatio: parsed.aspectRatio === '1:1' ? '1:1' : '16:9',
        ...(typeof parsed.sceneHeightHeroes === 'number' && Number.isFinite(parsed.sceneHeightHeroes)
          ? { sceneHeightHeroes: Math.max(2.0, Math.min(10.0, parsed.sceneHeightHeroes)) }
          : {}),
        ...(typeof parsed.tileSpanUnits === 'number' && Number.isFinite(parsed.tileSpanUnits)
          ? { tileSpanUnits: Math.max(1, Math.min(12, Math.round(parsed.tileSpanUnits))) }
          : {}),
        masterPrompt: String(parsed.masterPrompt || ''),
        tilePrompt: String(parsed.tilePrompt || ''),
        activeAutoTileMode:
          parsed.activeAutoTileMode === 'platform_3tile' ||
          parsed.activeAutoTileMode === 'island_3x3'
            ? parsed.activeAutoTileMode
            : null,
        tileSeamMetrics: parsed.tileSeamMetrics ?? null,
        decompositionPlan: parsed.decompositionPlan ?? null,
        layers: rawLayers.map((l, idx) => normalizePersistedLayer(l, idx, now)),
        extractedObjects: rawObjects.map((o) => normalizeExtractedObject(o, now)),
        lastAudit: parsed.lastAudit ?? null,
        ...(normalizeRelightMood(parsed.relightMood)
          ? { relightMood: normalizeRelightMood(parsed.relightMood) }
          : {}),
        ...(parsed.relightSettings && typeof parsed.relightSettings === 'object'
          ? {
              relightSettings: {
                moodId: normalizeRelightMood(parsed.relightSettings.moodId) ?? 'off',
                ...(typeof parsed.relightSettings.lanternOn === 'boolean'
                  ? { lanternOn: parsed.relightSettings.lanternOn }
                  : {}),
                ...(typeof parsed.relightSettings.ambientIntensity === 'number'
                  ? { ambientIntensity: parsed.relightSettings.ambientIntensity }
                  : {}),
                ...(typeof parsed.relightSettings.lightIntensity === 'number'
                  ? { lightIntensity: parsed.relightSettings.lightIntensity }
                  : {}),
                ...(typeof parsed.relightSettings.parallaxStrength === 'number'
                  ? { parallaxStrength: parsed.relightSettings.parallaxStrength }
                  : {}),
                ...(typeof parsed.relightSettings.walkableMinY === 'number'
                  ? { walkableMinY: parsed.relightSettings.walkableMinY }
                  : {}),
                ...(typeof parsed.relightSettings.walkableMaxY === 'number'
                  ? { walkableMaxY: parsed.relightSettings.walkableMaxY }
                  : {}),
              },
            }
          : {}),
        relightAudit: parsed.relightAudit ?? null,
        recompositeVersionId: parsed.recompositeVersionId ? String(parsed.recompositeVersionId) : null,
        partSegSourceBatchId: parsed.partSegSourceBatchId ? String(parsed.partSegSourceBatchId) : null,
        hasPlaytested: Boolean(parsed.hasPlaytested),
        lineage: Array.isArray(parsed.lineage) ? deduplicateLineage(parsed.lineage) : [],
        ...(parsed.lastSyncedAt ? { lastSyncedAt: String(parsed.lastSyncedAt) } : {}),
        ...(parsed.lastSyncedDir ? { lastSyncedDir: String(parsed.lastSyncedDir) } : {}),
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
      }
    } catch (err) {
      console.error(`[sceneStore] Failed to parse manifest at ${mPath}:`, err)
      return null
    }
  }

  const buildRelightView = (
    sceneId: string,
    layerId: string,
    entry: VersionEntry<VersionMeta>
  ): SceneRelightView => ({
    layerId,
    versionId: entry.id,
    slot: sceneRelightSlot(layerId),
    moodId: extractRelightMoodFromMeta(entry),
    ...(entry.files.image ? { imageUrl: base.assetUrl(sceneId, entry.id, entry.files.image) } : {}),
    ...(entry.files.normals ? { normalUrl: base.assetUrl(sceneId, entry.id, entry.files.normals) } : {}),
    ...(entry.files.depthMetal
      ? { depthMetalUrl: base.assetUrl(sceneId, entry.id, entry.files.depthMetal) }
      : {}),
    ...(entry.meta.chromaSource ? { chromaSource: entry.meta.chromaSource } : {}),
    label: entry.label,
    createdAt: entry.createdAt,
    ...(entry.jobId ? { jobId: entry.jobId } : {}),
  })

  const resolveDiagnosticRef = (
    record: PersistedSceneRecord,
    vStore: VersionStore<VersionMeta>,
    kind: 'recomposited' | 'diffHeatmap' | 'partSeg'
  ): { versionId: string; relPath: string } | null => {
    const activeBatch = vStore.active(SCENE_LAYERS_BATCH_SLOT)
    if (kind === 'partSeg') {
      if (activeBatch?.files.partSeg) return { versionId: activeBatch.id, relPath: activeBatch.files.partSeg }
      const src = record.partSegSourceBatchId ? vStore.get(record.partSegSourceBatchId) : null
      return src?.files.partSeg ? { versionId: src.id, relPath: src.files.partSeg } : null
    }
    const recomp = record.recompositeVersionId ? vStore.get(record.recompositeVersionId) : null
    if (recomp?.files[kind]) return { versionId: recomp.id, relPath: recomp.files[kind] }
    return activeBatch?.files[kind] ? { versionId: activeBatch.id, relPath: activeBatch.files[kind] } : null
  }

  const deactivateObsoleteLayerSlots = (
    vStore: VersionStore<VersionMeta>,
    activeLayerIds: Set<string>
  ): void => {
    vStore.deactivateStaleSlots((slot) => {
      if (slot.startsWith('layer:')) return !activeLayerIds.has(slot.slice('layer:'.length))
      if (slot.startsWith('relight:')) {
        const lid = slot.slice('relight:'.length)
        return lid !== SCENE_RELIGHT_MASTER_LAYER_ID && !activeLayerIds.has(lid)
      }
      return false
    })
  }

  const hydrateView = (dir: string, record: PersistedSceneRecord): SceneView => {
    const vStore = base.versionStoreForDir(dir)
    const activeMap = vStore.getActiveMap()
    const allEntries = vStore.list()
    const entryById = new Map(allEntries.map((e) => [e.id, e]))
    const activeSlot = (slot: string) => (activeMap[slot] ? entryById.get(activeMap[slot]) ?? null : null)
    const entryFileRef = (entry: VersionEntry<VersionMeta> | null) => {
      const rel = entry ? pickPrimaryVersionFile(entry) : null
      return entry && rel
        ? { file: `v/${entry.id}/${rel}`, url: base.assetUrl(record.id, entry.id, rel) }
        : null
    }

    const activeMaster = activeSlot(SCENE_MASTER_SLOT)
    const activeTile = activeSlot(SCENE_TILE_SLOT)
    const activeLayersBatch = activeSlot(SCENE_LAYERS_BATCH_SLOT)
    const masterRef = entryFileRef(activeMaster)
    const tileRef = entryFileRef(activeTile)

    const autoTiles: Partial<Record<SceneAutoTileMode, SceneAutoTileView>> = {}
    const activeAutoTileVersions: Partial<Record<SceneAutoTileMode, string>> = {}
    for (const mode of ['island_3x3', 'platform_3tile'] as const) {
      const entry = activeSlot(sceneAutoTileSlot(mode))
      const ref = entryFileRef(entry)
      if (!entry || !ref) continue
      const extra = entry.meta.extra || {}
      activeAutoTileVersions[mode] = entry.id
      autoTiles[mode] = {
        mode,
        prompt: typeof extra.prompt === 'string' ? extra.prompt : '',
        file: ref.file,
        imageUrl: ref.url,
        cols: typeof entry.meta.cols === 'number' ? entry.meta.cols : typeof extra.cols === 'number' ? extra.cols : 3,
        rows:
          typeof entry.meta.rows === 'number'
            ? entry.meta.rows
            : typeof extra.rows === 'number'
              ? extra.rows
              : mode === 'platform_3tile'
                ? 1
                : 3,
        updatedAt: entry.createdAt,
        versionId: entry.id,
        ...(entry.meta.chromaSource ? { chromaSource: entry.meta.chromaSource } : {}),
      }
    }

    const autoTileCandidates = Object.values(autoTiles).filter(Boolean) as SceneAutoTileView[]
    const primaryAutoTile: SceneAutoTileView | null =
      (record.activeAutoTileMode && autoTiles[record.activeAutoTileMode]) ||
      autoTileCandidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ||
      null

    const relightLayers: Record<string, SceneRelightView> = {}
    const relightByMood: Record<string, Record<string, SceneRelightView>> = {}
    const activeRelightVersions: Record<string, string> = {}
    const slotVersionCounts = new Map<string, number>()

    for (const entry of allEntries) {
      if (entry.slot !== SCENE_RECOMPOSITE_INTERNAL_SLOT) {
        slotVersionCounts.set(entry.slot, (slotVersionCounts.get(entry.slot) ?? 0) + 1)
      }
      const parsed = parseSceneSlot(entry.slot)
      if (parsed?.kind !== 'relight') continue
      const relightView = buildRelightView(record.id, parsed.layerId, entry)
      const moodKey = relightView.moodId || 'default'
      const isActive = activeMap[entry.slot] === entry.id
      if (isActive) {
        relightLayers[parsed.layerId] = relightView
        activeRelightVersions[parsed.layerId] = entry.id
      }
      relightByMood[moodKey] ??= {}
      if (isActive || !relightByMood[moodKey][parsed.layerId]) {
        relightByMood[moodKey][parsed.layerId] = relightView
      }
    }

    const masterRelight = activeSlot(sceneRelightSlot(SCENE_RELIGHT_MASTER_LAYER_ID))
    const relightMaps: SceneRelightMapsView | null =
      masterRelight && (masterRelight.files.normals || masterRelight.files.depthMetal)
        ? {
            versionId: masterRelight.id,
            ...(masterRelight.files.normals
              ? {
                  normalFile: `v/${masterRelight.id}/${masterRelight.files.normals}`,
                  normalUrl: base.assetUrl(record.id, masterRelight.id, masterRelight.files.normals),
                }
              : {}),
            ...(masterRelight.files.depthMetal
              ? {
                  depthMetalFile: `v/${masterRelight.id}/${masterRelight.files.depthMetal}`,
                  depthMetalUrl: base.assetUrl(record.id, masterRelight.id, masterRelight.files.depthMetal),
                }
              : {}),
            ...(masterRelight.meta.chromaSource ? { chromaSource: masterRelight.meta.chromaSource } : {}),
            updatedAt: masterRelight.createdAt,
          }
        : null

    const activeLayerVersions: Record<string, string> = {}
    const layers: SceneLayerView[] = record.layers.map((layerMeta) => {
      const slot = sceneLayerSlot(layerMeta.id)
      const entry = activeSlot(slot)
      const ref = entryFileRef(entry)
      if (entry) activeLayerVersions[layerMeta.id] = entry.id
      return {
        ...layerMeta,
        file: ref ? ref.file : `layers/${layerMeta.id}.png`,
        ...(ref ? { imageUrl: ref.url } : {}),
        versionId: entry?.id ?? null,
        ...(entry?.meta.chromaSource ? { chromaSource: entry.meta.chromaSource } : {}),
        versionCount: slotVersionCounts.get(slot) ?? 0,
        relight: relightLayers[layerMeta.id] ?? null,
      }
    })

    const activeObjectVersions: Record<string, string> = {}
    const extractedObjects: SceneExtractedObjectView[] = record.extractedObjects.map((obj) => {
      const entry = activeSlot(sceneObjectSlot(obj.id))
      const ref = entryFileRef(entry)
      if (entry) activeObjectVersions[obj.id] = entry.id
      return {
        id: obj.id,
        name: obj.name,
        prompt: obj.prompt,
        file: ref ? ref.file : `props/${obj.id}.png`,
        ...(ref ? { imageUrl: ref.url } : {}),
        createdAt: obj.createdAt,
        updatedAt: obj.updatedAt,
        versionId: entry?.id ?? null,
        ...(entry?.meta.chromaSource ? { chromaSource: entry.meta.chromaSource } : {}),
        ...(obj.placementMode ? { placementMode: obj.placementMode } : {}),
        ...(obj.promotedPropId !== undefined ? { promotedPropId: obj.promotedPropId } : {}),
        ...(obj.promotedPropName ? { promotedPropName: obj.promotedPropName } : {}),
      }
    })

    const diagRef = (kind: 'recomposited' | 'diffHeatmap' | 'partSeg') => {
      const r = resolveDiagnosticRef(record, vStore, kind)
      return r ? { file: `v/${r.versionId}/${r.relPath}`, url: base.assetUrl(record.id, r.versionId, r.relPath) } : null
    }
    const recompDiag = diagRef('recomposited')
    const diffDiag = diagRef('diffHeatmap')
    const partSegDiag = diagRef('partSeg')

    const versions: SceneVersionInfo[] = []
    for (const entry of allEntries) {
      if (entry.slot === SCENE_RECOMPOSITE_INTERNAL_SLOT) continue
      const parsed = parseSceneSlot(entry.slot)
      const isBatch = Boolean(entry.members && Object.keys(entry.members).length > 0)
      const common = buildCommonVersionInfo(record.id, entry, activeMap, base.assetUrl, {
        fallbackBatchPreview: () => {
          if (!isBatch || !entry.members) return undefined
          for (const memberId of Object.values(entry.members)) {
            const ref = entryFileRef(entryById.get(memberId) ?? null)
            if (ref) return ref.url
          }
          return undefined
        },
      })
      const imgUrl = entry.files.image
        ? base.assetUrl(record.id, entry.id, entry.files.image)
        : entry.files.normals
          ? base.assetUrl(record.id, entry.id, entry.files.normals)
          : undefined
      const previewUrl =
        (entry.files.image ? imgUrl : undefined) ||
        (entry.files.recomposited ? base.assetUrl(record.id, entry.id, entry.files.recomposited) : undefined) ||
        imgUrl ||
        common.previewUrl

      const badges: string[] = []
      let layerId: string | undefined
      let moodId: string | undefined
      let autoTileMode: SceneAutoTileMode | undefined
      let objectId: string | undefined
      let layerCount: number | undefined

      if (parsed?.kind === 'layers') {
        layerCount = entry.members ? Object.keys(entry.members).length : 0
        badges.push(`${layerCount} 层`)
      } else if (parsed?.kind === 'layer') {
        layerId = parsed.layerId
      } else if (parsed?.kind === 'relight') {
        layerId = parsed.layerId
        moodId = extractRelightMoodFromMeta(entry)
        badges.push(moodId)
      } else if (parsed?.kind === 'autotile') {
        autoTileMode = parsed.mode
        badges.push(parsed.mode === 'platform_3tile' ? '横版 3 砖' : '3×3 岛屿')
      } else if (parsed?.kind === 'object') {
        objectId = parsed.objectId
      }

      versions.push({
        id: common.id,
        slot: common.slot,
        number: common.number,
        label: common.label,
        createdAt: common.createdAt,
        starred: common.starred,
        isActive: common.isActive,
        ...(isBatch ? { isBatch: true } : {}),
        ...(common.jobId ? { jobId: common.jobId } : {}),
        ...(common.chromaSource ? { chromaSource: common.chromaSource } : {}),
        ...(imgUrl ? { imageUrl: imgUrl } : {}),
        ...(previewUrl ? { previewUrl } : {}),
        ...(entry.files.normals ? { normalUrl: base.assetUrl(record.id, entry.id, entry.files.normals) } : {}),
        ...(entry.files.depthMetal ? { depthMetalUrl: base.assetUrl(record.id, entry.id, entry.files.depthMetal) } : {}),
        ...(entry.files.recomposited ? { recompositedUrl: base.assetUrl(record.id, entry.id, entry.files.recomposited) } : {}),
        ...(entry.files.diffHeatmap ? { diffHeatmapUrl: base.assetUrl(record.id, entry.id, entry.files.diffHeatmap) } : {}),
        ...(entry.files.partSeg ? { partSegUrl: base.assetUrl(record.id, entry.id, entry.files.partSeg) } : {}),
        ...(entry.members ? { members: { ...entry.members } } : {}),
        ...(badges.length > 0 ? { badges } : {}),
        ...(layerId ? { layerId } : {}),
        ...(moodId ? { moodId } : {}),
        ...(autoTileMode ? { autoTileMode } : {}),
        ...(objectId ? { objectId } : {}),
        ...(typeof layerCount === 'number' ? { layerCount } : {}),
        meta: entry.meta,
      })
    }

    return {
      version: 1,
      id: record.id,
      name: record.name,
      stylePackId: record.stylePackId,
      perspective: record.perspective,
      aspectRatio: record.aspectRatio,
      ...(record.sceneHeightHeroes !== undefined ? { sceneHeightHeroes: record.sceneHeightHeroes } : {}),
      ...(record.tileSpanUnits !== undefined ? { tileSpanUnits: record.tileSpanUnits } : {}),
      masterPrompt: record.masterPrompt,
      tilePrompt: record.tilePrompt,
      ...(masterRef ? { masterFile: masterRef.file, masterUrl: masterRef.url } : {}),
      ...(activeMaster?.meta.chromaSource ? { masterChromaSource: activeMaster.meta.chromaSource } : {}),
      ...(tileRef ? { tileFile: tileRef.file, tileUrl: tileRef.url } : {}),
      ...(activeTile?.meta.chromaSource ? { tileChromaSource: activeTile.meta.chromaSource } : {}),
      tileSeamMetrics: record.tileSeamMetrics ?? null,
      autoTile: primaryAutoTile,
      autoTiles,
      ...(recompDiag ? { recompositedFile: recompDiag.file, recompositedUrl: recompDiag.url } : {}),
      ...(diffDiag ? { diffHeatmapFile: diffDiag.file, diffHeatmapUrl: diffDiag.url } : {}),
      ...(partSegDiag ? { partSegFile: partSegDiag.file, partSegUrl: partSegDiag.url } : {}),
      relightMaps,
      decompositionPlan: record.decompositionPlan ?? null,
      layers,
      extractedObjects,
      props: extractedObjects,
      relightLayers,
      relightByMood,
      ...(record.relightMood ? { relightMood: record.relightMood } : {}),
      ...(record.relightSettings ? { relightSettings: record.relightSettings } : {}),
      lastAudit: record.lastAudit ?? null,
      relightAudit: record.relightAudit ?? null,
      hasPlaytested: Boolean(record.hasPlaytested),
      ...(record.lastSyncedAt ? { lastSyncedAt: record.lastSyncedAt } : {}),
      ...(record.lastSyncedDir ? { lastSyncedDir: record.lastSyncedDir } : {}),
      lineage: record.lineage,
      activeMasterVersionId: activeMaster?.id ?? null,
      activeTileVersionId: activeTile?.id ?? null,
      activeLayersBatchVersionId: activeLayersBatch?.id ?? null,
      progress: summarizeSceneProgress({
        hasMaster: Boolean(activeMaster),
        activeMasterVersionId: activeMaster?.id ?? null,
        masterUrl: masterRef?.url,
        layers,
        hasPlaytested: Boolean(record.hasPlaytested),
        lastSyncedAt: record.lastSyncedAt,
      }),
      activeVersions: {
        ...(activeMaster ? { master: activeMaster.id } : {}),
        ...(activeTile ? { tile: activeTile.id } : {}),
        ...(activeLayersBatch ? { layersBatch: activeLayersBatch.id } : {}),
        autoTiles: activeAutoTileVersions,
        layers: activeLayerVersions,
        relight: activeRelightVersions,
        objects: activeObjectVersions,
      },
      versions,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  const base = createAssetStoreBase<PersistedSceneRecord, SceneView>({
    kind: 'scene',
    rootDir,
    gameId: options.gameId,
    idPrefix: 'scene',
    entityLabel: '场景',
    dirErrorLabel: '场景目录路径',
    versionLimits: options.versionLimits,
    prepareRecordForWrite: (record) => ({
      ...record,
      version: 2,
      lineage: deduplicateLineage(record.lineage || []),
    }),
    readRecordFromDir,
    hydrateView,
  })

  const toSummary = (view: SceneView): SceneSummary => ({
    id: view.id,
    name: view.name,
    stylePackId: view.stylePackId,
    perspective: view.perspective,
    aspectRatio: view.aspectRatio,
    hasMaster: Boolean(view.activeMasterVersionId),
    hasTile: Boolean(view.activeTileVersionId),
    layerCount: view.layers.length,
    propCount: view.extractedObjects.length,
    extractedObjectCount: view.extractedObjects.length,
    relightCount: Object.keys(view.relightLayers).length,
    versionCount: view.versions.length,
    ...(view.masterUrl ? { masterUrl: view.masterUrl } : {}),
    ...(view.tileUrl ? { tileUrl: view.tileUrl } : {}),
    ...(view.masterUrl || view.tileUrl ? { previewUrl: view.masterUrl || view.tileUrl } : {}),
    progress: view.progress,
    lineage: view.lineage,
    ...(view.lastSyncedAt ? { lastSyncedAt: view.lastSyncedAt } : {}),
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  })

  // ============================================================================
  // CRUD
  // ============================================================================

  const list = (): SceneSummary[] => {
    const out: SceneSummary[] = []
    for (const dir of base.listAssetDirs()) {
      const rec = readRecordFromDir(dir)
      if (!rec) continue
      out.push(toSummary(hydrateView(dir, rec)))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const create = (input: CreateSceneInput): SceneView => {
    const { safeId, dir } = base.allocateUniqueDir(
      input.id || input.name || `scene_${Date.now().toString(36)}`
    )
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()
    const record: PersistedSceneRecord = {
      version: 2,
      id: safeId,
      name: input.name.trim() || '新建场景包',
      stylePackId: input.stylePackId ?? null,
      perspective: input.perspective || 'topdown_34',
      aspectRatio: input.aspectRatio === '1:1' ? '1:1' : '16:9',
      ...(typeof input.sceneHeightHeroes === 'number' && Number.isFinite(input.sceneHeightHeroes)
        ? { sceneHeightHeroes: Math.max(2.0, Math.min(10.0, input.sceneHeightHeroes)) }
        : {}),
      ...(typeof input.tileSpanUnits === 'number' && Number.isFinite(input.tileSpanUnits)
        ? { tileSpanUnits: Math.max(1, Math.min(12, Math.round(input.tileSpanUnits))) }
        : {}),
      masterPrompt: input.masterPrompt || '',
      tilePrompt: input.tilePrompt || '',
      activeAutoTileMode: null,
      tileSeamMetrics: null,
      decompositionPlan: null,
      layers: [],
      extractedObjects: [],
      lastAudit: null,
      ...(normalizeRelightMood(input.relightMood) ? { relightMood: input.relightMood } : {}),
      ...(input.relightSettings ? { relightSettings: input.relightSettings } : {}),
      relightAudit: null,
      recompositeVersionId: null,
      partSegSourceBatchId: null,
      hasPlaytested: false,
      lineage: deduplicateLineage(input.lineage || []),
      createdAt: now,
      updatedAt: now,
    }
    const saved = base.writeRecordToDir(dir, record)
    return hydrateView(dir, saved)
  }

  const update = (id: string, patch: UpdateScenePatch): SceneView => {
    const { dir, record } = base.requireRecord(id)
    const now = new Date().toISOString()

    let nextLayers = record.layers
    if (Array.isArray(patch.layers)) {
      const existingById = new Map(record.layers.map((l) => [l.id, l]))
      nextLayers = patch.layers.map((item, idx) => {
        const layerId = sanitizeSceneLayerId(item.id || `layer_${item.index ?? idx}`)
        const prev = existingById.get(layerId)
        return normalizePersistedLayer(
          { ...prev, ...item, id: layerId, index: item.index ?? idx, updatedAt: now },
          idx,
          now
        )
      })
    }

    let nextRelightSettings = record.relightSettings
    if (patch.relightSettings === null) {
      nextRelightSettings = undefined
    } else if (patch.relightSettings) {
      nextRelightSettings = {
        moodId:
          normalizeRelightMood(patch.relightSettings.moodId) ??
          record.relightSettings?.moodId ??
          record.relightMood ??
          'off',
        ...record.relightSettings,
        ...patch.relightSettings,
      }
    }

    const next: PersistedSceneRecord = {
      ...record,
      name: patch.name !== undefined ? patch.name.trim() || record.name : record.name,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : record.stylePackId,
      perspective: patch.perspective ?? record.perspective,
      aspectRatio: patch.aspectRatio ?? record.aspectRatio,
      sceneHeightHeroes:
        patch.sceneHeightHeroes !== undefined
          ? Math.max(2.0, Math.min(10.0, Number(patch.sceneHeightHeroes) || 4.5))
          : record.sceneHeightHeroes,
      tileSpanUnits:
        patch.tileSpanUnits !== undefined
          ? Math.max(1, Math.min(12, Math.round(Number(patch.tileSpanUnits) || 4)))
          : record.tileSpanUnits,
      masterPrompt: patch.masterPrompt ?? record.masterPrompt,
      tilePrompt: patch.tilePrompt ?? record.tilePrompt,
      activeAutoTileMode:
        patch.activeAutoTileMode !== undefined ? patch.activeAutoTileMode : record.activeAutoTileMode,
      decompositionPlan:
        patch.decompositionPlan !== undefined ? patch.decompositionPlan : record.decompositionPlan,
      lastAudit: patch.lastAudit !== undefined ? patch.lastAudit : record.lastAudit,
      relightAudit: patch.relightAudit !== undefined ? patch.relightAudit : record.relightAudit,
      tileSeamMetrics:
        patch.tileSeamMetrics !== undefined ? patch.tileSeamMetrics : record.tileSeamMetrics,
      relightMood:
        patch.relightMood !== undefined
          ? normalizeRelightMood(patch.relightMood) ?? record.relightMood
          : record.relightMood,
      relightSettings: nextRelightSettings,
      hasPlaytested:
        patch.hasPlaytested !== undefined ? Boolean(patch.hasPlaytested) : record.hasPlaytested,
      layers: nextLayers,
      lineage: patch.lineage !== undefined ? deduplicateLineage(patch.lineage) : record.lineage,
    }
    return hydrateView(dir, base.writeRecordToDir(dir, next))
  }

  const rename = (id: string, name: string): SceneView => {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('场景名称不能为空。')
    return update(id, { name: trimmed })
  }

  const deleteScene = (id: string): boolean => base.deleteAssetDir(id, 'sceneStore')

  // ============================================================================
  // Versioned Asset Writers (`master`, `tile`, `autotile:<mode>`)
  // ============================================================================

  const saveMasterVersion = (
    id: string,
    params: SaveSceneMasterVersionParams
  ): { view: SceneView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const nextAspect = params.aspectRatio ?? record.aspectRatio
    const nextPrompt = params.masterPrompt ?? record.masterPrompt
    const version = base.versionStoreForDir(dir).add({
      slot: SCENE_MASTER_SLOT,
      label: params.label?.trim() || '场景定调图',
      files: { image: { filename: 'image.png', data: resolvePngBuffer(params) } },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: {
          aspectRatio: nextAspect,
          ...(nextPrompt ? { masterPrompt: nextPrompt } : {}),
          ...(params.extraMeta || {}),
        },
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })
    const saved = base.writeRecordToDir(dir, {
      ...record,
      masterPrompt: params.activate === false ? record.masterPrompt : nextPrompt,
      aspectRatio: params.activate === false ? record.aspectRatio : nextAspect,
    })
    return { view: hydrateView(dir, saved), version }
  }

  const saveTileVersion = (
    id: string,
    params: SaveSceneTileVersionParams
  ): { view: SceneView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const nextPrompt = params.tilePrompt ?? record.tilePrompt
    const nextMetrics =
      params.tileSeamMetrics !== undefined ? params.tileSeamMetrics : record.tileSeamMetrics
    const version = base.versionStoreForDir(dir).add({
      slot: SCENE_TILE_SLOT,
      label: params.label?.trim() || '无缝地砖',
      files: { image: { filename: 'image.png', data: resolvePngBuffer(params) } },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: {
          ...(nextPrompt ? { tilePrompt: nextPrompt } : {}),
          ...(nextMetrics !== undefined ? { tileSeamMetrics: nextMetrics } : {}),
          ...(params.extraMeta || {}),
        },
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })
    const saved = base.writeRecordToDir(dir, {
      ...record,
      tilePrompt: params.activate === false ? record.tilePrompt : nextPrompt,
      tileSeamMetrics: params.activate === false ? record.tileSeamMetrics : nextMetrics,
    })
    return { view: hydrateView(dir, saved), version }
  }

  const saveAutoTileVersion = (
    id: string,
    params: SaveSceneAutoTileVersionParams
  ): { view: SceneView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const safeMode: SceneAutoTileMode =
      params.mode === 'platform_3tile' ? 'platform_3tile' : 'island_3x3'
    const cols = params.cols || 3
    const rows = params.rows || (safeMode === 'platform_3tile' ? 1 : 3)
    const version = base.versionStoreForDir(dir).add({
      slot: sceneAutoTileSlot(safeMode),
      label:
        params.label?.trim() ||
        (safeMode === 'platform_3tile' ? '横版 3 砖自动砖' : '3×3 岛屿自动砖'),
      files: { image: { filename: 'auto_tile.png', data: resolvePngBuffer(params) } },
      meta: {
        cols,
        rows,
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: { mode: safeMode, prompt: params.prompt.trim(), cols, rows, ...(params.extraMeta || {}) },
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })
    const saved = base.writeRecordToDir(dir, {
      ...record,
      activeAutoTileMode: params.activate === false ? record.activeAutoTileMode : safeMode,
    })
    return { view: hydrateView(dir, saved), version }
  }

  // ============================================================================
  // Layers & Atomic `layers` Batch Archiving / Restoration
  // ============================================================================

  const archiveCurrentLayersAsBatch = (
    id: string,
    archiveOptions: ArchiveCurrentLayersOptions = {}
  ): { batch: VersionEntry<VersionMeta>; created: boolean; view: SceneView } | null => {
    const { dir, record } = base.requireRecord(id)
    if (record.layers.length === 0) return null

    const vStore = base.versionStoreForDir(dir)
    const members: Record<string, string> = {}
    for (const layer of record.layers) {
      const slot = sceneLayerSlot(layer.id)
      const active = vStore.active(slot)
      if (active) members[slot] = active.id
    }
    if (Object.keys(members).length === 0) return null

    if (!archiveOptions.force) {
      const currentOrderKey = record.layers.map((l) => l.id).join(',')
      const matchingBatch = vStore.list(SCENE_LAYERS_BATCH_SLOT).find((entry) => {
        if (!entry.members || !sameStringRecord(entry.members, members)) return false
        const snap = entry.meta.extra?.layersSnapshot as PersistedSceneLayerMeta[] | undefined
        return !Array.isArray(snap) || snap.map((l) => l.id).join(',') === currentOrderKey
      })
      if (matchingBatch) {
        return { batch: matchingBatch, created: false, view: hydrateView(dir, record) }
      }
    }

    const batchFiles: Record<string, VersionFileInput> = {}
    for (const [kind, filename] of [
      ['recomposited', 'recomposited.png'],
      ['diffHeatmap', 'diff_heatmap.png'],
      ['partSeg', 'part_seg.png'],
    ] as const) {
      const ref = resolveDiagnosticRef(record, vStore, kind)
      const resolved = ref ? vStore.resolveFile(ref.versionId, ref.relPath) : null
      if (resolved) batchFiles[kind] = { filename, data: fs.readFileSync(resolved.absPath) }
    }

    const batch = vStore.addBatch({
      slot: SCENE_LAYERS_BATCH_SLOT,
      label: archiveOptions.label?.trim() || `重拆前旧图层归档（${record.layers.length} 层）`,
      members,
      ...(Object.keys(batchFiles).length > 0 ? { files: batchFiles } : {}),
      meta: {
        extra: {
          archivedBeforeRedecompose: true,
          layersSnapshot: record.layers.map((l) => ({ ...l })),
          decompositionPlan: record.decompositionPlan ?? null,
          audit: record.lastAudit ?? null,
        },
      },
      jobId: archiveOptions.jobId,
      activate: true,
    })

    const saved = base.writeRecordToDir(dir, {
      ...record,
      partSegSourceBatchId: batch.files.partSeg ? batch.id : record.partSegSourceBatchId,
    })
    return { batch, created: true, view: hydrateView(dir, saved) }
  }

  const saveRecomposite = (
    id: string,
    params: SaveSceneRecompositeParams
  ): { view: SceneView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const files: Record<string, VersionFileInput> = {
      recomposited: { filename: 'recomposited.png', data: params.recompositedPngBuffer },
      ...(params.diffHeatmapPngBuffer
        ? { diffHeatmap: { filename: 'diff_heatmap.png', data: params.diffHeatmapPngBuffer } }
        : {}),
    }
    const version = base.versionStoreForDir(dir).add({
      slot: SCENE_RECOMPOSITE_INTERNAL_SLOT,
      label: params.label?.trim() || '回叠审计图',
      files,
      meta: { extra: { ...(params.audit !== undefined ? { audit: params.audit } : {}) } },
      jobId: params.jobId,
      activate: true,
      fallbackChroma: 'transparent',
    })
    const saved = base.writeRecordToDir(dir, {
      ...record,
      recompositeVersionId: version.id,
      lastAudit: params.audit !== undefined ? params.audit : record.lastAudit,
    })
    return { view: hydrateView(dir, saved), version }
  }

  const saveLayerVersion = (
    id: string,
    params: SaveSceneLayerVersionParams
  ): { view: SceneView; version: VersionEntry<VersionMeta>; layer: SceneLayerView } => {
    const { dir, record } = base.requireRecord(id)
    const pngBuffer = resolvePngBuffer(params)
    const now = new Date().toISOString()
    const layerId = sanitizeSceneLayerId(params.id || `layer_${params.index ?? record.layers.length}`)
    const prev = record.layers.find((l) => l.id === layerId)

    const layerMeta = normalizePersistedLayer(
      {
        id: layerId,
        index: prev ? prev.index : (params.index ?? record.layers.length),
        label: params.label || prev?.label || layerId,
        role: params.role || prev?.role || 'midground',
        isOpaque: params.isOpaque,
        transparentRatio: params.transparentRatio,
        parallaxSpeed: prev ? prev.parallaxSpeed : params.parallaxSpeed,
        visible: params.visible !== undefined ? params.visible : (prev ? prev.visible : true),
        inFrontOfCharacter: prev ? prev.inFrontOfCharacter : params.inFrontOfCharacter,
        keepObjects: params.keepObjects ?? prev?.keepObjects,
        removeObjects: params.removeObjects ?? prev?.removeObjects,
        inpaintHint: params.inpaintHint ?? prev?.inpaintHint,
        semanticColorHex: params.semanticColorHex ?? prev?.semanticColorHex,
        updatedAt: now,
      },
      params.index ?? record.layers.length,
      now
    )

    const vStore = base.versionStoreForDir(dir)
    const version = vStore.add({
      slot: sceneLayerSlot(layerId),
      label: params.labelVersion?.trim() || `图层「${layerMeta.label}」`,
      files: { image: { filename: 'image.png', data: pngBuffer } },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: { layerId, layerMeta },
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })

    let nextRecompVersionId = record.recompositeVersionId ?? null
    if (params.recompositedPngBuffer) {
      const files: Record<string, VersionFileInput> = {
        recomposited: { filename: 'recomposited.png', data: params.recompositedPngBuffer },
        ...(params.diffHeatmapPngBuffer
          ? { diffHeatmap: { filename: 'diff_heatmap.png', data: params.diffHeatmapPngBuffer } }
          : {}),
      }
      nextRecompVersionId = vStore.add({
        slot: SCENE_RECOMPOSITE_INTERNAL_SLOT,
        label: `单层更新回叠（${layerMeta.label}）`,
        files,
        meta: { extra: { ...(params.audit !== undefined ? { audit: params.audit } : {}) } },
        jobId: params.jobId,
        activate: true,
        fallbackChroma: 'transparent',
      }).id
    }

    const nextLayers =
      params.activate === false
        ? record.layers
        : prev
          ? record.layers.map((l) => (l.id === layerId ? layerMeta : l))
          : [...record.layers, layerMeta].sort((a, b) => a.index - b.index)

    const saved = base.writeRecordToDir(dir, {
      ...record,
      layers: nextLayers,
      recompositeVersionId: nextRecompVersionId,
      lastAudit: params.audit !== undefined ? params.audit : record.lastAudit,
    })
    const view = hydrateView(dir, saved)
    const hydratedLayer = view.layers.find((l) => l.id === layerId) || {
      ...layerMeta,
      file: `v/${version.id}/image.png`,
      imageUrl: base.assetUrl(record.id, version.id, 'image.png'),
      versionId: version.id,
      ...(version.meta.chromaSource ? { chromaSource: version.meta.chromaSource } : {}),
      versionCount: vStore.list(sceneLayerSlot(layerId)).length,
      relight: view.relightLayers[layerId] ?? null,
    }
    return { view, version, layer: hydratedLayer }
  }

  const createLayersBatch = (
    id: string,
    params: CreateLayersBatchParams
  ): { view: SceneView; batch: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const vStore = base.versionStoreForDir(dir)
    const now = new Date().toISOString()

    const normalizedMembers: Record<string, string> = {}
    for (const [rawKey, versionId] of Object.entries(params.members || {})) {
      if (!rawKey || !versionId) continue
      const slot = rawKey.startsWith('layer:') ? rawKey : sceneLayerSlot(rawKey)
      normalizedMembers[slot] = versionId
    }

    const layersSnapshot: PersistedSceneLayerMeta[] =
      Array.isArray(params.layers) && params.layers.length > 0
        ? params.layers.map((item, idx) =>
            normalizePersistedLayer(
              {
                ...item,
                id: sanitizeSceneLayerId(item.id || `layer_${item.index ?? idx}`),
                index: item.index ?? idx,
                visible: item.visible !== false,
                updatedAt: now,
              },
              idx,
              now
            )
          )
        : Object.entries(normalizedMembers)
            .map(([slot, versionId], idx) => {
              const parsed = parseSceneSlot(slot)
              const layerId = parsed?.kind === 'layer' ? parsed.layerId : `layer_${idx}`
              const savedMeta = vStore.get(versionId)?.meta.extra?.layerMeta as
                | Partial<PersistedSceneLayerMeta>
                | undefined
              const existing = record.layers.find((l) => l.id === layerId)
              return normalizePersistedLayer({ ...existing, ...savedMeta, id: layerId }, idx, now)
            })
            .sort((a, b) => a.index - b.index)

    const batchFiles: Record<string, VersionFileInput> = {}
    if (params.recompositedPngBuffer) {
      batchFiles.recomposited = { filename: 'recomposited.png', data: params.recompositedPngBuffer }
    }
    if (params.diffHeatmapPngBuffer) {
      batchFiles.diffHeatmap = { filename: 'diff_heatmap.png', data: params.diffHeatmapPngBuffer }
    }
    if (params.partSegPngBuffer) {
      batchFiles.partSeg = { filename: 'part_seg.png', data: params.partSegPngBuffer }
    }

    const nextPlan =
      params.decompositionPlan !== undefined ? params.decompositionPlan : record.decompositionPlan
    const nextAudit = params.audit !== undefined ? params.audit : record.lastAudit

    const batch = vStore.addBatch({
      slot: SCENE_LAYERS_BATCH_SLOT,
      label: params.label?.trim() || `场景拆层（${layersSnapshot.length} 层）`,
      members: normalizedMembers,
      ...(Object.keys(batchFiles).length > 0 ? { files: batchFiles } : {}),
      meta: {
        extra: { layersSnapshot, decompositionPlan: nextPlan ?? null, audit: nextAudit ?? null },
      },
      jobId: params.jobId,
      activate: params.activate,
    })

    if (params.activate === false) {
      return { view: hydrateView(dir, record), batch }
    }

    deactivateObsoleteLayerSlots(vStore, new Set(layersSnapshot.map((l) => l.id)))

    const saved = base.writeRecordToDir(dir, {
      ...record,
      layers: layersSnapshot,
      decompositionPlan: nextPlan ?? null,
      lastAudit: nextAudit ?? null,
      recompositeVersionId: null,
      partSegSourceBatchId: batch.files.partSeg ? batch.id : null,
    })
    return { view: hydrateView(dir, saved), batch }
  }

  const saveLayersBatch = (
    id: string,
    layersInput: SaveLayersBatchEntry[],
    batchOptions: SaveLayersBatchOptions = {}
  ): {
    view: SceneView
    batch: VersionEntry<VersionMeta>
    layerVersions: Record<string, VersionEntry<VersionMeta>>
  } => {
    const { dir, record } = base.requireRecord(id)
    if (!Array.isArray(layersInput) || layersInput.length === 0) {
      throw new Error('保存场景拆层批次时至少需要包含 1 个图层。')
    }

    if (batchOptions.archivePrevious !== false && record.layers.length > 0) {
      archiveCurrentLayersAsBatch(record.id, {
        label: batchOptions.archiveLabel || `重拆前旧图层归档（${record.layers.length} 层）`,
        jobId: batchOptions.jobId,
      })
    }

    const vStore = base.versionStoreForDir(dir)
    const now = new Date().toISOString()
    const members: Record<string, string> = {}
    const layerVersions: Record<string, VersionEntry<VersionMeta>> = {}
    const layersSnapshot: PersistedSceneLayerMeta[] = []

    for (const [idx, item] of layersInput.entries()) {
      const layerId = sanitizeSceneLayerId(item.id || `layer_${item.index ?? idx}`)
      const layerMeta = normalizePersistedLayer(
        { ...item, id: layerId, index: item.index ?? idx, visible: item.visible !== false, updatedAt: now },
        idx,
        now
      )
      const slot = sceneLayerSlot(layerId)
      const ver = vStore.add({
        slot,
        label: `图层「${layerMeta.label}」`,
        files: { image: { filename: 'image.png', data: resolvePngBuffer(item) } },
        meta: {
          ...(item.chromaSource ? { chromaSource: item.chromaSource } : {}),
          ...(item.interactionId ? { interactionId: item.interactionId } : {}),
          extra: { layerId, layerMeta },
        },
        jobId: batchOptions.jobId,
        activate: batchOptions.activate !== false,
        fallbackChroma: 'transparent',
      })
      members[slot] = ver.id
      layerVersions[layerId] = ver
      layersSnapshot.push(layerMeta)
    }

    const { view, batch } = createLayersBatch(record.id, {
      members,
      layers: layersSnapshot,
      label: batchOptions.label || `场景拆层（${layersSnapshot.length} 层）`,
      jobId: batchOptions.jobId,
      decompositionPlan: batchOptions.decompositionPlan,
      recompositedPngBuffer: batchOptions.recompositedPngBuffer,
      diffHeatmapPngBuffer: batchOptions.diffHeatmapPngBuffer,
      partSegPngBuffer: batchOptions.partSegPngBuffer,
      audit: batchOptions.audit,
      activate: batchOptions.activate,
    })
    return { view, batch, layerVersions }
  }

  // ============================================================================
  // Per-Layer & Full-Scene Relight (`relight:<layerId>`)
  // ============================================================================

  const saveRelightVersion = (
    id: string,
    params: SaveSceneRelightVersionParams
  ): { view: SceneView; version: VersionEntry<VersionMeta>; relight: SceneRelightView } => {
    const { dir, record } = base.requireRecord(id)
    const layerId =
      params.layerId === SCENE_RELIGHT_MASTER_LAYER_ID
        ? SCENE_RELIGHT_MASTER_LAYER_ID
        : sanitizeSceneLayerId(params.layerId)
    const files: Record<string, VersionFileInput> = {}
    if (params.pngBuffer || params.imageDataUrl) {
      files.image = { filename: 'image.png', data: resolvePngBuffer(params) }
    }
    if (params.normalPngBuffer) {
      files.normals = {
        filename: 'normals.png',
        data: Buffer.isBuffer(params.normalPngBuffer)
          ? params.normalPngBuffer
          : Buffer.from(params.normalPngBuffer),
      }
    }
    if (params.depthMetalPngBuffer) {
      files.depthMetal = {
        filename: 'depth_metal.png',
        data: Buffer.isBuffer(params.depthMetalPngBuffer)
          ? params.depthMetalPngBuffer
          : Buffer.from(params.depthMetalPngBuffer),
      }
    }
    if (Object.keys(files).length === 0) {
      throw new Error('保存重光照版本时至少需要提供重光照图像或 PBR 法线/深度贴图。')
    }

    const moodId =
      params.moodId?.trim() || (files.normals || files.depthMetal ? 'pbr' : 'default')
    const layerLabel =
      layerId === SCENE_RELIGHT_MASTER_LAYER_ID
        ? '主场景 PBR'
        : record.layers.find((l) => l.id === layerId)?.label || layerId
    const version = base.versionStoreForDir(dir).add({
      slot: sceneRelightSlot(layerId),
      label: params.label?.trim() || `重光照（${moodId} · ${layerLabel}）`,
      files,
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: { layerId, moodId, ...(params.extraMeta || {}) },
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })

    const saved = base.writeRecordToDir(dir, {
      ...record,
      relightAudit: params.relightAudit !== undefined ? params.relightAudit : record.relightAudit,
    })
    return { view: hydrateView(dir, saved), version, relight: buildRelightView(record.id, layerId, version) }
  }

  // ============================================================================
  // Extracted Objects (`object:<objectId>`) & Cross-Asset Lineage
  // ============================================================================

  const saveExtractedObject = (
    id: string,
    params: SaveSceneExtractedObjectParams
  ): { view: SceneView; object: SceneExtractedObjectView; version: VersionEntry<VersionMeta> } => {
    const { dir, record } = base.requireRecord(id)
    const now = new Date().toISOString()

    const existingObj = params.id
      ? record.extractedObjects.find((o) => o.id === sanitizeSceneObjectId(params.id!))
      : undefined
    let objectId: string
    if (existingObj) {
      objectId = existingObj.id
    } else {
      const baseObjId = sanitizeSceneObjectId(params.id || `prop_${Date.now().toString(36)}`)
      objectId = baseObjId
      let suffix = 2
      const used = new Set(record.extractedObjects.map((o) => o.id))
      while (used.has(objectId)) objectId = `${baseObjId}_${suffix++}`
    }

    const objName = params.name.trim() || existingObj?.name || '场景物件'
    const version = base.versionStoreForDir(dir).add({
      slot: sceneObjectSlot(objectId),
      label: params.label?.trim() || `物件「${objName}」`,
      files: { image: { filename: 'image.png', data: resolvePngBuffer(params) } },
      meta: {
        ...(params.chromaSource ? { chromaSource: params.chromaSource } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
        extra: { objectId, name: objName, prompt: params.prompt.trim() },
      },
      jobId: params.jobId,
      activate: true,
      fallbackChroma: params.fallbackChroma ?? 'transparent',
    })

    const nextObj: PersistedSceneExtractedObject = {
      id: objectId,
      name: objName,
      prompt: params.prompt.trim() || existingObj?.prompt || '',
      ...(params.placementMode ?? existingObj?.placementMode
        ? { placementMode: params.placementMode ?? existingObj?.placementMode }
        : {}),
      ...(params.promotedPropId !== undefined
        ? { promotedPropId: params.promotedPropId }
        : existingObj?.promotedPropId !== undefined
          ? { promotedPropId: existingObj.promotedPropId }
          : {}),
      ...(params.promotedPropName ?? existingObj?.promotedPropName
        ? { promotedPropName: params.promotedPropName ?? existingObj?.promotedPropName }
        : {}),
      createdAt: existingObj?.createdAt || now,
      updatedAt: now,
    }

    const nextObjects = existingObj
      ? record.extractedObjects.map((o) => (o.id === objectId ? nextObj : o))
      : [nextObj, ...record.extractedObjects]
    const saved = base.writeRecordToDir(dir, { ...record, extractedObjects: nextObjects })
    const view = hydrateView(dir, saved)
    return { view, object: view.extractedObjects.find((o) => o.id === objectId)!, version }
  }

  const updateExtractedObject = (
    id: string,
    objectId: string,
    patch: UpdateSceneExtractedObjectPatch
  ): SceneView => {
    const { dir, record } = base.requireRecord(id)
    const safeObjId = sanitizeSceneObjectId(objectId)
    let found = false
    const now = new Date().toISOString()
    const nextObjects = record.extractedObjects.map((o) => {
      if (o.id !== safeObjId && o.id !== objectId) return o
      found = true
      return {
        ...o,
        ...(patch.name !== undefined ? { name: patch.name.trim() || o.name } : {}),
        ...(patch.prompt !== undefined ? { prompt: patch.prompt.trim() } : {}),
        ...(patch.placementMode !== undefined ? { placementMode: patch.placementMode } : {}),
        ...(patch.promotedPropId !== undefined ? { promotedPropId: patch.promotedPropId } : {}),
        ...(patch.promotedPropName !== undefined ? { promotedPropName: patch.promotedPropName } : {}),
        updatedAt: now,
      }
    })
    if (!found) throw new Error('场景提取物件不存在')
    return hydrateView(dir, base.writeRecordToDir(dir, { ...record, extractedObjects: nextObjects }))
  }

  const replaceExtractedObjectImage = (
    id: string,
    objectId: string,
    params: {
      pngBuffer?: Buffer
      imageDataUrl?: string
      label?: string
      jobId?: string
      chromaSource?: AssetChromaSource
    }
  ): { view: SceneView; object: SceneExtractedObjectView; version: VersionEntry<VersionMeta> } => {
    const { record } = base.requireRecord(id)
    const safeObjId = sanitizeSceneObjectId(objectId)
    const target = record.extractedObjects.find((o) => o.id === safeObjId || o.id === objectId)
    if (!target) throw new Error('场景提取物件不存在')
    return saveExtractedObject(id, {
      id: target.id,
      name: target.name,
      prompt: target.prompt,
      pngBuffer: params.pngBuffer,
      imageDataUrl: params.imageDataUrl,
      label: params.label || `更新物件「${target.name}」`,
      jobId: params.jobId,
      chromaSource: params.chromaSource,
    })
  }

  const deleteExtractedObject = (id: string, objectId: string): SceneView => {
    const { dir, record } = base.requireRecord(id)
    const safeObjId = sanitizeSceneObjectId(objectId)
    const target = record.extractedObjects.find((o) => o.id === safeObjId || o.id === objectId)
    if (target) base.versionStoreForDir(dir).removeSlot(sceneObjectSlot(target.id))
    return hydrateView(
      dir,
      base.writeRecordToDir(dir, {
        ...record,
        extractedObjects: record.extractedObjects.filter(
          (o) => o.id !== safeObjId && o.id !== objectId
        ),
      })
    )
  }

  const markObjectPromotedToProp = (
    id: string,
    objectId: string,
    propInfo: { propId: string; propName?: string }
  ): SceneView => {
    const { dir, record } = base.requireRecord(id)
    const safeObjId = sanitizeSceneObjectId(objectId)
    const target = record.extractedObjects.find((o) => o.id === safeObjId || o.id === objectId)
    if (!target) throw new Error('场景提取物件不存在')
    const now = new Date().toISOString()
    const nextObjects = record.extractedObjects.map((o) =>
      o.id === target.id
        ? {
            ...o,
            promotedPropId: propInfo.propId,
            ...(propInfo.propName ? { promotedPropName: propInfo.propName } : {}),
            updatedAt: now,
          }
        : o
    )
    const lineageEntry: AssetLineageEntry = {
      ref: { kind: 'prop', id: propInfo.propId, slot: 'base' },
      relation: 'promoted_to_prop',
      label: propInfo.propName
        ? `物件「${target.name}」升格为道具「${propInfo.propName}」`
        : `物件「${target.name}」升格为道具 ${propInfo.propId}`,
    }
    return hydrateView(
      dir,
      base.writeRecordToDir(dir, {
        ...record,
        extractedObjects: nextObjects,
        lineage: deduplicateLineage([...record.lineage, lineageEntry]),
      })
    )
  }

  // ============================================================================
  // Version Management (`activateVersion` / `starVersion` / `deleteVersion`)
  // ============================================================================

  const activateVersion = (id: string, versionId: string): SceneView => {
    const { dir, record } = base.requireRecord(id)
    const vStore = base.versionStoreForDir(dir)
    const entry = vStore.activate(versionId)
    const parsed = parseSceneSlot(entry.slot)
    const now = new Date().toISOString()

    const nextRecord: PersistedSceneRecord = { ...record }
    if (parsed?.kind === 'layers') {
      const extra = entry.meta.extra || {}
      const rawSnap = extra.layersSnapshot as Partial<PersistedSceneLayerMeta>[] | undefined
      if (Array.isArray(rawSnap) && rawSnap.length > 0) {
        nextRecord.layers = rawSnap.map((l, idx) => normalizePersistedLayer(l, idx, now))
      } else if (entry.members) {
        nextRecord.layers = Object.entries(entry.members)
          .map(([memberSlot, memberId], idx) => {
            const memberParsed = parseSceneSlot(memberSlot)
            const layerId = memberParsed?.kind === 'layer' ? memberParsed.layerId : `layer_${idx}`
            const metaLayer = vStore.get(memberId)?.meta.extra?.layerMeta as
              | Partial<PersistedSceneLayerMeta>
              | undefined
            const existing = record.layers.find((l) => l.id === layerId)
            return normalizePersistedLayer({ ...existing, ...metaLayer, id: layerId }, idx, now)
          })
          .sort((a, b) => a.index - b.index)
      }
      if ('decompositionPlan' in extra) {
        nextRecord.decompositionPlan = (extra.decompositionPlan as SceneDecompositionPlan | null) ?? null
      }
      if ('audit' in extra) {
        nextRecord.lastAudit = (extra.audit as SceneReadabilityAudit | null) ?? null
      }
      nextRecord.recompositeVersionId = null
      nextRecord.partSegSourceBatchId = entry.files.partSeg ? entry.id : null
      deactivateObsoleteLayerSlots(vStore, new Set(nextRecord.layers.map((l) => l.id)))
    } else if (parsed?.kind === 'layer') {
      const layerMeta = entry.meta.extra?.layerMeta as Partial<PersistedSceneLayerMeta> | undefined
      if (layerMeta) {
        const existing = record.layers.find((l) => l.id === parsed.layerId)
        const restored = normalizePersistedLayer(
          {
            ...layerMeta,
            id: parsed.layerId,
            visible: existing ? existing.visible : layerMeta.visible,
            parallaxSpeed: existing ? existing.parallaxSpeed : layerMeta.parallaxSpeed,
            inFrontOfCharacter: existing ? existing.inFrontOfCharacter : layerMeta.inFrontOfCharacter,
            updatedAt: now,
          },
          existing?.index ?? layerMeta.index ?? record.layers.length,
          now
        )
        nextRecord.layers = existing
          ? record.layers.map((l) => (l.id === parsed.layerId ? restored : l))
          : [...record.layers, restored].sort((a, b) => a.index - b.index)
      }
    } else if (parsed?.kind === 'master') {
      const aspect = entry.meta.extra?.aspectRatio
      if (aspect === '1:1' || aspect === '16:9') nextRecord.aspectRatio = aspect
    } else if (parsed?.kind === 'tile') {
      if (entry.meta.extra && 'tileSeamMetrics' in entry.meta.extra) {
        nextRecord.tileSeamMetrics = (entry.meta.extra.tileSeamMetrics as SeamlessTileSeamMetrics | null) ?? null
      }
    } else if (parsed?.kind === 'autotile') {
      nextRecord.activeAutoTileMode = parsed.mode
    }

    return hydrateView(dir, base.writeRecordToDir(dir, nextRecord))
  }

  const readDiagnosticFileBuffer = (
    id: string,
    kind: 'recomposited' | 'diffHeatmap' | 'partSeg'
  ): { versionId: string; buffer: Buffer; mimeType: string } | null => {
    try {
      const { dir } = base.getAssetDir(id)
      const record = readRecordFromDir(dir)
      if (!record) return null
      const vStore = base.versionStoreForDir(dir)
      const ref = resolveDiagnosticRef(record, vStore, kind)
      const resolved = ref ? vStore.resolveFile(ref.versionId, ref.relPath) : null
      if (!ref || !resolved) return null
      return {
        versionId: ref.versionId,
        buffer: fs.readFileSync(resolved.absPath),
        mimeType: resolved.mimeType,
      }
    } catch {
      return null
    }
  }

  const readDiagnosticFileDataUrl = (
    id: string,
    kind: 'recomposited' | 'diffHeatmap' | 'partSeg'
  ): string | null => {
    const read = readDiagnosticFileBuffer(id, kind)
    return read ? `data:${read.mimeType};base64,${read.buffer.toString('base64')}` : null
  }

  return {
    list,
    getView: base.getView,
    create,
    update,
    rename,
    deleteScene,
    saveMasterVersion,
    saveTileVersion,
    saveAutoTileVersion,
    archiveCurrentLayersAsBatch,
    saveLayerVersion,
    saveLayersBatch,
    saveRecomposite,
    saveRelightVersion,
    saveExtractedObject,
    updateExtractedObject,
    replaceExtractedObjectImage,
    deleteExtractedObject,
    markObjectPromotedToProp,
    activateVersion,
    starVersion: base.starVersion,
    deleteVersion: base.deleteVersion,
    countSlotVersions: (id: string, slot: SceneSlot) => base.countSlotVersions(id, slot),
    getVersionStore: base.getVersionStore,
    resolveAssetFile: base.resolveAssetFile,
    resolveActiveFile: (id: string, slot: SceneSingleSlot, fileKey?: string) =>
      base.resolveActiveFile(id, slot, fileKey),
    readActiveFileBuffer: (id: string, slot: SceneSingleSlot, fileKey?: string) =>
      base.readActiveFileBuffer(id, slot, fileKey),
    readActiveFileDataUrl: (id: string, slot: SceneSingleSlot, fileKey?: string) =>
      base.readActiveFileDataUrl(id, slot, fileKey),
    readDiagnosticFileBuffer,
    readDiagnosticFileDataUrl,
    resolveVersionFileBuffer: base.resolveVersionFileBuffer,
    syncExport: (id: string, params: SceneSyncExportParams) => base.syncExport(id, params),
  }
}

export type SceneStore = ReturnType<typeof createSceneStore>
