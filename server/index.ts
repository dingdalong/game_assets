import express from 'express'
import cors from 'cors'
import path from 'node:path'
import fs from 'node:fs'
import {
  getApiKey,
  getKeySource,
  getMaskedApiKey,
  getModelSettings,
  getNetworkProxyStatus,
  saveApiKeyToLocalEnv,
  saveProxyUrlToLocalEnv,
  updateModelSettings,
} from './config.js'
import { formatGeminiError, testGeminiConnection } from './services/geminiClient.js'
import {
  buildCharacterBible,
  evaluateSpriteSheetQA,
  syncBibleFromBackImage,
  syncBibleFromMasterImage,
} from './services/characterDirector.js'
import {
  editMasterConcept,
  editSingleDirectionAnchor,
  generateMasterConcept,
  generateSingleDirectionAnchor,
  generateTurnaroundSheet,
  generateWalkBatch,
  generateWalkStrip,
} from './services/spriteGenerator.js'
import { SHARED_MANNEQUIN_MESH_PATH } from './services/mannequinRasterizer.js'
import { ensureMotionTemplateMp4 } from './services/motionTemplates.js'
import {
  deleteCustomMotion,
  getMotionBinary,
  listMotionLibrary,
  registerCustomMotion,
} from './services/motionLibrary.js'
import {
  createManualMasterSnapshot,
  createProject,
  deleteHistorySnapshot,
  deleteProject,
  duplicateProject,
  getStudioConfig,
  listProjects,
  loadProject,
  resolveProjectAssetFile,
  restoreHistorySnapshot,
  saveProjectActionDir,
  saveProjectAnchor,
  saveProjectMaster,
  saveProjectOverride,
  saveProjectTurnaround,
  syncExportToDisk,
  updateProjectMetadata,
  updateStudioConfig,
  type ProjectMetadataPatch,
} from './storage/projectStore.js'
import type {
  ActionType,
  CharacterBible,
  CharacterConfig,
  ChromaKeyColor,
  Direction8,
  ModelSettings,
  MotionLoopMode,
  MotionRenderStyle,
  PerspectiveMode,
  PixelProcessConfig,
  StudioStatusResponse,
  StudioWorkspaceConfig,
  SyncExportFilePayload,
} from '../shared/types.js'

const app = express()
const PORT = Number(process.env.PORT || 3001)

app.use(cors())
app.use(express.json({ limit: '80mb' }))

function logApiStart(route: string, meta?: string): number {
  const startedAt = Date.now()
  console.log(`[PixelForge API] -> ${route}${meta ? ` (${meta})` : ''}`)
  return startedAt
}

function logApiDone(route: string, startedAt: number, meta?: string): void {
  const sec = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`[PixelForge API] <- ${route} OK in ${sec}s${meta ? ` (${meta})` : ''}`)
}

function logApiError(
  route: string,
  startedAt: number,
  err: unknown,
  overrideProxyUrl?: string
): string {
  const sec = ((Date.now() - startedAt) / 1000).toFixed(1)
  const formatted = formatGeminiError(err, overrideProxyUrl)
  console.error(`[PixelForge API] !! ${route} FAILED in ${sec}s: ${formatted}`)
  return formatted
}

function getSdkVersion(): string {
  try {
    const pkgPath = path.join(process.cwd(), 'node_modules', '@google', 'genai', 'package.json')
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string }
      return pkg.version || 'unknown'
    }
  } catch {
    // ignore
  }
  return '3.x'
}

