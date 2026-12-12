import {
  isSameJobScope,
  isTerminalJobState,
  type GeminiLane,
  type GeminiLaneStats,
  type JobCostSummary,
  type JobEvent,
  type JobItem,
  type JobRecord,
  type JobScope,
} from '@shared/jobs'

export interface JobStreamCacheState {
  scope: JobScope
  jobs: JobRecord[]
  costSummary: JobCostSummary
}

function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Number(value.toFixed(4))
}

function createEmptyLaneStats(): Record<GeminiLane, GeminiLaneStats> {
  return {
    image: { calls: 0, active: 0, queued: 0, circuitOpenUntil: null },
    video: { calls: 0, active: 0, queued: 0, circuitOpenUntil: null },
    text: { calls: 0, active: 0, queued: 0, circuitOpenUntil: null },
  }
}

export function createEmptyCostSummary(scope: JobScope): JobCostSummary {
  return {
    scope,
    totalCostUsd: 0,
    runningCostUsd: 0,
    totalJobs: 0,
    runningJobs: 0,
    byKind: {},
    lanes: createEmptyLaneStats(),
  }
}

export function createEmptyJobStreamState(scope: JobScope): JobStreamCacheState {
  return {
    scope,
    jobs: [],
    costSummary: createEmptyCostSummary(scope),
  }
}

function sortJobsDesc(jobs: JobRecord[]): JobRecord[] {
  return [...jobs].sort((a, b) => {
    const cmp = b.createdAt.localeCompare(a.createdAt)
    if (cmp !== 0) return cmp
    return b.id.localeCompare(a.id)
  })
}

function isStaleJobUpdate(existing: JobRecord, incoming: JobRecord): boolean {
  // Never regress a terminal job back to running due to an out-of-order event
  if (isTerminalJobState(existing.state) && !isTerminalJobState(incoming.state)) {
    return true
  }
  if (existing.updatedAt && incoming.updatedAt && existing.updatedAt > incoming.updatedAt) {
    return true
  }
  return false
}

function isStaleItemUpdate(existing: JobItem, incoming: JobItem): boolean {
  const existingDone =
    existing.state === 'succeeded' ||
    existing.state === 'failed' ||
    existing.state === 'cancelled' ||
    existing.state === 'skipped' ||
    existing.state === 'interrupted'
  const incomingActive = incoming.state === 'queued' || incoming.state === 'running'
  if (existingDone && incomingActive) {
    return true
  }
  return false
}

function applyCostDelta(
  summary: JobCostSummary,
  prevJob: JobRecord | undefined,
  nextJob: JobRecord
): JobCostSummary {
  const prevCost = prevJob ? prevJob.costUsd : 0
  const nextCost = nextJob.costUsd
  const costDelta = nextCost - prevCost

  const wasRunning = prevJob ? prevJob.state === 'running' : false
  const isRunning = nextJob.state === 'running'

  const nextTotalJobs = prevJob ? summary.totalJobs : summary.totalJobs + 1
  const nextRunningJobs = Math.max(
    0,
    summary.runningJobs + (isRunning ? 1 : 0) - (wasRunning ? 1 : 0)
  )

  const prevRunningContribution = wasRunning ? prevCost : 0
  const nextRunningContribution = isRunning ? nextCost : 0
  const nextRunningCostUsd = roundUsd(
    summary.runningCostUsd + (nextRunningContribution - prevRunningContribution)
  )
  const nextTotalCostUsd = roundUsd(summary.totalCostUsd + costDelta)

  const prevBucket = summary.byKind[nextJob.kind] ?? { count: 0, costUsd: 0 }
  const nextByKind: Record<string, { count: number; costUsd: number }> = {
    ...summary.byKind,
    [nextJob.kind]: {
      count: prevJob ? prevBucket.count : prevBucket.count + 1,
      costUsd: roundUsd(prevBucket.costUsd + costDelta),
    },
  }

  return {
    ...summary,
    totalCostUsd: nextTotalCostUsd,
    runningCostUsd: nextRunningCostUsd,
    totalJobs: nextTotalJobs,
    runningJobs: nextRunningJobs,
    byKind: nextByKind,
  }
}

export const MAX_CLIENT_CACHED_JOBS = 200

function capVisibleJobs(jobs: JobRecord[], maxJobs = MAX_CLIENT_CACHED_JOBS): JobRecord[] {
  if (jobs.length <= maxJobs) return jobs
  const running: JobRecord[] = []
  const terminal: JobRecord[] = []
  for (const job of jobs) {
    if (job.state === 'running') {
      running.push(job)
    } else {
      terminal.push(job)
    }
  }
  const terminalCap = Math.max(0, maxJobs - running.length)
  return sortJobsDesc([...running, ...terminal.slice(0, terminalCap)])
}

function upsertVisibleJob(jobs: JobRecord[], nextJob: JobRecord): JobRecord[] {
  const idx = jobs.findIndex((j) => j.id === nextJob.id)
  if (nextJob.hidden) {
    if (idx === -1) return jobs
    return jobs.filter((j) => j.id !== nextJob.id)
  }
  if (idx === -1) {
    return capVisibleJobs(sortJobsDesc([nextJob, ...jobs]))
  }
  const updated = [...jobs]
  updated[idx] = nextJob
  return capVisibleJobs(sortJobsDesc(updated))
}

