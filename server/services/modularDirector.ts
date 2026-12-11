/**
 * Phase 2: Modular Character Workshop Director
 * - Generates proportion-locked reusable Base Bodies (`素体`) anchored to our 3D front pose proxy
 *   and game-wide StylePack.
 * - Generates standalone native-transparent Equipment Parts (`服饰/护甲`, `主手武器`, `头饰/头盔`,
 *   `披风/副手`) that double directly as crisp RPG inventory icons (`32/64/128px` readable).
 * - Supports Nano Banana 3 Object Extraction (`从已有角色提取装备`) to isolate clean equipment items
 *   from existing character portraits or uploaded references.
 * - Performs AI Secondary Fusion Composition (`合成穿戴`, both full dressing from Base Body and
 *   localized single-slot swap) via Nano Banana 3 multi-image role binding + `thinking_level: 'high'`
 *   + native transparent RGBA, reusing Character Master core functions (`buildCharacterBible`,
 *   `syncBibleFromMasterImage`, `pickSafestChromaKeyFromPng`, `buildMasterEntryRulesPromptBlock`)
 *   and automated Gemini 4 Vision fusion QA.
 *
 * All Gemini API requests go through unified `callGemini` with `background: true` (for images),
 * `signal` propagation, and stable per-item `callLabel` for `$0` resume and remote cancellation.
 */

import {
  getModularBodyTypeMeta,
  getModularPartSlotMeta,
  stylePackToLegacyCharacterStyle,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type GeminiImageSize,
  type ModelSettings,
  type ModularBaseBody,
  type ModularBodyType,
  type ModularComposeMode,
  type ModularComposeResult,
  type ModularEquipmentPart,
  type ModularFusionAudit,
  type ModularPartSlot,
  type ModularRecipe,
  type PerspectiveMode,
  type PixelArtStyle,
  type StylePack,
} from '../../shared/types.js'
import {
  estimateImageCostUsd,
  estimateTextCostUsd,
  getNb3ThinkingLevel,
  IMAGE_MODEL,
} from '../config.js'
import { isAbortError } from '../jobs/jobContext.js'
import {
  buildCharacterBible,
  pickSafestChromaKeyFromPng,
  safeParseJsonObject,
  syncBibleFromMasterImage,
} from './characterDirector.js'
import {
  callGemini,
  extractImageFromInteraction,
  extractTextFromInteraction,
  parseDataUrl,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'
import { applyLocalizedEditPatch } from './localizedPatchComposite.js'
import { renderTurnaroundMannequinProxyBase64 } from './mannequinRasterizer.js'
import {
  buildMasterEntryRulesPromptBlock,
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
  getPerspectivePromptText,
} from './promptBlocks.js'
import { compactReferencePngBase64 } from './templateRenderer.js'

function getInteractionId(interaction: unknown): string {
  const id = (interaction as { id?: unknown } | null)?.id
  return typeof id === 'string' ? id : ''
}

/** Fallback visual style note when user works without a StylePack */
function buildFreeStyleBlock(
  style: PixelArtStyle,
  perspective: PerspectiveMode,
  isPixel: boolean
): string {
  const perspText = getPerspectivePromptText(perspective)
  return [
    'ART DIRECTION (FREE MODE):',
    `- Style Family: ${style.replace(/_/g, ' ')} 2D RPG game art`,
    `- Camera Perspective: ${perspText}`,
    `- Lighting: Consistent top-left 45-degree studio key light with clean cool-tinted shadows and crisp rim readability.`,
    isPixel
      ? '- Pixel Fidelity: Authentic crisp hard-edged pixel clusters, clean dark-tinted 1px outer silhouette, zero soft painterly blur.'
      : '- High-Res 2D Fidelity: Crisp clean smooth 2D game illustration, refined uniform dark-tinted contours, clean cel/painterly shading, zero pixelation or photographic blur.',
  ].join('\n')
}

/**
 * Pure prompt builder for generating a reusable proportion-locked Standard Base Body (`素体`).
 */
export function buildBaseBodyPrompt(params: {
  bodyType: ModularBodyType
  prompt?: string
  skinTone?: string
  hairStyle?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  const meta = getModularBodyTypeMeta(params.bodyType)
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'character')
    : buildFreeStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        false
      )

  const detailLines = [
    `- Body Archetype: ${meta.promptEn}`,
    params.skinTone?.trim() ? `- Skin Tone & Complexion: ${params.skinTone.trim()}` : '',
    params.hairStyle?.trim()
      ? `- Base Hair & Face: ${params.hairStyle.trim()}`
      : '- Base Hair & Face: Simple neat short neutral hair and calm neutral front-facing expression suitable as a reusable hero base.',
    params.prompt?.trim() ? `- Additional Character Base Notes: ${params.prompt.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE clean, reusable full-body game character BASE BODY (modular dressing mannequin) on a 100% native transparent RGBA background.

BASE BODY SPECIFICATION:
${detailLines}
- Neutral Basewear Mandate: Dress ONLY in simple, unadorned form-fitting muted stone-grey / warm-linen athletic basewear (plain short-sleeve tunic or fitted sleeveless base top, plain mid-thigh shorts or fitted leggings, bare feet or simple thin flat training wraps) so future armor, robes, cloaks, and boots can be cleanly layered on top during secondary dressing.
- STRICTLY ZERO armor plates, ZERO weapons, ZERO capes, ZERO ornate belts, ZERO jewelry, ZERO bags, ZERO props.
- POSE & HANDS: Strict 0-degree dead-straight front-facing (South) symmetric neutral stance with arms relaxed slightly away from torso and BOTH hands completely empty and open.

${styleBlock}

FRAMING & TRANSPARENCY:
- Full body from head crown to feet centered horizontally, feet resting cleanly near 84% down from top edge, comfortable ~14% transparent margin all around.
- 100% pure native transparent RGBA background, ZERO floor plane, ZERO drop shadow, ZERO text or grid lines.`
}

/**
 * Pure prompt builder for generating an isolated, icon-ready Equipment Part (`服饰/武器/头饰/披风`).
 */
export function buildEquipmentPartPrompt(params: {
  slot: ModularPartSlot
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  const slotMeta = getModularPartSlotMeta(params.slot)
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'prop_item')
    : buildFreeStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        false
      )

  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE isolated, game-ready modular RPG equipment asset that works BOTH as a clean character dressing blueprint AND as a crisp square inventory UI icon.

EQUIPMENT SLOT & PRESENTATION:
- Slot Category: ${slotMeta.label} (${params.slot})
- Display Standard: ${slotMeta.promptDisplayEn}
- Design Brief: ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Signature Palette (60-30-10): ${params.paletteNote.trim()}` : ''}

ICON & DRESSING READABILITY RULES:
- Strong, immediately recognizable silhouette with clean outer contour that stays crisp even when scaled down to 64px or 32px RPG inventory icons.
- Centered cleanly inside the 1:1 transparent canvas with ~10-14% breathing margin on all four sides (NO cropped tips, NO cut-off edges).
- STRICTLY ZERO character head, ZERO face, ZERO skin, ZERO hands gripping the item, ZERO mannequin stand/pedestal, ZERO cast/ground shadow, ZERO text or stat labels.
- 100% pure native transparent RGBA background.

${styleBlock}`
}

