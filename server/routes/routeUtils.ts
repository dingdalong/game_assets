import fs from 'node:fs'
import path from 'node:path'
import type { Request, Response } from 'express'
import { formatGeminiError } from '../services/geminiClient.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
  type GameScopedStores,
} from '../storage/gameProjectStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'
import type { StylePackGenerationContext } from '../services/spriteGenerator.js'
import {
  normalizeStyleCapabilities,
  type CharacterConfig,
  type GameProject,
  type StyleCapabilities,
  type StylePack,
} from '../../shared/types.js'

export interface ResolvedGameContext {
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  stores: GameScopedStores
}

export function extractGameIdFromRequest(req: Request): string | null {
  const headerVal = req.header('x-game-id')
  if (typeof headerVal === 'string' && headerVal.trim()) return headerVal.trim()
  const queryVal = req.query.gameId
  if (typeof queryVal === 'string' && queryVal.trim()) return queryVal.trim()
  const bodyVal = (req.body as { gameId?: unknown } | undefined)?.gameId
  if (typeof bodyVal === 'string' && bodyVal.trim()) return bodyVal.trim()
  return null
}

/**
 * Resolve the active Game Project, its live-resolved StylePack (with inheritance applied),
 * normalized StyleCapabilities, and physically isolated per-game stores.
 * Sends a 400/404 response and returns `null` if missing or invalid.
 */
export function requireGameContext(req: Request, res: Response): ResolvedGameContext | null {
  const gameId = extractGameIdFromRequest(req)
  if (!gameId) {
    res.status(400).json({ error: '请先创建或选择一个游戏项目（缺少 X-Game-Id / gameId）。' })
    return null
  }
  const game = loadGameProject(gameId)
  if (!game) {
    res.status(404).json({ error: `游戏项目 "${gameId}" 不存在。` })
    return null
  }
  const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
  if (!stylePack) {
    res.status(500).json({
      error: `游戏项目「${game.name}」绑定的风格包 "${game.stylePackId}" 缺失，请检查风格库。`,
    })
    return null
  }
  const capabilities = normalizeStyleCapabilities(
    stylePack.fusion.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const anchorDataUrl = readStyleAnchorDataUrl(stylePack.id, 'neutral_char')
  return {
    game,
    stylePack,
    capabilities,
    styleContext: { pack: stylePack, anchorDataUrl },
    stores: getGameScopedStores(game.id),
  }
}

export function resolveStyleContext(
  config?: CharacterConfig | null
): StylePackGenerationContext | null {
  const id = config?.stylePackId
  if (!id) return null
  const pack = loadStylePack(id, findGamesReferencingStylePack)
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
