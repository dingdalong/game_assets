import {
  DIRECTION_ANGLES_EN,
  type ActionChoreographySpec,
  type ActionStripResult,
  type ActionType,
  type CharacterBible,
  type CharacterConfig,
  type CharacterPortraitKind,
  type ChromaKeyColor,
  type Direction8,
  type GeminiImageSize,
  type MasterResult,
  type ModelSettings,
  type SourceRenderMode,
  type StylePack,
} from '../../shared/types.js'
import {
  estimateImageCostUsd,
  getNb3ThinkingLevel,
  IMAGE_MODEL,
  redactSensitiveText,
} from '../config.js'
import { isAbortError } from '../jobs/jobContext.js'
import {
  buildMasterEntryRulesPromptBlock,
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
  getPerspectivePromptText,
  getStylePromptText,
  summarizeStylePackAvoidEn,
  summarizeStylePackCraftEn,
} from './promptBlocks.js'
import {
  callGemini,
  extractImageFromInteraction,
  isGeminiCircuitOpenError,
  isGeminiQuotaOrCapacityError,
  parseDataUrl,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'
import {
  compactReferencePngBase64,
  measureLowerHalfDiffRatio,
  renderAnchorGuideBase64,
  renderSingleWalkPoseGuideBase64,
  renderWalkGaitGuideBase64,
  stitchHorizontalPngsToDataUrl,
} from './templateRenderer.js'
import {
  inferHandPropsFromBible,
  renderAnchorMannequinProxyBase64,
  renderMocapStripGuidePng,
} from './mannequinRasterizer.js'
import { getMotionEntry } from './motionLibrary.js'
import { sliceAlphaConnectedComponentsPng } from './sceneLayerMetrics.js'
import { generateOmniActionStrip } from './videoActionPipeline.js'
import {
  applyLocalizedEditPatch,
  buildUpperHeadLockMaskPng,
} from './localizedPatchComposite.js'

function transparentImageResponseFormat(
  imageSize: GeminiImageSize,
  aspectRatio: '1:1' | '3:4' | '3:2' | '4:1' | '21:9' = '1:1'
): Record<string, unknown> {
  return {
    type: 'image',
    mime_type: 'image/png',
    aspect_ratio: aspectRatio,
    image_size: imageSize,
    background: 'transparent',
  }
}

function buildDensityRule(
  spriteSize: number,
  sourceRenderMode: SourceRenderMode = 'native_pixel'
): string {
  if (sourceRenderMode === 'hd_2d_art') {
    return `Source Render Craft (High-Resolution Non-Pixel 2D Game Sprite, target ${spriteSize}x${spriteSize} RGBA): Smooth, crisp, production-grade 2D game character art with refined expressive facial features, clean anti-aliased contours, cohesive lighting, and rich outfit detail — ZERO pixelation, ZERO retro pixel blocks, ZERO photographic blur. Intentional localized soft-alpha translucent details (e.g., ethereal wisps, crystal/glass sheen, spectral veils) are allowed ONLY when part of the character design; strictly ZERO dirty ambient fog, floor cast shadow, or outer background halo.`
  }
  if (sourceRenderMode === 'hd_cel') {
    return `Source Render Craft (HD Cel-Shaded Anime -> ${spriteSize}px Pixel Pipeline): Clean 2D hand-drawn Japanese anime game sprite art with bold crisp dark ink outlines (thick enough to survive ${spriteSize}x${spriteSize} quantization), flat solid ungraded color fills, crisp 2-tone hard cel-shading edges, strong readable facial features and eyes, ZERO painterly gradients, ZERO soft airbrush shadows, ZERO bloom or glow haze.`
  }
  if (spriteSize >= 96) {
    return `Logical Sprite Density: HIGH-DEFINITION HD-2D / 32-bit pixel art designed for ${spriteSize}x${spriteSize} crisp pixels — fine multi-tone shading ramps, metallic specular highlights, layered cloak/fabric folds, intricate hair strands, expressive face, crisp 1px dark colored pixel linework, zero painterly blur.`
  }
  if (spriteSize >= 64) {
    return `Logical Sprite Density: Detailed modern indie pixel art designed for ${spriteSize}x${spriteSize} crisp pixels — clean anatomy, clear facial expression, layered armor/clothing trim, hue-shifted shading, crisp pixel edges.`
  }
  return `Logical Sprite Density: Crisp, bold retro 16-bit pixel forms tailored for compact ${spriteSize}x${spriteSize} game sprite readability.`
}

function buildTransparentBackgroundRules(sourceRenderMode: SourceRenderMode = 'native_pixel'): string {
  const craftLine =
    sourceRenderMode === 'hd_2d_art'
      ? `HIGH-RES 2D GAME SPRITE CRAFT: Clean, crisp, anti-aliased outer silhouette with intact hair tips and equipment edges ready for direct RGBA compositing in game engines (native soft alpha permitted ONLY for intentional translucent materials like glass/ghostly wisps, ZERO dirty backdrop mist/haze halos, NO pixelation, NO text or labels).`
      : sourceRenderMode === 'hd_cel'
        ? `2D CEL-SHADED CRAFT: Bold crisp dark ink outlines, flat solid color regions with hard cel-shaded shadow boundaries (NO soft gradients, NO airbrushed bloom, NO semi-transparent aura), readable silhouette designed for clean pixel downsampling, no text or labels.`
        : `PIXEL ART CRAFT: Authentic crisp hard-edged pixel art with clean 1-pixel dark colored outlines, distinct square pixel blocks, readable silhouette designed for game sprites, no blur, no painterly anti-aliasing, no text or labels.`
  return [
    `BACKGROUND REQUIREMENT: Output on a 100% NATIVE TRANSPARENT alpha background (RGBA PNG) with ZERO solid colored backdrop, ZERO fake grey/white checkerboard pattern, ZERO floor, ZERO drop shadow, ZERO cast shadow, ZERO vignette, and ZERO border lines.`,
    `LIGHTING LOCK: Illuminate the character with clean neutral studio white key light — ZERO colored environmental bounce, ZERO background glow/mist/fog around the silhouette.`,
    craftLine,
  ].join('\n')
}

function getMediumNoun(renderMode: SourceRenderMode): string {
  if (renderMode === 'hd_2d_art') return 'high-resolution 2D game character sprite'
  if (renderMode === 'hd_cel') return '2D cel-shaded anime game character sprite'
  return 'pixel art game character sprite'
}

export interface StylePackGenerationContext {
  pack: StylePack
  /** Neutral style-only character anchor PNG from styles/<id>/benchmarks/neutral_char.png */
  anchorDataUrl?: string | null
}

export async function generateMaster(
  config: CharacterConfig,
  bible: CharacterBible,
  settings: ModelSettings,
  styleContext?: StylePackGenerationContext | null,
  options?: { identityRefRole?: 'portrait' | 'upload' }
): Promise<MasterResult> {
  const chromaHex = bible.recommendedChromaHex
  const activeStylePack = styleContext?.pack || null
  const styleDesc = getStylePromptText(config.style)
  const effectivePerspective = activeStylePack?.techSpecs.perspective || config.perspective
  const perspDesc = getPerspectivePromptText(effectivePerspective)
  const renderMode: SourceRenderMode =
    activeStylePack?.techSpecs.sourceRenderMode || config.sourceRenderMode || 'native_pixel'
  const mediumNoun = getMediumNoun(renderMode)

  const handProps = inferHandPropsFromBible(bible)
  const front3dPoseBase64 = renderAnchorMannequinProxyBase64({
    direction: 'S',
    perspective: effectivePerspective,
    size: 384,
    rightProp: handProps.rightProp,
    leftProp: handProps.leftProp,
  })

  const styleBlock = activeStylePack
    ? buildStyleGrammarPromptBlock(activeStylePack, 'character')
    : `STYLE & CAMERA:\n- Visual Theme: ${styleDesc}\n- Perspective: ${perspDesc}\n- ${buildDensityRule(config.spriteSize, renderMode)}`

  const prompt = `Create ONE single full-body ${mediumNoun} standing in a strict 0-degree orthographic front-facing neutral turnaround idle pose, ${DIRECTION_ANGLES_EN.S}.

CHARACTER DESIGN (UNIQUE SUBJECT & LOCAL PALETTE):
- Character: ${bible.englishPrompt}
- Outfit & Back/Side Details: ${bible.outfitDetails}
- Accessories / Gear: ${bible.accessoriesAndWeapons}
- Proportions: ${bible.proportionsNote}
- Locked Character Palette Hex Reference: ${bible.colorPalette.join(', ')}${
    config.palettePreference?.trim()
      ? `\n- Signature Character Color Emphasis: ${config.palettePreference.trim()}`
      : ''
  }

STANDARD TURNAROUND MASTER POSE (CRITICAL — DO NOT DRAW AN ANGLED 3/4 STANCE!):
- Match the EXACT dead-straight 0-degree front-facing body orientation, level horizontal shoulders, level front-facing chest/hips, and symmetrically planted forward-pointing feet shown in the 3D pose proxy mannequin — ZERO 3/4 body twist, ZERO angled hip stance! (So South front view is clearly distinct from SW/SE diagonal views.)
- Keep arms slightly separated from the torso in a clean natural A-pose idle stance (holding any weapon/gear cleanly in the exact hand shown on the 3D proxy).
- Replace the grey 3D clay mannequin, joints, and placeholder weapon rod 100% with the finished character and real detailed weapon/gear in the target art style — ZERO grey clay mannequin parts or dashed lines in the output!

${styleBlock}
- Framing: Centered horizontally, feet resting near 84% down from the top edge, head clear of top edge with comfortable padding (~14% margin all around). Full body visible from head to boots.

${buildTransparentBackgroundRules(renderMode)}
${buildMasterEntryRulesPromptBlock()}
- ORIGINALITY LOCK: Create a strictly original game character design with zero recognizable commercial anime/game/film IP characters or trademarked logos.
- Avoid: ${bible.negativeConstraints}${activeStylePack ? (() => { const avoid = summarizeStylePackAvoidEn(activeStylePack, 'character'); return avoid ? `, ${avoid}` : '' })() : ''}, angled 3/4 torso twist, grey clay mannequin, placeholder stick, multiple characters, cropped feet, cropped head, grid lines.`

  // Ordered multi-image role binding for Nano Banana 3 (supports up to 14 refs cleanly):
  // [Optional Style-Only Anchor] -> [Optional User Character Inspiration] -> [3D Front Pose Proxy]
  const input: Array<Record<string, unknown>> = []
  const imageRoleNotes: string[] = []

  if (activeStylePack && styleContext?.anchorDataUrl) {
    const rawStyleRef = parseDataUrl(styleContext.anchorDataUrl)
    const styleRef = await compactReferencePngBase64(rawStyleRef.data, rawStyleRef.mime_type, 512)
    input.push({ type: 'image', data: styleRef.data, mime_type: styleRef.mime_type })
    imageRoleNotes.push(buildStyleOnlyReferenceInstruction(input.length, activeStylePack, 'character'))
  }

  if (config.referenceImageDataUrl) {
    const rawRef = parseDataUrl(config.referenceImageDataUrl)
    const ref = await compactReferencePngBase64(rawRef.data, rawRef.mime_type, 1024)
    input.push({ type: 'image', data: ref.data, mime_type: ref.mime_type })
    imageRoleNotes.push(
      options?.identityRefRole === 'portrait'
        ? `Image ${input.length} is this character's APPROVED PORTRAIT ILLUSTRATION (STRICT CHARACTER IDENTITY REFERENCE): Translate THIS EXACT PERSON into a full-body 0-degree front-facing in-game game sprite in the locked game art style (matching hairstyle, eye/hair colors, outfit design, palette, and signature weapon/accessories 100%, while adapting strictly to the game's sprite proportion & render craft).`
        : `Image ${input.length} is the visual character inspiration (preserve this character's identity, costume, hairstyle, and local colors while rendering strictly in the locked game art style).`
    )
  }

  if (front3dPoseBase64) {
    input.push({ type: 'image', data: front3dPoseBase64, mime_type: 'image/png' })
    imageRoleNotes.push(
      `Image ${input.length} is the strict 0-degree orthographic front turnaround 3D pose mannequin (copy ONLY its straight-on flat-shoulder symmetric facing angle, arm clearance, hand-prop placement, and vertical framing — replace the grey mannequin 100% with the finished character!).`
    )
  }

  input.push({
    type: 'text',
    text: imageRoleNotes.length > 0 ? `${imageRoleNotes.join('\n')}\n\n${prompt}` : prompt,
  })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      generation_config: { thinking_level: getNb3ThinkingLevel('character_master') },
      response_format: transparentImageResponseFormat(settings.imageSize, '1:1'),
    },
    { label: 'character:master', callLabel: 'master-image', background: true }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('模型未返回图像数据，请检查提示词或重试。')
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    bible,
    chromaHex,
    estimatedCostUsd: estimateImageCostUsd(settings.imageSize),
  }
}

