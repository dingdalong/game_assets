import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { z } from 'zod'
import {
  findLockConflict,
  isRetryableJobItemState,
  isSameJobScope,
  isTerminalJobState,
  jobScopeKey,
  normalizeLockPath,
  type JobCostSummary,
  type JobEvent,
  type JobItem,
  type JobItemState,
  type JobRecord,
  type JobScope,
  type JobTarget,
} from '../../shared/jobs.js'
import { formatGeminiError } from '../services/geminiClient.js'
import {
  assertInsideDir,
  atomicWriteJson,
  resolveInsideDir,
  sanitizeId,
} from '../storage/fsUtils.js'
import {
  geminiScheduler,
  isGeminiCircuitOpenError,
  type GeminiScheduler,
} from './geminiScheduler.js'
import {
  createAbortError,
  isAbortError,
  runWithJobContext,
  type JobContextInit,
} from './jobContext.js'

const DEFAULT_GAMES_DIR = path.join(process.cwd(), 'games')
const DEFAULT_STYLES_DIR = path.join(process.cwd(), 'styles')
const JOBS_DIR_NAME = '_jobs'
const DEFAULT_PROGRESS_THROTTLE_MS = 1000

export class JobLockConflictError extends Error {
  readonly code = 'JOB_LOCK_CONFLICT'
  readonly conflictingJobId: string
  readonly requestedLock: string
  readonly activeLock: string

  constructor(params: {
    conflictingJobId: string
    conflictingJobTitle: string
    requestedLock: string
    activeLock: string
  }) {
    super(
      `该资产正在生成中（冲突任务：${params.conflictingJobTitle}，锁路径：${params.activeLock}），请等待完成或先取消后再试。`
    )
    this.name = 'JobLockConflictError'
    this.conflictingJobId = params.conflictingJobId
    this.requestedLock = params.requestedLock
    this.activeLock = params.activeLock
  }
}

export interface JobItemSeed {
  key: string
  label: string
  interactions?: Record<string, string>
  cancellable?: boolean
}

export interface PreparedJobPlan<TPreparedInput = unknown> {
  title: string
  target?: JobTarget
  input?: TPreparedInput
  locks?: string[]
  items: JobItemSeed[]
}

export interface JobItemRunContext<TInput = unknown> {
  job: Readonly<JobRecord<TInput>>
  item: Readonly<JobItem>
  signal: AbortSignal
  setProgress: (message: string) => void
  setVersionId: (versionId: string) => void
  addCost: (usd: number) => void
  recordInteraction: (callLabel: string, interactionId: string) => void
  getRecordedInteraction: (callLabel: string) => string | undefined
  setCancellable: (cancellable: boolean) => void
}

export interface JobRunHelpers<TInput = unknown> {
  readonly job: Readonly<JobRecord<TInput>>
  readonly scope: JobScope
  readonly signal: AbortSignal
  runItem: <R = void>(
    itemKey: string,
    fn: (itemCtx: JobItemRunContext<TInput>) => Promise<R> | R
  ) => Promise<R | undefined>
  getItem: (itemKey: string) => Readonly<JobItem> | undefined
  updateItem: (
    itemKey: string,
    patch: Partial<
      Pick<JobItem, 'state' | 'error' | 'versionId' | 'costUsd' | 'cancellable' | 'progressMessage'>
    >
  ) => void
  reportProgress: (message: string, itemKey?: string) => void
  recordCost: (usd: number, itemKey?: string) => void
  isCancelled: () => boolean
}

export interface JobKindDefinition<TInput = unknown, TPrepared = TInput> {
  kind: string
  step?: string
  input: z.ZodType<TInput>
  locks: (input: TPrepared, scope: JobScope) => string[]
  title?: (input: TPrepared, scope: JobScope) => string
  target?: (input: TPrepared, scope: JobScope) => JobTarget | undefined
  prepare?: (
    input: TInput,
    scope: JobScope
  ) => Promise<PreparedJobPlan<TPrepared>> | PreparedJobPlan<TPrepared>
  run: (input: TPrepared, helpers: JobRunHelpers<TPrepared>) => Promise<void>
  narrowToItems?: (
    input: TPrepared,
    itemKeys: string[],
    previousJob: JobRecord<TPrepared>
  ) => TPrepared
}

/**
 * Define a strongly typed background job kind.
 * Pass the returned definition to `jobEngine.register(...)` or directly to `jobEngine.start(...)`.
 */
export function defineJobKind<TInput, TPrepared = TInput>(
  definition: JobKindDefinition<TInput, TPrepared>
): JobKindDefinition<TInput, TPrepared> {
  if (!definition.kind || !definition.kind.trim()) {
    throw new Error('defineJobKind requires a non-empty kind identifier')
  }
  return definition
}

export interface JobEngineOptions {
  gamesRootDir?: string
  stylesRootDir?: string
  scheduler?: GeminiScheduler
  progressThrottleMs?: number
  now?: () => number
  onPersist?: (job: JobRecord, reason: 'create' | 'item' | 'finish' | 'recover' | 'hide') => void
}

export interface ListJobsOptions {
  includeHidden?: boolean
  limit?: number
}

export interface RecoverJobsResult {
  scannedScopes: number
  recoveredCount: number
  recoveredJobIds: string[]
}

export interface ExternalJobInit {
  scope: JobScope
  kind: string
  title: string
  target?: JobTarget
  input?: unknown
  locks?: string[]
  itemKey?: string
  itemLabel?: string
  retryable?: boolean
}

export interface ExternalJobHandle {
  readonly job: Readonly<JobRecord>
  readonly controller: AbortController
  readonly contextInit: JobContextInit
  complete: (options?: { costUsd?: number; versionId?: string }) => JobRecord
  fail: (errorMessage: string, options?: { costUsd?: number; skipped?: boolean }) => JobRecord
  cancel: () => JobRecord
  isCancelled: () => boolean
}

