/**
 * Universal Game-Wide Style Lab Engine:
 * - Extracts pure visual grammar ("HOW to draw") from 1-3 reference images while isolating
 *   concrete source subjects into an explicit anti-copy firewall (`excludedContentTags`).
 * - Compiles category-specific commercial art-direction rules (character / scene tile / prop / UI)
 *   from one shared StylePack (zero per-character prompt band-aids).
 * - Generates neutral + high-contrast benchmark samples via Nano Banana 3 (`v1beta`, native alpha
 *   transparency for cutouts, opaque edge-to-edge for ground tiles, `thinking_level: 'high'` for
 *   style-vs-content decoupling), then runs an automated Gemini 4 Vision style/anti-bleed audit.
 */

import {
  buildStyleBibleFromFusion,
  DEFAULT_STYLE_FUSION,
  DEFAULT_STYLE_TECH_SPECS,
  getStyleMediumMeta,
  STYLE_ACCENT_OPTIONS,
  STYLE_GENRE_OPTIONS,
  STYLE_LIGHTING_OPTIONS,
  STYLE_MEDIUM_OPTIONS,
  STYLE_MOOD_OPTIONS,
  type GeminiImageSize,
  type ModelSettings,
  type PerspectiveMode,
  type SpriteSize,
  type StyleArtRoute,
  type StyleBenchmarkMode,
  type StyleBenchmarkQA,
  type StyleBenchmarkSlot,
  type StyleBible,
  type StyleExtractResult,
  type StyleFusionSpec,
  type StyleGenreId,
  type StyleLightingAngle,
  type StyleMediumAccentId,
  type StyleMediumId,
  type StyleMoodId,
  type StylePack,
  type StyleTechSpecs,
} from '../../shared/types.js'
import { estimateImageCostUsd, getNb3ThinkingLevel } from '../config.js'
import {
  createGeminiClient,
  extractImageFromInteraction,
  extractTextFromInteraction,
  GEMINI_BATCH_MAX_CONCURRENCY,
  parseDataUrl,
  runGeminiBatch,
  toDataUrl,
  toUserInput,
  withGeminiRetry,
} from './geminiClient.js'
import { renderTurnaroundMannequinProxyBase64 } from './mannequinRasterizer.js'
import { compactReferencePngBase64 } from './templateRenderer.js'
import { getPerspectivePromptText } from './characterDirector.js'

const IMAGE_MODEL = 'gemini-nano-banana-3' as const

export type StyleAssetCategory = 'character' | 'scene_tile' | 'prop_item' | 'ui_frame'

export const DEFAULT_BENCHMARK_PROMPTS: Record<
  StyleBenchmarkSlot,
  { labelZh: string; prompt: string }
> = {
  neutral_char: {
    labelZh: '中立标杆角色',
    prompt:
      'A plain neutral traveler apprentice standing calmly in unadorned muted stone-grey and warm-taupe simple tunic, plain leather belt, and simple travel boots, short plain dark-brown hair, empty relaxed hands, zero ornate accessories or flashy colors',
  },
  contrast_char: {
    labelZh: '反差防抄检验',
    prompt:
      'A stout short-bearded green-skinned goblin alchemist wearing round brass spectacles, patched olive-ochre vest, holding a small glowing amber glass vial in the right hand and a worn satchel at the hip',
  },
  scene_tile: {
    labelZh: '无缝场景地砖',
    prompt:
      'A seamless edge-to-edge game ground tile with weathered flagstone paving, subtle moss tufts along cracks, and muted earth pebbles matching the game world motifs',
  },
  prop_item: {
    labelZh: '道具与拾取物',
    prompt:
      'A sturdy banded supply chest with an ornate clasp and a small sealed glass elixir bottle resting cleanly beside it',
  },
  ui_frame: {
    labelZh: 'UI 弹窗边框',
    prompt:
      'A clean empty rectangular 9-slice RPG dialog/status window frame with symmetrical ornamental corners and a calm dark low-noise interior ready for readable game text (ZERO text inside)',
  },
}

/**
 * Compile universal, category-aware style rules from a StylePack.
 * Enforces "lock HOW to draw, free WHAT is drawn" + explicit anti-copy content firewall.
 */
