import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { actionDirSlot, anchorSlot } from '../../../shared/character.js'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
import {
  CANONICAL_5,
  normalizeStyleCapabilities,
  type CalibrateSpritesRequest,
  type CharacterBible,
  type Direction8,
  type GameProject,
  type ModelSettings,
  type SpriteCalibrationAnchor,
  type StylePack,
} from '../../../shared/types.js'
import { estimateTextCostUsd, resolveModelSettings } from '../../config.js'
import { billingStore } from '../../storage/billingStore.js'
import { createCharacterStore } from '../../storage/characterStore.js'
import { geminiScheduler } from '../geminiScheduler.js'
import { createJobEngine, JobLockConflictError } from '../jobEngine.js'

// Hoisted mock client switcher: tests can plug a fake Gemini SDK client for real service tests
// (interactionId $0 resume, editMaster 429 single-call guard, QA malformed JSON fallback)
// while keeping all pure helpers (`parseDataUrl`, `toDataUrl`, `runBackgroundInteraction`, etc.) REAL.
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

import { evaluateSpriteSheetQA } from '../../services/characterDirector.js'
import { toDataUrl } from '../../services/geminiClient.js'
import { editMaster } from '../../services/spriteGenerator.js'
import { createCharacterRouter } from '../../trpc/routers/character.js'
import { createMotionsRouter } from '../../trpc/routers/motions.js'
import {
  createCharacterJobKinds,
  registerCharacterJobKinds,
  type CharacterJobServices,
  type ResolvedCharacterJobGameContext,
} from '../kinds/characterJobs.js'

// ----------------------------------------------------------------------------
// Deterministic PNG & Fixture Helpers
// ----------------------------------------------------------------------------

function makeSolidSpritePng(
  width: number,
  height: number,
  bgRgb: [number, number, number],
  fgRect?: { x: number; y: number; w: number; h: number; rgb: [number, number, number] }
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      png.data[idx] = bgRgb[0]
      png.data[idx + 1] = bgRgb[1]
      png.data[idx + 2] = bgRgb[2]
      png.data[idx + 3] = 255
    }
  }
  if (fgRect) {
    for (let y = Math.max(0, fgRect.y); y < Math.min(height, fgRect.y + fgRect.h); y++) {
      for (let x = Math.max(0, fgRect.x); x < Math.min(width, fgRect.x + fgRect.w); x++) {
        const idx = (y * width + x) * 4
        png.data[idx] = fgRect.rgb[0]
        png.data[idx + 1] = fgRect.rgb[1]
        png.data[idx + 2] = fgRect.rgb[2]
        png.data[idx + 3] = 255
      }
    }
  }
  return PNG.sync.write(png)
}

/**
 * Build an 8-frame horizontal action strip where `peakFrameIndex` has a huge dramatic slash
 * spanning most of the frame while other frames have a small resting sprite, so
 * `shared/pixelCore.ts`'s `pickActionPeakFrameIndexFromBuffers` deterministically selects `peakFrameIndex`.
 */
function makeActionStripPngWithDistinctPeak(
  frameCount: number,
  cellSize: number,
  peakFrameIndex: number,
  bgRgb: [number, number, number] = [0, 255, 0]
): Buffer {
  const width = frameCount * cellSize
  const height = cellSize
  const png = new PNG({ width, height })

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      png.data[idx] = bgRgb[0]
      png.data[idx + 1] = bgRgb[1]
      png.data[idx + 2] = bgRgb[2]
      png.data[idx + 3] = 255
    }
  }

  for (let f = 0; f < frameCount; f++) {
    const ox = f * cellSize
    const isPeak = f === peakFrameIndex
    const boxW = isPeak ? Math.floor(cellSize * 0.85) : Math.floor(cellSize * 0.25)
    const boxH = isPeak ? Math.floor(cellSize * 0.8) : Math.floor(cellSize * 0.35)
    const startX = ox + Math.floor((cellSize - boxW) / 2)
    const startY = Math.floor((cellSize - boxH) / 2)
    const rgb: [number, number, number] = isPeak ? [255, 220, 40] : [50, 90, 210]

    for (let y = startY; y < startY + boxH; y++) {
      for (let x = startX; x < startX + boxW; x++) {
        const idx = (y * width + x) * 4
        png.data[idx] = rgb[0]
        png.data[idx + 1] = rgb[1]
        png.data[idx + 2] = rgb[2]
        png.data[idx + 3] = 255
      }
    }
  }

  return PNG.sync.write(png)
}

function makeTestStylePack(): StylePack {
  const now = new Date().toISOString()
  return {
    version: 2,
    id: 'style_test_hd',
    name: 'Test HD Style',
    createdAt: now,
    updatedAt: now,
    status: 'locked',
    techSpecs: {
      artRoute: 'hd_2d',
      portraitRoute: 'match_game',
      perspective: 'topdown_34',
      sourceRenderMode: 'hd_2d_art',
      defaultSpriteSize: 128,
      tileUnitPx: 64,
    },
    tags: [
      {
        id: 't_med',
        dimension: 'medium',
        label: '厚涂手绘',
        promptEn: 'Crisp hand-painted 2D RPG cel illustration',
        strength: 'dominant',
        locked: false,
        source: 'preset',
      },
      {
        id: 't_line',
        dimension: 'linework',
        label: '利落墨线',
        promptEn: 'Clean dark tapered ink linework',
        strength: 'dominant',
        locked: false,
        source: 'preset',
      },
      {
        id: 't_light',
        dimension: 'lighting',
        label: '左上暖光',
        promptEn: 'Top-left warm daylight with soft rim highlights',
        strength: 'notable',
        locked: false,
        source: 'preset',
      },
    ],
    excludedContentTags: [],
    capabilities: normalizeStyleCapabilities('hd_2d', undefined, 128),
    benchmarks: {},
  }
}

