import fs from 'node:fs'
import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  composeModularCharacter,
  extractEquipmentPartFromImage,
  generateBaseBody,
  generateEquipmentPart,
} from '../services/modularDirector.js'
import {
  deleteBaseBody,
  deleteComposite,
  deleteEquipmentPart,
  listBaseBodies,
  listComposites,
  listEquipmentParts,
  loadBaseBody,
  loadEquipmentPart,
  readBaseBodyDataUrl,
  readEquipmentPartDataUrl,
  resolveModularAssetPath,
  saveBaseBody,
  saveComposite,
  saveEquipmentPart,
  updateBaseBody,
  updateComposite,
  updateEquipmentPart,
  type UpdateBaseBodyPatch,
  type UpdateEquipmentPartPatch,
  type UpdateModularCompositePatch,
} from '../storage/modularStore.js'
import { loadProject, resolveProjectAssetFile } from '../storage/projectStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'
import type {
  CharacterScaleClass,
  GeminiImageSize,
  ModelSettings,
  ModularBodyType,
  ModularComposeMode,
  ModularPartSlot,
  PerspectiveMode,
  PixelArtStyle,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart } from './routeUtils.js'

export function createModularRouter(): Router {
  const router = Router()

  router.get('/api/modular/bodies', (req, res) => {
    const stylePackId =
      typeof req.query.stylePackId === 'string' && req.query.stylePackId.trim()
        ? req.query.stylePackId.trim()
        : undefined
    res.json({ bodies: listBaseBodies(stylePackId) })
  })

  router.post('/api/modular/bodies/generate', async (req, res) => {
    const startedAt = logApiStart('POST /api/modular/bodies/generate')
    try {
      const {
        name,
        bodyType = 'female_standard',
        scaleClass,
        heightScale,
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
        scaleClass?: CharacterScaleClass
        heightScale?: number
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
          scaleClass,
          heightScale,
          prompt,
          skinTone,
          hairStyle,
          sourceSummary: pack ? `按风格包「${pack.name}」生成标准体模` : '自由画风生成标准体模',
        },
        result.imageDataUrl
      )
      logApiDone(
        'POST /api/modular/bodies/generate',
        startedAt,
        `id=${saved.id}, cost=$${result.estimatedCostUsd}`
      )
      res.json({ body: saved, estimatedCostUsd: result.estimatedCostUsd })
    } catch (err) {
      const error = logApiError('POST /api/modular/bodies/generate', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/modular/bodies/from-style-anchor', (req, res) => {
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
        res
          .status(400)
          .json({ error: '该风格包尚未生成「中立标杆角色」，请先在风格实验室第 2 步生成试样。' })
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

  router.patch('/api/modular/bodies/:id', (req, res) => {
    try {
      const body = updateBaseBody(req.params.id, req.body as UpdateBaseBodyPatch)
      res.json({ body })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/modular/bodies/:id', (req, res) => {
    const ok = deleteBaseBody(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '体模不存在' })
      return
    }
    res.json({ ok: true })
  })

  router.get('/api/modular/parts', (req, res) => {
    const stylePackId =
      typeof req.query.stylePackId === 'string' && req.query.stylePackId.trim()
        ? req.query.stylePackId.trim()
        : undefined
    const slot =
      typeof req.query.slot === 'string' && req.query.slot.trim()
        ? (req.query.slot.trim() as ModularPartSlot)
        : undefined
    res.json({ parts: listEquipmentParts({ stylePackId, slot }) })
  })

  router.post('/api/modular/parts/generate', async (req, res) => {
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
      logApiDone(
        'POST /api/modular/parts/generate',
        startedAt,
        `id=${saved.id}, slot=${saved.slot}, cost=$${result.estimatedCostUsd}`
      )
      res.json({ part: saved, estimatedCostUsd: result.estimatedCostUsd })
    } catch (err) {
      const error = logApiError('POST /api/modular/parts/generate', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/modular/parts/extract', async (req, res) => {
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
      logApiDone(
        'POST /api/modular/parts/extract',
        startedAt,
        `id=${saved.id}, slot=${saved.slot}, cost=$${result.estimatedCostUsd}`
      )
      res.json({ part: saved, estimatedCostUsd: result.estimatedCostUsd })
    } catch (err) {
      const error = logApiError('POST /api/modular/parts/extract', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.patch('/api/modular/parts/:id', (req, res) => {
    try {
      const part = updateEquipmentPart(req.params.id, req.body as UpdateEquipmentPartPatch)
      res.json({ part })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/modular/parts/:id', (req, res) => {
    const ok = deleteEquipmentPart(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '装备部件不存在' })
      return
    }
    res.json({ ok: true })
  })

  router.get('/api/modular/composites', (req, res) => {
    const stylePackId =
      typeof req.query.stylePackId === 'string' && req.query.stylePackId.trim()
        ? req.query.stylePackId.trim()
        : undefined
    res.json({ composites: listComposites(stylePackId) })
  })

  router.patch('/api/modular/composites/:id', (req, res) => {
    try {
      const composite = updateComposite(req.params.id, req.body as UpdateModularCompositePatch)
      res.json({ composite })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/modular/composites/:id', (req, res) => {
    const ok = deleteComposite(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '融合定妆记录不存在' })
      return
    }
    res.json({ ok: true })
  })

  router.get('/api/modular/asset/:kind/:id/{*relPath}', (req, res) => {
    const kind =
      req.params.kind === 'bodies'
        ? 'bodies'
        : req.params.kind === 'parts'
          ? 'parts'
          : req.params.kind === 'composites'
            ? 'composites'
            : null
    if (!kind) {
      res.status(400).json({ error: '非法资产类型' })
      return
    }
    const rawRel = (req.params as Record<string, string | string[]>).relPath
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

  router.post('/api/modular/compose', async (req, res) => {
    const {
      mode = 'full_dress',
      baseBodyId,
      equippedPartIds = {},
      currentMasterDataUrl,
      currentProjectId,
      swapSlot,
      maskDataUrl,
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
      maskDataUrl?: string | null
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

      const loadedParts: Array<{
        part: NonNullable<ReturnType<typeof loadEquipmentPart>>
        dataUrl: string
      }> = []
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
        maskDataUrl,
        faceHairNote,
        dressingNote,
        stylePack: pack,
        styleAnchorDataUrl: anchorUrl,
        fallbackStyle,
        fallbackPerspective,
        settings,
      })

      // Auto-persist every paid fusion immediately to `modular/composites/<id>/` so switching tabs or reloading NEVER loses work
      const partLabel = loadedParts
        .map((p) => p.part.name)
        .slice(0, 2)
        .join('+')
      const compositeName =
        result.bible?.name?.trim() || `${body.name} · ${partLabel || '融合定妆'}`
      const savedComposite = saveComposite(
        {
          name: compositeName,
          mode,
          stylePackId: pack?.id ?? body.stylePackId ?? null,
          interactionId: result.interactionId,
          bible: result.bible,
          chromaHex: result.chromaHex,
          recipe: result.recipe,
          audit: result.audit,
          linkedProjectId: currentProjectId || null,
        },
        result.imageDataUrl
      )

      logApiDone(
        'POST /api/modular/compose',
        startedAt,
        `id=${savedComposite.id}, parts=${loadedParts.length}, audit=${result.audit ? `${result.audit.fusionNaturalnessScore}/100` : 'skip'}, cost=$${result.estimatedCostUsd}`
      )
      res.json({ ...result, composite: savedComposite })
    } catch (err) {
      const error = logApiError('POST /api/modular/compose', startedAt, err)
      res.status(500).json({ error })
    }
  })

  return router
}
