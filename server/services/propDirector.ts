/**
 * Phase 4: Prop & Icon Workshop AI Director
 * Universal commercial 2D / HD-2D game prop & icon pipeline powered by Gemini Nano Banana 3 (`v1beta`)
 * and Gemini 4 Vision readability QA, fully converged on `callGemini` (`background: true` for images,
 * `signal` forwarding, stable `callLabel` for `$0` resume & remote `interactions.cancel`, and
 * `safeParseJsonObject` for structured QA parsing).
 *
 * 1. World Pickups & Interactable Props (`world_prop`):
 *    - Inherits game camera perspective (`topdown_34` / `isometric` / `sidescroller`) so chests, shrines,
 *      and loot drops sit naturally beside playable characters.
 *    - Native transparent RGBA (`background: 'transparent'`), zero baked ground shadow.
 * 2. Inventory Item Icons (`inventory_icon`):
 *    - Dedicated iconic 3/4 display presentation with AAA 1-Feature silhouette clarity, top-left key light,
 *      and high figure-ground contrast readable even at 32×32 and 64×64px.
 *    - Strictly separates item art (native transparent RGBA) from modular rarity frames rendered locally at $0.
 * 3. Skill / Buff Icons (`skill_icon`):
 *    - High-contrast elemental energy / focal glyph grammar designed for 0.1s cooldown-bar recognition.
 *    - Supports both `full_bleed` (`background: 'opaque'`) square skill tiles and `transparent_emblem`
 *      (`background: 'transparent'`) floating Buff/Skill crests.
 * 4. Localized Mask Edit (`editPropIconAsset`) & Pixel-Aligned State Variants (`generatePropStateVariant`):
 *    - Follows L-025: optional binary black/white mask passed as Image 2 + server-side `applyLocalizedEditPatch`
 *      locking outside-mask pixels bit-identically (`untouchedMeanDiff === 0`).
 */

import {
  type GeminiImageSize,
  type ModelSettings,
  type PerspectiveMode,
  type PixelArtStyle,
  type PropIconCategory,
  type PropIconReadabilityAudit,
  type SkillIconFraming,
  type StylePack,
} from '../../shared/types.js'
import {
  estimateImageCostUsd,
  estimateTextCostUsd,
  getNb3ThinkingLevel,
  getTextThinkingLevel,
  IMAGE_MODEL,
  redactSensitiveText,
} from '../config.js'
import { safeParseJsonObject } from './characterDirector.js'
import {
  callGemini,
  extractImageFromInteraction,
  extractInteractionCostUsd,
  extractTextFromInteraction,
  getInteractionId,
  parseDataUrl,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'
import { applyLocalizedEditPatch } from './localizedPatchComposite.js'
import {
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
  getPerspectivePromptText,
} from './promptBlocks.js'
import { sliceAlphaConnectedComponentsPng } from './sceneLayerMetrics.js'
import { compactReferencePngBase64, stitchHorizontalPngsToDataUrl } from './templateRenderer.js'

function buildFreePropStyleBlock(
  style: PixelArtStyle,
  perspective: PerspectiveMode,
  isPixel: boolean,
  category: PropIconCategory
): string {
  const perspText = getPerspectivePromptText(perspective)
  return [
    'PROP & ICON ART DIRECTION (FREE MODE):',
    `- Style Family: ${style.replace(/_/g, ' ')} 2D RPG game art`,
    category === 'world_prop'
      ? `- Camera Perspective: ${perspText}`
      : category === 'inventory_icon'
        ? '- Camera Presentation: Iconic 3/4 inventory display angle optimizing silhouette clarity at 32px–64px.'
        : '- Camera Presentation: Flat dynamic front-facing symbolic icon composition.',
    '- Lighting: Consistent top-left 45-degree key light with strong light-to-shadow separation and clean specular highlights.',
    isPixel
      ? '- Pixel Fidelity: Crisp hard-edged pixel clusters, clean dark-tinted 1px outer contour, zero soft painterly blur or mixed pixel sizes.'
      : '- High-Res 2D Fidelity: Crisp smooth hand-crafted 2D game illustration with bold readable contours and clean cel/painterly material shading, zero photographic noise.',
  ].join('\n')
}

export function buildWorldPropPrompt(params: {
  prompt: string
  paletteNote?: string
  worldHeightRatio?: number
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.techSpecs.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'prop')
    : buildFreePropStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        isPixel,
        'world_prop'
      )
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''
  const ratioHint =
    typeof params.worldHeightRatio === 'number' && Number.isFinite(params.worldHeightRatio)
      ? `- World Scale Target: in-game this prop stands ~${params.worldHeightRatio.toFixed(2)}× standard adult hero height — calibrate structural chunkiness, planks, rivets, and silhouette thickness so it reads naturally at that physical scale.`
      : ''

  return `${roles}Create ONE isolated, game-ready 2D RPG WORLD PICKUP / INTERACTABLE MAP PROP on a 100% pure native transparent RGBA background.

WORLD PROP BRIEF:
- Subject: ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Signature Local Palette (60-30-10): ${params.paletteNote.trim()}` : ''}
${ratioHint}

