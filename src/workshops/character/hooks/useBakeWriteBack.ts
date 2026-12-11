import { useEffect, useRef } from 'react'
import { CANONICAL_5, DIRECTIONS_8, type ActionType, type Direction8, type DirectionMode } from '@shared/types'
import { actionDirSlot, masterSlot, type CharacterSingleSlot, type CharacterView } from '@shared/character'
import { composeSpriteSheet, type PixelBuffer } from '@shared/pixelCore'
import { trpcClient } from '@/app/trpc'
import { uploadFile } from '@/app/uploadFile'
import { pixelBufferToPngBlob } from '@/lib/exporters'

interface BakeQueueItem {
  key: string
  slot: CharacterSingleSlot
  versionId?: string
  processHash: string
  buffer: PixelBuffer
  frameSize: number
  cols?: number
  rows?: number
  frameCount?: number
}

export interface UseBakeWriteBackParams {
  gameId: string | null
  characterId: string | null
  demoMode: boolean
  view: CharacterView | null
  directionMode: DirectionMode
  activeAction: ActionType
  processedMaster: PixelBuffer | null
  expectedMasterBakedHash: string
  processedActiveActionFrames: Record<Direction8, PixelBuffer[]>
  activeActionFrameSize: number
  computeActionDirBakedHash: (action: ActionType, dir: Direction8) => string
  /** Set false when active action frames were not computed on the current step (e.g. Step ①/②) */
  bakeActions?: boolean
}

/**
 * Debounced background bake cache writer (real mode only).
 * Persists computed `processedMaster` and active action strip PNGs via binary `uploadFile` +
 * `trpc.character.commitBake` at 1 item / 40ms tick so future reloads hit 0ms CPU cache.
 */
export function useBakeWriteBack({
  gameId,
  characterId,
  demoMode,
  view,
  directionMode,
  activeAction,
  processedMaster,
  expectedMasterBakedHash,
  processedActiveActionFrames,
  activeActionFrameSize,
  computeActionDirBakedHash,
  bakeActions = true,
}: UseBakeWriteBackParams): void {
  const writtenKeysRef = useRef<Set<string>>(new Set())

  // Clear previously tracked bake keys whenever the active character changes so long sessions stay bounded
  useEffect(() => {
    writtenKeysRef.current.clear()
  }, [characterId])

  useEffect(() => {
    if (demoMode || !gameId || !characterId || !view || view.id !== characterId) return

    const queue: BakeQueueItem[] = []

    // 1. Master bake candidate
    if (
      view.master &&
      processedMaster &&
      view.master.bakedProcessHash !== expectedMasterBakedHash
    ) {
      const key = `${characterId}:master:${view.master.versionId}:${expectedMasterBakedHash}`
      if (!writtenKeysRef.current.has(key)) {
        queue.push({
          key,
          slot: masterSlot(),
          versionId: view.master.versionId,
          processHash: expectedMasterBakedHash,
          buffer: processedMaster,
          frameSize: processedMaster.width,
          cols: 1,
          rows: 1,
          frameCount: 1,
        })
      }
    }

    // 2. Active action canonical direction bake candidates (only when actions were actually computed)
    const dirsToBake: Direction8[] =
      directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
    const actionMap = bakeActions ? view.actions[activeAction] : undefined
    if (actionMap) {
      for (const dir of dirsToBake) {
        const asset = actionMap[dir]
        const frames = processedActiveActionFrames[dir]
        if (!asset || !frames || frames.length === 0) continue
        const hash = computeActionDirBakedHash(activeAction, dir)
        if (asset.bakedProcessHash === hash) continue
        const key = `${characterId}:action:${activeAction}:${dir}:${asset.versionId}:${hash}`
        if (writtenKeysRef.current.has(key)) continue
        const strip = composeSpriteSheet([frames])
        queue.push({
          key,
          slot: actionDirSlot(activeAction, dir),
          versionId: asset.versionId,
          processHash: hash,
          buffer: strip,
          frameSize: activeActionFrameSize,
          cols: frames.length,
          rows: 1,
          frameCount: frames.length,
        })
      }
    }

    if (queue.length === 0) return

    let disposed = false
    const controller = new AbortController()
    const startTimer = window.setTimeout(() => {
      void (async () => {
        for (const item of queue) {
          if (disposed) return
          if (writtenKeysRef.current.has(item.key)) continue
          writtenKeysRef.current.add(item.key)
          try {
            const blob = await pixelBufferToPngBlob(item.buffer)
            if (disposed) return
            const uploaded = await uploadFile(blob, gameId, {
              filename: `bake_${item.slot.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`,
              contentType: 'image/png',
              signal: controller.signal,
            })
            if (disposed) return
            await trpcClient.character.commitBake.mutate({
              gameId,
              id: characterId,
              slot: item.slot,
              versionId: item.versionId,
              processHash: item.processHash,
              uploadId: uploaded.uploadId,
              frameSize: item.frameSize,
              cols: item.cols,
              rows: item.rows,
              frameCount: item.frameCount,
            })
          } catch (err) {
            // Allow retry later if transient error occurred
            writtenKeysRef.current.delete(item.key)
            if (!disposed && !(err instanceof DOMException && err.name === 'AbortError')) {
              console.warn(`[useBakeWriteBack] Failed to commit bake cache for ${item.slot}:`, err)
            }
          }
          if (disposed) return
          await new Promise((r) => window.setTimeout(r, 40))
        }
      })()
    }, 900)

    return () => {
      disposed = true
      window.clearTimeout(startTimer)
      controller.abort()
    }
  }, [
    gameId,
    characterId,
    demoMode,
    view,
    directionMode,
    activeAction,
    processedMaster,
    expectedMasterBakedHash,
    processedActiveActionFrames,
    activeActionFrameSize,
    computeActionDirBakedHash,
    bakeActions,
  ])
}
