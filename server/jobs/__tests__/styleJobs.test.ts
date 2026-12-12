import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
import {
  createStarterHdAnimeTags,
  createStarterPixelHd2dTags,
  SCORED_STYLE_DIMENSIONS,
} from '../../../shared/styleTagPresets.js'
import {
  DEFAULT_STYLE_TECH_SPECS,
  type StyleBenchmarkQA,
  type StyleBenchmarkSlot,
  type StyleExtractResult,
  type StyleScoredDimensionId,
  type StyleTag,
} from '../../../shared/types.js'
import { billingStore } from '../../storage/billingStore.js'
import { getUploadsDirForScope } from '../../storage/fsUtils.js'
import { createGameProjectStore } from '../../storage/gameProjectStore.js'
import { createStylePackStore, styleBenchmarkSlot } from '../../storage/stylePackStore.js'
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
import { createStylesRouter } from '../../trpc/routers/styles.js'
import { registerStyleJobKinds, type StyleJobServices } from '../kinds/styleJobs.js'

const STYLES_SCOPE: JobScope = { kind: 'styles' }

function makePngBuffer(r: number, g: number, b: number, a = 255): Buffer {
  const png = new PNG({ width: 12, height: 12 })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = a
  }
  return PNG.sync.write(png)
}

function makePngDataUrl(r: number, g: number, b: number, a = 255): string {
  return toDataUrl(makePngBuffer(r, g, b, a).toString('base64'), 'image/png')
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

const tmpDirs: string[] = []

function makeTmpDir(prefix = 'pixelforge-style-jobs-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function writeStyleUpload(stylesRootDir: string, filename: string, buf: Buffer): string {
  const uploadsDir = getUploadsDirForScope(STYLES_SCOPE, { stylesRootDir })
  fs.mkdirSync(uploadsDir, { recursive: true })
  fs.writeFileSync(path.join(uploadsDir, filename), buf)
  return filename
}

function createHarness(services?: Partial<StyleJobServices>) {
  const tmp = makeTmpDir()
  const gamesRootDir = path.join(tmp, 'games')
  const stylesRootDir = path.join(tmp, 'styles')
  const styleStore = createStylePackStore(stylesRootDir, { seedStarters: false })
  const gameStore = createGameProjectStore(gamesRootDir, styleStore)
  const engine = createJobEngine({ gamesRootDir, stylesRootDir })
  const uploadOptions = { gamesRootDir, stylesRootDir }
  const defaultServices: Partial<StyleJobServices> = {
    scoreImageAgainstReferences: vi.fn(async ({ referenceBuffers }) =>
      referenceBuffers.length === 0
        ? { status: 'no_category_refs' as const, score: null, refCount: 0 }
        : { status: 'scored' as const, score: 82, refCount: referenceBuffers.length }
    ),
    ...services,
  }
  const kinds = registerStyleJobKinds(engine, {
    styleStore,
    findGamesReferencingStylePack: gameStore.findGamesReferencingStylePack,
    uploadOptions,
    services: defaultServices,
  })
  const stylesRouter = createStylesRouter({
    styleStore,
    findGamesReferencingStylePack: gameStore.findGamesReferencingStylePack,
    getStudioConfig: gameStore.getStudioConfig,
    updateStudioConfig: gameStore.updateStudioConfig,
    engine,
    kinds,
    uploadOptions,
  })
  const caller = createCallerFactory(router({ styles: stylesRouter }))({})
  return {
    tmp,
    gamesRootDir,
    stylesRootDir,
    styleStore,
    gameStore,
    engine,
    kinds,
    caller,
    uploadOptions,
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
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('styleJobs & stylesRouter — v2 tags, iterate loop, 7-slot benchmarks, locks & resume', () => {
  it('persists style jobs strictly under styles/_jobs/ and rejects game scope', async () => {
    const refineMock = vi.fn(async ({ pack }) => {
      getJobContext()?.recordCost(0.012)
      return {
        tags: [
          ...pack.tags,
          {
            id: 'tag_refined_ink',
            dimension: 'linework',
            label: '锐利青铜描边',
            promptEn: 'Refined crisp 2px ink contour with subtle cool tint',
            strength: 'dominant',
            locked: false,
            source: 'user',
          } as StyleTag,
        ],
        excludedContentTags: pack.excludedContentTags,
        estimatedCostUsd: 0.012,
      }
    })
    const h = createHarness({ refineStyleTagsWithInstruction: refineMock })

    const created = await h.caller.styles.create({ name: '青铜浮雕风格' })
    const started = await h.caller.styles.refine({
      stylePackId: created.id,
      instruction: '增强青铜描边锐度',
    })
    const finished = await h.engine.waitForJob(STYLES_SCOPE, started.jobId)

    expect(finished.state).toBe('succeeded')
    expect(finished.scope).toEqual({ kind: 'styles' })
    expect(finished.costUsd).toBe(0.012)

    const diskJobPath = path.join(h.stylesRootDir, '_jobs', `${started.jobId}.json`)
    expect(fs.existsSync(diskJobPath)).toBe(true)

    // `_jobs/` must never appear as a style pack in listStylePacks()
    const list = await h.caller.styles.list()
    expect(list.map((s) => s.id)).toEqual([created.id])

    const updated = await h.caller.styles.get({ id: created.id })
    expect(updated.tags.some((t) => t.id === 'tag_refined_ink')).toBe(true)

    // Starting a style job in a game scope is rejected
    await expect(
      h.engine.start(
        h.kinds.refine,
        { kind: 'game', gameId: 'some_game' },
        { stylePackId: created.id, instruction: 'test' }
      )
    ).rejects.toThrow(/全局风格作用域/)
  })

  it('enforces STYLE_STEPS gating on style.benchmark, style.iterate, and styles.lock', async () => {
    const benchMock = vi.fn(async ({ slot }) => ({
      imageDataUrl: makePngDataUrl(40, 120, 220, 0),
      costUsd: 0.04,
      interactionId: `int_${slot}`,
    }))
    const h = createHarness({ generateSingleBenchmarkImage: benchMock })

    const created = await h.caller.styles.create({ name: '门控验证风格' })

    // Locking before any benchmark exists fails with PRECONDITION_FAILED (StepNotReadyError)
    await expect(h.caller.styles.lock({ id: created.id, locked: true })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: expect.stringContaining('试样'),
    })

    // Clearing all tags makes `start` incomplete -> `style.benchmark` and `style.iterate` are gated out
    h.styleStore.updateStylePack(created.id, { tags: [] })
    await expect(
      h.engine.start(h.kinds.benchmark, STYLES_SCOPE, {
        stylePackId: created.id,
        slots: ['neutral_char'],
      })
    ).rejects.toBeInstanceOf(StepNotReadyError)
    await expect(
      h.caller.styles.iterate({
        stylePackId: created.id,
        categories: ['character'],
      })
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })

    // Restore valid tag -> benchmark succeeds -> lock unlocks and succeeds!
    h.styleStore.updateStylePack(created.id, {
      tags: [
        {
          id: 'tag_restore',
          dimension: 'medium',
          label: '赛璐璐手绘',
          promptEn: 'Clean hand-painted cel shading',
          strength: 'dominant',
          locked: false,
          source: 'user',
        },
      ],
    })
    const runRes = await h.caller.styles.runBenchmark({
      stylePackId: created.id,
      slots: ['neutral_char'],
      skipAudit: true,
    })
    const doneJob = await h.engine.waitForJob(STYLES_SCOPE, runRes.jobId)
    expect(doneJob.state).toBe('succeeded')

    const locked = await h.caller.styles.lock({ id: created.id, locked: true })
    expect(locked.status).toBe('locked')
    expect(locked.progress).toEqual({
      hasStart: true,
      hasIterated: false,
      hasBenchmark: true,
      hasPitch: false,
      isLocked: true,
    })

    const unlocked = await h.caller.styles.lock({ id: created.id, locked: false })
    expect(unlocked.status).toBe('draft')
    expect(unlocked.progress.isLocked).toBe(false)
  })

  it('runs category-focused & mixed style.iterate rounds with CSD trend deltas, failure surfacing, and locked-tag suggestion guards', async () => {
    let csdRound = 0
    const scoreMock = vi.fn(async ({ referenceBuffers }) => {
      if (referenceBuffers.length === 0) {
        return { status: 'no_category_refs' as const, score: null, refCount: 0 }
      }
      csdRound += 1
      if (csdRound <= 2) {
        return { status: 'scored' as const, score: 74, refCount: referenceBuffers.length }
      }
      return { status: 'scored' as const, score: 86, refCount: referenceBuffers.length }
    })

    const iterGenMock = vi.fn(async ({ category }) => ({
      imageDataUrl: makePngDataUrl(90, 140, 210, 0),
      costUsd: 0.034,
      interactionId: `int_iter_${category}`,
    }))

    const evalMock = vi.fn(async ({ pack }) => ({
      overallScore: 81,
      dimensionScores: SCORED_STYLE_DIMENSIONS.map((d) => ({
        dimension: d.id as StyleScoredDimensionId,
        score: d.id === 'linework' ? 72 : 85,
        gap: d.id === 'linework' ? '外轮廓偏粗' : '贴合良好',
      })),
      summary: '整体画风接近，建议将描边改为彩色选择性描边。',
      suggestions: [
        {
          id: 'sug_add_selout',
          action: 'add' as const,
          dimension: 'linework' as const,
          reason: '参考图使用了偏深色的彩色描边',
          proposedTag: {
            label: '彩色选择性描边',
            promptEn: 'selective color-tinted outline',
            strength: 'dominant' as const,
          },
          status: 'pending' as const,
        },
        {
          id: 'sug_edit_locked',
          action: 'update' as const,
          dimension: 'medium' as const,
          targetTagId: pack.tags[0]?.id,
          reason: '尝试改动已锁定标签',
          proposedTag: {
            label: '改写画法',
            promptEn: 'rewritten medium',
            strength: 'dominant' as const,
          },
          status: 'pending' as const,
        },
      ],
      estimatedCostUsd: 0.002,
    }))

    const h = createHarness({
      generateIterationSampleImage: iterGenMock,
      evaluateIterationRound: evalMock,
      scoreImageAgainstReferences: scoreMock,
    })

    const created = await h.caller.styles.create({
      name: '打磨验证风格',
      tags: createStarterHdAnimeTags(),
    })
    // Lock the first tag so we can verify suggestion protection
    const firstTagId = created.tags[0].id
    await h.caller.styles.update({
      id: created.id,
      tags: created.tags.map((t, idx) => (idx === 0 ? { ...t, locked: true } : t)),
    })

    // Upload a character reference image tagged explicitly as 'character'
    const upId = writeStyleUpload(h.stylesRootDir, 'upl_char_ref.png', makePngBuffer(10, 40, 80, 255))
    await h.caller.styles.uploadReference({
      id: created.id,
      uploadId: upId,
      label: '角色参考',
      category: 'character',
    })

    // Round 1: single-category focus ('character') -> generates 2 fixed control-variable samples
    const r1Start = await h.caller.styles.iterate({
      stylePackId: created.id,
      categories: ['character'],
    })
    const r1Done = await h.engine.waitForJob(STYLES_SCOPE, r1Start.jobId)
    expect(r1Done.state).toBe('succeeded')

    const viewAfterR1 = await h.caller.styles.get({ id: created.id })
    expect(viewAfterR1.iterations).toHaveLength(1)
    expect(viewAfterR1.iterations![0].samples).toHaveLength(2)
    expect(viewAfterR1.iterations![0].csdAvgScore).toBe(74)
    expect(viewAfterR1.iterations![0].csdDelta).toBeNull()
    expect(viewAfterR1.progress.hasIterated).toBe(true)

    // Accept valid suggestion -> adds new tag to pack
    const afterAccept = await h.caller.styles.decideSuggestion({
      id: created.id,
      roundId: viewAfterR1.iterations![0].id,
      suggestionId: 'sug_add_selout',
      decision: 'accepted',
    })
    expect(afterAccept.tags.some((t) => t.label === '彩色选择性描边')).toBe(true)
    expect(
      afterAccept.iterations![0].suggestions.find((s) => s.id === 'sug_add_selout')?.status
    ).toBe('accepted')

    // Attempting to accept a suggestion targeting a locked tag must be rejected!
    await expect(
      h.caller.styles.decideSuggestion({
        id: created.id,
        roundId: viewAfterR1.iterations![0].id,
        suggestionId: 'sug_edit_locked',
        decision: 'accepted',
      })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('已锁定'),
    })
    expect(afterAccept.tags.find((t) => t.id === firstTagId)?.locked).toBe(true)

    // Round 2: mixed categories ('character' + 'scene') -> 1 sample per category;
    // character gets CSD 86 (+12 delta vs 74), scene has no_category_refs
    const r2Start = await h.caller.styles.iterate({
      stylePackId: created.id,
      categories: ['character', 'scene'],
    })
    const r2Done = await h.engine.waitForJob(STYLES_SCOPE, r2Start.jobId)
    expect(r2Done.state).toBe('succeeded')

    const viewAfterR2 = await h.caller.styles.get({ id: created.id })
    expect(viewAfterR2.iterations).toHaveLength(2)
    const r2 = viewAfterR2.iterations![1]
    expect(r2.samples).toHaveLength(2)
    const charSample = r2.samples.find((s) => s.category === 'character')!
    const sceneSample = r2.samples.find((s) => s.category === 'scene')!
    expect(charSample.csdScore).toBe(86)
    expect(charSample.csdDelta).toBe(12)
    expect(sceneSample.csdStatus).toBe('no_category_refs')
    expect(r2.csdDelta).toBe(12)
  })

  it('enforces hierarchical conflict locks while allowing parallel distinct single-slot benchmarks', async () => {
    const refineGate = deferred<void>()
    const benchGate = deferred<void>()
    const startedSlots: string[] = []

    const h = createHarness({
      refineStyleTagsWithInstruction: async ({ pack }) => {
        await refineGate.promise
        return {
          tags: pack.tags,
          excludedContentTags: pack.excludedContentTags,
          estimatedCostUsd: 0.001,
        }
      },
      generateSingleBenchmarkImage: async ({ slot }) => {
        startedSlots.push(slot)
        await benchGate.promise
        return {
          imageDataUrl: makePngDataUrl(0, 255, 0, 255),
          costUsd: 0.04,
          interactionId: `int_${slot}`,
        }
      },
    })

    const created = await h.caller.styles.create({
      name: '层级锁测试风格',
      tags: createStarterHdAnimeTags(),
    })

    // 1. Active `style:<id>` lock blocks both multi-slot and single-slot `style:<id>/benchmarks*`
    const refineJob = await h.caller.styles.refine({
      stylePackId: created.id,
      instruction: '调整光影温度',
    })
    await expect(
      h.engine.start(h.kinds.benchmark, STYLES_SCOPE, {
        stylePackId: created.id,
        mode: 'character_pair',
      })
    ).rejects.toBeInstanceOf(JobLockConflictError)
    await expect(
      h.caller.styles.runBenchmark({
        stylePackId: created.id,
        slots: ['scene_tile'],
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    refineGate.resolve()
    await h.engine.waitForJob(STYLES_SCOPE, refineJob.jobId)

    // 2. Active multi-slot `style:<id>/benchmarks` blocks single-slot `style:<id>/benchmarks/prop_item`
    const multiBench = await h.caller.styles.runBenchmark({
      stylePackId: created.id,
      slots: ['scene_tile', 'prop_item'],
      skipAudit: true,
    })
    await expect(
      h.caller.styles.runBenchmark({
        stylePackId: created.id,
        slots: ['prop_item'],
        skipAudit: true,
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    benchGate.resolve()
    await h.engine.waitForJob(STYLES_SCOPE, multiBench.jobId)

    // 3. Two distinct single-slot benchmarks (`scene_tile` and `icon_item`) run concurrently without conflict
    const slotGate = deferred<void>()
    const h2 = createHarness({
      generateSingleBenchmarkImage: async ({ slot }) => {
        await slotGate.promise
        return {
          imageDataUrl: makePngDataUrl(10, 20, 30, 0),
          costUsd: 0.04,
          interactionId: `int_concurrent_${slot}`,
        }
      },
    })
    const pack2 = await h2.caller.styles.create({
      name: '并发单槽风格',
      tags: createStarterHdAnimeTags(),
    })
    const jobA = await h2.caller.styles.runBenchmark({
      stylePackId: pack2.id,
      slots: ['scene_tile'],
      skipAudit: true,
    })
    const jobB = await h2.caller.styles.runBenchmark({
      stylePackId: pack2.id,
      slots: ['icon_item'],
      skipAudit: true,
    })
    expect(jobA.job.locks).toEqual([`style:${pack2.id}/benchmarks/scene_tile`])
    expect(jobB.job.locks).toEqual([`style:${pack2.id}/benchmarks/icon_item`])

    await expect(
      h2.caller.styles.runBenchmark({
        stylePackId: pack2.id,
        slots: ['scene_tile'],
        skipAudit: true,
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    slotGate.resolve()
    const [doneA, doneB] = await Promise.all([
      h2.engine.waitForJob(STYLES_SCOPE, jobA.jobId),
      h2.engine.waitForJob(STYLES_SCOPE, jobB.jobId),
    ])
    expect(doneA.state).toBe('succeeded')
    expect(doneB.state).toBe('succeeded')
  })

  it('persists succeeded slots immediately on 7-panel partial failure and retries ONLY failed slots via narrowToItems', async () => {
    const callOrder: StyleBenchmarkSlot[] = []
    const receivedAnchors: Partial<Record<StyleBenchmarkSlot, string | null | undefined>> = {}
    let shouldFailTail = true

    const neutralUrl = makePngDataUrl(0, 255, 0, 255)
    const sceneUrl = makePngDataUrl(255, 0, 255, 255)
    const propUrl = makePngDataUrl(0, 0, 0, 0)
    const uiUrl = makePngDataUrl(0, 255, 255, 255)

    const auditMock = vi.fn(async ({ samples }) => ({
      audit: {
        styleConsistencyScore: 91,
        antiBleedScore: 95,
        passed: true,
        summary: `已核验 ${samples.length} 张风格试样，风格高度一致。`,
        leakedElements: [],
        suggestions: [],
      } as StyleBenchmarkQA,
      estimatedCostUsd: 0.001,
    }))

    const h = createHarness({
      generateSingleBenchmarkImage: async ({ slot, styleAnchorDataUrl }) => {
        callOrder.push(slot)
        receivedAnchors[slot] = styleAnchorDataUrl
        if (slot === 'neutral_char') {
          return { imageDataUrl: neutralUrl, costUsd: 0.04, interactionId: 'int_neutral' }
        }
        if (slot === 'scene_tile') {
          return { imageDataUrl: sceneUrl, costUsd: 0.04, interactionId: 'int_scene' }
        }
        if (shouldFailTail && (slot === 'icon_item' || slot === 'ui_frame')) {
          throw new Error(`模拟槽位 ${slot} 临时故障`)
        }
        return {
          imageDataUrl: slot === 'ui_frame' ? uiUrl : propUrl,
          costUsd: 0.04,
          interactionId: `int_${slot}`,
        }
      },
      auditStyleBenchmarks: auditMock,
    })

    const created = await h.caller.styles.create({
      name: '七槽试样部分失败风格',
      tags: createStarterHdAnimeTags(),
    })
    const firstRun = await h.caller.styles.runBenchmark({
      stylePackId: created.id,
      mode: 'full_7_panel',
    })
    const firstDone = await h.engine.waitForJob(STYLES_SCOPE, firstRun.jobId)

    expect(firstDone.state).toBe('partial')
    expect(callOrder[0]).toBe('neutral_char')
    expect(receivedAnchors.scene_tile).toBe(neutralUrl)
    expect(firstDone.items.find((i) => i.key === 'neutral_char')?.state).toBe('succeeded')
    expect(firstDone.items.find((i) => i.key === 'portrait')?.state).toBe('succeeded')
    expect(firstDone.items.find((i) => i.key === 'icon_item')?.state).toBe('failed')
    expect(firstDone.items.find((i) => i.key === 'ui_frame')?.state).toBe('failed')

    const partialView = await h.caller.styles.get({ id: created.id })
    expect(partialView.benchmarks.neutral_char?.chromaSource).toBe('#00FF00')
    expect(partialView.benchmarks.scene_tile?.chromaSource).toBe('#FF00FF')
    expect(partialView.benchmarks.icon_item).toBeUndefined()
    expect(partialView.benchmarks.ui_frame).toBeUndefined()

    // Retry partial job -> narrowToItems schedules ONLY icon_item & ui_frame!
    callOrder.length = 0
    shouldFailTail = false
    const retryStarted = await h.engine.retry(STYLES_SCOPE, firstRun.jobId)
    const retryDone = await h.engine.waitForJob(STYLES_SCOPE, retryStarted.id)

    expect(retryDone.state).toBe('succeeded')
    expect(retryDone.retryOf).toBe(firstRun.jobId)
    expect(callOrder.sort()).toEqual(['icon_item', 'ui_frame'])
    expect(receivedAnchors.icon_item).toBe(neutralUrl)
    expect(receivedAnchors.ui_frame).toBe(neutralUrl)

    const finalView = await h.caller.styles.get({ id: created.id })
    expect(finalView.benchmarks.neutral_char?.versionId).toBe(
      partialView.benchmarks.neutral_char?.versionId
    )
    expect(finalView.benchmarks.icon_item?.chromaSource).toBe('transparent')
    expect(finalView.benchmarks.ui_frame?.chromaSource).toBe('#00FFFF')
    expect(finalView.lastAudit?.passed).toBe(true)
    expect(finalView.lastAudit?.csdScores).toBeTruthy()
    expect(auditMock).toHaveBeenCalled()
  })

  it('resumes interrupted benchmark interaction at $0 via recorded interactionId and cancels remote interactions cleanly', async () => {
    const tmp = makeTmpDir()
    const gamesRootDir = path.join(tmp, 'games')
    const stylesRootDir = path.join(tmp, 'styles')
    const styleStore = createStylePackStore(stylesRootDir, { seedStarters: false })
    const gameStore = createGameProjectStore(gamesRootDir, styleStore)

    const pack = styleStore.createStylePack({
      name: '续传与取消风格',
      tags: createStarterHdAnimeTags(),
    })
    const resumedPngB64 = makePngBuffer(0, 255, 0, 255).toString('base64')

    const createSpy = vi.fn(async () => ({
      id: 'int_should_not_be_created',
      status: 'completed',
      output_image: { data: resumedPngB64, mime_type: 'image/png' },
    }))
    const getSpy = vi.fn(async (id: string) => ({
      id,
      status: 'completed',
      output_image: { data: resumedPngB64, mime_type: 'image/png' },
    }))
    const cancelSpy = vi.fn(async () => ({ status: 'cancelled' }))

    mockSdkState.client = {
      interactions: {
        create: createSpy,
        get: getSpy,
        cancel: cancelSpy,
      },
    }

    const jobsDir = path.join(stylesRootDir, '_jobs')
    fs.mkdirSync(jobsDir, { recursive: true })
    const now = new Date().toISOString()
    const interruptedRecord: JobRecord = {
      id: 'style_benchmark_prev_01',
      kind: 'style.benchmark',
      scope: STYLES_SCOPE,
      title: `生成风格试样（小人 · 中立标杆）：${pack.name}`,
      target: { workshop: 'style', assetId: pack.id, step: 'benchmark' },
      input: {
        stylePackId: pack.id,
        slots: ['neutral_char'],
        skipAudit: true,
        imageSize: '1K',
      },
      locks: [`style:${pack.id}/benchmarks/neutral_char`],
      state: 'running',
      items: [
        {
          key: 'neutral_char',
          label: '小人 · 中立标杆',
          state: 'running',
          costUsd: 0,
          interactions: { 'benchmark-image': 'int_bench_resume_001' },
          cancellable: true,
        },
      ],
      costUsd: 0,
      retryable: true,
      hidden: false,
      createdAt: now,
      updatedAt: now,
    }
    fs.writeFileSync(
      path.join(jobsDir, `${interruptedRecord.id}.json`),
      JSON.stringify(interruptedRecord, null, 2),
      'utf8'
    )

    const engine = createJobEngine({ gamesRootDir, stylesRootDir })
    registerStyleJobKinds(engine, {
      styleStore,
      findGamesReferencingStylePack: gameStore.findGamesReferencingStylePack,
    })

    const recovered = engine.recoverInterruptedOnStartup()
    expect(recovered.recoveredJobIds).toContain(interruptedRecord.id)

    const resumedJob = await engine.retry(STYLES_SCOPE, interruptedRecord.id)
    const finishedResume = await engine.waitForJob(STYLES_SCOPE, resumedJob.id)

    expect(finishedResume.state).toBe('succeeded')
    // Interrupted job had $0 billed prior to crash, so resumed completion bills ONCE (never created twice)
    expect(finishedResume.costUsd).toBeGreaterThan(0.03)
    expect(finishedResume.costUsd).toBeLessThan(0.1)
    expect(billingStore.hasInteraction('int_bench_resume_001')).toBe(true)
    expect(getSpy).toHaveBeenCalledWith('int_bench_resume_001', null, expect.anything())
    expect(createSpy).not.toHaveBeenCalled()

    const viewAfterResume = styleStore.getView(pack.id)!
    expect(viewAfterResume.benchmarks.neutral_char?.chromaSource).toBe('#00FF00')

    const submitSeen = deferred<void>()
    const cancelCreateSpy = vi.fn(async () => {
      submitSeen.resolve()
      return { id: 'int_bench_cancel_002', status: 'in_progress' }
    })
    const cancelGetSpy = vi.fn(async (id: string) => ({ id, status: 'in_progress' }))
    const remoteCancelSpy = vi.fn(async () => ({ status: 'cancelled' }))
    mockSdkState.client = {
      interactions: {
        create: cancelCreateSpy,
        get: cancelGetSpy,
        cancel: remoteCancelSpy,
      },
    }

    const activeJob = await engine.start(
      engine.getRegisteredKind('style.benchmark')!,
      STYLES_SCOPE,
      { stylePackId: pack.id, slots: ['scene_tile'], skipAudit: true }
    )
    await submitSeen.promise
    await new Promise((resolve) => setTimeout(resolve, 30))

    const cancelled = engine.cancel(STYLES_SCOPE, activeJob.id)
    expect(cancelled?.state).toBe('cancelled')
    await engine.waitForJob(STYLES_SCOPE, activeJob.id)

    expect(remoteCancelSpy).toHaveBeenCalledWith('int_bench_cancel_002', null, expect.anything())
    expect(styleStore.getView(pack.id)?.benchmarks.scene_tile).toBeUndefined()
  })

  it('runs style.extract with auto category guess, updateReferenceCategory, versionStore star/switch/delete & inheritance guards', async () => {
    const extractMock = vi.fn(async (): Promise<StyleExtractResult> => ({
      suggestedName: '翠玉像素提取风格',
      techSpecs: {
        ...DEFAULT_STYLE_TECH_SPECS,
        artRoute: 'pixel',
        portraitRoute: 'hd_illustration',
        sourceRenderMode: 'native_pixel',
        defaultSpriteSize: 96,
        tileUnitPx: 32,
      },
      tags: createStarterPixelHd2dTags(),
      excludedContentTags: ['金色马尾', '红色斗篷'],
      referenceCategories: [{ refIndex: 0, category: 'scene' }],
      estimatedCostUsd: 0.002,
    }))
    const h = createHarness({ extractStyleFromReferences: extractMock })

    const refBuf1 = makePngBuffer(20, 180, 90, 255)
    const uploadId1 = writeStyleUpload(h.stylesRootDir, 'upl_extract_ref_1.png', refBuf1)

    // 1. Extract without stylePackId -> creates new draft pack and persists AI-guessed category
    const extractRes = await h.caller.styles.extract({
      uploadIds: [uploadId1],
      note: '保留细腻像素色阶',
    })
    const extractDone = await h.engine.waitForJob(STYLES_SCOPE, extractRes.jobId)
    expect(extractDone.state).toBe('succeeded')
    const newPackId = extractDone.items[0].versionId!
    expect(newPackId).toBeTruthy()

    const extractedView = await h.caller.styles.get({ id: newPackId })
    expect(extractedView.name).toBe('翠玉像素提取风格')
    expect(extractedView.techSpecs.artRoute).toBe('pixel')
    expect(extractedView.techSpecs.portraitRoute).toBe('hd_illustration')
    expect(extractedView.excludedContentTags).toEqual(['金色马尾', '红色斗篷'])
    expect(extractedView.references).toHaveLength(1)
    expect(extractedView.references[0].category).toBe('scene')

    // Manual category update persists
    const recategorized = await h.caller.styles.updateReferenceCategory({
      id: newPackId,
      refId: extractedView.references[0].refId,
      category: 'portrait',
    })
    expect(recategorized.references[0].category).toBe('portrait')

    // 2. Upload & remove an extra reference via stylesRouter
    const uploadId2 = writeStyleUpload(
      h.stylesRootDir,
      'upl_manual_ref_2.png',
      makePngBuffer(80, 90, 220, 255)
    )
    const uploaded = await h.caller.styles.uploadReference({
      id: newPackId,
      uploadId: uploadId2,
      label: '手绘参考补充',
      category: 'icon',
    })
    expect(uploaded.reference.label).toBe('手绘参考补充')
    expect(uploaded.reference.category).toBe('icon')
    expect(uploaded.view.references).toHaveLength(2)
    expect(fs.existsSync(path.join(h.stylesRootDir, '_uploads', uploadId2))).toBe(false)

    const afterRefRemoved = await h.caller.styles.removeReference({
      id: newPackId,
      refId: uploaded.reference.refId,
    })
    expect(afterRefRemoved.references).toHaveLength(1)

    // 3. Version switch / star / delete protection on benchmark:<slot>
    const v1 = h.styleStore.saveBenchmarkVersion(newPackId, {
      slot: 'neutral_char',
      pngBuffer: makePngBuffer(0, 255, 0, 255),
      labelZh: '标杆 v1',
      prompt: 'p1',
    })
    const v2 = h.styleStore.saveBenchmarkVersion(newPackId, {
      slot: 'neutral_char',
      pngBuffer: makePngBuffer(0, 0, 0, 0),
      labelZh: '标杆 v2',
      prompt: 'p2',
    })
    expect(
      v2.view.versions.filter((v) => v.slot === styleBenchmarkSlot('neutral_char'))
    ).toHaveLength(2)

    await expect(
      h.caller.styles.deleteVersion({ id: newPackId, versionId: v2.version.id })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    const activatedV1 = await h.caller.styles.activateVersion({
      id: newPackId,
      versionId: v1.version.id,
    })
    expect(activatedV1.benchmarks.neutral_char?.versionId).toBe(v1.version.id)
    expect(activatedV1.benchmarks.neutral_char?.chromaSource).toBe('#00FF00')

    const starredV2 = await h.caller.styles.starVersion({
      id: newPackId,
      versionId: v2.version.id,
      starred: true,
    })
    expect(starredV2.versions.find((v) => v.id === v2.version.id)?.starred).toBe(true)

    await expect(
      h.caller.styles.deleteVersion({ id: newPackId, versionId: v2.version.id })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    await h.caller.styles.starVersion({
      id: newPackId,
      versionId: v2.version.id,
      starred: false,
    })
    const afterDelV2 = await h.caller.styles.deleteVersion({
      id: newPackId,
      versionId: v2.version.id,
    })
    expect(afterDelV2.versions.map((v) => v.id)).toEqual([v1.version.id])

    // 4. Inheritance derivation, chassis lock, game binding delete protection, clone & detach via router
    const child = await h.caller.styles.derive({
      parentId: newPackId,
      name: '暗夜衍生版',
      overrides: {
        tags: {
          added: [
            {
              id: 'tag_child_mood',
              dimension: 'mood',
              label: '幽暗月夜',
              promptEn: 'moonlit nocturnal dark atmosphere',
              strength: 'dominant',
              locked: false,
              source: 'user',
            },
          ],
        },
      },
    })
    expect(child.parentStylePackId).toBe(newPackId)
    expect(child.isChassisLocked).toBe(true)

    // Parent now has child -> cannot switch artRoute or delete
    await expect(
      h.caller.styles.update({
        id: newPackId,
        techSpecs: { ...extractedView.techSpecs, artRoute: 'hd_2d' },
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(h.caller.styles.delete({ id: newPackId })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })

    // Detach child & clone parent
    const detached = await h.caller.styles.detach({ id: child.id })
    expect(detached.parentStylePackId).toBeNull()
    expect(detached.benchmarks.neutral_char?.ownerStylePackId).toBe(child.id)

    const cloned = await h.caller.styles.clone({ sourceId: newPackId, name: '独立克隆版' })
    expect(cloned.parentStylePackId).toBeNull()
    expect(cloned.references).toHaveLength(1)

    // Bind a game to newPackId -> delete protection activates
    const game = h.gameStore.createGameProject({ name: '绑定测试游戏', stylePackId: newPackId })
    await expect(h.caller.styles.delete({ id: newPackId })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('绑定测试游戏'),
    })

    // Delete game -> parent can now be deleted cleanly
    expect(h.gameStore.deleteGameProject(game.id)).toBe(true)
    const deleted = await h.caller.styles.delete({ id: newPackId })
    expect(deleted).toEqual({ ok: true, deletedId: newPackId })
  })
})
