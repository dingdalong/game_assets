/**
 * Phase 4: Prop & Icon Workshop AI Director
 * Universal commercial 2D / HD-2D game prop & icon pipeline powered by Gemini Nano Banana 3 (`v1beta`)
 * and Gemini 4 Vision readability QA:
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
 * 4. Pixel-Aligned State Variants (`generatePropStateVariant`):
 *    - Uses Nano Banana 3 Image-to-Image (`thinking_level: 'high'`) to lock silhouette, angle, and material
 *      of Image 1 while switching state (e.g., closed chest -> open glowing chest, unlit -> activated).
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
  IMAGE_MODEL,
} from '../config.js'
import {
  createGeminiClient,
  extractImageFromInteraction,
  extractTextFromInteraction,
  parseDataUrl,
  runBackgroundInteraction,
  toDataUrl,
  toUserInput,
  withGeminiRetry,
} from './geminiClient.js'
import { compactReferencePngBase64, stitchHorizontalPngsToDataUrl } from './templateRenderer.js'
import { sliceAlphaConnectedComponentsPng } from './sceneLayerMetrics.js'
import {
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
  getPerspectivePromptText,
} from './promptBlocks.js'
import { applyLocalizedEditPatch } from './localizedPatchComposite.js'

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
  const isPixel = params.stylePack ? params.stylePack.fusion.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'prop_item')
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
  const isPixel = params.stylePack ? params.stylePack.fusion.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'prop_item')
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
  const isPixel = params.stylePack ? params.stylePack.fusion.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'prop_item')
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
  const isPixel = params.stylePack ? params.stylePack.fusion.artRoute === 'pixel' : false
  const frameCount = params.frameCount === 8 ? 8 : 6
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'prop_item')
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
 * Pure prompt builder for generating a pixel-aligned State Variant from an existing Prop/Icon
 * (e.g., closed treasure chest -> open glowing chest, dormant rune crystal -> active glowing crystal,
 * standard inventory potion -> awakened glowing tier).
 */
export function buildPropStateVariantPrompt(params: {
  category: PropIconCategory
  framing: SkillIconFraming
  variantPrompt: string
  stylePack?: StylePack | null
}): string {
  const isOpaque = params.category === 'skill_icon' && params.framing === 'full_bleed'
  const styleNote = params.stylePack
    ? `Preserve the exact visual grammar, linework, and material finish of Style Pack "${params.stylePack.name}".`
    : 'Preserve the exact art style, brushwork/pixel craft, and lighting of Image 1.'

  return `PIXEL-ALIGNED PROP / ICON STATE VARIANT TASK:
Transform Image 1 into its requested alternate gameplay state while keeping the exact same object identity, camera perspective, canvas scale, and anchor position so the game engine can toggle seamlessly between Image 1 and this state with ZERO jumping or size drift.

REQUESTED STATE TRANSFORMATION:
- ${params.variantPrompt.trim()}

ALIGNMENT & CONSISTENCY RULES:
- Keep the base footprint, camera angle, framing scale, and primary material textures IDENTICAL to Image 1; modify ONLY the parts required by the state change (e.g. open lid, glowing runes, harvested crystals, heightened energy aura).
- ${styleNote}
- ${
    isOpaque
      ? 'Keep full-bleed opaque 1:1 square framing matching Image 1, ZERO text or UI borders.'
      : 'Keep 100% pure native transparent RGBA background matching Image 1, ZERO cast ground shadow, ZERO text or UI borders.'
  }`
}

