import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  auditPropIconReadability,
  generatePropIconAsset,
  generatePropStateVariant,
} from '../services/propDirector.js'
import type { UpdatePropAssetPatch } from '../storage/propStore.js'
import {
  stylePackToLegacyCharacterStyle,
  type GeminiImageSize,
  type ModelSettings,
  type PropIconCategory,
  type PropRarityTier,
  type SkillIconFraming,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart, requireGameContext } from './routeUtils.js'
import {
  assertLegacyJobNotAborted,
  resolveLegacyGameScope,
  withLegacyJob,
} from '../jobs/legacyJobAdapter.js'

export function createPropRouter(): Router {
  const router = Router()

  router.get('/api/props', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const category = typeof req.query.category === 'string' ? req.query.category : undefined
    let props = ctx.stores.props.listProps()
    if (category) props = props.filter((p) => p.category === category)
    res.json({ props })
  })

  router.get('/api/props/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const prop = ctx.stores.props.loadProp(req.params.id)
    if (!prop) {
      res.status(404).json({ error: '道具/图标资产不存在' })
      return
    }
    res.json({ prop })
  })

  router.get('/api/props/:id/asset/{*assetPath}', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const rawParam = (req.params as Record<string, string | string[]>).assetPath
    const relPath = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam || '')
    const filePath = ctx.stores.props.resolveAssetPath(req.params.id, relPath)
    if (!filePath) {
      res.status(404).json({ error: '道具资源文件不存在' })
      return
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.sendFile(filePath)
  })

  router.patch('/api/props/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const { stylePackId: _locked, ...safePatch } = (req.body || {}) as UpdatePropAssetPatch
      const prop = ctx.stores.props.updateProp(req.params.id, safePatch)
      res.json({ prop })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/props/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      ctx.stores.props.deleteProp(req.params.id)
      res.json({ ok: true })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/props/:id/variants/:variantId', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const prop = ctx.stores.props.deleteVariant(req.params.id, req.params.variantId)
      res.json({ prop })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post(
    '/api/props/generate',
    withLegacyJob(
      {
        kind: 'legacy.prop.generate',
        resolveScope: resolveLegacyGameScope,
        title: (req) => {
          const raw = String(req.body?.name || req.body?.prompt || '新道具').trim()
          return `生成道具：${raw.slice(0, 24)}`
        },
        target: { workshop: 'prop' },
        summarizeInput: (req) => ({
          name: req.body?.name,
          category: req.body?.category ?? 'inventory_icon',
          imageSize: req.body?.imageSize,
        }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/props/generate',
          `${ctx.game.id}/${String(req.body?.category || 'inventory_icon')}`
        )
        try {
          const {
            name,
            category = 'inventory_icon',
            framing = 'full_bleed',
            rarityHint = 'rare',
            worldHeightRatio,
            frameCount,
            prompt,
            paletteNote,
            seriesRefPropId,
            seriesRefPartId,
            imageSize,
          } = req.body as {
            name?: string
            category?: PropIconCategory
            framing?: SkillIconFraming
            rarityHint?: PropRarityTier
            worldHeightRatio?: number
            frameCount?: number
            prompt?: string
            paletteNote?: string
            seriesRefPropId?: string | null
            seriesRefPartId?: string | null
            imageSize?: GeminiImageSize
          }
          if (!prompt?.trim()) {
            res.status(400).json({ error: '请输入道具或图标的外观描述。' })
            return
          }

          let seriesRefDataUrl: string | null = null
          let seriesRefName: string | null = null
          if (seriesRefPropId) {
            const refProp = ctx.stores.props.loadProp(seriesRefPropId)
            if (refProp) {
              seriesRefDataUrl = ctx.stores.props.readBaseImageDataUrl(refProp.id)
              seriesRefName = refProp.name
            }
          } else if (seriesRefPartId) {
            const refPart = ctx.stores.modular.loadEquipmentPart(seriesRefPartId)
            if (refPart) {
              seriesRefDataUrl = ctx.stores.modular.readEquipmentPartDataUrl(refPart.id)
              seriesRefName = refPart.name
            }
          }

          const size =
            imageSize || (category === 'vfx_sheet' ? '2K' : getModelSettings().imageSize || '1K')
          const result = await generatePropIconAsset({
            category,
            framing,
            worldHeightRatio,
            frameCount,
            prompt: prompt.trim(),
            paletteNote,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            seriesRefDataUrl,
            seriesRefName,
            fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
            fallbackPerspective: ctx.stylePack.techSpecs.perspective,
            imageSize: size,
          })

          assertLegacyJobNotAborted()

          const saved = ctx.stores.props.createProp({
            name: name?.trim() || prompt.trim().slice(0, 14),
            category,
            framing,
            rarityHint,
            worldHeightRatio,
            sheetCols: result.sheetCols,
            sheetRows: result.sheetRows,
            frameCount: result.frameCount,
            fps: category === 'vfx_sheet' ? 10 : undefined,
            prompt: prompt.trim(),
            paletteNote,
            stylePackId: ctx.stylePack.id,
            perspective: ctx.stylePack.techSpecs.perspective,
            isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
            imageDataUrl: result.imageDataUrl,
          })

          logApiDone(
            'POST /api/props/generate',
            startedAt,
            `id=${saved.id}, cost=$${result.estimatedCostUsd}`
          )
          res.json({ prop: saved, estimatedCostUsd: result.estimatedCostUsd })
        } catch (err) {
          const error = logApiError('POST /api/props/generate', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/props/:id/variant',
    withLegacyJob(
      {
        kind: 'legacy.prop.variant',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `生成道具变体：${String(req.body?.label || req.params.id).slice(0, 24)}`,
        target: (req) => ({ workshop: 'prop', assetId: String(req.params.id) }),
        summarizeInput: (req) => ({ propId: req.params.id, label: req.body?.label }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart('POST /api/props/:id/variant', `${ctx.game.id}/${req.params.id}`)
        try {
          const existing = ctx.stores.props.loadProp(req.params.id)
          if (!existing) {
            res.status(404).json({ error: '道具/图标资产不存在' })
            return
          }
          const baseDataUrl = ctx.stores.props.readBaseImageDataUrl(existing.id)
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
          const size = imageSize || getModelSettings().imageSize || '1K'
          const result = await generatePropStateVariant({
            baseImageDataUrl: baseDataUrl,
            category: existing.category,
            framing: existing.framing,
            variantPrompt: variantPrompt.trim(),
            stylePack: ctx.stylePack,
            imageSize: size,
          })
          assertLegacyJobNotAborted()
          const updated = ctx.stores.props.addVariant(existing.id, {
            label: label?.trim() || '交互状态变体',
            prompt: variantPrompt.trim(),
            imageDataUrl: result.imageDataUrl,
          })
          logApiDone(
            'POST /api/props/:id/variant',
            startedAt,
            `id=${existing.id}, cost=$${result.estimatedCostUsd}`
          )
          res.json({ prop: updated, estimatedCostUsd: result.estimatedCostUsd })
        } catch (err) {
          const error = logApiError('POST /api/props/:id/variant', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/props/:id/audit',
    withLegacyJob(
      {
        kind: 'legacy.prop.audit',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `道具可读性体检：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'prop', assetId: String(req.params.id) }),
        summarizeInput: (req) => ({ propId: req.params.id }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart('POST /api/props/:id/audit', `${ctx.game.id}/${req.params.id}`)
        try {
          const existing = ctx.stores.props.loadProp(req.params.id)
          if (!existing) {
            res.status(404).json({ error: '道具/图标资产不存在' })
            return
          }
          const baseDataUrl = ctx.stores.props.readBaseImageDataUrl(existing.id)
          if (!baseDataUrl) {
            res.status(400).json({ error: '原始道具图片丢失，无法执行可读性体检。' })
            return
          }
          const { models } = (req.body || {}) as { models?: Partial<ModelSettings> }
          const settings = { ...getModelSettings(), ...(models || {}) }
          const result = await auditPropIconReadability({
            imageDataUrl: baseDataUrl,
            category: existing.category,
            name: existing.name,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            settings,
          })
          assertLegacyJobNotAborted()
          const updated = ctx.stores.props.updateProp(existing.id, { lastAudit: result.audit })
          logApiDone(
            'POST /api/props/:id/audit',
            startedAt,
            `score=${result.audit.smallSizeReadabilityScore}`
          )
          res.json({ prop: updated, audit: result.audit, estimatedCostUsd: result.estimatedCostUsd })
        } catch (err) {
          const error = logApiError('POST /api/props/:id/audit', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  return router
}
