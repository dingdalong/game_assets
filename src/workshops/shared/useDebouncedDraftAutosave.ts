/**
 * Unified debounced draft autosave hook with:
 * - Serialized in-flight persistence (prevents out-of-order writes)
 * - Automatic dirty-flag restoration when persistence fails (so unmount/pagehide/retry won't drop edits)
 * - Cross-asset isolation so a late failure for a previous asset never pollutes the newly active asset
 * - Automatic outgoing-asset flush when switching assets or unmounting
 * - Dirty-preserving merge when server refreshes the same asset (e.g. after a job finishes)
 * - 64KB-protected `sendKeepaliveJson` flush on browser `pagehide`
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { sendKeepaliveJson } from '@/app/keepaliveClient'

export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'error'

export interface SerializedPersistRefs<TDraft extends { id: string }> {
  draftRef: { current: TDraft | null }
  isDirtyRef: { current: boolean }
  inFlightRef: { current: Promise<TDraft | null> | null }
}

/**
 * Pure serialized persistence executor shared by `useDebouncedDraftAutosave` and unit tests:
 * - Chains saves onto `refs.inFlightRef` so overlapping edits land strictly in order.
 * - Restores `refs.isDirtyRef.current = true` and sets `'error'` on failure ONLY when the failed
 *   snapshot still belongs to the currently active draft (`draftRef.current?.id === snapshot.id`),
 *   preventing late errors from a previous asset/game from polluting the newly selected one.
 */
export async function runSerializedDraftPersist<
  TDraft extends { id: string },
  TServer extends TDraft = TDraft,
>(params: {
  snapshot: TDraft
  refs: SerializedPersistRefs<TDraft>
  persist: (draft: TDraft, opts?: { silent?: boolean }) => Promise<TServer | null | void>
  setDraft: (next: TDraft) => void
  setSaveStatus: (status: SaveStatus) => void
  onPersistError?: (err: unknown) => void
  opts?: { silent?: boolean }
}): Promise<TDraft | null> {
  const { snapshot, refs, persist, setDraft, setSaveStatus, onPersistError, opts } = params
  if (!snapshot.id) return null

  const previous = refs.inFlightRef.current
  const promise = (async (): Promise<TDraft | null> => {
    if (previous) {
      await previous.catch(() => {})
    }
    if (refs.draftRef.current?.id === snapshot.id) {
      setSaveStatus('saving')
    }
    try {
      const updated = await persist(snapshot, opts)
      if (refs.draftRef.current?.id === snapshot.id) {
        if (updated && !refs.isDirtyRef.current) {
          refs.draftRef.current = updated
          setDraft(updated)
        }
        setSaveStatus(refs.isDirtyRef.current ? 'dirty' : 'idle')
      }
      return (updated ?? refs.draftRef.current) as TDraft | null
    } catch (err) {
      if (refs.draftRef.current?.id === snapshot.id) {
        refs.isDirtyRef.current = true
        setSaveStatus('error')
      }
      onPersistError?.(err)
      return null
    }
  })()

  refs.inFlightRef.current = promise
  try {
    return await promise
  } finally {
    if (refs.inFlightRef.current === promise) {
      refs.inFlightRef.current = null
    }
  }
}

export interface UseDebouncedDraftAutosaveOptions<
  TDraft extends { id: string },
  TServer extends TDraft,
  TPayload,
> {
  serverView: TServer | null
  resolvedId: string | null
  debounceMs?: number
  disabled?: boolean
  keepaliveUrl: string
  keepaliveLabel: (draft: TDraft) => string
  buildPayload: (draft: TDraft) => TPayload | null
  buildKeepaliveFallback?: (draft: TDraft, payload: TPayload) => unknown
  persist: (draft: TDraft, opts?: { silent?: boolean }) => Promise<TServer | null | void>
  mergeOnRefresh: (server: TServer, dirtyDraft: TDraft) => TDraft
  onAssetSwitch?: (nextServer: TServer) => void
  onAssetClear?: () => void
  onSameAssetRefresh?: (server: TServer) => void
  onUnmountPersist?: (draft: TDraft) => Promise<unknown>
  onPersistError?: (err: unknown) => void
}

export interface UseDebouncedDraftAutosaveResult<TDraft extends { id: string }> {
  draft: TDraft | null
  setDraft: React.Dispatch<React.SetStateAction<TDraft | null>>
  draftRef: React.MutableRefObject<TDraft | null>
  saveStatus: SaveStatus
  setSaveStatus: React.Dispatch<React.SetStateAction<SaveStatus>>
  patchDraft: (patch: Partial<TDraft>) => void
  updateDraft: (updater: (prev: TDraft) => TDraft) => void
  flushPendingDraft: (opts?: { silent?: boolean }) => Promise<TDraft | null>
  clearPendingDirty: () => void
  resetFromServer: (server: TDraft | null) => void
}

export function useDebouncedDraftAutosave<
  TDraft extends { id: string },
  TServer extends TDraft,
  TPayload,
