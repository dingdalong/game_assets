import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { GoogleGenAI, type GoogleGenAIRequestOptions, type RetryConfig } from '@google/genai'
import type { GeminiLane } from '../../shared/jobs.js'
import { getApiKey, getNetworkProxyStatus } from '../config.js'
import {
  GeminiCircuitOpenError,
  geminiScheduler,
  inferGeminiLane,
  isGeminiCircuitOpenError,
  isGeminiQuotaOrCapacityError,
  unwrapErrorChain,
  type GeminiScheduler,
} from '../jobs/geminiScheduler.js'
import {
  createAbortError,
  getJobContext,
  isAbortError,
  mergeAbortSignals,
} from '../jobs/jobContext.js'
import { createProxyAwareFetch, DEFAULT_CONNECT_TIMEOUT_MS } from './proxyFetch.js'

export {
  GeminiCircuitOpenError,
  isGeminiCircuitOpenError,
  isGeminiQuotaOrCapacityError,
}

const DEFAULT_PENDING_INTERACTIONS_DIR = path.resolve(
  process.cwd(),
  '.cache',
  'pending_interactions'
)
const PENDING_INTERACTION_TTL_MS = 30 * 60 * 1000 // 30 minutes
const REMOTE_CANCEL_TIMEOUT_MS = 10_000

// Carries the original caller AbortSignal across @google/genai's internal `Request.clone()`,
// avoiding Node 26 Undici WeakRef GC silently dropping cloned Request.signal abort events.
const activeFetchSignalStorage = new AsyncLocalStorage<AbortSignal | undefined>()

export interface GeminiClientOptions {
  proxyUrl?: string
  maxRetries?: number
  connectTimeoutMs?: number
  timeoutMs?: number
  /** Optional default scheduler lane; otherwise inferred per request payload */
  lane?: GeminiLane
  /** Optional custom scheduler instance (defaults to process-wide geminiScheduler) */
  scheduler?: GeminiScheduler
  /** Optional default AbortSignal merged with per-request signal and JobContext.signal */
  signal?: AbortSignal
  /** Optional default scheduler queue priority */
  priority?: number
}

/**
 * Build SDK v3.7+ RetryConfig + retry_codes that explicitly excludes 429 so
 * SDK retries never bypass our per-lane circuit breaker.
 */
export function buildSdkRetryOptions(maxRetries = 1): {
  retries: RetryConfig
  retry_codes: string[]
} {
  const clamped = Math.max(0, Math.floor(maxRetries))
  if (clamped === 0) {
    return {
      retries: { strategy: 'none' },
      retry_codes: ['5XX'],
    }
  }
  return {
    retries: {
      strategy: 'attempt-count-backoff',
      maxRetries: clamped,
      retryConnectionErrors: true,
    },
    retry_codes: ['5XX'],
  }
}

function buildSanitizedRequestOptions(
  defaultMaxRetries: number,
  reqOpts: Record<string, unknown> | undefined,
  signal?: AbortSignal
): GoogleGenAIRequestOptions {
  const rest: Record<string, unknown> = { ...(reqOpts ?? {}) }
  const legacyMaxRetries =
    typeof rest.maxRetries === 'number' ? rest.maxRetries : undefined
  // @google/genai's toGoogleGenAIRequestOptions lets legacy `maxRetries` overwrite `retries`
  // while keeping default retry_codes (which includes 429). Always strip it.
  delete rest.maxRetries

  const baseRetry = buildSdkRetryOptions(legacyMaxRetries ?? defaultMaxRetries)
  const merged: GoogleGenAIRequestOptions = {
    retries: baseRetry.retries,
    retry_codes: baseRetry.retry_codes,
    ...(rest as GoogleGenAIRequestOptions),
  }
  if (!merged.retry_codes) {
    merged.retry_codes = ['5XX']
  }
  if (signal) {
    merged.signal = signal
  } else {
    delete merged.signal
  }
  return merged
}

