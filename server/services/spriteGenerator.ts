import {
  DIRECTION_ANGLES_EN,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type MasterConceptResult,
  type ModelSettings,
  type TurnaroundResult,
  type WalkStripResult,
} from '../../shared/types.js'
import { estimateImageCostUsd } from '../config.js'
import { getPerspectivePromptText, getStylePromptText } from './characterDirector.js'
import {
  createGeminiClient,
  extractImageFromInteraction,
  parseDataUrl,
  toDataUrl,
  toUserInput,
  withGeminiRetry,
} from './geminiClient.js'
import {
  compactReferencePngBase64,
  renderTurnaroundGuideBase64,
  renderWalkGaitGuideBase64,
} from './templateRenderer.js'

const CHROMA_NAMES: Record<ChromaKeyColor, string> = {
  '#FF00FF': 'pure flat solid bright magenta (#FF00FF)',
  '#00FF00': 'pure flat solid bright chroma-key lime green (#00FF00)',
  '#00FFFF': 'pure flat solid bright cyan (#00FFFF)',
}

function buildPixelDensityRule(spriteSize: number): string {
  if (spriteSize >= 96) {
    return `Logical Sprite Density: HIGH-DEFINITION HD-2D / 32-bit pixel art designed for ${spriteSize}x${spriteSize} crisp pixels — fine multi-tone shading ramps, metallic specular highlights, layered cloak/fabric folds, intricate hair strands, expressive face, crisp 1px dark colored pixel linework, zero painterly blur.`
  }
  if (spriteSize >= 64) {
    return `Logical Sprite Density: Detailed modern indie pixel art designed for ${spriteSize}x${spriteSize} crisp pixels — clean anatomy, clear facial expression, layered armor/clothing trim, hue-shifted shading, crisp pixel edges.`
  }
  return `Logical Sprite Density: Crisp, bold retro 16-bit pixel forms tailored for compact ${spriteSize}x${spriteSize} game sprite readability.`
}

function buildBackgroundRules(chromaHex: ChromaKeyColor): string {
  return [
    `BACKGROUND REQUIREMENT: Place the sprite on a 100% uniform, completely flat, unshaded ${CHROMA_NAMES[chromaHex]} background with ZERO gradients, ZERO floor, ZERO drop shadow, ZERO cast shadow, ZERO checkerboard pattern, ZERO vignette, and ZERO border lines.`,
    `PIXEL ART CRAFT: Authentic crisp hard-edged pixel art with clean 1-pixel dark colored outlines, distinct square pixel blocks, readable silhouette designed for ${chromaHex === '#FF00FF' ? 'game sprites (no magenta/pink fringe on the character)' : 'game sprites'}, no blur, no painterly anti-aliasing, no text or labels.`,
  ].join('\n')
}

export async function generateMasterConcept(
  config: CharacterConfig,
  bible: CharacterBible,
  settings: ModelSettings
): Promise<MasterConceptResult> {
  const ai = createGeminiClient()
  const chromaHex = bible.recommendedChromaHex
  const styleDesc = getStylePromptText(config.style)
  const perspDesc = getPerspectivePromptText(config.perspective)

  const prompt = `Create ONE single full-body pixel art game character sprite standing in a neutral idle pose, ${DIRECTION_ANGLES_EN.S}.

CHARACTER DESIGN:
- Character: ${bible.englishPrompt}
- Outfit & Back/Side Details: ${bible.outfitDetails}
- Accessories / Gear: ${bible.accessoriesAndWeapons}
- Proportions: ${bible.proportionsNote}
- Locked Palette Hex Reference: ${bible.colorPalette.join(', ')}

STYLE & CAMERA:
- Pixel Art Style: ${styleDesc}
- Perspective: ${perspDesc}
- ${buildPixelDensityRule(config.spriteSize)}
- Framing: Centered horizontally, feet resting near 84% down from the top edge, head clear of top edge with comfortable padding (~14% margin all around). Full body visible from head to boots.

${buildBackgroundRules(chromaHex)}
- Avoid: ${bible.negativeConstraints}, multiple characters, cropped feet, cropped head, grid lines.`

  const input: Array<Record<string, unknown>> = []
  if (config.referenceImageDataUrl) {
    const ref = parseDataUrl(config.referenceImageDataUrl)
    input.push({ type: 'image', data: ref.data, mime_type: ref.mime_type })
    input.push({
      type: 'text',
      text: `Use the attached image as visual character inspiration while strictly rendering a clean game-ready pixel art sprite according to these exact specifications:\n\n${prompt}`,
    })
  } else {
    input.push({ type: 'text', text: prompt })
  }

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.imageModel,
      input: toUserInput(input) as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: settings.imageSize,
      } as never,
    })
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
    estimatedCostUsd: estimateImageCostUsd(settings.imageModel, settings.imageSize),
  }
}

