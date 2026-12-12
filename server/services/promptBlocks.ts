/**
 * Shared pure prompt builders and art-direction text blocks.
 * Extracted to eliminate the circular dependency between `characterDirector.ts` and `styleDirector.ts`.
 */

import {
  STYLE_CATEGORY_BY_ID,
  STYLE_DIMENSIONS,
} from '../../shared/styleTagPresets.js'
import type {
  CharacterConfig,
  MasterEntryAuditIssue,
  StyleAssetCategory,
  StyleDimensionId,
  StylePack,
  StyleTag,
  StyleTagStrength,
} from '../../shared/types.js'

export type { StyleAssetCategory }

/**
 * Single Source of Truth for front-facing master character pipeline readiness rules.
 * Reused BOTH inside `generateMaster` prompts (upfront prevention) AND inside
 * `auditMasterEntry` VLM evaluation (downstream gate) so generation & QA never drift.
 */
export interface MasterEntryRule {
  id: string
  category: MasterEntryAuditIssue['category']
  ruleEn: string
  whyEn: string
}

export const MASTER_ENTRY_RULES: readonly MasterEntryRule[] = [
  {
    id: 'straight_front_pose',
    category: 'pose_symmetry',
    ruleEn:
      'Character faces dead-straight 0-degree South with level shoulders and symmetrically planted forward feet (ZERO 3/4 torso twist).',
    whyEn:
      'An angled 3/4 South master collapses into SE/SW during 8-direction turnaround generation.',
  },
  {
    id: 'full_body_margins',
    category: 'framing',
    ruleEn:
      'Complete full body from head crown/hat tip to boots AND full weapon tips sit cleanly inside the 1:1 canvas with comfortable padding (~10–14% margin on all 4 edges, zero clipping).',
    whyEn:
      'Clipped feet, hats, or weapon tips break cross-direction height locking and 16:9 video framing.',
  },
  {
    id: 'clean_transparent_silhouette',
    category: 'transparency',
    ruleEn:
      'Crisp outer silhouette on 100% pure native transparent RGBA background with ZERO floor shadow, ZERO solid backdrop remnant, ZERO white fringe halo, and ZERO translucent mist/glow aura.',
    whyEn:
      'Baked drop shadows or foggy outer auras turn into dirty solid blocks during chroma/pixel post-processing and video extraction.',
  },
  {
    id: 'clear_limb_prop_separation',
    category: 'occlusion',
    ruleEn:
      'Arms stay slightly separated from the torso; held weapons/shields are clearly defined in their anatomical hand without merging into cloaks or cutting off behind clothing.',
    whyEn:
      'Tangled arms or obscured held items cause chirality flips and missing props in side/back views and walk cycles.',
  },
  {
    id: 'crisp_target_craft',
    category: 'art_quality',
    ruleEn:
      'Clean readable face/eyes, well-formed hands/anatomy, consistent shading craft matching the chosen style, and ZERO text labels, watermarks, or multiple characters.',
    whyEn:
      'Upstream anatomical errors or muddy faces get amplified across all 8 directions and 32–64 animation frames.',
  },
] as const

export function buildMasterEntryRulesPromptBlock(): string {
  return [
    'UPSTREAM PIPELINE READINESS RULES (SHARED WITH ENTRY AUDIT GATE):',
    ...MASTER_ENTRY_RULES.map((r) => `- ${r.ruleEn}`),
  ].join('\n')
}

export function buildMasterEntryAuditChecklist(): string {
  return MASTER_ENTRY_RULES.map((r) => `  - [${r.id}] ${r.ruleEn} (Why: ${r.whyEn})`).join('\n')
}

