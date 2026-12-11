import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_COLOR_GRADE_CONFIG, type ColorGradeConfig } from '@shared/types'
import { sendKeepaliveJson } from '@/app/keepaliveClient'
import {
  runSerializedDraftPersist,
  type SaveStatus,
  type SerializedPersistRefs,
} from '../useDebouncedDraftAutosave'

interface TestDraft {
  id: string
  value: number
}

describe('useDebouncedDraftAutosave serialized persistence, failure re-dirty & keepalive guards', () => {
  it('serializes overlapping flushes via inFlightRef so edits land strictly in order', async () => {
    const refs: SerializedPersistRefs<TestDraft> = {
      draftRef: { current: { id: 'game_1', value: 10 } },
      isDirtyRef: { current: false },
      inFlightRef: { current: null },
    }
    const order: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })

    const persist = vi.fn(async (snap: TestDraft) => {
      order.push(`start:${snap.value}`)
      if (snap.value === 10) await firstGate
      order.push(`end:${snap.value}`)
      return snap
    })
    const statuses: SaveStatus[] = []

    const p1 = runSerializedDraftPersist({
      snapshot: { id: 'game_1', value: 10 },
      refs,
      persist,
      setDraft: () => {},
      setSaveStatus: (s) => statuses.push(s),
    })

    refs.draftRef.current = { id: 'game_1', value: 25 }
    refs.isDirtyRef.current = false
    const p2 = runSerializedDraftPersist({
      snapshot: { id: 'game_1', value: 25 },
      refs,
      persist,
      setDraft: () => {},
      setSaveStatus: (s) => statuses.push(s),
    })

    releaseFirst()
    await Promise.all([p1, p2])

    expect(order).toEqual(['start:10', 'end:10', 'start:25', 'end:25'])
    expect(statuses[statuses.length - 1]).toBe('idle')
    expect(refs.isDirtyRef.current).toBe(false)
    expect(refs.inFlightRef.current).toBeNull()
  })

  it('restores isDirtyRef=true when persistence fails for the active draft so later flush/pagehide retries', async () => {
    const snap: TestDraft = { id: 'scene_1', value: 42 }
    const refs: SerializedPersistRefs<TestDraft> = {
      draftRef: { current: snap },
      isDirtyRef: { current: false },
      inFlightRef: { current: null },
    }
    const statuses: SaveStatus[] = []
    const onPersistError = vi.fn()

    await runSerializedDraftPersist({
      snapshot: snap,
      refs,
      persist: async () => {
        throw new Error('disk busy')
      },
      setDraft: () => {},
      setSaveStatus: (s) => statuses.push(s),
      onPersistError,
    })

    expect(refs.isDirtyRef.current).toBe(true)
    expect(statuses[statuses.length - 1]).toBe('error')
    expect(onPersistError).toHaveBeenCalledTimes(1)
  })

  it('does not pollute newly selected asset status or isDirtyRef when previous asset save fails', async () => {
    const refs: SerializedPersistRefs<TestDraft> = {
      draftRef: { current: { id: 'game_A', value: 30 } },
      isDirtyRef: { current: false },
      inFlightRef: { current: null },
    }
    let rejectOld!: (err: Error) => void
    const oldGate = new Promise<TestDraft>((_, rej) => {
      rejectOld = rej
    })
    const statuses: SaveStatus[] = []

    const pOld = runSerializedDraftPersist({
      snapshot: { id: 'game_A', value: 30 },
      refs,
      persist: async () => oldGate,
      setDraft: () => {},
      setSaveStatus: (s) => statuses.push(s),
    })

    // User switches to game_B before game_A's request rejects
    refs.draftRef.current = { id: 'game_B', value: 0 }
    refs.isDirtyRef.current = false
    statuses.length = 0

    rejectOld(new Error('network error'))
    await pOld

    expect(refs.isDirtyRef.current).toBe(false)
    expect(statuses).toEqual([])
  })

  it('sends pagehide color-grade updates with keepalive: true to tRPC endpoint', () => {
    const mockFetch = vi.fn(async () => new Response('{}', { status: 200 }))
    const grade: ColorGradeConfig = { ...DEFAULT_COLOR_GRADE_CONFIG, enabled: true, vignette: 35 }

    sendKeepaliveJson(
      '/api/trpc/bundle.updateColorGrade',
      { gameId: 'game_k1', colorGrade: grade },
      { label: 'bundle.updateColorGrade(game_k1)', fetchFn: mockFetch as unknown as typeof fetch }
    )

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
