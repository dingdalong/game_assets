import { describe, expect, it } from 'vitest'
import type { JobCostSummary, JobEvent, JobItem, JobRecord, JobScope } from '@shared/jobs'
import {
  createEmptyCostSummary,
  createEmptyJobStreamState,
  reduceJobStreamEvent,
} from '../jobStreamReducer'

const GAME_A: JobScope = { kind: 'game', gameId: 'game_alpha' }
const GAME_B: JobScope = { kind: 'game', gameId: 'game_beta' }
const STYLES: JobScope = { kind: 'styles' }

function makeItem(overrides: Partial<JobItem> = {}): JobItem {
  return {
    key: 'S',
    label: 'S 方向',
    state: 'running',
    costUsd: 0,
    interactions: {},
    cancellable: true,
    ...overrides,
  }
}

function makeJob(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job_1',
    kind: 'character.anchors',
    scope: GAME_A,
    title: '生成 8 向锚点',
    input: {},
    locks: ['character:hero_1/anchors'],
    state: 'running',
    items: [makeItem()],
    costUsd: 0,
    retryable: true,
    createdAt: '2026-12-11T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    ...overrides,
  }
}

function makeCostSummary(
  scope: JobScope,
  overrides: Partial<JobCostSummary> = {}
): JobCostSummary {
  return {
    ...createEmptyCostSummary(scope),
    ...overrides,
  }
}

