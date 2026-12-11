import fs from 'node:fs'
import { Router } from 'express'
import { getModelSettings } from '../config.js'
import { formatGeminiError } from '../services/geminiClient.js'
import {
  auditMasterConceptEntry,
  buildCharacterBible,
  evaluateSpriteSheetQA,
  pickSafestChromaKeyFromPng,
  syncBibleFromBackImage,
  syncBibleFromMasterImage,
} from '../services/characterDirector.js'
import { parseDataUrl } from '../services/geminiClient.js'
import { calibrateSpritesWithGemini } from '../services/spriteCalibrator.js'
import {
  editMasterConcept,
  editSingleDirectionAnchor,
  generateCharacterExpressionVariant,
  generateCharacterPaletteSwap,
  generateMasterConcept,
  generateSingleDirectionAnchor,
  generateTurnaroundSheet,
  generateWalkBatch,
  generateWalkStrip,
} from '../services/spriteGenerator.js'
import { SHARED_MANNEQUIN_MESH_PATH } from '../services/mannequinRasterizer.js'
import { ensureMotionTemplateMp4 } from '../services/motionTemplates.js'
import {
  deleteCustomMotion,
  getMotionBinary,
  listMotionLibrary,
  registerCustomMotion,
} from '../services/motionLibrary.js'
import {
  createActionBatchSnapshot,
  createManualMasterSnapshot,
  createProject,
  createTurnaroundBatchSnapshot,
  deleteHistorySnapshot,
  deleteProject,
  deleteProjectVariant,
  duplicateProject,
  forkVariantToProject,
  listProjects,
  loadProject,
  resolveProjectAssetFile,
  restoreHistorySnapshot,
  saveBakedAsset,
  saveProjectActionDir,
  saveProjectAnchor,
  saveProjectMaster,
  saveProjectOverride,
  saveProjectTurnaround,
  saveProjectVariant,
  toggleHistoryStar,
  updateProjectMetadata,
  updateStudioConfig,
  type ProjectMetadataPatch,
} from '../storage/projectStore.js'
import type {
  ActionType,
  AssetChromaSource,
  CalibrateSpritesRequest,
  CharacterBible,
  CharacterConfig,
  CharacterVariantKind,
  ChromaKeyColor,
  Direction8,
  ModelSettings,
  MotionLoopMode,
  GeminiVideoResolution,
  WalkEngineMode,
  MotionRenderStyle,
  PerspectiveMode,
  PixelProcessConfig,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart, resolveStyleContext } from './routeUtils.js'

