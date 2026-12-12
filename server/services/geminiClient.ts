import { AsyncLocalStorage } from 'node:async_hooks'
import { GoogleGenAI, type GoogleGenAIRequestOptions, type RetryConfig } from '@google/genai'
import {
  jobScopeKey,
  type BillingEntryStatus,
  type GeminiLane,
} from '../../shared/jobs.js'
import {
  calculateUsageCostUsd,
  estimateImageUnitUsd,
  estimateSvgLayeringUnitUsd,
  estimateTextCallFallbackUsd,
  estimateVideoUnitUsd,
  getGeminiModelRate,
  roundMicroUsd,
  type GeminiInteractionUsage,
  type Nb3ThinkingLevel,
  type PricingImageSize,
  type PricingVideoResolution,
  type TextThinkingLevel,
} from '../../shared/pricing.js'
import {
  getApiKey,
  getNetworkProxyStatus,
  getTextThinkingLevel,
  maskProxyUrl,
  redactSensitiveText,
} from '../config.js'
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
import { billingStore, type BillingStore } from '../storage/billingStore.js'
import { createProxyAwareFetch, DEFAULT_CONNECT_TIMEOUT_MS } from './proxyFetch.js'

export {
  GeminiCircuitOpenError,
  isGeminiCircuitOpenError,
  isGeminiQuotaOrCapacityError,
}

const REMOTE_CANCEL_TIMEOUT_MS = 10_000
const REMOTE_PROBE_TIMEOUT_MS = 5_000
const REMOTE_PENDING_CANCEL_PROBE_DELAY_MS = 1_500
/** Internal symbol exposing an unbound `interactions.get` that never merges the job's AbortSignal. */
const RAW_PROBE_GET = Symbol('pixelforge.rawProbeGet')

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
      '尚未配置 GEMINI_API_KEY。请在左下角「设置」中填入从 Google AI Studio 获取的 API Key（支持使用 Google AI Ultra 月度赠送额度）。'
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

  const explicitMaxRetries = options?.maxRetries
  const defaultPollRetries = Math.max(1, explicitMaxRetries ?? 1)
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
    // Non-idempotent POST /interactions for paid media/background calls must NOT auto-retry by default
    // (otherwise a proxy timeout after Google accepts attempt #1 silently creates a second paid interaction).
    const createMaxRetries =
      explicitMaxRetries !== undefined
        ? explicitMaxRetries
        : isBackground || lane === 'image' || lane === 'video'
          ? 0
          : 1

    return scheduler.enqueue(
      lane,
      async ({ signal }) => {
        if (!isBackground) {
          getJobContext()?.markItemCancellable(false)
        }
        const mergedOpts = buildSanitizedRequestOptions(createMaxRetries, reqRecord, signal)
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
    const mergedOpts = buildSanitizedRequestOptions(defaultPollRetries, reqRecord, effectiveSignal)
    return activeFetchSignalStorage.run(effectiveSignal, () =>
      origGet(id, params as never, mergedOpts)
    )
  }) as typeof ai.interactions.get

  // Attach an unbound probe helper so post-cancel / post-timeout billing probes can still query
  // `interactions.get` even after the job's own AbortSignal has already been aborted.
  Object.defineProperty(ai.interactions, RAW_PROBE_GET, {
    value: (
      id: Parameters<typeof origGet>[0],
      params?: Parameters<typeof origGet>[1],
      reqOpts?: Parameters<typeof origGet>[2]
    ) => {
      const reqRecord = reqOpts as Record<string, unknown> | undefined
      const probeSignal = reqOpts?.signal ?? undefined
      const mergedOpts = buildSanitizedRequestOptions(defaultPollRetries, reqRecord, probeSignal)
      return activeFetchSignalStorage.run(probeSignal, () =>
        origGet(id, params as never, mergedOpts)
      )
    },
    enumerable: false,
    configurable: true,
  })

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
    const mergedOpts = buildSanitizedRequestOptions(defaultPollRetries, reqRecord, cancelSignal)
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