export function buildStyleGrammarPromptBlock(
  pack: Pick<StylePack, 'fusion' | 'techSpecs' | 'bible'>,
  category: StyleAssetCategory
): string {
  const { bible, techSpecs, fusion } = pack
  const isPixel = fusion.artRoute === 'pixel'
  const perspText = getPerspectivePromptText(techSpecs.perspective)

  const categorySubRule: Record<StyleAssetCategory, string> = {
    character:
      'ASSET CATEGORY RULE (PLAYABLE CHARACTER / NPC): Occupy the highest gameplay readability tier — crispest outer silhouette separation, full value range from deep tinted darks to bright focal highlights, clear limb separation, 100% native transparent RGBA background with ZERO floor/drop shadow. Give this character its OWN distinct 60-30-10 local color palette while sharing the exact global shadow temperature and rendering craft.',
    scene_tile:
      'ASSET CATEGORY RULE (SEAMLESS ENVIRONMENT GROUND TILE): Recede behind characters — compress contrast and saturation 20–35% softer than characters, use soft internal shading/color-hold lines with ZERO heavy dark outer borders, fill 100% edge-to-edge as a seamlessly tileable top-down ground texture with even diffuse lighting and ZERO characters, props, borders, or text.',
    prop_item:
      'ASSET CATEGORY RULE (GAME PROP / PICKUP): Match the exact material specular language, brushwork/pixel density, and camera angle of the Style Pack with clean readable outer contour, centered on 100% native transparent RGBA background with ZERO cast shadow or ground plane.',
    ui_frame:
      'ASSET CATEGORY RULE (2D FLAT GAME UI FRAME): Strict flat orthographic 2D front view (ZERO 3D camera perspective), symmetrical clean 9-slice stretchable border geometry inheriting ONLY the worldbuilding ornamental trim and material craft of the Style Pack, calm low-noise interior ready for text overlay, ZERO letters/numbers/text inside, 100% native transparent RGBA outside the frame.',
  }

  const lines = [
    'LOCKED GAME-WIDE ART DIRECTION (STYLE BIBLE — APPLY VISUAL CRAFT ONLY):',
    `- Rendering Craft & Medium: ${bible.renderingCraft}`,
    `- Linework & Contours: ${bible.lineworkRules}`,
    `- Lighting & Shading: ${bible.lightingAndShading}`,
    `- Proportion & Texel Scale: ${bible.proportionAndScale}`,
    `- Material Rendering Grammar: ${bible.materialLanguage}`,
    `- Gameplay Value Hierarchy: ${bible.valueHierarchy}`,
    `- Color Discipline: ${bible.colorDiscipline}`,
    `- Worldbuilding Motifs: ${bible.worldMotifs}`,
    category === 'ui_frame'
      ? '- Camera: Strict flat 2D orthographic UI view (zero perspective tilt).'
      : `- Camera Perspective: ${perspText}`,
    `- ${categorySubRule[category]}`,
    `- Craft Avoid List: ${bible.negativeStyleRules}`,
    isPixel
      ? `- Pixel Fidelity Lock: Authentic hard-edged pixel clusters targeting ${techSpecs.defaultSpriteSize}px character scale (${techSpecs.tileUnitPx}px tile grid), zero soft blur or mixed pixel sizes.`
      : `- High-Res 2D Fidelity Lock: Crisp smooth non-pixel 2D game art targeting ${techSpecs.defaultSpriteSize}px scale (${techSpecs.tileUnitPx}px tile grid), zero pixelation or photographic blur.`,
  ]

  if (bible.excludedContentTags.length > 0) {
    lines.push(
      `- ANTI-COPY CONTENT FIREWALL (STRICTLY FORBIDDEN FROM SOURCE REFERENCE): NEVER copy, inherit, or bleed ANY of these unrelated source-subject elements into the new artwork: ${bible.excludedContentTags.join(', ')}. Transfer ONLY drawing craft, line weight, brushwork/pixel clusters, lighting angle, and shading grammar.`
    )
  }

  lines.push(
    '- ORIGINALITY FIREWALL: Design strictly original game art with zero recognizable copyrighted commercial game, anime, or movie IP characters, logos, or trademarked emblems.'
  )

  return lines.join('\n')
}

/**
 * Natural-language role binding for Nano Banana 3 multi-image generation so a Neutral Style Anchor
 * locks visual craft without contaminating the new asset's subject, silhouette, or local colors.
 */
export function buildStyleOnlyReferenceInstruction(
  imageIndex: number,
  pack: Pick<StylePack, 'name' | 'bible'>,
  category: StyleAssetCategory
): string {
  const antiCopy =
    pack.bible.excludedContentTags.length > 0
      ? ` NEVER copy the reference image's outfit, hairstyle, colors, or banned elements (${pack.bible.excludedContentTags.join(', ')}).`
      : ` NEVER copy the reference image's specific outfit, face, hair, or local color palette.`
  const scopeNote =
    category === 'character'
      ? 'Match ONLY its exact rendering medium, line thickness, shading transitions, lighting direction, head-to-body scale, and brushwork/pixel craft while drawing a 100% NEW character design.'
      : `Match ONLY its exact rendering medium, brushwork/pixel density, lighting direction, and material finish while following the ${category} category rules.`
  return `Image ${imageIndex} is the STYLE-ONLY ANCHOR for game style pack "${pack.name}". ${scopeNote}${antiCopy}`
}

