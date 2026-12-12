import { PNG } from 'pngjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_STYLE_TECH_SPECS,
  type ModelSettings,
  type StylePack,
  type StyleTag,
} from '../../../shared/types.js'
import { estimateMultimodalTextCostUsd } from '../../config.js'

const mockCallGemini = vi.hoisted(() => vi.fn())

vi.mock('../geminiClient.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../geminiClient.js')>()
  return {
    ...actual,
    callGemini: mockCallGemini,
  }
})

import {
  auditStyleBenchmarks,
  evaluateIterationRound,
  extractStyleFromReferences,
} from '../styleDirector.js'

const TEST_SETTINGS: ModelSettings = {
  imageModel: 'gemini-nano-banana-3',
  textModel: 'gemini-4-hydrogen',
  videoModel: 'gemini-omni-1.2-flash',
  imageSize: '1K',
  batchImageSize: '1K',
}

function makeTinyPngDataUrl(r = 90, g = 140, b = 200): string {
  const png = new PNG({ width: 8, height: 8 })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = 255
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
}

function makeInteraction(payload: unknown, usage?: Record<string, number>) {
  return {
    id: 'int_mock_1',
    status: 'completed',
    output_text: JSON.stringify(payload),
    ...(usage ? { usage } : {}),
  }
}

const SAMPLE_PACK: StylePack = {
  version: 2,
  id: 'style_strict_test',
  name: '严校验测试风格',
  status: 'draft',
  createdAt: '2026-12-12T00:00:00.000Z',
  updatedAt: '2026-12-12T00:00:00.000Z',
  techSpecs: { ...DEFAULT_STYLE_TECH_SPECS },
  tags: [
    {
      id: 'tag_locked_med',
      dimension: 'medium',
      label: '手绘厚涂',
      promptEn: 'painterly hand-painted illustration',
      strength: 'dominant',
      locked: true,
      source: 'extracted',
    },
    {
      id: 'tag_old_line',
      dimension: 'linework',
      label: '粗深色外描边',
      promptEn: 'thick dark ink outlines',
      strength: 'dominant',
      locked: false,
      source: 'extracted',
    },
  ],
  excludedContentTags: ['品红纯色背景', '洋红色纯色背景'],
  benchmarks: {},
  iterations: [],
}

