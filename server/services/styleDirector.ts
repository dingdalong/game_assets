/**
 * Universal Game-Wide Tag-Based Style Lab Engine:
 * - Extracts open editable `StyleTag[]` across 8 visual dimensions + `avoid` (rendering bans)
 *   plus separate `excludedContentTags` (content anti-copy firewall) from 1–10 reference images
 *   while automatically guessing each reference's asset category (`portrait` / `character` /
 *   `scene` / `prop` / `icon` / `ui`).
 * - Supports incremental extraction: preserves all `locked: true` tags when new category references
 *   are added later so users can lock global craft first and refine one category at a time.
 * - Powers the tag-only restoration iteration loop (generate with tags only -> Gemini 8-dimension
 *   review & tag suggestions -> user accepts/rejects -> next round with history awareness).
 * - Generates all 7 benchmark sample slots (portrait, neutral_char, contrast_char, scene_tile,
 *   prop_item, icon_item, ui_frame) using same-category references or `neutral_char` fallback,
 *   and runs dual-route-aware Gemini Vision audits.
 */

import crypto from 'node:crypto'
import {
  SCORED_STYLE_DIMENSIONS,
  STYLE_ASSET_CATEGORIES,
  STYLE_BENCHMARK_META_BY_SLOT,
  STYLE_DIMENSIONS,
  STYLE_TAG_PRESETS,
  STYLE_TAG_PRESETS_BY_ID,
} from '../../shared/styleTagPresets.js'
import {
  DEFAULT_STYLE_TECH_SPECS,
  type GeminiImageSize,
  type ModelSettings,
  type PerspectiveMode,
  type SpriteSize,
  type StyleArtRoute,
  type StyleAssetCategory,
  type StyleBenchmarkQA,
  type StyleBenchmarkSlot,
  type StyleDimensionId,
  type StyleExtractResult,
  type StyleIterationDimensionScore,
  type StyleIterationRound,
  type StylePack,
  type StylePortraitRoute,
  type StyleReferenceCategory,
  type StyleScoredDimensionId,
  type StyleTag,
  type StyleTagStrength,
  type StyleTagSuggestion,
  type StyleTechSpecs,
} from '../../shared/types.js'
import {
  estimateImageCostUsd,
  estimateTextCostUsd,
  getNb3ThinkingLevel,
  IMAGE_MODEL,
} from '../config.js'
import {
  callGemini,
  extractImageFromInteraction,
  extractTextFromInteraction,
  parseDataUrl,
  parseJsonObjectSafe,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'
import { renderAnchorMannequinProxyBase64 } from './mannequinRasterizer.js'
import {
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
} from './promptBlocks.js'
import { compactReferencePngBase64 } from './templateRenderer.js'

export {
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
  type StyleAssetCategory,
}

export const MAX_STYLE_EXTRACT_REFERENCES = 10

const VALID_DIMENSIONS = STYLE_DIMENSIONS.map((d) => d.id)
const VALID_SCORED_DIMENSIONS: readonly StyleScoredDimensionId[] = SCORED_STYLE_DIMENSIONS.map(
  (d) => d.id as StyleScoredDimensionId
)
const VALID_CATEGORIES = STYLE_ASSET_CATEGORIES.map((c) => c.id)
const VALID_STRENGTHS: readonly StyleTagStrength[] = ['dominant', 'notable', 'subtle'] as const

function pickValid<T extends string>(val: unknown, valid: readonly T[], fallback: T): T {
  return typeof val === 'string' && (valid as readonly string[]).includes(val) ? (val as T) : fallback
}

function makeCustomTagId(dimension: StyleDimensionId, label: string): string {
  const hash = crypto.createHash('sha1').update(`${dimension}:${label}`).digest('hex').slice(0, 8)
  return `tag_${dimension}_${hash}`
}

function buildCompactPresetCatalogForPrompt(): string {
  const lines: string[] = []
  for (const dim of STYLE_DIMENSIONS) {
    const items = STYLE_TAG_PRESETS.filter((p) => p.dimension === dim.id)
      .map((p) => `${p.id}="${p.label}"`)
      .join(', ')
    lines.push(`- ${dim.id} (${dim.label}): ${items}`)
  }
  return lines.join('\n')
}

function sanitizeExtractedCategories(raw: unknown): StyleAssetCategory[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const valid = Array.from(
    new Set(
      raw
        .map((c) => String(c).trim())
        .filter((c): c is StyleAssetCategory => (VALID_CATEGORIES as readonly string[]).includes(c))
    )
  )
  // If all 6 categories were listed, treat as global (`undefined`)
  if (valid.length === 0 || valid.length >= VALID_CATEGORIES.length) return undefined
  return valid
}

function sanitizeStyleTagFromAi(
  raw: unknown,
  source: StyleTag['source'],
  lockedIds: ReadonlySet<string>
): StyleTag | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const dimension = pickValid<StyleDimensionId>(obj.dimension, VALID_DIMENSIONS, 'medium')
  const presetId = typeof obj.presetId === 'string' ? obj.presetId.trim() : ''
  const preset = presetId ? STYLE_TAG_PRESETS_BY_ID[presetId] : undefined

  const label = String(obj.label || preset?.label || '').trim().slice(0, 48)
  const promptEn = String(obj.promptEn || preset?.promptEn || '').trim().slice(0, 320)
  if (!label || !promptEn) return null

  const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : ''
  const id =
    preset && preset.dimension === dimension
      ? preset.id
      : rawId && /^[a-zA-Z0-9_-]{3,64}$/.test(rawId)
        ? rawId
        : makeCustomTagId(dimension, label)

  if (lockedIds.has(id)) return null

  const strength = pickValid<StyleTagStrength>(
    obj.strength,
    VALID_STRENGTHS,
    preset?.defaultStrength ?? 'notable'
  )
  const categories = sanitizeExtractedCategories(obj.categories)

  return {
    id,
    dimension,
    label,
    promptEn,
    strength,
    locked: false,
    source,
    ...(categories ? { categories } : {}),
  }
}