export function extractUsageFromInteraction(interaction: unknown): {
  total_input_tokens?: number
  total_output_tokens?: number
  total_thought_tokens?: number
  total_cached_tokens?: number
} | null {
  const anyInt = interaction as Record<string, unknown> | null | undefined
  const raw = anyInt?.usage
  if (!raw || typeof raw !== 'object') return null
  return raw as {
    total_input_tokens?: number
    total_output_tokens?: number
    total_thought_tokens?: number
    total_cached_tokens?: number
  }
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

function formatRawGeminiError(err: unknown, overrideProxyUrl?: string): string {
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
      egress = overrideProxyUrl ? maskProxyUrl(overrideProxyUrl) : '未知'
    }
    return `无法连接 Gemini API（当前出口：${egress}；请检查网络或代理设置后重试）。详细信息：${msg}`
  }
  return msg
}

export function formatGeminiError(err: unknown, overrideProxyUrl?: string): string {
  return redactSensitiveText(formatRawGeminiError(err, overrideProxyUrl))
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
  worker: (item: T, index: number) => Promise<R>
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
  /** Inner withGeminiRetry attempts on submit (default 0; SDK retries already handle 5XX). */
  maxRetries?: number
  /** Optional custom BillingStore (defaults to process-wide persistent billingStore) */
  billingStore?: BillingStore
}

function normalizeBillingStatus(rawStatus: string): BillingEntryStatus {
  const s = rawStatus.toLowerCase()
  if (s === 'failed' || s === 'budget_exceeded') return 'failed'
  if (s === 'cancelled' || s === 'canceled') return 'cancelled'
  if (s === 'incomplete') return 'incomplete'
  return 'completed'
}

function summarizeInputForFallback(input: unknown): {
  imageCount: number
  videoCount: number
  promptChars: number
  hasDualImageOutputHint: boolean
} {
  if (typeof input === 'string') {
    return {
      imageCount: 0,
      videoCount: 0,
      promptChars: input.length,
      hasDualImageOutputHint: /\b(two|2)\s+(separate\s+)?(images|outputs)\b/i.test(input),
    }
  }
  let imageCount = 0
  let videoCount = 0
  let promptChars = 0
  let hasDualImageOutputHint = false
  const walk = (node: unknown, depth: number) => {
    if (!node || depth > 4) return
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>
      if (rec.type === 'image') imageCount++
      if (rec.type === 'video') videoCount++
      if (rec.type === 'text' && typeof rec.text === 'string') {
        promptChars += rec.text.length
        if (/\b(two|2)\s+(separate\s+)?(images|outputs)\b/i.test(rec.text)) {
          hasDualImageOutputHint = true
        }
      }
      if (Array.isArray(rec.content)) walk(rec.content, depth + 1)
    }
  }
  walk(input, 0)
  return { imageCount, videoCount, promptChars, hasDualImageOutputHint }
}