const STYLE_EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    suggestedName: {
      type: 'string',
      description: 'Short catchy Chinese title for this art style pack (4-12 chars, describing art style ONLY, never a character name)',
    },
    artRoute: { type: 'string', enum: ['hd_2d', 'pixel'] },
    primaryMedium: {
      type: 'string',
      enum: STYLE_MEDIUM_OPTIONS.map((m) => m.id),
    },
    secondaryAccent: {
      type: 'string',
      enum: STYLE_ACCENT_OPTIONS.map((a) => a.id),
    },
    mediumPrimaryWeight: { type: 'number' },
    primaryGenre: {
      type: 'string',
      enum: STYLE_GENRE_OPTIONS.map((g) => g.id),
    },
    secondaryGenre: {
      type: 'string',
      enum: ['none', ...STYLE_GENRE_OPTIONS.map((g) => g.id)],
    },
    genrePrimaryWeight: { type: 'number' },
    lightingAngle: {
      type: 'string',
      enum: STYLE_LIGHTING_OPTIONS.map((l) => l.id),
    },
    mood: {
      type: 'string',
      enum: STYLE_MOOD_OPTIONS.map((m) => m.id),
    },
    perspective: {
      type: 'string',
      enum: ['topdown_34', 'isometric', 'rpg_classic'],
    },
    defaultSpriteSize: {
      type: 'number',
      enum: [32, 48, 64, 96, 128, 256, 512],
    },
    tileUnitPx: { type: 'number' },
    renderingCraft: {
      type: 'string',
      description:
        'Pure visual medium, brushwork or pixel cluster technique, shading transition style. ZERO mention of specific characters, hair, outfits, or weapons!',
    },
    lineworkRules: {
      type: 'string',
      description:
        'Exact outline thickness hierarchy (outer contour vs internal lines), ink color tinting, crispness rules. ZERO mention of specific objects!',
    },
    lightingAndShading: {
      type: 'string',
      description:
        'Primary key light direction, shadow hue temperature (cool/warm), cel vs volumetric ramp depth. ZERO mention of specific character colors!',
    },
    proportionAndScale: {
      type: 'string',
      description:
        'Head-to-body ratio, silhouette readability, detail frequency & texel density scale applicable across ALL characters in this game.',
    },
    materialLanguage: {
      type: 'string',
      description:
        'How general materials (metal, fabric, leather, stone, wood, glowing energy) are rendered via highlights/folds/grain — NO specific costumes!',
    },
    valueHierarchy: {
      type: 'string',
      description:
        'How characters pop at high contrast while environments recede 20-35% softer and UI remains flat and low-noise.',
    },
    colorDiscipline: {
      type: 'string',
      description:
        'Global saturation ceiling, neutral/shadow tint temperature, highlight warmth — WITHOUT locking a single character local color palette.',
    },
    worldMotifs: {
      type: 'string',
      description:
        'General architectural, pattern, and craft motifs of this game world (e.g. cloud filigree, tactical seams, weathered iron) — NOT one person outfit.',
    },
    negativeStyleRules: {
      type: 'string',
      description: 'Comma-separated rendering anti-patterns to avoid so style never drifts.',
    },
    excludedContentTags: {
      type: 'array',
      items: { type: 'string' },
      description:
        '6 to 14 concrete subject/content elements visible in the source reference image(s) (e.g. specific hair color/style, cloak/armor/dress, weapon, species, pose, specific colors) that MUST be banned from bleeding into new characters or assets. Write concise Chinese or bilingual tags.',
    },
  },
  required: [
    'suggestedName',
    'artRoute',
    'primaryMedium',
    'secondaryAccent',
    'mediumPrimaryWeight',
    'primaryGenre',
    'secondaryGenre',
    'genrePrimaryWeight',
    'lightingAngle',
    'mood',
    'perspective',
    'defaultSpriteSize',
    'tileUnitPx',
    'renderingCraft',
    'lineworkRules',
    'lightingAndShading',
    'proportionAndScale',
    'materialLanguage',
    'valueHierarchy',
    'colorDiscipline',
    'worldMotifs',
    'negativeStyleRules',
    'excludedContentTags',
  ],
}

