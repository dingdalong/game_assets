/**
 * Unified official Gemini API pricing table, real `interaction.usage` cost calculator,
 * calibrated pre-call UI estimates, and model-aware thinking-level resolvers.
 *
 * Official Standard Paid Tier rates (USD per 1M tokens, verified against Google AI Studio docs):
 * - gemini-nano-banana-3:  input $1.50 | cached $0.075 | text/thought out $7.50  | image out $30.00
 *   (output image tokens: 512=747, 1K=1120, 2K=1680, 4K=3780, 8K=11340; input image ≈ 1120 tok/img)
 * - gemini-omni-1.2-flash: input $1.50 | cached $0.075 | text/thought out $9.00  | video out $12.00
 *   (output video tokens/sec: 360p=1931, 720p=5792, 1080p=8688, 4K=17376)
 * - gemini-4-hydrogen:     input $1.50 | cached $0.075 | output + thought $7.50  (API default: high)
 * - gemini-4-neon:         input $3.00 | cached $0.15  | output + thought $15.00 (API default: high)
 * - gemini-4-argon:        input $4.00 | cached $0.20  | output + thought $20.00 (API default: medium)
 * - gemini-3.5-flash-lite: input $0.30 | cached $0.03  | output + thought $2.50  (API default: minimal)
 */

export type PricingImageSize = '512' | '1K' | '2K' | '4K' | '8K'
export type PricingVideoResolution = '360p' | '720p' | '1080p'
export type PricingQualityTier = 'preview_1k' | 'production_2k'
export type PricingUpscaleTargetSize = 'pixel_2x' | 'pixel_4x' | '2K' | '4K' | '8K'

/** Supported `generation_config.thinking_level` values for `gemini-nano-banana-3` on `v1beta` (`low` returns HTTP 400). */
export type Nb3ThinkingLevel = 'minimal' | 'medium' | 'high'
export type Nb3ThinkingPreference = 'auto' | Nb3ThinkingLevel

/** Supported `generation_config.thinking_level` values across configured text/vision models. */
export type TextThinkingLevel = 'minimal' | 'low' | 'medium' | 'high'
export type TextThinkingPreference = 'auto' | 'low' | 'medium' | 'high'

export type Nb3TaskKind =
  | 'prop_single'
  | 'equipment_single'
  | 'quick_edit'
  | 'expression_variant'
  | 'palette_swap'
  | 'character_master'
  | 'anchor_generation'
  | 'ui_raster'
  | 'scene_master'
  | 'scene_tile'
  | 'base_body'
  | 'prop_variant'
  | 'relight_map'
  | 'vfx_sheet'
  | 'ui_svg_layering'
  | 'style_iterate'
  | 'style_explore'
  | 'style_benchmark'
  | 'style_pitch'
  | 'character_portrait'
  | 'modular_fusion'
  | 'scene_decompose'
  | 'scene_part_seg'
  | 'scene_extract'
  | 'action_mocap_strip'

export type TextTaskKind =
  | 'connection_test'
  | 'bible_generate'
  | 'bible_sync'
  | 'action_choreography'
  | 'style_refine'
  | 'single_audit'
  | 'style_extract'
  | 'style_evaluate'
  | 'style_benchmark_audit'
  | 'style_brainstorm'
  | 'style_explore'
  | 'scene_plan'
  | 'scene_audit'
  | 'sprite_calibrate'
  | 'bundle_audit'

export interface GeminiModelRate {
  inputPerM: number
  cachedInputPerM: number
  textOutputPerM: number
  thoughtOutputPerM: number
  imageOutputPerM?: number
  videoOutputPerM?: number
  apiDefaultThinking: string
}

export const GEMINI_MODEL_PRICING: Record<string, GeminiModelRate> = {
  'gemini-nano-banana-3': {
    inputPerM: 1.5,
    cachedInputPerM: 0.075,
    textOutputPerM: 7.5,
    thoughtOutputPerM: 7.5,
    imageOutputPerM: 30.0,
    apiDefaultThinking: 'medium',
  },
  'gemini-omni-1.2-flash': {
    inputPerM: 1.5,
    cachedInputPerM: 0.075,
    textOutputPerM: 9.0,
    thoughtOutputPerM: 9.0,
    videoOutputPerM: 12.0,
    apiDefaultThinking: 'medium',
  },
  'gemini-4-hydrogen': {
    inputPerM: 1.5,
    cachedInputPerM: 0.075,
    textOutputPerM: 7.5,
    thoughtOutputPerM: 7.5,
    apiDefaultThinking: 'high',
  },
  'gemini-4-neon': {
    inputPerM: 3.0,
    cachedInputPerM: 0.15,
    textOutputPerM: 15.0,
    thoughtOutputPerM: 15.0,
    apiDefaultThinking: 'high',
  },
  'gemini-4-argon': {
    inputPerM: 4.0,
    cachedInputPerM: 0.2,
    textOutputPerM: 20.0,
    thoughtOutputPerM: 20.0,
    apiDefaultThinking: 'medium',
  },
  'gemini-3.5-flash-lite': {
    inputPerM: 0.3,
    cachedInputPerM: 0.03,
    textOutputPerM: 2.5,
    thoughtOutputPerM: 2.5,
    apiDefaultThinking: 'minimal',
  },
}

