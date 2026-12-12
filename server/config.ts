import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import {
  calculateUsageCostUsd,
  estimateImageUnitUsd,
  estimateTextCallFallbackUsd,
  estimateVideoUnitUsd,
  resolveNb3ThinkingLevel,
  resolveTextThinkingLevel,
  type EstimateImageUnitOptions,
  type GeminiImageModel,
  type GeminiImageSize,
  type GeminiInteractionUsage,
  type GeminiTextModel,
  type GeminiVideoModel,
  type GeminiVideoResolution,
  type ModelSettings,
  type Nb3TaskKind,
  type Nb3ThinkingLevel,
  type Nb3ThinkingPreference,
  type NetworkProxyStatus,
  type StudioQualityTier,
  type TextTaskKind,
  type TextThinkingLevel,
  type TextThinkingPreference,
} from '../shared/types.js'
import { getStudioConfig, updateStudioConfig } from './storage/gameProjectStore.js'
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

const ALLOWED_TEXT_MODELS = new Set<GeminiTextModel>([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-3.5-flash-lite',
])

function buildDefaultModels(): ModelSettings {
  const envText = (process.env.GEMINI_TEXT_MODEL || '').trim() as GeminiTextModel
  return {
    imageModel: IMAGE_MODEL,
    textModel: ALLOWED_TEXT_MODELS.has(envText) ? envText : 'gemini-4-hydrogen',
    videoModel: (process.env.GEMINI_VIDEO_MODEL as GeminiVideoModel) || 'gemini-omni-1.2-flash',
    imageSize: '1K',
    batchImageSize: '1K',
  }
}

let runtimeModels: ModelSettings = buildDefaultModels()
let hydratedModelsFromDisk = false

/** Hydrate `runtimeModels` once from `games/_studio_config.json` outside Vitest so model choices survive restarts. */
export function hydrateModelSettingsFromConfig(
  cfg?: ReturnType<typeof getStudioConfig>
): ModelSettings {
  const source = cfg ?? getStudioConfig()
  const persisted = source.models
  if (persisted) {
    runtimeModels = {
      ...runtimeModels,
      ...(persisted.textModel && ALLOWED_TEXT_MODELS.has(persisted.textModel)
        ? { textModel: persisted.textModel }
        : {}),
      ...(persisted.imageSize ? { imageSize: persisted.imageSize } : {}),
      ...(persisted.batchImageSize ? { batchImageSize: persisted.batchImageSize } : {}),
      imageModel: IMAGE_MODEL,
      videoModel: 'gemini-omni-1.2-flash',
    }
  }
  hydratedModelsFromDisk = true
  return { ...runtimeModels }
}

function ensureModelsHydrated(): void {
  if (hydratedModelsFromDisk || Boolean(process.env.VITEST)) return
  hydratedModelsFromDisk = true
  try {
    hydrateModelSettingsFromConfig()
  } catch {
    // Non-fatal: keep defaults if disk config unavailable
  }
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
  ensureModelsHydrated()
  return { ...runtimeModels }
}

export function resolveModelSettings(overrides?: Partial<ModelSettings> | null): ModelSettings {
  const base = getModelSettings()
  if (!overrides) return base
  return {
    imageModel: IMAGE_MODEL,
    textModel:
      overrides.textModel && ALLOWED_TEXT_MODELS.has(overrides.textModel)
        ? overrides.textModel
        : base.textModel,
    videoModel: 'gemini-omni-1.2-flash',
    imageSize: overrides.imageSize ?? base.imageSize,
    batchImageSize: overrides.batchImageSize ?? base.batchImageSize,
  }
}