/**
 * Merge newly extracted tags with existing tags, strictly preserving every `locked: true` tag
 * untouched and deduplicating unlocked tags by `(id)` or `(dimension, label, categories)`.
 */
export function mergeExtractedTagsPreservingLocked(
  existingTags: readonly StyleTag[],
  extractedTags: readonly StyleTag[],
  incremental: boolean
): StyleTag[] {
  const lockedTags = existingTags.filter((t) => t.locked)
  const lockedIds = new Set(lockedTags.map((t) => t.id))
  const lockedSignatures = new Set(
    lockedTags.map((t) => `${t.dimension}::${t.label.toLowerCase()}::${(t.categories || []).slice().sort().join(',')}`)
  )

  const out: StyleTag[] = lockedTags.map((t) => ({
    ...t,
    ...(t.categories ? { categories: [...t.categories] } : {}),
  }))
  const seenIds = new Set(lockedIds)
  const seenSigs = new Set(lockedSignatures)

  // In incremental mode, keep existing unlocked tags whose dimension wasn't replaced unless identical
  const candidates = incremental
    ? [...extractedTags, ...existingTags.filter((t) => !t.locked)]
    : [...extractedTags]

  for (const tag of candidates) {
    if (seenIds.has(tag.id)) continue
    const sig = `${tag.dimension}::${tag.label.toLowerCase()}::${(tag.categories || []).slice().sort().join(',')}`
    if (seenSigs.has(sig)) continue
    seenIds.add(tag.id)
    seenSigs.add(sig)
    out.push({
      ...tag,
      locked: false,
      ...(tag.categories && tag.categories.length > 0 ? { categories: [...tag.categories] } : {}),
    })
  }

  return out
}

const STYLE_EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    suggestedName: {
      type: 'string',
      description: 'Short catchy Chinese title for this game art style pack (4-14 chars, describing art style ONLY, never a character name)',
    },
    artRoute: { type: 'string', enum: ['hd_2d', 'pixel'] },
    portraitRoute: { type: 'string', enum: ['match_game', 'hd_illustration'] },
    perspective: { type: 'string', enum: ['topdown_34', 'isometric', 'rpg_classic'] },
    defaultSpriteSize: { type: 'number', enum: [32, 48, 64, 96, 128, 256, 512] },
    tileUnitPx: { type: 'number' },
    referenceCategories: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          refIndex: { type: 'number', description: '0-based index of the attached reference image' },
          category: { type: 'string', enum: VALID_CATEGORIES },
        },
        required: ['refIndex', 'category'],
      },
      description: 'Detected asset category for EVERY attached reference image (0..N-1).',
    },
    tags: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          presetId: {
            type: 'string',
            description: 'Matching preset ID from the provided preset library when applicable, else empty string',
          },
          dimension: { type: 'string', enum: VALID_DIMENSIONS },
          label: { type: 'string', description: 'Concise Chinese tag name (2-14 chars)' },
          promptEn: {
            type: 'string',
            description: 'Precise English art-direction prompt fragment describing HOW to draw (ZERO specific character outfits/hair/weapons!)',
          },
          strength: { type: 'string', enum: ['dominant', 'notable', 'subtle'] },
          categories: {
            type: 'array',
            items: { type: 'string', enum: VALID_CATEGORIES },
            description: 'Empty array for global game-wide style rules; specific category IDs ONLY when this tag describes a category-specific nuance (e.g. lower saturation for scene, lineless for UI).',
          },
        },
        required: ['dimension', 'label', 'promptEn', 'strength'],
      },
      description: '10 to 24 structured visual style tags covering all 8 craft/world dimensions + avoid (rendering bans ONLY).',
    },
    excludedContentTags: {
      type: 'array',
      items: { type: 'string' },
      description:
        '6 to 16 concrete source-subject content elements seen in the reference images (hair color/style, outfits, weapons, species, specific character colors, emblems) that MUST be banned from bleeding into new assets. Concise Chinese tags.',
    },
  },
  required: [
    'suggestedName',
    'artRoute',
    'portraitRoute',
    'perspective',
    'defaultSpriteSize',
    'tileUnitPx',
    'referenceCategories',
    'tags',
    'excludedContentTags',
  ],
}

export interface ExtractReferenceInput {
  dataUrl: string
  category?: StyleReferenceCategory
  label?: string
}

/**
 * Analyze 1–10 reference images (supporting PNG/JPG/WebP compacted to <=512px) to extract
 * structured `StyleTag[]` across 8 dimensions + `avoid` (rendering bans), separate
 * `excludedContentTags` (content anti-copy blacklist), and auto-guessed categories per image.
 * In incremental mode, preserves all existing `locked: true` tags untouched.
 */
