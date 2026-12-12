import { describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import type { JobRecord, JobScope } from '@shared/jobs'
import { createEmptyCostSummary } from '../jobStreamReducer'
import { trpc } from '../trpc'
import { handleJobStreamEvent } from '../useJobStream'

const GAME_SCOPE: JobScope = { kind: 'game', gameId: 'game_sse_1' }

function makeJob(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job_1',
    kind: 'character.master',
    scope: GAME_SCOPE,
    title: '生成定妆图',
    input: {},
    locks: ['character:hero_1/master'],
    state: 'running',
    items: [
      {
        key: 'master',
        label: '定妆图',
        state: 'running',
        costUsd: 0,
        interactions: {},
        cancellable: true,
      },
    ],
    costUsd: 0,
    retryable: true,
    createdAt: '2026-12-11T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    ...overrides,
  }
}

describe('useJobStream · handleJobStreamEvent', () => {
  it('cancels slower in-flight initial HTTP jobs.list & costSummary before writing SSE snapshot', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    const listQueryKey = trpc.jobs.list.queryKey({ scope: GAME_SCOPE })
    const costQueryKey = trpc.jobs.costSummary.queryKey({ scope: GAME_SCOPE })

    const staleJob = makeJob({ id: 'job_stale', state: 'running', updatedAt: '2026-12-11T09:59:00.000Z' })
    const freshJob = makeJob({ id: 'job_fresh', state: 'succeeded', costUsd: 0.04, updatedAt: '2026-12-11T10:01:00.000Z' })
    const freshCost = {
      ...createEmptyCostSummary(GAME_SCOPE),
      totalCostUsd: 0.04,
      totalJobs: 1,
    }

    let resolveSlowList!: (val: JobRecord[]) => void
    const slowListPromise = new Promise<JobRecord[]>((r) => {
      resolveSlowList = r
    })

    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries')

    // Start slow initial HTTP fetch before SSE arrives
    const pendingFetch = queryClient
      .fetchQuery({
        queryKey: listQueryKey,
        queryFn: () => slowListPromise,
      })
      .catch(() => {})

    // SSE snapshot arrives FIRST and writes fresher state
    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'snapshot',
        scope: GAME_SCOPE,
        jobs: [freshJob],
        costSummary: freshCost,
        timestamp: '2026-12-11T10:01:00.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })

    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: listQueryKey })
    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: costQueryKey })

    // Now the stale HTTP response arrives late — it MUST NOT overwrite the SSE snapshot!
    resolveSlowList([staleJob])
    await pendingFetch

    expect(queryClient.getQueryData<JobRecord[]>(listQueryKey)).toEqual([freshJob])
    expect(queryClient.getQueryData(costQueryKey)).toEqual(freshCost)
  })

  it('invalidates bundle.manifest on workshop job finish without emitting dead workshop keys', () => {
    const queryClient = new QueryClient()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    const listQueryKey = trpc.jobs.list.queryKey({ scope: GAME_SCOPE })
    const costQueryKey = trpc.jobs.costSummary.queryKey({ scope: GAME_SCOPE })

    const sceneJob = makeJob({
      id: 'job_scene_done',
      kind: 'scene.master',
      state: 'succeeded',
      target: { workshop: 'scene', assetId: 'sc_1' },
      finishedAt: '2026-12-11T10:05:00.000Z',
      updatedAt: '2026-12-11T10:05:00.000Z',
    })

    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'job.finished',
        scope: GAME_SCOPE,
        job: sceneJob,
        timestamp: '2026-12-11T10:05:00.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })

    const invalidatedKeys = invalidateSpy.mock.calls.map((c) => c[0]?.queryKey)
    expect(invalidatedKeys).toContainEqual(trpc.bundle.manifest.queryKey({ gameId: 'game_sse_1' }))
    expect(invalidatedKeys).toContainEqual(trpc.scene.list.queryKey({ gameId: 'game_sse_1' }))
    expect(invalidatedKeys).toContainEqual(
      trpc.scene.get.queryKey({ gameId: 'game_sse_1', id: 'sc_1' })
    )
    // Dead query key ['workshop', gameId, workshop] must never be emitted
    expect(
      invalidatedKeys.some((k) => Array.isArray(k) && k[0] === 'workshop')
    ).toBe(false)
  })

  it('invalidates targeted asset query on mid-batch job.item.updated (state === succeeded)', () => {
    const queryClient = new QueryClient()
    const listQueryKey = trpc.jobs.list.queryKey({ scope: GAME_SCOPE })
    const costQueryKey = trpc.jobs.costSummary.queryKey({ scope: GAME_SCOPE })

    const anchorsJob = makeJob({
      id: 'job_anchors_1',
      kind: 'character.anchors',
      state: 'running',
      target: { workshop: 'character', assetId: 'hero_1' },
      items: [
        { key: 'N', label: 'N 背面', state: 'running', costUsd: 0, interactions: {}, cancellable: true },
        { key: 'E', label: 'E 侧面', state: 'queued', costUsd: 0, interactions: {}, cancellable: true },
      ],
    })
    queryClient.setQueryData(listQueryKey, [anchorsJob])
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'job.item.updated',
        scope: GAME_SCOPE,
        jobId: 'job_anchors_1',
        costUsd: 0.04,
        item: {
          key: 'N',
          label: 'N 背面',
          state: 'succeeded',
          costUsd: 0.04,
          versionId: 'v_n_1',
          interactions: {},
          cancellable: true,
        },
        timestamp: '2026-12-11T10:06:00.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })

    const invalidatedKeys = invalidateSpy.mock.calls.map((c) => c[0]?.queryKey)
    expect(invalidatedKeys).toContainEqual(trpc.character.list.queryKey({ gameId: 'game_sse_1' }))
    expect(invalidatedKeys).toContainEqual(
      trpc.character.get.queryKey({ gameId: 'game_sse_1', id: 'hero_1' })
    )
  })

  it('invalidates modular.list and modular.get alongside other workshops when bundle.upscale finishes', () => {
    const queryClient = new QueryClient()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    const listQueryKey = trpc.jobs.list.queryKey({ scope: GAME_SCOPE })
    const costQueryKey = trpc.jobs.costSummary.queryKey({ scope: GAME_SCOPE })

    const upscaleJob = makeJob({
      id: 'job_upscale_done',
      kind: 'bundle.upscale',
      state: 'succeeded',
      target: { workshop: 'bundle', assetId: 'body_1' },
      finishedAt: '2026-12-11T10:08:00.000Z',
      updatedAt: '2026-12-11T10:08:00.000Z',
    })

    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'job.finished',
        scope: GAME_SCOPE,
        job: upscaleJob,
        timestamp: '2026-12-11T10:08:00.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })

    const invalidatedKeys = invalidateSpy.mock.calls.map((c) => c[0]?.queryKey)
    expect(invalidatedKeys).toContainEqual(trpc.bundle.manifest.queryKey({ gameId: 'game_sse_1' }))
    expect(invalidatedKeys).toContainEqual(trpc.modular.overview.queryKey({ gameId: 'game_sse_1' }))
    expect(invalidatedKeys).toContainEqual(trpc.modular.list.queryKey({ gameId: 'game_sse_1' }))
    expect(invalidatedKeys).toContainEqual(trpc.modular.get.queryKey())
  })

  it('invalidates jobs.billingOverview on snapshot, live running item cost delta, job.updated cost delta, autoIterate round progress, and job.finished', () => {
    const queryClient = new QueryClient()
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')
    const listQueryKey = trpc.jobs.list.queryKey({ scope: GAME_SCOPE })
    const costQueryKey = trpc.jobs.costSummary.queryKey({ scope: GAME_SCOPE })
    const billingKey = trpc.jobs.billingOverview.queryKey()

    const runningJob = makeJob({
      id: 'job_live_billing',
      kind: 'style.autoIterate',
      scope: GAME_SCOPE,
      state: 'running',
      costUsd: 0,
      items: [
        {
          key: 'auto_loop',
          label: '自动迭代',
          state: 'running',
          costUsd: 0,
          interactions: {},
          cancellable: true,
        },
      ],
    })

    // 1. snapshot invalidates billingOverview
    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'snapshot',
        scope: GAME_SCOPE,
        jobs: [runningJob],
        costSummary: createEmptyCostSummary(GAME_SCOPE),
        timestamp: '2026-12-11T10:00:00.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: billingKey })
    invalidateSpy.mockClear()

    // 2. Live running job.item.updated with costUsd delta invalidates billingOverview BEFORE item finishes
    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'job.item.updated',
        scope: GAME_SCOPE,
        jobId: 'job_live_billing',
        costUsd: 0.045,
        item: {
          key: 'auto_loop',
          label: '自动迭代',
          state: 'running',
          costUsd: 0.045,
          interactions: {},
          cancellable: true,
        },
        timestamp: '2026-12-11T10:00:10.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: billingKey })
    invalidateSpy.mockClear()

    // 3. job.updated with overhead/post-cancel costUsd delta invalidates billingOverview
    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'job.updated',
        scope: GAME_SCOPE,
        job: {
          ...runningJob,
          costUsd: 0.068,
          overheadCostUsd: 0.023,
          updatedAt: '2026-12-11T10:00:20.000Z',
        },
        costSummary: {
          ...createEmptyCostSummary(GAME_SCOPE),
          totalCostUsd: 0.068,
          runningCostUsd: 0.068,
          totalJobs: 1,
          runningJobs: 1,
        },
        timestamp: '2026-12-11T10:00:20.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: billingKey })
    invalidateSpy.mockClear()

    // 4. style.autoIterate round progress message invalidates billingOverview
    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'job.progress',
        scope: GAME_SCOPE,
        jobId: 'job_live_billing',
        itemKey: 'auto_loop',
        message: '已完成第 1 轮迭代',
        timestamp: '2026-12-11T10:00:30.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: billingKey })
    invalidateSpy.mockClear()

    // 5. job.finished invalidates billingOverview
    handleJobStreamEvent({
      queryClient,
      scope: GAME_SCOPE,
      event: {
        type: 'job.finished',
        scope: GAME_SCOPE,
        job: {
          ...runningJob,
          state: 'succeeded',
          costUsd: 0.068,
          finishedAt: '2026-12-11T10:00:40.000Z',
          updatedAt: '2026-12-11T10:00:40.000Z',
        },
        timestamp: '2026-12-11T10:00:40.000Z',
      },
      listQueryKey,
      costQueryKey,
      toastedFinishKeys: new Set(),
    })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: billingKey })
  })
})
