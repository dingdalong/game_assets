import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import { jobEngine, JobLockConflictError, type JobEngine } from '../../jobs/jobEngine.js'
import { sanitizeId } from '../../storage/fsUtils.js'
import { loadGameProject } from '../../storage/gameProjectStore.js'
import { publicProcedure, router } from '../trpc.js'

const jobScopeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('game'),
    gameId: z.string().trim().min(1, '缺少 gameId'),
  }),
  z.object({
    kind: z.literal('styles'),
  }),
])

const jobIdSchema = z.string().trim().min(1, '缺少任务 ID').max(128)

export interface JobsRouterOptions {
  engine?: JobEngine
  verifyGameExists?: (gameId: string) => boolean
}

function resolveValidatedScope(
  scope: z.infer<typeof jobScopeSchema>,
  options: JobsRouterOptions
): JobScope {
  if (scope.kind === 'styles') {
    return { kind: 'styles' }
  }
  const rawId = scope.gameId
  if (
    rawId.includes('..') ||
    rawId.includes('/') ||
    rawId.includes('\\') ||
    rawId.includes('\0')
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: '非法的游戏项目 ID。',
    })
  }
  const safeId = sanitizeId(rawId, 'game', 48)
  const exists = options.verifyGameExists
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

function mapJobEngineError(err: unknown): never {
  if (err instanceof TRPCError) throw err
  if (err instanceof JobLockConflictError) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: err.message,
      cause: err,
    })
  }
  const message = err instanceof Error ? err.message : String(err)
  if (message.includes('不存在')) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message,
      cause: err,
    })
  }
  if (
    message.includes('不支持重试') ||
    message.includes('无法重试') ||
    message.includes('不能隐藏') ||
    message.includes('没有需要重试')
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message,
      cause: err,
    })
  }
  throw new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message,
    cause: err,
  })
}

export function createJobsRouter(options: JobsRouterOptions = {}) {
  const engine = options.engine ?? jobEngine

  return router({
    list: publicProcedure
      .input(
        z.object({
          scope: jobScopeSchema,
          includeHidden: z.boolean().optional(),
          limit: z.number().int().min(1).max(500).optional(),
        })
      )
      .query(({ input }) => {
        const scope = resolveValidatedScope(input.scope, options)
        return engine.list(scope, {
          includeHidden: input.includeHidden,
          limit: input.limit,
        })
      }),

    cancel: publicProcedure
      .input(
        z.object({
          scope: jobScopeSchema,
          jobId: jobIdSchema,
        })
      )
      .mutation(({ input }) => {
        const scope = resolveValidatedScope(input.scope, options)
        try {
          return engine.cancel(scope, input.jobId)
        } catch (err) {
          mapJobEngineError(err)
        }
      }),

    retry: publicProcedure
      .input(
        z.object({
          scope: jobScopeSchema,
          jobId: jobIdSchema,
        })
      )
      .mutation(async ({ input }) => {
        const scope = resolveValidatedScope(input.scope, options)
        try {
          return await engine.retry(scope, input.jobId)
        } catch (err) {
          mapJobEngineError(err)
        }
      }),

    hide: publicProcedure
      .input(
        z.object({
          scope: jobScopeSchema,
          jobId: jobIdSchema,
          hidden: z.boolean().default(true),
        })
      )
      .mutation(({ input }) => {
        const scope = resolveValidatedScope(input.scope, options)
        try {
          return engine.hide(scope, input.jobId, input.hidden)
        } catch (err) {
          mapJobEngineError(err)
        }
      }),

    costSummary: publicProcedure
      .input(
        z.object({
          scope: jobScopeSchema,
        })
      )
      .query(({ input }) => {
        const scope = resolveValidatedScope(input.scope, options)
        return engine.costSummary(scope)
      }),
  })
}

export const jobsRouter = createJobsRouter()
