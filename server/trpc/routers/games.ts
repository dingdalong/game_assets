import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import { sanitizeId } from '../../storage/fsUtils.js'
import {
  defaultGameProjectStore,
  type GameProjectStore,
  type UpdateGameProjectPatch,
} from '../../storage/gameProjectStore.js'
import { defaultStyleStore, type StylePackStore } from '../../storage/stylePackStore.js'
import type {
  ColorGradeConfig,
  CrossAssetStyleAudit,
  GameProject,
  GameProjectSummary,
  PaperDollRigConfig,
  StylePack,
  UiHudThemeBinding,
} from '../../../shared/types.js'
import { publicProcedure, router } from '../trpc.js'

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
}

function assertSafePathId(
  rawId: string,
  label: string,
  fallbackPrefix: string,
  maxLength = 48
): string {
  const trimmed = rawId.trim()
  if (
    !trimmed ||
    trimmed.startsWith('.') ||
    trimmed.startsWith('_') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `非法的${label}。`,
    })
  }
  const cleaned = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!cleaned) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `非法的${label}。`,
    })
  }
  return sanitizeId(trimmed, fallbackPrefix, maxLength)
}

const getGameInputSchema = z.object({
  id: z.string().trim().min(1, '缺少游戏项目 ID。').max(128),
  recordLastOpened: z.boolean().optional(),
})

const createGameInputSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1, '请输入游戏项目名称。').max(120),
  description: z.string().max(1000).optional(),
  stylePackId: z.string().trim().min(1, '创建游戏项目时必须先选择一套风格包。').max(128),
})

const updateGameInputSchema = z.object({
  id: z.string().trim().min(1, '缺少游戏项目 ID。').max(128),
  name: z.string().trim().min(1, '游戏项目名称不能为空。').max(120).optional(),
  description: z.string().max(1000).optional(),
  stylePackId: z.string().trim().min(1).max(128).optional(),
  colorGrade: z
    .custom<ColorGradeConfig>((v) => isPlainObject(v), 'colorGrade 必须是合法的对象配置')
    .optional(),
  paperDollRig: z
    .custom<PaperDollRigConfig>((v) => isPlainObject(v), 'paperDollRig 必须是合法的对象配置')
    .optional(),
  uiHudBinding: z
    .custom<UiHudThemeBinding>((v) => isPlainObject(v), 'uiHudBinding 必须是合法的对象配置')
    .optional(),
  lastBundleAudit: z
    .custom<CrossAssetStyleAudit>((v) => isPlainObject(v), 'lastBundleAudit 必须是合法的对象')
    .nullable()
    .optional(),
  lastOpenedCharacterId: z.string().max(128).nullable().optional(),
  lastOpenedSceneId: z.string().max(128).nullable().optional(),
})

const deleteGameInputSchema = z.object({
  id: z.string().trim().min(1, '缺少游戏项目 ID。').max(128),
})

export interface GameProjectDetail {
  game: GameProject
  summary: GameProjectSummary
  stylePack: StylePack | null
}

export interface DeleteGameResult {
  ok: true
  deletedId: string
  nextGameId: string | null
}

export interface GamesRouterDeps {
  gameStore?: GameProjectStore
  styleStore?: StylePackStore
  engine?: Pick<JobEngine, 'purgeScope'>
}

