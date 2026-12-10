/**
 * Phase 3: Scene Workshop AI Director
 * - Generates StylePack-locked cohesive Master Scene concepts (`整张场景定调图`, opaque `16:9` or `1:1`)
 *   following commercial figure-ground value recession (20–35% softer contrast/saturation so characters pop).
 * - Generates seamless edge-to-edge top-down Ground Tiles (`无缝地砖`, `background: 'opaque'`, `1:1`).
 * - Exploits Gemini Nano Banana 3 native **Registered Layer Decomposition** (leaving `background`
 *   as `'auto'` + `mime_type: 'image/png'` + `thinking_level: 'high'` + `timeoutMs: 300_000`) to split
 *   one cohesive master scene into 3–5 pixel-registered full-canvas PNG layers (Layer 0 opaque clean
 *   ground/sky backdrop + Layers 1..N native transparent RGBA foreground/midground structures & foliage)
 *   in a single turn with ZERO re-centering or cropping!
 * - Supports targeted single-object transparent prop extraction (`定向提取单个透明物件`) and automated
 *   Gemini 4 Vision figure-ground readability auditing.
 */

import { PNG } from 'pngjs'
import {
  resolveWorldMetrics,
  type GeminiImageSize,
  type ModelSettings,
  type PerspectiveMode,
  type PixelArtStyle,
  type SceneAspectRatio,
  type SceneLayerRole,
  type SceneReadabilityAudit,
  type StylePack,
} from '../../shared/types.js'
import { estimateImageCostUsd } from '../config.js'
import {
  createGeminiClient,
  extractAllImagesFromInteraction,
  extractImageFromInteraction,
  extractTextFromInteraction,
  parseDataUrl,
  toDataUrl,
  toUserInput,
  withGeminiRetry,
} from './geminiClient.js'
import { compactReferencePngBase64 } from './templateRenderer.js'
import { getPerspectivePromptText } from './characterDirector.js'
import {
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
} from './styleDirector.js'

const IMAGE_MODEL = 'gemini-nano-banana-3' as const

function buildFreeSceneStyleBlock(
  style: PixelArtStyle,
  perspective: PerspectiveMode,
  isPixel: boolean
): string {
  const perspText = getPerspectivePromptText(perspective)
  return [
    'ENVIRONMENT ART DIRECTION (FREE MODE):',
    `- Style Family: ${style.replace(/_/g, ' ')} 2D RPG game environment art`,
    `- Camera Perspective: ${perspText}`,
    '- Gameplay Value Hierarchy: Environment recedes 20–35% softer in contrast and saturation than foreground playable characters, using soft color-hold internal lines and ZERO harsh heavy black outer borders.',
    isPixel
      ? '- Pixel Fidelity: Consistent crisp pixel texel density with soft hue-shifted environment shading, zero mixed pixel sizes.'
      : '- High-Res 2D Fidelity: Clean hand-crafted 2D game background illustration with cohesive brushwork/cel shading, zero photorealistic noise.',
  ].join('\n')
}

/**
 * Pure prompt builder for generating a cohesive Master Scene concept ready for Layer Decomposition.
 */
export function buildMasterScenePrompt(params: {
  prompt: string
  aspectRatio: SceneAspectRatio
  stylePack?: StylePack | null
  sceneHeightHeroes?: number
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.fusion.artRoute === 'pixel' : false
  const wm = resolveWorldMetrics(params.stylePack, isPixel)
  const sceneHeroes = params.sceneHeightHeroes ?? wm.sceneHeightHeroes
  const heroPct = Math.round(100 / Math.max(2, sceneHeroes))
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'scene_tile')
    : buildFreeSceneStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        isPixel
      )
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE cohesive, game-ready 2D RPG environment scene illustration (${params.aspectRatio}) designed for playable characters to walk through AND for clean multi-layer decomposition.

SCENE BRIEF:
- ${params.prompt.trim()}

WORLD SCALE ANCHOR (UNIFIED METRIC RULER):
- A standard adult hero character stands ~${heroPct}% of the vertical frame height (${sceneHeroes.toFixed(1)}× hero heights fit top-to-bottom).
- Calibrate architectural & prop scale against that invisible hero: standard doorways ~1.35× hero height, wooden fences/railings ~0.6× hero height, lamp posts / pillars ~2.0–2.5× hero height, stone paving blocks proportional to walkable footsteps.