/**
 * Pure prompt builder for Nano Banana 3 Object Extraction (`从已有角色一键拆件`).
 */
export function buildExtractPartPrompt(params: {
  slot: ModularPartSlot
  extraHint?: string
  stylePack?: StylePack | null
  roleNotes?: string[]
}): string {
  const slotMeta = getModularPartSlotMeta(params.slot)
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''
  const styleLine = params.stylePack
    ? `Preserve the exact rendering craft, linework, and material language of Style Pack "${params.stylePack.name}".`
    : 'Preserve the exact rendering craft, outline weight, colors, and material speculars of the source character artwork.'

  return `${roles}OBJECT EXTRACTION & ICON ISOLATION TASK:
Inspect Image 1 (the source character portrait) and cleanly EXTRACT ONLY the target equipment item into a standalone, centered, icon-ready transparent PNG asset.

TARGET ITEM TO EXTRACT:
- Slot Category: ${slotMeta.label} (${params.slot})
- Presentation Target: ${slotMeta.promptDisplayEn}
${params.extraHint?.trim() ? `- Specific Target Guidance: ${params.extraHint.trim()}` : ''}

CLEAN RECONSTRUCTION RULES:
- Copy the exact colors, trim, engravings, gems, silhouette, and proportions of that item from Image 1 faithfully.
- Completely REMOVE the character's head, face, hair, skin, body, and any hands/fingers overlapping the item — cleanly reconstruct the occluded handle grip, collar interior, or fabric edge so the item looks 100% complete on its own.
- Center the extracted item neatly inside the 1:1 frame (~75-80% fill, ~12% transparent margin all around) with ZERO cropped tips, ZERO ground shadow, ZERO other unrelated equipment pieces.
- ${styleLine}
- Output on 100% pure native transparent RGBA background.`
}

