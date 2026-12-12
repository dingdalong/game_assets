/**
 * Shared character domain model, slot naming helpers, immutable asset URL builder,
 * unified CharacterView contract (shared by server & browser demo mode),
 * and pipeline progress summarizer aligned with `shared/pipelines.ts`.
 */

import {
  clampProcessConfigToCapabilities,
  DIRECTIONS_8,
  type ActionFramingProfile,
  type ActionType,
  type ActionVfxMode,
  type AssetChromaSource,
  type AssetKind,
  type AssetLineageEntry,
  type CharacterBible,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type CharacterPortraitKind,
  type CharacterVariantKind,
  type ChromaKeyColor,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
  type GeminiVideoResolution,
  type MasterEntryAuditReport,
  type PixelProcessConfig,
  type QAFrameReport,
  type SpriteCalibrationAnchor,
  type SpriteSize,
  type StyleCapabilities,
  type ActionEngineMode,
} from './types.js'
import type { CharacterProgress } from './pipelines.js'

// ============================================================================
// Slot Naming (Single Source of Truth)
// ============================================================================

export type CharacterAnchorSlot = `anchor:${Direction8}`
export type CharacterActionDirSlot = `action:${string}:${Direction8}`
export type CharacterVariantSlot = `variant:${string}`
export type CharacterPortraitSlot = `portrait:${string}`
export type CharacterSingleSlot =
  | 'master'
  | CharacterPortraitSlot
  | CharacterAnchorSlot
  | CharacterActionDirSlot
  | CharacterVariantSlot

export type CharacterActionBatchSlot = `actions:${string}`
export type CharacterBatchSlot = 'anchors' | CharacterActionBatchSlot

export type CharacterSlot = CharacterSingleSlot | CharacterBatchSlot

const VALID_DIRECTION_SET = new Set<string>(DIRECTIONS_8)

export function isDirection8(value: string): value is Direction8 {
  return VALID_DIRECTION_SET.has(value)
}

export function masterSlot(): 'master' {
  return 'master'
}

export function anchorSlot(direction: Direction8): CharacterAnchorSlot {
  return `anchor:${direction}`
}

export function anchorsBatchSlot(): 'anchors' {
  return 'anchors'
}

export function actionDirSlot(actionType: ActionType, direction: Direction8): CharacterActionDirSlot {
  return `action:${actionType}:${direction}`
}

export function actionBatchSlot(actionType: ActionType): CharacterActionBatchSlot {
  return `actions:${actionType}`
}

export function variantSlot(variantId: string): CharacterVariantSlot {
  return `variant:${variantId}`
}

export function portraitSlot(portraitId: string): CharacterPortraitSlot {
  return `portrait:${portraitId}`
}

export function isCharacterBatchSlot(slot: string): slot is CharacterBatchSlot {
  return slot === 'anchors' || slot.startsWith('actions:')
}

export type ParsedCharacterSlot =
  | { kind: 'master' }
  | { kind: 'portrait'; portraitId: string }
  | { kind: 'anchors' }
  | { kind: 'anchor'; direction: Direction8 }
  | { kind: 'action_batch'; actionType: ActionType }
  | { kind: 'action_dir'; actionType: ActionType; direction: Direction8 }
  | { kind: 'variant'; variantId: string }

export function parseCharacterSlot(slot: string): ParsedCharacterSlot | null {
  if (slot === 'master') return { kind: 'master' }
  if (slot.startsWith('portrait:')) {
    const portraitId = slot.slice('portrait:'.length)
    return portraitId ? { kind: 'portrait', portraitId } : null
  }
  if (slot === 'anchors') return { kind: 'anchors' }
  if (slot.startsWith('anchor:')) {
    const dir = slot.slice('anchor:'.length)
    return isDirection8(dir) ? { kind: 'anchor', direction: dir } : null
  }
  if (slot.startsWith('actions:')) {
    const actionType = slot.slice('actions:'.length)
    return actionType ? { kind: 'action_batch', actionType } : null
  }
  if (slot.startsWith('action:')) {
    const rest = slot.slice('action:'.length)
    const lastColon = rest.lastIndexOf(':')
    if (lastColon <= 0) return null
    const actionType = rest.slice(0, lastColon)
    const dir = rest.slice(lastColon + 1)
    if (!actionType || !isDirection8(dir)) return null
    return { kind: 'action_dir', actionType, direction: dir }
  }
  if (slot.startsWith('variant:')) {
    const variantId = slot.slice('variant:'.length)
    return variantId ? { kind: 'variant', variantId } : null
  }
  return null
}