export function createGeminiClient(
  overrideKey?: string,
  options?: GeminiClientOptions
): GoogleGenAI {
  const apiKey = (overrideKey ?? getApiKey()).trim()
  if (!apiKey) {
    throw new Error(
      '尚未配置 GEMINI_API_KEY。请在右上角「设置」中填入从 Google AI Studio 获取的 API Key（支持使用 Google AI Ultra 月度赠送额度）。'
    )
  }
  const network = getNetworkProxyStatus(options?.proxyUrl)
  const rawProxyFetch = createProxyAwareFetch({
    proxyUrl: network.effectiveProxyUrl,
    connectTimeoutMs: options?.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
  })
  const customFetch: typeof fetch = (input, init) => {
    const liveSignal = mergeAbortSignals(
      activeFetchSignalStorage.getStore(),
      init?.signal,
      input instanceof Request ? input.signal : undefined
    )
    if (!liveSignal) {
      return rawProxyFetch(input, init)
    }
    return rawProxyFetch(input, { ...(init ?? {}), signal: liveSignal })
  }
  const ai = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      fetch: customFetch,
      ...(options?.timeoutMs ? { timeout: options.timeoutMs } : {}),
    },
  })

  const maxRetries = options?.maxRetries ?? 1
  const scheduler = options?.scheduler ?? geminiScheduler

  const origCreate = ai.interactions.create.bind(ai.interactions)
  ai.interactions.create = ((
    params: Parameters<typeof origCreate>[0],
    reqOpts?: Parameters<typeof origCreate>[1]
  ) => {
    const reqRecord = reqOpts as Record<string, unknown> | undefined
    const paramsRecord = params as unknown as Record<string, unknown>
    const lane = options?.lane ?? inferGeminiLane(paramsRecord)
    const effectiveSignal = mergeAbortSignals(
      reqOpts?.signal,
      options?.signal,
      getJobContext()?.signal
    )
    const isBackground = Boolean(paramsRecord?.background)

    return scheduler.enqueue(
      lane,
      async ({ signal }) => {
        if (!isBackground) {
          getJobContext()?.markItemCancellable(false)
        }
        const mergedOpts = buildSanitizedRequestOptions(maxRetries, reqRecord, signal)
        return activeFetchSignalStorage.run(signal, () => origCreate(params, mergedOpts))
      },
      {
        signal: effectiveSignal,
        priority: options?.priority,
      }
    )
  }) as typeof ai.interactions.create

  const origGet = ai.interactions.get.bind(ai.interactions)
  ai.interactions.get = ((
    id: Parameters<typeof origGet>[0],
    params?: Parameters<typeof origGet>[1],
    reqOpts?: Parameters<typeof origGet>[2]
  ) => {
    const reqRecord = reqOpts as Record<string, unknown> | undefined
    const effectiveSignal = mergeAbortSignals(
      reqOpts?.signal,
      options?.signal,
      getJobContext()?.signal
    )
    const mergedOpts = buildSanitizedRequestOptions(maxRetries, reqRecord, effectiveSignal)
    return activeFetchSignalStorage.run(effectiveSignal, () =>
      origGet(id, params as never, mergedOpts)
    )
  }) as typeof ai.interactions.get

  const origCancel = ai.interactions.cancel.bind(ai.interactions)
  ai.interactions.cancel = ((
    id: Parameters<typeof origCancel>[0],
    params?: Parameters<typeof origCancel>[1],
    reqOpts?: Parameters<typeof origCancel>[2]
  ) => {
    const reqRecord = reqOpts as Record<string, unknown> | undefined
    // Never merge the job's own AbortSignal into cancel(): cancel() runs precisely
    // after the job's AbortSignal has already been aborted.
    const cancelSignal = reqOpts?.signal ?? undefined
    const mergedOpts = buildSanitizedRequestOptions(maxRetries, reqRecord, cancelSignal)
    return activeFetchSignalStorage.run(cancelSignal, () =>
      origCancel(id, params as never, mergedOpts)
    )
  }) as typeof ai.interactions.cancel

  return ai
}

export function parseDataUrl(dataUrl: string): { data: string; mime_type: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
  if (match) {
    return { mime_type: match[1], data: match[2] }
  }
  return { mime_type: 'image/png', data: dataUrl }
}

export function toDataUrl(base64Data: string, mimeType = 'image/png'): string {
  return `data:${mimeType};base64,${base64Data}`
}

/**
 * Wrap multimodal content blocks in a v1-compliant `user_input` step array.
 */
export function toUserInput(parts: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return [{ type: 'user_input', content: parts }]
}

/**
 * Safely extract generated text from an Interaction response.
 */
export function extractTextFromInteraction(interaction: unknown): string {
  const anyInt = interaction as Record<string, unknown>
  if (typeof anyInt?.output_text === 'string' && anyInt.output_text.trim()) {
    return anyInt.output_text
  }
  const steps = Array.isArray(anyInt?.steps) ? anyInt.steps : []
  const chunks: string[] = []
  for (const step of steps) {
    const s = step as Record<string, unknown>
    if (s.type === 'model_output' && Array.isArray(s.content)) {
      for (const block of s.content) {
        const b = block as Record<string, unknown>
        if (b.type === 'text' && typeof b.text === 'string') {
          chunks.push(b.text)
        }
      }
    }
  }
  return chunks.join('\n').trim()
}

/**
 * Safely extract the last generated image from an Interaction response.
 */
export function extractImageFromInteraction(
  interaction: unknown
): { data: string; mimeType: string } | null {
  const anyInt = interaction as Record<string, unknown>
  const direct = anyInt?.output_image as { data?: string; mime_type?: string } | undefined
  if (direct?.data) {
    return { data: direct.data, mimeType: direct.mime_type || 'image/png' }
  }

  const steps = Array.isArray(anyInt?.steps) ? anyInt.steps : []
  let found: { data: string; mimeType: string } | null = null
  for (const step of steps) {
    const s = step as Record<string, unknown>
    if (s.type === 'model_output' && Array.isArray(s.content)) {
      for (const block of s.content) {
        const b = block as Record<string, unknown>
        if (b.type === 'image' && typeof b.data === 'string' && b.data.length > 0) {
          found = {
            data: b.data,
            mimeType: typeof b.mime_type === 'string' ? b.mime_type : 'image/png',
          }
        }
      }
    }
  }
  return found
}

