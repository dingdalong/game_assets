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
  type StyleDirectionProposal,
  type StyleExploreRound,
  type StyleExploreTagChange,
  type StyleExploreVariant,
  type StyleExtractResult,
  type StyleIterationDimensionScore,
  type StyleIterationRound,
  type StylePack,
  type StylePitchSlot,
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
  estimateMultimodalTextCostUsd,
  getNb3ThinkingLevel,
  getTextThinkingLevel,
  IMAGE_MODEL,
} from '../config.js'
import {
  callGemini,
  extractImageFromInteraction,
  extractInteractionCostUsd,
  extractTextFromInteraction,
  extractUsageFromInteraction,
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
export const MAX_EXCLUDED_CONTENT_TAGS = 32

function normalizeExcludedContentKey(term: string): string {
  return term.replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Merge newly extracted content anti-copy terms with prior terms.
 * Newly extracted terms ALWAYS take priority so fresh reference subjects are never truncated by old entries;
 * optional `removedTerms` lets incremental extraction drop redundant/synonym old terms cleanly.
 */
export function mergeExcludedContentTags(
  existing: readonly string[],
  incoming: readonly string[],
  options?: {
    preserveExisting?: boolean
    removedTerms?: readonly string[]
    maxItems?: number
  }
): string[] {
  const maxItems = Math.max(1, options?.maxItems ?? MAX_EXCLUDED_CONTENT_TAGS)
  const preserveExisting = options?.preserveExisting ?? false
  const removedKeys = new Set(
    (options?.removedTerms || [])
      .map((t) => normalizeExcludedContentKey(String(t || '')))
      .filter(Boolean)
  )

  const out: string[] = []
  const seen = new Set<string>()
  const pushClean = (raw: string, allowRemoved: boolean) => {
    const cleaned = String(raw || '').replace(/\s+/g, ' ').trim()
    if (!cleaned || cleaned.length > 48) return
    const key = normalizeExcludedContentKey(cleaned)
    if (!allowRemoved && removedKeys.has(key)) return
    if (seen.has(key)) return
    seen.add(key)
    out.push(cleaned)
  }

  for (const term of incoming) {
    pushClean(term, true)
  }
  if (preserveExisting) {
    for (const term of existing) {
      pushClean(term, false)
    }
  }
  return out.slice(0, maxItems)
}

function parseStrictScore0To100(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 && raw <= 100 ? Math.round(raw) : null
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.trim())
    return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : null
  }
  return null
}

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
  lockedIds: ReadonlySet<string>,
  existingUnlockedIds?: ReadonlySet<string>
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
  // Preserve explicit existing unlocked tag ID when AI updates a tag in-place so the old ID is replaced rather than duplicated
  const id =
    rawId && existingUnlockedIds?.has(rawId)
      ? rawId
      : preset && preset.dimension === dimension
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
 * untouched, honoring explicit `removedTagIds` for unlocked tags, updating matching unlocked tag IDs
 * in place, and deduplicating by `(id)` or `(dimension, label, categories)`.
 */