function pickValid<T extends string>(val: unknown, valid: readonly T[], fallback: T): T {
  return typeof val === 'string' && (valid as readonly string[]).includes(val) ? (val as T) : fallback
}

/**
 * Analyze 1-3 user-supplied reference images (or an existing character's master portrait)
 * to extract a pure, reusable, content-stripped StyleBible + explicit anti-copy blacklist.
 */
export async function extractStyleFromReferences(params: {
  referenceImages: string[]
  fusionNote?: string
  preferredArtRoute?: StyleArtRoute
  settings: ModelSettings
}): Promise<StyleExtractResult> {
  const { referenceImages, fusionNote, preferredArtRoute, settings } = params
  if (!referenceImages || referenceImages.length === 0) {
    throw new Error('请至少上传 1 张风格参考图，或从已有角色选择定妆图。')
  }

  const ai = createGeminiClient()
  const input: Array<Record<string, unknown>> = []
  for (const dataUrl of referenceImages.slice(0, 3)) {
    const raw = parseDataUrl(dataUrl)
    const compact = compactReferencePngBase64(raw.data, raw.mime_type, 768)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
  }

  const prompt = `You are a Principal Game Art Director building a reusable commercial 2D/HD-2D Game Art Style Bible from ${Math.min(3, referenceImages.length)} visual reference image(s).

CRITICAL OBJECTIVE — STRICT STYLE-VS-CONTENT DECOUPLING:
Your job is to extract **ONLY HOW IT IS DRAWN** (rendering technique, outline weight/color, shading ramps, key light angle, shadow hue temperature, head-to-body proportion scale, material specular craft, saturation discipline) so this style can be used to create 50 completely DIFFERENT characters, monsters, tilesets, props, and UI frames for the same game!

STRICT ANTI-COPY RULES:
1. NEVER mention any specific character's gender, species, hairstyle, hair color, cape/cloak/armor/costume, weapon, pose, or exact character palette colors inside renderingCraft, lineworkRules, lightingAndShading, proportionAndScale, materialLanguage, valueHierarchy, colorDiscipline, or worldMotifs!
2. Instead, list EVERY concrete subject/content element you see in the reference image(s) (e.g., "金色高马尾", "绯红披风", "银白板甲", "发光蓝晶长枪", "海盗草帽", "红色马甲") inside \`excludedContentTags\` so our downstream Anti-Copy Firewall explicitly forbids bleeding them into new assets.
3. If multiple images are provided, synthesize a harmonious unified visual grammar following the user's fusion note (if any).
${preferredArtRoute ? `4. Preferred production route: ${preferredArtRoute === 'pixel' ? 'PIXEL ART (crisp pixel grid)' : 'HD 2D NON-PIXEL ART (smooth high-res 2D)'}.` : ''}
${fusionNote?.trim() ? `5. User Fusion / Emphasis Note: """${fusionNote.trim()}"""` : ''}`

  input.push({ type: 'text', text: prompt })

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.textModel,
      input: toUserInput(input) as never,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_EXTRACT_SCHEMA,
      } as never,
      store: false,
    })
  )

  const parsed = JSON.parse(extractTextFromInteraction(interaction)) as Record<string, unknown>

  const artRoute: StyleArtRoute =
    preferredArtRoute || (parsed.artRoute === 'pixel' ? 'pixel' : 'hd_2d')
  const validMediums = STYLE_MEDIUM_OPTIONS.map((m) => m.id)
  let primaryMedium = pickValid<StyleMediumId>(
    parsed.primaryMedium,
    validMediums,
    artRoute === 'pixel' ? 'pixel_hd2d' : 'anime_cel'
  )
  // Keep medium consistent with artRoute
  if (getStyleMediumMeta(primaryMedium).route !== artRoute) {
    primaryMedium = artRoute === 'pixel' ? 'pixel_hd2d' : 'anime_cel'
  }

  const fusion: StyleFusionSpec = {
    artRoute,
    primaryMedium,
    secondaryAccent: pickValid<StyleMediumAccentId>(
      parsed.secondaryAccent,
      STYLE_ACCENT_OPTIONS.map((a) => a.id),
      'none'
    ),
    mediumPrimaryWeight: Math.max(
      55,
      Math.min(100, Math.round(Number(parsed.mediumPrimaryWeight) || 80))
    ),
    primaryGenre: pickValid<StyleGenreId>(
      parsed.primaryGenre,
      STYLE_GENRE_OPTIONS.map((g) => g.id),
      'medieval_fantasy'
    ),
    secondaryGenre: pickValid<StyleGenreId | 'none'>(
      parsed.secondaryGenre,
      ['none', ...STYLE_GENRE_OPTIONS.map((g) => g.id)],
      'none'
    ),
    genrePrimaryWeight: Math.max(
      55,
      Math.min(100, Math.round(Number(parsed.genrePrimaryWeight) || 75))
    ),
    lightingAngle: pickValid<StyleLightingAngle>(
      parsed.lightingAngle,
      STYLE_LIGHTING_OPTIONS.map((l) => l.id),
      'top_left_45'
    ),
    mood: pickValid<StyleMoodId>(
      parsed.mood,
      STYLE_MOOD_OPTIONS.map((m) => m.id),
      'vibrant_heroic'
    ),
    fusionNote: fusionNote?.trim() || '',
  }

  const validSizes: readonly SpriteSize[] = [32, 48, 64, 96, 128, 256, 512]
  const rawSize = Number(parsed.defaultSpriteSize)
  const defaultSpriteSize: SpriteSize = validSizes.includes(rawSize as SpriteSize)
    ? (rawSize as SpriteSize)
    : artRoute === 'pixel'
      ? 96
      : 256

  const techSpecs: StyleTechSpecs = {
    perspective: pickValid<PerspectiveMode>(
      parsed.perspective,
      ['topdown_34', 'isometric', 'rpg_classic'],
      DEFAULT_STYLE_TECH_SPECS.perspective
    ),
    sourceRenderMode: artRoute === 'pixel' ? 'native_pixel' : 'hd_2d_art',
    defaultSpriteSize,
    tileUnitPx: Math.max(16, Math.min(256, Math.round(Number(parsed.tileUnitPx) || (artRoute === 'pixel' ? 32 : 64)))),
  }

  const fallbackBible = buildStyleBibleFromFusion(fusion, techSpecs)
  const excludedTags = Array.isArray(parsed.excludedContentTags)
    ? Array.from(
        new Set(
          parsed.excludedContentTags
            .map((t) => String(t).trim())
            .filter((t) => t.length > 0 && t.length <= 48)
        )
      ).slice(0, 16)
    : []

  const bible: StyleBible = {
    renderingCraft: String(parsed.renderingCraft || fallbackBible.renderingCraft).trim(),
    lineworkRules: String(parsed.lineworkRules || fallbackBible.lineworkRules).trim(),
    lightingAndShading: String(parsed.lightingAndShading || fallbackBible.lightingAndShading).trim(),
    proportionAndScale: String(parsed.proportionAndScale || fallbackBible.proportionAndScale).trim(),
    materialLanguage: String(parsed.materialLanguage || fallbackBible.materialLanguage).trim(),
    valueHierarchy: String(parsed.valueHierarchy || fallbackBible.valueHierarchy).trim(),
    colorDiscipline: String(parsed.colorDiscipline || fallbackBible.colorDiscipline).trim(),
    worldMotifs: String(parsed.worldMotifs || fallbackBible.worldMotifs).trim(),
    negativeStyleRules: String(parsed.negativeStyleRules || fallbackBible.negativeStyleRules).trim(),
    excludedContentTags: excludedTags,
  }

  return {
    suggestedName: String(parsed.suggestedName || '定制游戏画风包').trim().slice(0, 32),
    fusion: { ...DEFAULT_STYLE_FUSION, ...fusion },
    techSpecs,
    bible,
    estimatedCostUsd: 0.002,
  }
}

