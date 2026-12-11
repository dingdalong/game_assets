import { create } from 'zustand'
import type {
  ActionType,
  CharacterBible,
  CharacterCalibrationMap,
  CharacterConfig,
  Direction8,
  FrameOffset,
  MasterEntryAuditReport,
  PixelProcessConfig,
  QAFrameReport,
} from '@shared/types'
import type { PixelBuffer } from '@shared/pixelCore'
import { DEMO_PRESETS } from '@/lib/demoSprites'

export interface DemoLocalEdits {
  name?: string
  config?: CharacterConfig
  processConfig?: PixelProcessConfig
  bible?: CharacterBible | null
  actionFps?: Record<string, number>
  calibrations?: CharacterCalibrationMap
  actionOffsets?: Record<string, Partial<Record<Direction8, FrameOffset[]>>>
  /** Manual pixel overrides per `${action}:${dir}:${frameIndex}` kept purely in browser memory */
  frameOverrides: Record<string, PixelBuffer>
  masterEntryAudit?: MasterEntryAuditReport | null
  lastQaReport?: QAFrameReport | null
}

export interface DemoStoreState {
  activePresetId: string
  /** Pure-browser in-memory edits keyed by presetId (never persisted to disk/server) */
  editsByPreset: Record<string, DemoLocalEdits>

  selectPreset: (presetId: string) => void
  patchEdits: (presetId: string, updater: (prev: DemoLocalEdits) => DemoLocalEdits) => void
  setFrameOverride: (
    presetId: string,
    action: ActionType,
    dir: Direction8,
    frameIdx: number,
    buffer: PixelBuffer | null
  ) => void
  resetPresetEdits: (presetId: string) => void
  resetAll: () => void
}

function emptyEdits(): DemoLocalEdits {
  return {
    frameOverrides: {},
  }
}

/**
 * Pure-browser Zustand v5 store for `/demo/character/*`.
 * Keeps local post-process tweaks, manual pixel edits, ruler calibrations, offsets, and
 * demo preset selection strictly in memory without ever hitting backend save APIs.
 */
export const useDemoStore = create<DemoStoreState>()((set) => ({
  activePresetId: DEMO_PRESETS[0].id,
  editsByPreset: {},

  selectPreset: (presetId) => {
    const valid = DEMO_PRESETS.some((p) => p.id === presetId) ? presetId : DEMO_PRESETS[0].id
    set({ activePresetId: valid })
  },

  patchEdits: (presetId, updater) =>
    set((state) => {
      const prev = state.editsByPreset[presetId] ?? emptyEdits()
      return {
        editsByPreset: {
          ...state.editsByPreset,
          [presetId]: updater(prev),
        },
      }
    }),

  setFrameOverride: (presetId, action, dir, frameIdx, buffer) =>
    set((state) => {
      const prev = state.editsByPreset[presetId] ?? emptyEdits()
      const key = `${action}:${dir}:${frameIdx}`
      const nextOverrides = { ...prev.frameOverrides }
      if (buffer) nextOverrides[key] = buffer
      else delete nextOverrides[key]
      return {
        editsByPreset: {
          ...state.editsByPreset,
          [presetId]: {
            ...prev,
            frameOverrides: nextOverrides,
          },
        },
      }
    }),

  resetPresetEdits: (presetId) =>
    set((state) => {
      const next = { ...state.editsByPreset }
      delete next[presetId]
      return { editsByPreset: next }
    }),

  resetAll: () =>
    set({
      activePresetId: DEMO_PRESETS[0].id,
      editsByPreset: {},
    }),
}))
