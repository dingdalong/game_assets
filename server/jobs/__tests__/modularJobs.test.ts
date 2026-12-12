import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Request, Response } from 'express'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
import {
  DEFAULT_PAPER_DOLL_SOCKETS,
  normalizeStyleCapabilities,
  type CharacterBible,
  type CharacterConfig,
  type GameProject,
  type ModularFusionAudit,
  type PaperDollRigConfig,
  type StylePack,
} from '../../../shared/types.js'
import { createAssetRouter } from '../../assets/assetRoutes.js'
import { findDownstreamLineage, getAssetRegistryEntry } from '../../assets/registry.js'
import { estimateImageCostUsd, estimateTextCostUsd } from '../../config.js'
import { billingStore } from '../../storage/billingStore.js'
import { getUploadsDirForScope } from '../../storage/fsUtils.js'
import { createCharacterStore } from '../../storage/characterStore.js'
import { createGameProjectStore } from '../../storage/gameProjectStore.js'
import { createModularStore, summarizeModularProgress } from '../../storage/modularStore.js'
import { createStylePackStore } from '../../storage/stylePackStore.js'
import { createCharacterRouter } from '../../trpc/routers/character.js'
import { createModularRouter } from '../../trpc/routers/modular.js'
import { createCallerFactory, router } from '../../trpc/trpc.js'
import { geminiScheduler } from '../geminiScheduler.js'
import { getJobContext } from '../jobContext.js'
import { createJobEngine, JobLockConflictError } from '../jobEngine.js'

const mockSdkState = vi.hoisted(() => ({
  client: null as unknown,
}))

vi.mock('../../services/geminiClient.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/geminiClient.js')>()
  return {
    ...actual,
    createGeminiClient: vi.fn((...args: Parameters<typeof actual.createGeminiClient>) => {
      if (mockSdkState.client) {
        return mockSdkState.client as ReturnType<typeof actual.createGeminiClient>
      }
      return actual.createGeminiClient(...args)
    }),
    callGemini: vi.fn((params, options) =>
      actual.callGemini(
        params,
        mockSdkState.client
          ? {
              ...options,
              client: mockSdkState.client as never,
              pollIntervalMs: 50,
            }
          : options
      )
    ),
  }
})

import { toDataUrl } from '../../services/geminiClient.js'
import { generateBaseBody } from '../../services/modularDirector.js'
import {
  createModularJobKinds,
  registerModularJobKinds,
  type ModularJobServices,
  type ResolvedModularJobGameContext,
} from '../kinds/modularJobs.js'

// ----------------------------------------------------------------------------
// Deterministic PNG & Test Fixtures
// ----------------------------------------------------------------------------

function makePngBuffer(
  width: number,
  height: number,
  bgRgba: [number, number, number, number],
  fgRgba: [number, number, number, number] = [210, 60, 80, 255]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const inCenter =
        x >= width * 0.25 && x < width * 0.75 && y >= height * 0.2 && y < height * 0.85
      const c = inCenter ? fgRgba : bgRgba
      png.data[idx] = c[0]
      png.data[idx + 1] = c[1]
      png.data[idx + 2] = c[2]
      png.data[idx + 3] = c[3]
    }
  }
  return PNG.sync.write(png)
}

function makeTestBible(name = '融合游侠'): CharacterBible {
  return {
    name,
    englishPrompt: 'An agile fantasy ranger wearing a dark green cloak and holding a rune sword',
    silhouetteSummary: 'Slender ranger with hooded cloak and long rune sword',
    colorPalette: ['#1E3A2F', '#B45309', '#E2E8F0', '#38BDF8'],
    outfitDetails: 'Dark green leather armor, brass belt, tall boots',
    accessoriesAndWeapons: 'Rune longsword in right hand',
    characterRightSide: 'Rune longsword in right hand',
    characterLeftSide: 'Open empty left hand',
    backDesign: 'Flowing dark forest cloak',
    proportionsNote: '128px heroic top-down 3/4 RPG proportions',
    isAsymmetrical: true,
    recommendedChromaHex: '#FF00FF',
    negativeConstraints: 'ground shadow, text, borders',
  }
}

function makeTestAudit(passed = true): ModularFusionAudit {
  return {
    proportionLockScore: passed ? 92 : 60,
    fusionNaturalnessScore: passed ? 89 : 55,
    partFidelityScore: passed ? 94 : 62,
    passed,
    missingParts: passed ? [] : ['符文长剑'],
    summary: passed ? '融合自然，比例与装备细节均高度还原。' : '缺少主手武器细节。',
    suggestions: passed ? [] : ['请补全主手武器握持姿态。'],
  }
}

function makeTestCharConfig(stylePackId: string): CharacterConfig {
  return {
    prompt: 'fantasy knight with silver sword and crimson cloak',
    style: 'anime_cel',
    perspective: 'topdown_34',
    spriteSize: 256,
    directionMode: 'mirror_5',
    actionFrameCount: 6,
    actionEngine: 'video_omni',
    sourceRenderMode: 'hd_2d_art',
    stylePackId,
  }
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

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
  expressRouter: ReturnType<typeof createAssetRouter>,
  rawUrl: string
): Promise<MockRouteResult> {
  const parsed = new URL(rawUrl, 'http://localhost')
  const query: Record<string, string> = {}
  parsed.searchParams.forEach((value, key) => {
    query[key] = value
  })
  const headers: Record<string, string> = {}
  const result: MockRouteResult = { statusCode: 200, headers }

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

    expressRouter(req, res, (err?: unknown) => {
      if (err) reject(err)
      else {
        result.statusCode = 404
        resolve()
      }
    })
  })

  return result
}

interface ModularTestHarness {
  tmpRoot: string
  gamesDir: string
  stylesDir: string
  scope: JobScope
  game: GameProject
  stylePack: StylePack
  styleStore: ReturnType<typeof createStylePackStore>
  gameStore: ReturnType<typeof createGameProjectStore>
  modularStore: ReturnType<typeof createModularStore>
  characterStore: ReturnType<typeof createCharacterStore>
  resolveGameContext: (gameId: string) => ResolvedModularJobGameContext
  transparentPng: Buffer
  transparentDataUrl: string
  greenPng: Buffer
  greenDataUrl: string
  magentaPng: Buffer
  magentaDataUrl: string
  writeUpload: (filename: string, data: Buffer) => string
}

