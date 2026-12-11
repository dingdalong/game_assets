import fs from 'node:fs'
import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  decomposeSceneIntoLayers,
  evaluateSceneLayersAudit,
  extractSceneProp,
  extractScenePropsBatchSheet,
  extractSingleSceneLayer,
  generateMasterScene,
  generateSceneAutoTile,
  generateSeamlessGroundTile,
  mendSeamlessTileSeam,
} from '../services/sceneDirector.js'
import {
  applyOpticalAnchoringToSceneLayers,
  measureSeamlessTileScore,
  type TileRollAxis,
} from '../services/sceneLayerMetrics.js'
import { generateRelightMaps } from '../services/relightDirector.js'
import { parseDataUrl, toDataUrl } from '../services/geminiClient.js'
import { updateGameProject } from '../storage/gameProjectStore.js'
import type { UpdateScenePatch } from '../storage/sceneStore.js'
import {
  stylePackToLegacyCharacterStyle,
  type GeminiImageSize,
  type ModelSettings,
  type SceneAspectRatio,
  type SceneAutoTileMode,
  type SceneLayerPlanItem,
  type SceneProject,
} from '../../shared/types.js'
import {
  logApiDone,
  logApiError,
  logApiStart,
  requireGameContext,
  type ResolvedGameContext,
} from './routeUtils.js'
import {
  assertLegacyJobNotAborted,
  resolveLegacyGameScope,
  withLegacyJob,
} from '../jobs/legacyJobAdapter.js'