export type JobEventListener = (event: JobEvent) => void

interface ActiveJobRuntime {
  job: JobRecord
  controller: AbortController
  cancelled: boolean
  purged: boolean
  locksReleased: boolean
  finishedEmitted: boolean
  promise: Promise<JobRecord>
  resolvePromise: (job: JobRecord) => void
}

function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Number(value.toFixed(4))
}

function normalizeScope(scope: JobScope): JobScope {
  if (scope.kind === 'styles') return { kind: 'styles' }
  return { kind: 'game', gameId: sanitizeId(scope.gameId, 'game', 48) }
}

function normalizeLocks(rawLocks: readonly string[] | undefined): string[] {
  if (!rawLocks || rawLocks.length === 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of rawLocks) {
    const normalized = normalizeLockPath(raw)
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }
  return out
}

function cloneItem(item: JobItem): JobItem {
  return {
    ...item,
    interactions: { ...item.interactions },
  }
}

function cloneJobRecord<TInput = unknown>(job: JobRecord<TInput>): JobRecord<TInput> {
  return {
    ...job,
    scope: job.scope.kind === 'game' ? { kind: 'game', gameId: job.scope.gameId } : { kind: 'styles' },
    target: job.target ? { ...job.target } : undefined,
    locks: [...job.locks],
    items: job.items.map(cloneItem),
  }
}

function generateJobId(kind: string): string {
  const prefix = sanitizeId(kind.replace(/\./g, '_'), 'job', 24)
  const ts = Date.now().toString(36)
  const rand = crypto.randomBytes(4).toString('hex')
  return `${prefix}_${ts}_${rand}`
}

export class JobEngine {
  private readonly gamesRootDir: string
  private readonly stylesRootDir: string
  private readonly scheduler: GeminiScheduler
  private readonly progressThrottleMs: number
  private readonly now: () => number
  private readonly onPersist?: JobEngineOptions['onPersist']

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly registry = new Map<string, JobKindDefinition<any, any>>()
  private readonly scopeCaches = new Map<string, Map<string, JobRecord>>()
  private readonly activeJobs = new Map<string, ActiveJobRuntime>()
  private readonly listeners = new Set<JobEventListener>()
  private readonly progressLastEmitMs = new Map<string, number>()

  constructor(options: JobEngineOptions = {}) {
    this.gamesRootDir = path.resolve(options.gamesRootDir ?? DEFAULT_GAMES_DIR)
    this.stylesRootDir = path.resolve(options.stylesRootDir ?? DEFAULT_STYLES_DIR)
    this.scheduler = options.scheduler ?? geminiScheduler
    this.progressThrottleMs = Math.max(0, options.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS)
    this.now = options.now ?? (() => Date.now())
    this.onPersist = options.onPersist
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString()
  }

  private getJobsDir(scope: JobScope): string {
    const safeScope = normalizeScope(scope)
    if (safeScope.kind === 'styles') {
      return assertInsideDir(this.stylesRootDir, path.join(this.stylesRootDir, JOBS_DIR_NAME), {
        errorMessage: '非法风格任务目录路径。',
      })
    }
    const gameDir = assertInsideDir(this.gamesRootDir, path.join(this.gamesRootDir, safeScope.gameId), {
      errorMessage: '非法游戏任务目录路径。',
    })
    return assertInsideDir(gameDir, path.join(gameDir, JOBS_DIR_NAME), {
      errorMessage: '非法游戏任务目录路径。',
    })
  }

  private getJobFilePath(scope: JobScope, jobId: string): string {
    const safeJobId = sanitizeId(jobId, 'job', 96)
    const jobsDir = this.getJobsDir(scope)
    return resolveInsideDir(jobsDir, `${safeJobId}.json`, {
      errorMessage: '任务文件路径越界，已拒绝操作。',
    })
  }

  private ensureScopeCache(scope: JobScope): Map<string, JobRecord> {
    const safeScope = normalizeScope(scope)
    const key = jobScopeKey(safeScope)
    const existing = this.scopeCaches.get(key)
    if (existing) return existing

    const cache = new Map<string, JobRecord>()
    const dir = this.getJobsDir(safeScope)
    if (fs.existsSync(dir)) {
      let entries: fs.Dirent[] = []
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch (err) {
        console.error(`[JobEngine] Failed to read jobs directory ${dir}:`, err)
      }
      for (const ent of entries) {
        if (!ent.isFile() || !ent.name.endsWith('.json')) continue
        const fullPath = path.join(dir, ent.name)
        try {
          const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Partial<JobRecord>
          if (!parsed || typeof parsed !== 'object' || !parsed.id || !parsed.kind) continue
          const hydrated: JobRecord = {
            id: String(parsed.id),
            kind: String(parsed.kind),
            scope: safeScope,
            target: parsed.target,
            title: String(parsed.title || parsed.kind),
            input: parsed.input,
            locks: Array.isArray(parsed.locks) ? parsed.locks.map(String) : [],
            state: (parsed.state as JobRecord['state']) || 'interrupted',
            items: Array.isArray(parsed.items)
              ? parsed.items.map((item) => ({
                  key: String(item.key || 'main'),
                  label: String(item.label || item.key || '主任务'),
                  state: (item.state as JobItemState) || 'interrupted',
                  error: item.error,
                  versionId: item.versionId,
                  costUsd: typeof item.costUsd === 'number' ? roundUsd(item.costUsd) : 0,
                  interactions:
                    item.interactions && typeof item.interactions === 'object'
                      ? { ...item.interactions }
                      : {},
                  cancellable: Boolean(item.cancellable),
                  progressMessage: item.progressMessage,
                  startedAt: item.startedAt,
                  finishedAt: item.finishedAt,
                }))
              : [],
            costUsd: typeof parsed.costUsd === 'number' ? roundUsd(parsed.costUsd) : 0,
            error: parsed.error,
            retryOf: parsed.retryOf,
            retryable: parsed.retryable !== false,
            hidden: Boolean(parsed.hidden),
            createdAt: String(parsed.createdAt || this.nowIso()),
            updatedAt: String(parsed.updatedAt || this.nowIso()),
            finishedAt: parsed.finishedAt,
          }
          cache.set(hydrated.id, hydrated)
        } catch (err) {
          console.error(`[JobEngine] Failed to parse job file ${fullPath}:`, err)
        }
      }
    }

    this.scopeCaches.set(key, cache)
    return cache
  }

