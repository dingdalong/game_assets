import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobScope } from '../../../shared/jobs.js'
import { buildStyleArtBibleMarkdown } from '../../../shared/styleTagPresets.js'
import type { StyleTag } from '../../../shared/types.js'
import type {
  auditStyleBenchmarks,
  brainstormStyleDirections,
  evaluateIterationRound,
  extractStyleFromReferences,
  generateSingleBenchmarkImage,
  generateStylePitchImage,
  proposeExploreVariants,
} from '../../services/styleDirector.js'
import { billingStore } from '../../storage/billingStore.js'
import { createStylePackStore, type StylePackStore } from '../../storage/stylePackStore.js'
import { getJobContext } from '../jobContext.js'
import { createJobEngine, type JobEngine } from '../jobEngine.js'
import { registerStyleJobKinds, type StylePitchCharacterRef } from '../kinds/styleJobs.js'
import { createStylesRouter } from '../../trpc/routers/styles.js'

function makeTestPngDataUrl(r: number, g: number, b: number): string {
  const png = new PNG({ width: 8, height: 8 })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = 255
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
}

const STYLES_SCOPE: JobScope = { kind: 'styles' }

const BASE_TAGS: StyleTag[] = [
  {
    id: 'med_cel',
    dimension: 'medium',
    label: '日系赛璐璐',
    promptEn: 'Japanese anime cel-shaded 2D illustration',
    strength: 'dominant',
    locked: true,
    source: 'preset',
  },
  {
    id: 'light_soft',
    dimension: 'lighting',
    label: '柔和散射光',
    promptEn: 'soft diffused daylight with gentle shadows',
    strength: 'notable',
    locked: false,
    source: 'user',
  },
  {
    id: 'color_warm',
    dimension: 'color',
    label: '温暖明快色板',
    promptEn: 'warm sunlit palette with clean saturation',
    strength: 'notable',
    locked: false,
    source: 'user',
  },
]

async function waitForJobTerminal(engine: JobEngine, scope: JobScope, jobId: string) {
  for (let i = 0; i < 80; i++) {
    const job = engine.get(scope, jobId)
    if (job && job.state !== 'running') return job
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`Job ${jobId} did not finish in time`)
}

