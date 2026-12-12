import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Request, Response } from 'express'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobScope } from '../../../shared/jobs.js'
import { PROP_STEPS, resolveSteps, StepNotReadyError, UI_STEPS } from '../../../shared/pipelines.js'
import {
  estimateSvgLayeringUnitUsd,
  normalizeStyleCapabilities,
  type GameProject,
  type StylePack,
} from '../../../shared/types.js'
import { createAssetRouter } from '../../assets/assetRoutes.js'
import { findDownstreamLineage, getAssetRegistryEntry } from '../../assets/registry.js'
import { estimateImageCostUsd, estimateTextCostUsd } from '../../config.js'
import { billingStore } from '../../storage/billingStore.js'
import { getUploadsDirForScope } from '../../storage/fsUtils.js'
import { createGameProjectStore } from '../../storage/gameProjectStore.js'
import {
  PROP_BASE_SLOT,
  PROP_REFERENCE_SLOT,
  propVariantSlot,
  summarizePropProgress,
  type PropStore,
} from '../../storage/propStore.js'
import { createStylePackStore } from '../../storage/stylePackStore.js'
import {
  summarizeUiProgress,
  UI_BASE_SLOT,
  UI_REFERENCE_SLOT,
  type UiStore,
} from '../../storage/uiStore.js'
import { createPropRouter } from '../../trpc/routers/prop.js'
import { createSceneRouter } from '../../trpc/routers/scene.js'
import { createUiRouter } from '../../trpc/routers/ui.js'
import { createCallerFactory, router } from '../../trpc/trpc.js'
import { geminiScheduler } from '../geminiScheduler.js'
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
              pollIntervalMs: 30,
            }
          : options
      )
    ),
  }
})

import { estimateNineSliceMarginsFromPng } from '../../services/uiDirector.js'
import {
  registerPropJobKinds,
  type PropJobServices,
  type ResolvedPropJobGameContext,
} from '../kinds/propJobs.js'
import {
  registerUiJobKinds,
  type ResolvedUiJobGameContext,
  type UiJobServices,
} from '../kinds/uiJobs.js'

// ----------------------------------------------------------------------------
// Deterministic PNG, SVG, Mock Interaction & Harness Helpers
// ----------------------------------------------------------------------------

function paintPng(
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number, number]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y)
      const o = (y * width + x) * 4
      png.data[o] = r
      png.data[o + 1] = g
      png.data[o + 2] = b
      png.data[o + 3] = a
    }
  }
  return PNG.sync.write(png)
}

function makeCompletedImageInteraction(
  id: string,
  items: Array<{ data: string; mime_type: string }>
) {
  return {
    id,
    status: 'completed',
    steps: [
      {
        type: 'model_output',
        content: items.map((item) => ({
          type: 'image',
          data: item.data,
          mime_type: item.mime_type,
        })),
      },
    ],
  }
}

function makeCompletedTextInteraction(id: string, text: string) {
  return {
    id,
    status: 'completed',
    output_text: text,
  }
}

/**
 * Create a realistic 9-slice framed panel PNG:
 * outer margin (4px), bronze frame border (14px thick), calm dark indigo interior.
 */
function makeFramedPanelPng(
  size = 80,
  backdrop: 'transparent' | 'white' | 'green' = 'transparent'
): Buffer {
  return paintPng(size, size, (x, y) => {
    const inOuter = x < 4 || x >= size - 4 || y < 4 || y >= size - 4
    if (inOuter) {
      if (backdrop === 'white') return [255, 255, 255, 255]
      if (backdrop === 'green') return [0, 255, 0, 255]
      return [0, 0, 0, 0]
    }
    const inBorder = x < 18 || x >= size - 18 || y < 18 || y >= size - 18
    if (inBorder) {
      return [172, 132, 68, 255]
    }
    return [24, 30, 56, 255]
  })
}

/**
 * Create an opaque white-backdrop UI frame with an enclosed white hollow bar track
 * (matching Nano Banana 3 `svg_layering` output that L-015 must peel cleanly).
 */
function makeOpaqueWhiteUiBarPng(width = 96, height = 48): Buffer {
  return paintPng(width, height, (x, y) => {
    if (x < 6 || x >= width - 6 || y < 6 || y >= height - 6) {
      return [255, 255, 255, 255]
    }
    if (x >= 18 && x < width - 18 && y >= 15 && y < height - 15) {
      return [254, 254, 254, 255]
    }
    return [64, 46, 30, 255]
  })
}

function makeLayeredSvgWithWhiteEmbeddedPng(pngBuf: Buffer): string {
  const b64 = pngBuf.toString('base64')
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 48">',
    '  <g id="layer-frame-outer">',
    `    <image width="96" height="48" href="data:image/png;base64,${b64}" />`,
    '  </g>',
    '  <g id="layer-corner-ornaments">',
    '    <rect x="6" y="6" width="10" height="10" fill="#d4af37" />',
    '  </g>',
    '  <g id="layer-inner-bevel">',
    '    <rect x="16" y="13" width="64" height="22" fill="none" stroke="#8b6b3e" />',
    '  </g>',
    '</svg>',
  ].join('\n')
}

function makePropIconPng(
  size = 64,
  bodyRgb: [number, number, number] = [210, 48, 62],
  backdrop: 'transparent' | 'magenta' | 'green' = 'transparent'
): Buffer {
  return paintPng(size, size, (x, y) => {
    const cx = size / 2
    const cy = size / 2
    if (Math.hypot(x - cx, y - cy) <= size * 0.3) {
      return [bodyRgb[0], bodyRgb[1], bodyRgb[2], 255]
    }
    if (backdrop === 'magenta') return [255, 0, 255, 255]
    if (backdrop === 'green') return [0, 255, 0, 255]
    return [0, 0, 0, 0]
  })
}

interface MockRouteResult {
  statusCode: number
  headers: Record<string, string>
  jsonBody?: unknown
  sentFile?: { absPath: string; options: Record<string, unknown> }
}

