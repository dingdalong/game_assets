import fs from 'node:fs'
import path from 'node:path'
import { formatGeminiError } from '../services/geminiClient.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'
import type { StylePackGenerationContext } from '../services/spriteGenerator.js'
import type { CharacterConfig } from '../../shared/types.js'

export function resolveStyleContext(
  config?: CharacterConfig | null
): StylePackGenerationContext | null {
  const id = config?.stylePackId
  if (!id) return null
  const pack = loadStylePack(id)
  if (!pack) return null
  return {
    pack,
    anchorDataUrl: readStyleAnchorDataUrl(pack.id, 'neutral_char'),
  }
}

export function logApiStart(route: string, meta?: string): number {
  const startedAt = Date.now()
  console.log(`[PixelForge API] -> ${route}${meta ? ` (${meta})` : ''}`)
  return startedAt
}

export function logApiDone(route: string, startedAt: number, meta?: string): void {
  const sec = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`[PixelForge API] <- ${route} OK in ${sec}s${meta ? ` (${meta})` : ''}`)
}

export function logApiError(
  route: string,
  startedAt: number,
  err: unknown,
  overrideProxyUrl?: string
): string {
  const sec = ((Date.now() - startedAt) / 1000).toFixed(1)
  const formatted = formatGeminiError(err, overrideProxyUrl)
  console.error(`[PixelForge API] !! ${route} FAILED in ${sec}s: ${formatted}`)
  return formatted
}

export function getSdkVersion(): string {
  try {
    const pkgPath = path.join(process.cwd(), 'node_modules', '@google', 'genai', 'package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string }
      return pkg.version || 'unknown'
    }
  } catch {
    // ignore
  }
  return '3.x'
}
