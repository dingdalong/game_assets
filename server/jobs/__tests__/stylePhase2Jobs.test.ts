import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobScope } from '../../../shared/jobs.js'
import { buildStyleArtBibleMarkdown } from '../../../shared/styleTagPresets.js'
import type { StyleTag } from '../../../shared/types.js'
import type {
  brainstormStyleDirections,
  evaluateIterationRound,
  generateStylePitchImage,
  proposeExploreVariants,
} from '../../services/styleDirector.js'
import { billingStore } from '../../storage/billingStore.js'
import { createStylePackStore, type StylePackStore } from '../../storage/stylePackStore.js'
import { getJobContext } from '../jobContext.js'
import { createJobEngine, type JobEngine } from '../jobEngine.js'
import { registerStyleJobKinds, type StylePitchCharacterRef } from '../kinds/styleJobs.js'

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
})