const STYLE_REFINE_SCHEMA = {
  type: 'object',
  properties: {
    renderingCraft: { type: 'string' },
    lineworkRules: { type: 'string' },
    lightingAndShading: { type: 'string' },
    proportionAndScale: { type: 'string' },
    materialLanguage: { type: 'string' },
    valueHierarchy: { type: 'string' },
    colorDiscipline: { type: 'string' },
    worldMotifs: { type: 'string' },
    negativeStyleRules: { type: 'string' },
    excludedContentTags: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'renderingCraft',
    'lineworkRules',
    'lightingAndShading',
    'proportionAndScale',
    'materialLanguage',
    'valueHierarchy',
    'colorDiscipline',
    'worldMotifs',
    'negativeStyleRules',
    'excludedContentTags',
  ],
}

/** Apply a natural-language user adjustment to an existing StyleBible without losing anti-copy rules */
export async function refineStyleBibleWithInstruction(params: {
  pack: StylePack
  instruction: string
  settings: ModelSettings
}): Promise<{ bible: StyleBible; estimatedCostUsd: number }> {
  const { pack, instruction, settings } = params
  const ai = createGeminiClient()

  const prompt = `You are a Principal Game Art Director refining an existing game-wide Style Bible JSON based on the user's feedback.
Keep EVERY rule strictly about visual craft ("HOW to draw") and NEVER inject concrete character outfits/hair/weapons into the visual grammar fields.
Preserve existing \`excludedContentTags\` (and add any leaked elements the user mentions wanting removed).

Current Style Bible JSON:
${JSON.stringify(pack.bible, null, 2)}

User Adjustment Request:
"""${instruction.trim()}"""

Return the updated Style Bible JSON.`

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.textModel,
      input: toUserInput([{ type: 'text', text: prompt }]) as never,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_REFINE_SCHEMA,
      } as never,
      store: false,
    })
  )

  const parsed = JSON.parse(extractTextFromInteraction(interaction)) as Partial<StyleBible>
  return {
    bible: {
      ...pack.bible,
      ...parsed,
      excludedContentTags: Array.isArray(parsed.excludedContentTags)
        ? parsed.excludedContentTags.map((t) => String(t).trim()).filter(Boolean)
        : pack.bible.excludedContentTags,
    },
    estimatedCostUsd: 0.001,
  }
}

