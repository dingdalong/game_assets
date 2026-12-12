import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobEvent, JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
import {
  normalizeStyleCapabilities,
  type GameProject,
  type SceneDecompositionPlan,
  type StylePack,
} from '../../../shared/types.js'
import { estimateImageCostUsd } from '../../config.js'
import { billingStore } from '../../storage/billingStore.js'
import { getUploadsDirForScope } from '../../storage/fsUtils.js'
import { createGameProjectStore } from '../../storage/gameProjectStore.js'
import {
  SCENE_LAYERS_BATCH_SLOT,
  SCENE_MASTER_SLOT,
  SCENE_TILE_SLOT,
  sceneAutoTileSlot,
  sceneLayerSlot,
  sceneRelightSlot,
  type SceneStore,
} from '../../storage/sceneStore.js'
import { createStylePackStore } from '../../storage/stylePackStore.js'
import { createSceneRouter } from '../../trpc/routers/scene.js'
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
              pollIntervalMs: 50,
            }
          : options
      )
    ),
  }
})

import { toDataUrl } from '../../services/geminiClient.js'
import {
  evaluateRelightMapsQuality,
  generateRelightMaps,
  packRelightDepthMetalPng,
  sanitizeNormalMapPng,
} from '../../services/relightDirector.js'
import {
  evaluateSceneLayersAudit,
  generateMasterScene,
} from '../../services/sceneDirector.js'
import { compositeSceneLayersPng } from '../../services/sceneLayerMetrics.js'
import {
  registerSceneJobKinds,
  SCENE_DECOMPOSE_STAGE_ITEMS,
  type ResolvedSceneJobGameContext,
  type SceneJobServices,
} from '../kinds/sceneJobs.js'

// ----------------------------------------------------------------------------
// Deterministic PNG & Harness Helpers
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

function makeTestPlan(variant: 'old' | 'new' = 'old'): SceneDecompositionPlan {
  const prefix = variant === 'old' ? '旧' : '新'
  return {
    layerCount: 3,
    rationale: `${prefix}三层物理景深互斥切分`,
    createdAt: new Date().toISOString(),
    layers: [
      {
        id: 'layer_0',
        index: 0,
        label: `${prefix}远景天空`,
        role: 'background',
        isOpaque: true,
        parallaxSpeed: 0.5,
        inFrontOfCharacter: false,
        keepObjects: ['distant sky'],
        removeObjects: ['stone floor', 'pillar'],
        inpaintHint: 'extend sky',
        semanticColorHex: '#2563EB',
      },
      {
        id: 'layer_1',
        index: 1,
        label: `${prefix}可通行地面`,
        role: 'ground_base',
        isOpaque: false,
        parallaxSpeed: 1.0,
        inFrontOfCharacter: false,
        keepObjects: ['stone floor'],
        removeObjects: ['distant sky', 'pillar'],
        inpaintHint: 'clean stone floor',
        semanticColorHex: '#16A34A',
      },
      {
        id: 'layer_2',
        index: 2,
        label: `${prefix}中景石柱`,
        role: 'midground',
        isOpaque: false,
        parallaxSpeed: 1.05,
        inFrontOfCharacter: false,
        keepObjects: ['stone pillar'],
        removeObjects: ['distant sky', 'stone floor'],
        inpaintHint: 'transparent alpha',
        semanticColorHex: '#EF4444',
      },
    ],
  }
}

function makeSceneLayerBuffers(variant: 'old' | 'new' = 'old') {
  const w = 96
  const h = 54
  const skyColor: [number, number, number, number] =
    variant === 'old' ? [45, 85, 130, 255] : [70, 50, 120, 255]
  const floorColor: [number, number, number, number] =
    variant === 'old' ? [150, 145, 130, 255] : [130, 155, 125, 255]
  const pillarColor: [number, number, number, number] =
    variant === 'old' ? [190, 150, 110, 255] : [215, 115, 80, 255]

  const l0 = paintPng(w, h, () => skyColor)
  const l1 = paintPng(w, h, (_x, y) => (y >= 32 ? floorColor : [0, 0, 0, 0]))
  const l2 = paintPng(w, h, (x, y) =>
    x >= 60 && x < 82 && y >= 10 && y < 44 ? pillarColor : [0, 0, 0, 0]
  )
  const partSeg = paintPng(w, h, (x, y) => {
    if (x >= 60 && x < 82 && y >= 10 && y < 44) return [239, 68, 68, 255]
    if (y >= 32) return [22, 163, 74, 255]
    return [37, 99, 235, 255]
  })
  const master = PNG.sync.write(
    compositeSceneLayersPng([PNG.sync.read(l0), PNG.sync.read(l1), PNG.sync.read(l2)])!
  )
  return { w, h, l0, l1, l2, partSeg, master }
}