const STYLE_LABELS: Record<CharacterConfig['style'], string> = {
  snes_16bit: '16-bit SNES/Chrono Trigger crisp pixel art with vibrant shading and dark colored outlines',
  gba_modern: 'modern indie GBA-era pixel art (like Celeste / Eastward / Sea of Stars) with rich hue-shifted shading',
  hd_2d: 'Octopath Traveler HD-2D retro sprite pixel art with clear silhouette and detailed pixel texture',
  dark_fantasy: 'dark fantasy grim pixel art (like Blasphemous / Hyper Light Drifter) with moody contrast',
  cyberpunk_neon: 'cyberpunk sci-fi pixel art with sharp neon accent pixels and sleek silhouettes',
  chibi_cute: 'cute 2.5-head chibi JRPG pixel art (like Stardew Valley / MapleStory classic) with readable charm',
  gameboy_retro: 'authentic 8-bit/16-bit retro handheld pixel art with tight limited color palette and bold forms',
  anime_cel:
    'crisp 2D hand-drawn Japanese anime cel-shaded game character art (like Hades / Hollow Knight / Granblue Fantasy) with clean uniform dark ink outlines, vibrant 2-tone cel shading, expressive eyes, and unmistakable silhouette clarity',
  hand_painted:
    'rich stylized hand-painted 2D fantasy game character illustration (like Torchlight / Don\'t Starve / Vanillaware) with expressive painterly brushwork, volumetric soft shading, tactile armor/fabric textures, and clean crisp outer silhouette',
  chibi_vector:
    'polished 2.5-head cute chibi 2D vector game character art (modern mobile action RPG style) with smooth bold curved outlines, clean glossy highlights, vibrant cohesive colors, and charming readable silhouette',
  ink_wuxia:
    'elegant Chinese wuxia ink-wash and cel-shaded 2D game character art with fluid calligraphic brush linework, flowing silk robes, refined mineral pigment tones, and crisp readable outer contour',
}

const PERSPECTIVE_LABELS: Record<CharacterConfig['perspective'], string> = {
  topdown_34: 'top-down 3/4 RPG game camera angle (~35-degree downward tilt, classic action-RPG perspective)',
  isometric: 'true 2:1 isometric tactical RPG camera perspective (~30-degree dimetric view)',
  rpg_classic: 'classic JRPG top-down overworld sprite angle (slight overhead view, clear head and feet)',
}

export function getStylePromptText(style: CharacterConfig['style']): string {
  return STYLE_LABELS[style]
}

export function getPerspectivePromptText(perspective: CharacterConfig['perspective']): string {
  return PERSPECTIVE_LABELS[perspective]
}

const STRENGTH_RANK: Record<StyleTagStrength, number> = {
  dominant: 0,
  notable: 1,
  subtle: 2,
}

const DIMENSION_PROMPT_LABEL: Record<StyleDimensionId, string> = {
  medium: 'Rendering Medium & Craft',
  linework: 'Linework & Contours',
  lighting: 'Lighting & Shading',
  color: 'Color Discipline & Palette Behavior',
  proportion: 'Silhouette & Proportions',
  texture: 'Texture, Brushwork & Material Detail',
  world: 'Worldbuilding Motifs (Soft Flavor)',
  mood: 'Emotional Atmosphere & Mood',
  avoid: 'Rendering Craft Avoid List (Strictly Forbidden Techniques)',
}

function formatTagFragment(tag: StyleTag): string {
  const en = tag.promptEn.trim()
  if (tag.strength === 'dominant') return `[PRIMARY] ${en}`
  if (tag.strength === 'subtle') return `[subtle] ${en}`
  return en
}

/**
 * Filter a StylePack's tags to those active for `category`:
 * global tags (`!categories?.length`) + tags specifically scoped to `category`.
 */
export function selectStyleTagsForCategory(
  tags: readonly StyleTag[],
  category: StyleAssetCategory
): { globalTags: StyleTag[]; categoryTags: StyleTag[] } {
  const globalTags: StyleTag[] = []
  const categoryTags: StyleTag[] = []
  for (const tag of tags) {
    if (!tag.categories || tag.categories.length === 0) {
      globalTags.push(tag)
    } else if (tag.categories.includes(category)) {
      categoryTags.push(tag)
    }
  }
  const sortByStrength = (a: StyleTag, b: StyleTag) =>
    STRENGTH_RANK[a.strength] - STRENGTH_RANK[b.strength]
  globalTags.sort(sortByStrength)
  categoryTags.sort(sortByStrength)
  return { globalTags, categoryTags }
}

/**
 * Compile universal, category-aware style rules from a tag-based StylePack ($0 local deterministic compiler).
 * Enforces "lock HOW to draw, free WHAT is drawn" + separate rendering-avoid vs content-anti-copy firewall.
 * Automatically disables Pixel Fidelity Lock for `portrait` when `techSpecs.portraitRoute === 'hd_illustration'`.
 */
const PIXEL_CRAFT_TAG_RE =
  /\bpixel(?:ated|[- ]?art|[- ]?grid|[- ]?cluster|[- ]?sprite|[- ]?dither|[- ]?outline)?\b|\b1px\b|\bdither(?:ed|ing)?\b|\b8-?bit\b|\b16-?bit\b/i

