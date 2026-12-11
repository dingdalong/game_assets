/**
 * Unified debounced draft autosave hook with:
 * - Serialized in-flight persistence (prevents out-of-order writes)
 * - Automatic outgoing-asset flush when switching assets or unmounting
 * - Dirty-preserving merge when server refreshes the same asset (e.g. after a job finishes)
 * - 64KB-protected `sendKeepaliveJson` flush on browser `pagehide`
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { sendKeepaliveJson } from '@/app/keepaliveClient'

export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'error'

export interface UseDebouncedDraftAutosaveOptions<
  TDraft extends { id: string },
  TServer extends TDraft,
  TPayload,
> {
  serverView: TServer | null
  resolvedId: string | null
  debounceMs?: number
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
    async (snapshot: TDraft, opts?: { silent?: boolean }): Promise<TDraft | null> => {
      if (!snapshot.id) return null
      const previous = inFlightSaveRef.current
      const promise = (async (): Promise<TDraft | null> => {
        if (previous) {
          await previous.catch(() => {})
        }
        if (draftRef.current?.id === snapshot.id) {
          setSaveStatus('saving')
        }
        try {
          const updated = await optsRef.current.persist(snapshot, opts)
          if (draftRef.current?.id === snapshot.id) {
            if (updated && !isDirtyRef.current) {
              draftRef.current = updated
              setDraft(updated)
            }
            setSaveStatus(isDirtyRef.current ? 'dirty' : 'idle')
          }
          return (updated ?? draftRef.current) as TDraft | null
        } catch (err) {
          if (draftRef.current?.id === snapshot.id) {
            setSaveStatus('error')
          }
          optsRef.current.onPersistError?.(err)
          return null
        }
      })()
      inFlightSaveRef.current = promise
      const res = await promise
      if (inFlightSaveRef.current === promise) {
        inFlightSaveRef.current = null
      }
      return res
    },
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
