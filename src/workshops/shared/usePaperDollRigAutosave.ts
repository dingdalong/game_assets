/**
 * Shared debounced `PaperDollRigConfig` autosave hook with seeded default resolution,
 * game-switch outgoing flush, unmount flush, and `pagehide` keepalive protection.
 * Reused identically by both `ModularWorkshop` and `BundleWorkshop`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  DEFAULT_PAPER_DOLL_SOCKETS,
  type ModularBaseBody,
  type ModularEquipmentPart,
  type PaperDollRigConfig,
} from '@shared/types'
import { sendKeepaliveJson } from '@/app/keepaliveClient'
import { formatErrorMessage } from '@/lib/format'
import { createDefaultPaperDollRig } from '@/lib/paperDollRig'

export interface UsePaperDollRigAutosaveOptions {
  gameId: string | null
  serverRig: PaperDollRigConfig | null | undefined
  isServerLoading?: boolean
  bodies: ModularBaseBody[]
  parts: ModularEquipmentPart[]
  disabled?: boolean
  debounceMs?: number
  keepaliveUrl: string
  keepaliveLabelPrefix: string
  persist: (gameId: string, rig: PaperDollRigConfig) => Promise<void>
  validateEquippedParts?: boolean
}

export function usePaperDollRigAutosave({
  gameId,
  serverRig,
  isServerLoading = false,
  bodies,
  parts,
  disabled = false,
  debounceMs = 450,
  keepaliveUrl,
  keepaliveLabelPrefix,
  persist,
  validateEquippedParts = false,
}: UsePaperDollRigAutosaveOptions) {
  const [rigDraft, setRigDraft] = useState<PaperDollRigConfig | null>(null)
  const [saving, setSaving] = useState(false)

  const timerRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  const latestRigRef = useRef<PaperDollRigConfig | null>(null)
  const latestGameIdRef = useRef<string | null>(gameId)
  const prevGameIdRef = useRef<string | null>(gameId)
  const persistRef = useRef(persist)
  persistRef.current = persist
  latestGameIdRef.current = gameId

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  // Flush outgoing game's pending draft when switching games
  useEffect(() => {
    const prevGameId = prevGameIdRef.current
    if (prevGameId && prevGameId !== gameId && dirtyRef.current && latestRigRef.current) {
      clearTimer()
      const outgoing = latestRigRef.current
      dirtyRef.current = false
      void persistRef.current(prevGameId, outgoing).catch((err) => {
        console.warn(`[${keepaliveLabelPrefix}] Failed to flush outgoing paperDollRig:`, err)
      })
    }
    prevGameIdRef.current = gameId
    const nextRig = serverRig ?? null
    setRigDraft(nextRig)
    latestRigRef.current = nextRig
    dirtyRef.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId])

  // Sync fresh server rig when not dirty
  useEffect(() => {
    if (dirtyRef.current) return
    if (serverRig) {
      setRigDraft(serverRig)
      latestRigRef.current = serverRig
    } else if (!isServerLoading) {
      setRigDraft(null)
      latestRigRef.current = null
    }
  }, [serverRig, isServerLoading])

  // Flush on browser `pagehide` (keepalive) and unmount
  useEffect(() => {
    const flushOnPageHide = () => {
      if (!dirtyRef.current || !latestRigRef.current || !latestGameIdRef.current) return
      clearTimer()
      const targetId = latestGameIdRef.current
      sendKeepaliveJson(
        keepaliveUrl,
        { gameId: targetId, paperDollRig: latestRigRef.current },
        { label: `${keepaliveLabelPrefix}(${targetId})` }
      )
    }

    window.addEventListener('pagehide', flushOnPageHide)
    return () => {
      window.removeEventListener('pagehide', flushOnPageHide)
      clearTimer()
      if (dirtyRef.current && latestRigRef.current && latestGameIdRef.current) {
        const targetId = latestGameIdRef.current
        const pending = latestRigRef.current
        dirtyRef.current = false
        void persistRef.current(targetId, pending).catch((err) => {
          console.warn(`[${keepaliveLabelPrefix}] Failed to flush paperDollRig on unmount:`, err)
        })
      }
    }
  }, [clearTimer, keepaliveUrl, keepaliveLabelPrefix])

  const paperDollRig = useMemo<PaperDollRigConfig>(() => {
    const seeded = createDefaultPaperDollRig(bodies, parts)
    if (!rigDraft) return seeded
    const validBody =
      Boolean(rigDraft.baseBodyId) && bodies.some((b) => b.id === rigDraft.baseBodyId)
    const equippedPartIds = validateEquippedParts
      ? Object.values(rigDraft.equippedPartIds || {}).some((pid) =>
          parts.some((p) => p.id === pid)
        )
        ? rigDraft.equippedPartIds
        : seeded.equippedPartIds
      : (rigDraft.equippedPartIds ?? seeded.equippedPartIds)
    return {
      baseBodyId: validBody ? rigDraft.baseBodyId : seeded.baseBodyId,
      equippedPartIds,
      sockets: { ...DEFAULT_PAPER_DOLL_SOCKETS, ...seeded.sockets, ...(rigDraft.sockets || {}) },
    }
  }, [rigDraft, bodies, parts, validateEquippedParts])

  const handlePaperDollRigChange = useCallback(
    (next: PaperDollRigConfig) => {
      setRigDraft(next)
      latestRigRef.current = next
      if (!gameId || disabled) return
      dirtyRef.current = true
      clearTimer()
      const targetId = gameId
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        if (!dirtyRef.current || latestGameIdRef.current !== targetId) return
        dirtyRef.current = false
        setSaving(true)
        void persistRef
          .current(targetId, next)
          .catch((err) => {
            if (latestGameIdRef.current === targetId) {
              dirtyRef.current = true
            }
            toast.error('保存纸娃娃配置失败', { description: formatErrorMessage(err) })
          })
          .finally(() => {
            setSaving(false)
          })
      }, debounceMs)
    },
    [gameId, disabled, clearTimer, debounceMs]
  )

  return {
    paperDollRig,
    savingPaperDoll: saving,
    handlePaperDollRigChange,
  }
}
