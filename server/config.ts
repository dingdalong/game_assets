import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import type { GeminiImageModel, GeminiTextModel, GeminiVideoModel, ModelSettings } from '../shared/types.js'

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
  imageModel: (process.env.GEMINI_IMAGE_MODEL as GeminiImageModel) || 'gemini-nano-banana-2.1',
  textModel: (process.env.GEMINI_TEXT_MODEL as GeminiTextModel) || 'gemini-4-hydrogen',
  videoModel: (process.env.GEMINI_VIDEO_MODEL as GeminiVideoModel) || 'gemini-omni-1.2-flash',
  imageSize: '1K',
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

export function estimateImageCostUsd(model: GeminiImageModel, imageSize: '1K' | '2K'): number {
  if (model === 'gemini-3.1-flash-lite-image') {
    return imageSize === '2K' ? 0.025 : 0.015
  }
  if (model === 'gemini-3-pro-image') {
    return imageSize === '2K' ? 0.134 : 0.08
  }
  // gemini-nano-banana-2.1 official standard pricing: $0.0336 (1K) / $0.0504 (2K)
  return imageSize === '2K' ? 0.0504 : 0.0336
}

export function estimateVideoCostUsd(
  resolution: '360p' | '720p' | '1080p',
  durationSec: number
): number {
  // gemini-omni-1.2-flash official pricing: $0.023/s (360p), $0.07/s (720p), $0.104/s (1080p)
  const perSec = resolution === '360p' ? 0.023 : resolution === '1080p' ? 0.104 : 0.07
  return Number((perSec * durationSec).toFixed(4))
}
