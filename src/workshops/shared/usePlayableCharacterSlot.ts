/**
 * Shared playable character selector + runtime hook reused across:
 * - `WorldScaleChecker.tsx` (Prop Workshop)
 * - `ScenePlaytestStage.tsx` (Scene Workshop)
 * - `LiveHudPreview.tsx` (UI Workshop)
 * - `LiveGradeStageCanvas.tsx` (Bundle Workshop)
 */

import { useEffect, useMemo, useState } from 'react'
import type { CharacterSummary } from '@shared/character'
import type { StylePack } from '@shared/types'
import type { PlayableCharacterRuntime } from '@/lib/characterRuntime'
import { useCharacterRuntime } from '@/workshops/character/hooks/useCharacterRuntime'

export interface UsePlayableCharacterSlotOptions {
  gameId: string | null
  characters: readonly CharacterSummary[]
  preferredCharacterId?: string | null
  activeStylePack: StylePack | null
}

export interface UsePlayableCharacterSlotResult {
  playableCharacters: CharacterSummary[]
  selectedCharValue: string
  setSelectedCharValue: (next: string) => void
  selectedRealCharId: string | null
  hasCharacter: boolean
  runtime: PlayableCharacterRuntime
  previewUrl: string | null
  isLoading: boolean
}

export function usePlayableCharacterSlot({
  gameId,
  characters,
  preferredCharacterId = null,
  activeStylePack,
}: UsePlayableCharacterSlotOptions): UsePlayableCharacterSlotResult {
  const playableCharacters = useMemo(
    () =>
      characters.filter((c) =>
        Boolean(c.masterUrl || c.progress.hasMaster || c.progress.hasAnchors || c.progress.hasActions)
      ),
    [characters]
  )

  const [userSelectedChar, setUserSelectedChar] = useState<string | null>(null)

  useEffect(() => {
    setUserSelectedChar(null)
  }, [gameId])

  const selectedRealCharId = useMemo(() => {
    if (userSelectedChar && playableCharacters.some((c) => c.id === userSelectedChar)) {
      return userSelectedChar
    }
    if (preferredCharacterId && playableCharacters.some((c) => c.id === preferredCharacterId)) {
      return preferredCharacterId
    }
    return playableCharacters[0]?.id ?? null
  }, [userSelectedChar, playableCharacters, preferredCharacterId])

  const realRuntimeResult = useCharacterRuntime(gameId, selectedRealCharId, activeStylePack)

  return {
    playableCharacters,
    selectedCharValue: selectedRealCharId ?? '',
    setSelectedCharValue: (next: string) => setUserSelectedChar(next || null),
    selectedRealCharId,
    hasCharacter: realRuntimeResult.hasCharacter,
    runtime: realRuntimeResult.runtime,
    previewUrl: selectedRealCharId ? realRuntimeResult.previewUrl : null,
    isLoading: Boolean(selectedRealCharId && realRuntimeResult.isLoading),
  }
}