/**
 * Pure prompt builder for Secondary AI Fusion Composition (`素体 + 装备件 → 无缝穿戴定妆` or `局部换件`).
 * Shares upstream master readiness rules (`buildMasterEntryRulesPromptBlock`) with `generateMasterConcept`.
 */
export function buildModularComposePrompt(params: {
  mode: ModularComposeMode
  body: Pick<ModularBaseBody, 'name' | 'bodyType' | 'prompt'>
  parts: Array<{ slot: ModularPartSlot; name: string; prompt: string; imageIndex: number }>
  swapSlot?: ModularPartSlot | null
  faceHairNote?: string
  dressingNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes: string[]
}): string {
  const { mode, parts, swapSlot, faceHairNote, dressingNote, stylePack, roleNotes } = params
  const styleBlock = stylePack
    ? buildStyleGrammarPromptBlock(stylePack, 'character')
    : buildFreeStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        false
      )

  const partInstructions = parts
    .map((p) => {
      const meta = getModularPartSlotMeta(p.slot)
      return `- [Image ${p.imageIndex} · ${meta.label} — "${p.name}"]: ${meta.composeRuleEn}.`
    })
    .join('\n')

  if (mode === 'swap_slot' && swapSlot) {
    const swapMeta = getModularPartSlotMeta(swapSlot)
    return `${roleNotes.join('\n')}

LOCALIZED MODULAR EQUIPMENT SWAP (PIXEL-COHESIVE PART REPLACEMENT):
Edit Image 1 (the current dressed character) by REPLACING ONLY its "${swapMeta.label}" (${swapSlot}) with the exact new equipment design shown in the attached replacement part image.

STRICT PRESERVATION LOCK:
- Keep the character's exact face, expression, hair, skin tone, body proportions, height, foot position, stance, and EVERY OTHER non-replaced piece of clothing/gear from Image 1 virtually IDENTICAL.
- Seamlessly adapt ONLY the contact zone around the swapped item (for example, wrapping the character's anatomical right hand fingers naturally around the new weapon handle, adjusting shoulder/collar overlap, and updating realistic contact shadows).
- Completely remove the old "${swapMeta.label}" so zero ghostly remnant remains.

TARGET REPLACEMENT RULE:
${partInstructions}
${faceHairNote?.trim() ? `- Face/Hair Refinement: ${faceHairNote.trim()}` : ''}
${dressingNote?.trim() ? `- Fitting Note: ${dressingNote.trim()}` : ''}

${styleBlock}

${buildMasterEntryRulesPromptBlock()}

FRAMING & TRANSPARENCY:
- Keep exact same 1:1 centering, vertical scale, and feet baseline as Image 1.
- 100% pure native transparent RGBA background, ZERO floor/drop shadow, ZERO cropped weapon tips.`
  }

  return `${roleNotes.join('\n')}

AI SECONDARY MODULAR DRESSING & FUSION COMPOSITION:
Dress Image 1 (the Base Body mannequin) in ALL attached modular equipment pieces to create ONE seamless, finished, studio-grade front-facing (0-degree South) RPG character master sprite.

STRICT BODY & SILHOUETTE LOCK:
- Preserve Image 1's exact head-to-body ratio, shoulder width, limb length, standing height, foot baseline (~84% from top), and dead-straight 0-degree front-facing camera angle.
- Completely replace Image 1's plain neutral basewear underneath wherever covered by the equipped outfit (never leave mismatched basewear peeking awkwardly unless intended as clean under-layers).

EQUIPMENT FUSION RULES (APPLY EVERY ATTACHED PART FAITHFULLY):
${partInstructions}

PHYSICAL REALISM & SEAMLESS INTEGRATION:
- NO paper-doll "pasted sticker" seams: drape cloth folds over shoulders and torso naturally, tuck belts securely around the waist, layer capes BEHIND shoulders/arms/legs with clasps resting cleanly on top of the collar, and curl anatomical fingers realistically around any held weapon grip.
- Cast coherent contact ambient occlusion and lighting highlights from the SAME consistent light direction across face, armor, cloth, and weapon so every piece feels hand-painted together by ONE single artist.
${faceHairNote?.trim() ? `- Face / Hair Customization: ${faceHairNote.trim()}` : '- Keep Image 1’s clean face structure and hair unless adjusted by equipped headgear.'}
${dressingNote?.trim() ? `- Additional Dressing Guidance: ${dressingNote.trim()}` : ''}

${styleBlock}

${buildMasterEntryRulesPromptBlock()}

FRAMING & TRANSPARENCY:
- One single complete full-body character centered horizontally on 1:1 canvas, feet near 84% down from top edge, full weapon/headgear comfortably inside margins (zero clipped tips).
- 100% pure native transparent RGBA background, ZERO floor shadow, ZERO text.`
}

