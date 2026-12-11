import { Router } from 'express'
import { jobEngine } from '../jobs/jobEngine.js'
import {
  createGameProject,
  deleteGameProject,
  findGamesReferencingStylePack,
  getStudioConfig,
  listGameProjects,
  loadGameProject,
  toGameProjectSummary,
  updateGameProject,
  updateStudioConfig,
  type CreateGameProjectInput,
  type UpdateGameProjectPatch,
} from '../storage/gameProjectStore.js'
import { loadStylePack } from '../storage/stylePackStore.js'

export function createGameRouter(): Router {
  const router = Router()

  router.get('/api/games', (_req, res) => {
    res.json({ games: listGameProjects() })
  })

  router.post('/api/games', (req, res) => {
    try {
      const body = req.body as CreateGameProjectInput
      const game = createGameProject(body)
      updateStudioConfig({ lastOpenedGameId: game.id })
      const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
      res.json({
        game,
        summary: toGameProjectSummary(game),
        stylePack,
      })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.get('/api/games/:id', (req, res) => {
    const game = loadGameProject(req.params.id)
    if (!game) {
      res.status(404).json({ error: '游戏项目不存在' })
      return
    }
    updateStudioConfig({ lastOpenedGameId: game.id })
    const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
    res.json({
      game,
      summary: toGameProjectSummary(game),
      stylePack,
    })
  })

  router.patch('/api/games/:id', (req, res) => {
    try {
      const game = updateGameProject(req.params.id, req.body as UpdateGameProjectPatch)
      const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
      res.json({
        game,
        summary: toGameProjectSummary(game),
        stylePack,
      })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/games/:id', (req, res) => {
    const existing = loadGameProject(req.params.id)
    if (!existing) {
      res.status(404).json({ error: '游戏项目不存在' })
      return
    }
    // Cancel in-flight jobs and clear in-memory scope state before removing `games/<id>/`
    // (which physically removes `_jobs/` and `_uploads/` alongside all workshop assets).
    jobEngine.purgeScope({ kind: 'game', gameId: existing.id })
    const ok = deleteGameProject(existing.id)
    if (!ok) {
      res.status(404).json({ error: '游戏项目不存在' })
      return
    }
    const ws = getStudioConfig()
    if (ws.lastOpenedGameId === existing.id || ws.lastOpenedGameId === req.params.id) {
      const remaining = listGameProjects()
      updateStudioConfig({ lastOpenedGameId: remaining[0]?.id ?? null })
    }
    res.json({ ok: true })
  })

  return router
}
