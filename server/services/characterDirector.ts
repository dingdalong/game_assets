import { PNG } from 'pngjs'
import {
  DIRECTIONS_8,
  normalizeHexColor,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type MasterEntryAuditIssue,
  type MasterEntryAuditReport,
  type MasterEntryPixelStats,
  type ModelSettings,
  type QAFrameReport,
  type StylePack,
} from '../../shared/types.js'
import { estimateTextCostUsd, getTextThinkingLevel, redactSensitiveText } from '../config.js'
import {
  buildMasterEntryAuditChecklist,
  buildMasterEntryRulesPromptBlock,
  buildStyleGrammarPromptBlock,
  getPerspectivePromptText,
  getStylePromptText,
  MASTER_ENTRY_RULES,
  type MasterEntryRule,
} from './promptBlocks.js'
import {
  callGemini,
  extractInteractionCostUsd,
  extractTextFromInteraction,
  parseDataUrl,
  toUserInput,
} from './geminiClient.js'
import { compactReferencePngBase64 } from './templateRenderer.js'

export {
  buildMasterEntryAuditChecklist,
  buildMasterEntryRulesPromptBlock,
  getPerspectivePromptText,
  getStylePromptText,
  MASTER_ENTRY_RULES,
  type MasterEntryRule,
}

const VALID_QA_DIRECTIONS = new Set<string>([...DIRECTIONS_8, 'ALL'])

/**
 * Safely parse a JSON object from model output (tolerates optional markdown fences
 * or surrounding commentary and never throws SyntaxError on malformed responses).
 */
export function safeParseJsonObject<T extends Record<string, unknown>>(rawText: string): T | null {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return null
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const tryParse = (text: string): T | null => {
    try {
      const val = JSON.parse(text) as unknown
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as T
      }
      return null
    } catch {
      return null
    }
  }
  const direct = tryParse(unfenced)
  if (direct) return direct
  const firstBrace = unfenced.indexOf('{')
  const lastBrace = unfenced.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return tryParse(unfenced.slice(firstBrace, lastBrace + 1))
  }
  return null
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
    characterRightSide: {
      type: 'string',
      description:
        "Everything on the character's OWN ANATOMICAL RIGHT side (which appears on the VIEWER'S LEFT half of a front-facing S portrait): right-hand held item or empty hand, right shoulder/pauldron, hair parting/sweep, eye-patch/scar, prosthetic, cape clasp, belt pouch, etc.",
    },
    characterLeftSide: {
      type: 'string',
      description:
        "Everything on the character's OWN ANATOMICAL LEFT side (which appears on the VIEWER'S RIGHT half of a front-facing S portrait): left-hand held item or empty hand, left shoulder/pauldron, ponytail/braid drape, eye-patch/scar, prosthetic, cape clasp, belt pouch, etc.",
    },
    backDesign: {
      type: 'string',
      description:
        'Complete, physically coherent 180-degree dorsal/back-view design of the character: back hairstyle/headgear, continuous outer back garment structure and hem length (e.g., uninterrupted cape/cloak/coat/robe from shoulders to hem, or bare armor backplate/jacket back), any back-mounted gear (backpack, quiver, wings, sheathed weapon, tail, straps), and back of legs/boots.',
    },
    proportionsNote: {
      type: 'string',
      description: 'Head-to-body ratio and pixel proportions suited to the target sprite resolution',
    },
    isAsymmetrical: {
      type: 'boolean',
      description:
        'True if the character has ANY clearly different left vs right element (single-hand weapon/shield, eye-patch, single shoulder pad, side ponytail, scar, prosthetic limb, asymmetrical cape/sash)',
    },
    recommendedChromaHex: {
      type: 'string',
      enum: ['#FF00FF', '#00FF00', '#00FFFF'],
      description:
        'Pick #00FF00 (green) whenever the character wears red, crimson, orange, pink, magenta, purple, or deep indigo/violet (e.g., red capes, crimson armor, pink/purple garments); pick #FF00FF (magenta) when the character wears green/emerald/teal/lime; pick #00FFFF (cyan) only when the character has both strong green and strong red/magenta.',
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
    'characterRightSide',
    'characterLeftSide',
    'backDesign',
    'proportionsNote',
    'isAsymmetrical',
    'recommendedChromaHex',
    'negativeConstraints',
  ],
}