/**
 * Generate a proportion-locked Standard Base Body (`素体`) with Nano Banana 3 (background + cancel + $0 resume).
 */
export async function generateBaseBody(params: {
  bodyType: ModularBodyType
  prompt?: string
  skinTone?: string
  hairStyle?: string
  referenceImageDataUrl?: string | null
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; interactionId: string; estimatedCostUsd: number }> {
  const imageSize = params.imageSize || '1K'
  const perspective =
    params.stylePack?.techSpecs.perspective || params.fallbackPerspective || 'topdown_34'

  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, params.stylePack, 'character'))
  }

  if (params.referenceImageDataUrl) {
    const rawRef = parseDataUrl(params.referenceImageDataUrl)
    const compactRef = await compactReferencePngBase64(rawRef.data, rawRef.mime_type, 768)
    input.push({ type: 'image', data: compactRef.data, mime_type: compactRef.mime_type })
    roleNotes.push(
      `Image ${input.length} is the user base body visual reference (match its body build, skin tone, and hair inspiration while still wearing only plain neutral athletic basewear).`
    )
  }

  const proxyB64 = renderTurnaroundMannequinProxyBase64({
    direction: 'S',
    perspective,
    size: 384,
  })
  input.push({ type: 'image', data: proxyB64, mime_type: 'image/png' })
  roleNotes.push(
    `Image ${input.length} is the strict 0-degree front-facing 3D pose & framing proxy (match ONLY its straight-on shoulders, symmetric empty-handed neutral stance, and vertical framing — replace the grey mannequin 100% with the finished character base body).`
  )

  const prompt = buildBaseBodyPrompt({
    bodyType: params.bodyType,
    prompt: params.prompt,
    skinTone: params.skinTone,
    hairStyle: params.hairStyle,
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
      generation_config: { thinking_level: getNb3ThinkingLevel('base_body') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: 'transparent',
      },
    },
    {
      lane: 'image',
      background: true,
      label: 'modular:body',
      callLabel: params.callLabel ?? 'body-image',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('生成标准素体失败：模型未返回图像。')
  }
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

/**
 * Generate a standalone, icon-ready Equipment Part (`服饰/武器/头饰/披风`).
 */
export async function generateEquipmentPart(params: {
  slot: ModularPartSlot
  prompt: string
  paletteNote?: string
  referenceImageDataUrl?: string | null
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; interactionId: string; estimatedCostUsd: number }> {
  const imageSize = params.imageSize || '1K'

  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, params.stylePack, 'prop_item'))
  }

  if (params.referenceImageDataUrl) {
    const rawRef = parseDataUrl(params.referenceImageDataUrl)
    const compactRef = await compactReferencePngBase64(rawRef.data, rawRef.mime_type, 768)
    input.push({ type: 'image', data: compactRef.data, mime_type: compactRef.mime_type })
    roleNotes.push(
      `Image ${input.length} is the user design reference for this equipment piece (keep its key silhouette, motif, and colors while rendering cleanly in isolation in the locked game style).`
    )
  }

  const prompt = buildEquipmentPartPrompt({
    slot: params.slot,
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
      generation_config: { thinking_level: getNb3ThinkingLevel('equipment_single') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: 'transparent',
      },
    },
    {
      lane: 'image',
      background: true,
      label: `modular:part:${params.slot}`,
      callLabel: params.callLabel ?? 'part-image',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('生成独立装备件失败：模型未返回图像。')
  }
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

/**
 * Extract one isolated Equipment Part from an existing character portrait via Nano Banana 3.
 */
export async function extractEquipmentPartFromImage(params: {
  sourceImageDataUrl: string
  slot: ModularPartSlot
  extraHint?: string
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; interactionId: string; estimatedCostUsd: number }> {
  const imageSize = params.imageSize || '1K'

  const raw = parseDataUrl(params.sourceImageDataUrl)
  const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 768)
  const input: Array<Record<string, unknown>> = [
    { type: 'image', data: compact.data, mime_type: compact.mime_type },
  ]
  const roleNotes = [
    'Image 1 is the SOURCE CHARACTER PORTRAIT containing the target equipment item to extract and reconstruct cleanly in isolation.',
  ]

  const prompt = buildExtractPartPrompt({
    slot: params.slot,
    extraHint: params.extraHint,
    stylePack: params.stylePack,
    roleNotes,
  })
  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_extract') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: 'transparent',
      },
    },
    {
      lane: 'image',
      background: true,
      label: `modular:extract:${params.slot}`,
      callLabel: params.callLabel ?? `extract-${params.slot}`,
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('从已有角色拆件提取失败：模型未返回图像。')
  }
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

