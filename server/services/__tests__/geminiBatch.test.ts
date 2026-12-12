import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { setDefaultBaseUrls } from '@google/genai'
import { PNG } from 'pngjs'
import { describe, expect, it, vi } from 'vitest'
import {
  createGeminiScheduler,
  GEMINI_LANE_CONCURRENCY,
} from '../../jobs/geminiScheduler.js'
import { isAbortError, runWithJobContext } from '../../jobs/jobContext.js'
import { createBillingStore } from '../../storage/billingStore.js'
import {
  buildSdkRetryOptions,
  callGemini,
  createGeminiClient,
  formatGeminiError,
  isGeminiCircuitOpenError,
  isGeminiQuotaOrCapacityError,
  runBackgroundInteraction,
  runGeminiBatch,
  type BackgroundInteractionClient,
} from '../geminiClient.js'
import {
  compactReferencePngBase64,
  encodePngBufferToLosslessWebp,
} from '../templateRenderer.js'

describe('buildSdkRetryOptions', () => {
  it('configures attempt-count-backoff with retry_codes=[5XX] and excludes 429', () => {
    const opts = buildSdkRetryOptions(1)
    expect(opts).toEqual({
      retries: {
        strategy: 'attempt-count-backoff',
        maxRetries: 1,
        retryConnectionErrors: true,
      },
      retry_codes: ['5XX'],
    })
    expect(opts.retry_codes).not.toContain('429')
  })

  it('uses strategy=none when maxRetries is 0 (e.g. connection tests)', () => {
    expect(buildSdkRetryOptions(0)).toEqual({
      retries: { strategy: 'none' },
      retry_codes: ['5XX'],
    })
  })

  it('mounts geminiScheduler and JobContext AbortSignal onto createGeminiClient.interactions.create', async () => {
    const scheduler = createGeminiScheduler()
    scheduler.tripCircuit('image', 'HTTP 429 test')

    const ai = createGeminiClient('test-api-key-only', {
      proxyUrl: 'direct',
      scheduler,
    })

    // Image call is immediately skipped by the tripped image lane before touching network
    await expect(
      ai.interactions.create({
        model: 'gemini-nano-banana-3',
        input: 'blocked-by-circuit',
      } as never)
    ).rejects.toSatisfy(isGeminiCircuitOpenError)

    // Pre-aborted JobContext signal aborts text lane immediately before touching network
    const ctrl = new AbortController()
    ctrl.abort('stop now')
    await expect(
      runWithJobContext(
        {
          jobId: 'job-client-abort',
          scope: { kind: 'styles' },
          signal: ctrl.signal,
        },
        () =>
          ai.interactions.create({
            model: 'gemini-4-hydrogen',
            input: 'aborted-before-send',
          } as never)
      )
    ).rejects.toSatisfy(isAbortError)
  })

  it('recognizes @google/genai APIUserAbortError / RequestAbortedError and nested causes as abort errors', () => {
    const sdkAbort = new Error('Request aborted by client: AbortError')
    sdkAbort.name = 'APIUserAbortError'
    const reqAbort = new Error('Request aborted')
    reqAbort.name = 'RequestAbortedError'
    const wrapped = new Error('outer failure', { cause: sdkAbort })
    const codeAbort = Object.assign(new Error('aborted'), { code: 'ABORT_ERR' })

    expect(isAbortError(sdkAbort)).toBe(true)
    expect(isAbortError(reqAbort)).toBe(true)
    expect(isAbortError(wrapped)).toBe(true)
    expect(isAbortError(codeAbort)).toBe(true)
    expect(formatGeminiError(sdkAbort)).toBe('任务已取消')
    expect(formatGeminiError(reqAbort)).toBe('任务已取消')
    expect(formatGeminiError(wrapped)).toBe('任务已取消')
  })

  it('aborts createGeminiClient before response headers arrive even after Request.clone() GC, and keeps cancel() isolated from aborted JobContext', async () => {
    let resolveReqReceived!: () => void
    let resolveServerClosed!: () => void
    const reqReceived = new Promise<void>((resolve) => {
      resolveReqReceived = resolve
    })
    const serverClosed = new Promise<void>((resolve) => {
      resolveServerClosed = resolve
    })
    const cancelPaths: string[] = []
    const timers: NodeJS.Timeout[] = []

    const server = http.createServer((req, res) => {
      if (req.url?.includes(':cancel') || req.url?.includes('/cancel')) {
        cancelPaths.push(req.url)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'int_live_cancel', status: 'cancelled' }))
        return
      }
      resolveReqReceived()
      // Intentionally withhold response headers until aborted
      const t = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ id: 'int_too_late', status: 'completed' }))
        }
      }, 15_000)
      timers.push(t)
      req.once('close', () => {
        clearTimeout(t)
        resolveServerClosed()
      })
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const { port } = server.address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${port}`

    setDefaultBaseUrls({ geminiUrl: baseUrl })
    try {
      const scheduler = createGeminiScheduler()
      const ai = createGeminiClient('test-api-key', {
        proxyUrl: 'direct',
        maxRetries: 0,
        scheduler,
      })

      const ac = new AbortController()
      const pending = ai.interactions.create(
        { model: 'gemini-4-hydrogen', input: 'hang-before-headers' } as never,
        { signal: ac.signal }
      )

      await reqReceived
      // Provoke GC across ticks to ensure Node 26 Undici Request.clone() WeakRef cannot drop abort
      for (let i = 0; i < 4; i++) {
        const churn = Array.from({ length: 10_000 }, (_, idx) => `gc-churn-${i}-${idx}`)
        expect(churn.length).toBe(10_000)
        ;(globalThis as { gc?: () => void }).gc?.()
        await new Promise((r) => setTimeout(r, 20))
      }

      const abortStart = Date.now()
      ac.abort('cancel before headers')

      let caught: unknown
      try {
        await pending
      } catch (err) {
        caught = err
      }
      expect(caught).toBeDefined()
      expect(isAbortError(caught)).toBe(true)
      expect(formatGeminiError(caught)).toBe('任务已取消')
      await serverClosed
      expect(Date.now() - abortStart).toBeLessThan(1500)

      // Calling interactions.cancel() inside an already-aborted JobContext must still succeed
      const cancelled = await runWithJobContext(
        {
          jobId: 'job-already-aborted',
          scope: { kind: 'styles' },
          signal: ac.signal,
        },
        () => ai.interactions.cancel('int_live_cancel')
      )
      expect((cancelled as { status?: string }).status).toBe('cancelled')
      expect(cancelPaths.length).toBe(1)
    } finally {
      setDefaultBaseUrls({ geminiUrl: undefined })
      for (const t of timers) clearTimeout(t)
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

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

describe('runGeminiBatch with GeminiScheduler', () => {
  it('enforces image lane concurrency of 3 via scheduler and preserves original result order', async () => {
    const scheduler = createGeminiScheduler()
    let active = 0
    let peak = 0
    const items = [0, 1, 2, 3, 4, 5, 6]

    const res = await runGeminiBatch(items, (n) =>
      scheduler.enqueue('image', async () => {
        active++
        if (active > peak) peak = active
        await new Promise((r) => setTimeout(r, 15 + (6 - n) * 4))
        active--
        return n * 10
      })
    )

    expect(peak).toBe(GEMINI_LANE_CONCURRENCY.image)
    expect(res.abortedByQuota).toBe(false)
    expect(res.failed).toHaveLength(0)
    expect(res.skipped).toHaveLength(0)
    expect(res.succeeded.map((s) => s.value)).toEqual([0, 10, 20, 30, 40, 50, 60])
  })

  it('trips scheduler circuit breaker on 429, preserves in-flight succeeded items, and classifies queued items as skipped', async () => {
    const scheduler = createGeminiScheduler({ concurrency: { image: 3 } })
    const started: number[] = []
    const items = [0, 1, 2, 3, 4, 5]

    const res = await runGeminiBatch(items, (n) =>
      scheduler.enqueue('image', async () => {
        started.push(n)
        if (n === 0) {
          await new Promise((r) => setTimeout(r, 5))
          throw new Error('429 RESOURCE_EXHAUSTED: quota exhausted')
        }
        await new Promise((r) => setTimeout(r, 25))
        return `ok_${n}`
      })
    )

    expect(res.abortedByQuota).toBe(true)
    expect(res.abortReason).toContain('限流')
    expect(started.sort((a, b) => a - b)).toEqual([0, 1, 2])
    expect(res.succeeded.map((s) => s.item)).toEqual([1, 2])
    expect(res.failed.map((f) => f.item)).toEqual([0])
    expect(res.failed[0].isQuotaError).toBe(true)
    expect(res.skipped.map((s) => s.item)).toEqual([3, 4, 5])
  })

  it('does not abort remaining items on non-quota single-item errors', async () => {
    const scheduler = createGeminiScheduler({ concurrency: { text: 2 } })
    const res = await runGeminiBatch(['a', 'b', 'c', 'd'], (ch) =>
      scheduler.enqueue('text', async () => {
        if (ch === 'b') throw new Error('400 malformed output')
        return ch.toUpperCase()
      })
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

describe('runBackgroundInteraction, cancel, $0 JobContext resume & lossless WebP compaction', () => {
  it('submits background=true interaction and polls past transient errors to completion', async () => {
    const scheduler = createGeminiScheduler()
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
      { pollIntervalMs: 50, maxWaitMs: 5000, label: 'test-poll', scheduler }
    )) as { id: string; status: string; output_text: string }

    expect(createCalls).toBe(1)
    expect(getCalls).toBe(3)
    expect(out.output_text).toBe('DONE_101')
  })

  it('calls interactions.cancel(id) immediately when aborted during polling and updates cancellable flag', async () => {
    const scheduler = createGeminiScheduler()
    const controller = new AbortController()
    const cancellableHistory: boolean[] = []
    const recorded = new Map<string, string>()

    const cancelMock = vi.fn(
      async (
        id: string,
        _params?: Record<string, unknown> | null,
        opts?: Record<string, unknown>
      ) => {
        // Cancel request MUST NOT receive the already-aborted job signal
        const sig = opts?.signal as AbortSignal | undefined
        expect(sig?.aborted).not.toBe(true)
        return { id, status: 'cancelled' }
      }
    )

    const mockClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => ({ id: 'int_cancel_me', status: 'in_progress' }),
        get: async (id) => ({ id, status: 'in_progress' }),
        cancel: cancelMock,
      },
    }

    const startedAt = Date.now()
    const runPromise = runWithJobContext(
      {
        jobId: 'job-cancel-bg',
        scope: { kind: 'game', gameId: 'rpg-1' },
        itemKey: 'dir-E',
        signal: controller.signal,
        recordInteraction: async (label, id) => {
          recorded.set(label, id)
        },
        getRecordedInteraction: (label) => recorded.get(label),
        markItemCancellable: (flag) => cancellableHistory.push(flag),
      },
      () =>
        runBackgroundInteraction(
          mockClient,
          { model: 'gemini-nano-banana-3', input: 'cancel-test' },
          {
            callLabel: 'image',
            pollIntervalMs: 5000, // Long poll interval proves sleep is interrupted immediately
            maxWaitMs: 30_000,
            scheduler,
          }
        )
    )

    // Abort while sleeping before poll #1
    await new Promise((r) => setTimeout(r, 30))
    controller.abort('user clicked cancel')

    await expect(runPromise).rejects.toSatisfy(isAbortError)
    expect(Date.now() - startedAt).toBeLessThan(1500)
    expect(recorded.get('image')).toBe('int_cancel_me')
    expect(cancelMock).toHaveBeenCalledTimes(1)
    expect(cancelMock.mock.calls[0][0]).toBe('int_cancel_me')
    expect(cancellableHistory).toEqual([true, false])
  })

  it('also calls interactions.cancel(id) when aborted mid-flight during interactions.get()', async () => {
    const scheduler = createGeminiScheduler()
    const controller = new AbortController()
    const cancelMock = vi.fn(async (id: string) => ({ id, status: 'cancelled' }))

    const mockClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => ({ id: 'int_cancel_in_get', status: 'in_progress' }),
        get: async (_id, _params, opts) => {
          const sig = opts?.signal as AbortSignal | undefined
          return new Promise((_resolve, reject) => {
            sig?.addEventListener(
              'abort',
              () => {
                const err = new Error('aborted during get')
                err.name = 'AbortError'
                reject(err)
              },
              { once: true }
            )
            // Abort right as get() is in-flight
            setTimeout(() => controller.abort(), 15)
          })
        },
        cancel: cancelMock,
      },
    }

    await expect(
      runBackgroundInteraction(
        mockClient,
        { model: 'gemini-omni-1.2-flash', input: 'video-cancel' },
        {
          signal: controller.signal,
          pollIntervalMs: 50,
          scheduler,
        }
      )
    ).rejects.toSatisfy(isAbortError)

    expect(cancelMock).toHaveBeenCalledTimes(1)
    expect(cancelMock.mock.calls[0][0]).toBe('int_cancel_in_get')
  })

  it('rejects with AbortError instead of returning stale output if aborted right as create() resolves completed', async () => {
    const scheduler = createGeminiScheduler()
    const controller = new AbortController()
    const mockClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => {
          controller.abort('cancelled right as response completed')
          return { id: 'int_raced_done', status: 'completed', output_text: 'STALE' }
        },
        get: async () => {
          throw new Error('should not poll')
        },
      },
    }

    await expect(
      runBackgroundInteraction(
        mockClient,
        { model: 'gemini-nano-banana-3', input: 'race-completed' },
        { signal: controller.signal, scheduler }
      )
    ).rejects.toSatisfy(isAbortError)
  })

  it('resumes at $0 via jobContext.getRecordedInteraction(callLabel) when completed or in_progress, and resubmits + persists when stale', async () => {
    const scheduler = createGeminiScheduler()
    const controller = new AbortController()

    // Case A: already completed -> $0 resume, create() never called, 0 scheduler calls consumed
    {
      const recorded = new Map<string, string>([['image', 'int_already_done']])
      let createCalls = 0
      let getCalls = 0
      const mockClient: BackgroundInteractionClient = {
        interactions: {
          create: async () => {
            createCalls++
            return { id: 'unexpected', status: 'completed' }
          },
          get: async (id) => {
            getCalls++
            expect(id).toBe('int_already_done')
            return { id, status: 'completed', output_text: 'FREE_RESUME_OK' }
          },
        },
      }

      const out = (await runWithJobContext(
        {
          jobId: 'job-resume-a',
          scope: { kind: 'game', gameId: 'rpg-1' },
          signal: controller.signal,
          getRecordedInteraction: (label) => recorded.get(label),
          recordInteraction: (label, id) => {
            recorded.set(label, id)
          },
        },
        () =>
          runBackgroundInteraction(
            mockClient,
            { model: 'gemini-nano-banana-3', input: 'same-item' },
            { callLabel: 'image', scheduler }
          )
      )) as { output_text: string }

      expect(out.output_text).toBe('FREE_RESUME_OK')
      expect(createCalls).toBe(0)
      expect(getCalls).toBe(1)
      expect(scheduler.getLaneStats().image.calls).toBe(0)
    }

    // Case B: still in_progress -> continues polling without calling create()
    {
      const recorded = new Map<string, string>([['image', 'int_in_flight']])
      let createCalls = 0
      let getCalls = 0
      const mockClient: BackgroundInteractionClient = {
        interactions: {
          create: async () => {
            createCalls++
            return { id: 'unexpected', status: 'in_progress' }
          },
          get: async (id) => {
            getCalls++
            expect(id).toBe('int_in_flight')
            if (getCalls === 1) return { id, status: 'in_progress' }
            return { id, status: 'completed', output_text: 'RESUMED_IN_PROGRESS' }
          },
        },
      }

      const out = (await runWithJobContext(
        {
          jobId: 'job-resume-b',
          scope: { kind: 'game', gameId: 'rpg-1' },
          signal: controller.signal,
          getRecordedInteraction: (label) => recorded.get(label),
          recordInteraction: (label, id) => {
            recorded.set(label, id)
          },
        },
        () =>
          runBackgroundInteraction(
            mockClient,
            { model: 'gemini-nano-banana-3', input: 'in-flight' },
            { callLabel: 'image', pollIntervalMs: 50, scheduler }
          )
      )) as { output_text: string }

      expect(out.output_text).toBe('RESUMED_IN_PROGRESS')
      expect(createCalls).toBe(0)
      expect(getCalls).toBe(2)
    }

    // Case C: recorded ID expired/404 -> resubmits and awaits recordInteraction BEFORE polling
    {
      const recorded = new Map<string, string>([['image', 'int_expired_404']])
      const events: string[] = []
      const mockClient: BackgroundInteractionClient = {
        interactions: {
          create: async () => {
            events.push('create')
            return { id: 'int_fresh_2', status: 'in_progress' }
          },
          get: async (id) => {
            events.push(`get:${id}`)
            if (id === 'int_expired_404') {
              throw new Error('HTTP 404 Not Found')
            }
            return { id, status: 'completed', output_text: 'FRESH_RESULT' }
          },
        },
      }

      const out = (await runWithJobContext(
        {
          jobId: 'job-resume-c',
          scope: { kind: 'game', gameId: 'rpg-1' },
          signal: controller.signal,
          getRecordedInteraction: (label) => recorded.get(label),
          recordInteraction: async (label, id) => {
            await new Promise((r) => setTimeout(r, 10))
            recorded.set(label, id)
            events.push(`recorded:${label}=${id}`)
          },
        },
        () =>
          runBackgroundInteraction(
            mockClient,
            { model: 'gemini-nano-banana-3', input: 'expired' },
            { callLabel: 'image', pollIntervalMs: 50, scheduler }
          )
      )) as { output_text: string }

      expect(out.output_text).toBe('FRESH_RESULT')
      expect(recorded.get('image')).toBe('int_fresh_2')
      expect(events).toEqual([
        'get:int_expired_404',
        'create',
        'recorded:image=int_fresh_2',
        'get:int_fresh_2',
      ])
    }
  })

  it('supports callGemini unified entry in both foreground and background modes', async () => {
    const scheduler = createGeminiScheduler()
    const controller = new AbortController()
    const recorded = new Map<string, string>()
    const cancellableFlags: boolean[] = []

    const mockClient: BackgroundInteractionClient = {
      interactions: {
        create: async (params) => {
          if (params.background) {
            return { id: 'int_call_bg', status: 'in_progress' }
          }
          return { id: 'int_call_fg', status: 'completed', output_text: 'FG_OK' }
        },
        get: async (id) => ({ id, status: 'completed', output_text: 'BG_OK' }),
        cancel: async (id) => ({ id, status: 'cancelled' }),
      },
    }

    const fgOut = (await runWithJobContext(
      {
        jobId: 'job-call-gemini',
        scope: { kind: 'styles' },
        signal: controller.signal,
        markItemCancellable: (flag) => cancellableFlags.push(flag),
      },
      () =>
        callGemini(
          { model: 'gemini-4-hydrogen', input: 'plan' },
          { client: mockClient, scheduler, label: 'plan', background: false }
        )
    )) as { output_text: string }

    expect(fgOut.output_text).toBe('FG_OK')
    expect(scheduler.getLaneStats().text.calls).toBe(1)
    expect(cancellableFlags).toEqual([false])

    const bgOut = (await runWithJobContext(
      {
        jobId: 'job-call-gemini-bg',
        scope: { kind: 'styles' },
        signal: controller.signal,
        recordInteraction: (label, id) => {
          recorded.set(label, id)
        },
        getRecordedInteraction: (label) => recorded.get(label),
      },
      () =>
        callGemini(
          { model: 'gemini-nano-banana-3', input: 'draw' },
          {
            client: mockClient,
            scheduler,
            label: 'hero-image',
            background: true,
            pollIntervalMs: 50,
          }
        )
    )) as { output_text: string }

    expect(bgOut.output_text).toBe('BG_OK')
    expect(recorded.get('hero-image')).toBe('int_call_bg')
    expect(scheduler.getLaneStats().image.calls).toBe(1)
  })

  it('falls back cleanly to synchronous create when background=true is explicitly unsupported', async () => {
    const scheduler = createGeminiScheduler()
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
      { pollIntervalMs: 50, scheduler }
    )) as { output_text: string }

    expect(calls).toBe(2)
    expect(out.output_text).toBe('SYNC_OK')
  })

  it('losslessly compacts reference PNGs to smaller RGBA WebP via bundled ffmpeg-static', async () => {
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
    const webpBuf = await encodePngBufferToLosslessWebp(pngBuf)
    expect(webpBuf).not.toBeNull()
    expect(webpBuf!.subarray(0, 4).toString('ascii')).toBe('RIFF')
    expect(webpBuf!.subarray(8, 12).toString('ascii')).toBe('WEBP')
    expect(webpBuf!.readUInt32LE(4)).toBe(webpBuf!.length - 8)
    expect(webpBuf!.length).toBeLessThan(pngBuf.length)

    const compact = await compactReferencePngBase64(pngBuf.toString('base64'), 'image/png', 192)
    expect(compact.mime_type).toBe('image/webp')
    expect(Buffer.from(compact.data, 'base64').length).toBeLessThan(pngBuf.length)
  })

  it('aborts immediately on poll #1 when a background interaction transitions to failed with errors[]', async () => {
    const scheduler = createGeminiScheduler()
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
        { pollIntervalMs: 50, maxWaitMs: 5000, scheduler }
      )
    ).rejects.toThrow(/\[INVALID_ARGUMENT\] Scale exceeds 4x limit/)

    // Must stop after the very first failed poll (never catch its own terminal error and loop!)
    expect(pollCalls).toBe(1)
  })

  it('defaults runBackgroundInteraction submit maxRetries to 0 so 503 does not multiply with SDK retries', async () => {
    const scheduler = createGeminiScheduler()
    let createCalls = 0
    const mockClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => {
          createCalls++
          throw new Error('HTTP 503 Service Unavailable')
        },
        get: async () => {
          throw new Error('should not poll')
        },
      },
    }

    await expect(
      runBackgroundInteraction(
        mockClient,
        { model: 'gemini-nano-banana-3', input: 'no-stack-503' },
        { pollIntervalMs: 50, scheduler }
      )
    ).rejects.toThrow(/503/)

    // Default maxRetries=0: submits exactly once (no inner 2x retry multiplying SDK's 5XX retry)
    expect(createCalls).toBe(1)

    // Calling via callGemini(background: true, maxRetries: 0) also executes exactly once
    scheduler.resetCircuit()
    createCalls = 0
    await expect(
      callGemini(
        { model: 'gemini-nano-banana-3', input: 'no-stack-503-bg' },
        { client: mockClient, scheduler, background: true, maxRetries: 0, pollIntervalMs: 50 }
      )
    ).rejects.toThrow(/503/)
    expect(createCalls).toBe(1)
  })

  it('auto-bills exact Google usage in callGemini & runBackgroundInteraction across succeeded, failed, cancelled, and deduped resume paths', async () => {
    const scheduler = createGeminiScheduler()
    const billing = createBillingStore({ ledgerPath: null })
    const jobCosts: number[] = []
    const ac = new AbortController()

    // 1. Foreground text call with real Google usage -> bills exact official USD to ledger AND JobContext
    const fgClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => ({
          id: 'int_fg_usage_1',
          status: 'completed',
          output_text: '{"ok":true}',
          usage: {
            total_input_tokens: 4000,
            total_output_tokens: 1000,
            total_thought_tokens: 2000,
          },
        }),
        get: async () => ({ id: 'int_fg_usage_1', status: 'completed' }),
      },
    }
    await runWithJobContext(
      {
        jobId: 'job_billing_1',
        scope: { kind: 'styles' },
        signal: ac.signal,
        recordCost: (usd) => jobCosts.push(usd),
      },
      () =>
        callGemini(
          { model: 'gemini-4-hydrogen', input: 'hello' },
          { client: fgClient, scheduler, billingStore: billing, callLabel: 'fg-test' }
        )
    )
    // 4k * $1.50/M ($0.006) + 3k * $7.50/M ($0.0225) = $0.0285
    expect(jobCosts).toEqual([0.0285])
    expect(billing.getOverview('all').allTimeUsd).toBeCloseTo(0.0285, 4)

    // 2. Background failed interaction that carries usage STILL records real spend (never swallowed!)
    const failUsageClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => ({ id: 'int_bg_fail_usage', status: 'in_progress' }),
        get: async () => ({
          id: 'int_bg_fail_usage',
          status: 'failed',
          errors: [{ code: 'SAFETY', message: 'blocked' }],
          usage: {
            total_input_tokens: 2000,
            total_output_tokens: 0,
            total_thought_tokens: 4000,
          },
        }),
      },
    }
    await expect(
      runWithJobContext(
        {
          jobId: 'job_billing_1',
          scope: { kind: 'styles' },
          signal: ac.signal,
          recordCost: (usd) => jobCosts.push(usd),
        },
        () =>
          runBackgroundInteraction(
            failUsageClient,
            { model: 'gemini-nano-banana-3', input: 'fail-with-usage' },
            { pollIntervalMs: 20, scheduler, billingStore: billing, callLabel: 'bg-fail' }
          )
      )
    ).rejects.toThrow(/SAFETY/)
    // 2k * $1.50/M ($0.003) + 4k * $7.50/M ($0.03) = $0.033
    expect(jobCosts[1]).toBeCloseTo(0.033, 4)
    expect(billing.getOverview('all').allTimeUsd).toBeCloseTo(0.0615, 4)

    // 3. Resumed interaction whose interactionId was ALREADY billed deduplicates cleanly at $0
    const resumeClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => {
          throw new Error('should not call create when resuming')
        },
        get: async () => ({
          id: 'int_fg_usage_1',
          status: 'completed',
          output_text: '{"ok":true}',
          usage: {
            total_input_tokens: 4000,
            total_output_tokens: 1000,
            total_thought_tokens: 2000,
          },
        }),
      },
    }
    await runWithJobContext(
      {
        jobId: 'job_billing_2',
        scope: { kind: 'styles' },
        signal: ac.signal,
        getRecordedInteraction: () => 'int_fg_usage_1',
        recordCost: (usd) => jobCosts.push(usd),
      },
      () =>
        runBackgroundInteraction(
          resumeClient,
          { model: 'gemini-4-hydrogen', input: 'hello' },
          { pollIntervalMs: 20, scheduler, billingStore: billing, callLabel: 'resume-dedup' }
        )
    )
    expect(jobCosts).toHaveLength(2) // $0 duplicate charge!
    expect(billing.getOverview('all').rangeCalls).toBe(2)

    // 4. Remote cancel returning non-zero usage records spend even after AbortSignal fires
    const cancelAc = new AbortController()
    const cancelClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => {
          queueMicrotask(() => cancelAc.abort())
          return { id: 'int_bg_cancel_usage', status: 'in_progress' }
        },
        get: async () => ({ id: 'int_bg_cancel_usage', status: 'in_progress' }),
        cancel: async () => ({
          id: 'int_bg_cancel_usage',
          status: 'cancelled',
          usage: {
            total_input_tokens: 1000,
            total_output_tokens: 0,
            total_thought_tokens: 2000,
          },
        }),
      },
    }
    await expect(
      runWithJobContext(
        {
          jobId: 'job_billing_3',
          scope: { kind: 'styles' },
          signal: cancelAc.signal,
          recordCost: (usd) => jobCosts.push(usd),
        },
        () =>
          runBackgroundInteraction(
            cancelClient,
            { model: 'gemini-nano-banana-3', input: 'cancel-me' },
            { pollIntervalMs: 20, scheduler, billingStore: billing, callLabel: 'bg-cancel' }
          )
      )
    ).rejects.toThrow()
    // 1k * $1.50/M ($0.0015) + 2k * $7.50/M ($0.015) = $0.0165
    expect(jobCosts[2]).toBeCloseTo(0.0165, 4)
    expect(billing.getOverview('all').rangeCalls).toBe(3)
    expect(billing.getOverview('all').allTimeUsd).toBeCloseTo(0.078, 4)
  })

  it('records sub-$0.00005 Flash-Lite verified usage at 6-decimal precision and probes interactions.get when remote cancel fails', async () => {
    const scheduler = createGeminiScheduler()
    const billing = createBillingStore({ ledgerPath: null })
    const jobCosts: number[] = []
    const ac = new AbortController()

    // 1. Sub-$0.00005 Flash-Lite call (40 input * $0.30/M + 10 output * $2.50/M = $0.000037)
    const liteClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => ({
          id: 'int_flash_lite_tiny',
          status: 'completed',
          output_text: 'OK',
          usage: {
            total_input_tokens: 40,
            total_output_tokens: 10,
            total_thought_tokens: 0,
          },
        }),
        get: async () => ({ id: 'int_flash_lite_tiny', status: 'completed' }),
      },
    }
    await runWithJobContext(
      {
        jobId: 'job_lite_tiny',
        scope: { kind: 'styles' },
        signal: ac.signal,
        recordCost: (usd) => jobCosts.push(usd),
      },
      () =>
        callGemini(
          { model: 'gemini-3.5-flash-lite', input: 'ping' },
          { client: liteClient, scheduler, billingStore: billing, callLabel: 'connection_test' }
        )
    )
    expect(jobCosts[0]).toBeCloseTo(0.000037, 6)
    expect(billing.hasInteraction('int_flash_lite_tiny')).toBe(true)
    const tinyEntry = billing.getEntryByInteractionId('int_flash_lite_tiny')
    expect(tinyEntry?.costUsd).toBeCloseTo(0.000037, 6)
    expect(tinyEntry?.costSource).toBe('usage')

    // 2. When cancel() throws/times out, cancelRemoteInteraction probes interactions.get() to capture real spend
    const cancelFailAc = new AbortController()
    const getSpy = vi.fn(async (id: string) => ({
      id,
      status: 'completed',
      usage: {
        total_input_tokens: 2000,
        total_output_tokens: 1120,
        output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }],
      },
    }))
    const cancelFailClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => {
          queueMicrotask(() => cancelFailAc.abort('user cancelled'))
          return { id: 'int_cancel_probe_fallback', status: 'in_progress' }
        },
        get: getSpy,
        cancel: async () => {
          throw new Error('504 Gateway Timeout on cancel')
        },
      },
    }

    await expect(
      runWithJobContext(
        {
          jobId: 'job_cancel_probe',
          scope: { kind: 'styles' },
          signal: cancelFailAc.signal,
          recordCost: (usd) => jobCosts.push(usd),
        },
        () =>
          runBackgroundInteraction(
            cancelFailClient,
            { model: 'gemini-nano-banana-3', input: 'draw' },
            { pollIntervalMs: 50, scheduler, billingStore: billing, callLabel: 'probe-on-cancel' }
          )
      )
    ).rejects.toSatisfy(isAbortError)

    expect(getSpy).toHaveBeenCalledWith('int_cancel_probe_fallback', null, expect.anything())
    expect(billing.hasInteraction('int_cancel_probe_fallback')).toBe(true)
    // 2k * $1.50/M ($0.003) + 1120 * $30/M ($0.0336) = $0.0366
    expect(jobCosts[1]).toBeCloseTo(0.0366, 4)
    expect(billing.getEntryByInteractionId('int_cancel_probe_fallback')?.status).toBe('completed')

    // 3. callGemini(background: true) without explicit maxRetries defaults to 0 retries (never doubles paid submits)
    let bgCreateAttempts = 0
    const flakyBgClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => {
          bgCreateAttempts++
          throw new Error('HTTP 503 Service Unavailable')
        },
        get: async () => ({ id: 'never', status: 'completed' }),
      },
    }
    scheduler.resetCircuit()
    await expect(
      callGemini(
        { model: 'gemini-nano-banana-3', input: 'no-implicit-retry' },
        { client: flakyBgClient, scheduler, background: true, pollIntervalMs: 50 }
      )
    ).rejects.toThrow(/503/)
    expect(bgCreateAttempts).toBe(1)
  })

  it('probes interactions.get cleanly through real createGeminiClient even when JobContext signal is already aborted', async () => {
    let probeGetHits = 0
    let cancelHits = 0
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && (req.url?.includes(':cancel') || req.url?.includes('/cancel'))) {
        cancelHits++
        res.writeHead(504, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Gateway Timeout' } }))
        return
      }
      if (req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'int_real_probe_1', status: 'in_progress' }))
        return
      }
      if (req.method === 'GET' && req.url?.includes('int_real_probe_1')) {
        probeGetHits++
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'int_real_probe_1',
            model: 'gemini-nano-banana-3',
            status: 'completed',
            usage: {
              total_input_tokens: 2000,
              total_output_tokens: 1120,
              output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }],
            },
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const { port } = server.address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${port}`
    setDefaultBaseUrls({ geminiUrl: baseUrl })

    try {
      const scheduler = createGeminiScheduler()
      const billing = createBillingStore({ ledgerPath: null })
      const jobCosts: number[] = []
      const ac = new AbortController()
      const ai = createGeminiClient('test-api-key', {
        proxyUrl: 'direct',
        maxRetries: 0,
        scheduler,
      })

      const pending = runWithJobContext(
        {
          jobId: 'job_real_probe',
          scope: { kind: 'styles' },
          signal: ac.signal,
          recordCost: (usd) => jobCosts.push(usd),
        },
        () =>
          runBackgroundInteraction(
            ai as unknown as BackgroundInteractionClient,
            { model: 'gemini-nano-banana-3', input: 'real-client-cancel-probe' },
            {
              pollIntervalMs: 5_000, // abort while sleeping before first regular poll
              scheduler,
              billingStore: billing,
              callLabel: 'real-probe',
            }
          )
      )

      await new Promise((r) => setTimeout(r, 40))
      ac.abort('user cancelled')

      await expect(pending).rejects.toSatisfy(isAbortError)
      expect(cancelHits).toBeGreaterThanOrEqual(1)
      expect(probeGetHits).toBe(1)
      expect(billing.hasInteraction('int_real_probe_1')).toBe(true)
      // 2k * $1.50/M ($0.003) + 1120 * $30/M ($0.0336) = $0.0366
      expect(jobCosts[0]).toBeCloseTo(0.0366, 4)
      expect(billing.getEntryByInteractionId('int_real_probe_1')?.status).toBe('completed')
    } finally {
      setDefaultBaseUrls({ geminiUrl: undefined })
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('records floor usage (or probes after delay) when cancel() returns in_progress, and settles timeout/poll-error exits via probe-or-cancel (Option A)', async () => {
    const scheduler = createGeminiScheduler()
    const billing = createBillingStore({ ledgerPath: null })
    const jobCosts: number[] = []

    // 1a. cancel() returning status='in_progress' WITH verified usage records floor immediately ($0.0015),
    // and later full completion upgrades the ledger in-place ($0.0351) while charging only delta ($0.0336)!
    const ac1 = new AbortController()
    const inProgressCancelClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => {
          queueMicrotask(() => ac1.abort('cancel while still running'))
          return { id: 'int_cancel_still_running', status: 'in_progress' }
        },
        get: async () => ({ id: 'int_cancel_still_running', status: 'in_progress' }),
        cancel: async () => ({
          id: 'int_cancel_still_running',
          status: 'in_progress',
          usage: { total_input_tokens: 1000, total_output_tokens: 0 },
        }),
      },
    }
    await expect(
      runWithJobContext(
        {
          jobId: 'job_floor_billing',
          scope: { kind: 'styles' },
          signal: ac1.signal,
          recordCost: (usd) => jobCosts.push(usd),
        },
        () =>
          runBackgroundInteraction(
            inProgressCancelClient,
            { model: 'gemini-nano-banana-3', input: 'floor-partial' },
            { pollIntervalMs: 50, scheduler, billingStore: billing, callLabel: 'floor-cancel' }
          )
      )
    ).rejects.toSatisfy(isAbortError)
    // Floor billed immediately so spend is never lost if the user never retries!
    expect(billing.hasInteraction('int_cancel_still_running')).toBe(true)
    expect(billing.getEntryByInteractionId('int_cancel_still_running')?.costUsd).toBeCloseTo(
      0.0015,
      6
    )
    expect(jobCosts).toHaveLength(1)
    expect(jobCosts[0]).toBeCloseTo(0.0015, 6)

    // Subsequent resume gets the full completed interaction -> upgrades to $0.0351 & records ONLY delta ($0.0336)
    const fullResumeClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => {
          throw new Error('should resume, not create')
        },
        get: async () => ({
          id: 'int_cancel_still_running',
          status: 'completed',
          output_text: 'DONE',
          usage: {
            total_input_tokens: 1000,
            total_output_tokens: 1120,
            output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }],
          },
        }),
      },
    }
    const ac2 = new AbortController()
    await runWithJobContext(
      {
        jobId: 'job_floor_billing_resume',
        scope: { kind: 'styles' },
        signal: ac2.signal,
        getRecordedInteraction: () => 'int_cancel_still_running',
        recordCost: (usd) => jobCosts.push(usd),
      },
      () =>
        runBackgroundInteraction(
          fullResumeClient,
          { model: 'gemini-nano-banana-3', input: 'floor-partial' },
          { pollIntervalMs: 50, scheduler, billingStore: billing, callLabel: 'floor-cancel' }
        )
    )
    expect(billing.getEntryByInteractionId('int_cancel_still_running')?.status).toBe('completed')
    expect(billing.getEntryByInteractionId('int_cancel_still_running')?.costUsd).toBeCloseTo(
      0.0351,
      4
    )
    expect(jobCosts).toHaveLength(2)
    expect(jobCosts[1]).toBeCloseTo(0.0336, 4)

    // 1b. cancel() returning status='in_progress' WITHOUT usage waits briefly then probes once (via fake timers)
    vi.useFakeTimers()
    try {
      const acNoUsage = new AbortController()
      const followUpGetSpy = vi.fn(async (id: string) => ({
        id,
        status: 'completed',
        usage: {
          total_input_tokens: 2000,
          total_output_tokens: 1120,
          output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }],
        },
      }))
      const noUsageCancelClient: BackgroundInteractionClient = {
        interactions: {
          create: async () => {
            queueMicrotask(() => acNoUsage.abort('cancel without usage'))
            return { id: 'int_cancel_no_usage_probe', status: 'in_progress' }
          },
          get: followUpGetSpy,
          cancel: async (id) => ({ id, status: 'in_progress' }),
        },
      }
      const noUsagePromise = runWithJobContext(
        {
          jobId: 'job_cancel_followup_probe',
          scope: { kind: 'styles' },
          signal: acNoUsage.signal,
          recordCost: (usd) => jobCosts.push(usd),
        },
        () =>
          runBackgroundInteraction(
            noUsageCancelClient,
            { model: 'gemini-nano-banana-3', input: 'followup-probe' },
            { pollIntervalMs: 5_000, scheduler, billingStore: billing, callLabel: 'followup' }
          )
      )
      const noUsageHandled = noUsagePromise.catch((err) => err)
      await vi.advanceTimersByTimeAsync(2_000)
      const noUsageErr = await noUsageHandled
      expect(isAbortError(noUsageErr)).toBe(true)
      expect(followUpGetSpy).toHaveBeenCalledWith(
        'int_cancel_no_usage_probe',
        null,
        expect.anything()
      )
      expect(billing.getEntryByInteractionId('int_cancel_no_usage_probe')?.costUsd).toBeCloseTo(
        0.0366,
        4
      )

      // 2. Option A on poll timeout (with restored maxWaitMs >= 1000ms floor driven by fake timers):
      // still in_progress -> cancels remotely & bills cancel usage
      const timeoutCancelSpy = vi.fn(async (id: string) => ({
        id,
        status: 'cancelled',
        usage: { total_input_tokens: 1000, total_thought_tokens: 1000, total_output_tokens: 0 },
      }))
      const timeoutClient: BackgroundInteractionClient = {
        interactions: {
          create: async () => ({ id: 'int_timeout_cancel', status: 'in_progress' }),
          get: async (id) => ({ id, status: 'in_progress' }),
          cancel: timeoutCancelSpy,
        },
      }
      const timeoutPromise = runBackgroundInteraction(
        timeoutClient,
        { model: 'gemini-nano-banana-3', input: 'slow-timeout' },
        {
          pollIntervalMs: 500,
          maxWaitMs: 1_000,
          scheduler,
          billingStore: billing,
          callLabel: 'timeout-a',
        }
      )
      const timeoutHandled = timeoutPromise.catch((err) => err)
      await vi.advanceTimersByTimeAsync(2_000)
      const timeoutErr = await timeoutHandled
      expect(timeoutErr).toBeInstanceOf(Error)
      expect((timeoutErr as Error).message).toMatch(/已尝试取消远端任务以防继续扣费/)
      expect(timeoutCancelSpy).toHaveBeenCalledWith('int_timeout_cancel', null, expect.anything())
      expect(billing.hasInteraction('int_timeout_cancel')).toBe(true)
      // 1k * $1.50/M ($0.0015) + 1k * $7.50/M ($0.0075) = $0.009
      expect(billing.getEntryByInteractionId('int_timeout_cancel')?.costUsd).toBeCloseTo(0.009, 4)
    } finally {
      vi.useRealTimers()
    }

    // 3a. Option A on maxPollErrors: final probe succeeds as completed -> returns result & bills accurately
    let errPolls = 0
    const maxErrClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => ({ id: 'int_max_err_probe', status: 'in_progress' }),
        get: async (id) => {
          errPolls++
          if (errPolls <= 2) throw new Error('ECONNRESET glitch')
          return {
            id,
            status: 'completed',
            output_text: 'RECOVERED_ON_FINAL_PROBE',
            usage: {
              total_input_tokens: 1000,
              total_output_tokens: 500,
              total_thought_tokens: 0,
            },
          }
        },
        cancel: vi.fn(),
      },
    }
    const recoveredOut = (await runBackgroundInteraction(
      maxErrClient,
      { model: 'gemini-4-hydrogen', input: 'flaky-poll' },
      {
        pollIntervalMs: 20,
        maxPollErrors: 2,
        scheduler,
        billingStore: billing,
        callLabel: 'max-err-probe',
      }
    )) as { output_text: string }
    expect(recoveredOut.output_text).toBe('RECOVERED_ON_FINAL_PROBE')
    expect(billing.hasInteraction('int_max_err_probe')).toBe(true)

    // 3b. Option A on maxPollErrors: final probe discovers terminal failure -> records usage and rethrows terminal error cleanly (no string matching)
    let failProbePolls = 0
    const failProbeCancelSpy = vi.fn()
    const maxErrFailedClient: BackgroundInteractionClient = {
      interactions: {
        create: async () => ({ id: 'int_max_err_failed', status: 'in_progress' }),
        get: async (id) => {
          failProbePolls++
          if (failProbePolls <= 2) throw new Error('ECONNRESET glitch')
          return {
            id,
            status: 'failed',
            errors: [{ code: 'SAFETY', message: 'blocked on final probe' }],
            usage: { total_input_tokens: 2000, total_thought_tokens: 1000, total_output_tokens: 0 },
          }
        },
        cancel: failProbeCancelSpy,
      },
    }
    await expect(
      runBackgroundInteraction(
        maxErrFailedClient,
        { model: 'gemini-nano-banana-3', input: 'flaky-then-failed' },
        {
          pollIntervalMs: 20,
          maxPollErrors: 2,
          scheduler,
          billingStore: billing,
          callLabel: 'max-err-fail-probe',
        }
      )
    ).rejects.toThrow(/\[SAFETY\] blocked on final probe/)
    expect(failProbeCancelSpy).not.toHaveBeenCalled()
    expect(billing.getEntryByInteractionId('int_max_err_failed')?.status).toBe('failed')
    expect(billing.getEntryByInteractionId('int_max_err_failed')?.costUsd).toBeCloseTo(0.0105, 4)
  })
})