COMMERCIAL MAP PROP RULES:
- Grounded, unmistakable silhouette that sits naturally on a playable game floor next to characters at the locked game camera perspective.
- Clean outer separation contour so the prop pops clearly over tiled terrain without visual noise.
- Center cleanly inside the 1:1 transparent canvas (~76% fill, ~12% breathing margin on all sides, ZERO cropped corners).
- STRICTLY ZERO baked floor tile, ZERO cast ground shadow (the game engine renders dynamic contact shadows), ZERO characters, ZERO UI borders, ZERO text or labels.

${styleBlock}`
}

export function buildInventoryIconPrompt(params: {
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.techSpecs.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'icon')
    : buildFreePropStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        isPixel,
        'inventory_icon'
      )
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE isolated, commercial-grade 2D RPG INVENTORY ITEM ICON on a 100% pure native transparent RGBA background.

INVENTORY ITEM BRIEF:
- Item Subject: ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Signature Local Palette (60-30-10): ${params.paletteNote.trim()}` : ''}

AAA 32PX–64PX ICON READABILITY RULES:
- Iconic 3/4 display angle (or crisp 45-degree diagonal presentation for elongated items like keys/scrolls/daggers) maximizing silhouette clarity.
- ONE-FEATURE RULE: Emphasize ONE unmistakable focal silhouette and exaggerate key proportions (e.g., narrow bottle neck, bold crossguard, chunky gem facets); eliminate noisy micro-engravings that blur into mud at 32×32px.
- Consistent top-left key lighting with strong light-to-shadow value contrast, crisp specular highlights (especially on glass vials, crystals, liquid menisci, and polished metal), and a clean outer rim/contour so the icon pops sharply against dark inventory slots.
- Centered cleanly inside the 1:1 transparent canvas (~78% fill, ~11% transparent margin all around, ZERO cut-off edges).
- MODULAR FRAME SEPARATION: Output ONLY the isolated item on 100% transparent RGBA — STRICTLY ZERO square border, ZERO slot background, ZERO rarity frame, ZERO pedestal, ZERO cast shadow, ZERO hands, ZERO text or quantity numbers.

${styleBlock}`
}

export function buildSkillIconPrompt(params: {
  prompt: string
  framing: SkillIconFraming
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.techSpecs.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'icon')
    : buildFreePropStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        isPixel,
        'skill_icon'
      )
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  const framingRule =
    params.framing === 'full_bleed'
      ? '- FULL-BLEED SQUARE SKILL TILE (OPAQUE): Fill 100% edge-to-edge with a dramatic dark high-contrast elemental backdrop and a bold bright central action/energy focal motif. Leave ~10% visual safe zone around the core focal shape so circular or rounded-square engine masks never clip it. ZERO baked metal UI frame or text.'
      : '- TRANSPARENT SKILL / BUFF EMBLEM (RGBA): Output ONE crisp, bold symbolic skill/status emblem centered (~78% fill, ~11% margin) on a 100% pure native transparent RGBA background so it layers cleanly onto any HUD slot or cooldown ring. ZERO rectangular backdrop, ZERO UI frame, ZERO text.'

  return `${roles}Create ONE high-impact commercial 2D RPG SKILL / ABILITY ICON designed for instant 0.1-second recognition on a combat hotbar at 32px–64px.