export async function extractStyleFromReferences(params: {
  references: readonly ExtractReferenceInput[]
  note?: string
  preferredArtRoute?: StyleArtRoute
  existingTags?: readonly StyleTag[]
  existingExcludedContentTags?: readonly string[]
  incremental?: boolean
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<StyleExtractResult> {
  const {
    references,
    note,
    preferredArtRoute,
    existingTags = [],
    existingExcludedContentTags = [],
    incremental = false,
    settings,
    signal,
    callLabel,
  } = params
  if (!references || references.length === 0) {
    throw new Error('请至少上传 1 张风格参考图。')
  }

  const capped = references.slice(0, MAX_STYLE_EXTRACT_REFERENCES)
  const input: Array<Record<string, unknown>> = []
  const refHints: string[] = []

  for (let i = 0; i < capped.length; i++) {
    const ref = capped[i]
    const raw = parseDataUrl(ref.dataUrl)
    // Compact ALL formats (PNG/JPG/WebP) to <=512px to prevent L-003 oversized payload timeouts
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    const catNote =
      ref.category && ref.category !== 'auto'
        ? `user-labeled category="${ref.category}" (keep this exact category)`
        : 'category="auto" (please classify into one of: portrait, character, scene, prop, icon, ui)'
    refHints.push(`- Ref #${i} (${ref.label || `参考图 ${i + 1}`}): ${catNote}`)
  }

  const lockedTags = existingTags.filter((t) => t.locked)
  const lockedBlock =
    lockedTags.length > 0
      ? `\nLOCKED EXISTING TAGS (IMMUTABLE — DO NOT CONTRADICT OR REDEFINE THESE; focus on unlocked dimensions and category-specific tags for the newly attached images):\n${lockedTags
          .map(
            (t) =>
              `- [${t.dimension}] ${t.label} (${t.promptEn})${t.categories?.length ? ` [categories=${t.categories.join(',')}]` : ' [global]'}`
          )
          .join('\n')}`
      : ''

  const prompt = `You are a Principal Game Art Director extracting a reusable, tag-based commercial 2D/HD-2D Game Art Style Pack from ${capped.length} reference image(s).

ATTACHED REFERENCE IMAGES:
${refHints.join('\n')}

CRITICAL RULES — STRICT SEPARATION OF RESPONSIBILITIES:
1. Extract **ONLY HOW IT IS DRAWN** into \`tags\` across the 8 craft/world dimensions (\`medium\`, \`linework\`, \`lighting\`, \`color\`, \`proportion\`, \`texture\`, \`world\`, \`mood\`) and rendering anti-patterns into \`avoid\` (e.g., "照片写实感", "模糊渐变", "混像素").
2. NEVER put specific outfits, hairstyles, weapons, species, or character colors into \`tags\` (not even in \`avoid\`)! Put ALL concrete subject/content elements from the references strictly into \`excludedContentTags\` (Content Anti-Copy Blacklist).
3. PREFER reusing matching preset IDs from our curated preset library below; when a visual nuance is NOT covered by any preset (e.g., chunky cel-painted rim light, woodcut ink gouache), freely invent a concise Chinese \`label\` + precise English \`promptEn\` with \`presetId: ""\`.
4. Detect category-specific style differences! If references span multiple categories (e.g., portrait vs in-game character vs scene vs icon vs UI), emit global tags (\`categories: []\`) for shared game-wide craft AND category-scoped tags (\`categories: ["scene"]\`, \`categories: ["ui"]\`, etc.) for category-only adjustments (like softer scene contrast or lineless UI).
5. Classify EVERY reference image (0..${capped.length - 1}) in \`referenceCategories\`. If a reference already has a user-labeled category, return that exact category.
6. Set \`portraitRoute: "hd_illustration"\` ONLY if the game is pixel art (\`artRoute: "pixel"\`) while character portraits are high-res non-pixel illustrations; otherwise \`"match_game"\`.
${preferredArtRoute ? `7. Preferred production route: ${preferredArtRoute === 'pixel' ? 'PIXEL ART' : 'HD 2D NON-PIXEL ART'}.` : ''}
${incremental ? '8. INCREMENTAL EXTRACTION MODE: Preserve existing locked visual craft and supplement/refine unlocked tags and new category-specific tags.' : ''}
${note?.trim() ? `User Note: """${note.trim()}"""` : ''}${lockedBlock}

CURATED PRESET LIBRARY (prefer matching \`presetId\` when accurate):
${buildCompactPresetCatalogForPrompt()}`

  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput(input),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_EXTRACT_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      label: 'style:extract',
      callLabel: callLabel ?? 'style-extract',
      background: false,
      signal,
    }
  )

  const parsed = parseJsonObjectSafe(extractTextFromInteraction(interaction), '风格标签反推')
  const artRoute: StyleArtRoute =
    preferredArtRoute || (parsed.artRoute === 'pixel' ? 'pixel' : 'hd_2d')
  const portraitRoute: StylePortraitRoute =
    parsed.portraitRoute === 'hd_illustration' ? 'hd_illustration' : 'match_game'

  const validSizes: readonly SpriteSize[] = [32, 48, 64, 96, 128, 256, 512]
  const rawSize = Number(parsed.defaultSpriteSize)
  const defaultSpriteSize: SpriteSize = validSizes.includes(rawSize as SpriteSize)
    ? (rawSize as SpriteSize)
    : artRoute === 'pixel'
      ? 96
      : 256

  const techSpecs: StyleTechSpecs = {
    artRoute,
    portraitRoute,
    perspective: pickValid<PerspectiveMode>(
      parsed.perspective,
      ['topdown_34', 'isometric', 'rpg_classic'],
      DEFAULT_STYLE_TECH_SPECS.perspective
    ),
    sourceRenderMode: artRoute === 'pixel' ? 'native_pixel' : 'hd_2d_art',
    defaultSpriteSize,
    tileUnitPx: Math.max(
      16,
      Math.min(256, Math.round(Number(parsed.tileUnitPx) || (artRoute === 'pixel' ? 32 : 64)))
    ),
  }

  const lockedIds = new Set(lockedTags.map((t) => t.id))
  const rawTags = Array.isArray(parsed.tags) ? parsed.tags : []
  const cleanedExtracted: StyleTag[] = []
  for (const item of rawTags) {
    const t = sanitizeStyleTagFromAi(item, 'extracted', lockedIds)
    if (t) cleanedExtracted.push(t)
  }

  const mergedTags = mergeExtractedTagsPreservingLocked(
    existingTags,
    cleanedExtracted,
    incremental || lockedTags.length > 0
  )

  const parsedExcluded = Array.isArray(parsed.excludedContentTags)
    ? parsed.excludedContentTags
        .map((t) => String(t).trim())
        .filter((t) => t.length > 0 && t.length <= 48)
    : []
  const excludedContentTags = Array.from(
    new Set(
      incremental || existingExcludedContentTags.length > 0
        ? [...existingExcludedContentTags, ...parsedExcluded]
        : parsedExcluded
    )
  ).slice(0, 24)

  const parsedRefCats = Array.isArray(parsed.referenceCategories) ? parsed.referenceCategories : []
  const catByIndex = new Map<number, StyleAssetCategory>()
  for (const item of parsedRefCats) {
    if (!item || typeof item !== 'object') continue
    const idx = Math.round(Number((item as Record<string, unknown>).refIndex))
    const cat = pickValid<StyleAssetCategory>(
      (item as Record<string, unknown>).category,
      VALID_CATEGORIES,
      'character'
    )
    if (idx >= 0 && idx < capped.length) {
      catByIndex.set(idx, cat)
    }
  }

  const referenceCategories: Array<{ refIndex: number; category: StyleAssetCategory }> = capped.map(
    (ref, idx) => ({
      refIndex: idx,
      category:
        ref.category && ref.category !== 'auto'
          ? ref.category
          : catByIndex.get(idx) ?? 'character',
    })
  )

  return {
    suggestedName: String(parsed.suggestedName || '定制游戏画风包').trim().slice(0, 32),
    techSpecs,
    tags: mergedTags,
    excludedContentTags,
    referenceCategories,
    estimatedCostUsd: estimateTextCostUsd(Math.max(2, Math.ceil(capped.length / 2))),
  }
}

