import { AsyncLocalStorage } from 'node:async_hooks'
import type { JobScope } from '../../shared/jobs.js'

export interface RecordCostOptions {
  /** Allow attributing real billed API usage even if the job was just marked cancelled */
  allowAfterCancel?: boolean
}

export interface JobContext {
  jobId: string
  scope: JobScope
  itemKey?: string
  signal: AbortSignal
  inSlot?: boolean
  recordInteraction: (callLabel: string, interactionId: string) => void | Promise<void>
  getRecordedInteraction: (callLabel: string) => string | undefined
  recordCost: (usd: number, options?: RecordCostOptions) => void
  reportProgress: (message: string) => void
  markItemCancellable: (cancellable: boolean) => void
}

export interface JobContextInit {
  jobId: string
  scope: JobScope
  itemKey?: string
  signal: AbortSignal
  inSlot?: boolean
  recordInteraction?: (callLabel: string, interactionId: string) => void | Promise<void>
  getRecordedInteraction?: (callLabel: string) => string | undefined
  recordCost?: (usd: number, options?: RecordCostOptions) => void
  reportProgress?: (message: string) => void
  markItemCancellable?: (cancellable: boolean) => void
}

const noop = () => {}
const noopUndefined = () => undefined

const jobContextStorage = new AsyncLocalStorage<JobContext>()
// Separate lightweight flag ensures nested-slot deadlock prevention works even
// when geminiScheduler is invoked outside a JobContext (e.g. legacy routes/tests).
const schedulerSlotStorage = new AsyncLocalStorage<boolean>()

function normalizeJobContext(init: JobContextInit): JobContext {
  return {
    jobId: init.jobId,
    scope: init.scope,
    itemKey: init.itemKey,
    signal: init.signal,
    inSlot: init.inSlot,
    recordInteraction: init.recordInteraction ?? noop,
    getRecordedInteraction: init.getRecordedInteraction ?? noopUndefined,
    recordCost: init.recordCost ?? noop,
    reportProgress: init.reportProgress ?? noop,
    markItemCancellable: init.markItemCancellable ?? noop,
  }
}

export function getJobContext(): JobContext | undefined {
  return jobContextStorage.getStore()
}

export function runWithJobContext<T>(ctx: JobContextInit, fn: () => T): T {
  const normalized = normalizeJobContext(ctx)
  if (typeof normalized.inSlot === 'boolean') {
    return schedulerSlotStorage.run(normalized.inSlot, () =>
      jobContextStorage.run(normalized, fn)
    )
  }
  return jobContextStorage.run(normalized, fn)
}

export function runWithJobContextPatch<T>(patch: Partial<JobContext>, fn: () => T): T {
  const current = jobContextStorage.getStore()
  if (!current) {
    throw new Error('runWithJobContextPatch called outside an active JobContext')
  }
  const next: JobContext = { ...current, ...patch }
  if (typeof patch.inSlot === 'boolean') {
    return schedulerSlotStorage.run(patch.inSlot, () => jobContextStorage.run(next, fn))
  }
  return jobContextStorage.run(next, fn)
}

export function isInSchedulerSlot(): boolean {
  return Boolean(jobContextStorage.getStore()?.inSlot || schedulerSlotStorage.getStore())
}

export function withSchedulerSlot<T>(fn: () => T): T {
  const current = jobContextStorage.getStore()
  if (current) {
    if (current.inSlot && schedulerSlotStorage.getStore()) {
      return fn()
    }
    return schedulerSlotStorage.run(true, () =>
      jobContextStorage.run({ ...current, inSlot: true }, fn)
    )
  }
  if (schedulerSlotStorage.getStore()) {
    return fn()
  }
  return schedulerSlotStorage.run(true, fn)
}

/**
 * Bind a callback to the current AsyncLocalStorage snapshot (capturing both
 * JobContext and scheduler slot state) so queued tasks never leak or swap contexts.
 */
export function bindJobContext<T extends (...args: never[]) => unknown>(fn: T): T {
  return AsyncLocalStorage.bind(fn)
}

export function createAbortError(signal?: AbortSignal | null): Error {
  const reason = signal?.reason
  if (reason instanceof Error) {
    if (reason.name === 'AbortError') return reason
    const err = new Error(reason.message || 'The operation was aborted')
    err.name = 'AbortError'
    ;(err as { cause?: unknown }).cause = reason
    return err
  }
  const msg = typeof reason === 'string' && reason.trim() ? reason : 'The operation was aborted'
  const err = new Error(msg)
  err.name = 'AbortError'
  return err
}

const ABORT_ERROR_NAMES = new Set([
  'AbortError',
  'APIUserAbortError',
  'RequestAbortedError',
])

export function isAbortError(err: unknown): boolean {
  let cur: unknown = err
  for (let depth = 0; depth <= 4 && cur && typeof cur === 'object'; depth++) {
    const record = cur as { name?: unknown; code?: unknown; cause?: unknown }
    if (typeof record.name === 'string' && ABORT_ERROR_NAMES.has(record.name)) {
      return true
    }
    if (record.code === 'ABORT_ERR') {
      return true
    }
    cur = record.cause
  }
  return false
}

/**
 * Merge zero or more optional AbortSignals into a single AbortSignal.
 * Deduplicates identical signals and avoids allocating AbortSignal.any when <= 1 signal is present.
 */
export function mergeAbortSignals(
  ...signals: Array<AbortSignal | null | undefined>
): AbortSignal | undefined {
  const unique: AbortSignal[] = []
  for (const sig of signals) {
    if (sig && !unique.includes(sig)) {
      unique.push(sig)
    }
  }
  if (unique.length === 0) return undefined
  if (unique.length === 1) return unique[0]
  return AbortSignal.any(unique)
}