/**
 * Generate a character illustration portrait (`full_body` / `bust` / `expression`).
 * - Respects StylePack `portrait` category grammar (including pixel game + `hd_illustration` dual route).
 * - Automatically accepts an existing `master` sprite or `full_body` portrait as CHARACTER IDENTITY REFERENCE
 *   so 立绘 and 定妆 stay 100% the same character.
 */
export async function generateCharacterPortrait(params: {
  prompt: string
  bible: CharacterBible | null
  kind: CharacterPortraitKind
  label: string
  palettePreference?: string
  styleContext?: StylePackGenerationContext | null
  portraitStyleAnchorDataUrl?: string | null
  identityRefDataUrl?: string | null
  identityRefRole?: 'master' | 'portrait' | 'upload'
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  const {
    prompt: userPrompt,
    bible,
    kind,
    label,
    palettePreference,
    styleContext,
    portraitStyleAnchorDataUrl,
    identityRefDataUrl,
    identityRefRole,
    settings,
    signal,
    callLabel,
  } = params
  const activeStylePack = styleContext?.pack || null
  const isHdIllustrationPortrait =
    !activeStylePack ||
    activeStylePack.techSpecs.artRoute === 'hd_2d' ||
    activeStylePack.techSpecs.portraitRoute === 'hd_illustration'
  const effectiveRenderMode: SourceRenderMode = isHdIllustrationPortrait
    ? 'hd_2d_art'
    : activeStylePack.techSpecs.sourceRenderMode

  const styleBlock = activeStylePack
    ? buildStyleGrammarPromptBlock(activeStylePack, 'portrait')
    : `PORTRAIT STYLE:\n- High-resolution commercial 2D game character illustration with crisp expressive eyes, clean linework, and cohesive lighting.`

  const framingBrief =
    kind === 'full_body'
      ? `COMPOSITION & FRAMING (FULL-BODY PORTRAIT):
- Full-body vertical character illustration (3:4 portrait aspect) standing in a poised, expressive three-quarter hero stance showcasing silhouette, outfit layers, accessories, weapon, and boots from head to toe with ~8% breathing margin around all edges.`
      : kind === 'bust'
        ? `COMPOSITION & FRAMING (WAIST-UP DIALOGUE BUST PORTRAIT):
- Clean waist-up / chest-up dialogue portrait centered in a 1:1 canvas focusing on expressive eyes, hairstyle framing, collar/shoulder outfit details, and signature accessories, with generous upper headroom and clean lower waist fade/cutoff.`
        : `COMPOSITION & FRAMING (DIALOGUE EXPRESSION PORTRAIT — "${label}"):
- Clean waist-up / chest-up expression portrait centered in a 1:1 canvas vividly conveying the requested facial expression ("${label}") while keeping identical character identity, hair framing, collar/shoulder outfit, lighting, and camera scale.`

  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  const styleRefUrl = portraitStyleAnchorDataUrl || styleContext?.anchorDataUrl || null
  if (activeStylePack && styleRefUrl) {
    const rawStyle = parseDataUrl(styleRefUrl)
    const compact = await compactReferencePngBase64(rawStyle.data, rawStyle.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, activeStylePack, 'portrait'))
  }

  if (identityRefDataUrl) {
    const rawId = parseDataUrl(identityRefDataUrl)
    const compact = await compactReferencePngBase64(rawId.data, rawId.mime_type, 1024)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    if (identityRefRole === 'master') {
      roleNotes.push(
        `Image ${input.length} is this character's APPROVED IN-GAME MASTER SPRITE (STRICT CHARACTER IDENTITY REFERENCE): Draw THIS EXACT SAME CHARACTER upgraded into a refined game portrait illustration — strictly preserving face, eye color, hairstyle/hair color, outfit structure, colors, accessories, and weapon! Do NOT copy the stiff 0-degree game-sprite pose; give them a natural expressive portrait pose${isHdIllustrationPortrait ? ' in crisp high-resolution 2D illustration craft (NO pixel blocks)' : ''}.`
      )
    } else if (identityRefRole === 'portrait') {
      roleNotes.push(
        `Image ${input.length} is this character's APPROVED FULL-BODY PORTRAIT (STRICT CHARACTER IDENTITY REFERENCE): Keep 100% identical face, eyes, hairstyle, hair color, outfit collar/shoulders, palette, and rendering style while rendering ONLY the requested ${kind === 'expression' ? `facial expression ("${label}")` : 'waist-up bust framing'}.`
      )
    } else {
      roleNotes.push(
        `Image ${input.length} is the user's visual character reference (preserve this character's face, hairstyle, outfit, and colors faithfully).`
      )
    }
  }

  const charDetailsBlock = bible
    ? `CHARACTER DESIGN BIBLE (LOCKED IDENTITY):
- Name: ${bible.name}
- Concept: ${bible.englishPrompt}
- Outfit Details: ${bible.outfitDetails}
- Accessories / Weapons: ${bible.accessoriesAndWeapons}
- Color Palette: ${bible.colorPalette.join(', ')}${
        palettePreference?.trim() ? `\n- Signature Palette Note: ${palettePreference.trim()}` : ''
      }`
    : `CHARACTER CONCEPT:\n- ${userPrompt.trim()}${
        palettePreference?.trim() ? `\n- Signature Palette Note: ${palettePreference.trim()}` : ''
      }`

  const avoidExtra = activeStylePack ? summarizeStylePackAvoidEn(activeStylePack, 'portrait') : ''
  const fullPrompt = `${roleNotes.length > 0 ? `REFERENCE IMAGE ROLES:\n${roleNotes.join('\n')}\n\n` : ''}Create ONE commercial-quality game character portrait illustration (${label}).

${charDetailsBlock}

PORTRAIT BRIEF / EXPRESSION DIRECTION:
- ${userPrompt.trim()}

${framingBrief}

${styleBlock}

${buildTransparentBackgroundRules(effectiveRenderMode)}
- ORIGINALITY LOCK: Strictly original character design, ZERO text, ZERO dialogue boxes, ZERO frames, ZERO watermarks.
- Avoid: ${bible?.negativeConstraints || 'ground shadow, borders, text, speech bubbles'}${avoidExtra ? `, ${avoidExtra}` : ''}, cropped top of head, multiple characters.`

  input.push({ type: 'text', text: fullPrompt })

  const aspectRatio: '1:1' | '3:4' = kind === 'full_body' ? '3:4' : '1:1'
  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      generation_config: { thinking_level: getNb3ThinkingLevel('character_portrait') },
      response_format: transparentImageResponseFormat(settings.imageSize, aspectRatio),
    },
    {
      label: `character:portrait:${kind}`,
      callLabel: callLabel ?? `portrait-${kind}`,
      background: true,
      signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`生成角色立绘（${label}）失败：模型未返回图像。`)
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(settings.imageSize),
  }
}

export async function editMaster(params: {
  previousInteractionId?: string
  currentMasterDataUrl: string
  editInstruction: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
  maskDataUrl?: string | null
  markupDataUrl?: string | null
  skipLocalizedPatch?: boolean
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  const {
    previousInteractionId,
    currentMasterDataUrl,
    editInstruction,
    settings,
    maskDataUrl,
    markupDataUrl,
  } = params

  const hasMask = Boolean(maskDataUrl)
  const hasMarkup = !hasMask && Boolean(markupDataUrl)

  const textPrompt = hasMask
    ? `HARD MASK LOCALIZED EDIT TASK:
- Image 1 is the current 2D game character sprite to edit.
- Image 2 is a strict binary edit mask: WHITE marks the ONLY editable region; BLACK marks pixels that MUST remain 100% untouched.
Apply this user edit instruction strictly inside the WHITE region of Image 2: "${editInstruction}".
Keep everything in the BLACK region 100% identical in pose, colors, lighting, proportions, framing, and 100% NATIVE TRANSPARENT alpha background with NO floor shadow, NO fake checkerboard, and NO borders.`
    : hasMarkup
      ? `VISUAL MARKUP LOCALIZED EDIT TASK:
- Image 1 is the CLEAN original 2D game character sprite.
- Image 2 is the SAME sprite with red circles, arrows, scribbles, or numbered annotations showing the EXACT region(s) to modify.
Follow the red visual markups on Image 2 and apply this user edit instruction to Image 1: "${editInstruction}".
Keep all unmarked areas identical in pose, colors, proportions, framing, and 100% NATIVE TRANSPARENT alpha background. STRICTLY ZERO red marker strokes, circles, arrows, or numbers left in the output image!`
      : `Modify the 2D game character sprite according to this user edit instruction: "${editInstruction}".
Keep the exact same pose (facing straight forward South), camera perspective, art rendering style, proportions, framing, and 100% NATIVE TRANSPARENT alpha background with NO floor shadow, NO fake checkerboard, and NO borders.`

  const format = transparentImageResponseFormat(settings.imageSize, '1:1')
  const buildImageInput = async () => {
    const parsed = parseDataUrl(currentMasterDataUrl)
    const imgPart =
      parsed.data.length > 4_000_000
        ? await compactReferencePngBase64(parsed.data, parsed.mime_type, 1024)
        : parsed
    const parts: Array<Record<string, unknown>> = [
      { type: 'image', data: imgPart.data, mime_type: imgPart.mime_type },
    ]
    if (hasMask && maskDataUrl) {
      const parsedMask = parseDataUrl(maskDataUrl)
      const maskPart = await compactReferencePngBase64(parsedMask.data, parsedMask.mime_type, 1024)
      parts.push({ type: 'image', data: maskPart.data, mime_type: maskPart.mime_type })
    } else if (hasMarkup && markupDataUrl) {
      const parsedMarkup = parseDataUrl(markupDataUrl)
      const markupPart = await compactReferencePngBase64(parsedMarkup.data, parsedMarkup.mime_type, 1024)
      parts.push({ type: 'image', data: markupPart.data, mime_type: markupPart.mime_type })
    }
    parts.push({ type: 'text', text: textPrompt })
    return toUserInput(parts) as never
  }

  const editThinking = getNb3ThinkingLevel(hasMask || hasMarkup ? 'character_master' : 'quick_edit')
  let interaction: unknown
  if (previousInteractionId && !hasMask && !hasMarkup) {
    try {
      interaction = await callGemini(
        {
          model: IMAGE_MODEL,
          previous_interaction_id: previousInteractionId,
          input: textPrompt,
          generation_config: { thinking_level: editThinking },
          response_format: format,
        },
        { label: 'character:edit-master', callLabel: 'edit-master', background: true }
      )
    } catch (err) {
      // Never duplicate API calls on 429/quota, open circuit, or cancellation;
      // only fall back to stateless image input when previous_interaction_id itself is expired/invalid.
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase()
      const canFallbackStateless =
        !isAbortError(err) &&
        !isGeminiQuotaOrCapacityError(err) &&
        !isGeminiCircuitOpenError(err) &&
        (msg.includes('previous_interaction') ||
          msg.includes('not found') ||
          msg.includes('404') ||
          msg.includes('expired') ||
          msg.includes('invalid_argument'))
      if (!canFallbackStateless) {
        throw err
      }
      interaction = await callGemini(
        {
          model: IMAGE_MODEL,
          input: await buildImageInput(),
          generation_config: { thinking_level: editThinking },
          response_format: format,
        },
        {
          label: 'character:edit-master-fallback',
          callLabel: 'edit-master-fallback',
          background: true,
        }
      )
    }
  } else {
    interaction = await callGemini(
      {
        model: IMAGE_MODEL,
        input: await buildImageInput(),
        generation_config: { thinking_level: editThinking },
        response_format: format,
      },
      { label: 'character:edit-master', callLabel: 'edit-master', background: true }
    )
  }

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('修改角色定妆图失败：模型未返回图像。')
  }

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  if (!params.skipLocalizedPatch && img.mimeType.toLowerCase().includes('png')) {
    try {
      const origBuf = Buffer.from(parseDataUrl(currentMasterDataUrl).data, 'base64')
      const editBuf = Buffer.from(img.data, 'base64')
      const maskBuf = params.maskDataUrl
        ? Buffer.from(parseDataUrl(params.maskDataUrl).data, 'base64')
        : null
      const patched = applyLocalizedEditPatch({
        originalPngBuffer: origBuf,
        editedPngBuffer: editBuf,
        maskPngBuffer: maskBuf,
        matchBorderColor: true,
      })
      if (patched.applied) {
        finalDataUrl = toDataUrl(patched.compositedPngBuffer.toString('base64'), 'image/png')
      }
    } catch (err) {
      console.warn(
        '[spriteGenerator] Localized edit patch composite failed, falling back to raw output:',
        redactSensitiveText(err instanceof Error ? err.message : String(err))
      )
    }
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: finalDataUrl,
    estimatedCostUsd: estimateImageCostUsd(settings.imageSize),
  }
}

