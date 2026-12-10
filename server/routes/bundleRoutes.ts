import fs from 'node:fs'
import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  auditCrossAssetBundle,
  inspectPngFileMetrics,
  upscaleImageWithNanoBanana3,
} from '../services/bundleDirector.js'
import {
  listBaseBodies,
  listEquipmentParts,
  readBaseBodyDataUrl,
  readEquipmentPartDataUrl,
  replaceBodyImage,
  replacePartImage,
  resolveModularAssetPath,
} from '../storage/modularStore.js'
import {
  listProjects,
  resolveProjectAssetFile,
  saveProjectMaster,
  updateStudioConfig,
} from '../storage/projectStore.js'
import { propStore } from '../storage/propStore.js'
import {
  listScenes,
  loadScene,
  readSceneAssetDataUrl,
  resolveSceneAssetPath,
  saveSceneMaster,
  saveSceneTile,
} from '../storage/sceneStore.js'
import {
  loadStylePack,
  resolveStyleAssetPath,
} from '../storage/stylePackStore.js'
import { uiStore } from '../storage/uiStore.js'
import {
  getModularPartSlotMeta,
  PROP_ICON_CATEGORY_META,
  UI_CATEGORY_META,
  type AssetUpscaleResult,
  type AssetUpscaleTargetSize,
  type BundleAssetInventoryItem,
  type BundleInventoryResponse,
  type ModelSettings,
  type UpscalableAssetKind,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart } from './routeUtils.js'

