import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  createGeminiScheduler,
  DEFAULT_CIRCUIT_OPEN_MS,
  GEMINI_LANE_CONCURRENCY,
  GeminiCircuitOpenError,
  inferGeminiLane,
  isGeminiCircuitOpenError,
} from '../geminiScheduler.js'
import {
  getJobContext,
  isAbortError,
  isInSchedulerSlot,
  runWithJobContext,
} from '../jobContext.js'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('GeminiScheduler', () => {
  it('enforces per-lane concurrency limits (image=3, video=3, text=6) independently across lanes', async () => {
    const scheduler = createGeminiScheduler()
    const active = { image: 0, video: 0, text: 0 }
    const peak = { image: 0, video: 0, text: 0 }

    const runLane = (lane: 'image' | 'video' | 'text', count: number) =>
      Promise.all(
        Array.from({ length: count }, (_, idx) =>
          scheduler.enqueue(lane, async () => {
            active[lane]++
            peak[lane] = Math.max(peak[lane], active[lane])
            await new Promise((r) => setTimeout(r, 20))
            active[lane]--
            return `${lane}-${idx}`
          })
        )
      )

    const [imgRes, vidRes, txtRes] = await Promise.all([
      runLane('image', 7),
      runLane('video', 7),
      runLane('text', 12),
    ])

    expect(imgRes).toHaveLength(7)
    expect(vidRes).toHaveLength(7)
    expect(txtRes).toHaveLength(12)
    expect(peak.image).toBe(GEMINI_LANE_CONCURRENCY.image)
    expect(peak.video).toBe(GEMINI_LANE_CONCURRENCY.video)
    expect(peak.text).toBe(GEMINI_LANE_CONCURRENCY.text)

    const stats = scheduler.getLaneStats()
    expect(stats.image).toMatchObject({ calls: 7, active: 0, queued: 0, circuitOpenUntil: null })
    expect(stats.video).toMatchObject({ calls: 7, active: 0, queued: 0, circuitOpenUntil: null })
    expect(stats.text).toMatchObject({ calls: 12, active: 0, queued: 0, circuitOpenUntil: null })
  })

  it('executes higher-priority waiting tasks ahead of lower-priority ones', async () => {
    const scheduler = createGeminiScheduler({ concurrency: { image: 1 } })
    const gate = deferred()
    const order: string[] = []

    const blocker = scheduler.enqueue('image', async () => {
      order.push('blocker')
      await gate.promise
      return 'blocker'
    })

    const low = scheduler.enqueue(
      'image',
      async () => {
        order.push('low')
        return 'low'
      },
      { priority: 1 }
    )
    const high = scheduler.enqueue(
      'image',
      async () => {
        order.push('high')
        return 'high'
      },
      { priority: 10 }
    )
    const mid = scheduler.enqueue(
      'image',
      async () => {
        order.push('mid')
        return 'mid'
      },
      { priority: 5 }
    )

    expect(scheduler.getLaneStats().image.queued).toBe(3)
    gate.resolve()
    await Promise.all([blocker, low, high, mid])

    expect(order).toEqual(['blocker', 'high', 'mid', 'low'])
  })

  it('trips only the affected lane circuit breaker on 429, skips queued tasks, isolates other lanes, and auto-recovers after 60s', async () => {
    let nowMs = 1_700_000_000_000
    const scheduler = createGeminiScheduler({
      concurrency: { image: 2, text: 2, video: 2 },
      circuitOpenMs: DEFAULT_CIRCUIT_OPEN_MS,
      now: () => nowMs,
    })

    const inflightOkGate = deferred()
    const started: string[] = []

    const task0 = scheduler.enqueue('image', async () => {
      started.push('img-0')
      await new Promise((r) => setTimeout(r, 5))
      throw new Error('HTTP 429 RESOURCE_EXHAUSTED: quota exceeded')
    })
    const task1 = scheduler.enqueue('image', async () => {
      started.push('img-1')
      await inflightOkGate.promise
      return 'img-1-ok'
    })
    const task2 = scheduler.enqueue('image', async () => {
      started.push('img-2-should-skip')
      return 'never'
    })
    const task3 = scheduler.enqueue('image', async () => {
      started.push('img-3-should-skip')
      return 'never'
    })

    await expect(task0).rejects.toThrow(/429/)
    // Queued tasks fail immediately with GeminiCircuitOpenError once their turn arrives
    const [res2, res3] = await Promise.allSettled([task2, task3])
    expect(res2.status).toBe('rejected')
    expect(res3.status).toBe('rejected')
    if (res2.status === 'rejected') {
      expect(isGeminiCircuitOpenError(res2.reason)).toBe(true)
      expect(res2.reason).toBeInstanceOf(GeminiCircuitOpenError)
      expect((res2.reason as GeminiCircuitOpenError).skipped).toBe(true)
      expect((res2.reason as GeminiCircuitOpenError).lane).toBe('image')
    }
    if (res3.status === 'rejected') {
      expect(isGeminiCircuitOpenError(res3.reason)).toBe(true)
    }

    // Already in-flight sibling task finishes normally and preserves paid work
    inflightOkGate.resolve()
    await expect(task1).resolves.toBe('img-1-ok')

    // Queued tasks never invoked their worker
    expect(started).toEqual(['img-0', 'img-1'])
    expect(scheduler.isCircuitOpen('image')).toBe(true)
    expect(scheduler.isCircuitOpen('text')).toBe(false)
    expect(scheduler.isCircuitOpen('video')).toBe(false)
    expect(scheduler.getLaneStats().image.circuitOpenUntil).toBe(
      new Date(nowMs + DEFAULT_CIRCUIT_OPEN_MS).toISOString()
    )

    // New image task during open window is skipped immediately
    await expect(scheduler.enqueue('image', async () => 'nope')).rejects.toSatisfy(
      isGeminiCircuitOpenError
    )

    // Other lanes remain fully operational while image lane is open
    await expect(scheduler.enqueue('text', async () => 'text-ok')).resolves.toBe('text-ok')
    await expect(scheduler.enqueue('video', async () => 'video-ok')).resolves.toBe('video-ok')

    // Still open 1ms before expiry
    nowMs += DEFAULT_CIRCUIT_OPEN_MS - 1
    expect(scheduler.isCircuitOpen('image')).toBe(true)

    // Auto-recovers once 60s elapses
    nowMs += 1
    expect(scheduler.isCircuitOpen('image')).toBe(false)
    expect(scheduler.getLaneStats().image.circuitOpenUntil).toBeNull()
    await expect(scheduler.enqueue('image', async () => 'recovered')).resolves.toBe('recovered')
    expect(scheduler.getLaneStats().image.calls).toBe(3)
  })

  it('does not trip circuit breaker on non-quota errors or aborts', async () => {
    const scheduler = createGeminiScheduler()
    await expect(
      scheduler.enqueue('text', async () => {
        throw new Error('HTTP 400 INVALID_ARGUMENT: bad schema')
      })
    ).rejects.toThrow(/400/)
    expect(scheduler.isCircuitOpen('text')).toBe(false)

    const ctrl = new AbortController()
    ctrl.abort()
    await expect(
      scheduler.enqueue('text', async () => 'never', { signal: ctrl.signal })
    ).rejects.toSatisfy(isAbortError)
    expect(scheduler.isCircuitOpen('text')).toBe(false)
  })

  it('removes queued tasks immediately when AbortSignal fires and cleans up listeners', async () => {
    const scheduler = createGeminiScheduler({ concurrency: { image: 1 } })
    const gate = deferred()
    let queuedWorkerRan = false
    let ctxQueuedWorkerRan = false

    const running = scheduler.enqueue('image', async () => {
      await gate.promise
      return 'first'
    })

    const explicitCtrl = new AbortController()
    const ctxCtrl = new AbortController()

    const queuedExplicit = scheduler.enqueue(
      'image',
      async () => {
        queuedWorkerRan = true
        return 'should-not-run'
      },
      { signal: explicitCtrl.signal }
    )

    const queuedViaContext = runWithJobContext(
      {
        jobId: 'job-abort-queue',
        scope: { kind: 'styles' },
        signal: ctxCtrl.signal,
      },
      () =>
        scheduler.enqueue('image', async () => {
          ctxQueuedWorkerRan = true
          return 'should-not-run-either'
        })
    )

    expect(scheduler.getLaneStats().image.queued).toBe(2)

    explicitCtrl.abort('cancelled while queued')
    ctxCtrl.abort('job cancelled')

    await expect(queuedExplicit).rejects.toSatisfy(isAbortError)
    await expect(queuedViaContext).rejects.toSatisfy(isAbortError)
    expect(scheduler.getLaneStats().image.queued).toBe(0)
    expect(getEventListeners(explicitCtrl.signal, 'abort')).toHaveLength(0)
    expect(getEventListeners(ctxCtrl.signal, 'abort')).toHaveLength(0)

    gate.resolve()
    await expect(running).resolves.toBe('first')
    expect(queuedWorkerRan).toBe(false)
    expect(ctxQueuedWorkerRan).toBe(false)
    expect(scheduler.getLaneStats().image.calls).toBe(1)
  })

  it('passes through nested enqueue calls without deadlocking when ALS already holds a slot', async () => {
    const scheduler = createGeminiScheduler({ concurrency: { image: 1, text: 1 } })
    const ctrl = new AbortController()

    const result = await runWithJobContext(
      {
        jobId: 'job-nested',
        scope: { kind: 'game', gameId: 'rpg-1' },
        itemKey: 'dir-S',
        signal: ctrl.signal,
      },
      () =>
        scheduler.enqueue('image', async () => {
          expect(isInSchedulerSlot()).toBe(true)
          expect(getJobContext()?.inSlot).toBe(true)
          // Same-lane nested call with concurrency=1 would deadlock without inSlot pass-through
          const innerSame = await scheduler.enqueue('image', async () => {
            expect(isInSchedulerSlot()).toBe(true)
            expect(getJobContext()?.jobId).toBe('job-nested')
            return 'inner-image'
          })
          // Cross-lane nested call also passes through cleanly
          const innerText = await scheduler.enqueue('text', async () => 'inner-text')
          return `${innerSame}+${innerText}`
        })
    )

    expect(result).toBe('inner-image+inner-text')
    // Only the outer slot acquisition counts as an API call
    expect(scheduler.getLaneStats().image.calls).toBe(1)
    expect(scheduler.getLaneStats().text.calls).toBe(0)
  })

  it('prevents nested-slot deadlock even outside a JobContext', async () => {
    const scheduler = createGeminiScheduler({ concurrency: { image: 1 } })
    const value = await scheduler.enqueue('image', async () => {
      expect(isInSchedulerSlot()).toBe(true)
      return scheduler.enqueue('image', async () => 'nested-no-ctx')
    })
    expect(value).toBe('nested-no-ctx')
    expect(scheduler.getLaneStats().image.calls).toBe(1)
  })

  it('preserves isolated AsyncLocalStorage JobContext across queued tasks without cross-talk', async () => {
    const scheduler = createGeminiScheduler({ concurrency: { image: 1 } })
    const recorded: Array<{ expected: string; before: string; after: string; itemKey?: string; inSlot?: boolean }> = []

    const enqueueForJob = (jobId: string, itemKey: string, delayMs: number) => {
      const ctrl = new AbortController()
      return runWithJobContext(
        {
          jobId,
          scope: { kind: 'game', gameId: `game-${jobId}` },
          itemKey,
          signal: ctrl.signal,
        },
        () =>
          scheduler.enqueue('image', async () => {
            const before = getJobContext()
            await new Promise((r) => setTimeout(r, delayMs))
            const after = getJobContext()
            recorded.push({
              expected: jobId,
              before: before?.jobId ?? 'MISSING',
              after: after?.jobId ?? 'MISSING',
              itemKey: after?.itemKey,
              inSlot: after?.inSlot,
            })
            return `${after?.jobId}:${after?.itemKey}`
          })
      )
    }

    const results = await Promise.all([
      enqueueForJob('job-A', 'E', 15),
      enqueueForJob('job-B', 'N', 10),
      enqueueForJob('job-C', 'S', 5),
      enqueueForJob('job-D', 'SE', 5),
    ])

    expect(results).toEqual(['job-A:E', 'job-B:N', 'job-C:S', 'job-D:SE'])
    for (const entry of recorded) {
      expect(entry.before).toBe(entry.expected)
      expect(entry.after).toBe(entry.expected)
      expect(entry.inSlot).toBe(true)
    }
  })

  it('infers scheduler lanes accurately from model name, modalities, and generation_config', () => {
    expect(inferGeminiLane({ model: 'gemini-nano-banana-3' })).toBe('image')
    expect(inferGeminiLane({ model: 'gemini-4-hydrogen', response_modalities: ['text', 'image'] })).toBe('image')
    expect(inferGeminiLane({ model: 'custom', generation_config: { image_config: {} } })).toBe('image')
    expect(inferGeminiLane({ model: 'gemini-omni-1.2-flash' })).toBe('video')
    expect(inferGeminiLane({ model: 'custom', response_modalities: ['video'] })).toBe('video')
    expect(inferGeminiLane({ model: 'gemini-4-hydrogen' })).toBe('text')
    expect(inferGeminiLane({ model: 'gemini-4-neon' })).toBe('text')
    expect(inferGeminiLane(null)).toBe('text')
  })
})
