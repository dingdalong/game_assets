import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Request, Response } from 'express'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobScope } from '../../../shared/jobs.js'
import {
  DEFAULT_COLOR_GRADE_CONFIG,
  normalizeStyleCapabilities,
  type CharacterConfig,
  type CrossAssetStyleAudit,
  type PixelProcessConfig,
} from '../../../shared/types.js'
import { createJobEngine } from '../../jobs/jobEngine.js'
import { createBundleJobKinds } from '../../jobs/kinds/bundleJobs.js'
import { getUploadsDirForScope } from '../../routes/uploadRoutes.js'
import {
  assertUpscaleResolutionAllowed,
  inspectPngMetrics,
  type UpscaleImageOutput,
} from '../../services/bundleDirector.js'
import * as gameStoreMod from '../../storage/gameProjectStore.js'
import * as styleStoreMod from '../../storage/stylePackStore.js'
import { createBundleRouter } from '../../trpc/routers/bundle.js'
import { createCallerFactory, router } from '../../trpc/trpc.js'
import { createAssetRouter } from '../assetRoutes.js'
import {
  cleanupOrphanCharacters,
  commitUpscaledVersion,
  createGameAssetScope,
  getSummary,
  listManifest,
  removeAsset,
  renameAsset,
  resolveForUpscale,
  restorePreviousVersion,
  saveBundleAuditSheet,
} from '../registry.js'

const tmpDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTmpDir(prefix = 'pixelforge-registry-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function makePngBuffer(
  width: number,
  height: number,
  rgba: [number, number, number, number]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      png.data[idx] = rgba[0]
      png.data[idx + 1] = rgba[1]
      png.data[idx + 2] = rgba[2]
      png.data[idx + 3] = rgba[3]
    }
  }
  return PNG.sync.write(png)
}

function makePngDataUrl(
  width: number,
  height: number,
  rgba: [number, number, number, number]
): string {
  return `data:image/png;base64,${makePngBuffer(width, height, rgba).toString('base64')}`
}

function writeUploadFile(
  scope: JobScope,
  uploadId: string,
  buf: Buffer,
  gamesRootDir: string
): string {
  const uploadsDir = getUploadsDirForScope(scope, { gamesRootDir })
  fs.mkdirSync(uploadsDir, { recursive: true })
  const absPath = path.join(uploadsDir, uploadId)
  fs.writeFileSync(absPath, buf)
  return absPath
}

async function dispatchAssetGet(
  assetRouter: ReturnType<typeof createAssetRouter>,
  rawUrl: string
): Promise<{
  statusCode: number
  jsonBody?: unknown
  sentFile?: { absPath: string; options: Record<string, unknown> }
}> {
  const parsed = new URL(rawUrl, 'http://localhost')
  const query: Record<string, string> = {}
  parsed.searchParams.forEach((val, key) => {
    query[key] = val
  })

  const result: {
    statusCode: number
    jsonBody?: unknown
    sentFile?: { absPath: string; options: Record<string, unknown> }
  } = { statusCode: 200 }

  await new Promise<void>((resolve, reject) => {
    const headers: Record<string, string> = {}
    const req = {
      method: 'GET',
      url: rawUrl,
      originalUrl: rawUrl,
      path: parsed.pathname,
      query,
      headers: {},
      header: () => undefined,
    } as unknown as Request

    const res = {
      statusCode: 200,
      status(code: number) {
        result.statusCode = code
        return res
      },
      setHeader(name: string, val: string) {
        headers[name.toLowerCase()] = String(val)
        return res
      },
      getHeader(name: string) {
        return headers[name.toLowerCase()]
      },
      json(body: unknown) {
        result.jsonBody = body
        resolve()
        return res
      },
      sendFile(absPath: string, opts?: Record<string, unknown>) {
        result.sentFile = { absPath, options: opts || {} }
        resolve()
        return res
      },
    } as unknown as Response

    assetRouter(req, res, (err?: unknown) => {
      if (err) reject(err)
      else resolve()
    })
  })

  return result
}

function makeTestCharacterConfig(stylePackId: string): CharacterConfig {
  return {
    prompt: 'silver paladin with azure lance',
    style: 'anime_cel',
    perspective: 'topdown_34',
    spriteSize: 256,
    directionMode: 'mirror_5',
    actionFrameCount: 8,
    stylePackId,
  }
}

function makeTestProcessConfig(): PixelProcessConfig {
  return {
    outputMode: 'hd_smooth',
    removeBackground: true,
    chromaHex: '#00FF00',
    chromaTolerance: 58,
    despillStrength: 35,
    quantizeToGrid: false,
    targetSize: 256,
    sampleMethod: 'majority',
    lockGlobalPalette: false,
    maxColors: 32,
    alignFeetBaseline: true,
    footMarginPx: 6,
    addOutline: false,
    outlineColor: '#12121a',
  }
}