export function mergeExtractedTagsPreservingLocked(
  existingTags: readonly StyleTag[],
  extractedTags: readonly StyleTag[],
  incremental: boolean,
  removedTagIds?: readonly string[]
): StyleTag[] {
  const lockedTags = existingTags.filter((t) => t.locked)
  const lockedIds = new Set(lockedTags.map((t) => t.id))
  const lockedSignatures = new Set(
    lockedTags.map(
      (t) =>
        `${t.dimension}::${t.label.toLowerCase()}::${(t.categories || []).slice().sort().join(',')}`
    )
  )
  const removedUnlockedIds = new Set(
    (removedTagIds || []).filter((id) => typeof id === 'string' && id.trim() && !lockedIds.has(id))
  )

  const out: StyleTag[] = lockedTags.map((t) => ({
    ...t,
    ...(t.categories ? { categories: [...t.categories] } : {}),
  }))
  const seenIds = new Set(lockedIds)
  const seenSigs = new Set(lockedSignatures)

  // In incremental mode: newly extracted/updated tags come first (replacing same-ID unlocked tags),
  // and remaining unlocked tags are kept ONLY when not explicitly deleted via `removedTagIds`.
  const keptExistingUnlocked = incremental
    ? existingTags.filter((t) => !t.locked && !removedUnlockedIds.has(t.id))
    : []
  const candidates = [...extractedTags, ...keptExistingUnlocked]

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
          id: {
            type: 'string',
            description:
              'When updating an existing UNLOCKED tag in incremental mode, return its exact existing id to replace it in place; leave empty for brand-new tags.',
          },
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
    removedTagIds: {
      type: 'array',
      items: { type: 'string' },
      description:
        'In incremental mode, IDs of existing UNLOCKED tags that must be removed because they contradict or duplicate the updated visual craft (NEVER include locked tag IDs). Empty array on fresh extraction.',
    },
    excludedContentTags: {
      type: 'array',
      items: { type: 'string' },
      description:
        '6 to 16 concrete source-subject content elements seen in the newly attached reference images (hair color/style, outfits, weapons, species, specific character colors, emblems) that MUST be banned from bleeding into new assets. Concise Chinese tags, deduplicated without near-synonyms.',
    },
    removedExcludedContentTags: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Optional prior blacklist entries to drop because they are redundant near-synonyms of cleaner entries (e.g. dropping duplicate wording of the same solid background color).',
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
    'removedTagIds',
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
  const unlockedTags = existingTags.filter((t) => !t.locked)
  const isIncrementalMode = incremental || lockedTags.length > 0

  const lockedBlock =
    lockedTags.length > 0
      ? `\nLOCKED EXISTING TAGS (IMMUTABLE — DO NOT CONTRADICT, MODIFY, OR DELETE THESE; NEVER include their IDs in \`removedTagIds\`):\n${lockedTags
          .map(
            (t) =>
              `- id="${t.id}" [${t.dimension}] ${t.label} (${t.promptEn})${t.categories?.length ? ` [categories=${t.categories.join(',')}]` : ' [global]'}`
          )
          .join('\n')}`
      : ''

  const unlockedBlock =
    unlockedTags.length > 0 && isIncrementalMode
      ? `\nEXISTING UNLOCKED TAGS (YOU CAN UPDATE IN PLACE BY RETURNING THE SAME \`id\`, OR DELETE BY PUTTING \`id\` INTO \`removedTagIds\` — NEVER leave contradictory or duplicate tags in the same dimension/category!):\n${unlockedTags
          .map(
            (t) =>
              `- id="${t.id}" [${t.dimension}] ${t.label} (${t.promptEn}) [strength=${t.strength}]${t.categories?.length ? ` [categories=${t.categories.join(',')}]` : ' [global]'}`
          )
          .join('\n')}`
      : ''

  const existingBlacklistBlock =
    existingExcludedContentTags.length > 0
      ? `\nEXISTING CONTENT ANTI-COPY BLACKLIST (avoid near-synonym duplicates; put redundant old duplicates in \`removedExcludedContentTags\` and ALWAYS emit fresh concrete subject bans from the newly attached images in \`excludedContentTags\`):\n${JSON.stringify(existingExcludedContentTags)}`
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
${isIncrementalMode ? '8. INCREMENTAL EXTRACTION MODE: Preserve all locked tags verbatim. Inspect EXISTING UNLOCKED TAGS carefully: if the newly attached reference images contradict, refine, or supersede any unlocked tag (e.g. changing thick outlines to lineless, or duplicating head-to-body proportion), either update that tag in place using its exact `id` OR put its `id` in `removedTagIds`. Unrelated still-valid unlocked tags may be kept unchanged.' : ''}
${note?.trim() ? `User Note: """${note.trim()}"""` : ''}${lockedBlock}${unlockedBlock}${existingBlacklistBlock}

CURATED PRESET LIBRARY (prefer matching \`presetId\` when accurate):
${buildCompactPresetCatalogForPrompt()}`

  input.push({ type: 'text', text: prompt })

  const extractThinking = getTextThinkingLevel('style_extract', settings.textModel)
  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput(input),
      generation_config: { thinking_level: extractThinking },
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
  const unlockedIds = new Set(unlockedTags.map((t) => t.id))
  const rawTags = Array.isArray(parsed.tags) ? parsed.tags : []
  const cleanedExtracted: StyleTag[] = []
  for (const item of rawTags) {
    const t = sanitizeStyleTagFromAi(item, 'extracted', lockedIds, unlockedIds)
    if (t) cleanedExtracted.push(t)
  }

  const removedTagIds = Array.isArray(parsed.removedTagIds)
    ? Array.from(
        new Set(
          parsed.removedTagIds
            .map((id) => String(id || '').trim())
            .filter((id) => id.length > 0 && unlockedIds.has(id) && !lockedIds.has(id))
        )
      )
    : []

  const mergedTags = mergeExtractedTagsPreservingLocked(
    existingTags,
    cleanedExtracted,
    isIncrementalMode,
    removedTagIds
  )

  const parsedExcluded = Array.isArray(parsed.excludedContentTags)
    ? parsed.excludedContentTags.map((t) => String(t))
    : []
  const removedExcluded = Array.isArray(parsed.removedExcludedContentTags)
    ? parsed.removedExcludedContentTags.map((t) => String(t))
    : []
  const excludedContentTags = mergeExcludedContentTags(
    existingExcludedContentTags,
    parsedExcluded,
    {
      preserveExisting: isIncrementalMode || existingExcludedContentTags.length > 0,
      removedTerms: removedExcluded,
    }
  )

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
    ...(removedTagIds.length > 0 ? { removedTagIds } : {}),
    excludedContentTags,
    referenceCategories,
    estimatedCostUsd: estimateMultimodalTextCostUsd({
      usage: extractUsageFromInteraction(interaction),
      imageCount: capped.length,
      promptChars: prompt.length,
      expectedOutputTokens: 1600,
      model: settings.textModel,
      thinkingLevel: getTextThinkingLevel('style_extract', settings.textModel),
    }),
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

  const refineThinking = getTextThinkingLevel('style_refine', settings.textModel)
  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput([{ type: 'text', text: prompt }]),
      generation_config: { thinking_level: refineThinking },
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
    ? mergeExcludedContentTags([], parsed.excludedContentTags.map((s) => String(s)))
    : [...pack.excludedContentTags]

  return {
    tags: mergedTags,
    excludedContentTags,
    estimatedCostUsd: estimateMultimodalTextCostUsd({
      usage: extractUsageFromInteraction(interaction),
      imageCount: 0,
      promptChars: prompt.length,
      expectedOutputTokens: 1200,
      model: settings.textModel,
      thinkingLevel: getTextThinkingLevel('style_refine', settings.textModel),
    }),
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
  taskKind?: 'style_iterate' | 'style_explore'
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; costUsd: number; interactionId: string }> {
  const { pack, category, subjectPrompt, signal, callLabel } = params
  const imageSize: GeminiImageSize = params.imageSize ?? '1K'
  const taskKind = params.taskKind ?? 'style_iterate'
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
        thinking_level: getNb3ThinkingLevel(taskKind),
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
    costUsd: extractInteractionCostUsd(
      IMAGE_MODEL,
      interaction,
      estimateImageCostUsd(imageSize, { thinkingLevel: getNb3ThinkingLevel(taskKind) })
    ),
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

  const evalThinking = getTextThinkingLevel('style_evaluate', settings.textModel)
  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput(input),
      generation_config: { thinking_level: evalThinking },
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
    if (
      typeof obj.dimension !== 'string' ||
      !(VALID_SCORED_DIMENSIONS as readonly string[]).includes(obj.dimension)
    ) {
      continue
    }
    const dim = obj.dimension as StyleScoredDimensionId
    const parsedScore = parseStrictScore0To100(obj.score)
    if (parsedScore === null) {
      throw new Error(
        `AI 还原评估维度「${dim}」分数无效（${String(obj.score)}），已拒绝填充默认假分，请重试本轮评估。`
      )
    }
    scoreMap.set(dim, {
      dimension: dim,
      score: parsedScore,
      gap: String(obj.gap || '').trim() || '表现基本符合参考画风。',
    })
  }
  const missingDims = VALID_SCORED_DIMENSIONS.filter((dim) => !scoreMap.has(dim))
  if (missingDims.length > 0) {
    throw new Error(
      `AI 还原评估结果不完整，缺少 ${missingDims.length} 个维度打分（${missingDims.join('、')}），已拒绝补全默认假分，请重试本轮评估。`
    )
  }
  const dimensionScores: StyleIterationDimensionScore[] = VALID_SCORED_DIMENSIONS.map(
    (dim) => scoreMap.get(dim)!
  )

  const overallScore = parseStrictScore0To100(parsed.overallScore)
  if (overallScore === null) {
    throw new Error(
      `AI 还原评估返回的综合分数无效（${String(parsed.overallScore)}），已拒绝填充默认假分，请重试本轮评估。`
    )
  }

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
    estimatedCostUsd: estimateMultimodalTextCostUsd({
      usage: extractUsageFromInteraction(interaction),
      imageCount: prioritizedRefs.length + samples.length,
      promptChars: prompt.length,
      expectedOutputTokens: 1600,
      model: settings.textModel,
      thinkingLevel: getTextThinkingLevel('style_evaluate', settings.textModel),
    }),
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
    costUsd: extractInteractionCostUsd(
      IMAGE_MODEL,
      interaction,
      estimateImageCostUsd(imageSize, { thinkingLevel: getNb3ThinkingLevel('style_benchmark') })
    ),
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

  const auditThinking = getTextThinkingLevel('style_benchmark_audit', settings.textModel)
  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput(input),
      generation_config: { thinking_level: auditThinking },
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
  const styleConsistencyScore = parseStrictScore0To100(parsed.styleConsistencyScore)
  const antiBleedScore = parseStrictScore0To100(parsed.antiBleedScore)
  if (styleConsistencyScore === null || antiBleedScore === null) {
    throw new Error('风格试样视觉审计返回分数无效，已拒绝填充默认假分，请重试审计。')
  }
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
    estimatedCostUsd: estimateMultimodalTextCostUsd({
      usage: extractUsageFromInteraction(interaction),
      imageCount: Math.max(0, input.length - 1),
      promptChars: prompt.length,
      expectedOutputTokens: 900,
      model: settings.textModel,
      thinkingLevel: getTextThinkingLevel('style_benchmark_audit', settings.textModel),
    }),
  }
}