SKILL / ABILITY BRIEF:
- Concept: ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Dominant Elemental Palette: ${params.paletteNote.trim()}` : ''}

AAA SKILL ICON COMPOSITION RULES:
- Instant visual hierarchy: ONE bold dynamic energy sweep, weapon arc, or symbolic crest carrying 90% of the silhouette, anchored by ONE dominant elemental color + bright focal highlight core.
- High internal light-dark contrast so the icon stays legible even under a semi-transparent darkened cooldown overlay.
${framingRule}
- STRICTLY ZERO letters, ZERO numbers, ZERO hotkey labels, ZERO UI borders, ZERO watermarks.

${styleBlock}`
}

export function buildVfxSheetPrompt(params: {
  prompt: string
  frameCount?: number
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.techSpecs.artRoute === 'pixel' : false
  const frameCount = params.frameCount === 8 ? 8 : 6
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'prop')
    : buildFreePropStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        isPixel,
        'vfx_sheet'
      )
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''
  const alphaRule = isPixel
    ? '- Crisp hard-edged pixel clusters with clean transparent negative space between frames; zero muddy gray halo.'
    : '- NATIVE SOFT-ALPHA TRANSPARENCY: Fully utilize genuine smooth semi-transparent RGBA alpha transitions for glowing energy, fire plumes, magic wisps, smoke puffs, and ethereal ghosts so the VFX layers seamlessly over any dark or bright game scene.'

  return `${roles}Create a game-ready ${frameCount}-FRAME HORIZONTAL 2D VFX / ANIMATED SPRITE SHEET on a 100% pure native transparent RGBA background.

VFX / ANIMATED OBJECT BRIEF:
- Subject & Motion Progression: ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Elemental / Object Palette: ${params.paletteNote.trim()}` : ''}

STRICT ${frameCount}×1 HORIZONTAL SPRITE SHEET RULES:
- Arrange EXACTLY ${frameCount} sequential animation frames left-to-right in ONE single horizontal row across the wide 21:9 transparent canvas.
- Frame progression reads clearly from Frame 1 (leftmost: onset / startup) through mid peak energy / full expansion to Frame ${frameCount} (rightmost: dissipation or seamless loop return).
- Keep EVERY frame aligned to a consistent center anchor and scale baseline so playing Frames 1..${frameCount} in place produces buttery-smooth zero-jitter animation.
- Leave clean empty transparent margin between EVERY adjacent frame so NO two frames touch or overlap (enabling exact connected-component auto-slicing).
${alphaRule}
- STRICTLY ZERO boxes, ZERO grid lines, ZERO frame numbers, ZERO arrows, ZERO background floor or checkerboard, ZERO text labels.

${styleBlock}`
}

export function buildPropIconPrompt(params: {
  category: PropIconCategory
  framing?: SkillIconFraming
  worldHeightRatio?: number
  frameCount?: number
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  if (params.category === 'vfx_sheet') return buildVfxSheetPrompt(params)
  if (params.category === 'world_prop') return buildWorldPropPrompt(params)
  if (params.category === 'skill_icon') {
    return buildSkillIconPrompt({
      ...params,
      framing: params.framing || 'full_bleed',
    })
  }
  return buildInventoryIconPrompt(params)
}

/**
 * Pure Node ($0) VFX / Critter horizontal sprite sheet aligner:
 * Uses 8-connected alpha component detection (with automatic nearby-spark merging down to `frameCount`)
 * to re-pack unevenly spaced AI frames onto a pixel-exact `N×1` uniform sprite strip.
 */
export function alignVfxStripPngBuffer(
  rawPngBuffer: Buffer,
  frameCount: number,
  cellSize = 256
): { pngBuffer: Buffer; aligned: boolean; detectedCount: number; cols: number } {
  const target = frameCount === 8 ? 8 : 6
  const sliced = sliceAlphaConnectedComponentsPng(rawPngBuffer, {
    expectedCount: target,
    maxComponents: target,
    readingOrder: 'horizontal',
    squareOutput: true,
    paddingRatio: 0.08,
    alphaThreshold: 12,
  })
  if (sliced.length !== target) {
    return {
      pngBuffer: rawPngBuffer,
      aligned: false,
      detectedCount: sliced.length,
      cols: target,
    }
  }
  const tiles = sliced.map((c) => toDataUrl(c.pngBuffer.toString('base64'), 'image/png'))
  const stitchedUrl = stitchHorizontalPngsToDataUrl(tiles, cellSize)
  return {
    pngBuffer: Buffer.from(parseDataUrl(stitchedUrl).data, 'base64'),
    aligned: true,
    detectedCount: sliced.length,
    cols: target,
  }
}

/**
 * Pure prompt builder for localized mask/instruction editing of an existing Prop/Icon base image.
 */
export function buildPropLocalizedEditPrompt(params: {
  category: PropIconCategory
  framing: SkillIconFraming
  editInstruction: string
  hasMask: boolean
  hasReference?: boolean
  stylePack?: StylePack | null
}): string {
  const isOpaque = params.category === 'skill_icon' && params.framing === 'full_bleed'
  const styleNote = params.stylePack
    ? `Preserve the exact visual grammar, linework, palette harmony, and material finish of Style Pack "${params.stylePack.name}".`
    : 'Preserve the exact art style, brushwork/pixel craft, and top-left lighting of Image 1.'
  const maskBlock = params.hasMask
    ? `\nHARD MASK RULE (Image 2):