function createTestWorkspace(
  artRoute: 'hd_2d' | 'pixel' = 'hd_2d',
  options?: { allowGlobalLut?: boolean }
) {
  const baseDir = makeTmpDir()
  const gamesRootDir = path.join(baseDir, 'games')
  const stylesRootDir = path.join(baseDir, 'styles')
  fs.mkdirSync(gamesRootDir, { recursive: true })
  fs.mkdirSync(stylesRootDir, { recursive: true })

  const styleStore = styleStoreMod.createStylePackStore(stylesRootDir, { seedStarters: false })
  const stylePack = styleStore.createStylePack({
    name: artRoute === 'pixel' ? '像素测试风格' : '高清测试风格',
    status: 'locked',
    fusion: {
      artRoute,
      primaryMedium: artRoute === 'pixel' ? 'pixel_hd2d' : 'anime_cel',
      secondaryAccent: 'none',
      mediumPrimaryWeight: 80,
      primaryGenre: 'medieval_fantasy',
      secondaryGenre: 'none',
      genrePrimaryWeight: 100,
      lightingAngle: 'top_left_45',
      mood: 'vibrant_heroic',
    },
    ...(options?.allowGlobalLut !== undefined
      ? { capabilities: { allowGlobalLut: options.allowGlobalLut } }
      : {}),
  })

  const gameStore = gameStoreMod.createGameProjectStore(gamesRootDir, styleStore)
  const game = gameStore.createGameProject({
    id: 'game_bundle_test',
    name: '星耀物语',
    stylePackId: stylePack.id,
  })
  const stores = gameStore.getScopedStores(game.id)
  const scopeCtx = createGameAssetScope(game.id, gamesRootDir)
  const capabilities = normalizeStyleCapabilities(
    stylePack.fusion.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )

  return {
    baseDir,
    gamesRootDir,
    stylesRootDir,
    styleStore,
    stylePack,
    gameStore,
    game,
    stores,
    scopeCtx,
    capabilities,
  }
}

function spyGameProcedureStores(ws: ReturnType<typeof createTestWorkspace>) {
  vi.spyOn(gameStoreMod, 'loadGameProject').mockImplementation((id) =>
    ws.gameStore.loadGameProject(id)
  )
  vi.spyOn(gameStoreMod, 'getGameScopedStores').mockImplementation((id) =>
    ws.gameStore.getScopedStores(id)
  )
  vi.spyOn(gameStoreMod, 'findGamesReferencingStylePack').mockImplementation((id) =>
    ws.gameStore.findGamesReferencingStylePack(id)
  )
  vi.spyOn(gameStoreMod, 'updateGameProject').mockImplementation((id, patch) =>
    ws.gameStore.updateGameProject(id, patch)
  )
  vi.spyOn(styleStoreMod, 'loadStylePack').mockImplementation((id, findRefs) =>
    ws.styleStore.loadStylePack(id, findRefs)
  )
  vi.spyOn(styleStoreMod, 'readStyleAnchorDataUrl').mockImplementation((id, slot) =>
    ws.styleStore.readStyleAnchorDataUrl(id, slot)
  )
}

