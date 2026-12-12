import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_STYLE_TECH_SPECS,
  type CharacterBible,
  type CharacterConfig,
  type GameProject,
  type StylePack,
} from '../../../shared/types.js'
import type { generateCharacterPortrait, generateMaster } from '../../services/spriteGenerator.js'
import { createCharacterStore, type CharacterStore } from '../../storage/characterStore.js'
import { createJobEngine, type JobEngine } from '../jobEngine.js'
import {
  registerCharacterJobKinds,
  type ResolvedCharacterJobGameContext,
} from '../kinds/characterJobs.js'

function makePngDataUrl(r: number, g: number, b: number): string {
  const png = new PNG({ width: 16, height: 16 })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = 255
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
}

const SAMPLE_BIBLE: CharacterBible = {
  name: '星界游侠',
  englishPrompt: 'young starlight ranger wearing cobalt cloak',
  silhouetteSummary: 'slender hooded archer with crescent bow',
  colorPalette: ['#1E3A8A', '#F8FAFC', '#F59E0B'],
  outfitDetails: 'cobalt cloak with gold trim',
  accessoriesAndWeapons: 'crescent starlight bow in right hand',
  proportionsNote: '6-head anime proportions',
  isAsymmetrical: true,
  recommendedChromaHex: '#FF00FF',
  negativeConstraints: 'blur, watermark',
}

const SAMPLE_STYLE_PACK: StylePack = {
  version: 2,
  id: 'style_p2',
  name: 'HD-2D 双路线测试风格',
  status: 'locked',
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
  techSpecs: {
    ...DEFAULT_STYLE_TECH_SPECS,
    artRoute: 'pixel',
    portraitRoute: 'hd_illustration',
    sourceRenderMode: 'native_pixel',
    defaultSpriteSize: 96,
  },
  tags: [
    {
      id: 'med_px',
      dimension: 'medium',
      label: '精细像素',
      promptEn: 'crisp HD-2D pixel art',
      strength: 'dominant',
      locked: true,
      source: 'preset',
    },
  ],
  excludedContentTags: [],
  capabilities: DEFAULT_HD_STYLE_CAPABILITIES,
  benchmarks: {},
}

const SAMPLE_GAME: GameProject = {
  version: 1,
  id: 'game_p2',
  name: '星界物语',
  stylePackId: SAMPLE_STYLE_PACK.id,
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
}

const GAME_SCOPE: JobScope = { kind: 'game', gameId: SAMPLE_GAME.id }

async function waitForJobTerminal(engine: JobEngine, scope: JobScope, jobId: string) {
  for (let i = 0; i < 80; i++) {
    const job = engine.get(scope, jobId)
    if (job && job.state !== 'running') return job
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`Job ${jobId} did not finish in time`)
}

