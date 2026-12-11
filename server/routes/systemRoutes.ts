import { Router } from 'express'
import { getGameScopedStores, loadGameProject } from '../storage/gameProjectStore.js'
import { syncFilesToDisk } from '../storage/syncExport.js'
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
          ? getGameScopedStores(gameId).characters.syncExport(body.projectId, {
              targetDir: body.targetDir,
              createSubfolder: body.createSubfolder,
              subfolderSlug: body.subfolderSlug,
              files: body.files,
            })
          : syncFilesToDisk({
              targetDir: body.targetDir,
              createSubfolder: body.createSubfolder,
              subfolderSlug: body.subfolderSlug || body.projectId || 'pixel_asset',
              files: body.files,
            })
      res.json(result)
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
