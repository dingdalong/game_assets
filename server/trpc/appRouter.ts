import { createCallerFactory, router } from './trpc.js'
import { characterRouter } from './routers/character.js'
import { gamesRouter } from './routers/games.js'
import { jobsRouter } from './routers/jobs.js'
import { motionsRouter } from './routers/motions.js'
import { stylePacksRouter } from './routers/stylePacks.js'
import { systemRouter } from './routers/system.js'

export const appRouter = router({
  system: systemRouter,
  games: gamesRouter,
  stylePacks: stylePacksRouter,
  jobs: jobsRouter,
  character: characterRouter,
  motions: motionsRouter,
})

export type AppRouter = typeof appRouter

export const createAppCaller = createCallerFactory(appRouter)