async function invokeAssetRouter(
  assetRouter: ReturnType<typeof createAssetRouter>,
  urlPath: string
): Promise<MockRouteResult> {
  const qIdx = urlPath.indexOf('?')
  const rawPathname = qIdx >= 0 ? urlPath.slice(0, qIdx) : urlPath
  const rawSearch = qIdx >= 0 ? urlPath.slice(qIdx) : ''
  const searchParams = new URLSearchParams(rawSearch)
  const query: Record<string, string> = {}
  searchParams.forEach((v, k) => {
    query[k] = v
  })
  const headers: Record<string, string> = {}
  const result: MockRouteResult = { statusCode: 200, headers }

  await new Promise<void>((resolve, reject) => {
    const req = {
      method: 'GET',
      url: rawPathname + rawSearch,
      originalUrl: rawPathname + rawSearch,
      path: rawPathname,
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

    assetRouter(req, res, (err?: unknown) => {
      if (err) reject(err)
      else resolve()
    })
  })

  return result
}

async function waitForCondition(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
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

function buildTestEnvironment(options: {
  artRoute?: 'hd_2d' | 'pixel'
  allowUiSvgLayering?: boolean
  uiServices?: Partial<UiJobServices>
  propServices?: Partial<PropJobServices>
} = {}) {
  const rootDir = makeTempDir('pf-prop-ui-jobs-')
  const stylesRootDir = path.join(rootDir, 'styles')
  const gamesRootDir = path.join(rootDir, 'games')
  const styleStore = createStylePackStore(stylesRootDir, { seedStarters: true })
  const gameStore = createGameProjectStore(gamesRootDir, styleStore)

  const artRoute = options.artRoute ?? 'hd_2d'
  const packs = styleStore.listStylePacks()
  const basePackSummary = packs.find((p) => p.artRoute === artRoute) ?? packs[0]!
  let stylePack: StylePack = styleStore.loadStylePack(basePackSummary.id)!
  if (options.allowUiSvgLayering !== undefined) {
    styleStore.updateStylePack(stylePack.id, { status: 'draft' })
    stylePack = styleStore.updateStylePack(stylePack.id, {
      capabilities: {
        ...(stylePack.capabilities || {}),
        allowUiSvgLayering: options.allowUiSvgLayering,
      },
    })
  }

  const game: GameProject = gameStore.createGameProject({
    name: artRoute === 'pixel' ? '像素测试游戏' : '高清测试游戏',
    stylePackId: stylePack.id,
  })
  const stores = gameStore.getScopedStores(game.id)
  const capabilities = normalizeStyleCapabilities(
    stylePack.techSpecs.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const scope: JobScope = { kind: 'game', gameId: game.id }

  const engine = createJobEngine({
    gamesRootDir,
    stylesRootDir,
    progressThrottleMs: 0,
  })

  const resolveUiContext = (gameId: string): ResolvedUiJobGameContext => {
    if (gameId !== game.id) throw new Error(`游戏项目 "${gameId}" 不存在。`)
    return {
      gameId: game.id,
      game,
      stylePack,
      capabilities,
      styleContext: { pack: stylePack, anchorDataUrl: null },
      uiStore: stores.ui,
    }
  }

  const resolvePropContext = (gameId: string): ResolvedPropJobGameContext => {
    if (gameId !== game.id) throw new Error(`游戏项目 "${gameId}" 不存在。`)
    return {
      gameId: game.id,
      game,
      stylePack,
      capabilities,
      styleContext: { pack: stylePack, anchorDataUrl: null },
      propStore: stores.props,
      modularStore: stores.modular,
    }
  }

  const uiKinds = registerUiJobKinds(engine, {
    resolveGameContext: resolveUiContext,
    uploadOptions: { gamesRootDir },
    services: options.uiServices,
  })

  const propKinds = registerPropJobKinds(engine, {
    resolveGameContext: resolvePropContext,
    uploadOptions: { gamesRootDir },
    services: options.propServices,
  })

  return {
    rootDir,
    stylesRootDir,
    gamesRootDir,
    styleStore,
    gameStore,
    stylePack,
    capabilities,
    game,
    scope,
    stores,
    engine,
    uiKinds,
    propKinds,
    resolveUiContext,
    resolvePropContext,
  }
}

async function spyGameProcedureStores(env: ReturnType<typeof buildTestEnvironment>) {
  const gameStoreMod = await import('../../storage/gameProjectStore.js')
  const styleStoreMod = await import('../../storage/stylePackStore.js')
  vi.spyOn(gameStoreMod, 'loadGameProject').mockImplementation((id) =>
    env.gameStore.loadGameProject(id)
  )
  vi.spyOn(gameStoreMod, 'getGameScopedStores').mockImplementation((id) =>
    env.gameStore.getScopedStores(id)
  )
  vi.spyOn(gameStoreMod, 'findGamesReferencingStylePack').mockImplementation((id) =>
    env.gameStore.findGamesReferencingStylePack(id)
  )
  vi.spyOn(gameStoreMod, 'updateGameProject').mockImplementation((id, patch) =>
    env.gameStore.updateGameProject(id, patch)
  )
  vi.spyOn(styleStoreMod, 'loadStylePack').mockImplementation((id, findRefs) =>
    env.styleStore.loadStylePack(id, findRefs)
  )
  vi.spyOn(styleStoreMod, 'readStyleAnchorDataUrl').mockImplementation((id, slot) =>
    env.styleStore.readStyleAnchorDataUrl(id, slot)
  )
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
    const dir = tempDirs.pop()!
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

// ============================================================================
// 1. UI Workshop: versionStore, uiJobs, L-015 peeling, $0 Resume/Cancel & tRPC
// ============================================================================

describe('Phase 4 UI Workshop: versionStore, uiJobs, L-015 peeling & assetRoutes', () => {
  it('stores UI base/reference versions with chromaSource, switches versions atomically, and serves immutable assets via assetRoutes', async () => {
    const env = buildTestEnvironment()
    const uiStore: UiStore = env.stores.ui

    expect(getAssetRegistryEntry('ui')?.primarySlot).toBe(UI_BASE_SLOT)

    const draft = uiStore.create({
      name: '圣殿对话框',
      category: 'panel',
      prompt: 'ornate silver-gold RPG dialog panel',
      stylePackId: env.stylePack.id,
    })
    expect(draft.activeVersionId).toBeNull()
    expect(draft.progress).toEqual({
      hasAssets: false,
      hasPreviewed: false,
      hasExported: false,
    })
    expect(resolveSteps(UI_STEPS, draft.progress).map((s) => s.state)).toEqual([
      'ready',
      'locked',
      'locked',
    ])

    const v1 = uiStore.saveBaseVersion(draft.id, {
      pngBuffer: makeFramedPanelPng(64, 'green'),
      outputMode: 'png_rgba',
      label: '绿幕初版',
    })
    expect(v1.version.slot).toBe(UI_BASE_SLOT)
    expect(v1.version.meta.chromaSource).toBe('#00FF00')
    expect(v1.view.imageUrl).toBe(
      `/api/assets/ui/${encodeURIComponent(draft.id)}/v/${encodeURIComponent(v1.version.id)}/image.png?gameId=${encodeURIComponent(env.game.id)}`
    )
    expect(v1.view.progress.hasAssets).toBe(true)

    const svgBuf = makeFramedPanelPng(64, 'transparent')
    const svgContent = '<svg xmlns="http://www.w3.org/2000/svg"><g id="frame"></g><g id="inner"></g></svg>'
    const v2 = uiStore.saveBaseVersion(draft.id, {
      pngBuffer: svgBuf,
      svgText: svgContent,
      outputMode: 'svg_layering',
      label: 'SVG 分层版',
    })
    expect(v2.version.meta.chromaSource).toBe('transparent')
    expect(v2.view.outputMode).toBe('svg_layering')
    expect(v2.view.svgGroupCount).toBe(2)
    expect(v2.view.svgUrl).toBe(
      `/api/assets/ui/${encodeURIComponent(draft.id)}/v/${encodeURIComponent(v2.version.id)}/vector.svg?gameId=${encodeURIComponent(env.game.id)}`
    )

    // Switch back to v1 -> restores green chromaSource & hides svgUrl without deleting v2 files
    const restored = uiStore.activateVersion(draft.id, v1.version.id)
    expect(restored.activeVersionId).toBe(v1.version.id)
    expect(restored.chromaSource).toBe('#00FF00')
    expect(restored.outputMode).toBe('png_rgba')
    expect(restored.svgUrl).toBeUndefined()

    // Star protection & deleteVersion guards
    const starred = uiStore.starVersion(draft.id, v2.version.id, true)
    expect(starred.versions.find((v) => v.id === v2.version.id)?.starred).toBe(true)
    expect(() => uiStore.deleteVersion(draft.id, v1.version.id)).toThrow(/当前正在使用/)
    expect(() => uiStore.deleteVersion(draft.id, v2.version.id)).toThrow(/星标/)

    // assetRoutes serves immutable PNG & SVG with proper MIME & rejects traversal / 404 (L-012)
    const assetRouter = createAssetRouter({
      gamesRootDir: env.gamesRootDir,
      stylesRootDir: env.stylesRootDir,
      verifyGameExists: (gid) => gid === env.game.id,
    })

    const pngRes = await invokeAssetRouter(assetRouter, v1.view.imageUrl!)
    expect(pngRes.statusCode).toBe(200)
    expect(pngRes.sentFile?.options.immutable).toBe(true)
    expect((pngRes.sentFile?.options.headers as Record<string, string>)['Content-Type']).toBe(
      'image/png'
    )
    expect(fs.existsSync(pngRes.sentFile!.absPath)).toBe(true)

    const svgRes = await invokeAssetRouter(assetRouter, v2.view.svgUrl!)
    expect(svgRes.statusCode).toBe(200)
    expect((svgRes.sentFile?.options.headers as Record<string, string>)['Content-Type']).toBe(
      'image/svg+xml'
    )
    expect(fs.readFileSync(svgRes.sentFile!.absPath, 'utf8')).toContain('<g id="frame">')

    const traversalRes = await invokeAssetRouter(
      assetRouter,
      `/api/assets/ui/${draft.id}/v/${v1.version.id}/..%2F..%2Fasset.json?gameId=${env.game.id}`
    )
    expect(traversalRes.statusCode).toBe(400)
    expect(traversalRes.headers['cache-control']).toBeUndefined()

    const missingRes = await invokeAssetRouter(
      assetRouter,
      `/api/assets/ui/${draft.id}/v/${v1.version.id}/nope.png?gameId=${env.game.id}`
    )
    expect(missingRes.statusCode).toBe(404)
    expect(missingRes.headers['cache-control']).toBeUndefined()

    const refSaved = uiStore.saveReferenceVersion(draft.id, {
      buffer: svgBuf,
      filename: 'ref.png',
    })
    expect(refSaved.version.slot).toBe(UI_REFERENCE_SLOT)
    expect(refSaved.view.referenceImageUrl).toContain(`/v/${refSaved.version.id}/ref.png`)
  })

  it('runs ui.generate in raster and svg_layering modes with L-015 backdrop peeling, auto 9-slice margins, and pixel SVG guardrail', async () => {
    const env = buildTestEnvironment({ allowUiSvgLayering: true })
    const rasterPanelBuf = makeFramedPanelPng(80, 'transparent')
    const whiteBarBuf = makeOpaqueWhiteUiBarPng(96, 48)
    const layeredSvg = makeLayeredSvgWithWhiteEmbeddedPng(whiteBarBuf)

    const createSpy = vi.fn(async (params: Record<string, unknown>) => {
      const imgCfg = (params.generation_config as Record<string, unknown> | undefined)
        ?.image_config as Record<string, unknown> | undefined
      if (imgCfg?.task === 'svg_layering') {
        return makeCompletedImageInteraction('int_ui_svg_001', [
          { mime_type: 'image/png', data: whiteBarBuf.toString('base64') },
          {
            mime_type: 'image/svg+xml',
            data: Buffer.from(layeredSvg, 'utf8').toString('base64'),
          },
        ])
      }
      return makeCompletedImageInteraction('int_ui_raster_001', [
        { mime_type: 'image/png', data: rasterPanelBuf.toString('base64') },
      ])
    })

    mockSdkState.client = {
      interactions: {
        create: createSpy,
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    // 1. Raster mode generation
    const rasterJob = await env.engine.start(env.uiKinds.generate, env.scope, {
      name: '秘银对话窗',
      category: 'panel',
      outputMode: 'png_rgba',
      prompt: 'silver gold ornate dialog frame',
      imageSize: '1K',
    })
    const rasterDone = await env.engine.waitForJob(env.scope, rasterJob.id)
    expect(rasterDone.state).toBe('succeeded')
    expect(rasterDone.costUsd).toBeGreaterThan(0.04)
    expect(rasterDone.costUsd).toBeLessThan(0.07)

    const rasterUiId = rasterDone.target!.assetId!
    const rasterView = env.stores.ui.get(rasterUiId)!
    expect(rasterView.activeVersionId).toBeTruthy()
    expect(rasterView.chromaSource).toBe('transparent')
    const directEstimate = estimateNineSliceMarginsFromPng(rasterPanelBuf, 'panel')
    expect(directEstimate.left).toBeGreaterThanOrEqual(0.16)
    expect(directEstimate.left).toBeLessThanOrEqual(0.3)
    expect(rasterView.sliceMargins).toEqual(directEstimate)

    // 2. svg_layering background mode + L-015 opaque white backdrop peeling verification!
    const svgJob = await env.engine.start(env.uiKinds.generate, env.scope, {
      name: '矢量血条框',
      category: 'bar_frame',
      outputMode: 'svg_layering',
      prompt: 'bronze RPG HP bar outer frame',
      imageSize: '1K',
    })
    const svgDone = await env.engine.waitForJob(env.scope, svgJob.id)
    expect(svgDone.state).toBe('succeeded')
    expect(svgDone.costUsd).toBeCloseTo(estimateSvgLayeringUnitUsd('1K'), 4)

    const svgUiId = svgDone.target!.assetId!
    const svgView = env.stores.ui.get(svgUiId)!
    expect(svgView.outputMode).toBe('svg_layering')
    expect(svgView.svgGroupCount).toBe(3)
    expect(svgView.svgUrl).toContain('vector.svg')
    expect(svgView.chromaSource).toBe('transparent')

    // Verify L-015 peeled outer white backdrop & hollow inner track in flattened PNG preview
    const pngFile = env.stores.ui.readActiveFileBuffer(svgUiId, UI_BASE_SLOT, 'image')!
    const parsedPreview = PNG.sync.read(pngFile.buffer)
    expect(parsedPreview.data[3]).toBe(0) // outer white corner peeled!
    expect(parsedPreview.data[(24 * 96 + 48) * 4 + 3]).toBe(0) // dark-framed hollow center punched!
    expect(parsedPreview.data[(10 * 96 + 10) * 4 + 3]).toBe(255) // bronze rail preserved!

    // Verify L-015 ALSO peeled embedded data:image/png inside vector.svg!
    const svgFile = env.stores.ui.readActiveFileBuffer(svgUiId, UI_BASE_SLOT, 'svg')!
    const savedSvgText = svgFile.buffer.toString('utf8')
    const embeddedMatch = savedSvgText.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)
    expect(embeddedMatch).toBeTruthy()
    const embeddedPng = PNG.sync.read(Buffer.from(embeddedMatch![1], 'base64'))
    expect(embeddedPng.data[3]).toBe(0)
    expect(embeddedPng.data[(24 * 96 + 48) * 4 + 3]).toBe(0)
    expect(embeddedPng.data[(10 * 96 + 10) * 4 + 3]).toBe(255)

    // 3. Pixel-art game rejects svg_layering upfront in prepare
    const pixelEnv = buildTestEnvironment({ artRoute: 'pixel' })
    await expect(
      pixelEnv.engine.start(pixelEnv.uiKinds.generate, pixelEnv.scope, {
        name: '像素面板',
        category: 'panel',
        outputMode: 'svg_layering',
        prompt: 'pixel dialog box',
      })
    ).rejects.toThrow(/像素画风不支持矢量分层 SVG/)
  })

  it('enforces UI_STEPS gating on ui.audit, runs readability QA with real cost, and blocks hierarchical lock conflicts', async () => {
    const env = buildTestEnvironment()
    const draft = env.stores.ui.create({
      name: '空草稿按钮',
      category: 'button',
      prompt: 'primary CTA plaque',
      stylePackId: env.stylePack.id,
    })

    await expect(
      env.engine.start(env.uiKinds.audit, env.scope, { uiId: draft.id })
    ).rejects.toThrow(StepNotReadyError)

    env.stores.ui.saveBaseVersion(draft.id, {
      pngBuffer: makeFramedPanelPng(64, 'transparent'),
      label: '初版按钮',
    })

    mockSdkState.client = {
      interactions: {
        create: vi.fn(async () =>
          makeCompletedTextInteraction(
            'int_ui_audit_001',
            '```json\n{"orthographicFlatnessScore":94,"textContrastScore":91,"nineSliceReadinessScore":89,"styleCohesionScore":92,"passed":true,"summary":"正视平面与九宫格对称度良好，承字区干净。","suggestions":["可微调左右包边留白"]}\n```'
          )
        ),
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    const auditJob = await env.engine.start(env.uiKinds.audit, env.scope, { uiId: draft.id })
    const auditDone = await env.engine.waitForJob(env.scope, auditJob.id)
    expect(auditDone.state).toBe('succeeded')
    expect(auditDone.costUsd).toBeGreaterThan(0.01)
    expect(auditDone.costUsd).toBeLessThan(0.03)

    const auditedView = env.stores.ui.get(draft.id)!
    expect(auditedView.lastAudit?.passed).toBe(true)
    expect(auditedView.lastAudit?.nineSliceReadinessScore).toBe(89)
    expect(auditedView.progress.hasPreviewed).toBe(true)
    expect(summarizeUiProgress(auditedView).hasPreviewed).toBe(true)

    // Hierarchical lock conflict: `ui:<id>` blocks `ui:<id>/audit` while sibling `ui:<other>` proceeds
    let releaseSlowGen!: () => void
    const slowGenGate = new Promise<void>((resolve) => {
      releaseSlowGen = resolve
    })
    let slowGenStarted = false

    const otherAsset = env.stores.ui.create({
      name: '并发技能槽',
      category: 'slot_frame',
      prompt: 'square rune slot',
      stylePackId: env.stylePack.id,
    })

    const panelBuf = makeFramedPanelPng(64, 'transparent')
    mockSdkState.client = {
      interactions: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          const textBlob = JSON.stringify(params.input || '')
          if (textBlob.includes('primary CTA plaque')) {
            slowGenStarted = true
            await slowGenGate
          }
          return makeCompletedImageInteraction(
            `int_lock_${Math.random().toString(36).slice(2, 6)}`,
            [{ mime_type: 'image/png', data: panelBuf.toString('base64') }]
          )
        }),
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    const slowJob = await env.engine.start(env.uiKinds.generate, env.scope, {
      uiId: draft.id,
      prompt: 'primary CTA plaque',
    })
    await waitForCondition(() => slowGenStarted)

    await expect(
      env.engine.start(env.uiKinds.audit, env.scope, { uiId: draft.id })
    ).rejects.toThrow(JobLockConflictError)
    await expect(
      env.engine.start(env.uiKinds.generate, env.scope, { uiId: draft.id, prompt: 'retry' })
    ).rejects.toThrow(JobLockConflictError)

    const concurrentJob = await env.engine.start(env.uiKinds.generate, env.scope, {
      uiId: otherAsset.id,
      prompt: 'square rune slot',
    })
    const concurrentDone = await env.engine.waitForJob(env.scope, concurrentJob.id)
    expect(concurrentDone.state).toBe('succeeded')

    releaseSlowGen()
    const slowDone = await env.engine.waitForJob(env.scope, slowJob.id)
    expect(slowDone.state).toBe('succeeded')
  })

  it('supports remote interactions.cancel without persisting partial output and $0 resume by recorded interactionId for UI', async () => {
    const env = buildTestEnvironment()
    const asset = env.stores.ui.create({
      name: '可取消与续传面板',
      category: 'panel',
      prompt: 'ancient stone codex panel',
      stylePackId: env.stylePack.id,
    })

    const cancelSpy = vi.fn(async () => ({ id: 'int_ui_cancel_01', status: 'cancelled' }))
    let createdInProgress = false
    mockSdkState.client = {
      interactions: {
        create: vi.fn(async () => {
          createdInProgress = true
          return { id: 'int_ui_cancel_01', status: 'in_progress' }
        }),
        get: vi.fn(async () => ({ id: 'int_ui_cancel_01', status: 'in_progress' })),
        cancel: cancelSpy,
      },
    }

    const cancelJob = await env.engine.start(env.uiKinds.generate, env.scope, {
      uiId: asset.id,
      outputMode: 'png_rgba',
      prompt: 'ancient stone codex panel',
    })
    await waitForCondition(() => createdInProgress)
    env.engine.cancel(env.scope, cancelJob.id)
    const cancelledRecord = await env.engine.waitForJob(env.scope, cancelJob.id)
    expect(cancelledRecord.state).toBe('cancelled')
    expect(cancelSpy).toHaveBeenCalledWith('int_ui_cancel_01', null, expect.anything())
    expect(env.stores.ui.get(asset.id)!.activeVersionId).toBeNull()

    // $0 resume after simulated crash/restart
    const panelBuf = makeFramedPanelPng(64, 'transparent')
    let resumeCreated = false
    mockSdkState.client = {
      interactions: {
        create: vi.fn(async () => {
          resumeCreated = true
          return { id: 'int_ui_resume_99', status: 'in_progress' }
        }),
        get: vi.fn(async () => ({ id: 'int_ui_resume_99', status: 'in_progress' })),
        cancel: vi.fn(async () => ({ id: 'int_ui_resume_99', status: 'in_progress' })),
      },
    }

    const firstAttempt = await env.engine.start(env.uiKinds.generate, env.scope, {
      uiId: asset.id,
      outputMode: 'png_rgba',
      prompt: 'ancient stone codex panel',
    })
    await waitForCondition(
      () =>
        resumeCreated &&
        Boolean(env.engine.get(env.scope, firstAttempt.id)?.items[0]?.interactions['ui-raster'])
    )

    env.engine.cancel(env.scope, firstAttempt.id)
    await env.engine.waitForJob(env.scope, firstAttempt.id)

    const jobFilePath = path.join(env.gamesRootDir, env.game.id, '_jobs', `${firstAttempt.id}.json`)
    const crashedJson = JSON.parse(fs.readFileSync(jobFilePath, 'utf8'))
    crashedJson.state = 'running'
    crashedJson.items[0].state = 'running'
    crashedJson.items[0].interactions['ui-raster'] = 'int_ui_resume_99'
    fs.writeFileSync(jobFilePath, JSON.stringify(crashedJson, null, 2))

    const engineAfterRestart = createJobEngine({
      gamesRootDir: env.gamesRootDir,
      stylesRootDir: env.stylesRootDir,
      progressThrottleMs: 0,
    })
    registerUiJobKinds(engineAfterRestart, {
      resolveGameContext: env.resolveUiContext,
      uploadOptions: { gamesRootDir: env.gamesRootDir },
    })

    const recovered = engineAfterRestart.recoverInterruptedOnStartup()
    expect(recovered.recoveredJobIds).toContain(firstAttempt.id)

    const createAfterRestart = vi.fn(async () => {
      throw new Error('Should NOT submit a new interaction when resuming!')
    })
    const getCompleted = vi.fn(async (id: string) =>
      makeCompletedImageInteraction(id, [
        { mime_type: 'image/png', data: panelBuf.toString('base64') },
      ])
    )
    mockSdkState.client = {
      interactions: {
        create: createAfterRestart,
        get: getCompleted,
        cancel: vi.fn(),
      },
    }

    const retried = await engineAfterRestart.retry(env.scope, firstAttempt.id)
    const retriedDone = await engineAfterRestart.waitForJob(env.scope, retried.id)
    expect(retriedDone.state).toBe('succeeded')
    expect(createAfterRestart).not.toHaveBeenCalled()
    expect(getCompleted).toHaveBeenCalledWith('int_ui_resume_99', null, expect.anything())
    // First attempt crashed before completion ($0 billed), so resumed completion bills ONCE without creating a duplicate call
    expect(retriedDone.costUsd).toBeGreaterThan(0.04)
    expect(retriedDone.costUsd).toBeLessThan(0.1)
    expect(billingStore.hasInteraction('int_ui_resume_99')).toBe(true)
    expect(env.stores.ui.get(asset.id)!.activeVersionId).toBeTruthy()
  })

  it('exposes full trpc.ui.* CRUD, uploadAsset, version controls, hudBinding, syncExport & lineage delete protection', async () => {
    const env = buildTestEnvironment()
    await spyGameProcedureStores(env)

    let mockDownstream: Array<{
      ref: { kind: 'scene'; id: string }
      name: string
      relation: string
    }> = []

    const testUiRouter = createUiRouter({
      engine: env.engine,
      kinds: env.uiKinds,
      uploadOptions: { gamesRootDir: env.gamesRootDir },
      gamesRootDir: env.gamesRootDir,
      findDownstream: () => mockDownstream,
      updateGameHudBinding: (gameId, uiHudBinding) => {
        env.gameStore.updateGameProject(gameId, { uiHudBinding })
      },
    })
    const caller = createCallerFactory(router({ ui: testUiRouter }))({})

    const created = await caller.ui.create({
      gameId: env.game.id,
      name: '背包面板',
      category: 'panel',
      prompt: 'inventory window',
      statePreset: 'hover',
      hudLayout: { width: 480, height: 320, anchor: 'center', contentPaddingPx: 16 },
    })
    expect(created.statePreset).toBe('hover')
    expect(created.hudLayout?.width).toBe(480)

    const listed = await caller.ui.list({ gameId: env.game.id, category: 'panel' })
    expect(listed.map((i) => i.id)).toContain(created.id)

    const updated = await caller.ui.update({
      gameId: env.game.id,
      id: created.id,
      sliceMargins: { left: 0.18, right: 0.18, top: 0.2, bottom: 0.2 },
      statePreset: 'pressed',
      hudLayout: { opacity: 0.92 },
    })
    expect(updated.sliceMargins).toEqual({ left: 0.18, right: 0.18, top: 0.2, bottom: 0.2 })
    expect(updated.statePreset).toBe('pressed')
    expect(updated.hudLayout?.width).toBe(480)
    expect(updated.hudLayout?.opacity).toBe(0.92)

    const renamed = await caller.ui.rename({
      gameId: env.game.id,
      id: created.id,
      name: '主背包对话框',
    })
    expect(renamed.name).toBe('主背包对话框')

    writeUploadFile(env.scope, 'up_ui_v1.png', makeFramedPanelPng(64, 'transparent'), env.gamesRootDir)
    const upV1 = await caller.ui.uploadAsset({
      gameId: env.game.id,
      id: created.id,
      uploadId: 'up_ui_v1.png',
      target: 'base',
      label: '自绘 PNG 初版',
    })
    expect(upV1.versionId).toBeTruthy()
    expect(upV1.asset.progress.hasAssets).toBe(true)

    writeUploadFile(env.scope, 'up_ui_ref.png', makeFramedPanelPng(48, 'green'), env.gamesRootDir)
    const upRef = await caller.ui.uploadAsset({
      gameId: env.game.id,
      id: created.id,
      uploadId: 'up_ui_ref.png',
      target: 'reference',
    })
    expect(upRef.asset.referenceImageUrl).toContain(`/v/${upRef.versionId}/`)

    writeUploadFile(
      env.scope,
      'up_ui_v2.svg',
      Buffer.from(makeLayeredSvgWithWhiteEmbeddedPng(makeOpaqueWhiteUiBarPng(64, 32)), 'utf8'),
      env.gamesRootDir
    )
    const upV2 = await caller.ui.uploadAsset({
      gameId: env.game.id,
      id: created.id,
      uploadId: 'up_ui_v2.svg',
      target: 'base',
      label: '自绘矢量版',
    })
    expect(upV2.asset.svgUrl).toContain('vector.svg')

    const activatedV1 = await caller.ui.activateVersion({
      gameId: env.game.id,
      id: created.id,
      versionId: upV1.versionId!,
    })
    expect(activatedV1.activeVersionId).toBe(upV1.versionId)

    await caller.ui.starVersion({
      gameId: env.game.id,
      id: created.id,
      versionId: upV2.versionId!,
      starred: true,
    })
    await caller.ui.starVersion({
      gameId: env.game.id,
      id: created.id,
      versionId: upV2.versionId!,
      starred: false,
    })
    const afterDelV2 = await caller.ui.deleteVersion({
      gameId: env.game.id,
      id: created.id,
      versionId: upV2.versionId!,
    })
    expect(afterDelV2.versions.some((v) => v.id === upV2.versionId)).toBe(false)

    const hudRes = await caller.ui.updateHudBinding({
      gameId: env.game.id,
      uiHudBinding: { panelId: created.id, buttonId: null, barFrameId: null, slotFrameId: null },
    })
    expect(hudRes.uiHudBinding.panelId).toBe(created.id)
    expect(env.gameStore.loadGameProject(env.game.id)?.uiHudBinding?.panelId).toBe(created.id)

    const exportedDir = makeTempDir('pf-ui-export-')
    const syncRes = await caller.ui.syncExport({
      gameId: env.game.id,
      id: created.id,
      targetDir: exportedDir,
      createSubfolder: true,
      subfolderSlug: 'hud_pack',
      files: [
        { relativePath: 'panel.tres', encoding: 'utf8', content: '[gd_resource type="StyleBoxTexture"]' },
      ],
    })
    expect(syncRes.ok).toBe(true)
    expect(fs.existsSync(path.join(exportedDir, 'hud_pack', 'panel.tres'))).toBe(true)

    const detail = await caller.ui.get({ gameId: env.game.id, id: created.id })
    expect(detail.progress.hasExported).toBe(true)

    mockDownstream = [{ ref: { kind: 'scene', id: 's1' }, name: '主城场景', relation: 'uses_ui' }]
    await expect(
      caller.ui.delete({ gameId: env.game.id, id: created.id })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    const forceDeleted = await caller.ui.delete({
      gameId: env.game.id,
      id: created.id,
      force: true,
    })
    expect(forceDeleted).toEqual({ ok: true, deletedId: created.id })
  })
})

// ============================================================================
// 2. Prop Workshop: versionStore, propJobs, Locks, $0 Resume/Cancel & Scene Promote
// ============================================================================

describe('Phase 4 Prop Workshop: versionStore, prop.generate/variant/audit, scene promote & assetRoutes', () => {
  it('stores prop base/variant/reference slots with chromaSource, tracks PROP_STEPS, and serves immutable assets via assetRoutes', async () => {
    const env = buildTestEnvironment()
    const propStore: PropStore = env.stores.props

    expect(getAssetRegistryEntry('prop')?.primarySlot).toBe(PROP_BASE_SLOT)

    const draft = propStore.create({
      name: '红宝石药剂',
      category: 'inventory_icon',
      rarityHint: 'epic',
      prompt: 'glowing crimson ruby health potion bottle',
      stylePackId: env.stylePack.id,
    })
    expect(draft.activeBaseVersionId).toBeNull()
    expect(draft.progress).toEqual({
      hasProps: false,
      hasInspected: false,
      hasExported: false,
    })
    expect(resolveSteps(PROP_STEPS, draft.progress).map((s) => s.state)).toEqual([
      'ready',
      'locked',
      'locked',
    ])

    // Save v1 (magenta chroma) & v2 (transparent) in `base`, plus `variant:opened` (green chroma)
    const baseV1 = propStore.saveBaseVersion(draft.id, {
      pngBuffer: makePropIconPng(64, [210, 48, 62], 'magenta'),
      label: '洋红初版',
    })
    expect(baseV1.version.slot).toBe(PROP_BASE_SLOT)
    expect(baseV1.version.meta.chromaSource).toBe('#FF00FF')
    expect(baseV1.view.imageUrl).toBe(
      `/api/assets/prop/${encodeURIComponent(draft.id)}/v/${encodeURIComponent(baseV1.version.id)}/image.png?gameId=${encodeURIComponent(env.game.id)}`
    )

    const baseV2 = propStore.saveBaseVersion(draft.id, {
      pngBuffer: makePropIconPng(64, [230, 62, 74], 'transparent'),
      label: '透明高清版',
    })
    expect(baseV2.version.meta.chromaSource).toBe('transparent')

    const varSaved = propStore.saveVariantVersion(draft.id, {
      variantId: 'empty_bottle',
      label: '空瓶状态',
      prompt: 'empty glass bottle',
      pngBuffer: makePropIconPng(64, [130, 150, 175], 'green'),
    })
    expect(varSaved.version.slot).toBe(propVariantSlot('empty_bottle'))
    expect(varSaved.version.meta.chromaSource).toBe('#00FF00')
    expect(varSaved.variant.imageUrl).toContain(`/api/assets/prop/${draft.id}/v/${varSaved.version.id}/`)

    // Activate v1 -> restores #FF00FF chromaSource cleanly without touching variant slot
    const restored = propStore.activateVersion(draft.id, baseV1.version.id)
    expect(restored.activeBaseVersionId).toBe(baseV1.version.id)
    expect(restored.chromaSource).toBe('#FF00FF')
    expect(restored.variants).toHaveLength(1)
    expect(restored.variants[0].chromaSource).toBe('#00FF00')

    // Reference slot check
    const refSaved = propStore.saveReferenceVersion(draft.id, {
      pngBuffer: makePropIconPng(48, [180, 90, 40], 'transparent'),
      label: '药水参考图',
    })
    expect(refSaved.version.slot).toBe(PROP_REFERENCE_SLOT)
    expect(refSaved.view.referenceImageUrl).toContain(`/v/${refSaved.version.id}/`)

    // assetRoutes serves immutable prop base & variant PNGs + rejects traversal & missing (L-012)
    const assetRouter = createAssetRouter({
      gamesRootDir: env.gamesRootDir,
      stylesRootDir: env.stylesRootDir,
      verifyGameExists: (gid) => gid === env.game.id,
    })

    const baseRes = await invokeAssetRouter(assetRouter, baseV2.view.imageUrl!)
    expect(baseRes.statusCode).toBe(200)
    expect(baseRes.sentFile?.options.immutable).toBe(true)
    expect((baseRes.sentFile?.options.headers as Record<string, string>)['Content-Type']).toBe(
      'image/png'
    )

    const varRes = await invokeAssetRouter(assetRouter, varSaved.variant.imageUrl!)
    expect(varRes.statusCode).toBe(200)
    expect(fs.existsSync(varRes.sentFile!.absPath)).toBe(true)

    const travRes = await invokeAssetRouter(
      assetRouter,
      `/api/assets/prop/${draft.id}/v/${baseV2.version.id}/..%2F..%2Fasset.json?gameId=${env.game.id}`
    )
    expect(travRes.statusCode).toBe(400)
    expect(travRes.headers['cache-control']).toBeUndefined()
  })

  it('runs prop.generate (create & L-025 mask edit), prop.variant, prop.audit with real cost & hierarchical lock rules', async () => {
    const env = buildTestEnvironment()
    const swordBuf = makePropIconPng(64, [215, 180, 65], 'transparent')
    const glowingSwordBuf = makePropIconPng(64, [90, 210, 255], 'transparent')
    const editedSwordBuf = paintPng(64, 64, (x, y) => {
      if (y < 32 && Math.hypot(x - 32, y - 32) <= 19) return [255, 60, 120, 255] // top half changed
      return [12, 12, 12, 255] // simulated unwanted drift outside mask!
    })
    const topHalfMask = paintPng(64, 64, (_x, y) =>
      y < 32 ? [255, 255, 255, 255] : [0, 0, 0, 255]
    )

    mockSdkState.client = {
      interactions: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          const respFmt = params.response_format as Record<string, unknown> | undefined
          if (respFmt?.type === 'text') {
            return makeCompletedTextInteraction(
              'int_prop_audit_01',
              '```json\n{"silhouetteScore":93,"smallSizeReadabilityScore":90,"styleCohesionScore":95,"passed":true,"summary":"32px 缩图下剑柄与剑身剪影清晰易辨。","suggestions":["可增强护手金属高光"]}\n```'
            )
          }
          const blob = JSON.stringify(params.input || '')
          if (blob.includes('LOCALIZED MASK EDIT') || blob.includes('mask')) {
            return makeCompletedImageInteraction('int_prop_edit_01', [
              { mime_type: 'image/png', data: editedSwordBuf.toString('base64') },
            ])
          }
          if (blob.includes('冰霜附魔') || blob.includes('frost enchanted')) {
            return makeCompletedImageInteraction('int_prop_var_01', [
              { mime_type: 'image/png', data: glowingSwordBuf.toString('base64') },
            ])
          }
          return makeCompletedImageInteraction('int_prop_gen_01', [
            { mime_type: 'image/png', data: swordBuf.toString('base64') },
          ])
        }),
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    // 1. prop.generate (creates new prop + base version)
    const genJob = await env.engine.start(env.propKinds.generate, env.scope, {
      name: '圣殿大剑',
      category: 'inventory_icon',
      rarityHint: 'legendary',
      prompt: 'golden knight greatsword icon',
      imageSize: '1K',
    })
    const genDone = await env.engine.waitForJob(env.scope, genJob.id)
    expect(genDone.state).toBe('succeeded')
    expect(genDone.costUsd).toBeGreaterThan(0.03)
    expect(genDone.costUsd).toBeLessThan(0.06)

    const propId = genDone.target!.assetId!
    const createdProp = env.stores.props.getView(propId)!
    expect(createdProp.activeBaseVersionId).toBeTruthy()
    expect(createdProp.progress.hasProps).toBe(true)

    // 2. prop.generate (mode: 'edit' with L-025 mask -> lower-half untouched pixels stay 0-drift!)
    writeUploadFile(env.scope, 'prop_mask.png', topHalfMask, env.gamesRootDir)
    const editJob = await env.engine.start(env.propKinds.generate, env.scope, {
      propId,
      mode: 'edit',
      editInstruction: 'add ruby glow to the upper blade',
      maskUploadId: 'prop_mask.png',
      imageSize: '1K',
    })
    const editDone = await env.engine.waitForJob(env.scope, editJob.id)
    expect(editDone.state).toBe('succeeded')
    const afterEditBuf = env.stores.props.readActiveFileBuffer(propId, PROP_BASE_SLOT)!.buffer
    const origPng = PNG.sync.read(swordBuf)
    const editedPng = PNG.sync.read(afterEditBuf)
    // Lower half outside mask (y >= 40) must remain 100% bit-identical to original sword!
    let lowerDiffs = 0
    for (let y = 40; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const o = (y * 64 + x) * 4
        if (
          origPng.data[o] !== editedPng.data[o] ||
          origPng.data[o + 1] !== editedPng.data[o + 1] ||
          origPng.data[o + 2] !== editedPng.data[o + 2] ||
          origPng.data[o + 3] !== editedPng.data[o + 3]
        ) {
          lowerDiffs++
        }
      }
    }
    expect(lowerDiffs).toBe(0)

    // 3. prop.variant -> persists `variant:<id>` slot
    const varJob = await env.engine.start(env.propKinds.variant, env.scope, {
      propId,
      label: '冰霜附魔',
      variantPrompt: 'frost enchanted blue blade glow',
      imageSize: '1K',
    })
    const varDone = await env.engine.waitForJob(env.scope, varJob.id)
    expect(varDone.state).toBe('succeeded')
    expect(varDone.costUsd).toBeGreaterThan(0.04)
    expect(varDone.costUsd).toBeLessThan(0.07)
    const withVariant = env.stores.props.getView(propId)!
    expect(withVariant.variants).toHaveLength(1)
    expect(withVariant.variants[0].label).toBe('冰霜附魔')

    // 4. prop.audit -> returns real text cost & updates `hasInspected`
    const auditJob = await env.engine.start(env.propKinds.audit, env.scope, { propId })
    const auditDone = await env.engine.waitForJob(env.scope, auditJob.id)
    expect(auditDone.state).toBe('succeeded')
    expect(auditDone.costUsd).toBeGreaterThan(0.01)
    expect(auditDone.costUsd).toBeLessThan(0.03)
    const auditedProp = env.stores.props.getView(propId)!
    expect(auditedProp.lastAudit?.passed).toBe(true)
    expect(auditedProp.lastAudit?.silhouetteScore).toBe(93)
    expect(summarizePropProgress(auditedProp).hasInspected).toBe(true)

    // 5. Hierarchical lock conflict: `prop:<id>` blocks `prop:<id>/variants` and `prop:<id>/audit`
    let releaseSlow!: () => void
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve
    })
    let slowStarted = false
    mockSdkState.client = {
      interactions: {
        create: vi.fn(async () => {
          slowStarted = true
          await slowGate
          return makeCompletedImageInteraction('int_prop_slow', [
            { mime_type: 'image/png', data: swordBuf.toString('base64') },
          ])
        }),
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    const slowGen = await env.engine.start(env.propKinds.generate, env.scope, {
      propId,
      prompt: 'remake sword',
    })
    await waitForCondition(() => slowStarted)

    await expect(
      env.engine.start(env.propKinds.variant, env.scope, {
        propId,
        label: '暗影版',
        variantPrompt: 'shadow cursed',
      })
    ).rejects.toThrow(JobLockConflictError)
    await expect(
      env.engine.start(env.propKinds.audit, env.scope, { propId })
    ).rejects.toThrow(JobLockConflictError)

    releaseSlow()
    expect((await env.engine.waitForJob(env.scope, slowGen.id)).state).toBe('succeeded')
  })

  it('supports prop remote interactions.cancel and $0 resume by interactionId', async () => {
    const env = buildTestEnvironment()
    const prop = env.stores.props.create({
      name: '可续传宝箱',
      category: 'world_prop',
      prompt: 'ornate treasure chest',
      stylePackId: env.stylePack.id,
    })

    // 1. Remote cancel
    const cancelSpy = vi.fn(async () => ({ id: 'int_prop_cancel_01', status: 'cancelled' }))
    let startedCancel = false
    mockSdkState.client = {
      interactions: {
        create: vi.fn(async () => {
          startedCancel = true
          return { id: 'int_prop_cancel_01', status: 'in_progress' }
        }),
        get: vi.fn(async () => ({ id: 'int_prop_cancel_01', status: 'in_progress' })),
        cancel: cancelSpy,
      },
    }
    const cancelJob = await env.engine.start(env.propKinds.generate, env.scope, {
      propId: prop.id,
      prompt: 'ornate treasure chest',
    })
    await waitForCondition(() => startedCancel)
    env.engine.cancel(env.scope, cancelJob.id)
    const cancelled = await env.engine.waitForJob(env.scope, cancelJob.id)
    expect(cancelled.state).toBe('cancelled')
    expect(cancelSpy).toHaveBeenCalledWith('int_prop_cancel_01', null, expect.anything())
    expect(env.stores.props.getView(prop.id)!.activeBaseVersionId).toBeNull()

    // 2. $0 resume
    const chestBuf = makePropIconPng(64, [195, 145, 55], 'transparent')
    let startedResume = false
    mockSdkState.client = {
      interactions: {
        create: vi.fn(async () => {
          startedResume = true
          return { id: 'int_prop_resume_88', status: 'in_progress' }
        }),
        get: vi.fn(async () => ({ id: 'int_prop_resume_88', status: 'in_progress' })),
        cancel: vi.fn(async () => ({ id: 'int_prop_resume_88', status: 'in_progress' })),
      },
    }
    const first = await env.engine.start(env.propKinds.generate, env.scope, {
      propId: prop.id,
      prompt: 'ornate treasure chest',
    })
    await waitForCondition(
      () =>
        startedResume &&
        Boolean(env.engine.get(env.scope, first.id)?.items[0]?.interactions['prop-base'])
    )

    env.engine.cancel(env.scope, first.id)
    await env.engine.waitForJob(env.scope, first.id)

    const jobFile = path.join(env.gamesRootDir, env.game.id, '_jobs', `${first.id}.json`)
    const crashed = JSON.parse(fs.readFileSync(jobFile, 'utf8'))
    crashed.state = 'running'
    crashed.items[0].state = 'running'
    crashed.items[0].interactions['prop-base'] = 'int_prop_resume_88'
    fs.writeFileSync(jobFile, JSON.stringify(crashed, null, 2))

    const restartEngine = createJobEngine({
      gamesRootDir: env.gamesRootDir,
      stylesRootDir: env.stylesRootDir,
      progressThrottleMs: 0,
    })
    registerPropJobKinds(restartEngine, {
      resolveGameContext: env.resolvePropContext,
      uploadOptions: { gamesRootDir: env.gamesRootDir },
    })
    expect(restartEngine.recoverInterruptedOnStartup().recoveredJobIds).toContain(first.id)

    const createAfterRestart = vi.fn(async () => {
      throw new Error('Should NOT re-create on $0 resume')
    })
    const getCompleted = vi.fn(async (id: string) =>
      makeCompletedImageInteraction(id, [
        { mime_type: 'image/png', data: chestBuf.toString('base64') },
      ])
    )
    mockSdkState.client = {
      interactions: {
        create: createAfterRestart,
        get: getCompleted,
        cancel: vi.fn(),
      },
    }

    const retried = await restartEngine.retry(env.scope, first.id)
    const retriedDone = await restartEngine.waitForJob(env.scope, retried.id)
    expect(retriedDone.state).toBe('succeeded')
    expect(createAfterRestart).not.toHaveBeenCalled()
    expect(getCompleted).toHaveBeenCalledWith('int_prop_resume_88', null, expect.anything())
    // First attempt crashed before completion ($0 billed), so resumed completion bills ONCE without creating a duplicate call
    expect(retriedDone.costUsd).toBeGreaterThan(0.03)
    expect(env.stores.props.getView(prop.id)!.activeBaseVersionId).toBeTruthy()
  })

  it('integrates scene.promoteObjectToProp with versioned propStore, bidirectional lineage, registry delete protection, and full trpc.prop.* flow', async () => {
    const env = buildTestEnvironment()
    await spyGameProcedureStores(env)

    const sceneRouter = createSceneRouter({
      engine: env.engine,
      uploadOptions: { gamesRootDir: env.gamesRootDir },
      gamesRootDir: env.gamesRootDir,
    })
    const propRouter = createPropRouter({
      engine: env.engine,
      kinds: env.propKinds,
      uploadOptions: { gamesRootDir: env.gamesRootDir },
      gamesRootDir: env.gamesRootDir,
    })
    const caller = createCallerFactory(router({ scene: sceneRouter, prop: propRouter }))({})

    // 1. Create scene with an extracted object, then promote it to a Prop via `scene.promoteObjectToProp`
    const scene = env.stores.scenes.create({
      name: '古老神殿庭院',
      stylePackId: env.stylePack.id,
      aspectRatio: '16:9',
    })
    const lanternPng = makePropIconPng(64, [240, 185, 70], 'transparent')
    const savedObj = env.stores.scenes.saveExtractedObject(scene.id, {
      name: '石灯笼',
      prompt: 'mossy stone shrine lantern',
      pngBuffer: lanternPng,
    })

    const promoted = await caller.scene.promoteObjectToProp({
      gameId: env.game.id,
      id: scene.id,
      objectId: savedObj.object.id,
      name: '庭院石灯笼',
      category: 'world_prop',
      worldHeightRatio: 0.75,
    })
    expect(promoted.prop.name).toBe('庭院石灯笼')
    expect(promoted.prop.imageUrl).toContain(`/api/assets/prop/${promoted.prop.id}/v/`)

    // Verify bidirectional lineage & registry cross-asset lookup (no duplicate entries!)
    const propDetail = await caller.prop.get({ gameId: env.game.id, id: promoted.prop.id })
    expect(propDetail.activeBaseVersionId).toBeTruthy()
    expect(propDetail.lineage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: { kind: 'scene', id: scene.id, slot: `object:${savedObj.object.id}` },
          relation: 'promoted_from',
        }),
      ])
    )
    const sceneDownstream = findDownstreamLineage(
      { scope: env.scope, gamesRootDir: env.gamesRootDir },
      { kind: 'scene', id: scene.id }
    )
    expect(sceneDownstream).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: { kind: 'prop', id: promoted.prop.id },
          relation: 'promoted_from',
        }),
      ])
    )

    // Scene delete without `force` is blocked by CONFLICT (downstream promoted prop references it!)
    const sceneDetail = await caller.scene.get({ gameId: env.game.id, id: scene.id })
    expect(sceneDetail.downstreamReferences.filter((r) => r.ref.id === promoted.prop.id)).toHaveLength(1)
    await expect(
      caller.scene.delete({ gameId: env.game.id, id: scene.id })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // Meanwhile, prop itself has NO downstream children (scene's `promoted_to_prop` is filtered out) -> `prop.get` shows 0 downstream refs
    expect(propDetail.downstreamReferences).toEqual([])

    // 2. Test full `trpc.prop.*` CRUD, uploadAsset (variant & mask), deleteVariant, version controls & batch syncExport
    const updatedProp = await caller.prop.update({
      gameId: env.game.id,
      id: promoted.prop.id,
      rarityHint: 'rare',
      hasInspected: true,
    })
    expect(updatedProp.rarityHint).toBe('rare')
    expect(updatedProp.progress.hasInspected).toBe(true)

    const renamedProp = await caller.prop.rename({
      gameId: env.game.id,
      id: promoted.prop.id,
      name: '圣殿石灯笼',
    })
    expect(renamedProp.name).toBe('圣殿石灯笼')

    writeUploadFile(env.scope, 'up_var_lit.png', makePropIconPng(64, [255, 220, 90], 'transparent'), env.gamesRootDir)
    const upVar = await caller.prop.uploadAsset({
      gameId: env.game.id,
      id: promoted.prop.id,
      uploadId: 'up_var_lit.png',
      target: 'variant',
      variantId: 'lit',
      variantLabel: '点亮状态',
      variantPrompt: 'warm glowing flame inside stone lantern',
    })
    expect(upVar.variantId).toBe('lit')
    expect(upVar.prop.variants).toHaveLength(1)

    const exportDir = makeTempDir('pf-prop-export-')
    const syncRes = await caller.prop.syncExport({
      gameId: env.game.id,
      propIds: [promoted.prop.id],
      targetDir: exportDir,
      createSubfolder: true,
      subfolderSlug: 'prop_atlas',
      files: [
        { relativePath: 'atlas.json', encoding: 'utf8', content: JSON.stringify({ count: 1 }) },
      ],
    })
    expect(syncRes.ok).toBe(true)
    expect(fs.existsSync(path.join(exportDir, 'prop_atlas', 'atlas.json'))).toBe(true)
    expect((await caller.prop.get({ gameId: env.game.id, id: promoted.prop.id })).progress.hasExported).toBe(true)

    // Delete variant, then test real downstream lineage protection on prop (e.g. a UI asset referencing the prop)
    const afterDelVar = await caller.prop.deleteVariant({
      gameId: env.game.id,
      id: promoted.prop.id,
      variantId: 'lit',
    })
    expect(afterDelVar.variants).toHaveLength(0)

    env.stores.ui.create({
      name: '绑定道具的快捷槽',
      category: 'slot_frame',
      prompt: 'slot referencing prop',
      stylePackId: env.stylePack.id,
      lineage: [{ ref: { kind: 'prop', id: promoted.prop.id }, relation: 'displays_prop' }],
    })
    await expect(
      caller.prop.delete({ gameId: env.game.id, id: promoted.prop.id })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    const forcedPropDel = await caller.prop.delete({
      gameId: env.game.id,
      id: promoted.prop.id,
      force: true,
    })
    expect(forcedPropDel).toEqual({ ok: true, deletedId: promoted.prop.id })
  })
})