app.get('/api/status', (_req, res) => {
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

app.post('/api/settings', (req, res) => {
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

app.post('/api/test-connection', async (req, res) => {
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

app.post('/api/generate/bible', async (req, res) => {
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
    const bible = await buildCharacterBible(config, settings, masterImageDataUrl)
    logApiDone('POST /api/generate/bible', startedAt, `hasMaster=${Boolean(masterImageDataUrl)}`)
    res.json({ bible, estimatedCostUsd: 0.001 })
  } catch (err) {
    const error = logApiError('POST /api/generate/bible', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/generate/master', async (req, res) => {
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
    const initialBible = existingBible || (await buildCharacterBible(config, settings))
    const master = await generateMasterConcept(config, initialBible, settings)
    // Workflow-level visual ground-truth lock: inspect actual rendered master portrait to lock
    // true palette + anatomical right/left side details (non-fatal fallback to initialBible).
    let lockedBible = master.bible
    try {
      lockedBible = await syncBibleFromMasterImage(master.bible, master.imageDataUrl, settings)
    } catch (syncErr) {
      console.warn(
        `[PixelForge API] syncBibleFromMasterImage skipped (non-fatal): ${formatGeminiError(syncErr)}`
      )
    }
    const totalCost = Number((master.estimatedCostUsd + 0.001).toFixed(4))
    logApiDone('POST /api/generate/master', startedAt, `cost=$${totalCost}`)
    res.json({
      ...master,
      bible: lockedBible,
      estimatedCostUsd: totalCost,
    })
  } catch (err) {
    const error = logApiError('POST /api/generate/master', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/generate/edit-master', async (req, res) => {
  const startedAt = logApiStart('POST /api/generate/edit-master')
  try {
    const {
      previousInteractionId,
      currentMasterDataUrl,
      editInstruction,
      bible,
      chromaHex,
      models,
    } = req.body as {
      previousInteractionId?: string
      currentMasterDataUrl: string
      editInstruction: string
      bible: CharacterBible
      chromaHex: ChromaKeyColor
      models?: Partial<ModelSettings>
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
      bible: lockedBible,
      estimatedCostUsd: totalCost,
    })
  } catch (err) {
    const error = logApiError('POST /api/generate/edit-master', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/generate/turnaround', async (req, res) => {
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
    const result = await generateTurnaroundSheet({
      masterDataUrl,
      config,
      bible,
      chromaHex,
      settings,
      targetDirections,
      existingAnchors,
    })
    logApiDone(
      'POST /api/generate/turnaround',
      startedAt,
      `generated=${result.generatedDirections?.join('/') || result.columns}, cost=$${result.estimatedCostUsd}`
    )
    res.json(result)
  } catch (err) {
    const error = logApiError('POST /api/generate/turnaround', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/generate/direction-anchor', async (req, res) => {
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
    const result = await generateSingleDirectionAnchor({
      masterDataUrl,
      backAnchorDataUrl,
      direction,
      config,
      bible,
      chromaHex,
      settings,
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

app.post('/api/generate/edit-anchor', async (req, res) => {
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
app.get('/api/motions', (_req, res) => {
  res.json({ motions: listMotionLibrary() })
})

app.get('/api/motions/mannequin-mesh', (_req, res) => {
  if (!fs.existsSync(SHARED_MANNEQUIN_MESH_PATH)) {
    res.status(404).json({ error: '未找到共享 3D 素模网格文件。' })
    return
  }
  res.sendFile(SHARED_MANNEQUIN_MESH_PATH, {
    maxAge: '1d',
    headers: { 'Content-Type': 'model/gltf-binary' },
  })
})

app.get('/api/motions/:id/asset', (req, res) => {
  const bin = getMotionBinary(req.params.id)
  if (!bin) {
    res.status(404).json({ error: '未找到对应的 3D 动作文件。' })
    return
  }
  res.setHeader('Content-Type', bin.mimeType)
  res.setHeader('Cache-Control', 'public, max-age=3600')
  res.send(bin.bytes)
})

// Stream or download the exact 3s motion reference MP4 (3D Clay Mannequin or OpenPose-18)
app.get('/api/motions/:id/template-video', (req, res) => {
  try {
    const rawDir = String(req.query.direction || 'E').toUpperCase()
    const direction = (['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'].includes(rawDir)
      ? rawDir
      : 'E') as Direction8
    const rawPersp = String(req.query.perspective || 'topdown_34')
    const perspective = (['topdown_34', 'isometric', 'rpg_classic'].includes(rawPersp)
      ? rawPersp
      : 'topdown_34') as PerspectiveMode
    const rawStyle = String(req.query.style || 'clay_mannequin')
    const style: MotionRenderStyle = rawStyle === 'openpose' ? 'openpose' : 'clay_mannequin'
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

app.post('/api/motions/upload', (req, res) => {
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

app.delete('/api/motions/:id', (req, res) => {
  const ok = deleteCustomMotion(req.params.id)
  if (!ok) {
    res.status(404).json({ error: '仅支持删除用户本地上传的自定义动作（内置 CC0 动作不可删除）。' })
    return
  }
  res.json({ ok: true })
})

app.post('/api/generate/walk-strip', async (req, res) => {
  const {
    masterDataUrl,
    anchorDataUrl,
    referenceAnchors,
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
    direction: Direction8
    actionType?: ActionType
    config: CharacterConfig
    bible: CharacterBible
    chromaHex: ChromaKeyColor
    models?: Partial<ModelSettings>
  }
  const startedAt = logApiStart(
    'POST /api/generate/walk-strip',
    `action=${actionType || 'walk'}, dir=${direction || '?'}`
  )
  try {
    const settings = { ...getModelSettings(), ...(models || {}) }
    const result = await generateWalkStrip({
      masterDataUrl,
      anchorDataUrl,
      referenceAnchors,
      direction,
      actionType: actionType || 'walk',
      config,
      bible,
      chromaHex,
      settings,
    })
    logApiDone(
      'POST /api/generate/walk-strip',
      startedAt,
      `action=${actionType || 'walk'}, dir=${direction}, cost=$${result.estimatedCostUsd}`
    )
    res.json(result)
  } catch (err) {
    const error = logApiError('POST /api/generate/walk-strip', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/generate/walk-batch', async (req, res) => {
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
      `ok=${result.results.length}, err=${result.errors.length}`
    )
    res.json(result)
  } catch (err) {
    const error = logApiError('POST /api/generate/walk-batch', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/generate/qa', async (req, res) => {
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

// Studio Workspace Config (Default Sync Export Directory & Last Opened Character)
app.get('/api/studio-config', (_req, res) => {
  res.json({ config: getStudioConfig() })
})

app.put('/api/studio-config', (req, res) => {
  try {
    const patch = req.body as Partial<StudioWorkspaceConfig>
    const config = updateStudioConfig(patch)
    res.json({ config })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

// Local Folder-Based Character Asset Persistence (`projects/<id>/`)
app.get('/api/projects', (_req, res) => {
  res.json({ projects: listProjects() })
})

app.post('/api/projects', (req, res) => {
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

app.get('/api/projects/:id', (req, res) => {
  const project = loadProject(req.params.id)
  if (!project) {
    res.status(404).json({ error: '角色资产不存在' })
    return
  }
  updateStudioConfig({ lastOpenedProjectId: project.id })
  res.json({ project })
})

app.patch('/api/projects/:id', (req, res) => {
  try {
    const project = updateProjectMetadata(req.params.id, req.body as ProjectMetadataPatch)
    res.json({ project })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/projects/:id/duplicate', (req, res) => {
  try {
    const { name } = (req.body || {}) as { name?: string }
    const project = duplicateProject(req.params.id, name)
    res.json({ project })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/projects/:id', (req, res) => {
  const ok = deleteProject(req.params.id)
  res.json({ ok })
})

// Individual binary asset persistence endpoints (auto-snapshots previous files into history/)
app.post('/api/projects/:id/master', (req, res) => {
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

app.post('/api/projects/:id/turnaround', (req, res) => {
  try {
    const { sheetDataUrl } = req.body as { sheetDataUrl: string }
    const project = saveProjectTurnaround(req.params.id, sheetDataUrl)
    res.json({ project })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/projects/:id/anchor', (req, res) => {
  try {
    const project = saveProjectAnchor(
      req.params.id,
      req.body as {
        direction: Direction8
        imageDataUrl: string
        label?: string
        skipHistory?: boolean
      }
    )
    res.json({ project })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/projects/:id/action-dir', (req, res) => {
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
        label?: string
        skipHistory?: boolean
      }
    )
    res.json({ project })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/projects/:id/override', (req, res) => {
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

// Version History Manual Snapshot, Restore & Delete
app.post('/api/projects/:id/history/snapshot', (req, res) => {
  try {
    const { label } = (req.body || {}) as { label?: string }
    const project = createManualMasterSnapshot(req.params.id, label)
    res.json({ project })
  } catch (err) {
    console.error(`[PixelForge API] !! POST /api/projects/${req.params.id}/history/snapshot:`, err)
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/projects/:id/history/:snapshotId/restore', (req, res) => {
  try {
    const project = restoreHistorySnapshot(req.params.id, req.params.snapshotId)
    res.json({ project })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/projects/:id/history/:snapshotId', (req, res) => {
  try {
    const project = deleteHistorySnapshot(req.params.id, req.params.snapshotId)
    res.json({ project })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

// Safe Static Binary Asset Streaming inside projects/<id>/
app.get('/api/projects/:id/asset/{*assetPath}', (req, res) => {
  const rawParam = (req.params as Record<string, string | string[] | undefined>).assetPath
  const relPath = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam || '')
  const resolved = resolveProjectAssetFile(req.params.id, relPath)
  if (!resolved) {
    res.status(404).json({ error: '资产文件不存在' })
    return
  }
  res.setHeader('Content-Type', resolved.mimeType)
  res.setHeader('Cache-Control', 'no-cache')
  res.sendFile(resolved.absPath)
})

// One-Click Local Game Engine Sync Export
app.post('/api/sync-export', (req, res) => {
  try {
    const body = req.body as {
      projectId?: string | null
      targetDir: string
      createSubfolder: boolean
      subfolderSlug: string
      files: SyncExportFilePayload[]
    }
    const result = syncExportToDisk(body)
    res.json(result)
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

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
