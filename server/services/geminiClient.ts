import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { GoogleGenAI } from '@google/genai'
import { getApiKey, getNetworkProxyStatus } from '../config.js'
import { createProxyAwareFetch, DEFAULT_CONNECT_TIMEOUT_MS } from './proxyFetch.js'

const DEFAULT_PENDING_INTERACTIONS_DIR = path.resolve(
  process.cwd(),
  '.cache',
  'pending_interactions'
)
const PENDING_INTERACTION_TTL_MS = 30 * 60 * 1000 // 30 minutes

export interface GeminiClientOptions {
  proxyUrl?: string
  maxRetries?: number
  connectTimeoutMs?: number
  timeoutMs?: number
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
  const customFetch = createProxyAwareFetch({
    proxyUrl: network.effectiveProxyUrl,
    connectTimeoutMs: options?.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
  })
  const ai = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      fetch: customFetch,
      ...(options?.timeoutMs ? { timeout: options.timeoutMs } : {}),
    },
  })

  // Cap SDK's default 4x connection-error retries (~59s blind hang when unreachable)
  // to 1 quick retry (or caller-specified value) so dead networks fail clearly in ~8-16s.
  const maxRetries = options?.maxRetries ?? 1
  const origCreate = ai.interactions.create.bind(ai.interactions)
  ai.interactions.create = ((
    params: Parameters<typeof origCreate>[0],
    reqOpts?: Parameters<typeof origCreate>[1]
  ) =>
    origCreate(params, {
      maxRetries,
      ...reqOpts,
    })) as typeof ai.interactions.create

  const origGet = ai.interactions.get.bind(ai.interactions)
  ai.interactions.get = ((
    id: Parameters<typeof origGet>[0],
    params?: Parameters<typeof origGet>[1],
    reqOpts?: Parameters<typeof origGet>[2]
  ) =>
    origGet(id, params as never, {
      maxRetries,
      ...reqOpts,
    })) as typeof ai.interactions.get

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

function unwrapErrorChain(err: unknown): string {
  const parts: string[] = []
  let cur: unknown = err
  let depth = 0
  while (cur && depth < 4) {
    const msg = cur instanceof Error ? cur.message : String(cur)
    if (msg && !parts.some((p) => p.includes(msg))) {
      parts.push(msg)
    }
    cur = cur instanceof Error ? (cur as { cause?: unknown }).cause : undefined
    depth++
  }
  return parts.join(' | ') || String(err)
}

export function formatGeminiError(err: unknown, overrideProxyUrl?: string): string {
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

export function isGeminiQuotaOrCapacityError(err: unknown): boolean {
  const msg = unwrapErrorChain(err).toLowerCase()
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('service unavailable')
  )
}

export const GEMINI_BATCH_MAX_CONCURRENCY = 3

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
 * Unified rate-limit-safe Gemini batch runner (strict max 3 concurrent requests).
 * - Never exceeds `GEMINI_BATCH_MAX_CONCURRENCY` (3) in-flight calls to avoid API rate-limit bursts.
 * - On any 429/503 quota or capacity error, immediately trips a circuit breaker so zero queued
 *   items are dispatched, while preserving every already-completed paid result in `succeeded`.
 */