/**
 * Pure reducer folding SSE `JobEvent` messages into the scoped `{ jobs, costSummary }` cache.
 * Handles snapshots, scope switches, out-of-order / duplicate events, item deltas, progress,
 * terminal transitions, and hiding without mutating previous state.
 */
export function reduceJobStreamEvent(
  state: JobStreamCacheState | undefined,
  event: JobEvent
): JobStreamCacheState {
  if (event.type === 'snapshot') {
    const visibleJobs = capVisibleJobs(sortJobsDesc(event.jobs.filter((job) => !job.hidden)))
    return {
      scope: event.scope,
      jobs: visibleJobs,
      costSummary: event.costSummary,
    }
  }

  const current = state ?? createEmptyJobStreamState(event.scope)

  // Drop delta events belonging to a different scope (e.g. during rapid game switches)
  if (!isSameJobScope(current.scope, event.scope)) {
    return current
  }

  switch (event.type) {
    case 'job.created':
    case 'job.updated': {
      const existing = current.jobs.find((j) => j.id === event.job.id)
      if (existing && isStaleJobUpdate(existing, event.job)) {
        return current
      }
      const nextJobs = upsertVisibleJob(current.jobs, event.job)
      // Prefer authoritative server `costSummary` when attached (especially for post-cancel /
      // overhead / hidden-job cost updates); otherwise skip delta when updating an already-hidden
      // job that is absent from `current.jobs` to prevent double-counting its prior spend.
      const nextCostSummary =
        event.type === 'job.updated' && event.costSummary
          ? event.costSummary
          : !existing && event.job.hidden
            ? current.costSummary
            : applyCostDelta(current.costSummary, existing, event.job)
      return {
        ...current,
        jobs: nextJobs,
        costSummary: nextCostSummary,
      }
    }

    case 'job.item.updated': {
      const idx = current.jobs.findIndex((j) => j.id === event.jobId)
      if (idx === -1) return current
      const existingJob = current.jobs[idx]
      if (isTerminalJobState(existingJob.state)) {
        return current
      }
      if (existingJob.updatedAt && event.timestamp && existingJob.updatedAt > event.timestamp) {
        return current
      }

      const itemIdx = existingJob.items.findIndex((i) => i.key === event.item.key)
      let nextItems: JobItem[]
      if (itemIdx === -1) {
        nextItems = [...existingJob.items, event.item]
      } else {
        if (isStaleItemUpdate(existingJob.items[itemIdx], event.item)) {
          return current
        }
        nextItems = [...existingJob.items]
        nextItems[itemIdx] = event.item
      }

      const nextJob: JobRecord = {
        ...existingJob,
        items: nextItems,
        costUsd: roundUsd(event.costUsd),
        updatedAt: event.timestamp || existingJob.updatedAt,
      }
      const nextJobs = [...current.jobs]
      nextJobs[idx] = nextJob
      return {
        ...current,
        jobs: nextJobs,
        costSummary: applyCostDelta(current.costSummary, existingJob, nextJob),
      }
    }

    case 'job.progress': {
      const idx = current.jobs.findIndex((j) => j.id === event.jobId)
      if (idx === -1) return current
      const existingJob = current.jobs[idx]
      if (isTerminalJobState(existingJob.state)) return current

      const targetIdx = event.itemKey
        ? existingJob.items.findIndex((i) => i.key === event.itemKey)
        : existingJob.items.length === 1
          ? 0
          : -1
      if (targetIdx === -1) return current

      const targetItem = existingJob.items[targetIdx]
      if (targetItem.progressMessage === event.message) return current

      const nextItems = [...existingJob.items]
      nextItems[targetIdx] = {
        ...targetItem,
        progressMessage: event.message,
      }
      const nextJobs = [...current.jobs]
      nextJobs[idx] = {
        ...existingJob,
        items: nextItems,
      }
      return {
        ...current,
        jobs: nextJobs,
      }
    }

    case 'job.finished': {
      const existing = current.jobs.find((j) => j.id === event.job.id)
      if (
        existing &&
        isTerminalJobState(existing.state) &&
        existing.updatedAt > event.job.updatedAt
      ) {
        return current
      }
      const nextJobs = upsertVisibleJob(current.jobs, event.job)
      const nextCostSummary =
        event.costSummary ?? applyCostDelta(current.costSummary, existing, event.job)
      return {
        ...current,
        jobs: nextJobs,
        costSummary: nextCostSummary,
      }
    }

    case 'job.hidden': {
      const idx = current.jobs.findIndex((j) => j.id === event.jobId)
      if (event.hidden) {
        if (idx === -1) return current
        return {
          ...current,
          jobs: current.jobs.filter((j) => j.id !== event.jobId),
        }
      }
      if (idx === -1) return current
      const existing = current.jobs[idx]
      if (!existing.hidden) return current
      const nextJobs = [...current.jobs]
      nextJobs[idx] = { ...existing, hidden: false }
      return {
        ...current,
        jobs: nextJobs,
      }
    }

    default:
      return current
  }
}
