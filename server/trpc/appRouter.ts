import { createCallerFactory, router } from './trpc.js'
import { characterRouter } from './routers/character.js'
import { gamesRouter } from './routers/games.js'
import { jobsRouter } from './routers/jobs.js'
import { modularRouter } from './routers/modular.js'
import { motionsRouter } from './routers/motions.js'
import { stylesRouter } from './routers/styles.js'
import { systemRouter } from './routers/system.js'

export const appRouter = router({
  system: systemRouter,
  games: gamesRouter,
  styles: stylesRouter,
  jobs: jobsRouter,
  character: characterRouter,
  modular: modularRouter,
  motions: motionsRouter,
})

export type AppRouter = typeof appRouter

export const createAppCaller = createCallerFactory(appRouter)
