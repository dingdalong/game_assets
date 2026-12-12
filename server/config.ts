import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import {
  estimateImageUnitUsd,
  estimateVideoUnitUsd,
  resolveNb3ThinkingLevel,
  type GeminiImageModel,
  type GeminiImageSize,
  type GeminiTextModel,
  type GeminiVideoModel,
  type GeminiVideoResolution,
  type ModelSettings,
  type Nb3TaskKind,
  type Nb3ThinkingLevel,
  type NetworkProxyStatus,
  type StudioQualityTier,
} from '../shared/types.js'
import { getStudioConfig } from './storage/gameProjectStore.js'
import {
  invalidateMacOsProxyCache,
  maskProxyUrl,
  normalizeProxyInput,
  resolveEffectiveProxy,
} from './services/proxyFetch.js'

export { maskProxyUrl }

const API_KEY_VALUE_RE =
  /(?<![0-9A-Za-z_-])(AIza[0-9A-Za-z_-]{16,}|AQ\.[0-9A-Za-z._-]{11,}[0-9A-Za-z_-])(?![0-9A-Za-z_-])/g
const BEARER_VALUE_RE = /\bBearer\s+[0-9A-Za-z._-]{12,}(?![0-9A-Za-z._-])/gi
const PROXY_CRED_URL_RE = /((?:https?|socks5?):\/\/)[^/\s:@]+:[^/\s@]+@/gi

/**
 * Scrub API keys, bearer tokens, and HTTP(S) proxy credentials from any log,
 * formatted error message, job record, SSE event, or tRPC error payload.
 */
export function redactSensitiveText(text: string): string {
  let out = String(text ?? '')
    .replace(API_KEY_VALUE_RE, '••••REDACTED')
    .replace(BEARER_VALUE_RE, 'Bearer ••••REDACTED')
    .replace(PROXY_CRED_URL_RE, '$1***:***@')
  if (runtimeApiKey && runtimeApiKey.length >= 8 && out.includes(runtimeApiKey)) {
    out = out.split(runtimeApiKey).join('••••REDACTED')
  }
  if (runtimeConfiguredProxyUrl && runtimeConfiguredProxyUrl.includes('@')) {
    const masked = maskProxyUrl(runtimeConfiguredProxyUrl)
    if (masked !== runtimeConfiguredProxyUrl && out.includes(runtimeConfiguredProxyUrl)) {
      out = out.split(runtimeConfiguredProxyUrl).join(masked)
    }
  }
  return out
}

const ROOT_DIR = process.cwd()
const ENV_PATH = path.join(ROOT_DIR, '.env')
const ENV_LOCAL_PATH = path.join(ROOT_DIR, '.env.local')

// Load .env first, then override with .env.local if it exists
dotenv.config({ path: ENV_PATH })
if (fs.existsSync(ENV_LOCAL_PATH)) {
  dotenv.config({ path: ENV_LOCAL_PATH, override: true })
}

let runtimeApiKey: string = (process.env.GEMINI_API_KEY || '').trim()
let runtimeKeySource: 'env' | 'local_file' | 'none' = runtimeApiKey
  ? fs.existsSync(ENV_LOCAL_PATH) && readEnvFileKey(ENV_LOCAL_PATH, 'GEMINI_API_KEY')
    ? 'local_file'
    : 'env'
  : 'none'
let runtimeConfiguredProxyUrl: string = (() => {
  const raw = (process.env.GEMINI_PROXY_URL || '').trim()
  if (!raw) return ''
  try {
    return normalizeProxyInput(raw)
  } catch {
    return ''
  }
})()

export const IMAGE_MODEL = 'gemini-nano-banana-3' as const satisfies GeminiImageModel
export const TEXT_CALL_UNIT_USD = 0.001

let runtimeModels: ModelSettings = {
  imageModel: IMAGE_MODEL,
  textModel: (process.env.GEMINI_TEXT_MODEL as GeminiTextModel) || 'gemini-4-hydrogen',
  videoModel: (process.env.GEMINI_VIDEO_MODEL as GeminiVideoModel) || 'gemini-omni-1.2-flash',
  imageSize: '1K',
  batchImageSize: '1K',
}