function createHarness(tmpRoot: string): ModularTestHarness {
  const gamesDir = path.join(tmpRoot, 'games')
  const stylesDir = path.join(tmpRoot, 'styles')
  fs.mkdirSync(gamesDir, { recursive: true })
  fs.mkdirSync(stylesDir, { recursive: true })

  const transparentPng = makePngBuffer(32, 32, [0, 0, 0, 0], [50, 140, 220, 255])
  const greenPng = makePngBuffer(32, 32, [0, 255, 0, 255], [220, 60, 60, 255])
  const magentaPng = makePngBuffer(32, 32, [255, 0, 255, 255], [40, 180, 90, 255])

  const styleStore = createStylePackStore(stylesDir, { seedStarters: false })
  const createdPack = styleStore.createStylePack({
    id: 'style_mod_test',
    name: '测试奇幻风格',
    status: 'locked',
  })
  styleStore.saveBenchmarkVersion(createdPack.id, {
    slot: 'neutral_char',
    pngBuffer: transparentPng,
    labelZh: '中立标杆试样',
    prompt: 'neutral standard traveler',
  })
  const stylePack = styleStore.loadStylePack(createdPack.id)!
  const anchorDataUrl = styleStore.readStyleAnchorDataUrl(stylePack.id, 'neutral_char')

  const gameStore = createGameProjectStore(gamesDir, styleStore)
  const game = gameStore.createGameProject({
    id: 'game_mod_test',
    name: '体模测试游戏',
    stylePackId: stylePack.id,
  })
  const scoped = gameStore.getScopedStores(game.id)
  const capabilities = normalizeStyleCapabilities(
    stylePack.techSpecs.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const scope: JobScope = { kind: 'game', gameId: game.id }

  const resolveGameContext = (gameId: string): ResolvedModularJobGameContext => {
    if (gameId !== game.id) {
      throw new Error(`游戏项目 "${gameId}" 不存在。`)
    }
    return {
      gameId: game.id,
      game,
      stylePack,
      capabilities,
      styleContext: { pack: stylePack, anchorDataUrl },
      modularStore: scoped.modular,
      characterStore: scoped.characters,
    }
  }

  const writeUpload = (filename: string, data: Buffer): string => {
    const dir = getUploadsDirForScope(scope, { gamesRootDir: gamesDir })
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, filename), data)
    return filename
  }

  return {
    tmpRoot,
    gamesDir,
    stylesDir,
    scope,
    game,
    stylePack,
    styleStore,
    gameStore,
    modularStore: scoped.modular,
    characterStore: scoped.characters,
    resolveGameContext,
    transparentPng,
    transparentDataUrl: toDataUrl(transparentPng.toString('base64'), 'image/png'),
    greenPng,
    greenDataUrl: toDataUrl(greenPng.toString('base64'), 'image/png'),
    magentaPng,
    magentaDataUrl: toDataUrl(magentaPng.toString('base64'), 'image/png'),
    writeUpload,
  }
}

const tempDirs: string[] = []
function makeTmpDir(prefix = 'pf-modjobs-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  mockSdkState.client = null
  geminiScheduler.resetCircuit()
  billingStore.reset({ clearTombstones: true })
})

