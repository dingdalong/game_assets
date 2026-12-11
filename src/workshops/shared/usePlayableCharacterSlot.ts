/**
 * Shared playable/demo character selector + runtime hook reused across:
 * - `WorldScaleChecker.tsx` (Prop Workshop)
 * - `ScenePlaytestStage.tsx` (Scene Workshop)
 * - `LiveGradeStageCanvas.tsx` (Bundle Workshop)
 */

import { useEffect, useMemo, useState } from 'react'
import type { CharacterSummary } from '@shared/character'
import type { StylePack, WorldMetricsSpec } from '@shared/types'
import {
  buildPlayableCharacterRuntime,
  type PlayableCharacterRuntime,
} from '@/lib/characterRuntime'
import { DEMO_PRESETS, generateDemoPack } from '@/lib/demoSprites'
import { useCharacterRuntime } from '@/workshops/character/hooks/useCharacterRuntime'

export const DEMO_CHAR_VALUE_PREFIX = '__demo__:'

export interface UsePlayableCharacterSlotOptions {
  gameId: string | null
  characters: readonly CharacterSummary[]
  preferredCharacterId?: string | null
  activeStylePack: StylePack | null
  worldMetrics: WorldMetricsSpec
  demoSuffixLabel?: string
}

export interface UsePlayableCharacterSlotResult {
  playableCharacters: CharacterSummary[]
  selectedCharValue: string
  setSelectedCharValue: (next: string) => void
  isDemoSelection: boolean
  selectedRealCharId: string | null
  runtime: PlayableCharacterRuntime
  previewUrl: string | null
  isLoading: boolean
}

export function usePlayableCharacterSlot({
  gameId,
  characters,
  preferredCharacterId = null,
  activeStylePack,
  worldMetrics,
  demoSuffixLabel = '演示',
}: UsePlayableCharacterSlotOptions): UsePlayableCharacterSlotResult {
  const playableCharacters = useMemo(
    () => characters.filter((c) => Boolean(c.masterUrl || c.previewUrl)),
    [characters]
  )
  const defaultDemoId = `${DEMO_CHAR_VALUE_PREFIX}${DEMO_PRESETS[0]?.id ?? 'pixel_knight'}`

  const [userSelectedChar, setUserSelectedChar] = useState<string | null>(null)

  useEffect(() => {
    setUserSelectedChar(null)
  }, [gameId])

  const selectedCharValue = useMemo(() => {
    if (userSelectedChar) {
      if (userSelectedChar.startsWith(DEMO_CHAR_VALUE_PREFIX)) return userSelectedChar
      if (playableCharacters.some((c) => c.id === userSelectedChar)) return userSelectedChar
    }
    if (preferredCharacterId && playableCharacters.some((c) => c.id === preferredCharacterId)) {
      return preferredCharacterId
    }
    if (playableCharacters.length > 0) {
      return playableCharacters[0].id
    }
    return defaultDemoId
  }, [userSelectedChar, playableCharacters, preferredCharacterId, defaultDemoId])

  const isDemoSelection = !selectedCharValue || selectedCharValue.startsWith(DEMO_CHAR_VALUE_PREFIX)
  const selectedRealCharId = isDemoSelection ? null : selectedCharValue

  const realRuntimeResult = useCharacterRuntime(gameId, selectedRealCharId, activeStylePack)

  const demoPresetId = isDemoSelection
    ? selectedCharValue.slice(DEMO_CHAR_VALUE_PREFIX.length) ||
      DEMO_PRESETS[0]?.id ||
      'pixel_knight'
    : DEMO_PRESETS[0]?.id || 'pixel_knight'

  const demoRuntime = useMemo<PlayableCharacterRuntime>(() => {
    const preset = DEMO_PRESETS.find((p) => p.id === demoPresetId) ?? DEMO_PRESETS[0]
    const pack = generateDemoPack(preset.id, preset.recommendedFrames, preset.recommendedSize)
    return buildPlayableCharacterRuntime({
      characterId: `demo:${preset.id}`,
      name: `${preset.title}（${demoSuffixLabel}）`,
      config: {
        directionMode: 'mirror_5',
        actionFrameCount: preset.recommendedFrames,
        heightScale: 1.0,
      },
      processConfig: {
        outputMode: 'pixel',
        removeBackground: true,
        targetSize: preset.recommendedSize,
        chromaHex: 'auto',
        chromaTolerance: 55,
        despillStrength: 45,
        quantizeToGrid: true,
        sampleMethod: 'majority',
        lockGlobalPalette: true,
        maxColors: preset.recommendedMaxColors,
        alignFeetBaseline: true,
        footMarginPx: 3,
        addOutline: false,
        outlineColor: '#1a1c2c',
      },
      chromaHex: preset.bible.recommendedChromaHex,
      worldMetrics,
      rawMasterBuf: pack.rawMaster,
      rawAnchors: pack.rawAnchors,
      rawActionFrames: { walk: pack.rawWalkFrames },
    })
  }, [demoPresetId, worldMetrics, demoSuffixLabel])

  const runtime =
    selectedRealCharId && realRuntimeResult.hasCharacter
      ? realRuntimeResult.runtime
      : demoRuntime

  return {
    playableCharacters,
    selectedCharValue,
    setSelectedCharValue: (next: string) => setUserSelectedChar(next),
    isDemoSelection,
    selectedRealCharId,
    runtime,
    previewUrl: selectedRealCharId ? realRuntimeResult.previewUrl : null,
    isLoading: Boolean(selectedRealCharId && realRuntimeResult.isLoading),
  }
}