// ============================================================================
// Phase 2: No-Ref Brainstorm (1-Sentence -> 4 Style Directions)
// ============================================================================

const STYLE_BRAINSTORM_SCHEMA = {
  type: 'object',
  properties: {
    proposals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short catchy Chinese title (4-12 chars) naming this art direction' },
          tagline: { type: 'string', description: 'One punchy Chinese sentence summarizing the visual feel' },
          rationale: { type: 'string', description: 'One concise Chinese sentence explaining why this direction fits the game' },
          previewPrompt: {
            type: 'string',
            description: 'Concise English subject prompt tailored to the requested previewCategory to showcase this direction clearly',
          },
          tags: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                presetId: { type: 'string' },
                dimension: { type: 'string', enum: VALID_DIMENSIONS },
                label: { type: 'string' },
                promptEn: { type: 'string' },
                strength: { type: 'string', enum: ['dominant', 'notable', 'subtle'] },
                categories: { type: 'array', items: { type: 'string', enum: VALID_CATEGORIES } },
              },
              required: ['dimension', 'label', 'promptEn', 'strength'],
            },
          },
        },
        required: ['title', 'tagline', 'rationale', 'previewPrompt', 'tags'],
      },
      description: 'Exactly 4 visually distinct commercial game art direction proposals.',
    },
  },
  required: ['proposals'],
}