export function updateModelSettings(
  patch: Partial<ModelSettings>,
  options?: { persist?: boolean }
): ModelSettings {
  ensureModelsHydrated()
  runtimeModels = {
    ...runtimeModels,
    ...(patch.textModel && ALLOWED_TEXT_MODELS.has(patch.textModel)
      ? { textModel: patch.textModel }
      : {}),
    ...(patch.imageSize ? { imageSize: patch.imageSize } : {}),
    ...(patch.batchImageSize ? { batchImageSize: patch.batchImageSize } : {}),
    imageModel: IMAGE_MODEL,
    videoModel: 'gemini-omni-1.2-flash',
  }
  const shouldPersist = options?.persist ?? !Boolean(process.env.VITEST)
  if (shouldPersist) {
    try {
      updateStudioConfig({
        models: {
          textModel: runtimeModels.textModel,
          imageSize: runtimeModels.imageSize,
          batchImageSize: runtimeModels.batchImageSize,
        },
      })
    } catch (err) {
      console.error('[config] Failed to persist model settings to studio config:', err)
    }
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
  overrideTier?: StudioQualityTier,
  overridePreference?: Nb3ThinkingPreference
): Nb3ThinkingLevel {
  const studio = getStudioConfig()
  const tier = overrideTier ?? studio.qualityTier ?? 'preview_1k'
  const pref = overridePreference ?? studio.imageThinkingLevel ?? 'auto'
  return resolveNb3ThinkingLevel(taskKind, tier, pref)
}

export function getTextThinkingLevel(
  taskKind: TextTaskKind,
  overrideModel?: string,
  overridePreference?: TextThinkingPreference
): TextThinkingLevel {
  const studio = getStudioConfig()
  const model = overrideModel ?? runtimeModels.textModel ?? 'gemini-4-hydrogen'
  const pref = overridePreference ?? studio.textThinkingLevel ?? 'auto'
  return resolveTextThinkingLevel(taskKind, model, pref)
}

export function estimateTextCostUsd(
  units = 1,
  options?: { model?: string; taskKind?: TextTaskKind; imageCount?: number }
): number {
  const safeUnits = Number.isFinite(units) && units > 0 ? units : 1
  const model = options?.model || runtimeModels.textModel
  const thinkingLevel = getTextThinkingLevel(options?.taskKind ?? 'bible_sync', model)
  const unitUsd = estimateTextCallFallbackUsd({
    model,
    thinkingLevel,
    imageCount: options?.imageCount ?? 0,
  })
  return Number((unitUsd * safeUnits).toFixed(4))
}

export interface MultimodalTextCostInput {
  /** Optional Gemini `interaction.usage` token breakdown returned by the SDK */
  usage?: GeminiInteractionUsage | null
  /** Number of attached reference/candidate images when `usage` is absent */
  imageCount?: number
  /** Prompt text length in characters when `usage` is absent */
  promptChars?: number
  /** Expected text output tokens when `usage` is absent (default 1200) */
  expectedOutputTokens?: number
  /** Model identifier for official rate selection */
  model?: string
  /** Optional thinking level used for accurate fallback estimation when `usage` is absent */
  thinkingLevel?: TextThinkingLevel
}

/**
 * Compute exact multimodal text/vision API call cost in USD.
 * Uses real `interaction.usage` token counts with official model rates when returned by Gemini;
 * otherwise falls back to realistic token estimation (1120 tok/image + thinking tokens).
 */
export function estimateMultimodalTextCostUsd(params: MultimodalTextCostInput = {}): number {
  const model = params.model || runtimeModels.textModel || 'gemini-4-hydrogen'
  const fromUsage = calculateUsageCostUsd(model, params.usage)
  if (fromUsage) {
    return fromUsage.costUsd
  }
  return estimateTextCallFallbackUsd({
    model,
    thinkingLevel: params.thinkingLevel ?? 'medium',
    imageCount: params.imageCount,
    promptChars: params.promptChars,
    expectedOutputTokens: params.expectedOutputTokens,
  })
}

export function estimateImageCostUsd(
  imageSize: GeminiImageSize | '512' | '8K',
  options?: EstimateImageUnitOptions
): number {
  return estimateImageUnitUsd(imageSize, options)
}

export function estimateVideoCostUsd(
  resolution: GeminiVideoResolution,
  durationSec: number,
  inputRefs?: { multiViewRef?: boolean; motionTemplate?: boolean; heroAttackRef?: boolean }
): number {
  return estimateVideoUnitUsd(resolution, durationSec, inputRefs)
}