export async function runGeminiBatch<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  options?: { maxConcurrency?: number; abortOnQuota?: boolean }
): Promise<GeminiBatchResult<T, R>> {
  const maxConcurrency = Math.max(
    1,
    Math.min(GEMINI_BATCH_MAX_CONCURRENCY, options?.maxConcurrency ?? GEMINI_BATCH_MAX_CONCURRENCY)
  )
  const abortOnQuota = options?.abortOnQuota ?? true

  const succeeded: GeminiBatchSucceededItem<T, R>[] = []
  const failed: GeminiBatchFailedItem<T>[] = []
  const skipped: GeminiBatchSkippedItem<T>[] = []

  if (items.length === 0) {
    return { succeeded, failed, skipped, abortedByQuota: false }
  }

  let nextCursor = 0
  let abortedByQuota = false
  let abortReason: string | undefined

  const runner = async () => {
    while (true) {
      if (abortedByQuota) break
      const index = nextCursor++
      if (index >= items.length) break
      const item = items[index]
      try {
        const value = await worker(item, index)
        succeeded.push({ item, index, value })
      } catch (err) {
        const isQuotaError = isGeminiQuotaOrCapacityError(err)
        const message = formatGeminiError(err)
        failed.push({ item, index, error: err, message, isQuotaError })
        if (abortOnQuota && isQuotaError && !abortedByQuota) {
          abortedByQuota = true
          abortReason = message
        }
      }
    }
  }

  const workerCount = Math.min(maxConcurrency, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => runner()))

  if (nextCursor < items.length) {
    for (let i = nextCursor; i < items.length; i++) {
      skipped.push({ item: items[i], index: i })
    }
  }

  succeeded.sort((a, b) => a.index - b.index)
  failed.sort((a, b) => a.index - b.index)
  skipped.sort((a, b) => a.index - b.index)

  return {
    succeeded,
    failed,
    skipped,
    abortedByQuota,
    abortReason,
  }
}

/**
 * Retry wrapper for transient server/socket errors when calling Gemini API.
 * Skips redundant retries on deterministic local connect failures (ECONNREFUSED / CONNECT_TIMEOUT)
 * and 429 quota exhaustion so unreachable/throttled calls fail fast instead of burning retries.
 */
export async function withGeminiRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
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
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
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
    create: (params: Record<string, unknown>) => Promise<unknown>
    get: (id: string) => Promise<unknown>
  }
}

export interface RunBackgroundInteractionOptions {
  /** Optional explicit dedupe/resume key; defaults to SHA-256 of the request payload */
  resumeKey?: string
  /** Human-readable log label (e.g. "scene:layer_1", "walk:omni:E") */
  label?: string
  /** Initial polling delay in ms (default 2000ms) */
  pollIntervalMs?: number
  /** Maximum total polling wait time in ms (default 600_000ms = 10 min) */
  maxWaitMs?: number
  /** Consecutive transient poll errors tolerated before giving up (default 8) */
  maxPollErrors?: number
  /** Override cache directory (useful for isolated tests) */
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
  const firstErr = Array.isArray(anyInt?.errors) && anyInt.errors.length > 0 ? anyInt.errors[0] : anyInt?.error
  const codePart = firstErr?.code ? `[${String(firstErr.code)}] ` : ''
  const msgPart = firstErr?.message ? String(firstErr.message) : ''
  const detail = codePart || msgPart ? `：${codePart}${msgPart}` : ''
  return `${label ? `[${label}] ` : ''}Gemini 后台任务终止（status=${status}）${detail}`
}

/**
 * Submit a slow Gemini Interaction in `background: true` mode and poll `interactions.get(id)`
 * until completion, with disk-persisted pending interaction IDs in `.cache/pending_interactions/`
 * so proxy disconnects, page refreshes, or restarts can resume an already-paid job at $0.
 */
