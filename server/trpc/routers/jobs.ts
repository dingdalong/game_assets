import { z } from 'zod'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import { resolveTrpcJobScope } from '../gameContext.js'
import { mapRouterError as mapJobEngineError } from '../routerHelpers.js'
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

export function createJobsRouter(options: JobsRouterOptions = {}) {
  const engine = options.engine ?? jobEngine
  const resolveScope = (scope: z.infer<typeof jobScopeSchema>) =>
    resolveTrpcJobScope(scope, options)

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
        const scope = resolveScope(input.scope)
        return engine.list(scope, {
          includeHidden: input.includeHidden,
          limit: input.limit ?? 100,
          wire: true,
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
        const scope = resolveScope(input.scope)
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
        const scope = resolveScope(input.scope)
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
        const scope = resolveScope(input.scope)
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
        const scope = resolveScope(input.scope)
        return engine.costSummary(scope)
      }),
  })
}

export const jobsRouter = createJobsRouter()
