import { z } from 'zod'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import { jobScopeSchema } from '../../schemas/common.js'
import { resolveTrpcJobScope } from '../gameContext.js'
import { publicProcedure, router } from '../trpc.js'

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
      .query(({ input }) =>
        engine.list(resolveScope(input.scope), {
          includeHidden: input.includeHidden,
          limit: input.limit ?? 100,
          wire: true,
        })
      ),

    cancel: publicProcedure
      .input(z.object({ scope: jobScopeSchema, jobId: jobIdSchema }))
      .mutation(({ input }) => engine.cancel(resolveScope(input.scope), input.jobId)),

    retry: publicProcedure
      .input(z.object({ scope: jobScopeSchema, jobId: jobIdSchema }))
      .mutation(({ input }) => engine.retry(resolveScope(input.scope), input.jobId)),

    hide: publicProcedure
      .input(
        z.object({
          scope: jobScopeSchema,
          jobId: jobIdSchema,
          hidden: z.boolean().default(true),
        })
      )
      .mutation(({ input }) =>
        engine.hide(resolveScope(input.scope), input.jobId, input.hidden)
      ),

    costSummary: publicProcedure
      .input(z.object({ scope: jobScopeSchema }))
      .query(({ input }) => engine.costSummary(resolveScope(input.scope))),
  })
}

export const jobsRouter = createJobsRouter()