async function generateSingleBenchmarkImage(params: {
  pack: StylePack
  slot: StyleBenchmarkSlot
  subjectPrompt: string
  imageSize: GeminiImageSize
  styleAnchorDataUrl?: string | null
  sourceRefDataUrl?: string | null
}): Promise<{ imageDataUrl: string; costUsd: number }> {
  const { pack, slot, subjectPrompt, imageSize, styleAnchorDataUrl, sourceRefDataUrl } = params
  const ai = createGeminiClient()
  const category: StyleAssetCategory =
    slot === 'scene_tile'
      ? 'scene_tile'
      : slot === 'prop_item'
        ? 'prop_item'
        : slot === 'ui_frame'
          ? 'ui_frame'
          : 'character'

  const styleBlock = buildStyleGrammarPromptBlock(pack, category)
  const isCharacter = category === 'character'
  const isSceneTile = category === 'scene_tile'
  const poseProxyB64 = isCharacter
    ? renderTurnaroundMannequinProxyBase64({
        direction: 'S',
        perspective: pack.techSpecs.perspective,
        size: 384,
      })
    : null

  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  // Prefer our own neutral style anchor whenever available; only allow an optional source reference
  // during Wave 1 (minting neutral_char) with strict style-only anti-copy firewall!
  const styleRefUrl = styleAnchorDataUrl || (slot === 'neutral_char' ? sourceRefDataUrl : null)
  if (styleRefUrl) {
    const rawRef = parseDataUrl(styleRefUrl)
    const compact = compactReferencePngBase64(rawRef.data, rawRef.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, pack, category))
  }

  if (poseProxyB64) {
    input.push({ type: 'image', data: poseProxyB64, mime_type: 'image/png' })
    roleNotes.push(
      `Image ${input.length} is the strict 0-degree front-facing 3D pose & framing proxy (match ONLY its straight-on shoulders, symmetric neutral stance, and vertical framing — replace the grey mannequin 100% with the finished character).`
    )
  }

  const framingNote = isCharacter
    ? 'FRAMING: One single full-body game sprite centered horizontally, facing dead-straight forward (0-degree South neutral idle), feet resting near 84% down from top edge, comfortable ~14% margin all around, ZERO floor or drop shadow.'
    : isSceneTile
      ? 'FRAMING: Fill 100% edge-to-edge seamlessly with ZERO border frame, ZERO vignette, ZERO text, ZERO characters.'
      : category === 'ui_frame'
        ? 'FRAMING: Centered symmetrical rectangular UI frame occupying ~78% of the canvas with crisp transparent RGBA outside and calm empty readable center (ZERO text or letters).'
        : 'FRAMING: Centered game prop/item occupying ~70% of the canvas with clean outer contour on 100% transparent RGBA background, ZERO drop shadow.'

  const fullPrompt = `${roleNotes.length > 0 ? `${roleNotes.join('\n')}\n\n` : ''}Create ONE game-ready ${category.replace('_', ' ')} benchmark asset to validate this game's visual style pack.

SUBJECT TO DRAW (100% NEW CONTENT):
- ${subjectPrompt.trim()}

${styleBlock}

${framingNote}`

  input.push({ type: 'text', text: fullPrompt })

  const responseFormat: Record<string, unknown> = {
    type: 'image',
    mime_type: 'image/png',
    aspect_ratio: '1:1',
    image_size: imageSize,
    background: isSceneTile ? 'opaque' : 'transparent',
  }

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: IMAGE_MODEL,
      input: toUserInput(input) as never,
      response_modalities: ['text', 'image'] as never,
      generation_config: {
        // Tier-aware thinking depth strengthens style-vs-content decoupling on Nano Banana 3
        thinking_level: getNb3ThinkingLevel('style_benchmark'),
      } as never,
      response_format: responseFormat as never,
      store: false,
    })
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`生成风格试样（${slot}）失败：模型未返回图像。`)
  }
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    costUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

