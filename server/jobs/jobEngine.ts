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
  type JobState,
  type JobTarget,
} from '../../shared/jobs.js'
import { redactSensitiveText } from '../config.js'
import { getJobInputsDirForScope, getUploadsDirForScope } from '../routes/uploadRoutes.js'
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
export const MAX_JOBS_PER_SCOPE = 200
export const MAX_JOB_RETENTION_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

const WIRE_INPUT_SCALAR_KEYS = new Set<string>([
  'id',
  'characterId',
  'sceneId',
  'propId',
  'uiId',
  'stylePackId',
  'bodyId',
  'partId',
  'compositeId',
  'baseBodyId',
  'layerId',
  'actionType',
  'direction',
  'slot',
  'mode',
  'targetSize',
  'variantId',
])

const SAFE_UPLOAD_ID_RE = /^[a-z0-9_-]+\.[a-z0-9]{2,8}$/i

function sanitizeInputForWire(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return undefined
  }
  const src = input as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of WIRE_INPUT_SCALAR_KEYS) {
    const val = src[key]
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val
    }
  }
  const ref = src.ref
  if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
    const r = ref as Record<string, unknown>
    if (typeof r.kind === 'string' && typeof r.id === 'string') {
      out.ref = {
        kind: r.kind,
        id: r.id,
        ...(typeof r.slot === 'string' && r.slot ? { slot: r.slot } : {}),
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Produce a lightweight wire copy of a `JobRecord` safe to push over SSE or return from `jobs.list`:
 * strips large `input` blobs (`allPlanLayers`, `samples[]`, prompts, etc.) while keeping lightweight
 * UI routing/matching identifiers (`characterId`, `actionType`, `layerId`, `ref`, etc.).
 */
export function toWireJobRecord<TInput = unknown>(job: JobRecord<TInput>): JobRecord<unknown> {
  return {
    ...cloneJobRecord(job),
    input: sanitizeInputForWire(job.input),
  }
}

export function toWireJobEvent(event: JobEvent): JobEvent {
  switch (event.type) {
    case 'snapshot':
      return {
        ...event,
        jobs: event.jobs.map((j) => toWireJobRecord(j)),
      }
    case 'job.created':
    case 'job.updated':
    case 'job.finished':
      return {
        ...event,
        job: toWireJobRecord(event.job),
      }
    default:
      return event
  }
}

function collectUploadIds(value: unknown, out: Set<string>, depth = 0): void {
  if (!value || typeof value !== 'object' || depth > 4) return
  if (Array.isArray(value)) {
    for (const item of value) {
      collectUploadIds(item, out, depth + 1)
    }
    return
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === 'string' && /uploadid$/i.test(key) && SAFE_UPLOAD_ID_RE.test(val.trim())) {
      out.add(val.trim())
    } else if (Array.isArray(val) && /^uploadids$/i.test(key)) {
      for (const item of val) {
        if (typeof item === 'string' && SAFE_UPLOAD_ID_RE.test(item.trim())) {
          out.add(item.trim())
        }
      }
    } else if (val && typeof val === 'object') {
      collectUploadIds(val, out, depth + 1)
    }
  }
}

interface ScopeStatsBucket {
  totalJobs: number
  runningJobs: number
  totalCostUsd: number
  runningCostUsd: number
  byKind: Record<string, { count: number; costUsd: number }>
  byState: Record<JobState, number>
}

function createEmptyScopeStats(): ScopeStatsBucket {
  return {
    totalJobs: 0,
    runningJobs: 0,
    totalCostUsd: 0,
    runningCostUsd: 0,
    byKind: {},
    byState: {
      running: 0,
      succeeded: 0,
      partial: 0,
      failed: 0,
      cancelled: 0,
      interrupted: 0,
    },
  }
}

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

export interface PreparedJobCommitPatch<TPreparedInput = unknown> {
  title?: string
  target?: JobTarget
  input?: TPreparedInput
  locks?: string[]
}

export interface PreparedJobPlan<TPreparedInput = unknown> {
  title: string
  target?: JobTarget
  input?: TPreparedInput
  locks?: string[]
  items: JobItemSeed[]
  /** Optional explicit uploadIds to stage from `_uploads/` into `_jobs/<jobId>_inputs/` on launch. */
  uploadIds?: string[]
  /**
   * Optional side-effect hook executed ONLY AFTER lock conflict validation passes,
   * ensuring 409 lock conflicts never mutate disk or unlink uploaded temp files.
   */
  commit?: () =>
    | Promise<PreparedJobCommitPatch<TPreparedInput> | void>
    | PreparedJobCommitPatch<TPreparedInput>
    | void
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
  maxJobsPerScope?: number
  maxJobRetentionMs?: number
  now?: () => number
  onPersist?: (job: JobRecord, reason: 'create' | 'item' | 'finish' | 'recover' | 'hide') => void
}

export interface ListJobsOptions {
  includeHidden?: boolean
  limit?: number
  /** Strip bulky `input` fields via `toWireJobRecord` (used for SSE snapshot & `jobs.list`). */
  wire?: boolean
}

export interface RecoverJobsResult {
  scannedScopes: number
  recoveredCount: number
  recoveredJobIds: string[]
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
  private readonly maxJobsPerScope: number
  private readonly maxJobRetentionMs: number
  private readonly now: () => number
  private readonly onPersist?: JobEngineOptions['onPersist']

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly registry = new Map<string, JobKindDefinition<any, any>>()
  private readonly scopeCaches = new Map<string, Map<string, JobRecord>>()
  private readonly scopeStats = new Map<string, ScopeStatsBucket>()
  private readonly activeJobs = new Map<string, ActiveJobRuntime>()
  /** Cancelled jobs whose `def.run()` coroutine is still tearing down; holds locks until `finalizeJob`. */
  private readonly drainingJobs = new Map<string, ActiveJobRuntime>()
  private readonly listeners = new Set<JobEventListener>()
  private readonly progressLastEmitMs = new Map<string, number>()

  constructor(options: JobEngineOptions = {}) {
    this.gamesRootDir = path.resolve(options.gamesRootDir ?? DEFAULT_GAMES_DIR)
    this.stylesRootDir = path.resolve(options.stylesRootDir ?? DEFAULT_STYLES_DIR)
    this.scheduler = options.scheduler ?? geminiScheduler
    this.progressThrottleMs = Math.max(0, options.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS)
    this.maxJobsPerScope = Math.max(1, options.maxJobsPerScope ?? MAX_JOBS_PER_SCOPE)
    this.maxJobRetentionMs = Math.max(1000, options.maxJobRetentionMs ?? MAX_JOB_RETENTION_MS)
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

  private getJobInputsDir(scope: JobScope, jobId: string): string {
    return getJobInputsDirForScope(scope, jobId, {
      gamesRootDir: this.gamesRootDir,
      stylesRootDir: this.stylesRootDir,
    })
  }

  private stageJobUploads(
    scope: JobScope,
    jobId: string,
    input: unknown,
    explicitUploadIds?: readonly string[],
    retryOf?: string
  ): void {
    const targetDir = this.getJobInputsDir(scope, jobId)
    if (retryOf) {
      const prevDir = this.getJobInputsDir(scope, retryOf)
      if (fs.existsSync(prevDir)) {
        try {
          fs.mkdirSync(targetDir, { recursive: true })
          for (const ent of fs.readdirSync(prevDir, { withFileTypes: true })) {
            if (!ent.isFile()) continue
            const src = resolveInsideDir(prevDir, ent.name)
            const dst = resolveInsideDir(targetDir, ent.name)
            fs.copyFileSync(src, dst)
          }
        } catch (err) {
          console.error(
            `[JobEngine] Failed to copy staged inputs from ${retryOf} to ${jobId}:`,
            err
          )
        }
      }
    }

    const uploadIds = new Set<string>()
    if (explicitUploadIds) {
      for (const uid of explicitUploadIds) {
        if (typeof uid === 'string' && SAFE_UPLOAD_ID_RE.test(uid.trim())) {
          uploadIds.add(uid.trim())
        }
      }
    }
    collectUploadIds(input, uploadIds)
    if (uploadIds.size === 0) return

    const uploadsDir = getUploadsDirForScope(scope, {
      gamesRootDir: this.gamesRootDir,
      stylesRootDir: this.stylesRootDir,
    })
    for (const uid of uploadIds) {
      const srcPath = resolveInsideDir(uploadsDir, uid)
      if (!fs.existsSync(srcPath)) continue
      try {
        fs.mkdirSync(targetDir, { recursive: true })
        const dstPath = resolveInsideDir(targetDir, uid)
        try {
          fs.renameSync(srcPath, dstPath)
        } catch (renameErr) {
          if ((renameErr as NodeJS.ErrnoException)?.code === 'EXDEV') {
            fs.copyFileSync(srcPath, dstPath)
            fs.unlinkSync(srcPath)
          } else {
            throw renameErr
          }
        }
      } catch (err) {
        console.error(`[JobEngine] Failed to stage upload "${uid}" for job ${jobId}:`, err)
      }
    }
  }

  private addJobToStats(stats: ScopeStatsBucket, job: JobRecord): void {
    stats.totalJobs++
    stats.totalCostUsd = roundUsd(stats.totalCostUsd + job.costUsd)
    stats.byState[job.state] = (stats.byState[job.state] ?? 0) + 1
    if (job.state === 'running') {
      stats.runningJobs++
      stats.runningCostUsd = roundUsd(stats.runningCostUsd + job.costUsd)
    }
    const bucket = stats.byKind[job.kind] ?? { count: 0, costUsd: 0 }
    bucket.count++
    bucket.costUsd = roundUsd(bucket.costUsd + job.costUsd)
    stats.byKind[job.kind] = bucket
  }

  private removeJobFromStats(stats: ScopeStatsBucket, job: JobRecord): void {
    stats.totalJobs = Math.max(0, stats.totalJobs - 1)
    stats.totalCostUsd = roundUsd(Math.max(0, stats.totalCostUsd - job.costUsd))
    stats.byState[job.state] = Math.max(0, (stats.byState[job.state] ?? 0) - 1)
    if (job.state === 'running') {
      stats.runningJobs = Math.max(0, stats.runningJobs - 1)
      stats.runningCostUsd = roundUsd(Math.max(0, stats.runningCostUsd - job.costUsd))
    }
    const bucket = stats.byKind[job.kind]
    if (bucket) {
      bucket.count = Math.max(0, bucket.count - 1)
      bucket.costUsd = roundUsd(Math.max(0, bucket.costUsd - job.costUsd))
      if (bucket.count === 0) {
        delete stats.byKind[job.kind]
      }
    }
  }

  private recordStatsCostDelta(job: JobRecord, prevCost: number, nextCost: number): void {
    const delta = nextCost - prevCost
    if (delta === 0) return
    const stats = this.scopeStats.get(jobScopeKey(normalizeScope(job.scope)))
    if (!stats) return
    stats.totalCostUsd = roundUsd(Math.max(0, stats.totalCostUsd + delta))
    if (job.state === 'running') {
      stats.runningCostUsd = roundUsd(Math.max(0, stats.runningCostUsd + delta))
    }
    const bucket = stats.byKind[job.kind] ?? { count: 1, costUsd: 0 }
    bucket.costUsd = roundUsd(Math.max(0, bucket.costUsd + delta))
    stats.byKind[job.kind] = bucket
  }

  private recordStatsStateTransition(job: JobRecord, prevState: JobState, nextState: JobState): void {
    if (prevState === nextState) return
    const stats = this.scopeStats.get(jobScopeKey(normalizeScope(job.scope)))
    if (!stats) return
    stats.byState[prevState] = Math.max(0, (stats.byState[prevState] ?? 0) - 1)
    stats.byState[nextState] = (stats.byState[nextState] ?? 0) + 1
    if (prevState === 'running' && nextState !== 'running') {
      stats.runningJobs = Math.max(0, stats.runningJobs - 1)
      stats.runningCostUsd = roundUsd(Math.max(0, stats.runningCostUsd - job.costUsd))
    } else if (prevState !== 'running' && nextState === 'running') {
      stats.runningJobs++
      stats.runningCostUsd = roundUsd(stats.runningCostUsd + job.costUsd)
    }
  }

  private ensureScopeStats(scope: JobScope): ScopeStatsBucket {
    const safeScope = normalizeScope(scope)
    const key = jobScopeKey(safeScope)
    this.ensureScopeCache(safeScope)
    let stats = this.scopeStats.get(key)
    if (!stats) {
      stats = createEmptyScopeStats()
      const cache = this.scopeCaches.get(key)
      if (cache) {
        for (const job of cache.values()) {
          this.addJobToStats(stats, job)
        }
      }
      this.scopeStats.set(key, stats)
    }
    return stats
  }

  /**
   * Enforce bounded job retention per scope:
   * - Never evicts running jobs or unhidden interrupted jobs within the 30-day window.
   * - Evicts terminal jobs older than `maxJobRetentionMs` (30d) or beyond `maxJobsPerScope` (200),
   *   synchronously removing both `_jobs/<jobId>.json` and `_jobs/<jobId>_inputs/` and updating O(1) stats.
   */
  private pruneScopeJobs(scope: JobScope): number {
    const safeScope = normalizeScope(scope)
    const cache = this.ensureScopeCache(safeScope)
    const stats = this.ensureScopeStats(safeScope)
    const nowMs = this.now()
    const cutoffMs = nowMs - this.maxJobRetentionMs

    const protectedJobs: JobRecord[] = []
    const evictableTerminal: Array<{ job: JobRecord; tsMs: number }> = []

    for (const job of cache.values()) {
      const isLive =
        job.state === 'running' ||
        this.activeJobs.has(job.id) ||
        this.drainingJobs.has(job.id)
      if (isLive) {
        protectedJobs.push(job)
        continue
      }
      const rawTs = job.finishedAt || job.updatedAt || job.createdAt
      const parsedTs = Date.parse(rawTs)
      const tsMs = Number.isFinite(parsedTs) ? parsedTs : nowMs
      // Keep unhidden interrupted jobs (awaiting user retry) unless expired past retention window
      if (job.state === 'interrupted' && !job.hidden && tsMs >= cutoffMs) {
        protectedJobs.push(job)
        continue
      }
      evictableTerminal.push({ job, tsMs })
    }

    evictableTerminal.sort((a, b) => {
      if (b.tsMs !== a.tsMs) return b.tsMs - a.tsMs
      const cmp = b.job.createdAt.localeCompare(a.job.createdAt)
      return cmp !== 0 ? cmp : b.job.id.localeCompare(a.job.id)
    })

    const maxRetainedTerminal = Math.max(0, this.maxJobsPerScope - protectedJobs.length)
    const toEvict: JobRecord[] = []
    let keptTerminal = 0

    for (const entry of evictableTerminal) {
      if (entry.tsMs < cutoffMs || keptTerminal >= maxRetainedTerminal) {
        toEvict.push(entry.job)
      } else {
        keptTerminal++
      }
    }

    if (toEvict.length === 0) return 0

    for (const evicted of toEvict) {
      cache.delete(evicted.id)
      this.removeJobFromStats(stats, evicted)
      try {
        const filePath = this.getJobFilePath(safeScope, evicted.id)
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
      } catch (err) {
        console.error(`[JobEngine] Failed to remove evicted job file ${evicted.id}:`, err)
      }
      try {
        const inputsDir = this.getJobInputsDir(safeScope, evicted.id)
        if (fs.existsSync(inputsDir)) {
          fs.rmSync(inputsDir, { recursive: true, force: true })
        }
      } catch (err) {
        console.error(`[JobEngine] Failed to remove evicted job inputs ${evicted.id}:`, err)
      }
    }

    return toEvict.length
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
    const stats = createEmptyScopeStats()
    for (const job of cache.values()) {
      this.addJobToStats(stats, job)
    }
    this.scopeStats.set(key, stats)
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
    const lockHolders = [...this.activeJobs.values(), ...this.drainingJobs.values()]
    for (const active of lockHolders) {
      if (active.locksReleased || active.purged) continue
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
    const prevCost = job.costUsd
    let sum = 0
    for (const item of job.items) {
      sum += item.costUsd
    }
    const nextCost = roundUsd(sum)
    job.costUsd = nextCost
    this.recordStatsCostDelta(job, prevCost, nextCost)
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
          const prevCost = active.job.costUsd
          const nextCost = roundUsd(prevCost + usd)
          active.job.costUsd = nextCost
          this.recordStatsCostDelta(active.job, prevCost, nextCost)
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
    const running: JobRecord[] = []
    const terminal: JobRecord[] = []
    const project = options.wire ? toWireJobRecord : cloneJobRecord

    for (const job of cache.values()) {
      if (!includeHidden && job.hidden) continue
      if (job.state === 'running') {
        running.push(project(job))
      } else {
        terminal.push(project(job))
      }
    }

    const byCreatedDesc = (a: JobRecord, b: JobRecord) => {
      const cmp = b.createdAt.localeCompare(a.createdAt)
      return cmp !== 0 ? cmp : b.id.localeCompare(a.id)
    }
    running.sort(byCreatedDesc)
    terminal.sort(byCreatedDesc)

    if (typeof options.limit === 'number' && options.limit > 0) {
      const terminalCap = Math.max(0, options.limit - running.length)
      const combined = [...running, ...terminal.slice(0, terminalCap)]
      combined.sort(byCreatedDesc)
      return combined
    }

    const combined = [...running, ...terminal]
    combined.sort(byCreatedDesc)
    return combined
  }

  get(scope: JobScope, jobId: string): JobRecord | null {
    const cache = this.ensureScopeCache(scope)
    const found = cache.get(jobId)
    return found ? cloneJobRecord(found) : null
  }

  costSummary(scope: JobScope): JobCostSummary {
    const safeScope = normalizeScope(scope)
    const stats = this.ensureScopeStats(safeScope)
    const byKind: Record<string, { count: number; costUsd: number }> = {}
    for (const [kind, bucket] of Object.entries(stats.byKind)) {
      byKind[kind] = { count: bucket.count, costUsd: roundUsd(bucket.costUsd) }
    }

    return {
      scope: safeScope,
      totalCostUsd: roundUsd(stats.totalCostUsd),
      runningCostUsd: roundUsd(stats.runningCostUsd),
      totalJobs: stats.totalJobs,
      runningJobs: stats.runningJobs,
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
    let commitFromPrepare: PreparedJobPlan<TPrepared>['commit']
    let uploadIdsFromPrepare: string[] | undefined

    if (def.prepare) {
      const plan = await def.prepare(parsedInput, safeScope)
      if (plan.input !== undefined) preparedInput = plan.input
      title = plan.title || title
      target = plan.target ?? target
      locksFromPrepare = plan.locks
      commitFromPrepare = plan.commit
      uploadIdsFromPrepare = plan.uploadIds
      if (Array.isArray(plan.items) && plan.items.length > 0) {
        seeds = plan.items
      }
    }

    let locks = normalizeLocks(locksFromPrepare ?? def.locks(preparedInput, safeScope))
    this.assertNoLockConflict(safeScope, locks)

    if (commitFromPrepare) {
      const committed = await commitFromPrepare()
      if (committed) {
        if (committed.input !== undefined) preparedInput = committed.input
        if (committed.title) title = committed.title
        if (committed.target !== undefined) target = committed.target
        if (committed.locks !== undefined) {
          locks = normalizeLocks(committed.locks)
          this.assertNoLockConflict(safeScope, locks)
        }
      }
    }

    return this.launchJob(def, {
      scope: safeScope,
      title,
      target,
      input: preparedInput,
      locks,
      seeds,
      uploadIds: uploadIdsFromPrepare,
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
      uploadIds?: readonly string[]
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

    this.stageJobUploads(params.scope, job.id, params.input, params.uploadIds, params.retryOf)

    const cache = this.ensureScopeCache(params.scope)
    cache.set(job.id, job)
    this.addJobToStats(this.ensureScopeStats(params.scope), job)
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
        console.error(
          `[JobEngine] !! Job ${job.id} (${job.kind}) item "${item.key}" ${item.state}: ${redactSensitiveText(item.error)}`
        )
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
    this.drainingJobs.delete(job.id)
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
    const prevState = job.state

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
    this.recordStatsStateTransition(job, prevState, job.state)
    job.updatedAt = finishedAt
    job.finishedAt = finishedAt
    if (job.state === 'failed' || job.state === 'partial') {
      console.error(
        `[JobEngine] !! Job ${job.id} (${job.kind}) finished state=${job.state}: ${redactSensitiveText(job.error || 'unknown error')}`
      )
    }
    this.persistJob(job, 'finish')
    this.pruneScopeJobs(job.scope)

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
      // Keep locks held in `drainingJobs` until `def.run()` exits via `finalizeJob`
      // so concurrent retries or new jobs cannot re-enter the same asset while teardown is running.
      this.activeJobs.delete(jobId)
      this.drainingJobs.set(jobId, active)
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
    const prevState = job.state
    job.state = 'cancelled'
    this.recordStatsStateTransition(job, prevState, job.state)
    job.updatedAt = now
    job.finishedAt = now

    this.clearProgressThrottle(jobId)

    if (!active?.purged) {
      this.persistJob(job, 'finish')
      this.pruneScopeJobs(job.scope)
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
   * Wait for an active (or cancelling/draining) job to fully settle and release its locks.
   */
  async waitForJob(scope: JobScope, jobId: string): Promise<JobRecord> {
    const active = this.activeJobs.get(jobId) ?? this.drainingJobs.get(jobId)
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
    const scopeRunners = [...this.activeJobs.values(), ...this.drainingJobs.values()]
    for (const active of scopeRunners) {
      if (!isSameJobScope(active.job.scope, safeScope)) continue
      active.purged = true
      active.cancelled = true
      active.locksReleased = true
      if (!active.controller.signal.aborted) {
        active.controller.abort(createAbortError())
      }
      this.activeJobs.delete(active.job.id)
      this.drainingJobs.delete(active.job.id)
      this.clearProgressThrottle(active.job.id)
      active.resolvePromise(cloneJobRecord(active.job))
    }
    this.scopeCaches.delete(key)
    this.scopeStats.delete(key)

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
      const scopeKey = jobScopeKey(normalizeScope(scope))
      this.scopeCaches.delete(scopeKey)
      this.scopeStats.delete(scopeKey)
      const cache = this.ensureScopeCache(scope)
      for (const job of cache.values()) {
        if (job.state !== 'running') continue
        const prevState = job.state
        job.state = 'interrupted'
        this.recordStatsStateTransition(job, prevState, job.state)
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
        console.error(
          `[JobEngine] !! Recovered interrupted job ${job.id} (${job.kind}) after restart`
        )
        this.persistJob(job, 'recover')
        recoveredCount++
        recoveredJobIds.push(job.id)
      }
      this.pruneScopeJobs(scope)
    }

    return { scannedScopes, recoveredCount, recoveredJobIds }
  }
}

export function createJobEngine(options?: JobEngineOptions): JobEngine {
  return new JobEngine(options)
}

export const jobEngine = createJobEngine()

export function recoverInterruptedOnStartup(): RecoverJobsResult {
  return jobEngine.recoverInterruptedOnStartup()
}
