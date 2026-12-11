import fs from 'node:fs'
import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  composeModularCharacter,
  extractEquipmentPartFromImage,
  generateBaseBody,
  generateEquipmentPart,
} from '../services/modularDirector.js'
import type {
  UpdateBaseBodyPatch,
  UpdateEquipmentPartPatch,
  UpdateModularCompositePatch,
} from '../storage/modularStore.js'
import {
  stylePackToLegacyCharacterStyle,
  type CharacterScaleClass,
  type GeminiImageSize,
  type ModelSettings,
  type ModularBodyType,
  type ModularComposeMode,
  type ModularPartSlot,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart, requireGameContext } from './routeUtils.js'
import {
  assertLegacyJobNotAborted,
  resolveLegacyGameScope,
  withLegacyJob,
} from '../jobs/legacyJobAdapter.js'

export function createModularRouter(): Router {
  const router = Router()

  router.get('/api/modular/bodies', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    res.json({ bodies: ctx.stores.modular.listBaseBodies() })
  })

  router.post(
    '/api/modular/bodies/generate',
    withLegacyJob(
      {
        kind: 'legacy.modular.body',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `生成标准体模：${String(req.body?.name || req.body?.bodyType || '体模').slice(0, 24)}`,
        target: { workshop: 'modular' },
        summarizeInput: (req) => ({ bodyType: req.body?.bodyType, imageSize: req.body?.imageSize }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart('POST /api/modular/bodies/generate', ctx.game.id)
        try {
          const {
            name,
            bodyType = 'female_standard',
            scaleClass,
            heightScale,
            prompt = '',
            skinTone,
            hairStyle,
            imageSize,
          } = req.body as {
            name?: string
            bodyType?: ModularBodyType
            scaleClass?: CharacterScaleClass
            heightScale?: number
            prompt?: string
            skinTone?: string
            hairStyle?: string
            imageSize?: GeminiImageSize
          }
          const size = imageSize || getModelSettings().imageSize || '1K'
          const result = await generateBaseBody({
            bodyType,
            prompt,
            skinTone,
            hairStyle,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
            fallbackPerspective: ctx.stylePack.techSpecs.perspective,
            imageSize: size,
          })
          assertLegacyJobNotAborted()
          const saved = ctx.stores.modular.saveBaseBody(
            {
              name: name?.trim() || `${ctx.stylePack.name} · ${bodyType}`,
              stylePackId: ctx.stylePack.id,
              bodyType,
              scaleClass,
              heightScale,
              prompt,
              skinTone,
              hairStyle,
              sourceSummary: `按风格「${ctx.stylePack.name}」生成标准体模`,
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
      }
    )
  )

  router.post('/api/modular/bodies/from-style-anchor', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const { name, bodyType = 'male_standard' } = req.body as {
        name?: string
        bodyType?: ModularBodyType
      }
      const anchorUrl = ctx.styleContext.anchorDataUrl
      if (!anchorUrl) {
        res
          .status(400)
          .json({ error: '当前项目风格尚未生成「中立标杆角色」，请先在风格实验室第 2 步生成试样。' })
        return
      }
      const saved = ctx.stores.modular.saveBaseBody(
        {
          name: name?.trim() || `${ctx.stylePack.name} · 中立标杆素体`,
          stylePackId: ctx.stylePack.id,
          bodyType,
          prompt: ctx.stylePack.benchmarks.neutral_char?.prompt || 'Neutral standard base body',
          sourceSummary: `直接复用风格「${ctx.stylePack.name}」中立标杆角色（$0）`,
        },
        anchorUrl
      )
      res.json({ body: saved, estimatedCostUsd: 0 })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.patch('/api/modular/bodies/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const { stylePackId: _locked, ...safePatch } = (req.body || {}) as UpdateBaseBodyPatch
      const body = ctx.stores.modular.updateBaseBody(req.params.id, safePatch)
      res.json({ body })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/modular/bodies/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const ok = ctx.stores.modular.deleteBaseBody(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '体模不存在' })
      return
    }
    res.json({ ok: true })
  })

  router.get('/api/modular/parts', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const slot =
      typeof req.query.slot === 'string' && req.query.slot.trim()
        ? (req.query.slot.trim() as ModularPartSlot)
        : undefined
    res.json({ parts: ctx.stores.modular.listEquipmentParts({ slot }) })
  })

  router.post(
    '/api/modular/parts/generate',
    withLegacyJob(
      {
        kind: 'legacy.modular.part',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `生成装备散件：${String(req.body?.name || req.body?.slot || '装备').slice(0, 24)}`,
        target: { workshop: 'modular' },
        summarizeInput: (req) => ({ slot: req.body?.slot, imageSize: req.body?.imageSize }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart('POST /api/modular/parts/generate', ctx.game.id)
        try {
          const {
            name,
            slot = 'outfit',
            prompt,
            paletteNote,
            imageSize,
          } = req.body as {
            name?: string
            slot?: ModularPartSlot
            prompt: string
            paletteNote?: string
            imageSize?: GeminiImageSize
          }
          if (!prompt?.trim()) {
            res.status(400).json({ error: '请输入装备或服饰的外观描述。' })
            return
          }
          const size = imageSize || getModelSettings().imageSize || '1K'
          const result = await generateEquipmentPart({
            slot,
            prompt,
            paletteNote,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
            fallbackPerspective: ctx.stylePack.techSpecs.perspective,
            imageSize: size,
          })
          assertLegacyJobNotAborted()
          const saved = ctx.stores.modular.saveEquipmentPart(
            {
              name: name?.trim() || prompt.trim().slice(0, 18),
              slot,
              stylePackId: ctx.stylePack.id,
              prompt: prompt.trim(),
              paletteNote,
              sourceSummary: `按风格「${ctx.stylePack.name}」原创生成`,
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
      }
    )
  )

  router.post(
    '/api/modular/parts/extract',
    withLegacyJob(
      {
        kind: 'legacy.modular.extractPart',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `提取装备散件：${String(req.body?.name || req.body?.slot || '拆件').slice(0, 24)}`,
        target: { workshop: 'modular' },
        summarizeInput: (req) => ({ slot: req.body?.slot, projectId: req.body?.projectId }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart('POST /api/modular/parts/extract', ctx.game.id)
        try {
          const {
            name,
            slot = 'weapon_main',
            projectId,
            sourceImageDataUrl,
            extraHint,
            imageSize,
          } = req.body as {
            name?: string
            slot?: ModularPartSlot
            projectId?: string
            sourceImageDataUrl?: string
            extraHint?: string
            imageSize?: GeminiImageSize
          }
          let srcUrl = sourceImageDataUrl || ''
          let srcLabel = '上传参考图'
          if (!srcUrl && projectId) {
            const masterFile = ctx.stores.characters.resolveProjectAssetFile(projectId, 'master.png')
            if (masterFile && fs.existsSync(masterFile.absPath)) {
              const buf = fs.readFileSync(masterFile.absPath)
              srcUrl = `data:image/png;base64,${buf.toString('base64')}`
              const proj = ctx.stores.characters.loadProject(projectId)
              srcLabel = proj?.name ? `角色「${proj.name}」` : `角色 ${projectId}`
            }
          }
          if (!srcUrl) {
            res.status(400).json({ error: '请先选择已有角色或上传一张包含装备的角色图。' })
            return
          }
          const size = imageSize || getModelSettings().imageSize || '1K'
          const result = await extractEquipmentPartFromImage({
            sourceImageDataUrl: srcUrl,
            slot,
            extraHint,
            stylePack: ctx.stylePack,
            imageSize: size,
          })
          assertLegacyJobNotAborted()
          const saved = ctx.stores.modular.saveEquipmentPart(
            {
              name: name?.trim() || `${srcLabel}拆解件`,
              slot,
              stylePackId: ctx.stylePack.id,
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
      }
    )
  )

  router.patch('/api/modular/parts/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const { stylePackId: _locked, ...safePatch } = (req.body || {}) as UpdateEquipmentPartPatch
      const part = ctx.stores.modular.updateEquipmentPart(req.params.id, safePatch)
      res.json({ part })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/modular/parts/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const ok = ctx.stores.modular.deleteEquipmentPart(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '装备部件不存在' })
      return
    }
    res.json({ ok: true })
  })

  router.get('/api/modular/composites', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    res.json({ composites: ctx.stores.modular.listComposites() })
  })

  router.patch('/api/modular/composites/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const { stylePackId: _locked, ...safePatch } = (req.body || {}) as UpdateModularCompositePatch
      const composite = ctx.stores.modular.updateComposite(req.params.id, safePatch)
      res.json({ composite })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/modular/composites/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const ok = ctx.stores.modular.deleteComposite(req.params.id)
    if (!ok) {
      res.status(404).json({ error: '融合定妆记录不存在' })
      return
    }
    res.json({ ok: true })
  })

  router.get('/api/modular/asset/:kind/:id/{*relPath}', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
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
    const filePath = ctx.stores.modular.resolveModularAssetPath(kind, req.params.id, relPath)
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

  router.post(
    '/api/modular/compose',
    withLegacyJob(
      {
        kind: 'legacy.modular.compose',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `融合穿戴定妆（${String(req.body?.mode || 'full_dress')}）`,
        target: { workshop: 'modular' },
        summarizeInput: (req) => ({ mode: req.body?.mode, baseBodyId: req.body?.baseBodyId }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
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
          models?: Partial<ModelSettings>
        }
        const startedAt = logApiStart(
          'POST /api/modular/compose',
          `${ctx.game.id}, mode=${mode}, body=${baseBodyId}, slots=${Object.keys(equippedPartIds || {}).join('/')}`
        )
        try {
          const body = baseBodyId ? ctx.stores.modular.loadBaseBody(baseBodyId) : null
          const bodyDataUrl = body ? ctx.stores.modular.readBaseBodyDataUrl(body.id) : null
          if (!body || !bodyDataUrl) {
            res.status(404).json({ error: '选中的标准体模不存在或图片缺失。' })
            return
          }

          const loadedParts: Array<{
            part: NonNullable<ReturnType<typeof ctx.stores.modular.loadEquipmentPart>>
            dataUrl: string
          }> = []
          for (const partId of Object.values(equippedPartIds || {})) {
            if (!partId) continue
            const part = ctx.stores.modular.loadEquipmentPart(partId)
            const dataUrl = part ? ctx.stores.modular.readEquipmentPartDataUrl(part.id) : null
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
            const masterFile = ctx.stores.characters.resolveProjectAssetFile(
              currentProjectId,
              'master.png'
            )
            if (masterFile && fs.existsSync(masterFile.absPath)) {
              resolvedCurrentMaster = `data:image/png;base64,${fs.readFileSync(masterFile.absPath).toString('base64')}`
            }
          }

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
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
            fallbackPerspective: ctx.stylePack.techSpecs.perspective,
            settings,
          })

          assertLegacyJobNotAborted()

          const partLabel = loadedParts
            .map((p) => p.part.name)
            .slice(0, 2)
            .join('+')
          const compositeName =
            result.bible?.name?.trim() || `${body.name} · ${partLabel || '融合定妆'}`
          const savedComposite = ctx.stores.modular.saveComposite(
            {
              name: compositeName,
              mode,
              stylePackId: ctx.stylePack.id,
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
      }
    )
  )

  return router
}