/**
 * Pure prompt builder for VN / RPG facial expression portrait variants (locked lower body via Hard Mask).
 */
export function buildCharacterExpressionPrompt(params: {
  expressionLabel: string
  expressionPrompt: string
  bible?: CharacterBible | null
}): string {
  const charName = params.bible?.name ? ` for "${params.bible.name}"` : ''
  return `CHARACTER FACIAL EXPRESSION VARIANT TASK (HARD-MASKED HEAD ONLY):
- Image 1 is the approved 2D game character portrait${charName}.
- Image 2 is a strict binary Hard Mask: WHITE covers ONLY the head/face area; BLACK locks the entire body, armor/clothing, hands, weapon, legs, and framing 100% UNTOUCHED.

TARGET FACIAL EXPRESSION (${params.expressionLabel.trim()}):
- ${params.expressionPrompt.trim()}

EXPRESSION CONSISTENCY RULES:
1. Change ONLY the facial features (eyes, eyebrows, mouth, subtle cheek blush/expression lines) inside the WHITE region of Image 2 to unmistakably convey "${params.expressionLabel.trim()}".
2. Keep the exact same character identity, hair silhouette, art style, line weight, skin tone, lighting angle, head tilt, and proportions as Image 1.
3. Keep EVERYTHING in the BLACK region of Image 2 (torso, armor, cloak, hands, weapon, legs, boots, pose) 100% pixel-identical to Image 1 with ZERO color/exposure shift.
4. Keep a 100% pure native transparent RGBA background with ZERO cast shadow, ZERO borders, ZERO text or speech bubbles.`
}

/**
 * Pure prompt builder for Faction / Enemy Palette-Swap variants (100% silhouette & pose preservation).
 */
export function buildCharacterPaletteSwapPrompt(params: {
  paletteLabel: string
  palettePrompt: string
  bible?: CharacterBible | null
}): string {
  const charName = params.bible?.name ? ` for "${params.bible.name}"` : ''
  return `CHARACTER FACTION PALETTE-SWAP / RESKIN TASK:
- Image 1 is the approved 2D game character master sprite${charName}.

TARGET FACTION COLOR PALETTE (${params.paletteLabel.trim()}):
- ${params.palettePrompt.trim()}

STRICT SILHOUETTE & POSE LOCK RULES:
1. Keep the EXACT same silhouette, standing pose, head/body proportions, camera angle, framing position, facial expression, line art, and shading structure as Image 1 so this skin drops directly into the same character rig or NPC enemy tier with ZERO jitter.
2. Recolor the character's armor, clothing, trim, cape, and weapon accents cohesively to the requested "${params.paletteLabel.trim()}" palette with balanced light-to-shadow value hierarchy and hue-shifted shading matching Image 1's art craft.
3. Keep skin tone natural unless the prompt explicitly asks to change skin tone.
4. Keep a 100% pure native transparent RGBA background with ZERO floor shadow, ZERO checkerboard, ZERO borders, and ZERO text.`
}

/**
 * Generate a head-only VN / RPG facial expression variant with automatic pure-Node upper-head Hard Mask
 * compositing so 100% of body/outfit/weapon pixels below the neck remain bit-identical (`untouchedMeanDiff === 0`).
 */
export async function generateCharacterExpressionVariant(params: {
  masterDataUrl: string
  expressionLabel: string
  expressionPrompt: string
  bible?: CharacterBible | null
  settings: ModelSettings
  isPixelStyle?: boolean
  headRatio?: number
}): Promise<{
  interactionId: string
  imageDataUrl: string
  cutY: number
  untouchedMeanDiff: number
  estimatedCostUsd: number
}> {
  const raw = parseDataUrl(params.masterDataUrl)
  const origBuf = Buffer.from(raw.data, 'base64')
  const { maskPngBuffer, cutY } = buildUpperHeadLockMaskPng(origBuf, params.headRatio ?? 0.44)

  const compactMaster =
    raw.data.length > 4_000_000
      ? await compactReferencePngBase64(raw.data, raw.mime_type, 1024)
      : raw
  const compactMask = await compactReferencePngBase64(maskPngBuffer.toString('base64'), 'image/png', 1024)
  const prompt = buildCharacterExpressionPrompt({
    expressionLabel: params.expressionLabel,
    expressionPrompt: params.expressionPrompt,
    bible: params.bible,
  })

  const imageSize = params.settings.imageSize || '1K'
  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput([
        { type: 'image', data: compactMaster.data, mime_type: compactMaster.mime_type },
        { type: 'image', data: compactMask.data, mime_type: compactMask.mime_type },
        { type: 'text', text: prompt },
      ]),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('expression_variant') },
      response_format: transparentImageResponseFormat(imageSize, '1:1'),
    },
    {
      label: `character:expression:${params.expressionLabel}`,
      callLabel: 'variant-expression',
      background: true,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`生成角色表情「${params.expressionLabel}」失败：模型未返回图像。`)
  }

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  let untouchedMeanDiff = 0
  if (img.mimeType.toLowerCase().includes('png')) {
    try {
      const patched = applyLocalizedEditPatch({
        originalPngBuffer: origBuf,
        editedPngBuffer: Buffer.from(img.data, 'base64'),
        maskPngBuffer,
        featherPx: params.isPixelStyle ? 0 : 4,
        matchBorderColor: true,
      })
      if (patched.applied) {
        finalDataUrl = toDataUrl(patched.compositedPngBuffer.toString('base64'), 'image/png')
        untouchedMeanDiff = patched.untouchedMeanDiff
      }
    } catch (err) {
      console.warn(
        '[spriteGenerator] Master edit patch composite failed, using raw model output:',
        redactSensitiveText(err instanceof Error ? err.message : String(err))
      )
    }
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: finalDataUrl,
    cutY,
    untouchedMeanDiff,
    estimatedCostUsd: estimateImageCostUsd(imageSize),
  }
}

/**
 * Generate a faction / tier palette-swap variant preserving exact character silhouette, pose, and craft.
 */
export async function generateCharacterPaletteSwap(params: {
  masterDataUrl: string
  paletteLabel: string
  palettePrompt: string
  bible?: CharacterBible | null
  settings: ModelSettings
}): Promise<{
  interactionId: string
  imageDataUrl: string
  estimatedCostUsd: number
}> {
  const raw = parseDataUrl(params.masterDataUrl)
  const compactMaster =
    raw.data.length > 4_000_000
      ? await compactReferencePngBase64(raw.data, raw.mime_type, 1024)
      : raw
  const prompt = buildCharacterPaletteSwapPrompt({
    paletteLabel: params.paletteLabel,
    palettePrompt: params.palettePrompt,
    bible: params.bible,
  })

  const imageSize = params.settings.imageSize || '1K'
  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput([
        { type: 'image', data: compactMaster.data, mime_type: compactMaster.mime_type },
        { type: 'text', text: prompt },
      ]),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('palette_swap') },
      response_format: transparentImageResponseFormat(imageSize, '1:1'),
    },
    {
      label: `character:palette-swap:${params.paletteLabel}`,
      callLabel: 'variant-palette-swap',
      background: true,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`生成阵营换皮「${params.paletteLabel}」失败：模型未返回图像。`)
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(imageSize),
  }
}

/**
 * Pure two-wave planner for hierarchical multi-view anchor generation.
 * Ensures pure back view (`N`) is synthesized in Wave 1 before any back-diagonal / side view
 * (`NW`, `NE`, `E`, `W`, `SE`, `SW`), so Wave 2 always receives BOTH Front (`S`) AND Back (`N`)
 * visual references with zero extra API calls.
 */
export function planAnchorWaves(params: {
  directionMode: CharacterConfig['directionMode']
  targetDirections?: Direction8[]
  existingAnchors?: Partial<Record<Direction8, string>>
}): {
  allowedDirections: Direction8[]
  wave1: Direction8[]
  wave2: Direction8[]
  reusesExistingBack: boolean
} {
  const allowedDirections: Direction8[] =
    params.directionMode === 'mirror_5'
      ? ['SE', 'E', 'NE', 'N']
      : ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW']

  const allowedSet = new Set<Direction8>(allowedDirections)
  const requested =
    Array.isArray(params.targetDirections) && params.targetDirections.length > 0
      ? params.targetDirections.filter((d) => d !== 'S' && allowedSet.has(d))
      : allowedDirections.filter((d) => d !== 'S')

  // Deduplicate preserving order
  const uniqueTargets = Array.from(new Set<Direction8>(requested))
  if (uniqueTargets.includes('N')) {
    return {
      allowedDirections,
      wave1: ['N'],
      wave2: uniqueTargets.filter((d) => d !== 'N'),
      reusesExistingBack: false,
    }
  }
  return {
    allowedDirections,
    wave1: [],
    wave2: uniqueTargets,
    reusesExistingBack: Boolean(params.existingAnchors?.N),
  }
}