export async function editMasterConcept(params: {
  previousInteractionId?: string
  currentMasterDataUrl: string
  editInstruction: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  const ai = createGeminiClient()
  const { previousInteractionId, currentMasterDataUrl, editInstruction, chromaHex, settings } = params

  const textPrompt = `Modify the pixel art character sprite according to this user edit instruction: "${editInstruction}".
Keep the exact same pose (facing straight forward South), camera perspective, pixel art style, proportions, framing, and 100% flat solid ${CHROMA_NAMES[chromaHex]} background with NO shadow and NO borders.`

  let interaction: unknown
  if (previousInteractionId) {
    try {
      interaction = await ai.interactions.create({
        model: settings.imageModel,
        previous_interaction_id: previousInteractionId,
        input: textPrompt,
        response_format: {
          type: 'image',
          mime_type: 'image/png',
          aspect_ratio: '1:1',
          image_size: settings.imageSize,
        } as never,
      })
    } catch {
      // Fallback to explicit image-to-image if server-side interaction expired
      const parsed = parseDataUrl(currentMasterDataUrl)
      interaction = await ai.interactions.create({
        model: settings.imageModel,
        input: toUserInput([
          { type: 'image', data: parsed.data, mime_type: parsed.mime_type },
          { type: 'text', text: textPrompt },
        ]) as never,
        response_format: {
          type: 'image',
          mime_type: 'image/png',
          aspect_ratio: '1:1',
          image_size: settings.imageSize,
        } as never,
      })
    }
  } else {
    const parsed = parseDataUrl(currentMasterDataUrl)
    interaction = await ai.interactions.create({
      model: settings.imageModel,
      input: toUserInput([
        { type: 'image', data: parsed.data, mime_type: parsed.mime_type },
        { type: 'text', text: textPrompt },
      ]) as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: settings.imageSize,
      } as never,
    })
  }

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('修改角色定妆图失败：模型未返回图像。')
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(settings.imageModel, settings.imageSize),
  }
}

/**
 * Generate a multi-direction standing turnaround strip locked to the approved South Master.
 * - `mirror_5` mode: generates exact `4:1` strip for `[SE, E, NE, N]` (since S is already approved!).
 * - `full_8` mode: generates exact `8:1` strip for `[S, SE, E, NE, N, NW, W, SW]`.
 */
export async function generateTurnaroundSheet(params: {
  masterDataUrl: string
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
}): Promise<TurnaroundResult> {
  const ai = createGeminiClient()
  const { masterDataUrl, config, bible, chromaHex, settings } = params
  const rawMaster = parseDataUrl(masterDataUrl)
  const master = compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)

  const sheetDirections: Direction8[] =
    config.directionMode === 'mirror_5'
      ? ['SE', 'E', 'NE', 'N']
      : ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW']

  const aspectRatio = config.directionMode === 'mirror_5' ? '4:1' : '8:1'
  // Always prefer 2K for multi-cell turnaround sheets so every slot has >= 768px fidelity
  const sheetImageSize: '1K' | '2K' = '2K'

  const guideBase64 = renderTurnaroundGuideBase64(sheetDirections)

  const slotDescriptions = sheetDirections
    .map((dir, i) => `Slot ${i + 1} (left-to-right): ${dir} — ${DIRECTION_ANGLES_EN[dir]}`)
    .join('\n')

  const prompt = `Generate a horizontal ${sheetDirections.length}-panel pixel art character turnaround sprite sheet matching the EXACT character shown in Image 1.

INPUT IMAGES:
- Image 1: The approved South-facing Master Pixel Character (STRICTLY copy every detail: face, hairstyle, exact colors, outfit, weapon/accessories, pixel size, and character height).
- Image 2: Spatial layout and facing-angle blueprint showing ${sheetDirections.length} equal-width square cells left-to-right, foot baseline height, and cyan facing arrows. Use Image 2 ONLY for cell placement, consistent character height, and facing direction. DO NOT draw any grey mannequin, grid borders, dashed lines, or arrows in your output!

REQUIRED PANELS (strictly left to right, ${sheetDirections.length} equal square slots, neutral standing idle pose in each):
${slotDescriptions}

CHARACTER CONTINUITY NOTES:
- Outfit & Rear/Side Consistency: ${bible.outfitDetails}
- Accessories / Gear: ${bible.accessoriesAndWeapons}
- Style & Camera: ${getStylePromptText(config.style)}; ${getPerspectivePromptText(config.perspective)}
- Locked Palette: ${bible.colorPalette.join(', ')}

CRITICAL RULES:
1. Every character across all ${sheetDirections.length} slots MUST have the EXACT same pixel height, head-to-body ratio, pixel block scale, and horizontal foot baseline.
2. Each sprite MUST stay centered inside its equal-width 1/${sheetDirections.length} column with clean empty margin between characters so they can be cleanly sliced into ${sheetDirections.length} equal tiles.
3. ${buildBackgroundRules(chromaHex)}
4. ZERO divider lines, ZERO cell boxes, ZERO text labels, ZERO numbers, ZERO shadows.`

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.imageModel,
      input: toUserInput([
        { type: 'image', data: master.data, mime_type: master.mime_type },
        { type: 'image', data: guideBase64, mime_type: 'image/png' },
        { type: 'text', text: prompt },
      ]) as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: aspectRatio,
        image_size: sheetImageSize,
      } as never,
    })
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('8方位转向定妆表生成失败：模型未返回图像。')
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    sheetDataUrl: toDataUrl(img.data, img.mimeType),
    columns: sheetDirections.length,
    sheetDirections,
    chromaHex,
    estimatedCostUsd: estimateImageCostUsd(settings.imageModel, sheetImageSize),
  }
}