export async function buildCharacterBible(
  config: CharacterConfig,
  settings: ModelSettings,
  masterImageDataUrl?: string | null,
  stylePack?: StylePack | null
): Promise<CharacterBible> {
  const isHd2dArt = (stylePack?.techSpecs.sourceRenderMode ?? config.sourceRenderMode) === 'hd_2d_art'
  const isHdCel = (stylePack?.techSpecs.sourceRenderMode ?? config.sourceRenderMode) === 'hd_cel'
  const isHdPixel = (stylePack?.techSpecs.defaultSpriteSize ?? config.spriteSize) >= 64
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

  const styleSection = stylePack
    ? `${buildStyleGrammarPromptBlock(stylePack, 'character')}${
        config.palettePreference?.trim()
          ? `\n- Character-Specific Local Color Identity (60-30-10): """${config.palettePreference.trim()}""" (use this distinct palette for this specific character while obeying the global shadow temperature & contrast discipline above!).`
          : '\n- Character-Specific Local Color Identity: Design a distinctive, memorable 60-30-10 color palette unique to THIS character while obeying the global shadow temperature & contrast discipline above.'
      }`
    : `- Art Style Theme: ${getStylePromptText(config.style)}\n- Camera Perspective: ${getPerspectivePromptText(config.perspective)}`

  const directive = `You are a ${artRole}.
Convert the user's request into a strict, locked Character Bible JSON so an image generation model can reproduce the EXACT same character across all 8 compass angles and walk animation frames without drift.

Target specifications:
${styleSection}
- ${densityNote}
- User Description: """${config.prompt}"""

Rules:
1. Explicitly describe BACK and SIDE details (back of hair, cape/backpack, boots) so North / NE / NW views don't invent random features.
2. Specify an exact ${isHdPixel ? '10-16' : '6-10'} color hex palette.
3. Choose recommendedChromaHex that has MAXIMUM contrast against the character's palette AND prevents background color-bounce tinting onto the character:
   - Prefer "#00FF00" (chroma green) whenever the character wears red, crimson, scarlet, orange, pink, magenta, purple, or deep indigo/violet clothing/armor/capes, or uses cyberpunk/neon themes (prevents magenta/pink spill from clashing with red capes or bleeding onto dark indigo armor!).
   - Prefer "#FF00FF" (magenta) whenever the character wears green, emerald, olive, lime, or teal clothing/hair/armor without strong red/purple.
   - Prefer "#00FFFF" (cyan) only if the character prominently features BOTH green AND red/magenta/purple.
4. Never include floor shadows, ground tiles, environments, or borders in englishPrompt.
5. ANATOMICAL LEFT/RIGHT CHIRALITY LOCK: Always populate characterRightSide and characterLeftSide strictly in the character's OWN body anatomy (NEVER confuse viewer screen sides with character body sides! In a front-facing S portrait, the VIEWER'S LEFT half of the image IS the character's RIGHT side, and the VIEWER'S RIGHT half IS the character's LEFT side). Record EVERY left/right difference — held weapons, shields, empty hands, single pauldrons, hair sweep/ponytail tail, eye-patches, scars, prosthetics, sash/belt buckles.
6. ORIGINALITY LOCK: Always synthesize a 100% original character design with zero resemblance to recognizable commercial game, anime, or film IP characters or trademarked logos.`

  const input: Array<Record<string, unknown>> = []
  if (masterImageDataUrl) {
    const rawMaster = parseDataUrl(masterImageDataUrl)
    const compact = await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
    input.push({
      type: 'image',
      data: compact.data,
      mime_type: compact.mime_type,
    })
    input.push({
      type: 'text',
      text: `${directive}\n\nIMPORTANT: The attached image is the ACTUAL approved front-facing (South) master character sprite! Inspect the image pixel-by-pixel:
- Everything visible on the VIEWER'S LEFT half of the portrait belongs to characterRightSide (the character's OWN anatomical right arm/hand/shoulder/side).
- Everything visible on the VIEWER'S RIGHT half of the portrait belongs to characterLeftSide (the character's OWN anatomical left arm/hand/shoulder/side).
Extract the EXACT visible hairstyle, face, armor/outfit colors (true hex codes from the image), held items/empty hand per side, proportions, and ALL left/right asymmetries into the Character Bible JSON so Step 2 (8-direction turnaround) and Step 3 (animation) match this exact artwork without flipping left and right. Infer cohesive side and back details consistent with the visible front design.`,
    })
  } else if (config.referenceImageDataUrl) {
    const rawRef = parseDataUrl(config.referenceImageDataUrl)
    const compact = await compactReferencePngBase64(rawRef.data, rawRef.mime_type, 512)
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

  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput(input),
      generation_config: {
        thinking_level: getTextThinkingLevel('bible_generate', settings.textModel),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CHARACTER_BIBLE_SCHEMA,
      },
      store: false,
    },
    { label: 'character:bible', background: false }
  )

  const rawText = extractTextFromInteraction(interaction)
  const parsed = safeParseJsonObject<Partial<CharacterBible>>(rawText) ?? {}

  let validChroma: ChromaKeyColor =
    parsed.recommendedChromaHex === '#00FF00' || parsed.recommendedChromaHex === '#00FFFF'
      ? parsed.recommendedChromaHex
      : '#FF00FF'

  if (masterImageDataUrl) {
    try {
      const rawBuf = Buffer.from(parseDataUrl(masterImageDataUrl).data, 'base64')
      validChroma = pickSafestChromaKeyFromPng(rawBuf, validChroma).chromaHex
    } catch (err) {
      console.warn(
        '[characterDirector] Chroma auto-pick failed on master image, keeping AI choice:',
        redactSensitiveText(err instanceof Error ? err.message : String(err))
      )
    }
  }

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
    characterRightSide: parsed.characterRightSide || '',
    characterLeftSide: parsed.characterLeftSide || '',
    backDesign: parsed.backDesign || '',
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