describe('styleDirector strict extraction, evaluation validation & multimodal token cost', () => {
  afterEach(() => {
    mockCallGemini.mockReset()
  })

  it('sends unlocked tags with IDs during incremental extract, replaces/deletes contradicted tags, and prioritizes new blacklist terms', async () => {
    const existingUnlocked: StyleTag[] = [
      ...SAMPLE_PACK.tags,
      {
        id: 'tag_old_prop',
        dimension: 'proportion',
        label: '3头身 Q 版',
        promptEn: '3-head-tall chibi proportions',
        strength: 'notable',
        locked: false,
        source: 'extracted',
      },
    ]

    mockCallGemini.mockResolvedValueOnce(
      makeInteraction(
        {
          suggestedName: '清爽无描边风格',
          artRoute: 'hd_2d',
          portraitRoute: 'match_game',
          perspective: 'rpg_classic',
          defaultSpriteSize: 128,
          tileUnitPx: 64,
          referenceCategories: [{ refIndex: 0, category: 'character' }],
          tags: [
            {
              id: '',
              presetId: 'preset_line_lineless',
              dimension: 'linework',
              label: '无描边纯色块',
              promptEn: 'lineless crisp color-block shapes',
              strength: 'dominant',
              categories: [],
            },
            {
              id: 'tag_old_prop',
              presetId: '',
              dimension: 'proportion',
              label: '4.5头身奇幻比例',
              promptEn: '4.5-head-tall fantasy RPG proportions',
              strength: 'dominant',
              categories: ['character'],
            },
          ],
          removedTagIds: ['tag_old_line', 'tag_locked_med'],
          excludedContentTags: ['冰晶法杖', '银色双马尾'],
          removedExcludedContentTags: ['洋红色纯色背景'],
        },
        {
          total_input_tokens: 4000,
          total_output_tokens: 1000,
          total_thought_tokens: 500,
        }
      )
    )

    const res = await extractStyleFromReferences({
      references: [{ dataUrl: makeTinyPngDataUrl(), category: 'character', label: '新角色参考' }],
      existingTags: existingUnlocked,
      existingExcludedContentTags: SAMPLE_PACK.excludedContentTags,
      incremental: true,
      settings: TEST_SETTINGS,
    })

    // Prompt must expose existing unlocked tag IDs + existing blacklist to Gemini
    const promptText = JSON.stringify(mockCallGemini.mock.calls[0][0].input)
    expect(promptText).toContain('id=\\"tag_old_line\\"')
    expect(promptText).toContain('id=\\"tag_old_prop\\"')
    expect(promptText).toContain('洋红色纯色背景')

    // Contradicted unlocked tag deleted; locked tag untouched; in-place ID update replaced cleanly
    expect(res.tags.some((t) => t.id === 'tag_old_line')).toBe(false)
    expect(res.tags.some((t) => t.label === '无描边纯色块')).toBe(true)
    expect(res.tags.find((t) => t.id === 'tag_locked_med')?.label).toBe('手绘厚涂')
    const propTags = res.tags.filter((t) => t.dimension === 'proportion')
    expect(propTags).toHaveLength(1)
    expect(propTags[0].id).toBe('tag_old_prop')
    expect(propTags[0].label).toBe('4.5头身奇幻比例')
    expect(res.removedTagIds).toEqual(['tag_old_line'])

    // Blacklist puts new terms first and removes redundant synonym
    expect(res.excludedContentTags.slice(0, 2)).toEqual(['冰晶法杖', '银色双马尾'])
    expect(res.excludedContentTags).toContain('品红纯色背景')
    expect(res.excludedContentTags).not.toContain('洋红色纯色背景')

    // Real interaction.usage tokens compute exact official gemini-4-hydrogen cost (4k * $1.50/M + 1.5k * $7.50/M = $0.0173)
    expect(res.estimatedCostUsd).toBeCloseTo(0.0173, 4)
  })

  it('rejects missing dimension scores or non-numeric scores instead of silently fabricating 70/75', async () => {
    const img = makeTinyPngDataUrl()

    // 1. Missing 'mood' dimension -> must throw explicitly
    mockCallGemini.mockResolvedValueOnce(
      makeInteraction({
        overallScore: 82,
        dimensionScores: [
          { dimension: 'medium', score: 82, gap: 'ok' },
          { dimension: 'linework', score: 80, gap: 'ok' },
          { dimension: 'lighting', score: 81, gap: 'ok' },
          { dimension: 'color', score: 84, gap: 'ok' },
          { dimension: 'proportion', score: 79, gap: 'ok' },
          { dimension: 'texture', score: 83, gap: 'ok' },
          { dimension: 'world', score: 85, gap: 'ok' },
        ],
        summary: '缺项',
        suggestions: [],
      })
    )
    await expect(
      evaluateIterationRound({
        pack: SAMPLE_PACK,
        categories: ['character'],
        references: [{ label: 'ref', category: 'character', dataUrl: img }],
        samples: [{ key: 'char_1', category: 'character', labelZh: '样本1', imageDataUrl: img }],
        previousRounds: [],
        settings: TEST_SETTINGS,
      })
    ).rejects.toThrow(/缺少.*mood/)

    // 2. Non-numeric score -> must throw explicitly (never fabricate 70)
    mockCallGemini.mockResolvedValueOnce(
      makeInteraction({
        overallScore: 82,
        dimensionScores: [
          { dimension: 'medium', score: 'N/A', gap: 'bad' },
          { dimension: 'linework', score: 80, gap: 'ok' },
          { dimension: 'lighting', score: 81, gap: 'ok' },
          { dimension: 'color', score: 84, gap: 'ok' },
          { dimension: 'proportion', score: 79, gap: 'ok' },
          { dimension: 'texture', score: 83, gap: 'ok' },
          { dimension: 'world', score: 85, gap: 'ok' },
          { dimension: 'mood', score: 80, gap: 'ok' },
        ],
        summary: '非法分数',
        suggestions: [],
      })
    )
    await expect(
      evaluateIterationRound({
        pack: SAMPLE_PACK,
        categories: ['character'],
        references: [{ label: 'ref', category: 'character', dataUrl: img }],
        samples: [{ key: 'char_1', category: 'character', labelZh: '样本1', imageDataUrl: img }],
        previousRounds: [],
        settings: TEST_SETTINGS,
      })
    ).rejects.toThrow(/分数无效/)

    // 3. Benchmark audit also refuses NaN scores instead of fabricating 80/85
    mockCallGemini.mockResolvedValueOnce(
      makeInteraction({
        styleConsistencyScore: 'invalid',
        antiBleedScore: 90,
        passed: true,
        summary: 'bad',
        leakedElements: [],
        suggestions: [],
      })
    )
    await expect(
      auditStyleBenchmarks({
        pack: SAMPLE_PACK,
        samples: [{ slot: 'neutral_char', labelZh: '中立', imageDataUrl: img }],
        settings: TEST_SETTINGS,
      })
    ).rejects.toThrow(/分数无效/)
  })

  it('scales multimodal text cost estimation with image count and respects real token usage', () => {
    const lowImg = estimateMultimodalTextCostUsd({
      imageCount: 1,
      promptChars: 2000,
      model: 'gemini-4-hydrogen',
    })
    const highImg = estimateMultimodalTextCostUsd({
      imageCount: 10,
      promptChars: 6000,
      model: 'gemini-4-hydrogen',
    })
    expect(highImg).toBeGreaterThan(lowImg)

    const fromUsage = estimateMultimodalTextCostUsd({
      usage: {
        total_input_tokens: 10_000,
        total_output_tokens: 1_500,
        total_thought_tokens: 500,
      },
      model: 'gemini-4-hydrogen',
    })
    // Official gemini-4-hydrogen rates: 10k * $1.50/M + 2k * $7.50/M = $0.015 + $0.015 = $0.030
    expect(fromUsage).toBeCloseTo(0.03, 4)
  })
})