/**
 * Regenerate a single standing direction anchor (1:1) if one angle in the turnaround sheet drifted.
 */
export async function generateSingleDirectionAnchor(params: {
  masterDataUrl: string
  direction: Direction8
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  const ai = createGeminiClient()
  const { masterDataUrl, direction, config, bible, chromaHex, settings } = params
  const rawMaster = parseDataUrl(masterDataUrl)
  const master = compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
  const dirGuideBase64 = renderTurnaroundGuideBase64([direction])

  const prompt = `Redraw the EXACT pixel art character from Image 1, now rotated to a neutral standing idle pose ${DIRECTION_ANGLES_EN[direction]}.

INPUT IMAGES:
- Image 1: Master pixel character reference (copy exact identity, armor, hairstyle, weapon, pixel size, and locked palette: ${bible.colorPalette.join(', ')}).
- Image 2: Single-panel facing-angle blueprint showing the exact required camera rotation (${direction}) with a cyan arrow pointing in the direction the character MUST face, plus foot baseline height. Follow Image 2's facing direction STRICTLY — do NOT copy Image 1's front-facing pose if Image 2 points right, left, or away! NEVER draw any grey mannequin, grid box, or arrows in your output.

CRITICAL CONSISTENCY:
- Match Image 1's exact pixel size, height, head-to-body ratio, silhouette, and outfit (${bible.outfitDetails}; gear: ${bible.accessoriesAndWeapons}).
- Keep exact same framing: centered horizontally, feet resting at ~84% from top edge, same scale as Image 1, ZERO duplicate/ghost body parts.
- Perspective: ${getPerspectivePromptText(config.perspective)}.
- ${buildBackgroundRules(chromaHex)}`

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.imageModel,
      input: toUserInput([
        { type: 'image', data: master.data, mime_type: master.mime_type },
        { type: 'image', data: dirGuideBase64, mime_type: 'image/png' },
        { type: 'text', text: prompt },
      ]) as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: settings.imageSize,
      } as never,
    })
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`重新生成 ${direction} 方向锚点失败：模型未返回图像。`)
  }

  return {
    interactionId: (interaction as { id?: string }).id || '',
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(settings.imageModel, settings.imageSize),
  }
}

/**
 * Generate a seamless walk-cycle sprite strip for ONE direction:
 * - 4 frames: `4:1` strip (4 equal square columns)
 * - 6 frames: `3:2` grid (3 columns x 2 rows)
 */