function computeFallbackCostForParams(
  model: string,
  lane: GeminiLane,
  createParams: Record<string, unknown>
): number {
  const genCfg = createParams.generation_config as Record<string, unknown> | undefined
  const imgCfg = genCfg?.image_config as Record<string, unknown> | undefined
  const respFmt = createParams.response_format as Record<string, unknown> | undefined
  const thinkingRaw = typeof genCfg?.thinking_level === 'string' ? genCfg.thinking_level : undefined
  const { imageCount, videoCount, promptChars, hasDualImageOutputHint } =
    summarizeInputForFallback(createParams.input)

  if (lane === 'image') {
    const rawSize = typeof respFmt?.image_size === 'string' ? respFmt.image_size : '1K'
    const size: PricingImageSize =
      rawSize === '512' || rawSize === '1K' || rawSize === '2K' || rawSize === '4K' || rawSize === '8K'
        ? rawSize
        : '1K'
    if (imgCfg?.task === 'svg_layering') {
      return estimateSvgLayeringUnitUsd(size === '4K' ? '4K' : size === '2K' ? '2K' : '1K')
    }
    const nb3Thinking: Nb3ThinkingLevel =
      thinkingRaw === 'minimal' || thinkingRaw === 'high' ? thinkingRaw : 'medium'
    // Multi-turn edits carry at least 1 prior-turn image in server context via `previous_interaction_id`
    const effectiveInputImages = createParams.previous_interaction_id
      ? Math.max(1, imageCount)
      : imageCount
    const baseUsd = estimateImageUnitUsd(size, {
      thinkingLevel: nb3Thinking,
      inputImageCount: effectiveInputImages,
      promptChars,
    })
    if (hasDualImageOutputHint) {
      const extraImageOnly = estimateImageUnitUsd(size, {
        thinkingLevel: 'minimal',
        inputImageCount: 0,
        promptChars: 0,
      })
      return roundMicroUsd(baseUsd + extraImageOnly)
    }
    return baseUsd
  }

  if (lane === 'video') {
    const rawRes = typeof respFmt?.resolution === 'string' ? respFmt.resolution : '720p'
    const res: PricingVideoResolution =
      rawRes === '360p' || rawRes === '1080p' ? rawRes : '720p'
    const rawDur = typeof respFmt?.duration === 'string' ? parseFloat(respFmt.duration) : 3
    const dur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 3
    return estimateVideoUnitUsd(res, dur, {
      multiViewRef: imageCount >= 2,
      motionTemplate: videoCount >= 1,
      heroAttackRef: imageCount >= 3,
    })
  }

  const rateDefault = getGeminiModelRate(model).apiDefaultThinking
  const defaultThinking: TextThinkingLevel =
    rateDefault === 'minimal' ||
    rateDefault === 'low' ||
    rateDefault === 'medium' ||
    rateDefault === 'high'
      ? rateDefault
      : 'high'
  const textThinking: TextThinkingLevel =
    thinkingRaw === 'minimal' ||
    thinkingRaw === 'low' ||
    thinkingRaw === 'medium' ||
    thinkingRaw === 'high'
      ? thinkingRaw
      : defaultThinking
  return estimateTextCallFallbackUsd({
    model,
    thinkingLevel: textThinking,
    imageCount,
    promptChars,
  })
}

/**
 * Extract exact USD cost from an interaction's `usage` payload, falling back to `fallbackUsd`
 * only when `usage` is absent.
 */
export function extractInteractionCostUsd(
  model: string,
  interaction: unknown,
  fallbackUsd: number,
  lane?: GeminiLane
): number {
  const anyInt = interaction as {
    model?: unknown
    usage?: GeminiInteractionUsage | null
  } | null
  const resolvedModel =
    typeof anyInt?.model === 'string' && anyInt.model.trim() ? anyInt.model : model
  const calc = calculateUsageCostUsd(resolvedModel, anyInt?.usage, lane ? { lane } : undefined)
  return calc ? calc.costUsd : roundMicroUsd(fallbackUsd)
}

function recordInteractionBilling(params: {
  interaction: unknown
  createParams: Record<string, unknown>
  lane: GeminiLane
  label?: string
  statusOverride?: BillingEntryStatus
  storeOverride?: BillingStore
  skipJobContext?: boolean
}): number {
  const anyInt = params.interaction as {
    id?: unknown
    model?: unknown
    status?: unknown
    usage?: GeminiInteractionUsage | null
  } | null
  if (!anyInt || typeof anyInt !== 'object') return 0

  const interactionId = getInteractionId(anyInt) || undefined
  const model =
    typeof anyInt.model === 'string' && anyInt.model.trim()
      ? anyInt.model.trim()
      : String(params.createParams.model || 'gemini-4-hydrogen')
  const rawStatus =
    params.statusOverride ??
    (typeof anyInt.status === 'string' && anyInt.status ? anyInt.status : 'completed')
  const status = normalizeBillingStatus(rawStatus)

  const usageCalc = calculateUsageCostUsd(model, anyInt.usage, { lane: params.lane })
  let costSource: 'usage' | 'estimate' = 'usage'
  let costUsd = 0
  let breakdown = { inputUsd: 0, outputMediaUsd: 0, outputTextUsd: 0, thoughtUsd: 0 }
  let tokens = {
    input: 0,
    cached: 0,
    outputImage: 0,
    outputVideo: 0,
    outputText: 0,
    thought: 0,
    total: 0,
  }

  if (usageCalc) {
    costUsd = usageCalc.costUsd
    breakdown = usageCalc.breakdown
    tokens = usageCalc.tokens
  } else if (status === 'completed') {
    costSource = 'estimate'
    costUsd = computeFallbackCostForParams(model, params.lane, params.createParams)
    if (params.lane === 'image' || params.lane === 'video') {
      breakdown.outputMediaUsd = costUsd
    } else {
      breakdown.outputTextUsd = costUsd
    }
  } else {
    // Failed / cancelled with zero or null usage: Google did not bill tokens
    return 0
  }

  // Record every verified usage call (even ultra-low-cost Flash-Lite calls with tokens > 0);
  // only skip zero-cost estimates.
  if (!usageCalc && costUsd <= 0) return 0
  if (usageCalc && tokens.total <= 0 && costUsd <= 0) return 0

  const ctx = params.skipJobContext ? undefined : getJobContext()
  const scopeKey = ctx ? jobScopeKey(ctx.scope) : 'system'
  const store = params.storeOverride ?? billingStore

  const { recorded, deltaCostUsd, entry } = store.record({
    interactionId,
    model,
    lane: params.lane,
    label: params.label || model,
    scopeKey,
    ...(ctx?.jobId ? { jobId: ctx.jobId } : {}),
    ...(ctx?.itemKey ? { itemKey: ctx.itemKey } : {}),
    status,
    costSource,
    costUsd,
    breakdown,
    tokens,
  })

  if (recorded && deltaCostUsd > 0 && ctx) {
    ctx.recordCost(deltaCostUsd, { allowAfterCancel: true })
  }

  return entry.costUsd
}