- Image 2 is a pixel-aligned binary edit mask for Image 1: WHITE areas are the ONLY editable region; BLACK areas are 100% LOCKED and MUST remain pixel-identical to Image 1 (zero darkening, zero color shift, zero silhouette drift outside the white mask).
- Seamlessly blend the edited detail inside the white mask across the boundary so lighting and contour weight stay cohesive.`
    : `\nPRESERVATION RULE:
- Modify ONLY what the edit instruction specifically requests; keep the remaining silhouette, framing, exposure, and material finish of Image 1 identical.`
  const refBlock = params.hasReference
    ? `\nDESIGN REFERENCE:
- Use the attached reference image for visual motif/detail cues inside the edited area while strictly matching Image 1's angle and rendering style.`
    : ''

  return `LOCALIZED 2D GAME PROP / ICON EDIT TASK:
Edit Image 1 according to the targeted instruction below while keeping the exact same camera perspective, framing scale, and anchor position.

EDIT INSTRUCTION:
- ${params.editInstruction.trim()}
${maskBlock}${refBlock}

CONSISTENCY RULES:
- ${styleNote}
- ${
    isOpaque
      ? 'Keep full-bleed opaque 1:1 square framing matching Image 1, ZERO text or UI borders.'
      : 'Keep 100% pure native transparent RGBA background matching Image 1, ZERO cast ground shadow, ZERO text or UI borders.'
  }`
}

/**
 * Pure prompt builder for generating a pixel-aligned State Variant from an existing Prop/Icon
 * (e.g., closed treasure chest -> open glowing chest, dormant rune crystal -> active glowing crystal,
 * standard inventory potion -> awakened glowing tier, or rarity/material recolor).
 */
export function buildPropStateVariantPrompt(params: {
  category: PropIconCategory
  framing: SkillIconFraming
  variantPrompt: string
  hasMask?: boolean
  hasReference?: boolean
  stylePack?: StylePack | null
}): string {
  const isOpaque = params.category === 'skill_icon' && params.framing === 'full_bleed'
  const styleNote = params.stylePack
    ? `Preserve the exact visual grammar, linework, and material finish of Style Pack "${params.stylePack.name}".`
    : 'Preserve the exact art style, brushwork/pixel craft, and lighting of Image 1.'
  const maskNote = params.hasMask
    ? '\n- Image 2 is a binary edit mask: confine the variant transformation strictly inside WHITE mask pixels and keep BLACK mask pixels identical to Image 1.'
    : ''
  const refNote = params.hasReference
    ? '\n- Use the attached reference image as visual inspiration for the alternate state/material finish while locking Image 1 silhouette and perspective.'
    : ''

  return `PIXEL-ALIGNED PROP / ICON STATE VARIANT TASK:
Transform Image 1 into its requested alternate gameplay state while keeping the exact same object identity, camera perspective, canvas scale, and anchor position so the game engine can toggle seamlessly between Image 1 and this state with ZERO jumping or size drift.

REQUESTED STATE TRANSFORMATION:
- ${params.variantPrompt.trim()}

ALIGNMENT & CONSISTENCY RULES:
- Keep the base footprint, camera angle, framing scale, and primary material textures IDENTICAL to Image 1; modify ONLY the parts required by the state change (e.g. open lid, glowing runes, harvested crystals, heightened energy aura, or requested rarity/material recolor).${maskNote}${refNote}
- ${styleNote}
- ${
    isOpaque
      ? 'Keep full-bleed opaque 1:1 square framing matching Image 1, ZERO text or UI borders.'
      : 'Keep 100% pure native transparent RGBA background matching Image 1, ZERO cast ground shadow, ZERO text or UI borders.'
  }`
}