/**
 * Safely extract ALL generated images in order from an Interaction response
 * (essential for Nano Banana 3 registered Layer Decomposition returning 3–6 PNG layers in one turn).
 */
export function extractAllImagesFromInteraction(
  interaction: unknown
): Array<{ data: string; mimeType: string; precedingText?: string }> {
  const anyInt = interaction as Record<string, unknown>
  const steps = Array.isArray(anyInt?.steps) ? anyInt.steps : []
  const images: Array<{ data: string; mimeType: string; precedingText?: string }> = []
  let lastText = ''

  for (const step of steps) {
    const s = step as Record<string, unknown>
    if (s.type === 'model_output' && Array.isArray(s.content)) {
      for (const block of s.content) {
        const b = block as Record<string, unknown>
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          lastText = b.text.trim()
        } else if (b.type === 'image' && typeof b.data === 'string' && b.data.length > 0) {
          images.push({
            data: b.data,
            mimeType: typeof b.mime_type === 'string' ? b.mime_type : 'image/png',
            precedingText: lastText || undefined,
          })
          lastText = ''
        }
      }
    }
  }

  if (images.length === 0) {
    const single = extractImageFromInteraction(interaction)
    if (single) images.push(single)
  }
  return images
}

/**
 * Safely extract the last generated video from an Interaction response.
 */
export function extractVideoFromInteraction(
  interaction: unknown
): { data: string; mimeType: string } | null {
  const anyInt = interaction as Record<string, unknown>
  const direct = anyInt?.output_video as { data?: string; mime_type?: string } | undefined
  if (direct?.data) {
    return { data: direct.data, mimeType: direct.mime_type || 'video/mp4' }
  }

  const steps = Array.isArray(anyInt?.steps) ? anyInt.steps : []
  let found: { data: string; mimeType: string } | null = null
  for (const step of steps) {
    const s = step as Record<string, unknown>
    if (s.type === 'model_output' && Array.isArray(s.content)) {
      for (const block of s.content) {
        const b = block as Record<string, unknown>
        if (b.type === 'video' && typeof b.data === 'string' && b.data.length > 0) {
          found = {
            data: b.data,
            mimeType: typeof b.mime_type === 'string' ? b.mime_type : 'video/mp4',
          }
        }
      }
    }
  }
  return found
}

export function formatGeminiError(err: unknown, overrideProxyUrl?: string): string {
  if (isGeminiCircuitOpenError(err)) {
    return err.message
  }
  if (isAbortError(err)) {
    return '任务已取消'
  }
  const msg = unwrapErrorChain(err)
  if (msg.includes('API_KEY_INVALID') || msg.includes('401') || msg.includes('403')) {
    return `Gemini API Key 鉴权失败（请检查 Key 是否正确，或在 Google AI Studio 确认已绑定计费账户并领取 Ultra 赠送额度）。原始信息：${msg}`
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('quota')) {
    return `触发 Gemini API 限流或配额不足（Nano Banana 3 / Omni 1.2 Flash 需要 Paid Tier；Ultra 会员可在 AI Studio 绑定预付计费并自动优先扣除每月赠送的 Google Cloud 额度）。原始信息：${msg}`
  }
  if (msg.includes('404') || msg.includes('not found')) {
    return `目标模型暂不可用或版本不匹配，请在设置中确认模型名。原始信息：${msg}`
  }
  if (
    msg.includes('PROXY_CONNECT_TIMEOUT') ||
    msg.includes('PROXY_CONNECT_FAILED') ||
    msg.includes('PROXY_CONNECTION_ERROR') ||
    msg.includes('CONNECT_TIMEOUT') ||
    msg.includes('NETWORK_ERROR') ||
    msg.includes('fetch failed') ||
    msg.includes('Unable to make request') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ENOTFOUND') ||
    msg.includes('UND_ERR_CONNECT_TIMEOUT')
  ) {
    let egress = '未知'
    try {
      egress = getNetworkProxyStatus(overrideProxyUrl).label
    } catch {
      egress = overrideProxyUrl || '未知'
    }
    return `无法连接 Gemini API（当前出口：${egress}；请检查网络或代理设置后重试）。详细信息：${msg}`
  }
  return msg
}

export interface GeminiBatchSucceededItem<T, R> {
  item: T
  index: number
  value: R
}

export interface GeminiBatchFailedItem<T> {
  item: T
  index: number
  error: unknown
  message: string
  isQuotaError: boolean
}

export interface GeminiBatchSkippedItem<T> {
  item: T
  index: number
}