/** Empirically verified from Google `input_tokens_by_modality` on NB3 / Gemini 4 (even 512px images). */
export const TOKENS_PER_INPUT_IMAGE = 1120

export const NB3_OUTPUT_IMAGE_TOKENS: Record<PricingImageSize, number> = {
  '512': 747,
  '1K': 1120,
  '2K': 1680,
  '4K': 3780,
  '8K': 11340,
}

export const OMNI_VIDEO_TOKENS_PER_SEC: Record<PricingVideoResolution, number> = {
  '360p': 1931,
  '720p': 5792,
  '1080p': 8688,
}

const TYPICAL_NB3_THOUGHT_TOKENS: Record<Nb3ThinkingLevel, number> = {
  minimal: 400,
  medium: 1800,
  high: 4200,
}

const TYPICAL_TEXT_THOUGHT_TOKENS: Record<TextThinkingLevel, number> = {
  minimal: 150,
  low: 600,
  medium: 2000,
  high: 4500,
}

const LIGHT_TEXT_TASKS = new Set<TextTaskKind>([
  'connection_test',
  'bible_generate',
  'bible_sync',
  'action_choreography',
  'style_refine',
  'single_audit',
])

export function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Number(value.toFixed(4))
}

/** High-precision USD rounding (6 decimals = $0.000001) so sub-cent Flash-Lite calls never truncate to 0. */
export function roundMicroUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Number(value.toFixed(6))
}

function toNonNegInt(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.floor(n)
}

export function getGeminiModelRate(model: string): GeminiModelRate {
  const normalized = (model || '').trim().toLowerCase()
  if (GEMINI_MODEL_PRICING[normalized]) {
    return GEMINI_MODEL_PRICING[normalized]
  }
  for (const [key, rate] of Object.entries(GEMINI_MODEL_PRICING)) {
    if (normalized.startsWith(key)) {
      return rate
    }
  }
  if (normalized.includes('nano-banana')) return GEMINI_MODEL_PRICING['gemini-nano-banana-3']
  if (normalized.includes('omni')) return GEMINI_MODEL_PRICING['gemini-omni-1.2-flash']
  if (normalized.includes('flash-lite')) return GEMINI_MODEL_PRICING['gemini-3.5-flash-lite']
  if (normalized.includes('argon') || normalized.includes('carbon')) {
    return GEMINI_MODEL_PRICING['gemini-4-argon']
  }
  if (normalized.includes('neon')) return GEMINI_MODEL_PRICING['gemini-4-neon']
  return GEMINI_MODEL_PRICING['gemini-4-hydrogen']
}

export interface GeminiUsageModalityTokens {
  modality?: string
  tokens?: number
}

export interface GeminiInteractionUsage {
  total_tokens?: number
  total_input_tokens?: number
  total_cached_tokens?: number
  total_output_tokens?: number
  total_thought_tokens?: number
  total_tool_use_tokens?: number
  input_tokens_by_modality?: GeminiUsageModalityTokens[]
  output_tokens_by_modality?: GeminiUsageModalityTokens[]
}

export interface BillingTokenBreakdown {
  input: number
  cached: number
  outputImage: number
  outputVideo: number
  outputText: number
  thought: number
  total: number
}

export interface BillingCostBreakdown {
  inputUsd: number
  outputMediaUsd: number
  outputTextUsd: number
  thoughtUsd: number
}

export interface UsageCostResult {
  costUsd: number
  breakdown: BillingCostBreakdown
  tokens: BillingTokenBreakdown
}

export interface CalculateUsageCostOptions {
  /** Optional execution lane hint used if Google omits `output_tokens_by_modality` on a media model. */
  lane?: 'image' | 'video' | 'text'
}