export async function generateWalkStrip(params: {
  masterDataUrl: string
  anchorDataUrl: string
  direction: Direction8
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
}): Promise<WalkStripResult> {
  const ai = createGeminiClient()
  const { masterDataUrl, anchorDataUrl, direction, config, bible, chromaHex, settings } = params
  const rawMaster = parseDataUrl(masterDataUrl)
  const master = compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
  const rawAnchor = parseDataUrl(anchorDataUrl)
  const anchor = compactReferencePngBase64(rawAnchor.data, rawAnchor.mime_type, 512)
  const gaitGuideBase64 = renderWalkGaitGuideBase64(direction, config.walkFrameCount)

  const cols = config.walkFrameCount === 4 ? 4 : 3
  const rows = config.walkFrameCount === 4 ? 1 : 2
  const aspectRatio = config.walkFrameCount === 4 ? '4:1' : '3:2'

  const frameDesc =
    config.walkFrameCount === 4
      ? `Arrange 4 equal-width square frames left-to-right in a single horizontal row (4 columns x 1 row) for a seamless looping RPG walk cycle:
- Frame 1 (Far Left): Contact A — left foot stepped forward, right foot back, right arm forward, left arm back, torso slightly lowered 1 pixel.
- Frame 2 (Middle-Left): Passing A — feet passing near center, legs mostly straight, character upright 1 pixel higher.
- Frame 3 (Middle-Right): Contact B — right foot stepped forward, left foot back, left arm forward, right arm back, torso slightly lowered 1 pixel.
- Frame 4 (Far Right): Passing B — feet passing near center completing the loop smoothly back into Frame 1, character upright 1 pixel higher.`
      : `Arrange 6 equal square frames in a strict 3 columns x 2 rows grid (Row 1: frames 1-3 left to right; Row 2: frames 4-6 left to right) for a smooth 6-frame looping RPG walk cycle:
- Frame 1 (Top-Left): Left foot forward contact stride.
- Frame 2 (Top-Center): Weight shift / down recoil on left leg.
- Frame 3 (Top-Right): Passing upright upright stance, right foot lifting through.
- Frame 4 (Bottom-Left): Right foot forward contact stride.
- Frame 5 (Bottom-Center): Weight shift / down recoil on right leg.
- Frame 6 (Bottom-Right): Passing upright stance, left foot lifting through back into Frame 1.`

  const prompt = `Create a pixel art WALK CYCLE sprite sheet for the character facing ${DIRECTION_ANGLES_EN[direction]}.

REFERENCE IMAGES:
- Image 1: South-facing Master Character reference (locks exact identity, clothing, colors, and pixel style).
- Image 2: Standing Idle Anchor specifically facing ${direction} (STRICTLY preserve this exact viewing angle, silhouette, character height, and clothing appearance in every frame!).
- Image 3: Gait-phase pose & cell-spacing blueprint showing the ${cols}x${rows} cell layout, red=left limb / green=right limb stride alternation, subtle vertical walk bob, and foot baseline. Use Image 3 ONLY as pose & spatial timing reference—NEVER draw grey mannequins, grid borders, red/green stick limbs, arrows, or lines in the output!

ANIMATION LAYOUT:
${frameDesc}

STRICT SPRITE SHEET RULES:
1. EVERY frame MUST stay strictly facing ${DIRECTION_ANGLES_EN[direction]} (do NOT turn the character to other angles!).
2. Keep the EXACT same character height, head size, pixel block density, outfit (${bible.outfitDetails}), accessories (${bible.accessoriesAndWeapons}), and locked colors (${bible.colorPalette.join(', ')}).
3. Center each frame inside its equal ${cols}x${rows} grid cell with identical horizontal foot baseline so the animation plays smoothly without sliding or teleporting.
4. Make the leg stride and arm swing clearly visible and readable at ${config.spriteSize}x${config.spriteSize} pixel resolution!
5. ${buildBackgroundRules(chromaHex)}
6. ZERO grid lines, ZERO borders, ZERO numbers, ZERO shadows.`

  const stripImageSize: '1K' | '2K' = settings.imageSize

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.imageModel,
      input: toUserInput([
        { type: 'image', data: master.data, mime_type: master.mime_type },
        { type: 'image', data: anchor.data, mime_type: anchor.mime_type },
        { type: 'image', data: gaitGuideBase64, mime_type: 'image/png' },
        { type: 'text', text: prompt },
      ]) as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: aspectRatio,
        image_size: stripImageSize,
      } as never,
    })
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`${direction} 方向行走序列帧生成失败：模型未返回图像。`)
  }

  return {
    direction,
    interactionId: (interaction as { id?: string }).id || '',
    stripDataUrl: toDataUrl(img.data, img.mimeType),
    cols,
    rows,
    frameCount: config.walkFrameCount,
    chromaHex,
    estimatedCostUsd: estimateImageCostUsd(settings.imageModel, stripImageSize),
  }
}

/**
 * Execute walk strip generation across multiple canonical directions with bounded concurrency.
 */
export async function generateWalkBatch(params: {
  masterDataUrl: string
  anchors: Partial<Record<Direction8, string>>
  directions: Direction8[]
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  settings: ModelSettings
  concurrency?: number
}): Promise<{ results: WalkStripResult[]; errors: { direction: Direction8; message: string }[] }> {
  const {
    masterDataUrl,
    anchors,
    directions,
    config,
    bible,
    chromaHex,
    settings,
    concurrency = 3,
  } = params

  const results: WalkStripResult[] = []
  const errors: { direction: Direction8; message: string }[] = []

  const queue = [...directions]
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const dir = queue.shift()
      if (!dir) break
      const anchorDataUrl = anchors[dir] || masterDataUrl
      try {
        const res = await generateWalkStrip({
          masterDataUrl,
          anchorDataUrl,
          direction: dir,
          config,
          bible,
          chromaHex,
          settings,
        })
        results.push(res)
      } catch (err) {
        errors.push({
          direction: dir,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
  })

  await Promise.all(workers)
  return { results, errors }
}
