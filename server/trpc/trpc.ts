import { initTRPC, TRPCError } from '@trpc/server'
import type { CreateExpressContextOptions } from '@trpc/server/adapters/express'
import type { Request, Response } from 'express'
import { ZodError, z } from 'zod'
import { redactSensitiveText } from '../config.js'
import { formatGeminiError } from '../services/geminiClient.js'
import { resolveGameContext, type ResolvedGameContext } from './gameContext.js'
import { isMappedTrpcError, mapRouterError } from './routerHelpers.js'

export interface TrpcContext {
  req?: Request
  res?: Response
}

export interface GameTrpcContext extends TrpcContext, ResolvedGameContext {}

export function createTrpcContext(opts?: CreateExpressContextOptions): TrpcContext {
  return {
    req: opts?.req,
    res: opts?.res,
  }
}

const SENSITIVE_KEY_RE =
  /(api[-_]?key|proxy[-_]?url|secret|token|password|authorization|cookie)/i

export { redactSensitiveText }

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

    const { stack: rawStack, ...restData } = shape.data as Record<string, unknown> & {
      stack?: unknown
    }
    const safeStack =
      process.env.NODE_ENV === 'production'
        ? undefined
        : typeof rawStack === 'string'
          ? redactSensitiveText(rawStack)
          : undefined

    return {
      ...shape,
      message: formattedMessage,
      data: {
        ...restData,
        ...(safeStack !== undefined ? { stack: safeStack } : {}),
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

const errorMappingMiddleware = t.middleware(async ({ next }) => {
  const result = await next()
  if (
    !result.ok &&
    result.error.code === 'INTERNAL_SERVER_ERROR' &&
    !isMappedTrpcError(result.error) &&
    result.error.cause &&
    !(result.error.cause instanceof TRPCError) &&
    !(result.error.cause instanceof ZodError)
  ) {
    mapRouterError(result.error.cause)
  }
  return result
})

export const router = t.router
export const createCallerFactory = t.createCallerFactory
export const publicProcedure = t.procedure.use(loggingMiddleware).use(errorMappingMiddleware)

export const gameIdInputSchema = z.object({
  gameId: z.string().trim().min(1, '请先创建或选择一个游戏项目（缺少 gameId）。'),
})

export const gameContextMiddleware = t.middleware(async ({ ctx, input, next }) => {
  const { gameId } = input as { gameId: string }
  const resolved = resolveGameContext(gameId)
  const nextCtx: GameTrpcContext = {
    ...ctx,
    ...resolved,
  }
  return next({ ctx: nextCtx })
})

/**
 * Procedure scoped to a specific Game Project.
 * Validates and sanitizes `gameId`, resolves the game record, its locked StylePack
 * (with inheritance applied), normalized `StyleCapabilities`, and isolated per-game stores.
 */
export const gameProcedure = publicProcedure.input(gameIdInputSchema).use(gameContextMiddleware)