function isGlobalPixelCraftTag(tag: StyleTag): boolean {
  if (tag.categories && tag.categories.includes('portrait')) return false
  return (
    tag.id.toLowerCase().includes('pixel') ||
    tag.label.includes('像素') ||
    tag.label.includes('点阵') ||
    PIXEL_CRAFT_TAG_RE.test(tag.promptEn)
  )
}

export interface StyleGrammarPromptOptions {
  /** Skip injecting `STYLE_CATEGORY_BY_ID[category].defaultRuleEn` (e.g. for 16:9 widescreen pitch sheets). */
  omitDefaultCategoryRule?: boolean
}

export function buildStyleGrammarPromptBlock(
  pack: Pick<StylePack, 'techSpecs' | 'tags' | 'excludedContentTags' | 'categoryRuleOverrides'>,
  category: StyleAssetCategory,
  options?: StyleGrammarPromptOptions
): string {
  const { techSpecs } = pack
  const isPixelGame = techSpecs.artRoute === 'pixel'
  const isHdPortraitOverride =
    category === 'portrait' && isPixelGame && techSpecs.portraitRoute === 'hd_illustration'
  const applyPixelLock = isPixelGame && !isHdPortraitOverride
  const perspText = getPerspectivePromptText(techSpecs.perspective)
  const selected = selectStyleTagsForCategory(pack.tags || [], category)
  // On pixel-game + HD-portrait dual route, exclude global pixel-craft tags (medium/line/texture pixel rules)
  // so they never contradict the High-Res Portrait Dual-Route Lock (`NOT pixelated`).
  const globalTags = isHdPortraitOverride
    ? selected.globalTags.filter((t) => !isGlobalPixelCraftTag(t))
    : selected.globalTags
  const categoryTags = selected.categoryTags

  const lines: string[] = [
    'LOCKED GAME-WIDE ART DIRECTION (TAG-BASED STYLE GRAMMAR — APPLY VISUAL CRAFT ONLY):',
  ]

  // Group active craft/world tags by fixed dimension order
  for (const dim of STYLE_DIMENSIONS) {
    if (dim.id === 'avoid') continue
    const dimGlobal = globalTags.filter((t) => t.dimension === dim.id)
    const dimCat = categoryTags.filter((t) => t.dimension === dim.id)
    if (dimGlobal.length === 0 && dimCat.length === 0) continue

    const parts: string[] = []
    if (dimGlobal.length > 0) {
      parts.push(dimGlobal.map(formatTagFragment).join('; '))
    }
    if (dimCat.length > 0) {
      parts.push(
        `Category-specific (${category}): ${dimCat.map(formatTagFragment).join('; ')}`
      )
    }
    lines.push(`- ${DIMENSION_PROMPT_LABEL[dim.id]}: ${parts.join(' | ')}`)
  }

  // Camera / presentation line per category
  if (category === 'ui') {
    lines.push('- Camera: Strict flat 2D orthographic UI view (zero 3D perspective tilt).')
  } else if (category === 'icon') {
    lines.push(
      '- Camera: Iconic front or 3/4 inventory display angle optimizing 32px–128px silhouette clarity.'
    )
  } else if (category === 'portrait') {
    lines.push(
      '- Camera: Expressive character illustration framing (bust-to-thigh or full-body dynamic pose, clear facial focus).'
    )
  } else {
    lines.push(`- Camera Perspective: ${perspText}`)
  }

  // Category supplementary rule (user override or default, skippable for composite pitch shots)
  const customRule = pack.categoryRuleOverrides?.[category]?.trim()
  const categoryRule = customRule || (options?.omitDefaultCategoryRule ? '' : STYLE_CATEGORY_BY_ID[category].defaultRuleEn)
  if (categoryRule) {
    lines.push(`- ${categoryRule}`)
  }

  // Fidelity lock (respects pixel-game + HD-portrait dual route!)
  if (applyPixelLock) {
    lines.push(
      `- Pixel Fidelity Lock: Authentic hard-edged pixel clusters targeting ${techSpecs.defaultSpriteSize}px character scale (${techSpecs.tileUnitPx}px tile grid), zero soft blur or mixed pixel sizes.`
    )
  } else if (isHdPortraitOverride) {
    lines.push(
      '- High-Res Portrait Dual-Route Lock: Render this character portrait as crisp smooth high-resolution 2D illustration (NOT pixelated), while preserving the exact color harmony, lighting mood, line aesthetic, and worldbuilding motifs of the pixel game.'
    )
  } else {
    lines.push(
      `- High-Res 2D Fidelity Lock: Crisp smooth non-pixel 2D game art targeting ${techSpecs.defaultSpriteSize}px scale (${techSpecs.tileUnitPx}px tile grid), zero pixelation or photographic blur.`
    )
  }

  // Rendering technique bans (`avoid` dimension)
  const avoidTags = [...globalTags, ...categoryTags].filter((t) => t.dimension === 'avoid')
  if (avoidTags.length > 0) {
    lines.push(
      `- ${DIMENSION_PROMPT_LABEL.avoid}: ${avoidTags.map((t) => t.promptEn.trim()).join('; ')}.`
    )
  }

  // Source-content anti-copy firewall (`excludedContentTags` — strictly separated from `avoid`)
  const excluded = (pack.excludedContentTags || []).map((t) => t.trim()).filter(Boolean)
  if (excluded.length > 0) {
    lines.push(
      `- ANTI-COPY CONTENT FIREWALL (STRICTLY FORBIDDEN FROM SOURCE REFERENCE): NEVER copy, inherit, or bleed ANY of these unrelated source-subject elements into the new artwork: ${excluded.join(', ')}. Transfer ONLY drawing craft, line weight, brushwork/pixel clusters, lighting angle, and shading grammar.`
    )
  }

  lines.push(
    '- ORIGINALITY FIREWALL: Design strictly original game art with zero recognizable copyrighted commercial game, anime, or movie IP characters, logos, or trademarked emblems.'
  )

  return lines.join('\n')
}