COMMERCIAL ENVIRONMENT & DECOMPOSITION COMPOSITION RULES:
- Clear depth separation across 3–4 distinct visual planes:
  1. Walkable open ground plane in the lower/center band (clean, uncluttered floor surface ready for playable sprites to stand and run on).
  2. Midground architectural structures, pillars, lanterns, boulders, or trees placed cleanly along the left/right edges or upper terrace.
  3. Distant horizon / background backdrop receding softly with gentle atmospheric depth.
- STRICT FIGURE-GROUND RECESSION: Keep environment saturation and contrast 20–35% calmer than hero sprites so future characters standing in this scene pop immediately without visual noise.
- STRICTLY ZERO playable characters, ZERO people, ZERO animals, ZERO monsters, ZERO UI overlays, ZERO text, ZERO watermarks, ZERO picture frames or borders — fill 100% edge-to-edge.

${styleBlock}`
}

/**
 * Pure prompt builder for generating a seamlessly tileable top-down ground texture (`background: 'opaque'`).
 */
export function buildSeamlessGroundTilePrompt(params: {
  prompt: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.fusion.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'scene_tile')
    : buildFreeSceneStyleBlock(
        params.fallbackStyle || 'anime_cel',
        params.fallbackPerspective || 'topdown_34',
        isPixel
      )
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE seamlessly tileable 1:1 top-down game ground texture tile filling 100% edge-to-edge.

GROUND MATERIAL BRIEF:
- ${params.prompt.trim()}

SEAMLESS TILEABLE RULES:
- Left edge MUST wrap seamlessly into the right edge, and top edge MUST wrap seamlessly into the bottom edge with ZERO visible seam lines, ZERO repeating high-contrast focal spots, and even diffuse ambient lighting across all 4 borders.
- Calm, low-noise gameplay surface (25–35% softer contrast than characters) so playable sprites walking across it stay 100% legible.
- STRICTLY ZERO characters, ZERO large vertical trees/buildings, ZERO shadows from off-screen objects, ZERO borders/vignettes/text.

${styleBlock}`
}

/**
 * Pure prompt builder for Gemini Nano Banana 3 Native Registered Layer Decomposition.
 * Follows official v1beta layer-decomposition guidelines:
 * - Leave `background` unset / `'auto'` (Layer 0 opaque backdrop; Layers 1..N transparent RGBA PNGs)
 * - Match source aspect ratio, set `mime_type: 'image/png'`, `thinking_level: 'high'`
 * - Explicitly forbid re-centering or cropping so every layer stays pixel-registered!
 */
export function buildLayerDecompositionPrompt(params: {
  layerCount?: number
  stylePack?: StylePack | null
}): string {
  const count = Math.max(3, Math.min(5, Math.round(params.layerCount || 4)))
  const styleNote = params.stylePack
    ? `Maintain the exact rendering craft and colors of Style Pack "${params.stylePack.name}".`
    : 'Maintain the exact rendering craft, brushwork, and colors of Image 1.'

  return `REGISTERED MULTI-LAYER SCENE DECOMPOSITION TASK:
Decompose Image 1 into exactly ${count} pixel-registered full-canvas PNG layers ordered from back to front so a 2D game engine can composite them with real parallax depth and place a walkable character between layers.

OUTPUT LAYERS (GENERATE EACH LAYER AS ITS OWN FULL-CANVAS PNG IMAGE IN ORDER):
1. Layer 0 (OPAQUE BASE GROUND & DISTANT BACKDROP): The complete clean ground surface, distant horizon, and sky with ALL midground/foreground pillars, trees, foliage, props, and structures cleanly removed and seamlessly inpainted behind where they stood.
2. Layer 1 (TRANSPARENT RGBA — FAR/MIDGROUND ARCHITECTURE OR STRUCTURES): Isolated distant arches, ruins, buildings, walls, or background trees on 100% pure transparent RGBA background.
3. Layer 2 (TRANSPARENT RGBA — MIDGROUND PROPS & SIDE ELEMENTS): Isolated pillars, lanterns, boulders, trunks, railings, or side structures flanking the walkable area on 100% pure transparent RGBA background.
${count >= 4 ? '4. Layer 3 (TRANSPARENT RGBA — FOREGROUND OVERLAY ELEMENTS): Closest foreground leaves, grass tufts, stone edges, or hanging branches framing the lower/side corners on 100% pure transparent RGBA background.' : ''}
${count >= 5 ? '5. Layer 4 (TRANSPARENT RGBA — ATMOSPHERIC ACCENTS): Subtle isolated mist wisps, floating petals/sparks, or top-canopy framing leaves on 100% pure transparent RGBA background.' : ''}

STRICT PIXEL-REGISTRATION RULES (CRITICAL):
- DO NOT re-center, rescale, zoom, shift, or crop ANY layer. Every single layer MUST keep the EXACT same full canvas framing, camera perspective, and pixel coordinates as Image 1 so stacking Layer 0 → Layer ${count - 1} reconstructs Image 1 seamlessly.
- Layer 0 MUST be 100% opaque. Layers 1 through ${count - 1} MUST have crisp native transparent RGBA backgrounds with zero solid background fills or matte halos.
- ${styleNote}
- Before each image, briefly write a single short Chinese title for that layer (e.g. "底层地面与远景", "中景遗迹石柱", "前景树叶遮挡").`
}

