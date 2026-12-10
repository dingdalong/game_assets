import fs from 'node:fs'
import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  auditCrossAssetBundle,
  inspectPngFileMetrics,
  upscaleImageWithNanoBanana3,
} from '../services/bundleDirector.js'
import {
  countModularSnapshots,
  deleteBaseBody,
  deleteComposite,
  deleteEquipmentPart,
  listBaseBodies,
  listComposites,
  listEquipmentParts,
  readBaseBodyDataUrl,
  readCompositeDataUrl,
  readEquipmentPartDataUrl,
  replaceBodyImage,
  replaceCompositeImage,
  replacePartImage,
  resolveModularAssetPath,
  restoreModularSnapshot,
  updateBaseBody,
  updateComposite,
  updateEquipmentPart,
} from '../storage/modularStore.js'
import {
  deleteProject,
  listProjects,
  loadProject,
  resolveBundleAuditSheetPath,
  resolveProjectAssetFile,
  restoreHistorySnapshot,
  saveBundleAuditSheetPng,
  saveProjectMaster,
  updateProjectMetadata,
  updateStudioConfig,
} from '../storage/projectStore.js'
import { propStore } from '../storage/propStore.js'
import {
  countSceneSnapshots,
  deleteScene,
  deleteSceneProp,
  listScenes,
  loadScene,
  readSceneAssetDataUrl,
  renameSceneProp,
  replaceScenePropImage,
  resolveSceneAssetPath,
  restoreSceneSnapshot,
  saveSceneMaster,
  saveSceneTile,
  updateScene,
} from '../storage/sceneStore.js'
import {
  listStylePacks,
  loadStylePack,
  resolveStyleAssetPath,
} from '../storage/stylePackStore.js'
import { uiStore } from '../storage/uiStore.js'
import {
  getModularPartSlotMeta,
  PROP_ICON_CATEGORY_META,
  UI_CATEGORY_META,
  type AssetLineageRef,
  type AssetLineageSummary,
  type AssetManageAction,
  type AssetManageResult,
  type AssetUpscaleResult,
  type AssetUpscaleTargetSize,
  type BundleAssetInventoryItem,
  type BundleInventoryResponse,
  type ModelSettings,
  type OrphanCharacterProjectInfo,
  type StyleArtRoute,
  type UpscalableAssetKind,
} from '../../shared/types.js'
import { logApiDone, logApiError, logApiStart } from './routeUtils.js'

function itemKey(kind: UpscalableAssetKind, id: string, parentId?: string): string {
  return parentId ? `${kind}:${parentId}:${id}` : `${kind}:${id}`
}

function addUniqueRef(list: AssetLineageRef[], ref: AssetLineageRef) {
  if (list.some((r) => r.kind === ref.kind && r.id === ref.id && r.relationLabel === ref.relationLabel)) {
    return
  }
  list.push(ref)
}

function decodeBase64DataUrl(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(',')
  const payload = dataUrl.startsWith('data:') && comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  return Buffer.from(payload, 'base64')
}