function readEnvFileKey(filePath: string, keyName: string): string {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8')
    const match = raw.match(new RegExp(`^${keyName}=(.*)$`, 'm'))
    return match ? match[1].trim().replace(/^["']|["']$/g, '') : ''
  } catch {
    return ''
  }
}

function upsertLocalEnvVar(keyName: string, value: string): void {
  let existing = ''
  if (fs.existsSync(ENV_LOCAL_PATH)) {
    existing = fs.readFileSync(ENV_LOCAL_PATH, 'utf-8')
  }
  const lines = existing
    .split(/\r?\n/)
    .filter((l) => !l.startsWith(`${keyName}=`) && l.trim() !== '')

  if (value) {
    lines.push(`${keyName}=${value}`)
  }
  fs.writeFileSync(ENV_LOCAL_PATH, lines.join('\n') + (lines.length ? '\n' : ''), 'utf-8')
}

export function getNetworkProxyStatus(overrideProxyUrl?: string): NetworkProxyStatus {
  const target =
    overrideProxyUrl !== undefined ? overrideProxyUrl : runtimeConfiguredProxyUrl
  return resolveEffectiveProxy({ configuredProxyUrl: target })
}

export function saveProxyUrlToLocalEnv(rawProxyUrl: string): NetworkProxyStatus {
  const normalized = normalizeProxyInput(rawProxyUrl)
  runtimeConfiguredProxyUrl = normalized
  if (normalized) {
    process.env.GEMINI_PROXY_URL = normalized
  } else {
    delete process.env.GEMINI_PROXY_URL
  }
  upsertLocalEnvVar('GEMINI_PROXY_URL', normalized)
  invalidateMacOsProxyCache()
  return getNetworkProxyStatus()
}

export function getApiKey(): string {
  return runtimeApiKey
}

export function getKeySource(): 'env' | 'local_file' | 'none' {
  return runtimeKeySource
}

export function getMaskedApiKey(): string | null {
  if (!runtimeApiKey) return null
  if (runtimeApiKey.length <= 10) return '****'
  return `${runtimeApiKey.slice(0, 6)}••••${runtimeApiKey.slice(-4)}`
}

export function getModelSettings(): ModelSettings {
  return { ...runtimeModels }
}

export function resolveModelSettings(overrides?: Partial<ModelSettings> | null): ModelSettings {
  const base = getModelSettings()
  if (!overrides) return base
  return {
    imageModel: IMAGE_MODEL,
    textModel: overrides.textModel ?? base.textModel,
    videoModel: overrides.videoModel ?? base.videoModel,
    imageSize: overrides.imageSize ?? base.imageSize,
    batchImageSize: overrides.batchImageSize ?? base.batchImageSize,
  }
}

export function updateModelSettings(patch: Partial<ModelSettings>): ModelSettings {
  runtimeModels = {
    ...runtimeModels,
    ...patch,
    imageModel: IMAGE_MODEL,
  }
  return { ...runtimeModels }
}

export function saveApiKeyToLocalEnv(newKey: string): void {
  const cleaned = newKey.trim()
  runtimeApiKey = cleaned
  runtimeKeySource = cleaned ? 'local_file' : 'none'
  process.env.GEMINI_API_KEY = cleaned
  upsertLocalEnvVar('GEMINI_API_KEY', cleaned)
}

export function getNb3ThinkingLevel(
  taskKind: Nb3TaskKind,
  overrideTier?: StudioQualityTier
): Nb3ThinkingLevel {
  const tier = overrideTier ?? getStudioConfig().qualityTier ?? 'preview_1k'
  return resolveNb3ThinkingLevel(taskKind, tier)
}

export function estimateTextCostUsd(units = 1): number {
  const safeUnits = Number.isFinite(units) && units > 0 ? units : 1
  return Number((TEXT_CALL_UNIT_USD * safeUnits).toFixed(4))
}

export interface MultimodalTextCostInput {
  /** Optional Gemini `interaction.usage` token breakdown returned by the SDK */
  usage?: {
    total_input_tokens?: number
    total_output_tokens?: number
    total_thought_tokens?: number
    total_cached_tokens?: number
  } | null
  /** Number of attached 512px reference/candidate images when `usage` is absent */
  imageCount?: number
  /** Prompt text length in characters when `usage` is absent */
  promptChars?: number
  /** Expected output + thought tokens when `usage` is absent (default 1200) */
  expectedOutputTokens?: number
  /** Model identifier for rate selection (Flash vs Pro/Hydrogen) */
  model?: string
}

/**
 * Estimate or compute multimodal text/vision API call cost in USD.
 * Prefers real `interaction.usage` token counts when returned by Gemini; otherwise uses a
 * conservative image-count + prompt-length fallback so auto-loop budget guards never under-estimate.
 */
export function estimateMultimodalTextCostUsd(params: MultimodalTextCostInput = {}): number {
  const modelName = (params.model || runtimeModels.textModel || '').toLowerCase()
  const isFlashTier = modelName.includes('flash') && !modelName.includes('pro')
  // Conservative USD per 1M tokens (Flash vs Pro/Hydrogen)
  const inputRatePerM = isFlashTier ? 0.5 : 2.0
  const outputRatePerM = isFlashTier ? 3.0 : 12.0

  const usage = params.usage
  const rawIn = Number(usage?.total_input_tokens)
  const rawOut = Number(usage?.total_output_tokens)
  const rawThought = Number(usage?.total_thought_tokens)
  const rawCached = Number(usage?.total_cached_tokens)

  if (
    usage &&
    ((Number.isFinite(rawIn) && rawIn > 0) || (Number.isFinite(rawOut) && rawOut > 0))
  ) {
    const totalIn = Number.isFinite(rawIn) && rawIn > 0 ? rawIn : 0
    const cachedIn = Number.isFinite(rawCached) && rawCached > 0 ? Math.min(totalIn, rawCached) : 0
    const billableIn = Math.max(0, totalIn - cachedIn)
    const billableOut =
      (Number.isFinite(rawOut) && rawOut > 0 ? rawOut : 0) +
      (Number.isFinite(rawThought) && rawThought > 0 ? rawThought : 0)
    const usd =
      (billableIn * inputRatePerM + cachedIn * inputRatePerM * 0.25 + billableOut * outputRatePerM) /
      1_000_000
    return Number(Math.max(0.0005, usd).toFixed(4))
  }

  const images = Math.max(0, Math.floor(params.imageCount ?? 0))
  const chars = Math.max(0, Math.floor(params.promptChars ?? 2000))
  const estInTokens = Math.ceil(chars / 3) + images * 560
  const estOutTokens = Math.max(256, Math.floor(params.expectedOutputTokens ?? 1200))
  const usd = (estInTokens * inputRatePerM + estOutTokens * outputRatePerM) / 1_000_000
  return Number(Math.max(TEXT_CALL_UNIT_USD, usd).toFixed(4))
}

export function estimateImageCostUsd(
  imageSize: GeminiImageSize | '512' | '8K'
): number {
  return estimateImageUnitUsd(imageSize)
}

export function estimateVideoCostUsd(
  resolution: GeminiVideoResolution,
  durationSec: number,
  inputRefs?: { multiViewRef?: boolean; motionTemplate?: boolean; heroAttackRef?: boolean }
): number {
  return estimateVideoUnitUsd(resolution, durationSec, inputRefs)
}