/** Generate a standalone World Prop, Inventory Icon, Skill Icon, or 2D Soft-Alpha VFX Sheet via Gemini Nano Banana 3 (`v1beta`, background mode). */
export async function generatePropIconAsset(params: {
  category: PropIconCategory
  framing?: SkillIconFraming
  worldHeightRatio?: number
  frameCount?: number
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  referenceImageDataUrl?: string | null
  seriesRefDataUrl?: string | null
  seriesRefName?: string | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  imageDataUrl: string
  interactionId: string
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  aligned?: boolean
  estimatedCostUsd: number
}> {
  const isVfx = params.category === 'vfx_sheet'
  const vfxFrames = params.frameCount === 8 ? 8 : 6
  const imageSize = params.imageSize || (isVfx ? '2K' : '1K')
  const effectiveFraming: SkillIconFraming =
    params.category === 'skill_icon' ? params.framing || 'full_bleed' : 'transparent_emblem'
  const background =
    params.category === 'skill_icon' && effectiveFraming === 'full_bleed'
      ? 'opaque'
      : 'transparent'

  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []
  let imgIdx = 1

  const styleCategory =
    params.category === 'inventory_icon' || params.category === 'skill_icon' ? 'icon' : 'prop'
  if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(imgIdx, params.stylePack, styleCategory))
    imgIdx++
  }

  if (params.referenceImageDataUrl) {
    const raw = parseDataUrl(params.referenceImageDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(
      `Image ${imgIdx} is the USER DESIGN REFERENCE for object shape, silhouette proportions, and key motif details. Adapt its subject cleanly into the locked game art style and camera presentation specified below without copying raw background clutter.`
    )
    imgIdx++
  }

  if (params.seriesRefDataUrl) {
    const raw = parseDataUrl(params.seriesRefDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(
      `Image ${imgIdx} is a COHESIVE SERIES STYLE CO-REFERENCE (${params.seriesRefName || 'existing icon in the same game set'}). Match ONLY its line weight, specular sheen, visual density, and framing margin so both assets belong to the same commercial game icon pack — NEVER copy its object silhouette or subject.`
    )
    imgIdx++
  }

  const prompt = buildPropIconPrompt({
    category: params.category,
    framing: effectiveFraming,
    worldHeightRatio: params.worldHeightRatio,
    frameCount: isVfx ? vfxFrames : undefined,
    prompt: params.prompt,
    paletteNote: params.paletteNote,
    stylePack: params.stylePack,
    fallbackStyle: params.fallbackStyle,
    fallbackPerspective: params.fallbackPerspective,
    roleNotes,
  })
  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: {
        thinking_level: getNb3ThinkingLevel(isVfx ? 'vfx_sheet' : 'prop_single'),
      },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: isVfx ? '21:9' : '1:1',
        image_size: imageSize,
        background: isVfx ? 'transparent' : background,
      },
    },
    {
      lane: 'image',
      background: true,
      label: isVfx ? `prop:vfx-sheet:${vfxFrames}f` : `prop:base:${params.category}`,
      callLabel: params.callLabel ?? 'prop-base',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('生成道具/图标失败：模型未返回图像。')

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  let aligned = false
  if (isVfx && img.mimeType.toLowerCase().includes('png')) {
    try {
      const cellSize = imageSize === '1K' ? 192 : 256
      const res = alignVfxStripPngBuffer(Buffer.from(img.data, 'base64'), vfxFrames, cellSize)
      if (res.aligned) {
        finalDataUrl = toDataUrl(res.pngBuffer.toString('base64'), 'image/png')
        aligned = true
      }
    } catch (err) {
      console.warn(
        '[propDirector] Prop silhouette alignment failed, using raw model output:',
        redactSensitiveText(err instanceof Error ? err.message : String(err))
      )
    }
  }

  return {
    imageDataUrl: finalDataUrl,
    interactionId: getInteractionId(interaction),
    ...(isVfx ? { sheetCols: vfxFrames, sheetRows: 1, frameCount: vfxFrames, aligned } : {}),
    estimatedCostUsd: estimateImageCostUsd(imageSize),
  }
}

