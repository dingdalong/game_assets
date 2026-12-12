import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { portraitSlot } from '../../../shared/character.js'
import { isLockConflict, type JobScope } from '../../../shared/jobs.js'
import { createStarterPixelHd2dTags } from '../../../shared/styleTagPresets.js'
import type { CharacterConfig, StyleTag } from '../../../shared/types.js'
import {
  cleanupOrphanCharacters,
  commitUpscaledVersion,
  listManifest,
  removeAsset,
} from '../../assets/registry.js'
import { getJobContext } from '../../jobs/jobContext.js'
import { createJobEngine } from '../../jobs/jobEngine.js'
import { registerCharacterJobKinds } from '../../jobs/kinds/characterJobs.js'
import { registerStyleJobKinds } from '../../jobs/kinds/styleJobs.js'
import { buildStyleGrammarPromptBlock } from '../../services/promptBlocks.js'
import {
  type brainstormStyleDirections,
  type evaluateIterationRound,
  type generateIterationSampleImage,
  type generateStylePitchImage,
  type proposeExploreVariants,
} from '../../services/styleDirector.js'
import { type generateCharacterPortrait } from '../../services/spriteGenerator.js'
import * as gameStoreMod from '../../storage/gameProjectStore.js'
import * as styleStoreMod from '../../storage/stylePackStore.js'
const { createGameProjectStore } = gameStoreMod
const { createStylePackStore } = styleStoreMod
import { createCharacterRouter } from '../routers/character.js'
import { createStylesRouter } from '../routers/styles.js'
import { buildUpscaleLockPath } from '../../jobs/kinds/bundleJobs.js'

const STYLES_SCOPE: JobScope = { kind: 'styles' }

const TEST_CHARACTER_CONFIG: CharacterConfig = {
  prompt: '',
  style: 'hd_2d',
  perspective: 'rpg_classic',
  spriteSize: 64,
  directionMode: 'mirror_5',
  actionFrameCount: 8,
  actionEngine: 'video_omni',
  videoResolution: '720p',
  motionRenderStyle: 'openpose',
  useMultiViewVideoRef: true,
  useMotionTemplate: true,
  idleMotionPreset: 'micro_calm',
  scaleClass: 'standard',
  heightScale: 1.0,
}

function makePngBuffer(r: number, g: number, b: number, a = 255): Buffer {
  const png = new PNG({ width: 16, height: 16 })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = a
  }
  return PNG.sync.write(png)
}

function makePngDataUrl(r = 80, g = 180, b = 120): string {
  return `data:image/png;base64,${makePngBuffer(r, g, b, 255).toString('base64')}`
}

const SAMPLE_TAGS: StyleTag[] = [
  {
    id: 'med_cel',
    dimension: 'medium',
    label: '手绘厚涂',
    promptEn: 'painterly hand-painted 2D RPG illustration',
    strength: 'dominant',
    locked: true,
    source: 'preset',
  },
  {
    id: 'light_soft',
    dimension: 'lighting',
    label: '柔和漫射光',
    promptEn: 'soft diffused top-left lighting',
    strength: 'notable',
    locked: false,
    source: 'preset',
  },
]