/**
 * Compute exact USD cost from a Gemini Interaction's `usage` payload using official per-modality rates.
 * Returns `null` when `usage` is absent or contains zero granular billable tokens
 * (e.g. cancelled before execution, or partial payload with only `total_tokens` and no breakdown).
 */
export function calculateUsageCostUsd(
  model: string,
  usage: GeminiInteractionUsage | null | undefined,
  options?: CalculateUsageCostOptions
): UsageCostResult | null {
  if (!usage || typeof usage !== 'object') return null

  const totalInput = toNonNegInt(usage.total_input_tokens)
  const cachedInput = Math.min(totalInput, toNonNegInt(usage.total_cached_tokens))
  const billableInput = Math.max(0, totalInput - cachedInput)
  const toolUseInput = toNonNegInt(usage.total_tool_use_tokens)
  const totalOutput = toNonNegInt(usage.total_output_tokens)
  const thought = toNonNegInt(usage.total_thought_tokens)

  let outputImage = 0
  let outputVideo = 0
  let outputAudio = 0
  let hasModalityBreakdown = false
  if (Array.isArray(usage.output_tokens_by_modality) && usage.output_tokens_by_modality.length > 0) {
    for (const entry of usage.output_tokens_by_modality) {
      const mod = typeof entry?.modality === 'string' ? entry.modality.toLowerCase() : ''
      const tok = toNonNegInt(entry?.tokens)
      if (tok > 0) hasModalityBreakdown = true
      if (mod === 'image') outputImage += tok
      else if (mod === 'video') outputVideo += tok
      else if (mod === 'audio') outputAudio += tok
    }
  }

  const rate = getGeminiModelRate(model)

  // Guard against 4x NB3 underbilling (or Omni video underbilling) if Google omits `output_tokens_by_modality`
  if (!hasModalityBreakdown && totalOutput > 0) {
    if (rate.imageOutputPerM && options?.lane !== 'text') {
      outputImage = totalOutput
    } else if (rate.videoOutputPerM && options?.lane !== 'text') {
      outputVideo = totalOutput
    }
  }

  const mediaOutputTokens = outputImage + outputVideo + outputAudio
  const effectiveOutputTotal = Math.max(totalOutput, mediaOutputTokens)
  const outputText = Math.max(0, effectiveOutputTotal - mediaOutputTokens)

  // Require at least one granular billable token field; a `total_tokens`-only payload returns null so fallback can run
  if (
    totalInput === 0 &&
    toolUseInput === 0 &&
    effectiveOutputTotal === 0 &&
    thought === 0
  ) {
    return null
  }

  const total =
    Math.max(
      toNonNegInt(usage.total_tokens),
      totalInput + toolUseInput + effectiveOutputTotal + thought
    )

  const inputUsdRaw =
    ((billableInput + toolUseInput) * rate.inputPerM + cachedInput * rate.cachedInputPerM) /
    1_000_000
  const outputMediaUsdRaw =
    (outputImage * (rate.imageOutputPerM ?? rate.textOutputPerM) +
      (outputVideo + outputAudio) * (rate.videoOutputPerM ?? rate.textOutputPerM)) /
    1_000_000
  const outputTextUsdRaw = (outputText * rate.textOutputPerM) / 1_000_000
  const thoughtUsdRaw = (thought * rate.thoughtOutputPerM) / 1_000_000

  const totalUsd = roundMicroUsd(inputUsdRaw + outputMediaUsdRaw + outputTextUsdRaw + thoughtUsdRaw)
  return {
    costUsd: totalUsd,
    breakdown: {
      inputUsd: roundMicroUsd(inputUsdRaw),
      outputMediaUsd: roundMicroUsd(outputMediaUsdRaw),
      outputTextUsd: roundMicroUsd(outputTextUsdRaw),
      thoughtUsd: roundMicroUsd(thoughtUsdRaw),
    },
    tokens: {
      input: totalInput + toolUseInput,
      cached: cachedInput,
      outputImage,
      outputVideo: outputVideo + outputAudio,
      outputText,
      thought,
      total,
    },
  }
}

/**
 * Resolve Nano Banana 3 thinking depth per task complexity, studio quality tier, and user preference.
 * - Explicit user override (`minimal` | `medium` | `high`) applies globally, except `ui_svg_layering`
 *   stays capped at `medium` to avoid extreme 25K+ thinking-token blowups.
 * - `auto` mode matches task complexity: simple edits (`minimal`/`medium`), standard generations &
 *   preview 7-slot benchmarks (`medium`/`high`), complex spatial/multi-image tasks (`high`).
 */
