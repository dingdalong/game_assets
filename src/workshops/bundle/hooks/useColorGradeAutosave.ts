import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_COLOR_GRADE_CONFIG, type ColorGradeConfig } from '@shared/types'

export type GradeSaveStatus = 'idle' | 'dirty' | 'saving' | 'error'

export interface UseColorGradeAutosaveParams {
  gameId: string | null
  serverColorGrade: ColorGradeConfig | null | undefined
  disabled?: boolean
  debounceMs?: number
  onPersist: (gameId: string, next: ColorGradeConfig) => Promise<void>
}

export interface UseColorGradeAutosaveResult {
  colorGrade: ColorGradeConfig
  saveStatus: GradeSaveStatus
  updateColorGrade: (next: ColorGradeConfig) => void
  flushNow: () => Promise<void>
}

export interface ColorGradeFlushRefs {
  dirtyRef: { current: boolean }
  inFlightRef: { current: Promise<void> | null }
  latestGameIdRef: { current: string | null }
  disabledRef: { current: boolean }
}

/**
 * Serialized color-grade persistence helper shared by `useColorGradeAutosave`:
 * - Chains saves strictly onto `inFlightRef` so concurrent edits never land out of order.
 * - Guards `dirtyRef` and `setSaveStatus` with `targetGameId === latestGameIdRef.current` so
 *   a failed/late save for a previous game never pollutes the newly active game's status.
 */
export async function flushColorGradeSerialized(params: {
  targetGameId: string | null
  snapshot: ColorGradeConfig
  refs: ColorGradeFlushRefs
  onPersist: (gameId: string, next: ColorGradeConfig) => Promise<void>
  setSaveStatus: (status: GradeSaveStatus) => void
  ignoreDisabled?: boolean
}): Promise<void> {
  const { targetGameId, snapshot, refs, onPersist, setSaveStatus, ignoreDisabled } = params
  if (!refs.dirtyRef.current || !targetGameId) return
  if (!ignoreDisabled && refs.disabledRef.current) return
  refs.dirtyRef.current = false

  const previous = refs.inFlightRef.current
  const run = (async () => {
    if (previous) {
      await previous.catch(() => {})
    }
    if (targetGameId === refs.latestGameIdRef.current) {
      setSaveStatus('saving')
    }
    try {
      await onPersist(targetGameId, snapshot)
      if (targetGameId === refs.latestGameIdRef.current && !refs.dirtyRef.current) {
        setSaveStatus('idle')
      }
    } catch {
      if (targetGameId === refs.latestGameIdRef.current) {
        refs.dirtyRef.current = true
        setSaveStatus('error')
      }
    }
  })()

  refs.inFlightRef.current = run
  try {
    await run
  } finally {
    if (refs.inFlightRef.current === run) {
      refs.inFlightRef.current = null
    }
  }
}

export function sendColorGradeKeepalive(
  targetGameId: string,
  snapshot: ColorGradeConfig,
  fetchFn: typeof fetch = fetch
): void {
  try {
    void fetchFn('/api/trpc/bundle.updateColorGrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameId: targetGameId, colorGrade: snapshot }),
      keepalive: true,
    })
  } catch {
    // Best-effort flush during page unload
  }
}

/**
 * Manages live local `ColorGradeConfig` edits with debounced persistence
 * (`trpc.bundle.updateColorGrade`) plus guaranteed flush on unmount, game switch, or `pagehide`.
 */
export function useColorGradeAutosave({
  gameId,
  serverColorGrade,
  disabled = false,
  debounceMs = 420,
  onPersist,
}: UseColorGradeAutosaveParams): UseColorGradeAutosaveResult {
  const [colorGrade, setColorGrade] = useState<ColorGradeConfig>(() =>
    serverColorGrade
      ? { ...DEFAULT_COLOR_GRADE_CONFIG, ...serverColorGrade }
      : { ...DEFAULT_COLOR_GRADE_CONFIG }
  )
  const [saveStatus, setSaveStatus] = useState<GradeSaveStatus>('idle')

  const timerRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  const inFlightRef = useRef<Promise<void> | null>(null)
  const latestDraftRef = useRef<ColorGradeConfig>(colorGrade)
  const latestGameIdRef = useRef<string | null>(gameId)
  const onPersistRef = useRef(onPersist)
  onPersistRef.current = onPersist
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  const flushForGame = useCallback(
    async (
      targetGameId: string | null,
      snapshot: ColorGradeConfig,
      options?: { ignoreDisabled?: boolean }
    ) => {
      clearTimer()
      await flushColorGradeSerialized({
        targetGameId,
        snapshot,
        refs: { dirtyRef, inFlightRef, latestGameIdRef, disabledRef },
        onPersist: (gid, next) => onPersistRef.current(gid, next),
        setSaveStatus,
        ignoreDisabled: options?.ignoreDisabled,
      })
    },
    []
  )

  // Flush previous game's dirty draft when switching games, then hydrate
  useEffect(() => {
    const prevGameId = latestGameIdRef.current
    if (prevGameId && prevGameId !== gameId && dirtyRef.current) {
      void flushForGame(prevGameId, latestDraftRef.current, { ignoreDisabled: true })
    }
    latestGameIdRef.current = gameId
    clearTimer()
    dirtyRef.current = false
    const hydrated = serverColorGrade
      ? { ...DEFAULT_COLOR_GRADE_CONFIG, ...serverColorGrade }
      : { ...DEFAULT_COLOR_GRADE_CONFIG }
    latestDraftRef.current = hydrated
    setColorGrade(hydrated)
    setSaveStatus('idle')
    // Only reset on gameId switch; serverColorGrade sync is handled below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId])

  // Sync from server only when local draft is clean
  useEffect(() => {
    if (dirtyRef.current || !serverColorGrade) return
    const next = { ...DEFAULT_COLOR_GRADE_CONFIG, ...serverColorGrade }
    latestDraftRef.current = next
    setColorGrade(next)
  }, [serverColorGrade])

  // Flush on pagehide via keepalive fetch, and on SPA unmount via serialized flush
  useEffect(() => {
    const handlePageHide = () => {
      const targetGameId = latestGameIdRef.current
      if (!dirtyRef.current || !targetGameId || disabledRef.current) return
      const snapshot = latestDraftRef.current
      dirtyRef.current = false
      clearTimer()
      sendColorGradeKeepalive(targetGameId, snapshot)
    }
    window.addEventListener('pagehide', handlePageHide)
    return () => {
      window.removeEventListener('pagehide', handlePageHide)
      void flushForGame(latestGameIdRef.current, latestDraftRef.current)
    }
  }, [flushForGame])

  const updateColorGrade = useCallback(
    (next: ColorGradeConfig) => {
      latestDraftRef.current = next
      setColorGrade(next)
      if (!latestGameIdRef.current || disabledRef.current) return

      dirtyRef.current = true
      setSaveStatus('dirty')
      clearTimer()
      const targetId = latestGameIdRef.current
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        void flushForGame(targetId, latestDraftRef.current)
      }, debounceMs)
    },
    [debounceMs, flushForGame]
  )

  const flushNow = useCallback(async () => {
    await flushForGame(latestGameIdRef.current, latestDraftRef.current)
  }, [flushForGame])

  return {
    colorGrade,
    saveStatus,
    updateColorGrade,
    flushNow,
  }
}