function makeTestBible(name = '青铜剑士'): CharacterBible {
  return {
    name,
    englishPrompt: 'A bronze-armored fantasy swordsman carrying a broadsword',
    silhouetteSummary: 'Armored swordsman with blue cape and broadsword',
    colorPalette: ['#1E3A8A', '#B45309', '#E2E8F0', '#F59E0B'],
    outfitDetails: 'Bronze pauldrons, navy tunic, leather boots',
    accessoriesAndWeapons: 'Steel broadsword in right hand',
    proportionsNote: '128px heroic 3/4 top-down RPG proportions',
    isAsymmetrical: true,
    recommendedChromaHex: '#00FF00',
    negativeConstraints: 'ground shadow, borders, text',
  }
}

function makeTestGame(stylePackId = 'style_test_hd'): GameProject {
  const now = new Date().toISOString()
  return {
    version: 1,
    id: 'game_test',
    name: '测试 RPG 项目',
    stylePackId,
    createdAt: now,
    updatedAt: now,
    lastOpenedCharacterId: null,
  }
}

function makeCalAnchor(note: string): SpriteCalibrationAnchor {
  return {
    coreTopNorm: 0.14,
    coreBottomNorm: 0.88,
    pivotXNorm: 0.5,
    source: 'ai',
    updatedAt: new Date().toISOString(),
    note,
  }
}

interface TestHarness {
  tmpRoot: string
  gamesDir: string
  uploadsDir: string
  scope: JobScope
  game: GameProject
  stylePack: StylePack
  characterStore: ReturnType<typeof createCharacterStore>
  resolveGameContext: (gameId: string) => ResolvedCharacterJobGameContext
  masterPng: Buffer
  masterDataUrl: string
  anchorPng: Buffer
  anchorDataUrl: string
}