export function resolveNb3ThinkingLevel(
  taskKind: Nb3TaskKind,
  qualityTier: PricingQualityTier = 'preview_1k',
  preference: Nb3ThinkingPreference = 'auto'
): Nb3ThinkingLevel {
  if (preference !== 'auto') {
    if (taskKind === 'ui_svg_layering' && preference === 'high') {
      return 'medium'
    }
    return preference
  }

  if (taskKind === 'ui_svg_layering') return 'medium'
  if (
    taskKind === 'style_pitch' ||
    taskKind === 'modular_fusion' ||
    taskKind === 'scene_decompose' ||
    taskKind === 'scene_part_seg' ||
    taskKind === 'scene_extract' ||
    taskKind === 'action_mocap_strip'
  ) {
    return 'high'
  }
  if (
    taskKind === 'prop_single' ||
    taskKind === 'equipment_single' ||
    taskKind === 'quick_edit' ||
    taskKind === 'expression_variant' ||
    taskKind === 'palette_swap' ||
    taskKind === 'style_explore'
  ) {
    return qualityTier === 'production_2k' ? 'medium' : 'minimal'
  }
  return qualityTier === 'production_2k' ? 'high' : 'medium'
}

/**
 * Resolve model-compatible `thinking_level` for text/vision models (`gemini-4-*` & `gemini-3.5-flash-lite`).
 * Prevents Gemini 4 models from silently defaulting to `high` on lightweight structured JSON tasks
 * while never emitting unsupported `minimal` on Gemini 4 models.
 * `connection_test` is always pinned to the cheapest compatible level (`minimal`/`low`) even if
 * the user overrides their global default to `high`.
 */
export function resolveTextThinkingLevel(
  taskKind: TextTaskKind,
  textModel = 'gemini-4-hydrogen',
  preference: TextThinkingPreference = 'auto'
): TextThinkingLevel {
  const isFlashLite = textModel.toLowerCase().includes('flash-lite')

  if (taskKind === 'connection_test') {
    return isFlashLite ? 'minimal' : 'low'
  }

  if (preference !== 'auto') {
    return preference
  }

  const isLight = LIGHT_TEXT_TASKS.has(taskKind)
  if (isFlashLite) {
    return isLight ? 'minimal' : 'low'
  }
  return isLight ? 'low' : 'medium'
}

/** Pure output-image pixel cost (USD) without thinking or input tokens. */
export function getNb3BaseImageOutputUsd(imageSize: PricingImageSize): number {
  const rate = GEMINI_MODEL_PRICING['gemini-nano-banana-3']
  const tokens = NB3_OUTPUT_IMAGE_TOKENS[imageSize] ?? NB3_OUTPUT_IMAGE_TOKENS['1K']
  return roundUsd((tokens * (rate.imageOutputPerM ?? 30)) / 1_000_000)
}

export interface EstimateImageUnitOptions {
  thinkingLevel?: Nb3ThinkingLevel
  inputImageCount?: number
  promptChars?: number
}

/**
 * Realistic pre-call reference cost (USD) for a single `gemini-nano-banana-3` image call,
 * including output image tokens + typical thinking tokens + typical prompt & reference image inputs.
 */
export function estimateImageUnitUsd(
  imageSize: PricingImageSize,
  options?: EstimateImageUnitOptions
): number {
  const rate = GEMINI_MODEL_PRICING['gemini-nano-banana-3']
  const imgTokens = NB3_OUTPUT_IMAGE_TOKENS[imageSize] ?? NB3_OUTPUT_IMAGE_TOKENS['1K']
  const thinking = options?.thinkingLevel ?? 'medium'
  const thoughtTokens = TYPICAL_NB3_THOUGHT_TOKENS[thinking] ?? TYPICAL_NB3_THOUGHT_TOKENS.medium
  const refImages = Math.max(0, Math.floor(options?.inputImageCount ?? 1))
  const promptChars = Math.max(0, Math.floor(options?.promptChars ?? 3000))
  const inputTokens = refImages * TOKENS_PER_INPUT_IMAGE + Math.ceil(promptChars / 3)

  const usd =
    (imgTokens * (rate.imageOutputPerM ?? 30) +
      thoughtTokens * rate.thoughtOutputPerM +
      inputTokens * rate.inputPerM) /
    1_000_000
  return roundUsd(usd)
}