function makeRelightMapBuffers(w = 64, h = 36, depthShift = 0) {
  const rawNorm = paintPng(w, h, (x, y) => [
    Math.min(255, Math.max(0, 128 + (x > w / 2 ? 24 : -24))),
    Math.min(255, Math.max(0, 128 + (y > h / 2 ? -20 : 20))),
    240,
    255,
  ])
  const depth = paintPng(w, h, (_x, y) => {
    const v = Math.min(255, Math.max(20, Math.round((y / Math.max(1, h - 1)) * 210 + 25 + depthShift)))
    return [v, v, v, 255]
  })
  const metal = paintPng(w, h, (x) => (x >= w - 12 ? [230, 230, 230, 255] : [15, 15, 15, 255]))
  const normalPngBuffer = sanitizeNormalMapPng(rawNorm)
  const depthMetalPngBuffer = packRelightDepthMetalPng({
    depthPngBuf: depth,
    metalnessPngBuf: metal,
  })
  const audit = evaluateRelightMapsQuality({ normalPngBuffer, depthMetalPngBuffer })
  return { normalPngBuffer, depthMetalPngBuffer, audit }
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

const tempDirs: string[] = []
function makeTmpDir(prefix = 'pf-scene-jobs-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

interface TestHarness {
  tmpDir: string
  gamesDir: string
  stylesDir: string
  gameStore: ReturnType<typeof createGameProjectStore>
  styleStore: ReturnType<typeof createStylePackStore>
  stylePack: StylePack
  game: GameProject
  scope: JobScope
  sceneStore: SceneStore
  resolveGameContext: (gameId: string) => ResolvedSceneJobGameContext
}

function createHarness(
  tmpDir: string,
  opts: { allowSceneRelight?: boolean } = {}
): TestHarness {
  const gamesDir = path.join(tmpDir, 'games')
  const stylesDir = path.join(tmpDir, 'styles')
  const styleStore = createStylePackStore(stylesDir, { seedStarters: false })
  const gameStore = createGameProjectStore(gamesDir, styleStore)

  const stylePack = styleStore.createStylePack({
    name: '晨雾幻想测试风格',
    capabilities: {
      allowSceneRelight: opts.allowSceneRelight ?? true,
    },
  })
  const game = gameStore.createGameProject({
    name: '场景任务测试游戏',
    stylePackId: stylePack.id,
  })
  const stores = gameStore.getScopedStores(game.id)
  const capabilities = normalizeStyleCapabilities(
    stylePack.techSpecs.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const scope: JobScope = { kind: 'game', gameId: game.id }

  const resolveGameContext = (gameId: string): ResolvedSceneJobGameContext => {
    if (gameId !== game.id) {
      throw new Error(`游戏项目 "${gameId}" 不存在。`)
    }
    return {
      gameId: game.id,
      game,
      stylePack,
      capabilities,
      styleContext: { pack: stylePack, anchorDataUrl: null },
      sceneStore: stores.scenes,
    }
  }

  return {
    tmpDir,
    gamesDir,
    stylesDir,
    gameStore,
    styleStore,
    stylePack,
    game,
    scope,
    sceneStore: stores.scenes,
    resolveGameContext,
  }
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
// 1. Bug #1 & 6-Stage Progress: Archive Old Layers Batch Before Re-Decomposition
// ============================================================================

describe('scene.decomposeLayers — 6-stage progress & Bug #1 old layers archive/restore', () => {
  it('emits all 6 observable stages in order, archives old layers as a `layers` batch before re-decomposing, and restores old layers losslessly', async () => {
    const h = createHarness(makeTmpDir())
    const engine = createJobEngine({
      gamesRootDir: h.gamesDir,
      stylesRootDir: h.stylesDir,
      progressThrottleMs: 0,
    })

    const oldFx = makeSceneLayerBuffers('old')
    const newFx = makeSceneLayerBuffers('new')
    const oldPlan = makeTestPlan('old')
    const newPlan = makeTestPlan('new')

    // Create scene with master + existing "old" layers (already saved as individual layers without prior batch,
    // verifying `archiveCurrentLayersAsBatch` protects them before re-decomposition!)
    const scene = h.sceneStore.create({
      name: '晨雾古林遗迹',
      stylePackId: h.stylePack.id,
      perspective: h.stylePack.techSpecs.perspective,
      aspectRatio: '16:9',
      masterPrompt: '晨雾古林遗迹广场',
    })
    h.sceneStore.saveMasterVersion(scene.id, {
      pngBuffer: oldFx.master,
      label: '定调图 v1',
    })
    // Save initial old layers individually (and verify re-decompose archives them into a `layers` batch)
    const oldSaved0 = h.sceneStore.saveLayerVersion(scene.id, {
      ...oldPlan.layers[0],
      transparentRatio: 0,
      pngBuffer: oldFx.l0,
    })
    const oldSaved1 = h.sceneStore.saveLayerVersion(scene.id, {
      ...oldPlan.layers[1],
      transparentRatio: 0.5,
      pngBuffer: oldFx.l1,
    })
    const oldSaved2 = h.sceneStore.saveLayerVersion(scene.id, {
      ...oldPlan.layers[2],
      transparentRatio: 0.85,
      pngBuffer: oldFx.l2,
    })
    const beforeReDecompose = h.sceneStore.getView(scene.id)!
    expect(beforeReDecompose.layers.map((l) => l.versionId)).toEqual([
      oldSaved0.version.id,
      oldSaved1.version.id,
      oldSaved2.version.id,
    ])

    // Capture all SSE events emitted during re-decomposition
    const events: JobEvent[] = []
    engine.subscribeScope(h.scope, (ev) => events.push(ev))

    const newLayerBufMap: Record<string, Buffer> = {
      layer_0: newFx.l0,
      layer_1: newFx.l1,
      layer_2: newFx.l2,
    }

    const kinds = registerSceneJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: {
        planSceneLayerDecomposition: async () => ({
          plan: newPlan,
          estimatedCostUsd: 0.001,
        }),
        generateScenePartSegMap: async () => ({
          imageDataUrl: toDataUrl(newFx.partSeg.toString('base64'), 'image/png'),
          pngBuffer: newFx.partSeg,
          interactionId: 'int_part_seg_new',
          estimatedCostUsd: 0.0346,
        }),
        extractSingleSceneLayer: async ({ layer }) => {
          const buf = newLayerBufMap[layer.id]
          return {
            imageDataUrl: toDataUrl(buf.toString('base64'), 'image/png'),
            pngBuffer: buf,
            transparentRatio: layer.isOpaque ? 0 : 0.6,
            interactionId: `int_layer_${layer.id}`,
            estimatedCostUsd: 0.0346,
          }
        },
        evaluateSceneLayersAudit: (params) =>
          evaluateSceneLayersAudit({ ...params, skipVisionAudit: true }),
      },
    })

    // Trigger re-decomposition
    const job = await engine.start(kinds.decomposeLayers, h.scope, {
      sceneId: scene.id,
      layerCount: 3,
      skipVisionAudit: true,
    })
    const finished = await engine.waitForJob(h.scope, job.id)
    expect(finished.state).toBe('succeeded')

    // Assert 4th requirement: All 6 stages observed as distinct items AND progress events in exact order!
    const expectedStageKeys = SCENE_DECOMPOSE_STAGE_ITEMS.map((s) => s.key)
    expect(finished.items.map((i) => i.key)).toEqual(expectedStageKeys)
    expect(finished.items.every((i) => i.state === 'succeeded')).toBe(true)

    const progressItemOrder: string[] = []
    const progressMessages: string[] = []
    for (const ev of events) {
      if (ev.type === 'job.progress' && ev.itemKey) {
        progressMessages.push(ev.message)
        if (progressItemOrder[progressItemOrder.length - 1] !== ev.itemKey) {
          progressItemOrder.push(ev.itemKey)
        }
      }
    }
    expect(progressItemOrder).toEqual(expectedStageKeys)
    expect(progressMessages.some((m) => m.includes('规划'))).toBe(true)
    expect(progressMessages.some((m) => m.includes('部件分割'))).toBe(true)
    expect(progressMessages.some((m) => m.includes('各图层'))).toBe(true)
    expect(progressMessages.some((m) => m.includes('语义门控'))).toBe(true)
    expect(progressMessages.some((m) => m.includes('光学对位'))).toBe(true)
    expect(progressMessages.some((m) => m.includes('审计'))).toBe(true)

    // Assert Bug #1: Old layers were archived as a complete `layers` batch BEFORE new batch was saved!
    const afterReDecompose = h.sceneStore.getView(scene.id)!
    const layerBatches = afterReDecompose.versions.filter((v) => v.slot === SCENE_LAYERS_BATCH_SLOT)
    expect(layerBatches.length).toBe(2)

    const activeNewBatch = layerBatches.find((b) => b.isActive)!
    const archivedOldBatch = layerBatches.find((b) => !b.isActive)!
    expect(activeNewBatch).toBeDefined()
    expect(archivedOldBatch).toBeDefined()
    expect(archivedOldBatch.label).toContain('重拆前旧图层归档')
    expect(archivedOldBatch.members).toEqual({
      'layer:layer_0': oldSaved0.version.id,
      'layer:layer_1': oldSaved1.version.id,
      'layer:layer_2': oldSaved2.version.id,
    })

    // Active layers now point to the NEW versions, NOT the old ones
    expect(afterReDecompose.layers.map((l) => l.label)).toEqual([
      '新远景天空',
      '新可通行地面',
      '新中景石柱',
    ])
    expect(afterReDecompose.layers[0].versionId).not.toBe(oldSaved0.version.id)

    // Old layer files MUST still exist on disk untouched!
    const vStore = h.sceneStore.getVersionStore(scene.id)!
    expect(vStore.get(oldSaved0.version.id)).not.toBeNull()
    expect(vStore.get(oldSaved1.version.id)).not.toBeNull()
    expect(vStore.get(oldSaved2.version.id)).not.toBeNull()

    // One-click restore of the historical archived `layers` batch MUST restore old layers losslessly!
    const restored = h.sceneStore.activateVersion(scene.id, archivedOldBatch.id)
    expect(restored.activeLayersBatchVersionId).toBe(archivedOldBatch.id)
    expect(restored.layers.map((l) => l.versionId)).toEqual([
      oldSaved0.version.id,
      oldSaved1.version.id,
      oldSaved2.version.id,
    ])
    expect(restored.layers.map((l) => l.label)).toEqual([
      '旧远景天空',
      '旧可通行地面',
      '旧中景石柱',
    ])
    const restoredL0Buf = h.sceneStore.readActiveFileBuffer(scene.id, sceneLayerSlot('layer_0'))!.buffer
    expect(Buffer.compare(restoredL0Buf, oldFx.l0)).toBe(0)
  })
})

// ============================================================================
// 2. Bug #2: Relight Partial Failure Preserves Succeeded Layers & Retries Only Failed
// ============================================================================

describe('scene.relight — Bug #2 partial failure preservation & narrowToItems retry', () => {
  it('persists succeeded layers immediately, finishes job in `partial` state, and retries ONLY the failed layer', async () => {
    const h = createHarness(makeTmpDir())
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })
    const fx = makeSceneLayerBuffers('old')
    const plan = makeTestPlan('old')

    const scene = h.sceneStore.create({
      name: '重光照测试神殿',
      stylePackId: h.stylePack.id,
      perspective: h.stylePack.techSpecs.perspective,
      aspectRatio: '16:9',
    })
    h.sceneStore.saveMasterVersion(scene.id, { pngBuffer: fx.master })
    h.sceneStore.saveLayersBatch(scene.id, [
      { ...plan.layers[0], transparentRatio: 0, pngBuffer: fx.l0 },
      { ...plan.layers[1], transparentRatio: 0.5, pngBuffer: fx.l1 },
      { ...plan.layers[2], transparentRatio: 0.85, pngBuffer: fx.l2 },
    ])

    const callLog: string[] = []
    let failLayer2Once = true
    const mapsByLayer: Record<string, ReturnType<typeof makeRelightMapBuffers>> = {
      layer_0: makeRelightMapBuffers(64, 36, 0),
      layer_1: makeRelightMapBuffers(64, 36, 10),
      layer_2: makeRelightMapBuffers(64, 36, 20),
    }

    const kinds = registerSceneJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: {
        generateRelightMaps: async ({ sourceImageDataUrl }) => {
          // Identify layer by checking unique pixel RGB
          const png = PNG.sync.read(
            Buffer.from(sourceImageDataUrl.replace(/^data:[^;]+;base64,/, ''), 'base64')
          )
          const r0 = png.data[0]
          const rFloor = png.data[(40 * png.width + 10) * 4]
          const layerKey = r0 === 45 ? 'layer_0' : rFloor === 150 ? 'layer_1' : 'layer_2'
          callLog.push(layerKey)

          if (layerKey === 'layer_2' && failLayer2Once) {
            failLayer2Once = false
            throw new Error('layer_2 临时网络波动失败')
          }
          const m = mapsByLayer[layerKey]
          return {
            normalPngBuffer: m.normalPngBuffer,
            depthMetalPngBuffer: m.depthMetalPngBuffer,
            interactionIds: {
              normals: `int_n_${layerKey}`,
              depth: `int_d_${layerKey}`,
              metalness: `int_m_${layerKey}`,
            },
            audit: m.audit,
            estimatedCostUsd: Number((estimateImageCostUsd('1K') * 3).toFixed(4)),
          }
        },
      },
    })

    const job = await engine.start(kinds.relight, h.scope, {
      sceneId: scene.id,
      moodId: 'golden',
    })
    const firstFinal = await engine.waitForJob(h.scope, job.id)

    expect(firstFinal.state).toBe('partial')
    expect(firstFinal.items.find((i) => i.key === 'layer_0')?.state).toBe('succeeded')
    expect(firstFinal.items.find((i) => i.key === 'layer_1')?.state).toBe('succeeded')
    expect(firstFinal.items.find((i) => i.key === 'layer_2')?.state).toBe('failed')

    // Succeeded layers MUST already be persisted in `relight:layer_0` and `relight:layer_1`!
    const afterPartial = h.sceneStore.getView(scene.id)!
    expect(afterPartial.relightLayers.layer_0).toBeDefined()
    expect(afterPartial.relightLayers.layer_0.normalUrl).toContain('/api/assets/scene/')
    expect(afterPartial.relightLayers.layer_0.moodId).toBe('golden')
    expect(afterPartial.relightLayers.layer_1).toBeDefined()
    expect(afterPartial.relightLayers.layer_2).toBeUndefined()
    expect(afterPartial.relightByMood.golden?.layer_0).toBeDefined()
    expect(afterPartial.relightByMood.golden?.layer_1).toBeDefined()

    const savedLayer0VerId = afterPartial.relightLayers.layer_0.versionId
    const savedLayer1VerId = afterPartial.relightLayers.layer_1.versionId

    // Retry MUST narrow to ONLY `layer_2` (and use single-layer lock `scene:<id>/layers/layer_2`)!
    callLog.length = 0
    const retryJob = await engine.retry(h.scope, firstFinal.id)
    expect(retryJob.locks).toEqual([`scene:${scene.id}/layers/layer_2`])
    expect(retryJob.items.map((i) => i.key)).toEqual(['layer_2'])

    const retryFinal = await engine.waitForJob(h.scope, retryJob.id)
    expect(retryFinal.state).toBe('succeeded')
    expect(callLog).toEqual(['layer_2'])

    // Verify all 3 layers now have relight versions AND layer_0 / layer_1 were untouched!
    const afterRetry = h.sceneStore.getView(scene.id)!
    expect(afterRetry.relightLayers.layer_0.versionId).toBe(savedLayer0VerId)
    expect(afterRetry.relightLayers.layer_1.versionId).toBe(savedLayer1VerId)
    expect(afterRetry.relightLayers.layer_2).toBeDefined()
    expect(afterRetry.relightAudit?.passed).toBe(true)
    expect(h.sceneStore.countSlotVersions(scene.id, sceneRelightSlot('layer_0'))).toBe(1)
    expect(h.sceneStore.countSlotVersions(scene.id, sceneRelightSlot('layer_2'))).toBe(1)
  })

  it('includes master PBR target when `includeMaster: true` is passed alongside non-empty `layerIds` and deduplicates `master`', async () => {
    const h = createHarness(makeTmpDir())
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })
    const fx = makeSceneLayerBuffers('old')
    const plan = makeTestPlan('old')

    const scene = h.sceneStore.create({
      name: '主图与指定图层联合重光照',
      stylePackId: h.stylePack.id,
      perspective: h.stylePack.techSpecs.perspective,
      aspectRatio: '16:9',
    })
    h.sceneStore.saveMasterVersion(scene.id, { pngBuffer: fx.master })
    h.sceneStore.saveLayersBatch(scene.id, [
      { ...plan.layers[0], transparentRatio: 0, pngBuffer: fx.l0 },
      { ...plan.layers[1], transparentRatio: 0.5, pngBuffer: fx.l1 },
    ])

    const generatedSources: string[] = []
    const maps = makeRelightMapBuffers(64, 36, 5)
    const kinds = registerSceneJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: {
        generateRelightMaps: async ({ sourceImageDataUrl }) => {
          const png = PNG.sync.read(
            Buffer.from(sourceImageDataUrl.replace(/^data:[^;]+;base64,/, ''), 'base64')
          )
          // `fx.master` has composited floor pixel at y=40 (r=150) AND sky at y=0 (r=45); `fx.l0` has sky at y=40 (r=45)
          const rFloor = png.data[(40 * png.width + 10) * 4]
          generatedSources.push(rFloor === 150 ? 'master' : 'layer_0')
          return {
            normalPngBuffer: maps.normalPngBuffer,
            depthMetalPngBuffer: maps.depthMetalPngBuffer,
            interactionIds: {
              normals: 'int_n_combo',
              depth: 'int_d_combo',
              metalness: 'int_m_combo',
            },
            audit: maps.audit,
            estimatedCostUsd: Number((estimateImageCostUsd('1K') * 3).toFixed(4)),
          }
        },
      },
    })

    // 1) Non-empty `layerIds` + `includeMaster: true` MUST include BOTH `layer_0` and `master`
    const comboJob = await engine.start(kinds.relight, h.scope, {
      sceneId: scene.id,
      layerIds: ['layer_0'],
      includeMaster: true,
      moodId: 'pbr',
    })
    expect(comboJob.items.map((i) => i.key)).toEqual(['layer_0', 'master'])
    expect(comboJob.locks).toEqual([`scene:${scene.id}/layers`])

    const comboFinal = await engine.waitForJob(h.scope, comboJob.id)
    expect(comboFinal.state).toBe('succeeded')
    expect(generatedSources.sort()).toEqual(['layer_0', 'master'])

    const afterCombo = h.sceneStore.getView(scene.id)!
    expect(afterCombo.relightLayers.layer_0).toBeDefined()
    expect(afterCombo.relightLayers.layer_1).toBeUndefined()
    expect(afterCombo.relightMaps?.normalUrl).toContain('/api/assets/scene/')
    expect(afterCombo.relightMaps?.depthMetalUrl).toContain('/api/assets/scene/')

    // 2) `layerIds: ['master']` + `includeMaster: true` MUST deduplicate to a single `master` item
    generatedSources.length = 0
    const dedupJob = await engine.start(kinds.relight, h.scope, {
      sceneId: scene.id,
      layerIds: ['master'],
      includeMaster: true,
      moodId: 'pbr',
    })
    expect(dedupJob.items.map((i) => i.key)).toEqual(['master'])
    expect(dedupJob.locks).toEqual([`scene:${scene.id}/layers/master`])

    const dedupFinal = await engine.waitForJob(h.scope, dedupJob.id)
    expect(dedupFinal.state).toBe('succeeded')
    expect(generatedSources).toEqual(['master'])
  })
})

