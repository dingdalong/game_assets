/**
 * Shared background job types, SSE event contracts, and hierarchical path lock helpers.
 * Consumed by both backend (`server/jobs/`, `server/trpc/`, `server/routes/`) and frontend.
 */

import type { BillingCostBreakdown, BillingTokenBreakdown } from './pricing.js'

export type JobScope =
  | { kind: 'game'; gameId: string }
  | { kind: 'styles' }

export type JobState =
  | 'running'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export const TERMINAL_JOB_STATES: readonly JobState[] = [
  'succeeded',
  'partial',
  'failed',
  'cancelled',
  'interrupted',
] as const

export function isTerminalJobState(state: JobState): boolean {
  return state !== 'running'
}

export type JobItemState =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'skipped'
  | 'interrupted'

export function isRetryableJobItemState(state: JobItemState): boolean {
  return (
    state === 'failed' ||
    state === 'interrupted' ||
    state === 'cancelled' ||
    state === 'skipped'
  )
}

/**
 * Returns true when a background job executes strictly locally without calling Gemini API
 * (e.g. `bundle.upscale` with integer-nearest `pixel_2x` / `pixel_4x`), so retrying it
 * stays enabled even when no Gemini API Key is configured.
 */
export function isLocalOnlyJob(job: Pick<JobRecord, 'kind' | 'input'>): boolean {
  if (job.kind === 'bundle.upscale') {
    const input = job.input as { targetResolution?: unknown } | null | undefined
    return input?.targetResolution === 'pixel_2x' || input?.targetResolution === 'pixel_4x'
  }
  return false
}

export interface JobItem {
  key: string
  label: string
  state: JobItemState
  error?: string
  versionId?: string
  costUsd: number
  /** Stable per-item `callLabel -> interactionId` map used for $0 resume on retry/recovery */
  interactions: Record<string, string>
  /** Whether the active underlying call supports remote `interactions.cancel(id)` */
  cancellable: boolean
  progressMessage?: string
  startedAt?: string
  finishedAt?: string
}

export type JobWorkshopKind =
  | 'character'
  | 'motion'
  | 'style'
  | 'modular'
  | 'scene'
  | 'prop'
  | 'ui'
  | 'bundle'

export interface JobTarget {
  workshop: JobWorkshopKind
  assetId?: string
  step?: string
  action?: string
  direction?: string
  slot?: string
  href?: string
}

export interface JobRecord<TInput = unknown> {
  id: string
  kind: string
  scope: JobScope
  target?: JobTarget
  title: string
  input: TInput
  locks: string[]
  state: JobState
  items: JobItem[]
  costUsd: number
  /** Job-level API spend not tied to a single item (e.g. post-batch QA audit or auto-calibration) */
  overheadCostUsd?: number
  error?: string
  retryOf?: string
  retryable: boolean
  hidden?: boolean
  createdAt: string
  updatedAt: string
  finishedAt?: string
}

export type GeminiLane = 'image' | 'video' | 'text'

export interface GeminiLaneStats {
  calls: number
  active: number
  queued: number
  circuitOpenUntil: string | null
}

export interface JobCostSummary {
  scope: JobScope
  totalCostUsd: number
  runningCostUsd: number
  totalJobs: number
  runningJobs: number
  byKind: Record<string, { count: number; costUsd: number }>
  lanes: Record<GeminiLane, GeminiLaneStats>
}

export type BillingOverviewRange = '7d' | '30d' | 'all'

export type BillingEntryStatus = 'completed' | 'failed' | 'cancelled' | 'incomplete'

export interface BillingLedgerEntry {
  id: string
  ts: string
  interactionId?: string
  model: string
  lane: GeminiLane
  label: string
  scopeKey: string
  jobId?: string
  itemKey?: string
  status: BillingEntryStatus
  costSource: 'usage' | 'estimate'
  costUsd: number
  breakdown: BillingCostBreakdown
  tokens: BillingTokenBreakdown
}

export interface BillingModelBreakdown {
  model: string
  calls: number
  costUsd: number
  inputUsd: number
  outputMediaUsd: number
  outputTextUsd: number
  thoughtUsd: number
  thoughtRatio: number
  tokens: BillingTokenBreakdown
}