describe('reduceJobStreamEvent', () => {
  it('applies snapshot, filters hidden jobs, and sorts newest first', () => {
    const older = makeJob({
      id: 'job_old',
      createdAt: '2026-12-11T09:00:00.000Z',
      state: 'succeeded',
      costUsd: 0.04,
    })
    const newer = makeJob({
      id: 'job_new',
      createdAt: '2026-12-11T10:05:00.000Z',
      state: 'running',
      costUsd: 0.03,
    })
    const hidden = makeJob({
      id: 'job_hidden',
      createdAt: '2026-12-11T10:10:00.000Z',
      state: 'succeeded',
      hidden: true,
      costUsd: 0.05,
    })
    const summary = makeCostSummary(GAME_A, {
      totalCostUsd: 0.12,
      runningCostUsd: 0.03,
      totalJobs: 3,
      runningJobs: 1,
    })

    const next = reduceJobStreamEvent(undefined, {
      type: 'snapshot',
      scope: GAME_A,
      jobs: [older, hidden, newer],
      costSummary: summary,
      timestamp: '2026-12-11T10:11:00.000Z',
    })

    expect(next.scope).toEqual(GAME_A)
    expect(next.jobs.map((j) => j.id)).toEqual(['job_new', 'job_old'])
    expect(next.costSummary.totalCostUsd).toBe(0.12)
    expect(next.costSummary.runningJobs).toBe(1)
  })

  it('tracks job.created -> job.progress -> job.item.updated -> job.finished lifecycle and costs', () => {
    let state = createEmptyJobStreamState(GAME_A)

    const job = makeJob({
      id: 'job_walk',
      kind: 'character.actions',
      items: [
        makeItem({ key: 'S', label: 'S 行走', state: 'running', cancellable: true }),
        makeItem({ key: 'E', label: 'E 行走', state: 'queued', cancellable: false }),
      ],
      costUsd: 0,
      createdAt: '2026-12-11T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
    })

    state = reduceJobStreamEvent(state, {
      type: 'job.created',
      scope: GAME_A,
      job,
      timestamp: '2026-12-11T10:00:00.000Z',
    })
    expect(state.jobs).toHaveLength(1)
    expect(state.costSummary.totalJobs).toBe(1)
    expect(state.costSummary.runningJobs).toBe(1)
    expect(state.costSummary.byKind['character.actions']).toEqual({ count: 1, costUsd: 0 })

    // Progress message update on item S
    state = reduceJobStreamEvent(state, {
      type: 'job.progress',
      scope: GAME_A,
      jobId: 'job_walk',
      itemKey: 'S',
      message: 'Omni 视频轮询中 (12s)',
      timestamp: '2026-12-11T10:00:12.000Z',
    })
    expect(state.jobs[0].items[0].progressMessage).toBe('Omni 视频轮询中 (12s)')

    // Item S succeeds with $0.08
    state = reduceJobStreamEvent(state, {
      type: 'job.item.updated',
      scope: GAME_A,
      jobId: 'job_walk',
      item: makeItem({
        key: 'S',
        label: 'S 行走',
        state: 'succeeded',
        costUsd: 0.08,
        cancellable: true,
        finishedAt: '2026-12-11T10:00:25.000Z',
      }),
      costUsd: 0.08,
      timestamp: '2026-12-11T10:00:25.000Z',
    })
    expect(state.jobs[0].costUsd).toBe(0.08)
    expect(state.costSummary.totalCostUsd).toBe(0.08)
    expect(state.costSummary.runningCostUsd).toBe(0.08)
    expect(state.costSummary.byKind['character.actions']).toEqual({ count: 1, costUsd: 0.08 })

    // Job finishes with $0.16 (using delta computation when costSummary is omitted)
    const finishedJob = makeJob({
      ...state.jobs[0],
      state: 'succeeded',
      costUsd: 0.16,
      updatedAt: '2026-12-11T10:00:50.000Z',
      finishedAt: '2026-12-11T10:00:50.000Z',
    })
    state = reduceJobStreamEvent(state, {
      type: 'job.finished',
      scope: GAME_A,
      job: finishedJob,
      timestamp: '2026-12-11T10:00:50.000Z',
    })
    expect(state.jobs[0].state).toBe('succeeded')
    expect(state.costSummary.totalCostUsd).toBe(0.16)
    expect(state.costSummary.runningCostUsd).toBe(0)
    expect(state.costSummary.runningJobs).toBe(0)
    expect(state.costSummary.totalJobs).toBe(1)
  })

  it('prefers authoritative costSummary included in job.finished', () => {
    let state = createEmptyJobStreamState(GAME_A)
    const job = makeJob({ id: 'job_auth', costUsd: 0.02 })
    state = reduceJobStreamEvent(state, {
      type: 'job.created',
      scope: GAME_A,
      job,
      timestamp: job.updatedAt,
    })

    const authoritative = makeCostSummary(GAME_A, {
      totalCostUsd: 1.25,
      runningCostUsd: 0,
      totalJobs: 12,
      runningJobs: 0,
      byKind: { 'character.anchors': { count: 12, costUsd: 1.25 } },
    })

    state = reduceJobStreamEvent(state, {
      type: 'job.finished',
      scope: GAME_A,
      job: { ...job, state: 'succeeded', costUsd: 0.05, updatedAt: '2026-12-11T10:01:00.000Z' },
      costSummary: authoritative,
      timestamp: '2026-12-11T10:01:00.000Z',
    })

    expect(state.costSummary).toEqual(authoritative)
  })

  it('is idempotent on duplicate job.created and ignores out-of-order stale events', () => {
    let state = createEmptyJobStreamState(GAME_A)
    const initial = makeJob({
      id: 'job_race',
      costUsd: 0.03,
      updatedAt: '2026-12-11T10:00:00.000Z',
    })

    state = reduceJobStreamEvent(state, {
      type: 'job.created',
      scope: GAME_A,
      job: initial,
      timestamp: '2026-12-11T10:00:00.000Z',
    })
    // Duplicate job.created (e.g. snapshot + queued delta race)
    state = reduceJobStreamEvent(state, {
      type: 'job.created',
      scope: GAME_A,
      job: initial,
      timestamp: '2026-12-11T10:00:00.000Z',
    })
    expect(state.jobs).toHaveLength(1)
    expect(state.costSummary.totalJobs).toBe(1)
    expect(state.costSummary.runningJobs).toBe(1)
    expect(state.costSummary.totalCostUsd).toBe(0.03)

    // Finish the job
    const done = makeJob({
      id: 'job_race',
      state: 'succeeded',
      costUsd: 0.09,
      updatedAt: '2026-12-11T10:00:30.000Z',
      finishedAt: '2026-12-11T10:00:30.000Z',
    })
    state = reduceJobStreamEvent(state, {
      type: 'job.finished',
      scope: GAME_A,
      job: done,
      timestamp: '2026-12-11T10:00:30.000Z',
    })

    // Out-of-order stale job.updated (still running) must be ignored
    const afterStaleUpdate = reduceJobStreamEvent(state, {
      type: 'job.updated',
      scope: GAME_A,
      job: makeJob({
        id: 'job_race',
        state: 'running',
        costUsd: 0.05,
        updatedAt: '2026-12-11T10:00:40.000Z',
      }),
      timestamp: '2026-12-11T10:00:40.000Z',
    })
    expect(afterStaleUpdate).toBe(state)

    // Out-of-order stale job.item.updated & job.progress on finished job must be ignored
    const afterStaleItem = reduceJobStreamEvent(state, {
      type: 'job.item.updated',
      scope: GAME_A,
      jobId: 'job_race',
      item: makeItem({ state: 'running', costUsd: 0.04 }),
      costUsd: 0.04,
      timestamp: '2026-12-11T10:00:15.000Z',
    })
    expect(afterStaleItem).toBe(state)

    const afterStaleProgress = reduceJobStreamEvent(state, {
      type: 'job.progress',
      scope: GAME_A,
      jobId: 'job_race',
      itemKey: 'S',
      message: 'late message',
      timestamp: '2026-12-11T10:00:45.000Z',
    })
    expect(afterStaleProgress).toBe(state)

    // Duplicate job.finished must not decrement runningJobs below 0 or alter cost
    const afterDupFinish = reduceJobStreamEvent(state, {
      type: 'job.finished',
      scope: GAME_A,
      job: done,
      timestamp: '2026-12-11T10:00:30.000Z',
    })
    expect(afterDupFinish.costSummary.runningJobs).toBe(0)
    expect(afterDupFinish.costSummary.totalCostUsd).toBe(0.09)
  })

  it('removes hidden jobs from list while preserving cumulative costSummary', () => {
    const completed = makeJob({
      id: 'job_done',
      state: 'succeeded',
      costUsd: 0.12,
    })
    let state = reduceJobStreamEvent(undefined, {
      type: 'snapshot',
      scope: GAME_A,
      jobs: [completed],
      costSummary: makeCostSummary(GAME_A, {
        totalCostUsd: 0.12,
        totalJobs: 1,
        runningJobs: 0,
      }),
      timestamp: '2026-12-11T10:05:00.000Z',
    })

    state = reduceJobStreamEvent(state, {
      type: 'job.hidden',
      scope: GAME_A,
      jobId: 'job_done',
      hidden: true,
      timestamp: '2026-12-11T10:06:00.000Z',
    })

    expect(state.jobs).toHaveLength(0)
    expect(state.costSummary.totalCostUsd).toBe(0.12)
    expect(state.costSummary.totalJobs).toBe(1)
  })

  it('isolates scopes on delta events and cleanly resets state on scope-switching snapshot', () => {
    const stateA = reduceJobStreamEvent(undefined, {
      type: 'snapshot',
      scope: GAME_A,
      jobs: [makeJob({ id: 'job_a', scope: GAME_A, costUsd: 0.1 })],
      costSummary: makeCostSummary(GAME_A, { totalCostUsd: 0.1, totalJobs: 1, runningJobs: 1 }),
      timestamp: '2026-12-11T10:00:00.000Z',
    })

    // Delta from GAME_B or STYLES must be ignored while subscribed to GAME_A
    const foreignEvents: JobEvent[] = [
      {
        type: 'job.created',
        scope: GAME_B,
        job: makeJob({ id: 'job_b', scope: GAME_B, costUsd: 0.5 }),
        timestamp: '2026-12-11T10:01:00.000Z',
      },
      {
        type: 'job.created',
        scope: STYLES,
        job: makeJob({ id: 'job_s', scope: STYLES, costUsd: 0.2 }),
        timestamp: '2026-12-11T10:01:05.000Z',
      },
    ]
    for (const ev of foreignEvents) {
      expect(reduceJobStreamEvent(stateA, ev)).toBe(stateA)
    }

    // Snapshot for STYLES replaces scope and jobs cleanly
    const stateStyles = reduceJobStreamEvent(stateA, {
      type: 'snapshot',
      scope: STYLES,
      jobs: [makeJob({ id: 'job_style_1', scope: STYLES, kind: 'style.benchmark', costUsd: 0.06 })],
      costSummary: makeCostSummary(STYLES, { totalCostUsd: 0.06, totalJobs: 1, runningJobs: 1 }),
      timestamp: '2026-12-11T10:02:00.000Z',
    })
    expect(stateStyles.scope).toEqual(STYLES)
    expect(stateStyles.jobs.map((j) => j.id)).toEqual(['job_style_1'])
    expect(stateStyles.costSummary.totalCostUsd).toBe(0.06)
  })

  it('supports single-item progress without explicit itemKey and prevents item state regression', () => {
    let state = createEmptyJobStreamState(GAME_A)
    const singleItemJob = makeJob({
      id: 'job_single',
      items: [makeItem({ key: 'main', label: '生成道具', state: 'running', cancellable: false })],
      updatedAt: '2026-12-11T10:00:00.000Z',
    })
    state = reduceJobStreamEvent(state, {
      type: 'job.created',
      scope: GAME_A,
      job: singleItemJob,
      timestamp: '2026-12-11T10:00:00.000Z',
    })

    // Progress without itemKey targets the sole item
    state = reduceJobStreamEvent(state, {
      type: 'job.progress',
      scope: GAME_A,
      jobId: 'job_single',
      message: '等待模型响应…',
      timestamp: '2026-12-11T10:00:05.000Z',
    })
    expect(state.jobs[0].items[0].progressMessage).toBe('等待模型响应…')

    // Mark item succeeded
    state = reduceJobStreamEvent(state, {
      type: 'job.item.updated',
      scope: GAME_A,
      jobId: 'job_single',
      item: makeItem({
        key: 'main',
        label: '生成道具',
        state: 'succeeded',
        costUsd: 0.034,
        cancellable: false,
        finishedAt: '2026-12-11T10:00:15.000Z',
      }),
      costUsd: 0.034,
      timestamp: '2026-12-11T10:00:15.000Z',
    })
    expect(state.jobs[0].items[0].state).toBe('succeeded')
    expect(state.costSummary.totalCostUsd).toBe(0.034)

    // Out-of-order item update trying to revert succeeded -> running is ignored
    const afterRegression = reduceJobStreamEvent(state, {
      type: 'job.item.updated',
      scope: GAME_A,
      jobId: 'job_single',
      item: makeItem({ key: 'main', label: '生成道具', state: 'running', costUsd: 0.01 }),
      costUsd: 0.01,
      timestamp: '2026-12-11T10:00:20.000Z',
    })
    expect(afterRegression).toBe(state)
  })

  it('prefers authoritative event.costSummary on job.updated and never double-counts late updates on hidden jobs', () => {
    const cancelledJob = makeJob({
      id: 'job_cancelled_hidden',
      state: 'cancelled',
      costUsd: 0.04,
      overheadCostUsd: 0.01,
      updatedAt: '2026-12-11T10:10:00.000Z',
    })
    let state = reduceJobStreamEvent(undefined, {
      type: 'snapshot',
      scope: GAME_A,
      jobs: [cancelledJob],
      costSummary: makeCostSummary(GAME_A, {
        totalCostUsd: 0.04,
        totalJobs: 1,
        runningJobs: 0,
      }),
      timestamp: '2026-12-11T10:10:00.000Z',
    })

    // User hides the cancelled job from tray while cumulative cost remains $0.04
    state = reduceJobStreamEvent(state, {
      type: 'job.hidden',
      scope: GAME_A,
      jobId: 'job_cancelled_hidden',
      hidden: true,
      timestamp: '2026-12-11T10:10:05.000Z',
    })
    expect(state.jobs).toHaveLength(0)
    expect(state.costSummary.totalCostUsd).toBe(0.04)

    // Case 1: Late job.updated for the hidden job WITHOUT event.costSummary must NOT double-count
    const afterLateNoSummary = reduceJobStreamEvent(state, {
      type: 'job.updated',
      scope: GAME_A,
      job: {
        ...cancelledJob,
        hidden: true,
        costUsd: 0.064,
        updatedAt: '2026-12-11T10:10:10.000Z',
      },
      timestamp: '2026-12-11T10:10:10.000Z',
    })
    expect(afterLateNoSummary.jobs).toHaveLength(0)
    expect(afterLateNoSummary.costSummary.totalCostUsd).toBe(0.04)

    // Case 2: Late job.updated WITH authoritative event.costSummary adopts exact server total
    const authoritativeSummary = makeCostSummary(GAME_A, {
      totalCostUsd: 0.064,
      totalJobs: 1,
      runningJobs: 0,
    })
    const afterLateWithSummary = reduceJobStreamEvent(state, {
      type: 'job.updated',
      scope: GAME_A,
      job: {
        ...cancelledJob,
        hidden: true,
        costUsd: 0.064,
        overheadCostUsd: 0.034,
        updatedAt: '2026-12-11T10:10:15.000Z',
      },
      costSummary: authoritativeSummary,
      timestamp: '2026-12-11T10:10:15.000Z',
    })
    expect(afterLateWithSummary.jobs).toHaveLength(0)
    expect(afterLateWithSummary.costSummary).toEqual(authoritativeSummary)
  })
})