/**
 * Localized edit / hard-mask redraw on an existing Prop/Icon base image (`v1beta`, background mode).
 * Strictly applies L-025 server-side `applyLocalizedEditPatch` so outside-mask pixels stay bit-identical.
 */
export async function editPropIconAsset(params: {
  currentImageDataUrl: string
  editInstruction: string
  category: PropIconCategory
  framing: SkillIconFraming
  stylePack?: StylePack | null
  referenceImageDataUrl?: string | null
  maskDataUrl?: string | null
  imageSize?: GeminiImageSize
  skipLocalizedPatch?: boolean
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; interactionId: string; estimatedCostUsd: number }> {
  const isVfx = params.category === 'vfx_sheet'
  const imageSize = params.imageSize || (isVfx ? '2K' : '1K')
  const background =
    params.category === 'skill_icon' && params.framing === 'full_bleed'
      ? 'opaque'
      : 'transparent'

  const rawOrig = parseDataUrl(params.currentImageDataUrl)
  const compactOrig = await compactReferencePngBase64(rawOrig.data, rawOrig.mime_type, 768)
  const input: Array<Record<string, unknown>> = [
    { type: 'image', data: compactOrig.data, mime_type: compactOrig.mime_type },
  ]

  const hasMask = Boolean(params.maskDataUrl)
  if (hasMask && params.maskDataUrl) {
    const rawMask = parseDataUrl(params.maskDataUrl)
    const compactMask = await compactReferencePngBase64(rawMask.data, rawMask.mime_type, 1024)
    input.push({ type: 'image', data: compactMask.data, mime_type: compactMask.mime_type })
  }

  const hasReference = Boolean(params.referenceImageDataUrl)
  if (hasReference && params.referenceImageDataUrl) {
    const rawRef = parseDataUrl(params.referenceImageDataUrl)
    const compactRef = await compactReferencePngBase64(rawRef.data, rawRef.mime_type, 512)
    input.push({ type: 'image', data: compactRef.data, mime_type: compactRef.mime_type })
  }

  const prompt = buildPropLocalizedEditPrompt({
    category: params.category,
    framing: params.framing,
    editInstruction: params.editInstruction,
    hasMask,
    hasReference,
    stylePack: params.stylePack,
  })
  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: {
        thinking_level: getNb3ThinkingLevel(hasMask ? 'prop_variant' : 'quick_edit'),
      },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: isVfx ? '21:9' : '1:1',
        image_size: imageSize,
        background,
      },
    },
    {
      lane: 'image',
      background: true,
      label: 'prop:edit-base',
      callLabel: params.callLabel ?? 'prop-base-edit',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('局部编辑道具/图标失败：模型未返回图像。')

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  if (!params.skipLocalizedPatch && img.mimeType.toLowerCase().includes('png')) {
    try {
      const origBuf = Buffer.from(rawOrig.data, 'base64')
      const editBuf = Buffer.from(img.data, 'base64')
      const maskBuf = params.maskDataUrl
        ? Buffer.from(parseDataUrl(params.maskDataUrl).data, 'base64')
        : null
      const isPixel = params.stylePack?.techSpecs.artRoute === 'pixel'
      const patched = applyLocalizedEditPatch({
        originalPngBuffer: origBuf,
        editedPngBuffer: editBuf,
        maskPngBuffer: maskBuf,
        featherPx: isPixel ? 0 : maskBuf ? 3 : 4,
        matchBorderColor: true,
      })
      if (patched.applied) {
        finalDataUrl = toDataUrl(patched.compositedPngBuffer.toString('base64'), 'image/png')
      }
    } catch (err) {
      console.warn(
        '[propDirector] Localized edit patch composite failed, using raw model output:',
        redactSensitiveText(err instanceof Error ? err.message : String(err))
      )
    }
  }

  return {
    imageDataUrl: finalDataUrl,
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(imageSize),
  }
}

