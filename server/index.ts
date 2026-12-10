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
  type StylePackGenerationContext,
} from './services/spriteGenerator.js'
import {
  extractStyleFromReferences,
  generateStyleBenchmarkBoard,
  refineStyleBibleWithInstruction,
} from './services/styleDirector.js'
import {
  composeModularCharacter,
  extractEquipmentPartFromImage,
  generateBaseBody,
  generateEquipmentPart,
} from './services/modularDirector.js'
import {
  decomposeSceneIntoLayers,
  extractSceneProp,
  generateMasterScene,
  generateSeamlessGroundTile,
} from './services/sceneDirector.js'
import {
  auditPropIconReadability,
  generatePropIconAsset,
  generatePropStateVariant,
} from './services/propDirector.js'
import { propStore, type UpdatePropAssetPatch } from './storage/propStore.js'
import { auditUiAssetReadability, generateUiAsset } from './services/uiDirector.js'
import { uiStore, type UpdateUiAssetPatch } from './storage/uiStore.js'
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
  saveSceneTile,
  updateScene,
  type UpdateScenePatch,
} from './storage/sceneStore.js'
import {
  createStylePack,
  deleteStylePack,
  listStylePacks,
  loadStylePack,
  readStyleAnchorDataUrl,
  resolveStyleAssetPath,
  saveStyleBenchmarkImage,
  updateStylePack,
  type StylePackPatch,
} from './storage/stylePackStore.js'
import {
  deleteBaseBody,
  deleteEquipmentPart,
  listBaseBodies,
  listEquipmentParts,
  loadBaseBody,
  loadEquipmentPart,
  readBaseBodyDataUrl,
  readEquipmentPartDataUrl,
  resolveModularAssetPath,
  saveBaseBody,
  saveEquipmentPart,
  updateBaseBody,
  updateEquipmentPart,
  type UpdateBaseBodyPatch,
  type UpdateEquipmentPartPatch,
} from './storage/modularStore.js'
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
  GeminiImageSize,
  ModelSettings,
  ModularBodyType,
  ModularComposeMode,
  ModularPartSlot,
  MotionLoopMode,
  MotionRenderStyle,
  PerspectiveMode,
  PixelArtStyle,
  PixelProcessConfig,
  SceneAspectRatio,
  StudioStatusResponse,
  StudioWorkspaceConfig,
  StyleArtRoute,
  StyleBenchmarkMode,
  StyleBenchmarkSlot,
  StyleBible,
  StyleFusionSpec,
  StylePackStatus,
  StyleTechSpecs,
  SyncExportFilePayload,
} from '../shared/types.js'

function resolveStyleContext(config?: CharacterConfig | null): StylePackGenerationContext | null {
  const id = config?.stylePackId
  if (!id) return null
  const pack = loadStylePack(id)
  if (!pack) return null
  return {
    pack,
    anchorDataUrl: readStyleAnchorDataUrl(pack.id, 'neutral_char'),
  }
}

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
    const styleCtx = resolveStyleContext(config)
    const bible = await buildCharacterBible(config, settings, masterImageDataUrl, styleCtx?.pack)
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
    const styleCtx = resolveStyleContext(config)
    const initialBible =
      existingBible || (await buildCharacterBible(config, settings, null, styleCtx?.pack))
    const master = await generateMasterConcept(config, initialBible, settings, styleCtx)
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
    const styleCtx = resolveStyleContext(config)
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
      stylePack: styleCtx?.pack,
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

// --- Game-Wide Art Style Packs (Style Lab: Extract, Fuse, Benchmark & Lock) ---
app.get('/api/style-packs', (_req, res) => {
  res.json({ stylePacks: listStylePacks() })
})