/**
 * Universal dorsal/back-layering & multi-view consistency rules for ANY character archetype
 * (capes, cloaks, coats, robes, backpacks, quivers, wings, scabbards, long hair, armor backplates).
 */
export function buildBackAndMultiViewGuidance(
  direction: Direction8,
  bible: CharacterBible,
  hasBackRef: boolean
): string {
  const backSpec = bible.backDesign?.trim() || bible.outfitDetails
  if (direction === 'N') {
    return `UNIVERSAL BACK-VIEW INTEGRITY (PURE 180° DORSAL ANATOMY — ZERO FRONT BLEED-THROUGH!):
- This is the pure 180-degree BACK view facing straight away from the camera.
- NEVER copy front-only torso elements onto the back (NO face/eyes, NO front chestplate emblem, NO front belt buckle, NO front hip/groin apron!).
- RESPECT TRUE 3D OUTER-TO-INNER BACK LAYERING: Render the character's back design (${backSpec}) continuously and physically coherently from neck/shoulders down to boots. If the character wears an outer back garment (cape, cloak, mantle, coat, robe, hood) or back-mounted gear (backpack, quiver, wings, scabbard, long hair/ponytail), drape that outer layer continuously across the back in one cohesive piece down to its true full hem length — NEVER artificially crop, cut off, or split an outer garment mid-waist just to expose front-facing waist/skirt armor seen in Image 1!`
  }
  if (!hasBackRef) {
    return `BACK/SIDE CONTINUITY: Keep back hair, outer garments, and back-mounted gear strictly consistent with (${backSpec}).`
  }
  if (direction === 'NE' || direction === 'NW') {
    return `DUAL-VIEW BACK LOCK (CRITICAL — COPY IMAGE 2'S EXACT BACK DESIGN VERBATIM!):
- Image 2 is the APPROVED 180-degree back-view (N) anchor of this exact character.
- Copy Image 2's EXACT back structure rotated to this 135-degree back-diagonal angle: exact outer garment drape, continuity, width, slit/split pattern, trim, and full hem length (e.g., if Image 2 shows one continuous draped cape/cloak/coat, draw THAT EXACT continuous drape — NEVER break it into ribbons or invent a different back cut!), exact back hairstyle/ponytail placement, and exact back-mounted gear (${backSpec}).
- Use Image 1 (front S) for visible profile face edge, front armor trim, and held weapon design.`
  }
  if (direction === 'E' || direction === 'W') {
    return `3-VIEW FRONT-TO-BACK PROFILE BRIDGE (CRITICAL!):
- Bridge Image 1 (approved front S) and Image 2 (approved back N) smoothly into ONE physically solid 90-degree side profile: front face/chest/weapon match Image 1; rear silhouette, outer back garment attachment/length/sweep, back hair, and any back-mounted gear match Image 2 (${backSpec}).`
  }
  return `FRONT-DIAGONAL WITH BACK-SILHOUETTE LOCK:
- Match Image 1 (approved front S) for all front-facing features, face, chest, and weapon; match Image 2 (approved back N) for any rear elements peeking behind the shoulders, waist, or legs (outer cloak/coat hem, long hair tail, wings, backpack edge: ${backSpec}).`
}

/**
 * Universal 3D anatomical-chirality projection rule for ANY character (weapons, shields, eye-patches,
 * single pauldrons, hair sweeps/ponytails, scars, prosthetics, asymmetrical capes).
 * Maps the character's OWN anatomical right/left sides (verified on front-view Image 1) to exact
 * 2D screen side AND camera depth layer at any of the 8 compass angles, matching the AMBER (right)
 * vs DARK SLATE (left) color-coded mannequin in `renderAnchorGuideBase64`.
 */
export function buildAnatomicalSideProjectionRule(
  direction: Direction8,
  bible: CharacterBible,
  guideImageLabel = 'Image 2'
): string {
  const rightDesc = bible.characterRightSide?.trim()
  const leftDesc = bible.characterLeftSide?.trim()
  const gearFallback =
    bible.accessoriesAndWeapons && bible.accessoriesAndWeapons !== 'None'
      ? bible.accessoriesAndWeapons
      : ''

  const sideInventory =
    rightDesc || leftDesc
      ? `LOCKED ANATOMICAL SIDES (verified from front-view Image 1 — DO NOT SWAP LEFT & RIGHT!):
  * CHARACTER'S OWN RIGHT SIDE (= VIEWER'S LEFT half in Image 1, coded BRIGHT AMBER in ${guideImageLabel}): ${rightDesc || 'matches viewer-left half of Image 1'}
  * CHARACTER'S OWN LEFT SIDE (= VIEWER'S RIGHT half in Image 1, coded DARK BLUE-SLATE in ${guideImageLabel}): ${leftDesc || 'matches viewer-right half of Image 1'}`
      : `LOCKED ANATOMICAL SIDES (derived from front-view Image 1 — DO NOT SWAP LEFT & RIGHT!):
  * CHARACTER'S OWN RIGHT SIDE (= VIEWER'S LEFT half in Image 1, coded BRIGHT AMBER in ${guideImageLabel})
  * CHARACTER'S OWN LEFT SIDE (= VIEWER'S RIGHT half in Image 1, coded DARK BLUE-SLATE in ${guideImageLabel})${gearFallback ? `\n  * Gear reference: ${gearFallback}` : ''}`

  const rightIsExplicitlyEmpty = Boolean(
    rightDesc &&
      (/\bright\s+(?:hand|arm|gauntlet)\b[^.;]*\b(empty|free|unarmed|nothing|none)\b/i.test(
        rightDesc
      ) ||
        /\b(empty|free|unarmed)\b[^.;]*\bright\s+(?:hand|arm|gauntlet)\b/i.test(rightDesc))
  )
  const leftIsExplicitlyEmpty = Boolean(
    leftDesc &&
      (/\bleft\s+(?:hand|arm|gauntlet)\b[^.;]*\b(empty|free|unarmed|nothing|none)\b/i.test(
        leftDesc
      ) ||
        /\b(empty|free|unarmed)\b[^.;]*\bleft\s+(?:hand|arm|gauntlet)\b/i.test(leftDesc))
  )

  const eSideRule = rightIsExplicitlyEmpty
    ? `PURE RIGHT PROFILE ANATOMY (E, facing viewer's RIGHT): The visible foreground shoulder & arm closest to the camera IS the character's OWN ANATOMICAL RIGHT ARM (AMBER in ${guideImageLabel}) — keep this foreground arm empty/relaxed matching characterRightSide (${rightDesc}). The character's OWN LEFT ARM (${leftDesc || 'characterLeftSide'}) is on the far side behind the chest.`
    : `PURE RIGHT PROFILE ANATOMY (E, facing viewer's RIGHT — SINGLE FOREGROUND ARM COMPOSITION!): The visible foreground shoulder & arm closest to the camera IS the character's OWN ANATOMICAL RIGHT ARM (the 90-degree forward-bent BRIGHT AMBER arm in ${guideImageLabel}). Follow ${guideImageLabel}'s EXACT single-arm silhouette: bend THAT visible foreground right arm 90 degrees forward at the elbow across the front of the waist/chest so THIS foreground right gauntlet directly holds/carries [${rightDesc || gearFallback || 'characterRightSide'}] out in front of her! There is ZERO arm hanging down at her hip — the single visible near arm bends forward to grip! ${leftIsExplicitlyEmpty ? `Her empty left arm (${leftDesc}) is completely hidden behind the far side of her chest and torso.` : `Her far-side left arm (${leftDesc || 'characterLeftSide'}) stays behind the far side of her torso.`}`

  const wSideRule = leftIsExplicitlyEmpty
    ? `PURE LEFT PROFILE ANATOMY (W, facing viewer's LEFT): The visible foreground shoulder & arm closest to the camera IS the character's OWN ANATOMICAL LEFT ARM (DARK BLUE-SLATE foreground arm in ${guideImageLabel}) — keep this foreground left arm relaxed/empty at her side matching characterLeftSide (${leftDesc}). Her OWN RIGHT ARM (${rightDesc || gearFallback || 'characterRightSide'}) is on the far side behind the chest, extending cleanly from behind the far side of her torso.`
    : `PURE LEFT PROFILE ANATOMY (W, facing viewer's LEFT — SINGLE FOREGROUND ARM COMPOSITION!): The visible foreground shoulder & arm closest to the camera IS the character's OWN ANATOMICAL LEFT ARM (the 90-degree forward-bent DARK BLUE-SLATE arm in ${guideImageLabel}). Bend THAT visible foreground left arm 90 degrees forward at the elbow so THIS foreground left gauntlet directly holds/carries [${leftDesc || 'characterLeftSide'}] in the foreground! ${rightIsExplicitlyEmpty ? `Her empty right arm (${rightDesc}) stays hidden behind the far side of her torso.` : `Her far-side right arm (${rightDesc || gearFallback || 'characterRightSide'}) stays on the far side behind the torso.`}`

  const projectionByDir: Record<Direction8, string> = {
    S: 'At S (front): place the character\'s RIGHT side (AMBER) on VIEWER\'S LEFT, and LEFT side (SLATE) on VIEWER\'S RIGHT.',
    SE: 'At SE (front-right 3/4): place the character\'s RIGHT side (AMBER) on VIEWER\'S LEFT in the FOREGROUND (closer to camera), and LEFT side (SLATE) on VIEWER\'S RIGHT slightly recessed.',
    E: eSideRule,
    NE: `At NE (back-right 3/4): the character turned away toward upper-right — place the character's OWN RIGHT SIDE (AMBER in ${guideImageLabel}) on VIEWER'S RIGHT in the FOREGROUND (closer to camera), and LEFT side (SLATE in ${guideImageLabel}) on VIEWER'S LEFT in the background behind the torso/garment.`,
    N: `CRITICAL BACK-VIEW CHIRALITY AT N (pure facing AWAY): because the character turned 180° away from the viewer, screen left and right REVERSE relative to Image 1! Place the character's OWN RIGHT SIDE (AMBER in ${guideImageLabel}) strictly on VIEWER'S RIGHT, and the character's OWN LEFT SIDE (SLATE in ${guideImageLabel}) strictly on VIEWER'S LEFT!`,
    NW: `CRITICAL BACK-LEFT CHIRALITY AT NW (facing AWAY toward upper-left): because the character turned 135° away from the viewer, screen left and right REVERSE relative to Image 1! The character's OWN RIGHT SIDE (BRIGHT AMBER in ${guideImageLabel}) MUST rotate onto VIEWER'S RIGHT (the far/right side of the torso — NEVER leave right-side weapons/items on the viewer's left like Image 1!), while the character's OWN LEFT SIDE (DARK SLATE in ${guideImageLabel}) is on VIEWER'S LEFT in the FOREGROUND closest to the camera!`,
    W: wSideRule,
    SW: `At SW (front-left 3/4): place the character's OWN LEFT SIDE (SLATE in ${guideImageLabel}) on VIEWER'S RIGHT in the FOREGROUND (closer to camera), and the character's OWN RIGHT SIDE (AMBER in ${guideImageLabel}) on VIEWER'S LEFT on the leading far side.`,
  }

  return `${sideInventory}\n- 3D ANGLE PROJECTION (${direction}): ${projectionByDir[direction]}`
}