const MODULAR_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    proportionLockScore: {
      type: 'number',
      description:
        '0-100 score for how closely the composed character preserves the Base Body proportion, height, and stance',
    },
    fusionNaturalnessScore: {
      type: 'number',
      description:
        '0-100 score for seamless physical integration (natural cloth draping, believable hand grip on weapon, coherent shadows, zero sticker seams)',
    },
    partFidelityScore: {
      type: 'number',
      description:
        '0-100 score for how faithfully every attached equipment piece (colors, shape, details) was transferred onto the character',
    },
    passed: {
      type: 'boolean',
      description: 'True when all three scores >= 75 and missingParts is empty',
    },
    missingParts: {
      type: 'array',
      items: { type: 'string' },
      description:
        'List of any attached equipment names that were accidentally omitted or swapped to the wrong hand (empty array if all present)',
    },
    summary: {
      type: 'string',
      description: 'Concise 1-2 sentence Chinese verdict understandable to a non-artist game developer',
    },
    suggestions: {
      type: 'array',
      items: { type: 'string' },
      description: '0-2 concise actionable Chinese tips if anything can be refined',
    },
  },
  required: [
    'proportionLockScore',
    'fusionNaturalnessScore',
    'partFidelityScore',
    'passed',
    'missingParts',
    'summary',
    'suggestions',
  ],
}

export async function auditModularComposition(params: {
  baseImageDataUrl: string
  composedImageDataUrl: string
  parts: Array<{ slot: ModularPartSlot; name: string; imageDataUrl: string }>
  mode: ModularComposeMode
  settings: ModelSettings
  signal?: AbortSignal
}): Promise<{ audit: ModularFusionAudit; costUsd: number }> {
  const input: Array<Record<string, unknown>> = []

  const addImg = async (dataUrl: string, maxPx = 512) => {
    const raw = parseDataUrl(dataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, maxPx)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    return input.length
  }

  const baseIdx = await addImg(params.baseImageDataUrl, 384)
  const partTags: string[] = []
  for (const p of params.parts) {
    const idx = await addImg(p.imageDataUrl, 384)
    partTags.push(`Image ${idx}: ${getModularPartSlotMeta(p.slot).label} ("${p.name}")`)
  }
  const resultIdx = await addImg(params.composedImageDataUrl, 512)

  const prompt = `You are a strict 2D Game Art Director auditing a modular character dressing composition (${params.mode === 'swap_slot' ? 'localized single-slot swap' : 'full Base Body dressing'}).
- Image ${baseIdx}: ${params.mode === 'swap_slot' ? 'Previous Dressed Character' : 'Base Body Mannequin'}
${partTags.join('\n')}
- Image ${resultIdx}: FINAL COMPOSED CHARACTER

Score objectively (0-100):
1. proportionLockScore: Does Image ${resultIdx} preserve Image ${baseIdx}'s height, head-to-body ratio, and stance?
2. fusionNaturalnessScore: Do clothes drape naturally with cohesive lighting/shadows, and if a weapon is equipped, is it gripped realistically in the character's own right hand (viewer's left)?
3. partFidelityScore: Were ALL attached equipment designs faithfully applied with zero missing pieces?

Return strict JSON with concise Chinese summary & suggestions.`

  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: params.settings.textModel,
      input: toUserInput(input),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: MODULAR_AUDIT_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      background: false,
      label: 'modular:compose-audit',
      signal: params.signal,
    }
  )

  const parsed =
    safeParseJsonObject<Partial<ModularFusionAudit>>(extractTextFromInteraction(interaction)) || {}
  const proportionLockScore = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.proportionLockScore) || 85))
  )
  const fusionNaturalnessScore = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.fusionNaturalnessScore) || 85))
  )
  const partFidelityScore = Math.max(
    0,
    Math.min(100, Math.round(Number(parsed.partFidelityScore) || 85))
  )
  const missingParts = Array.isArray(parsed.missingParts)
    ? parsed.missingParts.map((s) => String(s).trim()).filter(Boolean)
    : []

  return {
    audit: {
      proportionLockScore,
      fusionNaturalnessScore,
      partFidelityScore,
      passed:
        typeof parsed.passed === 'boolean'
          ? parsed.passed
          : proportionLockScore >= 75 &&
            fusionNaturalnessScore >= 75 &&
            partFidelityScore >= 75 &&
            missingParts.length === 0,
      missingParts,
      summary: String(parsed.summary || '体模融合体检完成。'),
      suggestions: Array.isArray(parsed.suggestions)
        ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean)
        : [],
    },
    costUsd: estimateTextCostUsd(),
  }
}