/**
 * Brainstorm 4 genuinely distinct visual art directions from a 1-sentence game description
 * when the user has no reference images yet.
 */
export async function brainstormStyleDirections(params: {
  prompt: string
  artRoute: StyleArtRoute
  portraitRoute: StylePortraitRoute
  previewCategory: StyleAssetCategory
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ proposals: StyleDirectionProposal[]; estimatedCostUsd: number }> {
  const { prompt, artRoute, portraitRoute, previewCategory, settings, signal, callLabel } = params
  const cleanPitch = prompt.trim()
  if (!cleanPitch) {
    throw new Error('请先输入一句话游戏描述。')
  }

  const aiPrompt = `You are a Principal Game Art Director pitching 4 GENUINELY DISTINCT commercial 2D game art style directions for a new game when the developer has NO reference images yet.

GAME DESCRIPTION:
"""${cleanPitch}"""

TECHNICAL ROUTE:
- artRoute: ${artRoute === 'pixel' ? 'PIXEL ART (crisp integer pixel clusters, zero blur)' : 'HD 2D NON-PIXEL ART (crisp modern 2D illustration/game sprite art)'}
- portraitRoute: ${portraitRoute === 'hd_illustration' ? 'HD 2D character portraits paired with pixel in-game sprites' : 'Unified route across portraits & in-game assets'}
- previewCategory to showcase all 4 proposals: ${previewCategory}

RULES:
1. Propose EXACTLY 4 visually distinct directions that explore meaningfully different combinations of medium, linework, lighting, color mood, and texture (do NOT output 4 near-identical variations!).
2. Each proposal must contain 8 to 14 structured \`tags\` covering the 8 craft dimensions (\`medium\`, \`linework\`, \`lighting\`, \`color\`, \`proportion\`, \`texture\`, \`world\`, \`mood\`) plus at least 1 \`avoid\` rendering ban.
3. Prefer matching \`presetId\` from our curated preset library below when fitting, and invent custom Chinese \`label\` + English \`promptEn\` tags for unique craft nuances.
4. Keep \`tags\` strictly about HOW to draw (ZERO specific character names or copyrighted franchise names!).
5. Write a vivid, self-contained English \`previewPrompt\` matching \`previewCategory="${previewCategory}"\` so all 4 directions showcase the game's world cleanly.

CURATED PRESET LIBRARY:
${buildCompactPresetCatalogForPrompt()}`

  const brainstormThinking = getTextThinkingLevel('style_brainstorm', settings.textModel)
  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput([{ type: 'text', text: aiPrompt }]),
      generation_config: { thinking_level: brainstormThinking },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_BRAINSTORM_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      label: 'style:brainstorm',
      callLabel: callLabel ?? 'style-brainstorm',
      background: false,
      signal,
    }
  )

  const parsed = parseJsonObjectSafe(extractTextFromInteraction(interaction), '无图风格发散')
  const rawList = Array.isArray(parsed.proposals) ? parsed.proposals : []
  const now = new Date().toISOString()
  const emptyLocked = new Set<string>()
  const proposals: StyleDirectionProposal[] = []

  for (let i = 0; i < rawList.length && proposals.length < 4; i++) {
    const item = rawList[i]
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const rawTags = Array.isArray(obj.tags) ? obj.tags : []
    const cleanedTags: StyleTag[] = []
    const seen = new Set<string>()
    for (const rt of rawTags) {
      const t = sanitizeStyleTagFromAi(rt, 'preset', emptyLocked)
      if (!t || seen.has(t.id)) continue
      seen.add(t.id)
      cleanedTags.push(t)
    }
    if (cleanedTags.length === 0) continue

    proposals.push({
      id: `dir_${Date.now().toString(36)}_${i}_${crypto.randomBytes(2).toString('hex')}`,
      title: String(obj.title || `方向 ${i + 1}`).trim().slice(0, 28),
      tagline: String(obj.tagline || '风格探索备选方向').trim().slice(0, 120),
      rationale: String(obj.rationale || '契合当前游戏题材的视觉路线。').trim().slice(0, 220),
      artRoute,
      portraitRoute,
      previewCategory,
      previewPrompt:
        String(obj.previewPrompt || '').trim().slice(0, 400) ||
        'heroic young adventurer holding a travel lantern in a clear neutral stance',
      tags: cleanedTags,
      createdAt: now,
    })
  }

  if (proposals.length === 0) {
    throw new Error('AI 未能生成有效的风格方向，请补充游戏题材描述后重试。')
  }

  return {
    proposals,
    estimatedCostUsd: estimateMultimodalTextCostUsd({
      usage: extractUsageFromInteraction(interaction),
      imageCount: 0,
      promptChars: aiPrompt.length,
      expectedOutputTokens: 2000,
      model: settings.textModel,
      thinkingLevel: getTextThinkingLevel('style_brainstorm', settings.textModel),
    }),
  }
}