// ============================================================================
// Natural-Language Tag Refinement (Preserves Locked Tags)
// ============================================================================

const STYLE_REFINE_TAGS_SCHEMA = {
  type: 'object',
  properties: {
    tags: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          dimension: { type: 'string', enum: VALID_DIMENSIONS },
          label: { type: 'string' },
          promptEn: { type: 'string' },
          strength: { type: 'string', enum: ['dominant', 'notable', 'subtle'] },
          categories: { type: 'array', items: { type: 'string', enum: VALID_CATEGORIES } },
        },
        required: ['dimension', 'label', 'promptEn', 'strength'],
      },
    },
    excludedContentTags: { type: 'array', items: { type: 'string' } },
  },
  required: ['tags', 'excludedContentTags'],
}

/** Apply a natural-language adjustment to a tag-based StylePack without touching `locked: true` tags. */
export async function refineStyleTagsWithInstruction(params: {
  pack: StylePack
  instruction: string
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ tags: StyleTag[]; excludedContentTags: string[]; estimatedCostUsd: number }> {
  const { pack, instruction, settings, signal, callLabel } = params
  const lockedTags = (pack.tags || []).filter((t) => t.locked)
  const lockedIds = new Set(lockedTags.map((t) => t.id))

  const prompt = `You are a Principal Game Art Director refining a tag-based game Style Pack according to the user's instruction.
STRICT RULES:
1. NEVER modify, contradict, or delete ANY tag with \`locked: true\`.
2. Keep \`tags\` strictly about visual craft (8 dimensions + \`avoid\` rendering bans).
3. Keep concrete banned source content inside \`excludedContentTags\` (preserve existing entries and add any leaked elements the user wants removed).

Current Tags JSON:
${JSON.stringify(pack.tags, null, 2)}

Current Excluded Content Blacklist:
${JSON.stringify(pack.excludedContentTags, null, 2)}

User Adjustment Request:
"""${instruction.trim()}"""

Return the updated tags list (you may omit or include locked tags; locked tags will be preserved verbatim by the system) and updated excludedContentTags.`

  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput([{ type: 'text', text: prompt }]),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_REFINE_TAGS_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      label: 'style:refine',
      callLabel: callLabel ?? 'style-refine',
      background: false,
      signal,
    }
  )

  const parsed = parseJsonObjectSafe(extractTextFromInteraction(interaction), '风格标签微调')
  const rawTags = Array.isArray(parsed.tags) ? parsed.tags : []
  const cleanedUnlocked: StyleTag[] = []
  for (const item of rawTags) {
    const t = sanitizeStyleTagFromAi(item, 'user', lockedIds)
    if (t) cleanedUnlocked.push(t)
  }

  const mergedTags = mergeExtractedTagsPreservingLocked(pack.tags, cleanedUnlocked, false)
  const excludedContentTags = Array.isArray(parsed.excludedContentTags)
    ? Array.from(
        new Set(
          parsed.excludedContentTags
            .map((s) => String(s).trim())
            .filter((s) => s.length > 0 && s.length <= 48)
        )
      ).slice(0, 24)
    : [...pack.excludedContentTags]

  return {
    tags: mergedTags,
    excludedContentTags,
    estimatedCostUsd: estimateTextCostUsd(),
  }
}