// ============================================================================
// Immutable Asset URL Builder
// ============================================================================

/**
 * Build the immutable static URL served by `server/assets/assetRoutes.ts`:
 * `/api/assets/<kind>/<id>/v/<versionId>/<relPath>?gameId=<gameId>`
 * (or `?scope=styles` for global Style Lab assets).
 */
export function buildImmutableAssetUrl(
  gameId: string | null | undefined,
  kind: AssetKind,
  id: string,
  versionId: string,
  relPath: string
): string {
  const encodedRel = relPath
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  const base = `/api/assets/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/v/${encodeURIComponent(versionId)}/${encodedRel}`
  if (gameId) {
    return `${base}?gameId=${encodeURIComponent(gameId)}`
  }
  if (kind === 'style') {
    return `${base}?scope=styles`
  }
  return base
}

// ============================================================================
// Persisted Character Record (`asset.json`)
// ============================================================================

/**
 * Per-action choreography settings + server-written hero peak frame reference.
 * Stored separately from user-edited `config`/`processConfig` so background jobs
 * and debounced UI draft commits never overwrite each other.
 */
export interface CharacterActionChoreography {
  vfxMode: ActionVfxMode
  vfxPrompt?: string
  heroDirection?: Direction8 | null
  heroPeakFrameIndex?: number | null
  /** Version ID of the hero direction strip holding the extracted peak frame */
  heroPeakVersionId?: string
  /** Relative path inside `v/<heroPeakVersionId>/` (e.g. `hero_peak.png`) */
  heroPeakFile?: string
  /** ISO timestamp when the server locked the hero peak reference frame */
  heroPeakUpdatedAt?: string
}

export type CharacterChoreographyMap = Record<ActionType, CharacterActionChoreography>

export interface CharacterRecord {
  version: 3
  id: string
  name: string
  tags: string[]
  createdAt: string
  updatedAt: string
  /** User-editable generation parameters (merged via `updateConfig`) */
  config: CharacterConfig
  /** Character design bible (editable inline before/after master generation & synced by AI jobs) */
  bible: CharacterBible | null
  /** Default/recommended chroma key color for new generations */
  chromaHex: ChromaKeyColor
  /** User-editable post-processing configuration (clamped to StyleCapabilities on write) */
  processConfig: PixelProcessConfig
  /** Pinned action tabs (always keeps `walk`, `idle`, `attack` pinned first) */
  pinnedActions: ActionType[]
  /** Per-action playback FPS */
  actionFps: Record<ActionType, number>
  /** Task-owned & per-action combat choreography + hero peak reference (isolated from config/processConfig) */
  choreography: CharacterChoreographyMap
  /** Per-action, per-direction manual pixel frame offsets */
  actionOffsets: Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
  /** Persisted AI vision & manual ruler height/pivot calibrations */
  calibrations: CharacterCalibrationMap
  /** Latest Gemini interactionId for the active master portrait */
  masterInteractionId?: string
  /** Latest master entry audit report */
  masterEntryAudit?: MasterEntryAuditReport | null
  /** Latest sprite QA report */
  lastQaReport?: QAFrameReport | null
  /** Cross-asset lineage references (e.g., composed from modular composite or forked from another character) */
  lineage?: AssetLineageEntry[]
  /** Last local engine sync metadata */
  lastSyncedAt?: string
  lastSyncedDir?: string
}

// ============================================================================
// Hydrated Views & Summaries (Shared by Server & Browser Demo Mode)
// ============================================================================

export interface CharacterMasterAssetView {
  versionId: string
  imageUrl: string
  previewUrl: string
  chromaSource: AssetChromaSource
  bakedUrl?: string
  bakedProcessHash?: string
  bakedFrameSize?: number
  createdAt: string
}

export interface CharacterAnchorAssetView {
  direction: Direction8
  versionId: string
  imageUrl: string
  previewUrl: string
  chromaSource: AssetChromaSource
  bakedUrl?: string
  bakedProcessHash?: string
  bakedFrameSize?: number
  createdAt: string
}

export interface CharacterActionDirAssetView {
  actionType: ActionType
  direction: Direction8
  versionId: string
  stripUrl: string
  previewUrl: string
  cols: number
  rows: number
  frameCount: number
  chromaSource: AssetChromaSource
  actionEngine?: ActionEngineMode
  videoResolution?: GeminiVideoResolution
  videoUrl?: string
  startNorm?: number
  periodNorm?: number
  framingProfile?: ActionFramingProfile
  bakedUrl?: string
  bakedProcessHash?: string
  bakedFrameSize?: number
  /** 0-based frame index -> immutable URL for manually edited frame override PNG */
  overrideUrls: Record<number, string>
  createdAt: string
}