const MASTER_VISION_LOCK_SCHEMA = {
  type: 'object',
  properties: {
    colorPalette: {
      type: 'array',
      items: { type: 'string' },
      description: '6 to 10 exact #RRGGBB hex codes actually present in this rendered character sprite',
    },
    characterRightSide: {
      type: 'string',
      description:
        "Everything visible on the character's OWN ANATOMICAL RIGHT side (= VIEWER'S LEFT half of this front-facing portrait): right-hand held item or empty hand, right shoulder/armor, hair sweep, eye-patch/scar, prosthetic, cape clasp, etc.",
    },
    characterLeftSide: {
      type: 'string',
      description:
        "Everything visible on the character's OWN ANATOMICAL LEFT side (= VIEWER'S RIGHT half of this front-facing portrait): left-hand held item or empty hand, left shoulder/armor, ponytail/braid drape, eye-patch/scar, prosthetic, cape clasp, etc.",
    },
    accessoriesAndWeapons: {
      type: 'string',
      description: 'Concise summary of held items/weapons/gear clearly naming anatomical right hand vs left hand',
    },
    outfitDetails: {
      type: 'string',
      description: 'Front, side, and consistent inferred back outfit details matching the actual rendered artwork',
    },
    backDesign: {
      type: 'string',
      description:
        'Physically coherent dorsal/back-view design inferred strictly from this front artwork: back of hairstyle, continuous outer back garment drape and hem length (if a cape/cloak/coat/robe peeks behind the body, specify its continuous uninterrupted back coverage from shoulders to hem!), back-mounted gear, and back of boots.',
    },
    silhouetteSummary: {
      type: 'string',
      description: 'Key silhouette landmarks visible in the actual rendered artwork',
    },
    isAsymmetrical: {
      type: 'boolean',
      description: 'True if characterRightSide and characterLeftSide differ in ANY visible way',
    },
  },
  required: [
    'colorPalette',
    'characterRightSide',
    'characterLeftSide',
    'accessoriesAndWeapons',
    'outfitDetails',
    'backDesign',
    'silhouetteSummary',
    'isAsymmetrical',
  ],
}

/**
 * Lightweight post-master workflow vision lock (<$0.001):
 * Inspects the ACTUAL rendered front-facing (South) master image and locks true palette colors
 * plus anatomical characterRightSide / characterLeftSide details back into the CharacterBible
 * so downstream Step 2 (8-dir turnaround) & Step 3 (animation) stay 100% faithful to the real sprite.
 */