// ============================================================================
// Phase 2: Controlled Micro-Variant Exploration (1-2 Unlocked Dimensions)
// ============================================================================

export type StyleTagMutationOutcome =
  | 'applied'
  | 'skipped_duplicate'
  | 'skipped_locked'
  | 'skipped_invalid'

export function buildStyleTagDedupKey(
  dimension: StyleDimensionId,
  label: string,
  categories?: readonly StyleAssetCategory[]
): string {
  const catSig = categories && categories.length > 0 ? [...categories].sort().join(',') : ''
  return `${dimension}::${label.trim().toLowerCase()}::${catSig}`
}

/**
 * Single source of truth for applying one tag mutation (`add` / `update` / `remove`) onto a
 * mutable tag array while strictly enforcing `locked: true` protection and deduplication.
 * Shared across manual suggestion accept, auto-iterate auto-accept, and micro-variant merging.
 */
export function applySingleTagChangePreservingLocked(
  tags: StyleTag[],
  change: StyleExploreTagChange,
  options?: {
    onLocked?: 'skip' | 'throw'
    onDuplicateAdd?: 'skip' | 'update_unlocked'
  }
): StyleTagMutationOutcome {
  const onLocked = options?.onLocked ?? 'skip'
  const onDuplicateAdd = options?.onDuplicateAdd ?? 'skip'

  if (change.action === 'add' && change.proposedTag) {
    const label = change.proposedTag.label.trim()
    const promptEn = change.proposedTag.promptEn.trim()
    if (!label || !promptEn) return 'skipped_invalid'
    const proposedCats =
      change.proposedTag.categories && change.proposedTag.categories.length > 0
        ? [...change.proposedTag.categories]
        : undefined
    const addKey = buildStyleTagDedupKey(change.dimension, label, proposedCats)
    const dupIdx = tags.findIndex(
      (t) => buildStyleTagDedupKey(t.dimension, t.label, t.categories) === addKey
    )
    if (dupIdx >= 0) {
      if (onDuplicateAdd === 'update_unlocked') {
        if (tags[dupIdx].locked) return 'skipped_locked'
        tags[dupIdx] = {
          ...tags[dupIdx],
          promptEn,
          strength: change.proposedTag.strength,
          source: 'iteration',
        }
        return 'applied'
      }
      return 'skipped_duplicate'
    }
    tags.push({
      id: `tag_${change.dimension}_${crypto.randomBytes(4).toString('hex')}`,
      dimension: change.dimension,
      label,
      promptEn,
      strength: change.proposedTag.strength,
      locked: false,
      source: 'iteration',
      ...(proposedCats ? { categories: proposedCats } : {}),
    })
    return 'applied'
  }

  if (change.action === 'update' && change.targetTagId && change.proposedTag) {
    const targetIdx = tags.findIndex((t) => t.id === change.targetTagId)
    if (targetIdx < 0) return 'skipped_invalid'
    if (tags[targetIdx].locked) {
      if (onLocked === 'throw') {
        throw new Error(`标签「${tags[targetIdx].label}」已锁定，无法自动修改。`)
      }
      return 'skipped_locked'
    }
    const label = change.proposedTag.label.trim()
    const promptEn = change.proposedTag.promptEn.trim()
    if (!label || !promptEn) return 'skipped_invalid'
    tags[targetIdx] = {
      ...tags[targetIdx],
      dimension: change.dimension,
      label,
      promptEn,
      strength: change.proposedTag.strength,
      source: 'iteration',
      categories:
        change.proposedTag.categories && change.proposedTag.categories.length > 0
          ? [...change.proposedTag.categories]
          : undefined,
    }
    return 'applied'
  }

  if (change.action === 'remove' && change.targetTagId) {
    const targetIdx = tags.findIndex((t) => t.id === change.targetTagId)
    if (targetIdx < 0) return 'skipped_invalid'
    if (tags[targetIdx].locked) {
      if (onLocked === 'throw') {
        throw new Error(`标签「${tags[targetIdx].label}」已锁定，无法自动删除。`)
      }
      return 'skipped_locked'
    }
    tags.splice(targetIdx, 1)
    return 'applied'
  }

  return 'skipped_invalid'
}

