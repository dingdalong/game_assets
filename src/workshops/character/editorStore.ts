import { create } from 'zustand'
import type {
  ActionType,
  CharacterBible,
  CharacterCalibrationMap,
  CharacterConfig,
  Direction8,
  FrameOffset,
  PixelProcessConfig,
  SpriteCalibrationAnchor,
} from '@shared/types'
import type { PixelBuffer } from '@shared/pixelCore'
import { DEFAULT_CHARACTER_CONFIG, DEFAULT_CHARACTER_PROCESS_CONFIG } from './constants'

export type RefineToolId = 'ruler' | 'pixel' | 'trimmer'
export type RefineTargetKind = 'master' | 'anchor' | 'action'

export interface PendingFrameOverride {
  actionType: ActionType
  direction: Direction8
  frameIndex: number
  /** `null` explicitly resets the server-side override */
  buffer: PixelBuffer | null
}

export interface CharacterDraftSnapshot {
  characterId: string | null
  name: string
  config: CharacterConfig
  processConfig: PixelProcessConfig
  bible: CharacterBible | null
  pinnedActions: ActionType[]
  actionFps: Record<string, number>
  calibrations: CharacterCalibrationMap
  actionOffsets: Record<string, Partial<Record<Direction8, FrameOffset[]>>>
}

export interface CharacterDraftPatch {
  name?: string
  config?: Partial<CharacterConfig>
  processConfig?: Partial<PixelProcessConfig>
  bible?: CharacterBible | null
  pinnedActions?: ActionType[]
  actionFps?: Record<string, number>
  calibrations?: CharacterCalibrationMap
  actionOffsets?: Record<string, Partial<Record<Direction8, FrameOffset[]>>>
}

function stableJsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

/**
 * Compute a sparse patch containing ONLY fields that changed relative to the committed server
 * baseline, preventing unrelated fields (or server-side job fields like `choreography`) from
 * ever being overwritten by a draft flush.
 */
export function computeCharacterDraftPatch(
  base: CharacterDraftSnapshot | null,
  draft: CharacterDraftSnapshot
): CharacterDraftPatch | null {
  if (!base || base.characterId !== draft.characterId) return null
  const patch: CharacterDraftPatch = {}
  let hasChanges = false

  if (draft.name !== base.name) {
    patch.name = draft.name
    hasChanges = true
  }

  const configDiff: Partial<CharacterConfig> = {}
  let configChanged = false
  const configKeys = new Set([
    ...Object.keys(base.config),
    ...Object.keys(draft.config),
  ]) as Set<keyof CharacterConfig>
  for (const key of configKeys) {
    if (!stableJsonEqual(base.config[key], draft.config[key])) {
      ;(configDiff as Record<string, unknown>)[key] = draft.config[key]
      configChanged = true
    }
  }
  if (configChanged) {
    patch.config = configDiff
    hasChanges = true
  }

  const processDiff: Partial<PixelProcessConfig> = {}
  let processChanged = false
  const processKeys = new Set([
    ...Object.keys(base.processConfig),
    ...Object.keys(draft.processConfig),
  ]) as Set<keyof PixelProcessConfig>
  for (const key of processKeys) {
    if (!stableJsonEqual(base.processConfig[key], draft.processConfig[key])) {
      ;(processDiff as Record<string, unknown>)[key] = draft.processConfig[key]
      processChanged = true
    }
  }
  if (processChanged) {
    patch.processConfig = processDiff
    hasChanges = true
  }

  if (!stableJsonEqual(base.bible, draft.bible)) {
    patch.bible = draft.bible
    hasChanges = true
  }

  if (!stableJsonEqual(base.pinnedActions, draft.pinnedActions)) {
    patch.pinnedActions = draft.pinnedActions
    hasChanges = true
  }

  if (!stableJsonEqual(base.actionFps, draft.actionFps)) {
    patch.actionFps = draft.actionFps
    hasChanges = true
  }

  if (!stableJsonEqual(base.calibrations, draft.calibrations)) {
    patch.calibrations = draft.calibrations
    hasChanges = true
  }

  if (!stableJsonEqual(base.actionOffsets, draft.actionOffsets)) {
    patch.actionOffsets = draft.actionOffsets
    hasChanges = true
  }

  return hasChanges ? patch : null
}