/**
 * Generate or regenerate a single standing direction anchor (dedicated 1:1 canvas) guided by our
 * true 3D skinned clay mannequin turnaround proxy with hand-bone-locked 3D placeholder props,
 * and optional approved back-view (`N`) anchor for universal front+back multi-view consistency.
 */
export async function generateSingleDirectionAnchor(params: {
  masterDataUrl: string
  backAnchorDataUrl?: string | null
  direction: Direction8
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
  stylePack?: StylePack | null
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  const { masterDataUrl, backAnchorDataUrl, direction, config, bible, settings, stylePack } = params
  const rawMaster = parseDataUrl(masterDataUrl)
  const master = await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
  const useBackRef = Boolean(backAnchorDataUrl && direction !== 'S' && direction !== 'N')
  const backCompact =
    useBackRef && backAnchorDataUrl
      ? await (async () => {
          const parsed = parseDataUrl(backAnchorDataUrl)
          return compactReferencePngBase64(parsed.data, parsed.mime_type, 512)
        })()
      : null

  const handProps = inferHandPropsFromBible(bible)
  const proxy3dBase64 = renderAnchorMannequinProxyBase64({
    direction,
    perspective: config.perspective,
    size: 384,
    rightProp: handProps.rightProp,
    leftProp: handProps.leftProp,
  })
  const dirGuideBase64 = proxy3dBase64 || renderAnchorGuideBase64([direction])
  const used3dProxy = Boolean(proxy3dBase64)
  const renderMode: SourceRenderMode = config.sourceRenderMode || 'native_pixel'
  const singleNoun = getMediumNoun(renderMode)
  const guideImgLabel = backCompact ? 'Image 3' : 'Image 2'
  const chiralityRule = buildAnatomicalSideProjectionRule(direction, bible, guideImgLabel)
  const backAndMultiViewRule = buildBackAndMultiViewGuidance(direction, bible, Boolean(backCompact))

  const guideInstruction = used3dProxy
    ? `- ${guideImgLabel}: TRUE 3D STUDIO CLAY PROXY MANNEQUIN already rotated to the exact target camera angle (${direction}) and already holding a 3D placeholder weapon/prop bound to the EXACT anatomically correct hand!
  * FOLLOW ${guideImgLabel}'S 3D POSE, FACING ANGLE, ARM BEND, AND WEAPON-HOLDING HAND PIXEL-FOR-PIXEL!
  * If ${guideImgLabel} shows the foreground arm bent forward gripping the 3D placeholder pole/item directly in front of the torso (with zero hanging arm at the hip), you MUST draw THAT EXACT foreground arm bent forward gripping the real weapon from Image 1 in the exact same position!
  * Replace the grey 3D clay mannequin, dark joints, dashed guide lines, and plain 3D placeholder stick/block 100% with the finished character and real detailed weapon from Image 1 — ZERO grey clay parts or placeholder sticks left in your output!`
    : `- ${guideImgLabel}: Single-panel 3D facing & anatomical-side blueprint for ${direction}: the cyan arrow shows the exact required facing direction, BRIGHT AMBER limbs mark the character's OWN ANATOMICAL RIGHT side (= viewer's LEFT in Image 1), and DARK BLUE-SLATE limbs mark the character's OWN ANATOMICAL LEFT side (= viewer's RIGHT in Image 1), drawn in true near-vs-far depth order. Follow BOTH the facing angle AND the AMBER/SLATE anatomical side placement STRICTLY — NEVER draw any mannequin, amber/slate dummy limbs, grid box, or arrows in your output!`

  const backRefLine = backCompact
    ? `\n- Image 2: Approved 180-degree Back-facing (North) anchor of this EXACT SAME character — lock all back-side garments, drape/length, back hairstyle, and back-mounted gear strictly to Image 2!`
    : ''

  const prompt = `Redraw ONE single isolated ${singleNoun} matching the exact character identity in Image 1${backCompact ? ' and Image 2' : ''}, re-posed and rotated to match the exact 3D body angle, arm pose, and hand placement of ${guideImgLabel} (${DIRECTION_ANGLES_EN[direction]}).

INPUT IMAGES:
- Image 1: Approved Front-facing (South) Master character reference (copy exact face, hairstyle, armor/outfit, weapon design, rendering style, and locked palette: ${bible.colorPalette.join(', ')}).${backRefLine}
${guideInstruction}

${backAndMultiViewRule}

ANATOMICAL LEFT/RIGHT CONSISTENCY (STRICT 3D ROTATION):
- ${chiralityRule}

CRITICAL CONSISTENCY:
- Draw STRICTLY ONE single character centered in the frame — ZERO duplicate silhouettes, ZERO ghost afterimages behind the body, ZERO split panels.
- Match Image 1's exact rendering style, height, head-to-body ratio, silhouette, and outfit (${bible.outfitDetails}; back design: ${bible.backDesign || 'consistent with back view'}; gear: ${bible.accessoriesAndWeapons}).
- Keep exact same framing: centered horizontally, feet resting at ~84% from top edge, same scale as Image 1, clean edges over shoulders, collar, garments, and boots (ZERO foggy/blurry color smudges!).${
    stylePack
      ? `\n- Game Style Lock ("${stylePack.name}"): ${summarizeStylePackCraftEn(stylePack, 'character')}`
      : ''
  }
- Perspective: ${getPerspectivePromptText(stylePack?.techSpecs.perspective || config.perspective)}.
- ${buildTransparentBackgroundRules(renderMode)}`

  const inputParts: Array<Record<string, unknown>> = [
    { type: 'image', data: master.data, mime_type: master.mime_type },
  ]
  if (backCompact) {
    inputParts.push({ type: 'image', data: backCompact.data, mime_type: backCompact.mime_type })
  }
  inputParts.push({ type: 'image', data: dirGuideBase64, mime_type: 'image/png' })
  inputParts.push({ type: 'text', text: prompt })

  const anchorSize: GeminiImageSize = settings.batchImageSize ?? settings.imageSize
  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(inputParts),
      generation_config: { thinking_level: getNb3ThinkingLevel('anchor_generation') },
      response_format: transparentImageResponseFormat(anchorSize, '1:1'),
    },
    { label: `character:anchor:${direction}`, callLabel: 'anchor-image', background: true }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`生成 ${direction} 方向锚点失败：模型未返回图像。`)
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(anchorSize),
  }
}

/**
 * Surgical conversational edit on ONE single direction anchor (Step 2 fallback):
 * Keeps the current direction angle & character identity locked to Image 1 (current anchor),
 * Image 2 (South master reference), and optional Image 3 (North back anchor) while applying the fix.
 */
export async function editSingleDirectionAnchor(params: {
  currentAnchorDataUrl: string
  masterDataUrl: string
  backAnchorDataUrl?: string | null
  direction: Direction8
  editInstruction: string
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
  maskDataUrl?: string | null
  markupDataUrl?: string | null
  skipLocalizedPatch?: boolean
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  const {
    currentAnchorDataUrl,
    masterDataUrl,
    backAnchorDataUrl,
    direction,
    editInstruction,
    config,
    bible,
    settings,
    maskDataUrl,
    markupDataUrl,
  } = params
  const rawAnchor = parseDataUrl(currentAnchorDataUrl)
  const anchor = await compactReferencePngBase64(rawAnchor.data, rawAnchor.mime_type, 1024)
  const rawMaster = parseDataUrl(masterDataUrl)
  const master = await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
  const backCompact =
    backAnchorDataUrl && direction !== 'S' && direction !== 'N'
      ? await (async () => {
          const parsed = parseDataUrl(backAnchorDataUrl)
          return compactReferencePngBase64(parsed.data, parsed.mime_type, 512)
        })()
      : null

  const hasMask = Boolean(maskDataUrl)
  const hasMarkup = !hasMask && Boolean(markupDataUrl)
  const inputParts: Array<Record<string, unknown>> = [
    { type: 'image', data: anchor.data, mime_type: anchor.mime_type },
    { type: 'image', data: master.data, mime_type: master.mime_type },
  ]
  if (backCompact) {
    inputParts.push({ type: 'image', data: backCompact.data, mime_type: backCompact.mime_type })
  }
  let guideRoleLine = ''
  if (hasMask && maskDataUrl) {
    const parsedMask = parseDataUrl(maskDataUrl)
    const compactMask = await compactReferencePngBase64(parsedMask.data, parsedMask.mime_type, 1024)
    inputParts.push({ type: 'image', data: compactMask.data, mime_type: compactMask.mime_type })
    guideRoleLine = `\n- Image ${inputParts.length}: STRICT BINARY EDIT MASK (WHITE = the ONLY region allowed to change; BLACK = keep 100% identical to Image 1!).`
  } else if (hasMarkup && markupDataUrl) {
    const parsedMarkup = parseDataUrl(markupDataUrl)
    const compactMarkup = await compactReferencePngBase64(parsedMarkup.data, parsedMarkup.mime_type, 1024)
    inputParts.push({ type: 'image', data: compactMarkup.data, mime_type: compactMarkup.mime_type })
    guideRoleLine = `\n- Image ${inputParts.length}: VISUAL MARKUP GUIDE showing red circles/arrows over Image 1 pointing to the exact area to fix (leave ZERO red marker ink in the output!).`
  }

  const renderMode: SourceRenderMode = config.sourceRenderMode || 'native_pixel'
  const singleNoun = getMediumNoun(renderMode)
  const chiralityRule = buildAnatomicalSideProjectionRule(direction, bible)
  const anchorSize: GeminiImageSize = settings.batchImageSize ?? settings.imageSize

  const prompt = `Edit the ${singleNoun} in Image 1 (${DIRECTION_ANGLES_EN[direction]}) according to this targeted user fix: "${editInstruction}".

INPUT IMAGES:
- Image 1: Current ${direction}-facing direction anchor to modify. Keep its exact camera angle (${direction}), character scale, foot baseline, and clean framing while applying ONLY the requested fix!
- Image 2: Approved front-facing Master reference (keep exact face, armor, weapon design, rendering style, and locked palette: ${bible.colorPalette.join(', ')}).${
    backCompact
      ? '\n- Image 3: Approved 180-degree Back-facing (North) reference — keep all back garments, drape/length, back hair, and back gear consistent with Image 3!'
      : ''
  }${guideRoleLine}

ANATOMICAL CONSISTENCY:
- ${chiralityRule}
- Outfit: ${bible.outfitDetails}; back design: ${bible.backDesign || 'consistent with back view'}; gear: ${bible.accessoriesAndWeapons}.
- ${buildTransparentBackgroundRules(renderMode)}
- ZERO duplicate characters, ZERO text labels, ZERO red markup strokes, ZERO floor shadows.`

  inputParts.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(inputParts),
      generation_config: {
        thinking_level: getNb3ThinkingLevel(hasMask || hasMarkup ? 'anchor_generation' : 'quick_edit'),
      },
      response_format: transparentImageResponseFormat(anchorSize, '1:1'),
    },
    { label: `character:anchor-edit:${direction}`, callLabel: 'edit-anchor', background: true }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`微调 ${direction} 方向锚点失败：模型未返回图像。`)
  }

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  if (!params.skipLocalizedPatch && img.mimeType.toLowerCase().includes('png')) {
    try {
      const origBuf = Buffer.from(parseDataUrl(currentAnchorDataUrl).data, 'base64')
      const editBuf = Buffer.from(img.data, 'base64')
      const maskBuf = params.maskDataUrl
        ? Buffer.from(parseDataUrl(params.maskDataUrl).data, 'base64')
        : null
      const patched = applyLocalizedEditPatch({
        originalPngBuffer: origBuf,
        editedPngBuffer: editBuf,
        maskPngBuffer: maskBuf,
        featherPx: config.sourceRenderMode === 'native_pixel' ? 0 : 4,
        matchBorderColor: true,
      })
      if (patched.applied) {
        finalDataUrl = toDataUrl(patched.compositedPngBuffer.toString('base64'), 'image/png')
      }
    } catch (err) {
      console.warn(
        '[spriteGenerator] Anchor edit patch composite failed, using raw model output:',
        redactSensitiveText(err instanceof Error ? err.message : String(err))
      )
    }
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: finalDataUrl,
    estimatedCostUsd: estimateImageCostUsd(anchorSize),
  }
}

