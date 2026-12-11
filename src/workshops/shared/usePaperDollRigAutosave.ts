/**
 * Thin `PaperDollRigConfig` adapter over the shared `useDebouncedDraftAutosave` engine,
 * adding seeded fallback resolution for `ModularWorkshop` and `BundleWorkshop`.
 */

import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import {
  DEFAULT_PAPER_DOLL_SOCKETS,
  type ModularBaseBody,
  type ModularEquipmentPart,
  type PaperDollRigConfig,
} from '@shared/types'
import { formatErrorMessage } from '@/lib/format'
import { createDefaultPaperDollRig } from '@/lib/paperDollRig'
import { useDebouncedDraftAutosave } from './useDebouncedDraftAutosave'

interface PaperDollDraftEntry {
  id: string
  rig: PaperDollRigConfig | null
}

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
  bodies,
  parts,
  disabled = false,
  debounceMs = 450,
  keepaliveUrl,
  keepaliveLabelPrefix,
  persist,
  validateEquippedParts = false,
}: UsePaperDollRigAutosaveOptions) {
  const serverEntry = useMemo<PaperDollDraftEntry | null>(
    () => (gameId ? { id: gameId, rig: serverRig ?? null } : null),
    [gameId, serverRig]
  )

  const { draft, saveStatus, updateDraft } = useDebouncedDraftAutosave<
    PaperDollDraftEntry,
    PaperDollDraftEntry,
    { gameId: string; paperDollRig: PaperDollRigConfig }
  >({
    serverView: serverEntry,
    resolvedId: gameId,
    debounceMs,
    disabled,
    keepaliveUrl,
    keepaliveLabel: (snap) => `${keepaliveLabelPrefix}(${snap.id})`,
    buildPayload: (snap) => (snap.rig ? { gameId: snap.id, paperDollRig: snap.rig } : null),
    persist: async (snap) => {
      if (!snap.rig) return null
      await persist(snap.id, snap.rig)
      return snap
    },
    mergeOnRefresh: (_server, dirty) => dirty,
    onPersistError: (err) => {
      toast.error('保存纸娃娃配置失败', { description: formatErrorMessage(err) })
    },
  })

  const activeRigDraft = draft && draft.id === gameId ? draft.rig : (serverRig ?? null)

  const paperDollRig = useMemo<PaperDollRigConfig>(() => {
    const seeded = createDefaultPaperDollRig(bodies, parts)
    if (!activeRigDraft) return seeded
    const validBody =
      Boolean(activeRigDraft.baseBodyId) && bodies.some((b) => b.id === activeRigDraft.baseBodyId)
    const equippedPartIds = validateEquippedParts
      ? Object.values(activeRigDraft.equippedPartIds || {}).some((pid) =>
          parts.some((p) => p.id === pid)
        )
        ? activeRigDraft.equippedPartIds
        : seeded.equippedPartIds
      : (activeRigDraft.equippedPartIds ?? seeded.equippedPartIds)
    return {
      baseBodyId: validBody ? activeRigDraft.baseBodyId : seeded.baseBodyId,
      equippedPartIds,
      sockets: {
        ...DEFAULT_PAPER_DOLL_SOCKETS,
        ...seeded.sockets,
        ...(activeRigDraft.sockets || {}),
      },
    }
  }, [activeRigDraft, bodies, parts, validateEquippedParts])

  const handlePaperDollRigChange = useCallback(
    (next: PaperDollRigConfig) => {
      updateDraft((prev) => ({ id: prev.id, rig: next }))
    },
    [updateDraft]
  )

  return {
    paperDollRig,
    savingPaperDoll: saveStatus === 'saving',
    handlePaperDollRigChange,
  }
}
