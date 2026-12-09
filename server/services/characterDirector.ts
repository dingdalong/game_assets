import {
  normalizeHexColor,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type ModelSettings,
  type QAFrameReport,
} from '../../shared/types.js'
import {
  createGeminiClient,
  extractTextFromInteraction,
  parseDataUrl,
  toUserInput,
} from './geminiClient.js'
import { compactReferencePngBase64 } from './templateRenderer.js'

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

const CHARACTER_BIBLE_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Short catchy character title in Chinese or English' },
    englishPrompt: {
      type: 'string',
      description:
        'Detailed English visual description of the character appearance, clothing, hair, gear, and pixel art style. Must NOT mention any background scene, ground, shadows, or text.',
    },
    silhouetteSummary: {
      type: 'string',
      description: 'Key silhouette landmarks that must remain identical across all 8 angles',
    },
    colorPalette: {
      type: 'array',
      items: { type: 'string' },
      description: '6 to 10 exact hex color codes (e.g. #2B3A67) defining the locked character palette',
    },
    outfitDetails: {
      type: 'string',
      description: 'Exact front, side, and back outfit details (cloak, belt, boots, hair back) so 360 views stay consistent',
    },
    accessoriesAndWeapons: {
      type: 'string',
      description: 'Held items/weapons/gear with explicit left-hand/right-hand or back placement, or "None"',
    },
    proportionsNote: {
      type: 'string',
      description: 'Head-to-body ratio and pixel proportions suited to the target sprite resolution',
    },
    isAsymmetrical: {
      type: 'boolean',
      description: 'True if the character has clearly different left vs right elements (e.g. sword in right hand, shield in left)',
    },
    recommendedChromaHex: {
      type: 'string',
      enum: ['#FF00FF', '#00FF00', '#00FFFF'],
      description:
        'Pick #FF00FF (magenta) by default; pick #00FF00 (green) if the character wears pink/magenta/purple; pick #00FFFF (cyan) if character uses both green and magenta.',
    },
    negativeConstraints: {
      type: 'string',
      description: 'Comma-separated things to avoid (e.g. ground shadow, gradient background, anti-aliasing blur, text labels)',
    },
  },
  required: [
    'name',
    'englishPrompt',
    'silhouetteSummary',
    'colorPalette',
    'outfitDetails',
    'accessoriesAndWeapons',
    'proportionsNote',
    'isAsymmetrical',
    'recommendedChromaHex',
    'negativeConstraints',
  ],
}