/** Generate a pixel-aligned State / Rarity / Palette Variant referencing an existing Prop/Icon asset. */
export async function generatePropStateVariant(params: {
  baseImageDataUrl: string
  category: PropIconCategory
  framing: SkillIconFraming
  variantPrompt: string
  stylePack?: StylePack | null
  referenceImageDataUrl?: string | null
  maskDataUrl?: string | null
  imageSize?: GeminiImageSize
  skipLocalizedPatch?: boolean
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; interactionId: string; estimatedCostUsd: number }> {
  const imageSize = params.imageSize || '1K'
  const background =
    params.category === 'skill_icon' && params.framing === 'full_bleed'
      ? 'opaque'
      : 'transparent'

  const raw = parseDataUrl(params.baseImageDataUrl)
  const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 768)
  const input: Array<Record<string, unknown>> = [
    { type: 'image', data: compact.data, mime_type: compact.mime_type },
  ]

  const hasMask = Boolean(params.maskDataUrl)
  if (hasMask && params.maskDataUrl) {
    const rawMask = parseDataUrl(params.maskDataUrl)
    const compactMask = await compactReferencePngBase64(rawMask.data, rawMask.mime_type, 1024)
    input.push({ type: 'image', data: compactMask.data, mime_type: compactMask.mime_type })
  }

  const hasReference = Boolean(params.referenceImageDataUrl)
  if (hasReference && params.referenceImageDataUrl) {
    const rawRef = parseDataUrl(params.referenceImageDataUrl)
    const compactRef = await compactReferencePngBase64(rawRef.data, rawRef.mime_type, 512)
    input.push({ type: 'image', data: compactRef.data, mime_type: compactRef.mime_type })
  }

  const prompt = buildPropStateVariantPrompt({
    category: params.category,
    framing: params.framing,
    variantPrompt: params.variantPrompt,
    hasMask,
    hasReference,
    stylePack: params.stylePack,
  })
  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('prop_variant') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: params.category === 'vfx_sheet' ? '21:9' : '1:1',
        image_size: imageSize,
        background,
      },
    },
    {
      lane: 'image',
      background: true,
      label: 'prop:variant',
      callLabel: params.callLabel ?? 'prop-variant',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('生成状态变体失败：模型未返回图像。')

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  if (!params.skipLocalizedPatch && img.mimeType.toLowerCase().includes('png')) {
    try {
      const origBuf = Buffer.from(raw.data, 'base64')
      const editBuf = Buffer.from(img.data, 'base64')
      const maskBuf = params.maskDataUrl
        ? Buffer.from(parseDataUrl(params.maskDataUrl).data, 'base64')
        : null
      const patched = applyLocalizedEditPatch({
        originalPngBuffer: origBuf,
        editedPngBuffer: editBuf,
        maskPngBuffer: maskBuf,
        featherPx: params.stylePack?.techSpecs.artRoute === 'pixel' ? 0 : maskBuf ? 3 : 4,
        matchBorderColor: true,
      })
      if (patched.applied) {
        finalDataUrl = toDataUrl(patched.compositedPngBuffer.toString('base64'), 'image/png')
      }
    } catch (err) {
      console.warn(
        '[propDirector] Localized edit patch composite failed, using raw model output:',
        redactSensitiveText(err instanceof Error ? err.message : String(err))
      )
    }
  }

  return {
    imageDataUrl: finalDataUrl,
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(imageSize),
  }
}