/**
 * Pure deterministic helper applying a micro-variant's `tagChanges` onto an existing tag list
 * while strictly protecting every `locked: true` tag from modification or removal.
 */
export function applyExploreTagChangesPreservingLocked(
  existingTags: readonly StyleTag[],
  tagChanges: readonly StyleExploreTagChange[]
): StyleTag[] {
  const next: StyleTag[] = existingTags.map((t) => ({
    ...t,
    ...(t.categories && t.categories.length > 0 ? { categories: [...t.categories] } : {}),
  }))

  for (const ch of tagChanges) {
    applySingleTagChangePreservingLocked(next, ch, {
      onLocked: 'skip',
      onDuplicateAdd: 'update_unlocked',
    })
  }

  return next
}

const STYLE_EXPLORE_VARIANTS_SCHEMA = {
  type: 'object',
  properties: {
    variants: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short Chinese title (4-12 chars) naming what changed' },
          changeSummary: {
            type: 'string',
            description: 'Concise 1-sentence Chinese summary of the 1-2 dimensions adjusted',
          },
          mutatedDimensions: {
            type: 'array',
            items: { type: 'string', enum: VALID_SCORED_DIMENSIONS },
            description: '1 or 2 scored visual dimensions mutated in this variant',
          },
          tagChanges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', enum: ['add', 'update', 'remove'] },
                dimension: { type: 'string', enum: VALID_DIMENSIONS },
                targetTagId: { type: 'string' },
                proposedTag: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    promptEn: { type: 'string' },
                    strength: { type: 'string', enum: ['dominant', 'notable', 'subtle'] },
                    categories: { type: 'array', items: { type: 'string', enum: VALID_CATEGORIES } },
                  },
                  required: ['label', 'promptEn', 'strength'],
                },
              },
              required: ['action', 'dimension'],
            },
          },
        },
        required: ['title', 'changeSummary', 'mutatedDimensions', 'tagChanges'],
      },
      description: '3 to 4 controlled micro-variants, each mutating ONLY 1-2 unlocked dimensions.',
    },
  },
  required: ['variants'],
}

/**
 * Propose 3-4 controlled micro-variants of an existing StylePack where each variant mutates ONLY
 * 1-2 unlocked dimensions (protecting `locked: true` tags and avoiding prior disliked directions).
 */