export function createCharacterRouter(): Router {
  const router = Router()

  router.post('/api/generate/bible', async (req, res) => {
    const startedAt = logApiStart('POST /api/generate/bible')
    try {
      const { config, masterImageDataUrl, models } = req.body as {
        config: CharacterConfig
        masterImageDataUrl?: string | null
        models?: Partial<ModelSettings>
      }
      if (!config?.prompt?.trim() && !masterImageDataUrl) {
        res.status(400).json({ error: '请先填写角色描述或生成正面定妆图。' })
        return
      }
      const settings = { ...getModelSettings(), ...(models || {}) }
      const styleCtx = resolveStyleContext(config)
      const bible = await buildCharacterBible(config, settings, masterImageDataUrl, styleCtx?.pack)
      logApiDone('POST /api/generate/bible', startedAt, `hasMaster=${Boolean(masterImageDataUrl)}`)
      res.json({ bible, estimatedCostUsd: 0.001 })
    } catch (err) {
      const error = logApiError('POST /api/generate/bible', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/generate/master', async (req, res) => {
    const { config, existingBible, models } = req.body as {
      config: CharacterConfig
      existingBible?: CharacterBible | null
      models?: Partial<ModelSettings>
    }
    const settings = { ...getModelSettings(), ...(models || {}) }
    const startedAt = logApiStart(
      'POST /api/generate/master',
      `mode=${config?.sourceRenderMode || 'native_pixel'}, style=${config?.style || 'unknown'}, size=${settings.imageSize}`
    )
    try {
      if (!config?.prompt?.trim()) {
        res.status(400).json({ error: '请输入角色描述提示词。' })
        return
      }
      const styleCtx = resolveStyleContext(config)
      const initialBible =
        existingBible || (await buildCharacterBible(config, settings, null, styleCtx?.pack))
      const master = await generateMasterConcept(config, initialBible, settings, styleCtx)
      let lockedBible = master.bible
      try {
        lockedBible = await syncBibleFromMasterImage(master.bible, master.imageDataUrl, settings)
      } catch (syncErr) {
        console.warn(
          `[PixelForge API] syncBibleFromMasterImage skipped (non-fatal): ${formatGeminiError(syncErr)}`
        )
        try {
          const picked = pickSafestChromaKeyFromPng(
            Buffer.from(parseDataUrl(master.imageDataUrl).data, 'base64'),
            master.chromaHex
          ).chromaHex
          lockedBible = { ...master.bible, recommendedChromaHex: picked }
        } catch {
          // ignore
        }
      }
      const verifiedChroma = lockedBible.recommendedChromaHex || master.chromaHex
      const totalCost = Number((master.estimatedCostUsd + 0.001).toFixed(4))
      logApiDone(
        'POST /api/generate/master',
        startedAt,
        `chroma=${verifiedChroma}, cost=$${totalCost}`
      )
      res.json({
        ...master,
        chromaHex: verifiedChroma,
        bible: lockedBible,
        estimatedCostUsd: totalCost,
      })
    } catch (err) {
      const error = logApiError('POST /api/generate/master', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/generate/edit-master', async (req, res) => {
    const startedAt = logApiStart('POST /api/generate/edit-master')
    try {
      const {
        previousInteractionId,
        currentMasterDataUrl,
        editInstruction,
        bible,
        chromaHex,
        models,
        maskDataUrl,
        markupDataUrl,
      } = req.body as {
        previousInteractionId?: string
        currentMasterDataUrl: string
        editInstruction: string
        bible: CharacterBible
        chromaHex: ChromaKeyColor
        models?: Partial<ModelSettings>
        maskDataUrl?: string | null
        markupDataUrl?: string | null
      }
      if (!editInstruction?.trim() || !currentMasterDataUrl) {
        res.status(400).json({ error: '缺少修改指令或当前定妆图。' })
        return
      }
      const settings = { ...getModelSettings(), ...(models || {}) }
      const result = await editMasterConcept({
        previousInteractionId,
        currentMasterDataUrl,
        editInstruction,
        bible,
        chromaHex,
        settings,
        maskDataUrl,
        markupDataUrl,
      })
      let lockedBible = bible
      try {
        lockedBible = await syncBibleFromMasterImage(
          bible,
          result.imageDataUrl,
          settings,
          editInstruction
        )
      } catch (syncErr) {
        console.warn(
          `[PixelForge API] syncBibleFromMasterImage after edit skipped (non-fatal): ${formatGeminiError(syncErr)}`
        )
      }
      const totalCost = Number((result.estimatedCostUsd + 0.001).toFixed(4))
      logApiDone('POST /api/generate/edit-master', startedAt, `cost=$${totalCost}`)
      res.json({
        ...result,
        chromaHex: lockedBible.recommendedChromaHex || chromaHex,
        bible: lockedBible,
        estimatedCostUsd: totalCost,
      })
    } catch (err) {
      const error = logApiError('POST /api/generate/edit-master', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/generate/turnaround', async (req, res) => {
    const {
      masterDataUrl,
      config,
      bible,
      chromaHex,
      models,
      targetDirections,
      existingAnchors,
    } = req.body as {
      masterDataUrl: string
      config: CharacterConfig
      bible: CharacterBible
      chromaHex: ChromaKeyColor
      models?: Partial<ModelSettings>
      targetDirections?: Direction8[]
      existingAnchors?: Partial<Record<Direction8, string>>
    }
    const startedAt = logApiStart(
      'POST /api/generate/turnaround',
      `mode=${config?.directionMode || 'mirror_5'}, targets=${targetDirections?.join('/') || 'all'}, hasBackRef=${Boolean(existingAnchors?.N)}`
    )
    try {
      if (!masterDataUrl || !bible) {
        res.status(400).json({ error: '请先生成并确认正面定妆图。' })
        return
      }
      const settings = { ...getModelSettings(), ...(models || {}) }
      const styleCtx = resolveStyleContext(config)
      const result = await generateTurnaroundSheet({
        masterDataUrl,
        config,
        bible,
        chromaHex,
        settings,
        targetDirections,
        existingAnchors,
        stylePack: styleCtx?.pack,
      })
      logApiDone(
        'POST /api/generate/turnaround',
        startedAt,
        `generated=${result.generatedDirections?.join('/') || result.columns}, failed=${result.failedDirections?.length || 0}, aborted=${Boolean(result.abortedByQuota)}, cost=$${result.estimatedCostUsd}`
      )
      res.json(result)
    } catch (err) {
      const error = logApiError('POST /api/generate/turnaround', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/generate/direction-anchor', async (req, res) => {
    const {
      masterDataUrl,
      backAnchorDataUrl,
      direction,
      config,
      bible,
      chromaHex,
      models,
    } = req.body as {
      masterDataUrl: string
      backAnchorDataUrl?: string | null
      direction: Direction8
      config: CharacterConfig
      bible: CharacterBible
      chromaHex: ChromaKeyColor
      models?: Partial<ModelSettings>
    }
    const startedAt = logApiStart(
      'POST /api/generate/direction-anchor',
      `dir=${direction || '?'}, hasBackRef=${Boolean(backAnchorDataUrl && direction !== 'S' && direction !== 'N')}`
    )
    try {
      const settings = { ...getModelSettings(), ...(models || {}) }
      const styleCtx = resolveStyleContext(config)
      const result = await generateSingleDirectionAnchor({
        masterDataUrl,
        backAnchorDataUrl,
        direction,
        config,
        bible,
        chromaHex,
        settings,
        stylePack: styleCtx?.pack,
      })
      let updatedBible: CharacterBible | undefined
      let totalCost = result.estimatedCostUsd
      if (direction === 'N' && bible) {
        try {
          updatedBible = await syncBibleFromBackImage(bible, result.imageDataUrl, settings)
          totalCost = Number((totalCost + 0.001).toFixed(4))
        } catch (syncErr) {
          console.warn(
            `[PixelForge API] syncBibleFromBackImage skipped (non-fatal): ${formatGeminiError(syncErr)}`
          )
        }
      }
      logApiDone('POST /api/generate/direction-anchor', startedAt, `dir=${direction}`)
      res.json({
        ...result,
        bible: updatedBible,
        estimatedCostUsd: totalCost,
      })
    } catch (err) {
      const error = logApiError('POST /api/generate/direction-anchor', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/generate/edit-anchor', async (req, res) => {
    const {
      currentAnchorDataUrl,
      masterDataUrl,
      backAnchorDataUrl,
      direction,
      editInstruction,
      config,
      bible,
      chromaHex,
      models,
      maskDataUrl,
      markupDataUrl,
    } = req.body as {
      currentAnchorDataUrl: string
      masterDataUrl: string
      backAnchorDataUrl?: string | null
      direction: Direction8
      editInstruction: string
      config: CharacterConfig
      bible: CharacterBible
      chromaHex: ChromaKeyColor
      models?: Partial<ModelSettings>
      maskDataUrl?: string | null
      markupDataUrl?: string | null
    }
    const startedAt = logApiStart(
      'POST /api/generate/edit-anchor',
      `dir=${direction || '?'}, hasBackRef=${Boolean(backAnchorDataUrl && direction !== 'S' && direction !== 'N')}`
    )
    try {
      if (!currentAnchorDataUrl || !masterDataUrl || !editInstruction?.trim()) {
        res.status(400).json({ error: '缺少当前方向锚点图或微调指令。' })
        return
      }
      const settings = { ...getModelSettings(), ...(models || {}) }
      const result = await editSingleDirectionAnchor({
        currentAnchorDataUrl,
        masterDataUrl,
        backAnchorDataUrl,
        direction,
        editInstruction,
        config,
        bible,
        chromaHex,
        settings,
        maskDataUrl,
        markupDataUrl,
      })
      let updatedBible: CharacterBible | undefined
      let totalCost = result.estimatedCostUsd
      if (direction === 'N' && bible) {
        try {
          updatedBible = await syncBibleFromBackImage(
            bible,
            result.imageDataUrl,
            settings,
            editInstruction
          )
          totalCost = Number((totalCost + 0.001).toFixed(4))
        } catch (syncErr) {
          console.warn(
            `[PixelForge API] syncBibleFromBackImage after edit skipped (non-fatal): ${formatGeminiError(syncErr)}`
          )
        }
      }
      logApiDone('POST /api/generate/edit-anchor', startedAt, `dir=${direction}`)
      res.json({
        ...result,
        bible: updatedBible,
        estimatedCostUsd: totalCost,
      })
    } catch (err) {
      const error = logApiError('POST /api/generate/edit-anchor', startedAt, err)
      res.status(500).json({ error })
    }
  })

  // Unified CC0 + User-Uploaded 3D Skeletal Motion Library API
  router.get('/api/motions', (_req, res) => {
    res.json({ motions: listMotionLibrary() })
  })

  router.get('/api/motions/mannequin-mesh', (_req, res) => {
    if (!fs.existsSync(SHARED_MANNEQUIN_MESH_PATH)) {
      res.status(404).json({ error: '未找到共享 3D 素模网格文件。' })
      return
    }
    res.sendFile(SHARED_MANNEQUIN_MESH_PATH, {
      maxAge: '1d',
      headers: { 'Content-Type': 'model/gltf-binary' },
    })
  })

  router.get('/api/motions/:id/asset', (req, res) => {
    const bin = getMotionBinary(req.params.id)
    if (!bin) {
      res.status(404).json({ error: '未找到对应的 3D 动作文件。' })
      return
    }
    res.setHeader('Content-Type', bin.mimeType)
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.send(bin.bytes)
  })

  router.get('/api/motions/:id/template-video', (req, res) => {
    try {
      const rawDir = String(req.query.direction || 'E').toUpperCase()
      const direction = (['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'].includes(rawDir)
        ? rawDir
        : 'E') as Direction8
      const rawPersp = String(req.query.perspective || 'topdown_34')
      const perspective = (['topdown_34', 'isometric', 'rpg_classic'].includes(rawPersp)
        ? rawPersp
        : 'topdown_34') as PerspectiveMode
      const rawStyle = String(req.query.style || 'openpose')
      const style: MotionRenderStyle = rawStyle === 'clay_mannequin' ? 'clay_mannequin' : 'openpose'
      const wantsDownload = req.query.download === '1' || req.query.download === 'true'
      const { mp4Path, fromCache } = ensureMotionTemplateMp4(req.params.id, direction, {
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
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/motions/upload', (req, res) => {
    try {
      const body = req.body as {
        id?: string
        labelZh: string
        filename: string
        fileBase64: string
        clipName?: string
        loopMode?: MotionLoopMode
        recommendedFps?: number
        yawOffsetDeg?: number
        preserveVerticalArc?: boolean
        promptHint?: string
        description?: string
      }
      const motion = registerCustomMotion(body)
      res.json({ motion })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/motions/:id', (req, res) => {
    const ok = deleteCustomMotion(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '仅支持删除用户本地上传的自定义动作（内置 CC0 动作不可删除）。' })
      return
    }
    res.json({ ok: true })
  })

  router.post('/api/generate/walk-strip', async (req, res) => {
    const {
      masterDataUrl,
      anchorDataUrl,
      referenceAnchors,
      heroAttackFrameDataUrl,
      heroAttackDirection,
      direction,
      actionType,
      config,
      bible,
      chromaHex,
      models,
    } = req.body as {
      masterDataUrl: string
      anchorDataUrl: string
      referenceAnchors?: Partial<Record<Direction8, string>>
      heroAttackFrameDataUrl?: string | null
      heroAttackDirection?: Direction8 | null
      direction: Direction8
      actionType?: ActionType
      config: CharacterConfig
      bible: CharacterBible
      chromaHex: ChromaKeyColor
      models?: Partial<ModelSettings>
    }
    const startedAt = logApiStart(
      'POST /api/generate/walk-strip',
      `action=${actionType || 'walk'}, dir=${direction || '?'}, style=${config?.motionRenderStyle || 'openpose'}, heroRef=${heroAttackFrameDataUrl ? heroAttackDirection || 'yes' : 'none'}`
    )
    try {
      const settings = { ...getModelSettings(), ...(models || {}) }
      const styleCtx = resolveStyleContext(config)
      const result = await generateWalkStrip({
        masterDataUrl,
        anchorDataUrl,
        referenceAnchors,
        heroAttackFrameDataUrl,
        heroAttackDirection,
        direction,
        actionType: actionType || 'walk',
        config,
        bible,
        chromaHex,
        settings,
        stylePack: styleCtx?.pack,
      })
      logApiDone(
        'POST /api/generate/walk-strip',
        startedAt,
        `action=${actionType || 'walk'}, dir=${direction}, heroRef=${Boolean(result.usedHeroAttackRef)}, guardRetry=${Boolean(result.firstFrameGuardRetried)}, cost=$${result.estimatedCostUsd}`
      )
      res.json(result)
    } catch (err) {
      const error = logApiError('POST /api/generate/walk-strip', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/generate/walk-batch', async (req, res) => {
    const startedAt = logApiStart('POST /api/generate/walk-batch')
    try {
      const { masterDataUrl, anchors, directions, actionType, config, bible, chromaHex, models } =
        req.body as {
          masterDataUrl: string
          anchors: Partial<Record<Direction8, string>>
          directions: Direction8[]
          actionType?: ActionType
          config: CharacterConfig
          bible: CharacterBible
          chromaHex: ChromaKeyColor
          models?: Partial<ModelSettings>
        }
      const settings = { ...getModelSettings(), ...(models || {}) }
      const result = await generateWalkBatch({
        masterDataUrl,
        anchors,
        directions,
        actionType: actionType || 'walk',
        config,
        bible,
        chromaHex,
        settings,
        concurrency: 3,
      })
      logApiDone(
        'POST /api/generate/walk-batch',
        startedAt,
        `ok=${result.results.length}, err=${result.errors.length}, aborted=${Boolean(result.abortedByQuota)}`
      )
      res.json(result)
    } catch (err) {
      const error = logApiError('POST /api/generate/walk-batch', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/generate/audit-master', async (req, res) => {
    const startedAt = logApiStart('POST /api/generate/audit-master')
    try {
      const { masterImageDataUrl, bible, models, skipVisionAudit } = req.body as {
        masterImageDataUrl: string
        bible?: CharacterBible | null
        models?: Partial<ModelSettings>
        skipVisionAudit?: boolean
      }
      if (!masterImageDataUrl) {
        res.status(400).json({ error: '缺少正面定妆图，无法执行入口体检。' })
        return
      }
      const settings = { ...getModelSettings(), ...(models || {}) }
      const result = await auditMasterConceptEntry({
        masterImageDataUrl,
        bible,
        settings,
        skipVisionAudit: Boolean(skipVisionAudit),
      })
      logApiDone(
        'POST /api/generate/audit-master',
        startedAt,
        `strictPass=${result.report.strictPass}, art=${result.report.artQualityScore}, cost=$${result.estimatedCostUsd}`
      )
      res.json(result)
    } catch (err) {
      const error = logApiError('POST /api/generate/audit-master', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/generate/qa', async (req, res) => {
    const startedAt = logApiStart('POST /api/generate/qa')
    try {
      const { sheetDataUrl, bible, models } = req.body as {
        sheetDataUrl: string
        bible: CharacterBible
        models?: Partial<ModelSettings>
      }
      const settings = { ...getModelSettings(), ...(models || {}) }
      const report = await evaluateSpriteSheetQA(sheetDataUrl, bible, settings)
      logApiDone('POST /api/generate/qa', startedAt, `score=${report.overallScore}`)
      res.json(report)
    } catch (err) {
      const error = logApiError('POST /api/generate/qa', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/calibrate-sprites', async (req, res) => {
    const startedAt = logApiStart('POST /api/calibrate-sprites')
    try {
      const body = req.body as CalibrateSpritesRequest & { models?: Partial<ModelSettings> }
      const settings = { ...getModelSettings(), ...(body.models || {}) }
      const result = await calibrateSpritesWithGemini(body, settings)
      const count = Object.keys(result.calibrations).length
      logApiDone(
        'POST /api/calibrate-sprites',
        startedAt,
        `scope=${body.scope} ok=${count}/${body.items?.length ?? 0} fallback=${result.fallbackDirs.length}`
      )
      res.json(result)
    } catch (err) {
      const error = logApiError('POST /api/calibrate-sprites', startedAt, err)
      res.status(500).json({ error })
    }
  })

  // Local Folder-Based Character Asset Persistence (`projects/<id>/`)
  router.get('/api/projects', (_req, res) => {
    res.json({ projects: listProjects() })
  })

  router.post('/api/projects', (req, res) => {
    try {
      const body = req.body as {
        id?: string
        name: string
        tags?: string[]
        config: CharacterConfig
        bible?: CharacterBible | null
        chromaHex?: ChromaKeyColor
        masterInteractionId?: string
        processConfig: PixelProcessConfig
        pinnedActions?: ActionType[]
        actionFps?: Record<ActionType, number>
      }
      const project = createProject(body)
      updateStudioConfig({ lastOpenedProjectId: project.id })
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.get('/api/projects/:id', (req, res) => {
    const project = loadProject(req.params.id)
    if (!project) {
      res.status(404).json({ error: '角色资产不存在' })
      return
    }
    updateStudioConfig({ lastOpenedProjectId: project.id })
    res.json({ project })
  })

  router.patch('/api/projects/:id', (req, res) => {
    try {
      const project = updateProjectMetadata(req.params.id, req.body as ProjectMetadataPatch)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/duplicate', (req, res) => {
    try {
      const { name } = (req.body || {}) as { name?: string }
      const project = duplicateProject(req.params.id, name)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/projects/:id', (req, res) => {
    const ok = deleteProject(req.params.id)
    res.json({ ok })
  })

  router.post('/api/projects/:id/master', (req, res) => {
    try {
      const project = saveProjectMaster(
        req.params.id,
        req.body as {
          imageDataUrl: string
          previewDataUrl?: string
          label?: string
          skipHistory?: boolean
        }
      )
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/turnaround', (req, res) => {
    try {
      const { sheetDataUrl } = req.body as { sheetDataUrl: string }
      const project = saveProjectTurnaround(req.params.id, sheetDataUrl)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/anchor', (req, res) => {
    try {
      const project = saveProjectAnchor(
        req.params.id,
        req.body as {
          direction: Direction8
          imageDataUrl: string
          chromaHex?: AssetChromaSource
          label?: string
          skipHistory?: boolean
        }
      )
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/action-dir', (req, res) => {
    try {
      const project = saveProjectActionDir(
        req.params.id,
        req.body as {
          actionType: ActionType
          direction: Direction8
          stripDataUrl: string
          cols: number
          rows: number
          frameCount: number
          videoDataUrl?: string
          startNorm?: number
          periodNorm?: number
          chromaHex?: AssetChromaSource
          walkEngine?: WalkEngineMode
          videoResolution?: GeminiVideoResolution
          label?: string
          skipHistory?: boolean
        }
      )
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/baked', (req, res) => {
    try {
      const project = saveBakedAsset(
        req.params.id,
        req.body as {
          kind: 'master' | 'anchor' | 'action_dir'
          direction?: Direction8
          actionType?: ActionType
          imageDataUrl: string
          processHash: string
          frameSize: number
          cols?: number
          rows?: number
          frameCount?: number
        }
      )
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/override', (req, res) => {
    try {
      const project = saveProjectOverride(
        req.params.id,
        req.body as {
          actionType: ActionType
          direction: Direction8
          frameIdx: number
          imageDataUrl: string | null
        }
      )
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/history/snapshot', (req, res) => {
    try {
      const { label } = (req.body || {}) as { label?: string }
      const project = createManualMasterSnapshot(req.params.id, label)
      res.json({ project })
    } catch (err) {
      console.error(
        `[PixelForge API] !! POST /api/projects/${req.params.id}/history/snapshot:`,
        err
      )
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/history/turnaround-batch', (req, res) => {
    try {
      const { label } = (req.body || {}) as { label?: string }
      const project = createTurnaroundBatchSnapshot(req.params.id, label)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/history/action-batch', (req, res) => {
    try {
      const { actionType, label } = (req.body || {}) as {
        actionType: ActionType
        label?: string
      }
      if (!actionType) {
        res.status(400).json({ error: '缺少 actionType 参数' })
        return
      }
      const project = createActionBatchSnapshot(req.params.id, actionType, label)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.patch('/api/projects/:id/history/:snapshotId', (req, res) => {
    try {
      const { starred } = (req.body || {}) as { starred?: boolean }
      const project = toggleHistoryStar(req.params.id, req.params.snapshotId, starred)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/history/:snapshotId/restore', (req, res) => {
    try {
      const project = restoreHistorySnapshot(req.params.id, req.params.snapshotId)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/projects/:id/history/:snapshotId', (req, res) => {
    try {
      const project = deleteHistorySnapshot(req.params.id, req.params.snapshotId)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  // Character Portrait Variants: VN Facial Expressions (head-locked 0-drift) & Faction Palette Swaps
  router.post('/api/projects/:id/variants/generate', async (req, res) => {
    const startedAt = logApiStart(
      'POST /api/projects/:id/variants/generate',
      `id=${req.params.id}, kind=${String(req.body?.kind || 'expression')}`
    )
    try {
      const project = loadProject(req.params.id)
      if (!project) {
        res.status(404).json({ error: '角色资产不存在' })
        return
      }
      const {
        kind = 'expression',
        label,
        prompt,
        masterDataUrl,
        headRatio,
        models,
      } = (req.body || {}) as {
        kind?: CharacterVariantKind
        label?: string
        prompt?: string
        masterDataUrl?: string
        headRatio?: number
        models?: Partial<ModelSettings>
      }
      const cleanPrompt = (prompt || '').trim()
      if (!cleanPrompt) {
        res.status(400).json({ error: '请先选择或输入表情差分或阵营换色描述。' })
        return
      }
      let resolvedMaster = masterDataUrl || ''
      if (!resolvedMaster) {
        const masterFile = resolveProjectAssetFile(project.id, 'master.png')
        if (masterFile) {
          resolvedMaster = `data:image/png;base64,${fs.readFileSync(masterFile.absPath).toString('base64')}`
        }
      }
      if (!resolvedMaster) {
        res.status(400).json({ error: '请先生成并保存正面定妆图，再生成表情或阵营换皮变体。' })
        return
      }

      const safeKind: CharacterVariantKind =
        kind === 'palette_swap' ? 'palette_swap' : 'expression'
      const cleanLabel =
        (label || '').trim() || (safeKind === 'palette_swap' ? '阵营换皮' : '表情差分')
      const settings = { ...getModelSettings(), ...(models || {}) }
      const isPixelStyle = project.config?.sourceRenderMode !== 'hd_2d_art'

      const generated =
        safeKind === 'palette_swap'
          ? await generateCharacterPaletteSwap({
              masterDataUrl: resolvedMaster,
              paletteLabel: cleanLabel,
              palettePrompt: cleanPrompt,
              bible: project.bible,
              settings,
            })
          : await generateCharacterExpressionVariant({
              masterDataUrl: resolvedMaster,
              expressionLabel: cleanLabel,
              expressionPrompt: cleanPrompt,
              bible: project.bible,
              settings,
              isPixelStyle,
              headRatio,
            })

      const saved = saveProjectVariant(project.id, {
        kind: safeKind,
        label: cleanLabel,
        prompt: cleanPrompt,
        imageDataUrl: generated.imageDataUrl,
      })

      logApiDone(
        'POST /api/projects/:id/variants/generate',
        startedAt,
        `variant=${saved.variant.id}, kind=${safeKind}, cost=$${generated.estimatedCostUsd}`
      )
      res.json({
        project: saved.project,
        variant: saved.variant,
        estimatedCostUsd: generated.estimatedCostUsd,
      })
    } catch (err) {
      const error = logApiError('POST /api/projects/:id/variants/generate', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.delete('/api/projects/:id/variants/:variantId', (req, res) => {
    try {
      const project = deleteProjectVariant(req.params.id, req.params.variantId)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/projects/:id/variants/:variantId/fork', (req, res) => {
    try {
      const { name } = (req.body || {}) as { name?: string }
      const project = forkVariantToProject(req.params.id, req.params.variantId, name)
      res.json({ project })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.get('/api/projects/:id/asset/{*assetPath}', (req, res) => {
    const rawParam = (req.params as Record<string, string | string[] | undefined>).assetPath
    const relPath = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam || '')
    const resolved = resolveProjectAssetFile(req.params.id, relPath)
    if (!resolved) {
      res.status(404).json({ error: '资产文件不存在' })
      return
    }
    const hasVersionToken = typeof req.query.v === 'string' && req.query.v.length > 0
    res.sendFile(resolved.absPath, {
      dotfiles: 'allow',
      maxAge: hasVersionToken ? '1h' : 0,
      headers: {
        'Content-Type': resolved.mimeType,
        ...(hasVersionToken ? {} : { 'Cache-Control': 'no-cache' }),
      },
    })
  })

  return router
}
