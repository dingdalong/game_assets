import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { sanitizeId } from '../../storage/fsUtils.js'
import { defaultGameProjectStore } from '../../storage/gameProjectStore.js'
import { defaultStyleStore, type StylePackStore } from '../../storage/stylePackStore.js'
import type { StylePack, StylePackRefInfo, StylePackSummary } from '../../../shared/types.js'
import { publicProcedure, router } from '../trpc.js'

function assertSafeStylePackId(rawId: string): string {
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
      message: '非法的风格包 ID。',
    })
  }
  const cleaned = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!cleaned) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: '非法的风格包 ID。',
    })
  }
  return sanitizeId(trimmed, 'style', 48)
}

const getStylePackInputSchema = z.object({
  id: z.string().trim().min(1, '缺少风格包 ID。').max(128),
})

export interface StylePacksRouterDeps {
  styleStore?: StylePackStore
  findGamesReferencingStylePack?: (stylePackId: string) => StylePackRefInfo[]
}

export function createStylePacksRouter(deps: StylePacksRouterDeps = {}) {
  const styleStore = deps.styleStore ?? defaultStyleStore
  const findReferencingGames =
    deps.findGamesReferencingStylePack ?? defaultGameProjectStore.findGamesReferencingStylePack

  return router({
    list: publicProcedure.query((): StylePackSummary[] =>
      styleStore.listStylePacks(findReferencingGames)
    ),

    get: publicProcedure.input(getStylePackInputSchema).query(({ input }): StylePack => {
      const safeId = assertSafeStylePackId(input.id)
      const pack = styleStore.loadStylePack(safeId, findReferencingGames)
      if (!pack) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `风格包 "${safeId}" 不存在。`,
        })
      }
      return pack
    }),
  })
}

export const stylePacksRouter = createStylePacksRouter()