export async function syncBibleFromMasterImage(
  currentBible: CharacterBible,
  masterImageDataUrl: string,
  settings: ModelSettings,
  editInstruction?: string
): Promise<CharacterBible> {
  const rawMaster = parseDataUrl(masterImageDataUrl)
  const compact = await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
  const editNote = editInstruction
    ? `\nThe user just edited this sprite with instruction: "${editInstruction}". Make sure the updated details reflect the new image accurately.`
    : ''

  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput([
        {
          type: 'image',
          data: compact.data,
          mime_type: compact.mime_type,
        },
        {
          type: 'text',
          text: `Inspect this ACTUAL front-facing (South) 2D game character master sprite for "${currentBible.name}" and lock its exact visual ground truth for downstream 8-direction anchor and animation generation.${editNote}

STRICT ANATOMY RULE (DO NOT CONFUSE SCREEN SIDES WITH CHARACTER BODY SIDES!):
- The character is facing TOWARD the viewer (South).
- Everything on the VIEWER'S LEFT half of the image = characterRightSide (the character's OWN anatomical right hand/arm/shoulder/hair/gear).
- Everything on the VIEWER'S RIGHT half of the image = characterLeftSide (the character's OWN anatomical left hand/arm/shoulder/hair/gear).

Record EVERY visible detail on each side (weapons, shields, empty hands, single pauldrons, hair parting or ponytail direction, eye-patches, scars, prosthetics, cape drape, belt pouches) and extract the 6–10 true #RRGGBB hex colors actually rendered on the character. Keep side/back outfit details cohesive with the front.`,
        },
      ]),
      generation_config: {
        thinking_level: getTextThinkingLevel('bible_sync', settings.textModel),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: MASTER_VISION_LOCK_SCHEMA,
      },
      store: false,
    },
    { label: 'character:sync-bible-master', background: false }
  )

  const rawText = extractTextFromInteraction(interaction)
  const patch = safeParseJsonObject<Partial<CharacterBible>>(rawText) ?? {}

  let verifiedChroma: ChromaKeyColor = currentBible.recommendedChromaHex
  try {
    const rawBuf = Buffer.from(rawMaster.data, 'base64')
    verifiedChroma = pickSafestChromaKeyFromPng(rawBuf, currentBible.recommendedChromaHex).chromaHex
  } catch (err) {
    console.warn(
      '[characterDirector] Chroma verification failed on master PNG, keeping existing key:',
      redactSensitiveText(err instanceof Error ? err.message : String(err))
    )
  }

  return {
    ...currentBible,
    colorPalette:
      Array.isArray(patch.colorPalette) && patch.colorPalette.length > 0
        ? patch.colorPalette.map(normalizeHexColor)
        : currentBible.colorPalette,
    characterRightSide: patch.characterRightSide || currentBible.characterRightSide || '',
    characterLeftSide: patch.characterLeftSide || currentBible.characterLeftSide || '',
    accessoriesAndWeapons: patch.accessoriesAndWeapons || currentBible.accessoriesAndWeapons,
    outfitDetails: patch.outfitDetails || currentBible.outfitDetails,
    backDesign: patch.backDesign || currentBible.backDesign || '',
    silhouetteSummary: patch.silhouetteSummary || currentBible.silhouetteSummary,
    isAsymmetrical:
      typeof patch.isAsymmetrical === 'boolean' ? patch.isAsymmetrical : currentBible.isAsymmetrical,
    recommendedChromaHex: verifiedChroma,
  }
}

/**
 * Pure Node ($0) Real-Pixel Chroma-Key Safety Analyzer.
 * Inspects every opaque foreground pixel of the actual rendered character PNG against the 3 standard
 * chroma keys (`#00FF00` Green, `#FF00FF` Magenta, `#00FFFF` Cyan) in both HSV hue distance and RGB
 * distance, selecting the backdrop color with the lowest color-spill risk (e.g., automatically picks
 * `#00FF00` Green for red-caped / crimson / purple heroes and `#FF00FF` Magenta for green-clad heroes).
 */
export function pickSafestChromaKeyFromPng(
  pngBuffer: Buffer,
  preferredFallback: ChromaKeyColor = '#00FF00'
): {
  chromaHex: ChromaKeyColor
  scores: Record<ChromaKeyColor, number>
  sampledPixels: number
} {
  const candidates: Array<{ hex: ChromaKeyColor; rgb: [number, number, number]; hueDeg: number }> = [
    { hex: '#00FF00', rgb: [0, 255, 0], hueDeg: 120 },
    { hex: '#FF00FF', rgb: [255, 0, 255], hueDeg: 300 },
    { hex: '#00FFFF', rgb: [0, 255, 255], hueDeg: 180 },
  ]
  const zeroScores: Record<ChromaKeyColor, number> = {
    '#00FF00': 0,
    '#FF00FF': 0,
    '#00FFFF': 0,
  }
  let png: PNG
  try {
    png = PNG.sync.read(pngBuffer)
  } catch {
    return { chromaHex: preferredFallback, scores: zeroScores, sampledPixels: 0 }
  }

  const total = png.width * png.height
  if (total === 0) {
    return { chromaHex: preferredFallback, scores: zeroScores, sampledPixels: 0 }
  }

  const stride = Math.max(1, Math.floor(total / 24000))
  const huePenalty = [0, 0, 0]
  const nearRgb = [0, 0, 0]
  let sampled = 0

  for (let idx = 0; idx < total; idx += stride) {
    const o = idx * 4
    if (png.data[o + 3] < 160) continue
    const r = png.data[o]
    const g = png.data[o + 1]
    const b = png.data[o + 2]
    sampled++

    const rf = r / 255
    const gf = g / 255
    const bf = b / 255
    const max = Math.max(rf, gf, bf)
    const min = Math.min(rf, gf, bf)
    const delta = max - min
    const sat = max > 0 ? delta / max : 0
    const isChromatic = sat >= 0.2 && max >= 0.16
    let hue = 0
    if (isChromatic && delta > 1e-5) {
      if (max === rf) hue = 60 * (((gf - bf) / delta) % 6)
      else if (max === gf) hue = 60 * ((bf - rf) / delta + 2)
      else hue = 60 * ((rf - gf) / delta + 4)
      if (hue < 0) hue += 360
    }

    for (let c = 0; c < 3; c++) {
      const cand = candidates[c]
      const distRgb = Math.hypot(r - cand.rgb[0], g - cand.rgb[1], b - cand.rgb[2])
      if (distRgb < 145) nearRgb[c] += (145 - distRgb) / 145
      if (isChromatic) {
        let dh = Math.abs(hue - cand.hueDeg)
        if (dh > 180) dh = 360 - dh
        // Smooth quadratic angular penalty inside ±85° weighted by chroma saturation
        if (dh < 85) {
          const t = 1 - dh / 85
          huePenalty[c] += t * t * (0.4 + 0.6 * sat)
        }
      }
    }
  }

  if (sampled < 20) {
    return { chromaHex: preferredFallback, scores: zeroScores, sampledPixels: sampled }
  }

  const scores: Record<ChromaKeyColor, number> = {
    '#00FF00': 0,
    '#FF00FF': 0,
    '#00FFFF': 0,
  }
  let bestHex: ChromaKeyColor = '#00FF00'
  let bestScore = Infinity

  for (let c = 0; c < 3; c++) {
    const hex = candidates[c].hex
    // Small tie-break prefers #00FF00 > #FF00FF > #00FFFF when two candidates are equally clean
    const tieBreak = c * 0.002
    const score = (huePenalty[c] * 2.4 + nearRgb[c] * 1.8) / sampled + tieBreak
    scores[hex] = Number(score.toFixed(4))
    if (score < bestScore) {
      bestScore = score
      bestHex = hex
    }
  }

  return { chromaHex: bestHex, scores, sampledPixels: sampled }
}