describe('Phase 2 Style Lab jobs: brainstorm, explore, autoIterate, pitch & art bible export', () => {
  let tmpRoot: string
  let store: StylePackStore
  let engine: JobEngine

  beforeEach(() => {
    billingStore.reset({ clearTombstones: true })
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-style-p2-'))
    const stylesRootDir = path.join(tmpRoot, 'styles')
    const gamesRootDir = path.join(tmpRoot, 'games')
    store = createStylePackStore(stylesRootDir, { seedStarters: false })
    engine = createJobEngine({ gamesRootDir, stylesRootDir })
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('brainstorms 4 style directions, applies one preserving locked tags, and derives a competing child pack', async () => {
    const pack = store.createStylePack({
      name: '无图测试包',
      tags: BASE_TAGS,
    })

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        brainstormStyleDirections: vi.fn<typeof brainstormStyleDirections>(async () => ({
          proposals: [
            {
              id: 'dir_1',
              title: '厚涂暗黑童话',
              tagline: '浓郁烛火与油画质感',
              rationale: '强调神秘地牢氛围',
              artRoute: 'hd_2d',
              portraitRoute: 'match_game',
              previewCategory: 'character',
              previewPrompt: 'dark fantasy lantern bearer',
              tags: [
                {
                  id: 'med_oil',
                  dimension: 'medium',
                  label: '厚涂油画',
                  promptEn: 'painterly gouache brushwork',
                  strength: 'dominant',
                  locked: false,
                  source: 'preset',
                },
                {
                  id: 'mood_gothic',
                  dimension: 'mood',
                  label: '神秘哥特',
                  promptEn: 'mysterious candlelit gothic mood',
                  strength: 'notable',
                  locked: false,
                  source: 'preset',
                },
              ],
              createdAt: new Date().toISOString(),
            },
            {
              id: 'dir_2',
              title: '清新水彩绘本',
              tagline: '柔和阳光与清透色层',
              rationale: '适合治愈冒险题材',
              artRoute: 'hd_2d',
              portraitRoute: 'match_game',
              previewCategory: 'character',
              previewPrompt: 'cozy storybook explorer',
              tags: [
                {
                  id: 'mood_cozy',
                  dimension: 'mood',
                  label: '温暖治愈',
                  promptEn: 'warm uplifting storybook mood',
                  strength: 'dominant',
                  locked: false,
                  source: 'preset',
                },
              ],
              createdAt: new Date().toISOString(),
            },
          ],
          estimatedCostUsd: 0.002,
        })),
        generateIterationSampleImage: vi.fn(async () => ({
          interactionId: 'int_bs_1',
          imageDataUrl: makeTestPngDataUrl(90, 140, 220),
          costUsd: 0.0336,
        })),
      },
    })

    const started = await engine.start(kinds.brainstorm, STYLES_SCOPE, {
      stylePackId: pack.id,
      prompt: '黑暗奇幻炼金术士冒险 RPG',
      previewCategory: 'character',
    })
    const done = await waitForJobTerminal(engine, STYLES_SCOPE, started.id)
    expect(done.state).toBe('succeeded')

    const viewAfter = store.getView(pack.id)!
    expect(viewAfter.brainstormProposals).toHaveLength(2)
    expect(viewAfter.brainstormProposals![0].imageUrl).toContain('/api/assets/style/')

    // Adopting dir_1 MUST preserve the locked tag `med_cel` while bringing in new unlocked tags
    const applied = store.applyBrainstormProposal(pack.id, 'dir_1')
    expect(applied.tags.find((t) => t.id === 'med_cel')?.locked).toBe(true)
    expect(applied.tags.some((t) => t.id === 'mood_gothic')).toBe(true)

    // Deriving dir_2 creates a derived child StylePack with sparse tag overrides
    const derived = store.deriveFromBrainstormProposal(pack.id, { proposalId: 'dir_2' })
    expect(derived.parentStylePackId).toBe(pack.id)
    expect(derived.tags.some((t) => t.id === 'mood_cozy')).toBe(true)
    expect(derived.tags.find((t) => t.id === 'med_cel')?.locked).toBe(true)
  })

  it('runs micro-variant explore and merges liked variant diffs while strictly protecting locked tags', async () => {
    const pack = store.createStylePack({ name: '探索风格包', tags: BASE_TAGS })

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        proposeExploreVariants: vi.fn<typeof proposeExploreVariants>(async () => ({
          variants: [
            {
              id: 'var_a',
              title: '戏剧暖侧光',
              changeSummary: '把散射光改成暖金戏剧侧光',
              mutatedDimensions: ['lighting'],
              tagChanges: [
                {
                  action: 'update',
                  dimension: 'lighting',
                  targetTagId: 'light_soft',
                  proposedTag: {
                    label: '暖金戏剧侧光',
                    promptEn: 'dramatic warm golden rim lighting',
                    strength: 'dominant',
                  },
                },
                // Attempt to mutate a LOCKED tag — must be silently blocked by locked-tag guard!
                {
                  action: 'remove',
                  dimension: 'medium',
                  targetTagId: 'med_cel',
                },
              ],
              vote: null,
            },
            {
              id: 'var_b',
              title: '冷雾月光',
              changeSummary: '切为冷蓝月光氛围',
              mutatedDimensions: ['lighting', 'mood'],
              tagChanges: [
                {
                  action: 'add',
                  dimension: 'mood',
                  proposedTag: {
                    label: '清冷月夜',
                    promptEn: 'cool misty moonlit atmosphere',
                    strength: 'notable',
                  },
                },
              ],
              vote: null,
            },
          ],
          estimatedCostUsd: 0.001,
        })),
        generateIterationSampleImage: vi.fn(async () => ({
          interactionId: 'int_ex_1',
          imageDataUrl: makeTestPngDataUrl(180, 110, 60),
          costUsd: 0.0336,
        })),
      },
    })

    const started = await engine.start(kinds.explore, STYLES_SCOPE, {
      stylePackId: pack.id,
      category: 'character',
      count: 2,
    })
    const done = await waitForJobTerminal(engine, STYLES_SCOPE, started.id)
    expect(done.state).toBe('succeeded')

    const afterExplore = store.getView(pack.id)!
    expect(afterExplore.exploreRounds).toHaveLength(1)
    const roundId = afterExplore.exploreRounds![0].id

    // Like variant A -> updates light_soft, preserves locked med_cel!
    const afterLike = store.voteExploreVariant(pack.id, {
      roundId,
      variantId: 'var_a',
      vote: 'liked',
    })
    expect(afterLike.tags.find((t) => t.id === 'light_soft')?.label).toBe('暖金戏剧侧光')
    expect(afterLike.tags.find((t) => t.id === 'med_cel')?.locked).toBe(true)

    // Dislike variant B -> marks vote without mutating tags
    const afterDislike = store.voteExploreVariant(pack.id, {
      roundId,
      variantId: 'var_b',
      vote: 'disliked',
    })
    expect(afterDislike.tags.some((t) => t.label === '清冷月夜')).toBe(false)
    expect(
      afterDislike.exploreRounds![0].variants.find((v) => v.id === 'var_b')?.vote
    ).toBe('disliked')
  })

  it('autoIterate supports unlimited rounds/budget (null) and stops cleanly on target_reached', async () => {
    const pack = store.createStylePack({ name: '自动连跑达标包', tags: BASE_TAGS })
    let evalCall = 0

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async () => ({
          interactionId: `int_auto_${evalCall}`,
          imageDataUrl: makeTestPngDataUrl(50, 180, 120),
          costUsd: 0.03,
        })),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          evalCall += 1
          const score = evalCall === 1 ? 74 : evalCall === 2 ? 81 : 88
          return {
            overallScore: score,
            dimensionScores: [
              { dimension: 'medium', score, gap: 'ok' },
              { dimension: 'linework', score, gap: 'ok' },
              { dimension: 'lighting', score, gap: 'ok' },
              { dimension: 'color', score, gap: 'ok' },
              { dimension: 'proportion', score, gap: 'ok' },
              { dimension: 'texture', score, gap: 'ok' },
              { dimension: 'world', score, gap: 'ok' },
              { dimension: 'mood', score, gap: 'ok' },
            ],
            summary: `第 ${evalCall} 轮综合 ${score} 分`,
            suggestions: [
              {
                id: `sug_${evalCall}_1`,
                action: 'add',
                dimension: 'texture',
                reason: '补充细节质感',
                proposedTag: {
                  label: `质感补强 ${evalCall}`,
                  promptEn: `crisp surface texture detail pass ${evalCall}`,
                  strength: 'notable',
                },
                status: 'pending',
              },
            ],
            estimatedCostUsd: 0.002,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: null,
          refCount: 0,
          status: 'no_category_refs' as const,
        })),
      },
    })

    const started = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 85,
        targetCsdScore: null,
        maxRounds: null,
        maxBudgetUsd: null,
      },
    })
    const done = await waitForJobTerminal(engine, STYLES_SCOPE, started.id)
    expect(done.state).toBe('succeeded')

    const finalView = store.getView(pack.id)!
    expect(finalView.iterations).toHaveLength(3)
    expect(finalView.lastAutoLoop?.stopReason).toBe('target_reached')
    expect(finalView.lastAutoLoop?.roundsExecuted).toBe(3)
    expect(finalView.lastAutoLoop?.initialScore).toBe(74)
    expect(finalView.lastAutoLoop?.finalScore).toBe(88)
    expect(finalView.lastAutoLoop?.appliedSuggestionCount).toBe(2)
  })

  it('autoIterate stops cleanly on max_rounds and max_budget caps', async () => {
    const packA = store.createStylePack({ name: '轮次上限包', tags: BASE_TAGS })
    const packB = store.createStylePack({ name: '预算上限包', tags: BASE_TAGS })

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async () => {
          getJobContext()?.recordCost(0.06)
          return {
            interactionId: 'int_cap',
            imageDataUrl: makeTestPngDataUrl(100, 100, 200),
            costUsd: 0.06,
          }
        }),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          getJobContext()?.recordCost(0.03)
          return {
            overallScore: 72,
            dimensionScores: [{ dimension: 'medium', score: 72, gap: 'low' }],
            summary: '未达标',
            suggestions: [
              {
                id: `sug_${Math.random().toString(36).slice(2, 6)}`,
                action: 'add',
                dimension: 'texture',
                reason: '继续补强',
                proposedTag: {
                  label: `补强_${Math.random().toString(36).slice(2, 5)}`,
                  promptEn: 'refined texture',
                  strength: 'subtle',
                },
                status: 'pending',
              },
            ],
            estimatedCostUsd: 0.03,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: null,
          refCount: 0,
          status: 'no_category_refs' as const,
        })),
      },
    })

    // 1. max_rounds = 2
    const jobA = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: packA.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        maxRounds: 2,
        maxBudgetUsd: null,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, jobA.id)).state).toBe('succeeded')
    const viewA = store.getView(packA.id)!
    expect(viewA.lastAutoLoop?.stopReason).toBe('max_rounds')
    expect(viewA.lastAutoLoop?.roundsExecuted).toBe(2)

    // 2. max_budget = $0.18 (projected 1 round ~$0.13, actual round costs 2 * $0.06 + $0.03 = $0.15 -> stops after Round 1)
    const jobB = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: packB.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        maxRounds: null,
        maxBudgetUsd: 0.18,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, jobB.id)).state).toBe('succeeded')
    const viewB = store.getView(packB.id)!
    expect(viewB.lastAutoLoop?.stopReason).toBe('max_budget')
    expect(viewB.lastAutoLoop?.roundsExecuted).toBe(1)
  })

  it('generates 16:9 pitch mockup & key visual referencing category anchors + characters, and exports Markdown spec', async () => {
    const pack = store.createStylePack({
      name: '立项展示风格',
      tags: BASE_TAGS,
      excludedContentTags: ['白发', '大红披风'],
    })
    // Pitch step requires at least 1 benchmark ready
    const pngBuf = Buffer.from(makeTestPngDataUrl(40, 120, 80).split(',')[1], 'base64')
    store.saveBenchmarkVersion(pack.id, {
      slot: 'neutral_char',
      pngBuffer: pngBuf,
      labelZh: '小人 · 中立标杆',
      prompt: 'neutral traveler',
    })
    store.saveBenchmarkVersion(pack.id, {
      slot: 'scene_tile',
      pngBuffer: pngBuf,
      labelZh: '场景 · 无缝地砖',
      prompt: 'stone floor tile',
    })

    const pitchSpy = vi.fn<typeof generateStylePitchImage>(async () => ({
      interactionId: 'int_pitch_1',
      imageDataUrl: makeTestPngDataUrl(20, 90, 160),
      costUsd: 0.0504,
    }))

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      readCharacterPitchRef: vi.fn(
        (_gid: string, charId: string, preferPortrait: boolean): StylePitchCharacterRef => ({
          id: charId,
          name: '林青羽',
          role: preferPortrait ? 'portrait' : 'master',
          dataUrl: makeTestPngDataUrl(200, 50, 80),
        })
      ),
      services: {
        generateStylePitchImage: pitchSpy,
      },
    })

    const started = await engine.start(kinds.pitch, STYLES_SCOPE, {
      stylePackId: pack.id,
      slot: 'mockup_16_9',
      gameId: 'game_demo',
      characterIds: ['char_1'],
      customPrompt: '两位英雄站在石板遗迹广场',
    })
    const done = await waitForJobTerminal(engine, STYLES_SCOPE, started.id)
    expect(done.state).toBe('succeeded')

    expect(pitchSpy).toHaveBeenCalledTimes(1)
    const callArg = pitchSpy.mock.calls[0]![0]
    expect(callArg.slot).toBe('mockup_16_9')
    expect(callArg.categoryAnchors.length).toBeGreaterThanOrEqual(2)
    expect(callArg.characterRefs).toHaveLength(1)
    expect(callArg.characterRefs[0].role).toBe('master')

    const view = store.getView(pack.id)!
    expect(view.progress.hasPitch).toBe(true)
    expect(view.pitchAssets?.mockup_16_9?.imageUrl).toContain('/api/assets/style/')
    expect(view.versions.some((v) => v.slot === 'pitch:mockup_16_9')).toBe(true)

    // Verify Art Direction Spec Markdown Export ($0)
    const md = buildStyleArtBibleMarkdown(view)
    expect(md).toContain('# 立项展示风格 — 美术风格规范')
    expect(md).toContain('日系赛璐璐')
    expect(md).toContain('白发')
    expect(md).toContain('世界尺寸与工程标尺')
  })

  it('persists finished style.explore variants incrementally and recovers them on retry without losing completed images', async () => {
    const pack = store.createStylePack({ name: '渐进保存探索包', tags: BASE_TAGS })
    let failSecond = true

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        proposeExploreVariants: vi.fn<typeof proposeExploreVariants>(async () => ({
          variants: [
            {
              id: 'var_a',
              title: '高对比暖光',
              changeSummary: '暖光强化',
              mutatedDimensions: ['lighting'],
              tagChanges: [],
              vote: null,
            },
            {
              id: 'var_b',
              title: '冷青月光',
              changeSummary: '冷调月光',
              mutatedDimensions: ['mood'],
              tagChanges: [],
              vote: null,
            },
          ],
          estimatedCostUsd: 0.01,
        })),
        generateIterationSampleImage: vi.fn(async (params) => {
          const isSecond = params.callLabel === 'explore-1'
          if (isSecond && failSecond) {
            throw new Error('transient network failure on variant B')
          }
          getJobContext()?.recordCost(0.036)
          return {
            interactionId: isSecond ? 'int_exp_b' : 'int_exp_a',
            imageDataUrl: makeTestPngDataUrl(isSecond ? 40 : 200, 100, 120),
            costUsd: 0.036,
          }
        }),
      },
    })

    // First run: variant A succeeds & is persisted immediately; variant B fails
    const job1 = await engine.start(kinds.explore, STYLES_SCOPE, {
      stylePackId: pack.id,
      count: 2,
      category: 'character',
    })
    const done1 = await waitForJobTerminal(engine, STYLES_SCOPE, job1.id)
    expect(done1.state).toBe('partial')

    const midView = store.getView(pack.id)!
    expect(midView.exploreRounds).toHaveLength(1)
    const renderedAfterFail = midView.exploreRounds![0].variants.filter((v) => Boolean(v.imageUrl))
    expect(renderedAfterFail).toHaveLength(1)
    expect(renderedAfterFail[0].title).toBe('高对比暖光')

    // Retry: variant A is skipped (recovered from vStore), variant B finishes & joins the same round
    failSecond = false
    const job2 = await engine.retry(STYLES_SCOPE, job1.id)
    const done2 = await waitForJobTerminal(engine, STYLES_SCOPE, job2.id)
    expect(done2.state).toBe('succeeded')

    const finalView = store.getView(pack.id)!
    expect(finalView.exploreRounds).toHaveLength(1)
    expect(finalView.exploreRounds![0].variants.filter((v) => Boolean(v.imageUrl))).toHaveLength(2)
  })

  it('includes previously billed interaction costs in autoIterate budget cap when samples resume at $0', async () => {
    const pack = store.createStylePack({ name: '续传预算守卫包', tags: BASE_TAGS })
    let failEvalOnce = true
    const intIdByLabel = new Map<string, string>()
    let nextIntNum = 1

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async (params) => {
          const callLabel = params.callLabel ?? 'sample'
          let intId = intIdByLabel.get(callLabel)
          if (!intId) {
            intId = `int_resumed_budget_${nextIntNum++}`
            intIdByLabel.set(callLabel, intId)
          }
          // Simulate real geminiClient behavior: record interactionId in JobContext & bill ONCE in billingStore
          const alreadyBilled = billingStore.hasInteraction(intId)
          await getJobContext()?.recordInteraction(callLabel, intId)
          if (!alreadyBilled) {
            billingStore.record({
              interactionId: intId,
              model: 'gemini-nano-banana-3',
              lane: 'image',
              label: callLabel,
              scopeKey: 'styles',
              costUsd: 0.07,
              costSource: 'usage',
              status: 'completed',
              breakdown: {
                inputUsd: 0.004,
                outputMediaUsd: 0.0504,
                outputTextUsd: 0,
                thoughtUsd: 0.0156,
              },
              tokens: {
                input: 2667,
                cached: 0,
                outputImage: 1680,
                outputVideo: 0,
                outputText: 0,
                thought: 2080,
                total: 6427,
              },
            })
          }
          return {
            interactionId: intId,
            imageDataUrl: makeTestPngDataUrl(80, 120, 200),
            costUsd: alreadyBilled ? 0 : 0.07,
          }
        }),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          if (failEvalOnce) {
            failEvalOnce = false
            throw new Error('simulated crash after samples paid in billingStore')
          }
          getJobContext()?.recordCost(0.02)
          return {
            overallScore: 70,
            dimensionScores: [{ dimension: 'medium', score: 70, gap: 'low' }],
            summary: '未达标',
            suggestions: [
              {
                id: `sug_${Math.random().toString(36).slice(2, 6)}`,
                action: 'add',
                dimension: 'texture',
                reason: '继续补强',
                proposedTag: {
                  label: `精细纹理_${Math.random().toString(36).slice(2, 5)}`,
                  promptEn: 'refined texture',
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
        })),
      },
    })

    // Attempt 1: generates & pays $0.14 for both samples in billingStore, then crashes abruptly before lastAutoLoop saved
    const first = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        maxRounds: 5,
        maxBudgetUsd: 0.18,
      },
    })
    const firstDone = await waitForJobTerminal(engine, STYLES_SCOPE, first.id)
    expect(firstDone.state).toBe('failed')
    // Clear `lastAutoLoop` to simulate a hard kill -9 crash during Round 1 where catch() never ran
    store.updateStylePack(pack.id, { lastAutoLoop: null })

    // Retry: samples resume at $0 from prior interactions, eval costs $0.02.
    // Total round spend must count $0.14 (prior billed) + $0.02 (eval) = $0.16, so next round would exceed $0.18 -> stops after Round 1!
    const retried = await engine.retry(STYLES_SCOPE, first.id)
    const done = await waitForJobTerminal(engine, STYLES_SCOPE, retried.id)
    expect(done.state).toBe('succeeded')
    const view = store.getView(pack.id)!
    expect(view.lastAutoLoop?.stopReason).toBe('max_budget')
    expect(view.lastAutoLoop?.roundsExecuted).toBe(1)
    expect(view.lastAutoLoop?.totalCostUsd).toBeCloseTo(0.16, 4)
  })

  it('autoIterate supports nullable targetOverallScore (all-unlimited, pure CSD target, and >100 finite limits)', async () => {
    const packNoTarget = store.createStylePack({ name: '无目标分自由打磨包', tags: BASE_TAGS })
    const packCsdOnly = store.createStylePack({ name: '纯CSD目标包', tags: BASE_TAGS })
    const refPng = Buffer.from(makeTestPngDataUrl(90, 120, 150).split(',')[1], 'base64')
    store.addReferenceImage(packCsdOnly.id, {
      buffer: refPng,
      mimeType: 'image/png',
      label: '角色参考',
      category: 'character',
    })

    let evalCount = 0
    let csdCallCount = 0

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async (params) => ({
          interactionId: `int_null_target_${params.callLabel}_${Date.now()}`,
          imageDataUrl: makeTestPngDataUrl(70, 140, 200),
          costUsd: 0.04,
        })),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          evalCount += 1
          return {
            overallScore: 68 + evalCount,
            dimensionScores: [{ dimension: 'medium', score: 68 + evalCount, gap: 'ok' }],
            summary: `轮次 ${evalCount}`,
            suggestions:
              evalCount === 2
                ? []
                : [
                    {
                      id: `sug_nt_${evalCount}`,
                      action: 'add',
                      dimension: 'texture',
                      reason: '细节微调',
                      proposedTag: {
                        label: `细节_${evalCount}`,
                        promptEn: `crisp texture ${evalCount}`,
                        strength: 'subtle',
                      },
                      status: 'pending',
                    },
                  ],
            estimatedCostUsd: 0.01,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async (params) => {
          if (params.referenceBuffers.length === 0) {
            return { score: null, refCount: 0, status: 'no_category_refs' as const }
          }
          csdCallCount += 1
          // Round 1 (2 samples) -> 72; Round 2 (2 samples) -> 84 (>= 80 target)
          return { score: csdCallCount <= 2 ? 72 : 84, refCount: 1, status: 'scored' as const }
        }),
      },
    })

    // 1. All limits null (including targetOverallScore: null) -> MUST NOT stop spuriously on Round 1; stops on Round 2 when suggestions run out
    const job1 = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: packNoTarget.id,
      config: {
        categories: ['character'],
        targetOverallScore: null,
        targetCsdScore: null,
        maxRounds: null,
        maxBudgetUsd: null,
        maxStaleRounds: null,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, job1.id)).state).toBe('succeeded')
    const view1 = store.getView(packNoTarget.id)!
    expect(view1.lastAutoLoop?.stopReason).toBe('no_applicable_suggestions')
    expect(view1.lastAutoLoop?.roundsExecuted).toBe(2)

    // 2. Pure CSD target (targetOverallScore: null, targetCsdScore: 80) + finite limits > 100 (250 rounds, $500)
    evalCount = 0
    const job2 = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: packCsdOnly.id,
      config: {
        categories: ['character'],
        targetOverallScore: null,
        targetCsdScore: 80,
        maxRounds: 250,
        maxBudgetUsd: 500,
        maxStaleRounds: null,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, job2.id)).state).toBe('succeeded')
    const view2 = store.getView(packCsdOnly.id)!
    expect(view2.lastAutoLoop?.stopReason).toBe('target_reached')
    expect(view2.lastAutoLoop?.roundsExecuted).toBe(2)
    expect(view2.lastAutoLoop?.finalCsdScore).toBe(84)
  })

  it('autoIterate stops on maxStaleRounds, tracks bestRoundId without auto-overwriting tags, and supports restoreIterationRound with lock guard', async () => {
    const pack = store.createStylePack({
      name: '连续无提升止损与快照恢复包',
      tags: BASE_TAGS,
      excludedContentTags: ['白发'],
    })

    const scoreSeq = [82, 80, 79]
    let roundIdx = 0

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async (params) => ({
          interactionId: `int_stale_${params.callLabel}`,
          imageDataUrl: makeTestPngDataUrl(110, 90, 170),
          costUsd: 0.04,
        })),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          const s = scoreSeq[roundIdx] ?? 75
          roundIdx += 1
          return {
            overallScore: s,
            dimensionScores: [{ dimension: 'medium', score: s, gap: 'ok' }],
            summary: `得分 ${s}`,
            suggestions: [
              {
                id: `sug_stale_${roundIdx}`,
                action: 'add',
                dimension: 'mood',
                reason: '氛围微调',
                proposedTag: {
                  label: `氛围变体_${roundIdx}`,
                  promptEn: `mood shift ${roundIdx}`,
                  strength: 'subtle',
                },
                status: 'pending',
              },
            ],
            estimatedCostUsd: 0.01,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: null,
          refCount: 0,
          status: 'no_category_refs' as const,
        })),
      },
    })

    const started = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        targetCsdScore: null,
        maxRounds: null,
        maxBudgetUsd: null,
        maxStaleRounds: 2,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, started.id)).state).toBe('succeeded')

    const afterRun = store.getView(pack.id)!
    expect(afterRun.lastAutoLoop?.stopReason).toBe('max_stale_rounds')
    expect(afterRun.lastAutoLoop?.roundsExecuted).toBe(3)
    expect(afterRun.lastAutoLoop?.bestScore).toBe(82)
    expect(afterRun.lastAutoLoop?.bestRoundNumber).toBe(1)
    expect(afterRun.lastAutoLoop?.bestRoundId).toBe(afterRun.iterations![0].id)
    // Auto run does NOT silently overwrite latest tags (Round 1 & 2 suggestions remain applied)
    expect(afterRun.tags.some((t) => t.label === '氛围变体_1')).toBe(true)

    // User manually restores Round 1's snapshot via history review
    const restored = store.restoreIterationRound(pack.id, afterRun.lastAutoLoop!.bestRoundId!)
    expect(restored.tags.map((t) => t.id)).toEqual(BASE_TAGS.map((t) => t.id))
    expect(restored.excludedContentTags).toEqual(['白发'])

    // Locked style pack blocks restoreIterationRound
    store.saveBenchmarkVersion(pack.id, {
      slot: 'neutral_char',
      pngBuffer: Buffer.from(makeTestPngDataUrl(20, 20, 20).split(',')[1], 'base64'),
      labelZh: '中立标杆',
      prompt: 'traveler',
    })
    store.updateStylePack(pack.id, { status: 'locked' })
    expect(() =>
      store.restoreIterationRound(pack.id, afterRun.lastAutoLoop!.bestRoundId!)
    ).toThrow(/已锁定/)
  })

  it('autoIterate supports full-flow extract -> iterate -> benchmark on a 0-tag pack, skips benchmark when budget is tight, and resumes Stage 3 on retry', async () => {
    const pack = store.createStylePack({ name: '全流程一条龙包', tags: [] })
    const refPng = Buffer.from(makeTestPngDataUrl(40, 140, 90).split(',')[1], 'base64')
    store.addReferenceImage(pack.id, {
      buffer: refPng,
      mimeType: 'image/png',
      label: '森林场景参考',
      category: 'auto',
    })

    const extractSpy = vi.fn<typeof extractStyleFromReferences>(async () => ({
      suggestedName: '森林手绘风',
      techSpecs: pack.techSpecs,
      tags: BASE_TAGS,
      excludedContentTags: ['现代路灯'],
      referenceCategories: [{ refIndex: 0, category: 'scene' }],
      estimatedCostUsd: 0.01,
    }))
    const evalSpy = vi.fn<typeof evaluateIterationRound>(async () => {
      getJobContext()?.recordCost(0.01)
      return {
        overallScore: 89,
        dimensionScores: [{ dimension: 'medium', score: 89, gap: '极佳' }],
        summary: '首轮即达标',
        suggestions: [],
        estimatedCostUsd: 0.01,
      }
    })
    let failBenchOnce = true
    const benchSpy = vi.fn<typeof generateSingleBenchmarkImage>(async (params) => {
      if (params.slot === 'contrast_char' && failBenchOnce) {
        failBenchOnce = false
        throw new Error('simulated transient Stage 3 error')
      }
      getJobContext()?.recordCost(0.05)
      return {
        interactionId: `int_bench_${params.slot}_${Date.now()}`,
        imageDataUrl: makeTestPngDataUrl(80, 160, 120),
        costUsd: 0.05,
      }
    })
    const auditSpy = vi.fn<typeof auditStyleBenchmarks>(async () => ({
      audit: {
        styleConsistencyScore: 91,
        antiBleedScore: 94,
        passed: true,
        summary: '试样通过',
        leakedElements: [],
        suggestions: [],
      },
      estimatedCostUsd: 0.01,
    }))

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        extractStyleFromReferences: extractSpy,
        generateIterationSampleImage: vi.fn(async (params) => {
          getJobContext()?.recordCost(0.05)
          return {
            interactionId: `int_ff_${params.callLabel}`,
            imageDataUrl: makeTestPngDataUrl(60, 130, 80),
            costUsd: 0.05,
          }
        }),
        evaluateIterationRound: evalSpy,
        generateSingleBenchmarkImage: benchSpy,
        auditStyleBenchmarks: auditSpy,
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: 82,
          refCount: 1,
          status: 'scored' as const,
        })),
      },
    })

    // Attempt 1: Stage 1 extracts & classifies 'auto' -> 'scene', Stage 2 hits 89 >= 85 on ['scene'], Stage 3 fails on contrast_char
    const first = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: [],
        targetOverallScore: 85,
        targetCsdScore: 75,
        maxRounds: null,
        maxBudgetUsd: null,
        maxStaleRounds: 3,
        autoExtractFirst: true,
        autoRunBenchmark: true,
        benchmarkMode: 'character_pair',
      },
    })
    const firstDone = await waitForJobTerminal(engine, STYLES_SCOPE, first.id)
    expect(firstDone.state).toBe('failed')
    expect(extractSpy).toHaveBeenCalledTimes(1)
    expect(evalSpy).toHaveBeenCalledTimes(1)

    // Retry: MUST skip Stage 1 & Stage 2 and finish Stage 3 cleanly!
    const retried = await engine.retry(STYLES_SCOPE, first.id)
    const retryDone = await waitForJobTerminal(engine, STYLES_SCOPE, retried.id)
    expect(retryDone.state).toBe('succeeded')
    expect(extractSpy).toHaveBeenCalledTimes(1)
    expect(evalSpy).toHaveBeenCalledTimes(1)
    expect(auditSpy).toHaveBeenCalledTimes(1)

    const finalView = store.getView(pack.id)!
    expect(finalView.lastAutoLoop?.extractedFirst).toBe(true)
    expect(finalView.lastAutoLoop?.effectiveCategories).toEqual(['scene'])
    expect(finalView.lastAutoLoop?.stopReason).toBe('target_reached')
    expect(finalView.lastAutoLoop?.benchmarkCompleted).toBe(true)
    expect(finalView.benchmarks.neutral_char?.imageUrl).toContain('/api/assets/style/')
    expect(finalView.benchmarks.contrast_char?.imageUrl).toContain('/api/assets/style/')
    expect(finalView.lastAudit?.passed).toBe(true)

    // Verify Stage 3 retry skipped already-completed `neutral_char` (only 1 neutral_char version & 2 contrast_char attempts total: 1 failed + 1 succeeded)
    const neutralCalls = benchSpy.mock.calls.filter(([p]) => p.slot === 'neutral_char')
    expect(neutralCalls).toHaveLength(1)
    expect(finalView.lastAutoLoop?.completedBenchmarkSlots).toEqual(
      expect.arrayContaining(['neutral_char', 'contrast_char'])
    )

    // Tight budget skips Stage 3 benchmark instead of overshooting
    benchSpy.mockClear()
    const tightPack = store.createStylePack({ name: '预算跳过试样包', tags: BASE_TAGS })
    const tightJob = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: tightPack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 85,
        targetCsdScore: null,
        maxRounds: 3,
        maxBudgetUsd: 0.18,
        maxStaleRounds: null,
        autoRunBenchmark: true,
        benchmarkMode: 'full_7_panel',
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, tightJob.id)).state).toBe('succeeded')
    expect(benchSpy).not.toHaveBeenCalled()
    const tightView = store.getView(tightPack.id)!
    expect(tightView.lastAutoLoop?.stopReason).toBe('target_reached')
    expect(tightView.lastAutoLoop?.benchmarkCompleted).toBeFalsy()
    expect(tightView.lastAutoLoop?.message).toContain('跳过自动试样')
  })

  it('aborts sibling sample immediately on Stage 2 partial failure and waits for full settlement before releasing lock (P0-1)', async () => {
    const pack = store.createStylePack({ name: '并发失败清理包', tags: BASE_TAGS })
    let siblingAborted = false
    let siblingSettled = false
    let sampleIdx = 0

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async (params) => {
          sampleIdx += 1
          if (sampleIdx === 1) {
            await new Promise((r) => setTimeout(r, 15))
            throw new Error('simulated sample 1 failure')
          }
          // Sibling waits for abort signal and simulates cleanup delay before settling
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              siblingAborted = true
              setTimeout(() => {
                siblingSettled = true
                const err = new Error('aborted')
                err.name = 'AbortError'
                reject(err)
              }, 25)
            }
            if (params.signal?.aborted) {
              onAbort()
              return
            }
            params.signal?.addEventListener('abort', onAbort, { once: true })
          })
          return {
            interactionId: 'unreachable',
            imageDataUrl: makeTestPngDataUrl(10, 10, 10),
            costUsd: 0.05,
          }
        }),
      },
    })

    const job = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 85,
        targetCsdScore: null,
        maxRounds: 2,
        maxBudgetUsd: null,
        maxStaleRounds: null,
      },
    })
    const done = await waitForJobTerminal(engine, STYLES_SCOPE, job.id)
    expect(done.state).toBe('failed')
    expect(siblingAborted).toBe(true)
    expect(siblingSettled).toBe(true)
    expect(store.getView(pack.id)?.lastAutoLoop?.stopReason).toBe('error')
  })

  it('persists character master reference on Stage 1 autoExtractFirst and enforces prepare CSD category guard (P0-3 & P1-6)', async () => {
    // 1. Character master ref persisted as 'character' and passed to Stage 2 evaluation + CSD
    const charPack = store.createStylePack({ name: '角色起手 Auto 包', tags: [] })
    const evalRefsSeen: number[] = []
    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      readCharacterMasterDataUrl: vi.fn(() => makeTestPngDataUrl(180, 90, 40)),
      services: {
        extractStyleFromReferences: vi.fn<typeof extractStyleFromReferences>(async () => ({
          suggestedName: '角色起手风',
          techSpecs: charPack.techSpecs,
          tags: BASE_TAGS,
          excludedContentTags: [],
          referenceCategories: [{ refIndex: 0, category: 'character' }],
          estimatedCostUsd: 0.01,
        })),
        generateIterationSampleImage: vi.fn(async (params) => ({
          interactionId: `int_char_${params.callLabel}`,
          imageDataUrl: makeTestPngDataUrl(170, 95, 45),
          costUsd: 0.04,
        })),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async (params) => {
          evalRefsSeen.push(params.references.length)
          return {
            overallScore: 90,
            dimensionScores: [{ dimension: 'medium', score: 90, gap: 'ok' }],
            summary: 'ok',
            suggestions: [],
            estimatedCostUsd: 0.01,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async (params) => ({
          score: params.referenceBuffers.length > 0 ? 85 : null,
          refCount: params.referenceBuffers.length,
          status: params.referenceBuffers.length > 0 ? ('scored' as const) : ('no_category_refs' as const),
        })),
      },
    })

    const charJob = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: charPack.id,
      sourceGameId: 'game_hero',
      sourceCharacterId: 'hero_01',
      config: {
        categories: [],
        targetOverallScore: 85,
        targetCsdScore: 80,
        maxRounds: 2,
        maxBudgetUsd: null,
        maxStaleRounds: null,
        autoExtractFirst: true,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, charJob.id)).state).toBe('succeeded')
    const charView = store.getView(charPack.id)!
    expect(charView.references).toHaveLength(1)
    expect(charView.references[0].category).toBe('character')
    expect(evalRefsSeen).toEqual([1])
    expect(charView.lastAutoLoop?.stopReason).toBe('target_reached')

    // 2. P1-6: Reject autoExtractFirst + explicit categories ['ui'] + targetCsdScore when only 'character' ref exists
    await expect(
      engine.start(kinds.autoIterate, STYLES_SCOPE, {
        stylePackId: charPack.id,
        config: {
          categories: ['ui'],
          targetOverallScore: 85,
          targetCsdScore: 80,
          maxRounds: 2,
          maxBudgetUsd: null,
          maxStaleRounds: null,
          autoExtractFirst: true,
        },
      })
    ).rejects.toThrow(/同品类参考图/)
  })

  it('tracks bestRoundScore and bestRoundCsdScore accurately in pure-CSD mode (P1-4)', async () => {
    const pack = store.createStylePack({ name: '纯 CSD 最高轮追踪包', tags: BASE_TAGS })
    store.addReferenceImage(pack.id, {
      buffer: Buffer.from(makeTestPngDataUrl(40, 80, 120).split(',')[1], 'base64'),
      mimeType: 'image/png',
      label: '角色图',
      category: 'character',
    })

    // Round 1: Gemini 70, CSD 84 (best CSD!)
    // Round 2: Gemini 92, CSD 78 (higher Gemini, worse CSD -> stale 1)
    // Round 3: Gemini 88, CSD 76 (worse CSD -> stale 2 -> stop!)
    const geminiSeq = [70, 92, 88]
    const csdSeq = [84, 78, 76]
    let evalIdx = 0

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async (params) => ({
          interactionId: `int_pure_csd_${params.callLabel}`,
          imageDataUrl: makeTestPngDataUrl(40, 80, 120),
          costUsd: 0.04,
        })),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          const score = geminiSeq[evalIdx] ?? 70
          evalIdx += 1
          return {
            overallScore: score,
            dimensionScores: [{ dimension: 'medium', score, gap: 'ok' }],
            summary: `r${evalIdx}`,
            suggestions: [
              {
                id: `sug_pcsd_${evalIdx}`,
                action: 'add',
                dimension: 'texture',
                reason: '微调',
                proposedTag: {
                  label: `质感_${evalIdx}`,
                  promptEn: `texture ${evalIdx}`,
                  strength: 'subtle',
                },
                status: 'pending',
              },
            ],
            estimatedCostUsd: 0.01,
          }
        }),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: csdSeq[Math.max(0, evalIdx - 1)] ?? 70,
          refCount: 1,
          status: 'scored' as const,
        })),
      },
    })

    const job = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: ['character'],
        targetOverallScore: null,
        targetCsdScore: 95,
        maxRounds: null,
        maxBudgetUsd: null,
        maxStaleRounds: 2,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, job.id)).state).toBe('succeeded')
    const view = store.getView(pack.id)!
    expect(view.lastAutoLoop?.stopReason).toBe('max_stale_rounds')
    expect(view.lastAutoLoop?.bestRoundNumber).toBe(1)
    expect(view.lastAutoLoop?.bestRoundScore).toBe(70)
    expect(view.lastAutoLoop?.bestRoundCsdScore).toBe(84)
    expect(view.lastAutoLoop?.bestScore).toBe(92)
    expect(view.lastAutoLoop?.message).toContain('CSD 84')
  })

  it('rejects concurrent tRPC mutations while autoIterate runs, handles cancellation, and restores derived pack snapshots via tRPC (P0-4 & P2-3)', async () => {
    const parent = store.createStylePack({ name: '父风格', tags: BASE_TAGS })
    const derived = store.deriveStylePack(parent.id, { name: '派生风格' })

    let releaseRound!: () => void
    const roundBlockingPromise = new Promise<void>((resolve) => {
      releaseRound = resolve
    })
    let enteredGenerate!: () => void
    const generateEntered = new Promise<void>((resolve) => {
      enteredGenerate = resolve
    })

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async (params) => {
          enteredGenerate()
          await Promise.race([
            roundBlockingPromise,
            new Promise<void>((_res, rej) => {
              params.signal?.addEventListener(
                'abort',
                () => {
                  const err = new Error('cancelled')
                  err.name = 'AbortError'
                  rej(err)
                },
                { once: true }
              )
            }),
          ])
          return {
            interactionId: `int_lock_${params.callLabel}`,
            imageDataUrl: makeTestPngDataUrl(90, 90, 90),
            costUsd: 0.04,
          }
        }),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => ({
          overallScore: 76,
          dimensionScores: [{ dimension: 'medium', score: 76, gap: 'ok' }],
          summary: 'r1',
          suggestions: [
            {
              id: 'sug_drv_1',
              action: 'add',
              dimension: 'mood',
              reason: '加点氛围',
              proposedTag: {
                label: '薄雾清晨',
                promptEn: 'misty morning atmosphere',
                strength: 'subtle',
              },
              status: 'pending',
            },
          ],
          estimatedCostUsd: 0.01,
        })),
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: null,
          refCount: 0,
          status: 'no_category_refs' as const,
        })),
      },
    })

    const router = createStylesRouter({
      styleStore: store,
      engine,
      kinds,
      findGamesReferencingStylePack: () => [],
      getStudioConfig: () => ({
        defaultSyncExport: { targetDir: '', preset: 'all', createSubfolder: true },
        lastOpenedStylePackId: null,
        csdScoringEnabled: true,
      }),
      updateStudioConfig: () => ({
        defaultSyncExport: { targetDir: '', preset: 'all', createSubfolder: true },
        lastOpenedStylePackId: null,
        csdScoringEnabled: true,
      }),
    })
    const caller = router.createCaller({})

    // Seed a reference version & a pitch version BEFORE launching Auto so we can verify version lock guards
    const addedRef = store.addReferenceImage(derived.id, {
      buffer: Buffer.from(makeTestPngDataUrl(12, 34, 56).split(',')[1], 'base64'),
      mimeType: 'image/png',
      label: '受保护参考图',
      category: 'character',
    })
    const pitchVer = store.savePitchVersion(derived.id, {
      slot: 'mockup_16_9',
      pngBuffer: Buffer.from(makeTestPngDataUrl(22, 44, 66).split(',')[1], 'base64'),
      labelZh: '16:9 游戏效果图',
      prompt: 'gameplay mockup',
    })

    // Start Auto job on derived pack; wait until it enters Stage 2
    const runningJob = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: derived.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        targetCsdScore: null,
        maxRounds: 2,
        maxBudgetUsd: null,
        maxStaleRounds: null,
      },
    })
    await generateEntered

    // While running, styles.update, detach, and non-pitch version mutations MUST throw CONFLICT
    await expect(
      caller.update({ id: derived.id, name: '竞态改名' })
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(caller.detach({ id: derived.id })).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      caller.deleteVersion({ id: derived.id, versionId: addedRef.reference.versionId })
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      caller.activateVersion({ id: derived.id, versionId: addedRef.reference.versionId })
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(
      caller.starVersion({ id: derived.id, versionId: addedRef.reference.versionId, starred: true })
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    // Pitch version mutations remain allowed while non-pitch style.autoIterate is running
    await expect(
      caller.starVersion({ id: derived.id, versionId: pitchVer.version.id, starred: true })
    ).resolves.toBeTruthy()

    // Cancel mid-flight -> wait for draining teardown to settle & verify lastAutoLoop reflects cancellation
    engine.cancel(STYLES_SCOPE, runningJob.id)
    const cancelledJob = await engine.waitForJob(STYLES_SCOPE, runningJob.id)
    expect(cancelledJob.state).toBe('cancelled')
    expect(store.getView(derived.id)?.lastAutoLoop?.stopReason).toBe('cancelled')

    // Now let a full 1-round Auto run finish on the derived pack, add a tag via auto-accept/manual update, then restore via tRPC
    releaseRound()
    const run2 = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: derived.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        targetCsdScore: null,
        maxRounds: 1,
        maxBudgetUsd: null,
        maxStaleRounds: null,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, run2.id)).state).toBe('succeeded')
    const afterRound1 = store.getView(derived.id)!
    const r1Id = afterRound1.iterations![0].id

    // Accept suggestion on derived pack (adds a sparse tag override)
    await caller.decideSuggestion({
      id: derived.id,
      roundId: r1Id,
      suggestionId: 'sug_drv_1',
      decision: 'accepted',
    })
    expect(store.getView(derived.id)!.tags.some((t) => t.label === '薄雾清晨')).toBe(true)

    // Restore Round 1 snapshot via tRPC -> removes the added override cleanly while keeping parent inheritance intact!
    const restoredView = await caller.restoreIterationRound({
      id: derived.id,
      roundId: r1Id,
    })
    expect(restoredView.parentStylePackId).toBe(parent.id)
    expect(restoredView.tags.some((t) => t.label === '薄雾清晨')).toBe(false)
    expect(restoredView.tags.map((t) => t.id)).toEqual(BASE_TAGS.map((t) => t.id))

    // Explicit boolean persistence: autoExtractFirst: false & autoRunBenchmark: false MUST be stored as false (never omitted)
    expect(afterRound1.lastAutoLoop?.config.autoExtractFirst).toBe(false)
    expect(afterRound1.lastAutoLoop?.config.autoRunBenchmark).toBe(false)
  })

  it('scopes character refs by game+char, refreshes bytes on re-master, and skips Stage 3 benchmark when final round is worse than bestRound', async () => {
    const pack = store.createStylePack({ name: '角色刷新与防低分试样包', tags: [] })
    const longCharId = 'very_long_character_identifier_exceeding_forty_chars_hero'
    let gameAMaster = makeTestPngDataUrl(200, 30, 30)
    const gameBMaster = makeTestPngDataUrl(30, 30, 200)

    const benchSpy = vi.fn<typeof generateSingleBenchmarkImage>(async (params) => ({
      interactionId: `int_skip_b_${params.slot}`,
      imageDataUrl: makeTestPngDataUrl(10, 200, 10),
      costUsd: 0.05,
    }))
    let scoreIdx = 0
    // Run 1 (1r: 90), Run 2 (1r: 90), Run 3 (3r: 88 -> 79 -> 76 stale stop)
    const scoreSeq = [90, 90, 88, 79, 76]

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      readCharacterMasterDataUrl: vi.fn((gid: string) =>
        gid === 'game_alpha' ? gameAMaster : gameBMaster
      ),
      services: {
        extractStyleFromReferences: vi.fn<typeof extractStyleFromReferences>(async () => ({
          suggestedName: '角色风',
          techSpecs: pack.techSpecs,
          tags: BASE_TAGS,
          excludedContentTags: [],
          referenceCategories: [{ refIndex: 0, category: 'character' }],
          estimatedCostUsd: 0.01,
        })),
        generateIterationSampleImage: vi.fn(async (params) => ({
          interactionId: `int_s3guard_${params.callLabel}_${Date.now()}`,
          imageDataUrl: makeTestPngDataUrl(100, 100, 100),
          costUsd: 0.04,
        })),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          const s = scoreSeq[scoreIdx] ?? 75
          scoreIdx += 1
          return {
            overallScore: s,
            dimensionScores: [{ dimension: 'medium', score: s, gap: 'ok' }],
            summary: `score ${s}`,
            suggestions: [
              {
                id: `sug_g_${scoreIdx}`,
                action: 'add',
                dimension: 'mood',
                reason: '微调',
                proposedTag: {
                  label: `标签_${scoreIdx}`,
                  promptEn: `tag_${scoreIdx}`,
                  strength: 'subtle',
                },
                status: 'pending',
              },
            ],
            estimatedCostUsd: 0.01,
          }
        }),
        generateSingleBenchmarkImage: benchSpy,
        scoreImageAgainstReferences: vi.fn(async () => ({
          score: 80,
          refCount: 1,
          status: 'scored' as const,
        })),
      },
    })

    // Run 1: game_alpha + longCharId
    const j1 = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      sourceGameId: 'game_alpha',
      sourceCharacterId: longCharId,
      config: {
        categories: ['character'],
        targetOverallScore: 85,
        targetCsdScore: null,
        maxRounds: 1,
        maxBudgetUsd: null,
        maxStaleRounds: null,
        autoExtractFirst: true,
        autoRunBenchmark: false,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, j1.id)).state).toBe('succeeded')
    const refsAfter1 = store.listReferences(pack.id)
    expect(refsAfter1).toHaveLength(1)
    const alphaRefId = refsAfter1[0].refId
    expect(store.readReferenceDataUrl(pack.id, alphaRefId)).toBe(gameAMaster)

    // Run 2: regenerate game_alpha's master image -> MUST replace active reference bytes in-place (still 1 ref slot!)
    gameAMaster = makeTestPngDataUrl(250, 220, 10)
    const j2 = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      sourceGameId: 'game_alpha',
      sourceCharacterId: longCharId,
      config: {
        categories: ['character'],
        targetOverallScore: 85,
        targetCsdScore: null,
        maxRounds: 1,
        maxBudgetUsd: null,
        maxStaleRounds: null,
        autoExtractFirst: true,
        autoRunBenchmark: false,
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, j2.id)).state).toBe('succeeded')
    expect(store.listReferences(pack.id)).toHaveLength(1)
    expect(store.readReferenceDataUrl(pack.id, alphaRefId)).toBe(gameAMaster)

    // Run 3: switch to game_beta with the EXACT same longCharId + enable autoRunBenchmark + maxStaleRounds=2
    // - MUST persist a distinct second reference for game_beta (no 48-char truncation collision!)
    // - MUST stop on max_stale_rounds (88 -> 79 -> 76) AND skip Stage 3 paid benchmark because final round (76) < bestRound (88)!
    const j3 = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      sourceGameId: 'game_beta',
      sourceCharacterId: longCharId,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        targetCsdScore: null,
        maxRounds: null,
        maxBudgetUsd: null,
        maxStaleRounds: 2,
        autoExtractFirst: true,
        autoRunBenchmark: true,
        benchmarkMode: 'character_pair',
      },
    })
    expect((await waitForJobTerminal(engine, STYLES_SCOPE, j3.id)).state).toBe('succeeded')
    const refsAfter3 = store.listReferences(pack.id)
    expect(refsAfter3).toHaveLength(2)
    const betaRef = refsAfter3.find((r) => r.refId !== alphaRefId)!
    expect(store.readReferenceDataUrl(pack.id, betaRef.refId)).toBe(gameBMaster)

    expect(benchSpy).not.toHaveBeenCalled()
    const view3 = store.getView(pack.id)!
    expect(view3.lastAutoLoop?.stopReason).toBe('max_stale_rounds')
    expect(view3.lastAutoLoop?.benchmarkCompleted).toBeFalsy()
    expect(view3.lastAutoLoop?.message).toContain('跳过自动试样')
    expect(view3.lastAutoLoop?.message).toContain('恢复最高分轮')
  })

  it('skips regenerating already disk-recovered variants in style.explore when crashed before item succeeded', async () => {
    const pack = store.createStylePack({ name: '防重复扣费微变体包', tags: BASE_TAGS })
    const genSpy = vi.fn(async (params: { callLabel?: string }) => {
      const isSecond = params.callLabel === 'explore-1'
      getJobContext()?.recordCost(0.036)
      return {
        interactionId: isSecond ? 'int_exp_skip_b' : 'int_exp_skip_a',
        imageDataUrl: makeTestPngDataUrl(isSecond ? 30 : 210, 120, 90),
        costUsd: 0.036,
      }
    })

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        proposeExploreVariants: vi.fn<typeof proposeExploreVariants>(async () => ({
          variants: [
            {
              id: 'var_a',
              title: '高对比暖光',
              changeSummary: '暖光强化',
              mutatedDimensions: ['lighting'],
              tagChanges: [],
              vote: null,
            },
            {
              id: 'var_b',
              title: '冷青月光',
              changeSummary: '冷调月光',
              mutatedDimensions: ['mood'],
              tagChanges: [],
              vote: null,
            },
          ],
          estimatedCostUsd: 0.01,
        })),
        generateIterationSampleImage: genSpy,
      },
    })

    // Run 1 finishes both variants, then we simulate a crash right after var_0 wrote PNG to vStore
    // BEFORE var_0 was marked succeeded in the job file (and var_1 hadn't run yet).
    let failSecond = true
    genSpy.mockImplementation(async (params) => {
      const isSecond = params.callLabel === 'explore-1'
      if (isSecond && failSecond) {
        throw new Error('transient error on var_1')
      }
      getJobContext()?.recordCost(0.036)
      return {
        interactionId: isSecond ? 'int_exp_skip_b' : 'int_exp_skip_a',
        imageDataUrl: makeTestPngDataUrl(isSecond ? 30 : 210, 120, 90),
        costUsd: 0.036,
      }
    })
    const job1 = await engine.start(kinds.explore, STYLES_SCOPE, {
      stylePackId: pack.id,
      count: 2,
      category: 'character',
    })
    const done1 = await waitForJobTerminal(engine, STYLES_SCOPE, job1.id)
    expect(done1.state).toBe('partial')
    expect(genSpy).toHaveBeenCalledTimes(2)

    // Mutate persisted job JSON so var_0 looks `interrupted` (not `succeeded`), simulating crash
    // right between `saveExploreVariantImage()` and `runItem()` marking var_0 succeeded.
    const jobPath = path.join(tmpRoot, 'styles', '_jobs', `${job1.id}.json`)
    const rawJob = JSON.parse(fs.readFileSync(jobPath, 'utf8'))
    rawJob.state = 'interrupted'
    const var0Item = rawJob.items.find((i: { key: string }) => i.key === 'var_0')
    var0Item.state = 'interrupted'
    delete var0Item.versionId
    fs.writeFileSync(jobPath, JSON.stringify(rawJob, null, 2))

    // Also strip imageUrl/versionId from exploreRounds[0].variants[0] so recovery MUST come from vStore
    const curPack = store.loadStylePack(pack.id)!
    const strippedRounds = (curPack.exploreRounds || []).map((r) => ({
      ...r,
      variants: r.variants.map((v) =>
        v.id === 'var_a' ? { ...v, imageUrl: undefined, versionId: undefined } : v
      ),
    }))
    store.updateStylePack(pack.id, { exploreRounds: strippedRounds })

    // Reload engine & retry: var_0 MUST be recovered from vStore WITHOUT calling generateIterationSampleImage!
    const engine2 = createJobEngine({
      gamesRootDir: path.join(tmpRoot, 'games'),
      stylesRootDir: path.join(tmpRoot, 'styles'),
    })
    registerStyleJobKinds(engine2, {
      styleStore: store,
      services: {
        proposeExploreVariants: vi.fn<typeof proposeExploreVariants>(),
        generateIterationSampleImage: genSpy,
      },
    })
    genSpy.mockClear()
    failSecond = false

    const job2 = await engine2.retry(STYLES_SCOPE, job1.id)
    const done2 = await waitForJobTerminal(engine2, STYLES_SCOPE, job2.id)
    expect(done2.state).toBe('succeeded')
    // ONLY var_1 should have invoked image generation; var_0 reused its disk PNG at $0!
    expect(genSpy).toHaveBeenCalledTimes(1)
    expect(genSpy.mock.calls[0][0].callLabel).toBe('explore-1')
    expect(done2.items.find((i) => i.key === 'var_0')?.state).toBe('succeeded')
    expect(done2.items.find((i) => i.key === 'var_0')?.versionId).toBeTruthy()
  })

  it('reconciles unaccounted billingStore spend across error retries in autoIterate so maxBudgetUsd cannot be exceeded', async () => {
    const pack = store.createStylePack({ name: '错误重试预算防超包', tags: BASE_TAGS })
    let failEvalOnce = true
    const intIds: string[] = []

    const kinds = registerStyleJobKinds(engine, {
      styleStore: store,
      services: {
        generateIterationSampleImage: vi.fn(async (params) => {
          const callLabel = params.callLabel ?? 'sample'
          const existing = getJobContext()?.getRecordedInteraction(callLabel)
          const intId = existing ?? `int_err_retry_${intIds.length + 1}`
          if (!existing) {
            intIds.push(intId)
            await getJobContext()?.recordInteraction(callLabel, intId)
          }
          return {
            interactionId: intId,
            imageDataUrl: makeTestPngDataUrl(70, 110, 190),
            costUsd: 0,
          }
        }),
        evaluateIterationRound: vi.fn<typeof evaluateIterationRound>(async () => {
          if (failEvalOnce) {
            failEvalOnce = false
            throw new Error('simulated eval failure before sibling billing settled')
          }
          getJobContext()?.recordCost(0.02)
          return {
            overallScore: 71,
            dimensionScores: [{ dimension: 'medium', score: 71, gap: 'low' }],
            summary: '未达标',
            suggestions: [
              {
                id: `sug_er_${Math.random().toString(36).slice(2, 6)}`,
                action: 'add',
                dimension: 'texture',
                reason: '补强',
                proposedTag: {
                  label: `质感_${Math.random().toString(36).slice(2, 5)}`,
                  promptEn: 'rich texture',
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
        })),
      },
    })

    // Attempt 1 fails -> persists lastAutoLoop with stopReason: 'error' & totalCostUsd: 0
    const first = await engine.start(kinds.autoIterate, STYLES_SCOPE, {
      stylePackId: pack.id,
      config: {
        categories: ['character'],
        targetOverallScore: 95,
        maxRounds: 5,
        maxBudgetUsd: 0.18,
      },
    })
    const firstDone = await waitForJobTerminal(engine, STYLES_SCOPE, first.id)
    expect(firstDone.state).toBe('failed')
    expect(store.getView(pack.id)?.lastAutoLoop?.stopReason).toBe('error')
    expect(store.getView(pack.id)?.lastAutoLoop?.totalCostUsd).toBe(0)

    // Simulate late settlement of Attempt 1's two interactions into billingStore AFTER error summary was persisted ($0.14 total)
    for (const id of intIds) {
      billingStore.record({
        interactionId: id,
        model: 'gemini-nano-banana-3',
        lane: 'image',
        label: 'late-settled-sample',
        scopeKey: 'styles',
        costUsd: 0.07,
        costSource: 'usage',
        status: 'completed',
        breakdown: { inputUsd: 0.004, outputMediaUsd: 0.0504, outputTextUsd: 0, thoughtUsd: 0.0156 },
        tokens: { input: 2667, cached: 0, outputImage: 1680, outputVideo: 0, outputText: 0, thought: 2080, total: 6427 },
      })
    }

    // Retry despite stopReason === 'error': MUST count the $0.14 unaccounted spend + $0.02 eval = $0.16 and stop at max_budget after Round 1!
    const retried = await engine.retry(STYLES_SCOPE, first.id)
    const done = await waitForJobTerminal(engine, STYLES_SCOPE, retried.id)
    expect(done.state).toBe('succeeded')
    const view = store.getView(pack.id)!
    expect(view.lastAutoLoop?.stopReason).toBe('max_budget')
    expect(view.lastAutoLoop?.roundsExecuted).toBe(1)
    expect(view.lastAutoLoop?.totalCostUsd).toBeCloseTo(0.16, 4)
  })
})
