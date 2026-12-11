import express from 'express'
import cors from 'cors'
import path from 'node:path'
import fs from 'node:fs'
import * as trpcExpress from '@trpc/server/adapters/express'
import {
  getApiKey,
  getKeySource,
  getMaskedApiKey,
  getNetworkProxyStatus,
} from './config.js'
import { createAssetRouter } from './assets/assetRoutes.js'
import { recoverInterruptedOnStartup } from './jobs/jobEngine.js'
import { createJobStreamRouter } from './routes/jobStreamRoutes.js'
import { createMotionAssetRouter } from './routes/motionAssetRoutes.js'
import { cleanupStaleUploadsOnStartup, createUploadRouter } from './routes/uploadRoutes.js'
import { createSystemRouter } from './routes/systemRoutes.js'
import { createStyleRouter } from './routes/styleRoutes.js'
import { createModularRouter } from './routes/modularRoutes.js'
import { createSceneRouter } from './routes/sceneRoutes.js'
import { createPropRouter } from './routes/propRoutes.js'
import { createUiRouter } from './routes/uiRoutes.js'
import { createBundleRouter } from './routes/bundleRoutes.js'
import { appRouter } from './trpc/appRouter.js'
import { createCharacterDraftFlushRouter } from './trpc/routers/character.js'
import { createTrpcContext } from './trpc/trpc.js'

const app = express()
const PORT = Number(process.env.PORT || 3001)

const startupRecovery = recoverInterruptedOnStartup()
const startupUploadCleanup = cleanupStaleUploadsOnStartup()

app.use(cors())

// Binary upload endpoint must run before express.json so raw bodies are never parsed as JSON
app.use(createUploadRouter())
app.use(express.json({ limit: '80mb' }))

// tRPC Control Plane & Native SSE Job Stream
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

// Modular Domain Routers (Sync Export / Style Lab / Modular / Scenes / Props / UI / Global Bundle)
app.use(createSystemRouter())
app.use(createStyleRouter())
app.use(createModularRouter())
app.use(createSceneRouter())
app.use(createPropRouter())
app.use(createUiRouter())
app.use(createBundleRouter())

// Production static fallback if dist/ exists
const DIST_DIR = path.join(process.cwd(), 'dist')
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR))
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'))
  })
}

const server = app.listen(PORT, () => {
  console.log(`[PixelForge API] Listening on http://localhost:${PORT}`)
  console.log(
    `[PixelForge API] Gemini Key: ${getApiKey() ? `${getMaskedApiKey()} (${getKeySource()})` : 'Not configured (Demo Mode ready)'}`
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