function collectBundleInventory(stylePackId?: string | null): {
  response: BundleInventoryResponse
  filePathByKey: Map<string, string>
} {
  const filterId = stylePackId?.trim() || null
  const items: BundleAssetInventoryItem[] = []
  const filePathByKey = new Map<string, string>()

  const pushItem = (item: BundleAssetInventoryItem, absPath: string | null) => {
    if (filterId && item.stylePackId !== filterId) return
    items.push(item)
    if (absPath && fs.existsSync(absPath)) {
      filePathByKey.set(`${item.kind}:${item.id}`, absPath)
    }
  }

  // 1. Characters
  for (const proj of listProjects()) {
    const resolved = resolveProjectAssetFile(proj.id, 'master.png')
    if (!resolved || !fs.existsSync(resolved.absPath)) continue
    const m = inspectPngFileMetrics(resolved.absPath)
    pushItem(
      {
        kind: 'character_master',
        module: 'character',
        id: proj.id,
        name: proj.name,
        categoryLabel: '角色定妆原图',
        stylePackId: proj.stylePackId ?? null,
        imageUrl: proj.masterUrl || proj.previewUrl || `/api/projects/${encodeURIComponent(proj.id)}/asset/master.png`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        updatedAt: proj.updatedAt,
      },
      resolved.absPath
    )
  }

  // 2. Modular bodies & parts
  for (const body of listBaseBodies()) {
    const abs = resolveModularAssetPath('bodies', body.id, body.imageFile)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    pushItem(
      {
        kind: 'modular_body',
        module: 'modular',
        id: body.id,
        name: body.name,
        categoryLabel: '标准体模',
        stylePackId: body.stylePackId ?? null,
        imageUrl: body.imageUrl || `/api/modular/asset/bodies/${encodeURIComponent(body.id)}/${body.imageFile}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        updatedAt: body.updatedAt,
      },
      abs
    )
  }
  for (const part of listEquipmentParts()) {
    const abs = resolveModularAssetPath('parts', part.id, part.imageFile)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    pushItem(
      {
        kind: 'modular_part',
        module: 'modular',
        id: part.id,
        name: part.name,
        categoryLabel: getModularPartSlotMeta(part.slot)?.label || '装备散件',
        stylePackId: part.stylePackId ?? null,
        imageUrl: part.imageUrl || `/api/modular/asset/parts/${encodeURIComponent(part.id)}/${part.imageFile}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        updatedAt: part.updatedAt,
      },
      abs
    )
  }

  // 3. Scenes (Master + Seamless Tile)
  for (const sSum of listScenes()) {
    const scene = loadScene(sSum.id)
    if (!scene) continue
    if (scene.masterFile && scene.masterUrl) {
      const abs = resolveSceneAssetPath(scene.id, scene.masterFile)
      if (abs && fs.existsSync(abs)) {
        const m = inspectPngFileMetrics(abs)
        pushItem(
          {
            kind: 'scene_master',
            module: 'scene',
            id: scene.id,
            name: `${scene.name} · 主场景`,
            categoryLabel: `场景定调 (${scene.aspectRatio})`,
            stylePackId: scene.stylePackId ?? null,
            imageUrl: scene.masterUrl,
            width: m.width,
            height: m.height,
            hasAlphaBorder: m.hasAlphaBorder,
            updatedAt: scene.updatedAt,
          },
          abs
        )
      }
    }
    if (scene.tileFile && scene.tileUrl) {
      const abs = resolveSceneAssetPath(scene.id, scene.tileFile)
      if (abs && fs.existsSync(abs)) {
        const m = inspectPngFileMetrics(abs)
        pushItem(
          {
            kind: 'scene_tile',
            module: 'scene',
            id: scene.id,
            name: `${scene.name} · 无缝地砖`,
            categoryLabel: '无缝地砖',
            stylePackId: scene.stylePackId ?? null,
            imageUrl: scene.tileUrl,
            width: m.width,
            height: m.height,
            hasAlphaBorder: m.hasAlphaBorder,
            updatedAt: scene.updatedAt,
          },
          abs
        )
      }
    }
  }

  // 4. Props & Icons
  for (const prop of propStore.listProps()) {
    const abs = propStore.resolveAssetPath(prop.id, prop.file)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    pushItem(
      {
        kind: 'prop',
        module: 'prop',
        id: prop.id,
        name: prop.name,
        categoryLabel: PROP_ICON_CATEGORY_META[prop.category]?.shortLabel || '道具/图标',
        stylePackId: prop.stylePackId ?? null,
        imageUrl: prop.imageUrl || `/api/props/${encodeURIComponent(prop.id)}/asset/${prop.file}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        updatedAt: prop.updatedAt,
      },
      abs
    )
  }

  // 5. UI Assets
  for (const ui of uiStore.listUiAssets()) {
    const abs = uiStore.resolveAssetPath(ui.id, ui.file)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    pushItem(
      {
        kind: 'ui',
        module: 'ui',
        id: ui.id,
        name: ui.name,
        categoryLabel: UI_CATEGORY_META[ui.category]?.shortLabel || 'UI 组件',
        stylePackId: ui.stylePackId ?? null,
        imageUrl: ui.imageUrl || `/api/ui-assets/${encodeURIComponent(ui.id)}/asset/${ui.file}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        hasSvg: Boolean(ui.svgUrl),
        updatedAt: ui.updatedAt,
      },
      abs
    )
  }

  const counts = {
    character: items.filter((i) => i.module === 'character').length,
    modular: items.filter((i) => i.module === 'modular').length,
    scene: items.filter((i) => i.module === 'scene').length,
    prop: items.filter((i) => i.module === 'prop').length,
    ui: items.filter((i) => i.module === 'ui').length,
    total: items.length,
  }

  return {
    response: { stylePackId: filterId, items, counts },
    filePathByKey,
  }
}

