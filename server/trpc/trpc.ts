import { initTRPC, TRPCError } from '@trpc/server'
import type { CreateExpressContextOptions } from '@trpc/server/adapters/express'
import type { Request, Response } from 'express'
import { ZodError, z } from 'zod'
import { getApiKey } from '../config.js'
import { formatGeminiError } from '../services/geminiClient.js'
import type { StylePackGenerationContext } from '../services/spriteGenerator.js'
import { sanitizeId } from '../storage/fsUtils.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
  type GameScopedStores,
} from '../storage/gameProjectStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'
import {
  normalizeStyleCapabilities,
  type GameProject,
  type StyleCapabilities,
  type StylePack,
} from '../../shared/types.js'

export interface TrpcContext {
  req?: Request
  res?: Response
}

export interface GameTrpcContext extends TrpcContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  stores: GameScopedStores
}

export function createTrpcContext(opts?: CreateExpressContextOptions): TrpcContext {
  return {
    req: opts?.req,
    res: opts?.res,
  }
}

const SENSITIVE_KEY_RE = /(api[-_]?key|secret|token|password|authorization|cookie)/i
const API_KEY_VALUE_RE = /\b(AIza[0-9A-Za-z_-]{16,}|AQ\.[0-9A-Za-z._-]{12,})\b/g
const BEARER_VALUE_RE = /\bBearer\s+[0-9A-Za-z._-]{12,}\b/gi

/**
 * Scrub accidental API keys or bearer tokens from any log or formatted error message.
 */
export function redactSensitiveText(text: string): string {
  let out = text
    .replace(API_KEY_VALUE_RE, '••••REDACTED')
    .replace(BEARER_VALUE_RE, 'Bearer ••••REDACTED')
  const activeKey = getApiKey()
  if (activeKey && activeKey.length >= 8 && out.includes(activeKey)) {
    out = out.split(activeKey).join('••••REDACTED')
  }
  return out
}

function summarizeInputForLog(input: unknown, depth = 0): unknown {
  if (input === null || input === undefined) return input
  if (typeof input === 'string') {
    if (input.startsWith('data:')) {
      return `[dataUrl len=${input.length}]`
    }
    const scrubbed = redactSensitiveText(input)
    return scrubbed.length > 120 ? `${scrubbed.slice(0, 120)}…(len=${scrubbed.length})` : scrubbed
  }
  if (typeof input === 'number' || typeof input === 'boolean') return input
  if (Array.isArray(input)) {
    if (depth >= 2) return `[Array(${input.length})]`
    return input.slice(0, 8).map((v) => summarizeInputForLog(v, depth + 1))
  }
  if (typeof input === 'object') {
    if (depth >= 2) return '[Object]'
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]'
      } else {
        out[key] = summarizeInputForLog(val, depth + 1)
      }
    }
    return out
  }
  return String(input)
}

function formatZodIssues(err: ZodError): string {
  const parts = err.issues.slice(0, 5).map((issue) => {
    const field = issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
    return `${field}${issue.message}`
  })
  return parts.length > 0 ? `请求参数校验失败：${parts.join('；')}` : '请求参数校验失败。'
}

const t = initTRPC.context<TrpcContext>().create({
  errorFormatter({ shape, error }) {
    const isZod = error.cause instanceof ZodError
    let formattedMessage: string
    if (isZod) {
      formattedMessage = formatZodIssues(error.cause)
    } else if (error.code === 'INTERNAL_SERVER_ERROR' && error.cause) {
      formattedMessage = redactSensitiveText(formatGeminiError(error.cause))
    } else {
      formattedMessage = redactSensitiveText(formatGeminiError(error))
    }

    const flattenedZodError = isZod
      ? (() => {
          const flat = z.flattenError(error.cause)
          return {
            formErrors: flat.formErrors,
            fieldErrors: flat.fieldErrors as Record<string, string[] | undefined>,
          }
        })()
      : null

    return {
      ...shape,
      message: formattedMessage,
      data: {
        ...shape.data,
        zodError: flattenedZodError,
      },
    }
  },
})

const loggingMiddleware = t.middleware(async ({ path, type, getRawInput, next }) => {
  const startedAt = Date.now()
  let meta = ''
  try {
    const rawInput = await getRawInput()
    if (rawInput !== undefined) {
      meta = ` input=${JSON.stringify(summarizeInputForLog(rawInput))}`
    }
  } catch {
    // Ignore unparseable raw input during logging
  }
  console.log(`[PixelForge tRPC] -> ${type} ${path}${meta}`)

  const result = await next()
  const sec = ((Date.now() - startedAt) / 1000).toFixed(2)
  if (result.ok) {
    console.log(`[PixelForge tRPC] <- ${type} ${path} OK in ${sec}s`)
  } else {
    const cause = result.error.cause ?? result.error
    const msg =
      cause instanceof ZodError
        ? formatZodIssues(cause)
        : redactSensitiveText(formatGeminiError(cause))
    console.error(
      `[PixelForge tRPC] !! ${type} ${path} FAILED (${result.error.code}) in ${sec}s: ${msg}`
    )
  }
  return result
})

export const router = t.router
export const createCallerFactory = t.createCallerFactory
export const publicProcedure = t.procedure.use(loggingMiddleware)

const gameIdInputSchema = z.object({
  gameId: z.string().trim().min(1, '请先创建或选择一个游戏项目（缺少 gameId）。'),
})

/**
 * Procedure scoped to a specific Game Project.
 * Validates and sanitizes `gameId`, resolves the game record, its locked StylePack
 * (with inheritance applied), normalized `StyleCapabilities`, and isolated per-game stores.
 */
export const gameProcedure = publicProcedure
  .input(gameIdInputSchema)
  .use(async ({ ctx, input, next }) => {
    const rawId = input.gameId
    if (rawId.includes('..') || rawId.includes('/') || rawId.includes('\\') || rawId.includes('\0')) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: '非法的游戏项目 ID。',
      })
    }
    const safeId = sanitizeId(rawId, 'game', 48)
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
      stylePack.fusion.artRoute,
      stylePack.capabilities,
      stylePack.techSpecs.defaultSpriteSize
    )
    const anchorDataUrl = readStyleAnchorDataUrl(stylePack.id, 'neutral_char')

    const nextCtx: GameTrpcContext = {
      ...ctx,
      gameId: game.id,
      game,
      stylePack,
      capabilities,
      styleContext: { pack: stylePack, anchorDataUrl },
      stores: getGameScopedStores(game.id),
    }

    return next({ ctx: nextCtx })
  })
