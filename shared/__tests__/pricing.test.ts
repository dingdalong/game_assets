import { describe, expect, it } from 'vitest'
import {
  calculateUsageCostUsd,
  estimateImageUnitUsd,
  estimateTextCallFallbackUsd,
  estimateVideoUnitUsd,
  formatModelRateHint,
  GEMINI_MODEL_PRICING,
  getNb3BaseImageOutputUsd,
  NB3_OUTPUT_IMAGE_TOKENS,
  resolveNb3ThinkingLevel,
  resolveTextThinkingLevel,
  TOKENS_PER_INPUT_IMAGE,
} from '../pricing.js'

describe('shared/pricing — official Gemini API pricing & thinking-level resolvers', () => {
  it('calculates exact real USD from empirical Google Nano Banana 3 usage payloads', () => {
    // Real audit sample #1: scene_tile 1K (1,622 in, 1,120 img out, 6,483 thought)
    const sceneTile = calculateUsageCostUsd('gemini-nano-banana-3', {
      total_input_tokens: 1622,
      total_output_tokens: 1120,
      total_thought_tokens: 6483,
      total_tokens: 9225,
      output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }],
    })
    expect(sceneTile).not.toBeNull()
    expect(sceneTile!.breakdown.inputUsd).toBeCloseTo(0.0024, 4)
    expect(sceneTile!.breakdown.outputMediaUsd).toBeCloseTo(0.0336, 4)
    expect(sceneTile!.breakdown.thoughtUsd).toBeCloseTo(0.0486, 4)
    expect(sceneTile!.costUsd).toBeCloseTo(0.0847, 4)
    expect(sceneTile!.tokens.outputImage).toBe(1120)
    expect(sceneTile!.tokens.thought).toBe(6483)

    // Real audit sample #2: style_pitch 2K (5,155 in, 1,680 img out, 4,240 thought)
    const stylePitch = calculateUsageCostUsd('gemini-nano-banana-3', {
      total_input_tokens: 5155,
      total_output_tokens: 1680,
      total_thought_tokens: 4240,
      total_tokens: 11075,
      output_tokens_by_modality: [{ modality: 'image', tokens: 1680 }],
    })
    expect(stylePitch).not.toBeNull()
    expect(stylePitch!.breakdown.inputUsd).toBeCloseTo(0.0077, 4)
    expect(stylePitch!.breakdown.outputMediaUsd).toBeCloseTo(0.0504, 4)
    expect(stylePitch!.breakdown.thoughtUsd).toBeCloseTo(0.0318, 4)
    expect(stylePitch!.costUsd).toBeCloseTo(0.0899, 4)
  })

  it('applies exact Standard Paid Tier rates across all 6 models, cached input, 8K NB3, and Omni video', () => {
    expect(TOKENS_PER_INPUT_IMAGE).toBe(1120)
    expect(NB3_OUTPUT_IMAGE_TOKENS['8K']).toBe(11340)
    expect(getNb3BaseImageOutputUsd('8K')).toBeCloseTo(0.3402, 4)

    // Cached input tokens receive 95% discount ($0.075/M vs $1.50/M on hydrogen)
    const cached = calculateUsageCostUsd('gemini-4-hydrogen', {
      total_input_tokens: 100_000,
      total_cached_tokens: 80_000,
      total_output_tokens: 1000,
      total_thought_tokens: 1000,
    })
    // 20k * 1.50/M ($0.03) + 80k * 0.075/M ($0.006) + 2k * 7.50/M ($0.015) = $0.051
    expect(cached!.breakdown.inputUsd).toBeCloseTo(0.036, 4)
    expect(cached!.costUsd).toBeCloseTo(0.051, 4)

    // gemini-4-neon ($3/$15), gemini-4-argon ($4/$20), gemini-3.5-flash-lite ($0.30/$2.50)
    const neon = calculateUsageCostUsd('gemini-4-neon', {
      total_input_tokens: 10_000,
      total_output_tokens: 1000,
      total_thought_tokens: 2000,
    })
    expect(neon!.costUsd).toBeCloseTo(0.03 + 0.045, 4)

    const argon = calculateUsageCostUsd('gemini-4-argon', {
      total_input_tokens: 10_000,
      total_output_tokens: 1000,
      total_thought_tokens: 2000,
    })
    expect(argon!.costUsd).toBeCloseTo(0.04 + 0.06, 4)

    const flashLite = calculateUsageCostUsd('gemini-3.5-flash-lite', {
      total_input_tokens: 10_000,
      total_output_tokens: 1000,
      total_thought_tokens: 1000,
    })
    expect(flashLite!.costUsd).toBeCloseTo(0.003 + 0.005, 4)

    // Omni 1.2 Flash video output ($12/M video + $9/M thought + $1.50/M input)
    const omni = calculateUsageCostUsd('gemini-omni-1.2-flash', {
      total_input_tokens: 3000,
      total_output_tokens: 5792 * 3,
      total_thought_tokens: 1000,
      output_tokens_by_modality: [{ modality: 'video', tokens: 5792 * 3 }],
    })
    // input $0.0045 + video $0.208512 + thought $0.009 = $0.2220
    expect(omni!.breakdown.outputMediaUsd).toBeCloseTo(0.2085, 4)
    expect(omni!.breakdown.thoughtUsd).toBeCloseTo(0.009, 4)
    expect(omni!.costUsd).toBeCloseTo(0.222, 4)

    // Null or zero-token usage returns null
    expect(calculateUsageCostUsd('gemini-nano-banana-3', null)).toBeNull()
    expect(calculateUsageCostUsd('gemini-nano-banana-3', { total_tokens: 0 })).toBeNull()
    // Partial payload with only `total_tokens` and zero granular breakdown returns null so fallback can run
    expect(calculateUsageCostUsd('gemini-nano-banana-3', { total_tokens: 1500 })).toBeNull()

    // Sub-$0.00005 Flash-Lite call retains micro-USD precision instead of rounding to 0
    const tinyFlashLite = calculateUsageCostUsd('gemini-3.5-flash-lite', {
      total_input_tokens: 20,
      total_output_tokens: 5,
      total_thought_tokens: 10,
      total_tokens: 35,
    })
    expect(tinyFlashLite).not.toBeNull()
    expect(tinyFlashLite!.costUsd).toBeCloseTo(0.000044, 6)
    expect(tinyFlashLite!.costUsd).toBeGreaterThan(0)

    // Missing `output_tokens_by_modality` on NB3 image call bills at $30/M (never 4x underbilled at $7.50/M)
    const nb3NoModality = calculateUsageCostUsd(
      'gemini-nano-banana-3',
      {
        total_input_tokens: 1000,
        total_output_tokens: 1120,
        total_thought_tokens: 1000,
      },
      { lane: 'image' }
    )
    expect(nb3NoModality!.breakdown.outputMediaUsd).toBeCloseTo(0.0336, 4)
    expect(nb3NoModality!.tokens.outputImage).toBe(1120)

    // Omni native audio output modality bills at media rate ($12/M) rather than text rate ($9/M)
    const omniAudio = calculateUsageCostUsd(
      'gemini-omni-1.2-flash',
      {
        total_input_tokens: 1000,
        total_output_tokens: 10_000,
        output_tokens_by_modality: [
          { modality: 'video', tokens: 8000 },
          { modality: 'audio', tokens: 2000 },
        ],
      },
      { lane: 'video' }
    )
    expect(omniAudio!.breakdown.outputMediaUsd).toBeCloseTo(0.12, 4)
    expect(omniAudio!.breakdown.outputTextUsd).toBe(0)
  })

  it('resolves user thinking-level overrides safely for both NB3 and text/vision models', () => {
    // NB3: explicit user override applies, except ui_svg_layering stays capped at medium
    expect(resolveNb3ThinkingLevel('character_master', 'preview_1k', 'minimal')).toBe('minimal')
    expect(resolveNb3ThinkingLevel('character_master', 'preview_1k', 'high')).toBe('high')
    expect(resolveNb3ThinkingLevel('ui_svg_layering', 'preview_1k', 'high')).toBe('medium')
    expect(resolveNb3ThinkingLevel('ui_svg_layering', 'preview_1k', 'minimal')).toBe('minimal')
    // style_explore uses minimal in preview_1k and medium in production_2k
    expect(resolveNb3ThinkingLevel('style_explore', 'preview_1k', 'auto')).toBe('minimal')
    expect(resolveNb3ThinkingLevel('style_explore', 'production_2k', 'auto')).toBe('medium')

    // Text models: auto prevents Gemini 4 from silently defaulting to high and never emits 'minimal' on Gemini 4
    expect(resolveTextThinkingLevel('connection_test', 'gemini-4-hydrogen', 'auto')).toBe('low')
    expect(resolveTextThinkingLevel('bible_generate', 'gemini-4-neon', 'auto')).toBe('low')
    expect(resolveTextThinkingLevel('style_evaluate', 'gemini-4-hydrogen', 'auto')).toBe('medium')
    expect(resolveTextThinkingLevel('style_extract', 'gemini-4-argon', 'auto')).toBe('medium')

    // Flash-Lite uses minimal/low in auto mode
    expect(resolveTextThinkingLevel('connection_test', 'gemini-3.5-flash-lite', 'auto')).toBe('minimal')
    expect(resolveTextThinkingLevel('style_evaluate', 'gemini-3.5-flash-lite', 'auto')).toBe('low')

    // connection_test ALWAYS stays pinned to cheapest compatible level even when global override is 'high'
    expect(resolveTextThinkingLevel('connection_test', 'gemini-4-hydrogen', 'high')).toBe('low')
    expect(resolveTextThinkingLevel('connection_test', 'gemini-3.5-flash-lite', 'high')).toBe('minimal')

    // Explicit user overrides apply cleanly to regular tasks
    expect(resolveTextThinkingLevel('style_evaluate', 'gemini-4-hydrogen', 'low')).toBe('low')
    expect(resolveTextThinkingLevel('bible_generate', 'gemini-4-hydrogen', 'high')).toBe('high')
    expect(resolveTextThinkingLevel('style_evaluate', 'gemini-3.5-flash-lite', 'medium')).toBe('medium')
  })

  it('produces monotonic calibrated estimates and human-readable rate hints', () => {
    expect(estimateImageUnitUsd('1K', { thinkingLevel: 'minimal' })).toBeLessThan(
      estimateImageUnitUsd('1K', { thinkingLevel: 'medium' })
    )
    expect(estimateImageUnitUsd('1K', { thinkingLevel: 'medium' })).toBeLessThan(
      estimateImageUnitUsd('1K', { thinkingLevel: 'high' })
    )
    expect(estimateVideoUnitUsd('360p', 3)).toBeLessThan(estimateVideoUnitUsd('720p', 3))
    expect(
      estimateTextCallFallbackUsd({ model: 'gemini-3.5-flash-lite', thinkingLevel: 'low' })
    ).toBeLessThan(
      estimateTextCallFallbackUsd({ model: 'gemini-4-hydrogen', thinkingLevel: 'low' })
    )

    for (const model of Object.keys(GEMINI_MODEL_PRICING)) {
      const hint = formatModelRateHint(model)
      expect(hint).toContain('/ 1M')
      expect(hint).toContain('$')
    }
  })
})
