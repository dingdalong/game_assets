import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import {
  estimateImageUnitUsd,
  estimateVideoUnitUsd,
  type GeminiImageModel,
  type GeminiImageSize,
  type GeminiTextModel,
  type GeminiVideoModel,
  type GeminiVideoResolution,
  type ModelSettings,
} from '../shared/types.js'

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
  ? fs.existsSync(ENV_LOCAL_PATH) && readEnvFileKey(ENV_LOCAL_PATH)
    ? 'local_file'
    : 'env'
  : 'none'

let runtimeModels: ModelSettings = {
  imageModel: 'gemini-nano-banana-3',
  textModel: (process.env.GEMINI_TEXT_MODEL as GeminiTextModel) || 'gemini-4-hydrogen',
  videoModel: (process.env.GEMINI_VIDEO_MODEL as GeminiVideoModel) || 'gemini-omni-1.2-flash',
  imageSize: '1K',
  batchImageSize: '1K',
}

function readEnvFileKey(filePath: string): string {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8')
    const match = raw.match(/^GEMINI_API_KEY=(.*)$/m)
    return match ? match[1].trim().replace(/^["']|["']$/g, '') : ''
  } catch {
    return ''
  }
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

export function updateModelSettings(patch: Partial<ModelSettings>): ModelSettings {
  runtimeModels = {
    ...runtimeModels,
    ...patch,
    imageModel: 'gemini-nano-banana-3',
  }
  return { ...runtimeModels }
}

export function saveApiKeyToLocalEnv(newKey: string): void {
  const cleaned = newKey.trim()
  runtimeApiKey = cleaned
  runtimeKeySource = cleaned ? 'local_file' : 'none'
  process.env.GEMINI_API_KEY = cleaned

  let existing = ''
  if (fs.existsSync(ENV_LOCAL_PATH)) {
    existing = fs.readFileSync(ENV_LOCAL_PATH, 'utf-8')
  }

  const lines = existing
    .split(/\r?\n/)
    .filter((l) => !l.startsWith('GEMINI_API_KEY=') && l.trim() !== '')

  if (cleaned) {
    lines.push(`GEMINI_API_KEY=${cleaned}`)
  }

  fs.writeFileSync(ENV_LOCAL_PATH, lines.join('\n') + (lines.length ? '\n' : ''), 'utf-8')
}

export function estimateImageCostUsd(_model: GeminiImageModel, imageSize: GeminiImageSize): number {
  return estimateImageUnitUsd(imageSize)
}

export function estimateVideoCostUsd(
  resolution: GeminiVideoResolution,
  durationSec: number,
  inputRefs?: { multiViewRef?: boolean; motionTemplate?: boolean }
): number {
  return estimateVideoUnitUsd(resolution, durationSec, inputRefs)
}
