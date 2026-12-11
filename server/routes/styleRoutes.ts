import fs from 'node:fs'
import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  extractStyleFromReferences,
  generateStyleBenchmarkBoard,
  refineStyleBibleWithInstruction,
} from '../services/styleDirector.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  getStudioConfig,
  loadGameProject,
  updateStudioConfig,
} from '../storage/gameProjectStore.js'
import {
  cloneStylePack,
  createStylePack,
  deleteStylePack,
  deriveStylePack,
  detachStylePack,
  listStylePacks,
  loadStylePack,
  readStyleAnchorDataUrl,
  resolveStyleAssetPath,
  saveStyleBenchmarkImage,
  updateStylePack,
  type StylePackPatch,
} from '../storage/stylePackStore.js'
import type {
  ModelSettings,
  StyleArtRoute,
  StyleBenchmarkMode,
  StyleBenchmarkSlot,
  StyleBible,
  StyleCapabilities,
  StyleFusionSpec,
  StylePackOverrides,
  StylePackStatus,
  StyleTechSpecs,
} from '../../shared/types.js'
import {
  extractGameIdFromRequest,
  logApiDone,
  logApiError,
  logApiStart,
} from './routeUtils.js'
import {
  assertLegacyJobNotAborted,
  resolveLegacyStylesScope,
  withLegacyJob,
} from '../jobs/legacyJobAdapter.js'