export async function runBackgroundInteraction(
  ai: BackgroundInteractionClient,
  createParams: Record<string, unknown>,
  options?: RunBackgroundInteractionOptions
): Promise<unknown> {
  const cacheDir = options?.cacheDir ?? DEFAULT_PENDING_INTERACTIONS_DIR
  const ttlMs = options?.ttlMs ?? PENDING_INTERACTION_TTL_MS
  const pollIntervalMs = Math.max(50, options?.pollIntervalMs ?? 2000)
  const maxWaitMs = Math.max(1000, options?.maxWaitMs ?? 600_000)
  const maxPollErrors = Math.max(1, options?.maxPollErrors ?? 8)
  const resumeKey = options?.resumeKey ?? computeInteractionResumeKey(createParams)
  const label = options?.label

  let interactionId = ''
  let interaction: unknown = null

  // 1) Try resuming an existing in-flight or already-completed paid interaction from disk
  const existing = readPendingRecord(cacheDir, resumeKey, ttlMs)
  if (existing) {
    try {
      const resumed = await ai.interactions.get(existing.interactionId)
      const status = getInteractionStatus(resumed)
      if (status === 'completed' || (!isPendingStatus(status) && !isTerminalFailureStatus(status))) {
        console.log(
          `[GeminiAsync] Resumed completed interaction ${existing.interactionId}${label ? ` (${label})` : ''} at $0`
        )
        deletePendingRecord(cacheDir, resumeKey)
        return resumed
      }
      if (isPendingStatus(status)) {
        console.log(
          `[GeminiAsync] Resuming in-progress interaction ${existing.interactionId}${label ? ` (${label})` : ''}`
        )
        interactionId = existing.interactionId
        interaction = resumed
      } else {
        deletePendingRecord(cacheDir, resumeKey)
      }
    } catch (resumeErr) {
      const msg = unwrapErrorChain(resumeErr).toLowerCase()
      if (msg.includes('404') || msg.includes('not found') || msg.includes('400')) {
        deletePendingRecord(cacheDir, resumeKey)
      } else {
        // Transient network error while checking pending ID — keep ID and let poll loop try
        interactionId = existing.interactionId
      }
    }
  }

  // 2) Submit a new background interaction if we are not resuming one
  if (!interactionId) {
    const bgParams: Record<string, unknown> = {
      ...createParams,
      background: true,
      store: true,
    }
    try {
      interaction = await withGeminiRetry(() => ai.interactions.create(bgParams))
    } catch (submitErr) {
      if (isBackgroundUnsupportedError(submitErr)) {
        console.warn(
          `[GeminiAsync] background=true unsupported for ${String(createParams.model || 'model')}, falling back to foreground`
        )
        return withGeminiRetry(() => ai.interactions.create(createParams))
      }
      throw submitErr
    }

    const status = getInteractionStatus(interaction)
    if (status === 'completed') {
      return interaction
    }
    if (isTerminalFailureStatus(status)) {
      throw new Error(formatInteractionTerminalError(interaction, label))
    }
    interactionId = getInteractionId(interaction)
    if (!interactionId || !isPendingStatus(status)) {
      // Synchronous or output-ready response without pending status
      return interaction
    }

    writePendingRecord(cacheDir, {
      key: resumeKey,
      interactionId,
      model: String(createParams.model || ''),
      label,
      createdAt: Date.now(),
    })
  }

  // 3) Poll until completed / failed / timeout, tolerating transient socket/proxy hiccups
  const startedAt = Date.now()
  let consecutivePollErrors = 0
  let pollCount = 0

  while (Date.now() - startedAt < maxWaitMs) {
    const waitMs =
      pollCount < 3
        ? pollIntervalMs
        : Math.min(pollIntervalMs * 2, 5000)
    await new Promise((r) => setTimeout(r, waitMs))
    pollCount++

    let current: unknown
    try {
      current = await ai.interactions.get(interactionId)
      consecutivePollErrors = 0
    } catch (pollErr) {
      const msg = unwrapErrorChain(pollErr).toLowerCase()
      if (
        msg.includes('401') ||
        msg.includes('403') ||
        msg.includes('404') ||
        msg.includes('not found') ||
        msg.includes('api_key_invalid')
      ) {
        deletePendingRecord(cacheDir, resumeKey)
        throw pollErr
      }
      consecutivePollErrors++
      if (consecutivePollErrors >= maxPollErrors) {
        throw pollErr
      }
      continue
    }

    const status = getInteractionStatus(current)
    if (status === 'completed') {
      deletePendingRecord(cacheDir, resumeKey)
      return current
    }
    if (isTerminalFailureStatus(status)) {
      deletePendingRecord(cacheDir, resumeKey)
      throw new Error(formatInteractionTerminalError(current, label))
    }
    if (!isPendingStatus(status)) {
      // Non-pending unexpected status with potential output
      deletePendingRecord(cacheDir, resumeKey)
      return current
    }
  }

  throw new Error(
    `${label ? `[${label}] ` : ''}Gemini 后台任务轮询超时（interaction=${interactionId}，可稍后重试以 $0 续传结果）`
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