describe('Phase 1 & 2 Independent Review Audit Fixes (P0 + P1 + Router Coverage)', () => {
  const tmpDirs: string[] = []
  const makeTmp = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-review-fixes-'))
    tmpDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.restoreAllMocks()
    while (tmpDirs.length > 0) {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('P0-1: protects portrait-only characters from orphan cleanup, scopes portrait slot removal, and preserves metadata on upscale', () => {
    const root = makeTmp()
    const stylesDir = path.join(root, 'styles')
    const gamesDir = path.join(root, 'games')
    const styleStore = createStylePackStore(stylesDir, { seedStarters: true })
    const gameStore = createGameProjectStore(gamesDir, styleStore)
    const starter = styleStore.listStylePacks()[0]!
    const game = gameStore.createGameProject({ name: '立绘保护测试', stylePackId: starter.id })
    const charStore = gameStore.getScopedStores(game.id).characters

    const charA = charStore.create({ name: '仅立绘角色', config: TEST_CHARACTER_CONFIG })
    const charEmpty = charStore.create({ name: '真草稿空角色', config: TEST_CHARACTER_CONFIG })
    charStore.savePortraitVersion(charA.id, {
      portraitId: 'full_body',
      kind: 'full_body',
      label: '全身立绘',
      prompt: 'silver-haired alchemist',
      pngBuffer: makePngBuffer(120, 90, 200),
    })

    const ctx = {
      scope: { kind: 'game', gameId: game.id } as const,
      gamesRootDir: gamesDir,
      stylesRootDir: stylesDir,
    }

    // 1. Orphan list & cleanup must skip charA (has portrait) and only delete charEmpty
    const manifestBefore = listManifest(ctx)
    expect(manifestBefore.orphanCharacters.map((o) => o.id)).toEqual([charEmpty.id])
    const cleaned = cleanupOrphanCharacters(ctx)
    expect(cleaned.deletedIds).toEqual([charEmpty.id])
    expect(charStore.getView(charA.id)).not.toBeNull()

    // 2. Manifest must expose portrait slot with `/portrait` deep link
    const portraitEntry = manifestBefore.items.find(
      (m) => m.ref.id === charA.id && m.ref.slot === portraitSlot('full_body')
    )
    expect(portraitEntry).toBeTruthy()
    expect(portraitEntry?.subKind).toBe('portrait')
    expect(portraitEntry?.href).toContain(`/character/${charA.id}/portrait`)

    // 3. Upscaling portrait preserves `full_body` kind & prompt (does not corrupt to `bust`)
    commitUpscaledVersion(
      ctx,
      { kind: 'character', id: charA.id, slot: portraitSlot('full_body') },
      makePngBuffer(130, 100, 210),
      { label: 'AI 4K 超分', targetSize: '4K', mode: 'ai_nb3', chromaSource: 'transparent' }
    )
    const afterUpscale = charStore.getView(charA.id)!
    expect(afterUpscale.portraits[0].kind).toBe('full_body')
    expect(afterUpscale.portraits[0].label).toBe('全身立绘')
    expect(afterUpscale.portraits[0].prompt).toBe('silver-haired alchemist')

    // 4. Upscale lock path conflicts with `character.portrait` lock
    const upscaleLock = buildUpscaleLockPath({
      kind: 'character',
      id: charA.id,
      slot: portraitSlot('full_body'),
    })
    expect(upscaleLock).toBe(`character:${charA.id}/portrait/full_body`)
    expect(isLockConflict(upscaleLock, `character:${charA.id}/portrait`)).toBe(true)

    // 5. Removing `portrait:full_body` slot removes ONLY the portrait, NOT the whole character
    charStore.saveMasterVersion(charA.id, { pngBuffer: makePngBuffer(0, 255, 0) })
    const removed = removeAsset(ctx, { kind: 'character', id: charA.id, slot: portraitSlot('full_body') })
    expect(removed.deleted).toBe(true)
    const stillAlive = charStore.getView(charA.id)
    expect(stillAlive).not.toBeNull()
    expect(stillAlive!.portraits).toHaveLength(0)
    expect(stillAlive!.master).not.toBeNull()
  })

  it('P0-2 & P1-3: prevents partial techSpecs from flipping pixel packs to hd_2d, enforces locked StylePack read-only guard, and keeps Step 5 pitch allowed', async () => {
    const root = makeTmp()
    const stylesDir = path.join(root, 'styles')
    const gamesDir = path.join(root, 'games')
    const styleStore = createStylePackStore(stylesDir, { seedStarters: false })
    const gameStore = createGameProjectStore(gamesDir, styleStore)
    const engine = createJobEngine({ gamesRootDir: gamesDir, stylesRootDir: stylesDir })

    const kinds = registerStyleJobKinds(engine, {
      styleStore,
      findGamesReferencingStylePack: gameStore.findGamesReferencingStylePack,
      services: {
        generateStylePitchImage: vi.fn<typeof generateStylePitchImage>(async () => ({
          interactionId: 'int_pitch_locked',
          imageDataUrl: makePngDataUrl(50, 90, 140),
          costUsd: 0.05,
        })),
      },
    })
    const router = createStylesRouter({
      styleStore,
      findGamesReferencingStylePack: gameStore.findGamesReferencingStylePack,
      getStudioConfig: gameStore.getStudioConfig,
      updateStudioConfig: gameStore.updateStudioConfig,
      engine,
      kinds,
    })
    const caller = router.createCaller({} as never)

    const pxPack = await caller.create({
      name: '像素母版防翻转',
      techSpecs: { artRoute: 'pixel', portraitRoute: 'hd_illustration', perspective: 'rpg_classic' },
      tags: SAMPLE_TAGS,
    })
    styleStore.saveBenchmarkVersion(pxPack.id, {
      slot: 'neutral_char',
      pngBuffer: makePngBuffer(20, 40, 60),
      labelZh: '中立标杆',
      prompt: 'traveler',
    })
    // Bind a game -> chassis lock active
    gameStore.createGameProject({ name: '像素绑定项目', stylePackId: pxPack.id })

    // Partial techSpecs update without `artRoute` MUST NOT flip pixel pack to `hd_2d`
    const patched = await caller.update({
      id: pxPack.id,
      techSpecs: { tileUnitPx: 32 },
    })
    expect(patched.techSpecs.artRoute).toBe('pixel')
    expect(patched.techSpecs.sourceRenderMode).toBe('native_pixel')

    // Invalid perspective rejected by Zod
    await expect(
      caller.update({
        id: pxPack.id,
        techSpecs: { perspective: 'invalid_camera' as never },
      })
    ).rejects.toThrow()

    // Lock the style pack -> all edit/generate/mutate endpoints are blocked until unlocked
    const locked = await caller.lock({ id: pxPack.id, locked: true })
    expect(locked.status).toBe('locked')

    await expect(caller.update({ id: pxPack.id, name: '直接改名' })).rejects.toThrow(/已锁定/)
    await expect(
      caller.brainstorm({ stylePackId: pxPack.id, prompt: '新方向' })
    ).rejects.toThrow(/已锁定/)
    await expect(
      caller.explore({ stylePackId: pxPack.id, category: 'character', count: 3 })
    ).rejects.toThrow(/已锁定/)
    await expect(
      caller.autoIterate({
        stylePackId: pxPack.id,
        config: { categories: ['character'], targetOverallScore: 85, maxRounds: 2, maxBudgetUsd: 0.5 },
      })
    ).rejects.toThrow(/已锁定/)

    // Step 5 Pitch Sheets (`key_visual` & `mockup_16_9`) MUST still work while locked!
    const pitchStarted = await caller.generatePitch({
      stylePackId: pxPack.id,
      slot: 'key_visual',
      customPrompt: 'heroes overlooking citadel',
    })
    const pitchDone = await engine.waitForJob(STYLES_SCOPE, pitchStarted.jobId)
    expect(pitchDone.state).toBe('succeeded')
    expect(styleStore.getView(pxPack.id)!.pitchAssets?.key_visual?.imageUrl).toContain(
      '/api/assets/style/'
    )

    // Unlocking re-enables editing
    const unlocked = await caller.lock({ id: pxPack.id, locked: false })
    expect(unlocked.status).toBe('draft')
    const renamed = await caller.update({ id: pxPack.id, name: '解锁后改名成功' })
    expect(renamed.name).toBe('解锁后改名成功')
  })

  it('P0-3: recovers persisted proposals/samples cleanly on partial-failure retries for brainstorm, explore, and iterate', async () => {
    const root = makeTmp()
    const stylesDir = path.join(root, 'styles')
    const gamesDir = path.join(root, 'games')
    const styleStore = createStylePackStore(stylesDir, { seedStarters: false })
    const engine = createJobEngine({ gamesRootDir: gamesDir, stylesRootDir: stylesDir })

    const pack = styleStore.createStylePack({ name: '重试恢复测试', tags: SAMPLE_TAGS })

    let bsImgCalls = 0
    let exImgCalls = 0
    let evalCalls = 0

    const kinds = registerStyleJobKinds(engine, {
      styleStore,
      services: {
        brainstormStyleDirections: vi.fn<typeof brainstormStyleDirections>(async () => ({
          proposals: [
            {
              id: 'dir_1',
              title: '方向一',
              tagline: 't1',
              rationale: 'r1',
              artRoute: 'hd_2d',
              portraitRoute: 'match_game',
              previewCategory: 'character',
              previewPrompt: 'knight',
              tags: SAMPLE_TAGS,
              createdAt: new Date().toISOString(),
            },
            {
              id: 'dir_2',
              title: '方向二',
              tagline: 't2',
              rationale: 'r2',
              artRoute: 'hd_2d',
              portraitRoute: 'match_game',
              previewCategory: 'character',
              previewPrompt: 'mage',
              tags: SAMPLE_TAGS,
              createdAt: new Date().toISOString(),
            },
          ],
          estimatedCostUsd: 0.002,
        })),
        proposeExploreVariants: vi.fn<typeof proposeExploreVariants>(async () => ({
          variants: [
            {
              id: 'v1',
              title: '冷光',
              changeSummary: '冷色边缘光',
              mutatedDimensions: ['lighting'],
              tagChanges: [
                {
                  action: 'add',
                  dimension: 'mood',
                  proposedTag: { label: '清冷月色', promptEn: 'cool moonlight', strength: 'notable' },
                },
              ],
              vote: null,
            },
            {
              id: 'v2',
              title: '暖光',
              changeSummary: '暖金光',
              mutatedDimensions: ['lighting'],
              tagChanges: [
                {
                  action: 'add',
                  dimension: 'mood',
                  proposedTag: { label: '暖阳金辉', promptEn: 'warm sunlit', strength: 'notable' },
                },
              ],
              vote: null,
            },
          ],
          estimatedCostUsd: 0.001,
        })),
        generateIterationSampleImage: vi.fn<typeof generateIterationSampleImage>(async (params) => {
          if (params.callLabel?.startsWith('brainstorm-')) {
            bsImgCalls += 1
            if (params.callLabel === 'brainstorm-1' && bsImgCalls <= 2) {
              throw new Error('simulated transient 503 on brainstorm-1')
            }
          }
          if (params.callLabel?.startsWith('explore-')) {
            exImgCalls += 1
            if (params.callLabel === 'explore-1' && exImgCalls <= 2) {
              throw new Error('simulated transient 503 on explore-1')
            }
          }
          return {
            interactionId: `int_${params.callLabel}_${Date.now()}`,
            imageDataUrl: makePngDataUrl(70, 120, 200),
            costUsd: 0.034,
          }
        }),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async (params) => {
          evalCalls += 1
          if (evalCalls === 1) throw new Error('simulated transient eval error')
          expect(params.samples.length).toBe(2)
          return {
            overallScore: 84,
            dimensionScores: [
              { dimension: 'medium', score: 84, gap: '良好' },
              { dimension: 'linework', score: 84, gap: '良好' },
              { dimension: 'lighting', score: 84, gap: '良好' },
              { dimension: 'color', score: 84, gap: '良好' },
              { dimension: 'proportion', score: 84, gap: '良好' },
              { dimension: 'texture', score: 84, gap: '良好' },
              { dimension: 'world', score: 84, gap: '良好' },
              { dimension: 'mood', score: 84, gap: '良好' },
            ],
            summary: '恢复评估成功',
            suggestions: [],
            estimatedCostUsd: 0.001,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: null,
          refCount: 0,
          status: 'no_category_refs' as const,
          error: null,
        })),
      },
    })

    // 1) Brainstorm partial failure -> retry renders missing dir_1 without losing dir_0
    const bsJob1 = await engine.start(kinds.brainstorm, STYLES_SCOPE, {
      stylePackId: pack.id,
      prompt: '奇幻 RPG',
    })
    const bsTerm1 = await engine.waitForJob(STYLES_SCOPE, bsJob1.id)
    expect(bsTerm1.state).toBe('partial')
    const bsRetry = await engine.retry(STYLES_SCOPE, bsJob1.id)
    const bsTerm2 = await engine.waitForJob(STYLES_SCOPE, bsRetry.id)
    expect(bsTerm2.state).toBe('succeeded')
    const afterBs = styleStore.getView(pack.id)!
    expect(afterBs.brainstormProposals?.every((p) => Boolean(p.imageUrl))).toBe(true)

    // 2) Explore partial failure -> retry renders missing var_1 and keeps var_0
    const exJob1 = await engine.start(kinds.explore, STYLES_SCOPE, {
      stylePackId: pack.id,
      category: 'character',
      count: 2,
    })
    const exTerm1 = await engine.waitForJob(STYLES_SCOPE, exJob1.id)
    expect(exTerm1.state).toBe('partial')
    const exRetry = await engine.retry(STYLES_SCOPE, exJob1.id)
    const exTerm2 = await engine.waitForJob(STYLES_SCOPE, exRetry.id)
    expect(exTerm2.state).toBe('succeeded')
    const afterEx = styleStore.getView(pack.id)!
    expect(afterEx.exploreRounds![0].variants.every((v) => Boolean(v.imageUrl))).toBe(true)

    // 3) Explore un-vote cleanly rolls back merged tag while preserving locked tags (P1-7)
    const likedView = styleStore.voteExploreVariant(pack.id, {
      roundId: afterEx.exploreRounds![0].id,
      variantId: 'v1',
      vote: 'liked',
    })
    expect(likedView.tags.some((t) => t.label === '清冷月色')).toBe(true)
    const unlikedView = styleStore.voteExploreVariant(pack.id, {
      roundId: afterEx.exploreRounds![0].id,
      variantId: 'v1',
      vote: null,
    })
    expect(unlikedView.tags.some((t) => t.label === '清冷月色')).toBe(false)
    expect(unlikedView.tags.find((t) => t.id === 'med_cel')?.locked).toBe(true)

    // 4) Iterate Wave-2 evaluate failure -> retry recovers both Wave-1 samples from versionStore
    const itJob1 = await engine.start(kinds.iterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      categories: ['character'],
    })
    const itTerm1 = await engine.waitForJob(STYLES_SCOPE, itJob1.id)
    expect(itTerm1.state).toBe('partial')
    const itRetry = await engine.retry(STYLES_SCOPE, itJob1.id)
    const itTerm2 = await engine.waitForJob(STYLES_SCOPE, itRetry.id)
    expect(itTerm2.state).toBe('succeeded')
    expect(styleStore.getView(pack.id)!.iterations?.length).toBe(1)
  })

  it('P0-4 & P1-5: guards autoIterate against unmeetable CSD targets, runtime CSD failure, and budget overshoot', async () => {
    const root = makeTmp()
    const stylesDir = path.join(root, 'styles')
    const gamesDir = path.join(root, 'games')
    const styleStore = createStylePackStore(stylesDir, { seedStarters: false })
    const engine = createJobEngine({ gamesRootDir: gamesDir, stylesRootDir: stylesDir })
    const pack = styleStore.createStylePack({ name: '自动连跑防护测试', tags: SAMPLE_TAGS })

    let csdEnabledFlag = true
    const kinds = registerStyleJobKinds(engine, {
      styleStore,
      services: {
        isCsdScoringEnabled: () => csdEnabledFlag,
        generateIterationSampleImage: vi.fn<typeof generateIterationSampleImage>(async () => {
          getJobContext()?.recordCost(0.05)
          return {
            interactionId: `int_auto_${Math.random()}`,
            imageDataUrl: makePngDataUrl(90, 90, 200),
            costUsd: 0.05,
          }
        }),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          getJobContext()?.recordCost(0.02)
          return {
            overallScore: 60,
            dimensionScores: [
              { dimension: 'medium', score: 60, gap: '需优化' },
              { dimension: 'linework', score: 60, gap: '需优化' },
              { dimension: 'lighting', score: 60, gap: '需优化' },
              { dimension: 'color', score: 60, gap: '需优化' },
              { dimension: 'proportion', score: 60, gap: '需优化' },
              { dimension: 'texture', score: 60, gap: '需优化' },
              { dimension: 'world', score: 60, gap: '需优化' },
              { dimension: 'mood', score: 60, gap: '需优化' },
            ],
            summary: '继续优化',
            suggestions: [
              {
                id: `sug_${Math.random()}`,
                action: 'add',
                dimension: 'mood',
                reason: '增强氛围',
                proposedTag: {
                  label: `氛围_${Math.random().toString(36).slice(2, 6)}`,
                  promptEn: 'rich atmospheric mood',
                  strength: 'notable',
                },
                status: 'pending',
              },
            ],
            estimatedCostUsd: 0.02,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: null,
          refCount: 1,
          status: 'failed' as const,
          error: 'mock onnx failure',
        })),
      },
    })

    // 1. Rejects targetCsdScore when 0 same-category refs exist
    await expect(
      engine.start(kinds.autoIterate, STYLES_SCOPE, {
        stylePackId: pack.id,
        config: {
          categories: ['character'],
          targetOverallScore: 85,
          targetCsdScore: 75,
          maxRounds: null,
          maxBudgetUsd: null,
        },
      })
    ).rejects.toThrow(/同品类参考图/)

    // 2. Rejects targetCsdScore when CSD is disabled in settings
    csdEnabledFlag = false
    await expect(
      engine.start(kinds.autoIterate, STYLES_SCOPE, {
        stylePackId: pack.id,
        config: {
          categories: ['character'],
          targetOverallScore: 85,
          targetCsdScore: 75,
          maxRounds: null,
          maxBudgetUsd: null,
        },
      })
    ).rejects.toThrow(/已.*关闭/)

    // 3. Rejects budget cap smaller than a single round's projected cost (~$0.069 for 2x 1K)
    csdEnabledFlag = true
    await expect(
      engine.start(kinds.autoIterate, STYLES_SCOPE, {
        stylePackId: pack.id,
        config: {
          categories: ['character'],
          targetOverallScore: 90,
          maxRounds: 5,
          maxBudgetUsd: 0.05,
        },
      })
    ).rejects.toThrow(/超过设定的预算上限/)

    // 4. Budget pre-projection stops after Round 1 (~$0.13 projected) instead of overshooting a $0.18 cap
    const budgetJob = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        maxRounds: 5,
        maxBudgetUsd: 0.18,
      },
    })
    const budgetDone = await engine.waitForJob(STYLES_SCOPE, budgetJob.id)
    expect(budgetDone.state).toBe('succeeded')
    const afterBudget = styleStore.getView(pack.id)!
    expect(afterBudget.lastAutoLoop?.stopReason).toBe('max_budget')
    expect(afterBudget.lastAutoLoop?.roundsExecuted).toBe(1)

    // 5. Runtime CSD failure stops immediately instead of spinning forever on unlimited caps
    styleStore.addReferenceImage(pack.id, {
      buffer: makePngBuffer(10, 20, 30),
      mimeType: 'image/png',
      label: '角色参考',
      category: 'character',
    })
    const csdFailJob = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        targetCsdScore: 80,
        maxRounds: null,
        maxBudgetUsd: null,
      },
    })
    const csdFailDone = await engine.waitForJob(STYLES_SCOPE, csdFailJob.id)
    expect(csdFailDone.state).toBe('succeeded')
    expect(styleStore.getView(pack.id)!.lastAutoLoop?.stopReason).toBe('error')
    expect(styleStore.getView(pack.id)!.lastAutoLoop?.roundsExecuted).toBe(1)
  })

  it('P1-1 & P1-6: eliminates pitch grammar contradictions, filters pixel tags on HD portrait dual-route, and exercises character portrait tRPC endpoints', async () => {
    const pixelDualPack = {
      techSpecs: {
        artRoute: 'pixel' as const,
        portraitRoute: 'hd_illustration' as const,
        perspective: 'rpg_classic' as const,
        defaultSpriteSize: 64 as const,
        tileUnitPx: 32,
        sourceRenderMode: 'native_pixel' as const,
      },
      tags: createStarterPixelHd2dTags(),
      excludedContentTags: [],
    }

    // HD Portrait dual-route must NOT emit global pixel-craft tags alongside `NOT pixelated`
    const portraitBlock = buildStyleGrammarPromptBlock(pixelDualPack, 'portrait')
    expect(portraitBlock).toContain('High-Res Portrait Dual-Route Lock')
    expect(portraitBlock).not.toContain('crisp 1px dark-tinted pixel outline')
    expect(portraitBlock).not.toContain('pixel-art')

    // Pitch sheets omit contradictory category default rules (`ZERO characters` / `transparent RGBA`)
    const mockupBlock = buildStyleGrammarPromptBlock(pixelDualPack, 'scene', {
      omitDefaultCategoryRule: true,
    })
    expect(mockupBlock).not.toContain('ZERO characters, UI frames, or text')
    const kvBlock = buildStyleGrammarPromptBlock(pixelDualPack, 'portrait', {
      omitDefaultCategoryRule: true,
    })
    expect(kvBlock).not.toContain('pure native transparent RGBA background')

    // Exercise character.generatePortrait & character.deletePortrait through actual tRPC caller
    const root = makeTmp()
    const stylesDir = path.join(root, 'styles')
    const gamesDir = path.join(root, 'games')
    const styleStore = createStylePackStore(stylesDir, { seedStarters: true })
    const gameStore = createGameProjectStore(gamesDir, styleStore)
    const engine = createJobEngine({ gamesRootDir: gamesDir, stylesRootDir: stylesDir })
    const pxStarter = styleStore.listStylePacks().find((p) => p.artRoute === 'pixel')!
    const game = gameStore.createGameProject({ name: '路由实测项目', stylePackId: pxStarter.id })
    vi.spyOn(gameStoreMod, 'loadGameProject').mockImplementation((id) =>
      gameStore.loadGameProject(id)
    )
    vi.spyOn(gameStoreMod, 'updateGameProject').mockImplementation((id, patch) =>
      gameStore.updateGameProject(id, patch)
    )
    vi.spyOn(gameStoreMod, 'getGameScopedStores').mockImplementation((id) =>
      gameStore.getScopedStores(id)
    )
    vi.spyOn(styleStoreMod, 'loadStylePack').mockImplementation((id, lookup) =>
      styleStore.loadStylePack(id, lookup)
    )
    vi.spyOn(styleStoreMod, 'readStyleAnchorDataUrl').mockImplementation((id, slot) =>
      styleStore.readStyleAnchorDataUrl(id, slot)
    )

    const charKinds = registerCharacterJobKinds(engine, {
      resolveGameContext: (gid) => {
        const g = gameStore.loadGameProject(gid)!
        const sp = styleStore.loadStylePack(g.stylePackId)!
        return {
          gameId: g.id,
          game: g,
          stylePack: sp,
          capabilities: sp.capabilities!,
          styleContext: { pack: sp, anchorDataUrl: null },
          portraitAnchorDataUrl: null,
          characterStore: gameStore.getScopedStores(g.id).characters,
        }
      },
      services: {
        buildCharacterBible: vi.fn(async () => ({
          bible: {
            characterName: '立绘路由角色',
            roleSummary: '炼金术士',
            silhouette: '修长披风',
            colorPalette: ['#c0d0e0', '#2b3a4a'],
            hairAndHead: '银色短发',
            outfitDetails: '深蓝法袍',
            accessoriesAndProps: '炼金烧瓶',
            lightingAndMaterials: '柔和丝绸与金属反光',
            proportions: '标准修长立绘比例',
            frontBackConsistencyNotes: '前后对称披风',
            negativeConstraints: '无现代元素',
          },
          interactionId: 'int_trpc_bible',
        })) as never,
        generateCharacterPortrait: vi.fn<typeof generateCharacterPortrait>(async () => ({
          interactionId: 'int_trpc_portrait',
          imageDataUrl: makePngDataUrl(180, 100, 160),
          estimatedCostUsd: 0.034,
        })),
      },
    })

    const charRouter = createCharacterRouter({
      engine,
      kinds: charKinds,
    })
    const charCaller = charRouter.createCaller({
      game,
      stylePack: styleStore.loadStylePack(game.stylePackId)!,
      capabilities: styleStore.loadStylePack(game.stylePackId)!.capabilities!,
      stores: gameStore.getScopedStores(game.id),
    } as never)

    const createdChar = await charCaller.create({
      gameId: game.id,
      name: '立绘路由角色',
      config: { ...TEST_CHARACTER_CONFIG, prompt: 'silver-haired alchemist' },
    })
    const jobRes = await charCaller.generatePortrait({
      gameId: game.id,
      characterId: createdChar.id,
      kind: 'full_body',
      label: '全身立绘',
      prompt: 'standing heroic pose',
    })
    const done = await engine.waitForJob({ kind: 'game', gameId: game.id }, jobRes.jobId)
    expect(done.state).toBe('succeeded')

    const afterGen = await charCaller.get({ gameId: game.id, id: createdChar.id })
    expect(afterGen.portraits).toHaveLength(1)

    const afterDel = await charCaller.deletePortrait({
      gameId: game.id,
      id: createdChar.id,
      portraitId: afterGen.portraits[0].id,
    })
    expect(afterDel.portraits).toHaveLength(0)
  })

  it('Follow-up Review #2, #5 & Small-2: computes subject-matched CSD deltas, persists duplicate rejections, and keeps autoIterate rounds/budget across retries', async () => {
    const root = makeTmp()
    const stylesDir = path.join(root, 'styles')
    const gamesDir = path.join(root, 'games')
    const styleStore = createStylePackStore(stylesDir, { seedStarters: false })
    const engine = createJobEngine({ gamesRootDir: gamesDir, stylesRootDir: stylesDir })
    const pack = styleStore.createStylePack({ name: '复查专项验证风格', tags: SAMPLE_TAGS })

    // Add both character and scene refs so CSD runs for both categories
    styleStore.addReferenceImage(pack.id, {
      buffer: makePngBuffer(10, 20, 30),
      mimeType: 'image/png',
      label: '角色参考',
      category: 'character',
    })
    styleStore.addReferenceImage(pack.id, {
      buffer: makePngBuffer(40, 80, 60),
      mimeType: 'image/png',
      label: '场景参考',
      category: 'scene',
    })

    // Deterministic CSD score per sample call order:
    // Round 1 (character): char_1=66, char_2=55 (avg=61)
    // Round 2 (character): char_1=64 (delta MUST be -2 vs 66, NOT +9 vs 55!), char_2=60 (delta=+5 vs 55), avg=62 (delta=+1)
    // Round 3 (scene):     scene_1=80, scene_2=82 (avg=81, delta MUST be null because category/subject set changed!)
    const csdSequence = [66, 55, 64, 60, 80, 82]
    let csdIdx = 0

    const kinds = registerStyleJobKinds(engine, {
      styleStore,
      services: {
        generateIterationSampleImage: vi.fn<typeof generateIterationSampleImage>(async (params) => ({
          interactionId: `int_${params.callLabel}_${Date.now()}_${Math.random()}`,
          imageDataUrl: makePngDataUrl(60, 90, 120),
          costUsd: 0.034,
        })),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => ({
          overallScore: 76,
          dimensionScores: [
            { dimension: 'medium', score: 76, gap: 'ok' },
            { dimension: 'linework', score: 76, gap: 'ok' },
            { dimension: 'lighting', score: 76, gap: 'ok' },
            { dimension: 'color', score: 76, gap: 'ok' },
            { dimension: 'proportion', score: 76, gap: 'ok' },
            { dimension: 'texture', score: 76, gap: 'ok' },
            { dimension: 'world', score: 76, gap: 'ok' },
            { dimension: 'mood', score: 76, gap: 'ok' },
          ],
          summary: '评估完成',
          suggestions: [
            {
              id: `sug_dup_${Date.now()}`,
              action: 'add',
              dimension: 'medium',
              reason: '重复已有标签测试',
              proposedTag: {
                label: SAMPLE_TAGS[0].label,
                promptEn: SAMPLE_TAGS[0].promptEn,
                strength: 'dominant',
              },
              status: 'pending',
            },
          ],
          estimatedCostUsd: 0.02,
        })),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: csdSequence[csdIdx++] ?? 70,
          refCount: 1,
          status: 'scored' as const,
          error: null,
        })),
      },
    })

    // Run 3 single-round iterations to verify subject-matched CSD deltas & cross-category guard
    const j1 = await engine.start(kinds.iterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      categories: ['character'],
    })
    expect((await engine.waitForJob(STYLES_SCOPE, j1.id)).state).toBe('succeeded')

    const j2 = await engine.start(kinds.iterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      categories: ['character'],
    })
    expect((await engine.waitForJob(STYLES_SCOPE, j2.id)).state).toBe('succeeded')

    const j3 = await engine.start(kinds.iterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      categories: ['scene'],
    })
    expect((await engine.waitForJob(STYLES_SCOPE, j3.id)).state).toBe('succeeded')

    const afterIter = styleStore.getView(pack.id)!
    expect(afterIter.iterations).toHaveLength(3)
    const r1 = afterIter.iterations![0]
    const r2 = afterIter.iterations![1]
    const r3 = afterIter.iterations![2]

    expect(r1.samples[0].csdScore).toBe(66)
    expect(r1.samples[1].csdScore).toBe(55)
    expect(r1.csdDelta).toBeNull()

    // Core Issue #2 assertion: Subject A (64) compares against Subject A (66) -> -2, NOT Subject B (55) -> +9!
    expect(r2.samples[0].csdScore).toBe(64)
    expect(r2.samples[0].csdDelta).toBe(-2)
    expect(r2.samples[1].csdScore).toBe(60)
    expect(r2.samples[1].csdDelta).toBe(5)
    expect(r2.csdDelta).toBe(1) // avg 62 - avg 61

    // Different category/subject set must NOT subtract from character Round 2
    expect(r3.samples[0].csdDelta).toBeNull()
    expect(r3.samples[1].csdDelta).toBeNull()
    expect(r3.csdDelta).toBeNull()

    // Small Issue #2: autoAcceptUnlockedSuggestions persists 'rejected' even when appliedCount === 0
    const dupRes = styleStore.autoAcceptUnlockedSuggestions(pack.id, r1.id)
    expect(dupRes.appliedCount).toBe(0)
    const persistedR1 = styleStore.getView(pack.id)!.iterations!.find((r) => r.id === r1.id)!
    expect(persistedR1.suggestions[0].status).toBe('rejected')

    // Issue #5: autoIterate retry accumulates roundsExecuted & totalCostUsd across retry (never resets to 0)
    const retryPack = styleStore.createStylePack({ name: '自动连跑重试累计测试', tags: SAMPLE_TAGS })
    let autoEvalCalls = 0
    let checkpointStopReasonDuringRun: string | undefined
    const retryKinds = registerStyleJobKinds(engine, {
      styleStore,
      services: {
        generateIterationSampleImage: vi.fn<typeof generateIterationSampleImage>(async (params) => {
          getJobContext()?.recordCost(0.05)
          return {
            interactionId: `int_retry_${params.callLabel}`,
            imageDataUrl: makePngDataUrl(80, 110, 140),
            costUsd: 0.05,
          }
        }),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          autoEvalCalls += 1
          if (autoEvalCalls === 2) {
            // Capture the intermediate checkpoint persisted right after Round 1 before Round 2 fails
            checkpointStopReasonDuringRun = styleStore.getView(retryPack.id)!.lastAutoLoop?.stopReason
            throw new Error('simulated transient eval timeout on Round 2')
          }
          getJobContext()?.recordCost(0.02)
          return {
            overallScore: 72 + autoEvalCalls * 3,
            dimensionScores: [
              { dimension: 'medium', score: 75, gap: 'ok' },
              { dimension: 'linework', score: 75, gap: 'ok' },
              { dimension: 'lighting', score: 75, gap: 'ok' },
              { dimension: 'color', score: 75, gap: 'ok' },
              { dimension: 'proportion', score: 75, gap: 'ok' },
              { dimension: 'texture', score: 75, gap: 'ok' },
              { dimension: 'world', score: 75, gap: 'ok' },
              { dimension: 'mood', score: 75, gap: 'ok' },
            ],
            summary: '自动连跑单轮',
            suggestions: [
              {
                id: `sug_auto_${autoEvalCalls}`,
                action: 'add',
                dimension: 'mood',
                reason: '补充氛围',
                proposedTag: {
                  label: `氛围层次_${autoEvalCalls}`,
                  promptEn: `atmospheric depth layer ${autoEvalCalls}`,
                  strength: 'subtle',
                },
                status: 'pending',
              },
            ],
            estimatedCostUsd: 0.02,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: null,
          refCount: 0,
          status: 'no_category_refs' as const,
          error: null,
        })),
      },
    })

    const autoJob1 = await engine.start(retryKinds.autoIterate, STYLES_SCOPE, {
      stylePackId: retryPack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        maxRounds: 2,
        maxBudgetUsd: 0.5,
      },
    })
    const termFail = await engine.waitForJob(STYLES_SCOPE, autoJob1.id)
    expect(termFail.state).toBe('failed')
    expect(checkpointStopReasonDuringRun).toBe('interrupted')

    const midSummary = styleStore.getView(retryPack.id)!.lastAutoLoop!
    expect(midSummary.batchId).toBeTruthy()
    expect(midSummary.roundsExecuted).toBe(1)
    expect(midSummary.totalCostUsd).toBeGreaterThanOrEqual(0.088)

    // Retry MUST continue from roundsExecuted=1 and stop at total 2 rounds (max_rounds), never running 3!
    const autoRetry = await engine.retry(STYLES_SCOPE, autoJob1.id)
    const termRetry = await engine.waitForJob(STYLES_SCOPE, autoRetry.id)
    expect(termRetry.state).toBe('succeeded')

    const finalView = styleStore.getView(retryPack.id)!
    expect(finalView.iterations).toHaveLength(2)
    expect(finalView.lastAutoLoop?.roundsExecuted).toBe(2)
    expect(finalView.lastAutoLoop?.stopReason).toBe('max_rounds')
    expect(finalView.lastAutoLoop?.totalCostUsd).toBeGreaterThan(midSummary.totalCostUsd)
  })
})
