import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import {
  computeInteractionResumeKey,
  GEMINI_BATCH_MAX_CONCURRENCY,
  isGeminiQuotaOrCapacityError,
  runBackgroundInteraction,
  runGeminiBatch,
  type BackgroundInteractionClient,
} from '../geminiClient.js'
import {
  compactReferencePngBase64,
  encodePngBufferToLosslessWebp,
} from '../templateRenderer.js'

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

describe('Step 2: runBackgroundInteraction & lossless WebP reference compaction', () => {
  it('submits background=true interaction, polls past transient errors, and clears disk cache on completion', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-bg-poll-'))
    try {
      let createCalls = 0
      let getCalls = 0
      const mockClient: BackgroundInteractionClient = {
        interactions: {
          create: async (params) => {
            createCalls++
            expect(params.background).toBe(true)
            expect(params.store).toBe(true)
            return { id: 'int_101', status: 'in_progress' }
          },
          get: async (id) => {
            getCalls++
            expect(id).toBe('int_101')
            if (getCalls === 1) return { id, status: 'in_progress' }
            if (getCalls === 2) throw new Error('ECONNRESET transient socket glitch')
            return { id, status: 'completed', output_text: 'DONE_101' }
          },
        },
      }

      const out = (await runBackgroundInteraction(
        mockClient,
        { model: 'gemini-nano-banana-3', input: 'hello' },
        { cacheDir: tmpDir, pollIntervalMs: 50, maxWaitMs: 5000, label: 'test-poll' }
      )) as { id: string; status: string; output_text: string }

      expect(createCalls).toBe(1)
      expect(getCalls).toBe(3)
      expect(out.output_text).toBe('DONE_101')
      // Cache file should be deleted upon completion
      expect(fs.readdirSync(tmpDir)).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('resumes an already-completed persisted interaction from disk at $0 without calling create() again', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-bg-resume-'))
    try {
      const payload = { model: 'gemini-nano-banana-3', input: 'resumable-scene-layer-1' }
      const resumeKey = computeInteractionResumeKey(payload)
      fs.writeFileSync(
        path.join(tmpDir, `${resumeKey}.json`),
        JSON.stringify({
          key: resumeKey,
          interactionId: 'int_paid_earlier',
          model: 'gemini-nano-banana-3',
          createdAt: Date.now(),
        })
      )

      let createCalls = 0
      let getCalls = 0
      const mockClient: BackgroundInteractionClient = {
        interactions: {
          create: async () => {
            createCalls++
            return { id: 'should_not_happen', status: 'completed' }
          },
          get: async (id) => {
            getCalls++
            expect(id).toBe('int_paid_earlier')
            return { id, status: 'completed', output_text: 'RECOVERED_FREE' }
          },
        },
      }

      const out = (await runBackgroundInteraction(mockClient, payload, {
        cacheDir: tmpDir,
        pollIntervalMs: 50,
      })) as { output_text: string }

      expect(createCalls).toBe(0)
      expect(getCalls).toBe(1)
      expect(out.output_text).toBe('RECOVERED_FREE')
      expect(fs.readdirSync(tmpDir)).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('falls back cleanly to synchronous create when background=true is explicitly unsupported', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-bg-fallback-'))
    try {
      let calls = 0
      const mockClient: BackgroundInteractionClient = {
        interactions: {
          create: async (params) => {
            calls++
            if (params.background) {
              throw new Error('HTTP 400 INVALID_ARGUMENT: background mode is not supported')
            }
            return { id: 'int_sync', status: 'completed', output_text: 'SYNC_OK' }
          },
          get: async () => {
            throw new Error('should not poll')
          },
        },
      }

      const out = (await runBackgroundInteraction(
        mockClient,
        { model: 'test-model', input: 'sync' },
        { cacheDir: tmpDir, pollIntervalMs: 50 }
      )) as { output_text: string }

      expect(calls).toBe(2)
      expect(out.output_text).toBe('SYNC_OK')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('losslessly compacts reference PNGs to smaller RGBA WebP via bundled ffmpeg-static', () => {
    const w = 192
    const h = 192
    const png = new PNG({ width: w, height: h })
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        const inCircle = (x - 96) ** 2 + (y - 96) ** 2 <= 64 ** 2
        if (inCircle) {
          png.data[i] = (x * 3 + y) & 255
          png.data[i + 1] = (x + y * 2) & 255
          png.data[i + 2] = ((x ^ y) * 2) & 255
          png.data[i + 3] = 255
        } else {
          png.data[i] = 0
          png.data[i + 1] = 0
          png.data[i + 2] = 0
          png.data[i + 3] = 0
        }
      }
    }
    const pngBuf = PNG.sync.write(png)
    const webpBuf = encodePngBufferToLosslessWebp(pngBuf)
    expect(webpBuf).not.toBeNull()
    expect(webpBuf!.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(webpBuf!.subarray(8, 12).toString('ascii')).toBe('WEBP')
    expect(webpBuf!.readUInt32LE(4)).toBe(webpBuf!.length - 8)
    expect(webpBuf!.length).toBeLessThan(pngBuf.length)

    const compact = compactReferencePngBase64(pngBuf.toString('base64'), 'image/png', 192)
    expect(compact.mime_type).toBe('image/webp')
    expect(Buffer.from(compact.data, 'base64').length).toBeLessThan(pngBuf.length)
  })

  it('aborts immediately on poll #1 when a background interaction transitions to failed with errors[]', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-bg-fail-'))
    try {
      let pollCalls = 0
      const mockClient: BackgroundInteractionClient = {
        interactions: {
          create: async () => ({ id: 'int_will_fail', status: 'in_progress' }),
          get: async () => {
            pollCalls++
            return {
              id: 'int_will_fail',
              status: 'failed',
              errors: [{ code: 'INVALID_ARGUMENT', message: 'Scale exceeds 4x limit' }],
            }
          },
        },
      }

      await expect(
        runBackgroundInteraction(
          mockClient,
          { model: 'gemini-nano-banana-3', input: 'fail-test' },
          { cacheDir: tmpDir, pollIntervalMs: 50, maxWaitMs: 5000 }
        )
      ).rejects.toThrow(/\[INVALID_ARGUMENT\] Scale exceeds 4x limit/)

      // Must stop after the very first failed poll (never catch its own terminal error and loop!)
      expect(pollCalls).toBe(1)
      expect(fs.readdirSync(tmpDir)).toEqual([])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