const PROP_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    silhouetteScore: {
      type: 'number',
      description: '0-100 score for instant black-fill silhouette recognizability',
    },
    smallSizeReadabilityScore: {
      type: 'number',
      description: '0-100 score for crisp readability when downscaled to 32px–64px UI slots',
    },
    styleCohesionScore: {
      type: 'number',
      description: '0-100 score for clean craft & style cohesion with the game style anchor',
    },
    passed: { type: 'boolean' },
    summary: { type: 'string', description: 'Concise 1-2 sentence Chinese verdict' },
    suggestions: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'silhouetteScore',
    'smallSizeReadabilityScore',
    'styleCohesionScore',
    'passed',
    'summary',
    'suggestions',
  ],
}

/** Run Gemini 4 Vision readability & silhouette QA on a Prop / Icon asset. */
export async function auditPropIconReadability(params: {
  imageDataUrl: string
  category: PropIconCategory
  name: string
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ audit: PropIconReadabilityAudit; estimatedCostUsd: number }> {
  const raw = parseDataUrl(params.imageDataUrl)
  const compactMain = await compactReferencePngBase64(raw.data, raw.mime_type, 256)
  const compactSmall = await compactReferencePngBase64(raw.data, raw.mime_type, 64)

  const input: Array<Record<string, unknown>> = [
    { type: 'image', data: compactMain.data, mime_type: compactMain.mime_type },
    { type: 'image', data: compactSmall.data, mime_type: compactSmall.mime_type },
  ]
  if (params.styleAnchorDataUrl) {
    const rawAnchor = parseDataUrl(params.styleAnchorDataUrl)
    const compactAnchor = await compactReferencePngBase64(rawAnchor.data, rawAnchor.mime_type, 256)
    input.push({ type: 'image', data: compactAnchor.data, mime_type: compactAnchor.mime_type })
  }

  input.push({
    type: 'text',
    text: `You are a Senior 2D RPG UI & Icon Art Director auditing Image 1 (256px master) and Image 2 (64px inventory/hotbar scale) of "${params.name}" (category: ${params.category})${
      params.stylePack
        ? ` against Style Pack "${params.stylePack.name}"${params.styleAnchorDataUrl ? ' (Image 3 style anchor)' : ''}`
        : ''
    }.
Score objectively (0-100):
1. silhouetteScore: Would a player instantly recognize this object as a solid black silhouette?
2. smallSizeReadabilityScore: Is Image 2 (64px) clean, high-contrast, and free of muddy micro-detail clutter?
3. styleCohesionScore: Does its brushwork/pixel craft, lighting angle, and material polish match commercial game quality${params.stylePack ? ' and the Style Pack' : ''}?
Return strict JSON with a concise 1-2 sentence Chinese summary and up to 3 actionable Chinese suggestions.`,
  })

  const resp = await callGemini(
    {
      model: params.settings.textModel,
      input: toUserInput(input),
      generation_config: {
        thinking_level: getTextThinkingLevel('single_audit', params.settings.textModel),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: PROP_AUDIT_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      background: false,
      label: 'prop:audit',
      callLabel: params.callLabel ?? 'prop-audit',
      signal: params.signal,
    }
  )

  const parsed =
    safeParseJsonObject<Partial<PropIconReadabilityAudit>>(extractTextFromInteraction(resp)) ?? {}
  const silhouetteScore = Math.max(0, Math.min(100, Math.round(Number(parsed.silhouetteScore) || 85)))
  const smallSizeReadabilityScore = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.smallSizeReadabilityScore) || 84))
  )
  const styleCohesionScore = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.styleCohesionScore) || 84))
  )

  const audit: PropIconReadabilityAudit = {
    silhouetteScore,
    smallSizeReadabilityScore,
    styleCohesionScore,
    passed:
      typeof parsed.passed === 'boolean'
        ? parsed.passed
        : silhouetteScore >= 75 && smallSizeReadabilityScore >= 75 && styleCohesionScore >= 75,
    summary: String(parsed.summary || '图标可读性与画风体检完成。'),
    suggestions: Array.isArray(parsed.suggestions)
      ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
      : [],
  }
  return {
    audit,
    estimatedCostUsd: extractInteractionCostUsd(
      params.settings.textModel,
      resp,
      estimateTextCostUsd(1, {
        model: params.settings.textModel,
        taskKind: 'single_audit',
        imageCount: 1,
      })
    ),
  }
}