export function createStyleRouter(): Router {
  const router = Router()

  router.get('/api/style-packs', (_req, res) => {
    res.json({ stylePacks: listStylePacks(findGamesReferencingStylePack) })
  })

  router.post('/api/style-packs', (req, res) => {
    try {
      const body = req.body as {
        id?: string
        name: string
        status?: StylePackStatus
        fusion?: StyleFusionSpec
        techSpecs?: StyleTechSpecs
        bible?: StyleBible
        capabilities?: Partial<StyleCapabilities>
        sourceSummary?: string
      }
      const pack = createStylePack(body)
      updateStudioConfig({ lastOpenedStylePackId: pack.id })
      res.json({ pack: loadStylePack(pack.id, findGamesReferencingStylePack) || pack })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.get('/api/style-packs/:id', (req, res) => {
    const pack = loadStylePack(req.params.id, findGamesReferencingStylePack)
    if (!pack) {
      res.status(404).json({ error: '风格包不存在' })
      return
    }
    updateStudioConfig({ lastOpenedStylePackId: pack.id })
    res.json({ pack })
  })

  router.patch('/api/style-packs/:id', (req, res) => {
    try {
      const referencedGames = findGamesReferencingStylePack(req.params.id)
      const pack = updateStylePack(
        req.params.id,
        req.body as StylePackPatch,
        { referencedGames },
        findGamesReferencingStylePack
      )
      res.json({ pack })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/style-packs/:id/derive', (req, res) => {
    try {
      const body = (req.body || {}) as { name?: string; overrides?: StylePackOverrides }
      const derived = deriveStylePack(req.params.id, body)
      updateStudioConfig({ lastOpenedStylePackId: derived.id })
      res.json({ pack: loadStylePack(derived.id, findGamesReferencingStylePack) || derived })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/style-packs/:id/clone', (req, res) => {
    try {
      const body = (req.body || {}) as { name?: string }
      const cloned = cloneStylePack(req.params.id, body)
      updateStudioConfig({ lastOpenedStylePackId: cloned.id })
      res.json({ pack: loadStylePack(cloned.id, findGamesReferencingStylePack) || cloned })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.post('/api/style-packs/:id/detach', (req, res) => {
    try {
      const detached = detachStylePack(req.params.id, findGamesReferencingStylePack)
      res.json({ pack: detached })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.delete('/api/style-packs/:id', (req, res) => {
    try {
      const referencedGames = findGamesReferencingStylePack(req.params.id)
      const ok = deleteStylePack(req.params.id, { referencedGames })
      if (!ok) {
        res.status(404).json({ error: '风格包不存在' })
        return
      }
      const ws = getStudioConfig()
      if (ws.lastOpenedStylePackId === req.params.id) {
        updateStudioConfig({ lastOpenedStylePackId: null })
      }
      res.json({ ok: true })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  router.get('/api/style-packs/:id/asset/{*relPath}', (req, res) => {
    const rawRel = (req.params as Record<string, string | string[]>).relPath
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

  router.post(
    '/api/style/extract',
    withLegacyJob(
      {
        kind: 'legacy.style.extract',
        resolveScope: resolveLegacyStylesScope,
        title: '提取参考风格设定',
        target: { workshop: 'style' },
        summarizeInput: (req) => ({
          preferredArtRoute: req.body?.preferredArtRoute,
          imageCount: Array.isArray(req.body?.referenceImages) ? req.body.referenceImages.length : 0,
        }),
      },
      async (req, res) => {
        const startedAt = logApiStart('POST /api/style/extract')
        try {
          const { referenceImages, projectId, gameId: bodyGameId, fusionNote, preferredArtRoute, models } =
            req.body as {
              referenceImages?: string[]
              projectId?: string
              gameId?: string
              fusionNote?: string
              preferredArtRoute?: StyleArtRoute
              models?: Partial<ModelSettings>
            }
          const imgs: string[] = Array.isArray(referenceImages) ? [...referenceImages] : []
          const resolvedGameId = bodyGameId || extractGameIdFromRequest(req)
          if (projectId && resolvedGameId && imgs.length === 0 && loadGameProject(resolvedGameId)) {
            const masterFile = getGameScopedStores(resolvedGameId).characters.resolveProjectAssetFile(
              projectId,
              'master.png'
            )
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
          assertLegacyJobNotAborted()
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
      }
    )
  )

  router.post(
    '/api/style-packs/:id/refine',
    withLegacyJob(
      {
        kind: 'legacy.style.refine',
        resolveScope: resolveLegacyStylesScope,
        title: (req) => `微调风格设定：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'style', assetId: String(req.params.id) }),
        summarizeInput: (req) => ({ stylePackId: req.params.id }),
      },
      async (req, res) => {
        const startedAt = logApiStart('POST /api/style-packs/:id/refine', `id=${req.params.id}`)
        try {
          const pack = loadStylePack(req.params.id, findGamesReferencingStylePack)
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
          assertLegacyJobNotAborted()
          const updated = updateStylePack(
            pack.id,
            { bible: refined.bible, lastAudit: null },
            { referencedGames: findGamesReferencingStylePack(pack.id) },
            findGamesReferencingStylePack
          )
          logApiDone('POST /api/style-packs/:id/refine', startedAt, `id=${pack.id}`)
          res.json({ pack: updated, estimatedCostUsd: refined.estimatedCostUsd })
        } catch (err) {
          const error = logApiError('POST /api/style-packs/:id/refine', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  router.post(
    '/api/style-packs/:id/benchmark',
    withLegacyJob(
      {
        kind: 'legacy.style.benchmark',
        resolveScope: resolveLegacyStylesScope,
        title: (req) => `生成风格试样：${String(req.params.id)}`,
        target: (req) => ({ workshop: 'style', assetId: String(req.params.id) }),
        summarizeInput: (req) => ({
          stylePackId: req.params.id,
          mode: req.body?.mode ?? 'character_pair',
        }),
      },
      async (req, res) => {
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
          const pack = loadStylePack(req.params.id, findGamesReferencingStylePack)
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

          assertLegacyJobNotAborted()

          let latest = pack
          for (const item of board.images) {
            latest = saveStyleBenchmarkImage(
              pack.id,
              item.slot,
              item.imageDataUrl,
              { labelZh: item.labelZh, prompt: item.prompt },
              findGamesReferencingStylePack
            )
          }
          if (board.audit !== null) {
            latest = updateStylePack(
              pack.id,
              { lastAudit: board.audit },
              { referencedGames: findGamesReferencingStylePack(pack.id) },
              findGamesReferencingStylePack
            )
          }

          logApiDone(
            'POST /api/style-packs/:id/benchmark',
            startedAt,
            `slots=${board.images.map((i) => i.slot).join('/')}, failed=${board.failedSlots.length}, skipped=${board.skippedSlots.length}, aborted=${board.abortedByQuota}, cost=$${board.estimatedCostUsd}`
          )
          res.json({
            pack: latest,
            generatedSlots: board.images.map((i) => i.slot),
            failedSlots: board.failedSlots,
            skippedSlots: board.skippedSlots,
            abortedByQuota: board.abortedByQuota,
            quotaWarning: board.quotaWarning,
            audit: board.audit,
            estimatedCostUsd: board.estimatedCostUsd,
          })
        } catch (err) {
          const error = logApiError('POST /api/style-packs/:id/benchmark', startedAt, err)
          res.status(500).json({ error })
        }
      }
    )
  )

  return router
}