export async function buildCharacterBible(
  config: CharacterConfig,
  settings: ModelSettings,
  masterImageDataUrl?: string | null
): Promise<CharacterBible> {
  const ai = createGeminiClient()

  const isHd2dArt = config.sourceRenderMode === 'hd_2d_art'
  const isHdCel = config.sourceRenderMode === 'hd_cel'
  const isHdPixel = config.spriteSize >= 64
  const densityNote = isHd2dArt
    ? `Source Render Mode: HIGH-RESOLUTION NON-PIXEL 2D GAME SPRITE ART (target ${config.spriteSize}x${config.spriteSize} smooth anti-aliased RGBA PNG — NO pixel art, NO pixel blocks, NO retro quantization!). Preserve rich expressive facial features, smooth crisp lineart or painterly brushwork matching the chosen theme, clean readable outer silhouette for transparent-background compositing, and ZERO ground shadows or background haze.`
    : isHdCel
      ? `Source Render Mode: HIGH-RES 2D CEL-SHADED ANIME SPRITE ART (to be quantized cleanly into ${config.spriteSize}x${config.spriteSize} HD pixels downstream) — bold crisp uniform dark ink outlines, flat solid ungraded color fills, hard 2-tone cel shading (ZERO soft painterly airbrush gradients, ZERO thin sketchy pencil lines, ZERO intricate noisy filigree that turns muddy at ${config.spriteSize}px), 3.5 to 4-head heroic proportions, strong unmistakable silhouette, and 12 to 24 cohesive flat colors.`
      : isHdPixel
        ? `Target Game Sprite Resolution: ${config.spriteSize}x${config.spriteSize} logical HD pixels (high-detail HD-2D / 32-bit modern indie pixel art like Octopath Traveler, Blasphemous, Metal Slug, or Owlboy — use 3.5 to 4-head heroic proportions, layered cloth folds, multi-tone metallic/hair shading ramps, expressive eyes/face, ornate weapon/armor trim, and 16 to 32 rich cohesive colors while keeping every pixel edge crisp with zero blur).`
        : `Target Game Sprite Resolution: ${config.spriteSize}x${config.spriteSize} logical retro pixels (classic compact 16-bit SNES/GBA silhouette — bold, iconic, readable forms with 8 to 16 tight colors; avoid microscopic noise that dissolves at ${config.spriteSize}px).`

  const artRole = isHd2dArt
    ? 'Principal 2D Game Character Art Director designing a high-resolution non-pixel 8-directional character sprite'
    : isHdCel
      ? 'Principal 2D Cel-Shaded Game Character Art Director designing a clean anime sprite optimized for crisp pixel downsampling'
      : 'Principal Pixel Art Director designing a game-ready 8-directional character sprite'

  const directive = `You are a ${artRole}.
Convert the user's request into a strict, locked Character Bible JSON so an image generation model can reproduce the EXACT same character across all 8 compass angles and walk animation frames without drift.

Target specifications:
- Art Style Theme: ${STYLE_LABELS[config.style]}
- Camera Perspective: ${PERSPECTIVE_LABELS[config.perspective]}
- ${densityNote}
- User Description: """${config.prompt}"""

Rules:
1. Explicitly describe BACK and SIDE details (back of hair, cape/backpack, boots) so North / NE / NW views don't invent random features.
2. Specify an exact ${isHdPixel ? '10-16' : '6-10'} color hex palette.
3. Choose recommendedChromaHex that has MAXIMUM contrast against the character's palette AND prevents background color-bounce tinting onto the character:
   - Prefer "#00FF00" (chroma green) whenever the character wears purple, magenta, pink, deep indigo/violet clothing/armor, or uses cyberpunk/neon themes (prevents magenta neon glow or purple haze from bleeding onto dark indigo shoulders!).
   - Otherwise prefer "#FF00FF" unless the character wears bright green/lime (in which case pick "#00FFFF").
4. Never include floor shadows, ground tiles, environments, or borders in englishPrompt.`

  const input: Array<Record<string, unknown>> = []
  if (masterImageDataUrl) {
    const rawMaster = parseDataUrl(masterImageDataUrl)
    const compact = compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
    input.push({
      type: 'image',
      data: compact.data,
      mime_type: compact.mime_type,
    })
    input.push({
      type: 'text',
      text: `${directive}\n\nIMPORTANT: The attached image is the ACTUAL approved front-facing (South) master character sprite! Inspect the image pixel-by-pixel and extract its EXACT visible hairstyle, face, armor/outfit colors, weapon hand/design, proportions, and asymmetry into the Character Bible JSON so Step 2 (8-direction turnaround) and Step 3 (animation) match this exact artwork without drift. Infer cohesive side and back details consistent with the visible front design.`,
    })
  } else if (config.referenceImageDataUrl) {
    const rawRef = parseDataUrl(config.referenceImageDataUrl)
    const compact = compactReferencePngBase64(rawRef.data, rawRef.mime_type, 512)
    input.push({
      type: 'image',
      data: compact.data,
      mime_type: compact.mime_type,
    })
    input.push({
      type: 'text',
      text: `${directive}\n\nAlso analyze the attached reference image closely and faithfully preserve the character's identity, colors, hairstyle, and outfit in the Character Bible.`,
    })
  } else {
    input.push({ type: 'text', text: directive })
  }

  const interaction = await ai.interactions.create({
    model: settings.textModel,
    input: toUserInput(input) as never,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: CHARACTER_BIBLE_SCHEMA,
    } as never,
    store: false,
  })

  const rawText = extractTextFromInteraction(interaction)
  const parsed = JSON.parse(rawText) as Partial<CharacterBible>

  const validChroma: ChromaKeyColor =
    parsed.recommendedChromaHex === '#00FF00' || parsed.recommendedChromaHex === '#00FFFF'
      ? parsed.recommendedChromaHex
      : '#FF00FF'

  return {
    name: parsed.name || '像素冒险者',
    englishPrompt: parsed.englishPrompt || config.prompt,
    silhouetteSummary: parsed.silhouetteSummary || 'Clear full-body pixel character silhouette',
    colorPalette:
      Array.isArray(parsed.colorPalette) && parsed.colorPalette.length > 0
        ? parsed.colorPalette.map(normalizeHexColor)
        : ['#1E293B', '#E2E8F0', '#38BDF8', '#F59E0B', '#92400E', '#FDE68A'],
    outfitDetails: parsed.outfitDetails || parsed.englishPrompt || config.prompt,
    accessoriesAndWeapons: parsed.accessoriesAndWeapons || 'None',
    proportionsNote:
      parsed.proportionsNote ||
      (isHd2dArt
        ? `Clean heroic 2D game proportions tailored for ${config.spriteSize}x${config.spriteSize} HD sprites`
        : `Readable proportions tailored for ${config.spriteSize}x${config.spriteSize} pixel grid`),
    isAsymmetrical: Boolean(parsed.isAsymmetrical),
    recommendedChromaHex: validChroma,
    negativeConstraints:
      parsed.negativeConstraints ||
      (isHd2dArt
        ? 'cast shadow, ground shadow, fake checkerboard, background scenery, pixelation, text labels, UI frame'
        : 'cast shadow, ground shadow, checkerboard, gradient background, anti-aliased blur, text labels, UI frame'),
  }
}

