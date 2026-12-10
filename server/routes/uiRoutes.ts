import { Router } from 'express'
import { getModelSettings } from '../config.js'
import { auditUiAssetReadability, generateUiAsset } from '../services/uiDirector.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../storage/stylePackStore.js'
import { uiStore, type UpdateUiAssetPatch } from '../storage/uiStore.js'
import {
  PIXEL_ART_STYLES,
  type GeminiImageSize,
  type ModelSettings,
  type PixelArtStyle,
  type UiAssetCategory,
  type UiOutputMode,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart } from './routeUtils.js'

export function createUiRouter(): Router {
  const router = Router()

  router.get('/api/ui-assets', (req, res) => {
    const stylePackId =
      typeof req.query.stylePackId === 'string' ? req.query.stylePackId : undefined
    const category = typeof req.query.category === 'string' ? req.query.category : undefined
    let assets = uiStore.listUiAssets()
    if (stylePackId) assets = assets.filter((a) => a.stylePackId === stylePackId)
    if (category) assets = assets.filter((a) => a.category === category)
    res.json({ assets })
  })

  router.get('/api/ui-assets/:id', (req, res) => {
    const asset = uiStore.loadUiAsset(req.params.id)
    if (!asset) {
      res.status(404).json({ error: 'UI 资产不存在' })
      return
    }
    res.json({ asset })
  })

  router.get('/api/ui-assets/:id/asset/{*assetPath}', (req, res) => {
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

  router.patch('/api/ui-assets/:id', (req, res) => {
    try {
      const patch = req.body as UpdateUiAssetPatch
      const asset = uiStore.updateUiAsset(req.params.id, patch)
      res.json({ asset })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/ui-assets/:id', (req, res) => {
    try {
      uiStore.deleteUiAsset(req.params.id)
      res.json({ ok: true })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/ui-assets/generate', async (req, res) => {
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
        category?: UiAssetCategory
        outputMode?: UiOutputMode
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
      const isPixelRoute = pack
        ? pack.fusion.artRoute === 'pixel'
        : Boolean(fallbackStyle && PIXEL_ART_STYLES.includes(fallbackStyle))
      if (outputMode === 'svg_layering' && isPixelRoute) {
        res.status(400).json({
          error:
            '像素画风不支持矢量分层 SVG（会丢失像素网格质感），请改用「透明光栅 PNG」管线。',
        })
        return
      }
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

      logApiDone(
        'POST /api/ui-assets/generate',
        startedAt,
        `id=${saved.id}, cost=$${result.estimatedCostUsd}`
      )
      res.json({ asset: saved, estimatedCostUsd: result.estimatedCostUsd })
    } catch (err) {
      const error = logApiError('POST /api/ui-assets/generate', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/ui-assets/:id/audit', async (req, res) => {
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
      logApiDone(
        'POST /api/ui-assets/:id/audit',
        startedAt,
        `9slice=${result.audit.nineSliceReadinessScore}`
      )
      res.json({ asset: updated, audit: result.audit, estimatedCostUsd: result.estimatedCostUsd })
    } catch (err) {
      const error = logApiError('POST /api/ui-assets/:id/audit', startedAt, err)
      res.status(500).json({ error })
    }
  })

  return router
}