export interface CharacterPortraitView {
  id: string
  versionId: string
  kind: CharacterPortraitKind
  label: string
  prompt: string
  imageUrl: string
  previewUrl: string
  chromaSource: AssetChromaSource
  createdAt: string
}

export interface CharacterVariantView {
  id: string
  versionId: string
  kind: CharacterVariantKind
  label: string
  prompt: string
  imageUrl: string
  chromaSource: AssetChromaSource
  createdAt: string
}

export interface CharacterActiveVersionMap {
  master?: string
  portraits?: Record<string, string>
  anchorsBatch?: string
  anchors: Partial<Record<Direction8, string>>
  actionBatches: Record<ActionType, string>
  actionDirs: Record<ActionType, Partial<Record<Direction8, string>>>
}

export interface CharacterVersionInfo {
  id: string
  slot: CharacterSlot
  number: number
  label: string
  createdAt: string
  starred: boolean
  isActive: boolean
  jobId?: string
  chromaSource?: AssetChromaSource
  previewUrl?: string
  imageUrl?: string
  videoUrl?: string
  bakedUrl?: string
  bakedProcessHash?: string
  bakedFrameSize?: number
  cols?: number
  rows?: number
  frameCount?: number
  actionEngine?: ActionEngineMode
  videoResolution?: GeminiVideoResolution
  startNorm?: number
  periodNorm?: number
  hasVideo?: boolean
  /** Present on batch versions: member slot -> member versionId */
  members?: Record<string, string>
  /** Directions covered by this single directional version or batch */
  directions?: Direction8[]
  /** Present on `variant:<id>` versions */
  variantId?: string
  variantKind?: CharacterVariantKind
  variantPrompt?: string
  /** Present on `portrait:<id>` versions */
  portraitId?: string
  portraitKind?: CharacterPortraitKind
  portraitPrompt?: string
}

export interface CharacterView {
  id: string
  name: string
  tags: string[]
  createdAt: string
  updatedAt: string
  /** True when constructed locally in pure-browser demo mode (`/demo/character/*`) */
  isDemo?: boolean
  config: CharacterConfig
  bible: CharacterBible | null
  chromaHex: ChromaKeyColor
  processConfig: PixelProcessConfig
  pinnedActions: ActionType[]
  actionFps: Record<ActionType, number>
  choreography: CharacterChoreographyMap
  actionOffsets: Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
  calibrations: CharacterCalibrationMap
  masterInteractionId?: string
  masterEntryAudit: MasterEntryAuditReport | null
  lastQaReport: QAFrameReport | null
  lineage: AssetLineageEntry[]
  lastSyncedAt?: string
  lastSyncedDir?: string
  /** Resolved pipeline progress matching `shared/pipelines.ts` */
  progress: CharacterProgress
  /** Active master portrait asset (null before Step 3 completes) */
  master: CharacterMasterAssetView | null
  /** Optional high-resolution character portraits (full-body / bust / dialogue expressions) */
  portraits: CharacterPortraitView[]
  /** Active per-direction anchor assets */
  anchors: Partial<Record<Direction8, CharacterAnchorAssetView>>
  /** Active per-action, per-direction strip assets */
  actions: Record<ActionType, Partial<Record<Direction8, CharacterActionDirAssetView>>>
  /** Saved character master portrait variants (expressions & palette swaps) */
  variants: CharacterVariantView[]
  /** Active version pointer map */
  activeVersions: CharacterActiveVersionMap
  /** Complete list of stored versions and batches (newest first) */
  versions: CharacterVersionInfo[]
}

export interface CharacterSummary {
  id: string
  name: string
  tags: string[]
  createdAt: string
  updatedAt: string
  spriteSize: SpriteSize
  directionMode: DirectionMode
  stylePackId?: string | null
  hasModularRecipe?: boolean
  progress: CharacterProgress
  actionCounts: Record<string, number>
  versionCount: number
  previewUrl?: string
  masterUrl?: string
  portraitUrl?: string
  lastSyncedAt?: string
  lastSyncedDir?: string
}

// ============================================================================
// Default Process Config Helper
// ============================================================================

