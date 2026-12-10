import { GoogleGenAI } from '@google/genai'
import { getApiKey, getNetworkProxyStatus } from '../config.js'
import { createProxyAwareFetch, DEFAULT_CONNECT_TIMEOUT_MS } from './proxyFetch.js'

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
