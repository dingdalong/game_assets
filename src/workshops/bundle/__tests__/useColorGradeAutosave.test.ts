import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_COLOR_GRADE_CONFIG, type ColorGradeConfig } from '@shared/types'
import {
  flushColorGradeSerialized,
  sendColorGradeKeepalive,
  type ColorGradeFlushRefs,
  type GradeSaveStatus,
} from '../hooks/useColorGradeAutosave'

describe('useColorGradeAutosave concurrency and keepalive guards', () => {
  it('serializes overlapping flushes via inFlightRef so edits land strictly in order', async () => {
    const refs: ColorGradeFlushRefs = {
      dirtyRef: { current: true },
      inFlightRef: { current: null },
      latestGameIdRef: { current: 'game_1' },
      disabledRef: { current: false },
    }
    const order: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })

    const onPersist = vi.fn(async (_gid: string, cfg: ColorGradeConfig) => {
      order.push(`start:${cfg.exposure}`)
      if (cfg.exposure === 10) {
        await firstGate
      }
      order.push(`end:${cfg.exposure}`)
    })
    const statuses: GradeSaveStatus[] = []

    const p1 = flushColorGradeSerialized({
      targetGameId: 'game_1',
      snapshot: { ...DEFAULT_COLOR_GRADE_CONFIG, exposure: 10 },
      refs,
      onPersist,
      setSaveStatus: (s) => statuses.push(s),
    })

    // Second edit queued while first save is still in-flight
    refs.dirtyRef.current = true
    const p2 = flushColorGradeSerialized({
      targetGameId: 'game_1',
      snapshot: { ...DEFAULT_COLOR_GRADE_CONFIG, exposure: 25 },
      refs,
      onPersist,
      setSaveStatus: (s) => statuses.push(s),
    })

    releaseFirst()
    await Promise.all([p1, p2])

    expect(order).toEqual(['start:10', 'end:10', 'start:25', 'end:25'])
    expect(statuses[statuses.length - 1]).toBe('idle')
    expect(refs.inFlightRef.current).toBeNull()
  })

  it('does not pollute newly selected game status or dirtyRef when previous game save fails', async () => {
    const refs: ColorGradeFlushRefs = {
      dirtyRef: { current: true },
      inFlightRef: { current: null },
      latestGameIdRef: { current: 'game_A' },
      disabledRef: { current: false },
    }
    let rejectOld!: (err: Error) => void
    const oldGate = new Promise<void>((_, rej) => {
      rejectOld = rej
    })
    const statuses: GradeSaveStatus[] = []

    const pOld = flushColorGradeSerialized({
      targetGameId: 'game_A',
      snapshot: { ...DEFAULT_COLOR_GRADE_CONFIG, contrast: 30 },
      refs,
      onPersist: async () => oldGate,
      setSaveStatus: (s) => statuses.push(s),
    })

    // User switches to game_B before game_A's request fails
    refs.latestGameIdRef.current = 'game_B'
    refs.dirtyRef.current = false
    statuses.length = 0

    rejectOld(new Error('network error'))
    await pOld

    expect(refs.dirtyRef.current).toBe(false)
    expect(statuses).toEqual([])
  })

  it('sends pagehide color-grade updates with keepalive: true to tRPC endpoint', () => {
    const mockFetch = vi.fn(async () => new Response('{}', { status: 200 }))
    const grade: ColorGradeConfig = { ...DEFAULT_COLOR_GRADE_CONFIG, enabled: true, vignette: 35 }

    sendColorGradeKeepalive('game_k1', grade, mockFetch as unknown as typeof fetch)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/trpc/bundle.updateColorGrade',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameId: 'game_k1', colorGrade: grade }),
      })
    )
  })
})