afterEach(() => {
  mockSdkState.client = null
  geminiScheduler.resetCircuit()
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

// ============================================================================
// 1. ModularStore versionStore + Registry + Immutable AssetRoutes (modular & style)
// ============================================================================

describe('modularStore versionStore, registry & immutable assetRoutes', () => {
  it('manages versions with per-version chromaSource, lossless switching, star/delete guards, and progress', () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)

    expect(h.modularStore.getOverview().progress).toEqual({
      hasBodies: false,
      hasParts: false,
      hasComposites: false,
    })

    // Create draft body (no image yet -> hasBodies remains false)
    const draftBody = h.modularStore.createBaseBody({
      name: '标准女素体',
      stylePackId: h.stylePack.id,
      bodyType: 'female_standard',
      prompt: 'athletic hero base',
    })
    expect(draftBody.activeVersionId).toBeNull()
    expect(h.modularStore.getOverview().progress.hasBodies).toBe(false)

    // Save v1 (transparent) & v2 (#00FF00)
    const { view: afterV1, version: v1 } = h.modularStore.saveBodyImageVersion(draftBody.id, {
      pngBuffer: h.transparentPng,
      label: '透明底素体 v1',
    })
    expect(afterV1.activeVersionId).toBe(v1.id)
    expect(afterV1.chromaSource).toBe('transparent')
    expect(afterV1.imageUrl).toBe(
      `/api/assets/modular/${draftBody.id}/v/${v1.id}/image.png?gameId=${h.game.id}`
    )
    expect(h.modularStore.getOverview().progress.hasBodies).toBe(true)

    const { view: afterV2, version: v2 } = h.modularStore.saveBodyImageVersion(draftBody.id, {
      pngBuffer: h.greenPng,
      label: '绿幕素体 v2',
    })
    expect(afterV2.activeVersionId).toBe(v2.id)
    expect(afterV2.chromaSource).toBe('#00FF00')
    expect(afterV2.versionCount).toBe(2)

    // Star v1 & activate v1 -> chromaSource switches back losslessly to transparent
    h.modularStore.starVersion(draftBody.id, v1.id, true)
    const restored = h.modularStore.activateVersion(draftBody.id, v1.id)
    expect(restored.activeVersionId).toBe(v1.id)
    expect(restored.chromaSource).toBe('transparent')
    expect(restored.versions.find((v) => v.id === v1.id)?.starred).toBe(true)

    // Cannot delete active or starred version; can delete inactive unstarred v2
    expect(() => h.modularStore.deleteVersion(draftBody.id, v1.id)).toThrow(/当前正在使用的版本/)
    const afterDelV2 = h.modularStore.deleteVersion(draftBody.id, v2.id)
    expect(afterDelV2.versionCount).toBe(1)

    // Verify summarizeModularProgress
    expect(
      summarizeModularProgress({
        bodies: [afterDelV2],
        parts: [],
        composites: [],
      })
    ).toEqual({ hasBodies: true, hasParts: false, hasComposites: false })
  })

  it('serves modular (?gameId=) and style (?scope=styles benchmarks & references) via immutable assetRoutes with L-012 compliance', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)

    expect(getAssetRegistryEntry('modular')?.scopeKind).toBe('game')
    expect(getAssetRegistryEntry('style')?.scopeKind).toBe('styles')

    const body = h.modularStore.createBaseBody(
      {
        name: '路由验证素体',
        stylePackId: h.stylePack.id,
        bodyType: 'male_standard',
      },
      { pngBuffer: h.transparentPng, label: 'v1' }
    )
    h.styleStore.updateStylePack(h.stylePack.id, { status: 'draft' })
    const { reference } = h.styleStore.addReferenceImage(h.stylePack.id, {
      buffer: h.magentaPng,
      mimeType: 'image/png',
      label: '风格参考图',
    })
    const styleView = h.styleStore.getView(h.stylePack.id)!
    const benchmarkUrl = styleView.benchmarks.neutral_char!.imageUrl!

    const assetRouter = createAssetRouter({
      gamesRootDir: h.gamesDir,
      stylesRootDir: h.stylesDir,
      verifyGameExists: (id) => id === h.game.id,
    })

    // 1. Modular immutable image (?gameId=)
    const modRes = await invokeAssetRouter(assetRouter, body.imageUrl!)
    expect(modRes.statusCode).toBe(200)
    expect(modRes.headers['cache-control']).toBeUndefined() // L-012
    expect(modRes.sentFile?.options).toMatchObject({
      immutable: true,
      maxAge: 31_536_000 * 1000,
      headers: { 'Content-Type': 'image/png' },
    })
    expect(Buffer.compare(fs.readFileSync(modRes.sentFile!.absPath), h.transparentPng)).toBe(0)

    // 2. Style benchmark (?scope=styles)
    const styleBenchRes = await invokeAssetRouter(assetRouter, benchmarkUrl)
    expect(styleBenchRes.statusCode).toBe(200)
    expect(styleBenchRes.headers['cache-control']).toBeUndefined()
    expect(Buffer.compare(fs.readFileSync(styleBenchRes.sentFile!.absPath), h.transparentPng)).toBe(0)

    // 3. Style reference (?scope=styles)
    const styleRefRes = await invokeAssetRouter(assetRouter, reference.imageUrl)
    expect(styleRefRes.statusCode).toBe(200)
    expect(Buffer.compare(fs.readFileSync(styleRefRes.sentFile!.absPath), h.magentaPng)).toBe(0)

    // 4. Scope mismatches & reserved/traversal paths rejected with 400 (no Cache-Control)
    const wrongScopeStyle = await invokeAssetRouter(
      assetRouter,
      `/api/assets/style/${h.stylePack.id}/v/${styleView.benchmarks.neutral_char!.versionId}/image.png?gameId=${h.game.id}`
    )
    expect(wrongScopeStyle.statusCode).toBe(400)
    expect(wrongScopeStyle.headers['cache-control']).toBeUndefined()

    const wrongScopeMod = await invokeAssetRouter(
      assetRouter,
      `/api/assets/modular/${body.id}/v/${body.activeVersionId}/image.png?scope=styles`
    )
    expect(wrongScopeMod.statusCode).toBe(400)

    const reservedDirRes = await invokeAssetRouter(
      assetRouter,
      `/api/assets/style/_jobs/v/v_1/image.png?scope=styles`
    )
    expect(reservedDirRes.statusCode).toBe(400)

    const traversalRes = await invokeAssetRouter(
      assetRouter,
      `/api/assets/modular/${body.id}/v/${body.activeVersionId}/..%2Fasset.json?gameId=${h.game.id}`
    )
    expect(traversalRes.statusCode).toBe(400)
  })
})

// ============================================================================
// 2. All 4 Modular Jobs: body, part, extractParts (partial retry), compose (master reuse + lineage)
// ============================================================================

