import express from 'express'
import cors from 'cors'
import path from 'node:path'
import fs from 'node:fs'
import {
  getApiKey,
  getKeySource,
  getMaskedApiKey,
  getModelSettings,
  saveApiKeyToLocalEnv,
  updateModelSettings,
} from './config.js'
import { formatGeminiError, testGeminiConnection } from './services/geminiClient.js'
import { buildCharacterBible, evaluateSpriteSheetQA } from './services/characterDirector.js'
import {
  editMasterConcept,
  generateMasterConcept,
  generateSingleDirectionAnchor,
  generateTurnaroundSheet,
  generateWalkBatch,
  generateWalkStrip,
} from './services/spriteGenerator.js'
import { generateOmniWalkLoopVideo } from './services/videoGenerator.js'
import { listAvailableMotionTemplates } from './services/motionTemplates.js'
import {
  deleteCustomMotion,
  getMotionBinary,
  listMotionLibrary,
  registerCustomMotion,
} from './services/motionLibrary.js'
import { deleteProject, listProjects, loadProject, saveProject } from './storage/projectStore.js'
import type {
  ActionType,
  CharacterBible,
  CharacterConfig,
  ChromaKeyColor,
  Direction8,
  ModelSettings,
  MotionLoopMode,
  StudioStatusResponse,
} from '../shared/types.js'

const app = express()
const PORT = Number(process.env.PORT || 3001)

app.use(cors())
app.use(express.json({ limit: '80mb' }))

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
  }
  res.json(payload)
})

app.post('/api/settings', (req, res) => {
  try {
    const { apiKey, models } = req.body as {
      apiKey?: string
      models?: Partial<ModelSettings>
    }
    if (typeof apiKey === 'string') {
      saveApiKeyToLocalEnv(apiKey)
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
    }
    res.json(payload)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

app.post('/api/test-connection', async (req, res) => {
  try {
    const { apiKey } = req.body as { apiKey?: string }
    const keyToTest = typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : getApiKey()
    const settings = getModelSettings()
    const result = await testGeminiConnection(keyToTest, settings.textModel)
    res.json(result)
  } catch (err) {
    res.status(400).json({ ok: false, error: formatGeminiError(err) })
  }
})

app.post('/api/generate/master', async (req, res) => {
  try {
    const { config, existingBible, models } = req.body as {
      config: CharacterConfig
      existingBible?: CharacterBible | null
      models?: Partial<ModelSettings>
    }
    if (!config?.prompt?.trim()) {
      res.status(400).json({ error: '请输入角色描述提示词。' })
      return
    }
    const settings = { ...getModelSettings(), ...(models || {}) }
    const bible = existingBible || (await buildCharacterBible(config, settings))
    const master = await generateMasterConcept(config, bible, settings)
    res.json(master)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

app.post('/api/generate/edit-master', async (req, res) => {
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
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

app.post('/api/generate/turnaround', async (req, res) => {
  try {
    const { masterDataUrl, config, bible, chromaHex, models } = req.body as {
      masterDataUrl: string
      config: CharacterConfig
      bible: CharacterBible
      chromaHex: ChromaKeyColor
      models?: Partial<ModelSettings>
    }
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
    })
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

app.post('/api/generate/direction-anchor', async (req, res) => {
  try {
    const { masterDataUrl, direction, config, bible, chromaHex, models } = req.body as {
      masterDataUrl: string
      direction: Direction8
      config: CharacterConfig
      bible: CharacterBible
      chromaHex: ChromaKeyColor
      models?: Partial<ModelSettings>
    }
    const settings = { ...getModelSettings(), ...(models || {}) }
    const result = await generateSingleDirectionAnchor({
      masterDataUrl,
      direction,
      config,
      bible,
      chromaHex,
      settings,
    })
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

app.get('/api/motion-templates', (_req, res) => {
  res.json({ templates: listAvailableMotionTemplates() })
})

// Unified CC0 + User-Uploaded 3D Skeletal Motion Library API
app.get('/api/motions', (_req, res) => {
  res.json({ motions: listMotionLibrary() })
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
  try {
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
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

app.post('/api/generate/walk-batch', async (req, res) => {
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
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

app.post('/api/generate/qa', async (req, res) => {
  try {
    const { sheetDataUrl, bible, models } = req.body as {
      sheetDataUrl: string
      bible: CharacterBible
      models?: Partial<ModelSettings>
    }
    const settings = { ...getModelSettings(), ...(models || {}) }
    const report = await evaluateSpriteSheetQA(sheetDataUrl, bible, settings)
    res.json(report)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

app.post('/api/generate/omni-video', async (req, res) => {
  try {
    const {
      anchorDataUrl,
      direction,
      actionPrompt,
      bible,
      chromaHex,
      durationSec,
      resolution,
      models,
    } = req.body as {
      anchorDataUrl: string
      direction: Direction8
      actionPrompt: string
      bible: CharacterBible
      chromaHex: ChromaKeyColor
      durationSec: number
      resolution: '360p' | '720p' | '1080p'
      models?: Partial<ModelSettings>
    }
    const settings = { ...getModelSettings(), ...(models || {}) }
    const result = await generateOmniWalkLoopVideo({
      anchorDataUrl,
      direction,
      actionPrompt,
      bible,
      chromaHex,
      durationSec: durationSec || 3,
      resolution: resolution || '360p',
      settings,
    })
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) })
  }
})

// Local project persistence
app.get('/api/projects', (_req, res) => {
  res.json({ projects: listProjects() })
})

app.post('/api/projects/:id', (req, res) => {
  try {
    const summary = saveProject(req.params.id, req.body as Record<string, unknown>)
    res.json(summary)
  } catch (err) {
    res.status(500).json({ error: String(err) })
  }
})

app.get('/api/projects/:id', (req, res) => {
  const data = loadProject(req.params.id)
  if (!data) {
    res.status(404).json({ error: '项目不存在' })
    return
  }
  res.json(data)
})

app.delete('/api/projects/:id', (req, res) => {
  const ok = deleteProject(req.params.id)
  res.json({ ok })
})

// Production static fallback if dist/ exists
const DIST_DIR = path.join(process.cwd(), 'dist')
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR))
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'))
  })
}

app.listen(PORT, () => {
  console.log(`[PixelForge API] Listening on http://localhost:${PORT}`)
  console.log(
    `[PixelForge API] Gemini Key: ${getApiKey() ? `${getMaskedApiKey()} (${getKeySource()})` : 'Not configured (Demo Mode ready)'}`
  )
})
