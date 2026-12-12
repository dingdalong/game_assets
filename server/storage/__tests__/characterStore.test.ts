import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Request, Response } from 'express'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  type CharacterBible,
  type CharacterConfig,
  type PixelProcessConfig,
} from '../../../shared/types.js'
import { createAssetRouter } from '../../assets/assetRoutes.js'
import { findDownstreamLineage, getAssetRegistryEntry } from '../../assets/registry.js'
import { createCharacterStore } from '../characterStore.js'
import { validateSyncTargetDir } from '../syncExport.js'

const tempDirs: string[] = []

function makeTempDir(prefix = 'pf-charstore-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makePngBuffer(
  width: number,
  height: number,
  bgRgba: [number, number, number, number],
  fgRgba: [number, number, number, number] = [200, 50, 50, 255]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const inCenter = x >= width * 0.3 && x < width * 0.7 && y >= height * 0.25 && y < height * 0.8
      const c = inCenter ? fgRgba : bgRgba
      png.data[idx] = c[0]
      png.data[idx + 1] = c[1]
      png.data[idx + 2] = c[2]
      png.data[idx + 3] = c[3]
    }
  }
  return PNG.sync.write(png)
}

const TEST_CONFIG: CharacterConfig = {
  prompt: 'blonde valkyrie paladin with crystal spear',
  style: 'anime_cel',
  perspective: 'topdown_34',
  spriteSize: 256,
  directionMode: 'mirror_5',
  actionFrameCount: 6,
  actionEngine: 'video_omni',
  sourceRenderMode: 'hd_2d_art',
  videoResolution: '720p',
}

