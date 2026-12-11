import fs from 'node:fs'
import { Router } from 'express'
import {
  DIRECTIONS_8,
  type Direction8,
  type MotionRenderStyle,
  type PerspectiveMode,
} from '../../shared/types.js'
import { redactSensitiveText } from '../config.js'
import { SHARED_MANNEQUIN_MESH_PATH } from '../services/mannequinRasterizer.js'
import { getMotionAssetFile, getMotionEntry } from '../services/motionLibrary.js'
import { ensureMotionTemplateMp4 } from '../services/motionTemplates.js'

const VALID_DIRS = new Set<string>(DIRECTIONS_8)
const VALID_PERSPECTIVES = new Set<string>(['topdown_34', 'isometric', 'rpg_classic'])

/**
 * Data-plane Express routes for streaming global 3D motion binaries (`.glb` / `.bvh`),
 * the shared mannequin mesh, and rendered 3s OpenPose / clay reference MP4 templates.
 *
 * Strictly follows L-012: passes `dotfiles: 'allow'` to `res.sendFile` (for `.cache/` MP4s)
 * and sets `maxAge` / `headers` inside `sendFile` options so 404 errors are never cached.
 */
export function createMotionAssetRouter(): Router {
  const router = Router()

  router.get('/api/motions/mannequin-mesh', (_req, res) => {
    if (!fs.existsSync(SHARED_MANNEQUIN_MESH_PATH)) {
      res.status(404).json({ error: '未找到共享 3D 素模网格文件。' })
      return
    }
    res.sendFile(SHARED_MANNEQUIN_MESH_PATH, {
      dotfiles: 'allow',
      maxAge: '1d',
      headers: { 'Content-Type': 'model/gltf-binary' },
    })
  })

  router.get('/api/motions/:id/asset', (req, res) => {
    const asset = getMotionAssetFile(req.params.id)
    if (!asset) {
      res.status(404).json({ error: '未找到对应的 3D 动作文件。' })
      return
    }
    res.sendFile(asset.absPath, {
      dotfiles: 'allow',
      maxAge: '1h',
      headers: { 'Content-Type': asset.mimeType },
    })
  })

  router.get('/api/motions/:id/template-video', async (req, res) => {
    try {
      const rawDir = String(req.query.direction || 'E').toUpperCase()
      const direction = (VALID_DIRS.has(rawDir) ? rawDir : 'E') as Direction8
      const rawPersp = String(req.query.perspective || 'topdown_34')
      const perspective = (
        VALID_PERSPECTIVES.has(rawPersp) ? rawPersp : 'topdown_34'
      ) as PerspectiveMode
      const rawStyle = String(req.query.style || 'openpose')
      const style: MotionRenderStyle =
        rawStyle === 'clay_mannequin' ? 'clay_mannequin' : 'openpose'
      const wantsDownload = req.query.download === '1' || req.query.download === 'true'

      if (!getMotionEntry(req.params.id)) {
        res.status(404).json({
          error: `动作 "${req.params.id}" 不在动作库中，请先选择内置 CC0 动作或上传 .glb/.bvh 文件。`,
        })
        return
      }

      const { mp4Path, fromCache } = await ensureMotionTemplateMp4(req.params.id, direction, {
        perspective,
        style,
      })

      const headers: Record<string, string> = {
        'Content-Type': 'video/mp4',
        'X-Template-Cache': fromCache ? 'hit' : 'rendered',
      }
      if (wantsDownload) {
        const safeId = req.params.id.replace(/[^a-zA-Z0-9_-]/g, '_')
        headers['Content-Disposition'] = `attachment; filename="${safeId}_${direction}_${style}.mp4"`
      }

      res.sendFile(mp4Path, {
        dotfiles: 'allow',
        maxAge: '1h',
        headers,
      })
    } catch (err) {
      const safeMsg = redactSensitiveText(err instanceof Error ? err.message : String(err))
      const isNotFound = safeMsg.includes('不在动作库中') || safeMsg.includes('未找到动作')
      console.error(
        `[MotionAssets] !! GET /api/motions/${req.params.id}/template-video failed (${isNotFound ? 404 : 500}): ${safeMsg}`
      )
      res.status(isNotFound ? 404 : 500).json({ error: safeMsg })
    }
  })

  return router
}