export interface ComposeModularImageParams {
  mode: ModularComposeMode
  body: ModularBaseBody
  bodyDataUrl: string
  parts: Array<{ part: ModularEquipmentPart; dataUrl: string }>
  currentMasterDataUrl?: string | null
  swapSlot?: ModularPartSlot | null
  maskDataUrl?: string | null
  faceHairNote?: string
  dressingNote?: string
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}

export interface ComposeModularImageOutput {
  imageDataUrl: string
  interactionId: string
  recipe: ModularRecipe
  syntheticConfig: CharacterConfig
  indexedParts: Array<{
    slot: ModularPartSlot
    name: string
    prompt: string
    imageIndex: number
    dataUrl: string
  }>
  baseImageUrlForPrompt: string
  effectiveMode: ModularComposeMode
  estimatedCostUsd: number
}

/**
 * Multi-image Nano Banana 3 fusion image step for Modular Composition (`full_dress` or `swap_slot`).
 * Produces the transparent master image + canonical `ModularRecipe` + `CharacterConfig`,
 * ready to be finalized through Character Master core functions (`buildCharacterBible` + `syncBibleFromMasterImage`).
 */
export async function composeModularImage(
  params: ComposeModularImageParams
): Promise<ComposeModularImageOutput> {
  const {
    mode,
    body,
    bodyDataUrl,
    parts,
    currentMasterDataUrl,
    swapSlot,
    maskDataUrl,
    faceHairNote,
    dressingNote,
    stylePack,
    styleAnchorDataUrl,
    fallbackStyle,
    fallbackPerspective,
    settings,
    signal,
  } = params

  if (parts.length === 0) {
    throw new Error('请至少勾选 1 件装备件再进行融合穿戴。')
  }

  const imageSize: GeminiImageSize = settings.imageSize || '1K'
  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  const isSwap = mode === 'swap_slot' && Boolean(currentMasterDataUrl && swapSlot)
  const effectiveMode: ModularComposeMode = isSwap ? 'swap_slot' : 'full_dress'
  const baseImageUrlForPrompt = isSwap ? currentMasterDataUrl! : bodyDataUrl

  // Image 1: Primary structural anchor (Base Body in full_dress; Current Master in swap_slot)
  const rawBase = parseDataUrl(baseImageUrlForPrompt)
  const compactBase = await compactReferencePngBase64(rawBase.data, rawBase.mime_type, 768)
  input.push({ type: 'image', data: compactBase.data, mime_type: compactBase.mime_type })
  roleNotes.push(
    isSwap
      ? 'Image 1 is the CURRENT DRESSED CHARACTER to preserve (keep exact face, hair, body proportions, stance, and all un-swapped gear identical).'
      : `Image 1 is the BASE BODY MANNEQUIN ("${body.name}") — LOCK its exact body proportions, height, foot baseline, straight-on 0-degree front stance, and head scale.`
  )

  // Image 2..K: Equipment parts to apply
  const activePartsForModel = isSwap
    ? parts.filter((item) => item.part.slot === swapSlot)
    : parts
  if (activePartsForModel.length === 0) {
    throw new Error('局部换件模式下，请为目标槽位选择一件新装备。')
  }

  const indexedParts: ComposeModularImageOutput['indexedParts'] = []
  for (const item of activePartsForModel) {
    const rawPart = parseDataUrl(item.dataUrl)
    const compactPart = await compactReferencePngBase64(rawPart.data, rawPart.mime_type, 640)
    input.push({ type: 'image', data: compactPart.data, mime_type: compactPart.mime_type })
    const idx = input.length
    const slotMeta = getModularPartSlotMeta(item.part.slot)
    roleNotes.push(
      `Image ${idx} is the standalone "${slotMeta.label}" equipment piece ("${item.part.name}") to transfer faithfully onto the character.`
    )
    indexedParts.push({
      slot: item.part.slot,
      name: item.part.name,
      prompt: item.part.prompt,
      imageIndex: idx,
      dataUrl: item.dataUrl,
    })
  }

  // Optional Hard Mask in swap_slot mode to strictly confine equipment replacement
  if (isSwap && maskDataUrl) {
    const rawMask = parseDataUrl(maskDataUrl)
    const compactMask = await compactReferencePngBase64(rawMask.data, rawMask.mime_type, 768)
    input.push({ type: 'image', data: compactMask.data, mime_type: compactMask.mime_type })
    roleNotes.push(
      `Image ${input.length} is a STRICT BINARY EDIT MASK (WHITE = the ONLY region allowed to change for this equipment swap; BLACK = keep 100% pixel-identical to Image 1!).`
    )
  }

  // Optional Style Anchor (only when StylePack has a neutral anchor) to reinforce cohesive shading
  if (stylePack && styleAnchorDataUrl) {
    const rawAnchor = parseDataUrl(styleAnchorDataUrl)
    const compactAnchor = await compactReferencePngBase64(rawAnchor.data, rawAnchor.mime_type, 384)
    input.push({ type: 'image', data: compactAnchor.data, mime_type: compactAnchor.mime_type })
    roleNotes.push(
      `Image ${input.length} is ONLY a game-wide rendering/shading craft reference for Style Pack "${stylePack.name}" (copy ZERO clothing/face from it; match ONLY its ink line weight and lighting softness).`
    )
  }

  const prompt = buildModularComposePrompt({
    mode: effectiveMode,
    body,
    parts: indexedParts,
    swapSlot: isSwap ? swapSlot : null,
    faceHairNote,
    dressingNote,
    stylePack,
    fallbackStyle,
    fallbackPerspective,
    roleNotes,
  })
  input.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('modular_fusion') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: 'transparent',
      },
    },
    {
      lane: 'image',
      background: true,
      label: 'modular:compose',
      callLabel: params.callLabel ?? 'compose-image',
      signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('AI 融合定妆失败：模型未返回图像。')
  }
  let imageDataUrl = toDataUrl(img.data, img.mimeType)
  if (isSwap && currentMasterDataUrl && img.mimeType.toLowerCase().includes('png')) {
    try {
      const origBuf = Buffer.from(parseDataUrl(currentMasterDataUrl).data, 'base64')
      const editBuf = Buffer.from(img.data, 'base64')
      const maskBuf = maskDataUrl ? Buffer.from(parseDataUrl(maskDataUrl).data, 'base64') : null
      const patched = applyLocalizedEditPatch({
        originalPngBuffer: origBuf,
        editedPngBuffer: editBuf,
        maskPngBuffer: maskBuf,
        featherPx: stylePack?.fusion.artRoute === 'pixel' ? 0 : 4,
        matchBorderColor: true,
      })
      if (patched.applied) {
        imageDataUrl = toDataUrl(patched.compositedPngBuffer.toString('base64'), 'image/png')
      }
    } catch {
      // Non-fatal fallback to raw model output
    }
  }

  const equippedPartIds: Partial<Record<ModularPartSlot, string>> = {}
  const equippedPartSummaries: ModularRecipe['equippedPartSummaries'] = {}
  for (const item of parts) {
    equippedPartIds[item.part.slot] = item.part.id
    equippedPartSummaries[item.part.slot] = {
      id: item.part.id,
      name: item.part.name,
      imageUrl: item.part.imageUrl,
    }
  }
  const recipe: ModularRecipe = {
    baseBodyId: body.id,
    baseBodyName: body.name,
    baseBodyImageUrl: body.imageUrl,
    equippedPartIds,
    equippedPartSummaries,
    faceHairNote: faceHairNote?.trim() || undefined,
    dressingNote: dressingNote?.trim() || undefined,
  }

  const partsDesc = parts
    .map(
      (p) => `${getModularPartSlotMeta(p.part.slot).shortLabel}：${p.part.name}（${p.part.prompt}）`
    )
    .join('；')
  const syntheticPrompt = [
    `基于素体「${body.name}」穿戴组合`,
    partsDesc,
    faceHairNote?.trim() ? `脸型发型：${faceHairNote.trim()}` : '',
    dressingNote?.trim() ? `穿戴细节：${dressingNote.trim()}` : '',
  ]
    .filter(Boolean)
    .join('。')

  const syntheticConfig: CharacterConfig = {
    prompt: syntheticPrompt,
    style: stylePack ? stylePackToLegacyCharacterStyle(stylePack) : fallbackStyle || 'anime_cel',
    perspective: stylePack?.techSpecs.perspective || fallbackPerspective || 'topdown_34',
    spriteSize: stylePack?.techSpecs.defaultSpriteSize || 256,
    directionMode: 'full_8',
    walkFrameCount: 6,
    sourceRenderMode: stylePack?.techSpecs.sourceRenderMode || 'hd_2d_art',
    stylePackId: stylePack?.id ?? body.stylePackId ?? null,
    scaleClass: body.scaleClass || 'standard',
    heightScale: body.heightScale ?? 1.0,
    modularRecipe: recipe,
  }

  return {
    imageDataUrl,
    interactionId: getInteractionId(interaction),
    recipe,
    syntheticConfig,
    indexedParts,
    baseImageUrlForPrompt,
    effectiveMode,
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

export interface ComposeCharacterMasterHooks {
  buildCharacterBible?: typeof buildCharacterBible
  syncBibleFromMasterImage?: typeof syncBibleFromMasterImage
  pickSafestChromaKeyFromPng?: typeof pickSafestChromaKeyFromPng
  auditModularComposition?: typeof auditModularComposition
}

/**
 * Secondary AI Fusion Composition:
 * Composes a Base Body + 1..4 Modular Equipment Parts into a seamless transparent master portrait,
 * reuses Character Master core functions (`buildCharacterBible` + `syncBibleFromMasterImage` +
 * `pickSafestChromaKeyFromPng`) to lock a ground-truth CharacterBible & chroma key ready for
 * Character Workshop Step 2 (8-dir anchors) & Step 3 (actions), and runs non-fatal fusion QA.
 */
export async function composeModularCharacter(
  params: ComposeModularImageParams & {
    hooks?: ComposeCharacterMasterHooks
  }
): Promise<ModularComposeResult> {
  const buildBibleFn = params.hooks?.buildCharacterBible ?? buildCharacterBible
  const syncBibleFn = params.hooks?.syncBibleFromMasterImage ?? syncBibleFromMasterImage
  const pickChromaFn = params.hooks?.pickSafestChromaKeyFromPng ?? pickSafestChromaKeyFromPng
  const auditFn = params.hooks?.auditModularComposition ?? auditModularComposition

  const rendered = await composeModularImage(params)
  let totalCost = rendered.estimatedCostUsd

  let bible: CharacterBible = await buildBibleFn(
    rendered.syntheticConfig,
    params.settings,
    null,
    params.stylePack
  )
  totalCost += estimateTextCostUsd()

  try {
    bible = await syncBibleFn(bible, rendered.imageDataUrl, params.settings)
    totalCost += estimateTextCostUsd()
  } catch (err) {
    if (isAbortError(err) || params.signal?.aborted) throw err
    try {
      const pngBuf = Buffer.from(parseDataUrl(rendered.imageDataUrl).data, 'base64')
      const picked = pickChromaFn(pngBuf, bible.recommendedChromaHex).chromaHex
      bible = { ...bible, recommendedChromaHex: picked }
    } catch {
      // Keep initial bible chroma
    }
  }

  let chromaHex: ChromaKeyColor = bible.recommendedChromaHex || '#00FF00'
  if (!bible.recommendedChromaHex) {
    try {
      const pngBuf = Buffer.from(parseDataUrl(rendered.imageDataUrl).data, 'base64')
      chromaHex = pickChromaFn(pngBuf, '#00FF00').chromaHex
    } catch {
      chromaHex = '#00FF00'
    }
  }

  let audit: ModularFusionAudit | null = null
  try {
    const qa = await auditFn({
      baseImageDataUrl: rendered.baseImageUrlForPrompt,
      composedImageDataUrl: rendered.imageDataUrl,
      parts: rendered.indexedParts.map((p) => ({
        slot: p.slot,
        name: p.name,
        imageDataUrl: p.dataUrl,
      })),
      mode: rendered.effectiveMode,
      settings: params.settings,
      signal: params.signal,
    })
    audit = qa.audit
    totalCost += qa.costUsd
  } catch (err) {
    if (isAbortError(err) || params.signal?.aborted) throw err
    // Non-fatal QA skip
  }

  return {
    imageDataUrl: rendered.imageDataUrl,
    interactionId: rendered.interactionId,
    bible,
    chromaHex,
    recipe: rendered.recipe,
    audit,
    estimatedCostUsd: Number(totalCost.toFixed(4)),
  }
}
