import { TRPCError } from '@trpc/server'
import type { Request } from 'express'
import type { CharacterView } from '../../shared/character.js'
import type { JobScope } from '../../shared/jobs.js'
import {
  normalizeStyleCapabilities,
  stylePackToLegacyCharacterStyle,
  type CharacterConfig,
  type GameProject,
  type StyleCapabilities,
  type StylePack,
} from '../../shared/types.js'
import type { StylePackGenerationContext } from '../services/spriteGenerator.js'
import type { CharacterStore, UpdateCharacterDraftPatch } from '../storage/characterStore.js'
import { assertSafeNormalizedId, hasUnsafeRawId, sanitizeId } from '../storage/fsUtils.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
  type GameScopedStores,
} from '../storage/gameProjectStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'

export interface ResolvedGameContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  stores: GameScopedStores
}

export interface ResolveHttpScopeOptions {
  /** Restrict accepted scope kind ('game' | 'styles' | 'any'). Default: 'any'. */
  expectedScopeKind?: 'game' | 'styles' | 'any'
  /** Optional fallback gameId parsed from JSON body (e.g. keepalive flush-draft). */
  bodyGameId?: string
  /** Optional custom game existence checker (primarily for isolated unit tests). */
  verifyGameExists?: (gameId: string) => boolean
  /** Custom 400 error message when neither gameId nor scope=styles is provided. */
  missingScopeMessage?: string
  /** Optional suffix appended to 404 missing-game error message before the trailing period. */
  notFoundSuffix?: string
}

/**
 * Single source of truth for normalizing and validating a path-safe identifier inside tRPC routers.
 */
export function assertSafeTrpcId(
  rawId: string,
  label: string,
  fallbackPrefix: string,
  maxLength = 48
): string {
  try {
    return assertSafeNormalizedId(rawId, label, fallbackPrefix, maxLength)
  } catch (err) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: err instanceof Error ? err.message : `非法的${label}。`,
      cause: err,
    })
  }
}

/**
 * Single source of truth for resolving a Game Project context (ID validation -> game record ->
 * locked StylePack -> normalized StyleCapabilities -> isolated per-game stores).
 */
export function resolveGameContext(rawGameId: string): ResolvedGameContext {
  const safeId = assertSafeTrpcId(rawGameId, '游戏项目 ID', 'game', 48)
  const game = loadGameProject(safeId)
  if (!game) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `游戏项目 "${safeId}" 不存在。`,
    })
  }
  const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
  if (!stylePack) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: `游戏项目「${game.name}」绑定的风格包 "${game.stylePackId}" 缺失，请检查风格库。`,
    })
  }
  const capabilities = normalizeStyleCapabilities(
    stylePack.techSpecs.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const anchorDataUrl = readStyleAnchorDataUrl(stylePack.id, 'neutral_char')

  return {
    gameId: game.id,
    game,
    stylePack,
    capabilities,
    styleContext: { pack: stylePack, anchorDataUrl },
    stores: getGameScopedStores(game.id),
  }
}

/**
 * Single source of truth for validating a tRPC `JobScope` (`{ kind: 'game', gameId }` or `{ kind: 'styles' }`).
 */
export function resolveTrpcJobScope(
  rawScope: JobScope,
  options?: { verifyGameExists?: (gameId: string) => boolean }
): JobScope {
  if (rawScope.kind === 'styles') {
    return { kind: 'styles' }
  }
  const safeId = assertSafeTrpcId(rawScope.gameId, '游戏项目 ID', 'game', 48)
  const exists = options?.verifyGameExists
    ? options.verifyGameExists(safeId)
    : Boolean(loadGameProject(safeId))
  if (!exists) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `游戏项目 "${safeId}" 不存在。`,
    })
  }
  return { kind: 'game', gameId: safeId }
}

/**
 * Single source of truth for resolving `gameId` / `X-Game-Id` / `scope=styles` on Express HTTP routes
 * (`uploadRoutes`, `assetRoutes`, `jobStreamRoutes`, `flush-draft`).
 */
export function resolveHttpScope(
  req: Request,
  options: ResolveHttpScopeOptions = {}
): { scope: JobScope } | { status: number; error: string } {
  const expected = options.expectedScopeKind ?? 'any'
  const scopeParam = typeof req.query.scope === 'string' ? req.query.scope.trim() : ''
  if (scopeParam === 'styles') {
    if (expected === 'game') {
      return { status: 400, error: '该资产类型属于具体游戏项目，请提供 gameId。' }
    }
    return { scope: { kind: 'styles' } }
  }

  if (expected === 'styles') {
    return { status: 400, error: '风格资产请求请指定 ?scope=styles。' }
  }

  const rawGameId =
    (typeof req.query.gameId === 'string' && req.query.gameId.trim()) ||
    (typeof req.header('x-game-id') === 'string' && req.header('x-game-id')!.trim()) ||
    (typeof options.bodyGameId === 'string' && options.bodyGameId.trim()) ||
    ''

  if (!rawGameId) {
    return {
      status: 400,
      error:
        options.missingScopeMessage ||
        '缺少作用域：请提供 ?gameId=<id>（或 X-Game-Id）或 ?scope=styles。',
    }
  }

  if (hasUnsafeRawId(rawGameId)) {
    return { status: 400, error: '非法的游戏项目 ID。' }
  }

  const cleaned = rawGameId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!cleaned) {
    return { status: 400, error: '非法的游戏项目 ID。' }
  }

  const safeGameId = sanitizeId(rawGameId, 'game', 48)
  const exists = options.verifyGameExists
    ? options.verifyGameExists(safeGameId)
    : Boolean(loadGameProject(safeGameId))
  if (!exists) {
    return {
      status: 404,
      error: `游戏项目 "${safeGameId}" 不存在${options.notFoundSuffix ?? ''}。`,
    }
  }

  return { scope: { kind: 'game', gameId: safeGameId } }
}

/**
 * Lock character generation fields (`stylePackId`, `style`, `perspective`, `sourceRenderMode`,
 * `spriteSize`) to the game's bound StylePack.
 */
export function lockCharacterConfigToStylePack(
  config: CharacterConfig,
  stylePack: StylePack
): CharacterConfig {
  return {
    ...config,
    stylePackId: stylePack.id,
    style: stylePackToLegacyCharacterStyle(stylePack),
    perspective: stylePack.techSpecs.perspective,
    sourceRenderMode: stylePack.techSpecs.sourceRenderMode,
    spriteSize: stylePack.techSpecs.defaultSpriteSize,
  }
}

/**
 * Shared character draft patch applier used by both `trpc.character.updateConfig` and
 * `POST /api/characters/:id/flush-draft`. Locks config to StylePack, clamps processConfig
 * to StyleCapabilities, and commits all fields (including batch calibrations & actionOffsets)
 * in a single `asset.json` write.
 */
export function applyCharacterDraftPatch(
  store: CharacterStore,
  charId: string,
  stylePack: StylePack,
  capabilities: StyleCapabilities,
  patch: UpdateCharacterDraftPatch
): CharacterView {
  const existing = store.get(charId)
  if (!existing) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `角色 "${charId}" 不存在。`,
    })
  }

  const lockedConfig = patch.config
    ? lockCharacterConfigToStylePack({ ...existing.config, ...patch.config }, stylePack)
    : undefined

  return store.applyDraftPatch(
    charId,
    {
      ...patch,
      ...(lockedConfig !== undefined ? { config: lockedConfig } : {}),
    },
    {
      capabilities,
      defaultSpriteSize: stylePack.techSpecs.defaultSpriteSize,
    }
  )
}
