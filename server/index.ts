import express from 'express'
import cors from 'cors'
import path from 'node:path'
import fs from 'node:fs'
import {
  getApiKey,
  getKeySource,
  getMaskedApiKey,
  getNetworkProxyStatus,
} from './config.js'
import { createSystemRouter } from './routes/systemRoutes.js'
import { createGameRouter } from './routes/gameRoutes.js'
import { createCharacterRouter } from './routes/characterRoutes.js'
import { createStyleRouter } from './routes/styleRoutes.js'
import { createModularRouter } from './routes/modularRoutes.js'
import { createSceneRouter } from './routes/sceneRoutes.js'
import { createPropRouter } from './routes/propRoutes.js'
import { createUiRouter } from './routes/uiRoutes.js'
import { createBundleRouter } from './routes/bundleRoutes.js'

const app = express()
const PORT = Number(process.env.PORT || 3001)

app.use(cors())
app.use(express.json({ limit: '80mb' }))

// Modular Domain Routers (System / Game Projects / Characters / Style Lab / Modular / Scenes / Props / UI / Global Bundle)
app.use(createSystemRouter())
app.use(createGameRouter())
app.use(createCharacterRouter())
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
})
server.requestTimeout = 300_000
server.headersTimeout = 305_000
