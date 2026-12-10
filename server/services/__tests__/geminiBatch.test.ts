import { describe, expect, it } from 'vitest'
import {
  GEMINI_BATCH_MAX_CONCURRENCY,
  isGeminiQuotaOrCapacityError,
  runGeminiBatch,
} from '../geminiClient.js'

describe('isGeminiQuotaOrCapacityError', () => {
  it('detects 429, RESOURCE_EXHAUSTED, 503, and UNAVAILABLE errors', () => {
    expect(isGeminiQuotaOrCapacityError(new Error('HTTP 429 Too Many Requests'))).toBe(true)
    expect(isGeminiQuotaOrCapacityError(new Error('RESOURCE_EXHAUSTED: quota exceeded'))).toBe(true)
    expect(isGeminiQuotaOrCapacityError(new Error('503 Service Unavailable'))).toBe(true)
    expect(isGeminiQuotaOrCapacityError(new Error('Model overloaded / UNAVAILABLE'))).toBe(true)
  })

  it('ignores non-quota validation and parsing errors', () => {
    expect(isGeminiQuotaOrCapacityError(new Error('HTTP 400 Invalid aspect ratio'))).toBe(false)
    expect(isGeminiQuotaOrCapacityError(new Error('Unexpected token in JSON'))).toBe(false)
  })
})

describe('runGeminiBatch', () => {
  it('enforces strict max concurrency of 3 even when a higher limit is requested', async () => {
    let active = 0
    let peak = 0
    const items = [0, 1, 2, 3, 4, 5, 6]

    const res = await runGeminiBatch(
      items,
      async (n) => {
        active++
        if (active > peak) peak = active
        await new Promise((r) => setTimeout(r, 15 + (6 - n) * 4))
        active--
        return n * 10
      },
      { maxConcurrency: 8 }
    )

    expect(peak).toBeLessThanOrEqual(GEMINI_BATCH_MAX_CONCURRENCY)
    expect(peak).toBe(3)
    expect(res.abortedByQuota).toBe(false)
    expect(res.failed).toHaveLength(0)
    expect(res.skipped).toHaveLength(0)
    // Results stay sorted by original index despite reverse completion times
    expect(res.succeeded.map((s) => s.value)).toEqual([0, 10, 20, 30, 40, 50, 60])
  })

  it('trips circuit breaker immediately on 429 while preserving in-flight succeeded items', async () => {
    const started: number[] = []
    const items = [0, 1, 2, 3, 4, 5]

    const res = await runGeminiBatch(
      items,
      async (n) => {
        started.push(n)
        if (n === 0) {
          await new Promise((r) => setTimeout(r, 5))
          throw new Error('429 RESOURCE_EXHAUSTED: quota exhausted')
        }
        await new Promise((r) => setTimeout(r, 25))
        return `ok_${n}`
      },
      { maxConcurrency: 3 }
    )

    expect(res.abortedByQuota).toBe(true)
    expect(res.abortReason).toContain('限流')
    // Only the initial 3 in-flight items were ever started; queued items 3, 4, 5 were never dispatched
    expect(started.sort((a, b) => a - b)).toEqual([0, 1, 2])
    expect(res.succeeded.map((s) => s.item)).toEqual([1, 2])
    expect(res.failed.map((f) => f.item)).toEqual([0])
    expect(res.failed[0].isQuotaError).toBe(true)
    expect(res.skipped.map((s) => s.item)).toEqual([3, 4, 5])
  })

  it('does not abort remaining items on non-quota single-item errors', async () => {
    const res = await runGeminiBatch(
      ['a', 'b', 'c', 'd'],
      async (ch) => {
        if (ch === 'b') throw new Error('400 malformed output')
        return ch.toUpperCase()
      },
      { maxConcurrency: 2 }
    )

    expect(res.abortedByQuota).toBe(false)
    expect(res.succeeded.map((s) => s.value)).toEqual(['A', 'C', 'D'])
    expect(res.failed.map((f) => f.item)).toEqual(['b'])
    expect(res.failed[0].isQuotaError).toBe(false)
    expect(res.skipped).toHaveLength(0)
  })

  it('handles empty inputs gracefully', async () => {
    const res = await runGeminiBatch([], async (x: number) => x)
    expect(res).toEqual({
      succeeded: [],
      failed: [],
      skipped: [],
      abortedByQuota: false,
    })
  })
})