export function createGamesRouter(deps: GamesRouterDeps = {}) {
  const gameStore = deps.gameStore ?? defaultGameProjectStore
  const styleStore = deps.styleStore ?? defaultStyleStore
  const engine = deps.engine ?? jobEngine

  const buildDetail = (game: GameProject): GameProjectDetail => ({
    game,
    summary: gameStore.toSummary(game),
    stylePack: styleStore.loadStylePack(game.stylePackId, gameStore.findGamesReferencingStylePack),
  })

  return router({
    list: publicProcedure.query((): GameProjectSummary[] => gameStore.listGameProjects()),

    get: publicProcedure.input(getGameInputSchema).query(({ input }): GameProjectDetail => {
      const safeId = assertSafePathId(input.id, '游戏项目 ID', 'game', 48)
      const game = gameStore.loadGameProject(safeId)
      if (!game) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `游戏项目 "${safeId}" 不存在。`,
        })
      }
      if (input.recordLastOpened !== false) {
        const ws = gameStore.getStudioConfig()
        if (ws.lastOpenedGameId !== game.id) {
          gameStore.updateStudioConfig({ lastOpenedGameId: game.id })
        }
      }
      return buildDetail(game)
    }),

    create: publicProcedure.input(createGameInputSchema).mutation(({ input }): GameProjectDetail => {
      const safeCustomId =
        input.id !== undefined ? assertSafePathId(input.id, '游戏项目 ID', 'game', 48) : undefined
      const safeStylePackId = assertSafePathId(input.stylePackId, '风格包 ID', 'style', 48)
      try {
        const game = gameStore.createGameProject({
          id: safeCustomId,
          name: input.name,
          description: input.description,
          stylePackId: safeStylePackId,
        })
        gameStore.updateStudioConfig({ lastOpenedGameId: game.id })
        return buildDetail(game)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[PixelForge tRPC] !! games.create failed: ${message}`)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message,
          cause: err,
        })
      }
    }),

    update: publicProcedure.input(updateGameInputSchema).mutation(({ input }): GameProjectDetail => {
      const safeId = assertSafePathId(input.id, '游戏项目 ID', 'game', 48)
      const existing = gameStore.loadGameProject(safeId)
      if (!existing) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `游戏项目 "${safeId}" 不存在。`,
        })
      }
      const patch: UpdateGameProjectPatch = {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.stylePackId !== undefined ? { stylePackId: input.stylePackId } : {}),
        ...(input.colorGrade !== undefined ? { colorGrade: input.colorGrade } : {}),
        ...(input.paperDollRig !== undefined ? { paperDollRig: input.paperDollRig } : {}),
        ...(input.uiHudBinding !== undefined ? { uiHudBinding: input.uiHudBinding } : {}),
        ...(input.lastBundleAudit !== undefined ? { lastBundleAudit: input.lastBundleAudit } : {}),
        ...(input.lastOpenedCharacterId !== undefined
          ? { lastOpenedCharacterId: input.lastOpenedCharacterId }
          : {}),
        ...(input.lastOpenedSceneId !== undefined
          ? { lastOpenedSceneId: input.lastOpenedSceneId }
          : {}),
      }
      try {
        const updated = gameStore.updateGameProject(existing.id, patch)
        return buildDetail(updated)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[PixelForge tRPC] !! games.update failed (id=${existing.id}): ${message}`)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message,
          cause: err,
        })
      }
    }),

    delete: publicProcedure.input(deleteGameInputSchema).mutation(({ input }): DeleteGameResult => {
      const safeId = assertSafePathId(input.id, '游戏项目 ID', 'game', 48)
      const existing = gameStore.loadGameProject(safeId)
      if (!existing) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `游戏项目 "${safeId}" 不存在。`,
        })
      }
      // Cancel in-flight jobs and clear in-memory scope state before deleting `games/<id>/`
      // so async teardown can never recreate `_jobs/`.
      engine.purgeScope({ kind: 'game', gameId: existing.id })
      const ok = gameStore.deleteGameProject(existing.id)
      if (!ok) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `游戏项目 "${safeId}" 不存在。`,
        })
      }
      const ws = gameStore.getStudioConfig()
      let nextGameId = ws.lastOpenedGameId ?? null
      if (
        ws.lastOpenedGameId === existing.id ||
        ws.lastOpenedGameId === safeId ||
        ws.lastOpenedGameId === input.id
      ) {
        const remaining = gameStore.listGameProjects()
        nextGameId = remaining[0]?.id ?? null
        gameStore.updateStudioConfig({ lastOpenedGameId: nextGameId })
      }
      return {
        ok: true,
        deletedId: existing.id,
        nextGameId,
      }
    }),
  })
}

export const gamesRouter = createGamesRouter()
