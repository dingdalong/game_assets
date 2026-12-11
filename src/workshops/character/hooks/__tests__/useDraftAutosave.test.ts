import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { createPixelBuffer } from '@shared/pixelCore'
import {
  DEFAULT_CHARACTER_CONFIG,
  DEFAULT_CHARACTER_PROCESS_CONFIG,
  createEmptyBible,
} from '../../constants'
import {
  selectDraftPatch,
  useCharacterEditorStore,
  type CharacterDraftSnapshot,
  type PendingFrameOverride,
} from '../../editorStore'
import {
  buildDraftKeepalivePayload,
  executeCharacterDraftFlush,
} from '../useDraftAutosave'

function makeSnapshot(characterId: string, name: string): CharacterDraftSnapshot {
  return {
    characterId,
    name,
    config: { ...DEFAULT_CHARACTER_CONFIG },
    processConfig: { ...DEFAULT_CHARACTER_PROCESS_CONFIG },
    bible: createEmptyBible(name),
    pinnedActions: ['walk', 'idle', 'attack'],
    actionFps: { walk: 10, idle: 6, attack: 12 },
    calibrations: { master: undefined, anchors: {}, actions: {} },
    actionOffsets: {},
  }
}

describe('useDraftAutosave regression guards', () => {
  beforeEach(() => {
    useCharacterEditorStore.getState().reset()
  })

  it('only clears pendingFrameOverrides when characterId and entry reference still match', async () => {
    const queryClient = new QueryClient()
    const inFlightRef = { current: null as Promise<void> | null }

    const snapA = makeSnapshot('char_A', '骑士 A')
    useCharacterEditorStore.getState().hydrateFromSnapshot(snapA, { force: true })

    const buf1 = createPixelBuffer(8, 8)
    const buf2 = createPixelBuffer(8, 8)
    const ov1: PendingFrameOverride = {
      actionType: 'walk',
      direction: 'S',
      frameIndex: 0,
      buffer: buf1,
    }
    const ov2: PendingFrameOverride = {
      actionType: 'walk',
      direction: 'S',
      frameIndex: 0,
      buffer: buf2,
    }
    useCharacterEditorStore.getState().queueFrameOverride(ov1)

    let resolveCommit!: () => void
    const commitGate = new Promise<void>((r) => {
      resolveCommit = r
    })

    const flushPromise = executeCharacterDraftFlush({
      queryClient,
      activeTarget: { gameId: 'game_1', characterId: 'char_A', demoMode: false },
      inFlightRef,
      deps: {
        encodePng: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
        upload: vi.fn(async () => ({
          uploadId: 'up_ov_1',
          scope: { kind: 'game' as const, gameId: 'game_1' },
          mimeType: 'image/png',
          extension: '.png',
          sizeBytes: 3,
          createdAt: '2026-12-11T00:00:00.000Z',
        })),
        commitFrameOverride: vi.fn(async () => {
          await commitGate
          return null
        }),
      },
    })

    // While upload/commit is still in-flight, user paints a NEW edit on the same frame!
    useCharacterEditorStore.getState().queueFrameOverride(ov2)
    resolveCommit()
    await flushPromise

    // The newer ov2 MUST NOT be cleared by the older flush completing!
    expect(useCharacterEditorStore.getState().pendingFrameOverrides['walk:S:0']).toBe(ov2)

    // Flushing again with no concurrent edit DOES clear ov2 cleanly
    await executeCharacterDraftFlush({
      queryClient,
      activeTarget: { gameId: 'game_1', characterId: 'char_A', demoMode: false },
      inFlightRef,
      deps: {
        encodePng: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
        upload: vi.fn(async () => ({
          uploadId: 'up_ov_2',
          scope: { kind: 'game' as const, gameId: 'game_1' },
          mimeType: 'image/png',
          extension: '.png',
          sizeBytes: 3,
          createdAt: '2026-12-11T00:00:00.000Z',
        })),
        commitFrameOverride: vi.fn(async () => null),
      },
    })
    expect(useCharacterEditorStore.getState().pendingFrameOverrides['walk:S:0']).toBeUndefined()
  })

  it('does not clear another character pendingFrameOverrides if user switched mid-upload', async () => {
    const queryClient = new QueryClient()
    const inFlightRef = { current: null as Promise<void> | null }

    useCharacterEditorStore.getState().hydrateFromSnapshot(makeSnapshot('char_A', '骑士 A'), { force: true })
    const ovA: PendingFrameOverride = {
      actionType: 'walk',
      direction: 'S',
      frameIndex: 0,
      buffer: null,
    }
    useCharacterEditorStore.getState().queueFrameOverride(ovA)

    let resolveCommit!: () => void
    const commitGate = new Promise<void>((r) => {
      resolveCommit = r
    })

    const flushPromise = executeCharacterDraftFlush({
      queryClient,
      activeTarget: { gameId: 'game_1', characterId: 'char_A', demoMode: false },
      inFlightRef,
      deps: {
        commitFrameOverride: vi.fn(async () => {
          await commitGate
          return null
        }),
      },
    })

    // User switches to char_B and queues an override on the same key
    useCharacterEditorStore.getState().hydrateFromSnapshot(makeSnapshot('char_B', '法师 B'), { force: true })
    const ovB: PendingFrameOverride = {
      actionType: 'walk',
      direction: 'S',
      frameIndex: 0,
      buffer: createPixelBuffer(4, 4),
    }
    useCharacterEditorStore.getState().queueFrameOverride(ovB)

    resolveCommit()
    await flushPromise

    expect(useCharacterEditorStore.getState().characterId).toBe('char_B')
    expect(useCharacterEditorStore.getState().pendingFrameOverrides['walk:S:0']).toBe(ovB)
  })

  it('flushes outgoing real character edits when explicit target is provided even after activeTarget enters demoMode', async () => {
    const queryClient = new QueryClient()
    const inFlightRef = { current: null as Promise<void> | null }

    useCharacterEditorStore.getState().hydrateFromSnapshot(makeSnapshot('char_real', '旧名'), { force: true })
    useCharacterEditorStore.getState().setName('圣焰主角')

    const updateConfig = vi.fn(async () => null)

    // Without explicit target in demoMode -> skips safely
    await executeCharacterDraftFlush({
      queryClient,
      activeTarget: { gameId: null, characterId: null, demoMode: true },
      inFlightRef,
      deps: { updateConfig },
    })
    expect(updateConfig).not.toHaveBeenCalled()

    // With explicit outgoing (boundGameId, boundCharId) during real -> demo transition -> MUST flush!
    await executeCharacterDraftFlush({
      queryClient,
      activeTarget: { gameId: null, characterId: null, demoMode: true },
      inFlightRef,
      overrideGameId: 'game_real_1',
      overrideCharId: 'char_real',
      deps: { updateConfig },
    })
    expect(updateConfig).toHaveBeenCalledTimes(1)
    expect(updateConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        gameId: 'game_real_1',
        id: 'char_real',
        name: '圣焰主角',
      })
    )
  })

  it('includes bible, calibrations, and actionOffsets in pagehide keepalive flush payload', () => {
    const base = makeSnapshot('char_1', '圣焰女武神')
    useCharacterEditorStore.getState().hydrateFromSnapshot(base, { force: true })

    useCharacterEditorStore.getState().setBible({
      ...base.bible!,
      outfitDetails: '星辉金甲与绯红披风',
    })
    useCharacterEditorStore.getState().setMasterCalibration({
      coreTopNorm: 0.12,
      coreBottomNorm: 0.91,
      pivotXNorm: 0.5,
      source: 'manual',
      updatedAt: '2026-12-11T12:00:00.000Z',
    })
    useCharacterEditorStore.getState().setFrameOffset('walk', 'E', 2, { dx: 3, dy: -2 })

    const patch = selectDraftPatch(useCharacterEditorStore.getState())
    const payload = buildDraftKeepalivePayload('game_1', patch)

    expect(payload).not.toBeNull()
    expect(payload).toMatchObject({
      gameId: 'game_1',
      bible: expect.objectContaining({ outfitDetails: '星辉金甲与绯红披风' }),
      calibrations: expect.objectContaining({
        master: expect.objectContaining({ coreTopNorm: 0.12, coreBottomNorm: 0.91 }),
      }),
      actionOffsets: {
        walk: {
          E: [
            { dx: 0, dy: 0 },
            { dx: 0, dy: 0 },
            { dx: 3, dy: -2 },
          ],
        },
      },
    })
  })
})