const STYLE_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    styleConsistencyScore: { type: 'number', description: '0-100 score for how convincingly all benchmark samples belong to the SAME game art style (linework, shading, brushwork, proportions, lighting)' },
    antiBleedScore: { type: 'number', description: '0-100 score for content purity (100 = zero banned source elements leaked into the new samples)' },
    passed: { type: 'boolean', description: 'True when styleConsistencyScore >= 78 and antiBleedScore >= 80' },
    summary: { type: 'string', description: 'Concise 1-2 sentence Chinese verdict understandable to a non-artist game developer' },
    leakedElements: {
      type: 'array',
      items: { type: 'string' },
      description: 'Any source reference elements that leaked into the generated samples (empty array if clean)',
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
 * Inspect generated benchmark samples side-by-side to verify style cohesion & zero content bleed.
 */
export async function auditStyleBenchmarks(params: {
  pack: StylePack
  samples: { slot: StyleBenchmarkSlot; labelZh: string; imageDataUrl: string }[]
  settings: ModelSettings
}): Promise<{ audit: StyleBenchmarkQA; estimatedCostUsd: number }> {
  const { pack, samples, settings } = params
  const ai = createGeminiClient()
  const input: Array<Record<string, unknown>> = []

  samples.forEach((s) => {
    const raw = parseDataUrl(s.imageDataUrl)
    const compact = compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
  })

  const slotList = samples.map((s, idx) => `Image ${idx + 1}: ${s.labelZh} (${s.slot})`).join('\n')
  const prompt = `You are a strict Commercial Game Art Director auditing ${samples.length} freshly generated style-benchmark assets for Style Pack "${pack.name}".
${slotList}

Locked Style Bible:
- Rendering: ${pack.bible.renderingCraft}
- Linework: ${pack.bible.lineworkRules}
- Lighting: ${pack.bible.lightingAndShading}
- Proportions: ${pack.bible.proportionAndScale}
- Banned Source Content (Anti-Copy Firewall): ${pack.bible.excludedContentTags.join(', ') || 'None'}

Evaluate two things objectively:
1. styleConsistencyScore (0-100): Do all attached samples genuinely look drawn by the SAME studio artist for the SAME game (matching outline weight, brushwork/pixel density, lighting direction, shadow temperature, and proportion scale)?
2. antiBleedScore (0-100): Did the contrast sample(s) stay 100% faithful to their own new subject without leaking banned source content or copying the neutral traveler's grey tunic?

Respond in JSON with concise Chinese summary & actionable suggestions.`

  input.push({ type: 'text', text: prompt })

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.textModel,
      input: toUserInput(input) as never,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STYLE_AUDIT_SCHEMA,
      } as never,
      store: false,
    })
  )

  const parsed = JSON.parse(extractTextFromInteraction(interaction)) as Partial<StyleBenchmarkQA>
  const styleConsistencyScore = Math.max(0, Math.min(100, Math.round(Number(parsed.styleConsistencyScore) || 80)))
  const antiBleedScore = Math.max(0, Math.min(100, Math.round(Number(parsed.antiBleedScore) || 85)))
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
    estimatedCostUsd: 0.001,
  }
}

/**
 * 2-Wave Style Benchmark Runner:
 * - Wave 1: Mint `neutral_char` (clean neutral style anchor — uses pure StyleBible + optional 1-time source ref)
 * - Wave 2: Generate `contrast_char` (and optionally `scene_tile`, `prop_item`, `ui_frame`) in parallel,
 *           referencing ONLY our freshly minted `neutral_char` as Style-Only Anchor (zero source bleed!).
 * - Wave 3: Run lightweight Gemini 4 Vision anti-bleed + consistency audit (<$0.001, non-fatal).
 */
