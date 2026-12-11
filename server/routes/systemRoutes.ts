import { Router } from 'express'
import { getGameScopedStores, loadGameProject } from '../storage/gameProjectStore.js'
import { syncExportToDisk } from '../storage/projectStore.js'
import type { SyncExportFilePayload } from '../../shared/types.js'
import { extractGameIdFromRequest } from './routeUtils.js'

export function createSystemRouter(): Router {
  const router = Router()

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
