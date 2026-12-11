import { createCallerFactory, router } from './trpc.js'
import { gamesRouter } from './routers/games.js'
import { jobsRouter } from './routers/jobs.js'
import { stylePacksRouter } from './routers/stylePacks.js'
import { systemRouter } from './routers/system.js'

export const appRouter = router({
  system: systemRouter,
  games: gamesRouter,
  stylePacks: stylePacksRouter,
  jobs: jobsRouter,
})

export type AppRouter = typeof appRouter

export const createAppCaller = createCallerFactory(appRouter)