// ============================================================================
// Tag-Only Restoration Iteration Loop (Generate + Gemini 8-Dimension Evaluation)
// ============================================================================

function framingNoteForCategory(category: StyleAssetCategory): string {
  switch (category) {
    case 'portrait':
      return 'FRAMING: Centered bust-to-thigh or three-quarter character illustration occupying ~82% height inside 1:1 canvas on 100% transparent RGBA background, ZERO text or UI borders.'
    case 'character':
      return 'FRAMING: One single full-body game sprite centered horizontally, facing dead-straight forward (0-degree South neutral idle), feet resting near 84% down from top edge, ~14% breathing margin all around, ZERO floor or drop shadow.'
    case 'scene':
      return 'FRAMING: Fill 100% edge-to-edge seamlessly with ZERO border frame, ZERO vignette, ZERO text, ZERO characters.'
    case 'prop':
      return 'FRAMING: Centered isolated map prop occupying ~72% of the 1:1 canvas with clean outer contour on 100% transparent RGBA background, ZERO drop shadow.'
    case 'icon':
      return 'FRAMING: Centered iconic item/ability occupying ~78% of the 1:1 canvas with ~11% transparent margin all around, readable at 32px–64px, ZERO frame, slot border, or text.'
    case 'ui':
      return 'FRAMING: Centered symmetrical flat orthographic 2D UI element occupying ~78% of the canvas with crisp transparent RGBA outside and calm empty interior (ZERO text or letters).'
  }
}

/**
 * Generate ONE tag-only restoration test image (ZERO reference images fed to Nano Banana 3)
 * to verify whether the style tags alone reproduce the target visual grammar.
 */
export async function generateIterationSampleImage(params: {
  pack: StylePack
  category: StyleAssetCategory
  subjectPrompt: string
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; costUsd: number; interactionId: string }> {
  const { pack, category, subjectPrompt, signal, callLabel } = params
  const imageSize: GeminiImageSize = params.imageSize ?? '1K'
  const styleBlock = buildStyleGrammarPromptBlock(pack, category)
  const isCharacterSprite = category === 'character'
  const isScene = category === 'scene'

  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  if (isCharacterSprite) {
    const poseProxyB64 = renderAnchorMannequinProxyBase64({
      direction: 'S',
      perspective: pack.techSpecs.perspective,
      size: 384,
    })
    input.push({ type: 'image', data: poseProxyB64, mime_type: 'image/png' })
    roleNotes.push(
      'Image 1 is ONLY a grey 0-degree front-facing pose & framing silhouette proxy (replace the grey mannequin 100% with the finished character).'
    )
  }

  const prompt = `${roleNotes.length > 0 ? `${roleNotes.join('\n')}\n\n` : ''}Create ONE game-ready ${category} test asset strictly from the text style grammar below (do NOT invent unrelated styles).

SUBJECT TO DRAW (100% NEW CONTENT):
- ${subjectPrompt.trim()}

${styleBlock}

${framingNoteForCategory(category)}`

  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: {
        thinking_level: getNb3ThinkingLevel('style_iterate'),
      },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: isScene ? 'opaque' : 'transparent',
      },
    },
    {
      lane: 'image',
      label: `style:iterate:${category}`,
      callLabel: callLabel ?? `iterate-${category}`,
      background: true,
      signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`还原出图（${category}）失败：模型未返回图像。`)
  }
  return {
    interactionId: (interaction as { id?: string })?.id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    costUsd: estimateImageCostUsd(imageSize),
  }
}

const STYLE_ITERATION_EVAL_SCHEMA = {
  type: 'object',
  properties: {
    overallScore: {
      type: 'number',
      description: '0-100 overall style fidelity score comparing generated candidates against reference images (visual craft ONLY, ignore subject differences)',
    },
    dimensionScores: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          dimension: { type: 'string', enum: VALID_SCORED_DIMENSIONS },
          score: { type: 'number', description: '0-100 score for this visual dimension' },
          gap: { type: 'string', description: 'Concise 1-sentence Chinese explanation of what matches or diverges in this dimension' },
        },
        required: ['dimension', 'score', 'gap'],
      },
      description: 'Scores for all 8 scored dimensions (medium, linework, lighting, color, proportion, texture, world, mood).',
    },
    summary: {
      type: 'string',
      description: 'Concise 1-2 sentence Chinese diagnosis understandable to a game developer.',
    },
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'update', 'remove'] },
          dimension: { type: 'string', enum: VALID_DIMENSIONS },
          targetTagId: {
            type: 'string',
            description: 'Existing tag id for update/remove (NEVER reference a locked tag!); empty string for add.',
          },
          reason: { type: 'string', description: 'Concise Chinese reason explaining how this edit closes the visual gap.' },
          proposedTag: {
            type: 'object',
            properties: {
              label: { type: 'string', description: 'Concise Chinese label (2-14 chars)' },
              promptEn: { type: 'string', description: 'English prompt fragment describing visual craft only' },
              strength: { type: 'string', enum: ['dominant', 'notable', 'subtle'] },
              categories: { type: 'array', items: { type: 'string', enum: VALID_CATEGORIES } },
            },
            required: ['label', 'promptEn', 'strength'],
          },
        },
        required: ['action', 'dimension', 'reason'],
      },
      description: '0 to 6 concrete tag edits targeting the lowest-scoring unlocked dimensions.',
    },
  },
  required: ['overallScore', 'dimensionScores', 'summary', 'suggestions'],
}