/**
 * Pure prompt builder for extracting one named transparent Scene Prop cutout from a Master Scene.
 */
export function buildExtractScenePropPrompt(params: {
  propName: string
  propHint?: string
  stylePack?: StylePack | null
}): string {
  const styleNote = params.stylePack
    ? `Match the exact brushwork and material craft of Style Pack "${params.stylePack.name}".`
    : 'Match the exact art style, palette, and lighting of Image 1.'
  return `SCENE OBJECT CUTOUT EXTRACTION TASK:
Inspect Image 1 (the master scene illustration) and cleanly extract ONLY "${params.propName.trim()}" as a standalone, reusable 2D game environment prop sprite.
${params.propHint?.trim() ? `- Extra Target Guidance: ${params.propHint.trim()}` : ''}

ISOLATION RULES:
- Cleanly remove all surrounding background terrain, sky, and adjacent objects; cleanly reconstruct any lightly occluded edges so the prop stands complete on its own.
- Center the isolated prop cleanly inside the 1:1 transparent canvas (~76% fill, ~12% margin all around, ZERO cropped edges, ZERO cast ground shadow, ZERO text).
- ${styleNote}
- Output on 100% pure native transparent RGBA background.`
}

function measurePngTransparency(base64Data: string): number {
  try {
    const png = PNG.sync.read(Buffer.from(base64Data, 'base64'))
    let transparent = 0
    const total = png.width * png.height
    for (let i = 3; i < png.data.length; i += 4) {
      if (png.data[i] < 16) transparent++
    }
    return total > 0 ? Number((transparent / total).toFixed(3)) : 0
  } catch {
    return 0
  }
}

