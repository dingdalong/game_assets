import { useCallback, useEffect, useRef } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { Direction8 } from '@shared/types'
import type { CharacterView } from '@shared/character'
import { trpc, trpcClient } from '@/app/trpc'
import { uploadFile } from '@/app/uploadFile'
import { pixelBufferToPngBlob } from '@/lib/exporters'
import {
  selectDraftPatch,
  useCharacterEditorStore,
  type CharacterDraftPatch,
  type CharacterDraftSnapshot,
  type PendingFrameOverride,
} from '../editorStore'

const AUTOSAVE_DEBOUNCE_MS = 600

function stableEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

export interface UseDraftAutosaveResult {
  saveStatus: 'idle' | 'dirty' | 'saving' | 'saved' | 'error'
  lastSavedAt: string | null
  flushNow: (overrideGameId?: string | null, overrideCharId?: string | null) => Promise<void>
}

export interface DraftFlushActiveTarget {
  gameId: string | null
  characterId: string | null
  demoMode: boolean
}

export interface DraftFlushDeps {
  updateConfig: (
    input: Parameters<typeof trpcClient.character.updateConfig.mutate>[0]
  ) => Promise<CharacterView | null>
  updateBible: (
    input: Parameters<typeof trpcClient.character.updateBible.mutate>[0]
  ) => Promise<CharacterView | null>
  updateRuler: (
    input: Parameters<typeof trpcClient.character.updateRuler.mutate>[0]
  ) => Promise<CharacterView | null>
  updateOffsets: (
    input: Parameters<typeof trpcClient.character.updateOffsets.mutate>[0]
  ) => Promise<CharacterView | null>
  commitFrameOverride: (
    input: Parameters<typeof trpcClient.character.commitFrameOverride.mutate>[0]
  ) => Promise<CharacterView | null>
  upload: typeof uploadFile
  encodePng: typeof pixelBufferToPngBlob
}

const DEFAULT_DRAFT_FLUSH_DEPS: DraftFlushDeps = {
  updateConfig: (input) => trpcClient.character.updateConfig.mutate(input),
  updateBible: (input) => trpcClient.character.updateBible.mutate(input),
  updateRuler: (input) => trpcClient.character.updateRuler.mutate(input),
  updateOffsets: (input) => trpcClient.character.updateOffsets.mutate(input),
  commitFrameOverride: (input) => trpcClient.character.commitFrameOverride.mutate(input),
  upload: uploadFile,
  encodePng: pixelBufferToPngBlob,
}

/**
 * Build the JSON payload sent via `fetch('/api/characters/:id/flush-draft', { keepalive: true })`
 * during `pagehide`, covering config, processConfig, bible, calibrations, and actionOffsets.
 */
export function buildDraftKeepalivePayload(
  gameId: string,
  patch: CharacterDraftPatch | null
): Record<string, unknown> | null {
  if (!patch) return null
  const keepalivePayload: Record<string, unknown> = { gameId }
  let hasFields = false
  if (patch.name !== undefined && patch.name.trim()) {
    keepalivePayload.name = patch.name.trim()
    hasFields = true
  }
  if (patch.config !== undefined) {
    keepalivePayload.config = patch.config
    hasFields = true
  }
  if (patch.processConfig !== undefined) {
    keepalivePayload.processConfig = patch.processConfig
    hasFields = true
  }
  if (patch.pinnedActions !== undefined) {
    keepalivePayload.pinnedActions = patch.pinnedActions
    hasFields = true
  }
  if (patch.actionFps !== undefined) {
    keepalivePayload.actionFps = patch.actionFps
    hasFields = true
  }
  if (patch.bible !== undefined) {
    keepalivePayload.bible = patch.bible
    hasFields = true
  }
  if (patch.calibrations !== undefined) {
    keepalivePayload.calibrations = patch.calibrations
    hasFields = true
  }
  if (patch.actionOffsets !== undefined) {
    keepalivePayload.actionOffsets = patch.actionOffsets
    hasFields = true
  }
  return hasFields ? keepalivePayload : null
}

/**
 * Core serialized sparse-diff flush routine shared by `useDraftAutosave`:
 * - Explicit `(overrideGameId, overrideCharId)` flushes ignore `activeTarget.demoMode` so
 *   switching from a real character into Demo Mode never drops unsaved real edits.
 * - Clears a pending frame override only when `characterId === targetCharId` and the stored
 *   entry reference still matches the exact override just committed.
 */
