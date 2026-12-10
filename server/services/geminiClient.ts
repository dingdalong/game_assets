import { GoogleGenAI } from '@google/genai'
import { getApiKey } from '../config.js'

export function createGeminiClient(overrideKey?: string): GoogleGenAI {
  const apiKey = (overrideKey ?? getApiKey()).trim()
  if (!apiKey) {
    throw new Error(
      '尚未配置 GEMINI_API_KEY。请在右上角「设置」中填入从 Google AI Studio 获取的 API Key（支持使用 Google AI Ultra 月度赠送额度）。'
    )
  }
  return new GoogleGenAI({ apiKey, apiVersion: 'v1beta' })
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

export function formatGeminiError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err)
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
    msg.includes('fetch failed') ||
    msg.includes('Unable to make request') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ENOTFOUND') ||
    msg.includes('UND_ERR_CONNECT_TIMEOUT')
  ) {
    return `无法连接 Gemini API（网络超时或代理未连通，请检查本机网络/代理设置后重试）。原始信息：${msg}`
  }
  return msg
}

/**
 * Retry wrapper for transient network / 5xx errors when calling Gemini API.
 */
export async function withGeminiRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      const msg = err instanceof Error ? err.message : String(err)
      const transient =
        msg.includes('fetch failed') ||
        msg.includes('ECONNRESET') ||
        msg.includes('ETIMEDOUT') ||
        msg.includes('503') ||
        msg.includes('500') ||
        msg.includes('502')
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
  textModel: string
): Promise<{ ok: boolean; reply: string; latencyMs: number }> {
  const started = Date.now()
  const ai = createGeminiClient(apiKey)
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
  }
}
