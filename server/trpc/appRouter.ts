import { createCallerFactory, router } from './trpc.js'
import { jobsRouter } from './routers/jobs.js'

export const appRouter = router({
  jobs: jobsRouter,
})

export type AppRouter = typeof appRouter

export const createAppCaller = createCallerFactory(appRouter)