export interface GeminiBatchResult<T, R> {
  succeeded: GeminiBatchSucceededItem<T, R>[]
  failed: GeminiBatchFailedItem<T>[]
  skipped: GeminiBatchSkippedItem<T>[]
  abortedByQuota: boolean
  abortReason?: string
}

/**
 * Batch runner backed by `Promise.allSettled`; process-wide concurrency caps and
 * per-lane 60s circuit breaking are enforced by `geminiScheduler`.
 */
export async function runGeminiBatch<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  _options?: { maxConcurrency?: number; abortOnQuota?: boolean }
): Promise<GeminiBatchResult<T, R>> {
  const succeeded: GeminiBatchSucceededItem<T, R>[] = []
  const failed: GeminiBatchFailedItem<T>[] = []
  const skipped: GeminiBatchSkippedItem<T>[] = []

  if (items.length === 0) {
    return { succeeded, failed, skipped, abortedByQuota: false }
  }

  let abortedByQuota = false
  let abortReason: string | undefined

  const settled = await Promise.allSettled(
    items.map((item, index) => Promise.resolve().then(() => worker(item, index)))
  )

  for (let index = 0; index < settled.length; index++) {
    const outcome = settled[index]
    const item = items[index]
    if (outcome.status === 'fulfilled') {
      succeeded.push({ item, index, value: outcome.value })
      continue
    }
    const err = outcome.reason
    if (isGeminiCircuitOpenError(err)) {
      skipped.push({ item, index })
      abortedByQuota = true
      if (!abortReason) {
        abortReason = formatGeminiError(err)
      }
      continue
    }
    const isQuotaError = isGeminiQuotaOrCapacityError(err)
    const message = formatGeminiError(err)
    failed.push({ item, index, error: err, message, isQuotaError })
    if (isQuotaError && !abortedByQuota) {
      abortedByQuota = true
      abortReason = message
    }
  }

  return {
    succeeded,
    failed,
    skipped,
    abortedByQuota,
    abortReason,
  }
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(createAbortError(signal))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Retry wrapper for transient server/socket errors when calling Gemini API.
 * Skips redundant retries on aborts, open circuits, deterministic local connect failures,
 * and 429 quota exhaustion so unreachable/throttled calls fail fast.
 */
export async function withGeminiRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 1,
  signal?: AbortSignal
): Promise<T> {
  const effectiveSignal = mergeAbortSignals(signal, getJobContext()?.signal)
  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (effectiveSignal?.aborted) {
      throw createAbortError(effectiveSignal)
    }
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      if (effectiveSignal?.aborted || isAbortError(err) || isGeminiCircuitOpenError(err)) {
        throw err
      }
      const msg = unwrapErrorChain(err)
      const nonRetryableLocalNet =
        msg.includes('ECONNREFUSED') ||
        msg.includes('PROXY_CONNECT_TIMEOUT') ||
        msg.includes('PROXY_CONNECT_FAILED') ||
        msg.includes('PROXY_CONNECTION_ERROR') ||
        msg.includes('CONNECT_TIMEOUT') ||
        msg.includes('ENOTFOUND') ||
        msg.includes('429') ||
        msg.includes('RESOURCE_EXHAUSTED')
      const transient =
        !nonRetryableLocalNet &&
        (msg.includes('ECONNRESET') ||
          msg.includes('503') ||
          msg.includes('500') ||
          msg.includes('502'))
      if (!transient || attempt === maxRetries) {
        throw err
      }
      await sleepWithSignal(1500 * (attempt + 1), effectiveSignal)
    }
  }
  throw lastErr
}

export interface PendingInteractionRecord {
  key: string
  interactionId: string
  model: string
  label?: string
  createdAt: number
}