export interface CharacterEditorState {
  /** Currently hydrated character ID (or `'demo:<presetId>'` in demo mode) */
  characterId: string | null
  /** Last committed server snapshot used to compute minimal patch diffs */
  committed: CharacterDraftSnapshot | null
  /** Live local draft fields */
  name: string
  config: CharacterConfig
  processConfig: PixelProcessConfig
  bible: CharacterBible | null
  pinnedActions: ActionType[]
  actionFps: Record<string, number>
  calibrations: CharacterCalibrationMap
  actionOffsets: Record<string, Partial<Record<Direction8, FrameOffset[]>>>
  /** Local pixel overrides not yet persisted (key: `${action}:${dir}:${frameIdx}`) */
  pendingFrameOverrides: Record<string, PendingFrameOverride>
  /** Ephemeral client selection inside the character workshop (never stores route/game/step!) */
  activeAction: ActionType
  activeDirection: Direction8
  activeFrameIndex: number
  refineTool: RefineToolId
  refineTargetKind: RefineTargetKind
  /** Monotonic revision incremented on every local draft mutation to drive 600ms debounced autosave */
  draftRevision: number
  /** Save indicator for subtle status readout */
  saveStatus: 'idle' | 'dirty' | 'saving' | 'saved' | 'error'
  lastSavedAt: string | null

  hydrateFromSnapshot: (
    snapshot: CharacterDraftSnapshot,
    opts?: { force?: boolean; preferredAction?: ActionType | null }
  ) => void
  markCommitted: (nextCommitted?: Partial<CharacterDraftSnapshot>) => void
  setName: (name: string) => void
  patchConfig: (patch: Partial<CharacterConfig>) => void
  setConfig: (next: CharacterConfig) => void
  setProcessConfig: (next: PixelProcessConfig) => void
  setBible: (next: CharacterBible | null) => void
  setPinnedActions: (actions: ActionType[]) => void
  setActionFps: (action: ActionType, fps: number) => void
  setMasterCalibration: (cal: SpriteCalibrationAnchor | null) => void
  setAnchorCalibration: (dir: Direction8, cal: SpriteCalibrationAnchor | null) => void
  setActionCalibration: (
    action: ActionType,
    dir: Direction8,
    cal: SpriteCalibrationAnchor | null
  ) => void
  setFrameOffset: (
    action: ActionType,
    dir: Direction8,
    frameIndex: number,
    offset: FrameOffset
  ) => void
  queueFrameOverride: (override: PendingFrameOverride) => void
  clearFrameOverride: (action: ActionType, dir: Direction8, frameIndex: number) => void
  clearAllPendingOverrides: () => void
  setActiveAction: (action: ActionType) => void
  setActiveDirection: (dir: Direction8) => void
  setActiveFrameIndex: (idx: number) => void
  setRefineSelection: (opts: {
    tool?: RefineToolId
    targetKind?: RefineTargetKind
    action?: ActionType
    direction?: Direction8
    frameIndex?: number
  }) => void
  setSaveStatus: (status: 'idle' | 'dirty' | 'saving' | 'saved' | 'error', savedAt?: string) => void
  reset: () => void
}

const EMPTY_CALIBRATIONS: CharacterCalibrationMap = {
  master: undefined,
  anchors: {},
  actions: {},
}

function getDraftSnapshotFromState(state: CharacterEditorState): CharacterDraftSnapshot {
  return {
    characterId: state.characterId,
    name: state.name,
    config: state.config,
    processConfig: state.processConfig,
    bible: state.bible,
    pinnedActions: state.pinnedActions,
    actionFps: state.actionFps,
    calibrations: state.calibrations,
    actionOffsets: state.actionOffsets,
  }
}

export function selectDraftPatch(state: CharacterEditorState): CharacterDraftPatch | null {
  return computeCharacterDraftPatch(state.committed, getDraftSnapshotFromState(state))
}