export function createDefaultCharacterProcessConfig(
  capabilities?: StyleCapabilities | null,
  defaultSpriteSize?: SpriteSize
): PixelProcessConfig {
  const isPixel = capabilities ? capabilities.outputMode === 'pixel' : false
  const targetSize =
    defaultSpriteSize ??
    (capabilities?.allowedSpriteSizes?.[0] ?? (isPixel ? 96 : 256))
  const base: PixelProcessConfig = {
    outputMode: isPixel ? 'pixel' : 'hd_smooth',
    removeBackground: true,
    chromaHex: 'auto',
    chromaTolerance: 90,
    despillStrength: 70,
    matchAnchorColorDirs: {},
    quantizeToGrid: isPixel,
    targetSize,
    sampleMethod: 'majority',
    lockGlobalPalette: isPixel,
    maxColors: isPixel ? 32 : 64,
    alignFeetBaseline: true,
    verticalAlignMode: 'auto',
    footMarginPx: 4,
    addOutline: false,
    outlineColor: '#14141F',
  }
  return capabilities
    ? clampProcessConfigToCapabilities(base, capabilities, defaultSpriteSize)
    : base
}

// ============================================================================
// Pipeline Progress Summarizer
// ============================================================================

export interface CharacterProgressExtras {
  activeSlots?: Record<string, string | undefined>
  hasOverrides?: boolean
}

function isCharacterView(source: CharacterView | CharacterRecord): source is CharacterView {
  return 'master' in source && 'anchors' in source && 'actions' in source
}

function hasAnyCalibration(cal?: CharacterCalibrationMap | null): boolean {
  if (!cal) return false
  if (cal.master) return true
  if (Object.values(cal.anchors || {}).some(Boolean)) return true
  for (const dirMap of Object.values(cal.actions || {})) {
    if (Object.values(dirMap || {}).some(Boolean)) return true
  }
  return false
}

function hasAnyNonZeroOffset(
  offsets?: Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>> | null
): boolean {
  if (!offsets) return false
  for (const dirMap of Object.values(offsets)) {
    for (const list of Object.values(dirMap || {})) {
      if (Array.isArray(list) && list.some((o) => o && (o.dx !== 0 || o.dy !== 0))) {
        return true
      }
    }
  }
  return false
}

/**
 * Compute `CharacterProgress` (matching `shared/pipelines.ts` `CHARACTER_STEPS`)
 * from either a hydrated `CharacterView` or a persisted `CharacterRecord` + active version slots.
 */
export function summarizeCharacterProgress(
  source: CharacterView | CharacterRecord,
  extras?: CharacterProgressExtras
): CharacterProgress {
  let hasMaster = false
  let hasPortrait = false
  let hasAnchors = false
  let hasActions = false
  let hasOverrides = Boolean(extras?.hasOverrides)
  const hasBible = Boolean(source.bible || source.config?.prompt?.trim())

  if (isCharacterView(source)) {
    hasMaster = Boolean(source.master)
    hasPortrait = Array.isArray(source.portraits) && source.portraits.length > 0
    hasAnchors =
      Boolean(source.activeVersions?.anchorsBatch) ||
      DIRECTIONS_8.some((d) => d !== 'S' && Boolean(source.anchors?.[d]))
    hasActions = Object.values(source.actions || {}).some(
      (dirMap) => Object.keys(dirMap || {}).length > 0
    )
    if (!hasOverrides) {
      for (const dirMap of Object.values(source.actions || {})) {
        for (const strip of Object.values(dirMap || {})) {
          if (strip && Object.keys(strip.overrideUrls || {}).length > 0) {
            hasOverrides = true
            break
          }
        }
        if (hasOverrides) break
      }
    }
  } else if (extras?.activeSlots) {
    const slots = extras.activeSlots
    hasMaster = Boolean(slots.master)
    hasPortrait = Object.entries(slots).some(
      ([slot, verId]) => Boolean(verId) && slot.startsWith('portrait:')
    )
    hasAnchors =
      Boolean(slots.anchors) ||
      DIRECTIONS_8.some((d) => d !== 'S' && Boolean(slots[anchorSlot(d)]))
    hasActions = Object.entries(slots).some(
      ([slot, verId]) => Boolean(verId) && (slot.startsWith('action:') || slot.startsWith('actions:'))
    )
  }

  const hasRefined =
    hasAnyCalibration(source.calibrations) ||
    hasAnyNonZeroOffset(source.actionOffsets) ||
    hasOverrides ||
    Boolean(source.lastQaReport)

  const hasExported = Boolean(source.lastSyncedAt)

  return {
    hasBible,
    hasPortrait,
    hasMaster,
    hasAnchors,
    hasActions,
    hasRefined,
    hasExported,
  }
}