export async function proposeExploreVariants(params: {
  pack: StylePack
  category: StyleAssetCategory
  count?: number
  instruction?: string
  previousRounds: readonly StyleExploreRound[]
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ variants: StyleExploreVariant[]; estimatedCostUsd: number }> {
  const { pack, category, instruction, previousRounds, settings, signal, callLabel } = params
  const count = Math.max(2, Math.min(4, Math.round(params.count ?? 4)))
  const lockedIds = new Set((pack.tags || []).filter((t) => t.locked).map((t) => t.id))
  const existingIds = new Set((pack.tags || []).map((t) => t.id))

  const likedNotes: string[] = []
  const dislikedNotes: string[] = []
  for (const r of previousRounds.slice(-4)) {
    for (const v of r.variants) {
      if (v.vote === 'liked') likedNotes.push(`- [LIKED] ${v.title}: ${v.changeSummary}`)
      if (v.vote === 'disliked') dislikedNotes.push(`- [DISLIKED] ${v.title}: ${v.changeSummary}`)
    }
  }

  const aiPrompt = `You are a Principal Game Art Director running a CONTROLLED MICRO-VARIANT EXPLORATION for Style Pack "${pack.name}" (preview category: ${category}).

CURRENT STYLE TAGS (tags with locked=true are STRICTLY IMMUTABLE):
${JSON.stringify(pack.tags, null, 2)}

PRIOR USER TASTE FEEDBACK:
Liked directions (build upon or respect these qualities):
${likedNotes.length > 0 ? likedNotes.join('\n') : '(None yet)'}
Disliked directions (DO NOT repeat or suggest similar shifts):
${dislikedNotes.length > 0 ? dislikedNotes.join('\n') : '(None yet)'}
${instruction?.trim() ? `\nUSER EXPLORATION DIRECTION HINT:\n"""${instruction.trim()}"""` : ''}

RULES:
1. Propose EXACTLY ${count} meaningfully different micro-variants.
2. CONTROLLED EXPERIMENT RULE: Each variant MUST mutate ONLY 1 or 2 unlocked visual dimensions (e.g., Variant 1 shifts lighting temperature + rim light, Variant 2 shifts linework thickness/color, Variant 3 shifts color saturation/contrast, Variant 4 shifts texture brushwork/grain) so the user can compare apples-to-apples on the SAME fixed subject!
3. NEVER modify or remove any tag with \`locked: true\`.
4. Every \`tagChanges\` entry with \`action="update"\` or \`action="remove"\` MUST reference an existing unlocked \`targetTagId\` from the JSON above.
5. Keep all tag wording strictly about HOW to draw (ZERO subject/content elements).`

  const exploreThinking = getTextThinkingLevel('style_explore', settings.textModel)
  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput([{ type: 'text', text: aiPrompt }]),
      generation_config: { thinking_level: exploreThinking },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_EXPLORE_VARIANTS_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      label: 'style:explore:propose',
      callLabel: callLabel ?? 'style-explore-propose',
      background: false,
      signal,
    }
  )

  const parsed = parseJsonObjectSafe(extractTextFromInteraction(interaction), '微变体探索方案')
  const rawList = Array.isArray(parsed.variants) ? parsed.variants : []
  const variants: StyleExploreVariant[] = []

  for (let i = 0; i < rawList.length && variants.length < count; i++) {
    const item = rawList[i]
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const rawDims = Array.isArray(obj.mutatedDimensions) ? obj.mutatedDimensions : []
    const mutatedDimensions = Array.from(
      new Set(
        rawDims
          .map((d) => String(d).trim())
          .filter((d): d is StyleScoredDimensionId =>
            (VALID_SCORED_DIMENSIONS as readonly string[]).includes(d)
          )
      )
    ).slice(0, 2)

    const rawChanges = Array.isArray(obj.tagChanges) ? obj.tagChanges : []
    const tagChanges: StyleExploreTagChange[] = []
    for (const rc of rawChanges) {
      if (!rc || typeof rc !== 'object') continue
      const ch = rc as Record<string, unknown>
      const action = pickValid<'add' | 'update' | 'remove'>(
        ch.action,
        ['add', 'update', 'remove'],
        'add'
      )
      const dimension = pickValid<StyleDimensionId>(ch.dimension, VALID_DIMENSIONS, 'lighting')
      const targetTagId = typeof ch.targetTagId === 'string' ? ch.targetTagId.trim() : ''

      if (action === 'update' || action === 'remove') {
        if (!targetTagId || !existingIds.has(targetTagId) || lockedIds.has(targetTagId)) continue
      }

      let proposedTag: StyleExploreTagChange['proposedTag']
      if (action === 'add' || action === 'update') {
        const pt = ch.proposedTag as Record<string, unknown> | undefined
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

      tagChanges.push({
        action,
        dimension,
        ...(targetTagId ? { targetTagId } : {}),
        ...(proposedTag ? { proposedTag } : {}),
      })
    }

    if (tagChanges.length === 0) continue

    const effectiveDims: StyleScoredDimensionId[] =
      mutatedDimensions.length > 0
        ? mutatedDimensions
        : Array.from(
            new Set(
              tagChanges
                .map((c) => c.dimension)
                .filter((d): d is StyleScoredDimensionId => d !== 'avoid')
            )
          ).slice(0, 2)

    variants.push({
      id: `var_${Date.now().toString(36)}_${i}_${crypto.randomBytes(2).toString('hex')}`,
      title: String(obj.title || `微变体 ${i + 1}`).trim().slice(0, 28),
      changeSummary: String(obj.changeSummary || '调整 1~2 项视觉维度').trim().slice(0, 140),
      mutatedDimensions: effectiveDims.length > 0 ? effectiveDims : ['lighting'],
      tagChanges,
      vote: null,
    })
  }

  if (variants.length === 0) {
    throw new Error('未能生成有效的微变体方案（可能全部维度都已锁定，请解锁 1~2 项后再探索）。')
  }

  return {
    variants,
    estimatedCostUsd: estimateMultimodalTextCostUsd({
      usage: extractUsageFromInteraction(interaction),
      imageCount: 0,
      promptChars: aiPrompt.length,
      expectedOutputTokens: 1400,
      model: settings.textModel,
      thinkingLevel: getTextThinkingLevel('style_explore', settings.textModel),
    }),
  }
}

// ============================================================================
// Phase 2: Pitch Sheet Generators (16:9 Gameplay Mockup & Key Visual KV)
// ============================================================================