  private persistJob(
    job: JobRecord,
    reason: 'create' | 'item' | 'finish' | 'recover' | 'hide'
  ): void {
    const filePath = this.getJobFilePath(job.scope, job.id)
    // Strip transient in-memory progress messages when writing to disk
    const persistable: JobRecord = {
      ...cloneJobRecord(job),
      items: job.items.map((item) => {
        const { progressMessage: _transient, ...rest } = cloneItem(item)
        return rest
      }),
    }
    atomicWriteJson(filePath, persistable)
    this.onPersist?.(cloneJobRecord(persistable), reason)
  }

  private emit(event: JobEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (err) {
        console.error('[JobEngine] Event listener error:', err)
      }
    }
  }

  private assertNoLockConflict(scope: JobScope, locks: readonly string[]): void {
    if (locks.length === 0) return
    const safeScope = normalizeScope(scope)
    for (const active of this.activeJobs.values()) {
      if (active.locksReleased || active.cancelled || active.purged) continue
      if (!isSameJobScope(active.job.scope, safeScope)) continue
      const conflict = findLockConflict(locks, active.job.locks)
      if (conflict) {
        throw new JobLockConflictError({
          conflictingJobId: active.job.id,
          conflictingJobTitle: active.job.title,
          requestedLock: conflict.requested,
          activeLock: conflict.active,
        })
      }
    }
  }

  private recomputeTotalCost(job: JobRecord): void {
    let sum = 0
    for (const item of job.items) {
      sum += item.costUsd
    }
    job.costUsd = roundUsd(sum)
  }

  private buildItemContextCallbacks(
    active: ActiveJobRuntime,
    itemKey: string | undefined
  ): Omit<JobContextInit, 'jobId' | 'scope' | 'itemKey' | 'signal' | 'inSlot'> {
    const resolveTargetItem = (): JobItem | undefined => {
      if (itemKey) {
        return active.job.items.find((i) => i.key === itemKey)
      }
      return active.job.items.length === 1 ? active.job.items[0] : undefined
    }

    return {
      recordInteraction: (callLabel: string, interactionId: string) => {
        if (!callLabel || !interactionId || active.cancelled || active.purged) return
        const target = resolveTargetItem()
        if (!target) return
        if (target.interactions[callLabel] === interactionId) return
        target.interactions[callLabel] = interactionId
        active.job.updatedAt = this.nowIso()
        this.persistJob(active.job, 'item')
        this.emit({
          type: 'job.item.updated',
          scope: active.job.scope,
          jobId: active.job.id,
          item: cloneItem(target),
          costUsd: active.job.costUsd,
          timestamp: active.job.updatedAt,
        })
      },
      getRecordedInteraction: (callLabel: string) => {
        const target = resolveTargetItem()
        if (!target) return undefined
        return target.interactions[callLabel]
      },
      recordCost: (usd: number) => {
        if (!Number.isFinite(usd) || usd <= 0 || active.cancelled || active.purged) return
        const target = resolveTargetItem()
        if (target) {
          target.costUsd = roundUsd(target.costUsd + usd)
          this.recomputeTotalCost(active.job)
        } else {
          active.job.costUsd = roundUsd(active.job.costUsd + usd)
        }
        active.job.updatedAt = this.nowIso()
      },
      reportProgress: (message: string) => {
        this.emitThrottledProgress(active, message, itemKey ?? resolveTargetItem()?.key)
      },
      markItemCancellable: (cancellable: boolean) => {
        if (active.cancelled || active.purged) return
        const target = resolveTargetItem()
        if (!target || target.cancellable === cancellable) return
        target.cancellable = cancellable
        active.job.updatedAt = this.nowIso()
        this.emit({
          type: 'job.item.updated',
          scope: active.job.scope,
          jobId: active.job.id,
          item: cloneItem(target),
          costUsd: active.job.costUsd,
          timestamp: active.job.updatedAt,
        })
      },
    }
  }

  private emitThrottledProgress(
    active: ActiveJobRuntime,
    message: string,
    itemKey?: string
  ): void {
    if (active.cancelled || active.purged || !message) return
    const target = itemKey
      ? active.job.items.find((i) => i.key === itemKey)
      : active.job.items.length === 1
        ? active.job.items[0]
        : undefined
    if (target) {
      target.progressMessage = message
    }
    const throttleKey = `${active.job.id}:${itemKey ?? ''}`
    const currentMs = this.now()
    const lastMs = this.progressLastEmitMs.get(throttleKey)
    if (lastMs !== undefined && currentMs - lastMs < this.progressThrottleMs) {
      return
    }
    this.progressLastEmitMs.set(throttleKey, currentMs)
    this.emit({
      type: 'job.progress',
      scope: active.job.scope,
      jobId: active.job.id,
      itemKey: target?.key ?? itemKey,
      message,
      timestamp: this.nowIso(),
    })
  }

  private clearProgressThrottle(jobId: string): void {
    const prefix = `${jobId}:`
    for (const key of this.progressLastEmitMs.keys()) {
      if (key.startsWith(prefix)) {
        this.progressLastEmitMs.delete(key)
      }
    }
  }

  register<TInput, TPrepared = TInput>(def: JobKindDefinition<TInput, TPrepared>): this {
    this.registry.set(def.kind, def)
    return this
  }

  getRegisteredKind(kind: string): JobKindDefinition | undefined {
    return this.registry.get(kind)
  }

  subscribe(listener: JobEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  subscribeScope(scope: JobScope, listener: JobEventListener): () => void {
    const safeScope = normalizeScope(scope)
    return this.subscribe((event) => {
      if (isSameJobScope(event.scope, safeScope)) {
        listener(event)
      }
    })
  }

  list(scope: JobScope, options: ListJobsOptions = {}): JobRecord[] {
    const cache = this.ensureScopeCache(scope)
    const includeHidden = Boolean(options.includeHidden)
    const items: JobRecord[] = []
    for (const job of cache.values()) {
      if (!includeHidden && job.hidden) continue
      items.push(cloneJobRecord(job))
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    if (typeof options.limit === 'number' && options.limit > 0) {
      return items.slice(0, options.limit)
    }
    return items
  }

  get(scope: JobScope, jobId: string): JobRecord | null {
    const cache = this.ensureScopeCache(scope)
    const found = cache.get(jobId)
    return found ? cloneJobRecord(found) : null
  }

  costSummary(scope: JobScope): JobCostSummary {
    const safeScope = normalizeScope(scope)
    const cache = this.ensureScopeCache(safeScope)
    let totalCostUsd = 0
    let runningCostUsd = 0
    let totalJobs = 0
    let runningJobs = 0
    const byKind: Record<string, { count: number; costUsd: number }> = {}

    for (const job of cache.values()) {
      totalJobs++
      totalCostUsd += job.costUsd
      if (job.state === 'running') {
        runningJobs++
        runningCostUsd += job.costUsd
      }
      const bucket = byKind[job.kind] ?? { count: 0, costUsd: 0 }
      bucket.count++
      bucket.costUsd = roundUsd(bucket.costUsd + job.costUsd)
      byKind[job.kind] = bucket
    }

    return {
      scope: safeScope,
      totalCostUsd: roundUsd(totalCostUsd),
      runningCostUsd: roundUsd(runningCostUsd),
      totalJobs,
      runningJobs,
      byKind,
      lanes: this.scheduler.getLaneStats(),
    }
  }

  async start<TInput, TPrepared = TInput>(
    kindOrDef: string | JobKindDefinition<TInput, TPrepared>,
    scope: JobScope,
    rawInput: TInput
  ): Promise<JobRecord<TPrepared>> {
    const safeScope = normalizeScope(scope)
    const def =
      typeof kindOrDef === 'string'
        ? (this.registry.get(kindOrDef) as JobKindDefinition<TInput, TPrepared> | undefined)
        : kindOrDef
    if (!def) {
      throw new Error(`未注册的任务类型：${String(kindOrDef)}`)
    }
    if (typeof kindOrDef !== 'string' && !this.registry.has(def.kind)) {
      this.registry.set(def.kind, def)
    }

    const parsedInput = def.input.parse(rawInput)
    let preparedInput = parsedInput as unknown as TPrepared
    let title = def.title ? def.title(preparedInput, safeScope) : def.kind
    let target = def.target ? def.target(preparedInput, safeScope) : undefined
    let seeds: JobItemSeed[] = [{ key: 'main', label: title }]
    let locksFromPrepare: string[] | undefined

    if (def.prepare) {
      const plan = await def.prepare(parsedInput, safeScope)
      if (plan.input !== undefined) preparedInput = plan.input
      title = plan.title || title
      target = plan.target ?? target
      locksFromPrepare = plan.locks
      if (Array.isArray(plan.items) && plan.items.length > 0) {
        seeds = plan.items
      }
    }

    const locks = normalizeLocks(locksFromPrepare ?? def.locks(preparedInput, safeScope))
    this.assertNoLockConflict(safeScope, locks)

    return this.launchJob(def, {
      scope: safeScope,
      title,
      target,
      input: preparedInput,
      locks,
      seeds,
    })
  }

  async retry(scope: JobScope, jobId: string): Promise<JobRecord> {
    const safeScope = normalizeScope(scope)
    const cache = this.ensureScopeCache(safeScope)
    const previous = cache.get(jobId)
    if (!previous) {
      throw new Error(`任务 "${jobId}" 不存在。`)
    }
    if (!previous.retryable) {
      throw new Error('该任务由旧版接口发起，不支持重试。')
    }
    if (!isTerminalJobState(previous.state)) {
      throw new Error('任务仍在运行中，无法重试。')
    }

    const retryItems = previous.items.filter((item) => isRetryableJobItemState(item.state))
    if (retryItems.length === 0) {
      throw new Error('该任务没有需要重试的失败或中断子项。')
    }

    const def = this.registry.get(previous.kind)
    if (!def) {
      throw new Error(`未注册任务类型 "${previous.kind}"，无法执行重试。`)
    }

    const retryKeys = retryItems.map((i) => i.key)
    const narrowedInput = def.narrowToItems
      ? def.narrowToItems(previous.input, retryKeys, cloneJobRecord(previous))
      : previous.input

    const computedLocks = normalizeLocks(def.locks(narrowedInput, safeScope))
    const locks = computedLocks.length > 0 ? computedLocks : [...previous.locks]
    this.assertNoLockConflict(safeScope, locks)

    const seeds: JobItemSeed[] = retryItems.map((item) => ({
      key: item.key,
      label: item.label,
      // Preserve recorded interactionIds so runBackgroundInteraction can resume at $0
      interactions: { ...item.interactions },
      cancellable: false,
    }))

    const title = previous.title.startsWith('重试：') ? previous.title : `重试：${previous.title}`
    return this.launchJob(def, {
      scope: safeScope,
      title,
      target: previous.target ? { ...previous.target } : undefined,
      input: narrowedInput,
      locks,
      seeds,
      retryOf: previous.id,
    })
  }

  private launchJob<TInput, TPrepared>(
    def: JobKindDefinition<TInput, TPrepared>,
    params: {
      scope: JobScope
      title: string
      target?: JobTarget
      input: TPrepared
      locks: string[]
      seeds: JobItemSeed[]
      retryOf?: string
    }
  ): JobRecord<TPrepared> {
    const now = this.nowIso()
    const job: JobRecord<TPrepared> = {
      id: generateJobId(def.kind),
      kind: def.kind,
      scope: params.scope,
      target: params.target,
      title: params.title,
      input: params.input,
      locks: params.locks,
      state: 'running',
      items: params.seeds.map((seed) => ({
        key: seed.key,
        label: seed.label,
        state: 'queued',
        costUsd: 0,
        interactions: seed.interactions ? { ...seed.interactions } : {},
        cancellable: Boolean(seed.cancellable),
      })),
      costUsd: 0,
      ...(params.retryOf ? { retryOf: params.retryOf } : {}),
      retryable: true,
      createdAt: now,
      updatedAt: now,
    }

    const cache = this.ensureScopeCache(params.scope)
    cache.set(job.id, job)
    this.persistJob(job, 'create')

    const controller = new AbortController()
    let resolvePromise!: (j: JobRecord) => void
    const promise = new Promise<JobRecord>((resolve) => {
      resolvePromise = resolve
    })

    const active: ActiveJobRuntime = {
      job,
      controller,
      cancelled: false,
      purged: false,
      locksReleased: false,
      finishedEmitted: false,
      promise,
      resolvePromise,
    }
    this.activeJobs.set(job.id, active)

    this.emit({
      type: 'job.created',
      scope: params.scope,
      job: cloneJobRecord(job),
      timestamp: now,
    })

    const helpers = this.createRunHelpers<TPrepared>(active)
    const rootCallbacks = this.buildItemContextCallbacks(active, undefined)

    void runWithJobContext(
      {
        jobId: job.id,
        scope: params.scope,
        itemKey: job.items.length === 1 ? job.items[0].key : undefined,
        signal: controller.signal,
        ...rootCallbacks,
      },
      async () => {
        let runError: unknown = null
        let threw = false
        try {
          await def.run(params.input, helpers)
        } catch (err) {
          threw = true
          runError = err
        } finally {
          this.finalizeJob(active, threw ? { error: runError } : undefined)
        }
      }
    )

    return cloneJobRecord(job)
  }

  private createRunHelpers<TPrepared>(active: ActiveJobRuntime): JobRunHelpers<TPrepared> {
    const job = active.job as JobRecord<TPrepared>
    const engine = this

    const runItem = async <R = void>(
      itemKey: string,
      fn: (itemCtx: JobItemRunContext<TPrepared>) => Promise<R> | R
    ): Promise<R | undefined> => {
      const item = job.items.find((i) => i.key === itemKey)
      // Skip items not scheduled in this run (e.g. already-succeeded items omitted during retry)
      if (!item) return undefined

      if (active.cancelled || active.purged || active.controller.signal.aborted) {
        if (item.state === 'queued' || item.state === 'running') {
          item.state = 'cancelled'
          item.cancellable = false
          item.progressMessage = undefined
          item.finishedAt = engine.nowIso()
        }
        return undefined
      }

      const startedAt = engine.nowIso()
      item.state = 'running'
      item.startedAt = startedAt
      item.error = undefined
      job.updatedAt = startedAt
      engine.persistJob(job, 'item')
      engine.emit({
        type: 'job.item.updated',
        scope: job.scope,
        jobId: job.id,
        item: cloneItem(item),
        costUsd: job.costUsd,
        timestamp: startedAt,
      })

      const callbacks = engine.buildItemContextCallbacks(active, item.key)
      const itemCtx: JobItemRunContext<TPrepared> = {
        get job() {
          return cloneJobRecord(job)
        },
        get item() {
          return cloneItem(item)
        },
        signal: active.controller.signal,
        setProgress: (message: string) => callbacks.reportProgress!(message),
        setVersionId: (versionId: string) => {
          if (active.cancelled || active.purged || active.controller.signal.aborted) return
          item.versionId = versionId
          job.updatedAt = engine.nowIso()
          engine.persistJob(job, 'item')
          engine.emit({
            type: 'job.item.updated',
            scope: job.scope,
            jobId: job.id,
            item: cloneItem(item),
            costUsd: job.costUsd,
            timestamp: job.updatedAt,
          })
        },
        addCost: (usd: number) => callbacks.recordCost!(usd),
        recordInteraction: (callLabel: string, interactionId: string) => {
          void callbacks.recordInteraction!(callLabel, interactionId)
        },
        getRecordedInteraction: (callLabel: string) => callbacks.getRecordedInteraction!(callLabel),
        setCancellable: (cancellable: boolean) => callbacks.markItemCancellable!(cancellable),
      }

      try {
        const result = await runWithJobContext(
          {
            jobId: job.id,
            scope: job.scope,
            itemKey: item.key,
            signal: active.controller.signal,
            ...callbacks,
          },
          () => Promise.resolve(fn(itemCtx))
        )

        if (active.cancelled || active.purged || active.controller.signal.aborted) {
          return undefined
        }

        const finishedAt = engine.nowIso()
        item.state = 'succeeded'
        item.cancellable = false
        item.progressMessage = undefined
        item.finishedAt = finishedAt
        engine.recomputeTotalCost(job)
        job.updatedAt = finishedAt
        engine.persistJob(job, 'item')
        engine.emit({
          type: 'job.item.updated',
          scope: job.scope,
          jobId: job.id,
          item: cloneItem(item),
          costUsd: job.costUsd,
          timestamp: finishedAt,
        })
        return result
      } catch (err) {
        if (active.cancelled || active.purged || active.controller.signal.aborted || isAbortError(err)) {
          if (!active.cancelled && !active.purged) {
            const finishedAt = engine.nowIso()
            item.state = 'cancelled'
            item.cancellable = false
            item.progressMessage = undefined
            item.finishedAt = finishedAt
            job.updatedAt = finishedAt
            engine.persistJob(job, 'item')
            engine.emit({
              type: 'job.item.updated',
              scope: job.scope,
              jobId: job.id,
              item: cloneItem(item),
              costUsd: job.costUsd,
              timestamp: finishedAt,
            })
          }
          return undefined
        }

        const finishedAt = engine.nowIso()
        item.state = isGeminiCircuitOpenError(err) ? 'skipped' : 'failed'
        item.error = formatGeminiError(err)
        item.cancellable = false
        item.progressMessage = undefined
        item.finishedAt = finishedAt
        engine.recomputeTotalCost(job)
        job.updatedAt = finishedAt
        engine.persistJob(job, 'item')
        engine.emit({
          type: 'job.item.updated',
          scope: job.scope,
          jobId: job.id,
          item: cloneItem(item),
          costUsd: job.costUsd,
          timestamp: finishedAt,
        })
        return undefined
      }
    }

    return {
      get job() {
        return cloneJobRecord(job)
      },
      scope: job.scope,
      signal: active.controller.signal,
      runItem,
      getItem: (key: string) => {
        const found = job.items.find((i) => i.key === key)
        return found ? cloneItem(found) : undefined
      },
      updateItem: (key, patch) => {
        if (active.cancelled || active.purged || active.controller.signal.aborted) return
        const found = job.items.find((i) => i.key === key)
        if (!found) return
        let shouldPersist = false
        if (patch.state !== undefined && patch.state !== found.state) {
          found.state = patch.state
          shouldPersist = true
        }
        if (patch.error !== undefined) {
          found.error = patch.error
          shouldPersist = true
        }
        if (patch.versionId !== undefined && patch.versionId !== found.versionId) {
          found.versionId = patch.versionId
          shouldPersist = true
        }
        if (patch.costUsd !== undefined && Number.isFinite(patch.costUsd)) {
          found.costUsd = roundUsd(patch.costUsd)
          engine.recomputeTotalCost(job)
          shouldPersist = true
        }
        if (patch.cancellable !== undefined) {
          found.cancellable = patch.cancellable
        }
        if (patch.progressMessage !== undefined) {
          found.progressMessage = patch.progressMessage
        }
        job.updatedAt = engine.nowIso()
        if (shouldPersist) {
          engine.persistJob(job, 'item')
        }
        engine.emit({
          type: 'job.item.updated',
          scope: job.scope,
          jobId: job.id,
          item: cloneItem(found),
          costUsd: job.costUsd,
          timestamp: job.updatedAt,
        })
      },
      reportProgress: (message: string, itemKey?: string) => {
        engine.emitThrottledProgress(active, message, itemKey)
      },
      recordCost: (usd: number, itemKey?: string) => {
        const cb = engine.buildItemContextCallbacks(active, itemKey)
        cb.recordCost!(usd)
      },
      isCancelled: () => active.cancelled || active.purged || active.controller.signal.aborted,
    }
  }

  private finalizeJob(active: ActiveJobRuntime, thrown?: { error: unknown }): void {
    const job = active.job
    active.locksReleased = true
    this.activeJobs.delete(job.id)
    this.clearProgressThrottle(job.id)

    if (active.purged) {
      active.resolvePromise(cloneJobRecord(job))
      return
    }

    if (active.cancelled && active.finishedEmitted) {
      active.resolvePromise(cloneJobRecord(job))
      return
    }

    const finishedAt = this.nowIso()

    if (active.cancelled || active.controller.signal.aborted || (thrown && isAbortError(thrown.error))) {
      for (const item of job.items) {
        if (item.state === 'queued' || item.state === 'running') {
          item.state = 'cancelled'
          item.cancellable = false
          item.progressMessage = undefined
          item.finishedAt = finishedAt
        }
      }
      job.state = 'cancelled'
    } else if (thrown) {
      const formatted = formatGeminiError(thrown.error)
      const isSkipped = isGeminiCircuitOpenError(thrown.error)
      for (const item of job.items) {
        if (item.state === 'running') {
          item.state = isSkipped ? 'skipped' : 'failed'
          item.error = formatted
          item.cancellable = false
          item.progressMessage = undefined
          item.finishedAt = finishedAt
        } else if (item.state === 'queued') {
          item.state = isSkipped ? 'skipped' : 'failed'
          item.error = item.error ?? formatted
          item.cancellable = false
          item.progressMessage = undefined
          item.finishedAt = finishedAt
        }
      }
      const succeededCount = job.items.filter((i) => i.state === 'succeeded').length
      job.state = succeededCount > 0 ? 'partial' : 'failed'
      job.error = formatted
    } else {
      // Complete any implicitly handled single item or leftover running/queued items
      if (job.items.length === 1 && (job.items[0].state === 'queued' || job.items[0].state === 'running')) {
        job.items[0].state = 'succeeded'
        job.items[0].cancellable = false
        job.items[0].progressMessage = undefined
        job.items[0].finishedAt = finishedAt
      } else {
        for (const item of job.items) {
          if (item.state === 'running') {
            item.state = 'succeeded'
            item.cancellable = false
            item.progressMessage = undefined
            item.finishedAt = finishedAt
          } else if (item.state === 'queued') {
            item.state = 'skipped'
            item.cancellable = false
            item.progressMessage = undefined
            item.finishedAt = finishedAt
          }
        }
      }

      if (job.items.length === 0) {
        job.state = 'succeeded'
      } else {
        const succeededCount = job.items.filter((i) => i.state === 'succeeded').length
        const cancelledCount = job.items.filter((i) => i.state === 'cancelled').length
        if (succeededCount === job.items.length) {
          job.state = 'succeeded'
        } else if (succeededCount > 0) {
          job.state = 'partial'
          const firstErr = job.items.find((i) => i.error)?.error
          if (firstErr && !job.error) {
            job.error = firstErr
          }
        } else if (cancelledCount === job.items.length) {
          job.state = 'cancelled'
        } else {
          job.state = 'failed'
          const firstErr = job.items.find((i) => i.error)?.error
          if (firstErr && !job.error) {
            job.error = firstErr
          }
        }
      }
    }

    this.recomputeTotalCost(job)
    job.updatedAt = finishedAt
    job.finishedAt = finishedAt
    this.persistJob(job, 'finish')

    if (!active.finishedEmitted) {
      active.finishedEmitted = true
      this.emit({
        type: 'job.finished',
        scope: job.scope,
        job: cloneJobRecord(job),
        costSummary: this.costSummary(job.scope),
        timestamp: finishedAt,
      })
    }

    active.resolvePromise(cloneJobRecord(job))
  }

  /**
   * Begin an externally driven job (used by `legacyJobAdapter` for existing Express routes).
   * Registers the job, persists it to disk, exposes its AbortController and ALS JobContextInit,
   * and integrates seamlessly with `list`, `cancel`, `costSummary`, SSE, and startup recovery.
   */
  beginExternalJob(init: ExternalJobInit): ExternalJobHandle {
    const safeScope = normalizeScope(init.scope)
    const locks = normalizeLocks(init.locks)
    this.assertNoLockConflict(safeScope, locks)

    const now = this.nowIso()
    const itemKey = init.itemKey || 'main'
    const job: JobRecord = {
      id: generateJobId(init.kind),
      kind: init.kind,
      scope: safeScope,
      target: init.target ? { ...init.target } : undefined,
      title: init.title,
      input: init.input ?? {},
      locks,
      state: 'running',
      items: [
        {
          key: itemKey,
          label: init.itemLabel || init.title,
          state: 'running',
          costUsd: 0,
          interactions: {},
          cancellable: false,
          startedAt: now,
        },
      ],
      costUsd: 0,
      retryable: Boolean(init.retryable),
      createdAt: now,
      updatedAt: now,
    }

    const cache = this.ensureScopeCache(safeScope)
    cache.set(job.id, job)
    this.persistJob(job, 'create')

    const controller = new AbortController()
    let resolvePromise!: (j: JobRecord) => void
    const promise = new Promise<JobRecord>((resolve) => {
      resolvePromise = resolve
    })

    const active: ActiveJobRuntime = {
      job,
      controller,
      cancelled: false,
      purged: false,
      locksReleased: false,
      finishedEmitted: false,
      promise,
      resolvePromise,
    }
    this.activeJobs.set(job.id, active)

    this.emit({
      type: 'job.created',
      scope: safeScope,
      job: cloneJobRecord(job),
      timestamp: now,
    })

    const callbacks = this.buildItemContextCallbacks(active, itemKey)
    const contextInit: JobContextInit = {
      jobId: job.id,
      scope: safeScope,
      itemKey,
      signal: controller.signal,
      ...callbacks,
    }

    const applyExplicitCost = (costUsd?: number) => {
      if (typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd > 0) {
        const item = job.items[0]
        if (item) {
          item.costUsd = roundUsd(Math.max(item.costUsd, costUsd))
        }
        this.recomputeTotalCost(job)
      }
    }

    return {
      get job() {
        return cloneJobRecord(job)
      },
      controller,
      contextInit,
      complete: (opts) => {
        if (active.cancelled || active.purged || active.finishedEmitted) {
          return cloneJobRecord(job)
        }
        applyExplicitCost(opts?.costUsd)
        if (opts?.versionId && job.items[0]) {
          job.items[0].versionId = opts.versionId
        }
        this.finalizeJob(active)
        return cloneJobRecord(job)
      },
      fail: (errorMessage, opts) => {
        if (active.cancelled || active.purged || active.finishedEmitted) {
          return cloneJobRecord(job)
        }
        applyExplicitCost(opts?.costUsd)
        const item = job.items[0]
        const finishedAt = this.nowIso()
        if (item) {
          item.state = opts?.skipped ? 'skipped' : 'failed'
          item.error = errorMessage
          item.cancellable = false
          item.progressMessage = undefined
          item.finishedAt = finishedAt
        }
        job.error = errorMessage
        this.finalizeJob(active)
        return cloneJobRecord(job)
      },
      cancel: () => this.cancel(safeScope, job.id),
      isCancelled: () => active.cancelled || active.purged || controller.signal.aborted,
    }
  }

  cancel(scope: JobScope, jobId: string): JobRecord {
    const safeScope = normalizeScope(scope)
    const cache = this.ensureScopeCache(safeScope)
    const job = cache.get(jobId)
    if (!job) {
      throw new Error(`任务 "${jobId}" 不存在。`)
    }
    if (isTerminalJobState(job.state)) {
      return cloneJobRecord(job)
    }

    const active = this.activeJobs.get(jobId)
    const now = this.nowIso()
    if (active) {
      active.cancelled = true
      active.locksReleased = true
      if (!active.controller.signal.aborted) {
        active.controller.abort(createAbortError())
      }
    }

    for (const item of job.items) {
      if (item.state === 'queued' || item.state === 'running') {
        item.state = 'cancelled'
        item.cancellable = false
        item.progressMessage = undefined
        item.finishedAt = now
      }
    }
    job.state = 'cancelled'
    job.updatedAt = now
    job.finishedAt = now

    this.activeJobs.delete(jobId)
    this.clearProgressThrottle(jobId)

    if (!active?.purged) {
      this.persistJob(job, 'finish')
      if (!active || !active.finishedEmitted) {
        if (active) active.finishedEmitted = true
        this.emit({
          type: 'job.finished',
          scope: job.scope,
          job: cloneJobRecord(job),
          costSummary: this.costSummary(job.scope),
          timestamp: now,
        })
      }
    }

    if (active) {
      active.resolvePromise(cloneJobRecord(job))
    }

    return cloneJobRecord(job)
  }

  hide(scope: JobScope, jobId: string, hidden = true): JobRecord {
    const safeScope = normalizeScope(scope)
    const cache = this.ensureScopeCache(safeScope)
    const job = cache.get(jobId)
    if (!job) {
      throw new Error(`任务 "${jobId}" 不存在。`)
    }
    if (!isTerminalJobState(job.state)) {
      throw new Error('运行中的任务不能隐藏，请先取消后再隐藏。')
    }

    job.hidden = hidden
    job.updatedAt = this.nowIso()
    this.persistJob(job, 'hide')
    this.emit({
      type: 'job.hidden',
      scope: safeScope,
      jobId: job.id,
      hidden,
      timestamp: job.updatedAt,
    })
    return cloneJobRecord(job)
  }

  /**
   * Wait for an active job to settle (useful for deterministic orchestration and testing).
   */
  async waitForJob(scope: JobScope, jobId: string): Promise<JobRecord> {
    const active = this.activeJobs.get(jobId)
    if (active) {
      return active.promise
    }
    const existing = this.get(scope, jobId)
    if (!existing) {
      throw new Error(`任务 "${jobId}" 不存在。`)
    }
    return existing
  }

  /**
   * Cancel any in-flight jobs and discard cached/on-disk job state for a scope
   * (called when deleting a Game Project so background tasks cannot recreate the deleted folder).
   */
  purgeScope(scope: JobScope): void {
    const safeScope = normalizeScope(scope)
    const key = jobScopeKey(safeScope)
    for (const active of [...this.activeJobs.values()]) {
      if (!isSameJobScope(active.job.scope, safeScope)) continue
      active.purged = true
      active.cancelled = true
      active.locksReleased = true
      if (!active.controller.signal.aborted) {
        active.controller.abort(createAbortError())
      }
      this.activeJobs.delete(active.job.id)
      this.clearProgressThrottle(active.job.id)
      active.resolvePromise(cloneJobRecord(active.job))
    }
    this.scopeCaches.delete(key)

    const dir = this.getJobsDir(safeScope)
    if (fs.existsSync(dir)) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch (err) {
        console.error(`[JobEngine] Failed to remove jobs dir ${dir}:`, err)
      }
    }
  }

  /**
   * Scan all scopes (`styles/_jobs` and `games/<gameId>/_jobs`) on startup
   * and transition any stale `running` jobs (and their pending items) to `interrupted`.
   */
  recoverInterruptedOnStartup(): RecoverJobsResult {
    const scopes: JobScope[] = [{ kind: 'styles' }]
    if (fs.existsSync(this.gamesRootDir)) {
      try {
        for (const ent of fs.readdirSync(this.gamesRootDir, { withFileTypes: true })) {
          if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue
          scopes.push({ kind: 'game', gameId: ent.name })
        }
      } catch (err) {
        console.error('[JobEngine] Failed to enumerate games directory during recovery:', err)
      }
    }

    let scannedScopes = 0
    let recoveredCount = 0
    const recoveredJobIds: string[] = []
    const now = this.nowIso()

    for (const scope of scopes) {
      const jobsDir = this.getJobsDir(scope)
      if (!fs.existsSync(jobsDir)) continue
      scannedScopes++
      // Force reload from disk so recovery always reflects persisted state
      this.scopeCaches.delete(jobScopeKey(normalizeScope(scope)))
      const cache = this.ensureScopeCache(scope)
      for (const job of cache.values()) {
        if (job.state !== 'running') continue
        job.state = 'interrupted'
        job.updatedAt = now
        job.finishedAt = now
        job.error =
          job.error ||
          (job.retryable ? '服务重启导致任务中断，可点击重试继续。' : '服务重启导致任务中断。')
        for (const item of job.items) {
          if (item.state === 'queued' || item.state === 'running') {
            item.state = 'interrupted'
            item.cancellable = false
            item.progressMessage = undefined
            item.finishedAt = now
          }
        }
        this.persistJob(job, 'recover')
        recoveredCount++
        recoveredJobIds.push(job.id)
      }
    }

    return { scannedScopes, recoveredCount, recoveredJobIds }
  }
}

export function createJobEngine(options?: JobEngineOptions): JobEngine {
  return new JobEngine(options)
}

export const jobEngine = createJobEngine()

export const jobEvents = {
  subscribe: (listener: JobEventListener) => jobEngine.subscribe(listener),
  subscribeScope: (scope: JobScope, listener: JobEventListener) =>
    jobEngine.subscribeScope(scope, listener),
}

export function recoverInterruptedOnStartup(): RecoverJobsResult {
  return jobEngine.recoverInterruptedOnStartup()
}
