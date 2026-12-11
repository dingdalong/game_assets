import fs from 'node:fs'
import { Router } from 'express'
import { getModelSettings } from '../config.js'
import {
  auditCrossAssetBundle,
  inspectPngFileMetrics,
  upscaleImageWithNanoBanana3,
} from '../services/bundleDirector.js'
import { updateGameProject } from '../storage/gameProjectStore.js'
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
  type UpscalableAssetKind,
} from '../../shared/types.js'
import {
  logApiDone,
  logApiError,
  logApiStart,
  requireGameContext,
  type ResolvedGameContext,
} from './routeUtils.js'
import {
  assertLegacyJobNotAborted,
  resolveLegacyGameScope,
  withLegacyJob,
} from '../jobs/legacyJobAdapter.js'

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

function collectBundleInventory(ctx: ResolvedGameContext): {
  response: BundleInventoryResponse
  filePathByKey: Map<string, string>
  allItemsByKey: Map<string, BundleAssetInventoryItem>
} {
  const { game, stylePack, stores } = ctx
  const isPixelStyle = stylePack.fusion.artRoute === 'pixel'
  const allItems: BundleAssetInventoryItem[] = []
  const filePathByKey = new Map<string, string>()
  const allItemsByKey = new Map<string, BundleAssetInventoryItem>()
  const lineageByKey = new Map<string, AssetLineageSummary>()
  const orphanProjects: OrphanCharacterProjectInfo[] = []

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
    addUniqueRef(lin.parents, {
      module: 'style',
      kind: 'style_pack',
      id: stylePack.id,
      name: stylePack.name,
      relationLabel: '项目风格',
    })
  }

  // 1. Characters + empty draft detection inside this game
  const projectManifests = new Map<
    string,
    NonNullable<ReturnType<typeof stores.characters.loadProject>>
  >()
  for (const proj of stores.characters.listProjects()) {
    const manifest = stores.characters.loadProject(proj.id)
    if (!manifest) continue
    projectManifests.set(proj.id, manifest)

    const anchorCount = Object.keys(manifest.assets.anchors || {}).length
    const resolved = stores.characters.resolveProjectAssetFile(proj.id, 'master.png')
    if (!manifest.assets.hasMaster || !resolved || !fs.existsSync(resolved.absPath)) {
      if (anchorCount === 0) {
        orphanProjects.push({
          id: proj.id,
          name: proj.name,
          reason: '缺少正面定妆图且无任何 8 向锚点',
          updatedAt: proj.updatedAt,
        })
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
        stylePackId: stylePack.id,
        isPixelStyle,
        imageUrl:
          proj.masterUrl ||
          proj.previewUrl ||
          `/api/projects/${encodeURIComponent(proj.id)}/asset/master.png?gameId=${encodeURIComponent(game.id)}`,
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
  const bodies = stores.modular.listBaseBodies()
  const bodyById = new Map(bodies.map((b) => [b.id, b]))
  for (const body of bodies) {
    const abs = stores.modular.resolveModularAssetPath('bodies', body.id, body.imageFile)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'modular_body',
        module: 'modular',
        id: body.id,
        name: body.name,
        categoryLabel: '标准体模',
        stylePackId: stylePack.id,
        isPixelStyle,
        imageUrl:
          body.imageUrl ||
          `/api/modular/asset/bodies/${encodeURIComponent(body.id)}/${body.imageFile}?gameId=${encodeURIComponent(game.id)}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: stores.modular.countModularSnapshots('bodies', body.id),
        updatedAt: body.updatedAt,
      },
      abs
    )
  }

  const parts = stores.modular.listEquipmentParts()
  const partById = new Map(parts.map((p) => [p.id, p]))
  for (const part of parts) {
    const abs = stores.modular.resolveModularAssetPath('parts', part.id, part.imageFile)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'modular_part',
        module: 'modular',
        id: part.id,
        name: part.name,
        categoryLabel: getModularPartSlotMeta(part.slot)?.label || '装备散件',
        stylePackId: stylePack.id,
        isPixelStyle,
        imageUrl:
          part.imageUrl ||
          `/api/modular/asset/parts/${encodeURIComponent(part.id)}/${part.imageFile}?gameId=${encodeURIComponent(game.id)}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: stores.modular.countModularSnapshots('parts', part.id),
        updatedAt: part.updatedAt,
      },
      abs
    )
  }

  const composites = stores.modular.listComposites()
  for (const comp of composites) {
    const abs = stores.modular.resolveModularAssetPath('composites', comp.id, comp.imageFile)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'modular_composite',
        module: 'modular',
        id: comp.id,
        name: comp.name,
        categoryLabel: comp.mode === 'swap_slot' ? '局部换装定妆' : '融合定妆留档',
        stylePackId: stylePack.id,
        isPixelStyle,
        imageUrl:
          comp.imageUrl ||
          `/api/modular/asset/composites/${encodeURIComponent(comp.id)}/${comp.imageFile}?gameId=${encodeURIComponent(game.id)}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: stores.modular.countModularSnapshots('composites', comp.id),
        updatedAt: comp.updatedAt,
      },
      abs
    )
  }

  // 3. Scenes (Master + Seamless Tile + Extracted Scene Props)
  for (const sSum of stores.scenes.listScenes()) {
    const scene = stores.scenes.loadScene(sSum.id)
    if (!scene) continue
    if (scene.masterFile && scene.masterUrl) {
      const abs = stores.scenes.resolveSceneAssetPath(scene.id, scene.masterFile)
      if (abs && fs.existsSync(abs)) {
        const m = inspectPngFileMetrics(abs)
        registerItem(
          {
            kind: 'scene_master',
            module: 'scene',
            id: scene.id,
            name: `${scene.name} · 主场景`,
            categoryLabel: `场景定调 (${scene.aspectRatio})`,
            stylePackId: stylePack.id,
            isPixelStyle,
            imageUrl: scene.masterUrl,
            width: m.width,
            height: m.height,
            hasAlphaBorder: m.hasAlphaBorder,
            historyCount: stores.scenes.countSceneSnapshots(scene.id, scene.masterFile),
            updatedAt: scene.updatedAt,
          },
          abs
        )
      }
    }
    if (scene.tileFile && scene.tileUrl) {
      const abs = stores.scenes.resolveSceneAssetPath(scene.id, scene.tileFile)
      if (abs && fs.existsSync(abs)) {
        const m = inspectPngFileMetrics(abs)
        registerItem(
          {
            kind: 'scene_tile',
            module: 'scene',
            id: scene.id,
            name: `${scene.name} · 无缝地砖`,
            categoryLabel: '无缝地砖',
            stylePackId: stylePack.id,
            isPixelStyle,
            imageUrl: scene.tileUrl,
            width: m.width,
            height: m.height,
            hasAlphaBorder: m.hasAlphaBorder,
            historyCount: stores.scenes.countSceneSnapshots(scene.id, scene.tileFile),
            updatedAt: scene.updatedAt,
          },
          abs
        )
      }
    }
    for (const sp of scene.props || []) {
      if (!sp.imageUrl) continue
      const abs = stores.scenes.resolveSceneAssetPath(scene.id, sp.file)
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
          stylePackId: stylePack.id,
          isPixelStyle,
          imageUrl: sp.imageUrl,
          width: m.width,
          height: m.height,
          hasAlphaBorder: m.hasAlphaBorder,
          historyCount: stores.scenes.countSceneSnapshots(scene.id, sp.file),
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
  for (const prop of stores.props.listProps()) {
    const abs = stores.props.resolveAssetPath(prop.id, prop.file)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'prop',
        module: 'prop',
        id: prop.id,
        name: prop.name,
        categoryLabel: PROP_ICON_CATEGORY_META[prop.category]?.shortLabel || '道具/图标',
        stylePackId: stylePack.id,
        isPixelStyle,
        imageUrl:
          prop.imageUrl ||
          `/api/props/${encodeURIComponent(prop.id)}/asset/${prop.file}?gameId=${encodeURIComponent(game.id)}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        historyCount: stores.props.countPropSnapshots(prop.id, prop.file),
        updatedAt: prop.updatedAt,
      },
      abs
    )
    for (const variant of prop.variants || []) {
      const vAbs = stores.props.resolveAssetPath(prop.id, variant.file)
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
          stylePackId: stylePack.id,
          isPixelStyle,
          imageUrl:
            variant.imageUrl ||
            `/api/props/${encodeURIComponent(prop.id)}/asset/${variant.file}?gameId=${encodeURIComponent(game.id)}`,
          width: vm.width,
          height: vm.height,
          hasAlphaBorder: vm.hasAlphaBorder,
          historyCount: stores.props.countPropSnapshots(prop.id, variant.file),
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
  for (const ui of stores.ui.listUiAssets()) {
    const abs = stores.ui.resolveAssetPath(ui.id, ui.file)
    if (!abs || !fs.existsSync(abs)) continue
    const m = inspectPngFileMetrics(abs)
    registerItem(
      {
        kind: 'ui',
        module: 'ui',
        id: ui.id,
        name: ui.name,
        categoryLabel: UI_CATEGORY_META[ui.category]?.shortLabel || 'UI 组件',
        stylePackId: stylePack.id,
        isPixelStyle,
        imageUrl:
          ui.imageUrl ||
          `/api/ui-assets/${encodeURIComponent(ui.id)}/asset/${ui.file}?gameId=${encodeURIComponent(game.id)}`,
        width: m.width,
        height: m.height,
        hasAlphaBorder: m.hasAlphaBorder,
        hasSvg: Boolean(ui.svgUrl),
        historyCount: stores.ui.countUiSnapshots(ui.id),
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
          relationLabel: '角色资产',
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
        relationLabel: '角色资产',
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

  for (const item of allItems) {
    const key = itemKey(item.kind, item.id, item.parentId)
    item.lineage = lineageByKey.get(key) || { parents: [], children: [] }
  }

  const counts = {
    character: allItems.filter((i) => i.module === 'character').length,
    modular: allItems.filter((i) => i.module === 'modular').length,
    scene: allItems.filter((i) => i.module === 'scene').length,
    prop: allItems.filter((i) => i.module === 'prop').length,
    ui: allItems.filter((i) => i.module === 'ui').length,
    total: allItems.length,
  }

  return {
    response: { stylePackId: stylePack.id, items: allItems, orphanProjects, counts },
    filePathByKey,
    allItemsByKey,
  }
}

export function createBundleRouter(): Router {
  const router = Router()

  router.get('/api/bundle/inventory', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const { response } = collectBundleInventory(ctx)
    res.json(response)
  })

  router.get('/api/bundle/audit-sheet/:scopeKey', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    const absPath = ctx.stores.characters.resolveBundleAuditSheetPath(req.params.scopeKey)
    if (!absPath) {
      res.status(404).json({ error: '暂未保存当前游戏项目的巡检总览图' })
      return
    }
    res.sendFile(absPath, {
      dotfiles: 'allow',
      maxAge: '1h',
      headers: { 'Content-Type': 'image/png' },
    })
  })

  router.post(
    '/api/bundle/audit',
    withLegacyJob(
      {
        kind: 'legacy.bundle.audit',
        resolveScope: resolveLegacyGameScope,
        title: '跨资产整包风格巡检',
        target: { workshop: 'bundle' },
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
        const startedAt = logApiStart('POST /api/bundle/audit', ctx.game.id)
        try {
          const { models } = (req.body || {}) as { models?: Partial<ModelSettings> }
          const { response, filePathByKey } = collectBundleInventory(ctx)
          if (response.items.length === 0) {
            res.status(400).json({ error: '当前游戏项目暂无可巡检的本地资产，请先在任意工坊生成资产。' })
            return
          }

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

          const styleAnchorBuffer = ctx.styleContext.anchorDataUrl
            ? decodeBase64DataUrl(ctx.styleContext.anchorDataUrl)
            : null

          const settings = { ...getModelSettings(), ...(models || {}) }
          const { audit, estimatedCostUsd } = await auditCrossAssetBundle({
            stylePack: ctx.stylePack,
            styleAnchorBuffer,
            assets: assetsWithBuffers,
            settings,
          })

          assertLegacyJobNotAborted()

          if (audit.contactSheetDataUrl) {
            const sheetBuf = decodeBase64DataUrl(audit.contactSheetDataUrl)
            audit.contactSheetUrl = ctx.stores.characters.saveBundleAuditSheetPng(ctx.game.id, sheetBuf)
          }

          const { contactSheetDataUrl: _omitSheet, ...persistedAudit } = audit
          updateGameProject(ctx.game.id, { lastBundleAudit: persistedAudit })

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
      }
    )
  )

  router.post(
    '/api/assets/upscale',
    withLegacyJob(
      {
        kind: 'legacy.bundle.upscale',
        resolveScope: resolveLegacyGameScope,
        title: (req) => `资产超分（${String(req.body?.targetSize || '2K')}）`,
        target: { workshop: 'bundle' },
        summarizeInput: (req) => ({
          assetKind: req.body?.assetKind,
          assetId: req.body?.assetId,
          targetSize: req.body?.targetSize,
        }),
      },
      async (req, res) => {
        const ctx = requireGameContext(req, res)
        if (!ctx) return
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
          : ctx.capabilities.upscaleMode === 'pixel_nearest'
            ? 'pixel_2x'
            : '2K'
        const startedAt = logApiStart(
          'POST /api/assets/upscale',
          `${ctx.game.id}, kind=${assetKind || '?'}, id=${assetId || '?'}, target=${safeTarget}`
        )
        try {
          if (!assetKind || !assetId) {
            res.status(400).json({ error: '缺少待超分的资产类型或 ID。' })
            return
          }

          const isPixelRoute = ctx.capabilities.upscaleMode === 'pixel_nearest'
          if (isPixelRoute && safeTarget !== 'pixel_2x' && safeTarget !== 'pixel_4x') {
            res.status(400).json({
              error:
                '当前项目风格为像素艺术路线：禁止使用 AI 2K/4K/8K 超分，请使用本地 2× / 4× 整数倍无损放大（$0）。',
            })
            return
          }
          if (!isPixelRoute && (safeTarget === 'pixel_2x' || safeTarget === 'pixel_4x')) {
            res.status(400).json({
              error: '当前项目风格为高清 2D 路线，请使用 AI 2K / 4K / 8K 超分。',
            })
            return
          }

          const { stores } = ctx
          let sourceDataUrl: string | null = null
          if (assetKind === 'character_master') {
            const resolved = stores.characters.resolveProjectAssetFile(assetId, 'master.png')
            if (resolved && fs.existsSync(resolved.absPath)) {
              sourceDataUrl = `data:image/png;base64,${fs.readFileSync(resolved.absPath).toString('base64')}`
            }
          } else if (assetKind === 'modular_body') {
            sourceDataUrl = stores.modular.readBaseBodyDataUrl(assetId)
          } else if (assetKind === 'modular_part') {
            sourceDataUrl = stores.modular.readEquipmentPartDataUrl(assetId)
          } else if (assetKind === 'modular_composite') {
            sourceDataUrl = stores.modular.readCompositeDataUrl(assetId)
          } else if (assetKind === 'scene_master' || assetKind === 'scene_tile') {
            const scene = stores.scenes.loadScene(assetId)
            const rel = assetKind === 'scene_master' ? scene?.masterFile : scene?.tileFile
            if (scene && rel) {
              sourceDataUrl = stores.scenes.readSceneAssetDataUrl(scene.id, rel)
            }
          } else if (assetKind === 'scene_prop' && parentId) {
            const scene = stores.scenes.loadScene(parentId)
            const sp = scene?.props.find((p) => p.id === assetId)
            if (scene && sp) {
              sourceDataUrl = stores.scenes.readSceneAssetDataUrl(scene.id, sp.file)
            }
          } else if (assetKind === 'prop') {
            sourceDataUrl = stores.props.readBaseImageDataUrl(assetId)
          } else if (assetKind === 'prop_variant' && parentId) {
            const prop = stores.props.loadProp(parentId)
            const variant = prop?.variants.find((v) => v.id === assetId)
            const full = prop && variant ? stores.props.resolveAssetPath(prop.id, variant.file) : null
            if (full && fs.existsSync(full)) {
              sourceDataUrl = `data:image/png;base64,${fs.readFileSync(full).toString('base64')}`
            }
          } else if (assetKind === 'ui') {
            sourceDataUrl = stores.ui.readBaseImageDataUrl(assetId)
          }

          if (!sourceDataUrl) {
            res.status(404).json({ error: '未找到对应的源资产图片，无法执行超分。' })
            return
          }

          const upscaled = await upscaleImageWithNanoBanana3({
            imageDataUrl: sourceDataUrl,
            targetSize: safeTarget,
            isPixelStyle: isPixelRoute,
          })

          assertLegacyJobNotAborted()

          const snapLabel =
            upscaled.mode === 'pixel_nearest'
              ? `像素整数倍无损放大 (${safeTarget === 'pixel_4x' ? '4×' : '2×'})`
              : `Nano Banana 3 原生超分 (${safeTarget})`

          let updatedImageUrl = ''
          if (assetKind === 'character_master') {
            const proj = stores.characters.saveProjectMaster(assetId, {
              imageDataUrl: upscaled.imageDataUrl,
              label: snapLabel,
            })
            const ver = encodeURIComponent(proj.updatedAt)
            updatedImageUrl = `/api/projects/${encodeURIComponent(proj.id)}/asset/master.png?gameId=${encodeURIComponent(ctx.game.id)}&v=${ver}`
          } else if (assetKind === 'modular_body') {
            const body = stores.modular.replaceBodyImage(
              assetId,
              upscaled.imageDataUrl,
              `${snapLabel} 前留档`
            )
            updatedImageUrl = body.imageUrl || ''
          } else if (assetKind === 'modular_part') {
            const part = stores.modular.replacePartImage(
              assetId,
              upscaled.imageDataUrl,
              `${snapLabel} 前留档`
            )
            updatedImageUrl = part.imageUrl || ''
          } else if (assetKind === 'modular_composite') {
            const comp = stores.modular.replaceCompositeImage(
              assetId,
              upscaled.imageDataUrl,
              `${snapLabel} 前留档`
            )
            updatedImageUrl = comp.imageUrl || ''
          } else if (assetKind === 'scene_master') {
            const scene = stores.scenes.saveSceneMaster(assetId, upscaled.imageDataUrl)
            updatedImageUrl = scene.masterUrl || ''
          } else if (assetKind === 'scene_tile') {
            const scene = stores.scenes.saveSceneTile(assetId, upscaled.imageDataUrl)
            updatedImageUrl = scene.tileUrl || ''
          } else if (assetKind === 'scene_prop' && parentId) {
            const scene = stores.scenes.replaceScenePropImage(
              parentId,
              assetId,
              upscaled.imageDataUrl,
              `${snapLabel} 前留档`
            )
            updatedImageUrl = scene.props.find((p) => p.id === assetId)?.imageUrl || ''
          } else if (assetKind === 'prop') {
            const prop = stores.props.replacePropImage(
              assetId,
              upscaled.imageDataUrl,
              `${snapLabel} 前留档`
            )
            updatedImageUrl = prop.imageUrl || ''
          } else if (assetKind === 'prop_variant' && parentId) {
            const prop = stores.props.replaceVariantImage(
              parentId,
              assetId,
              upscaled.imageDataUrl,
              `${snapLabel} 前留档`
            )
            updatedImageUrl = prop.variants.find((v) => v.id === assetId)?.imageUrl || ''
          } else if (assetKind === 'ui') {
            const ui = stores.ui.replaceUiImage(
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
      }
    )
  )

  router.post('/api/assets/manage', (req, res) => {
    const ctx = requireGameContext(req, res)
    if (!ctx) return
    try {
      const { action, assetKind, assetId, parentId, name, force } = (req.body || {}) as {
        action?: AssetManageAction
        assetKind?: UpscalableAssetKind
        assetId?: string
        parentId?: string
        name?: string
        force?: boolean
      }
      if (!action) {
        res.status(400).json({ error: '缺少资产管理操作类型' })
        return
      }

      const { stores } = ctx

      if (action === 'cleanup_orphans') {
        const { response } = collectBundleInventory(ctx)
        let deletedCount = 0
        for (const orphan of response.orphanProjects) {
          if (stores.characters.deleteProject(orphan.id)) deletedCount++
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

      if (action === 'rebind_style') {
        res.status(400).json({
          error: '游戏项目已统一锁定风格，不支持单独改绑某一项资产的风格包。',
        })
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
          stores.characters.updateProjectMetadata(assetId, { name: trimmed })
        } else if (assetKind === 'modular_body') {
          stores.modular.updateBaseBody(assetId, { name: trimmed })
        } else if (assetKind === 'modular_part') {
          stores.modular.updateEquipmentPart(assetId, { name: trimmed })
        } else if (assetKind === 'modular_composite') {
          stores.modular.updateComposite(assetId, { name: trimmed })
        } else if (assetKind === 'scene_master' || assetKind === 'scene_tile') {
          stores.scenes.updateScene(assetId, { name: trimmed })
        } else if (assetKind === 'scene_prop' && parentId) {
          stores.scenes.renameSceneProp(parentId, assetId, trimmed)
        } else if (assetKind === 'prop') {
          stores.props.updateProp(assetId, { name: trimmed })
        } else if (assetKind === 'ui') {
          stores.ui.updateUiAsset(assetId, { name: trimmed })
        } else {
          res.status(400).json({ error: '该资产类型暂不支持直接重命名' })
          return
        }
        const out: AssetManageResult = { ok: true, action, message: `已重命名为「${trimmed}」。` }
        res.json(out)
        return
      }

      if (action === 'restore_latest_snapshot') {
        let restored = false
        if (assetKind === 'character_master') {
          const manifest = stores.characters.loadProject(assetId)
          const latestMaster = manifest?.history.find((h) => h.kind === 'master')
          if (latestMaster) {
            stores.characters.restoreHistorySnapshot(assetId, latestMaster.id)
            restored = true
          }
        } else if (assetKind === 'modular_body') {
          restored = stores.modular.restoreModularSnapshot('bodies', assetId)
        } else if (assetKind === 'modular_part') {
          restored = stores.modular.restoreModularSnapshot('parts', assetId)
        } else if (assetKind === 'modular_composite') {
          restored = stores.modular.restoreModularSnapshot('composites', assetId)
        } else if (assetKind === 'scene_master') {
          restored = Boolean(stores.scenes.restoreSceneSnapshot(assetId, 'master.png'))
        } else if (assetKind === 'scene_tile') {
          restored = Boolean(stores.scenes.restoreSceneSnapshot(assetId, 'tile.png'))
        } else if (assetKind === 'scene_prop' && parentId) {
          const scene = stores.scenes.loadScene(parentId)
          const sp = scene?.props.find((p) => p.id === assetId)
          if (sp) restored = Boolean(stores.scenes.restoreSceneSnapshot(parentId, sp.file))
        } else if (assetKind === 'prop') {
          restored = Boolean(stores.props.restorePropSnapshot(assetId, 'base.png'))
        } else if (assetKind === 'prop_variant' && parentId) {
          const prop = stores.props.loadProp(parentId)
          const variant = prop?.variants.find((v) => v.id === assetId)
          if (variant) restored = Boolean(stores.props.restorePropSnapshot(parentId, variant.file))
        } else if (assetKind === 'ui') {
          restored = Boolean(stores.ui.restoreUiSnapshot(assetId))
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
        const { allItemsByKey } = collectBundleInventory(ctx)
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
          stores.characters.deleteProject(assetId)
        } else if (assetKind === 'modular_body') {
          stores.modular.deleteBaseBody(assetId)
        } else if (assetKind === 'modular_part') {
          stores.modular.deleteEquipmentPart(assetId)
        } else if (assetKind === 'modular_composite') {
          stores.modular.deleteComposite(assetId)
        } else if (assetKind === 'scene_master' || assetKind === 'scene_tile') {
          stores.scenes.deleteScene(assetId)
        } else if (assetKind === 'scene_prop' && parentId) {
          stores.scenes.deleteSceneProp(parentId, assetId)
        } else if (assetKind === 'prop') {
          stores.props.deleteProp(assetId)
        } else if (assetKind === 'prop_variant' && parentId) {
          stores.props.deleteVariant(parentId, assetId)
        } else if (assetKind === 'ui') {
          stores.ui.deleteUiAsset(assetId)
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
