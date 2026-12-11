import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import * as trpcExpress from '@trpc/server/adapters/express'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { JobEvent, JobRecord, JobScope } from '../../../shared/jobs.js'
import {
  runBackgroundInteraction,
  type BackgroundInteractionClient,
} from '../../services/geminiClient.js'
import { createJobStreamRouter } from '../../routes/jobStreamRoutes.js'
import {
  cleanupStaleUploadsOnStartup,
  createUploadRouter,
  resolveUploadFilePath,
} from '../../routes/uploadRoutes.js'
import { createJobsRouter } from '../../trpc/routers/jobs.js'
import { createCallerFactory, createTrpcContext, gameProcedure, redactSensitiveText, router } from '../../trpc/trpc.js'
import { createGeminiScheduler, GeminiCircuitOpenError } from '../geminiScheduler.js'
import { createJobEngine, defineJobKind, JobLockConflictError } from '../jobEngine.js'
import { assertLegacyJobNotAborted, withLegacyJob } from '../legacyJobAdapter.js'

function createTempRoots() {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-job-engine-test-'))
  const gamesRootDir = path.join(baseDir, 'games')
  const stylesRootDir = path.join(baseDir, 'styles')
  fs.mkdirSync(path.join(gamesRootDir, 'game_alpha'), { recursive: true })
  fs.mkdirSync(path.join(gamesRootDir, 'game_beta'), { recursive: true })
  fs.mkdirSync(stylesRootDir, { recursive: true })
  return { baseDir, gamesRootDir, stylesRootDir }
}