>(
  options: UseDebouncedDraftAutosaveOptions<TDraft, TServer, TPayload>
): UseDebouncedDraftAutosaveResult<TDraft> {
  const { serverView, resolvedId, debounceMs = 600 } = options
  const optsRef = useRef(options)
  optsRef.current = options

  const [draft, setDraft] = useState<TDraft | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')

  const draftRef = useRef<TDraft | null>(null)
  const isDirtyRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)
  const inFlightSaveRef = useRef<Promise<TDraft | null> | null>(null)

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
  }, [])

  const runPersist = useCallback(
    (snapshot: TDraft, opts?: { silent?: boolean }): Promise<TDraft | null> =>
      runSerializedDraftPersist({
        snapshot,
        refs: { draftRef, isDirtyRef, inFlightRef: inFlightSaveRef },
        persist: (snap, persistOpts) => optsRef.current.persist(snap, persistOpts),
        setDraft,
        setSaveStatus,
        onPersistError: (err) => optsRef.current.onPersistError?.(err),
        opts,
      }),
    []
  )

  const flushPendingDraft = useCallback(
    async (opts?: { silent?: boolean }): Promise<TDraft | null> => {
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id) {
        const snap = draftRef.current
        isDirtyRef.current = false
        return runPersist(snap, opts)
      }
      if (inFlightSaveRef.current) {
        return inFlightSaveRef.current
      }
      return draftRef.current
    },
    [clearSaveTimer, runPersist]
  )

  const clearPendingDirty = useCallback(() => {
    clearSaveTimer()
    isDirtyRef.current = false
  }, [clearSaveTimer])

  const resetFromServer = useCallback(
    (server: TDraft | null) => {
      clearSaveTimer()
      isDirtyRef.current = false
      draftRef.current = server
      setDraft(server)
      setSaveStatus('idle')
    },
    [clearSaveTimer]
  )

  useEffect(() => {
    if (!serverView) {
      if (!resolvedId) {
        if (isDirtyRef.current && draftRef.current?.id) {
          const outgoing = draftRef.current
          clearSaveTimer()
          isDirtyRef.current = false
          void runPersist(outgoing, { silent: true })
        } else {
          isDirtyRef.current = false
        }
        draftRef.current = null
        setDraft(null)
        setSaveStatus('idle')
        optsRef.current.onAssetClear?.()
      }
      return
    }

    const switched = draftRef.current?.id !== serverView.id
    if (switched) {
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id) {
        const outgoing = draftRef.current
        isDirtyRef.current = false
        void runPersist(outgoing, { silent: true })
      } else {
        isDirtyRef.current = false
      }
      draftRef.current = serverView
      setDraft(serverView)
      setSaveStatus('idle')
      optsRef.current.onAssetSwitch?.(serverView)
      return
    }

    optsRef.current.onSameAssetRefresh?.(serverView)

    if (!isDirtyRef.current) {
      draftRef.current = serverView
      setDraft(serverView)
    } else if (draftRef.current) {
      const merged = optsRef.current.mergeOnRefresh(serverView, draftRef.current)
      draftRef.current = merged
      setDraft(merged)
    }
  }, [serverView, resolvedId, clearSaveTimer, runPersist])

  useEffect(() => {
    const flushOnPageHide = () => {
      if (!isDirtyRef.current || !draftRef.current?.id) return
      const snap = draftRef.current
      const payload = optsRef.current.buildPayload(snap)
      if (!payload) return
      clearSaveTimer()
      const fallbackPayload = optsRef.current.buildKeepaliveFallback?.(snap, payload)
      sendKeepaliveJson(optsRef.current.keepaliveUrl, payload, {
        ...(fallbackPayload !== undefined ? { fallbackPayload } : {}),
        label: optsRef.current.keepaliveLabel(snap),
      })
    }

    window.addEventListener('pagehide', flushOnPageHide)
    return () => {
      window.removeEventListener('pagehide', flushOnPageHide)
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id) {
        const snap = draftRef.current
        isDirtyRef.current = false
        const unmountFn = optsRef.current.onUnmountPersist
        if (unmountFn) {
          void unmountFn(snap).catch((err) => {
            console.warn('[useDebouncedDraftAutosave] Unmount flush failed:', err)
          })
        } else {
          void runPersist(snap, { silent: true })
        }
      }
    }
  }, [clearSaveTimer, runPersist])

  const updateDraft = useCallback(
    (updater: (prev: TDraft) => TDraft) => {
      const base = draftRef.current ?? optsRef.current.serverView
      if (!base) return
      const next = updater(base)
      draftRef.current = next
      setDraft(next)
      if (optsRef.current.disabled) return
      isDirtyRef.current = true
      setSaveStatus('dirty')
      clearSaveTimer()
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        if (!isDirtyRef.current || !draftRef.current?.id) return
        const snap = draftRef.current
        isDirtyRef.current = false
        void runPersist(snap, { silent: true })
      }, debounceMs)
    },
    [clearSaveTimer, runPersist, debounceMs]
  )

  const patchDraft = useCallback(
    (patch: Partial<TDraft>) => {
      updateDraft((prev) => ({ ...prev, ...patch }))
    },
    [updateDraft]
  )

  return {
    draft,
    setDraft,
    draftRef,
    saveStatus,
    setSaveStatus,
    patchDraft,
    updateDraft,
    flushPendingDraft,
    clearPendingDirty,
    resetFromServer,
  }
}
