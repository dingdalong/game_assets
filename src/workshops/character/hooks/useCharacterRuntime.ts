import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { StylePack } from '@shared/types'
import { useTRPC } from '@/app/trpc'
import type { PlayableCharacterRuntime } from '@/lib/characterRuntime'
import { DEFAULT_CHARACTER_CONFIG, DEFAULT_CHARACTER_PROCESS_CONFIG } from '../constants'
import { useProcessedCharacter } from './useProcessedCharacter'
import { useCharacterVersionBuffers } from './useVersionFrames'

export interface UseCharacterRuntimeResult {
  runtime: PlayableCharacterRuntime
  hasCharacter: boolean
  previewUrl: string | null
  characterName: string | null
  isLoading: boolean
}

/**
 * Shared React Query hook compiling a character from the new Character Workshop storage into
 * a live `PlayableCharacterRuntime` for legacy / unmigrated Scene, Prop, UI, and Bundle workshops.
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
  const processConfig = view?.processConfig ?? DEFAULT_CHARACTER_PROCESS_CONFIG

  const extraEnabledActions = useMemo(() => {
    if (!view) return []
    const extras: string[] = []
    if (view.actions.idle && Object.keys(view.actions.idle).length > 0) extras.push('idle')
    if (view.actions.attack && Object.keys(view.actions.attack).length > 0) extras.push('attack')
    return extras
  }, [view])

  const buffers = useCharacterVersionBuffers({
    view,
    activeAction: 'walk',
    extraEnabledActions,
  })

  const processed = useProcessedCharacter({
    view,
    characterName: view?.name ?? '主角',
    config,
    processConfig,
    calibrations: view?.calibrations ?? { anchors: {}, actions: {} },
    actionOffsets: view?.actionOffsets ?? {},
    actionFps: view?.actionFps ?? { walk: 10, idle: 6, attack: 12 },
    activeAction: 'walk',
    stylePack,
    motionCatalog: motionsQuery.data ?? [],
    rawMasterBuf: buffers.rawMasterBuf,
    rawAnchors: buffers.rawAnchors,
    rawActionFrames: buffers.rawActionFrames,
    actionManualOverrides: buffers.actionManualOverrides,
    bakedMaster: buffers.bakedMaster,
    bakedActions: buffers.bakedActions,
  })

  const hasAnyVisual = Boolean(
    buffers.rawMasterBuf ||
      buffers.bakedMaster ||
      Object.keys(buffers.rawAnchors).length > 0 ||
      Object.keys(buffers.rawActionFrames.walk ?? {}).length > 0
  )

  return {
    runtime: processed.runtime,
    hasCharacter: Boolean(view && hasAnyVisual),
    previewUrl: view?.master?.bakedUrl || view?.master?.imageUrl || null,
    characterName: view?.name ?? null,
    isLoading: Boolean(gameId && characterId && (charQuery.isLoading || buffers.isLoadingPrimary)),
  }
}