export async function generateStylePitchImage(params: {
  pack: StylePack
  slot: StylePitchSlot
  customPrompt?: string
  categoryAnchors: readonly { slot: StyleBenchmarkSlot; labelZh: string; dataUrl: string }[]
  characterRefs: readonly { id: string; name: string; role: 'master' | 'portrait'; dataUrl: string }[]
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; costUsd: number; interactionId: string }> {
  const {
    pack,
    slot,
    customPrompt,
    categoryAnchors,
    characterRefs,
    signal,
    callLabel,
  } = params
  const imageSize: GeminiImageSize = params.imageSize ?? '2K'
  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  // Attach up to 3 style benchmark anchors
  for (const anchor of categoryAnchors.slice(0, 3)) {
    const raw = parseDataUrl(anchor.dataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    const anchorCat = STYLE_BENCHMARK_META_BY_SLOT[anchor.slot].category
    roleNotes.push(
      `Image ${input.length} [${anchor.labelZh}]: ${buildStyleOnlyReferenceInstruction(input.length, pack, anchorCat)}`
    )
  }

  // Attach up to 4 selected character references as STRICT IDENTITY references
  const selectedChars = characterRefs.slice(0, 4)
  for (const charRef of selectedChars) {
    const raw = parseDataUrl(charRef.dataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(
      `Image ${input.length} [CHARACTER IDENTITY REFERENCE — "${charRef.name}" (${charRef.role === 'portrait' ? 'portrait illustration' : 'in-game sprite'})]: INCLUDE this exact character in the composition, strictly preserving their hairstyle, face, outfit silhouette, palette, and signature weapon/accessories.`
    )
  }

  const primaryCategory: StyleAssetCategory = slot === 'key_visual' ? 'portrait' : 'scene'
  // Omit category default rule (`ZERO characters/UI` on scene, `transparent RGBA` on portrait)
  // because 16:9 pitch sheets are full-bleed opaque widescreen scenes featuring characters & (for mockup) HUD.
  const styleBlock = buildStyleGrammarPromptBlock(pack, primaryCategory, {
    omitDefaultCategoryRule: true,
  })
  const charSummary =
    selectedChars.length > 0
      ? `FEATURED CHARACTERS TO INCLUDE (${selectedChars.length}): ${selectedChars.map((c) => c.name).join(', ')}.`
      : 'FEATURED CHARACTERS: 2 original heroes belonging naturally to this game world (do NOT copy banned reference content).'

  const slotBrief =
    slot === 'mockup_16_9'
      ? `CREATE A 16:9 COMMERCIAL IN-GAME GAMEPLAY SCREENSHOT MOCKUP (VERTICAL SLICE PITCH IMAGE):
- Show an authentic live gameplay frame strictly matching the game's ${pack.techSpecs.perspective} camera angle.
- Place the featured character(s) naturally grounded on the playable environment terrain at realistic gameplay scale (matching the tile & world rhythm), surrounded by cohesive interactive props and layered background depth.
- Include subtle, clean, non-intrusive stylized game HUD framing (top-left health/mana bars and bottom quick-slot icons matching the UI style anchor) — USE ICONIC SYMBOLS & BARS ONLY, ZERO unreadable gibberish text, ZERO watermarks, ZERO UI overlapping characters.
- Ensure crisp figure-ground contrast so characters pop immediately off the ground plane.`
      : `CREATE A 16:9 COMMERCIAL KEY VISUAL / STEAM CAPSULE PROMOTIONAL HERO ARTWORK:
- Compose a dramatic, polished widescreen cinematic game key visual showcasing the featured character(s) in dynamic heroic poses against an evocative vista of this game world.
- Reserve clean atmospheric breathing space near the upper-left or upper-center sky/backdrop for future game title typography.
- ZERO baked text, ZERO logos, ZERO watermarks, ZERO UI HUD overlays.`

  const fullPrompt = `${roleNotes.length > 0 ? `REFERENCE IMAGE ROLES:\n${roleNotes.join('\n')}\n\n` : ''}${slotBrief}

${charSummary}
${customPrompt?.trim() ? `\nART DIRECTOR SCENE BRIEF:\n- ${customPrompt.trim()}\n` : ''}
${styleBlock}

FRAMING: Full-bleed 16:9 opaque widescreen composition filling edge-to-edge cleanly.`

  input.push({ type: 'text', text: fullPrompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: {
        thinking_level: getNb3ThinkingLevel('style_pitch'),
      },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '16:9',
        image_size: imageSize,
        background: 'opaque',
      },
    },
    {
      lane: 'image',
      label: `style:pitch:${slot}`,
      callLabel: callLabel ?? `pitch-${slot}`,
      background: true,
      signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`生成立项样张（${slot === 'mockup_16_9' ? '16:9 效果图' : '主视觉 KV'}）失败：模型未返回图像。`)
  }
  return {
    interactionId: (interaction as { id?: string })?.id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    costUsd: extractInteractionCostUsd(
      IMAGE_MODEL,
      interaction,
      estimateImageCostUsd(imageSize, { thinkingLevel: getNb3ThinkingLevel('style_pitch') })
    ),
  }
}