export async function executeCharacterDraftFlush(params: {
  queryClient: QueryClient
  activeTarget: DraftFlushActiveTarget
  inFlightRef: { current: Promise<void> | null }
  overrideGameId?: string | null
  overrideCharId?: string | null
  deps?: Partial<DraftFlushDeps>
}): Promise<void> {
  const {
    queryClient,
    activeTarget,
    inFlightRef,
    overrideGameId,
    overrideCharId,
  } = params
  const deps: DraftFlushDeps = { ...DEFAULT_DRAFT_FLUSH_DEPS, ...params.deps }

  const hasExplicitTarget = overrideGameId !== undefined || overrideCharId !== undefined
  const targetGameId = overrideGameId ?? activeTarget.gameId
  const targetCharId = overrideCharId ?? activeTarget.characterId
  if (
    (!hasExplicitTarget && activeTarget.demoMode) ||
    !targetGameId ||
    !targetCharId ||
    targetCharId.startsWith('demo:')
  ) {
    return
  }

  const initialState = useCharacterEditorStore.getState()
  if (initialState.characterId !== targetCharId) return

  const capturedPatch = selectDraftPatch(initialState)
  const capturedOverrides = Object.entries(initialState.pendingFrameOverrides)
  if (!capturedPatch && capturedOverrides.length === 0) return

  // Capture dirty snapshot BEFORE waiting for any in-flight flush so rapid character switches
  // (which hydrate another character into editorStore) never drop the outgoing character's edits!
  const capturedSnapshot: CharacterDraftSnapshot = {
    characterId: initialState.characterId,
    name: initialState.name,
    config: initialState.config,
    processConfig: initialState.processConfig,
    bible: initialState.bible,
    pinnedActions: initialState.pinnedActions,
    actionFps: initialState.actionFps,
    calibrations: initialState.calibrations,
    actionOffsets: initialState.actionOffsets,
  }
  const capturedBaseline = initialState.committed

  // Wait for any previous flush so mutations execute in order
  if (inFlightRef.current) {
    await inFlightRef.current.catch(() => {})
  }

  const run = (async () => {
    const latestState = useCharacterEditorStore.getState()
    const stillSameChar = latestState.characterId === targetCharId
    const latestPatch = stillSameChar ? selectDraftPatch(latestState) : capturedPatch
    const latestOverrides = stillSameChar
      ? Object.entries(latestState.pendingFrameOverrides)
      : capturedOverrides
    if (!latestPatch && latestOverrides.length === 0) return

    const snapshotBeingSaved: CharacterDraftSnapshot = stillSameChar
      ? {
          characterId: latestState.characterId,
          name: latestState.name,
          config: latestState.config,
          processConfig: latestState.processConfig,
          bible: latestState.bible,
          pinnedActions: latestState.pinnedActions,
          actionFps: latestState.actionFps,
          calibrations: latestState.calibrations,
          actionOffsets: latestState.actionOffsets,
        }
      : capturedSnapshot
    const baseline = stillSameChar ? latestState.committed : capturedBaseline

    if (stillSameChar) latestState.setSaveStatus('saving')
    let lastView: CharacterView | null = null

    try {
      // 1. Config / processConfig / name / pinnedActions / actionFps
      if (
        latestPatch &&
        (latestPatch.name !== undefined ||
          latestPatch.config !== undefined ||
          latestPatch.processConfig !== undefined ||
          latestPatch.pinnedActions !== undefined ||
          latestPatch.actionFps !== undefined)
      ) {
        lastView = await deps.updateConfig({
          gameId: targetGameId,
          id: targetCharId,
          ...(latestPatch.name !== undefined && latestPatch.name.trim()
            ? { name: latestPatch.name.trim() }
            : {}),
          ...(latestPatch.config !== undefined ? { config: latestPatch.config } : {}),
          ...(latestPatch.processConfig !== undefined
            ? { processConfig: latestPatch.processConfig }
            : {}),
          ...(latestPatch.pinnedActions !== undefined
            ? { pinnedActions: latestPatch.pinnedActions }
            : {}),
          ...(latestPatch.actionFps !== undefined
            ? { actionFps: latestPatch.actionFps }
            : {}),
        })
      }

      // 2. Bible
      if (latestPatch && latestPatch.bible !== undefined) {
        lastView = await deps.updateBible({
          gameId: targetGameId,
          id: targetCharId,
          bible: latestPatch.bible,
        })
      }

      // 3. Ruler calibrations
      if (latestPatch && latestPatch.calibrations !== undefined) {
        lastView = await deps.updateRuler({
          gameId: targetGameId,
          id: targetCharId,
          patch: {
            scope: 'batch',
            calibrations: latestPatch.calibrations,
          },
        })
      }

      // 4. Per-action/direction frame offsets (only changed pairs)
      if (latestPatch && latestPatch.actionOffsets !== undefined) {
        const baseOffsets = baseline?.actionOffsets ?? {}
        const nextOffsets = latestPatch.actionOffsets
        const actionKeys = new Set([
          ...Object.keys(baseOffsets),
          ...Object.keys(nextOffsets),
        ])
        for (const act of actionKeys) {
          const prevDirs = baseOffsets[act] ?? {}
          const nextDirs = nextOffsets[act] ?? {}
          const dirKeys = new Set([
            ...Object.keys(prevDirs),
            ...Object.keys(nextDirs),
          ]) as Set<Direction8>
          for (const dir of dirKeys) {
            if (!stableEqual(prevDirs[dir], nextDirs[dir])) {
              lastView = await deps.updateOffsets({
                gameId: targetGameId,
                id: targetCharId,
                actionType: act,
                direction: dir,
                offsets: nextDirs[dir] ?? null,
              })
            }
          }
        }
      }

      // 5. Pending pixel frame overrides (binary upload -> commitFrameOverride)
      for (const [overrideKey, ov] of latestOverrides as [string, PendingFrameOverride][]) {
        let uploadId: string | null = null
        if (ov.buffer) {
          const blob = await deps.encodePng(ov.buffer)
          const uploaded = await deps.upload(blob, targetGameId, {
            filename: `override_${ov.actionType}_${ov.direction}_${ov.frameIndex}.png`,
            contentType: 'image/png',
          })
          uploadId = uploaded.uploadId
        }
        lastView = await deps.commitFrameOverride({
          gameId: targetGameId,
          id: targetCharId,
          actionType: ov.actionType,
          direction: ov.direction,
          frameIdx: ov.frameIndex,
          uploadId,
        })
        const currentState = useCharacterEditorStore.getState()
        if (
          currentState.characterId === targetCharId &&
          currentState.pendingFrameOverrides[overrideKey] === ov
        ) {
          currentState.clearFrameOverride(ov.actionType, ov.direction, ov.frameIndex)
        }
      }

      // Commit baseline only if still on the same character
      const afterState = useCharacterEditorStore.getState()
      if (afterState.characterId === targetCharId) {
        afterState.markCommitted(snapshotBeingSaved)
      }

      if (lastView) {
        queryClient.setQueryData(
          trpc.character.get.queryKey({ gameId: targetGameId, id: targetCharId }),
          lastView
        )
        if (latestPatch?.name !== undefined) {
          void queryClient.invalidateQueries({
            queryKey: trpc.character.list.queryKey({ gameId: targetGameId }),
          })
        }
      }
    } catch (err) {
      console.error('[useDraftAutosave] flush failed:', err)
      const curr = useCharacterEditorStore.getState()
      if (curr.characterId === targetCharId) {
        curr.setSaveStatus('error')
      }
    }
  })()

  inFlightRef.current = run
  try {
    await run
  } finally {
    if (inFlightRef.current === run) {
      inFlightRef.current = null
    }
  }
}