/** Realistic reference cost (USD) for `svg_layering` (medium thinking + dense SVG output tokens; 3-5 min). */
export function estimateSvgLayeringUnitUsd(imageSize: '1K' | '2K' | '4K'): number {
  if (imageSize === '4K') return 1.2
  if (imageSize === '2K') return 1.05
  return 0.9
}

/** Realistic reference unit cost (USD) for asset upscaling (`pixel_2x`/`pixel_4x` run locally at $0). */
export function estimateUpscaleUnitUsd(targetSize: PricingUpscaleTargetSize): number {
  if (targetSize === 'pixel_2x' || targetSize === 'pixel_4x') return 0
  return estimateImageUnitUsd(targetSize, { thinkingLevel: 'medium', inputImageCount: 1 })
}

/** Realistic pre-call reference cost (USD) for a `gemini-omni-1.2-flash` video call (video output + input refs + typical thinking). */
export function estimateVideoUnitUsd(
  resolution: PricingVideoResolution,
  durationSec = 3,
  inputRefs?: { multiViewRef?: boolean; motionTemplate?: boolean; heroAttackRef?: boolean }
): number {
  const rate = GEMINI_MODEL_PRICING['gemini-omni-1.2-flash']
  const tokPerSec = OMNI_VIDEO_TOKENS_PER_SEC[resolution] ?? OMNI_VIDEO_TOKENS_PER_SEC['720p']
  const videoTokens = tokPerSec * Math.max(1, durationSec)
  // Start frame (1120) + prompt (~800) + optional refs
  const inputTokens =
    TOKENS_PER_INPUT_IMAGE +
    800 +
    (inputRefs?.multiViewRef ? TOKENS_PER_INPUT_IMAGE : 0) +
    (inputRefs?.motionTemplate ? 1800 : 0) +
    (inputRefs?.heroAttackRef ? TOKENS_PER_INPUT_IMAGE : 0)
  // Modest thinking overhead on Omni 1.2 Flash (~500 tokens)
  const thoughtTokens = 500
  const usd =
    (videoTokens * (rate.videoOutputPerM ?? 12) +
      inputTokens * rate.inputPerM +
      thoughtTokens * rate.thoughtOutputPerM) /
    1_000_000
  return roundUsd(usd)
}

export interface EstimateTextCallOptions {
  model?: string
  thinkingLevel?: TextThinkingLevel
  imageCount?: number
  promptChars?: number
  expectedOutputTokens?: number
}

/**
 * Realistic pre-call / fallback cost (USD) for a multimodal text/vision call when `interaction.usage` is absent.
 */
export function estimateTextCallFallbackUsd(options: EstimateTextCallOptions = {}): number {
  const rate = getGeminiModelRate(options.model || 'gemini-4-hydrogen')
  const thinking = options.thinkingLevel ?? 'medium'
  const images = Math.max(0, Math.floor(options.imageCount ?? 0))
  const chars = Math.max(0, Math.floor(options.promptChars ?? 2400))
  const inputTokens = images * TOKENS_PER_INPUT_IMAGE + Math.ceil(chars / 3)
  const outputTokens = Math.max(128, Math.floor(options.expectedOutputTokens ?? 1000))
  const thoughtTokens = TYPICAL_TEXT_THOUGHT_TOKENS[thinking] ?? TYPICAL_TEXT_THOUGHT_TOKENS.medium

  const usd =
    (inputTokens * rate.inputPerM +
      outputTokens * rate.textOutputPerM +
      thoughtTokens * rate.thoughtOutputPerM) /
    1_000_000
  return roundUsd(Math.max(0.0005, usd))
}

/** Human-readable rate tag for model pickers (e.g. "输入 $1.50 · 输出/思考 $7.50 / 1M"). */
export function formatModelRateHint(model: string): string {
  const rate = getGeminiModelRate(model)
  if (rate.imageOutputPerM) {
    return `输入 $${rate.inputPerM.toFixed(2)} · 思考 $${rate.thoughtOutputPerM.toFixed(2)} · 出图 $${rate.imageOutputPerM.toFixed(0)} / 1M`
  }
  if (rate.videoOutputPerM) {
    return `输入 $${rate.inputPerM.toFixed(2)} · 思考 $${rate.thoughtOutputPerM.toFixed(2)} · 视频 $${rate.videoOutputPerM.toFixed(0)} / 1M`
  }
  return `输入 $${rate.inputPerM.toFixed(2)} · 输出/思考 $${rate.textOutputPerM.toFixed(2)} / 1M`
}