const BACK_VISION_LOCK_SCHEMA = {
  type: 'object',
  properties: {
    backDesign: {
      type: 'string',
      description:
        'Exact pixel-verified dorsal/back design actually visible in this 180-degree back-view sprite: back hairstyle/headgear, exact outer garment structure/continuity/hem shape/length (cape, cloak, coat, jacket, armor backplate), back-mounted gear (backpack, quiver, wings, scabbard, tail, straps), and back of legs/boots.',
    },
    outfitDetails: {
      type: 'string',
      description:
        'Updated cohesive Front / Side / Back outfit description preserving the original Front details while locking the Back details strictly to what is visibly rendered in this back-view image.',
    },
  },
  required: ['backDesign', 'outfitDetails'],
}

/**
 * Lightweight post-back-view workflow vision lock (<$0.001):
 * Inspects the ACTUAL rendered 180-degree back-view (North) anchor and locks the true dorsal design
 * (garment drape/continuity, back hair, backpack/wings/gear, hem shape) into CharacterBible
 * so NW/NE/E/W turnaround angles and Step 3 back-facing animations stay 100% consistent.
 */
export async function syncBibleFromBackImage(
  currentBible: CharacterBible,
  backImageDataUrl: string,
  settings: ModelSettings,
  editInstruction?: string
): Promise<CharacterBible> {
  const rawBack = parseDataUrl(backImageDataUrl)
  const compact = await compactReferencePngBase64(rawBack.data, rawBack.mime_type, 512)
  const editNote = editInstruction
    ? `\nThe user just edited this back view with instruction: "${editInstruction}". Make sure backDesign strictly reflects this edited image.`
    : ''

  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput([
        {
          type: 'image',
          data: compact.data,
          mime_type: compact.mime_type,
        },
        {
          type: 'text',
          text: `Inspect this ACTUAL 180-degree back-facing (North) 2D game character sprite for "${currentBible.name}" and lock its exact visible back design for downstream back-diagonal (NW/NE), side-profile (E/W), and animation consistency.${editNote}

Existing outfit summary (keep Front details intact, lock Back details to the actual image):
${currentBible.outfitDetails}

Describe objectively and precisely EVERY structure visible from behind in this image:
- Back of hair / ponytail / hood / helmet
- Outer back garment continuity, attachment at shoulders/neck, folds, splits/slits, trim, and exact hem length (e.g., whether a cape/cloak/coat covers the back continuously from collar to calf, or is split/cropped, or shows bare armor/shirt back)
- Any back-mounted gear (backpack, quiver, wings, scabbard, straps, tail, pouches)
- Back of legs, greaves, boots/heels.`,
        },
      ]),
      generation_config: {
        thinking_level: getTextThinkingLevel('bible_sync', settings.textModel),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: BACK_VISION_LOCK_SCHEMA,
      },
      store: false,
    },
    { label: 'character:sync-bible-back', background: false }
  )

  const rawText = extractTextFromInteraction(interaction)
  const patch = safeParseJsonObject<{ backDesign?: string; outfitDetails?: string }>(rawText) ?? {}

  return {
    ...currentBible,
    backDesign: patch.backDesign?.trim() || currentBible.backDesign || '',
    outfitDetails: patch.outfitDetails?.trim() || currentBible.outfitDetails,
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
): Promise<{ report: QAFrameReport; estimatedCostUsd: number }> {
  const rawImg = parseDataUrl(sheetDataUrl)
  // Cap QA sheet input to <=1024px so high-res HD 2D sheets (up to 4096x4096 at 512px x 8x8)
  // never inflate vision input tokens or risk request timeouts.
  const parsedImg = await compactReferencePngBase64(rawImg.data, rawImg.mime_type, 1024)

  const interaction = await callGemini(
    {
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
      ]),
      generation_config: {
        thinking_level: getTextThinkingLevel('single_audit', settings.textModel),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: QA_SCHEMA,
      },
      store: false,
    },
    { label: 'character:qa', background: false }
  )

  const estimatedCostUsd = extractInteractionCostUsd(
    settings.textModel,
    interaction,
    estimateTextCostUsd(1, { model: settings.textModel, taskKind: 'single_audit', imageCount: 1 })
  )
  const rawText = extractTextFromInteraction(interaction)
  const parsed = safeParseJsonObject<Partial<QAFrameReport>>(rawText)
  if (!parsed) {
    console.warn(
      `[characterDirector] evaluateSpriteSheetQA received malformed JSON (len=${rawText.length}), returning safe fallback report`
    )
    return {
      report: {
        overallScore: 0,
        consistencyScore: 0,
        silhouetteScore: 0,
        issues: [
          {
            direction: 'ALL',
            severity: 'warn',
            message: '质检模型返回内容未能解析为标准 JSON，已自动降级兜底，请重试一次视觉质检。',
          },
        ],
        suggestion: '本次视觉质检响应解析异常，建议重新运行一次 QA 获取完整评分与分方向诊断。',
      },
      estimatedCostUsd,
    }
  }

  const clampScore = (v: unknown, def: number) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : def
  }
  const issues: QAFrameReport['issues'] = Array.isArray(parsed.issues)
    ? parsed.issues
        .map((it) => {
          const rec = (it && typeof it === 'object' ? it : {}) as Record<string, unknown>
          const rawDir = String(rec.direction || 'ALL').trim().toUpperCase()
          const direction = (VALID_QA_DIRECTIONS.has(rawDir) ? rawDir : 'ALL') as Direction8 | 'ALL'
          const severity: QAFrameReport['issues'][number]['severity'] =
            rec.severity === 'error' || rec.severity === 'warn' || rec.severity === 'info'
              ? rec.severity
              : 'info'
          const message = String(rec.message || '').trim()
          return { direction, severity, message }
        })
        .filter((it) => Boolean(it.message))
    : []

  return {
    report: {
      overallScore: clampScore(parsed.overallScore, 75),
      consistencyScore: clampScore(parsed.consistencyScore, 75),
      silhouetteScore: clampScore(parsed.silhouetteScore, 75),
      issues,
      suggestion:
        String(parsed.suggestion || '').trim() ||
        '已完成 8 方向动作视觉质检，可按分方向提示针对性微调异常帧。',
    },
    estimatedCostUsd,
  }
}