describe('Phase 2 Character Portrait & Bidirectional Identity Reference + Motion split gating', () => {
  let tmpRoot: string
  let charStore: CharacterStore
  let engine: JobEngine
  let ctx: ResolvedCharacterJobGameContext

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-char-p2-'))
    const gamesRootDir = path.join(tmpRoot, 'games')
    const stylesRootDir = path.join(tmpRoot, 'styles')
    charStore = createCharacterStore(path.join(tmpRoot, 'characters'), { gameId: SAMPLE_GAME.id })
    engine = createJobEngine({ gamesRootDir, stylesRootDir })
    ctx = {
      gameId: SAMPLE_GAME.id,
      game: SAMPLE_GAME,
      stylePack: SAMPLE_STYLE_PACK,
      capabilities: DEFAULT_HD_STYLE_CAPABILITIES,
      styleContext: {
        pack: SAMPLE_STYLE_PACK,
        anchorDataUrl: makePngDataUrl(20, 40, 80),
      },
      portraitAnchorDataUrl: makePngDataUrl(220, 80, 140),
      characterStore: charStore,
    }
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('generates Portrait first, then Master automatically attaches Portrait as bidirectional identity ref', async () => {
    const created = charStore.create({
      name: '星界游侠',
      config: {
        prompt: '星界女游侠，银色短发，钴蓝披风，月牙弓',
        style: 'hd_2d',
        perspective: 'topdown_34',
        spriteSize: 96,
        directionMode: 'mirror_5',
        actionFrameCount: 8,
      } as CharacterConfig,
      bible: SAMPLE_BIBLE,
    })

    const portraitSpy = vi.fn<typeof generateCharacterPortrait>(async () => ({
      interactionId: 'int_port_1',
      imageDataUrl: makePngDataUrl(240, 120, 180),
      estimatedCostUsd: 0.0504,
    }))
    const masterSpy = vi.fn<typeof generateMaster>(async (_cfg, bible) => ({
      interactionId: 'int_master_1',
      imageDataUrl: makePngDataUrl(40, 160, 220),
      bible,
      chromaHex: '#FF00FF' as const,
      estimatedCostUsd: 0.0504,
    }))

    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: () => ctx,
      getAutoCalibrate: () => false,
      services: {
        generateCharacterPortrait: portraitSpy,
        generateMaster: masterSpy,
        syncBibleFromMasterImage: vi.fn(async (bible) => bible),
      },
    })

    // 1. Before Master exists, Motion anchors job MUST throw StepNotReadyError
    await expect(
      engine.start(kinds.anchors, GAME_SCOPE, { characterId: created.id })
    ).rejects.toThrow(StepNotReadyError)

    // 2. Generate Full-Body Portrait (allowed BEFORE Master!)
    const portJob = await engine.start(kinds.portrait, GAME_SCOPE, {
      characterId: created.id,
      portraitId: 'full_body',
      kind: 'full_body',
      label: '全身立绘',
      prompt: '英雄站姿全身立绘',
    })
    const portDone = await waitForJobTerminal(engine, GAME_SCOPE, portJob.id)
    expect(portDone.state).toBe('succeeded')
    expect(portraitSpy).toHaveBeenCalledTimes(1)
    expect(portraitSpy.mock.calls[0]![0].portraitStyleAnchorDataUrl).toBe(ctx.portraitAnchorDataUrl)

    const afterPort = charStore.getView(created.id)!
    expect(afterPort.progress.hasPortrait).toBe(true)
    expect(afterPort.portraits).toHaveLength(1)
    expect(afterPort.portraits[0].id).toBe('full_body')

    // 3. Now generate Master WITHOUT manual upload -> automatically uses full_body portrait as identityRef!
    const masterJob = await engine.start(kinds.master, GAME_SCOPE, {
      characterId: created.id,
    })
    const masterDone = await waitForJobTerminal(engine, GAME_SCOPE, masterJob.id)
    expect(masterDone.state).toBe('succeeded')
    expect(masterSpy).toHaveBeenCalledTimes(1)
    const [calledConfig, , , , calledOpts] = masterSpy.mock.calls[0]!
    expect(calledConfig.referenceImageDataUrl).toMatch(/^data:image\/png;base64,/)
    expect(calledOpts?.identityRefRole).toBe('portrait')

    // 4. Subsequent expression portrait automatically locks onto existing full_body portrait
    const exprJob = await engine.start(kinds.portrait, GAME_SCOPE, {
      characterId: created.id,
      portraitId: 'expr_happy',
      kind: 'expression',
      label: '微笑差分',
      prompt: 'warm smile expression',
    })
    const exprDone = await waitForJobTerminal(engine, GAME_SCOPE, exprJob.id)
    expect(exprDone.state).toBe('succeeded')
    expect(portraitSpy).toHaveBeenCalledTimes(2)
    expect(portraitSpy.mock.calls[1]![0].identityRefRole).toBe('portrait')

    // 5. After Master exists, anchors job prepares cleanly with `target.workshop === 'motion'`
    const anchorJob = await engine.start(kinds.anchors, GAME_SCOPE, {
      characterId: created.id,
      directions: ['N'],
    })
    expect(anchorJob.target?.workshop).toBe('motion')
    expect(anchorJob.target?.step).toBe('anchors')
    await engine.cancel(GAME_SCOPE, anchorJob.id)
  })

  it('generates Portrait AFTER Master by automatically attaching Master sprite as identity ref', async () => {
    const masterBuf = Buffer.from(makePngDataUrl(60, 200, 120).split(',')[1], 'base64')
    const created = charStore.create({
      name: '圣殿骑士',
      config: {
        prompt: '银甲圣殿骑士',
        style: 'hd_2d',
        perspective: 'topdown_34',
        spriteSize: 96,
        directionMode: 'mirror_5',
        actionFrameCount: 8,
      } as CharacterConfig,
      bible: SAMPLE_BIBLE,
      initialMasterPngBuffer: masterBuf,
    })

    const portraitSpy = vi.fn<typeof generateCharacterPortrait>(async () => ({
      interactionId: 'int_port_from_master',
      imageDataUrl: makePngDataUrl(180, 200, 240),
      estimatedCostUsd: 0.0504,
    }))

    const kinds = registerCharacterJobKinds(engine, {
      resolveGameContext: () => ctx,
      services: {
        generateCharacterPortrait: portraitSpy,
      },
    })

    const portJob = await engine.start(kinds.portrait, GAME_SCOPE, {
      characterId: created.id,
      kind: 'full_body',
      label: '全身立绘',
      prompt: 'heroic full body illustration',
    })
    const portDone = await waitForJobTerminal(engine, GAME_SCOPE, portJob.id)
    expect(portDone.state).toBe('succeeded')
    expect(portraitSpy).toHaveBeenCalledTimes(1)
    expect(portraitSpy.mock.calls[0]![0].identityRefRole).toBe('master')
    expect(portraitSpy.mock.calls[0]![0].identityRefDataUrl).toMatch(/^data:image\/png;base64,/)

    // Delete portrait cleanly updates progress
    const afterDelete = charStore.deletePortrait(created.id, 'full_body')
    expect(afterDelete.portraits).toHaveLength(0)
    expect(afterDelete.progress.hasPortrait).toBe(false)
  })
})
