import { z } from 'zod'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import { jobScopeSchema } from '../../schemas/common.js'
import { billingStore, type BillingStore } from '../../storage/billingStore.js'
import { resolveTrpcJobScope } from '../gameContext.js'
import { publicProcedure, router } from '../trpc.js'

const jobIdSchema = z.string().trim().min(1, '缺少任务 ID').max(128)
const billingRangeSchema = z.enum(['7d', '30d', 'all']).default('30d')

export interface JobsRouterOptions {
  engine?: JobEngine
  billing?: BillingStore
  verifyGameExists?: (gameId: string) => boolean
}

export function createJobsRouter(options: JobsRouterOptions = {}) {
  const engine = options.engine ?? jobEngine
  const billing = options.billing ?? billingStore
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

    billingOverview: publicProcedure
      .input(z.object({ range: billingRangeSchema }).optional())
      .query(({ input }) => billing.getOverview(input?.range ?? '30d')),

    resetBillingLedger: publicProcedure
      .input(
        z.object({
          confirm: z.literal('RESET_BILLING_LEDGER', {
            error: '请明确确认清零全局账本操作。',
          }),
        })
      )
      .mutation(() => {
        billing.reset()
        return billing.getOverview('30d')
      }),
  })
}

export const jobsRouter = createJobsRouter()