export function inspectMasterEntryPixels(pngBuffer: Buffer): {
  stats: MasterEntryPixelStats
  darkSlatePreviewPng: Buffer
} {
  const png = PNG.sync.read(pngBuffer)
  const { width: w, height: h, data } = png
  const total = Math.max(1, w * h)

  const corners: Array<[number, number]> = [
    [0, 0],
    [w - 1, 0],
    [0, h - 1],
    [w - 1, h - 1],
  ]
  let transparentCorners = 0
  for (const [cx, cy] of corners) {
    if (data[(cy * w + cx) * 4 + 3] < 24) transparentCorners++
  }
  const hasNativeAlpha = transparentCorners >= 3

  let opaqueCount = 0
  let semiHaloCount = 0
  let touchesCanvasEdge = false

  // Composite onto dark slate #1A1F27 (26, 31, 39) so white cutout halos & translucent fog pop visually
  const preview = new PNG({ width: w, height: h })
  const marginBand = Math.max(2, Math.round(Math.min(w, h) * 0.008))

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      const a = data[o + 3]
      const af = a / 255
      if (hasNativeAlpha) {
        if (a > 200) {
          opaqueCount++
          if (x < marginBand || x >= w - marginBand || y < marginBand || y >= h - marginBand) {
            touchesCanvasEdge = true
          }
        } else if (a >= 16 && a <= 200) {
          semiHaloCount++
        }
      }
      preview.data[o] = Math.round(data[o] * af + 26 * (1 - af))
      preview.data[o + 1] = Math.round(data[o + 1] * af + 31 * (1 - af))
      preview.data[o + 2] = Math.round(data[o + 2] * af + 39 * (1 - af))
      preview.data[o + 3] = 255
    }
  }

  return {
    stats: {
      width: w,
      height: h,
      hasNativeAlpha,
      touchesCanvasEdge,
      opaqueFillRatio: Number((opaqueCount / total).toFixed(3)),
      semiHaloRatio: Number((semiHaloCount / total).toFixed(3)),
    },
    darkSlatePreviewPng: PNG.sync.write(preview),
  }
}