// ============================================================================
// 3. Hierarchical Lock Conflicts & Sibling Layer Concurrency + Step Gating
// ============================================================================

describe('sceneJobs — hierarchical path locks & SCENE_STEPS / capability gating', () => {
  it('blocks `scene:<id>/layers` against `scene:<id>/layers/<layerId>` while allowing distinct layers to run in parallel', async () => {
    const h = createHarness(makeTmpDir())
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })
    const fx = makeSceneLayerBuffers('old')
    const plan = makeTestPlan('old')

    const scene = h.sceneStore.create({
      name: '并发锁测试场景',
      stylePackId: h.stylePack.id,
      perspective: h.stylePack.techSpecs.perspective,
      aspectRatio: '16:9',
    })
    h.sceneStore.saveMasterVersion(scene.id, { pngBuffer: fx.master })
    h.sceneStore.saveLayersBatch(scene.id, [
      { ...plan.layers[0], transparentRatio: 0, pngBuffer: fx.l0 },
      { ...plan.layers[1], transparentRatio: 0.5, pngBuffer: fx.l1 },
      { ...plan.layers[2], transparentRatio: 0.85, pngBuffer: fx.l2 },
    ])

    const gateL1 = deferred<void>()
    const gateL2 = deferred<void>()
    const startedLayers: string[] = []

    const kinds = registerSceneJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: {
        extractSingleSceneLayer: async ({ layer }) => {
          startedLayers.push(layer.id)
          if (layer.id === 'layer_1') await gateL1.promise
          if (layer.id === 'layer_2') await gateL2.promise
          const buf = layer.id === 'layer_1' ? fx.l1 : fx.l2
          return {
            imageDataUrl: toDataUrl(buf.toString('base64'), 'image/png'),
            pngBuffer: buf,
            transparentRatio: 0.5,
            interactionId: `int_resplit_${layer.id}`,
            estimatedCostUsd: 0.0346,
          }
        },
        evaluateSceneLayersAudit: (params) =>
          evaluateSceneLayersAudit({ ...params, skipVisionAudit: true }),
      },
    })

    // Start resplit on layer_1 (locks `scene:<id>/layers/layer_1`)
    const jobL1 = await engine.start(kinds.resplitLayer, h.scope, {
      sceneId: scene.id,
      layerId: 'layer_1',
    })
    expect(jobL1.locks).toEqual([`scene:${scene.id}/layers/layer_1`])

    // Starting resplit on sibling `layer_2` (`scene:<id>/layers/layer_2`) MUST succeed concurrently!
    const jobL2 = await engine.start(kinds.resplitLayer, h.scope, {
      sceneId: scene.id,
      layerId: 'layer_2',
    })
    expect(jobL2.locks).toEqual([`scene:${scene.id}/layers/layer_2`])

    // Starting full-scene decompose (`scene:<id>/layers`) MUST throw JobLockConflictError!
    await expect(
      engine.start(kinds.decomposeLayers, h.scope, { sceneId: scene.id })
    ).rejects.toThrow(JobLockConflictError)

    // Starting same-layer resplit on `layer_1` MUST throw JobLockConflictError!
    await expect(
      engine.start(kinds.resplitLayer, h.scope, { sceneId: scene.id, layerId: 'layer_1' })
    ).rejects.toThrow(JobLockConflictError)

    // Starting whole-scene master edit (`scene:<id>`) MUST throw JobLockConflictError (ancestor)!
    await expect(
      engine.start(kinds.master, h.scope, { sceneId: scene.id, prompt: '重绘整图' })
    ).rejects.toThrow(JobLockConflictError)

    // Wait until both sibling layer workers have actually entered concurrently, then release
    await new Promise((r) => setTimeout(r, 30))
    expect(startedLayers).toContain('layer_1')
    expect(startedLayers).toContain('layer_2')

    gateL1.resolve()
    gateL2.resolve()
    const [res1, res2] = await Promise.all([
      engine.waitForJob(h.scope, jobL1.id),
      engine.waitForJob(h.scope, jobL2.id),
    ])
    expect(res1.state).toBe('succeeded')
    expect(res2.state).toBe('succeeded')
  })

  it('rejects decomposeLayers before master exists (`SCENE_STEPS` gate) and rejects relight when capability disabled', async () => {
    const h = createHarness(makeTmpDir(), { allowSceneRelight: false })
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })
    const kinds = registerSceneJobKinds(engine, { resolveGameContext: h.resolveGameContext })

    const emptyScene = h.sceneStore.create({
      name: '空场景门控',
      stylePackId: h.stylePack.id,
      perspective: h.stylePack.techSpecs.perspective,
    })

    // Step gate: layers requires master
    await expect(
      engine.start(kinds.decomposeLayers, h.scope, { sceneId: emptyScene.id })
    ).rejects.toThrow(StepNotReadyError)

    // Add master, then verify allowSceneRelight capability gate blocks relight
    const fx = makeSceneLayerBuffers('old')
    h.sceneStore.saveMasterVersion(emptyScene.id, { pngBuffer: fx.master })
    await expect(
      engine.start(kinds.relight, h.scope, { sceneId: emptyScene.id })
    ).rejects.toThrow(/未开放 2\.5D 打光/)
  })
})