describe('modularJobs: body, part, extractParts partial-failure retention, compose master reuse', () => {
  it('runs modular.body and modular.part jobs, pinning asset IDs and saving versions with cost tracking', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })

    const generateBaseBodyMock = vi.fn(async () => {
      const cost = estimateImageCostUsd('1K')
      getJobContext()?.recordCost(cost)
      return {
        imageDataUrl: h.transparentDataUrl,
        interactionId: 'int_body_1',
        estimatedCostUsd: cost,
      }
    })
    const generateEquipmentPartMock = vi.fn(async () => {
      const cost = estimateImageCostUsd('1K')
      getJobContext()?.recordCost(cost)
      return {
        imageDataUrl: h.greenDataUrl,
        interactionId: 'int_part_1',
        estimatedCostUsd: cost,
      }
    })

    const kinds = registerModularJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      uploadOptions: { gamesRootDir: h.gamesDir },
      services: {
        generateBaseBody: generateBaseBodyMock,
        generateEquipmentPart: generateEquipmentPartMock,
      },
    })

    // 1. modular.body creates a body and writes v1
    const refUpload = h.writeUpload('body_ref.png', h.magentaPng)
    const bodyJob = await engine.start(kinds.body, h.scope, {
      name: '精灵女素体',
      bodyType: 'female_standard',
      prompt: 'slender elf archer base',
      referenceUploadId: refUpload,
      imageSize: '1K',
    })
    const bodyFinal = await engine.waitForJob(h.scope, bodyJob.id)
    expect(bodyFinal.state).toBe('succeeded')
    expect(bodyFinal.locks).toHaveLength(1)
    expect(bodyFinal.locks[0]).toMatch(/^modular:body:/)
    expect(bodyFinal.costUsd).toBeCloseTo(estimateImageCostUsd('1K'), 4)
    expect(generateBaseBodyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        bodyType: 'female_standard',
        referenceImageDataUrl: h.magentaDataUrl,
        callLabel: 'body-image',
      })
    )

    const bodies = h.modularStore.listBaseBodies()
    expect(bodies).toHaveLength(1)
    expect(bodies[0].activeVersionId).toBe(bodyFinal.items[0].versionId)
    expect(bodies[0].chromaSource).toBe('transparent')

    // Regenerating same bodyId adds v2 without creating a duplicate body
    const bodyJob2 = await engine.start(kinds.body, h.scope, {
      bodyId: bodies[0].id,
      prompt: 'refined proportions',
    })
    const bodyFinal2 = await engine.waitForJob(h.scope, bodyJob2.id)
    expect(bodyFinal2.state).toBe('succeeded')
    expect(h.modularStore.listBaseBodies()).toHaveLength(1)
    expect(h.modularStore.loadBaseBody(bodies[0].id)!.versionCount).toBe(2)

    // 2. modular.part creates an equipment part and writes v1
    const partJob = await engine.start(kinds.part, h.scope, {
      name: '翡翠符文剑',
      slot: 'weapon_main',
      prompt: 'silver rune longsword with emerald gem',
    })
    const partFinal = await engine.waitForJob(h.scope, partJob.id)
    expect(partFinal.state).toBe('succeeded')
    expect(partFinal.locks[0]).toMatch(/^modular:part:/)
    const parts = h.modularStore.listEquipmentParts()
    expect(parts).toHaveLength(1)
    expect(parts[0].slot).toBe('weapon_main')
    expect(parts[0].chromaSource).toBe('#00FF00')
    expect(generateEquipmentPartMock).toHaveBeenCalledWith(
      expect.objectContaining({
        slot: 'weapon_main',
        callLabel: 'part-image',
      })
    )
  })

  it('retains succeeded items on modular.extractParts partial failure and retries ONLY failed slots via narrowToItems', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })

    // Seed a character with an active master portrait
    const charView = h.characterStore.create({
      id: 'char_knight',
      name: '圣殿骑士',
      config: makeTestCharConfig(h.stylePack.id),
      initialMasterPngBuffer: h.transparentPng,
      initialMasterLabel: '初始定妆',
    })

    let failWeaponOnce = true
    const calledSlots: string[] = []
    const extractMock = vi.fn(async (params: Parameters<ModularJobServices['extractEquipmentPartFromImage']>[0]) => {
      calledSlots.push(params.slot)
      if (params.slot === 'weapon_main' && failWeaponOnce) {
        failWeaponOnce = false
        throw new Error('模拟主手武器提取暂时失败')
      }
      return {
        imageDataUrl: params.slot === 'outfit' ? h.transparentDataUrl : h.greenDataUrl,
        interactionId: `int_ext_${params.slot}`,
        estimatedCostUsd: estimateImageCostUsd('1K'),
      }
    })

    const kinds = registerModularJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: { extractEquipmentPartFromImage: extractMock },
    })

    // Run 3-slot extraction: outfit & head succeed, weapon_main fails
    const job1 = await engine.start(kinds.extractParts, h.scope, {
      characterId: charView.id,
      slots: [
        { slot: 'outfit', name: '圣殿战甲' },
        { slot: 'weapon_main', name: '圣光大剑' },
        { slot: 'head', name: '翼盔' },
      ],
    })
    const final1 = await engine.waitForJob(h.scope, job1.id)

    expect(final1.state).toBe('partial')
    expect(final1.locks).toEqual([`modular:extract:${charView.id}`])
    expect(final1.items.find((i) => i.key === 'outfit')?.state).toBe('succeeded')
    expect(final1.items.find((i) => i.key === 'head')?.state).toBe('succeeded')
    expect(final1.items.find((i) => i.key === 'weapon_main')?.state).toBe('failed')

    // Succeeded items MUST already be persisted with lineage pointing to source character!
    const partsAfterPartial = h.modularStore.listEquipmentParts()
    expect(partsAfterPartial).toHaveLength(2)
    expect(partsAfterPartial.map((p) => p.slot).sort()).toEqual(['head', 'outfit'])
    for (const part of partsAfterPartial) {
      expect(part.extractedFromCharacterId).toBe(charView.id)
      expect(part.lineage).toEqual([
        expect.objectContaining({
          ref: { kind: 'character', id: charView.id, slot: 'master' },
          relation: 'extracted_from',
        }),
      ])
    }

    // Retry via jobEngine.retry -> narrowToItems runs ONLY weapon_main!
    calledSlots.length = 0
    const retryJob = await engine.retry(h.scope, final1.id)
    const retryFinal = await engine.waitForJob(h.scope, retryJob.id)

    expect(retryFinal.state).toBe('succeeded')
    expect(retryFinal.retryOf).toBe(final1.id)
    expect(retryFinal.locks).toEqual([`modular:extract:${charView.id}/weapon_main`])
    expect(calledSlots).toEqual(['weapon_main'])

    // Now all 3 parts exist cleanly with zero duplicates
    const allParts = h.modularStore.listEquipmentParts()
    expect(allParts).toHaveLength(3)
    expect(allParts.map((p) => p.slot).sort()).toEqual(['head', 'outfit', 'weapon_main'])

    // Verify generic registry lineage discovers extracted parts from the source character
    const charDownstream = findDownstreamLineage(
      { scope: h.scope, gamesRootDir: h.gamesDir },
      { kind: 'character', id: charView.id }
    )
    expect(charDownstream).toHaveLength(3)
    expect(charDownstream.every((m) => m.ref.kind === 'modular' && m.relation === 'extracted_from')).toBe(
      true
    )
  })

  it('enforces MODULAR_STEPS gating on compose, reuses Character Master core functions, writes lineage, and imports seamlessly via character.create({ compositeId })', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })

    const builtBible = makeTestBible('星辉游侠')
    const syncedBible: CharacterBible = {
      ...builtBible,
      name: '星辉游侠·锁定版',
      recommendedChromaHex: '#00FF00',
    }

    const composeImageMock = vi.fn(
      async (params: Parameters<ModularJobServices['composeModularImage']>[0]) => ({
        imageDataUrl: h.transparentDataUrl,
        interactionId: 'int_comp_1',
        recipe: {
          baseBodyId: params.body.id,
          baseBodyName: params.body.name,
          baseBodyImageUrl: params.body.imageUrl,
          equippedPartIds: Object.fromEntries(params.parts.map((p) => [p.part.slot, p.part.id])),
          equippedPartSummaries: Object.fromEntries(
            params.parts.map((p) => [
              p.part.slot,
              { id: p.part.id, name: p.part.name, imageUrl: p.part.imageUrl },
            ])
          ),
        },
        syntheticConfig: makeTestCharConfig(h.stylePack.id),
        indexedParts: params.parts.map((p, idx) => ({
          slot: p.part.slot,
          name: p.part.name,
          prompt: p.part.prompt,
          imageIndex: idx + 2,
          dataUrl: p.dataUrl,
        })),
        baseImageUrlForPrompt: params.bodyDataUrl,
        effectiveMode: params.mode,
        estimatedCostUsd: estimateImageCostUsd('1K'),
      })
    )
    const buildBibleMock = vi.fn(async () => builtBible)
    const syncBibleMock = vi.fn(async () => syncedBible)
    const auditMock = vi.fn(async () => ({
      audit: makeTestAudit(true),
      costUsd: estimateTextCostUsd(),
    }))

    const kinds = registerModularJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: {
        composeModularImage: composeImageMock,
        buildCharacterBible: buildBibleMock,
        syncBibleFromMasterImage: syncBibleMock,
        auditModularComposition: auditMock,
      },
    })

    // Step gating: compose MUST reject before any body exists
    await expect(
      engine.start(kinds.compose, h.scope, {
        baseBodyId: 'nonexistent',
        equippedPartIds: { outfit: 'p1' },
      })
    ).rejects.toBeInstanceOf(StepNotReadyError)

    // Seed body + 2 parts
    const body = h.modularStore.createBaseBody(
      {
        name: '标准女素体',
        stylePackId: h.stylePack.id,
        bodyType: 'female_standard',
        scaleClass: 'tall',
        heightScale: 1.18,
      },
      { pngBuffer: h.transparentPng }
    )
    const outfit = h.modularStore.createEquipmentPart(
      { name: '森绿猎装', slot: 'outfit', stylePackId: h.stylePack.id, prompt: 'forest ranger outfit' },
      { pngBuffer: h.transparentPng }
    )
    const weapon = h.modularStore.createEquipmentPart(
      { name: '符文长剑', slot: 'weapon_main', stylePackId: h.stylePack.id, prompt: 'rune sword' },
      { pngBuffer: h.greenPng }
    )

    // Run modular.compose
    const composeJob = await engine.start(kinds.compose, h.scope, {
      name: '星辉游侠定妆',
      mode: 'full_dress',
      baseBodyId: body.id,
      equippedPartIds: {
        outfit: outfit.id,
        weapon_main: weapon.id,
      },
    })
    const composeFinal = await engine.waitForJob(h.scope, composeJob.id)
    expect(composeFinal.state).toBe('succeeded')
    expect(composeFinal.locks[0]).toMatch(/^modular:composite:/)

    // Assert Character Master core functions (`buildCharacterBible` & `syncBibleFromMasterImage`) were directly reused!
    expect(composeImageMock).toHaveBeenCalledTimes(1)
    expect(buildBibleMock).toHaveBeenCalledTimes(1)
    expect(buildBibleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        stylePackId: h.stylePack.id,
        perspective: h.stylePack.techSpecs.perspective,
      }),
      expect.anything(),
      null,
      h.stylePack
    )
    expect(syncBibleMock).toHaveBeenCalledTimes(1)
    expect(syncBibleMock).toHaveBeenCalledWith(builtBible, h.transparentDataUrl, expect.anything())
    expect(auditMock).toHaveBeenCalledTimes(1)

    // Verify persisted composite view + lineage (body + both parts)
    const composites = h.modularStore.listComposites()
    expect(composites).toHaveLength(1)
    const comp = composites[0]
    expect(comp.name).toBe('星辉游侠定妆')
    expect(comp.bible.name).toBe('星辉游侠·锁定版')
    expect(comp.chromaHex).toBe('#00FF00')
    expect(comp.chromaSource).toBe('transparent')
    expect(comp.audit?.passed).toBe(true)
    expect(comp.imageUrl).toContain(`/api/assets/modular/${comp.id}/v/${comp.activeVersionId}/`)
    expect(comp.lineage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: { kind: 'modular', id: body.id, slot: 'body' },
          relation: 'uses_body',
        }),
        expect.objectContaining({
          ref: { kind: 'modular', id: outfit.id, slot: 'part' },
          relation: 'equips_part',
        }),
        expect.objectContaining({
          ref: { kind: 'modular', id: weapon.id, slot: 'part' },
          relation: 'equips_part',
        }),
      ])
    )

    // Verify seamless handoff to Character Workshop via real `character.create({ compositeId })` tRPC mutation!
    const gameStoreMod = await import('../../storage/gameProjectStore.js')
    const styleStoreMod = await import('../../storage/stylePackStore.js')
    vi.spyOn(gameStoreMod, 'loadGameProject').mockImplementation((id) =>
      h.gameStore.loadGameProject(id)
    )
    vi.spyOn(gameStoreMod, 'getGameScopedStores').mockImplementation((id) =>
      h.gameStore.getScopedStores(id)
    )
    vi.spyOn(gameStoreMod, 'findGamesReferencingStylePack').mockImplementation((id) =>
      h.gameStore.findGamesReferencingStylePack(id)
    )
    vi.spyOn(gameStoreMod, 'updateGameProject').mockImplementation((id, patch) =>
      h.gameStore.updateGameProject(id, patch)
    )
    vi.spyOn(styleStoreMod, 'loadStylePack').mockImplementation((id, findRefs) =>
      h.styleStore.loadStylePack(id, findRefs)
    )
    vi.spyOn(styleStoreMod, 'readStyleAnchorDataUrl').mockImplementation((id, slot) =>
      h.styleStore.readStyleAnchorDataUrl(id, slot)
    )

    const charRouter = createCharacterRouter({ engine })
    const testRouter = router({ character: charRouter })
    const charCaller = createCallerFactory(testRouter)({})

    const createdChar = await charCaller.character.create({
      gameId: h.game.id,
      compositeId: comp.id,
    })

    expect(createdChar.master).not.toBeNull()
    expect(createdChar.name).toBe('星辉游侠定妆')
    expect(createdChar.bible?.name).toBe('星辉游侠·锁定版')
    expect(createdChar.config.modularRecipe?.baseBodyId).toBe(body.id)
    expect(createdChar.config.scaleClass).toBe('tall')
    expect(createdChar.config.heightScale).toBe(1.18)
    expect(createdChar.lineage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: { kind: 'modular', id: comp.id, slot: 'composite' },
          relation: 'composed_from',
        }),
      ])
    )
    expect(h.modularStore.loadComposite(comp.id)?.linkedCharacterId).toBe(createdChar.id)

    // Verify cross-asset lineage delete protection for body, part, AND composite!
    const scopeCtx = { scope: h.scope, gamesRootDir: h.gamesDir }
    expect(
      findDownstreamLineage(scopeCtx, { kind: 'modular', id: body.id, slot: 'body' }).map(
        (m) => m.ref.id
      )
    ).toEqual([comp.id])
    expect(
      findDownstreamLineage(scopeCtx, { kind: 'modular', id: outfit.id, slot: 'part' }).map(
        (m) => m.ref.id
      )
    ).toEqual([comp.id])
    expect(
      findDownstreamLineage(scopeCtx, { kind: 'modular', id: comp.id, slot: 'composite' }).map(
        (m) => m.ref
      )
    ).toEqual([{ kind: 'character', id: createdChar.id }])
  })
})

