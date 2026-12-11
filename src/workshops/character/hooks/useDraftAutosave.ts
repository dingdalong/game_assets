import { useCallback, useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Direction8 } from '@shared/types'
import { trpc, trpcClient } from '@/app/trpc'
import { uploadFile } from '@/app/uploadFile'
import { pixelBufferToPngBlob } from '@/lib/exporters'
import {
  selectDraftPatch,
  useCharacterEditorStore,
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
  const activeTargetRef = useRef<{ gameId: string | null; characterId: string | null; demoMode: boolean }>({
    gameId,
    characterId,
    demoMode,
  })
  activeTargetRef.current = { gameId, characterId, demoMode }

  const flushNow = useCallback(
    async (overrideGameId?: string | null, overrideCharId?: string | null) => {
      const targetGameId = overrideGameId ?? activeTargetRef.current.gameId
      const targetCharId = overrideCharId ?? activeTargetRef.current.characterId
      if (activeTargetRef.current.demoMode || !targetGameId || !targetCharId) return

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
        let lastView = null as Awaited<ReturnType<typeof trpcClient.character.updateConfig.mutate>> | null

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
            lastView = await trpcClient.character.updateConfig.mutate({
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
            lastView = await trpcClient.character.updateBible.mutate({
              gameId: targetGameId,
              id: targetCharId,
              bible: latestPatch.bible,
            })
          }

          // 3. Ruler calibrations
          if (latestPatch && latestPatch.calibrations !== undefined) {
            lastView = await trpcClient.character.updateRuler.mutate({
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
                  lastView = await trpcClient.character.updateOffsets.mutate({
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
          for (const [, ov] of latestOverrides as [string, PendingFrameOverride][]) {
            let uploadId: string | null = null
            if (ov.buffer) {
              const blob = await pixelBufferToPngBlob(ov.buffer)
              const uploaded = await uploadFile(blob, targetGameId, {
                filename: `override_${ov.actionType}_${ov.direction}_${ov.frameIndex}.png`,
                contentType: 'image/png',
              })
              uploadId = uploaded.uploadId
            }
            lastView = await trpcClient.character.commitFrameOverride.mutate({
              gameId: targetGameId,
              id: targetCharId,
              actionType: ov.actionType,
              direction: ov.direction,
              frameIdx: ov.frameIndex,
              uploadId,
            })
            useCharacterEditorStore
              .getState()
              .clearFrameOverride(ov.actionType, ov.direction, ov.frameIndex)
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
      const patch = selectDraftPatch(state)
      if (!patch) return

      const keepalivePayload: Record<string, unknown> = { gameId }
      let hasLightFields = false
      if (patch.name !== undefined && patch.name.trim()) {
        keepalivePayload.name = patch.name.trim()
        hasLightFields = true
      }
      if (patch.config !== undefined) {
        keepalivePayload.config = patch.config
        hasLightFields = true
      }
      if (patch.processConfig !== undefined) {
        keepalivePayload.processConfig = patch.processConfig
        hasLightFields = true
      }
      if (patch.pinnedActions !== undefined) {
        keepalivePayload.pinnedActions = patch.pinnedActions
        hasLightFields = true
      }
      if (patch.actionFps !== undefined) {
        keepalivePayload.actionFps = patch.actionFps
        hasLightFields = true
      }

      if (hasLightFields) {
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