/**
 * Generate a single 1:1 contrastive walk keyframe (Step A or Step B) from the direction anchor.
 * Step B receives Step A as a direct visual reference so the model explicitly swaps opposite legs
 * instead of copy-pasting the same stride (which breaks multi-panel single-shot 4:1 strips).
 */
async function generateContrastiveActionKeyframe(params: {
  anchorDataUrl: string
  stepADataUrl?: string
  direction: Direction8
  phase: 'step_a' | 'step_b'
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
  extraEmphasis?: boolean
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  const {
    anchorDataUrl,
    stepADataUrl,
    direction,
    phase,
    config,
    bible,
    settings,
    extraEmphasis = false,
  } = params

  const rawAnchor = parseDataUrl(anchorDataUrl)
  const anchor = await compactReferencePngBase64(rawAnchor.data, rawAnchor.mime_type, 512)
  const poseGuideBase64 = renderSingleWalkPoseGuideBase64(direction, phase)
  const isFrontOrBack = direction === 'S' || direction === 'N'
  const isBackDiagonal = direction === 'NE' || direction === 'NW'
  const isFrontDiagonal = direction === 'SE' || direction === 'SW'
  const isFacingLeft = direction === 'W' || direction === 'SW' || direction === 'NW'
  const fwdWord = isFacingLeft ? 'LEFT' : 'RIGHT'
  const backWord = isFacingLeft ? 'RIGHT' : 'LEFT'
  const keyframeSize: GeminiImageSize = settings.batchImageSize ?? settings.imageSize

  const renderMode: SourceRenderMode = config.sourceRenderMode || 'native_pixel'
  const keyframeNoun = getMediumNoun(renderMode)

  const inputParts: Array<
    | { type: 'image'; data: string; mime_type: string }
    | { type: 'text'; text: string }
  > = [{ type: 'image', data: anchor.data, mime_type: anchor.mime_type }]

  let prompt: string
  if (phase === 'step_a') {
    inputParts.push({ type: 'image', data: poseGuideBase64, mime_type: 'image/png' })
    const poseInstruction = isFrontOrBack
      ? `POSE — WALK STEP A (VIEWER'S-LEFT LEG PLANTED, VIEWER'S-RIGHT KNEE LIFTED HIGH):
- Keep the viewer's-LEFT leg straight and firmly planted DOWN on the ground line.
- Bend the viewer's-RIGHT knee sharply UP so the viewer's-RIGHT boot is lifted clearly HIGH off the ground — leaving a visible, unmistakable empty transparent gap beneath the lifted viewer's-RIGHT boot (clearly higher than the viewer's-LEFT boot!).
- Swing any free arm naturally in counter-motion and sway the cape/skirt hem slightly.`
      : isBackDiagonal
        ? `POSE — WALK STEP A (BACK-DIAGONAL: FAR/${fwdWord} LEG PLANTED FORWARD, NEAR/${backWord} BOOT KICKED BACK WITH SOLE UP):
- Extend the viewer's-${fwdWord} leg straight and firmly PLANTED DOWN on the ground line toward the ${fwdWord}.
- Bend the viewer's-${backWord} knee sharply BACK toward the ${backWord} so the viewer's-${backWord} boot is lifted clearly OFF THE GROUND showing its dark sole behind the billowing cape!
- Keep the weapon/arm steady and let the cape billow toward the ${backWord}.`
        : `POSE — WALK STEP A (NEAR FOREGROUND LEG STRIDING WIDE FORWARD TOWARD THE ${fwdWord}):
- Extend the NEAR (foreground, brightly lit) leg (AMBER in Image 2, connected to the foreground hip tasset!) wide FORWARD toward the ${fwdWord}, foot planted firmly ahead.
- Kick the FAR (background, darker shadowed) leg (DARK SLATE in Image 2) wide BACKWARD toward the ${backWord} behind the body with its heel lifted off the ground.
- DEPTH SHADING RULE: Shade the FAR background leg noticeably darker/shadowed behind the torso/tabard and keep the NEAR foreground leg bright in front!
- Swing any free foreground arm WIDE BACKWARD behind the hip and let the cape billow dynamically.`

    prompt = `Edit the standing ${keyframeNoun} in Image 1 into a SINGLE 1:1 walk-cycle keyframe (**Walk Step A**) facing ${DIRECTION_ANGLES_EN[direction]}.

INPUT IMAGES:
- Image 1: The approved Standing Idle Anchor facing ${direction}. STRICTLY preserve the EXACT same head, face, hairstyle, armor/outfit, weapon position/style, viewing angle, character height, rendering style, and locked palette (${bible.colorPalette.join(', ')}).
- Image 2: Single-frame depth-layered pose blueprint (AMBER = foreground/viewer-left limb, DARK SLATE = background/viewer-right limb). Follow ONLY the leg stride and arm swing posture from Image 2 — NEVER draw any mannequin, amber/slate dummy shapes, lines, or arrows!

${poseInstruction}

STRICT RULES:
1. Keep the character strictly facing ${DIRECTION_ANGLES_EN[direction]} at the EXACT same scale and horizontal framing as Image 1 (only legs, hip armor/tassets, boots, arms, and trailing cape move!).
2. Keep head, hair, face, chestplate, and weapon crisp and sharp — ZERO motion blur, ZERO floating/duplicated limbs.
3. Outfit continuity: ${bible.outfitDetails}; gear: ${bible.accessoriesAndWeapons}.
4. ${buildTransparentBackgroundRules(renderMode)}
5. ZERO grid borders, ZERO text, ZERO floor shadows.`
  } else {
    // For Front/Back (S/N), showing Step A as Image 2 works brilliantly to trigger exact left/right reversal.
    // For Side/Diagonal (E/SE/NE/W/SW/NW), DO NOT pass Step A image so the model never copy-pastes Step A's
    // identical scissor silhouette — instead drive directly from Anchor (Image 1) + bold Step B blueprint (Image 2)!
    const emphasisBanner = extraEmphasis
      ? '\nCRITICAL RETRY WARNING: Exaggerate the backward knee-bend, high lifted boot heel, dark-vs-bright leg depth shading, and forward arm swing MUCH MORE BOLDLY!\n'
      : ''

    if (isFrontOrBack) {
      if (!stepADataUrl) {
        throw new Error('Contrastive Step B requires Step A reference image for front/back views.')
      }
      const rawStepA = parseDataUrl(stepADataUrl)
      const stepA = await compactReferencePngBase64(rawStepA.data, rawStepA.mime_type, 512)
      inputParts.push({ type: 'image', data: stepA.data, mime_type: stepA.mime_type })
      inputParts.push({ type: 'image', data: poseGuideBase64, mime_type: 'image/png' })

      prompt = `Edit the standing ${keyframeNoun} in Image 1 into **Walk Step B** — the **EXACT OPPOSITE STRIDE** of Image 2 — facing ${DIRECTION_ANGLES_EN[direction]}.${emphasisBanner}

INPUT IMAGES:
- Image 1: Neutral Standing Anchor facing ${direction} (lock exact character identity, head, hair, armor, weapon, height, and rendering style).
- Image 2: Walk Step A (ALREADY GENERATED). Your output MUST be the exact opposite half of the walk cycle from Image 2 so alternating Image 2 and your output shows genuine left-right-left-right stepping!
- Image 3: Single-frame pose blueprint for Walk Step B (AMBER = viewer-left limb, DARK SLATE = viewer-right limb). Match Image 3's swapped leg/arm pose — NEVER draw any mannequin, lines, or arrows!

REQUIRED OPPOSITE POSE — WALK STEP B (STRICT LEFT-RIGHT REVERSE OF IMAGE 2!):
- LOOK AT IMAGE 2: In Image 2, the viewer's-LEFT boot is planted LOW on the ground and the viewer's-RIGHT boot is lifted HIGH.
- YOU MUST COMPLETELY SWAP THEM: Now plant the viewer's-RIGHT leg straight and firmly LOW on the ground baseline, and bend the viewer's-LEFT knee (even if that side holds the weapon/spear!) sharply UP so the **viewer's-LEFT boot is lifted clearly HIGH off the ground**, leaving a big unmistakable empty transparent gap beneath the viewer's-LEFT boot (visibly MUCH higher than the viewer's-RIGHT boot!).
- Reverse the arm swing and subtle hip/cape sway compared to Image 2. NEVER copy Image 2's leg pose!

STRICT RULES:
1. Stay strictly facing ${DIRECTION_ANGLES_EN[direction]} at the EXACT same character height, head scale, and art style sharpness as Image 1.
2. ZERO motion blur, ZERO floating/duplicated limbs, ZERO broken weapon shafts.
3. Outfit continuity: ${bible.outfitDetails}; gear: ${bible.accessoriesAndWeapons}; locked palette: ${bible.colorPalette.join(', ')}.
4. ${buildTransparentBackgroundRules(renderMode)}
5. ZERO grid borders, ZERO text, ZERO floor shadows.`
    } else {
      inputParts.push({ type: 'image', data: poseGuideBase64, mime_type: 'image/png' })

      const sideStepBDesc = isBackDiagonal
        ? `POSE — WALK STEP B (BACK-DIAGONAL OPPOSITE STEP: VIEWER'S-${backWord} LEG PLANTED LOW, VIEWER'S-${fwdWord} BOOT LIFTED HIGH SHOWING SOLE!):
- Plant the viewer's-${backWord} leg straight and firmly DOWN on the ground baseline (supporting all body weight beneath the cape!).
- Bend the viewer's-${fwdWord} leg (the weapon/spear side!) sharply UP at the knee so the **viewer's-${fwdWord} boot is lifted clearly HIGH off the ground** showing the dark boot sole (leaving a clear empty transparent height gap underneath the viewer's-${fwdWord} boot, visibly MUCH higher than the grounded viewer's-${backWord} boot!).
- Shift the cape hem slightly outward to expose the lifted viewer's-${fwdWord} boot cleanly.`
        : isFrontDiagonal
          ? `POSE — WALK STEP B (3/4 FRONT-DIAGONAL: FREE FOREGROUND ARM SWUNG WIDE FORWARD, NEAR/${backWord} LEG KICKED BACK WITH HIGH LIFTED HEEL, FAR/${fwdWord} LEG STEPPING FORWARD!):
- **FREE FOREGROUND ARM (HUGE VISUAL CUE!)**: Swing the free foreground arm (AMBER arm in Image 2, the arm NOT holding the weapon) **CLEARLY FORWARD across the front of the hip/waist** (bent slightly at the elbow, hand reaching forward in front of the belt/red tabard — DO NOT leave it hanging back!).
- **NEAR FOREGROUND LEG (viewer's-${backWord} hip, bright foreground armor)**: Kick the NEAR foreground leg **WIDE BACKWARD toward the ${backWord}** with the knee bent and the bright foreground boot lifted clearly HIGH off the floor (heel raised high, leaving a clear gap under the rear boot; sweep the foreground hip tasset plate backward!).
- **FAR BACKGROUND LEG (viewer's-${fwdWord} hip, weapon side)**: Extend the FAR leg **WIDE FORWARD toward the ${fwdWord}** ahead of the waist tabard, shaded noticeably darker behind the tabard, with the forward boot planted firmly on the ground baseline!`
          : `POSE — WALK STEP B (PURE SIDE PROFILE: NEAR FOREGROUND LEG KICKED WIDE BACK WITH HIGH LIFTED HEEL, DARK SHADOWED FAR LEG STEPPING WIDE FORWARD!):
- **NEAR FOREGROUND LEG (AMBER in Image 2 — bright foreground silver greave & foreground hip tasset!)**: Swing the ENTIRE bright foreground leg **WIDE BACKWARD toward the ${backWord}** behind the body! Angle the foreground hip tasset plate BACKWARD, bend the knee, and lift the bright foreground boot **HIGH off the floor behind her** (heel raised high showing a clear vertical gap above the floor!).
- **FAR BACKGROUND LEG (DARK SLATE in Image 2 — MUST BE CLEARLY SHADED DARKER!)**: Extend the FAR background leg **WIDE FORWARD toward the ${fwdWord}** ahead of the torso/hip, emerging from BEHIND the foreground hip armor and shaded in **visibly darker slate/shadow armor tones** with its boot planted firmly ahead on the ground baseline!
- **WEAPON / ARM & CAPE COUNTER-SWING**: Push the weapon/foreground hand slightly further FORWARD toward the ${fwdWord} (arm slightly straighter) and whip the crimson cape higher behind the bent foreground leg so the silhouette is unmistakably different from a near-leg-forward stride!`

      prompt = `Edit the standing ${keyframeNoun} in Image 1 into a SINGLE 1:1 walk-cycle keyframe (**Walk Step B — Opposite Far-Leg Forward Stride**) facing ${DIRECTION_ANGLES_EN[direction]}.${emphasisBanner}

INPUT IMAGES:
- Image 1: The approved Standing Idle Anchor facing ${direction}. STRICTLY preserve the EXACT same head, face, hairstyle, armor/outfit, weapon style, viewing angle, character height, rendering style, and locked palette (${bible.colorPalette.join(', ')}).
- Image 2: Single-frame depth-layered pose blueprint for Walk Step B (**AMBER = BRIGHT FOREGROUND NEAR-SIDE leg & arm**, **DARK BLUE-SLATE = SHADOWED BACKGROUND FAR-SIDE leg & arm**). Look closely at Image 2: the AMBER foreground leg kicks FAR BACK with lifted heel, the AMBER foreground arm swings FORWARD, and the DARK SLATE background leg steps FAR FORWARD! Follow this EXACT posture — NEVER draw any mannequin, amber/slate dummy shapes, lines, or arrows!

${sideStepBDesc}

STRICT RULES:
1. Keep the character strictly facing ${DIRECTION_ANGLES_EN[direction]} at the EXACT same character height, head scale, and art style sharpness as Image 1.
2. ZERO motion blur, ZERO floating/duplicated limbs, ZERO broken weapon shafts.
3. Outfit continuity: ${bible.outfitDetails}; gear: ${bible.accessoriesAndWeapons}.
4. ${buildTransparentBackgroundRules(renderMode)}
5. ZERO grid borders, ZERO text, ZERO floor shadows.`
    }
  }

  inputParts.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(inputParts),
      generation_config: { thinking_level: getNb3ThinkingLevel('action_mocap_strip') },
      response_format: transparentImageResponseFormat(keyframeSize, '1:1'),
    },
    {
      label: `character:action-kf:${direction}:${phase}`,
      callLabel:
        phase === 'step_a' ? 'kf-step-a' : extraEmphasis ? 'kf-step-b-retry' : 'kf-step-b',
      background: true,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`${direction} 方向行走关键帧 (${phase}) 生成失败：模型未返回图像。`)
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(keyframeSize),
  }
}