export async function generateStyleBenchmarkBoard(params: {
  pack: StylePack
  mode: StyleBenchmarkMode
  customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
  sourceRefDataUrl?: string | null
  existingNeutralAnchorDataUrl?: string | null
  imageSize?: GeminiImageSize
  settings: ModelSettings
}): Promise<{
  images: { slot: StyleBenchmarkSlot; labelZh: string; prompt: string; imageDataUrl: string }[]
  failedSlots: {
    slot: StyleBenchmarkSlot
    labelZh: string
    message: string
    isQuotaError?: boolean
  }[]
  skippedSlots: StyleBenchmarkSlot[]
  abortedByQuota: boolean
  quotaWarning?: string
  audit: StyleBenchmarkQA | null
  estimatedCostUsd: number
}> {
  const {
    pack,
    mode,
    customPrompts = {},
    sourceRefDataUrl = null,
    existingNeutralAnchorDataUrl = null,
    imageSize = '1K',
    settings,
  } = params

  const slots: StyleBenchmarkSlot[] =
    mode === 'full_4_panel'
      ? ['neutral_char', 'scene_tile', 'prop_item', 'ui_frame']
      : ['neutral_char', 'contrast_char']

  const resolveSlotMeta = (slot: StyleBenchmarkSlot) => ({
    slot,
    labelZh: DEFAULT_BENCHMARK_PROMPTS[slot].labelZh,
    prompt: customPrompts[slot]?.trim() || DEFAULT_BENCHMARK_PROMPTS[slot].prompt,
  })

  let totalCost = 0
  const results: { slot: StyleBenchmarkSlot; labelZh: string; prompt: string; imageDataUrl: string }[] = []

  // Wave 1: Mint neutral character anchor (or reuse existing neutral anchor when expanding to 4-panel slices)
  const neutralMeta = resolveSlotMeta('neutral_char')
  let neutralAnchorUrl = existingNeutralAnchorDataUrl || null
  if (!neutralAnchorUrl) {
    const neutralRes = await generateSingleBenchmarkImage({
      pack,
      slot: 'neutral_char',
      subjectPrompt: neutralMeta.prompt,
      imageSize,
      sourceRefDataUrl,
    })
    totalCost += neutralRes.costUsd
    neutralAnchorUrl = neutralRes.imageDataUrl
    results.push({ ...neutralMeta, imageDataUrl: neutralRes.imageDataUrl })
  }

  // Wave 2: Generate remaining benchmark slots via capped 3-way batch with 429/503 fail-fast preservation
  const wave2Slots = slots.filter((s) => s !== 'neutral_char')
  const batch = await runGeminiBatch(
    wave2Slots,
    async (slot) => {
      const meta = resolveSlotMeta(slot)
      const res = await generateSingleBenchmarkImage({
        pack,
        slot,
        subjectPrompt: meta.prompt,
        imageSize,
        styleAnchorDataUrl: neutralAnchorUrl,
      })
      return { ...meta, imageDataUrl: res.imageDataUrl, costUsd: res.costUsd }
    },
    { maxConcurrency: GEMINI_BATCH_MAX_CONCURRENCY }
  )

  for (const ok of batch.succeeded) {
    totalCost += ok.value.costUsd
    results.push({
      slot: ok.value.slot,
      labelZh: ok.value.labelZh,
      prompt: ok.value.prompt,
      imageDataUrl: ok.value.imageDataUrl,
    })
  }

  const failedSlots = batch.failed.map((f) => ({
    slot: f.item,
    labelZh: DEFAULT_BENCHMARK_PROMPTS[f.item].labelZh,
    message: f.message,
    isQuotaError: f.isQuotaError,
  }))
  const skippedSlots = batch.skipped.map((s) => s.item)

  if (results.length === 0 && failedSlots.length > 0) {
    throw new Error(failedSlots[0].message)
  }

  // Wave 3: Non-fatal Gemini 4 Vision style & anti-bleed audit (skip if aborted by quota)
  let audit: StyleBenchmarkQA | null = null
  const auditSamples = existingNeutralAnchorDataUrl
    ? [{ slot: 'neutral_char' as StyleBenchmarkSlot, labelZh: neutralMeta.labelZh, imageDataUrl: existingNeutralAnchorDataUrl }, ...results]
    : results
  if (!batch.abortedByQuota && auditSamples.length >= 2) {
    try {
      const auditRes = await auditStyleBenchmarks({
        pack,
        samples: auditSamples.map((r) => ({
          slot: r.slot,
          labelZh: r.labelZh,
          imageDataUrl: r.imageDataUrl,
        })),
        settings,
      })
      audit = auditRes.audit
      totalCost += auditRes.estimatedCostUsd
    } catch (err) {
      console.warn('[styleDirector] auditStyleBenchmarks skipped (non-fatal):', err)
    }
  }

  return {
    images: results,
    failedSlots,
    skippedSlots,
    abortedByQuota: batch.abortedByQuota,
    quotaWarning: batch.abortedByQuota ? batch.abortReason : undefined,
    audit,
    estimatedCostUsd: Number(totalCost.toFixed(4)),
  }
}