/**
 * Evaluate tag-only generated candidates against reference images across all 8 visual dimensions
 * and propose structured tag edits (strictly skipping `locked: true` tags and honoring round history).
 */
export async function evaluateIterationRound(params: {
  pack: StylePack
  categories: readonly StyleAssetCategory[]
  references: readonly { label: string; category: StyleReferenceCategory; dataUrl: string }[]
  samples: readonly { key: string; category: StyleAssetCategory; labelZh: string; imageDataUrl: string }[]
  previousRounds: readonly StyleIterationRound[]
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  overallScore: number
  dimensionScores: StyleIterationDimensionScore[]
  summary: string
  suggestions: StyleTagSuggestion[]
  estimatedCostUsd: number
}> {
  const { pack, categories, references, samples, previousRounds, settings, signal, callLabel } = params
  const input: Array<Record<string, unknown>> = []
  const legend: string[] = []

  // Prioritize reference images matching the tested categories (cap at 8 refs + up to 4 samples <= 12 images)
  const prioritizedRefs = [
    ...references.filter((r) => r.category !== 'auto' && categories.includes(r.category)),
    ...references.filter((r) => r.category === 'auto' || !categories.includes(r.category)),
  ].slice(0, 8)

  for (let i = 0; i < prioritizedRefs.length; i++) {
    const r = prioritizedRefs[i]
    const raw = parseDataUrl(r.dataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    legend.push(`Image ${input.length}: [TARGET REFERENCE · category=${r.category}] ${r.label}`)
  }

  for (const s of samples) {
    const raw = parseDataUrl(s.imageDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    legend.push(`Image ${input.length}: [GENERATED CANDIDATE · category=${s.category}] ${s.labelZh}`)
  }

  const historySummary =
    previousRounds.length > 0
      ? previousRounds
          .slice(-4)
          .map((r) => {
            const accepted = r.suggestions
              .filter((s) => s.status === 'accepted')
              .map((s) => `${s.action}:${s.proposedTag?.label || s.targetTagId || s.dimension}`)
            const rejected = r.suggestions
              .filter((s) => s.status === 'rejected')
              .map((s) => `${s.action}:${s.proposedTag?.label || s.targetTagId || s.dimension}`)
            return `- Round #${r.roundNumber} (${r.categories.join(',')}): score=${r.overallScore}${
              typeof r.csdAvgScore === 'number' ? `, CSD=${r.csdAvgScore}` : ''
            }; accepted=[${accepted.join(', ')}]; rejected=[${rejected.join(', ')}]`
          })
          .join('\n')
      : 'None (this is Round #1).'

  const lockedIds = new Set((pack.tags || []).filter((t) => t.locked).map((t) => t.id))
  const existingTagIds = new Set((pack.tags || []).map((t) => t.id))

  const prompt = `You are a Principal Game Art Director evaluating a TAG-ONLY STYLE RESTORATION TEST for Style Pack "${pack.name}".
The generated candidate images were drawn using ONLY the text style tags below (with DIFFERENT subjects on purpose to test style transfer).

IMAGE LEGEND:
${legend.join('\n')}

TESTED CATEGORIES THIS ROUND: ${categories.join(', ')}
TECH ROUTE: artRoute=${pack.techSpecs.artRoute}, portraitRoute=${pack.techSpecs.portraitRoute}

CURRENT STYLE TAGS (tags with locked=true MUST NEVER be modified or removed!):
${JSON.stringify(pack.tags, null, 2)}

PRIOR ROUND HISTORY (DO NOT re-propose rejected suggestions or flip-flop back and forth!):
${historySummary}

EVALUATION INSTRUCTIONS:
1. Compare ONLY the visual craft ("HOW it is drawn": medium, linework, lighting, color discipline, proportion grammar, texture/detail density, world flavor, mood) between TARGET REFERENCE images and GENERATED CANDIDATE images. Ignore that the drawn subjects are intentionally different!
2. Score ALL 8 scored dimensions (0-100) objectively and explain concrete gaps in concise Chinese.
3. Propose 0 to 6 crisp, high-leverage tag suggestions (\`add\` / \`update\` / \`remove\`) focused on the weakest dimensions.
   - NEVER target any tag with \`locked: true\`.
   - If global craft tags are already locked and you are tuning a specific category (${categories.join(', ')}), prefer adding category-scoped tags (\`categories: ${JSON.stringify(categories)}\`) instead of fighting locked global tags.
   - Keep tag wording strictly about HOW to draw (ZERO source subject content!).`

  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput(input),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_ITERATION_EVAL_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      label: 'style:iterate:eval',
      callLabel: callLabel ?? 'iterate-eval',
      background: false,
      signal,
    }
  )

  const parsed = parseJsonObjectSafe(extractTextFromInteraction(interaction), '还原打磨评估')
  const rawDimScores = Array.isArray(parsed.dimensionScores) ? parsed.dimensionScores : []
  const scoreMap = new Map<StyleScoredDimensionId, StyleIterationDimensionScore>()
  for (const item of rawDimScores) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const dim = pickValid<StyleScoredDimensionId>(obj.dimension, VALID_SCORED_DIMENSIONS, 'medium')
    scoreMap.set(dim, {
      dimension: dim,
      score: Math.max(0, Math.min(100, Math.round(Number(obj.score) || 70))),
      gap: String(obj.gap || '').trim() || '表现基本符合参考画风。',
    })
  }
  const dimensionScores: StyleIterationDimensionScore[] = VALID_SCORED_DIMENSIONS.map(
    (dim) =>
      scoreMap.get(dim) ?? {
        dimension: dim,
        score: 75,
        gap: '本轮未检测到明显偏差。',
      }
  )

  const avgDimScore = Math.round(
    dimensionScores.reduce((sum, d) => sum + d.score, 0) / Math.max(1, dimensionScores.length)
  )
  const overallScore = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.overallScore) || avgDimScore))
  )

  const rawSuggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions : []
  const suggestions: StyleTagSuggestion[] = []
  for (let i = 0; i < rawSuggestions.length && suggestions.length < 6; i++) {
    const item = rawSuggestions[i]
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const action = pickValid<'add' | 'update' | 'remove'>(obj.action, ['add', 'update', 'remove'], 'add')
    const dimension = pickValid<StyleDimensionId>(obj.dimension, VALID_DIMENSIONS, 'medium')
    const targetTagId = typeof obj.targetTagId === 'string' ? obj.targetTagId.trim() : ''
    const reason = String(obj.reason || '').trim()
    if (!reason) continue

    if (action === 'update' || action === 'remove') {
      if (!targetTagId || !existingTagIds.has(targetTagId)) continue
      // Hard guard: never allow suggestions that mutate locked tags
      if (lockedIds.has(targetTagId)) continue
    }

    let proposedTag: StyleTagSuggestion['proposedTag']
    if (action === 'add' || action === 'update') {
      const pt = obj.proposedTag as Record<string, unknown> | undefined
      if (!pt || typeof pt !== 'object') continue
      const label = String(pt.label || '').trim().slice(0, 48)
      const promptEn = String(pt.promptEn || '').trim().slice(0, 320)
      if (!label || !promptEn) continue
      const strength = pickValid<StyleTagStrength>(pt.strength, VALID_STRENGTHS, 'notable')
      const scopedCats = sanitizeExtractedCategories(pt.categories)
      proposedTag = {
        label,
        promptEn,
        strength,
        ...(scopedCats ? { categories: scopedCats } : {}),
      }
    }

    suggestions.push({
      id: `sug_${Date.now().toString(36)}_${i}_${crypto.randomBytes(2).toString('hex')}`,
      action,
      dimension,
      ...(targetTagId ? { targetTagId } : {}),
      reason,
      ...(proposedTag ? { proposedTag } : {}),
      status: 'pending',
    })
  }

  return {
    overallScore,
    dimensionScores,
    summary: String(parsed.summary || '已完成本轮 8 维度还原度评估与标签修改建议。').trim(),
    suggestions,
    estimatedCostUsd: estimateTextCostUsd(Math.max(2, Math.ceil((prioritizedRefs.length + samples.length) / 3))),
  }
}