/**
 * Pure client editing draft store for the Character Workshop (zustand v5).
 * Holds ONLY editable drafts, pending pixel/ruler/offset mutations, and intra-workshop selection
 * (`activeAction`, `activeDirection`, `activeFrameIndex`, refine tool). Never stores routing state.
 */
export const useCharacterEditorStore = create<CharacterEditorState>()((set) => ({
  characterId: null,
  committed: null,
  name: '',
  config: { ...DEFAULT_CHARACTER_CONFIG },
  processConfig: { ...DEFAULT_CHARACTER_PROCESS_CONFIG },
  bible: null,
  pinnedActions: ['walk', 'idle', 'attack'],
  actionFps: { walk: 10, idle: 6, attack: 12 },
  calibrations: { ...EMPTY_CALIBRATIONS, anchors: {}, actions: {} },
  actionOffsets: {},
  pendingFrameOverrides: {},
  activeAction: 'walk',
  activeDirection: 'S',
  activeFrameIndex: 0,
  refineTool: 'ruler',
  refineTargetKind: 'master',
  draftRevision: 0,
  saveStatus: 'idle',
  lastSavedAt: null,

  hydrateFromSnapshot: (snapshot, opts) =>
    set((state) => {
      const sameChar = state.characterId === snapshot.characterId
      const isDirty = sameChar && Boolean(selectDraftPatch(state))
      if (sameChar && isDirty && !opts?.force) {
        // Keep user's unsaved edits intact while updating the committed baseline only for untouched fields
        return state
      }
      const nextPinned =
        snapshot.pinnedActions.length > 0 ? snapshot.pinnedActions : ['walk', 'idle', 'attack']
      const preferred = opts?.preferredAction
      const nextActiveAction =
        preferred && (nextPinned.includes(preferred) || preferred.trim().length > 0)
          ? preferred
          : sameChar
            ? nextPinned.includes(state.activeAction)
              ? state.activeAction
              : nextPinned[0]
            : 'walk'
      return {
        characterId: snapshot.characterId,
        committed: snapshot,
        name: snapshot.name,
        config: snapshot.config,
        processConfig: snapshot.processConfig,
        bible: snapshot.bible,
        pinnedActions: nextPinned,
        actionFps: snapshot.actionFps,
        calibrations: snapshot.calibrations,
        actionOffsets: snapshot.actionOffsets,
        pendingFrameOverrides: sameChar ? state.pendingFrameOverrides : {},
        activeAction: nextActiveAction,
        activeDirection: sameChar ? state.activeDirection : 'S',
        activeFrameIndex: sameChar ? state.activeFrameIndex : 0,
        saveStatus: 'idle',
      }
    }),

  markCommitted: (nextCommitted) =>
    set((state) => {
      const base = getDraftSnapshotFromState(state)
      const merged: CharacterDraftSnapshot = nextCommitted
        ? { ...base, ...nextCommitted }
        : base
      return {
        committed: merged,
        saveStatus: 'saved',
        lastSavedAt: new Date().toISOString(),
      }
    }),

  setName: (name) =>
    set((state) => ({
      name,
      draftRevision: state.draftRevision + 1,
      saveStatus: 'dirty',
    })),

  patchConfig: (patch) =>
    set((state) => ({
      config: { ...state.config, ...patch },
      draftRevision: state.draftRevision + 1,
      saveStatus: 'dirty',
    })),

  setConfig: (config) =>
    set((state) => ({
      config,
      draftRevision: state.draftRevision + 1,
      saveStatus: 'dirty',
    })),

  setProcessConfig: (processConfig) =>
    set((state) => ({
      processConfig,
      draftRevision: state.draftRevision + 1,
      saveStatus: 'dirty',
    })),

  setBible: (bible) =>
    set((state) => ({
      bible,
      draftRevision: state.draftRevision + 1,
      saveStatus: 'dirty',
    })),

  setPinnedActions: (pinnedActions) =>
    set((state) => ({
      pinnedActions,
      draftRevision: state.draftRevision + 1,
      saveStatus: 'dirty',
    })),

  setActionFps: (action, fps) =>
    set((state) => ({
      actionFps: { ...state.actionFps, [action]: fps },
      draftRevision: state.draftRevision + 1,
      saveStatus: 'dirty',
    })),

  setMasterCalibration: (cal) =>
    set((state) => ({
      calibrations: {
        ...state.calibrations,
        master: cal ?? undefined,
      },
      draftRevision: state.draftRevision + 1,
      saveStatus: 'dirty',
    })),

  setAnchorCalibration: (dir, cal) =>
    set((state) => {
      const nextAnchors = { ...state.calibrations.anchors }
      if (cal) nextAnchors[dir] = cal
      else delete nextAnchors[dir]
      return {
        calibrations: {
          ...state.calibrations,
          anchors: nextAnchors,
        },
        draftRevision: state.draftRevision + 1,
        saveStatus: 'dirty',
      }
    }),

  setActionCalibration: (action, dir, cal) =>
    set((state) => {
      const prevAct = { ...(state.calibrations.actions[action] || {}) }
      if (cal) prevAct[dir] = cal
      else delete prevAct[dir]
      return {
        calibrations: {
          ...state.calibrations,
          actions: {
            ...state.calibrations.actions,
            [action]: prevAct,
          },
        },
        draftRevision: state.draftRevision + 1,
        saveStatus: 'dirty',
      }
    }),

  setFrameOffset: (action, dir, frameIndex, offset) =>
    set((state) => {
      const prevAct = { ...(state.actionOffsets[action] || {}) }
      const prevArr = [...(prevAct[dir] || [])]
      while (prevArr.length <= frameIndex) {
        prevArr.push({ dx: 0, dy: 0 })
      }
      prevArr[frameIndex] = offset
      prevAct[dir] = prevArr
      return {
        actionOffsets: {
          ...state.actionOffsets,
          [action]: prevAct,
        },
        draftRevision: state.draftRevision + 1,
        saveStatus: 'dirty',
      }
    }),

  queueFrameOverride: (override) =>
    set((state) => {
      const key = `${override.actionType}:${override.direction}:${override.frameIndex}`
      return {
        pendingFrameOverrides: {
          ...state.pendingFrameOverrides,
          [key]: override,
        },
        draftRevision: state.draftRevision + 1,
        saveStatus: 'dirty',
      }
    }),

  clearFrameOverride: (action, dir, frameIndex) =>
    set((state) => {
      const key = `${action}:${dir}:${frameIndex}`
      if (!(key in state.pendingFrameOverrides)) return state
      const next = { ...state.pendingFrameOverrides }
      delete next[key]
      return { pendingFrameOverrides: next }
    }),

  clearAllPendingOverrides: () => set({ pendingFrameOverrides: {} }),

  setActiveAction: (activeAction) => set({ activeAction, activeFrameIndex: 0 }),
  setActiveDirection: (activeDirection) => set({ activeDirection }),
  setActiveFrameIndex: (activeFrameIndex) => set({ activeFrameIndex }),

  setRefineSelection: (opts) =>
    set((state) => ({
      refineTool: opts.tool ?? state.refineTool,
      refineTargetKind: opts.targetKind ?? state.refineTargetKind,
      activeAction: opts.action ?? state.activeAction,
      activeDirection: opts.direction ?? state.activeDirection,
      activeFrameIndex: opts.frameIndex ?? state.activeFrameIndex,
    })),

  setSaveStatus: (saveStatus, savedAt) =>
    set((state) => ({
      saveStatus,
      lastSavedAt: savedAt ?? state.lastSavedAt,
    })),

  reset: () =>
    set({
      characterId: null,
      committed: null,
      name: '',
      config: { ...DEFAULT_CHARACTER_CONFIG },
      processConfig: { ...DEFAULT_CHARACTER_PROCESS_CONFIG },
      bible: null,
      pinnedActions: ['walk', 'idle', 'attack'],
      actionFps: { walk: 10, idle: 6, attack: 12 },
      calibrations: { master: undefined, anchors: {}, actions: {} },
      actionOffsets: {},
      pendingFrameOverrides: {},
      activeAction: 'walk',
      activeDirection: 'S',
      activeFrameIndex: 0,
      refineTool: 'ruler',
      refineTargetKind: 'master',
      draftRevision: 0,
      saveStatus: 'idle',
      lastSavedAt: null,
    }),
}))