app.post('/api/style-packs', (req, res) => {
  try {
    const body = req.body as {
      id?: string
      name: string
      status?: StylePackStatus
      fusion?: StyleFusionSpec
      techSpecs?: StyleTechSpecs
      bible?: StyleBible
      sourceSummary?: string
    }
    const pack = createStylePack(body)
    updateStudioConfig({ lastOpenedStylePackId: pack.id })
    res.json({ pack })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.get('/api/style-packs/:id', (req, res) => {
  const pack = loadStylePack(req.params.id)
  if (!pack) {
    res.status(404).json({ error: '风格包不存在' })
    return
  }
  updateStudioConfig({ lastOpenedStylePackId: pack.id })
  res.json({ pack })
})

app.patch('/api/style-packs/:id', (req, res) => {
  try {
    const pack = updateStylePack(req.params.id, req.body as StylePackPatch)
    res.json({ pack })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/style-packs/:id', (req, res) => {
  const ok = deleteStylePack(req.params.id)
  if (!ok) {
    res.status(404).json({ error: '风格包不存在' })
    return
  }
  const ws = getStudioConfig()
  if (ws.lastOpenedStylePackId === req.params.id) {
    updateStudioConfig({ lastOpenedStylePackId: null })
  }
  res.json({ ok: true })
})

app.get('/api/style-packs/:id/asset/{*relPath}', (req, res) => {
  const rawRel = req.params.relPath
  const relPath = Array.isArray(rawRel) ? rawRel.join('/') : String(rawRel || '')
  const filePath = resolveStyleAssetPath(req.params.id, relPath)
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: '风格样本文件不存在' })
    return
  }
  res.sendFile(filePath, {
    dotfiles: 'allow',
    maxAge: '1h',
    headers: { 'Content-Type': 'image/png' },
  })
})

app.post('/api/style/extract', async (req, res) => {
  const startedAt = logApiStart('POST /api/style/extract')
  try {
    const { referenceImages, projectId, fusionNote, preferredArtRoute, models } = req.body as {
      referenceImages?: string[]
      projectId?: string
      fusionNote?: string
      preferredArtRoute?: StyleArtRoute
      models?: Partial<ModelSettings>
    }
    const imgs: string[] = Array.isArray(referenceImages) ? [...referenceImages] : []
    if (projectId && imgs.length === 0) {
      const masterFile = resolveProjectAssetFile(projectId, 'master.png')
      if (masterFile && fs.existsSync(masterFile.absPath)) {
        const buf = fs.readFileSync(masterFile.absPath)
        imgs.push(`data:image/png;base64,${buf.toString('base64')}`)
      }
    }
    if (imgs.length === 0) {
      res.status(400).json({ error: '请先上传 1~3 张参考图，或选择一个已有定妆图的角色。' })
      return
    }
    const settings = { ...getModelSettings(), ...(models || {}) }
    const result = await extractStyleFromReferences({
      referenceImages: imgs,
      fusionNote,
      preferredArtRoute,
      settings,
    })
    logApiDone(
      'POST /api/style/extract',
      startedAt,
      `name=${result.suggestedName}, excluded=${result.bible.excludedContentTags.length}`
    )
    res.json(result)
  } catch (err) {
    const error = logApiError('POST /api/style/extract', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/style-packs/:id/refine', async (req, res) => {
  const startedAt = logApiStart('POST /api/style-packs/:id/refine', `id=${req.params.id}`)
  try {
    const pack = loadStylePack(req.params.id)
    if (!pack) {
      res.status(404).json({ error: '风格包不存在' })
      return
    }
    const { instruction, models } = req.body as {
      instruction: string
      models?: Partial<ModelSettings>
    }
    if (!instruction?.trim()) {
      res.status(400).json({ error: '请输入风格微调指令。' })
      return
    }
    const settings = { ...getModelSettings(), ...(models || {}) }
    const refined = await refineStyleBibleWithInstruction({ pack, instruction, settings })
    const updated = updateStylePack(pack.id, { bible: refined.bible, lastAudit: null })
    logApiDone('POST /api/style-packs/:id/refine', startedAt, `id=${pack.id}`)
    res.json({ pack: updated, estimatedCostUsd: refined.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/style-packs/:id/refine', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/style-packs/:id/benchmark', async (req, res) => {
  const { mode = 'character_pair', customPrompts, sourceRefDataUrl, reuseExistingNeutral, models } =
    req.body as {
      mode?: StyleBenchmarkMode
      customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
      sourceRefDataUrl?: string | null
      reuseExistingNeutral?: boolean
      models?: Partial<ModelSettings>
    }
  const startedAt = logApiStart(
    'POST /api/style-packs/:id/benchmark',
    `id=${req.params.id}, mode=${mode}`
  )
  try {
    const pack = loadStylePack(req.params.id)
    if (!pack) {
      res.status(404).json({ error: '风格包不存在' })
      return
    }
    const settings = { ...getModelSettings(), ...(models || {}) }
    const existingNeutralAnchorDataUrl = reuseExistingNeutral
      ? readStyleAnchorDataUrl(pack.id, 'neutral_char')
      : null
    const board = await generateStyleBenchmarkBoard({
      pack,
      mode,
      customPrompts,
      sourceRefDataUrl,
      existingNeutralAnchorDataUrl,
      imageSize: '1K',
      settings,
    })

    let latest = pack
    for (const item of board.images) {
      latest = saveStyleBenchmarkImage(pack.id, item.slot, item.imageDataUrl, {
        labelZh: item.labelZh,
        prompt: item.prompt,
      })
    }
    latest = updateStylePack(pack.id, { lastAudit: board.audit })

    logApiDone(
      'POST /api/style-packs/:id/benchmark',
      startedAt,
      `slots=${board.images.map((i) => i.slot).join('/')}, cost=$${board.estimatedCostUsd}`
    )
    res.json({
      pack: latest,
      generatedSlots: board.images.map((i) => i.slot),
      audit: board.audit,
      estimatedCostUsd: board.estimatedCostUsd,
    })
  } catch (err) {
    const error = logApiError('POST /api/style-packs/:id/benchmark', startedAt, err)
    res.status(500).json({ error })
  }
})

// --- Phase 2: Modular Character Workshop (Base Bodies, Equipment Parts & Icons, AI Secondary Fusion) ---

app.get('/api/modular/bodies', (req, res) => {
  const stylePackId = typeof req.query.stylePackId === 'string' && req.query.stylePackId.trim()
    ? req.query.stylePackId.trim()
    : undefined
  res.json({ bodies: listBaseBodies(stylePackId) })
})

app.post('/api/modular/bodies/generate', async (req, res) => {
  const startedAt = logApiStart('POST /api/modular/bodies/generate')
  try {
    const {
      name,
      bodyType = 'female_standard',
      prompt = '',
      skinTone,
      hairStyle,
      stylePackId,
      fallbackStyle,
      fallbackPerspective,
      imageSize,
    } = req.body as {
      name?: string
      bodyType?: ModularBodyType
      prompt?: string
      skinTone?: string
      hairStyle?: string
      stylePackId?: string | null
      fallbackStyle?: PixelArtStyle
      fallbackPerspective?: PerspectiveMode
      imageSize?: GeminiImageSize
    }
    const pack = stylePackId ? loadStylePack(stylePackId) : null
    const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null
    const size = imageSize || getModelSettings().imageSize || '1K'
    const result = await generateBaseBody({
      bodyType,
      prompt,
      skinTone,
      hairStyle,
      stylePack: pack,
      styleAnchorDataUrl: anchorUrl,
      fallbackStyle,
      fallbackPerspective,
      imageSize: size,
    })
    const saved = saveBaseBody(
      {
        name: name?.trim() || `${pack ? `${pack.name} · ` : ''}${bodyType}`,
        stylePackId: pack?.id ?? null,
        bodyType,
        prompt,
        skinTone,
        hairStyle,
        sourceSummary: pack ? `按风格包「${pack.name}」生成标准体模` : '自由画风生成标准体模',
      },
      result.imageDataUrl
    )
    logApiDone('POST /api/modular/bodies/generate', startedAt, `id=${saved.id}, cost=$${result.estimatedCostUsd}`)
    res.json({ body: saved, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/modular/bodies/generate', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/modular/bodies/from-style-anchor', (req, res) => {
  try {
    const { stylePackId, name, bodyType = 'male_standard' } = req.body as {
      stylePackId: string
      name?: string
      bodyType?: ModularBodyType
    }
    const pack = stylePackId ? loadStylePack(stylePackId) : null
    if (!pack) {
      res.status(404).json({ error: '目标风格包不存在' })
      return
    }
    const anchorUrl = readStyleAnchorDataUrl(pack.id, 'neutral_char')
    if (!anchorUrl) {
      res.status(400).json({ error: '该风格包尚未生成「中立标杆角色」，请先在风格实验室第 2 步生成试样。' })
      return
    }
    const saved = saveBaseBody(
      {
        name: name?.trim() || `${pack.name} · 中立标杆素体`,
        stylePackId: pack.id,
        bodyType,
        prompt: pack.benchmarks.neutral_char?.prompt || 'Neutral standard base body',
        sourceSummary: `直接复用风格包「${pack.name}」中立标杆角色（$0）`,
      },
      anchorUrl
    )
    res.json({ body: saved, estimatedCostUsd: 0 })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.patch('/api/modular/bodies/:id', (req, res) => {
  try {
    const body = updateBaseBody(req.params.id, req.body as UpdateBaseBodyPatch)
    res.json({ body })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/modular/bodies/:id', (req, res) => {
  const ok = deleteBaseBody(req.params.id)
  if (!ok) {
    res.status(404).json({ error: '体模不存在' })
    return
  }
  res.json({ ok: true })
})

app.get('/api/modular/parts', (req, res) => {
  const stylePackId = typeof req.query.stylePackId === 'string' && req.query.stylePackId.trim()
    ? req.query.stylePackId.trim()
    : undefined
  const slot = typeof req.query.slot === 'string' && req.query.slot.trim()
    ? (req.query.slot.trim() as ModularPartSlot)
    : undefined
  res.json({ parts: listEquipmentParts({ stylePackId, slot }) })
})

app.post('/api/modular/parts/generate', async (req, res) => {
  const startedAt = logApiStart('POST /api/modular/parts/generate')
  try {
    const {
      name,
      slot = 'outfit',
      prompt,
      paletteNote,
      stylePackId,
      fallbackStyle,
      fallbackPerspective,
      imageSize,
    } = req.body as {
      name?: string
      slot?: ModularPartSlot
      prompt: string
      paletteNote?: string
      stylePackId?: string | null
      fallbackStyle?: PixelArtStyle
      fallbackPerspective?: PerspectiveMode
      imageSize?: GeminiImageSize
    }
    if (!prompt?.trim()) {
      res.status(400).json({ error: '请输入装备或服饰的外观描述。' })
      return
    }
    const pack = stylePackId ? loadStylePack(stylePackId) : null
    const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null
    const size = imageSize || getModelSettings().imageSize || '1K'
    const result = await generateEquipmentPart({
      slot,
      prompt,
      paletteNote,
      stylePack: pack,
      styleAnchorDataUrl: anchorUrl,
      fallbackStyle,
      fallbackPerspective,
      imageSize: size,
    })
    const saved = saveEquipmentPart(
      {
        name: name?.trim() || prompt.trim().slice(0, 18),
        slot,
        stylePackId: pack?.id ?? null,
        prompt: prompt.trim(),
        paletteNote,
        sourceSummary: pack ? `按风格包「${pack.name}」原创生成` : '自由画风原创生成',
      },
      result.imageDataUrl
    )
    logApiDone('POST /api/modular/parts/generate', startedAt, `id=${saved.id}, slot=${saved.slot}, cost=$${result.estimatedCostUsd}`)
    res.json({ part: saved, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/modular/parts/generate', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/modular/parts/extract', async (req, res) => {
  const startedAt = logApiStart('POST /api/modular/parts/extract')
  try {
    const {
      name,
      slot = 'weapon_main',
      projectId,
      sourceImageDataUrl,
      extraHint,
      stylePackId,
      imageSize,
    } = req.body as {
      name?: string
      slot?: ModularPartSlot
      projectId?: string
      sourceImageDataUrl?: string
      extraHint?: string
      stylePackId?: string | null
      imageSize?: GeminiImageSize
    }
    let srcUrl = sourceImageDataUrl || ''
    let srcLabel = '上传参考图'
    if (!srcUrl && projectId) {
      const masterFile = resolveProjectAssetFile(projectId, 'master.png')
      if (masterFile && fs.existsSync(masterFile.absPath)) {
        const buf = fs.readFileSync(masterFile.absPath)
        srcUrl = `data:image/png;base64,${buf.toString('base64')}`
        const proj = loadProject(projectId)
        srcLabel = proj?.name ? `角色「${proj.name}」` : `角色 ${projectId}`
      }
    }
    if (!srcUrl) {
      res.status(400).json({ error: '请先选择已有角色或上传一张包含装备的角色图。' })
      return
    }
    const pack = stylePackId ? loadStylePack(stylePackId) : null
    const size = imageSize || getModelSettings().imageSize || '1K'
    const result = await extractEquipmentPartFromImage({
      sourceImageDataUrl: srcUrl,
      slot,
      extraHint,
      stylePack: pack,
      imageSize: size,
    })
    const saved = saveEquipmentPart(
      {
        name: name?.trim() || `${srcLabel}拆解件`,
        slot,
        stylePackId: pack?.id ?? null,
        prompt: extraHint?.trim() || `从${srcLabel}提取的独立装备件`,
        sourceSummary: `从${srcLabel}一键拆件提取`,
        extractedFromProjectId: projectId || null,
      },
      result.imageDataUrl
    )
    logApiDone('POST /api/modular/parts/extract', startedAt, `id=${saved.id}, slot=${saved.slot}, cost=$${result.estimatedCostUsd}`)
    res.json({ part: saved, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/modular/parts/extract', startedAt, err)
    res.status(500).json({ error })
  }
})

app.patch('/api/modular/parts/:id', (req, res) => {
  try {
    const part = updateEquipmentPart(req.params.id, req.body as UpdateEquipmentPartPatch)
    res.json({ part })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/modular/parts/:id', (req, res) => {
  const ok = deleteEquipmentPart(req.params.id)
  if (!ok) {
    res.status(404).json({ error: '装备部件不存在' })
    return
  }
  res.json({ ok: true })
})

app.get('/api/modular/asset/:kind/:id/{*relPath}', (req, res) => {
  const kind = req.params.kind === 'bodies' ? 'bodies' : req.params.kind === 'parts' ? 'parts' : null
  if (!kind) {
    res.status(400).json({ error: '非法资产类型' })
    return
  }
  const rawRel = req.params.relPath
  const relPath = Array.isArray(rawRel) ? rawRel.join('/') : String(rawRel || '')
  const filePath = resolveModularAssetPath(kind, req.params.id, relPath)
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: '模块化资产文件不存在' })
    return
  }
  res.sendFile(filePath, {
    dotfiles: 'allow',
    maxAge: '1h',
    headers: { 'Content-Type': 'image/png' },
  })
})

app.post('/api/modular/compose', async (req, res) => {
  const {
    mode = 'full_dress',
    baseBodyId,
    equippedPartIds = {},
    currentMasterDataUrl,
    currentProjectId,
    swapSlot,
    faceHairNote,
    dressingNote,
    stylePackId,
    fallbackStyle,
    fallbackPerspective,
    models,
  } = req.body as {
    mode?: ModularComposeMode
    baseBodyId: string
    equippedPartIds: Partial<Record<ModularPartSlot, string>>
    currentMasterDataUrl?: string | null
    currentProjectId?: string | null
    swapSlot?: ModularPartSlot | null
    faceHairNote?: string
    dressingNote?: string
    stylePackId?: string | null
    fallbackStyle?: PixelArtStyle
    fallbackPerspective?: PerspectiveMode
    models?: Partial<ModelSettings>
  }
  const startedAt = logApiStart(
    'POST /api/modular/compose',
    `mode=${mode}, body=${baseBodyId}, slots=${Object.keys(equippedPartIds || {}).join('/')}`
  )
  try {
    const body = baseBodyId ? loadBaseBody(baseBodyId) : null
    const bodyDataUrl = body ? readBaseBodyDataUrl(body.id) : null
    if (!body || !bodyDataUrl) {
      res.status(404).json({ error: '选中的标准体模不存在或图片缺失。' })
      return
    }

    const loadedParts: Array<{ part: NonNullable<ReturnType<typeof loadEquipmentPart>>; dataUrl: string }> = []
    for (const partId of Object.values(equippedPartIds || {})) {
      if (!partId) continue
      const part = loadEquipmentPart(partId)
      const dataUrl = part ? readEquipmentPartDataUrl(part.id) : null
      if (part && dataUrl) {
        loadedParts.push({ part, dataUrl })
      }
    }
    if (loadedParts.length === 0) {
      res.status(400).json({ error: '请至少勾选 1 件有效装备部件再进行融合穿戴。' })
      return
    }

    let resolvedCurrentMaster = currentMasterDataUrl || null
    if (!resolvedCurrentMaster && currentProjectId && mode === 'swap_slot') {
      const masterFile = resolveProjectAssetFile(currentProjectId, 'master.png')
      if (masterFile && fs.existsSync(masterFile.absPath)) {
        resolvedCurrentMaster = `data:image/png;base64,${fs.readFileSync(masterFile.absPath).toString('base64')}`
      }
    }

    const resolvedPackId = stylePackId !== undefined ? stylePackId : body.stylePackId
    const pack = resolvedPackId ? loadStylePack(resolvedPackId) : null
    const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null
    const settings = { ...getModelSettings(), ...(models || {}) }

    const result = await composeModularCharacter({
      mode,
      body,
      bodyDataUrl,
      parts: loadedParts,
      currentMasterDataUrl: resolvedCurrentMaster,
      swapSlot,
      faceHairNote,
      dressingNote,
      stylePack: pack,
      styleAnchorDataUrl: anchorUrl,
      fallbackStyle,
      fallbackPerspective,
      settings,
    })
    logApiDone(
      'POST /api/modular/compose',
      startedAt,
      `parts=${loadedParts.length}, audit=${result.audit ? `${result.audit.fusionNaturalnessScore}/100` : 'skip'}, cost=$${result.estimatedCostUsd}`
    )
    res.json(result)
  } catch (err) {
    const error = logApiError('POST /api/modular/compose', startedAt, err)
    res.status(500).json({ error })
  }
})

// --- Phase 3: Scene Workshop (Master Scene -> Native Layer Decomposition + Seamless Tiles + Props) ---

app.get('/api/scenes', (_req, res) => {
  res.json({ scenes: listScenes() })
})

app.post('/api/scenes', (req, res) => {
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

app.get('/api/scenes/:id', (req, res) => {
  const scene = loadScene(req.params.id)
  if (!scene) {
    res.status(404).json({ error: '场景不存在' })
    return
  }
  updateStudioConfig({ lastOpenedSceneId: scene.id })
  res.json({ scene })
})

app.patch('/api/scenes/:id', (req, res) => {
  try {
    const scene = updateScene(req.params.id, req.body as UpdateScenePatch)
    res.json({ scene })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/scenes/:id', (req, res) => {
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

app.get('/api/scenes/:id/asset/{*relPath}', (req, res) => {
  const rawRel = req.params.relPath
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

app.post('/api/scenes/:id/generate-master', async (req, res) => {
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
    logApiDone('POST /api/scenes/:id/generate-master', startedAt, `cost=$${result.estimatedCostUsd}`)
    res.json({ scene: updated, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/scenes/:id/generate-master', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/scenes/:id/generate-tile', async (req, res) => {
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

    const updated = saveSceneTile(scene.id, result.imageDataUrl, { tilePrompt: finalPrompt })
    logApiDone('POST /api/scenes/:id/generate-tile', startedAt, `cost=$${result.estimatedCostUsd}`)
    res.json({ scene: updated, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/scenes/:id/generate-tile', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/scenes/:id/decompose', async (req, res) => {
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
    const { layerCount = 4, imageSize, models } = req.body as {
      layerCount?: number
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

    let updated = saveSceneLayers(scene.id, result.layers)
    updated = updateScene(scene.id, { lastAudit: result.audit })
    logApiDone(
      'POST /api/scenes/:id/decompose',
      startedAt,
      `layers=${result.layers.length}, cost=$${result.estimatedCostUsd}`
    )
    res.json({
      scene: updated,
      layerCount: result.layers.length,
      audit: result.audit,
      estimatedCostUsd: result.estimatedCostUsd,
    })
  } catch (err) {
    const error = logApiError('POST /api/scenes/:id/decompose', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/scenes/:id/extract-prop', async (req, res) => {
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
    const { propName, propHint, imageSize } = req.body as {
      propName: string
      propHint?: string
      imageSize?: GeminiImageSize
    }
    if (!propName?.trim()) {
      res.status(400).json({ error: '请输入要从场景中提取的物件名称（例如：石碑拱门、发光古树）。' })
      return
    }
    const pack = scene.stylePackId ? loadStylePack(scene.stylePackId) : null
    const size = imageSize || getModelSettings().imageSize || '1K'
    const result = await extractSceneProp({
      masterSceneDataUrl: masterDataUrl,
      propName,
      propHint,
      stylePack: pack,
      imageSize: size,
    })
    const updated = saveSceneProp(scene.id, {
      name: propName.trim(),
      prompt: propHint?.trim() || propName.trim(),
      imageDataUrl: result.imageDataUrl,
    })
    logApiDone('POST /api/scenes/:id/extract-prop', startedAt, `prop=${propName}, cost=$${result.estimatedCostUsd}`)
    res.json({ scene: updated, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/scenes/:id/extract-prop', startedAt, err)
    res.status(500).json({ error })
  }
})

app.delete('/api/scenes/:id/props/:propId', (req, res) => {
  try {
    const updated = deleteSceneProp(req.params.id, req.params.propId)
    res.json({ scene: updated })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

// ============================================================================
// Phase 4: Prop & Icon Workshop API (`props/<id>/`)
// ============================================================================

app.get('/api/props', (req, res) => {
  const stylePackId = typeof req.query.stylePackId === 'string' ? req.query.stylePackId : undefined
  const category = typeof req.query.category === 'string' ? req.query.category : undefined
  let props = propStore.listProps()
  if (stylePackId) props = props.filter((p) => p.stylePackId === stylePackId)
  if (category) props = props.filter((p) => p.category === category)
  res.json({ props })
})

app.get('/api/props/:id', (req, res) => {
  const prop = propStore.loadProp(req.params.id)
  if (!prop) {
    res.status(404).json({ error: '道具/图标资产不存在' })
    return
  }
  res.json({ prop })
})

app.get('/api/props/:id/asset/{*assetPath}', (req, res) => {
  const rawParam = (req.params as Record<string, string | string[]>).assetPath
  const relPath = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam || '')
  const filePath = propStore.resolveAssetPath(req.params.id, relPath)
  if (!filePath) {
    res.status(404).json({ error: '道具资源文件不存在' })
    return
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  res.sendFile(filePath)
})

app.patch('/api/props/:id', (req, res) => {
  try {
    const patch = req.body as UpdatePropAssetPatch
    const prop = propStore.updateProp(req.params.id, patch)
    res.json({ prop })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/props/:id', (req, res) => {
  try {
    propStore.deleteProp(req.params.id)
    res.json({ ok: true })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/props/:id/variants/:variantId', (req, res) => {
  try {
    const prop = propStore.deleteVariant(req.params.id, req.params.variantId)
    res.json({ prop })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/props/generate', async (req, res) => {
  const startedAt = logApiStart('POST /api/props/generate', String(req.body?.category || 'inventory_icon'))
  try {
    const {
      name,
      category = 'inventory_icon',
      framing = 'full_bleed',
      rarityHint = 'rare',
      prompt,
      paletteNote,
      stylePackId,
      seriesRefPropId,
      seriesRefPartId,
      fallbackStyle,
      fallbackPerspective,
      imageSize,
    } = req.body as {
      name?: string
      category?: import('../shared/types.js').PropIconCategory
      framing?: import('../shared/types.js').SkillIconFraming
      rarityHint?: import('../shared/types.js').PropRarityTier
      prompt?: string
      paletteNote?: string
      stylePackId?: string | null
      seriesRefPropId?: string | null
      seriesRefPartId?: string | null
      fallbackStyle?: PixelArtStyle
      fallbackPerspective?: PerspectiveMode
      imageSize?: GeminiImageSize
    }
    if (!prompt?.trim()) {
      res.status(400).json({ error: '请输入道具或图标的外观描述。' })
      return
    }
    const pack = stylePackId ? loadStylePack(stylePackId) : null
    const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null

    let seriesRefDataUrl: string | null = null
    let seriesRefName: string | null = null
    if (seriesRefPropId) {
      const refProp = propStore.loadProp(seriesRefPropId)
      if (refProp) {
        seriesRefDataUrl = propStore.readBaseImageDataUrl(refProp.id)
        seriesRefName = refProp.name
      }
    } else if (seriesRefPartId) {
      const refPart = loadEquipmentPart(seriesRefPartId)
      if (refPart) {
        seriesRefDataUrl = readEquipmentPartDataUrl(refPart.id)
        seriesRefName = refPart.name
      }
    }

    const size = imageSize || getModelSettings().imageSize || '1K'
    const result = await generatePropIconAsset({
      category,
      framing,
      prompt: prompt.trim(),
      paletteNote,
      stylePack: pack,
      styleAnchorDataUrl: anchorUrl,
      seriesRefDataUrl,
      seriesRefName,
      fallbackStyle,
      fallbackPerspective,
      imageSize: size,
    })

    const saved = propStore.createProp({
      name: name?.trim() || prompt.trim().slice(0, 14),
      category,
      framing,
      rarityHint,
      prompt: prompt.trim(),
      paletteNote,
      stylePackId: pack ? pack.id : null,
      perspective: pack?.techSpecs.perspective || fallbackPerspective || 'topdown_34',
      isPixelStyle: pack ? pack.fusion.artRoute === 'pixel' : false,
      imageDataUrl: result.imageDataUrl,
    })

    logApiDone('POST /api/props/generate', startedAt, `id=${saved.id}, cost=$${result.estimatedCostUsd}`)
    res.json({ prop: saved, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/props/generate', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/props/:id/variant', async (req, res) => {
  const startedAt = logApiStart('POST /api/props/:id/variant', `id=${req.params.id}`)
  try {
    const existing = propStore.loadProp(req.params.id)
    if (!existing) {
      res.status(404).json({ error: '道具/图标资产不存在' })
      return
    }
    const baseDataUrl = propStore.readBaseImageDataUrl(existing.id)
    if (!baseDataUrl) {
      res.status(400).json({ error: '原始道具图片丢失，无法生成变体。' })
      return
    }
    const { label, variantPrompt, imageSize } = req.body as {
      label?: string
      variantPrompt?: string
      imageSize?: GeminiImageSize
    }
    if (!variantPrompt?.trim()) {
      res.status(400).json({ error: '请描述要切换的交互状态或高阶变体效果。' })
      return
    }
    const pack = existing.stylePackId ? loadStylePack(existing.stylePackId) : null
    const size = imageSize || getModelSettings().imageSize || '1K'
    const result = await generatePropStateVariant({
      baseImageDataUrl: baseDataUrl,
      category: existing.category,
      framing: existing.framing,
      variantPrompt: variantPrompt.trim(),
      stylePack: pack,
      imageSize: size,
    })
    const updated = propStore.addVariant(existing.id, {
      label: label?.trim() || '交互状态变体',
      prompt: variantPrompt.trim(),
      imageDataUrl: result.imageDataUrl,
    })
    logApiDone('POST /api/props/:id/variant', startedAt, `id=${existing.id}, cost=$${result.estimatedCostUsd}`)
    res.json({ prop: updated, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/props/:id/variant', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/props/:id/audit', async (req, res) => {
  const startedAt = logApiStart('POST /api/props/:id/audit', `id=${req.params.id}`)
  try {
    const existing = propStore.loadProp(req.params.id)
    if (!existing) {
      res.status(404).json({ error: '道具/图标资产不存在' })
      return
    }
    const baseDataUrl = propStore.readBaseImageDataUrl(existing.id)
    if (!baseDataUrl) {
      res.status(400).json({ error: '原始道具图片丢失，无法执行可读性体检。' })
      return
    }
    const { models } = (req.body || {}) as { models?: Partial<ModelSettings> }
    const pack = existing.stylePackId ? loadStylePack(existing.stylePackId) : null
    const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null
    const settings = { ...getModelSettings(), ...(models || {}) }
    const result = await auditPropIconReadability({
      imageDataUrl: baseDataUrl,
      category: existing.category,
      name: existing.name,
      stylePack: pack,
      styleAnchorDataUrl: anchorUrl,
      settings,
    })
    const updated = propStore.updateProp(existing.id, { lastAudit: result.audit })
    logApiDone('POST /api/props/:id/audit', startedAt, `score=${result.audit.smallSizeReadabilityScore}`)
    res.json({ prop: updated, audit: result.audit, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/props/:id/audit', startedAt, err)
    res.status(500).json({ error })
  }
})

// ============================================================================
// Phase 5: UI Workshop API (`ui_assets/<id>/`)
// ============================================================================

app.get('/api/ui-assets', (req, res) => {
  const stylePackId = typeof req.query.stylePackId === 'string' ? req.query.stylePackId : undefined
  const category = typeof req.query.category === 'string' ? req.query.category : undefined
  let assets = uiStore.listUiAssets()
  if (stylePackId) assets = assets.filter((a) => a.stylePackId === stylePackId)
  if (category) assets = assets.filter((a) => a.category === category)
  res.json({ assets })
})

app.get('/api/ui-assets/:id', (req, res) => {
  const asset = uiStore.loadUiAsset(req.params.id)
  if (!asset) {
    res.status(404).json({ error: 'UI 资产不存在' })
    return
  }
  res.json({ asset })
})

app.get('/api/ui-assets/:id/asset/{*assetPath}', (req, res) => {
  const rawParam = (req.params as Record<string, string | string[]>).assetPath
  const relPath = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam || '')
  const filePath = uiStore.resolveAssetPath(req.params.id, relPath)
  if (!filePath) {
    res.status(404).json({ error: 'UI 资源文件不存在' })
    return
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  res.sendFile(filePath)
})

app.patch('/api/ui-assets/:id', (req, res) => {
  try {
    const patch = req.body as UpdateUiAssetPatch
    const asset = uiStore.updateUiAsset(req.params.id, patch)
    res.json({ asset })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.delete('/api/ui-assets/:id', (req, res) => {
  try {
    uiStore.deleteUiAsset(req.params.id)
    res.json({ ok: true })
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
  }
})

app.post('/api/ui-assets/generate', async (req, res) => {
  const startedAt = logApiStart(
    'POST /api/ui-assets/generate',
    `${String(req.body?.category || 'panel')}/${String(req.body?.outputMode || 'png_rgba')}`
  )
  try {
    const {
      name,
      category = 'panel',
      outputMode = 'png_rgba',
      prompt,
      paletteNote,
      stylePackId,
      suiteRefAssetId,
      fallbackStyle,
      imageSize,
    } = req.body as {
      name?: string
      category?: import('../shared/types.js').UiAssetCategory
      outputMode?: import('../shared/types.js').UiOutputMode
      prompt?: string
      paletteNote?: string
      stylePackId?: string | null
      suiteRefAssetId?: string | null
      fallbackStyle?: PixelArtStyle
      imageSize?: GeminiImageSize
    }
    if (!prompt?.trim()) {
      res.status(400).json({ error: '请输入 UI 组件的外观与材质描述。' })
      return
    }
    const pack = stylePackId ? loadStylePack(stylePackId) : null
    const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null

    let suiteRefDataUrl: string | null = null
    let suiteRefName: string | null = null
    if (suiteRefAssetId) {
      const refAsset = uiStore.loadUiAsset(suiteRefAssetId)
      if (refAsset) {
        suiteRefDataUrl = uiStore.readBaseImageDataUrl(refAsset.id)
        suiteRefName = refAsset.name
      }
    }

    const size = imageSize || getModelSettings().imageSize || '1K'
    const result = await generateUiAsset({
      category,
      outputMode,
      prompt: prompt.trim(),
      paletteNote,
      stylePack: pack,
      styleAnchorDataUrl: anchorUrl,
      suiteRefDataUrl,
      suiteRefName,
      fallbackStyle,
      imageSize: size,
    })

    const saved = uiStore.createUiAsset({
      name: name?.trim() || prompt.trim().slice(0, 14),
      category,
      outputMode: result.outputMode,
      aspectRatio: result.aspectRatio,
      prompt: prompt.trim(),
      paletteNote,
      stylePackId: pack ? pack.id : null,
      isPixelStyle: pack ? pack.fusion.artRoute === 'pixel' : false,
      imageDataUrl: result.imageDataUrl,
      svgText: result.svgText,
      svgGroupCount: result.svgGroupCount,
    })

    logApiDone('POST /api/ui-assets/generate', startedAt, `id=${saved.id}, cost=$${result.estimatedCostUsd}`)
    res.json({ asset: saved, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/ui-assets/generate', startedAt, err)
    res.status(500).json({ error })
  }
})

app.post('/api/ui-assets/:id/audit', async (req, res) => {
  const startedAt = logApiStart('POST /api/ui-assets/:id/audit', `id=${req.params.id}`)
  try {
    const existing = uiStore.loadUiAsset(req.params.id)
    if (!existing) {
      res.status(404).json({ error: 'UI 资产不存在' })
      return
    }
    const baseDataUrl = uiStore.readBaseImageDataUrl(existing.id)
    if (!baseDataUrl) {
      res.status(400).json({ error: '原始 UI 图片丢失，无法执行体检。' })
      return
    }
    const { models } = (req.body || {}) as { models?: Partial<ModelSettings> }
    const pack = existing.stylePackId ? loadStylePack(existing.stylePackId) : null
    const anchorUrl = pack ? readStyleAnchorDataUrl(pack.id, 'neutral_char') : null
    const settings = { ...getModelSettings(), ...(models || {}) }
    const result = await auditUiAssetReadability({
      imageDataUrl: baseDataUrl,
      category: existing.category,
      name: existing.name,
      stylePack: pack,
      styleAnchorDataUrl: anchorUrl,
      settings,
    })
    const updated = uiStore.updateUiAsset(existing.id, { lastAudit: result.audit })
    logApiDone('POST /api/ui-assets/:id/audit', startedAt, `9slice=${result.audit.nineSliceReadinessScore}`)
    res.json({ asset: updated, audit: result.audit, estimatedCostUsd: result.estimatedCostUsd })
  } catch (err) {
    const error = logApiError('POST /api/ui-assets/:id/audit', startedAt, err)
    res.status(500).json({ error })
  }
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
