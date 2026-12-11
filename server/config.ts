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
  normalizeProxyInput,
  resolveEffectiveProxy,
} from './services/proxyFetch.js'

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

export function getConfiguredProxyUrl(): string {
  return runtimeConfiguredProxyUrl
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

export function estimateImageCostUsd(
  _model: GeminiImageModel,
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