export function createBundleRouter(): Router {
  const router = Router()

  router.get('/api/bundle/inventory', (req, res) => {
    const stylePackId =
      typeof req.query.stylePackId === 'string' && req.query.stylePackId.trim()
        ? req.query.stylePackId.trim()
        : null
    const { response } = collectBundleInventory(stylePackId)
    res.json(response)
  })

  router.post('/api/bundle/audit', async (req, res) => {
    const startedAt = logApiStart('POST /api/bundle/audit')
    try {
      const { stylePackId, models } = (req.body || {}) as {
        stylePackId?: string | null
        models?: Partial<ModelSettings>
      }
      const { response, filePathByKey } = collectBundleInventory(stylePackId)
      if (response.items.length === 0) {
        res.status(400).json({ error: '当前筛选条件下暂无可巡检的本地资产，请先在任意工坊生成资产。' })
        return
      }

      // Stratified sample across all 5 categories so every workshop is represented in the contact sheet
      const buckets: Array<BundleAssetInventoryItem['module']> = [
        'character',
        'scene',
        'modular',
        'prop',
        'ui',
      ]
      const ordered: BundleAssetInventoryItem[] = []
      const seen = new Set<string>()
      let round = 0
      while (ordered.length < 15 && round < 10) {
        let addedInRound = false
        for (const mod of buckets) {
          const list = response.items.filter((i) => i.module === mod)
          if (round < list.length) {
            const candidate = list[round]
            const key = `${candidate.kind}:${candidate.id}`
            if (!seen.has(key)) {
              seen.add(key)
              ordered.push(candidate)
              addedInRound = true
              if (ordered.length >= 15) break
            }
          }
        }
        if (!addedInRound) break
        round++
      }

      const assetsWithBuffers: Array<{ item: BundleAssetInventoryItem; pngBuffer: Buffer }> = []
      for (const item of ordered) {
        const abs = filePathByKey.get(`${item.kind}:${item.id}`)
        if (!abs || !fs.existsSync(abs)) continue
        assetsWithBuffers.push({ item, pngBuffer: fs.readFileSync(abs) })
      }
      if (assetsWithBuffers.length === 0) {
        res.status(400).json({ error: '未能读取到可巡检的 PNG 资产文件。' })
        return
      }

      const pack = stylePackId ? loadStylePack(stylePackId) : null
      let styleAnchorBuffer: Buffer | null = null
      if (pack?.benchmarks.neutral_char?.file) {
        const anchorAbs = resolveStyleAssetPath(pack.id, pack.benchmarks.neutral_char.file)
        if (anchorAbs && fs.existsSync(anchorAbs)) {
          styleAnchorBuffer = fs.readFileSync(anchorAbs)
        }
      }

      const settings = { ...getModelSettings(), ...(models || {}) }
      const { audit, estimatedCostUsd } = await auditCrossAssetBundle({
        stylePack: pack,
        styleAnchorBuffer,
        assets: assetsWithBuffers,
        settings,
      })

      // Persist lightweight summary (omit large base64 contact sheet in _studio_config.json)
      const { contactSheetDataUrl: _omitSheet, ...persistedAudit } = audit
      updateStudioConfig({ lastBundleAudit: persistedAudit })

      logApiDone(
        'POST /api/bundle/audit',
        startedAt,
        `assets=${assetsWithBuffers.length}, overall=${audit.overallScore}, issues=${audit.issues.length}`
      )
      res.json({ audit, estimatedCostUsd })
    } catch (err) {
      const error = logApiError('POST /api/bundle/audit', startedAt, err)
      res.status(500).json({ error })
    }
  })

  router.post('/api/assets/upscale', async (req, res) => {
    const { assetKind, assetId, targetSize = '2K' } = (req.body || {}) as {
      assetKind?: UpscalableAssetKind
      assetId?: string
      targetSize?: AssetUpscaleTargetSize
    }
    const safeTarget: AssetUpscaleTargetSize = targetSize === '4K' ? '4K' : '2K'
    const startedAt = logApiStart(
      'POST /api/assets/upscale',
      `kind=${assetKind || '?'}, id=${assetId || '?'}, target=${safeTarget}`
    )
    try {
      if (!assetKind || !assetId) {
        res.status(400).json({ error: '缺少待超分的资产类型或 ID。' })
        return
      }

      let sourceDataUrl: string | null = null
      if (assetKind === 'character_master') {
        const resolved = resolveProjectAssetFile(assetId, 'master.png')
        if (resolved && fs.existsSync(resolved.absPath)) {
          sourceDataUrl = `data:image/png;base64,${fs.readFileSync(resolved.absPath).toString('base64')}`
        }
      } else if (assetKind === 'modular_body') {
        sourceDataUrl = readBaseBodyDataUrl(assetId)
      } else if (assetKind === 'modular_part') {
        sourceDataUrl = readEquipmentPartDataUrl(assetId)
      } else if (assetKind === 'scene_master' || assetKind === 'scene_tile') {
        const scene = loadScene(assetId)
        const rel = assetKind === 'scene_master' ? scene?.masterFile : scene?.tileFile
        if (scene && rel) {
          sourceDataUrl = readSceneAssetDataUrl(scene.id, rel)
        }
      } else if (assetKind === 'prop') {
        sourceDataUrl = propStore.readBaseImageDataUrl(assetId)
      } else if (assetKind === 'ui') {
        sourceDataUrl = uiStore.readBaseImageDataUrl(assetId)
      }

      if (!sourceDataUrl) {
        res.status(404).json({ error: '未找到对应的源资产图片，无法执行超分。' })
        return
      }

      const upscaled = await upscaleImageWithNanoBanana3({
        imageDataUrl: sourceDataUrl,
        targetSize: safeTarget,
      })

      let updatedImageUrl = ''
      if (assetKind === 'character_master') {
        const proj = saveProjectMaster(assetId, {
          imageDataUrl: upscaled.imageDataUrl,
          label: `Nano Banana 3 原生超分 (${safeTarget})`,
        })
        const ver = encodeURIComponent(proj.updatedAt)
        updatedImageUrl = `/api/projects/${encodeURIComponent(proj.id)}/asset/master.png?v=${ver}`
      } else if (assetKind === 'modular_body') {
        const body = replaceBodyImage(assetId, upscaled.imageDataUrl)
        updatedImageUrl = body.imageUrl || ''
      } else if (assetKind === 'modular_part') {
        const part = replacePartImage(assetId, upscaled.imageDataUrl)
        updatedImageUrl = part.imageUrl || ''
      } else if (assetKind === 'scene_master') {
        const scene = saveSceneMaster(assetId, upscaled.imageDataUrl)
        updatedImageUrl = scene.masterUrl || ''
      } else if (assetKind === 'scene_tile') {
        const scene = saveSceneTile(assetId, upscaled.imageDataUrl)
        updatedImageUrl = scene.tileUrl || ''
      } else if (assetKind === 'prop') {
        const prop = propStore.replacePropImage(assetId, upscaled.imageDataUrl)
        updatedImageUrl = prop.imageUrl || ''
      } else if (assetKind === 'ui') {
        const ui = uiStore.replaceUiImage(assetId, upscaled.imageDataUrl)
        updatedImageUrl = ui.imageUrl || ''
      }

      const payload: AssetUpscaleResult = {
        assetKind,
        assetId,
        beforeWidth: upscaled.beforeWidth,
        beforeHeight: upscaled.beforeHeight,
        afterWidth: upscaled.afterWidth,
        afterHeight: upscaled.afterHeight,
        targetSize: safeTarget,
        imageUrl: updatedImageUrl,
        estimatedCostUsd: upscaled.estimatedCostUsd,
      }
      logApiDone(
        'POST /api/assets/upscale',
        startedAt,
        `${payload.beforeWidth}x${payload.beforeHeight} -> ${payload.afterWidth}x${payload.afterHeight}, cost=$${payload.estimatedCostUsd}`
      )
      res.json(payload)
    } catch (err) {
      const error = logApiError('POST /api/assets/upscale', startedAt, err)
      res.status(500).json({ error })
    }
  })

  return router
}