export interface BillingScopeBreakdown {
  scopeKey: string
  label: string
  calls: number
  costUsd: number
}

export interface BillingDayBreakdown {
  day: string
  calls: number
  costUsd: number
  thoughtUsd: number
}

export interface BillingOverview {
  range: BillingOverviewRange
  todayUsd: number
  last7DaysUsd: number
  last30DaysUsd: number
  allTimeUsd: number
  rangeTotalUsd: number
  rangeThoughtUsd: number
  rangeCalls: number
  estimatedCalls: number
  byModel: BillingModelBreakdown[]
  byScope: BillingScopeBreakdown[]
  byDay: BillingDayBreakdown[]
  recentCalls: BillingLedgerEntry[]
}

export type JobEvent =
  | {
      type: 'snapshot'
      scope: JobScope
      jobs: JobRecord[]
      costSummary: JobCostSummary
      timestamp: string
    }
  | {
      type: 'job.created'
      scope: JobScope
      job: JobRecord
      timestamp: string
    }
  | {
      type: 'job.updated'
      scope: JobScope
      job: JobRecord
      costSummary?: JobCostSummary
      timestamp: string
    }
  | {
      type: 'job.item.updated'
      scope: JobScope
      jobId: string
      item: JobItem
      costUsd: number
      timestamp: string
    }
  | {
      type: 'job.progress'
      scope: JobScope
      jobId: string
      itemKey?: string
      message: string
      timestamp: string
    }
  | {
      type: 'job.finished'
      scope: JobScope
      job: JobRecord
      costSummary?: JobCostSummary
      timestamp: string
    }
  | {
      type: 'job.hidden'
      scope: JobScope
      jobId: string
      hidden: boolean
      timestamp: string
    }

export function jobScopeKey(scope: JobScope): string {
  return scope.kind === 'game' ? `game:${scope.gameId}` : 'styles'
}

export function isSameJobScope(a: JobScope, b: JobScope): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'styles') return true
  return b.kind === 'game' && a.gameId === b.gameId
}

/**
 * Normalize a hierarchical resource lock path by collapsing redundant `/` separators
 * and trimming surrounding whitespace on each segment.
 */
export function normalizeLockPath(lock: string): string {
  if (typeof lock !== 'string') return ''
  return lock
    .trim()
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join('/')
}

/**
 * Check whether two hierarchical path locks conflict on `/` segment boundaries.
 * Examples:
 * - `character:1` vs `character:1/anchors` -> true (ancestor/descendant conflict)
 * - `character:1` vs `character:10` -> false (different segment)
 * - `character:1/anchors/E` vs `character:1/anchors/N` -> false (sibling branches)
 */
export function isLockConflict(lockA: string, lockB: string): boolean {
  const a = normalizeLockPath(lockA)
  const b = normalizeLockPath(lockB)
  if (!a || !b) return false
  if (a === b) return true
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

/**
 * Return the first conflicting `(requested, active)` lock pair, or `null` if disjoint.
 */
export function findLockConflict(
  requestedLocks: readonly string[],
  activeLocks: readonly string[]
): { requested: string; active: string } | null {
  if (requestedLocks.length === 0 || activeLocks.length === 0) return null
  for (const requested of requestedLocks) {
    for (const active of activeLocks) {
      if (isLockConflict(requested, active)) {
        return { requested, active }
      }
    }
  }
  return null
}

/**
 * Check whether any requested lock conflicts with any currently active lock.
 */
export function hasLockConflict(
  requestedLocks: readonly string[],
  activeLocks: readonly string[]
): boolean {
  return findLockConflict(requestedLocks, activeLocks) !== null
}

/**
 * Single source of truth for whether a running job blocks mutations on a StylePack
 * (`style:<id>` and any non-pitch sub-locks such as `/iterate` or `/benchmarks`).
 */
export function isStylePackEditBlockingJob(
  job: Pick<JobRecord, 'state' | 'kind' | 'locks'>,
  stylePackId: string
): boolean {
  return (
    job.state === 'running' &&
    job.kind !== 'style.pitch' &&
    hasLockConflict([`style:${stylePackId}`], job.locks)
  )
}