function getInteractionStatus(interaction: unknown): string {
  const s = (interaction as { status?: unknown } | null)?.status
  return typeof s === 'string' ? s.toLowerCase() : ''
}

export function getInteractionId(interaction: unknown): string {
  const id = (interaction as { id?: unknown } | null)?.id
  return typeof id === 'string' ? id : ''
}

export function parseJsonObjectSafe(
  rawText: string,
  contextLabel: string
): Record<string, unknown> {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  if (!cleaned) {
    throw new Error(`${contextLabel}失败：模型未返回 JSON 内容。`)
  }
  const tryParse = (text: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
      return null
    } catch {
      return null
    }
  }
  const direct = tryParse(cleaned)
  if (direct) return direct

  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const extracted = tryParse(cleaned.slice(firstBrace, lastBrace + 1))
    if (extracted) return extracted
  }

  throw new Error(`${contextLabel}失败：模型返回内容不是合法 JSON。`)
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

async function probeInteractionUnbound(
  ai: BackgroundInteractionClient,
  interactionId: string,
  timeoutMs = REMOTE_PROBE_TIMEOUT_MS
): Promise<unknown> {
  const probeSignal = AbortSignal.timeout(timeoutMs)
  const rawProbe = (ai.interactions as unknown as Record<symbol, unknown>)[RAW_PROBE_GET]
  if (typeof rawProbe === 'function') {
    return (
      rawProbe as (
        id: string,
        params: null,
        opts: { signal: AbortSignal }
      ) => Promise<unknown>
    )(interactionId, null, { signal: probeSignal })
  }
  return ai.interactions.get(interactionId, null, { signal: probeSignal })
}