// ============================================================================
// 7-Slot Benchmark Generation & Dual-Route Vision Audit
// ============================================================================

export async function generateSingleBenchmarkImage(params: {
  pack: StylePack
  slot: StyleBenchmarkSlot
  subjectPrompt: string
  imageSize: GeminiImageSize
  categoryRefDataUrls?: readonly string[]
  styleAnchorDataUrl?: string | null
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; costUsd: number; interactionId: string }> {
  const {
    pack,
    slot,
    subjectPrompt,
    imageSize,
    categoryRefDataUrls = [],
    styleAnchorDataUrl,
    signal,
    callLabel,
  } = params
  const slotMeta = STYLE_BENCHMARK_META_BY_SLOT[slot]
  const category = slotMeta.category
  const styleBlock = buildStyleGrammarPromptBlock(pack, category)
  const useMannequinProxy = slot === 'neutral_char' || slot === 'contrast_char'
  const isSceneTile = slot === 'scene_tile'

  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  // Prefer up to 3 same-category uploaded references; fall back to `neutral_char` style anchor when none exist
  const chosenStyleRefs: string[] =
    categoryRefDataUrls.length > 0
      ? categoryRefDataUrls.slice(0, 3)
      : styleAnchorDataUrl
        ? [styleAnchorDataUrl]
        : []

  for (const refUrl of chosenStyleRefs) {
    const rawRef = parseDataUrl(refUrl)
    const compact = await compactReferencePngBase64(rawRef.data, rawRef.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, pack, category))
  }

  if (useMannequinProxy) {
    const poseProxyB64 = renderAnchorMannequinProxyBase64({
      direction: 'S',
      perspective: pack.techSpecs.perspective,
      size: 384,
    })
    input.push({ type: 'image', data: poseProxyB64, mime_type: 'image/png' })
    roleNotes.push(
      `Image ${input.length} is the strict 0-degree front-facing 3D pose & framing proxy (match ONLY its straight-on shoulders, symmetric neutral stance, and vertical framing — replace the grey mannequin 100% with the finished character).`
    )
  }

  const fullPrompt = `${roleNotes.length > 0 ? `${roleNotes.join('\n')}\n\n` : ''}Create ONE game-ready ${category} benchmark asset (${slotMeta.labelZh}) to validate this game's visual style pack.

SUBJECT TO DRAW (100% NEW CONTENT):
- ${subjectPrompt.trim()}

${styleBlock}

${framingNoteForCategory(category)}`

  input.push({ type: 'text', text: fullPrompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: {
        thinking_level: getNb3ThinkingLevel('style_benchmark'),
      },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: isSceneTile ? 'opaque' : 'transparent',
      },
    },
    {
      lane: 'image',
      label: `style:benchmark:${slot}`,
      callLabel: callLabel ?? 'benchmark-image',
      background: true,
      signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`生成风格试样（${slotMeta.labelZh}）失败：模型未返回图像。`)
  }
  return {
    interactionId: (interaction as { id?: string })?.id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    costUsd: estimateImageCostUsd(imageSize),
  }
}