describe('Asset Registry & Bundle Hub Backend', () => {
  it('collects unified cross-workshop manifest, detects orphan drafts, and renames assets polymorphically', () => {
    const ws = createTestWorkspace('hd_2d')
    const { stores, scopeCtx, stylePack } = ws

    // 1. Character with master + 1 empty orphan draft
    const hero = stores.characters.create({
      id: 'hero_knight',
      name: '圣殿骑士',
      config: makeTestCharacterConfig(stylePack.id),
      processConfig: makeTestProcessConfig(),
      initialMasterPngBuffer: makePngBuffer(64, 64, [0, 255, 0, 255]),
      initialMasterLabel: '初版定妆',
    })
    const orphan = stores.characters.create({
      id: 'empty_draft',
      name: '空壳草稿',
      config: makeTestCharacterConfig(stylePack.id),
      processConfig: makeTestProcessConfig(),
    })

    // 2. Modular body + part
    const body = stores.modular.createBaseBody(
      {
        id: 'body_hero',
        name: '标准英雄素体',
        bodyType: 'male_standard',
        stylePackId: stylePack.id,
      },
      { pngBuffer: makePngBuffer(48, 64, [0, 0, 0, 0]) }
    )
    const helm = stores.modular.createEquipmentPart(
      {
        id: 'part_helm',
        name: '星钢头盔',
        slot: 'head',
        stylePackId: stylePack.id,
        extractedFromCharacterId: hero.id,
        extractedFromCharacterName: hero.name,
      },
      { pngBuffer: makePngBuffer(32, 32, [0, 0, 0, 0]) }
    )

    // 3. Scene master + seamless tile + extracted object
    const scene = stores.scenes.create({
      id: 'scene_plaza',
      name: '晨光广场',
      stylePackId: stylePack.id,
    })
    stores.scenes.saveMasterVersion(scene.id, {
      pngBuffer: makePngBuffer(96, 54, [40, 60, 90, 255]),
      label: '主场景初版',
    })
    stores.scenes.saveTileVersion(scene.id, {
      pngBuffer: makePngBuffer(64, 64, [80, 90, 70, 255]),
      label: '石板地砖',
    })
    const sceneObj = stores.scenes.saveExtractedObject(scene.id, {
      id: 'obj_lantern',
      name: '青铜路灯',
      prompt: 'antique bronze street lantern',
      pngBuffer: makePngBuffer(32, 48, [0, 0, 0, 0]),
    })

    // 4. Prop base + state variant
    const prop = stores.props.create({
      id: 'prop_chest',
      name: '秘银宝箱',
      category: 'world_prop',
      stylePackId: stylePack.id,
      pngBuffer: makePngBuffer(40, 40, [0, 0, 0, 0]),
    })
    const variantSaved = stores.props.saveVariantVersion(prop.id, {
      variantId: 'var_open',
      label: '打开发光态',
      prompt: 'open chest with golden glow',
      pngBuffer: makePngBuffer(40, 40, [0, 0, 0, 0]),
    })

    // 5. UI asset
    const ui = stores.ui.create({
      id: 'ui_panel',
      name: '秘银对话面板',
      category: 'panel',
      stylePackId: stylePack.id,
      pngBuffer: makePngBuffer(80, 60, [0, 0, 0, 0]),
    })

    const manifest = listManifest(scopeCtx)
    expect(manifest.counts).toEqual({
      character: 1,
      modular: 2,
      scene: 3, // master + tile + extracted object
      prop: 2, // base + variant
      ui: 1,
      total: 9,
    })
    expect(manifest.orphanCharacters).toHaveLength(1)
    expect(manifest.orphanCharacters[0].id).toBe(orphan.id)

    const charEntry = getSummary(scopeCtx, { kind: 'character', id: hero.id, slot: 'master' })
    expect(charEntry).not.toBeNull()
    expect(charEntry!.width).toBe(64)
    expect(charEntry!.height).toBe(64)
    expect(charEntry!.versionCount).toBe(1)
    expect(charEntry!.canRestorePrevious).toBe(false)
    expect(charEntry!.downstreamCount).toBe(1) // helm extracted_from hero
    expect(charEntry!.downstreamRefs[0].ref).toEqual({ kind: 'modular', id: helm.id })
    expect(charEntry!.href).toBe(`/g/${ws.game.id}/character/${hero.id}/master`)

    // Polymorphic rename across all 5 workshops (including scene extracted object)
    renameAsset(scopeCtx, { kind: 'character', id: hero.id }, '圣殿苍枪骑士')
    renameAsset(scopeCtx, { kind: 'modular', id: body.id }, '英雄基准素体')
    renameAsset(scopeCtx, { kind: 'scene', id: scene.id, slot: 'master' }, '圣光主城广场')
    renameAsset(
      scopeCtx,
      { kind: 'scene', id: scene.id, slot: `object:${sceneObj.object.id}` },
      '鎏金街灯'
    )
    renameAsset(scopeCtx, { kind: 'prop', id: prop.id }, '古代秘银宝箱')
    renameAsset(scopeCtx, { kind: 'ui', id: ui.id }, '圣殿主对话面板')

    expect(getSummary(scopeCtx, { kind: 'character', id: hero.id })?.name).toBe('圣殿苍枪骑士')
    expect(getSummary(scopeCtx, { kind: 'modular', id: body.id })?.name).toBe('英雄基准素体')
    expect(getSummary(scopeCtx, { kind: 'scene', id: scene.id, slot: 'master' })?.name).toContain(
      '圣光主城广场'
    )
    expect(
      getSummary(scopeCtx, {
        kind: 'scene',
        id: scene.id,
        slot: `object:${sceneObj.object.id}`,
      })?.name
    ).toBe('鎏金街灯')
    expect(getSummary(scopeCtx, { kind: 'prop', id: prop.id })?.name).toBe('古代秘银宝箱')
    expect(getSummary(scopeCtx, { kind: 'ui', id: ui.id })?.name).toBe('圣殿主对话面板')

    // Prop variant direct rename is cleanly rejected
    expect(() =>
      renameAsset(
        scopeCtx,
        { kind: 'prop', id: prop.id, slot: `variant:${variantSaved.variant.id}` },
        '新名字'
      )
    ).toThrow(/暂不支持/)

    // Cleanup orphan drafts deletes only the empty draft
    const cleanup = cleanupOrphanCharacters(scopeCtx)
    expect(cleanup.deletedCount).toBe(1)
    expect(cleanup.deletedIds).toEqual([orphan.id])
    expect(stores.characters.get(hero.id)).not.toBeNull()
    expect(stores.characters.get(orphan.id)).toBeNull()
  })

  it('enforces generic lineage delete protection across workshops and allows forced deletion', () => {
    const ws = createTestWorkspace('hd_2d')
    const { stores, scopeCtx, stylePack } = ws

    const body = stores.modular.createBaseBody(
      { id: 'body_base', name: '男主素体', bodyType: 'male_standard', stylePackId: stylePack.id },
      { pngBuffer: makePngBuffer(32, 32, [0, 0, 0, 0]) }
    )
    const comp = stores.modular.createComposite(
      {
        id: 'comp_knight',
        name: '骑士融合体',
        mode: 'full_dress',
        stylePackId: stylePack.id,
        interactionId: 'int_comp',
        bible: {
          name: '骑士',
          englishPrompt: 'knight',
          silhouetteSummary: 'knight',
          colorPalette: ['#3366AA'],
          outfitDetails: 'plate',
          accessoriesAndWeapons: 'sword',
          proportionsNote: 'adult',
          isAsymmetrical: false,
          recommendedChromaHex: '#00FF00',
          negativeConstraints: 'none',
        },
        chromaHex: '#00FF00',
        recipe: {
          baseBodyId: body.id,
          baseBodyName: body.name,
          equippedPartIds: {},
        },
        audit: null,
      },
      { pngBuffer: makePngBuffer(32, 32, [0, 0, 0, 0]) }
    )

    // Deleting body via primarySlot 'image' MUST match composite's lineage (`slot: 'body'`)
    const blockedBody = removeAsset(scopeCtx, { kind: 'modular', id: body.id, slot: 'image' })
    expect(blockedBody.ok).toBe(false)
    expect(blockedBody.deleted).toBe(false)
    expect(blockedBody.blockedBy.map((b) => b.ref.id)).toContain(comp.id)
    expect(stores.modular.getAsset(body.id)).not.toBeNull()

    // Scene object promoted to prop -> deleting scene OR object is blocked, but deleting prop is NOT falsely blocked by scene's forward pointer
    const scene = stores.scenes.create({
      id: 'scene_forest',
      name: '迷雾林地',
      stylePackId: stylePack.id,
    })
    stores.scenes.saveMasterVersion(scene.id, { pngBuffer: makePngBuffer(64, 36, [20, 40, 20, 255]) })
    const obj = stores.scenes.saveExtractedObject(scene.id, {
      id: 'obj_totem',
      name: '古石图腾',
      prompt: 'ancient carved stone totem',
      pngBuffer: makePngBuffer(24, 32, [0, 0, 0, 0]),
    })
    const promotedProp = stores.props.create({
      id: 'prop_totem',
      name: '古石图腾道具',
      category: 'world_prop',
      stylePackId: stylePack.id,
      pngBuffer: makePngBuffer(24, 32, [0, 0, 0, 0]),
      lineage: [
        {
          ref: { kind: 'scene', id: scene.id, slot: `object:${obj.object.id}` },
          relation: 'promoted_from',
          label: `升级自场景「${scene.name}」`,
        },
      ],
    })
    stores.scenes.markObjectPromotedToProp(scene.id, obj.object.id, {
      propId: promotedProp.id,
      propName: promotedProp.name,
    })

    const blockedScene = removeAsset(scopeCtx, { kind: 'scene', id: scene.id, slot: 'master' })
    expect(blockedScene.ok).toBe(false)
    expect(blockedScene.blockedBy.map((b) => b.ref.id)).toContain(promotedProp.id)

    const blockedObj = removeAsset(scopeCtx, {
      kind: 'scene',
      id: scene.id,
      slot: `object:${obj.object.id}`,
    })
    expect(blockedObj.ok).toBe(false)
    expect(blockedObj.blockedBy.map((b) => b.ref.id)).toContain(promotedProp.id)

    // Deleting the promoted prop is NOT blocked by scene's `promoted_to_prop` forward link
    const deletedProp = removeAsset(scopeCtx, { kind: 'prop', id: promotedProp.id })
    expect(deletedProp.ok).toBe(true)
    expect(stores.props.getView(promotedProp.id)).toBeNull()

    // Now scene object can be deleted cleanly without touching the scene master
    const deletedObj = removeAsset(scopeCtx, {
      kind: 'scene',
      id: scene.id,
      slot: `object:${obj.object.id}`,
    })
    expect(deletedObj.ok).toBe(true)
    expect(stores.scenes.getView(scene.id)).not.toBeNull()

    // Force delete bypasses lineage protection
    const forcedBody = removeAsset(
      scopeCtx,
      { kind: 'modular', id: body.id, slot: 'image' },
      { force: true }
    )
    expect(forcedBody.ok).toBe(true)
    expect(stores.modular.getAsset(body.id)).toBeNull()
  })

  it('fixes character master previous-version restore non-destructively while preserving chromaSource & calibrations', () => {
    const ws = createTestWorkspace('hd_2d')
    const { stores, scopeCtx, stylePack } = ws

    // Create character with 3 master versions having distinct chromaSource & calibration
    const char = stores.characters.create({
      id: 'hero_restore',
      name: '时光游侠',
      config: makeTestCharacterConfig(stylePack.id),
      processConfig: makeTestProcessConfig(),
      initialMasterPngBuffer: makePngBuffer(64, 64, [0, 255, 0, 255]), // v1: green chroma
      initialMasterLabel: '初版绿幕定妆',
      initialMasterInteractionId: 'int_master_v1',
    })
    const v1Id = char.master!.versionId
    stores.characters.updateRuler(char.id, {
      scope: 'master',
      calibration: {
        coreTopNorm: 0.12,
        coreBottomNorm: 0.91,
        pivotXNorm: 0.5,
        source: 'manual',
        updatedAt: new Date().toISOString(),
      },
    })

    const v2Saved = stores.characters.saveMasterVersion(char.id, {
      pngBuffer: makePngBuffer(64, 64, [255, 0, 255, 255]), // v2: magenta chroma
      label: '二版洋红定妆',
      interactionId: 'int_master_v2',
    })
    const v2Id = v2Saved.version.id

    const v3Saved = stores.characters.saveMasterVersion(char.id, {
      pngBuffer: makePngBuffer(128, 128, [0, 0, 0, 0]), // v3: transparent upscaled
      label: '三版 2K 超分定妆',
      interactionId: 'int_master_v3',
    })
    const v3Id = v3Saved.version.id

    expect(stores.characters.getView(char.id)!.master!.versionId).toBe(v3Id)
    expect(stores.characters.getView(char.id)!.master!.chromaSource).toBe('transparent')
    expect(getSummary(scopeCtx, { kind: 'character', id: char.id })?.canRestorePrevious).toBe(true)

    // 1st restore: v3 -> v2 (pointer move only, zero file loss)
    const r1 = restorePreviousVersion(scopeCtx, { kind: 'character', id: char.id, slot: 'master' })
    expect(r1.previousVersionId).toBe(v3Id)
    expect(r1.activeVersionId).toBe(v2Id)
    expect(r1.chromaSource).toBe('#FF00FF')
    expect(r1.versionCount).toBe(3)

    const viewAfterR1 = stores.characters.getView(char.id)!
    expect(viewAfterR1.master!.versionId).toBe(v2Id)
    expect(viewAfterR1.master!.chromaSource).toBe('#FF00FF')
    expect(viewAfterR1.masterInteractionId).toBe('int_master_v2')
    expect(viewAfterR1.master!.imageUrl).toContain(`/v/${v2Id}/`)

    // 2nd restore (omitted slot defaults to primarySlot 'master'): v2 -> v1
    const r2 = restorePreviousVersion(scopeCtx, { kind: 'character', id: char.id })
    expect(r2.previousVersionId).toBe(v2Id)
    expect(r2.activeVersionId).toBe(v1Id)
    expect(r2.chromaSource).toBe('#00FF00')

    const viewAfterR2 = stores.characters.getView(char.id)!
    expect(viewAfterR2.master!.versionId).toBe(v1Id)
    expect(viewAfterR2.master!.chromaSource).toBe('#00FF00')
    expect(viewAfterR2.masterInteractionId).toBe('int_master_v1')
    expect(viewAfterR2.calibrations.master?.coreTopNorm).toBe(0.12)

    // All 3 version payload files remain completely intact on disk
    const vStore = stores.characters.getVersionStore(char.id)!
    expect(vStore.list('master')).toHaveLength(3)
    expect(vStore.resolveFile(v1Id, 'image.png')).not.toBeNull()
    expect(vStore.resolveFile(v2Id, 'image.png')).not.toBeNull()
    expect(vStore.resolveFile(v3Id, 'image.png')).not.toBeNull()

    // 3rd restore from oldest wraps non-destructively back to newest alternate (v3)
    const r3 = restorePreviousVersion(scopeCtx, { kind: 'character', id: char.id, slot: 'master' })
    expect(r3.activeVersionId).toBe(v3Id)

    // Single-version slot cleanly throws
    const ui = stores.ui.create({
      id: 'ui_single',
      name: '单版面板',
      category: 'panel',
      stylePackId: stylePack.id,
      pngBuffer: makePngBuffer(32, 32, [0, 0, 0, 0]),
    })
    expect(() => restorePreviousVersion(scopeCtx, { kind: 'ui', id: ui.id })).toThrow(/暂无可恢复/)
  })

  it('enforces L-024 8K >=1200px upscale guardrail in bundle.upscale, commits upscaled versions, and supports $0 pixel upscale', async () => {
    // Part A: HD-2D game — L-024 rejects 1K -> 8K fast, allows 2K -> 8K and commits new version
    const hd = createTestWorkspace('hd_2d')
    const hdScope = { kind: 'game', gameId: hd.game.id } as const
    const hdChar = hd.stores.characters.create({
      id: 'hero_hd',
      name: '高清骑士',
      config: makeTestCharacterConfig(hd.stylePack.id),
      processConfig: makeTestProcessConfig(),
      initialMasterPngBuffer: makePngBuffer(1024, 1024, [0, 0, 0, 0]),
      initialMasterLabel: '1K 原图',
    })
    const initialMasterVersionId = hdChar.master!.versionId

    const upscaleMock = vi.fn(
      async (params: {
        imageDataUrl: string
        targetSize: '2K' | '4K' | '8K' | 'pixel_2x' | 'pixel_4x'
        isPixelStyle?: boolean
      }): Promise<UpscaleImageOutput> => {
        const outDim = params.targetSize === '8K' ? 4096 : params.targetSize === '4K' ? 2048 : 1600
        const outBuf = makePngBuffer(outDim, outDim, [0, 0, 0, 0])
        return {
          imageDataUrl: `data:image/png;base64,${outBuf.toString('base64')}`,
          pngBuffer: outBuf,
          beforeWidth: 1024,
          beforeHeight: 1024,
          afterWidth: outDim,
          afterHeight: outDim,
          mode: 'ai_nb3',
          interactionId: `int_upscale_${params.targetSize}`,
          estimatedCostUsd: params.targetSize === '8K' ? 0.2688 : 0.0504,
        }
      }
    )

    const hdEngine = createJobEngine({
      gamesRootDir: hd.gamesRootDir,
      stylesRootDir: hd.stylesRootDir,
    })
    const hdKinds = createBundleJobKinds({
      gamesRootDir: hd.gamesRootDir,
      resolveGameContext: () => ({
        gameId: hd.game.id,
        game: hd.gameStore.loadGameProject(hd.game.id)!,
        stylePack: hd.stylePack,
        capabilities: hd.capabilities,
        styleContext: { pack: hd.stylePack, anchorDataUrl: null },
        assetScope: hd.scopeCtx,
        updateLastBundleAudit: (audit) => {
          hd.gameStore.updateGameProject(hd.game.id, { lastBundleAudit: audit })
        },
      }),
      services: {
        upscaleImageWithNanoBanana3: upscaleMock,
      },
    })
    hdEngine.register(hdKinds.upscale)
    hdEngine.register(hdKinds.audit)

    // L-024: 1024x1024 (< 1200px) -> 8K MUST fail immediately in prepare without calling Gemini!
    await expect(
      hdEngine.start(hdKinds.upscale, hdScope, {
        ref: { kind: 'character', id: hdChar.id, slot: 'master' },
        targetResolution: '8K',
      })
    ).rejects.toThrow(/1200px/)
    expect(upscaleMock).not.toHaveBeenCalled()

    // Direct helper check for L-024
    expect(() =>
      assertUpscaleResolutionAllowed({
        width: 1024,
        height: 1024,
        targetSize: '8K',
        isPixelStyle: false,
      })
    ).toThrow(/4×.*1200px/)

    // 1024x1024 -> 2K succeeds and commits new 1600x1600 master version
    const job2k = await hdEngine.start(hdKinds.upscale, hdScope, {
      ref: { kind: 'character', id: hdChar.id, slot: 'master' },
      targetResolution: '2K',
    })
    const done2k = await hdEngine.waitForJob(hdScope, job2k.id)
    expect(done2k?.state).toBe('succeeded')
    expect(done2k?.costUsd).toBe(0.0504)
    expect(upscaleMock).toHaveBeenCalledTimes(1)

    const after2k = resolveForUpscale(hd.scopeCtx, {
      kind: 'character',
      id: hdChar.id,
      slot: 'master',
    })
    expect(after2k.width).toBe(1600)
    expect(after2k.versionId).not.toBe(initialMasterVersionId)
    expect(after2k.chromaSource).toBe('transparent')

    // Now that source is 1600px (>= 1200px), 8K passes L-024 cleanly!
    const job8k = await hdEngine.start(hdKinds.upscale, hdScope, {
      ref: { kind: 'character', id: hdChar.id, slot: 'master' },
      targetResolution: '8K',
    })
    const done8k = await hdEngine.waitForJob(hdScope, job8k.id)
    expect(done8k?.state).toBe('succeeded')
    expect(done8k?.costUsd).toBe(0.2688)

    // Roll back from 8K -> 2K -> 1K via registry restorePreviousVersion
    const backTo2k = restorePreviousVersion(hd.scopeCtx, { kind: 'character', id: hdChar.id })
    expect(backTo2k.activeVersionId).toBe(after2k.versionId)
    const backTo1k = restorePreviousVersion(hd.scopeCtx, { kind: 'character', id: hdChar.id })
    expect(backTo1k.activeVersionId).toBe(initialMasterVersionId)

    // Part B: Pixel-art game rejects AI 2K/8K and runs $0 integer nearest pixel_2x
    const px = createTestWorkspace('pixel')
    const pxScope = { kind: 'game', gameId: px.game.id } as const
    const pxProp = px.stores.props.create({
      id: 'px_sword',
      name: '像素短剑',
      category: 'inventory_icon',
      stylePackId: px.stylePack.id,
      isPixelStyle: true,
      pngBuffer: makePngBuffer(16, 16, [255, 0, 255, 255]),
    })
    const pxEngine = createJobEngine({
      gamesRootDir: px.gamesRootDir,
      stylesRootDir: px.stylesRootDir,
    })
    const pxKinds = createBundleJobKinds({
      gamesRootDir: px.gamesRootDir,
      resolveGameContext: () => ({
        gameId: px.game.id,
        game: px.gameStore.loadGameProject(px.game.id)!,
        stylePack: px.stylePack,
        capabilities: px.capabilities,
        styleContext: { pack: px.stylePack, anchorDataUrl: null },
        assetScope: px.scopeCtx,
        updateLastBundleAudit: (audit) => {
          px.gameStore.updateGameProject(px.game.id, { lastBundleAudit: audit })
        },
      }),
    })
    pxEngine.register(pxKinds.upscale)

    await expect(
      pxEngine.start(pxKinds.upscale, pxScope, {
        ref: { kind: 'prop', id: pxProp.id, slot: 'base' },
        targetResolution: '2K',
      })
    ).rejects.toThrow(/像素艺术路线/)

    const pxJob = await pxEngine.start(pxKinds.upscale, pxScope, {
      ref: { kind: 'prop', id: pxProp.id, slot: 'base' },
      targetResolution: 'pixel_2x',
    })
    const pxDone = await pxEngine.waitForJob(pxScope, pxJob.id)
    expect(pxDone?.state).toBe('succeeded')
    expect(pxDone?.costUsd).toBe(0)
    const pxResolved = resolveForUpscale(px.scopeCtx, { kind: 'prop', id: pxProp.id, slot: 'base' })
    expect(pxResolved.width).toBe(32)
    expect(pxResolved.height).toBe(32)
    expect(pxResolved.chromaSource).toBe('#FF00FF')
  })

  it('runs end-to-end trpc.bundle.* procedures (manifest, rename, delete protection, restore, colorGrade, syncExport, audit & upscale)', async () => {
    const ws = createTestWorkspace('hd_2d')
    spyGameProcedureStores(ws)
    const { stores, scopeCtx, stylePack, gameStore, game, gamesRootDir, stylesRootDir } = ws
    const scope: JobScope = { kind: 'game', gameId: game.id }

    const char = stores.characters.create({
      id: 'hero_trpc',
      name: '苍星剑士',
      config: makeTestCharacterConfig(stylePack.id),
      processConfig: makeTestProcessConfig(),
      initialMasterPngBuffer: makePngBuffer(1024, 1024, [0, 255, 0, 255]),
      initialMasterLabel: '初始定妆',
    })
    const firstMasterId = char.master!.versionId
    const secondMaster = stores.characters.saveMasterVersion(char.id, {
      pngBuffer: makePngBuffer(1280, 1280, [0, 0, 0, 0]),
      label: '二次精修定妆',
    })

    const part = stores.modular.createEquipmentPart(
      {
        id: 'part_blade',
        name: '苍星长剑',
        slot: 'weapon_main',
        stylePackId: stylePack.id,
        extractedFromCharacterId: char.id,
        extractedFromCharacterName: char.name,
      },
      { pngBuffer: makePngBuffer(64, 64, [0, 0, 0, 0]) }
    )

    const prop = stores.props.create({
      id: 'prop_orb',
      name: '星辰宝珠',
      category: 'inventory_icon',
      stylePackId: stylePack.id,
      pngBuffer: makePngBuffer(64, 64, [20, 120, 220, 255]),
    })
    commitUpscaledVersion(
      scopeCtx,
      { kind: 'prop', id: prop.id, slot: 'base' },
      makePngBuffer(128, 128, [20, 120, 220, 255]),
      {
        label: '手动高分辨率版本',
        targetSize: '2K',
        mode: 'ai_nb3',
      }
    )

    const fakeAuditSheet = makePngBuffer(96, 96, [22, 27, 38, 255])
    const auditMock = vi.fn(async () => {
      const audit: CrossAssetStyleAudit = {
        auditedAt: new Date().toISOString(),
        stylePackId: stylePack.id,
        stylePackName: stylePack.name,
        assetCount: 3,
        overallScore: 91,
        characterCohesion: 90,
        sceneRecession: 88,
        propHarmony: 94,
        uiIntegration: 91,
        paletteUnity: 92,
        verdict: 'pass',
        summary: '整体画风协调统一。',
        issues: [
          {
            ref: { kind: 'prop', id: prop.id, slot: 'base' },
            kind: 'prop',
            slot: 'base',
            workshop: 'prop',
            assetId: prop.id,
            assetName: prop.name,
            severity: 'low',
            problem: '高光略冷',
            fixAction: '在调色步开启日系暖阳预设',
          },
        ],
        recommendedPresetId: 'jrpg_sunlit',
        recommendedReason: '可进一步统一冷暖层次。',
        contactSheetDataUrl: makePngDataUrl(96, 96, [22, 27, 38, 255]),
      }
      return { audit, sheetBuffer: fakeAuditSheet, estimatedCostUsd: 0.002 }
    })

    const engine = createJobEngine({ gamesRootDir, stylesRootDir })
    const kinds = createBundleJobKinds({
      gamesRootDir,
      uploadOptions: { gamesRootDir, stylesRootDir },
      resolveGameContext: () => ({
        gameId: game.id,
        game: gameStore.loadGameProject(game.id)!,
        stylePack,
        capabilities: ws.capabilities,
        styleContext: { pack: stylePack, anchorDataUrl: null },
        assetScope: scopeCtx,
        updateLastBundleAudit: (audit) => {
          gameStore.updateGameProject(game.id, { lastBundleAudit: audit })
        },
      }),
      services: {
        auditCrossAssetBundle: auditMock,
      },
    })
    engine.register(kinds.upscale)
    engine.register(kinds.audit)

    const testBundleRouter = createBundleRouter({
      engine,
      kinds,
      gamesRootDir,
      uploadOptions: { gamesRootDir, stylesRootDir },
      updateGame: gameStore.updateGameProject,
    })
    const caller = createCallerFactory(router({ bundle: testBundleRouter }))({})

    // 1. manifest
    const initialManifest = await caller.bundle.manifest({ gameId: game.id })
    expect(initialManifest.counts).toEqual({
      character: 1,
      modular: 1,
      scene: 0,
      prop: 1,
      ui: 0,
      total: 3,
    })
    expect(initialManifest.progress).toEqual({
      hasAudit: false,
      hasGrade: false,
      hasExported: false,
    })

    // 2. renameAsset
    const renamed = await caller.bundle.renameAsset({
      gameId: game.id,
      ref: { kind: 'prop', id: prop.id, slot: 'base' },
      name: '星耀宝珠',
    })
    expect(renamed.name).toBe('星耀宝珠')

    // 3. restorePreviousVersion on character master via tRPC
    expect(stores.characters.getView(char.id)!.master!.versionId).toBe(secondMaster.version.id)
    const restored = await caller.bundle.restorePreviousVersion({
      gameId: game.id,
      ref: { kind: 'character', id: char.id, slot: 'master' },
    })
    expect(restored.activeVersionId).toBe(firstMasterId)
    expect(restored.chromaSource).toBe('#00FF00')

    // 4. deleteAsset lineage protection via tRPC (character blocked by extracted part)
    const blockedDelete = await caller.bundle.deleteAsset({
      gameId: game.id,
      ref: { kind: 'character', id: char.id, slot: 'master' },
    })
    expect(blockedDelete.ok).toBe(false)
    expect(blockedDelete.blockedBy.map((b) => b.ref.id)).toContain(part.id)

    // 5. startUpscale enforces L-024 (restored character master is 1024x1024 < 1200px -> 8K rejected with BAD_REQUEST)
    await expect(
      caller.bundle.startUpscale({
        gameId: game.id,
        ref: { kind: 'character', id: char.id, slot: 'master' },
        targetResolution: '8K',
      })
    ).rejects.toThrow(/1200px/)

    // 6. startAudit + immutable contact sheet serving via assetRoutes (in-process) + upload-backed audit
    const startedAudit = await caller.bundle.startAudit({ gameId: game.id })
    const doneAudit = await engine.waitForJob(scope, startedAudit.jobId)
    expect(doneAudit?.state).toBe('succeeded')
    expect(doneAudit?.costUsd).toBe(0.002)

    const updatedGame = gameStore.loadGameProject(game.id)!
    expect(updatedGame.lastBundleAudit?.contactSheetUrl).toMatch(
      /^\/api\/assets\/bundle\/audit\/v\/[^/]+\/sheet\.png\?gameId=/
    )

    const assetRouter = createAssetRouter({
      gamesRootDir,
      stylesRootDir,
      verifyGameExists: (id) => id === game.id,
    })
    const served = await dispatchAssetGet(assetRouter, updatedGame.lastBundleAudit!.contactSheetUrl!)
    expect(served.statusCode).toBe(200)
    expect(served.sentFile).toBeDefined()
    expect(served.sentFile!.options.immutable).toBe(true)
    expect(
      (served.sentFile!.options.headers as Record<string, string>)['Content-Type']
    ).toBe('image/png')
    expect(inspectPngMetrics(fs.readFileSync(served.sentFile!.absPath)).width).toBe(96)

    // Upload a custom contact sheet and run audit with sheetUploadId
    writeUploadFile(scope, 'upl_audit_sheet.png', fakeAuditSheet, gamesRootDir)
    const startedUploadAudit = await caller.bundle.startAudit({
      gameId: game.id,
      sheetUploadId: 'upl_audit_sheet.png',
    })
    const doneUploadAudit = await engine.waitForJob(scope, startedUploadAudit.jobId)
    expect(doneUploadAudit?.state).toBe('succeeded')
    expect(auditMock).toHaveBeenCalledTimes(2)

    // 7. updateColorGrade
    const gradeRes = await caller.bundle.updateColorGrade({
      gameId: game.id,
      colorGrade: {
        ...DEFAULT_COLOR_GRADE_CONFIG,
        enabled: true,
        presetId: 'jrpg_sunlit',
        temperature: 14,
      },
    })
    expect(gradeRes.colorGrade.enabled).toBe(true)
    expect(gradeRes.colorGrade.presetId).toBe('jrpg_sunlit')

    // 8. syncExport (inline utf8 + uploadId binary/SVG/gdshader + forbidden system root guard)
    writeUploadFile(scope, 'upl_export_orb.png', makePngBuffer(32, 32, [10, 20, 30, 255]), gamesRootDir)
    writeUploadFile(
      scope,
      'upl_export_panel.svg',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><g id="frame"/></svg>', 'utf8'),
      gamesRootDir
    )
    writeUploadFile(
      scope,
      'upl_export_lut.gdshader',
      Buffer.from('shader_type canvas_item;\n', 'utf8'),
      gamesRootDir
    )
    const exportDir = makeTmpDir('pixelforge-bundle-export-')
    const syncRes = await caller.bundle.syncExport({
      gameId: game.id,
      targetDir: exportDir,
      createSubfolder: true,
      subfolderSlug: 'star_bundle',
      files: [
        { relativePath: 'game_bundle_manifest.json', encoding: 'utf8', content: '{"ok":true}\n' },
        { relativePath: 'props/orb.png', encoding: 'base64', uploadId: 'upl_export_orb.png' },
        { relativePath: 'ui/svg/panel.svg', encoding: 'utf8', uploadId: 'upl_export_panel.svg' },
        { relativePath: 'shaders/lut.gdshader', encoding: 'utf8', uploadId: 'upl_export_lut.gdshader' },
      ],
    })
    expect(syncRes.ok).toBe(true)
    expect(syncRes.writtenFiles).toHaveLength(4)
    expect(fs.existsSync(path.join(exportDir, 'star_bundle', 'game_bundle_manifest.json'))).toBe(true)
    expect(
      inspectPngMetrics(fs.readFileSync(path.join(exportDir, 'star_bundle', 'props', 'orb.png'))).width
    ).toBe(32)
    expect(
      fs.readFileSync(path.join(exportDir, 'star_bundle', 'ui', 'svg', 'panel.svg'), 'utf8')
    ).toContain('<g id="frame"/>')
    expect(
      fs.readFileSync(path.join(exportDir, 'star_bundle', 'shaders', 'lut.gdshader'), 'utf8')
    ).toBe('shader_type canvas_item;\n')

    await expect(
      caller.bundle.syncExport({
        gameId: game.id,
        targetDir: '/etc',
        createSubfolder: false,
        files: [{ relativePath: 'bad.txt', encoding: 'utf8', content: 'nope' }],
      })
    ).rejects.toThrow(/安全拦截/)

    // 9. Verify manifest progress reflects audit + grade + export all done!
    const finalManifest = await caller.bundle.manifest({ gameId: game.id })
    expect(finalManifest.progress).toEqual({
      hasAudit: true,
      hasGrade: true,
      hasExported: true,
    })

    // Direct saveBundleAuditSheet helper check
    expect(saveBundleAuditSheet(scopeCtx, fakeAuditSheet).url).toContain('/api/assets/bundle/audit/v/')
  })

  it('rejects enabling LUT colorGrade when StyleCapabilities.allowGlobalLut is false', async () => {
    const ws = createTestWorkspace('hd_2d', { allowGlobalLut: false })
    spyGameProcedureStores(ws)
    const engine = createJobEngine({
      gamesRootDir: ws.gamesRootDir,
      stylesRootDir: ws.stylesRootDir,
    })
    const kinds = createBundleJobKinds({ gamesRootDir: ws.gamesRootDir })
    const testBundleRouter = createBundleRouter({
      engine,
      kinds,
      gamesRootDir: ws.gamesRootDir,
      updateGame: ws.gameStore.updateGameProject,
    })
    const caller = createCallerFactory(router({ bundle: testBundleRouter }))({})

    await expect(
      caller.bundle.updateColorGrade({
        gameId: ws.game.id,
        colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG, enabled: true, presetId: 'jrpg_sunlit' },
      })
    ).rejects.toThrow(/未开放全局 LUT/)
  })
})