// ============================================================================
// 3. Hierarchical Lock Conflicts, $0 Resume & Remote Cancellation
// ============================================================================

describe('modularJobs: hierarchical lock conflicts, $0 resume & remote cancellation', () => {
  it('blocks conflicting locks on body, part, extractParts (parent vs child slot), and composite', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })

    const body = h.modularStore.createBaseBody(
      { name: '锁测试素体', stylePackId: h.stylePack.id, bodyType: 'male_standard' },
      { pngBuffer: h.transparentPng }
    )
    const outfit = h.modularStore.createEquipmentPart(
      { name: '锁测试盔甲', slot: 'outfit', stylePackId: h.stylePack.id, prompt: 'iron armor' },
      { pngBuffer: h.transparentPng }
    )
    const comp = h.modularStore.createComposite(
      {
        name: '锁测试融合',
        mode: 'full_dress',
        stylePackId: h.stylePack.id,
        interactionId: 'int_seed',
        bible: makeTestBible(),
        chromaHex: '#00FF00',
        recipe: { baseBodyId: body.id, equippedPartIds: { outfit: outfit.id } },
        audit: null,
      },
      { pngBuffer: h.transparentPng }
    )
    const charView = h.characterStore.create({
      id: 'char_lock_test',
      name: '锁测试角色',
      config: makeTestCharConfig(h.stylePack.id),
      initialMasterPngBuffer: h.transparentPng,
    })

    const bodyGate = deferred<void>()
    const extractGate = deferred<void>()
    const composeGate = deferred<void>()

    const kinds = registerModularJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: {
        generateBaseBody: async () => {
          await bodyGate.promise
          return {
            imageDataUrl: h.transparentDataUrl,
            interactionId: 'int_b',
            estimatedCostUsd: 0.0346,
          }
        },
        extractEquipmentPartFromImage: async ({ slot }) => {
          await extractGate.promise
          return {
            imageDataUrl: h.transparentDataUrl,
            interactionId: `int_e_${slot}`,
            estimatedCostUsd: 0.0346,
          }
        },
        composeModularImage: async (params) => {
          await composeGate.promise
          return {
            imageDataUrl: h.transparentDataUrl,
            interactionId: 'int_c',
            recipe: { baseBodyId: params.body.id, equippedPartIds: { outfit: outfit.id } },
            syntheticConfig: makeTestCharConfig(h.stylePack.id),
            indexedParts: [],
            baseImageUrlForPrompt: params.bodyDataUrl,
            effectiveMode: 'full_dress',
            estimatedCostUsd: 0.0346,
          }
        },
        buildCharacterBible: async () => makeTestBible(),
        syncBibleFromMasterImage: async (b) => b,
      },
    })

    // 1. Body lock conflict (`modular:body:<id>`)
    const b1 = await engine.start(kinds.body, h.scope, { bodyId: body.id })
    await expect(engine.start(kinds.body, h.scope, { bodyId: body.id })).rejects.toBeInstanceOf(
      JobLockConflictError
    )

    // 2. Hierarchical extractParts conflict: multi-slot `modular:extract:<charId>` blocks single-slot `modular:extract:<charId>/head`
    const e1 = await engine.start(kinds.extractParts, h.scope, {
      characterId: charView.id,
      slots: ['outfit', 'weapon_main'],
    })
    await expect(
      engine.start(kinds.extractParts, h.scope, {
        characterId: charView.id,
        slots: ['head'],
      })
    ).rejects.toBeInstanceOf(JobLockConflictError)

    // 3. Composite lock conflict (`modular:composite:<id>`)
    const c1 = await engine.start(kinds.compose, h.scope, {
      compositeId: comp.id,
      baseBodyId: body.id,
      equippedPartIds: { outfit: outfit.id },
      skipAudit: true,
    })
    await expect(
      engine.start(kinds.compose, h.scope, {
        compositeId: comp.id,
        baseBodyId: body.id,
        equippedPartIds: { outfit: outfit.id },
        skipAudit: true,
      })
    ).rejects.toBeInstanceOf(JobLockConflictError)

    bodyGate.resolve()
    extractGate.resolve()
    composeGate.resolve()
    await Promise.all([
      engine.waitForJob(h.scope, b1.id),
      engine.waitForJob(h.scope, e1.id),
      engine.waitForJob(h.scope, c1.id),
    ])
  })

  it('supports $0 resume via recorded callLabel interactionId and invokes remote interactions.cancel on cancel()', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })

    const imgBase64 = h.transparentPng.toString('base64')
    const createSpy = vi.fn()
    const getSpy = vi.fn()
    const cancelSpy = vi.fn(async () => ({ id: 'int_cancel_me', status: 'cancelled' }))

    // --- Part A: $0 resume after simulated failure ---
    let firstPollFail = true
    createSpy.mockImplementation(async () => ({
      id: 'int_resume_body',
      status: 'in_progress',
    }))
    getSpy.mockImplementation(async () => {
      if (firstPollFail) {
        firstPollFail = false
        throw new Error('401 temporary auth blip')
      }
      return {
        id: 'int_resume_body',
        status: 'completed',
        output_image: { data: imgBase64, mime_type: 'image/png' },
      }
    })
    mockSdkState.client = {
      interactions: { create: createSpy, get: getSpy, cancel: cancelSpy },
    }

    const kinds = registerModularJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: {
        // Use the REAL generateBaseBody (which delegates to callGemini with background: true + callLabel)
        generateBaseBody,
      },
    })

    const failedJob = await engine.start(kinds.body, h.scope, {
      name: '续传验证素体',
      bodyType: 'female_standard',
    })
    const failedFinal = await engine.waitForJob(h.scope, failedJob.id)
    expect(failedFinal.state).toBe('failed')
    expect(failedFinal.items[0].interactions['body-image']).toBe('int_resume_body')
    expect(createSpy).toHaveBeenCalledTimes(1)

    // Retry MUST resume via interactions.get('int_resume_body') at $0 without calling interactions.create again!
    const resumedJob = await engine.retry(h.scope, failedFinal.id)
    const resumedFinal = await engine.waitForJob(h.scope, resumedJob.id)
    expect(resumedFinal.state).toBe('succeeded')
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(getSpy).toHaveBeenCalledWith('int_resume_body', null, expect.anything())
    // First attempt crashed before completion ($0 billed then), so resumed completion bills ONCE
    expect(resumedFinal.costUsd).toBeGreaterThan(0.04)
    expect(resumedFinal.costUsd).toBeLessThan(0.1)
    expect(billingStore.hasInteraction('int_resume_body')).toBe(true)

    // --- Part B: Remote cancel via interactions.cancel(id) ---
    const submittedGate = deferred<void>()
    createSpy.mockReset()
    getSpy.mockReset()
    cancelSpy.mockClear()

    createSpy.mockImplementation(async () => {
      queueMicrotask(() => submittedGate.resolve())
      return { id: 'int_cancel_me', status: 'in_progress' }
    })
    getSpy.mockImplementation(async () => ({
      id: 'int_cancel_me',
      status: 'in_progress',
    }))

    const bodyForCancel = h.modularStore.createBaseBody({
      name: '取消测试素体',
      stylePackId: h.stylePack.id,
      bodyType: 'heavy_warrior',
    })

    const cancelTarget = await engine.start(kinds.body, h.scope, {
      bodyId: bodyForCancel.id,
    })
    await submittedGate.promise
    await new Promise((r) => setTimeout(r, 40))

    engine.cancel(h.scope, cancelTarget.id)
    const cancelledFinal = await engine.waitForJob(h.scope, cancelTarget.id)
    expect(cancelledFinal.state).toBe('cancelled')
    expect(cancelSpy).toHaveBeenCalledWith('int_cancel_me', null, expect.anything())
    // No stale image version was written after cancellation
    expect(h.modularStore.loadBaseBody(bodyForCancel.id)?.activeVersionId).toBeNull()
  })
})

