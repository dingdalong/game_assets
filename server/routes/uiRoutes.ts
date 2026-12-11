import { Router } from 'express'
import { getModelSettings } from '../config.js'
import { auditUiAssetReadability, generateUiAsset } from '../services/uiDirector.js'
import type { UpdateUiAssetPatch } from '../storage/uiStore.js'
import {
  stylePackToLegacyCharacterStyle,
  type GeminiImageSize,
  type ModelSettings,
  type UiAssetCategory,
  type UiOutputMode,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart, requireGameContext } from './routeUtils.js'
import {
  assertLegacyJobNotAborted,
  resolveLegacyGameScope,
  withLegacyJob,
} from '../jobs/legacyJobAdapter.js'

export function createUiRouter(): Router {
  const router = Router()

  router.get('/api/ui-assets', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const category = typeof req.query.category === 'string' ? req.query.category : undefined
    let assets = ctx.stores.ui.listUiAssets()
    if (category) assets = assets.filter((a) => a.category === category)
    res.json({ assets })
  })

  router.get('/api/ui-assets/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const asset = ctx.stores.ui.loadUiAsset(req.params.id)
    if (!asset) {
      res.status(404).json({ error: 'UI 资产不存在' })
      return
    }
    res.json({ asset })
  })

  router.get('/api/ui-assets/:id/asset/{*assetPath}', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const rawParam = (req.params as Record<string, string | string[]>).assetPath
    const relPath = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam || '')
    const filePath = ctx.stores.ui.resolveAssetPath(req.params.id, relPath)
    if (!filePath) {
      res.status(404).json({ error: 'UI 资源文件不存在' })
      return
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    res.sendFile(filePath)
  })

  router.patch('/api/ui-assets/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const { stylePackId: _locked, ...safePatch } = (req.body || {}) as UpdateUiAssetPatch
      const asset = ctx.stores.ui.updateUiAsset(req.params.id, safePatch)
      res.json({ asset })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/ui-assets/:id', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      ctx.stores.ui.deleteUiAsset(req.params.id)
      res.json({ ok: true })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post(
    '/api/ui-assets/generate',
    withLegacyJob(
      {
        kind: 'legacy.ui.generate',
        resolveScope: resolveLegacyGameScope,
        title: (req) => {
          const raw = String(req.body?.name || req.body?.prompt || '新 UI 组件').trim()
          return `生成 UI：${raw.slice(0, 24)}`
        },
        target: { workshop: 'ui' },
        summarizeInput: (req) => ({
          name: req.body?.name,
          category: req.body?.category ?? 'panel',
          outputMode: req.body?.outputMode ?? 'png_rgba',
        }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart(
          'POST /api/ui-assets/generate',
          `${ctx.game.id}/${String(req.body?.category || 'panel')}/${String(req.body?.outputMode || 'png_rgba')}`
        )
        try {
          const {
            name,
            category = 'panel',
            outputMode = 'png_rgba',
            prompt,
            paletteNote,
            suiteRefAssetId,
            imageSize,
          } = req.body as {
            name?: string
            category?: UiAssetCategory
            outputMode?: UiOutputMode
            prompt?: string
            paletteNote?: string
            suiteRefAssetId?: string | null
            imageSize?: GeminiImageSize
          }
          if (!prompt?.trim()) {
            res.status(400).json({ error: '请输入 UI 组件的外观与材质描述。' })
            return
          }
          if (outputMode === 'svg_layering' && !ctx.capabilities.allowUiSvgLayering) {
            res.status(400).json({
              error:
                ctx.stylePack.fusion.artRoute === 'pixel'
                  ? '像素画风不支持矢量分层 SVG（会丢失像素网格质感），请使用「透明光栅 PNG」管线。'
                  : `当前项目风格「${ctx.stylePack.name}」未开放 UI 分层 SVG 能力；如需开启请前往风格实验室勾选。`,
            })
            return
          }

          let suiteRefDataUrl: string | null = null
          let suiteRefName: string | null = null
          if (suiteRefAssetId) {
            const refAsset = ctx.stores.ui.loadUiAsset(suiteRefAssetId)
            if (refAsset) {
              suiteRefDataUrl = ctx.stores.ui.readBaseImageDataUrl(refAsset.id)
              suiteRefName = refAsset.name
            }
          }

          const size = imageSize || getModelSettings().imageSize || '1K'
          const result = await generateUiAsset({
            category,
            outputMode,
            prompt: prompt.trim(),
            paletteNote,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            suiteRefDataUrl,
            suiteRefName,
            fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
            imageSize: size,
          })

          assertLegacyJobNotAborted()

          const saved = ctx.stores.ui.createUiAsset({
            name: name?.trim() || prompt.trim().slice(0, 14),
            category,
            outputMode: result.outputMode,
            aspectRatio: result.aspectRatio,
            prompt: prompt.trim(),
            paletteNote,
            stylePackId: ctx.stylePack.id,
            isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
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
      }
    )
  )

  router.post(
    '/api/ui-assets/:id/audit',
    withLegacyJob(
      {
        kind: 'legacy.ui.audit',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `UI 体检：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'ui', assetId: String(req.params.id) }),
        summarizeInput: (req) => ({ assetId: req.params.id }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart('POST /api/ui-assets/:id/audit', `${ctx.game.id}/${req.params.id}`)
        try {
          const existing = ctx.stores.ui.loadUiAsset(req.params.id)
          if (!existing) {
            res.status(404).json({ error: 'UI 资产不存在' })
            return
          }
          const baseDataUrl = ctx.stores.ui.readBaseImageDataUrl(existing.id)
          if (!baseDataUrl) {
            res.status(400).json({ error: '原始 UI 图片丢失，无法执行体检。' })
            return
          }
          const { models } = (req.body || {}) as { models?: Partial<ModelSettings> }
          const settings = { ...getModelSettings(), ...(models || {}) }
          const result = await auditUiAssetReadability({
            imageDataUrl: baseDataUrl,
            category: existing.category,
            name: existing.name,
            stylePack: ctx.stylePack,
            styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
            settings,
          })
          assertLegacyJobNotAborted()
          const updated = ctx.stores.ui.updateUiAsset(existing.id, { lastAudit: result.audit })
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
      }
    )
  )

  return router
}