async function startTestServer(app: express.Express): Promise<{
  server: http.Server
  baseUrl: string
  close: () => Promise<void>
}> {
  const server = http.createServer(app)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral test server port')
  }
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('JobEngine, LegacyJobAdapter, SSE, Uploads & tRPC Jobs', () => {
  let baseDir: string
  let gamesRootDir: string
  let stylesRootDir: string
  let activeServers: Array<() => Promise<void>> = []

  beforeEach(() => {
    const roots = createTempRoots()
    baseDir = roots.baseDir
    gamesRootDir = roots.gamesRootDir
    stylesRootDir = roots.stylesRootDir
    activeServers = []
  })

  afterEach(async () => {
    for (const close of activeServers) {
      await close()
    }
    activeServers = []
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  it('persists jobs per scope, throttles in-memory progress without extra disk writes, and summarizes cost + lanes', async () => {
    let nowMs = 1_700_000_000_000
    const persistLog: Array<{ jobId: string; reason: string }> = []
    const scheduler = createGeminiScheduler()
    const engine = createJobEngine({
      gamesRootDir,
      stylesRootDir,
      scheduler,
      progressThrottleMs: 1000,
      now: () => nowMs,
      onPersist: (job, reason) => persistLog.push({ jobId: job.id, reason }),
    })

    const receivedEvents: JobEvent[] = []
    const unsub = engine.subscribe((ev) => receivedEvents.push(ev))

    const kindDef = defineJobKind({
      kind: 'test.generate',
      input: z.object({ assetId: z.string(), count: z.number().int().min(1) }),
      locks: (input) => [`prop:${input.assetId}`],
      prepare: (input) => ({
        title: `生成测试资产 ${input.assetId}`,
        target: { workshop: 'prop', assetId: input.assetId },
        items: Array.from({ length: input.count }, (_, idx) => ({
          key: `item_${idx + 1}`,
          label: `子项 ${idx + 1}`,
        })),
      }),
      run: async (_input, helpers) => {
        for (const item of helpers.job.items) {
          await helpers.runItem(item.key, async (itemCtx) => {
            // Rapid progress bursts within 1s must be throttled and must NOT write to disk
            itemCtx.setProgress('等待 Gemini 1s')
            nowMs += 300
            itemCtx.setProgress('等待 Gemini 1.3s (throttled)')
            nowMs += 800
            itemCtx.setProgress('等待 Gemini 2.1s (emitted)')

            await scheduler.enqueue('image', async () => 'ok')
            itemCtx.addCost(0.045)
            itemCtx.setVersionId(`v_${item.key}`)
          })
        }
      },
    })

    const gameScope: JobScope = { kind: 'game', gameId: 'game_alpha' }
    const stylesScope: JobScope = { kind: 'styles' }

    const startedGameJob = await engine.start(kindDef, gameScope, { assetId: 'sword_01', count: 2 })
    const finishedGameJob = await engine.waitForJob(gameScope, startedGameJob.id)

    const startedStyleJob = await engine.start(kindDef, stylesScope, { assetId: 'style_bench', count: 1 })
    const finishedStyleJob = await engine.waitForJob(stylesScope, startedStyleJob.id)
    unsub()

    expect(finishedGameJob.state).toBe('succeeded')
    expect(finishedGameJob.costUsd).toBe(0.09)
    expect(finishedGameJob.items.map((i) => i.versionId)).toEqual(['v_item_1', 'v_item_2'])

    // Verify physical scope isolation on disk
    const gameJobFile = path.join(gamesRootDir, 'game_alpha', '_jobs', `${finishedGameJob.id}.json`)
    const styleJobFile = path.join(stylesRootDir, '_jobs', `${finishedStyleJob.id}.json`)
    expect(fs.existsSync(gameJobFile)).toBe(true)
    expect(fs.existsSync(styleJobFile)).toBe(true)
    expect(engine.list(gameScope).map((j) => j.id)).toEqual([finishedGameJob.id])
    expect(engine.list(stylesScope).map((j) => j.id)).toEqual([finishedStyleJob.id])
    expect(engine.list({ kind: 'game', gameId: 'game_beta' })).toEqual([])

    // Verify progress throttling: 3 calls per item -> only 2 progress events per item (t=0, t=1100)
    const gameProgressEvents = receivedEvents.filter(
      (e) => e.type === 'job.progress' && e.jobId === finishedGameJob.id
    )
    expect(gameProgressEvents).toHaveLength(4)

    // Verify disk persistence only happened on create / item transitions / finish (never on progress)
    const persistedReasons = persistLog
      .filter((p) => p.jobId === finishedGameJob.id)
      .map((p) => p.reason)
    expect(persistedReasons[0]).toBe('create')
    expect(persistedReasons[persistedReasons.length - 1]).toBe('finish')
    expect(persistedReasons.every((r) => r === 'create' || r === 'item' || r === 'finish')).toBe(true)

    // Transient progress messages should be stripped from persisted JSON
    const persistedDisk = JSON.parse(fs.readFileSync(gameJobFile, 'utf8')) as JobRecord
    expect(persistedDisk.items.every((i) => i.progressMessage === undefined)).toBe(true)

    // Cost summary includes job cost and scheduler lane stats
    const summary = engine.costSummary(gameScope)
    expect(summary.totalCostUsd).toBe(0.09)
    expect(summary.totalJobs).toBe(1)
    expect(summary.runningJobs).toBe(0)
    expect(summary.byKind['test.generate']).toEqual({ count: 1, costUsd: 0.09 })
    expect(summary.lanes.image.calls).toBe(3)
    expect(summary.lanes.video.calls).toBe(0)
  })

  it('enforces hierarchical prefix lock conflicts within the same scope while allowing sibling and cross-scope locks', async () => {
    const engine = createJobEngine({ gamesRootDir, stylesRootDir })
    const gate = deferred<void>()

    const lockKind = defineJobKind({
      kind: 'test.lock',
      input: z.object({ locks: z.array(z.string()) }),
      locks: (input) => input.locks,
      run: async (_input, helpers) => {
        await helpers.runItem('main', async () => {
          await gate.promise
        })
      },
    })

    const g1: JobScope = { kind: 'game', gameId: 'game_alpha' }
    const g2: JobScope = { kind: 'game', gameId: 'game_beta' }

    const activeJob = await engine.start(lockKind, g1, { locks: ['character:1/anchors'] })

    // Ancestor lock conflicts
    await expect(engine.start(lockKind, g1, { locks: ['character:1'] })).rejects.toThrow(
      /该资产正在生成中/
    )
    // Descendant lock conflicts
    await expect(engine.start(lockKind, g1, { locks: ['character:1/anchors/E'] })).rejects.toThrow(
      JobLockConflictError
    )
    // Exact lock conflicts
    await expect(engine.start(lockKind, g1, { locks: ['character:1/anchors'] })).rejects.toThrow(
      /该资产正在生成中/
    )

    // Segment boundary safety: character:10 does NOT conflict with character:1
    const job10 = await engine.start(lockKind, g1, { locks: ['character:10/anchors'] })
    // Sibling path does NOT conflict
    const jobActions = await engine.start(lockKind, g1, { locks: ['character:1/actions/walk'] })
    // Same lock in another game scope does NOT conflict
    const jobOtherGame = await engine.start(lockKind, g2, { locks: ['character:1/anchors'] })

    gate.resolve()
    await Promise.all([
      engine.waitForJob(g1, activeJob.id),
      engine.waitForJob(g1, job10.id),
      engine.waitForJob(g1, jobActions.id),
      engine.waitForJob(g2, jobOtherGame.id),
    ])

    // Once released, lock can be acquired again
    const nextJob = await engine.start(lockKind, g1, { locks: ['character:1/anchors'] })
    const done = await engine.waitForJob(g1, nextJob.id)
    expect(done.state).toBe('succeeded')
  })

  it('cancels running background Gemini interaction, invokes remote cancel, and blocks stale result writes', async () => {
    const scheduler = createGeminiScheduler()
    const engine = createJobEngine({ gamesRootDir, stylesRootDir, scheduler })
    const createdGate = deferred<void>()
    const cancelCalls: string[] = []
    let staleAssetWritten = false
    const seenCancellableStates: boolean[] = []

    engine.subscribe((ev) => {
      if (ev.type === 'job.item.updated') {
        seenCancellableStates.push(ev.item.cancellable)
      }
    })

    const mockAi: BackgroundInteractionClient = {
      interactions: {
        create: vi.fn(async () => {
          createdGate.resolve()
          return { id: 'int_bg_cancel_1', status: 'in_progress' }
        }),
        get: vi.fn(async () => ({ id: 'int_bg_cancel_1', status: 'in_progress' })),
        cancel: vi.fn(async (id: string) => {
          cancelCalls.push(id)
          return { id, status: 'cancelled' }
        }),
      },
    }

    const cancelKind = defineJobKind({
      kind: 'test.bgCancel',
      input: z.object({ name: z.string() }),
      locks: (input) => [`character:${input.name}`],
      run: async (_input, helpers) => {
        await helpers.runItem('main', async (itemCtx) => {
          await runBackgroundInteraction(
            mockAi,
            { model: 'gemini-omni-1.2-flash', input: 'walk' },
            {
              callLabel: 'video',
              lane: 'video',
              pollIntervalMs: 50,
              scheduler,
            }
          )
          // Must never reach persistence after cancellation
          if (!itemCtx.signal.aborted) {
            staleAssetWritten = true
            itemCtx.setVersionId('v_stale_should_not_persist')
          }
        })
      },
    })

    const scope: JobScope = { kind: 'game', gameId: 'game_alpha' }
    const started = await engine.start(cancelKind, scope, { name: 'hero' })
    await createdGate.promise
    // Give the background loop a moment to enter polling and flip cancellable=true
    await new Promise((r) => setTimeout(r, 30))

    const cancelled = engine.cancel(scope, started.id)
    expect(cancelled.state).toBe('cancelled')
    expect(cancelled.items[0].state).toBe('cancelled')

    await engine.waitForJob(scope, started.id)
    await new Promise((r) => setTimeout(r, 30))

    expect(seenCancellableStates).toContain(true)
    expect(cancelCalls).toEqual(['int_bg_cancel_1'])
    expect(staleAssetWritten).toBe(false)

    // Verify persisted state stayed cancelled without stale versionId
    const diskRecord = JSON.parse(
      fs.readFileSync(path.join(gamesRootDir, 'game_alpha', '_jobs', `${started.id}.json`), 'utf8')
    ) as JobRecord
    expect(diskRecord.state).toBe('cancelled')
    expect(diskRecord.items[0].versionId).toBeUndefined()
  })

  it('recovers stale running jobs across all scopes on startup and resumes recorded interactionId at $0 on retry', async () => {
    const scope: JobScope = { kind: 'game', gameId: 'game_alpha' }
    const gameJobsDir = path.join(gamesRootDir, 'game_alpha', '_jobs')
    const stylesJobsDir = path.join(stylesRootDir, '_jobs')
    fs.mkdirSync(gameJobsDir, { recursive: true })
    fs.mkdirSync(stylesJobsDir, { recursive: true })

    // Simulate crash mid-flight with 1 succeeded item, 1 running item holding a paid interactionId, and 1 queued item
    const crashedGameJob: JobRecord<{ dirs: string[] }> = {
      id: 'anchors_crashed_1',
      kind: 'test.anchors',
      scope,
      title: '生成多向锚点',
      input: { dirs: ['N', 'E', 'SE'] },
      locks: ['character:hero/anchors'],
      state: 'running',
      items: [
        {
          key: 'N',
          label: '背面 N',
          state: 'succeeded',
          costUsd: 0.04,
          versionId: 'v_N',
          interactions: { image: 'int_N_done' },
          cancellable: false,
        },
        {
          key: 'E',
          label: '右侧 E',
          state: 'running',
          costUsd: 0,
          interactions: { image: 'int_E_paid' },
          cancellable: true,
        },
        {
          key: 'SE',
          label: '右前 SE',
          state: 'queued',
          costUsd: 0,
          interactions: {},
          cancellable: false,
        },
      ],
      costUsd: 0.04,
      retryable: true,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:01.000Z',
    }
    fs.writeFileSync(
      path.join(gameJobsDir, `${crashedGameJob.id}.json`),
      `${JSON.stringify(crashedGameJob, null, 2)}\n`
    )

    const crashedStyleJob: JobRecord = {
      id: 'style_crashed_1',
      kind: 'legacy.style.benchmark',
      scope: { kind: 'styles' },
      title: '生成风格试样',
      input: {},
      locks: [],
      state: 'running',
      items: [
        {
          key: 'main',
          label: '风格试样',
          state: 'running',
          costUsd: 0,
          interactions: {},
          cancellable: false,
        },
      ],
      costUsd: 0,
      retryable: false,
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:01.000Z',
    }
    fs.writeFileSync(
      path.join(stylesJobsDir, `${crashedStyleJob.id}.json`),
      `${JSON.stringify(crashedStyleJob, null, 2)}\n`
    )

    const scheduler = createGeminiScheduler()
    const engine = createJobEngine({ gamesRootDir, stylesRootDir, scheduler })
    const recovery = engine.recoverInterruptedOnStartup()
    expect(recovery.recoveredCount).toBe(2)
    expect(recovery.recoveredJobIds).toContain('anchors_crashed_1')
    expect(recovery.recoveredJobIds).toContain('style_crashed_1')

    const recoveredGame = engine.get(scope, 'anchors_crashed_1')!
    expect(recoveredGame.state).toBe('interrupted')
    expect(recoveredGame.error).toBe('服务重启导致任务中断，可点击重试继续。')
    expect(recoveredGame.items.map((i) => i.state)).toEqual(['succeeded', 'interrupted', 'interrupted'])
    expect(recoveredGame.items[1].interactions.image).toBe('int_E_paid')

    const recoveredStyle = engine.get({ kind: 'styles' }, 'style_crashed_1')!
    expect(recoveredStyle.state).toBe('interrupted')
    expect(recoveredStyle.error).toBe('服务重启导致任务中断。')

    // Legacy non-retryable interrupted job must reject retry
    await expect(engine.retry({ kind: 'styles' }, 'style_crashed_1')).rejects.toThrow(/不支持重试/)

    // Retry crashed game job: N must NOT re-run; E must $0-resume via interactions.get('int_E_paid'); SE submits freshly
    const executedDirs: string[] = []
    const createCalls: string[] = []
    const getCalls: string[] = []

    const mockAi: BackgroundInteractionClient = {
      interactions: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          const tag = String(params.input || '')
          createCalls.push(tag)
          return {
            id: `int_new_${tag}`,
            status: 'completed',
            output_text: `fresh:${tag}`,
          }
        }),
        get: vi.fn(async (id: string) => {
          getCalls.push(id)
          if (id === 'int_E_paid') {
            return {
              id,
              status: 'completed',
              output_text: 'resumed_zero_cost:E',
            }
          }
          throw new Error('404 not found')
        }),
      },
    }

    const anchorsKind = defineJobKind({
      kind: 'test.anchors',
      input: z.object({ dirs: z.array(z.string()) }),
      locks: (input) => input.dirs.map((d) => `character:hero/anchors/${d}`),
      narrowToItems: (_input, itemKeys) => ({ dirs: itemKeys }),
      run: async (input, helpers) => {
        for (const dir of input.dirs) {
          await helpers.runItem(dir, async (itemCtx) => {
            executedDirs.push(dir)
            const hadRecorded = Boolean(itemCtx.getRecordedInteraction('image'))
            const res = (await runBackgroundInteraction(
              mockAi,
              { model: 'gemini-nano-banana-3', input: dir },
              {
                callLabel: 'image',
                lane: 'image',
                pollIntervalMs: 20,
                scheduler,
              }
            )) as { output_text?: string }
            if (!hadRecorded) {
              itemCtx.addCost(0.04)
            }
            itemCtx.setVersionId(`v_${res.output_text}`)
          })
        }
      },
    })
    engine.register(anchorsKind)

    const retried = await engine.retry(scope, 'anchors_crashed_1')
    expect(retried.retryOf).toBe('anchors_crashed_1')
    expect(retried.items.map((i) => i.key)).toEqual(['E', 'SE'])
    expect(retried.items[0].interactions.image).toBe('int_E_paid')

    const finishedRetry = await engine.waitForJob(scope, retried.id)
    expect(finishedRetry.state).toBe('succeeded')
    expect(executedDirs).toEqual(['E', 'SE'])
    expect(getCalls).toEqual(['int_E_paid'])
    // E resumed at $0 without calling create; only SE called create!
    expect(createCalls).toEqual(['SE'])
    expect(finishedRetry.costUsd).toBe(0.04)
    expect(finishedRetry.items.map((i) => i.versionId)).toEqual([
      'v_resumed_zero_cost:E',
      'v_fresh:SE',
    ])
  })

  it('retries only failed/skipped items in partial jobs, supports hide, and cleans up on purgeScope', async () => {
    const scope: JobScope = { kind: 'game', gameId: 'game_alpha' }
    const engine = createJobEngine({ gamesRootDir, stylesRootDir })
    let failOnFirstAttempt = true
    const runLog: string[] = []

    const batchKind = defineJobKind({
      kind: 'test.batchPartial',
      input: z.object({ keys: z.array(z.string()) }),
      locks: () => ['scene:s1/layers'],
      prepare: (input) => ({
        title: '批量拆层',
        items: input.keys.map((k) => ({ key: k, label: k })),
      }),
      run: async (input, helpers) => {
        for (const k of input.keys) {
          await helpers.runItem(k, async (itemCtx) => {
            runLog.push(k)
            if (failOnFirstAttempt && k === 'layer_2') {
              throw new Error('temporary failure')
            }
            if (failOnFirstAttempt && k === 'layer_3') {
              throw new GeminiCircuitOpenError('image', Date.now() + 60_000, '429')
            }
            itemCtx.addCost(0.05)
          })
        }
      },
    })

    const first = await engine.start(batchKind, scope, { keys: ['layer_1', 'layer_2', 'layer_3'] })
    const firstDone = await engine.waitForJob(scope, first.id)
    expect(firstDone.state).toBe('partial')
    expect(firstDone.items.map((i) => i.state)).toEqual(['succeeded', 'failed', 'skipped'])

    // Retry without narrowToItems: runItem still skips already-succeeded layer_1 automatically
    failOnFirstAttempt = false
    runLog.length = 0
    const retryJob = await engine.retry(scope, first.id)
    const retryDone = await engine.waitForJob(scope, retryJob.id)
    expect(retryDone.state).toBe('succeeded')
    expect(runLog).toEqual(['layer_2', 'layer_3'])

    // Hide hides finished job from default list while keeping cost ledger intact
    const hiddenJob = engine.hide(scope, first.id, true)
    expect(hiddenJob.hidden).toBe(true)
    expect(engine.list(scope).map((j) => j.id)).toEqual([retryDone.id])
    expect(engine.list(scope, { includeHidden: true }).map((j) => j.id)).toContain(first.id)
    expect(engine.costSummary(scope).totalCostUsd).toBe(0.15)

    // purgeScope removes _jobs directory cleanly
    engine.purgeScope(scope)
    expect(fs.existsSync(path.join(gamesRootDir, 'game_alpha', '_jobs'))).toBe(false)
    expect(engine.list(scope)).toEqual([])
  })

  it('legacyJobAdapter preserves HTTP JSON protocol, records cost, and cancels on client disconnect or tray cancel', async () => {
    const scheduler = createGeminiScheduler()
    const engine = createJobEngine({ gamesRootDir, stylesRootDir, scheduler })
    const scope: JobScope = { kind: 'game', gameId: 'game_alpha' }

    const app = express()
    app.use(express.json())

    // 1) Normal route preserving protocol and recording estimatedCostUsd
    app.post(
      '/api/test/prop-generate',
      withLegacyJob(
        {
          kind: 'legacy.prop.generate',
          title: '生成测试道具',
          resolveScope: (req) =>
            req.header('x-game-id') === 'game_alpha' ? scope : null,
          engine,
        },
        async (req, res) => {
          if (!req.header('x-game-id')) {
            res.status(400).json({ error: '缺少 gameId' })
            return
          }
          res.json({ prop: { id: 'prop_1', name: req.body.name }, estimatedCostUsd: 0.045 })
        }
      )
    )

    // 2) Slow route simulating Gemini background interaction for disconnect & tray cancel tests
    let slowStarted = deferred<void>()
    let cancelIds: string[] = []
    let savedAfterAbort = false

    const makeSlowMockAi = (): BackgroundInteractionClient => ({
      interactions: {
        create: vi.fn(async () => {
          slowStarted.resolve()
          return { id: 'int_legacy_slow', status: 'in_progress' }
        }),
        get: vi.fn(async () => ({ id: 'int_legacy_slow', status: 'in_progress' })),
        cancel: vi.fn(async (id: string) => {
          cancelIds.push(id)
          return { id, status: 'cancelled' }
        }),
      },
    })

    app.post(
      '/api/test/slow-gen',
      withLegacyJob(
        {
          kind: 'legacy.character.actionStrip',
          title: '慢速动作生成',
          resolveScope: () => scope,
          engine,
        },
        async (_req, res) => {
          try {
            await runBackgroundInteraction(
              makeSlowMockAi(),
              { model: 'gemini-omni-1.2-flash', input: 'slow' },
              {
                callLabel: 'video',
                lane: 'video',
                pollIntervalMs: 30,
                scheduler,
              }
            )
            assertLegacyJobNotAborted()
            savedAfterAbort = true
            res.json({ ok: true, estimatedCostUsd: 0.12 })
          } catch (err) {
            res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
          }
        }
      )
    )

    const srv = await startTestServer(app)
    activeServers.push(srv.close)

    // Missing gameId -> original 400 untouched, no job created
    const badRes = await fetch(`${srv.baseUrl}/api/test/prop-generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '药水' }),
    })
    expect(badRes.status).toBe(400)
    expect(engine.list(scope)).toHaveLength(0)

    // Valid request -> exact response preserved + non-retryable job with cost persisted
    const okRes = await fetch(`${srv.baseUrl}/api/test/prop-generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Game-Id': 'game_alpha' },
      body: JSON.stringify({ name: '烈焰药水' }),
    })
    expect(okRes.status).toBe(200)
    expect(await okRes.json()).toEqual({
      prop: { id: 'prop_1', name: '烈焰药水' },
      estimatedCostUsd: 0.045,
    })

    const jobsAfterOk = engine.list(scope)
    expect(jobsAfterOk).toHaveLength(1)
    expect(jobsAfterOk[0].state).toBe('succeeded')
    expect(jobsAfterOk[0].retryable).toBe(false)
    expect(jobsAfterOk[0].costUsd).toBe(0.045)
    expect(engine.costSummary(scope).totalCostUsd).toBe(0.045)

    // Client disconnect cancels job and invokes remote interactions.cancel
    slowStarted = deferred<void>()
    cancelIds = []
    savedAfterAbort = false
    const clientAbort = new AbortController()
    const disconnectedFetch = fetch(`${srv.baseUrl}/api/test/slow-gen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Game-Id': 'game_alpha' },
      body: JSON.stringify({}),
      signal: clientAbort.signal,
    }).catch(() => null)

    await slowStarted.promise
    await new Promise((r) => setTimeout(r, 25))
    clientAbort.abort()
    await disconnectedFetch
    await new Promise((r) => setTimeout(r, 80))

    expect(cancelIds).toEqual(['int_legacy_slow'])
    expect(savedAfterAbort).toBe(false)
    expect(engine.list(scope)[0].state).toBe('cancelled')

    // TaskTray cancel (engine.cancel) while client stays connected -> cancels remote & sends clean 499 JSON
    slowStarted = deferred<void>()
    cancelIds = []
    savedAfterAbort = false
    const pendingTrayFetch = fetch(`${srv.baseUrl}/api/test/slow-gen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Game-Id': 'game_alpha' },
      body: JSON.stringify({}),
    })

    await slowStarted.promise
    await new Promise((r) => setTimeout(r, 25))
    const runningJob = engine.list(scope).find((j) => j.state === 'running')
    expect(runningJob).toBeDefined()
    engine.cancel(scope, runningJob!.id)

    const trayRes = await pendingTrayFetch
    expect(trayRes.status).toBe(499)
    expect(await trayRes.json()).toEqual({ error: '任务已取消' })
    await new Promise((r) => setTimeout(r, 60))
    expect(cancelIds).toEqual(['int_legacy_slow'])
    expect(savedAfterAbort).toBe(false)
  })

  it('streams scoped SSE snapshots, delta events, and heartbeats with clean teardown', async () => {
    const engine = createJobEngine({ gamesRootDir, stylesRootDir })
    const app = express()
    app.use(
      createJobStreamRouter({
        engine,
        heartbeatIntervalMs: 120,
        verifyGameExists: (id) => id === 'game_alpha',
      })
    )
    const srv = await startTestServer(app)
    activeServers.push(srv.close)

    const abortController = new AbortController()
    const res = await fetch(`${srv.baseUrl}/api/jobs/stream?gameId=game_alpha`, {
      signal: abortController.signal,
    })

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform')
    expect(res.headers.get('x-accel-buffering')).toBe('no')

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const parsedEvents: JobEvent[] = []
    let sawHeartbeat = false

    const readUntil = async (predicate: () => boolean, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs
      while (!predicate() && Date.now() < deadline) {
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
        const frames = buffer.split('\n\n')
        buffer = frames.pop() || ''
        for (const frame of frames) {
          if (frame.startsWith(': heartbeat')) {
            sawHeartbeat = true
          }
          const dataLine = frame.split('\n').find((l) => l.startsWith('data: '))
          if (dataLine) {
            parsedEvents.push(JSON.parse(dataLine.slice(6)) as JobEvent)
          }
        }
      }
    }

    // 1) Initial snapshot
    await readUntil(() => parsedEvents.some((e) => e.type === 'snapshot'))
    expect(parsedEvents[0].type).toBe('snapshot')

    // 2) Unrelated styles job must NOT appear in game_alpha stream; game_alpha job MUST appear
    const styleHandle = engine.beginExternalJob({
      scope: { kind: 'styles' },
      kind: 'legacy.style.extract',
      title: '风格提取',
    })
    styleHandle.complete({ costUsd: 0.01 })

    const gameHandle = engine.beginExternalJob({
      scope: { kind: 'game', gameId: 'game_alpha' },
      kind: 'legacy.prop.generate',
      title: '生成药水',
    })
    gameHandle.complete({ costUsd: 0.045 })

    await readUntil(
      () =>
        sawHeartbeat &&
        parsedEvents.some((e) => e.type === 'job.created') &&
        parsedEvents.some((e) => e.type === 'job.finished')
    )

    expect(sawHeartbeat).toBe(true)
    expect(parsedEvents.some((e) => e.scope.kind === 'styles')).toBe(false)
    expect(parsedEvents.some((e) => e.type === 'job.created')).toBe(true)
    expect(parsedEvents.some((e) => e.type === 'job.finished')).toBe(true)

    abortController.abort()
    await reader.cancel().catch(() => {})
  })

  it('handles scoped binary uploads, validates MIME/extensions, and cleans up stale >24h uploads on startup', async () => {
    const app = express()
    app.use(
      createUploadRouter({
        gamesRootDir,
        stylesRootDir,
        verifyGameExists: (id) => id === 'game_alpha',
      })
    )
    const srv = await startTestServer(app)
    activeServers.push(srv.close)

    // Valid game PNG upload
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
    const uploadRes = await fetch(`${srv.baseUrl}/api/uploads?gameId=game_alpha&filename=ref.png`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: pngBytes,
    })
    expect(uploadRes.status).toBe(201)
    const uploadMeta = (await uploadRes.json()) as {
      uploadId: string
      mimeType: string
      sizeBytes: number
    }
    expect(uploadMeta.mimeType).toBe('image/png')
    expect(uploadMeta.sizeBytes).toBe(pngBytes.length)

    const savedPath = resolveUploadFilePath(
      { kind: 'game', gameId: 'game_alpha' },
      uploadMeta.uploadId,
      { gamesRootDir, stylesRootDir }
    )
    expect(fs.existsSync(savedPath)).toBe(true)
    expect(fs.readFileSync(savedPath).equals(pngBytes)).toBe(true)

    // Valid styles .bvh upload via generic MIME + filename extension
    const bvhRes = await fetch(`${srv.baseUrl}/api/uploads?scope=styles&filename=walk.bvh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('HIERARCHY\nROOT Hips\n'),
    })
    expect(bvhRes.status).toBe(201)

    // Reject path-traversal gameId instead of silently sanitizing into an existing game
    const uploadsDirBefore = fs.readdirSync(path.join(gamesRootDir, 'game_alpha', '_uploads'))
    const traversalRes = await fetch(
      `${srv.baseUrl}/api/uploads?gameId=${encodeURIComponent('../game_alpha')}&filename=ref.png`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: pngBytes,
      }
    )
    expect(traversalRes.status).toBe(400)
    expect(await traversalRes.json()).toEqual({ error: '非法的游戏项目 ID。' })
    expect(fs.readdirSync(path.join(gamesRootDir, 'game_alpha', '_uploads'))).toEqual(uploadsDirBefore)

    // Reject unsupported MIME
    const badMimeRes = await fetch(`${srv.baseUrl}/api/uploads?gameId=game_alpha`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-msdownload' },
      body: Buffer.from('MZ'),
    })
    expect(badMimeRes.status).toBe(400)

    // Reject MIME/extension mismatch
    const mismatchRes = await fetch(
      `${srv.baseUrl}/api/uploads?gameId=game_alpha&filename=malware.exe`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'image/png' },
        body: pngBytes,
      }
    )
    expect(mismatchRes.status).toBe(400)

    // Stale upload (>24h) cleanup removes old file and keeps fresh file
    const stalePath = path.join(gamesRootDir, 'game_alpha', '_uploads', 'upl_old.png')
    fs.writeFileSync(stalePath, pngBytes)
    const oldSec = (Date.now() - 25 * 60 * 60 * 1000) / 1000
    fs.utimesSync(stalePath, oldSec, oldSec)

    const cleanup = cleanupStaleUploadsOnStartup({ gamesRootDir, stylesRootDir })
    expect(cleanup.removedCount).toBe(1)
    expect(fs.existsSync(stalePath)).toBe(false)
    expect(fs.existsSync(savedPath)).toBe(true)
  })

  it('exposes list, cancel, retry, hide, and costSummary via tRPC jobs router and redacts secrets', async () => {
    const engine = createJobEngine({ gamesRootDir, stylesRootDir })
    const jobsRouter = createJobsRouter({
      engine,
      verifyGameExists: (id) => id === 'game_alpha',
    })
    const createCaller = createCallerFactory(jobsRouter)
    const caller = createCaller({})
    const scope: JobScope = { kind: 'game', gameId: 'game_alpha' }

    const gate = deferred<void>()
    let shouldFail = true
    const demoKind = defineJobKind({
      kind: 'test.trpcDemo',
      input: z.object({ label: z.string() }),
      locks: () => ['prop:trpc_1'],
      run: async (_input, helpers) => {
        await helpers.runItem('main', async (itemCtx) => {
          await gate.promise
          if (shouldFail) throw new Error('boom')
          itemCtx.addCost(0.03)
        })
      },
    })

    const running = await engine.start(demoKind, scope, { label: 'A' })
    const listed = await caller.list({ scope })
    expect(listed.map((j) => j.id)).toEqual([running.id])

    const cancelled = await caller.cancel({ scope, jobId: running.id })
    expect(cancelled.state).toBe('cancelled')

    shouldFail = false
    gate.resolve()
    const retried = await caller.retry({ scope, jobId: running.id })
    expect(retried.retryOf).toBe(running.id)
    await engine.waitForJob(scope, retried.id)

    const hidden = await caller.hide({ scope, jobId: running.id, hidden: true })
    expect(hidden.hidden).toBe(true)
    expect((await caller.list({ scope })).map((j) => j.id)).toEqual([retried.id])

    const summary = await caller.costSummary({ scope })
    expect(summary.totalCostUsd).toBe(0.03)
    expect(summary.totalJobs).toBe(2)

    // Verify redaction scrubs both AIza and AQ. key formats
    expect(redactSensitiveText('failed with AIzaSyB1234567890abcdefghij and AQ.Ab8R_secret_token_999')).toBe(
      'failed with ••••REDACTED and ••••REDACTED'
    )
  })

  it('mounts tRPC Express middleware on /api/trpc, rejects bad gameId in gameProcedure, and prevents recreated _jobs on purgeScope', async () => {
    const engine = createJobEngine({ gamesRootDir, stylesRootDir })
    const testAppRouter = router({
      jobs: createJobsRouter({
        engine,
        verifyGameExists: (id) => id === 'game_alpha',
      }),
      checkGame: gameProcedure.query(({ ctx }) => ({
        gameId: ctx.gameId,
        artRoute: ctx.stylePack.fusion.artRoute,
        allowUiSvgLayering: ctx.capabilities.allowUiSvgLayering,
      })),
    })

    const app = express()
    app.use(
      '/api/trpc',
      trpcExpress.createExpressMiddleware({
        router: testAppRouter,
        createContext: createTrpcContext,
      })
    )
    const srv = await startTestServer(app)
    activeServers.push(srv.close)

    // HTTP tRPC query: jobs.list over Express adapter
    const listInput = encodeURIComponent(JSON.stringify({ scope: { kind: 'styles' } }))
    const httpListRes = await fetch(`${srv.baseUrl}/api/trpc/jobs.list?input=${listInput}`)
    expect(httpListRes.status).toBe(200)
    const httpListBody = (await httpListRes.json()) as { result: { data: JobRecord[] } }
    expect(httpListBody.result.data).toEqual([])

    // gameProcedure rejects traversal & nonexistent gameId with clean TRPC errors
    const caller = createCallerFactory(testAppRouter)({})
    await expect(caller.checkGame({ gameId: '../etc' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(caller.checkGame({ gameId: 'nonexistent_game_xyz_999' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })

    // purgeScope cancels an active job and prevents its async teardown from recreating _jobs
    const gate = deferred<void>()
    const slowKind = defineJobKind({
      kind: 'test.purgeRace',
      input: z.object({}),
      locks: () => ['prop:purge_1'],
      run: async (_input, helpers) => {
        await helpers.runItem('main', async () => {
          await gate.promise
        })
      },
    })
    const scope: JobScope = { kind: 'game', gameId: 'game_alpha' }
    const running = await engine.start(slowKind, scope, {})
    const waitPromise = engine.waitForJob(scope, running.id)
    const jobsDir = path.join(gamesRootDir, 'game_alpha', '_jobs')
    expect(fs.existsSync(jobsDir)).toBe(true)

    engine.purgeScope(scope)
    gate.resolve()
    await waitPromise
    await new Promise((r) => setTimeout(r, 20))
    expect(fs.existsSync(jobsDir)).toBe(false)
    expect(engine.get(scope, running.id)).toBeNull()
  })
})
