import express, { type NextFunction, type Request, type Response } from 'express'
import cors from 'cors'
import path from 'node:path'
import fs from 'node:fs'
import * as trpcExpress from '@trpc/server/adapters/express'
import {
  getApiKey,
  getKeySource,
  getMaskedApiKey,
  getNetworkProxyStatus,
  redactSensitiveText,
} from './config.js'
import { createAssetRouter } from './assets/assetRoutes.js'
import { recoverInterruptedOnStartup } from './jobs/jobEngine.js'
import { registerBillingGameNameResolver } from './storage/billingStore.js'
import { loadGameProject } from './storage/gameProjectStore.js'
import { createJobStreamRouter } from './routes/jobStreamRoutes.js'
import { createMotionAssetRouter } from './routes/motionAssetRoutes.js'
import {
  cleanupStaleUploadsOnStartup,
  createUploadRouter,
  startPeriodicUploadCleanup,
} from './routes/uploadRoutes.js'
import { appRouter } from './trpc/appRouter.js'
import { createCharacterDraftFlushRouter } from './trpc/routers/character.js'
import { createTrpcContext } from './trpc/trpc.js'

const app = express()
const PORT = Number(process.env.PORT || 3001)

const startupRecovery = recoverInterruptedOnStartup()
const startupUploadCleanup = cleanupStaleUploadsOnStartup()
startPeriodicUploadCleanup()

registerBillingGameNameResolver((gameId) => {
  try {
    return loadGameProject(gameId)?.name ?? null
  } catch {
    return null
  }
})

const LOCAL_STUDIO_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || LOCAL_STUDIO_ORIGIN_RE.test(origin)) {
        cb(null, true)
        return
      }
      cb(null, false)
    },
  })
)

// Binary upload endpoint must run before express.json so raw bodies are never parsed as JSON
app.use(createUploadRouter())
app.use(express.json({ limit: '2mb' }))

// tRPC Control Plane & Data-Plane Express Routes
app.use(
  '/api/trpc',
  trpcExpress.createExpressMiddleware({
    router: appRouter,
    createContext: createTrpcContext,
  })
)
app.use(createJobStreamRouter())
app.use(createAssetRouter())
app.use(createMotionAssetRouter())
app.use(createCharacterDraftFlushRouter())

// Production static fallback if dist/ exists
const DIST_DIR = path.join(process.cwd(), 'dist')
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR))
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'))
  })
}

// Global Express fallback error handler: always log sanitized context and respond with JSON (never HTML)
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err)
    return
  }
  const errObj = err as { status?: number; statusCode?: number; type?: string; message?: string } | null
  const rawStatus =
    typeof errObj?.status === 'number'
      ? errObj.status
      : typeof errObj?.statusCode === 'number'
        ? errObj.statusCode
        : 500
  const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500
  const safeMsg = redactSensitiveText(
    err instanceof Error ? err.message : String(errObj?.message || err || '内部服务器错误。')
  )
  console.error(`[PixelForge HTTP] !! ${req.method} ${req.originalUrl} (${status}): ${safeMsg}`)
  res.status(status).json({ error: safeMsg })
})

const server = app.listen(PORT, () => {
  console.log(`[PixelForge API] Listening on http://localhost:${PORT}`)
  console.log(
    `[PixelForge API] Gemini Key: ${getApiKey() ? `${getMaskedApiKey()} (${getKeySource()})` : 'Not configured'}`
  )
  console.log(`[PixelForge API] Network Egress: ${getNetworkProxyStatus().label}`)
  console.log(
    `[PixelForge API] Job Engine: ready (recovered=${startupRecovery.recoveredCount} interrupted across ${startupRecovery.scannedScopes} scopes, cleaned=${startupUploadCleanup.removedCount} stale uploads)`
  )
  console.log(
    '[PixelForge API] Endpoints: /api/trpc (tRPC) · /api/jobs/stream (SSE) · /api/uploads (Raw) · /api/assets (Immutable) · /api/motions (Media)'
  )
})
server.requestTimeout = 300_000
server.headersTimeout = 305_000