function collectBundleInventory(stylePackId?: string | null): {
  response: BundleInventoryResponse
  filePathByKey: Map<string, string>
  allItemsByKey: Map<string, BundleAssetInventoryItem>
} {
  const filterId = stylePackId?.trim() || null
  const allItems: BundleAssetInventoryItem[] = []
  const filePathByKey = new Map<string, string>()
  const allItemsByKey = new Map<string, BundleAssetInventoryItem>()
  const lineageByKey = new Map<string, AssetLineageSummary>()
  const orphanProjects: OrphanCharacterProjectInfo[] = []

  const stylePackNames = new Map<string, string>()
  const stylePackRoutes = new Map<string, StyleArtRoute>()
  for (const sp of listStylePacks()) {
    stylePackNames.set(sp.id, sp.name)
    stylePackRoutes.set(sp.id, sp.artRoute)
  }
  const resolveIsPixelStyle = (stylePackId?: string | null, fallbackIsPixel?: boolean): boolean => {
    if (stylePackId && stylePackRoutes.has(stylePackId)) {
      return stylePackRoutes.get(stylePackId) === 'pixel'
    }
    return Boolean(fallbackIsPixel)
  }

  const ensureLineage = (key: string): AssetLineageSummary => {
    let entry = lineageByKey.get(key)
    if (!entry) {
      entry = { parents: [], children: [] }
      lineageByKey.set(key, entry)
    }
    return entry
  }

  const registerItem = (item: BundleAssetInventoryItem, absPath: string | null) => {
    const key = itemKey(item.kind, item.id, item.parentId)
    allItems.push(item)
    allItemsByKey.set(key, item)
    if (absPath && fs.existsSync(absPath)) {
      filePathByKey.set(key, absPath)
    }
    const lin = ensureLineage(key)
    if (item.stylePackId) {
      addUniqueRef(lin.parents, {
        module: 'style',
        kind: 'style_pack',
        id: item.stylePackId,
        name: stylePackNames.get(item.stylePackId) || item.stylePackId,
        relationLabel: '画风包',
      })
    }
  }

  // 1. Characters + Orphan empty character detection
  const projectManifests = new Map<string, NonNullable<ReturnType<typeof loadProject>>>()
  for (const proj of listProjects()) {
    const manifest = loadProject(proj.id)
    if (!manifest) continue
    projectManifests.set(proj.id, manifest)

    const anchorCount = Object.keys(manifest.assets.anchors || {}).length
    const resolved = resolveProjectAssetFile(proj.id, 'master.png')
    if (!manifest.assets.hasMaster || !resolved || !fs.existsSync(resolved.absPath)) {
      if (anchorCount === 0) {
        if (!filterId || !proj.stylePackId || proj.stylePackId === filterId) {
          orphanProjects.push({
            id: proj.id,
            name: proj.name,
            reason: '缺少正面定妆图且无任何 8 向锚点',
            updatedAt: proj.updatedAt,
          })
        }
      }
      continue
    }

    const m = inspectPngFileMetrics(resolved.absPath)
    const masterHistoryCount = (manifest.history || []).filter((h) => h.kind === 'master').length
    registerItem(
      {
        kind: 'character_master',
        module: 'character',
        id: proj.id,
        name: proj.name,
        categoryLabel: '角色定妆原图',
        stylePackId: proj.stylePackId ?? null,
        isPixelStyle: resolveIsPixelStyle(
          proj.stylePackId,
          manifest.config?.sourceRenderMode === 'native_pixel'
        ),
        imageUrl:
          proj.masterUrl ||
          proj.previewUrl ||
          `/api/projects/${encodeURIComponent(proj.id)}/asset/master.png`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: masterHistoryCount,
        updatedAt: proj.updatedAt,
      },
      resolved.absPath
    )
  }

  // 2. Modular bodies, parts & saved fusion composites
  const bodies = listBaseBodies()
  const bodyById = new Map(bodies.map((b) => [b.id, b]))
  for (const body of bodies) {
    const abs = resolveModularAssetPath('bodies', body.id, body.imageFile)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'modular_body',
        module: 'modular',
        id: body.id,
        name: body.name,
        categoryLabel: '标准体模',
        stylePackId: body.stylePackId ?? null,
        isPixelStyle: resolveIsPixelStyle(body.stylePackId),
        imageUrl:
          body.imageUrl || `/api/modular/asset/bodies/${encodeURIComponent(body.id)}/${body.imageFile}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: countModularSnapshots('bodies', body.id),
        updatedAt: body.updatedAt,
      },
      abs
    )
  }

  const parts = listEquipmentParts()
  const partById = new Map(parts.map((p) => [p.id, p]))
  for (const part of parts) {
    const abs = resolveModularAssetPath('parts', part.id, part.imageFile)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'modular_part',
        module: 'modular',
        id: part.id,
        name: part.name,
        categoryLabel: getModularPartSlotMeta(part.slot)?.label || '装备散件',
        stylePackId: part.stylePackId ?? null,
        isPixelStyle: resolveIsPixelStyle(part.stylePackId),
        imageUrl:
          part.imageUrl || `/api/modular/asset/parts/${encodeURIComponent(part.id)}/${part.imageFile}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: countModularSnapshots('parts', part.id),
        updatedAt: part.updatedAt,
      },
      abs
    )
  }

  const composites = listComposites()
  for (const comp of composites) {
    const abs = resolveModularAssetPath('composites', comp.id, comp.imageFile)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'modular_composite',
        module: 'modular',
        id: comp.id,
        name: comp.name,
        categoryLabel: comp.mode === 'swap_slot' ? '局部换装定妆' : '融合定妆留档',
        stylePackId: comp.stylePackId ?? null,
        isPixelStyle: resolveIsPixelStyle(comp.stylePackId),
        imageUrl:
          comp.imageUrl ||
          `/api/modular/asset/composites/${encodeURIComponent(comp.id)}/${comp.imageFile}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: countModularSnapshots('composites', comp.id),
        updatedAt: comp.updatedAt,
      },
      abs
    )
  }

  // 3. Scenes (Master + Seamless Tile + Extracted Scene Props)
  for (const sSum of listScenes()) {
    const scene = loadScene(sSum.id)
    if (!scene) continue
    if (scene.masterFile && scene.masterUrl) {
      const abs = resolveSceneAssetPath(scene.id, scene.masterFile)
      if (abs && fs.existsSync(abs)) {
        const m = inspectPngFileMetrics(abs)
        registerItem(
          {
            kind: 'scene_master',
            module: 'scene',
            id: scene.id,
            name: `${scene.name} · 主场景`,
            categoryLabel: `场景定调 (${scene.aspectRatio})`,
            stylePackId: scene.stylePackId ?? null,
            isPixelStyle: resolveIsPixelStyle(scene.stylePackId),
            imageUrl: scene.masterUrl,
            width: m.width,
            height: m.height,
            hasAlphaBorder: m.hasAlphaBorder,
            historyCount: countSceneSnapshots(scene.id, scene.masterFile),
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
        registerItem(
          {
            kind: 'scene_tile',
            module: 'scene',
            id: scene.id,
            name: `${scene.name} · 无缝地砖`,
            categoryLabel: '无缝地砖',
            stylePackId: scene.stylePackId ?? null,
            isPixelStyle: resolveIsPixelStyle(scene.stylePackId),
            imageUrl: scene.tileUrl,
            width: m.width,
            height: m.height,
            hasAlphaBorder: m.hasAlphaBorder,
            historyCount: countSceneSnapshots(scene.id, scene.tileFile),
            updatedAt: scene.updatedAt,
          },
          abs
        )
      }
    }
    for (const sp of scene.props || []) {
      if (!sp.imageUrl) continue
      const abs = resolveSceneAssetPath(scene.id, sp.file)
      if (!abs || !fs.existsSync(abs)) continue
      const m = inspectPngFileMetrics(abs)
      registerItem(
        {
          kind: 'scene_prop',
          module: 'scene',
          id: sp.id,
          parentId: scene.id,
          name: sp.name,
          categoryLabel: '场景提取物件',
          stylePackId: scene.stylePackId ?? null,
          isPixelStyle: resolveIsPixelStyle(scene.stylePackId),
          imageUrl: sp.imageUrl,
          width: m.width,
          height: m.height,
          hasAlphaBorder: m.hasAlphaBorder,
          historyCount: countSceneSnapshots(scene.id, sp.file),
          updatedAt: sp.createdAt || scene.updatedAt,
        },
        abs
      )
      const spKey = itemKey('scene_prop', sp.id, scene.id)
      const sceneKey = itemKey('scene_master', scene.id)
      addUniqueRef(ensureLineage(spKey).parents, {
        module: 'scene',
        kind: 'scene_master',
        id: scene.id,
        name: scene.name,
        relationLabel: '提取自场景',
      })
      addUniqueRef(ensureLineage(sceneKey).children, {
        module: 'scene',
        kind: 'scene_prop',
        id: sp.id,
        name: sp.name,
        relationLabel: '提取物件',
      })
    }
  }

  // 4. Props & Icons + State Variants
  for (const prop of propStore.listProps()) {
    const abs = propStore.resolveAssetPath(prop.id, prop.file)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'prop',
        module: 'prop',
        id: prop.id,
        name: prop.name,
        categoryLabel: PROP_ICON_CATEGORY_META[prop.category]?.shortLabel || '道具/图标',
        stylePackId: prop.stylePackId ?? null,
        isPixelStyle: resolveIsPixelStyle(prop.stylePackId, prop.isPixelStyle),
        imageUrl: prop.imageUrl || `/api/props/${encodeURIComponent(prop.id)}/asset/${prop.file}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: propStore.countPropSnapshots(prop.id, prop.file),
        updatedAt: prop.updatedAt,
      },
      abs
    )
    for (const variant of prop.variants || []) {
      const vAbs = propStore.resolveAssetPath(prop.id, variant.file)
      if (!vAbs || !fs.existsSync(vAbs)) continue
      const vm = inspectPngFileMetrics(vAbs)
      registerItem(
        {
          kind: 'prop_variant',
          module: 'prop',
          id: variant.id,
          parentId: prop.id,
          name: `${prop.name} · ${variant.label}`,
          categoryLabel: '道具状态变体',
          stylePackId: prop.stylePackId ?? null,
          isPixelStyle: resolveIsPixelStyle(prop.stylePackId, prop.isPixelStyle),
          imageUrl:
            variant.imageUrl || `/api/props/${encodeURIComponent(prop.id)}/asset/${variant.file}`,
          width: vm.width,
          height: vm.height,
          hasAlphaBorder: vm.hasAlphaBorder,
          historyCount: propStore.countPropSnapshots(prop.id, variant.file),
          updatedAt: variant.createdAt || prop.updatedAt,
        },
        vAbs
      )
      const vKey = itemKey('prop_variant', variant.id, prop.id)
      const pKey = itemKey('prop', prop.id)
      addUniqueRef(ensureLineage(vKey).parents, {
        module: 'prop',
        kind: 'prop',
        id: prop.id,
        name: prop.name,
        relationLabel: '所属道具',
      })
      addUniqueRef(ensureLineage(pKey).children, {
        module: 'prop',
        kind: 'prop_variant',
        id: variant.id,
        name: variant.label,
        relationLabel: '状态变体',
      })
    }
  }

  // 5. UI Assets
  for (const ui of uiStore.listUiAssets()) {
    const abs = uiStore.resolveAssetPath(ui.id, ui.file)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'ui',
        module: 'ui',
        id: ui.id,
        name: ui.name,
        categoryLabel: UI_CATEGORY_META[ui.category]?.shortLabel || 'UI 组件',
        stylePackId: ui.stylePackId ?? null,
        isPixelStyle: resolveIsPixelStyle(ui.stylePackId, ui.isPixelStyle),
        imageUrl: ui.imageUrl || `/api/ui-assets/${encodeURIComponent(ui.id)}/asset/${ui.file}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        hasSvg: Boolean(ui.svgUrl),
        historyCount: uiStore.countUiSnapshots(ui.id),
        updatedAt: ui.updatedAt,
      },
      abs
    )
  }

  // 6. Wire Cross-Module Lineage Graph (Body/Part <-> Composite <-> Character)
  for (const comp of composites) {
    const compKey = itemKey('modular_composite', comp.id)
    const compLin = ensureLineage(compKey)
    const body = bodyById.get(comp.recipe.baseBodyId)
    if (body) {
      addUniqueRef(compLin.parents, {
        module: 'modular',
        kind: 'modular_body',
        id: body.id,
        name: body.name,
        relationLabel: '使用素体',
      })
      addUniqueRef(ensureLineage(itemKey('modular_body', body.id)).children, {
        module: 'modular',
        kind: 'modular_composite',
        id: comp.id,
        name: comp.name,
        relationLabel: '融合定妆',
      })
    }
    for (const partId of Object.values(comp.recipe.equippedPartIds || {})) {
      if (!partId) continue
      const part = partById.get(partId)
      if (!part) continue
      addUniqueRef(compLin.parents, {
        module: 'modular',
        kind: 'modular_part',
        id: part.id,
        name: part.name,
        relationLabel: '穿戴装备',
      })
      addUniqueRef(ensureLineage(itemKey('modular_part', part.id)).children, {
        module: 'modular',
        kind: 'modular_composite',
        id: comp.id,
        name: comp.name,
        relationLabel: '融合定妆',
      })
    }
    if (comp.linkedProjectId) {
      const proj = projectManifests.get(comp.linkedProjectId)
      if (proj) {
        addUniqueRef(compLin.children, {
          module: 'character',
          kind: 'character_master',
          id: proj.id,
          name: proj.name,
          relationLabel: '已入角色库',
        })
        addUniqueRef(ensureLineage(itemKey('character_master', proj.id)).parents, {
          module: 'modular',
          kind: 'modular_composite',
          id: comp.id,
          name: comp.name,
          relationLabel: '源自融合定妆',
        })
      }
    }
  }

  for (const manifest of projectManifests.values()) {
    const recipe = manifest.config?.modularRecipe
    if (!recipe) continue
    const charKey = itemKey('character_master', manifest.id)
    const charLin = ensureLineage(charKey)
    if (recipe.baseBodyId) {
      const body = bodyById.get(recipe.baseBodyId)
      if (body) {
        addUniqueRef(charLin.parents, {
          module: 'modular',
          kind: 'modular_body',
          id: body.id,
          name: body.name,
          relationLabel: '使用素体',
        })
        addUniqueRef(ensureLineage(itemKey('modular_body', body.id)).children, {
          module: 'character',
          kind: 'character_master',
          id: manifest.id,
          name: manifest.name,
          relationLabel: '角色项目',
        })
      }
    }
    for (const partId of Object.values(recipe.equippedPartIds || {})) {
      if (!partId) continue
      const part = partById.get(partId)
      if (!part) continue
      addUniqueRef(charLin.parents, {
        module: 'modular',
        kind: 'modular_part',
        id: part.id,
        name: part.name,
        relationLabel: '穿戴装备',
      })
      addUniqueRef(ensureLineage(itemKey('modular_part', part.id)).children, {
        module: 'character',
        kind: 'character_master',
        id: manifest.id,
        name: manifest.name,
        relationLabel: '角色项目',
      })
    }
  }

  for (const part of parts) {
    if (!part.extractedFromProjectId) continue
    const proj = projectManifests.get(part.extractedFromProjectId)
    if (!proj) continue
    addUniqueRef(ensureLineage(itemKey('modular_part', part.id)).parents, {
      module: 'character',
      kind: 'character_master',
      id: proj.id,
      name: proj.name,
      relationLabel: '拆件自角色',
    })
    addUniqueRef(ensureLineage(itemKey('character_master', proj.id)).children, {
      module: 'modular',
      kind: 'modular_part',
      id: part.id,
      name: part.name,
      relationLabel: '拆出装备',
    })
  }

  // Attach computed lineage to every item, then apply optional stylePack filter
  for (const item of allItems) {
    const key = itemKey(item.kind, item.id, item.parentId)
    item.lineage = lineageByKey.get(key) || { parents: [], children: [] }
  }

  const items = filterId ? allItems.filter((i) => i.stylePackId === filterId) : allItems

  const counts = {
    character: items.filter((i) => i.module === 'character').length,
    modular: items.filter((i) => i.module === 'modular').length,
    scene: items.filter((i) => i.module === 'scene').length,
    prop: items.filter((i) => i.module === 'prop').length,
    ui: items.filter((i) => i.module === 'ui').length,
    total: items.length,
  }

  return {
    response: { stylePackId: filterId, items, orphanProjects, counts },
    filePathByKey,
    allItemsByKey,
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

  router.get('/api/bundle/audit-sheet/:scopeKey', (req, res) => {
    const absPath = resolveBundleAuditSheetPath(req.params.scopeKey)
    if (!absPath) {
      res.status(404).json({ error: '暂未保存该画风包的巡检总览图' })
      return
    }
    res.sendFile(absPath, {
      dotfiles: 'allow',
      maxAge: '1h',
      headers: { 'Content-Type': 'image/png' },
    })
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
            const key = itemKey(candidate.kind, candidate.id, candidate.parentId)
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
        const abs = filePathByKey.get(itemKey(item.kind, item.id, item.parentId))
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

      // Persist contact sheet PNG to disk so reload never loses the visual grid
      const scopeKey = stylePackId?.trim() || '__all__'
      if (audit.contactSheetDataUrl) {
        const sheetBuf = decodeBase64DataUrl(audit.contactSheetDataUrl)
        audit.contactSheetUrl = saveBundleAuditSheetPng(scopeKey, sheetBuf)
      }

      const { contactSheetDataUrl: _omitSheet, ...persistedAudit } = audit
      updateStudioConfig({
        lastBundleAudit: persistedAudit,
        styleProfiles: {
          [scopeKey]: {
            lastBundleAudit: persistedAudit,
          },
        },
      })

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
    const { assetKind, assetId, parentId, targetSize = '2K' } = (req.body || {}) as {
      assetKind?: UpscalableAssetKind
      assetId?: string
      parentId?: string
      targetSize?: AssetUpscaleTargetSize
    }
    const validTargets: readonly AssetUpscaleTargetSize[] = [
      '2K',
      '4K',
      '8K',
      'pixel_2x',
      'pixel_4x',
    ]
    const safeTarget: AssetUpscaleTargetSize = validTargets.includes(targetSize)
      ? targetSize
      : '2K'
    const startedAt = logApiStart(
      'POST /api/assets/upscale',
      `kind=${assetKind || '?'}, id=${assetId || '?'}, target=${safeTarget}`
    )
    try {
      if (!assetKind || !assetId) {
        res.status(400).json({ error: '缺少待超分的资产类型或 ID。' })
        return
      }

      const { allItemsByKey } = collectBundleInventory(null)
      const invItem = allItemsByKey.get(itemKey(assetKind, assetId, parentId))
      const isPixelStyle = Boolean(invItem?.isPixelStyle)
      if (isPixelStyle && safeTarget !== 'pixel_2x' && safeTarget !== 'pixel_4x') {
        res.status(400).json({
          error:
            '像素画资产已自动启用防糊化护栏：禁止使用 AI 2K/4K/8K 超分，请改用本地 2× / 4× 整数倍无损放大（$0）。',
        })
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
      } else if (assetKind === 'modular_composite') {
        sourceDataUrl = readCompositeDataUrl(assetId)
      } else if (assetKind === 'scene_master' || assetKind === 'scene_tile') {
        const scene = loadScene(assetId)
        const rel = assetKind === 'scene_master' ? scene?.masterFile : scene?.tileFile
        if (scene && rel) {
          sourceDataUrl = readSceneAssetDataUrl(scene.id, rel)
        }
      } else if (assetKind === 'scene_prop' && parentId) {
        const scene = loadScene(parentId)
        const sp = scene?.props.find((p) => p.id === assetId)
        if (scene && sp) {
          sourceDataUrl = readSceneAssetDataUrl(scene.id, sp.file)
        }
      } else if (assetKind === 'prop') {
        sourceDataUrl = propStore.readBaseImageDataUrl(assetId)
      } else if (assetKind === 'prop_variant' && parentId) {
        const prop = propStore.loadProp(parentId)
        const variant = prop?.variants.find((v) => v.id === assetId)
        const full = prop && variant ? propStore.resolveAssetPath(prop.id, variant.file) : null
        if (full && fs.existsSync(full)) {
          sourceDataUrl = `data:image/png;base64,${fs.readFileSync(full).toString('base64')}`
        }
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
        isPixelStyle,
      })

      const snapLabel =
        upscaled.mode === 'pixel_nearest'
          ? `像素整数倍无损放大 (${safeTarget === 'pixel_4x' ? '4×' : '2×'})`
          : `Nano Banana 3 原生超分 (${safeTarget})`

      let updatedImageUrl = ''
      if (assetKind === 'character_master') {
        const proj = saveProjectMaster(assetId, {
          imageDataUrl: upscaled.imageDataUrl,
          label: snapLabel,
        })
        const ver = encodeURIComponent(proj.updatedAt)
        updatedImageUrl = `/api/projects/${encodeURIComponent(proj.id)}/asset/master.png?v=${ver}`
      } else if (assetKind === 'modular_body') {
        const body = replaceBodyImage(assetId, upscaled.imageDataUrl, `${snapLabel} 前留档`)
        updatedImageUrl = body.imageUrl || ''
      } else if (assetKind === 'modular_part') {
        const part = replacePartImage(assetId, upscaled.imageDataUrl, `${snapLabel} 前留档`)
        updatedImageUrl = part.imageUrl || ''
      } else if (assetKind === 'modular_composite') {
        const comp = replaceCompositeImage(assetId, upscaled.imageDataUrl, `${snapLabel} 前留档`)
        updatedImageUrl = comp.imageUrl || ''
      } else if (assetKind === 'scene_master') {
        const scene = saveSceneMaster(assetId, upscaled.imageDataUrl)
        updatedImageUrl = scene.masterUrl || ''
      } else if (assetKind === 'scene_tile') {
        const scene = saveSceneTile(assetId, upscaled.imageDataUrl)
        updatedImageUrl = scene.tileUrl || ''
      } else if (assetKind === 'scene_prop' && parentId) {
        const scene = replaceScenePropImage(
          parentId,
          assetId,
          upscaled.imageDataUrl,
          `${snapLabel} 前留档`
        )
        updatedImageUrl = scene.props.find((p) => p.id === assetId)?.imageUrl || ''
      } else if (assetKind === 'prop') {
        const prop = propStore.replacePropImage(
          assetId,
          upscaled.imageDataUrl,
          `${snapLabel} 前留档`
        )
        updatedImageUrl = prop.imageUrl || ''
      } else if (assetKind === 'prop_variant' && parentId) {
        const prop = propStore.replaceVariantImage(
          parentId,
          assetId,
          upscaled.imageDataUrl,
          `${snapLabel} 前留档`
        )
        updatedImageUrl = prop.variants.find((v) => v.id === assetId)?.imageUrl || ''
      } else if (assetKind === 'ui') {
        const ui = uiStore.replaceUiImage(
          assetId,
          upscaled.imageDataUrl,
          `${snapLabel} 前留档`
        )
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
        mode: upscaled.mode,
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

  router.post('/api/assets/manage', (req, res) => {
    try {
      const { action, assetKind, assetId, parentId, name, stylePackId, force } = (req.body || {}) as {
        action?: AssetManageAction
        assetKind?: UpscalableAssetKind
        assetId?: string
        parentId?: string
        name?: string
        stylePackId?: string | null
        force?: boolean
      }
      if (!action) {
        res.status(400).json({ error: '缺少资产管理操作类型' })
        return
      }

      if (action === 'cleanup_orphans') {
        const { response } = collectBundleInventory(null)
        let deletedCount = 0
        for (const orphan of response.orphanProjects) {
          if (deleteProject(orphan.id)) deletedCount++
        }
        const out: AssetManageResult = {
          ok: true,
          action,
          deletedCount,
          message:
            deletedCount > 0
              ? `已清理 ${deletedCount} 个无定妆空壳角色草稿。`
              : '当前没有需要清理的空壳角色草稿。',
        }
        res.json(out)
        return
      }

      if (!assetKind || !assetId) {
        res.status(400).json({ error: '缺少目标资产类型或 ID' })
        return
      }

      if (action === 'rename') {
        const trimmed = (name || '').trim()
        if (!trimmed) {
          res.status(400).json({ error: '新名称不能为空' })
          return
        }
        if (assetKind === 'character_master') {
          updateProjectMetadata(assetId, { name: trimmed })
        } else if (assetKind === 'modular_body') {
          updateBaseBody(assetId, { name: trimmed })
        } else if (assetKind === 'modular_part') {
          updateEquipmentPart(assetId, { name: trimmed })
        } else if (assetKind === 'modular_composite') {
          updateComposite(assetId, { name: trimmed })
        } else if (assetKind === 'scene_master' || assetKind === 'scene_tile') {
          updateScene(assetId, { name: trimmed })
        } else if (assetKind === 'scene_prop' && parentId) {
          renameSceneProp(parentId, assetId, trimmed)
        } else if (assetKind === 'prop') {
          propStore.updateProp(assetId, { name: trimmed })
        } else if (assetKind === 'ui') {
          uiStore.updateUiAsset(assetId, { name: trimmed })
        } else {
          res.status(400).json({ error: '该资产类型暂不支持直接重命名' })
          return
        }
        const out: AssetManageResult = { ok: true, action, message: `已重命名为「${trimmed}」。` }
        res.json(out)
        return
      }

      if (action === 'rebind_style') {
        const targetStyleId = stylePackId?.trim() ? stylePackId.trim() : null
        if (assetKind === 'character_master') {
          const manifest = loadProject(assetId)
          if (!manifest) throw new Error('角色项目不存在')
          updateProjectMetadata(assetId, {
            config: { ...manifest.config, stylePackId: targetStyleId },
          })
        } else if (assetKind === 'modular_body') {
          updateBaseBody(assetId, { stylePackId: targetStyleId })
        } else if (assetKind === 'modular_part') {
          updateEquipmentPart(assetId, { stylePackId: targetStyleId })
        } else if (assetKind === 'modular_composite') {
          updateComposite(assetId, { stylePackId: targetStyleId })
        } else if (assetKind === 'scene_master' || assetKind === 'scene_tile' || assetKind === 'scene_prop') {
          const targetSceneId = assetKind === 'scene_prop' ? parentId || assetId : assetId
          updateScene(targetSceneId, { stylePackId: targetStyleId })
        } else if (assetKind === 'prop' || assetKind === 'prop_variant') {
          const targetPropId = assetKind === 'prop_variant' ? parentId || assetId : assetId
          propStore.updateProp(targetPropId, { stylePackId: targetStyleId })
        } else if (assetKind === 'ui') {
          uiStore.updateUiAsset(assetId, { stylePackId: targetStyleId })
        }
        const packName = targetStyleId ? loadStylePack(targetStyleId)?.name || targetStyleId : '未绑定画风包'
        const out: AssetManageResult = {
          ok: true,
          action,
          message: `已重新归属到画风包「${packName}」。`,
        }
        res.json(out)
        return
      }

      if (action === 'restore_latest_snapshot') {
        let restored = false
        if (assetKind === 'character_master') {
          const manifest = loadProject(assetId)
          const latestMaster = manifest?.history.find((h) => h.kind === 'master')
          if (latestMaster) {
            restoreHistorySnapshot(assetId, latestMaster.id)
            restored = true
          }
        } else if (assetKind === 'modular_body') {
          restored = restoreModularSnapshot('bodies', assetId)
        } else if (assetKind === 'modular_part') {
          restored = restoreModularSnapshot('parts', assetId)
        } else if (assetKind === 'modular_composite') {
          restored = restoreModularSnapshot('composites', assetId)
        } else if (assetKind === 'scene_master') {
          restored = Boolean(restoreSceneSnapshot(assetId, 'master.png'))
        } else if (assetKind === 'scene_tile') {
          restored = Boolean(restoreSceneSnapshot(assetId, 'tile.png'))
        } else if (assetKind === 'scene_prop' && parentId) {
          const scene = loadScene(parentId)
          const sp = scene?.props.find((p) => p.id === assetId)
          if (sp) restored = Boolean(restoreSceneSnapshot(parentId, sp.file))
        } else if (assetKind === 'prop') {
          restored = Boolean(propStore.restorePropSnapshot(assetId, 'base.png'))
        } else if (assetKind === 'prop_variant' && parentId) {
          const prop = propStore.loadProp(parentId)
          const variant = prop?.variants.find((v) => v.id === assetId)
          if (variant) restored = Boolean(propStore.restorePropSnapshot(parentId, variant.file))
        } else if (assetKind === 'ui') {
          restored = Boolean(uiStore.restoreUiSnapshot(assetId))
        }
        if (!restored) {
          res.status(400).json({ error: '该资产暂无可撤回的历史留档版本。' })
          return
        }
        const out: AssetManageResult = {
          ok: true,
          action,
          message: '已恢复到上一版历史快照（覆盖图已自动替换）。',
        }
        res.json(out)
        return
      }

      if (action === 'delete') {
        const { allItemsByKey } = collectBundleInventory(null)
        const target = allItemsByKey.get(itemKey(assetKind, assetId, parentId))
        const children = target?.lineage?.children || []
        if (children.length > 0 && !force) {
          const out: AssetManageResult = {
            ok: false,
            action,
            blockedByReferences: children,
            message: `安全拦截：该资产正被 ${children.length} 个下游产物引用（${children.map((c) => c.name).slice(0, 3).join('、')}），请确认是否强制删除。`,
          }
          res.json(out)
          return
        }

        if (assetKind === 'character_master') {
          deleteProject(assetId)
        } else if (assetKind === 'modular_body') {
          deleteBaseBody(assetId)
        } else if (assetKind === 'modular_part') {
          deleteEquipmentPart(assetId)
        } else if (assetKind === 'modular_composite') {
          deleteComposite(assetId)
        } else if (assetKind === 'scene_master' || assetKind === 'scene_tile') {
          deleteScene(assetId)
        } else if (assetKind === 'scene_prop' && parentId) {
          deleteSceneProp(parentId, assetId)
        } else if (assetKind === 'prop') {
          propStore.deleteProp(assetId)
        } else if (assetKind === 'prop_variant' && parentId) {
          propStore.deleteVariant(parentId, assetId)
        } else if (assetKind === 'ui') {
          uiStore.deleteUiAsset(assetId)
        }
        const out: AssetManageResult = {
          ok: true,
          action,
          deletedCount: 1,
          message: `已永久删除「${target?.name || assetId}」。`,
        }
        res.json(out)
        return
      }

      res.status(400).json({ error: `不支持的管理操作：${String(action)}` })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return router
}
