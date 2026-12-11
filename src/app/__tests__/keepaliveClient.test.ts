import { describe, expect, it, vi } from 'vitest'
import {
  KEEPALIVE_SAFE_BYTES,
  measureUtf8Bytes,
  sendKeepaliveJson,
} from '../keepaliveClient'
import { buildDraftKeepalivePayload } from '../../workshops/character/hooks/useDraftAutosave'

describe('keepaliveClient 60KB cap & fallback degradation', () => {
  it('sends payload directly when within KEEPALIVE_SAFE_BYTES and catches async rejections', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rejectFetch = vi.fn(async () => {
      throw new Error('keepalive quota exceeded')
    })

    const res = sendKeepaliveJson(
      '/api/test',
      { gameId: 'g1', name: 'Hero' },
      { fetchFn: rejectFetch as unknown as typeof fetch, label: 'test.small' }
    )
    expect(res.sent).toBe(true)
    expect(res.usedFallback).toBe(false)
    expect(res.byteLength).toBeLessThan(KEEPALIVE_SAFE_BYTES)
    expect(rejectFetch).toHaveBeenCalledTimes(1)

    await Promise.resolve()
    await Promise.resolve()
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('degrades to fallbackPayload when primary payload exceeds 60 KiB', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const okFetch = vi.fn(async () => new Response('{}', { status: 200 }))
    const oversized = { gameId: 'g1', name: 'Hero', blob: '中'.repeat(25_000) } // ~75KB UTF-8
    const slim = { gameId: 'g1', name: 'Hero' }

    expect(measureUtf8Bytes(JSON.stringify(oversized))).toBeGreaterThan(KEEPALIVE_SAFE_BYTES)

    const res = sendKeepaliveJson('/api/test', oversized, {
      fallbackPayload: slim,
      fetchFn: okFetch as unknown as typeof fetch,
      label: 'test.oversized',
    })
    expect(res.sent).toBe(true)
    expect(res.usedFallback).toBe(true)
    expect(okFetch).toHaveBeenCalledWith(
      '/api/test',
      expect.objectContaining({
        body: JSON.stringify(slim),
        keepalive: true,
      })
    )
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('skips sending when oversized with no valid fallback', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const okFetch = vi.fn(async () => new Response('{}', { status: 200 }))
    const oversized = { gameId: 'g1', data: 'a'.repeat(KEEPALIVE_SAFE_BYTES + 1024) }

    const res = sendKeepaliveJson('/api/test', oversized, {
      fetchFn: okFetch as unknown as typeof fetch,
      label: 'test.no-fallback',
    })
    expect(res.sent).toBe(false)
    expect(okFetch).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()
  })
})

describe('buildDraftKeepalivePayload sparse calibration/offset diff', () => {
  it('emits only changed action/direction offsets and calibrations relative to baseline', () => {
    const baseAnchor = {
      coreTopNorm: 0.2,
      coreBottomNorm: 0.85,
      pivotXNorm: 0.5,
      source: 'manual' as const,
      updatedAt: '2026-12-11T00:00:00.000Z',
    }
    const changedAnchor = {
      coreTopNorm: 0.22,
      coreBottomNorm: 0.86,
      pivotXNorm: 0.5,
      source: 'manual' as const,
      updatedAt: '2026-12-11T00:01:00.000Z',
    }
    const baseline = {
      characterId: 'c1',
      name: 'Knight',
      config: {} as never,
      processConfig: {} as never,
      bible: null,
      pinnedActions: ['walk', 'idle'],
      actionFps: { walk: 8 },
      calibrations: {
        master: baseAnchor,
        anchors: {
          S: baseAnchor,
          E: baseAnchor,
        },
        actions: {
          walk: {
            S: baseAnchor,
          },
        },
      },
      actionOffsets: {
        walk: {
          S: [{ dx: 0, dy: 0 }],
          E: [{ dx: 1, dy: 0 }],
        },
      },
    }

    const payload = buildDraftKeepalivePayload(
      'g1',
      {
        calibrations: {
          ...baseline.calibrations,
          anchors: {
            ...baseline.calibrations.anchors,
            E: changedAnchor,
          },
        },
        actionOffsets: {
          walk: {
            S: [{ dx: 0, dy: 0 }], // unchanged
            E: [{ dx: 2, dy: -1 }], // changed!
          },
        },
      },
      baseline
    )

    expect(payload).toEqual({
      gameId: 'g1',
      calibrations: {
        anchors: {
          E: changedAnchor,
        },
      },
      actionOffsets: {
        walk: {
          E: [{ dx: 2, dy: -1 }],
        },
      },
    })
  })
})