const MASTER_ENTRY_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    passed: { type: 'boolean' },
    artQualityScore: { type: 'number', description: '0 to 100 overall art craft & readability score' },
    anchorReadinessScore: {
      type: 'number',
      description: '0 to 100 suitability for 8-direction turnaround and walk animation generation',
    },
    framingScore: {
      type: 'number',
      description: '0 to 100 framing, margin safety, and straight-on front pose score',
    },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
          category: {
            type: 'string',
            enum: ['framing', 'transparency', 'pose_symmetry', 'occlusion', 'art_quality'],
          },
          description: { type: 'string', description: 'Concise Chinese diagnosis' },
        },
        required: ['severity', 'category', 'description'],
      },
    },
    summary: { type: 'string', description: 'Concise 1-2 sentence Chinese verdict' },
    suggestedEditPrompt: {
      type: 'string',
      description:
        'If there are any issues, one concise Chinese edit instruction that can be fed directly to master local refinement; empty string if clean.',
    },
  },
  required: [
    'passed',
    'artQualityScore',
    'anchorReadinessScore',
    'framingScore',
    'issues',
    'summary',
    'suggestedEditPrompt',
  ],
}

/**
 * Low-cost (<$0.001) Entry Artwork Audit Gate before committing to expensive 8-dir turnaround & Omni video.
 * Composites transparent RGBA master onto dark slate #1A1F27 so white halos/fog stand out, then
 * enforces server-side `strictPass` combining deterministic pixel checks + VLM rubric scores.
 */