// ============================================================================
// 4. $0 Resume by `interactionId` & Remote `interactions.cancel(id)`
// ============================================================================

describe('sceneJobs — $0 interactionId resume & remote interactions.cancel', () => {
  it('resumes a failed master job at $0 via recorded interactionId and calls interactions.cancel on active cancellation', async () => {
    const h = createHarness(makeTmpDir())
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })
    const fx = makeSceneLayerBuffers('old')
    const imgBase64 = fx.master.toString('base64')

    const scene = h.sceneStore.create({
      name: '续传与取消测试场景',
      stylePackId: h.stylePack.id,
      perspective: h.stylePack.techSpecs.perspective,
      aspectRatio: '16:9',
      masterPrompt: '雨夜赛博街区广场',
    })

    // --- Part A: $0 resume via recorded interactionId ---
    let failFirstPoll = true
    const createSpy = vi.fn(async () => ({ id: 'int_scene_master_resume', status: 'in_progress' }))
    const getSpy = vi.fn<() => Promise<Record<string, unknown>>>(async () => {
      if (failFirstPoll) {
        failFirstPoll = false
        throw new Error('401 temporary auth blip')
      }
      return {
        id: 'int_scene_master_resume',
        status: 'completed',
        output_image: { data: imgBase64, mime_type: 'image/png' },
      }
    })
    const cancelSpy = vi.fn(async (id: string) => ({ id, status: 'cancelled' }))
    mockSdkState.client = {
      interactions: { create: createSpy, get: getSpy, cancel: cancelSpy },
    }

    const kinds = registerSceneJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      services: {
        // Real generateMasterScene -> callGemini(background: true, callLabel: 'master-image')
        generateMasterScene,
        generateRelightMaps,
      },
    })

    const failedJob = await engine.start(kinds.master, h.scope, {
      sceneId: scene.id,
      prompt: '雨夜赛博街区广场',
    })
    const failedFinal = await engine.waitForJob(h.scope, failedJob.id)
    expect(failedFinal.state).toBe('failed')
    expect(failedFinal.items[0].interactions['master-image']).toBe('int_scene_master_resume')
    expect(createSpy).toHaveBeenCalledTimes(1)

    // Retry MUST resume from `int_scene_master_resume` via `interactions.get` without creating a duplicate call;
    // since the first attempt crashed before completion ($0 billed then), completion bills ONCE!
    const resumedJob = await engine.retry(h.scope, failedFinal.id)
    const resumedFinal = await engine.waitForJob(h.scope, resumedJob.id)
    expect(resumedFinal.state).toBe('succeeded')
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(getSpy).toHaveBeenCalledWith('int_scene_master_resume', null, expect.anything())
    expect(failedFinal.costUsd).toBe(0)
    expect(resumedFinal.costUsd).toBeGreaterThan(0.03)
    expect(resumedFinal.costUsd).toBeLessThan(0.1)
    expect(billingStore.hasInteraction('int_scene_master_resume')).toBe(true)
    expect(h.sceneStore.getView(scene.id)?.activeMasterVersionId).toBeTruthy()

    // --- Part B: Remote cancellation via `interactions.cancel(id)` ---
    const submittedGate = deferred<void>()
    createSpy.mockReset()
    getSpy.mockReset()
    cancelSpy.mockClear()

    createSpy.mockImplementation(async () => {
      queueMicrotask(() => submittedGate.resolve())
      return { id: 'int_scene_cancel_me', status: 'in_progress' }
    })
    getSpy.mockImplementation(async () => ({
      id: 'int_scene_cancel_me',
      status: 'in_progress',
    }))

    const cancelScene = h.sceneStore.create({
      name: '待取消场景',
      stylePackId: h.stylePack.id,
      perspective: h.stylePack.techSpecs.perspective,
      masterPrompt: '待取消测试描述',
    })

    const cancelTarget = await engine.start(kinds.master, h.scope, {
      sceneId: cancelScene.id,
      prompt: '待取消测试描述',
    })
    await submittedGate.promise
    await new Promise((r) => setTimeout(r, 40))

    engine.cancel(h.scope, cancelTarget.id)
    const cancelledFinal = await engine.waitForJob(h.scope, cancelTarget.id)
    expect(cancelledFinal.state).toBe('cancelled')
    expect(cancelSpy).toHaveBeenCalledWith('int_scene_cancel_me', null, expect.anything())
    expect(h.sceneStore.getView(cancelScene.id)?.activeMasterVersionId).toBeNull()
  })
})

