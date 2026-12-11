/**
 * Shared pure prompt builders and art-direction text blocks.
 * Extracted to eliminate the circular dependency between `characterDirector.ts` and `styleDirector.ts`.
 */

import type {
  CharacterConfig,
  MasterEntryAuditIssue,
  StylePack,
} from '../../shared/types.js'

/**
 * Single Source of Truth for front-facing master character pipeline readiness rules.
 * Reused BOTH inside `generateMasterConcept` prompts (upfront prevention) AND inside
 * `auditMasterConceptEntry` VLM evaluation (downstream gate) so generation & QA never drift.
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

export type StyleAssetCategory = 'character' | 'scene_tile' | 'prop_item' | 'ui_frame'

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
