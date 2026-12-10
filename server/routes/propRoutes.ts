import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  auditPropIconReadability,
  generatePropIconAsset,
  generatePropStateVariant,
} from '../services/propDirector.js'
import { loadEquipmentPart, readEquipmentPartDataUrl } from '../storage/modularStore.js'
import { propStore, type UpdatePropAssetPatch } from '../storage/propStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'
import type {
  GeminiImageSize,
  ModelSettings,
  PerspectiveMode,
  PixelArtStyle,
  PropIconCategory,
  PropRarityTier,
  SkillIconFraming,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart } from './routeUtils.js'

export function createPropRouter(): Router {
  const router = Router()

  router.get('/api/props', (req, res) => {
    const stylePackId =
      typeof req.query.stylePackId === 'string' ? req.query.stylePackId : undefined
    const category = typeof req.query.category === 'string' ? req.query.category : undefined
    let props = propStore.listProps()
    if (stylePackId) props = props.filter((p) => p.stylePackId === stylePackId)
    if (category) props = props.filter((p) => p.category === category)
    res.json({ props })
  })

  router.get('/api/props/:id', (req, res) => {
    const prop = propStore.loadProp(req.params.id)
    if (!prop) {
      res.status(404).json({ error: '道具/图标资产不存在' })
      return
    }
    res.json({ prop })
  })

  router.get('/api/props/:id/asset/{*assetPath}', (req, res) => {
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

  router.patch('/api/props/:id', (req, res) => {
    try {
      const patch = req.body as UpdatePropAssetPatch
      const prop = propStore.updateProp(req.params.id, patch)
      res.json({ prop })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/props/:id', (req, res) => {
    try {
      propStore.deleteProp(req.params.id)
      res.json({ ok: true })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/props/:id/variants/:variantId', (req, res) => {
    try {
      const prop = propStore.deleteVariant(req.params.id, req.params.variantId)
      res.json({ prop })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/props/generate', async (req, res) => {
    const startedAt = logApiStart(
      'POST /api/props/generate',
      String(req.body?.category || 'inventory_icon')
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
        stylePackId,
        seriesRefPropId,
        seriesRefPartId,
        fallbackStyle,
        fallbackPerspective,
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

      const size =
        imageSize || (category === 'vfx_sheet' ? '2K' : getModelSettings().imageSize || '1K')
      const result = await generatePropIconAsset({
        category,
        framing,
        worldHeightRatio,
        frameCount,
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
        worldHeightRatio,
        sheetCols: result.sheetCols,
        sheetRows: result.sheetRows,
        frameCount: result.frameCount,
        fps: category === 'vfx_sheet' ? 10 : undefined,
        prompt: prompt.trim(),
        paletteNote,
        stylePackId: pack ? pack.id : null,
        perspective: pack?.techSpecs.perspective || fallbackPerspective || 'topdown_34',
        isPixelStyle: pack ? pack.fusion.artRoute === 'pixel' : false,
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
  })

  router.post('/api/props/:id/variant', async (req, res) => {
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
  })

  router.post('/api/props/:id/audit', async (req, res) => {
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
  })

  return router
}