const STYLE_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    styleConsistencyScore: {
      type: 'number',
      description: '0-100 score for how convincingly all benchmark samples belong to the SAME game art style',
    },
    antiBleedScore: {
      type: 'number',
      description: '0-100 score for content purity (100 = zero banned source elements leaked into the new samples)',
    },
    passed: {
      type: 'boolean',
      description: 'True when styleConsistencyScore >= 78 and antiBleedScore >= 80',
    },
    summary: {
      type: 'string',
      description: 'Concise 1-2 sentence Chinese verdict understandable to a non-artist game developer',
    },
    leakedElements: {
      type: 'array',
      items: { type: 'string' },
      description: 'Any banned source reference elements that leaked into the generated samples (empty array if clean)',
    },
    suggestions: {
      type: 'array',
      items: { type: 'string' },
      description: '1-3 concise actionable Chinese suggestions to tighten style consistency if needed',
    },
  },
  required: ['styleConsistencyScore', 'antiBleedScore', 'passed', 'summary', 'leakedElements', 'suggestions'],
}

/**
 * Inspect generated benchmark samples side-by-side to verify cross-category cohesion & zero content bleed.
 * Explicitly respects pixel-game + HD-portrait dual-route settings so HD portraits are never penalized.
 */
export async function auditStyleBenchmarks(params: {
  pack: StylePack
  samples: { slot: StyleBenchmarkSlot; labelZh: string; imageDataUrl: string }[]
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ audit: StyleBenchmarkQA; estimatedCostUsd: number }> {
  const { pack, samples, settings, signal, callLabel } = params
  const input: Array<Record<string, unknown>> = []

  for (const s of samples) {
    const raw = parseDataUrl(s.imageDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
  }

  const isDualRoutePortrait =
    pack.techSpecs.artRoute === 'pixel' && pack.techSpecs.portraitRoute === 'hd_illustration'
  const slotList = samples.map((s, idx) => `Image ${idx + 1}: ${s.labelZh} (${s.slot})`).join('\n')
  const tagLines = (pack.tags || [])
    .map(
      (t) =>
        `- [${t.dimension}${t.categories?.length ? `/${t.categories.join(',')}` : ''}] ${t.label}: ${t.promptEn}`
    )
    .join('\n')

  const prompt = `You are a strict Commercial Game Art Director auditing ${samples.length} freshly generated style-benchmark assets for Style Pack "${pack.name}".
${slotList}

Active Style Grammar Tags:
${tagLines || '(No custom tags specified)'}

Banned Source Content (Anti-Copy Content Firewall):
${pack.excludedContentTags.join(', ') || 'None'}
${
  isDualRoutePortrait
    ? '\nIMPORTANT DUAL-ROUTE RULE: This is a PIXEL ART game whose Character Portrait (`portrait`) intentionally uses HIGH-RESOLUTION NON-PIXEL 2D ILLUSTRATION! Do NOT penalize the portrait for lacking pixel blocks; evaluate whether its color harmony, lighting temperature, mood, and worldbuilding motifs match the rest of the game.'
    : ''
}

Evaluate two things objectively:
1. styleConsistencyScore (0-100): Do all attached samples genuinely look made for the SAME commercial game (matching craft, lighting temperature, color harmony, and worldbuilding language)?
2. antiBleedScore (0-100): Did the samples stay 100% faithful to their own new subjects without leaking banned source content or copying the neutral traveler's grey tunic into the contrast goblin?

Respond in JSON with concise Chinese summary & actionable suggestions.`

  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput(input),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_AUDIT_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      label: 'style:audit',
      callLabel: callLabel ?? 'style-audit',
      background: false,
      signal,
    }
  )

  const parsed = parseJsonObjectSafe(
    extractTextFromInteraction(interaction),
    '风格试样视觉审计'
  ) as Partial<StyleBenchmarkQA>
  const styleConsistencyScore = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.styleConsistencyScore) || 80))
  )
  const antiBleedScore = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.antiBleedScore) || 85))
  )
  return {
    audit: {
      styleConsistencyScore,
      antiBleedScore,
      passed:
        typeof parsed.passed === 'boolean'
          ? parsed.passed
          : styleConsistencyScore >= 78 && antiBleedScore >= 80,
      summary: String(parsed.summary || '已完成风格一致性与防抄体检。').trim(),
      leakedElements: Array.isArray(parsed.leakedElements)
        ? parsed.leakedElements.map((s) => String(s).trim()).filter(Boolean)
        : [],
      suggestions: Array.isArray(parsed.suggestions)
        ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean)
        : [],
    },
    estimatedCostUsd: estimateTextCostUsd(),
  }
}
