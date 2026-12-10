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
import { getStudioConfig, updateStudioConfig } from '../storage/projectStore.js'
import { propStore } from '../storage/propStore.js'
import {
  createScene,
  deleteScene,
  deleteSceneProp,
  listScenes,
  loadScene,
  readSceneAssetDataUrl,
  resolveSceneAssetPath,
  saveSceneLayers,
  saveSceneMaster,
  saveSceneProp,
  saveSceneRecomposited,
  saveSceneRelightMaps,
  saveSceneTile,
  saveSceneAutoTile,
  saveSingleSceneLayer,
  updateScene,
  type UpdateScenePatch,
} from '../storage/sceneStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'
import type {
  GeminiImageSize,
  ModelSettings,
  PerspectiveMode,
  PixelArtStyle,
  SceneAspectRatio,
  SceneAutoTileMode,
  SceneLayerPlanItem,
  SceneProject,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart } from './routeUtils.js'

export function createSceneRouter(): Router {
  const router = Router()

  router.get('/api/scenes', (_req, res) => {
    res.json({ scenes: listScenes() })
  })

  router.post('/api/scenes', (req, res) => {
    try {
      const body = req.body as {
        id?: string
        name: string
        stylePackId?: string | null
        perspective?: PerspectiveMode
        aspectRatio?: SceneAspectRatio
        masterPrompt?: string
        tilePrompt?: string
      }
      const scene = createScene(body)
      updateStudioConfig({ lastOpenedSceneId: scene.id })
      res.json({ scene })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.get('/api/scenes/:id', (req, res) => {
    let scene = loadScene(req.params.id)
    if (!scene) {
      res.status(404).json({ error: '场景不存在' })
      return
    }
    if (scene.tileFile && !scene.tileSeamMetrics) {
      const tileAbs = resolveSceneAssetPath(scene.id, scene.tileFile)
      if (tileAbs && fs.existsSync(tileAbs)) {
        try {
          const metrics = measureSeamlessTileScore(fs.readFileSync(tileAbs))
          scene = updateScene(scene.id, { tileSeamMetrics: metrics })
        } catch {
          // Non-fatal metric compute skip
        }
      }
    }
    updateStudioConfig({ lastOpenedSceneId: scene.id })
    res.json({ scene })
  })

  async function recomputeLocalRecompositeAndAudit(
    scene: SceneProject,
    options?: { applyOpticalAnchoring?: boolean; runVisionAudit?: boolean }
  ): Promise<SceneProject> {
    if (!scene.masterFile || scene.layers.length === 0) return scene
    const masterDataUrl = readSceneAssetDataUrl(scene.id, scene.masterFile)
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
      const dataUrl = readSceneAssetDataUrl(scene.id, l.file)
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
          saveSingleSceneLayer(scene.id, l)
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
      return saveSceneRecomposited(
        scene.id,
        qa.recompositedPngBuffer,
        qa.audit,
        qa.diffHeatmapPngBuffer
      )
    }
    return updateScene(scene.id, { lastAudit: qa.audit })
  }

  router.patch('/api/scenes/:id', async (req, res) => {
    try {
      const prev = loadScene(req.params.id)
      const patch = req.body as UpdateScenePatch
      let scene = updateScene(req.params.id, patch)
      if (prev && Array.isArray(patch.layers)) {
        const prevOrder = prev.layers.map((l) => l.id).join(',')
        const nextOrder = scene.layers.map((l) => l.id).join(',')
        if (prevOrder !== nextOrder) {
          scene = await recomputeLocalRecompositeAndAudit(scene)
        }
      }
      res.json({ scene })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/scenes/:id', (req, res) => {
    const ok = deleteScene(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '场景不存在' })
      return
    }
    const ws = getStudioConfig()
    if (ws.lastOpenedSceneId === req.params.id) {
      updateStudioConfig({ lastOpenedSceneId: null })
    }
    res.json({ ok: true })
  })

  router.get('/api/scenes/:id/asset/{*relPath}', (req, res) => {
    const rawRel = (req.params as Record<string, string | string[]>).relPath
    const relPath = Array.isArray(rawRel) ? rawRel.join('/') : String(rawRel || '')
    const filePath = resolveSceneAssetPath(req.params.id, relPath)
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

  router.post('/api/scenes/:id/generate-master', async (req, res) => {
    const startedAt = logApiStart('POST /api/scenes/:id/generate-master', `id=${req.params.id}`)
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const { prompt, aspectRatio, stylePackId, fallbackStyle, imageSize } = req.body as {
        prompt?: string
        aspectRatio?: SceneAspectRatio
        stylePackId?: string | null
        fallbackStyle?: PixelArtStyle
        imageSize?: GeminiImageSize
      }
      const finalPrompt = (prompt ?? scene.masterPrompt).trim()
      if (!finalPrompt) {
        res.status(400).json({ error: '请输入场景整体画面描述。' })
        return
      }
      const finalAspect = aspectRatio || scene.aspectRatio || '16:9'
      const packId = stylePackId !== undefined ? stylePackId : scene.stylePackId
      const pack = packId ? loadStylePack(packId) : null
      const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null
      const size = imageSize || getModelSettings().imageSize || '1K'

      const result = await generateMasterScene({
        prompt: finalPrompt,
        aspectRatio: finalAspect,
        stylePack: pack,
        styleAnchorDataUrl: anchorUrl,
        fallbackStyle,
        fallbackPerspective: scene.perspective,
        imageSize: size,
      })

      if (stylePackId !== undefined && stylePackId !== scene.stylePackId) {
        updateScene(scene.id, { stylePackId })
      }
      const updated = saveSceneMaster(scene.id, result.imageDataUrl, {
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
  })

  router.post('/api/scenes/:id/generate-tile', async (req, res) => {
    const startedAt = logApiStart('POST /api/scenes/:id/generate-tile', `id=${req.params.id}`)
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const { prompt, stylePackId, fallbackStyle, imageSize, matchMasterScene = true } = req.body as {
        prompt?: string
        stylePackId?: string | null
        fallbackStyle?: PixelArtStyle
        imageSize?: GeminiImageSize
        matchMasterScene?: boolean
      }
      const finalPrompt = (prompt ?? scene.tilePrompt).trim()
      if (!finalPrompt) {
        res.status(400).json({ error: '请输入无缝地面贴图材质描述。' })
        return
      }
      const packId = stylePackId !== undefined ? stylePackId : scene.stylePackId
      const pack = packId ? loadStylePack(packId) : null
      const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null
      const masterDataUrl =
        matchMasterScene && scene.masterFile ? readSceneAssetDataUrl(scene.id, scene.masterFile) : null
      const size = imageSize || getModelSettings().imageSize || '1K'

      const result = await generateSeamlessGroundTile({
        prompt: finalPrompt,
        stylePack: pack,
        styleAnchorDataUrl: anchorUrl,
        masterSceneDataUrl: masterDataUrl,
        fallbackStyle,
        fallbackPerspective: scene.perspective,
        imageSize: size,
      })

      const tileBuf = Buffer.from(parseDataUrl(result.imageDataUrl).data, 'base64')
      const tileSeamMetrics = measureSeamlessTileScore(tileBuf)
      const updated = saveSceneTile(scene.id, result.imageDataUrl, {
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
  })

  router.post('/api/scenes/:id/mend-tile-seam', async (req, res) => {
    const startedAt = logApiStart('POST /api/scenes/:id/mend-tile-seam', `id=${req.params.id}`)
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      if (!scene.tileFile) {
        res.status(400).json({ error: '当前场景尚未生成无缝地砖，无法执行半格修缝。' })
        return
      }
      const tileDataUrl = readSceneAssetDataUrl(scene.id, scene.tileFile)
      if (!tileDataUrl) {
        res.status(404).json({ error: '无法读取地砖 PNG 文件。' })
        return
      }
      const { axis = 'both', imageSize } = (req.body || {}) as {
        axis?: TileRollAxis
        imageSize?: GeminiImageSize
      }
      const safeAxis: TileRollAxis = axis === 'x' || axis === 'y' ? axis : 'both'
      const pack = scene.stylePackId ? loadStylePack(scene.stylePackId) : null
      const size = imageSize || getModelSettings().imageSize || '1K'

      const result = await mendSeamlessTileSeam({
        tileDataUrl,
        axis: safeAxis,
        stylePack: pack,
        imageSize: size,
      })

      const updated = saveSceneTile(scene.id, result.imageDataUrl, {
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
  })

  router.post('/api/scenes/:id/generate-auto-tile', async (req, res) => {
    const startedAt = logApiStart('POST /api/scenes/:id/generate-auto-tile', `id=${req.params.id}`)
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const {
        mode = 'island_3x3',
        prompt,
        stylePackId,
        imageSize,
        matchMasterScene = true,
        fallbackStyle,
      } = (req.body || {}) as {
        mode?: SceneAutoTileMode
        prompt?: string
        stylePackId?: string | null
        imageSize?: GeminiImageSize
        matchMasterScene?: boolean
        fallbackStyle?: PixelArtStyle
      }
      const safeMode: SceneAutoTileMode =
        mode === 'platform_3tile' ? 'platform_3tile' : 'island_3x3'
      const finalPrompt = (prompt ?? scene.tilePrompt ?? scene.masterPrompt ?? '').trim()
      if (!finalPrompt) {
        res.status(400).json({ error: '请输入自动砖块或横版平台的地形材质描述。' })
        return
      }
      const packId = stylePackId !== undefined ? stylePackId : scene.stylePackId
      const pack = packId ? loadStylePack(packId) : null
      const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null
      const masterUrl =
        matchMasterScene && scene.masterFile
          ? readSceneAssetDataUrl(scene.id, scene.masterFile)
          : null
      const size = imageSize || getModelSettings().imageSize || '1K'

      const result = await generateSceneAutoTile({
        prompt: finalPrompt,
        mode: safeMode,
        stylePack: pack,
        styleAnchorDataUrl: anchorUrl,
        masterSceneDataUrl: masterUrl,
        fallbackStyle,
        fallbackPerspective: scene.perspective,
        imageSize: size,
      })

      const updated = saveSceneAutoTile(scene.id, {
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
  })

  router.post('/api/scenes/:id/decompose', async (req, res) => {
    const startedAt = logApiStart('POST /api/scenes/:id/decompose', `id=${req.params.id}`)
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const masterDataUrl = scene.masterFile ? readSceneAssetDataUrl(scene.id, scene.masterFile) : null
      if (!masterDataUrl) {
        res.status(400).json({ error: '请先在第 1 步生成「整张场景定调图」，再执行一键多图层拆解。' })
        return
      }
      const { layerCount = 'auto', imageSize, models } = req.body as {
        layerCount?: number | 'auto'
        imageSize?: GeminiImageSize
        models?: Partial<ModelSettings>
      }
      const pack = scene.stylePackId ? loadStylePack(scene.stylePackId) : null
      const settings = { ...getModelSettings(), ...(models || {}) }
      const size = imageSize || settings.imageSize || '1K'

      const result = await decomposeSceneIntoLayers({
        masterSceneDataUrl: masterDataUrl,
        aspectRatio: scene.aspectRatio,
        layerCount,
        stylePack: pack,
        imageSize: size,
        settings,
      })

      let updated = saveSceneLayers(scene.id, result.layers, {
        decompositionPlan: result.plan,
        recompositedPngBuffer: result.recompositedPngBuffer,
        diffHeatmapPngBuffer: result.diffHeatmapPngBuffer,
        partSegPngBuffer: result.partSegPngBuffer,
      })
      updated = updateScene(scene.id, { lastAudit: result.audit })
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
  })

  router.post('/api/scenes/:id/layers/:layerId/regenerate', async (req, res) => {
    const startedAt = logApiStart(
      'POST /api/scenes/:id/layers/:layerId/regenerate',
      `id=${req.params.id}, layer=${req.params.layerId}`
    )
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const masterDataUrl = scene.masterFile ? readSceneAssetDataUrl(scene.id, scene.masterFile) : null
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

      const pack = scene.stylePackId ? loadStylePack(scene.stylePackId) : null
      const size = imageSize || getModelSettings().imageSize || '1K'
      const partSegDataUrl = scene.partSegFile
        ? readSceneAssetDataUrl(scene.id, scene.partSegFile)
        : null

      const extracted = await extractSingleSceneLayer({
        masterSceneDataUrl: masterDataUrl,
        aspectRatio: scene.aspectRatio,
        layer: targetPlan,
        allLayers: planLayers,
        stylePack: pack,
        imageSize: size,
        userInstruction,
        partSegDataUrl,
      })

      let updated = saveSingleSceneLayer(scene.id, {
        ...targetPlan,
        transparentRatio: extracted.transparentRatio,
        imageDataUrl: extracted.imageDataUrl,
      })
      updated = await recomputeLocalRecompositeAndAudit(updated, { applyOpticalAnchoring: true })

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
  })

  router.post('/api/scenes/:id/recompute-audit', async (req, res) => {
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const { applyOpticalAnchoring = false, runVisionAudit = false } = (req.body || {}) as {
        applyOpticalAnchoring?: boolean
        runVisionAudit?: boolean
      }
      const updated = await recomputeLocalRecompositeAndAudit(scene, {
        applyOpticalAnchoring,
        runVisionAudit,
      })
      res.json({ scene: updated, audit: updated.lastAudit ?? null })
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/scenes/:id/generate-relight-maps', async (req, res) => {
    const startedAt = logApiStart(
      'POST /api/scenes/:id/generate-relight-maps',
      `id=${req.params.id}`
    )
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const masterDataUrl = scene.masterFile ? readSceneAssetDataUrl(scene.id, scene.masterFile) : null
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
      const updated = saveSceneRelightMaps(scene.id, {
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
  })

  router.post('/api/scenes/:id/extract-prop', async (req, res) => {
    const startedAt = logApiStart('POST /api/scenes/:id/extract-prop', `id=${req.params.id}`)
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const masterDataUrl = scene.masterFile ? readSceneAssetDataUrl(scene.id, scene.masterFile) : null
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
      const pack = scene.stylePackId ? loadStylePack(scene.stylePackId) : null
      const size = imageSize || getModelSettings().imageSize || '1K'
      const result = await extractSceneProp({
        masterSceneDataUrl: masterDataUrl,
        aspectRatio: scene.aspectRatio,
        propName: cleanName,
        propHint,
        markupDataUrl,
        placementMode: placementMode === 'placed' ? 'placed' : 'centered',
        removeFromBackdrop: Boolean(removeFromBackdrop),
        stylePack: pack,
        imageSize: size,
      })
      if (updateSceneMaster && result.cleanedSceneDataUrl) {
        saveSceneMaster(scene.id, result.cleanedSceneDataUrl)
      }
      const updated = saveSceneProp(scene.id, {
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
  })

  router.post('/api/scenes/:id/extract-props-batch', async (req, res) => {
    const startedAt = logApiStart('POST /api/scenes/:id/extract-props-batch', `id=${req.params.id}`)
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const masterDataUrl = scene.masterFile ? readSceneAssetDataUrl(scene.id, scene.masterFile) : null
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
      const pack = scene.stylePackId ? loadStylePack(scene.stylePackId) : null
      const size = imageSize || '2K'
      const result = await extractScenePropsBatchSheet({
        masterSceneDataUrl: masterDataUrl,
        aspectRatio: scene.aspectRatio,
        propNames: names,
        markupDataUrl,
        removeFromBackdrop: Boolean(removeFromBackdrop),
        stylePack: pack,
        imageSize: size,
      })
      if (updateSceneMaster && result.cleanedSceneDataUrl) {
        saveSceneMaster(scene.id, result.cleanedSceneDataUrl)
      }
      let updated = scene
      for (const item of result.items) {
        updated = saveSceneProp(scene.id, {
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
  })

  router.delete('/api/scenes/:id/props/:propId', (req, res) => {
    try {
      const updated = deleteSceneProp(req.params.id, req.params.propId)
      res.json({ scene: updated })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/scenes/:id/props/:propId/promote-to-prop', (req, res) => {
    try {
      const scene = loadScene(req.params.id)
      if (!scene) {
        res.status(404).json({ error: '场景不存在' })
        return
      }
      const target = scene.props.find((p) => p.id === req.params.propId)
      if (!target) {
        res.status(404).json({ error: '场景提取物件不存在' })
        return
      }
      const imageDataUrl = readSceneAssetDataUrl(scene.id, target.file)
      if (!imageDataUrl) {
        res.status(404).json({ error: '场景物件图片文件缺失，无法转入道具库。' })
        return
      }
      const pack = scene.stylePackId ? loadStylePack(scene.stylePackId) : null
      const prop = propStore.createProp({
        name: target.name,
        category: 'world_prop',
        framing: 'transparent_emblem',
        rarityHint: 'none',
        prompt: target.prompt || `从场景「${scene.name}」提取的世界摆件`,
        paletteNote: `转入自场景「${scene.name}」`,
        stylePackId: scene.stylePackId,
        perspective: scene.perspective,
        isPixelStyle: pack?.fusion.artRoute === 'pixel',
        imageDataUrl,
      })
      res.json({ prop })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