/**
 * Single-shot Nano Banana 3 4-Color 3D Mocap Strip Engine (`nb3_mocap_strip`):
 * - Renders an N-frame (`4 | 6 | 8`) horizontal 4-color anatomical 3D mannequin strip from ANY
 *   CC0 or custom `.glb`/`.bvh` motion clip (`left leg=GREEN`, `right leg=PURPLE`,
 *   `left arm=BLUE`, `right arm=RED`, head/torso=neutral clay).
 * - Sends `[Image 1: 4-color 3D mocap strip, Image 2: standing direction anchor]` to 1 single
 *   NB3 native-transparent call (`4:1` or `21:9` at `2K`, `thinking_level: high`) with an explicit
 *   `FINAL OUTPUT CHECK` mannequin-residue guard.
 * - Slices the returned transparent strip locally via Alpha connected components ($0) and re-stitches
 *   into a uniform equal-cell `N×1` strip so uneven AI horizontal spacing NEVER causes jitter!
 */
export async function generateNb3MocapStrip(params: {
  anchorDataUrl: string
  direction: Direction8
  actionType: ActionType
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
  stylePack?: StylePack | null
}): Promise<ActionStripResult> {
  const {
    anchorDataUrl,
    direction,
    actionType,
    config,
    bible,
    chromaHex,
    settings,
    stylePack,
  } = params

  const frameCount: 4 | 6 | 8 =
    config.actionFrameCount === 4 || config.actionFrameCount === 6 ? config.actionFrameCount : 8
  const motionEntry = getMotionEntry(actionType) || getMotionEntry('walk')
  if (!motionEntry) {
    throw new Error(`未找到动作「${actionType}」对应的 3D 动捕骨骼模板，无法生成四色动捕连环条。`)
  }

  const effectivePerspective = stylePack?.techSpecs.perspective || config.perspective
  const guidePngBuf = renderMocapStripGuidePng({
    clip: motionEntry.clip,
    direction,
    perspective: effectivePerspective,
    frameCount,
    cellSize: 256,
    yawOffsetDeg: motionEntry.meta.yawOffsetDeg ?? 0,
    loopMode: motionEntry.meta.loopMode,
  })
  if (!guidePngBuf) {
    throw new Error('3D 四色人偶动捕连环条渲染失败：请检查 3D 骨架文件兼容性。')
  }

  const compactGuide = await compactReferencePngBase64(guidePngBuf.toString('base64'), 'image/png', 1536)
  const rawAnchor = parseDataUrl(anchorDataUrl)
  const compactAnchor = await compactReferencePngBase64(rawAnchor.data, rawAnchor.mime_type, 512)

  const renderMode: SourceRenderMode =
    stylePack?.techSpecs.sourceRenderMode || config.sourceRenderMode || 'native_pixel'
  const sheetNoun = getMediumNoun(renderMode)
  const aspectRatio: '4:1' | '21:9' = frameCount === 4 ? '4:1' : '21:9'
  const stripImageSize: GeminiImageSize = settings.batchImageSize === '4K' ? '4K' : '2K'
  const actionHint = motionEntry.meta.promptHint || `character performing "${actionType}"`

  const prompt = `Create ONE single-row horizontal ${frameCount}-frame ${sheetNoun} animation sprite sheet (${actionHint}) facing strictly ${DIRECTION_ANGLES_EN[direction]} on a 100% pure native transparent RGBA background.

INPUT IMAGES:
- Image 1 (4-COLOR 3D MOCAP POSE STRIP — ${frameCount} FRAMES LEFT TO RIGHT): Exact 3D body pose, limb angles, stride rhythm, vertical bob, and foot height for each of the ${frameCount} frames from left to right.
  * ANATOMICAL COLOR KEY IN IMAGE 1 (CRITICAL — FOLLOW EXACTLY, NEVER PAINT THESE GUIDE COLORS!):
    - BRIGHT GREEN limb = character's OWN LEFT LEG
    - VIBRANT PURPLE limb = character's OWN RIGHT LEG
    - BRIGHT BLUE limb = character's OWN LEFT ARM
    - VIBRANT RED limb = character's OWN RIGHT ARM
    - NEUTRAL GREY = head, neck, chest, torso, and pelvis
- Image 2 (APPROVED STANDING DIRECTION ANCHOR — ${direction}): Lock the EXACT character identity, face, hairstyle, armor/outfit (${bible.outfitDetails}), weapon/gear (${bible.accessoriesAndWeapons}), locked palette (${bible.colorPalette.join(', ')}), rendering style, and viewing angle (${DIRECTION_ANGLES_EN[direction]})!${
    stylePack
      ? `\n- Locked Game Style ("${stylePack.name}"): ${summarizeStylePackCraftEn(stylePack, 'character')}`
      : ''
  }

SPRITE SHEET LAYOUT RULES:
1. Draw EXACTLY ${frameCount} separate character sprites arranged in ONE single clean horizontal row from left to right matching Frame 1 through Frame ${frameCount} of Image 1 in exact order.
2. Leave generous empty transparent vertical gap between every adjacent sprite so NO two frames ever touch or overlap (critical for automatic slicing!).
3. Keep the EXACT same character height, head scale, weapon proportions, and viewing angle (${DIRECTION_ANGLES_EN[direction]}) across all ${frameCount} frames.
4. ${buildTransparentBackgroundRules(renderMode)}
5. STRICTLY ZERO grid lines, ZERO dividing borders, ZERO frame boxes, ZERO numbers, ZERO text, ZERO cast ground shadows.

FINAL OUTPUT CHECK (MANDATORY BEFORE RETURNING):
- Verify that 100% of the 3D guide mannequin has been replaced by the finished character from Image 2: ZERO green/purple/blue/red guide limbs, ZERO grey clay body parts, ZERO studio backdrop rectangles, and ZERO frame numbers remain anywhere in the final transparent RGBA PNG!`

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput([
        { type: 'image', data: compactGuide.data, mime_type: compactGuide.mime_type },
        { type: 'image', data: compactAnchor.data, mime_type: compactAnchor.mime_type },
        { type: 'text', text: prompt },
      ]),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('action_mocap_strip') },
      response_format: transparentImageResponseFormat(stripImageSize, aspectRatio),
    },
    {
      label: `character:nb3-mocap:${actionType}:${direction}`,
      callLabel: 'nb3-mocap-strip',
      background: true,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`${direction} 方向 NB3 四色动捕连环条生成失败：模型未返回图像。`)
  }

  // Re-slice by Alpha connected components ($0) and stitch onto a perfectly uniform N×1 grid
  // so uneven AI horizontal spacing NEVER causes frame jitter in-engine!
  const rawStripBuf = Buffer.from(img.data, 'base64')
  let finalStripDataUrl = toDataUrl(img.data, img.mimeType)
  let resolvedCount = frameCount
  try {
    const sliced = sliceAlphaConnectedComponentsPng(rawStripBuf, {
      expectedCount: frameCount,
      maxComponents: frameCount,
      readingOrder: 'horizontal',
      squareOutput: true,
      paddingRatio: 0.1,
      alignMode: 'torso_baseline',
    })
    if (sliced.length >= Math.max(2, frameCount - 1)) {
      const cellSize =
        renderMode === 'hd_2d_art' ? 512 : config.spriteSize >= 96 ? 384 : 256
      const tiles = sliced.map((c) => toDataUrl(c.pngBuffer.toString('base64'), 'image/png'))
      while (tiles.length < frameCount) {
        tiles.push(anchorDataUrl)
      }
      finalStripDataUrl = stitchHorizontalPngsToDataUrl(tiles.slice(0, frameCount), cellSize)
      resolvedCount = frameCount
    }
  } catch (err) {
    console.warn(
      '[spriteGenerator] Strip frame normalization failed, keeping raw strip:',
      redactSensitiveText(err instanceof Error ? err.message : String(err))
    )
  }

  return {
    direction,
    actionType,
    interactionId: (interaction as { id?: string }).id || '',
    stripDataUrl: finalStripDataUrl,
    cols: resolvedCount,
    rows: 1,
    frameCount: resolvedCount,
    chromaHex,
    usedMotionTemplate: true,
    estimatedCostUsd: estimateImageCostUsd(stripImageSize),
  }
}