/**
 * Compact 1-line summary of core visual craft tags (medium + linework + lighting) for prompts
 * that already reference a master/anchor image (e.g., turnaround angles, walk frames, video).
 */
export function summarizeStylePackCraftEn(
  pack: Pick<StylePack, 'tags'>,
  category: StyleAssetCategory = 'character'
): string {
  const { globalTags, categoryTags } = selectStyleTagsForCategory(pack.tags || [], category)
  const combined = [...globalTags, ...categoryTags]
  const pick = (dim: StyleDimensionId) =>
    combined
      .filter((t) => t.dimension === dim)
      .map((t) => t.promptEn.trim())
      .filter(Boolean)
      .join(', ')
  const parts: string[] = []
  const medium = pick('medium')
  const linework = pick('linework')
  const lighting = pick('lighting')
  if (medium) parts.push(medium)
  if (linework) parts.push(`Linework: ${linework}`)
  if (lighting) parts.push(`Lighting: ${lighting}`)
  return parts.join(' | ')
}

/** Compact 1-line summary of rendering craft avoid tags (`avoid` dimension) for a category. */
export function summarizeStylePackAvoidEn(
  pack: Pick<StylePack, 'tags'>,
  category: StyleAssetCategory = 'character'
): string {
  const { globalTags, categoryTags } = selectStyleTagsForCategory(pack.tags || [], category)
  return [...globalTags, ...categoryTags]
    .filter((t) => t.dimension === 'avoid')
    .map((t) => t.promptEn.trim())
    .filter(Boolean)
    .join(', ')
}

/**
 * Natural-language role binding for Nano Banana 3 multi-image generation so a Style Anchor
 * or category reference locks visual craft without contaminating the new asset's subject,
 * silhouette, or local colors.
 */
export function buildStyleOnlyReferenceInstruction(
  imageIndex: number,
  pack: Pick<StylePack, 'name' | 'excludedContentTags'>,
  category: StyleAssetCategory
): string {
  const excluded = (pack.excludedContentTags || []).map((t) => t.trim()).filter(Boolean)
  const antiCopy =
    excluded.length > 0
      ? ` NEVER copy the reference image's outfit, hairstyle, colors, or banned content elements (${excluded.join(', ')}).`
      : ` NEVER copy the reference image's specific outfit, face, hair, or local color palette.`
  const scopeNote =
    category === 'character' || category === 'portrait'
      ? 'Match ONLY its exact rendering medium, line thickness, shading transitions, lighting direction, and brushwork/pixel craft while drawing a 100% NEW character design.'
      : `Match ONLY its exact rendering medium, brushwork/pixel density, lighting direction, and material finish while following the ${category} category rules.`
  return `Image ${imageIndex} is a STYLE-ONLY REFERENCE for game style pack "${pack.name}". ${scopeNote}${antiCopy}`
}