// ============================================================================
// 5. tRPC `sceneRouter`: $0 Recompute Audit (L-017), Promote Object to Prop + Lineage,
//    Upload Asset, Tile / FixSeam / Autotile / ExtractObjects, Delete Protection & SyncExport
// ============================================================================

describe('sceneRouter tRPC — $0 local recomputeAudit, promoteObjectToProp lineage, uploads & jobs', () => {
  it('supports $0 L-017 recomputeAudit, promoteObjectToProp writing lineage + delete protection, uploadAsset, syncExport, and tile/fixSeam/autotile/extractObjects jobs', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })
    const fx = makeSceneLayerBuffers('old')
    const plan = makeTestPlan('old')

    // Tile with smooth wrap
    const smoothTileBuf = paintPng(64, 64, (x, y) => {
      const vx = Math.sin((x / 64) * Math.PI * 2) * 20
      const vy = Math.cos((y / 64) * Math.PI * 2) * 20
      const v = Math.round(128 + vx + vy)
      return [v, v, v, 255]
    })
    const autoTileBuf = paintPng(96, 96, () => [85, 165, 95, 255])
    const extractedObjBuf = paintPng(48, 48, (x, y) =>
      x >= 10 && x < 38 && y >= 10 && y < 38 ? [220, 170, 60, 255] : [0, 0, 0, 0]
    )

    const mockServices: Partial<SceneJobServices> = {
      generateSeamlessGroundTile: async () => ({
        imageDataUrl: toDataUrl(smoothTileBuf.toString('base64'), 'image/png'),
        interactionId: 'int_tile_1',
        estimatedCostUsd: 0.0346,
      }),
      mendSeamlessTileSeam: async () => ({
        imageDataUrl: toDataUrl(smoothTileBuf.toString('base64'), 'image/png'),
        beforeMetrics: {
          scoreX: 2.8,
          scoreY: 2.5,
          overallScore: 2.8,
          passed: false,
          verdict: 'visible_seam',
          measuredAt: new Date().toISOString(),
        },
        afterMetrics: {
          scoreX: 1.05,
          scoreY: 1.02,
          overallScore: 1.05,
          passed: true,
          verdict: 'seamless',
          measuredAt: new Date().toISOString(),
        },
        interactionId: 'int_seam_1',
        estimatedCostUsd: 0.0346,
      }),
      generateSceneAutoTile: async ({ mode }) => ({
        imageDataUrl: toDataUrl(autoTileBuf.toString('base64'), 'image/png'),
        cols: 3,
        rows: mode === 'platform_3tile' ? 1 : 3,
        aligned: true,
        interactionId: `int_auto_${mode}`,
        estimatedCostUsd: 0.0346,
      }),
      extractSceneProp: async () => ({
        imageDataUrl: toDataUrl(extractedObjBuf.toString('base64'), 'image/png'),
        interactionId: 'int_extract_1',
        estimatedCostUsd: 0.0346,
      }),
    }

    const kinds = registerSceneJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      uploadOptions: { gamesRootDir: h.gamesDir },
      services: mockServices,
    })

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

    const sceneRouter = createSceneRouter({
      engine,
      kinds,
      uploadOptions: { gamesRootDir: h.gamesDir },
      gamesRootDir: h.gamesDir,
    })
    const testApp = router({ scene: sceneRouter })
    const caller = createCallerFactory(testApp)({})

    // 1. Create scene + upload custom master via `uploadAsset`
    const created = await caller.scene.create({
      gameId: h.game.id,
      name: '仙侠青石庭院',
      aspectRatio: '16:9',
      masterPrompt: '仙侠青石庭院',
      tilePrompt: '青灰雕花石砖',
    })
    expect(created.progress.hasMaster).toBe(false)

    const uploadsDir = getUploadsDirForScope(h.scope, { gamesRootDir: h.gamesDir })
    fs.mkdirSync(uploadsDir, { recursive: true })
    fs.writeFileSync(path.join(uploadsDir, 'up_master.png'), fx.master)
    fs.writeFileSync(path.join(uploadsDir, 'up_mask.png'), fx.partSeg)

    const uploadedMaster = await caller.scene.uploadAsset({
      gameId: h.game.id,
      id: created.id,
      uploadId: 'up_master.png',
      target: 'master',
      label: '手绘场景定调图',
    })
    expect(uploadedMaster.versionId).toBeTruthy()
    expect(uploadedMaster.scene.progress.hasMaster).toBe(true)

    // Mask upload validates without deleting the file
    const uploadedMask = await caller.scene.uploadAsset({
      gameId: h.game.id,
      id: created.id,
      uploadId: 'up_mask.png',
      target: 'mask',
    })
    expect(uploadedMask.uploadId).toBe('up_mask.png')
    expect(fs.existsSync(path.join(uploadsDir, 'up_mask.png'))).toBe(true)

    // 2. Run tile, fixSeam, autotile, extractObjects background jobs through tRPC triggers
    const tileStart = await caller.scene.generateTile({
      gameId: h.game.id,
      sceneId: created.id,
    })
    expect((await engine.waitForJob(h.scope, tileStart.jobId)).state).toBe('succeeded')
    expect(h.sceneStore.countSlotVersions(created.id, SCENE_TILE_SLOT)).toBe(1)

    const seamStart = await caller.scene.fixSeam({
      gameId: h.game.id,
      sceneId: created.id,
      axis: 'both',
    })
    expect((await engine.waitForJob(h.scope, seamStart.jobId)).state).toBe('succeeded')
    expect(h.sceneStore.countSlotVersions(created.id, SCENE_TILE_SLOT)).toBe(2)

    const autoStart = await caller.scene.generateAutotile({
      gameId: h.game.id,
      sceneId: created.id,
      mode: 'island_3x3',
    })
    expect((await engine.waitForJob(h.scope, autoStart.jobId)).state).toBe('succeeded')
    expect(h.sceneStore.countSlotVersions(created.id, sceneAutoTileSlot('island_3x3'))).toBe(1)

    const extractStart = await caller.scene.extractObjects({
      gameId: h.game.id,
      sceneId: created.id,
      objectName: '青铜香炉',
      objectHint: '庭院中央香炉',
    })
    expect((await engine.waitForJob(h.scope, extractStart.jobId)).state).toBe('succeeded')

    // 3. Requirement 5: $0 local recomputeAudit (L-017 skips `ground_base` & catches same-RGB duplicate!)
    // Save layers including a continuous `ground_base` + midground pillar + duplicate foreground pillar
    const dupFgPillar = paintPng(fx.w, fx.h, (x, y) =>
      x >= 60 && x < 82 && y >= 10 && y < 44 ? [190, 150, 110, 255] : [0, 0, 0, 0]
    )
    h.sceneStore.saveLayersBatch(created.id, [
      { ...plan.layers[0], transparentRatio: 0, pngBuffer: fx.l0 },
      { ...plan.layers[1], transparentRatio: 0.4, pngBuffer: fx.l1 },
      { ...plan.layers[2], transparentRatio: 0.85, pngBuffer: fx.l2 },
      {
        id: 'layer_3',
        index: 3,
        label: '重复前景柱',
        role: 'foreground',
        isOpaque: false,
        transparentRatio: 0.85,
        parallaxSpeed: 1.18,
        inFrontOfCharacter: true,
        pngBuffer: dupFgPillar,
      },
    ])

    const recomputed = await caller.scene.recomputeAudit({
      gameId: h.game.id,
      id: created.id,
    })
    expect(recomputed.audit).not.toBeNull()
    expect(recomputed.audit!.strictPass).toBe(false)
    expect(recomputed.audit!.pixelMetrics!.maxPairOverlapRatio).toBeGreaterThan(0.9)
    // Verify `ground_base` (layer_1) was SKIPPED in overlapPairs per L-017!
    expect(
      recomputed.audit!.pixelMetrics!.overlapPairs.every(
        (p) => p.layerAId !== 'layer_1' && p.layerBId !== 'layer_1'
      )
    ).toBe(true)
    expect(recomputed.scene.recompositedUrl).toContain('/api/assets/scene/')
    expect(recomputed.scene.diffHeatmapUrl).toContain('/api/assets/scene/')

    // 4. Requirement 6: promoteObjectToProp writes prop to propStore + lineage on scene + delete protection!
    const sceneBeforePromote = await caller.scene.get({ gameId: h.game.id, id: created.id })
    expect(sceneBeforePromote.extractedObjects.length).toBe(1)
    const objId = sceneBeforePromote.extractedObjects[0].id

    const promoted = await caller.scene.promoteObjectToProp({
      gameId: h.game.id,
      id: created.id,
      objectId: objId,
      name: '青铜香炉摆件',
      category: 'world_prop',
    })
    expect(promoted.prop.id).toBeTruthy()
    expect(promoted.prop.name).toBe('青铜香炉摆件')
    expect(promoted.prop.category).toBe('world_prop')
    expect(promoted.scene.extractedObjects[0].promotedPropId).toBe(promoted.prop.id)
    expect(promoted.scene.lineage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: { kind: 'prop', id: promoted.prop.id, slot: 'base' },
          relation: 'promoted_to_prop',
        }),
      ])
    )

    // Verify `get` exposes `downstreamReferences` and `delete` without `force` throws CONFLICT!
    const detail = await caller.scene.get({ gameId: h.game.id, id: created.id })
    expect(detail.downstreamReferences.some((r) => r.ref.id === promoted.prop.id)).toBe(true)

    await expect(
      caller.scene.delete({ gameId: h.game.id, id: created.id })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    // 5. Star version & syncExport
    const masterVerId = detail.activeMasterVersionId!
    const starred = await caller.scene.starVersion({
      gameId: h.game.id,
      id: created.id,
      versionId: masterVerId,
      starred: true,
    })
    expect(starred.versions.find((v) => v.id === masterVerId)?.starred).toBe(true)

    const exportDir = path.join(tmp, 'godot_export')
    const syncRes = await caller.scene.syncExport({
      gameId: h.game.id,
      id: created.id,
      targetDir: exportDir,
      createSubfolder: true,
      files: [
        {
          relativePath: 'master.png',
          encoding: 'base64',
          content: fx.master.toString('base64'),
        },
        {
          relativePath: 'scene.json',
          encoding: 'utf8',
          content: JSON.stringify({ id: created.id }),
        },
      ],
    })
    expect(syncRes.ok).toBe(true)
    expect(syncRes.writtenFiles).toHaveLength(2)
    expect(fs.existsSync(path.join(syncRes.outputDir, 'master.png'))).toBe(true)

    // Force delete succeeds cleanly
    const deleted = await caller.scene.delete({
      gameId: h.game.id,
      id: created.id,
      force: true,
    })
    expect(deleted).toEqual({ ok: true, deletedId: created.id })
    expect(await caller.scene.list({ gameId: h.game.id })).toHaveLength(0)

    // Verify master slot constant check
    expect(SCENE_MASTER_SLOT).toBe('master')
  })

  it('supports localized mask edit via scene.master (L-025 0-drift outside mask), batch extractObjects updating cleaned master, and tRPC activateVersion restoring historical layers batch', async () => {
    const tmp = makeTmpDir()
    const h = createHarness(tmp)
    const engine = createJobEngine({ gamesRootDir: h.gamesDir, stylesRootDir: h.stylesDir })
    const oldFx = makeSceneLayerBuffers('old')
    const newFx = makeSceneLayerBuffers('new')
    const oldPlan = makeTestPlan('old')
    const newPlan = makeTestPlan('new')

    // Prepare mask (only center patch editable) and simulated darkened AI edit with golden gem in center
    const maskBuf = paintPng(oldFx.w, oldFx.h, (x, y) =>
      x >= 30 && x < 54 && y >= 14 && y < 38 ? [255, 255, 255, 255] : [0, 0, 0, 255]
    )
    const rawMasterPng = PNG.sync.read(oldFx.master)
    const darkenedAiEdit = paintPng(oldFx.w, oldFx.h, (x, y) => {
      if (x >= 38 && x < 46 && y >= 22 && y < 30) return [240, 200, 40, 255]
      const o = (y * oldFx.w + x) * 4
      return [
        Math.round(rawMasterPng.data[o] * 0.8),
        Math.round(rawMasterPng.data[o + 1] * 0.8),
        Math.round(rawMasterPng.data[o + 2] * 0.8),
        255,
      ]
    })

    const batchItemA = paintPng(32, 32, () => [200, 80, 60, 255])
    const batchItemB = paintPng(32, 32, () => [60, 180, 210, 255])

    const { editMasterScene } = await import('../../services/sceneDirector.js')
    mockSdkState.client = {
      interactions: {
        create: vi.fn(async () => ({
          id: 'int_edit_mask_scene',
          status: 'completed',
          output_image: { data: darkenedAiEdit.toString('base64'), mime_type: 'image/png' },
        })),
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    const kinds = registerSceneJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      uploadOptions: { gamesRootDir: h.gamesDir },
      services: {
        // Real editMasterScene -> L-025 applyLocalizedEditPatch outside-mask 0-drift lock!
        editMasterScene,
        extractScenePropsBatchSheet: async () => ({
          items: [
            { name: '石灯笼', imageDataUrl: toDataUrl(batchItemA.toString('base64'), 'image/png') },
            { name: '古木路标', imageDataUrl: toDataUrl(batchItemB.toString('base64'), 'image/png') },
          ],
          sheetDataUrl: toDataUrl(batchItemA.toString('base64'), 'image/png'),
          cleanedSceneDataUrl: toDataUrl(newFx.master.toString('base64'), 'image/png'),
          interactionId: 'int_batch_extract',
          estimatedCostUsd: 0.0519,
        }),
      },
    })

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

    const sceneRouter = createSceneRouter({
      engine,
      kinds,
      uploadOptions: { gamesRootDir: h.gamesDir },
      gamesRootDir: h.gamesDir,
    })
    const caller = createCallerFactory(router({ scene: sceneRouter }))({})

    const created = await caller.scene.create({
      gameId: h.game.id,
      name: '掩码与批量拆件场景',
      aspectRatio: '16:9',
      masterPrompt: '遗迹石阶',
    })
    h.sceneStore.saveMasterVersion(created.id, { pngBuffer: oldFx.master })

    const uploadsDir = getUploadsDirForScope(h.scope, { gamesRootDir: h.gamesDir })
    fs.mkdirSync(uploadsDir, { recursive: true })
    fs.writeFileSync(path.join(uploadsDir, 'edit_mask.png'), maskBuf)

    // 1. Trigger localized mask edit via `trpc.scene.generateMaster`
    const editStart = await caller.scene.generateMaster({
      gameId: h.game.id,
      sceneId: created.id,
      mode: 'edit',
      editInstruction: '在中央放置发光金色符文石',
      maskUploadId: 'edit_mask.png',
    })
    const editFinal = await engine.waitForJob(h.scope, editStart.jobId)
    expect(editFinal.state).toBe('succeeded')

    // Verify outside-mask corner pixel (2, 2) is 100% bit-identical to original master (L-025)!
    const editedBuf = h.sceneStore.readActiveFileBuffer(created.id, SCENE_MASTER_SLOT)!.buffer
    const editedPng = PNG.sync.read(editedBuf)
    const cornerOff = (2 * oldFx.w + 2) * 4
    expect([
      editedPng.data[cornerOff],
      editedPng.data[cornerOff + 1],
      editedPng.data[cornerOff + 2],
    ]).toEqual([
      rawMasterPng.data[cornerOff],
      rawMasterPng.data[cornerOff + 1],
      rawMasterPng.data[cornerOff + 2],
    ])

    // 2. Batch extractObjects with `removeFromBackdrop + updateSceneMaster`
    const batchStart = await caller.scene.extractObjects({
      gameId: h.game.id,
      sceneId: created.id,
      mode: 'batch',
      objectNames: ['石灯笼', '古木路标'],
      removeFromBackdrop: true,
      updateSceneMaster: true,
    })
    expect((await engine.waitForJob(h.scope, batchStart.jobId)).state).toBe('succeeded')
    const afterBatch = await caller.scene.get({ gameId: h.game.id, id: created.id })
    expect(afterBatch.extractedObjects).toHaveLength(2)
    expect(h.sceneStore.countSlotVersions(created.id, SCENE_MASTER_SLOT)).toBe(3)

    // 3. Save two layers batches and verify `trpc.scene.activateVersion` switches back to batch 1
    const batch1 = h.sceneStore.saveLayersBatch(created.id, [
      { ...oldPlan.layers[0], transparentRatio: 0, pngBuffer: oldFx.l0 },
      { ...oldPlan.layers[1], transparentRatio: 0.5, pngBuffer: oldFx.l1 },
      { ...oldPlan.layers[2], transparentRatio: 0.85, pngBuffer: oldFx.l2 },
    ])
    h.sceneStore.saveLayersBatch(created.id, [
      { ...newPlan.layers[0], transparentRatio: 0, pngBuffer: newFx.l0 },
      { ...newPlan.layers[1], transparentRatio: 0.5, pngBuffer: newFx.l1 },
      { ...newPlan.layers[2], transparentRatio: 0.85, pngBuffer: newFx.l2 },
    ])
    const switchedBack = await caller.scene.activateVersion({
      gameId: h.game.id,
      id: created.id,
      versionId: batch1.batch.id,
    })
    expect(switchedBack.activeLayersBatchVersionId).toBe(batch1.batch.id)
    expect(switchedBack.layers[0].label).toBe('旧远景天空')

    // 4. Reordering layers via `trpc.scene.update` automatically recomputes $0 local audit
    const reordered = await caller.scene.update({
      gameId: h.game.id,
      id: created.id,
      layers: [
        { id: 'layer_0', index: 0 },
        { id: 'layer_2', index: 1 },
        { id: 'layer_1', index: 2 },
      ],
    })
    expect(reordered.layers.map((l) => l.id)).toEqual(['layer_0', 'layer_2', 'layer_1'])
    expect(reordered.lastAudit).not.toBeNull()
  })
})