export async function auditMasterEntry(params: {
  masterImageDataUrl: string
  bible?: CharacterBible | null
  settings?: ModelSettings
  skipVisionAudit?: boolean
}): Promise<{ report: MasterEntryAuditReport; estimatedCostUsd: number }> {
  const raw = parseDataUrl(params.masterImageDataUrl)
  const rawBuf = Buffer.from(raw.data, 'base64')
  const { stats, darkSlatePreviewPng } = inspectMasterEntryPixels(rawBuf)

  const deterministicIssues: MasterEntryAuditIssue[] = []
  if (stats.hasNativeAlpha && stats.touchesCanvasEdge) {
    deterministicIssues.push({
      severity: 'major',
      category: 'framing',
      description: '角色头顶、脚底或武器边缘紧贴画布边界，转向或走步时可能被裁切。',
    })
  }
  if (stats.hasNativeAlpha && stats.semiHaloRatio > 0.08) {
    deterministicIssues.push({
      severity: 'major',
      category: 'transparency',
      description: `外围存在较多半透明雾边/光晕（占画布 ${Math.round(stats.semiHaloRatio * 100)}%），易在像素化或视频抽帧时产生脏边。`,
    })
  }
  if (stats.hasNativeAlpha && stats.opaqueFillRatio < 0.03) {
    deterministicIssues.push({
      severity: 'blocker',
      category: 'framing',
      description: '前景有效像素占比过低（疑似空图或主体极小），建议重新生成正面定妆。',
    })
  }

  if (params.skipVisionAudit || !params.settings) {
    const hasBad = deterministicIssues.some((i) => i.severity === 'blocker' || i.severity === 'major')
    const framingScore = stats.touchesCanvasEdge ? 62 : 90
    const strictPass = !hasBad
    return {
      report: {
        passed: strictPass,
        strictPass,
        artQualityScore: strictPass ? 85 : 68,
        anchorReadinessScore: strictPass ? 86 : 64,
        framingScore,
        summary: strictPass
          ? '本地像素入口体检通过（透明边界干净、四边留白安全），可直接进入 8 向锚点。'
          : deterministicIssues[0]?.description || '检测到构图或透明边缘问题，建议先微调再进入转向。',
        issues: deterministicIssues,
        suggestedEditPrompt: stats.touchesCanvasEdge
          ? '将角色整体略微缩小居中，确保头顶、鞋底和武器尖端四周各留出 12% 以上纯透明安全边距'
          : stats.semiHaloRatio > 0.08
            ? '清除角色外围所有半透明光晕、发光雾气和地面投影，保持利落干净的纯透明外轮廓'
            : '',
        pixelStats: stats,
        auditedAt: new Date().toISOString(),
      },
      estimatedCostUsd: 0,
    }
  }

  const compactPreview = await compactReferencePngBase64(
    darkSlatePreviewPng.toString('base64'),
    'image/png',
    512
  )
  const resp = await callGemini(
    {
      model: params.settings!.textModel,
      input: toUserInput([
        { type: 'image', data: compactPreview.data, mime_type: compactPreview.mime_type },
        {
          type: 'text',
          text: `You are an uncompromising 2D Game Character Art Director performing an ENTRY AUDIT GATE before expensive 8-direction turnaround & animation generation.
NOTE: Transparent alpha pixels have been composited over uniform dark slate (#1A1F27) so white cutout fringes, opaque remnants, and foggy auras are clearly visible. Do NOT flag the uniform dark slate backdrop itself as an error — ONLY flag leftover white fringes, colored chroma halos, baked floor shadows, or missing transparency.
${params.bible ? `Character brief: "${params.bible.name}" — ${params.bible.englishPrompt}` : ''}

Measured local pixel telemetry:
- Native transparent corners: ${stats.hasNativeAlpha ? 'YES' : 'NO (opaque backdrop)'}
- Touches canvas border (clipping risk): ${stats.touchesCanvasEdge ? 'YES' : 'NO'}
- Translucent halo ratio: ${(stats.semiHaloRatio * 100).toFixed(1)}%

Check EVERY shared pipeline rule strictly (any clear violation is a "major" or "blocker" issue):
${buildMasterEntryAuditChecklist()}

Set passed=true ONLY if artQualityScore >= 75, anchorReadinessScore >= 72, framingScore >= 72, and ZERO blocker/major issues exist.
Return strict JSON in concise Chinese.`,
        },
      ]),
      generation_config: {
        thinking_level: getTextThinkingLevel('single_audit', params.settings!.textModel),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: MASTER_ENTRY_AUDIT_SCHEMA,
      },
      store: false,
    },
    { label: 'character:audit-master', background: false }
  )

  const parsed = safeParseJsonObject<Partial<MasterEntryAuditReport>>(
    extractTextFromInteraction(resp)
  ) ?? {}
  const clampScore = (v: unknown, def: number) =>
    Math.max(0, Math.min(100, Math.round(Number(v) || def)))
  const artQualityScore = clampScore(parsed.artQualityScore, 80)
  const anchorReadinessScore = clampScore(parsed.anchorReadinessScore, 80)
  const framingScore = clampScore(parsed.framingScore, stats.touchesCanvasEdge ? 65 : 85)

  const vlmIssues: MasterEntryAuditIssue[] = Array.isArray(parsed.issues)
    ? parsed.issues
        .map((it) => ({
          severity: (it.severity === 'blocker' || it.severity === 'major'
            ? it.severity
            : 'minor') as MasterEntryAuditIssue['severity'],
          category: (it.category || 'art_quality') as MasterEntryAuditIssue['category'],
          description: String(it.description || '').trim(),
        }))
        .filter((it) => Boolean(it.description))
    : []

  const mergedIssues = [...deterministicIssues, ...vlmIssues].slice(0, 6)
  const hasBlockerOrMajor = mergedIssues.some(
    (it) => it.severity === 'blocker' || it.severity === 'major'
  )
  const strictPass =
    Boolean(parsed.passed) &&
    artQualityScore >= 75 &&
    anchorReadinessScore >= 72 &&
    framingScore >= 72 &&
    !hasBlockerOrMajor

  return {
    report: {
      passed: strictPass,
      strictPass,
      artQualityScore,
      anchorReadinessScore,
      framingScore,
      summary:
        String(parsed.summary || '').trim() ||
        (strictPass
          ? '正面定妆构图端正、轮廓干净，满足 8 向锚点与动作管线标准。'
          : '检测到构图、朝向或边缘隐患，建议先局部微调再进入 8 向锚点。'),
      issues: mergedIssues,
      suggestedEditPrompt: String(parsed.suggestedEditPrompt || '').trim() || undefined,
      pixelStats: stats,
      auditedAt: new Date().toISOString(),
    },
    estimatedCostUsd: extractInteractionCostUsd(
      params.settings!.textModel,
      resp,
      estimateTextCostUsd(1, {
        model: params.settings!.textModel,
        taskKind: 'single_audit',
        imageCount: 1,
      })
    ),
  }
}