const QA_SCHEMA = {
  type: 'object',
  properties: {
    overallScore: { type: 'number', description: '0 to 100 quality score' },
    consistencyScore: { type: 'number', description: '0 to 100 character identity consistency across rows' },
    silhouetteScore: { type: 'number', description: '0 to 100 pixel readability and cleanliness' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          direction: {
            type: 'string',
            enum: ['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE', 'ALL'],
          },
          severity: { type: 'string', enum: ['info', 'warn', 'error'] },
          message: { type: 'string', description: 'Concise issue description in Chinese' },
        },
        required: ['direction', 'severity', 'message'],
      },
    },
    suggestion: { type: 'string', description: 'Actionable next-step improvement advice in Chinese' },
  },
  required: ['overallScore', 'consistencyScore', 'silhouetteScore', 'issues', 'suggestion'],
}

export async function evaluateSpriteSheetQA(
  sheetDataUrl: string,
  bible: CharacterBible,
  settings: ModelSettings
): Promise<QAFrameReport> {
  const ai = createGeminiClient()
  const rawImg = parseDataUrl(sheetDataUrl)
  // Cap QA sheet input to <=1024px so high-res HD 2D sheets (up to 4096x4096 at 512px x 8x8)
  // never inflate vision input tokens or risk request timeouts.
  const parsedImg = compactReferencePngBase64(rawImg.data, rawImg.mime_type, 1024)

  const interaction = await ai.interactions.create({
    model: settings.textModel,
    input: toUserInput([
      {
        type: 'image',
        data: parsedImg.data,
        mime_type: parsedImg.mime_type,
      },
      {
        type: 'text',
        text: `Inspect this 8-direction 2D game character animation sprite sheet (rows top-to-bottom are S, SW, W, NW, N, NE, E, SE; columns are animation frames) for character "${bible.name}".
Expected character design: ${bible.englishPrompt}. Outfit: ${bible.outfitDetails}.
Evaluate visual consistency, direction accuracy, animation smoothness, and transparent background cleanliness. Return a strict JSON report in Chinese.`,
      },
    ]) as never,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: QA_SCHEMA,
    } as never,
    store: false,
  })

  const rawText = extractTextFromInteraction(interaction)
  return JSON.parse(rawText) as QAFrameReport
}

export function getStylePromptText(style: CharacterConfig['style']): string {
  return STYLE_LABELS[style]
}

export function getPerspectivePromptText(perspective: CharacterConfig['perspective']): string {
  return PERSPECTIVE_LABELS[perspective]
}