const TEST_BIBLE: CharacterBible = {
  name: 'Valkyrie',
  englishPrompt: 'valkyrie paladin with spear',
  silhouetteSummary: 'armored paladin with long spear',
  colorPalette: ['#E0B050', '#C02028', '#D0D8E4'],
  outfitDetails: 'silver plate and crimson cape',
  accessoriesAndWeapons: 'crystal spear in right hand',
  characterRightSide: 'crystal spear',
  characterLeftSide: 'open hand',
  backDesign: 'red hooded cape',
  proportionsNote: '6-head anime hero',
  isAsymmetrical: true,
  recommendedChromaHex: '#00FF00',
  negativeConstraints: 'no text',
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('characterStore', () => {
  it('enforces StyleCapabilities clamping on create and updateConfig for both HD and Pixel routes', () => {
    const hdDir = makeTempDir('pf-char-hd-')
    const hdStore = createCharacterStore(hdDir, {
      gameId: 'game_hd',
      resolveCapabilities: () => ({
        capabilities: DEFAULT_HD_STYLE_CAPABILITIES,
        defaultSpriteSize: 256,
      }),
    })

    // Attempt to create with pixel-only knobs & illegal 64px size on an HD style game
    const illegalPixelCfg: PixelProcessConfig = {
      outputMode: 'pixel',
      removeBackground: true,
      chromaHex: 'auto',
      chromaTolerance: 85,
      despillStrength: 60,
      quantizeToGrid: true,
      targetSize: 64,
      sampleMethod: 'center',
      lockGlobalPalette: true,
      maxColors: 16,
      alignFeetBaseline: true,
      footMarginPx: 4,
      addOutline: true,
      outlineColor: '#111111',
    }
    const created = hdStore.create({
      name: '圣骑士',
      config: TEST_CONFIG,
      processConfig: illegalPixelCfg,
    })

    expect(created.processConfig.outputMode).toBe('hd_smooth')
    expect(created.processConfig.targetSize).toBe(256)
    expect(created.processConfig.quantizeToGrid).toBe(false)
    expect(created.processConfig.lockGlobalPalette).toBe(false)
    expect(created.processConfig.addOutline).toBe(false)

    // Subsequent updateConfig with illegal pixel values is also clamped
    const updated = hdStore.updateConfig(created.id, {
      processConfig: {
        outputMode: 'pixel',
        targetSize: 48,
        addOutline: true,
        lockGlobalPalette: true,
      },
    })
    expect(updated.processConfig.outputMode).toBe('hd_smooth')
    expect(updated.processConfig.targetSize).toBe(256)
    expect(updated.processConfig.addOutline).toBe(false)
    expect(updated.processConfig.lockGlobalPalette).toBe(false)

    // Pixel route with custom maxPaletteColorsCap = 24
    const pxDir = makeTempDir('pf-char-px-')
    const pxStore = createCharacterStore(pxDir, {
      gameId: 'game_px',
      resolveCapabilities: () => ({
        capabilities: { ...DEFAULT_PIXEL_STYLE_CAPABILITIES, maxPaletteColorsCap: 24 },
        defaultSpriteSize: 96,
      }),
    })
    const pxChar = pxStore.create({
      name: '像素勇者',
      config: { ...TEST_CONFIG, spriteSize: 96 },
      processConfig: {
        ...illegalPixelCfg,
        outputMode: 'hd_smooth',
        targetSize: 512,
        maxColors: 64,
      },
    })
    expect(pxChar.processConfig.outputMode).toBe('pixel')
    expect(pxChar.processConfig.targetSize).toBe(96)
    expect(pxChar.processConfig.quantizeToGrid).toBe(true)
    expect(pxChar.processConfig.maxColors).toBe(24)
  })

  it('tracks progress accurately across all 5 steps and keeps choreography isolated from config drafts', () => {
    const dir = makeTempDir()
    const store = createCharacterStore(dir, { gameId: 'game_rpg' })
    const created = store.create({
      name: '女武神',
      config: TEST_CONFIG,
      bible: TEST_BIBLE,
    })

    expect(created.progress).toEqual({
      hasBible: true,
      hasPortrait: false,
      hasMaster: false,
      hasAnchors: false,
      hasActions: false,
      hasRefined: false,
      hasExported: false,
    })

    // Step 1: Master
    const greenPng = makePngBuffer(32, 32, [0, 255, 0, 255])
    const { view: afterMaster, version: masterV1 } = store.saveMasterVersion(created.id, {
      pngBuffer: greenPng,
      interactionId: 'inter_m1',
      label: '定妆 v1',
    })
    expect(afterMaster.progress.hasMaster).toBe(true)
    expect(afterMaster.progress.hasAnchors).toBe(false)
    expect(afterMaster.master?.imageUrl).toBe(
      `/api/assets/character/${created.id}/v/${masterV1.id}/image.png?gameId=game_rpg`
    )
    expect(afterMaster.master?.chromaSource).toBe('#00FF00')

    // Step 2: Anchors (S alone does not complete anchors; adding N & E completes anchors)
    const { version: sVer } = store.saveAnchorVersion(created.id, {
      direction: 'S',
      pngBuffer: greenPng,
    })
    expect(store.getView(created.id)!.progress.hasAnchors).toBe(false)

    const { version: nVer } = store.saveAnchorVersion(created.id, {
      direction: 'N',
      pngBuffer: greenPng,
    })
    const { version: eVer } = store.saveAnchorVersion(created.id, {
      direction: 'E',
      pngBuffer: greenPng,
    })
    const { view: afterAnchors } = store.createAnchorsBatch(created.id, {
      members: { S: sVer.id, N: nVer.id, E: eVer.id },
      label: '初始锚点批次',
    })
    expect(afterAnchors.progress.hasAnchors).toBe(true)
    expect(afterAnchors.anchors.E?.versionId).toBe(eVer.id)

    // Step 3: Action + hero peak frame in isolated `choreography`
    const stripPng = makePngBuffer(128, 32, [0, 255, 0, 255])
    const mp4Buf = Buffer.from('fake-mp4-video')
    const { version: atkE } = store.saveActionDirVersion(created.id, {
      actionType: 'attack',
      direction: 'E',
      stripBuffer: stripPng,
      cols: 4,
      rows: 1,
      frameCount: 4,
      videoBuffer: mp4Buf,
      actionEngine: 'video_omni',
      videoResolution: '720p',
      startNorm: 0.1,
      periodNorm: 0.6,
    })
    const peakPng = makePngBuffer(32, 32, [0, 255, 0, 255], [250, 200, 40, 255])
    const afterChoreo = store.updateChoreography(created.id, 'attack', {
      vfxMode: 'unified_baked_vfx',
      vfxPrompt: 'golden crescent slash',
      heroDirection: 'E',
      heroPeakFrameIndex: 2,
      heroPeakVersionId: atkE.id,
      heroPeakPngBuffer: peakPng,
    })
    expect(afterChoreo.progress.hasActions).toBe(true)
    expect(afterChoreo.choreography.attack?.heroPeakFile).toBe('hero_peak.png')
    expect(store.resolveAssetFile(created.id, atkE.id, 'hero_peak.png')).not.toBeNull()

    // Concurrent/delayed user config draft update MUST NOT clobber `choreography` or `bible`
    const afterDraft = store.updateConfig(created.id, {
      config: { prompt: 'updated user prompt' },
      processConfig: { chromaTolerance: 105 },
    })
    expect(afterDraft.config.prompt).toBe('updated user prompt')
    expect(afterDraft.processConfig.chromaTolerance).toBe(105)
    expect(afterDraft.choreography.attack?.vfxPrompt).toBe('golden crescent slash')
    expect(afterDraft.choreography.attack?.heroPeakFile).toBe('hero_peak.png')
    expect(afterDraft.bible?.name).toBe('Valkyrie')

    // Step 4: Refine (ruler + offsets + frame override)
    store.updateRuler(created.id, {
      scope: 'master',
      calibration: {
        coreTopNorm: 0.14,
        coreBottomNorm: 0.88,
        pivotXNorm: 0.5,
        source: 'manual',
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
    })
    store.updateOffsets(created.id, {
      actionType: 'attack',
      direction: 'E',
      offsets: [
        { dx: 0, dy: 0 },
        { dx: 2, dy: -1 },
      ],
    })
    const overridePng = makePngBuffer(32, 32, [0, 0, 0, 0], [50, 220, 250, 255])
    const afterOverride = store.updateFrameOverride(created.id, {
      actionType: 'attack',
      direction: 'E',
      frameIdx: 1,
      pngBuffer: overridePng,
    })
    expect(afterOverride.progress.hasRefined).toBe(true)
    expect(afterOverride.actions.attack?.E?.overrideUrls[1]).toBe(
      `/api/assets/character/${created.id}/v/${atkE.id}/overrides/f1.png?gameId=game_rpg`
    )

    // Step 5: Sync export marks `hasExported = true` and list() matches getView().progress
    const exportDir = makeTempDir('pf-sync-out-')
    const syncRes = store.syncExport(created.id, {
      targetDir: exportDir,
      createSubfolder: true,
      subfolderSlug: 'valkyrie',
      files: [
        { relativePath: 'sprites/hero.png', encoding: 'base64', content: greenPng.toString('base64') },
        { relativePath: 'hero.tres', encoding: 'utf8', content: '[gd_resource type="SpriteFrames"]\n' },
      ],
    })
    expect(syncRes.ok).toBe(true)
    expect(syncRes.writtenFiles).toHaveLength(2)
    expect(fs.existsSync(path.join(exportDir, 'valkyrie', 'sprites', 'hero.png'))).toBe(true)

    const finalView = store.getView(created.id)!
    expect(finalView.progress.hasExported).toBe(true)
    const summaries = store.list()
    expect(summaries).toHaveLength(1)
    expect(summaries[0].progress).toEqual(finalView.progress)
    expect(summaries[0].actionCounts).toEqual({ attack: 1 })
  })

  it('retains only the single latest baked hash file per version on commitBake and supports lossless version restore + CRUD', () => {
    const dir = makeTempDir()
    const store = createCharacterStore(dir, { gameId: 'game_rpg' })
    const created = store.create({ name: '烘焙与版本测试', config: TEST_CONFIG })

    const greenMaster = makePngBuffer(32, 32, [0, 255, 0, 255])
    const magentaMaster = makePngBuffer(32, 32, [255, 0, 255, 255])
    const bakedA = makePngBuffer(32, 32, [0, 0, 0, 0], [210, 40, 40, 255])
    const bakedB = makePngBuffer(32, 32, [0, 0, 0, 0], [40, 140, 220, 255])

    const { version: v1 } = store.saveMasterVersion(created.id, {
      pngBuffer: greenMaster,
      interactionId: 'inter_v1',
      label: '绿幕定妆 v1',
    })

    // First bake
    const bake1 = store.commitBake(created.id, {
      slot: 'master',
      processHash: 'v1|hd_smooth|128|first',
      pngBuffer: bakedA,
      frameSize: 128,
    })
    expect(bake1.view.versions.filter((v) => v.slot === 'master')).toHaveLength(1)
    const bakedDir = path.join(dir, created.id, 'v', v1.id, 'baked')
    expect(fs.readdirSync(bakedDir)).toHaveLength(1)
    const firstBakedFile = fs.readdirSync(bakedDir)[0]

    // Second bake with different hash replaces the old baked file on disk (still only 1 file, still 1 version!)
    const bake2 = store.commitBake(created.id, {
      slot: 'master',
      processHash: 'v1|hd_smooth|256|second',
      pngBuffer: bakedB,
      frameSize: 256,
    })
    expect(bake2.view.versions.filter((v) => v.slot === 'master')).toHaveLength(1)
    expect(fs.readdirSync(bakedDir)).toHaveLength(1)
    expect(fs.readdirSync(bakedDir)[0]).not.toBe(firstBakedFile)
    expect(bake2.view.master?.bakedProcessHash).toBe('v1|hd_smooth|256|second')

    // Save v2 (magenta), star v1, then activate v1 -> v1's green chromaSource & latest bake return intact!
    const { version: v2 } = store.saveMasterVersion(created.id, {
      pngBuffer: magentaMaster,
      interactionId: 'inter_v2',
      label: '粉幕定妆 v2',
    })
    store.starVersion(created.id, v1.id, true)
    expect(store.getView(created.id)!.master?.chromaSource).toBe('#FF00FF')

    const restored = store.activateVersion(created.id, v1.id)
    expect(restored.master?.versionId).toBe(v1.id)
    expect(restored.master?.chromaSource).toBe('#00FF00')
    expect(restored.master?.bakedProcessHash).toBe('v1|hd_smooth|256|second')
    expect(restored.masterInteractionId).toBe('inter_v1')
    expect(restored.versions.filter((v) => v.slot === 'master')).toHaveLength(2)

    // Delete inactive unstarred v2 succeeds; deleting active v1 fails
    expect(() => store.deleteVersion(created.id, v1.id)).toThrow(/当前正在使用的版本不能删除/)
    const afterDelV2 = store.deleteVersion(created.id, v2.id)
    expect(afterDelV2.versions.filter((v) => v.slot === 'master')).toHaveLength(1)

    // Variants: save -> fork -> delete
    const { variant } = store.saveVariantVersion(created.id, {
      kind: 'expression',
      label: '开心微笑',
      prompt: 'warm smile',
      pngBuffer: magentaMaster,
    })
    expect(store.getView(created.id)!.variants).toHaveLength(1)
    const forked = store.forkVariant(created.id, variant.id, '微笑派生体')
    expect(forked.name).toBe('微笑派生体')
    expect(forked.master).not.toBeNull()
    expect(forked.lineage[0]?.ref).toEqual({
      kind: 'character',
      id: created.id,
      slot: `variant:${variant.id}`,
    })
    store.deleteVariant(created.id, variant.id)
    expect(store.getView(created.id)!.variants).toHaveLength(0)

    // Rename & deleteCharacter
    const renamed = store.rename(created.id, '改名圣骑士')
    expect(renamed.name).toBe('改名圣骑士')
    expect(store.deleteCharacter(created.id)).toBe(true)
    expect(store.get(created.id)).toBeNull()
  })

  it('rejects unsafe syncExport target directories', () => {
    expect(() => validateSyncTargetDir('')).toThrow(/请先设置/)
    expect(() => validateSyncTargetDir('relative/dir')).toThrow(/绝对路径/)
    expect(() => validateSyncTargetDir('/')).toThrow(/安全拦截/)
    expect(() => validateSyncTargetDir('/etc/pixelforge')).toThrow(/安全拦截/)
    expect(() => validateSyncTargetDir('/System/Library')).toThrow(/安全拦截/)
  })
})

describe('Asset registry & immutable assetRoutes (L-012 compliance)', () => {
  interface MockRouteResult {
    statusCode: number
    headers: Record<string, string>
    jsonBody?: unknown
    sentFile?: {
      absPath: string
      options: Record<string, unknown>
    }
  }

  async function invokeAssetRouter(
    router: ReturnType<typeof createAssetRouter>,
    rawUrl: string
  ): Promise<MockRouteResult> {
    const parsed = new URL(rawUrl, 'http://localhost')
    const query: Record<string, string> = {}
    parsed.searchParams.forEach((value, key) => {
      query[key] = value
    })
    const headers: Record<string, string> = {}
    const result: MockRouteResult = {
      statusCode: 200,
      headers,
    }

    await new Promise<void>((resolve, reject) => {
      const req = {
        method: 'GET',
        url: parsed.pathname + parsed.search,
        originalUrl: parsed.pathname + parsed.search,
        path: parsed.pathname,
        query,
        params: {},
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

      router(req, res, (err?: unknown) => {
        if (err) reject(err)
        else {
          result.statusCode = 404
          resolve()
        }
      })
    })

    return result
  }

  it('serves immutable versioned files with 1-year Cache-Control, blocks traversal, and never pre-sets Cache-Control before sendFile', async () => {
    const gamesRoot = makeTempDir('pf-games-root-')
    const gameId = 'game_demo'
    const charsDir = path.join(gamesRoot, gameId, 'characters')
    const store = createCharacterStore(charsDir, { gameId })

    const created = store.create({ name: '路由测试角色', config: TEST_CONFIG })
    const pngBuf = makePngBuffer(24, 24, [0, 255, 0, 255])
    const { version } = store.saveMasterVersion(created.id, { pngBuffer: pngBuf })
    const bakedPng = makePngBuffer(24, 24, [0, 0, 0, 0], [220, 80, 40, 255])
    const bake = store.commitBake(created.id, {
      slot: 'master',
      processHash: 'v1|hd_smooth|128|routeTest',
      pngBuffer: bakedPng,
      frameSize: 128,
    })

    // Verify registry & lineage
    expect(getAssetRegistryEntry('character')?.primarySlot).toBe('master')
    const forked = store.duplicate(created.id, '派生角色')
    const downstream = findDownstreamLineage(
      { scope: { kind: 'game', gameId }, gamesRootDir: gamesRoot },
      { kind: 'character', id: created.id }
    )
    expect(downstream).toHaveLength(1)
    expect(downstream[0].ref).toEqual({ kind: 'character', id: forked.id })

    const router = createAssetRouter({
      gamesRootDir: gamesRoot,
      verifyGameExists: (id) => id === gameId,
    })

    // 1. Valid immutable asset (single-segment relPath) -> sendFile with immutable 1-year options & exact PNG bytes
    const okRes = await invokeAssetRouter(
      router,
      `/api/assets/character/${created.id}/v/${version.id}/image.png?gameId=${gameId}`
    )
    expect(okRes.statusCode).toBe(200)
    // L-012: Cache-Control is NOT pre-written on `res`; it is supplied strictly via `sendFile` options!
    expect(okRes.headers['cache-control']).toBeUndefined()
    expect(okRes.sentFile).toBeDefined()
    expect(okRes.sentFile!.options).toMatchObject({
      dotfiles: 'allow',
      maxAge: 31_536_000 * 1000,
      immutable: true,
      headers: { 'Content-Type': 'image/png' },
    })
    expect(Buffer.compare(fs.readFileSync(okRes.sentFile!.absPath), pngBuf)).toBe(0)

    // 2. Valid nested immutable asset (`baked/<hash>.png`) matches Express 5 `{*relPath}` wildcard
    const nestedRes = await invokeAssetRouter(router, bake.bakedUrl)
    expect(nestedRes.statusCode).toBe(200)
    expect(nestedRes.sentFile).toBeDefined()
    expect(Buffer.compare(fs.readFileSync(nestedRes.sentFile!.absPath), bakedPng)).toBe(0)

    // 3. Missing file -> 404 and NO Cache-Control (L-012)
    const notFoundRes = await invokeAssetRouter(
      router,
      `/api/assets/character/${created.id}/v/${version.id}/missing.png?gameId=${gameId}`
    )
    expect(notFoundRes.statusCode).toBe(404)
    expect(notFoundRes.sentFile).toBeUndefined()
    expect(notFoundRes.headers['cache-control']).toBeUndefined()

    // 4. Encoded path traversal -> 400 and NO Cache-Control (L-012)
    const traversalRes = await invokeAssetRouter(
      router,
      `/api/assets/character/${created.id}/v/${version.id}/..%2F..%2Fasset.json?gameId=${gameId}`
    )
    expect(traversalRes.statusCode).toBe(400)
    expect(traversalRes.sentFile).toBeUndefined()
    expect(traversalRes.headers['cache-control']).toBeUndefined()

    // 5. Missing gameId -> 400 and NO Cache-Control
    const noGameRes = await invokeAssetRouter(
      router,
      `/api/assets/character/${created.id}/v/${version.id}/image.png`
    )
    expect(noGameRes.statusCode).toBe(400)
    expect(noGameRes.headers['cache-control']).toBeUndefined()

    // 6. Unknown asset kind -> 404 and NO Cache-Control
    const badKindRes = await invokeAssetRouter(
      router,
      `/api/assets/unknown_kind/${created.id}/v/${version.id}/image.png?gameId=${gameId}`
    )
    expect(badKindRes.statusCode).toBe(404)
    expect(badKindRes.headers['cache-control']).toBeUndefined()
  })
})