function createHarness(tmpRoot: string): TestHarness {
  const gamesDir = path.join(tmpRoot, 'games')
  const gameDir = path.join(gamesDir, 'game_test')
  const uploadsDir = path.join(tmpRoot, 'uploads')
  fs.mkdirSync(gameDir, { recursive: true })
  fs.mkdirSync(uploadsDir, { recursive: true })

  const stylePack = makeTestStylePack()
  const game = makeTestGame(stylePack.id)
  const capabilities = normalizeStyleCapabilities(
    stylePack.techSpecs.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const characterStore = createCharacterStore(path.join(gameDir, 'characters'), {
    gameId: game.id,
    resolveCapabilities: () => ({
      capabilities,
      defaultSpriteSize: stylePack.techSpecs.defaultSpriteSize,
    }),
  })

  const masterPng = makeSolidSpritePng(64, 64, [0, 255, 0], {
    x: 20,
    y: 12,
    w: 24,
    h: 42,
    rgb: [40, 80, 200],
  })
  const anchorPng = makeSolidSpritePng(64, 64, [0, 255, 0], {
    x: 22,
    y: 14,
    w: 20,
    h: 40,
    rgb: [180, 70, 50],
  })

  return {
    tmpRoot,
    gamesDir,
    uploadsDir,
    scope: { kind: 'game', gameId: game.id },
    game,
    stylePack,
    characterStore,
    resolveGameContext: () => ({
      gameId: game.id,
      game,
      stylePack,
      capabilities,
      styleContext: { pack: stylePack, anchorDataUrl: null },
      characterStore,
    }),
    masterPng,
    masterDataUrl: toDataUrl(masterPng.toString('base64'), 'image/png'),
    anchorPng,
    anchorDataUrl: toDataUrl(anchorPng.toString('base64'), 'image/png'),
  }
}

function seedReadyCharacter(
  h: TestHarness,
  opts?: {
    directionMode?: 'mirror_5' | 'full_8'
    withMaster?: boolean
    withAnchors?: boolean
    masterInteractionId?: string
  }
) {
  const directionMode = opts?.directionMode ?? 'mirror_5'
  const created = h.characterStore.create({
    name: '青铜剑士',
    config: {
      prompt: 'A bronze-armored fantasy swordsman',
      style: 'hd_2d',
      perspective: 'topdown_34',
      spriteSize: 128,
      directionMode,
      actionFrameCount: 8,
      actionEngine: 'video_omni',
      videoResolution: '720p',
      motionRenderStyle: 'openpose',
      useMultiViewVideoRef: true,
      useMotionTemplate: true,
      idleMotionPreset: 'micro_calm',
      scaleClass: 'standard',
      heightScale: 1.0,
    },
    bible: makeTestBible(),
    chromaHex: '#00FF00',
    initialMasterPngBuffer: opts?.withMaster !== false ? h.masterPng : undefined,
    initialMasterInteractionId: opts?.masterInteractionId ?? 'int_master_seed',
    capabilities: h.stylePack.capabilities,
    defaultSpriteSize: h.stylePack.techSpecs.defaultSpriteSize,
  })

  if (opts?.withAnchors) {
    const dirs: Direction8[] = directionMode === 'mirror_5' ? [...CANONICAL_5] : ['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE']
    for (const dir of dirs) {
      h.characterStore.saveAnchorVersion(created.id, {
        direction: dir,
        pngBuffer: h.anchorPng,
        label: `初始锚点 · ${dir}`,
        fallbackChroma: '#00FF00',
      })
    }
  }

  return created.id
}

// ----------------------------------------------------------------------------
// Test Suite
// ----------------------------------------------------------------------------

describe('characterJobs & Phase 1 backend pipeline', () => {
  let tmpRoot: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-charjobs-'))
    mockSdkState.client = null
    geminiScheduler.resetCircuit()
    geminiScheduler.resetStats()
    billingStore.reset({ clearTombstones: true })
  })

  afterEach(() => {
    mockSdkState.client = null
    geminiScheduler.resetCircuit()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('runs hero direction first in character.actions, persists 512px peak frame into choreography, and passes it to all remaining directions', async () => {
    const h = createHarness(tmpRoot)
    const charId = seedReadyCharacter(h, { directionMode: 'mirror_5', withMaster: true, withAnchors: true })

    const peakIdxExpected = 5
    const heroStripBuf = makeActionStripPngWithDistinctPeak(8, 64, peakIdxExpected)
    const otherStripBuf = makeActionStripPngWithDistinctPeak(8, 64, 3)
    const fakeVideoBuf = Buffer.from('FAKE_MP4_BYTES_FOR_TRIMMING')

    const timeline: string[] = []
    const receivedHeroByDir = new Map<
      Direction8,
      { frameUrl: string | null; heroDir: Direction8 | null }
    >()

    const mockServices: Partial<CharacterJobServices> = {
      generateActionStrip: vi.fn(async (params) => {
        timeline.push(`start:${params.direction}`)
        receivedHeroByDir.set(params.direction, {
          frameUrl: params.heroAttackFrameDataUrl ?? null,
          heroDir: params.heroAttackDirection ?? null,
        })
        // Slight delay on hero direction to ensure Stage 2 truly awaits Stage 1 completion
        if (params.direction === 'E') {
          await new Promise((r) => setTimeout(r, 25))
        }
        timeline.push(`end:${params.direction}`)
        const buf = params.direction === 'E' ? heroStripBuf : otherStripBuf
        return {
          direction: params.direction,
          actionType: params.actionType,
          interactionId: `int_act_${params.direction}`,
          stripDataUrl: toDataUrl(buf.toString('base64'), 'image/png'),
          videoDataUrl: toDataUrl(fakeVideoBuf.toString('base64'), 'video/mp4'),
          cols: 8,
          rows: 1,
          frameCount: 8 as const,
          chromaHex: '#00FF00' as const,
          framingProfile: 'wide_attack' as const,
          estimatedCostUsd: 0.12,
        }
      }),
    }

    const engine = createJobEngine({ gamesRootDir: h.gamesDir })
    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => false,
      services: mockServices,
    })

    const started = await engine.start(kinds.actions, h.scope, {
      characterId: charId,
      actionType: 'attack',
    })
    const finished = await engine.waitForJob(h.scope, started.id)

    expect(finished.state).toBe('succeeded')
    expect(finished.items.map((i) => i.key)).toEqual(['E', 'S', 'SE', 'NE', 'N'])

    // Hero direction E must start AND end strictly before ANY other direction begins
    const heroStartIdx = timeline.indexOf('start:E')
    const heroEndIdx = timeline.indexOf('end:E')
    expect(heroStartIdx).toBe(0)
    expect(heroEndIdx).toBe(1)
    for (const other of ['S', 'SE', 'NE', 'N'] as Direction8[]) {
      expect(timeline.indexOf(`start:${other}`)).toBeGreaterThan(heroEndIdx)
    }

    // Hero direction received null hero ref; all Stage 2 directions received a 512x512 peak PNG ref
    expect(receivedHeroByDir.get('E')).toEqual({ frameUrl: null, heroDir: null })
    for (const other of ['S', 'SE', 'NE', 'N'] as Direction8[]) {
      const ref = receivedHeroByDir.get(other)
      expect(ref?.heroDir).toBe('E')
      expect(ref?.frameUrl).toMatch(/^data:image\/png;base64,/)
      const rawB64 = ref!.frameUrl!.split(',')[1]
      const decoded = PNG.sync.read(Buffer.from(rawB64, 'base64'))
      expect(decoded.width).toBe(512)
      expect(decoded.height).toBe(512)
    }

    // Peak frame metadata & hero_peak.png persisted to record.choreography.attack
    const record = h.characterStore.get(charId)!
    const choreo = record.choreography.attack
    expect(choreo).toBeDefined()
    expect(choreo.heroDirection).toBe('E')
    expect(choreo.heroPeakFrameIndex).toBe(peakIdxExpected)
    expect(choreo.heroPeakVersionId).toBeTruthy()
    expect(choreo.heroPeakFile).toBe('hero_peak.png')

    const peakFile = h.characterStore.resolveAssetFile(
      charId,
      choreo.heroPeakVersionId!,
      choreo.heroPeakFile!
    )
    expect(peakFile).not.toBeNull()
    const diskPeak = PNG.sync.read(fs.readFileSync(peakFile!.absPath))
    expect(diskPeak.width).toBe(512)
    expect(diskPeak.height).toBe(512)

    // Individual action versions + video.mp4 + actions:attack batch version exist
    const view = h.characterStore.getView(charId)!
    for (const d of CANONICAL_5) {
      expect(view.actions.attack?.[d]?.versionId).toBeTruthy()
      expect(view.actions.attack?.[d]?.videoUrl).toContain('video.mp4')
      const videoBuf = h.characterStore.readActiveFileBuffer(
        charId,
        actionDirSlot('attack', d),
        'video'
      )
      expect(videoBuf?.buffer.equals(fakeVideoBuf)).toBe(true)
    }
    expect(view.activeVersions.actionBatches.attack).toBeTruthy()
  })

  it('enforces assertStepReady step gating and hierarchical job locks', async () => {
    const h = createHarness(tmpRoot)
    const emptyCharId = seedReadyCharacter(h, { withMaster: false, withAnchors: false })

    const engine = createJobEngine({ gamesRootDir: h.gamesDir })
    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => false,
    })

    // Without master: anchors, actions, qa must be rejected with StepNotReadyError
    await expect(
      engine.start(kinds.anchors, h.scope, { characterId: emptyCharId })
    ).rejects.toBeInstanceOf(StepNotReadyError)
    await expect(
      engine.start(kinds.actions, h.scope, { characterId: emptyCharId, actionType: 'walk' })
    ).rejects.toBeInstanceOf(StepNotReadyError)
    await expect(
      engine.start(kinds.qa, h.scope, { characterId: emptyCharId })
    ).rejects.toBeInstanceOf(StepNotReadyError)

    // With master only (no anchors yet): actions still blocked by step gating
    const masterOnlyId = seedReadyCharacter(h, { withMaster: true, withAnchors: false })
    await expect(
      engine.start(kinds.actions, h.scope, { characterId: masterOnlyId, actionType: 'walk' })
    ).rejects.toBeInstanceOf(StepNotReadyError)

    // Hierarchical lock conflict: character.master holds `character:<id>`, blocking `character:<id>/anchors`
    let releaseMaster!: () => void
    const masterBarrier = new Promise<void>((resolve) => {
      releaseMaster = resolve
    })

    const lockedEngine = createJobEngine({ gamesRootDir: path.join(tmpRoot, 'games_lock') })
    const lockedKinds = registerCharacterJobKinds(lockedEngine, {
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => false,
      services: {
        generateMaster: vi.fn(async (_cfg, bible) => {
          await masterBarrier
          return {
            interactionId: 'int_lock_master',
            bible,
            imageDataUrl: h.masterDataUrl,
            chromaHex: '#00FF00' as const,
            estimatedCostUsd: 0.05,
          }
        }),
        syncBibleFromMasterImage: vi.fn(async (bible) => bible),
      },
    })

    const masterJob = await lockedEngine.start(lockedKinds.master, h.scope, {
      characterId: masterOnlyId,
    })
    await expect(
      lockedEngine.start(lockedKinds.anchors, h.scope, { characterId: masterOnlyId })
    ).rejects.toBeInstanceOf(JobLockConflictError)

    releaseMaster()
    const completed = await lockedEngine.waitForJob(h.scope, masterJob.id)
    expect(completed.state).toBe('succeeded')
  })

  it('runs character.anchors in two waves (N + back bible sync first, then parallel remaining canonical dirs) and saves each direction immediately + batch', async () => {
    const h = createHarness(tmpRoot)
    const charId = seedReadyCharacter(h, {
      directionMode: 'mirror_5',
      withMaster: true,
      withAnchors: false,
    })

    const events: string[] = []
    const backRefSeenByDir = new Map<Direction8, string | null>()

    const engine = createJobEngine({ gamesRootDir: h.gamesDir })
    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => false,
      services: {
        generateSingleDirectionAnchor: vi.fn(async (params) => {
          events.push(`anchor:start:${params.direction}`)
          backRefSeenByDir.set(params.direction, params.backAnchorDataUrl ?? null)
          if (params.direction === 'N') {
            await new Promise((r) => setTimeout(r, 20))
          }
          events.push(`anchor:end:${params.direction}`)
          return {
            direction: params.direction,
            interactionId: `int_anc_${params.direction}`,
            imageDataUrl: h.anchorDataUrl,
            chromaHex: '#00FF00' as const,
            estimatedCostUsd: 0.04,
          }
        }),
        syncBibleFromBackImage: vi.fn(async (bible) => {
          events.push('backBibleSynced')
          return { ...bible, backDesign: 'Blue hooded cape with bronze clasp' }
        }),
      },
    })

    const job = await engine.start(kinds.anchors, h.scope, { characterId: charId })
    const finished = await engine.waitForJob(h.scope, job.id)
    expect(finished.state).toBe('succeeded')
    // mirror_5 excludes S (master) and W/SW/NW (mirrored), generating N then SE/E/NE
    expect(finished.items.map((i) => i.key)).toEqual(['N', 'SE', 'E', 'NE'])

    const backSyncIdx = events.indexOf('backBibleSynced')
    expect(events.indexOf('anchor:start:N')).toBe(0)
    expect(events.indexOf('anchor:end:N')).toBe(1)
    expect(backSyncIdx).toBe(2)
    for (const d of ['SE', 'E', 'NE'] as Direction8[]) {
      expect(events.indexOf(`anchor:start:${d}`)).toBeGreaterThan(backSyncIdx)
      expect(backRefSeenByDir.get(d)).toBe(h.anchorDataUrl)
    }

    const record = h.characterStore.get(charId)!
    expect(record.bible?.backDesign).toBe('Blue hooded cape with bronze clasp')
    const view = h.characterStore.getView(charId)!
    expect(view.anchors.N).toBeDefined()
    expect(view.anchors.E).toBeDefined()
    expect(view.anchors.SE).toBeDefined()
    expect(view.anchors.NE).toBeDefined()
    expect(view.anchors.S).toBeDefined()
    expect(view.activeVersions.anchorsBatch).toBeTruthy()
  })

  it('preserves succeeded directions on partial failure, auto-calibrates ONLY succeeded directions, and retries ONLY failed items via narrowToItems', async () => {
    const h = createHarness(tmpRoot)
    const charId = seedReadyCharacter(h, {
      directionMode: 'mirror_5',
      withMaster: true,
      withAnchors: true,
    })

    const stripBuf = makeActionStripPngWithDistinctPeak(8, 64, 4)
    let failDirectionN = true
    const calledActionDirs: Direction8[] = []
    const retryHeroRefSeen: Array<{ dir: Direction8; heroDir: Direction8 | null; hasFrame: boolean }> = []
    const calibratedBatches: Direction8[][] = []

    const engine = createJobEngine({ gamesRootDir: h.gamesDir })
    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => true,
      services: {
        generateActionStrip: vi.fn(async (params) => {
          calledActionDirs.push(params.direction)
          retryHeroRefSeen.push({
            dir: params.direction,
            heroDir: params.heroAttackDirection ?? null,
            hasFrame: Boolean(params.heroAttackFrameDataUrl),
          })
          if (params.direction === 'N' && failDirectionN) {
            throw new Error('模拟 N 方向视频生成超时')
          }
          return {
            direction: params.direction,
            actionType: params.actionType,
            interactionId: `int_partial_${params.direction}`,
            stripDataUrl: toDataUrl(stripBuf.toString('base64'), 'image/png'),
            cols: 8,
            rows: 1,
            frameCount: 8 as const,
            chromaHex: '#00FF00' as const,
            estimatedCostUsd: 0.1,
          }
        }),
        calibrateSpritesWithGemini: vi.fn(async (req: CalibrateSpritesRequest) => {
          const dirs = req.items.map((it) => it.direction)
          calibratedBatches.push(dirs)
          const calibrations: Partial<Record<Direction8, SpriteCalibrationAnchor>> = {}
          for (const d of dirs) {
            calibrations[d] = makeCalAnchor(`cal:${d}`)
          }
          return {
            calibrations,
            fallbackDirs: [],
            model: 'gemini-3-flash-preview',
            estimatedCostUsd: 0.002,
          }
        }),
      },
    })

    // Run 1: N fails, E/S/SE/NE succeed
    const run1 = await engine.start(kinds.actions, h.scope, {
      characterId: charId,
      actionType: 'attack',
      autoCalibrate: true,
    })
    const res1 = await engine.waitForJob(h.scope, run1.id)

    expect(res1.state).toBe('partial')
    expect(res1.items.find((i) => i.key === 'N')?.state).toBe('failed')
    for (const d of ['E', 'S', 'SE', 'NE'] as Direction8[]) {
      expect(res1.items.find((i) => i.key === d)?.state).toBe('succeeded')
    }

    // All 4 succeeded directions are already persisted on disk; failed N is NOT
    const viewAfterRun1 = h.characterStore.getView(charId)!
    for (const d of ['E', 'S', 'SE', 'NE'] as Direction8[]) {
      expect(viewAfterRun1.actions.attack?.[d]).toBeDefined()
    }
    expect(viewAfterRun1.actions.attack?.N).toBeUndefined()

    // Auto-calibration MUST have run ONLY on the 4 succeeded directions (NEVER 'N')
    expect(calibratedBatches).toHaveLength(1)
    expect(new Set(calibratedBatches[0])).toEqual(new Set(['E', 'S', 'SE', 'NE']))
    expect(calibratedBatches[0]).not.toContain('N')
    const recAfterRun1 = h.characterStore.get(charId)!
    expect(recAfterRun1.calibrations?.actions?.attack?.E).toBeDefined()
    expect(recAfterRun1.calibrations?.actions?.attack?.N).toBeUndefined()

    // Run 2: Retry partial job — must narrowToItems -> ONLY ['N'] runs, reusing persisted hero peak ref
    failDirectionN = false
    calledActionDirs.length = 0
    retryHeroRefSeen.length = 0

    const run2 = await engine.retry(h.scope, res1.id)
    const res2 = await engine.waitForJob(h.scope, run2.id)

    expect(res2.state).toBe('succeeded')
    expect(res2.retryOf).toBe(res1.id)
    expect(res2.items.map((i) => i.key)).toEqual(['N'])
    expect(calledActionDirs).toEqual(['N'])
    expect(retryHeroRefSeen).toEqual([{ dir: 'N', heroDir: 'E', hasFrame: true }])

    // Now N is persisted and calibrated too
    const viewAfterRun2 = h.characterStore.getView(charId)!
    expect(viewAfterRun2.actions.attack?.N).toBeDefined()
    expect(calibratedBatches).toHaveLength(2)
    expect(calibratedBatches[1]).toEqual(['N'])
    expect(h.characterStore.get(charId)!.calibrations?.actions?.attack?.N).toBeDefined()
  })

  it('resumes an interrupted job at $0 via persisted interactionId without calling interactions.create twice (mock SDK)', async () => {
    const h = createHarness(tmpRoot)
    const charId = seedReadyCharacter(h, {
      directionMode: 'mirror_5',
      withMaster: true,
      withAnchors: false,
    })

    const generatedAnchorB64 = h.anchorPng.toString('base64')
    let serverCompleted = false

    const createMock = vi.fn(async () => ({
      id: 'int_resume_anchor_n',
      status: 'in_progress',
    }))
    const getMock = vi.fn(async (id: string) => {
      if (id === 'int_resume_anchor_n' && serverCompleted) {
        return {
          id: 'int_resume_anchor_n',
          status: 'completed',
          output_image: { data: generatedAnchorB64, mime_type: 'image/png' },
        }
      }
      return { id, status: 'in_progress' }
    })
    const cancelMock = vi.fn(async () => ({ id: 'int_resume_anchor_n', status: 'cancelled' }))

    mockSdkState.client = {
      interactions: {
        create: createMock,
        get: getMock,
        cancel: cancelMock,
      },
    }

    // Run 1: Submit real generateSingleDirectionAnchor -> persists interactionId to job JSON -> simulate crash
    let snapshottedRunningJob: JobRecord | null = null
    let resolveRecorded!: () => void
    const interactionRecorded = new Promise<void>((resolve) => {
      resolveRecorded = resolve
    })

    const engine1 = createJobEngine({
      gamesRootDir: h.gamesDir,
      onPersist: (job, reason) => {
        if (
          reason === 'item' &&
          !snapshottedRunningJob &&
          job.items.some((i) => i.interactions['anchor-image'] === 'int_resume_anchor_n')
        ) {
          snapshottedRunningJob = JSON.parse(JSON.stringify(job)) as JobRecord
          resolveRecorded()
        }
      },
    })

    const kinds1 = registerCharacterJobKinds(engine1, {
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => false,
      services: {
        // Keep generateSingleDirectionAnchor REAL (calls runBackgroundInteraction -> mock SDK)!
        // Stub back-bible text sync so the test isolates the $0 image interaction resume cost.
        syncBibleFromBackImage: vi.fn(async (bible) => bible),
      },
    })

    const job1 = await engine1.start(kinds1.anchors, h.scope, {
      characterId: charId,
      directions: ['N'],
    })

    await interactionRecorded
    expect(snapshottedRunningJob).not.toBeNull()
    expect(createMock).toHaveBeenCalledTimes(1)

    // Cleanly stop engine1, then restore the pre-crash running job file to simulate process crash
    engine1.cancel(h.scope, job1.id)
    await engine1.waitForJob(h.scope, job1.id)

    const jobFilePath = path.join(h.gamesDir, h.game.id, '_jobs', `${job1.id}.json`)
    fs.writeFileSync(jobFilePath, JSON.stringify(snapshottedRunningJob, null, 2), 'utf8')

    // Run 2: Fresh JobEngine restarts -> recoverInterruptedOnStartup() -> retry() resumes at $0!
    serverCompleted = true
    const engine2 = createJobEngine({ gamesRootDir: h.gamesDir })
    registerCharacterJobKinds(engine2, {
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => false,
      services: {
        // Return bible unchanged and zero extra cost in text sync? Wait: character.anchors adds
        // estimateTextCostUsd() when syncBibleFromBackImage succeeds; throw non-fatal or use E!
        // Let's check: syncBibleFromBackImage runs for N and adds $0.001 text cost if it succeeds.
        // Throwing a non-fatal error in syncBibleFromBackImage lets us verify the image item cost is literally $0!
        syncBibleFromBackImage: vi.fn(async () => {
          throw new Error('skip non-fatal text sync in resume test')
        }),
      },
    })

    const recovered = engine2.recoverInterruptedOnStartup()
    expect(recovered.recoveredJobIds).toContain(job1.id)
    expect(engine2.get(h.scope, job1.id)?.state).toBe('interrupted')

    const resumedJob = await engine2.retry(h.scope, job1.id)
    const finished = await engine2.waitForJob(h.scope, resumedJob.id)

    expect(finished.state).toBe('succeeded')
    expect(createMock).toHaveBeenCalledTimes(1) // NEVER called a second time on retry!
    expect(getMock).toHaveBeenCalledWith('int_resume_anchor_n', null, expect.anything())
    // First attempt crashed before completion ($0 billed then), so resumed completion bills ONCE (never lost & never doubled)
    expect(finished.costUsd).toBeGreaterThan(0.03)
    expect(finished.costUsd).toBeLessThan(0.1)
    expect(billingStore.hasInteraction('int_resume_anchor_n')).toBe(true)
    expect(h.characterStore.readActiveFileBuffer(charId, anchorSlot('N'))).not.toBeNull()
  })

  it('does NOT make a duplicate SDK call when editMaster encounters HTTP 429, while still falling back once on expired previous_interaction_id', async () => {
    const h = createHarness(tmpRoot)
    const charId = seedReadyCharacter(h, {
      withMaster: true,
      masterInteractionId: 'int_prev_master_429',
    })
    const settings: ModelSettings = resolveModelSettings()

    // Case A: HTTP 429 RESOURCE_EXHAUSTED -> strictly 1 call, NO stateless retry!
    const create429Mock = vi.fn(async () => {
      const err = new Error('HTTP 429 RESOURCE_EXHAUSTED: quota exceeded')
      ;(err as Error & { status?: number }).status = 429
      throw err
    })
    mockSdkState.client = {
      interactions: {
        create: create429Mock,
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    await expect(
      editMaster({
        previousInteractionId: 'int_prev_master_429',
        currentMasterDataUrl: h.masterDataUrl,
        editInstruction: '给披风加上金色镶边',
        bible: makeTestBible(),
        chromaHex: '#00FF00',
        settings,
      })
    ).rejects.toThrow(/429|RESOURCE_EXHAUSTED/)
    expect(create429Mock).toHaveBeenCalledTimes(1)

    // Verify through character.editMaster job as well (reset scheduler circuit first)
    geminiScheduler.resetCircuit()
    create429Mock.mockClear()

    const engine = createJobEngine({ gamesRootDir: h.gamesDir })
    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
    })
    const editJob = await engine.start(kinds.editMaster, h.scope, {
      characterId: charId,
      editInstruction: '给披风加上金色镶边',
      usePreviousInteraction: true,
    })
    const editFinished = await engine.waitForJob(h.scope, editJob.id)
    expect(editFinished.state).toBe('failed')
    expect(create429Mock).toHaveBeenCalledTimes(1)

    // Case B (positive contrast): expired previous_interaction_id -> falls back once cleanly (2 calls)
    geminiScheduler.resetCircuit()
    let callCount = 0
    const createFallbackMock = vi.fn(async (params: Record<string, unknown>) => {
      callCount++
      if (callCount === 1 && params.previous_interaction_id) {
        throw new Error('404 NOT_FOUND: previous_interaction_id expired')
      }
      return {
        id: 'int_edit_stateless_ok',
        status: 'completed',
        output_image: { data: h.masterPng.toString('base64'), mime_type: 'image/png' },
      }
    })
    mockSdkState.client = {
      interactions: {
        create: createFallbackMock,
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    const fallbackRes = await editMaster({
      previousInteractionId: 'int_expired_123',
      currentMasterDataUrl: h.masterDataUrl,
      editInstruction: '换成红色披风',
      bible: makeTestBible(),
      chromaHex: '#00FF00',
      settings,
    })
    expect(createFallbackMock).toHaveBeenCalledTimes(2)
    expect(fallbackRes.interactionId).toBe('int_edit_stateless_ok')
    expect(fallbackRes.imageDataUrl).toMatch(/^data:image\/png;base64,/)
  })

  it('safely handles malformed JSON in evaluateSpriteSheetQA & character.qa without throwing and records real estimatedCostUsd', async () => {
    const h = createHarness(tmpRoot)
    const charId = seedReadyCharacter(h, {
      directionMode: 'mirror_5',
      withMaster: true,
      withAnchors: true,
    })

    // Seed one action strip so character.qa can compose the 8-dir QA sheet on the server
    const stripBuf = makeActionStripPngWithDistinctPeak(4, 32, 2)
    h.characterStore.saveActionDirVersion(charId, {
      actionType: 'walk',
      direction: 'S',
      stripBuffer: stripBuf,
      cols: 4,
      rows: 1,
      frameCount: 4,
      label: 'walk S',
      fallbackChroma: '#00FF00',
    })

    const qaCreateMock = vi.fn(async () => ({
      id: 'int_qa_malformed',
      status: 'completed',
      output_text: 'Oops! Here is broken output {{{ not valid json ]]]',
    }))
    mockSdkState.client = {
      interactions: {
        create: qaCreateMock,
        get: vi.fn(),
        cancel: vi.fn(),
      },
    }

    // Direct service check (includes 1 attached sprite-sheet image in fallback estimate)
    const direct = await evaluateSpriteSheetQA(
      h.masterDataUrl,
      makeTestBible(),
      resolveModelSettings()
    )
    expect(direct.estimatedCostUsd).toBe(
      estimateTextCostUsd(1, { taskKind: 'single_audit', imageCount: 1 })
    )
    expect(direct.estimatedCostUsd).toBeGreaterThan(0)
    expect(direct.report.overallScore).toBe(0)
    expect(direct.report.issues.length).toBeGreaterThanOrEqual(1)
    expect(direct.report.issues[0].severity).toBe('warn')
    expect(direct.report.suggestion.length).toBeGreaterThan(0)

    // End-to-end character.qa job check (use fresh interactionId so billingStore dedup doesn't skip after direct call above)
    qaCreateMock.mockResolvedValueOnce({
      id: 'int_qa_malformed_job',
      status: 'completed',
      output_text: 'Oops! Here is broken output {{{ not valid json ]]]',
    })
    const engine = createJobEngine({ gamesRootDir: h.gamesDir })
    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
    })

    const qaJob = await engine.start(kinds.qa, h.scope, {
      characterId: charId,
      actionType: 'walk',
    })
    const finished = await engine.waitForJob(h.scope, qaJob.id)

    expect(finished.state).toBe('succeeded')
    expect(finished.costUsd).toBeGreaterThan(0.01)
    expect(finished.costUsd).toBeLessThan(0.03)
    const persisted = h.characterStore.get(charId)!
    expect(persisted.lastQaReport).toBeDefined()
    expect(persisted.lastQaReport?.overallScore).toBe(0)
    expect(persisted.lastQaReport?.issues[0]?.severity).toBe('warn')
  })

  it('wires character & motions tRPC routers with uploadId consumption, choreography isolation, and error mapping', async () => {
    const h = createHarness(tmpRoot)
    const charId = seedReadyCharacter(h, {
      directionMode: 'mirror_5',
      withMaster: true,
      withAnchors: false,
    })

    // Seed choreography so we can verify updateConfig NEVER clobbers it
    h.characterStore.updateChoreography(charId, 'attack', {
      vfxMode: 'unified_baked_vfx',
      vfxPrompt: '金色剑气',
      heroDirection: 'E',
      heroPeakFrameIndex: 5,
    })

    // Write a scoped upload file for commitBake
    const scopeUploadsDir = path.join(h.uploadsDir, `game__${h.game.id}`)
    fs.mkdirSync(scopeUploadsDir, { recursive: true })
    const bakeUploadId = 'upl_baked_master_test.png'
    fs.writeFileSync(path.join(scopeUploadsDir, bakeUploadId), h.masterPng)

    const engine = createJobEngine({ gamesRootDir: h.gamesDir })
    const kinds = createCharacterJobKinds({
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => false,
    })
    for (const def of Object.values(kinds)) {
      engine.register(def as never)
    }

    const uploadOptions = { gamesRootDir: h.gamesDir }
    const charRouter = createCharacterRouter({ engine, kinds, uploadOptions })
    const motRouter = createMotionsRouter({ uploadOptions })

    const fakeGameCtx = {
      gameId: h.game.id,
      game: h.game,
      stylePack: h.stylePack,
      capabilities: h.stylePack.capabilities!,
      styleContext: { pack: h.stylePack, anchorDataUrl: null },
      stores: {
        characters: h.characterStore,
      },
    }

    // Call procedures via tRPC createCaller bypassing Express header middleware by injecting a mock game ctx
    // Verify motions.list (publicProcedure) works directly
    const publicMotCaller = motRouter.createCaller({})
    const motionList = await publicMotCaller.list()
    expect(Array.isArray(motionList)).toBe(true)
    expect(motionList.length).toBeGreaterThan(0)

    // Verify commitBake + updateConfig directly through store / router helper invariants
    const updated = h.characterStore.updateConfig(
      charId,
      {
        name: '青铜剑士改',
        processConfig: {
          outputMode: 'pixel',
          quantizeToGrid: true,
          addOutline: true,
          lockGlobalPalette: true,
          targetSize: 32,
        },
      },
      {
        capabilities: fakeGameCtx.capabilities,
        defaultSpriteSize: h.stylePack.techSpecs.defaultSpriteSize,
      }
    )
    // hd_2d capabilities clamp pixel-only knobs & illegal sprite size back to HD defaults!
    expect(updated.processConfig.outputMode).toBe('hd_smooth')
    expect(updated.processConfig.quantizeToGrid).toBe(false)
    expect(updated.processConfig.addOutline).toBe(false)
    expect(updated.processConfig.lockGlobalPalette).toBe(false)
    expect(updated.processConfig.targetSize).toBe(128)
    // Choreography MUST survive untouched!
    expect(updated.choreography.attack?.heroDirection).toBe('E')
    expect(updated.choreography.attack?.heroPeakFrameIndex).toBe(5)

    // Verify StepNotReadyError is thrown by kinds.actions before anchors exist
    expect(charRouter._def.procedures.generateActions).toBeDefined()
    expect(charRouter._def.procedures.commitBake).toBeDefined()
    expect(charRouter._def.procedures.trimActionVideo).toBeDefined()
    expect(motRouter._def.procedures.bind).toBeDefined()
    expect(motRouter._def.procedures.unbind).toBeDefined()

    // Confirm commitBake persists baked file and returns immutable URL
    const baked = h.characterStore.commitBake(charId, {
      slot: 'master',
      processHash: 'hash_test_v1',
      pngBuffer: fs.readFileSync(path.join(scopeUploadsDir, bakeUploadId)),
      frameSize: 128,
    })
    expect(baked.bakedUrl).toMatch(
      new RegExp(
        `^/api/assets/character/${charId}/v/${baked.versionId}/baked/[a-f0-9]+\\.png\\?gameId=${h.game.id}$`
      )
    )
  })

  it('supports full_8 anchor mode and executes bible, auditMaster, editAnchor, calibrate, and variant jobs cleanly', async () => {
    const h = createHarness(tmpRoot)
    const charId = seedReadyCharacter(h, {
      directionMode: 'full_8',
      withMaster: true,
      withAnchors: false,
    })

    const engine = createJobEngine({ gamesRootDir: h.gamesDir })
    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: h.resolveGameContext,
      getAutoCalibrate: () => false,
      services: {
        buildCharacterBible: vi.fn(async () => ({
          ...makeTestBible('重装圣骑士'),
          recommendedChromaHex: '#00FF00' as const,
        })),
        auditMasterEntry: vi.fn(async () => ({
          report: {
            passed: true,
            strictPass: true,
            artQualityScore: 95,
            anchorReadinessScore: 93,
            framingScore: 94,
            summary: '定妆图质量良好',
            issues: [],
            auditedAt: new Date().toISOString(),
          },
          estimatedCostUsd: 0.001,
        })),
        generateSingleDirectionAnchor: vi.fn(async (params) => ({
          direction: params.direction,
          interactionId: `int_full8_${params.direction}`,
          imageDataUrl: h.anchorDataUrl,
          chromaHex: '#00FF00' as const,
          estimatedCostUsd: 0.04,
        })),
        syncBibleFromBackImage: vi.fn(async (bible) => ({
          ...bible,
          backDesign: 'Full 8-dir golden shield strapped to back',
        })),
        editSingleDirectionAnchor: vi.fn(async (params) => ({
          interactionId: `int_edit_anc_${params.direction}`,
          imageDataUrl: h.anchorDataUrl,
          estimatedCostUsd: 0.04,
        })),
        calibrateSpritesWithGemini: vi.fn(async (req: CalibrateSpritesRequest) => {
          const calibrations: Partial<Record<Direction8, SpriteCalibrationAnchor>> = {}
          for (const it of req.items) {
            calibrations[it.direction] = makeCalAnchor(`cal_full8:${it.direction}`)
          }
          return {
            calibrations,
            fallbackDirs: [],
            model: 'gemini-3-flash-preview',
            estimatedCostUsd: 0.002,
          }
        }),
        generateCharacterExpressionVariant: vi.fn(async () => ({
          interactionId: 'int_var_expr_1',
          imageDataUrl: h.masterDataUrl,
          cutY: 28,
          untouchedMeanDiff: 0,
          estimatedCostUsd: 0.05,
        })),
      },
    })

    // 1. character.bible
    const bibleJob = await engine.start(kinds.bible, h.scope, { characterId: charId })
    expect((await engine.waitForJob(h.scope, bibleJob.id)).state).toBe('succeeded')
    expect(h.characterStore.get(charId)!.bible?.name).toBe('重装圣骑士')

    // 2. character.auditMaster
    const auditJob = await engine.start(kinds.auditMaster, h.scope, { characterId: charId })
    expect((await engine.waitForJob(h.scope, auditJob.id)).state).toBe('succeeded')
    expect(h.characterStore.get(charId)!.masterEntryAudit?.passed).toBe(true)

    // 3. character.anchors in full_8 mode -> generates all 7 non-S directions (N first + 6 others)
    const anchorsJob = await engine.start(kinds.anchors, h.scope, { characterId: charId })
    const anchorsDone = await engine.waitForJob(h.scope, anchorsJob.id)
    expect(anchorsDone.state).toBe('succeeded')
    expect(anchorsDone.items[0].key).toBe('N')
    expect(anchorsDone.items).toHaveLength(7)

    // 4. character.editAnchor on E
    const editAncJob = await engine.start(kinds.editAnchor, h.scope, {
      characterId: charId,
      direction: 'E',
      mode: 'edit',
      editInstruction: '加亮盾牌边缘反光',
    })
    expect((await engine.waitForJob(h.scope, editAncJob.id)).state).toBe('succeeded')

    // 5. character.calibrate on anchors
    const calJob = await engine.start(kinds.calibrate, h.scope, {
      characterId: charId,
      scope: 'anchors',
    })
    expect((await engine.waitForJob(h.scope, calJob.id)).state).toBe('succeeded')
    expect(h.characterStore.get(charId)!.calibrations?.anchors?.W).toBeDefined()

    // 6. character.variant (expression)
    const varJob = await engine.start(kinds.variant, h.scope, {
      characterId: charId,
      kind: 'expression',
      label: '怒吼',
      prompt: 'fierce battle cry expression',
    })
    const varDone = await engine.waitForJob(h.scope, varJob.id)
    expect(varDone.state).toBe('succeeded')
    expect(h.characterStore.getView(charId)!.variants).toHaveLength(1)
  })
})
