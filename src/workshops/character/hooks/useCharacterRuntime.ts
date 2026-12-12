import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createDefaultCharacterProcessConfig } from '@shared/character'
import {
  normalizeStyleCapabilities,
  type PixelProcessConfig,
  type StylePack,
} from '@shared/types'
import { useTRPC } from '@/app/trpc'
import type { PlayableCharacterRuntime } from '@/lib/characterRuntime'
import { DEFAULT_CHARACTER_CONFIG, DEFAULT_CHARACTER_PROCESS_CONFIG } from '../constants'
import { useProcessedCharacter } from './useProcessedCharacter'
import {
  computeCharacterExpectedBakedHashes,
  useCharacterVersionBuffers,
} from './useVersionFrames'

export interface UseCharacterRuntimeResult {
  runtime: PlayableCharacterRuntime
  hasCharacter: boolean
  previewUrl: string | null
  characterName: string | null
  isLoading: boolean
}

/**
 * Shared React Query hook compiling a character from the Character Workshop storage into
 * a live `PlayableCharacterRuntime` shared across Scene, Prop, UI, and Bundle workshops.
 * Reuses `useCharacterVersionBuffers` + `useProcessedCharacter` so baked caches, short `gcTime`,
 * `WeakMap` canvas caching, and L-026/L-027 optimizations apply automatically.
 */
export function useCharacterRuntime(
  gameId: string | null,
  characterId: string | null,
  stylePack: StylePack | null = null
): UseCharacterRuntimeResult {
  const trpc = useTRPC()

  const charQuery = useQuery({
    ...trpc.character.get.queryOptions({
      gameId: gameId ?? '__none__',
      id: characterId ?? '__none__',
      recordLastOpened: false,
    }),
    enabled: Boolean(gameId && characterId),
    staleTime: 10_000,
  })

  const motionsQuery = useQuery({
    ...trpc.motions.list.queryOptions(),
    enabled: Boolean(gameId && characterId),
    staleTime: 60_000,
  })

  const view = gameId && characterId ? (charQuery.data ?? null) : null
  const config = view?.config ?? DEFAULT_CHARACTER_CONFIG
  const fallbackProcessConfig = useMemo<PixelProcessConfig>(() => {
    if (!stylePack) return DEFAULT_CHARACTER_PROCESS_CONFIG
    const caps = normalizeStyleCapabilities(
      stylePack.techSpecs.artRoute,
      stylePack.capabilities,
      stylePack.techSpecs.defaultSpriteSize
    )
    return createDefaultCharacterProcessConfig(caps, stylePack.techSpecs.defaultSpriteSize)
  }, [stylePack])
  const processConfig = view?.processConfig ?? fallbackProcessConfig

  const extraEnabledActions = useMemo(() => {
    if (!view) return []
    const extras: string[] = []
    if (view.actions.idle && Object.keys(view.actions.idle).length > 0) extras.push('idle')
    if (view.actions.attack && Object.keys(view.actions.attack).length > 0) extras.push('attack')
    return extras
  }, [view])

  const motionCatalog = motionsQuery.data ?? []
  const calibrations = view?.calibrations ?? { anchors: {}, actions: {} }
  const actionOffsets = view?.actionOffsets ?? {}

  const expectedHashes = useMemo(
    () =>
      computeCharacterExpectedBakedHashes({
        view,
        config,
        processConfig,
        calibrations,
        actionOffsets,
        stylePack,
        motionCatalog,
      }),
    [view, config, processConfig, calibrations, actionOffsets, stylePack, motionCatalog]
  )

  const buffers = useCharacterVersionBuffers({
    view,
    activeAction: 'walk',
    extraEnabledActions,
    expectedMasterBakedHash: expectedHashes.expectedMasterBakedHash,
    getExpectedActionDirBakedHash: expectedHashes.getExpectedActionDirBakedHash,
  })

  const processed = useProcessedCharacter({
    view,
    characterName: view?.name ?? '主角',
    config,
    processConfig,
    calibrations,
    actionOffsets,
    actionFps: view?.actionFps ?? { walk: 10, idle: 6, attack: 12 },
    activeAction: 'walk',
    stylePack,
    motionCatalog,
    rawMasterBuf: buffers.rawMasterBuf,
    rawAnchors: buffers.rawAnchors,
    rawActionFrames: buffers.rawActionFrames,
    actionManualOverrides: buffers.actionManualOverrides,
    bakedMaster: buffers.bakedMaster,
    bakedActions: buffers.bakedActions,
  })

  return {
    runtime: processed.runtime,
    hasCharacter: Boolean(view && processed.runtime.hasSprite),
    previewUrl: view?.master?.bakedUrl || view?.master?.imageUrl || null,
    characterName: view?.name ?? null,
    isLoading: Boolean(gameId && characterId && (charQuery.isLoading || buffers.isLoadingPrimary)),
  }
}