async function cancelRemoteInteraction(
  ai: BackgroundInteractionClient,
  interactionId: string,
  label?: string,
  billingMeta?: {
    createParams: Record<string, unknown>
    lane: GeminiLane
    storeOverride?: BillingStore
  }
): Promise<void> {
  if (!interactionId || typeof ai.interactions.cancel !== 'function') return
  try {
    const cancelSignal = AbortSignal.timeout(REMOTE_CANCEL_TIMEOUT_MS)
    const res = await ai.interactions.cancel(interactionId, null, { signal: cancelSignal })
    const status = getInteractionStatus(res) || 'cancelled'
    if (isPendingStatus(status)) {
      // If Google's cancel response already carries verified usage while stopping, record it
      // immediately as a floor (BillingStore upgrades it in-place if fuller terminal usage
      // arrives later). If no usage was returned yet, wait briefly and probe once.
      let floorRecorded = 0
      if (billingMeta) {
        floorRecorded = recordInteractionBilling({
          interaction: res,
          createParams: billingMeta.createParams,
          lane: billingMeta.lane,
          label,
          statusOverride: 'cancelled',
          storeOverride: billingMeta.storeOverride,
        })
      }
      if (floorRecorded <= 0 && billingMeta && typeof ai.interactions.get === 'function') {
        await new Promise((r) => setTimeout(r, REMOTE_PENDING_CANCEL_PROBE_DELAY_MS))
        try {
          const probed = await probeInteractionUnbound(ai, interactionId, REMOTE_PROBE_TIMEOUT_MS)
          const probedStatus = getInteractionStatus(probed)
          if (probedStatus === 'completed' || isTerminalFailureStatus(probedStatus)) {
            recordInteractionBilling({
              interaction: probed,
              createParams: billingMeta.createParams,
              lane: billingMeta.lane,
              label,
              storeOverride: billingMeta.storeOverride,
            })
          } else {
            recordInteractionBilling({
              interaction: probed,
              createParams: billingMeta.createParams,
              lane: billingMeta.lane,
              label,
              statusOverride: 'cancelled',
              storeOverride: billingMeta.storeOverride,
            })
          }
        } catch {
          // Ignore follow-up probe failure
        }
      }
      console.log(
        `[GeminiAsync] Remote cancel requested for ${interactionId}${label ? ` (${label})` : ''} (status=${status}${floorRecorded > 0 ? `, floor=$${floorRecorded.toFixed(4)}` : ''})`
      )
      return
    }
    if (billingMeta) {
      const normalizedOverride: BillingEntryStatus =
        status === 'completed'
          ? 'completed'
          : status === 'failed' || status === 'budget_exceeded'
            ? 'failed'
            : status === 'incomplete'
              ? 'incomplete'
              : 'cancelled'
      recordInteractionBilling({
        interaction: res,
        createParams: billingMeta.createParams,
        lane: billingMeta.lane,
        label,
        statusOverride: normalizedOverride,
        storeOverride: billingMeta.storeOverride,
      })
    }
    console.log(
      `[GeminiAsync] Cancelled remote interaction ${interactionId}${label ? ` (${label})` : ''} (status=${status})`
    )
  } catch (cancelErr) {
    console.warn(
      `[GeminiAsync] Failed to cancel remote interaction ${interactionId}${label ? ` (${label})` : ''}: ${formatGeminiError(cancelErr)}`
    )
    // Best-effort probe using an unbound GET (never inheriting the aborted JobContext signal):
    // if remote cancel timed out or failed transiently because the interaction already finished
    // on Google's side, read its terminal usage so real spend is not lost.
    if (billingMeta && typeof ai.interactions.get === 'function') {
      try {
        const probed = await probeInteractionUnbound(ai, interactionId, REMOTE_PROBE_TIMEOUT_MS)
        const probedStatus = getInteractionStatus(probed)
        if (probedStatus === 'completed' || isTerminalFailureStatus(probedStatus)) {
          recordInteractionBilling({
            interaction: probed,
            createParams: billingMeta.createParams,
            lane: billingMeta.lane,
            label,
            storeOverride: billingMeta.storeOverride,
          })
        }
      } catch {
        // Ignore probe failure
      }
    }
  }
}

