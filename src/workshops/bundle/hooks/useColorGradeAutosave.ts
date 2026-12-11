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

  const flushForGame = useCallback(async (targetGameId: string | null, snapshot: ColorGradeConfig) => {
    clearTimer()
    if (!dirtyRef.current || !targetGameId || disabledRef.current) return
    dirtyRef.current = false
    setSaveStatus('saving')
    try {
      await onPersistRef.current(targetGameId, snapshot)
      if (!dirtyRef.current) {
        setSaveStatus('idle')
      }
    } catch {
      dirtyRef.current = true
      setSaveStatus('error')
    }
  }, [])

  // Flush previous game's dirty draft when switching games, then hydrate
  useEffect(() => {
    const prevGameId = latestGameIdRef.current
    if (prevGameId && prevGameId !== gameId && dirtyRef.current) {
      void flushForGame(prevGameId, latestDraftRef.current)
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

  // Flush on unmount and pagehide so rapid navigation never drops LUT changes
  useEffect(() => {
    const handlePageHide = () => {
      if (dirtyRef.current && latestGameIdRef.current && !disabledRef.current) {
        dirtyRef.current = false
        clearTimer()
        void onPersistRef.current(latestGameIdRef.current, latestDraftRef.current).catch(() => {})
      }
    }
    window.addEventListener('pagehide', handlePageHide)
    return () => {
      window.removeEventListener('pagehide', handlePageHide)
      handlePageHide()
    }
  }, [])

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