/**
 * Debounced (600ms) sparse-diff autosave for Character Workshop drafts:
 * - Commits ONLY changed fields (config/processConfig/name/pinnedActions/actionFps/bible/calibrations/offsets/overrides).
 * - Flushes immediately on character switch, component unmount, and `window` `pagehide`
 *   using `fetch('/api/characters/:id/flush-draft', { keepalive: true })`.
 */
export function useDraftAutosave(
  gameId: string | null,
  characterId: string | null,
  demoMode: boolean
): UseDraftAutosaveResult {
  const queryClient = useQueryClient()
  const draftRevision = useCharacterEditorStore((s) => s.draftRevision)
  const saveStatus = useCharacterEditorStore((s) => s.saveStatus)
  const lastSavedAt = useCharacterEditorStore((s) => s.lastSavedAt)

  const inFlightRef = useRef<Promise<void> | null>(null)
  const activeTargetRef = useRef<DraftFlushActiveTarget>({
    gameId,
    characterId,
    demoMode,
  })
  activeTargetRef.current = { gameId, characterId, demoMode }

  const flushNow = useCallback(
    async (overrideGameId?: string | null, overrideCharId?: string | null) => {
      await executeCharacterDraftFlush({
        queryClient,
        activeTarget: activeTargetRef.current,
        inFlightRef,
        overrideGameId,
        overrideCharId,
      })
    },
    [queryClient]
  )

  // 600ms debounced autosave when draftRevision changes
  useEffect(() => {
    if (demoMode || !gameId || !characterId || draftRevision === 0) return
    const timer = window.setTimeout(() => {
      void flushNow(gameId, characterId)
    }, AUTOSAVE_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [draftRevision, gameId, characterId, demoMode, flushNow])

  // Flush on character switch or route unmount
  useEffect(() => {
    if (demoMode || !gameId || !characterId) return
    const boundGameId = gameId
    const boundCharId = characterId
    return () => {
      void flushNow(boundGameId, boundCharId)
    }
  }, [gameId, characterId, demoMode, flushNow])

  // Synchronous keepalive flush on browser `pagehide`
  useEffect(() => {
    if (demoMode || !gameId || !characterId) return
    const onPageHide = () => {
      const state = useCharacterEditorStore.getState()
      if (state.characterId !== characterId) return
      const keepalivePayload = buildDraftKeepalivePayload(gameId, selectDraftPatch(state))
      if (!keepalivePayload) return

      try {
        void fetch(
          `/api/characters/${encodeURIComponent(characterId)}/flush-draft?gameId=${encodeURIComponent(gameId)}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-game-id': gameId,
            },
            body: JSON.stringify(keepalivePayload),
            keepalive: true,
          }
        )
      } catch {
        // Best effort during unload
      }
    }

    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [gameId, characterId, demoMode])

  return {
    saveStatus,
    lastSavedAt,
    flushNow,
  }
}