export function createSceneRouter(): Router {
  const router = Router()

  router.get('/api/scenes', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    res.json({ scenes: ctx.stores.scenes.listScenes() })
  })

  router.post('/api/scenes', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const body = req.body as {
        id?: string
        name: string
        aspectRatio?: SceneAspectRatio
        masterPrompt?: string
        tilePrompt?: string
      }
      const scene = ctx.stores.scenes.createScene({
        id: body.id,
        name: body.name,
        stylePackId: ctx.stylePack.id,
        perspective: ctx.stylePack.techSpecs.perspective,
        aspectRatio: body.aspectRatio,
        masterPrompt: body.masterPrompt,
        tilePrompt: body.tilePrompt,
      })
      updateGameProject(ctx.game.id, { lastOpenedSceneId: scene.id })
      res.json({ scene })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.get('/api/scenes/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    let scene = ctx.stores.scenes.loadScene(req.params.id)
    if (!scene) {
      res.status(404).json({ error: '场景不存在' })
      return
    }
    if (scene.tileFile && !scene.tileSeamMetrics) {
      const tileAbs = ctx.stores.scenes.resolveSceneAssetPath(scene.id, scene.tileFile)
      if (tileAbs && fs.existsSync(tileAbs)) {
        try {
          const metrics = measureSeamlessTileScore(fs.readFileSync(tileAbs))
          scene = ctx.stores.scenes.updateScene(scene.id, { tileSeamMetrics: metrics })
        } catch {
          // Non-fatal metric compute skip
        }
      }
    }
    updateGameProject(ctx.game.id, { lastOpenedSceneId: scene.id })
    res.json({ scene })
  })

  async function recomputeLocalRecompositeAndAudit(
    ctx: ResolvedGameContext,
    scene: SceneProject,
    options?: { applyOpticalAnchoring?: boolean; runVisionAudit?: boolean }
  ): Promise<SceneProject> {
    if (!scene.masterFile || scene.layers.length === 0) return scene
    const masterDataUrl = ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.masterFile)
    if (!masterDataUrl) return scene
    const loadedLayers: Array<{
      id: string
      index: number
      label: string
      role: SceneLayerPlanItem['role']
      isOpaque: boolean
      transparentRatio: number
      parallaxSpeed: number
      inFrontOfCharacter: boolean
      keepObjects?: string[]
      removeObjects?: string[]
      inpaintHint?: string
      imageDataUrl: string
    }> = []
    for (const l of scene.layers) {
      const dataUrl = ctx.stores.scenes.readSceneAssetDataUrl(scene.id, l.file)
      if (!dataUrl) continue
      loadedLayers.push({
        id: l.id,
        index: l.index,
        label: l.label,
        role: l.role,
        isOpaque: l.isOpaque,
        transparentRatio: l.transparentRatio,
        parallaxSpeed: l.parallaxSpeed,
        inFrontOfCharacter: l.inFrontOfCharacter,
        keepObjects: l.keepObjects,
        removeObjects: l.removeObjects,
        inpaintHint: l.inpaintHint,
        imageDataUrl: dataUrl,
      })
    }
    if (loadedLayers.length === 0) return scene

    let rawRecompositeDiffRatio: number | null | undefined = undefined
    let opticalAnchoringApplied = false
    if (options?.applyOpticalAnchoring) {
      const masterBuf = Buffer.from(parseDataUrl(masterDataUrl).data, 'base64')
      const anchored = applyOpticalAnchoringToSceneLayers({
        masterPngBuffer: masterBuf,
        layers: loadedLayers.map((l) => ({
          id: l.id,
          isOpaque: l.isOpaque,
          pngBuffer: Buffer.from(parseDataUrl(l.imageDataUrl).data, 'base64'),
        })),
      })
      rawRecompositeDiffRatio = anchored.rawRecompositeDiffRatio
      opticalAnchoringApplied = true
      for (const l of loadedLayers) {
        const buf = anchored.anchoredBuffers.get(l.id)
        if (buf) {
          l.imageDataUrl = toDataUrl(buf.toString('base64'), 'image/png')
          ctx.stores.scenes.saveSingleSceneLayer(scene.id, l)
        }
      }
    }

    const qa = await evaluateSceneLayersAudit({
      masterSceneDataUrl: masterDataUrl,
      layers: loadedLayers,
      settings: options?.runVisionAudit ? getModelSettings() : undefined,
      skipVisionAudit: !options?.runVisionAudit,
      rawRecompositeDiffRatio,
      opticalAnchoringApplied: opticalAnchoringApplied || undefined,
    })
    if (qa.recompositedPngBuffer) {
      return ctx.stores.scenes.saveSceneRecomposited(
        scene.id,
        qa.recompositedPngBuffer,
        qa.audit,
        qa.diffHeatmapPngBuffer
      )
    }
    return ctx.stores.scenes.updateScene(scene.id, { lastAudit: qa.audit })
  }

  router.patch('/api/scenes/:id', async (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const prev = ctx.stores.scenes.loadScene(req.params.id)
      const { stylePackId: _lockedStyle, perspective: _lockedPersp, ...safePatch } =
        (req.body || {}) as UpdateScenePatch
      let scene = ctx.stores.scenes.updateScene(req.params.id, safePatch)
      if (prev && Array.isArray(safePatch.layers)) {
        const prevOrder = prev.layers.map((l) => l.id).join(',')
        const nextOrder = scene.layers.map((l) => l.id).join(',')
        if (prevOrder !== nextOrder) {
          scene = await recomputeLocalRecompositeAndAudit(ctx, scene)
        }
      }
      res.json({ scene })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/scenes/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const ok = ctx.stores.scenes.deleteScene(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '场景不存在' })
      return
    }
    if (ctx.game.lastOpenedSceneId === req.params.id) {
      updateGameProject(ctx.game.id, { lastOpenedSceneId: null })
    }
    res.json({ ok: true })
  })

  router.get('/api/scenes/:id/asset/{*relPath}', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const rawRel = (req.params as Record<string, string | string[]>).relPath
    const relPath = Array.isArray(rawRel) ? rawRel.join('/') : String(rawRel || '')
    const filePath = ctx.stores.scenes.resolveSceneAssetPath(req.params.id, relPath)
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({ error: '场景资产文件不存在' })
      return
    }
    res.sendFile(filePath, {
      dotfiles: 'allow',
      maxAge: '1h',
      headers: { 'Content-Type': 'image/png' },
    })
  })

  router.post(
    '/api/scenes/:id/generate-master',
    withLegacyJob(
      {
        kind: 'legacy.scene.master',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `生成场景定调图：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'master' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/scenes/:id/generate-master',
          `${ctx.game.id}/${req.params.id}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          const { prompt, aspectRatio, imageSize } = req.body as {
            prompt?: string
            aspectRatio?: SceneAspectRatio
            imageSize?: GeminiImageSize
          }
          const finalPrompt = (prompt ?? scene.masterPrompt).trim()
          if (!finalPrompt) {
            res.status(400).json({ error: '请输入场景整体画面描述。' })
            return
          }
          const finalAspect = aspectRatio || scene.aspectRatio || '16:9'
          const size = imageSize || getModelSettings().imageSize || '1K'

          const result = await generateMasterScene({
            prompt: finalPrompt,
            aspectRatio: finalAspect,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
            fallbackPerspective: ctx.stylePack.techSpecs.perspective,
            imageSize: size,
          })

          assertLegacyJobNotAborted()

          const updated = ctx.stores.scenes.saveSceneMaster(scene.id, result.imageDataUrl, {
            masterPrompt: finalPrompt,
            aspectRatio: finalAspect,
          })
          logApiDone(
            'POST /api/scenes/:id/generate-master',
            startedAt,
            `cost=$${result.estimatedCostUsd}`
          )
          res.json({ scene: updated, estimatedCostUsd: result.estimatedCostUsd })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/generate-master', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/scenes/:id/generate-tile',
    withLegacyJob(
      {
        kind: 'legacy.scene.tile',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `生成无缝地砖：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'master' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/scenes/:id/generate-tile',
          `${ctx.game.id}/${req.params.id}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          const { prompt, imageSize, matchMasterScene = true } = req.body as {
            prompt?: string
            imageSize?: GeminiImageSize
            matchMasterScene?: boolean
          }
          const finalPrompt = (prompt ?? scene.tilePrompt).trim()
          if (!finalPrompt) {
            res.status(400).json({ error: '请输入无缝地面贴图材质描述。' })
            return
          }
          const masterDataUrl =
            matchMasterScene && scene.masterFile
              ? ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.masterFile)
              : null
          const size = imageSize || getModelSettings().imageSize || '1K'

          const result = await generateSeamlessGroundTile({
            prompt: finalPrompt,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            masterSceneDataUrl: masterDataUrl,
            fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
            fallbackPerspective: ctx.stylePack.techSpecs.perspective,
            imageSize: size,
          })

          assertLegacyJobNotAborted()

          const tileBuf = Buffer.from(parseDataUrl(result.imageDataUrl).data, 'base64')
          const tileSeamMetrics = measureSeamlessTileScore(tileBuf)
          const updated = ctx.stores.scenes.saveSceneTile(scene.id, result.imageDataUrl, {
            tilePrompt: finalPrompt,
            tileSeamMetrics,
          })
          logApiDone(
            'POST /api/scenes/:id/generate-tile',
            startedAt,
            `seam=${tileSeamMetrics.overallScore}, cost=$${result.estimatedCostUsd}`
          )
          res.json({ scene: updated, tileSeamMetrics, estimatedCostUsd: result.estimatedCostUsd })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/generate-tile', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/scenes/:id/mend-tile-seam',
    withLegacyJob(
      {
        kind: 'legacy.scene.mendTile',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `半格修缝：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'master' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/scenes/:id/mend-tile-seam',
          `${ctx.game.id}/${req.params.id}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          if (!scene.tileFile) {
            res.status(400).json({ error: '当前场景尚未生成无缝地砖，无法执行半格修缝。' })
            return
          }
          const tileDataUrl = ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.tileFile)
          if (!tileDataUrl) {
            res.status(404).json({ error: '无法读取地砖 PNG 文件。' })
            return
          }
          const { axis = 'both', imageSize } = (req.body || {}) as {
            axis?: TileRollAxis
            imageSize?: GeminiImageSize
          }
          const safeAxis: TileRollAxis = axis === 'x' || axis === 'y' ? axis : 'both'
          const size = imageSize || getModelSettings().imageSize || '1K'

          const result = await mendSeamlessTileSeam({
            tileDataUrl,
            axis: safeAxis,
            stylePack: ctx.stylePack,
            imageSize: size,
          })

          assertLegacyJobNotAborted()

          const updated = ctx.stores.scenes.saveSceneTile(scene.id, result.imageDataUrl, {
            tileSeamMetrics: result.afterMetrics,
          })
          logApiDone(
            'POST /api/scenes/:id/mend-tile-seam',
            startedAt,
            `seam ${result.beforeMetrics.overallScore} -> ${result.afterMetrics.overallScore}, cost=$${result.estimatedCostUsd}`
          )
          res.json({
            scene: updated,
            beforeMetrics: result.beforeMetrics,
            afterMetrics: result.afterMetrics,
            estimatedCostUsd: result.estimatedCostUsd,
          })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/mend-tile-seam', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/scenes/:id/generate-auto-tile',
    withLegacyJob(
      {
        kind: 'legacy.scene.autoTile',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `生成自动砖块：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'master' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/scenes/:id/generate-auto-tile',
          `${ctx.game.id}/${req.params.id}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          const {
            mode = 'island_3x3',
            prompt,
            imageSize,
            matchMasterScene = true,
          } = (req.body || {}) as {
            mode?: SceneAutoTileMode
            prompt?: string
            imageSize?: GeminiImageSize
            matchMasterScene?: boolean
          }
          const safeMode: SceneAutoTileMode =
            mode === 'platform_3tile' ? 'platform_3tile' : 'island_3x3'
          const finalPrompt = (prompt ?? scene.tilePrompt ?? scene.masterPrompt ?? '').trim()
          if (!finalPrompt) {
            res.status(400).json({ error: '请输入自动砖块或横版平台的地形材质描述。' })
            return
          }
          const masterUrl =
            matchMasterScene && scene.masterFile
              ? ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.masterFile)
              : null
          const size = imageSize || getModelSettings().imageSize || '1K'

          const result = await generateSceneAutoTile({
            prompt: finalPrompt,
            mode: safeMode,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            masterSceneDataUrl: masterUrl,
            fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
            fallbackPerspective: ctx.stylePack.techSpecs.perspective,
            imageSize: size,
          })

          assertLegacyJobNotAborted()

          const updated = ctx.stores.scenes.saveSceneAutoTile(scene.id, {
            mode: safeMode,
            prompt: finalPrompt,
            cols: result.cols,
            rows: result.rows,
            imageDataUrl: result.imageDataUrl,
          })

          logApiDone(
            'POST /api/scenes/:id/generate-auto-tile',
            startedAt,
            `mode=${safeMode}, grid=${result.cols}x${result.rows}, aligned=${Boolean(result.aligned)}, cost=$${result.estimatedCostUsd}`
          )
          res.json({
            scene: updated,
            aligned: result.aligned,
            estimatedCostUsd: result.estimatedCostUsd,
          })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/generate-auto-tile', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/scenes/:id/decompose',
    withLegacyJob(
      {
        kind: 'legacy.scene.decompose',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `场景多图层拆解：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'layers' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/scenes/:id/decompose',
          `${ctx.game.id}/${req.params.id}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          const masterDataUrl = scene.masterFile
            ? ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.masterFile)
            : null
          if (!masterDataUrl) {
            res.status(400).json({ error: '请先在第 1 步生成「整张场景定调图」，再执行一键多图层拆解。' })
            return
          }
          const { layerCount = 'auto', imageSize, models } = req.body as {
            layerCount?: number | 'auto'
            imageSize?: GeminiImageSize
            models?: Partial<ModelSettings>
          }
          const settings = { ...getModelSettings(), ...(models || {}) }
          const size = imageSize || settings.imageSize || '1K'

          const result = await decomposeSceneIntoLayers({
            masterSceneDataUrl: masterDataUrl,
            aspectRatio: scene.aspectRatio,
            layerCount,
            stylePack: ctx.stylePack,
            imageSize: size,
            settings,
          })

          assertLegacyJobNotAborted()

          let updated = ctx.stores.scenes.saveSceneLayers(scene.id, result.layers, {
            decompositionPlan: result.plan,
            recompositedPngBuffer: result.recompositedPngBuffer,
            diffHeatmapPngBuffer: result.diffHeatmapPngBuffer,
            partSegPngBuffer: result.partSegPngBuffer,
          })
          updated = ctx.stores.scenes.updateScene(scene.id, { lastAudit: result.audit })
          logApiDone(
            'POST /api/scenes/:id/decompose',
            startedAt,
            `layers=${result.layers.length}/${result.plan.layerCount}, failed=${result.failedLayers.length}, skipped=${result.skippedLayers.length}, aborted=${result.abortedByQuota}, cost=$${result.estimatedCostUsd}`
          )
          res.json({
            scene: updated,
            layerCount: result.layers.length,
            plannedLayerCount: result.plan.layerCount,
            audit: result.audit,
            estimatedCostUsd: result.estimatedCostUsd,
            failedLayers: result.failedLayers.length > 0 ? result.failedLayers : undefined,
            skippedLayers: result.skippedLayers.length > 0 ? result.skippedLayers : undefined,
            abortedByQuota: result.abortedByQuota || undefined,
            quotaWarning: result.quotaWarning,
          })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/decompose', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/scenes/:id/layers/:layerId/regenerate',
    withLegacyJob(
      {
        kind: 'legacy.scene.regenerateLayer',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `重拆场景图层：${String(req.params.layerId)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'layers' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/scenes/:id/layers/:layerId/regenerate',
          `${ctx.game.id}/${req.params.id}, layer=${req.params.layerId}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          const masterDataUrl = scene.masterFile
            ? ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.masterFile)
            : null
          if (!masterDataUrl) {
            res.status(400).json({ error: '请先生成整张场景定调图。' })
            return
          }
          const { userInstruction, imageSize } = req.body as {
            userInstruction?: string
            imageSize?: GeminiImageSize
          }
          const targetId = req.params.layerId
          const planLayers: SceneLayerPlanItem[] =
            scene.decompositionPlan?.layers?.length
              ? scene.decompositionPlan.layers
              : scene.layers.map((l, idx) => ({
                  id: l.id,
                  index: l.index ?? idx,
                  label: l.label,
                  role: l.role,
                  isOpaque: l.isOpaque,
                  parallaxSpeed: l.parallaxSpeed,
                  inFrontOfCharacter: l.inFrontOfCharacter,
                  keepObjects: l.keepObjects?.length ? l.keepObjects : [l.label],
                  removeObjects: l.removeObjects || [],
                  inpaintHint:
                    l.inpaintHint ||
                    (l.isOpaque
                      ? 'Seamlessly inpaint continuous background surface behind all removed objects.'
                      : 'Keep crisp transparent alpha everywhere outside kept objects.'),
                }))

          const targetPlan = planLayers.find((l) => l.id === targetId)
          if (!targetPlan) {
            res.status(404).json({ error: `未找到图层「${targetId}」。` })
            return
          }

          const size = imageSize || getModelSettings().imageSize || '1K'
          const partSegDataUrl = scene.partSegFile
            ? ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.partSegFile)
            : null

          const extracted = await extractSingleSceneLayer({
            masterSceneDataUrl: masterDataUrl,
            aspectRatio: scene.aspectRatio,
            layer: targetPlan,
            allLayers: planLayers,
            stylePack: ctx.stylePack,
            imageSize: size,
            userInstruction,
            partSegDataUrl,
          })

          assertLegacyJobNotAborted()

          let updated = ctx.stores.scenes.saveSingleSceneLayer(scene.id, {
            ...targetPlan,
            transparentRatio: extracted.transparentRatio,
            imageDataUrl: extracted.imageDataUrl,
          })
          updated = await recomputeLocalRecompositeAndAudit(ctx, updated, {
            applyOpticalAnchoring: true,
          })

          logApiDone(
            'POST /api/scenes/:id/layers/:layerId/regenerate',
            startedAt,
            `layer=${targetId}, transparent=${extracted.transparentRatio}, cost=$${extracted.estimatedCostUsd}`
          )
          res.json({
            scene: updated,
            layerId: targetId,
            audit: updated.lastAudit ?? null,
            estimatedCostUsd: extracted.estimatedCostUsd,
          })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/layers/:layerId/regenerate', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post('/api/scenes/:id/recompute-audit', async (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const scene = ctx.stores.scenes.loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const { applyOpticalAnchoring = false, runVisionAudit = false } = (req.body || {}) as {
        applyOpticalAnchoring?: boolean
        runVisionAudit?: boolean
      }
      const updated = await recomputeLocalRecompositeAndAudit(ctx, scene, {
        applyOpticalAnchoring,
        runVisionAudit,
      })
      res.json({ scene: updated, audit: updated.lastAudit ?? null })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post(
    '/api/scenes/:id/generate-relight-maps',
    withLegacyJob(
      {
        kind: 'legacy.scene.relight',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `生成 2.5D 打光贴图：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'layers' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        if (!ctx.capabilities.allowSceneRelight) {
          res.status(400).json({
            error: `当前项目风格「${ctx.stylePack.name}」未开放 2.5D 打光法线/深度贴图能力；如需开启请前往风格实验室勾选。`,
          })
          return
        }
        const startedAt = logApiStart(
          'POST /api/scenes/:id/generate-relight-maps',
          `${ctx.game.id}/${req.params.id}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          const masterDataUrl = scene.masterFile
            ? ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.masterFile)
            : null
          if (!masterDataUrl) {
            res.status(400).json({ error: '请先生成整张场景定调图，再生成 HD-2D 法线/深度/金属度贴图。' })
            return
          }
          const { imageSize } = (req.body || {}) as { imageSize?: GeminiImageSize }
          const size = imageSize || '1K'
          const maps = await generateRelightMaps({
            sourceImageDataUrl: masterDataUrl,
            aspectRatio: scene.aspectRatio,
            subjectKind: 'scene',
            imageSize: size,
          })
          assertLegacyJobNotAborted()
          const updated = ctx.stores.scenes.saveSceneRelightMaps(scene.id, {
            normalPngBuffer: maps.normalPngBuffer,
            depthMetalPngBuffer: maps.depthMetalPngBuffer,
          })
          logApiDone(
            'POST /api/scenes/:id/generate-relight-maps',
            startedAt,
            `cost=$${maps.estimatedCostUsd}`
          )
          res.json({ scene: updated, estimatedCostUsd: maps.estimatedCostUsd })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/generate-relight-maps', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/scenes/:id/extract-prop',
    withLegacyJob(
      {
        kind: 'legacy.scene.extractProp',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `提取场景物件：${String(req.body?.propName || req.params.id).slice(0, 24)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'layers' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/scenes/:id/extract-prop',
          `${ctx.game.id}/${req.params.id}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          const masterDataUrl = scene.masterFile
            ? ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.masterFile)
            : null
          if (!masterDataUrl) {
            res.status(400).json({ error: '请先生成整张场景定调图，再从中提取透明场景物件。' })
            return
          }
          const {
            propName,
            propHint,
            imageSize,
            markupDataUrl,
            placementMode = 'centered',
            removeFromBackdrop = false,
            updateSceneMaster = false,
          } = req.body as {
            propName?: string
            propHint?: string
            imageSize?: GeminiImageSize
            markupDataUrl?: string | null
            placementMode?: 'centered' | 'placed'
            removeFromBackdrop?: boolean
            updateSceneMaster?: boolean
          }
          const cleanName = (propName || '').trim() || (markupDataUrl ? '圈选提取物件' : '')
          if (!cleanName) {
            res
              .status(400)
              .json({ error: '请输入要从场景中提取的物件名称，或在场景图上红笔圈选目标。' })
            return
          }
          const size = imageSize || getModelSettings().imageSize || '1K'
          const result = await extractSceneProp({
            masterSceneDataUrl: masterDataUrl,
            aspectRatio: scene.aspectRatio,
            propName: cleanName,
            propHint,
            markupDataUrl,
            placementMode: placementMode === 'placed' ? 'placed' : 'centered',
            removeFromBackdrop: Boolean(removeFromBackdrop),
            stylePack: ctx.stylePack,
            imageSize: size,
          })
          assertLegacyJobNotAborted()
          if (updateSceneMaster && result.cleanedSceneDataUrl) {
            ctx.stores.scenes.saveSceneMaster(scene.id, result.cleanedSceneDataUrl)
          }
          const updated = ctx.stores.scenes.saveSceneProp(scene.id, {
            name: cleanName,
            prompt: propHint?.trim() || cleanName,
            imageDataUrl: result.imageDataUrl,
          })
          logApiDone(
            'POST /api/scenes/:id/extract-prop',
            startedAt,
            `prop=${cleanName}, 2out=${Boolean(result.cleanedSceneDataUrl)}, placement=${placementMode}, cost=$${result.estimatedCostUsd}`
          )
          res.json({
            scene: updated,
            cleanedSceneDataUrl: result.cleanedSceneDataUrl,
            estimatedCostUsd: result.estimatedCostUsd,
          })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/extract-prop', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/scenes/:id/extract-props-batch',
    withLegacyJob(
      {
        kind: 'legacy.scene.extractPropsBatch',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `批量提取场景物件：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'scene', assetId: String(req.params.id), step: 'layers' }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/scenes/:id/extract-props-batch',
          `${ctx.game.id}/${req.params.id}`
        )
        try {
          const scene = ctx.stores.scenes.loadScene(req.params.id)
          if (!scene) {
            res.status(404).json({ error: '场景不存在' })
            return
          }
          const masterDataUrl = scene.masterFile
            ? ctx.stores.scenes.readSceneAssetDataUrl(scene.id, scene.masterFile)
            : null
          if (!masterDataUrl) {
            res.status(400).json({ error: '请先生成整张场景定调图，再执行批量拆件。' })
            return
          }
          const {
            propNames = [],
            markupDataUrl,
            removeFromBackdrop = false,
            updateSceneMaster = false,
            imageSize,
          } = (req.body || {}) as {
            propNames?: string[]
            markupDataUrl?: string | null
            removeFromBackdrop?: boolean
            updateSceneMaster?: boolean
            imageSize?: GeminiImageSize
          }
          const names = Array.isArray(propNames) ? propNames.map((n) => String(n).trim()).filter(Boolean) : []
          if (!markupDataUrl && names.length === 0) {
            res.status(400).json({ error: '请在场景图上圈选标号或填写至少 1 个物件名称。' })
            return
          }
          const size = imageSize || '2K'
          const result = await extractScenePropsBatchSheet({
            masterSceneDataUrl: masterDataUrl,
            aspectRatio: scene.aspectRatio,
            propNames: names,
            markupDataUrl,
            removeFromBackdrop: Boolean(removeFromBackdrop),
            stylePack: ctx.stylePack,
            imageSize: size,
          })
          assertLegacyJobNotAborted()
          if (updateSceneMaster && result.cleanedSceneDataUrl) {
            ctx.stores.scenes.saveSceneMaster(scene.id, result.cleanedSceneDataUrl)
          }
          let updated = scene
          for (const item of result.items) {
            updated = ctx.stores.scenes.saveSceneProp(scene.id, {
              name: item.name,
              prompt: `批量同板拆件：${item.name}`,
              imageDataUrl: item.imageDataUrl,
            })
          }
          logApiDone(
            'POST /api/scenes/:id/extract-props-batch',
            startedAt,
            `extracted=${result.items.length}, 2out=${Boolean(result.cleanedSceneDataUrl)}, cost=$${result.estimatedCostUsd}`
          )
          res.json({
            scene: updated,
            extractedCount: result.items.length,
            cleanedSceneDataUrl: result.cleanedSceneDataUrl,
            estimatedCostUsd: result.estimatedCostUsd,
          })
        } catch (err) {
          const error = logApiError('POST /api/scenes/:id/extract-props-batch', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.delete('/api/scenes/:id/props/:propId', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const updated = ctx.stores.scenes.deleteSceneProp(req.params.id, req.params.propId)
      res.json({ scene: updated })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/scenes/:id/props/:propId/promote-to-prop', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const scene = ctx.stores.scenes.loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const target = scene.props.find((p) => p.id === req.params.propId)
      if (!target) {
        res.status(404).json({ error: '场景提取物件不存在' })
        return
      }
      const imageDataUrl = ctx.stores.scenes.readSceneAssetDataUrl(scene.id, target.file)
      if (!imageDataUrl) {
        res.status(404).json({ error: '场景物件图片文件缺失，无法转入道具库。' })
        return
      }
      const prop = ctx.stores.props.createProp({
        name: target.name,
        category: 'world_prop',
        framing: 'transparent_emblem',
        rarityHint: 'none',
        prompt: target.prompt || `从场景「${scene.name}」提取的世界摆件`,
        paletteNote: `转入自场景「${scene.name}」`,
        stylePackId: ctx.stylePack.id,
        perspective: ctx.stylePack.techSpecs.perspective,
        isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
        imageDataUrl,
      })
      res.json({ prop })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