/**
 * Generate a seamless action sprite strip for ONE direction:
 * - `nb3_mocap_strip`: 4-color 3D skinned mocap strip -> 1 NB3 native RGBA call + connected-component uniform re-stitch!
 * - `video_omni`: Gemini Omni 1.2 Flash 3D puppet video pipeline (all actions & 8-frame default)
 * - `keyframe_image`: Contrastive 1:1 Keyframe Synthesis (4f) or 3:2 grid (6f)
 */
export async function generateActionStrip(params: {
  masterDataUrl: string
  anchorDataUrl: string
  referenceAnchors?: Partial<Record<Direction8, string>>
  heroAttackFrameDataUrl?: string | null
  heroAttackDirection?: Direction8 | null
  actionChoreography?: ActionChoreographySpec | null
  direction: Direction8
  actionType?: ActionType
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
  stylePack?: StylePack | null
}): Promise<ActionStripResult> {
  const {
    masterDataUrl,
    anchorDataUrl,
    referenceAnchors,
    heroAttackFrameDataUrl,
    heroAttackDirection,
    actionChoreography,
    direction,
    actionType = 'walk',
    config,
    bible,
    chromaHex,
    settings,
    stylePack,
  } = params

  // New NB3 4-Color 3D Mocap Strip Engine: works for ANY action & 4/6/8 frames with native transparent RGBA!
  if (config.actionEngine === 'nb3_mocap_strip') {
    return generateNb3MocapStrip({
      anchorDataUrl,
      direction,
      actionType,
      config,
      bible,
      chromaHex,
      settings,
      stylePack,
    })
  }

  // All non-walk actions (run / idle / attack / cast / roll / hit / death / custom 3D motions)
  // as well as 8-frame / explicit video_omni walk cycles use the Gemini Omni 1.2 Flash 3D puppet pipeline!
  if (config.actionFrameCount === 8 || config.actionEngine === 'video_omni' || actionType !== 'walk') {
    const cellSize = config.sourceRenderMode === 'hd_2d_art' ? 512 : config.spriteSize >= 96 ? 384 : 256
    const omni = await generateOmniActionStrip({
      anchorDataUrl,
      masterDataUrl,
      referenceAnchors,
      useMultiViewRef: config.useMultiViewVideoRef ?? true,
      useMotionTemplate: config.useMotionTemplate ?? true,
      motionRenderStyle: config.motionRenderStyle || 'openpose',
      actionType,
      idleMotionPreset: config.idleMotionPreset || 'micro_calm',
      actionChoreography: actionChoreography ?? config.actionChoreographies?.[actionType] ?? null,
      heroAttackFrameDataUrl: heroAttackFrameDataUrl || null,
      heroAttackDirection: heroAttackDirection || null,
      perspective: stylePack?.techSpecs.perspective || config.perspective,
      style: config.style,
      stylePack,
      sourceRenderMode:
        stylePack?.techSpecs.sourceRenderMode || config.sourceRenderMode || 'native_pixel',
      direction,
      bible,
      chromaHex,
      targetFrameCount: config.actionFrameCount,
      settings,
      durationSec: 3,
      resolution: config.videoResolution || '720p',
      cellSize,
    })
    return {
      direction: omni.direction,
      actionType,
      interactionId: omni.interactionId,
      stripDataUrl: omni.stripDataUrl,
      videoDataUrl: omni.videoDataUrl,
      cycleMeta: omni.cycleMeta,
      framingProfile: omni.framingProfile,
      usedIdentityRef: omni.usedIdentityRef,
      usedMotionTemplate: omni.usedMotionTemplate,
      usedHeroAttackRef: omni.usedHeroAttackRef,
      firstFrameGuardRetried: omni.firstFrameGuardRetried,
      motionTemplateFallbackNote: omni.motionTemplateFallbackNote,
      cols: omni.cols,
      rows: omni.rows,
      frameCount: omni.frameCount,
      chromaHex: omni.chromaHex,
      estimatedCostUsd: omni.estimatedCostUsd,
    }
  }

  // 4-frame walk cycle: Contrastive 1:1 Keyframe Synthesis -> [Step A, Anchor, Step B, Anchor]
  if (config.actionFrameCount === 4) {
    const stepA = await generateContrastiveActionKeyframe({
      anchorDataUrl,
      direction,
      phase: 'step_a',
      config,
      bible,
      chromaHex,
      settings,
    })

    let stepB = await generateContrastiveActionKeyframe({
      anchorDataUrl,
      stepADataUrl: stepA.imageDataUrl,
      direction,
      phase: 'step_b',
      config,
      bible,
      chromaHex,
      settings,
    })

    let totalCost = stepA.estimatedCostUsd + stepB.estimatedCostUsd
    let swapScore = measureLowerHalfDiffRatio(stepA.imageDataUrl, stepB.imageDataUrl, chromaHex)

    // Guard against copy-paste hopping: if lower-body delta between Step A & Step B is too small,
    // automatically retry Step B once with stronger opposite-leg emphasis and pick the better swap.
    if (swapScore < 0.22) {
      const retryB = await generateContrastiveActionKeyframe({
        anchorDataUrl,
        stepADataUrl: stepA.imageDataUrl,
        direction,
        phase: 'step_b',
        config,
        bible,
        chromaHex,
        settings,
        extraEmphasis: true,
      })
      totalCost += retryB.estimatedCostUsd
      const retryScore = measureLowerHalfDiffRatio(stepA.imageDataUrl, retryB.imageDataUrl, chromaHex)
      if (retryScore > swapScore) {
        stepB = retryB
        swapScore = retryScore
      }
    }

    const cellSize = config.sourceRenderMode === 'hd_2d_art' ? 512 : config.spriteSize >= 96 ? 384 : 256
    const stripDataUrl = stitchHorizontalPngsToDataUrl(
      [stepA.imageDataUrl, anchorDataUrl, stepB.imageDataUrl, anchorDataUrl],
      cellSize
    )

    return {
      direction,
      actionType,
      interactionId: stepB.interactionId || stepA.interactionId,
      stripDataUrl,
      cols: 4,
      rows: 1,
      frameCount: 4,
      chromaHex,
      estimatedCostUsd: Number(totalCost.toFixed(4)),
    }
  }

  // 6-frame walk cycle: single 3:2 grid
  const rawMaster = parseDataUrl(masterDataUrl)
  const master = await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
  const rawAnchor = parseDataUrl(anchorDataUrl)
  const anchor = await compactReferencePngBase64(rawAnchor.data, rawAnchor.mime_type, 512)
  const gaitGuideBase64 = renderWalkGaitGuideBase64(direction, config.actionFrameCount)

  const cols = 3
  const rows = 2
  const aspectRatio = '3:2'

  const frameDesc = `Arrange 6 equal square frames in a strict 3 columns x 2 rows grid (Row 1 = Left/Near step half-cycle; Row 2 = OPPOSITE Right/Far step half-cycle — NEVER duplicate Row 1 onto Row 2!):
- Frame 1 (Top-Left): Contact A — Near/Left leg strides far forward, Far/Right leg kicks far back.
- Frame 2 (Top-Center): Down/Recoil A — weight settles onto Near/Left leg.
- Frame 3 (Top-Right): Passing A — tall upright stance (+2px), legs crossing cleanly.
- Frame 4 (Bottom-Left): Contact B — STRICT OPPOSITE OF FRAME 1! Far/Right leg strides far forward (shaded clearly distinct from Near/Left leg), Near/Left leg kicks far back, arms swap opposite!
- Frame 5 (Bottom-Center): Down/Recoil B — weight settles onto Far/Right leg.
- Frame 6 (Bottom-Right): Passing B — tall upright stance (+2px), legs crossing cleanly back into Frame 1.`

  const renderMode: SourceRenderMode = config.sourceRenderMode || 'native_pixel'
  const sheetNoun = getMediumNoun(renderMode)

  const prompt = `Create a crisp ${sheetNoun} WALK CYCLE sprite sheet for the character facing ${DIRECTION_ANGLES_EN[direction]}.

REFERENCE IMAGES:
- Image 1: South-facing Master Character reference (locks exact identity, armor/outfit, weapon, colors, and rendering style).
- Image 2: Standing Idle Anchor specifically facing ${direction} (STRICTLY preserve this exact viewing angle, character height, proportions, and weapon appearance!).
- Image 3: Depth-layered gait blueprint showing the ${cols}x${rows} cell spacing, horizontal head-crown & foot-baseline height guides, and limb depth coding (AMBER = foreground near-side leg & arm, DARK BLUE-SLATE = background far-side shadowed leg & arm). Follow Image 3's EXACT alternating leg stride and arm swing in every cell — NEVER draw grey mannequins, amber/slate dummy limbs, grid lines, or arrows in your output!

ANIMATION LAYOUT:
${frameDesc}

STRICT SPRITE SHEET RULES:
1. EVERY frame MUST stay strictly facing ${DIRECTION_ANGLES_EN[direction]} (do NOT rotate to other compass angles!).
2. ANTI-HOPPING GUARANTEE: Row 1 and Row 2 MUST clearly alternate left vs right legs and opposite arm swings so the character walks smoothly on BOTH feet instead of hopping on one foot!
3. LOCKED SCALE & BASELINE: Keep the EXACT same head size, body height, rendering density, outfit (${bible.outfitDetails}), accessories (${bible.accessoriesAndWeapons}), and locked palette (${bible.colorPalette.join(', ')}) matching Image 2 in every single cell.
4. Center each frame inside its equal ${cols}x${rows} cell with clean margin between sprites.
5. ${buildTransparentBackgroundRules(renderMode)}
6. ZERO grid lines, ZERO borders, ZERO text/numbers, ZERO floor shadows.`

  const stripSize: GeminiImageSize = settings.batchImageSize ?? settings.imageSize
  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput([
        { type: 'image', data: master.data, mime_type: master.mime_type },
        { type: 'image', data: anchor.data, mime_type: anchor.mime_type },
        { type: 'image', data: gaitGuideBase64, mime_type: 'image/png' },
        { type: 'text', text: prompt },
      ]),
      generation_config: { thinking_level: getNb3ThinkingLevel('action_mocap_strip') },
      response_format: transparentImageResponseFormat(stripSize, aspectRatio),
    },
    { label: `character:action-strip:${direction}`, callLabel: 'action-strip-6f', background: true }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`${direction} 方向动作序列帧生成失败：模型未返回图像。`)
  }

  return {
    direction,
    actionType,
    interactionId: (interaction as { id?: string }).id || '',
    stripDataUrl: toDataUrl(img.data, img.mimeType),
    cols,
    rows,
    frameCount: config.actionFrameCount,
    chromaHex,
    estimatedCostUsd: estimateImageCostUsd(stripSize),
  }
}