/** Generate a standalone World Prop, Inventory Icon, Skill Icon, or 2D Soft-Alpha VFX Sheet via Gemini Nano Banana 3 (`v1beta`). */
export async function generatePropIconAsset(params: {
  category: PropIconCategory
  framing?: SkillIconFraming
  worldHeightRatio?: number
  frameCount?: number
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  seriesRefDataUrl?: string | null
  seriesRefName?: string | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  imageSize?: GeminiImageSize
}): Promise<{
  imageDataUrl: string
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  aligned?: boolean
  estimatedCostUsd: number
}> {
  const ai = createGeminiClient()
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

  if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(imgIdx, params.stylePack, 'prop_item'))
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

  const interaction = isVfx
    ? await runBackgroundInteraction(
        ai as never,
        {
          model: IMAGE_MODEL,
          input: toUserInput(input),
          response_modalities: ['text', 'image'],
          generation_config: { thinking_level: getNb3ThinkingLevel('vfx_sheet') },
          response_format: {
            type: 'image',
            mime_type: 'image/png',
            aspect_ratio: '21:9',
            image_size: imageSize,
            background: 'transparent',
          },
        },
        { label: `prop:vfx-sheet:${vfxFrames}f` }
      )
    : await withGeminiRetry(() =>
        ai.interactions.create({
          model: IMAGE_MODEL,
          input: toUserInput(input) as never,
          response_modalities: ['text', 'image'] as never,
          generation_config: { thinking_level: getNb3ThinkingLevel('prop_single') } as never,
          response_format: {
            type: 'image',
            mime_type: 'image/png',
            aspect_ratio: '1:1',
            image_size: imageSize,
            background,
          } as never,
          store: false,
        })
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
    } catch {
      // Non-fatal fallback
    }
  }

  return {
    imageDataUrl: finalDataUrl,
    ...(isVfx ? { sheetCols: vfxFrames, sheetRows: 1, frameCount: vfxFrames, aligned } : {}),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

/** Generate a pixel-aligned State Variant referencing an existing Prop/Icon asset. */
export async function generatePropStateVariant(params: {
  baseImageDataUrl: string
  category: PropIconCategory
  framing: SkillIconFraming
  variantPrompt: string
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
}): Promise<{ imageDataUrl: string; estimatedCostUsd: number }> {
  const ai = createGeminiClient()
  const imageSize = params.imageSize || '1K'
  const background =
    params.category === 'skill_icon' && params.framing === 'full_bleed'
      ? 'opaque'
      : 'transparent'

  const raw = parseDataUrl(params.baseImageDataUrl)
  const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 768)
  const prompt = buildPropStateVariantPrompt({
    category: params.category,
    framing: params.framing,
    variantPrompt: params.variantPrompt,
    stylePack: params.stylePack,
  })

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: IMAGE_MODEL,
      input: toUserInput([
        { type: 'image', data: compact.data, mime_type: compact.mime_type },
        { type: 'text', text: prompt },
      ]) as never,
      response_modalities: ['text', 'image'] as never,
      generation_config: { thinking_level: getNb3ThinkingLevel('prop_variant') } as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: params.category === 'vfx_sheet' ? '21:9' : '1:1',
        image_size: imageSize,
        background,
      } as never,
      store: false,
    })
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('生成状态变体失败：模型未返回图像。')

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  if (img.mimeType.toLowerCase().includes('png')) {
    try {
      const origBuf = Buffer.from(raw.data, 'base64')
      const editBuf = Buffer.from(img.data, 'base64')
      const patched = applyLocalizedEditPatch({
        originalPngBuffer: origBuf,
        editedPngBuffer: editBuf,
        featherPx: params.stylePack?.fusion.artRoute === 'pixel' ? 0 : 4,
        matchBorderColor: true,
      })
      if (patched.applied) {
        finalDataUrl = toDataUrl(patched.compositedPngBuffer.toString('base64'), 'image/png')
      }
    } catch {
      // Non-fatal fallback
    }
  }

  return {
    imageDataUrl: finalDataUrl,
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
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
}): Promise<{ audit: PropIconReadabilityAudit; estimatedCostUsd: number }> {
  const ai = createGeminiClient()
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
      params.stylePack ? ` against Style Pack "${params.stylePack.name}"${params.styleAnchorDataUrl ? ' (Image 3 style anchor)' : ''}` : ''
    }.
Score objectively (0-100):
1. silhouetteScore: Would a player instantly recognize this object as a solid black silhouette?
2. smallSizeReadabilityScore: Is Image 2 (64px) clean, high-contrast, and free of muddy micro-detail clutter?
3. styleCohesionScore: Does its brushwork/pixel craft, lighting angle, and material polish match commercial game quality${params.stylePack ? ' and the Style Pack' : ''}?
Return strict JSON with a concise 1-2 sentence Chinese summary and up to 3 actionable Chinese suggestions.`,
  })

  const resp = await withGeminiRetry(() =>
    ai.interactions.create({
      model: params.settings.textModel,
      input: toUserInput(input) as never,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: PROP_AUDIT_SCHEMA,
      } as never,
      store: false,
    })
  )

  const parsed = JSON.parse(extractTextFromInteraction(resp)) as Partial<PropIconReadabilityAudit>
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
  return { audit, estimatedCostUsd: estimateTextCostUsd() }
}