async function tryResumeExistingInteraction(
  ai: BackgroundInteractionClient,
  existingId: string,
  label: string | undefined,
  signal: AbortSignal | undefined,
  billingMeta?: {
    createParams: Record<string, unknown>
    lane: GeminiLane
    storeOverride?: BillingStore
  }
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
        await cancelRemoteInteraction(ai, existingId, label, billingMeta)
      } else if (billingMeta) {
        recordInteractionBilling({
          interaction: resumed,
          createParams: billingMeta.createParams,
          lane: billingMeta.lane,
          label,
          storeOverride: billingMeta.storeOverride,
        })
      }
      throw createAbortError(signal)
    }
    if (status === 'completed' || (!isPendingStatus(status) && !isTerminalFailureStatus(status))) {
      if (billingMeta) {
        recordInteractionBilling({
          interaction: resumed,
          createParams: billingMeta.createParams,
          lane: billingMeta.lane,
          label,
          storeOverride: billingMeta.storeOverride,
        })
      }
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
    if (billingMeta && isTerminalFailureStatus(status)) {
      recordInteractionBilling({
        interaction: resumed,
        createParams: billingMeta.createParams,
        lane: billingMeta.lane,
        label,
        storeOverride: billingMeta.storeOverride,
      })
    }
    return { kind: 'discard' }
  } catch (resumeErr) {
    if (signal?.aborted || isAbortError(resumeErr)) {
      await cancelRemoteInteraction(ai, existingId, label, billingMeta)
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
 * - Supports $0 resume via `jobContext.getRecordedInteraction(callLabel)`.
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
  const pollIntervalMs = Math.max(50, options?.pollIntervalMs ?? 2000)
  const maxWaitMs = Math.max(1000, options?.maxWaitMs ?? 600_000)
  const maxPollErrors = Math.max(1, options?.maxPollErrors ?? 8)
  const submitRetries = Math.max(0, Math.floor(options?.maxRetries ?? 0))
  const billingMeta = {
    createParams,
    lane,
    storeOverride: options?.billingStore,
  }

  let resumedPendingId = ''

  // 1) Try $0 resume from JobContext recorded interactionId
  const recordedId =
    jobContext && effectiveCallLabel
      ? jobContext.getRecordedInteraction(effectiveCallLabel)
      : undefined
  if (recordedId) {
    const probe = await tryResumeExistingInteraction(
      ai,
      recordedId,
      label,
      effectiveSignal,
      billingMeta
    )
    if (probe.kind === 'completed') {
      return probe.interaction
    }
    if (probe.kind === 'pending') {
      resumedPendingId = probe.interactionId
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
              submitRetries,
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
                submitRetries,
                activeSignal
              )
              recordInteractionBilling({
                interaction: fgInteraction,
                createParams,
                lane,
                label,
                storeOverride: options?.billingStore,
              })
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
            recordInteractionBilling({
              interaction,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            if (activeSignal?.aborted) {
              throw createAbortError(activeSignal)
            }
            return interaction
          }
          if (isTerminalFailureStatus(status)) {
            recordInteractionBilling({
              interaction,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            throw new Error(formatInteractionTerminalError(interaction, label))
          }
          interactionId = createdId
          if (!interactionId || !isPendingStatus(status)) {
            recordInteractionBilling({
              interaction,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            if (activeSignal?.aborted) {
              throw createAbortError(activeSignal)
            }
            return interaction
          }

          if (typeof ai.interactions.cancel === 'function') {
            setCancellable(true)
          }

          if (activeSignal?.aborted) {
            await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
            throw createAbortError(activeSignal)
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
            await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
            throw createAbortError(activeSignal)
          }

          const waitMs =
            pollCount < 3 ? pollIntervalMs : Math.min(pollIntervalMs * 2, 5000)
          try {
            await sleepWithSignal(waitMs, activeSignal)
          } catch (sleepErr) {
            if (activeSignal?.aborted || isAbortError(sleepErr)) {
              await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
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
              await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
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
              throw pollErr
            }
            consecutivePollErrors++
            if (consecutivePollErrors >= maxPollErrors) {
              // Final best-effort probe before abandoning: if Google already settled, capture
              // real usage (and return result if completed); if still pending, cancel remotely
              // so abandoning polling never leaves an unbilled background charge.
              let pollTerminalError: Error | null = null
              try {
                const probed = await probeInteractionUnbound(
                  ai,
                  interactionId,
                  REMOTE_PROBE_TIMEOUT_MS
                )
                const probedStatus = getInteractionStatus(probed)
                if (probedStatus === 'completed') {
                  recordInteractionBilling({
                    interaction: probed,
                    createParams,
                    lane,
                    label,
                    storeOverride: options?.billingStore,
                  })
                  return probed
                }
                if (isTerminalFailureStatus(probedStatus)) {
                  recordInteractionBilling({
                    interaction: probed,
                    createParams,
                    lane,
                    label,
                    storeOverride: options?.billingStore,
                  })
                  pollTerminalError = new Error(formatInteractionTerminalError(probed, label))
                } else if (isPendingStatus(probedStatus)) {
                  await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
                }
              } catch {
                // Best-effort cancel even if probe failed transiently
                await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
              }
              if (pollTerminalError) {
                throw pollTerminalError
              }
              throw pollErr
            }
            continue
          }

          // L-023: Keep terminal status checks outside the interactions.get() try/catch
          // so terminal failures are never swallowed as transient poll errors.
          const status = getInteractionStatus(current)
          if (activeSignal?.aborted) {
            if (isPendingStatus(status)) {
              await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
            } else {
              recordInteractionBilling({
                interaction: current,
                createParams,
                lane,
                label,
                storeOverride: options?.billingStore,
              })
            }
            throw createAbortError(activeSignal)
          }
          if (status === 'completed') {
            recordInteractionBilling({
              interaction: current,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            return current
          }
          if (isTerminalFailureStatus(status)) {
            recordInteractionBilling({
              interaction: current,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            throw new Error(formatInteractionTerminalError(current, label))
          }
          if (!isPendingStatus(status)) {
            recordInteractionBilling({
              interaction: current,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            return current
          }

          const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
          jobContext?.reportProgress(
            `${label ? `${label} · ` : ''}等待 Gemini 生成中（${elapsedSec}s）`
          )
        }

        // Option A on poll timeout: probe once independently; if already completed/failed,
        // settle billing (and return completed output); if still running or unreachable, cancel
        // remotely so Google doesn't keep running & charging silently in the background.
        let timeoutTerminalError: Error | null = null
        try {
          const finalProbe = await probeInteractionUnbound(
            ai,
            interactionId,
            REMOTE_PROBE_TIMEOUT_MS
          )
          const finalStatus = getInteractionStatus(finalProbe)
          if (finalStatus === 'completed') {
            recordInteractionBilling({
              interaction: finalProbe,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            return finalProbe
          }
          if (isTerminalFailureStatus(finalStatus)) {
            recordInteractionBilling({
              interaction: finalProbe,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            timeoutTerminalError = new Error(formatInteractionTerminalError(finalProbe, label))
          } else if (finalStatus && !isPendingStatus(finalStatus)) {
            recordInteractionBilling({
              interaction: finalProbe,
              createParams,
              lane,
              label,
              storeOverride: options?.billingStore,
            })
            return finalProbe
          } else {
            await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
          }
        } catch {
          await cancelRemoteInteraction(ai, interactionId, label, billingMeta)
        }
        if (timeoutTerminalError) {
          throw timeoutTerminalError
        }

        throw new Error(
          `${label ? `[${label}] ` : ''}Gemini 后台任务轮询超时（interaction=${interactionId}），已尝试取消远端任务以防继续扣费`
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
  /** Optional custom BillingStore (defaults to process-wide persistent billingStore) */
  billingStore?: BillingStore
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
  const defaultRetries = options?.background || lane === 'image' || lane === 'video' ? 0 : 1
  const maxRetries = options?.maxRetries ?? defaultRetries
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
      maxRetries: 0,
      billingStore: options.billingStore,
    })
  }

  return scheduler.enqueue(
    lane,
    async ({ signal }) => {
      getJobContext()?.markItemCancellable(false)
      // Never stack inner retries on top of an already retry-configured client unless explicitly requested
      const innerRetries = options?.client ? (options?.maxRetries ?? 0) : 0
      const result = await withGeminiRetry(
        () =>
          (ai as BackgroundInteractionClient).interactions.create(
            params,
            signal ? { signal } : undefined
          ),
        innerRetries,
        signal
      )
      recordInteractionBilling({
        interaction: result,
        createParams: params,
        lane,
        label: options?.label ?? options?.callLabel,
        storeOverride: options?.billingStore,
      })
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
): Promise<{ ok: boolean; model: string; reply: string; latencyMs: number; egressLabel: string }> {
  const started = Date.now()
  const network = getNetworkProxyStatus(overrideProxyUrl)
  const ai = createGeminiClient(apiKey, {
    proxyUrl: overrideProxyUrl,
    maxRetries: 0,
    connectTimeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
  })
  const payload = {
    model: textModel,
    input: 'Reply with exactly: PIXELFORGE_OK',
    generation_config: {
      thinking_level: getTextThinkingLevel('connection_test', textModel),
    },
    store: false,
  }
  const interaction = await ai.interactions.create(payload as never)
  recordInteractionBilling({
    interaction,
    createParams: payload,
    lane: 'text',
    label: 'system:test-connection',
    skipJobContext: true,
  })
  const reply = extractTextFromInteraction(interaction)
  return {
    ok: true,
    model: textModel,
    reply: reply || 'Connected',
    latencyMs: Date.now() - started,
    egressLabel: network.label,
  }
}