export interface BackgroundInteractionClient {
  interactions: {
    create: (params: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>
    get: (
      id: string,
      params?: Record<string, unknown> | null,
      options?: Record<string, unknown>
    ) => Promise<unknown>
    cancel?: (
      id: string,
      params?: Record<string, unknown> | null,
      options?: Record<string, unknown>
    ) => Promise<unknown>
  }
}

export interface RunBackgroundInteractionOptions {
  /** Optional explicit dedupe/resume key (legacy hash cache); defaults to SHA-256 of payload */
  resumeKey?: string
  /** Stable per-item call label used for JobContext $0 resume (e.g. "image", "drift-retry") */
  callLabel?: string
  /** Human-readable log label (e.g. "scene:layer_1", "walk:omni:E") */
  label?: string
  /** Explicit scheduler lane; defaults to inferGeminiLane(createParams) */
  lane?: GeminiLane
  /** Queue priority (higher runs sooner) */
  priority?: number
  /** AbortSignal merged with getJobContext()?.signal */
  signal?: AbortSignal
  /** Custom scheduler instance (defaults to process-wide geminiScheduler) */
  scheduler?: GeminiScheduler
  /** Initial polling delay in ms (default 2000ms) */
  pollIntervalMs?: number
  /** Maximum total polling wait time in ms (default 600_000ms = 10 min) */
  maxWaitMs?: number
  /** Consecutive transient poll errors tolerated before giving up (default 8) */
  maxPollErrors?: number
  /** Override legacy disk cache directory (useful for isolated tests) */
  cacheDir?: string
  /** TTL in ms for persisted pending interaction IDs (default 30 min) */
  ttlMs?: number
}

export function computeInteractionResumeKey(createParams: Record<string, unknown>): string {
  const hash = crypto.createHash('sha256')
  const stableSubset = {
    model: createParams.model ?? '',
    input: createParams.input ?? null,
    response_format: createParams.response_format ?? null,
    response_modalities: createParams.response_modalities ?? null,
    generation_config: createParams.generation_config ?? null,
    system_instruction: createParams.system_instruction ?? null,
    previous_interaction_id: createParams.previous_interaction_id ?? null,
  }
  hash.update(JSON.stringify(stableSubset))
  return hash.digest('hex').slice(0, 24)
}

function getPendingRecordPath(cacheDir: string, key: string): string {
  const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
  return path.join(cacheDir, `${safeKey}.json`)
}

function readPendingRecord(
  cacheDir: string,
  key: string,
  ttlMs: number
): PendingInteractionRecord | null {
  const filePath = getPendingRecordPath(cacheDir, key)
  try {
    if (!fs.existsSync(filePath)) return null
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PendingInteractionRecord>
    if (!raw.interactionId || typeof raw.createdAt !== 'number') {
      fs.unlinkSync(filePath)
      return null
    }
    if (Date.now() - raw.createdAt > ttlMs) {
      fs.unlinkSync(filePath)
      return null
    }
    return {
      key: raw.key || key,
      interactionId: raw.interactionId,
      model: raw.model || '',
      label: raw.label,
      createdAt: raw.createdAt,
    }
  } catch {
    return null
  }
}

function writePendingRecord(cacheDir: string, record: PendingInteractionRecord): void {
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
    const filePath = getPendingRecordPath(cacheDir, record.key)
    const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`
    fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2) + '\n', 'utf8')
    fs.renameSync(tmpPath, filePath)
  } catch {
    // Cache persistence is best-effort and must never fail generation
  }
}

function deletePendingRecord(cacheDir: string, key: string): void {
  const filePath = getPendingRecordPath(cacheDir, key)
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup races
  }
}

function getInteractionStatus(interaction: unknown): string {
  const s = (interaction as { status?: unknown } | null)?.status
  return typeof s === 'string' ? s.toLowerCase() : ''
}

function getInteractionId(interaction: unknown): string {
  const id = (interaction as { id?: unknown } | null)?.id
  return typeof id === 'string' ? id : ''
}

function isTerminalFailureStatus(status: string): boolean {
  return (
    status === 'failed' ||
    status === 'cancelled' ||
    status === 'canceled' ||
    status === 'budget_exceeded' ||
    status === 'incomplete'
  )
}

function isPendingStatus(status: string): boolean {
  return status === 'in_progress' || status === 'queued' || status === 'pending'
}

function isBackgroundUnsupportedError(err: unknown): boolean {
  const msg = unwrapErrorChain(err).toLowerCase()
  return (
    (msg.includes('400') || msg.includes('invalid_argument') || msg.includes('invalid argument')) &&
    (msg.includes('background') || msg.includes('store must be true'))
  )
}

function formatInteractionTerminalError(interaction: unknown, label?: string): string {
  const anyInt = interaction as {
    status?: string
    error?: { message?: string; code?: unknown }
    errors?: Array<{ message?: string; code?: unknown }>
  }
  const status = anyInt?.status || 'failed'
  const firstErr =
    Array.isArray(anyInt?.errors) && anyInt.errors.length > 0 ? anyInt.errors[0] : anyInt?.error
  const codePart = firstErr?.code ? `[${String(firstErr.code)}] ` : ''
  const msgPart = firstErr?.message ? String(firstErr.message) : ''
  const detail = codePart || msgPart ? `：${codePart}${msgPart}` : ''
  return `${label ? `[${label}] ` : ''}Gemini 后台任务终止（status=${status}）${detail}`
}

async function cancelRemoteInteraction(
  ai: BackgroundInteractionClient,
  interactionId: string,
  label?: string
): Promise<void> {
  if (!interactionId || typeof ai.interactions.cancel !== 'function') return
  try {
    const cancelSignal = AbortSignal.timeout(REMOTE_CANCEL_TIMEOUT_MS)
    const res = await ai.interactions.cancel(interactionId, null, { signal: cancelSignal })
    const status = getInteractionStatus(res) || 'cancelled'
    console.log(
      `[GeminiAsync] Cancelled remote interaction ${interactionId}${label ? ` (${label})` : ''} (status=${status})`
    )
  } catch (cancelErr) {
    console.warn(
      `[GeminiAsync] Failed to cancel remote interaction ${interactionId}${label ? ` (${label})` : ''}: ${unwrapErrorChain(cancelErr)}`
    )
  }
}

async function tryResumeExistingInteraction(
  ai: BackgroundInteractionClient,
  existingId: string,
  label: string | undefined,
  signal: AbortSignal | undefined
): Promise<
  | { kind: 'completed'; interaction: unknown }
  | { kind: 'pending'; interactionId: string }
  | { kind: 'discard' }
> {
  if (signal?.aborted) {
    throw createAbortError(signal)
  }
  try {
    const resumed = await ai.interactions.get(
      existingId,
      null,
      signal ? { signal } : undefined
    )
    const status = getInteractionStatus(resumed)
    if (signal?.aborted) {
      if (isPendingStatus(status)) {
        await cancelRemoteInteraction(ai, existingId, label)
      }
      throw createAbortError(signal)
    }
    if (status === 'completed' || (!isPendingStatus(status) && !isTerminalFailureStatus(status))) {
      console.log(
        `[GeminiAsync] Resumed completed interaction ${existingId}${label ? ` (${label})` : ''} at $0`
      )
      return { kind: 'completed', interaction: resumed }
    }
    if (isPendingStatus(status)) {
      console.log(
        `[GeminiAsync] Resuming in-progress interaction ${existingId}${label ? ` (${label})` : ''}`
      )
      return { kind: 'pending', interactionId: existingId }
    }
    return { kind: 'discard' }
  } catch (resumeErr) {
    if (signal?.aborted || isAbortError(resumeErr)) {
      await cancelRemoteInteraction(ai, existingId, label)
      throw createAbortError(signal)
    }
    const msg = unwrapErrorChain(resumeErr).toLowerCase()
    if (
      msg.includes('404') ||
      msg.includes('not found') ||
      msg.includes('400') ||
      msg.includes('expired')
    ) {
      return { kind: 'discard' }
    }
    // Transient network glitch while probing — keep ID and let the poll loop retry
    return { kind: 'pending', interactionId: existingId }
  }
}

/**
 * Submit a slow Gemini Interaction in `background: true` mode and poll `interactions.get(id)`
 * until completion:
 * - Scheduled through `geminiScheduler` (per-lane concurrency + 60s circuit breaker).
 * - Supports $0 resume via `jobContext.getRecordedInteraction(callLabel)` (and legacy hash disk cache).
 * - Persists new `interactionId` immediately via `await jobContext.recordInteraction(callLabel, id)`.
 * - Interrupts polling immediately on AbortSignal and invokes remote `ai.interactions.cancel(id)`.
 */
export async function runBackgroundInteraction(
  ai: BackgroundInteractionClient,
  createParams: Record<string, unknown>,
  options?: RunBackgroundInteractionOptions
): Promise<unknown> {
  const jobContext = getJobContext()
  const effectiveSignal = mergeAbortSignals(options?.signal, jobContext?.signal)
  if (effectiveSignal?.aborted) {
    throw createAbortError(effectiveSignal)
  }

  const scheduler = options?.scheduler ?? geminiScheduler
  const lane = options?.lane ?? inferGeminiLane(createParams)
  const label = options?.label ?? options?.callLabel
  const effectiveCallLabel = options?.callLabel ?? options?.label
  // When running inside a JobContext with an explicit callLabel, jobContext is the
  // sole resume store and we avoid touching the legacy `.cache/pending_interactions/` dir.
  const useLegacyDiskCache = !(jobContext && options?.callLabel)
  const cacheDir = options?.cacheDir ?? DEFAULT_PENDING_INTERACTIONS_DIR
  const ttlMs = options?.ttlMs ?? PENDING_INTERACTION_TTL_MS
  const pollIntervalMs = Math.max(50, options?.pollIntervalMs ?? 2000)
  const maxWaitMs = Math.max(1000, options?.maxWaitMs ?? 600_000)
  const maxPollErrors = Math.max(1, options?.maxPollErrors ?? 8)
  const resumeKey = options?.resumeKey ?? computeInteractionResumeKey(createParams)

  let resumedPendingId = ''

  // 1A) Try $0 resume from JobContext recorded interactionId (highest priority)
  const recordedId =
    jobContext && effectiveCallLabel
      ? jobContext.getRecordedInteraction(effectiveCallLabel)
      : undefined
  if (recordedId) {
    const probe = await tryResumeExistingInteraction(ai, recordedId, label, effectiveSignal)
    if (probe.kind === 'completed') {
      if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
      return probe.interaction
    }
    if (probe.kind === 'pending') {
      resumedPendingId = probe.interactionId
    }
  }

  // 1B) Fallback to legacy disk cache when not resumed via JobContext
  if (!resumedPendingId && useLegacyDiskCache) {
    const existing = readPendingRecord(cacheDir, resumeKey, ttlMs)
    if (existing) {
      const probe = await tryResumeExistingInteraction(
        ai,
        existing.interactionId,
        label,
        effectiveSignal
      )
      if (probe.kind === 'completed') {
        deletePendingRecord(cacheDir, resumeKey)
        return probe.interaction
      }
      if (probe.kind === 'pending') {
        resumedPendingId = probe.interactionId
      } else {
        deletePendingRecord(cacheDir, resumeKey)
      }
    }
  }

  return scheduler.enqueue(
    lane,
    async ({ signal }) => {
      const activeSignal = signal ?? effectiveSignal
      let interactionId = resumedPendingId
      let cancellableMarked = false
      const setCancellable = (value: boolean) => {
        if (cancellableMarked === value) return
        cancellableMarked = value
        jobContext?.markItemCancellable(value)
      }

      try {
        // 2) Submit a new background interaction if we are not resuming one
        if (!interactionId) {
          if (activeSignal?.aborted) {
            throw createAbortError(activeSignal)
          }
          const bgParams: Record<string, unknown> = {
            ...createParams,
            background: true,
            store: true,
          }
          let interaction: unknown
          try {
            interaction = await withGeminiRetry(
              () =>
                ai.interactions.create(
                  bgParams,
                  activeSignal ? { signal: activeSignal } : undefined
                ),
              1,
              activeSignal
            )
          } catch (submitErr) {
            if (activeSignal?.aborted || isAbortError(submitErr)) {
              throw createAbortError(activeSignal)
            }
            if (isBackgroundUnsupportedError(submitErr)) {
              console.warn(
                `[GeminiAsync] background=true unsupported for ${String(createParams.model || 'model')}, falling back to foreground`
              )
              setCancellable(false)
              const fgInteraction = await withGeminiRetry(
                () =>
                  ai.interactions.create(
                    createParams,
                    activeSignal ? { signal: activeSignal } : undefined
                  ),
                1,
                activeSignal
              )
              if (activeSignal?.aborted) {
                throw createAbortError(activeSignal)
              }
              return fgInteraction
            }
            throw submitErr
          }

          const createdId = getInteractionId(interaction)
          const status = getInteractionStatus(interaction)
          if (createdId && jobContext && effectiveCallLabel) {
            await jobContext.recordInteraction(effectiveCallLabel, createdId)
          }
          if (status === 'completed') {
            if (activeSignal?.aborted) {
              throw createAbortError(activeSignal)
            }
            return interaction
          }
          if (isTerminalFailureStatus(status)) {
            throw new Error(formatInteractionTerminalError(interaction, label))
          }
          interactionId = createdId
          if (!interactionId || !isPendingStatus(status)) {
            if (activeSignal?.aborted) {
              throw createAbortError(activeSignal)
            }
            return interaction
          }

          if (typeof ai.interactions.cancel === 'function') {
            setCancellable(true)
          }

          if (activeSignal?.aborted) {
            await cancelRemoteInteraction(ai, interactionId, label)
            throw createAbortError(activeSignal)
          }

          if (useLegacyDiskCache) {
            writePendingRecord(cacheDir, {
              key: resumeKey,
              interactionId,
              model: String(createParams.model || ''),
              label,
              createdAt: Date.now(),
            })
          }
        } else if (typeof ai.interactions.cancel === 'function') {
          setCancellable(true)
        }

        // 3) Poll until completed / failed / aborted / timeout
        const startedAt = Date.now()
        let consecutivePollErrors = 0
        let pollCount = 0

        while (Date.now() - startedAt < maxWaitMs) {
          if (activeSignal?.aborted) {
            await cancelRemoteInteraction(ai, interactionId, label)
            if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
            throw createAbortError(activeSignal)
          }

          const waitMs =
            pollCount < 3 ? pollIntervalMs : Math.min(pollIntervalMs * 2, 5000)
          try {
            await sleepWithSignal(waitMs, activeSignal)
          } catch (sleepErr) {
            if (activeSignal?.aborted || isAbortError(sleepErr)) {
              await cancelRemoteInteraction(ai, interactionId, label)
              if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
              throw createAbortError(activeSignal)
            }
            throw sleepErr
          }
          pollCount++

          let current: unknown
          try {
            current = await ai.interactions.get(
              interactionId,
              null,
              activeSignal ? { signal: activeSignal } : undefined
            )
            consecutivePollErrors = 0
          } catch (pollErr) {
            if (activeSignal?.aborted || isAbortError(pollErr)) {
              await cancelRemoteInteraction(ai, interactionId, label)
              if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
              throw createAbortError(activeSignal)
            }
            const msg = unwrapErrorChain(pollErr).toLowerCase()
            if (
              msg.includes('401') ||
              msg.includes('403') ||
              msg.includes('404') ||
              msg.includes('not found') ||
              msg.includes('api_key_invalid')
            ) {
              if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
              throw pollErr
            }
            consecutivePollErrors++
            if (consecutivePollErrors >= maxPollErrors) {
              throw pollErr
            }
            continue
          }

          // L-023: Keep terminal status checks outside the interactions.get() try/catch
          // so terminal failures are never swallowed as transient poll errors.
          const status = getInteractionStatus(current)
          if (activeSignal?.aborted) {
            if (isPendingStatus(status)) {
              await cancelRemoteInteraction(ai, interactionId, label)
            }
            if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
            throw createAbortError(activeSignal)
          }
          if (status === 'completed') {
            if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
            return current
          }
          if (isTerminalFailureStatus(status)) {
            if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
            throw new Error(formatInteractionTerminalError(current, label))
          }
          if (!isPendingStatus(status)) {
            if (useLegacyDiskCache) deletePendingRecord(cacheDir, resumeKey)
            return current
          }

          const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
          jobContext?.reportProgress(
            `${label ? `${label} · ` : ''}等待 Gemini 生成中（${elapsedSec}s）`
          )
        }

        throw new Error(
          `${label ? `[${label}] ` : ''}Gemini 后台任务轮询超时（interaction=${interactionId}，可稍后重试以 $0 续传结果）`
        )
      } finally {
        if (cancellableMarked) {
          setCancellable(false)
        }
      }
    },
    {
      signal: effectiveSignal,
      priority: options?.priority,
    }
  )
}

export interface CallGeminiOptions {
  /** Scheduler lane; inferred automatically from params when omitted */
  lane?: GeminiLane
  /** Human-readable label and default JobContext callLabel when background=true */
  label?: string
  /** Explicit per-item callLabel for JobContext $0 resume; defaults to `label` */
  callLabel?: string
  /** Submit as background interaction (with polling, remote cancel, and $0 resume) */
  background?: boolean
  /** AbortSignal merged with getJobContext()?.signal */
  signal?: AbortSignal
  /** Scheduler queue priority (higher runs sooner) */
  priority?: number
  /** Optional injected client (defaults to createGeminiClient(...)) */
  client?: GoogleGenAI | BackgroundInteractionClient
  /** Optional API key override when creating client */
  apiKey?: string
  /** Optional proxy URL override when creating client */
  proxyUrl?: string
  /** Retry attempts for 5XX / connection errors (default 1) */
  maxRetries?: number
  connectTimeoutMs?: number
  timeoutMs?: number
  /** Optional custom scheduler instance */
  scheduler?: GeminiScheduler
  pollIntervalMs?: number
  maxWaitMs?: number
  maxPollErrors?: number
}

/**
 * Unified Gemini Interactions entry point supporting foreground and background modes,
 * per-lane scheduling, circuit breaking, AbortSignal propagation, and JobContext $0 resume.
 */
export async function callGemini(
  params: Record<string, unknown>,
  options?: CallGeminiOptions
): Promise<unknown> {
  const lane = options?.lane ?? inferGeminiLane(params)
  const scheduler = options?.scheduler ?? geminiScheduler
  const effectiveSignal = mergeAbortSignals(options?.signal, getJobContext()?.signal)
  const maxRetries = options?.maxRetries ?? 1
  const ai =
    options?.client ??
    createGeminiClient(options?.apiKey, {
      proxyUrl: options?.proxyUrl,
      maxRetries,
      connectTimeoutMs: options?.connectTimeoutMs,
      timeoutMs: options?.timeoutMs,
      lane,
      scheduler,
      signal: effectiveSignal,
      priority: options?.priority,
    })

  if (options?.background) {
    return runBackgroundInteraction(ai as BackgroundInteractionClient, params, {
      lane,
      label: options.label,
      callLabel: options.callLabel ?? options.label,
      signal: effectiveSignal,
      priority: options.priority,
      scheduler,
      pollIntervalMs: options.pollIntervalMs,
      maxWaitMs: options.maxWaitMs,
      maxPollErrors: options.maxPollErrors,
    })
  }

  return scheduler.enqueue(
    lane,
    async ({ signal }) => {
      getJobContext()?.markItemCancellable(false)
      const result = await withGeminiRetry(
        () =>
          (ai as BackgroundInteractionClient).interactions.create(
            params,
            signal ? { signal } : undefined
          ),
        maxRetries,
        signal
      )
      if (signal?.aborted) {
        throw createAbortError(signal)
      }
      return result
    },
    {
      signal: effectiveSignal,
      priority: options?.priority,
    }
  )
}

export async function testGeminiConnection(
  apiKey: string,
  textModel: string,
  overrideProxyUrl?: string
): Promise<{ ok: boolean; reply: string; latencyMs: number; egressLabel: string }> {
  const started = Date.now()
  const network = getNetworkProxyStatus(overrideProxyUrl)
  const ai = createGeminiClient(apiKey, {
    proxyUrl: overrideProxyUrl,
    maxRetries: 0,
    connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
  })
  const interaction = await ai.interactions.create({
    model: textModel,
    input: 'Reply with exactly: PIXELFORGE_OK',
    store: false,
  })
  const reply = extractTextFromInteraction(interaction)
  return {
    ok: true,
    reply: reply || 'Connected',
    latencyMs: Date.now() - started,
    egressLabel: network.label,
  }
}
