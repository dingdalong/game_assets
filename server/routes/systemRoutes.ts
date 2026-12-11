import { Router } from 'express'
import {
  getApiKey,
  getKeySource,
  getMaskedApiKey,
  getModelSettings,
  getNetworkProxyStatus,
  saveApiKeyToLocalEnv,
  saveProxyUrlToLocalEnv,
  updateModelSettings,
} from '../config.js'
import { formatGeminiError, testGeminiConnection } from '../services/geminiClient.js'
import {
  getGameScopedStores,
  getStudioConfig,
  loadGameProject,
  updateStudioConfig,
} from '../storage/gameProjectStore.js'
import { syncExportToDisk } from '../storage/projectStore.js'
import type {
  ModelSettings,
  StudioStatusResponse,
  StudioWorkspaceConfig,
  SyncExportFilePayload,
} from '../../shared/types.js'
import {
  extractGameIdFromRequest,
  getSdkVersion,
  logApiDone,
  logApiError,
  logApiStart,
} from './routeUtils.js'

export function createSystemRouter(): Router {
  const router = Router()

  router.get('/api/status', (_req, res) => {
    const payload: StudioStatusResponse = {
      configured: Boolean(getApiKey()),
      keySource: getKeySource(),
      maskedKey: getMaskedApiKey(),
      models: getModelSettings(),
      sdkVersion: getSdkVersion(),
      network: getNetworkProxyStatus(),
    }
    res.json(payload)
  })

  router.post('/api/settings', (req, res) => {
    try {
      const { apiKey, proxyUrl, models } = req.body as {
        apiKey?: string
        proxyUrl?: string
        models?: Partial<ModelSettings>
      }
      if (typeof apiKey === 'string') {
        saveApiKeyToLocalEnv(apiKey)
      }
      if (typeof proxyUrl === 'string') {
        const nextNet = saveProxyUrlToLocalEnv(proxyUrl)
        console.log(`[PixelForge API] Network Egress updated: ${nextNet.label}`)
      }
      if (models && typeof models === 'object') {
        updateModelSettings(models)
      }
      const payload: StudioStatusResponse = {
        configured: Boolean(getApiKey()),
        keySource: getKeySource(),
        maskedKey: getMaskedApiKey(),
        models: getModelSettings(),
        sdkVersion: getSdkVersion(),
        network: getNetworkProxyStatus(),
      }
      res.json(payload)
    } catch (err) {
      res.status(400).json({ error: formatGeminiError(err) })
    }
  })

  router.post('/api/test-connection', async (req, res) => {
    const { apiKey, proxyUrl } = req.body as { apiKey?: string; proxyUrl?: string }
    const startedAt = logApiStart('POST /api/test-connection')
    try {
      const keyToTest = typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : getApiKey()
      const settings = getModelSettings()
      const result = await testGeminiConnection(keyToTest, settings.textModel, proxyUrl)
      logApiDone(
        'POST /api/test-connection',
        startedAt,
        `model=${settings.textModel}, egress=${result.egressLabel}`
      )
      res.json(result)
    } catch (err) {
      const error = logApiError('POST /api/test-connection', startedAt, err, proxyUrl)
      res.status(400).json({ ok: false, error })
    }
  })

  router.get('/api/studio-config', (_req, res) => {
    res.json({ config: getStudioConfig() })
  })

  router.put('/api/studio-config', (req, res) => {
    try {
      const patch = req.body as Partial<StudioWorkspaceConfig>
      const config = updateStudioConfig(patch)
      res.json({ config })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/sync-export', (req, res) => {
    try {
      const body = req.body as {
        projectId?: string | null
        targetDir: string
        createSubfolder: boolean
        subfolderSlug: string
        files: SyncExportFilePayload[]
      }
      const gameId = extractGameIdFromRequest(req)
      const result =
        gameId && loadGameProject(gameId)
          ? getGameScopedStores(gameId).characters.syncExportToDisk(body)
          : syncExportToDisk(body)
      res.json(result)
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