function classifyDefaultLayerMeta(
  idx: number,
  total: number,
  transparentRatio: number,
  rawCaption?: string
): { label: string; role: SceneLayerRole; parallaxSpeed: number; inFrontOfCharacter: boolean } {
  let cleanCaption = ''
  if (rawCaption) {
    const lines = rawCaption
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    const lastLine = lines[lines.length - 1] || ''
    cleanCaption = lastLine
      .replace(/^[*#\-\d.\s:：]+/, '')
      .replace(/^layer\s*\d+\s*[:：\-–—(（]*/i, '')
      .replace(/\s*[-–—]\s*[A-Za-z\s/&]+.*$/, '')
      .replace(/[)）*`]+$/g, '')
      .trim()
      .slice(0, 22)
    if (cleanCaption.startsWith('以下是') || cleanCaption.length < 2) {
      cleanCaption = ''
    }
  }
  if (idx === 0) {
    return {
      label: cleanCaption || '底层地形与远景',
      role: 'ground_base',
      parallaxSpeed: 0.6,
      inFrontOfCharacter: false,
    }
  }
  const isLast = idx === total - 1 && total >= 3
  if (isLast) {
    return {
      label: cleanCaption || '前景遮挡与边缘植被',
      role: 'foreground',
      parallaxSpeed: 1.25,
      inFrontOfCharacter: true,
    }
  }
  if (idx === 1 && total >= 4) {
    return {
      label: cleanCaption || '远景建筑与背景层',
      role: 'background',
      parallaxSpeed: 0.78,
      inFrontOfCharacter: false,
    }
  }
  return {
    label: cleanCaption || (transparentRatio > 0.3 ? `中景透明物件层 ${idx}` : `中景地形层 ${idx}`),
    role: 'midground',
    parallaxSpeed: 1.0,
    inFrontOfCharacter: false,
  }
}

/** Generate a StylePack-locked cohesive Master Scene (`background: 'opaque'`). */
export async function generateMasterScene(params: {
  prompt: string
  aspectRatio: SceneAspectRatio
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  imageSize?: GeminiImageSize
}): Promise<{ imageDataUrl: string; estimatedCostUsd: number }> {
  const ai = createGeminiClient()
  const imageSize = params.imageSize || '1K'
  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, params.stylePack, 'scene_tile'))
  }

  const prompt = buildMasterScenePrompt({
    prompt: params.prompt,
    aspectRatio: params.aspectRatio,
    stylePack: params.stylePack,
    fallbackStyle: params.fallbackStyle,
    fallbackPerspective: params.fallbackPerspective,
    roleNotes,
  })
  input.push({ type: 'text', text: prompt })

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: IMAGE_MODEL,
      input: toUserInput(input) as never,
      response_modalities: ['text', 'image'] as never,
      generation_config: { thinking_level: 'high' } as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: params.aspectRatio,
        image_size: imageSize,
        background: 'opaque',
      } as never,
      store: false,
    })
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('生成场景定调图失败：模型未返回图像。')
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

/** Generate a seamless edge-to-edge 1:1 top-down Ground Tile (`background: 'opaque'`). */
export async function generateSeamlessGroundTile(params: {
  prompt: string
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  masterSceneDataUrl?: string | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  imageSize?: GeminiImageSize
}): Promise<{ imageDataUrl: string; estimatedCostUsd: number }> {
  const ai = createGeminiClient()
  const imageSize = params.imageSize || '1K'
  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  if (params.masterSceneDataUrl) {
    const raw = parseDataUrl(params.masterSceneDataUrl)
    const compact = compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(
      `Image ${input.length} is the approved MASTER SCENE for this level — match ONLY its ground texture palette, stone/earth material grain, lighting softness, and rendering craft (DO NOT copy trees, walls, horizon, or perspective slant; produce a flat seamless 1:1 top-down ground tile).`
    )
  } else if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, params.stylePack, 'scene_tile'))
  }

  const prompt = buildSeamlessGroundTilePrompt({
    prompt: params.prompt,
    stylePack: params.stylePack,
    fallbackStyle: params.fallbackStyle,
    fallbackPerspective: params.fallbackPerspective,
    roleNotes,
  })
  input.push({ type: 'text', text: prompt })

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: IMAGE_MODEL,
      input: toUserInput(input) as never,
      response_modalities: ['text', 'image'] as never,
      generation_config: { thinking_level: 'high' } as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: 'opaque',
      } as never,
      store: false,
    })
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('生成无缝地砖失败：模型未返回图像。')
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

const SCENE_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    styleCohesionScore: { type: 'number', description: '0-100 score for style consistency across master scene and decomposed layers' },
    figureGroundScore: { type: 'number', description: '0-100 score for gameplay readability (whether future characters walking on the ground will pop clearly without background clutter)' },
    layerCleanlinessScore: { type: 'number', description: '0-100 score for clean layer separation and transparent alpha edges across decomposed layers' },
    passed: { type: 'boolean' },
    summary: { type: 'string', description: 'Concise 1-2 sentence Chinese verdict' },
    suggestions: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'styleCohesionScore',
    'figureGroundScore',
    'layerCleanlinessScore',
    'passed',
    'summary',
    'suggestions',
  ],
}

/**
 * Native Gemini Nano Banana 3 Registered Multi-Layer Decomposition (`v1beta`).
 * Splits one cohesive Master Scene into 3–5 full-canvas pixel-registered PNG layers in a single turn
 * (Layer 0 opaque clean ground/backdrop + Layers 1..N native transparent RGBA foregrounds),
 * then runs an optional non-fatal Gemini 4 Vision readability audit.
 */
export async function decomposeSceneIntoLayers(params: {
  masterSceneDataUrl: string
  aspectRatio: SceneAspectRatio
  layerCount?: number
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  settings: ModelSettings
}): Promise<{
  layers: Array<{
    label: string
    role: SceneLayerRole
    isOpaque: boolean
    transparentRatio: number
    parallaxSpeed: number
    inFrontOfCharacter: boolean
    imageDataUrl: string
  }>
  audit: SceneReadabilityAudit | null
  estimatedCostUsd: number
}> {
  // Official Nano Banana 3 recommendation: >= 300_000 ms timeout for multi-layer decomposition
  const ai = createGeminiClient(undefined, { timeoutMs: 300_000 })
  const imageSize = params.imageSize || '1K'
  const rawMaster = parseDataUrl(params.masterSceneDataUrl)
  const compactMaster = compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 1024)

  const prompt = buildLayerDecompositionPrompt({
    layerCount: params.layerCount || 4,
    stylePack: params.stylePack,
  })

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: IMAGE_MODEL,
      input: toUserInput([
        { type: 'image', data: compactMaster.data, mime_type: compactMaster.mime_type },
        { type: 'text', text: prompt },
      ]) as never,
      response_modalities: ['text', 'image'] as never,
      generation_config: { thinking_level: 'high' } as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: params.aspectRatio,
        image_size: imageSize,
        // Leave background as 'auto' so Layer 0 stays opaque while foreground Layers 1..N are transparent RGBA PNGs!
        background: 'auto',
      } as never,
      store: false,
    })
  )

  const rawImages = extractAllImagesFromInteraction(interaction)
  if (rawImages.length === 0) {
    throw new Error('多图层拆解失败：模型未返回任何图层图像。')
  }

  const layers = rawImages.map((img, idx) => {
    const transparentRatio = measurePngTransparency(img.data)
    const isOpaque = idx === 0 || transparentRatio < 0.05
    const meta = classifyDefaultLayerMeta(idx, rawImages.length, transparentRatio, img.precedingText)
    return {
      ...meta,
      isOpaque,
      transparentRatio,
      imageDataUrl: toDataUrl(img.data, img.mimeType),
    }
  })

  let totalCost = Number((estimateImageCostUsd(IMAGE_MODEL, imageSize) * rawImages.length).toFixed(4))

  // Non-fatal Vision Audit on Master + Decomposed Layers
  let audit: SceneReadabilityAudit | null = null
  try {
    const qaAi = createGeminiClient()
    const qaInput: Array<Record<string, unknown>> = [
      {
        type: 'image',
        data: compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 384).data,
        mime_type: 'image/png',
      },
    ]
    layers.slice(0, 4).forEach((l) => {
      const r = parseDataUrl(l.imageDataUrl)
      qaInput.push({
        type: 'image',
        data: compactReferencePngBase64(r.data, r.mime_type, 384).data,
        mime_type: 'image/png',
      })
    })
    qaInput.push({
      type: 'text',
      text: `You are a 2D Game Environment Art Director auditing Image 1 (Master Scene) and Images 2..${qaInput.length} (${layers.length} decomposed full-canvas layers).
Score objectively (0-100):
1. styleCohesionScore: Do all layers preserve the master scene's art style and color palette?
2. figureGroundScore: Is the walkable ground calm and uncluttered enough for playable characters to stand out clearly?
3. layerCleanlinessScore: Is Layer 0 cleanly inpainted and are foreground layers cleanly isolated on transparent alpha?
Return strict JSON with concise Chinese summary & actionable tips.`,
    })
    const qaResp = await withGeminiRetry(() =>
      qaAi.interactions.create({
        model: params.settings.textModel,
        input: toUserInput(qaInput) as never,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: SCENE_AUDIT_SCHEMA,
        } as never,
        store: false,
      })
    )
    const parsed = JSON.parse(extractTextFromInteraction(qaResp)) as Partial<SceneReadabilityAudit>
    const styleCohesionScore = Math.max(0, Math.min(100, Math.round(Number(parsed.styleCohesionScore) || 84)))
    const figureGroundScore = Math.max(0, Math.min(100, Math.round(Number(parsed.figureGroundScore) || 82)))
    const layerCleanlinessScore = Math.max(0, Math.min(100, Math.round(Number(parsed.layerCleanlinessScore) || 80)))
    audit = {
      styleCohesionScore,
      figureGroundScore,
      layerCleanlinessScore,
      passed:
        typeof parsed.passed === 'boolean'
          ? parsed.passed
          : styleCohesionScore >= 75 && figureGroundScore >= 75 && layerCleanlinessScore >= 70,
      summary: String(parsed.summary || '场景拆图层体检完成。'),
      suggestions: Array.isArray(parsed.suggestions)
        ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean)
        : [],
    }
    totalCost = Number((totalCost + 0.001).toFixed(4))
  } catch {
    // Non-fatal audit skip
  }

  return { layers, audit, estimatedCostUsd: totalCost }
}

/** Extract ONE named standalone transparent Scene Prop cutout from the Master Scene. */
export async function extractSceneProp(params: {
  masterSceneDataUrl: string
  propName: string
  propHint?: string
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
}): Promise<{ imageDataUrl: string; estimatedCostUsd: number }> {
  const ai = createGeminiClient()
  const imageSize = params.imageSize || '1K'
  const raw = parseDataUrl(params.masterSceneDataUrl)
  const compact = compactReferencePngBase64(raw.data, raw.mime_type, 768)

  const prompt = buildExtractScenePropPrompt({
    propName: params.propName,
    propHint: params.propHint,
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
      generation_config: { thinking_level: 'high' } as never,
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: 'transparent',
      } as never,
      store: false,
    })
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error(`提取场景物件「${params.propName}」失败：模型未返回图像。`)
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}