// ============================================================================
// 4. Modular tRPC Router: CRUD, Upload, Versions, PaperDollRig & Delete Protection
// ============================================================================

describe('modularRouter tRPC endpoints & delete protection', () => {
  it('enforces lineage delete protection on deleteBody / deletePart / deleteComposite and supports uploadAsset, versions & PaperDollRig', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)

    // Temporarily register a matching game in defaultGameProjectStore? NO — never pollute real workspace!
    // Instead, test createModularRouter procedures directly with an isolated tRPC test router wrapping
    // modularStore & gameProjectStore, verifying every Zod schema, delete protection, upload, and version endpoint.
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })
    const kinds = createModularJobKinds({
      resolveGameContext: h.resolveGameContext,
      uploadOptions: { gamesRootDir: h.gamesDir },
      services: {
        generateBaseBody: async () => ({
          imageDataUrl: h.transparentDataUrl,
          interactionId: 'int_r_body',
          estimatedCostUsd: 0.0346,
        }),
      },
    })
    engine.register(kinds.body)

    let persistedRig: PaperDollRigConfig | null = null
    const modRouter = createModularRouter({
      engine,
      kinds,
      uploadOptions: { gamesRootDir: h.gamesDir },
      gamesRootDir: h.gamesDir,
      updateGamePaperDollRig: (_gameId, rig) => {
        persistedRig = rig
        h.gameStore.updateGameProject(h.game.id, { paperDollRig: rig })
      },
    })

    // Test router procedure execution by intercepting `gameProcedure` lookup via spy on defaultGameProjectStore?
    // Even cleaner: use vi.spyOn on `gameProjectStore` & `stylePackStore` exports used by `gameProcedure`!
    const gameStoreMod = await import('../../storage/gameProjectStore.js')
    const styleStoreMod = await import('../../storage/stylePackStore.js')
    vi.spyOn(gameStoreMod, 'loadGameProject').mockImplementation((id) =>
      h.gameStore.loadGameProject(id)
    )
    vi.spyOn(gameStoreMod, 'getGameScopedStores').mockImplementation((id) =>
      h.gameStore.getScopedStores(id)
    )
    vi.spyOn(gameStoreMod, 'findGamesReferencingStylePack').mockImplementation((id) =>
      h.gameStore.findGamesReferencingStylePack(id)
    )
    vi.spyOn(styleStoreMod, 'loadStylePack').mockImplementation((id, findRefs) =>
      h.styleStore.loadStylePack(id, findRefs)
    )
    vi.spyOn(styleStoreMod, 'readStyleAnchorDataUrl').mockImplementation((id, slot) =>
      h.styleStore.readStyleAnchorDataUrl(id, slot)
    )

    const testApp = router({ modular: modRouter })
    const caller = createCallerFactory(testApp)({})

    // 1. promoteStyleAnchor ($0) + createBody via uploadId
    const promoted = await caller.modular.promoteStyleAnchor({
      gameId: h.game.id,
      name: '标杆素体',
      bodyType: 'male_standard',
    })
    expect(promoted.activeVersionId).not.toBeNull()
    expect(promoted.imageUrl).toContain(`/api/assets/modular/${promoted.id}/v/`)

    const uploadBodyId = h.writeUpload('custom_body.png', h.greenPng)
    const uploadedBody = await caller.modular.uploadAsset({
      gameId: h.game.id,
      uploadId: uploadBodyId,
      subKind: 'body',
      purpose: 'image',
      name: '自绘女素体',
      bodyType: 'female_standard',
    })
    expect(uploadedBody.asset.subKind).toBe('body')
    expect(uploadedBody.versionId).not.toBeNull()

    // Upload a reference image onto that body
    const refUpId = h.writeUpload('body_ref2.png', h.magentaPng)
    const refRes = await caller.modular.uploadAsset({
      gameId: h.game.id,
      uploadId: refUpId,
      id: uploadedBody.asset.id,
      purpose: 'reference',
    })
    expect(refRes.asset.subKind === 'body' && refRes.asset.referenceImageUrl).toBeTruthy()

    // Upload v2 image onto body & switch/star/delete versions
    const v2UpId = h.writeUpload('body_v2.png', h.transparentPng)
    const v2Res = await caller.modular.uploadAsset({
      gameId: h.game.id,
      uploadId: v2UpId,
      id: uploadedBody.asset.id,
      purpose: 'image',
      label: '手工修订 v2',
    })
    expect(v2Res.asset.versionCount).toBe(2)

    await caller.modular.starVersion({
      gameId: h.game.id,
      id: uploadedBody.asset.id,
      versionId: uploadedBody.versionId!,
      starred: true,
    })
    const switched = await caller.modular.activateVersion({
      gameId: h.game.id,
      id: uploadedBody.asset.id,
      versionId: uploadedBody.versionId!,
    })
    expect(switched.activeVersionId).toBe(uploadedBody.versionId)

    const afterDelV2 = await caller.modular.deleteVersion({
      gameId: h.game.id,
      id: uploadedBody.asset.id,
      versionId: v2Res.versionId!,
    })
    expect(afterDelV2.versionCount).toBe(1)

    // 2. Create part via uploadId & create composite referencing body + part
    const partUpId = h.writeUpload('sword.png', h.transparentPng)
    const part = await caller.modular.createPart({
      gameId: h.game.id,
      name: '星陨长剑',
      slot: 'weapon_main',
      prompt: 'starlight sword',
      uploadId: partUpId,
    })
    const comp = h.modularStore.createComposite(
      {
        name: '星陨剑士',
        mode: 'full_dress',
        stylePackId: h.stylePack.id,
        interactionId: 'int_comp_del',
        bible: makeTestBible('星陨剑士'),
        chromaHex: '#00FF00',
        recipe: {
          baseBodyId: uploadedBody.asset.id,
          baseBodyName: uploadedBody.asset.name,
          equippedPartIds: { weapon_main: part.id },
          equippedPartSummaries: { weapon_main: { id: part.id, name: part.name } },
        },
        audit: makeTestAudit(true),
      },
      { pngBuffer: h.transparentPng }
    )

    // Overview & get surface downstream references + progress
    const overview = await caller.modular.overview({ gameId: h.game.id })
    expect(overview.progress).toEqual({
      hasBodies: true,
      hasParts: true,
      hasComposites: true,
    })
    expect(overview.downstreamReferences[uploadedBody.asset.id]).toHaveLength(1)
    expect(overview.downstreamReferences[part.id]).toHaveLength(1)

    const bodyDetail = await caller.modular.get({
      gameId: h.game.id,
      id: uploadedBody.asset.id,
    })
    expect(bodyDetail.downstreamReferences[0].ref.id).toBe(comp.id)

    // 3. Delete protection blocks deleting referenced body & part unless force=true
    await expect(
      caller.modular.deleteBody({ gameId: h.game.id, id: uploadedBody.asset.id })
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('删除保护'),
    })
    await expect(
      caller.modular.deletePart({ gameId: h.game.id, id: part.id })
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('删除保护'),
    })

    // Import composite into character -> composite is ALSO delete-protected!
    h.characterStore.create({
      name: '角色星陨剑士',
      config: makeTestCharConfig(h.stylePack.id),
      lineage: [
        {
          ref: { kind: 'modular', id: comp.id, slot: 'composite' },
          relation: 'composed_from',
        },
      ],
    })
    await expect(
      caller.modular.deleteComposite({ gameId: h.game.id, id: comp.id })
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('删除保护'),
    })

    // Force delete succeeds cleanly
    const forceDel = await caller.modular.deleteComposite({
      gameId: h.game.id,
      id: comp.id,
      force: true,
    })
    expect(forceDel).toEqual({ ok: true, deletedId: comp.id })

    // Once composite is removed, body & part can be deleted cleanly without force!
    await expect(
      caller.modular.deletePart({ gameId: h.game.id, id: part.id })
    ).resolves.toEqual({ ok: true, deletedId: part.id })
    await expect(
      caller.modular.deleteBody({ gameId: h.game.id, id: uploadedBody.asset.id })
    ).resolves.toEqual({ ok: true, deletedId: uploadedBody.asset.id })

    // 4. updatePaperDollRig persists to game project
    const rig: PaperDollRigConfig = {
      baseBodyId: promoted.id,
      equippedPartIds: {},
      sockets: DEFAULT_PAPER_DOLL_SOCKETS,
    }
    const rigRes = await caller.modular.updatePaperDollRig({
      gameId: h.game.id,
      paperDollRig: rig,
    })
    expect(rigRes.paperDollRig.baseBodyId).toBe(promoted.id)
    expect(persistedRig).toEqual(rig)
    expect(h.gameStore.loadGameProject(h.game.id)?.paperDollRig?.baseBodyId).toBe(promoted.id)

    // 5. Trigger modular.generateBody through tRPC mutation
    const genRes = await caller.modular.generateBody({
      gameId: h.game.id,
      name: 'tRPC 生成素体',
      bodyType: 'agile_youth',
    })
    expect(genRes.jobId).toBeTruthy()
    const genDone = await engine.waitForJob(h.scope, genRes.jobId)
    expect(genDone.state).toBe('succeeded')
  })
})
