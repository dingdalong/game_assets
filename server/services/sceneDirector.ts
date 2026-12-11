/**
 * Phase 3: Scene Workshop AI Director
 * - Generates StylePack-locked cohesive Master Scene concepts (`整张场景定调图`, opaque `16:9` or `1:1`)
 *   following commercial figure-ground value recession (20–35% softer contrast/saturation so characters pop).
 * - Generates seamless edge-to-edge top-down Ground Tiles (`无缝地砖`, `background: 'opaque'`, `1:1`).
 * - Two-stage Mutually-Exclusive Registered Layer Decomposition (`v1beta`):
 *   1. Gemini 4 Vision inspects the master scene and outputs a mutually-exclusive physical depth plan
 *      (whole objects stay intact, distant backdrop decouples from walkable ground, every object belongs to ONE layer).
 *   2. Nano Banana 3 extracts each layer independently via `runGeminiBatch` (strict max 3 concurrent,
 *      explicit `background: 'opaque'` for Layer 0 and `background: 'transparent'` for Layers 1..N,
 *      fail-fast 429/503 circuit breaker preserving already-paid layers).
 *   3. Pure Node (`pngjs`) pixel overlap, alpha hygiene & 0-offset recomposite verification enforces objective QA.
 * - Supports targeted single-layer regeneration (`单层重拆/补抽`) and standalone transparent prop extraction.
 */

import { PNG } from 'pngjs'
import {
  resolveWorldMetrics,
  SCENE_PART_SEG_PALETTE,
  type GeminiImageSize,
  type ModelSettings,
  type PerspectiveMode,
  type PixelArtStyle,
  type SceneAspectRatio,
  type SceneAuditAutoAction,
  type SceneAutoTileMode,
  type SceneDecompositionPlan,
  type SceneLayerPlanItem,
  type SceneLayerRole,
  type SceneReadabilityAudit,
  type SeamlessTileSeamMetrics,
  type StylePack,
} from '../../shared/types.js'
import {
  estimateImageCostUsd,
  estimateTextCostUsd,
  getNb3ThinkingLevel,
  IMAGE_MODEL,
} from '../config.js'
import { isAbortError } from '../jobs/jobContext.js'
import { safeParseJsonObject } from './characterDirector.js'
import {
  callGemini,
  extractAllImagesFromInteraction,
  extractImageFromInteraction,
  extractTextFromInteraction,
  isGeminiQuotaOrCapacityError,
  parseDataUrl,
  runGeminiBatch,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'
import {
  analyzeSceneLayersQuality,
  applyOpticalAnchoringToSceneLayers,
  applySafeSemanticGateToSceneLayers,
  buildCenterCrossSeamMaskPng,
  decodePngBuffer,
  DEFAULT_OVERLAP_FAIL_THRESHOLD,
  measurePngAlphaStats,
  measureSeamlessTileScore,
  resizePngToMatch,
  rollPngHalfOffset,
  sliceAlphaConnectedComponentsPng,
  type TileRollAxis,
} from './sceneLayerMetrics.js'
import { applyLocalizedEditPatch } from './localizedPatchComposite.js'
import { peelOpaqueOuterBackdropPng } from './uiDirector.js'
import { compactReferencePngBase64, stitchHorizontalPngsToDataUrl } from './templateRenderer.js'
import {
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
  getPerspectivePromptText,
} from './promptBlocks.js'

export type SceneDecomposeStage =
  | 'plan'
  | 'part_seg'
  | 'layers'
  | 'semantic_gate'
  | 'optical_anchor'
  | 'audit'

function getInteractionId(interaction: unknown): string {
  const id = (interaction as { id?: unknown } | null)?.id
  return typeof id === 'string' ? id : ''
}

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

const VALID_SCENE_ROLES: readonly SceneLayerRole[] = [
  'background',
  'ground_base',
  'midground',
  'foreground',
  'prop',
] as const

function cleanStringList(raw: unknown, maxItems = 12): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const text = String(item ?? '').trim()
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text.slice(0, 80))
    if (out.length >= maxItems) break
  }
  return out
}

function defaultSpeedForRole(role: SceneLayerRole, idx: number, total: number): number {
  if (idx === 0) return role === 'ground_base' ? 0.92 : 0.5
  if (role === 'background') return 0.65
  if (role === 'ground_base') return 1.0
  if (role === 'foreground' || (idx === total - 1 && total >= 3)) return 1.18
  return 1.0
}

/**
 * Deterministic fallback depth plan when Vision planning is skipped or unavailable.
 */
export function buildFallbackScenePlan(requestedLayerCount?: number): SceneDecompositionPlan {
  const count = Math.max(3, Math.min(5, Math.round(requestedLayerCount || 4)))
  const layers: SceneLayerPlanItem[] = [
    {
      id: 'layer_0',
      index: 0,
      label: '远景天空与远林背景板',
      role: 'background',
      isOpaque: true,
      parallaxSpeed: 0.5,
      inFrontOfCharacter: false,
      keepObjects: ['distant sky', 'far horizon', 'distant misty forest or mountains'],
      removeObjects: [
        'walkable foreground ground and stairs',
        'midground arches, pillars, railings, and ruins',
        'midground flanking trees (trunks and leaves together)',
        'foreground corner leaves, grass, and boulders',
      ],
      inpaintHint:
        'Seamlessly extend continuous soft misty distant terrain, far trees, and atmospheric sky across all erased areas.',
    },
    {
      id: 'layer_1',
      index: 1,
      label: '主可通行地面与贴地石阶',
      role: 'ground_base',
      isOpaque: false,
      parallaxSpeed: 1.0,
      inFrontOfCharacter: false,
      keepObjects: ['main walkable stone/earth floor surface', 'ground-anchored steps and flat terrace deck'],
      removeObjects: [
        'distant sky and far horizon',
        'tall standing pillars, arches, lanterns, and railings',
        'complete trees (trunks, branches, and leaves)',
        'closest foreground corner foliage and framing rocks',
      ],
      inpaintHint:
        'Keep continuous clean walkable floor texture beneath removed pillars and railings; leave the upper sky/far horizon 100% transparent.',
    },
    {
      id: 'layer_2',
      index: 2,
      label: '中景建筑、石柱与完整大树',
      role: 'midground',
      isOpaque: false,
      parallaxSpeed: 1.02,
      inFrontOfCharacter: false,
      keepObjects: [
        'standing stone arches, ruins, pillars, railings, and lanterns',
        'complete midground trees (entire trunk, roots, branches, AND full leafy canopy kept together)',
      ],
      removeObjects: [
        'distant sky and far background forest',
        'flat walkable courtyard floor and step treads',
        'closest camera-edge foreground corner ferns, hanging vines, and foreground corner boulders',
      ],
      inpaintHint: 'Preserve intact silhouettes and full connected tree canopies on pure transparent alpha.',
    },
  ]

  if (count >= 4) {
    layers.push({
      id: 'layer_3',
      index: 3,
      label: '前景边缘遮挡与近景植被',
      role: 'foreground',
      isOpaque: false,
      parallaxSpeed: 1.18,
      inFrontOfCharacter: true,
      keepObjects: [
        'closest camera-edge foreground corner bushes, ferns, hanging vines, and immediate corner framing rocks',
      ],
      removeObjects: [
        'distant sky and far forest',
        'walkable stone plaza and stairs',
        'midground arches, pillars, railings, and complete midground trees',
      ],
      inpaintHint: 'Isolate only closest foreground framing accents on pure transparent alpha.',
    })
  }

  if (count >= 5) {
    layers.splice(2, 0, {
      id: 'layer_far_arch',
      index: 2,
      label: '远中景遗迹拱门与远建筑',
      role: 'background',
      isOpaque: false,
      parallaxSpeed: 0.82,
      inFrontOfCharacter: false,
      keepObjects: ['distant stone arches, distant temple walls, and far ruin silhouettes'],
      removeObjects: [
        'distant sky and misty forest backdrop',
        'main walkable ground and lower stairs',
        'closer flanking pillars, railings, lanterns, and foreground trees',
      ],
      inpaintHint: 'Isolate distant midground ruins cleanly on transparent alpha.',
    })
    layers.forEach((l, idx) => {
      l.id = `layer_${idx}`
      l.index = idx
    })
  }

  return {
    layerCount: layers.length,
    rationale: '按远景背景板（0.5x）、基准地面（1.0x）、完整中景建筑与树木（1.02x）与前景遮挡框（1.18x）互斥切分。',
    layers,
    createdAt: new Date().toISOString(),
  }
}

/**
 * Normalize & validate an AI-generated SceneDecompositionPlan so invariants always hold:
 * - 3..5 layers ordered back-to-front (`layer_0..layer_{N-1}`)
 * - Layer 0 is always opaque and behind character; Layers 1..N are always transparent
 * - Parallax speeds stay monotonic and clamped within safe 2.5D range (0.45..1.25)
 */
export function normalizeSceneDecompositionPlan(
  raw: {
    rationale?: unknown
    layers?: Array<Partial<SceneLayerPlanItem>>
  },
  requestedLayerCount?: number
): SceneDecompositionPlan {
  const rawList = Array.isArray(raw?.layers) ? raw.layers : []
  if (rawList.length < 2) {
    return buildFallbackScenePlan(requestedLayerCount)
  }

  const targetMax = requestedLayerCount && requestedLayerCount >= 3 && requestedLayerCount <= 5
    ? requestedLayerCount
    : Math.max(3, Math.min(5, rawList.length))
  const sliced = rawList.slice(0, targetMax)

  const layers: SceneLayerPlanItem[] = sliced.map((item, idx) => {
    const rawRole = String(item.role || '').trim() as SceneLayerRole
    let role: SceneLayerRole = VALID_SCENE_ROLES.includes(rawRole)
      ? rawRole
      : idx === 0
        ? 'background'
        : idx === sliced.length - 1
          ? 'foreground'
          : 'midground'

    if (idx === 0 && role !== 'background' && role !== 'ground_base') {
      role = 'background'
    }

    const isOpaque = idx === 0
    const rawSpeed = Number(item.parallaxSpeed)
    const fallbackSpeed = defaultSpeedForRole(role, idx, sliced.length)
    const clampedSpeed = Number.isFinite(rawSpeed)
      ? Math.max(0.45, Math.min(1.25, Number(rawSpeed.toFixed(2))))
      : fallbackSpeed

    const label = String(item.label || '')
      .trim()
      .replace(/^layer\s*\d+\s*[:：\-–—]*/i, '')
      .slice(0, 24)

    const keepObjects = cleanStringList(item.keepObjects)
    const removeObjects = cleanStringList(item.removeObjects)
    const inpaintHint = String(item.inpaintHint || '').trim().slice(0, 240)

    const isLast = idx === sliced.length - 1 && sliced.length >= 3
    const inFrontOfCharacter = isOpaque
      ? false
      : typeof item.inFrontOfCharacter === 'boolean'
        ? item.inFrontOfCharacter
        : role === 'foreground' || isLast

    return {
      id: `layer_${idx}`,
      index: idx,
      label:
        label ||
        (idx === 0
          ? role === 'ground_base'
            ? '底层平整地面'
            : '远景背景板'
          : role === 'ground_base'
            ? '可通行地面层'
            : role === 'foreground'
              ? '前景边缘遮挡'
              : `中景图层 ${idx}`),
      role,
      isOpaque,
      parallaxSpeed: clampedSpeed,
      inFrontOfCharacter,
      keepObjects: keepObjects.length > 0 ? keepObjects : [label || `Layer ${idx} elements`],
      removeObjects,
      inpaintHint:
        inpaintHint ||
        (isOpaque
          ? 'Seamlessly inpaint continuous background atmosphere, horizon, and clean surface behind every removed object.'
          : 'Keep clean edges with 100% pure native transparent alpha everywhere outside the kept objects.'),
      semanticColorHex:
        item.semanticColorHex || SCENE_PART_SEG_PALETTE[idx % SCENE_PART_SEG_PALETTE.length].hex,
    }
  })

  // Enforce non-decreasing parallax speeds from back to front so depth never inverts
  for (let i = 1; i < layers.length; i++) {
    if (layers[i].parallaxSpeed < layers[i - 1].parallaxSpeed) {
      layers[i].parallaxSpeed = Math.min(
        1.25,
        Number((layers[i - 1].parallaxSpeed + 0.06).toFixed(2))
      )
    }
  }

  return {
    layerCount: layers.length,
    rationale: String(raw?.rationale || '').trim().slice(0, 260) || '已按场景真实物理景深完成互斥分层规划。',
    layers,
    createdAt: new Date().toISOString(),
  }
}

const SCENE_DECOMPOSITION_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    rationale: {
      type: 'string',
      description: 'Concise 1-2 sentence Chinese explanation of why these layers were chosen and how duplicates/floor-skating are avoided',
    },
    layers: {
      type: 'array',
      minItems: 3,
      maxItems: 5,
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Short Chinese title for this layer (4-14 chars)' },
          role: {
            type: 'string',
            enum: ['background', 'ground_base', 'midground', 'foreground'],
          },
          parallaxSpeed: {
            type: 'number',
            description: 'Parallax speed multiplier between 0.45 and 1.25 (distant bg ~0.5, walkable ground ~1.0, foreground ~1.18)',
          },
          inFrontOfCharacter: {
            type: 'boolean',
            description: 'True ONLY for extreme closest foreground framing elements that occlude a walking character',
          },
          keepObjects: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific concrete objects in Image 1 that belong EXCLUSIVELY to this layer (English or bilingual concrete nouns)',
          },
          removeObjects: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific concrete objects from OTHER layers that MUST be completely absent/erased in this layer',
          },
          inpaintHint: {
            type: 'string',
            description: 'Concrete English description of what continuous texture/atmosphere fills hidden areas behind removed objects',
          },
        },
        required: [
          'label',
          'role',
          'parallaxSpeed',
          'inFrontOfCharacter',
          'keepObjects',
          'removeObjects',
          'inpaintHint',
        ],
      },
    },
  },
  required: ['rationale', 'layers'],
}

/**
 * Stage 1: Vision Depth Planner (`Gemini 4`).
 * Inspects the Master Scene first and partitions EVERY visible object into mutually exclusive depth planes
 * before any Nano Banana 3 extraction call runs.
 */
export async function planSceneLayerDecomposition(params: {
  masterSceneDataUrl: string
  layerCount?: number | 'auto'
  settings: ModelSettings
  signal?: AbortSignal
}): Promise<{ plan: SceneDecompositionPlan; estimatedCostUsd: number }> {
  const rawMaster = parseDataUrl(params.masterSceneDataUrl)
  const compactMaster = await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
  const explicitCount =
    typeof params.layerCount === 'number' && params.layerCount >= 3 && params.layerCount <= 5
      ? Math.round(params.layerCount)
      : undefined

  const countDirective = explicitCount
    ? `Plan EXACTLY ${explicitCount} layers ordered from farthest (index 0) to closest (index ${explicitCount - 1}).`
    : 'Dynamically choose the cleanest physical depth count between 3 and 5 layers (NEVER artificially pad layers; only add a layer when a genuinely distinct spatial depth plane exists).'

  const prompt = `You are a Senior 2.5D Game Environment Technical Artist planning a ZERO-OVERLAP, pixel-registered RGBA layer decomposition of Image 1 for a playable 2D RPG scene.

${countDirective}

MANDATORY ANTI-OVERLAP & GAME PHYSICS RULES (CRITICAL):
1. STRICT MUTUAL EXCLUSION (ZERO DUPLICATE OBJECTS):
   - Inventory EVERY concrete visual element in Image 1 (sky/mist, far trees, distant arches, stone courtyard/walkable floor, staircases, terraces, railings, pillars, stone lanterns, flanking trees, corner rocks, foreground bushes/vines).
   - Assign EVERY concrete element to **EXACTLY ONE** layer's \`keepObjects\`.
   - NEVER put the same staircase, terrace, railing, stone wall, rock cluster, or tree into two different layers!
   - Explicitly list every object belonging to OTHER layers inside this layer's \`removeObjects\`.
2. NEVER SPLIT ONE PHYSICAL OBJECT ACROSS DEPTH LAYERS:
   - A tree's trunk, roots, branches, AND leafy canopy MUST stay together in the SAME layer (NEVER put bare tree trunks on Layer 2 and their green leaves on Layer 3!).
   - A staircase and its direct step treads / attached cheek stones stay together in ONE layer.
   - A stone pillar, lantern, or statue and its pedestal/base stay together in ONE layer.
3. RPG GROUND-REFERENCE ARCHITECTURE (PREVENT FLOOR-SKATING):
   - Case A (Scene has visible distant sky / horizon / distant forest / distant mountains behind the playable area):
     * Layer 0 (role="background", opaque, parallaxSpeed ~0.50, inFrontOfCharacter=false): ONLY distant sky, far misty forest/mountains/horizon. Remove ALL walkable foreground floor, stairs, arches, pillars, foreground trees, and foreground foliage, and describe continuous misty background terrain/sky in \`inpaintHint\`.
     * Layer 1 (role="ground_base", transparent RGBA, parallaxSpeed=1.00, inFrontOfCharacter=false): The walkable ground surface AND any ground-anchored flat stone plaza / staircase body. Keep parallaxSpeed at 1.00 (the playable reference plane).
     * Layer 2 (role="midground", transparent RGBA, parallaxSpeed ~0.95..1.04, inFrontOfCharacter=false): Distinct vertical structures, arches, pillars, railings, lanterns, and COMPLETE flanking trees (trunk + full canopy together). Keep speed close to 1.00 so bases do not skate across Layer 1.
     * Optional Layer 3 (role="foreground", transparent RGBA, parallaxSpeed ~1.16..1.20, inFrontOfCharacter=true): ONLY closest camera-edge corner bushes, ferns, hanging vines, or corner boulders framing the immediate screen edges.
   - Case B (Enclosed indoor / full top-down floor with NO distant sky/horizon):
     * Layer 0 (role="ground_base", opaque, parallaxSpeed ~0.95..1.00, inFrontOfCharacter=false): Complete clean floor/walls base with ALL standalone pillars, props, furniture, and foreground overhangs cleanly removed and inpainted.
     * Layers 1..N: Distinct standing structures/props and optional extreme foreground framing.

Return STRICT JSON matching the schema.`

  const interaction = await callGemini(
    {
      model: params.settings.textModel,
      input: toUserInput([
        { type: 'image', data: compactMaster.data, mime_type: compactMaster.mime_type },
        { type: 'text', text: prompt },
      ]),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: SCENE_DECOMPOSITION_PLAN_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      background: false,
      label: 'scene:plan',
      signal: params.signal,
      connectTimeoutMs: 15_000,
      maxRetries: 1,
    }
  )

  const parsed = safeParseJsonObject<{
    rationale?: unknown
    layers?: Array<Partial<SceneLayerPlanItem>>
  }>(extractTextFromInteraction(interaction))
  const plan = parsed
    ? normalizeSceneDecompositionPlan(parsed, explicitCount)
    : buildFallbackScenePlan(explicitCount)
  return { plan, estimatedCostUsd: estimateTextCostUsd() }
}

/**
 * Build Stage 0 prompt for generating a pixel-registered flat solid-color semantic partition map
 * (`part_seg`) aligned 1:1 to the Master Scene and the mutually exclusive `SceneDecompositionPlan`.
 */
export function buildScenePartSegPrompt(params: {
  plan: SceneDecompositionPlan
  aspectRatio: SceneAspectRatio
}): string {
  const legendLines = params.plan.layers
    .map((layer, idx) => {
      const swatch = SCENE_PART_SEG_PALETTE[idx % SCENE_PART_SEG_PALETTE.length]
      const hex = layer.semanticColorHex || swatch.hex
      return `  - ${hex} (${swatch.nameEn}) => ${layer.id} "${layer.label}" [ONLY visible pixels of: ${layer.keepObjects.join(', ')}]`
    })
    .join('\n')

  return `PIXEL-REGISTERED FLAT SEMANTIC SEGMENTATION MAP (${params.aspectRatio}):
Convert Image 1 (the master game scene) into a 100% FLAT, SOLID-COLOR semantic partition mask assigning EVERY visible pixel to its EXACT layer color from this legend:
${legendLines}

STRICT SEGMENTATION RULES (CRITICAL):
1. ZERO shading, ZERO gradients, ZERO lighting, ZERO outlines, ZERO textures, ZERO text labels, and ZERO extra colors — ONLY the exact flat solid hex colors listed above.
2. Assign each visible pixel according to the FRONT-MOST visible object at that exact coordinate (exact pixel-to-pixel alignment with Image 1 — DO NOT crop, shift, zoom, or redraw geometry!).
3. Keep whole objects painted in one solid color (e.g., an entire tree's trunk + canopy share that layer's single solid hex color; do not split an object across colors).
4. Output a 100% opaque ${params.aspectRatio} PNG matching Image 1's exact composition.`
}

/**
 * Stage 1.5: Generate a pixel-aligned flat solid-color `part_seg` partition map via Nano Banana 3 (1K).
 */
export async function generateScenePartSegMap(params: {
  masterSceneDataUrl: string
  aspectRatio: SceneAspectRatio
  plan: SceneDecompositionPlan
  precompactedMaster?: { data: string; mime_type: string }
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  imageDataUrl: string
  pngBuffer: Buffer
  interactionId: string
  estimatedCostUsd: number
}> {
  const compactMaster =
    params.precompactedMaster ??
    (await (async () => {
      const raw = parseDataUrl(params.masterSceneDataUrl)
      return compactReferencePngBase64(raw.data, raw.mime_type, 768)
    })())

  const prompt = buildScenePartSegPrompt({
    plan: params.plan,
    aspectRatio: params.aspectRatio,
  })
  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput([
        { type: 'image', data: compactMaster.data, mime_type: compactMaster.mime_type },
        { type: 'text', text: prompt },
      ]),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_part_seg') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: params.aspectRatio,
        image_size: '1K',
        background: 'opaque',
      },
    },
    {
      lane: 'image',
      background: true,
      label: 'scene:part-seg',
      callLabel: params.callLabel ?? 'part-seg',
      signal: params.signal,
      timeoutMs: 150_000,
      connectTimeoutMs: 15_000,
      maxRetries: 0,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('生成场景语义分区图 (part_seg) 失败：模型未返回图像。')
  }
  const pngBuffer = Buffer.from(img.data, 'base64')
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    pngBuffer,
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, '1K'),
  }
}

/**
 * Build a hyper-focused, pixel-locked extraction prompt for ONE single layer.
 * Automatically merges all OTHER layers' `keepObjects` into the explicit exclusion list so
 * Nano Banana 3 never duplicates elements across layers.
 */
export function buildSingleLayerExtractionPrompt(params: {
  layer: SceneLayerPlanItem
  allLayers: SceneLayerPlanItem[]
  aspectRatio: SceneAspectRatio
  stylePack?: StylePack | null
  userInstruction?: string
  hasPartSegMap?: boolean
}): string {
  const { layer, allLayers, aspectRatio, stylePack, userInstruction, hasPartSegMap } = params
  const swatch =
    SCENE_PART_SEG_PALETTE[
      Math.max(0, layer.index) % SCENE_PART_SEG_PALETTE.length
    ]
  const layerHex = layer.semanticColorHex || swatch.hex
  const partSegBlock = hasPartSegMap
    ? `\nSEMANTIC PARTITION GUIDE (Image 2 — HIGHEST SPATIAL AUTHORITY):
- Image 2 is a pixel-aligned flat color semantic map of Image 1.
- YOUR TARGET LAYER ("${layer.label}") is painted in ${layerHex} (${swatch.nameEn}) in Image 2.
- Every region painted in OTHER colors in Image 2 belongs strictly to other layers: ${
        layer.isOpaque
          ? 'ERASE objects painted in other colors and seamlessly inpaint continuous background behind them.'
          : layer.role === 'ground_base'
            ? 'KEEP the continuous walkable ground surface across its full extent (seamlessly inpainting underneath objects painted in foreground/midground colors), while leaving distant sky/backdrop areas 100% transparent.'
            : 'LEAVE visible areas painted in lower/peer colors 100% transparent; only paint behind higher foreground occluders when completing an occluded edge of YOUR own objects.'
      }\n`
    : ''
  const styleNote = stylePack
    ? `Maintain the exact rendering craft, brushwork, line weight, lighting, and palette of Style Pack "${stylePack.name}" and Image 1.`
    : 'Maintain the exact rendering craft, brushwork, line weight, lighting, and colors of Image 1.'

  // Build union of explicit removeObjects + every object owned by OTHER layers
  const keepSet = new Set(layer.keepObjects.map((s) => s.trim().toLowerCase()))
  const mergedRemove = new Map<string, string>()
  for (const r of layer.removeObjects) {
    const key = r.trim().toLowerCase()
    if (key && !keepSet.has(key)) mergedRemove.set(key, r.trim())
  }
  for (const other of allLayers) {
    if (other.id === layer.id) continue
    for (const k of other.keepObjects) {
      const key = k.trim().toLowerCase()
      if (key && !keepSet.has(key)) mergedRemove.set(key, k.trim())
    }
  }

  const keepLines = layer.keepObjects.map((item) => `  - ${item}`).join('\n')
  const removeLines = Array.from(mergedRemove.values())
    .map((item) => `  - ${item}`)
    .join('\n')
  const refinementBlock = userInstruction?.trim()
    ? `\nEXTRA USER REFINEMENT INSTRUCTION (HIGHEST PRIORITY):\n- ${userInstruction.trim()}\n`
    : ''

  if (layer.isOpaque) {
    return `PIXEL-LOCKED OPAQUE BASE PLATE EXTRACTION (${layer.label} · ${aspectRatio}):
Edit Image 1 to produce ONLY the 100% OPAQUE clean base layer "${layer.label}".

KEEP EXCLUSIVELY (preserve at exact original coordinates):
${keepLines}

COMPLETELY REMOVE & ERASE (100% gone — including cast shadows, bases, reflections, and debris):
${removeLines || '  - All foreground and midground structures, trees, pillars, railings, and props'}

SEAMLESS INPAINTING REQUIREMENT:
- ${layer.inpaintHint}
- Fill every erased region seamlessly with continuous natural texture and matching ambient lighting so no ghostly outlines, duplicate steps, or remnant halos remain.
${partSegBlock}${refinementBlock}
STRICT PIXEL-LOCK INVARIANTS (CRITICAL):
- Preserve the EXACT original ${aspectRatio} framing, camera perspective, horizon line, lighting, and pixel coordinates of Image 1.
- DO NOT crop, zoom, pan, re-center, rescale, shift, or add any border or frame.
- Output a 100% OPAQUE edge-to-edge PNG.
- ${styleNote}`
  }

  return `PIXEL-LOCKED NATIVE RGBA LAYER EXTRACTION (${layer.label} · ${aspectRatio}):
Inspect Image 1 and extract ONLY the elements belonging to layer "${layer.label}" onto a 100% pure native transparent alpha PNG.

EXTRACT & KEEP EXCLUSIVELY (at exact original pixel coordinates):
${keepLines}
- Keep every kept object COMPLETE and structurally whole (e.g., if a tree belongs here, keep its entire trunk, branches, and leafy canopy intact together; cleanly reconstruct any tiny edge occluded by a closer foreground layer).

STRICTLY EXCLUDE / LEAVE 100% TRANSPARENT (these belong to OTHER layers — ZERO duplication allowed!):
${removeLines || '  - Background sky, distant horizon, and all elements assigned to other layers'}
${partSegBlock}${refinementBlock}
STRICT PIXEL-LOCK & TRUE TRANSPARENCY RULES (CRITICAL):
- Preserve the EXACT original ${aspectRatio} framing, camera perspective, scale, lighting, brushwork, and exact pixel coordinates of Image 1 — DO NOT crop, zoom, pan, re-center, rescale, shift, or add borders.
- Output a true 4-channel RGBA PNG with a 100% pure native transparent alpha background (NO solid color fill, NO white background, NO black background, NO checkerboard pattern, NO baked background sky or unrelated floor).
- ${styleNote}`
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
- Output on 100% pure native transparent RGBA background (no solid fill, no white/black backdrop, no checkerboard pattern).`
}

/** Generate a StylePack-locked cohesive Master Scene (`background: 'opaque'`). */
export async function generateMasterScene(params: {
  prompt: string
  aspectRatio: SceneAspectRatio
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  referenceImageDataUrl?: string | null
  sceneHeightHeroes?: number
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
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, params.stylePack, 'scene_tile'))
  }

  if (params.referenceImageDataUrl) {
    const rawRef = parseDataUrl(params.referenceImageDataUrl)
    const compactRef = await compactReferencePngBase64(rawRef.data, rawRef.mime_type, 768)
    input.push({ type: 'image', data: compactRef.data, mime_type: compactRef.mime_type })
    roleNotes.push(
      `Image ${input.length} is the user composition/layout reference for this environment scene — preserve its broad spatial staging and mood while rendering cleanly in the locked game style.`
    )
  }

  const prompt = buildMasterScenePrompt({
    prompt: params.prompt,
    aspectRatio: params.aspectRatio,
    stylePack: params.stylePack,
    sceneHeightHeroes: params.sceneHeightHeroes,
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
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_master') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: params.aspectRatio,
        image_size: imageSize,
        background: 'opaque',
      },
    },
    {
      lane: 'image',
      background: true,
      label: 'scene:master',
      callLabel: params.callLabel ?? 'master-image',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('生成场景定调图失败：模型未返回图像。')
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

/**
 * Localized edit of an existing Master Scene (`background: 'opaque'`).
 * Follows L-025: passes binary mask or red visual markup as Image 2 and enforces
 * 0-drift pixel locking outside the mask via `applyLocalizedEditPatch`.
 */
export async function editMasterScene(params: {
  currentMasterDataUrl: string
  editInstruction: string
  aspectRatio: SceneAspectRatio
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  maskDataUrl?: string | null
  markupDataUrl?: string | null
  skipLocalizedPatch?: boolean
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; interactionId: string; estimatedCostUsd: number }> {
  const imageSize = params.imageSize || '1K'
  const hasMask = Boolean(params.maskDataUrl)
  const hasMarkup = !hasMask && Boolean(params.markupDataUrl)
  const styleNote = params.stylePack
    ? `Preserve the exact art style, brushwork, lighting, and value recession of Style Pack "${params.stylePack.name}".`
    : 'Preserve the exact art style, brushwork, palette, lighting, and camera perspective of Image 1.'

  const textPrompt = hasMask
    ? `HARD MASK LOCALIZED SCENE EDIT TASK (${params.aspectRatio}):
- Image 1 is the current 2D RPG master scene illustration.
- Image 2 is a strict binary edit mask: WHITE marks the ONLY editable region; BLACK marks pixels that MUST remain 100% untouched.
Apply this edit instruction strictly inside the WHITE region of Image 2: "${params.editInstruction.trim()}".
Keep every pixel in the BLACK region 100% identical in framing, camera angle, lighting, and geometry.
${styleNote}
Output a 100% OPAQUE edge-to-edge ${params.aspectRatio} PNG with ZERO borders, ZERO characters, and ZERO text.`
    : hasMarkup
      ? `VISUAL MARKUP LOCALIZED SCENE EDIT TASK (${params.aspectRatio}):
- Image 1 is the CLEAN original 2D RPG master scene illustration.
- Image 2 is the SAME scene with red circles, arrows, or annotations showing the EXACT region(s) to modify.
Follow the red visual markups on Image 2 and apply this edit instruction to Image 1: "${params.editInstruction.trim()}".
Keep all unmarked regions identical in composition, perspective, and lighting. STRICTLY ZERO red marks or annotations left in the output!
${styleNote}
Output a 100% OPAQUE edge-to-edge ${params.aspectRatio} PNG.`
      : `LOCALIZED SCENE REFINEMENT TASK (${params.aspectRatio}):
Modify Image 1 (the current 2D RPG master scene) according to this instruction: "${params.editInstruction.trim()}".
Preserve the exact ${params.aspectRatio} framing, camera perspective, horizon line, walkable floor clarity, and figure-ground value recession of Image 1.
${styleNote}
Output a 100% OPAQUE edge-to-edge ${params.aspectRatio} PNG with ZERO characters, ZERO UI, and ZERO borders.`

  const rawMaster = parseDataUrl(params.currentMasterDataUrl)
  const compactMaster =
    rawMaster.data.length > 4_000_000
      ? await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 1024)
      : rawMaster
  const inputParts: Array<Record<string, unknown>> = [
    { type: 'image', data: compactMaster.data, mime_type: compactMaster.mime_type },
  ]
  if (hasMask && params.maskDataUrl) {
    const rawMask = parseDataUrl(params.maskDataUrl)
    const compactMask = await compactReferencePngBase64(rawMask.data, rawMask.mime_type, 1024)
    inputParts.push({ type: 'image', data: compactMask.data, mime_type: compactMask.mime_type })
  } else if (hasMarkup && params.markupDataUrl) {
    const rawMarkup = parseDataUrl(params.markupDataUrl)
    const compactMarkup = await compactReferencePngBase64(
      rawMarkup.data,
      rawMarkup.mime_type,
      1024
    )
    inputParts.push({ type: 'image', data: compactMarkup.data, mime_type: compactMarkup.mime_type })
  }
  inputParts.push({ type: 'text', text: textPrompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(inputParts),
      response_modalities: ['text', 'image'],
      generation_config: {
        thinking_level: getNb3ThinkingLevel(hasMask || hasMarkup ? 'scene_master' : 'quick_edit'),
      },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: params.aspectRatio,
        image_size: imageSize,
        background: 'opaque',
      },
    },
    {
      lane: 'image',
      background: true,
      label: 'scene:edit-master',
      callLabel: params.callLabel ?? 'master-edit',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('局部编辑场景定调图失败：模型未返回图像。')
  }

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  if (!params.skipLocalizedPatch && img.mimeType.toLowerCase().includes('png')) {
    try {
      const origBuf = Buffer.from(rawMaster.data, 'base64')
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
    } catch {
      // Non-fatal: fall back to raw model output if PNG diff patch cannot parse
    }
  }

  return {
    imageDataUrl: finalDataUrl,
    interactionId: getInteractionId(interaction),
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
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ imageDataUrl: string; interactionId: string; estimatedCostUsd: number }> {
  const imageSize = params.imageSize || '1K'
  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  if (params.masterSceneDataUrl) {
    const raw = parseDataUrl(params.masterSceneDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(
      `Image ${input.length} is the approved MASTER SCENE for this level — match ONLY its ground texture palette, stone/earth material grain, lighting softness, and rendering craft (DO NOT copy trees, walls, horizon, or perspective slant; produce a flat seamless 1:1 top-down ground tile).`
    )
  } else if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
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

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_tile') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: '1:1',
        image_size: imageSize,
        background: 'opaque',
      },
    },
    {
      lane: 'image',
      background: true,
      label: 'scene:tile',
      callLabel: params.callLabel ?? 'tile-image',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('生成无缝地砖失败：模型未返回图像。')
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    interactionId: getInteractionId(interaction),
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
    autoActions: {
      type: 'array',
      description: '0 to 4 concrete per-layer repair actions referencing exact layer IDs (e.g. layer_1, layer_2) when genuine defects are visible in the 5x diff heatmap or layers',
      items: {
        type: 'object',
        properties: {
          layerId: { type: 'string', description: 'Exact layer ID from the provided list (e.g. layer_0, layer_1, layer_2)' },
          severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
          reason: { type: 'string', description: 'Concise Chinese diagnosis of the defect in this layer' },
          instruction: { type: 'string', description: 'Specific repair instruction to pass directly into single-layer regeneration' },
        },
        required: ['layerId', 'severity', 'reason', 'instruction'],
      },
    },
  },
  required: [
    'styleCohesionScore',
    'figureGroundScore',
    'layerCleanlinessScore',
    'passed',
    'summary',
    'suggestions',
    'autoActions',
  ],
}

/**
 * Extract ONE pixel-registered scene layer via Nano Banana 3 (`v1beta`).
 * Uses explicit `background: 'opaque'` for Layer 0 and `background: 'transparent'` for Layers 1..N.
 */
export async function extractSingleSceneLayer(params: {
  masterSceneDataUrl: string
  aspectRatio: SceneAspectRatio
  layer: SceneLayerPlanItem
  allLayers: SceneLayerPlanItem[]
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  userInstruction?: string
  precompactedMaster?: { data: string; mime_type: string }
  partSegDataUrl?: string | null
  precompactedPartSeg?: { data: string; mime_type: string } | null
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  imageDataUrl: string
  pngBuffer: Buffer
  transparentRatio: number
  interactionId: string
  estimatedCostUsd: number
}> {
  const startedAt = Date.now()
  const imageSize = params.imageSize || '1K'
  const compactMaster =
    params.precompactedMaster ??
    (await (async () => {
      const rawMaster = parseDataUrl(params.masterSceneDataUrl)
      return compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 768)
    })())

  const compactPartSeg =
    params.precompactedPartSeg ??
    (params.partSegDataUrl
      ? await (async () => {
          const rawSeg = parseDataUrl(params.partSegDataUrl!)
          return compactReferencePngBase64(rawSeg.data, rawSeg.mime_type, 768)
        })()
      : null)

  const prompt = buildSingleLayerExtractionPrompt({
    layer: params.layer,
    allLayers: params.allLayers,
    aspectRatio: params.aspectRatio,
    stylePack: params.stylePack,
    userInstruction: params.userInstruction,
    hasPartSegMap: Boolean(compactPartSeg),
  })

  console.log(
    `[sceneDirector] -> extract ${params.layer.id} (${params.layer.label}, bg=${params.layer.isOpaque ? 'opaque' : 'transparent'}, partSeg=${Boolean(compactPartSeg)})`
  )

  const inputParts: Array<Record<string, unknown>> = [
    { type: 'image', data: compactMaster.data, mime_type: compactMaster.mime_type },
  ]
  if (compactPartSeg) {
    inputParts.push({
      type: 'image',
      data: compactPartSeg.data,
      mime_type: compactPartSeg.mime_type,
    })
  }
  inputParts.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(inputParts),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_decompose') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: params.aspectRatio,
        image_size: imageSize,
        background: params.layer.isOpaque ? 'opaque' : 'transparent',
      },
    },
    {
      lane: 'image',
      background: true,
      label: `scene:layer:${params.layer.id}`,
      callLabel: params.callLabel ?? `layer-${params.layer.id}`,
      signal: params.signal,
      timeoutMs: 150_000,
      connectTimeoutMs: 15_000,
      maxRetries: 0,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`图层「${params.layer.label}」拆解失败：模型未返回图像。`)
  }
  const pngBuffer = Buffer.from(img.data, 'base64')
  let transparentRatio = 0
  try {
    transparentRatio = measurePngAlphaStats(decodePngBuffer(pngBuffer)).transparentRatio
  } catch {
    transparentRatio = 0
  }

  console.log(
    `[sceneDirector] <- extract ${params.layer.id} OK in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (transparent=${Math.round(transparentRatio * 100)}%)`
  )

  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    pngBuffer,
    transparentRatio,
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

/**
 * Compute deterministic pixel-level QA (`pngjs`, $0) + optional Gemini 4 Vision readability audit.
 * Hard pixel gates (transparency hygiene & pairwise overlap <= 14%) prevent false `passed: true` verdicts.
 */
export async function evaluateSceneLayersAudit(params: {
  masterSceneDataUrl: string
  layers: Array<{
    id: string
    label: string
    role?: SceneLayerRole
    isOpaque: boolean
    imageDataUrl: string
  }>
  settings?: ModelSettings
  skipVisionAudit?: boolean
  rawRecompositeDiffRatio?: number | null
  opticalAnchoringApplied?: boolean
  semanticGateApplied?: boolean
  semanticGateTrimmedRatio?: number
  signal?: AbortSignal
}): Promise<{
  audit: SceneReadabilityAudit
  recompositedPngBuffer: Buffer | null
  diffHeatmapPngBuffer: Buffer | null
  estimatedCostUsd: number
}> {
  const rawMaster = parseDataUrl(params.masterSceneDataUrl)
  const masterPngBuffer = Buffer.from(rawMaster.data, 'base64')
  const analysis = analyzeSceneLayersQuality({
    masterPngBuffer,
    layers: params.layers.map((l) => ({
      id: l.id,
      label: l.label,
      role: l.role,
      isOpaque: l.isOpaque,
      pngBuffer: Buffer.from(parseDataUrl(l.imageDataUrl).data, 'base64'),
    })),
    rawRecompositeDiffRatio: params.rawRecompositeDiffRatio,
    opticalAnchoringApplied: params.opticalAnchoringApplied,
    semanticGateApplied: params.semanticGateApplied,
    semanticGateTrimmedRatio: params.semanticGateTrimmedRatio,
  })
  const pm = analysis.metrics
  const layerLabelMap = new Map(params.layers.map((l) => [l.id, l.label]))

  // Build deterministic Chinese pixel-level warnings & actionable one-click repair actions
  const pixelSuggestions: string[] = []
  const autoActionMap = new Map<string, SceneAuditAutoAction>()

  for (const badId of pm.nonTransparentLayerIds) {
    const label = layerLabelMap.get(badId) || badId
    pixelSuggestions.push(
      `图层「${label}」未输出有效透明底（存在实色底），建议点击该层「单层重拆」重新提取原生透明 PNG。`
    )
    autoActionMap.set(badId, {
      type: 'regenerate_layer',
      layerId: badId,
      layerLabel: label,
      severity: 'blocker',
      reason: '该透明层输出了不透明实底，会遮挡下层画面',
      instruction: `严格仅保留「${label}」专属物件，其余所有背景区域必须输出 100% 原生透明 RGBA，禁止出现任何实色底或天空底。`,
    })
  }
  for (const pair of pm.overlapPairs.slice(0, 3)) {
    const pct = Math.round(pair.overlapRatio * 100)
    pixelSuggestions.push(
      `图层「${pair.layerALabel}」与「${pair.layerBLabel}」存在 ${pct}% 像素重叠，建议对其中一层点「单层重拆」并写明排除重复物件。`
    )
    if (!autoActionMap.has(pair.layerBId)) {
      autoActionMap.set(pair.layerBId, {
        type: 'regenerate_layer',
        layerId: pair.layerBId,
        layerLabel: pair.layerBLabel,
        severity: pair.overlapRatio > DEFAULT_OVERLAP_FAIL_THRESHOLD ? 'major' : 'minor',
        reason: `与「${pair.layerALabel}」存在 ${pct}% 同色像素重复绘制`,
        instruction: `彻底清除与「${pair.layerALabel}」重复的物件与残留重影，仅保留「${pair.layerBLabel}」自身独有物体并保持 100% 透明底。`,
      })
    }
  }
  if (pm.recompositeDiffRatio !== null && pm.recompositeDiffRatio > 0.14) {
    pixelSuggestions.push(
      `原位回叠图与定调原图偏差偏高（${Math.round(pm.recompositeDiffRatio * 100)}%），建议切换「5×热力图」排查红黄高亮缺失或错位层。`
    )
  }

  let styleCohesionScore = 86
  let figureGroundScore = 84
  let visionCleanlinessScore = pm.objectiveCleanlinessScore
  let summary = ''
  let visionSuggestions: string[] = []
  let vlmPassedFlag = true
  let auditCost = 0

  if (!params.skipVisionAudit && params.settings && params.layers.length > 0) {
    try {
      const qaInput: Array<Record<string, unknown>> = []
      const hasHeatmap = Boolean(analysis.diffHeatmapPngBuffer)
      if (analysis.diffHeatmapPngBuffer) {
        qaInput.push({
          type: 'image',
          data: analysis.diffHeatmapPngBuffer.toString('base64'),
          mime_type: 'image/png',
        })
      } else {
        const compactMasterQa = await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 384)
        qaInput.push({
          type: 'image',
          data: compactMasterQa.data,
          mime_type: compactMasterQa.mime_type,
        })
      }
      for (const l of params.layers.slice(0, 5)) {
        const r = parseDataUrl(l.imageDataUrl)
        const compactLayerQa = await compactReferencePngBase64(r.data, r.mime_type, 384)
        qaInput.push({
          type: 'image',
          data: compactLayerQa.data,
          mime_type: compactLayerQa.mime_type,
        })
      }
      const layerLegend = params.layers
        .slice(0, 5)
        .map((l, idx) => `  - Image ${idx + 2}: id="${l.id}" (${l.label}, role=${l.role || 'midground'}, opaque=${l.isOpaque})`)
        .join('\n')
      const panel1Desc = hasHeatmap
        ? 'Image 1 is a 3-PANEL FORENSIC AUDIT SHEET left-to-right: (Left) Original Master Scene | (Middle) 0-offset Layer Recomposite | (Right) 5x Amplified RGB Difference Heatmap (dark navy = exact match; glowing red/yellow = missing objects, shifted geometry, or color/lighting drift).'
        : 'Image 1 is the Original Master Scene.'

      qaInput.push({
        type: 'text',
        text: `You are an unforgiving 2D Game Environment Art Director auditing a decomposed multi-layer scene.
${panel1Desc}
Individual decomposed layers:
${layerLegend}

Measured pixel telemetry (ground truth):
- Max pairwise overlap ratio between standing transparent layers: ${(pm.maxPairOverlapRatio * 100).toFixed(1)}%
- Non-transparent foreground layers: ${pm.nonTransparentLayerIds.length}
- 0-offset recomposite diff vs master: ${pm.recompositeDiffRatio !== null ? `${(pm.recompositeDiffRatio * 100).toFixed(1)}%` : 'N/A'}${
          pm.rawRecompositeDiffRatio !== undefined && pm.rawRecompositeDiffRatio !== null
            ? ` (before optical anchoring: ${(pm.rawRecompositeDiffRatio * 100).toFixed(1)}%)`
            : ''
        }

Score objectively (0-100):
1. styleCohesionScore: Do all layers preserve the master scene's art style and color palette?
2. figureGroundScore: Is the walkable ground calm and uncluttered enough for playable characters to stand out clearly?
3. layerCleanlinessScore: Inspect the 5x diff heatmap closely — are there bright red/yellow missing objects, z-order inversions, duplicated pillars/trees, split trunks/canopies, dirty opaque halos, or seam artifacts?
4. autoActions: Report ONLY real layer defects using exact layerId values from the list above, with severity (blocker|major|minor) and a concrete repair instruction.
Set passed=true ONLY if scores >= 75 and ZERO blocker/major defects exist.
Return strict JSON with concise Chinese summary, suggestions, and autoActions.`,
      })
      const qaResp = await callGemini(
        {
          model: params.settings.textModel,
          input: toUserInput(qaInput),
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: SCENE_AUDIT_SCHEMA,
          },
          store: false,
        },
        {
          lane: 'text',
          background: false,
          label: 'scene:audit',
          signal: params.signal,
        }
      )
      const parsed =
        safeParseJsonObject<
          Partial<SceneReadabilityAudit> & {
            autoActions?: Array<{
              layerId?: string
              severity?: 'blocker' | 'major' | 'minor'
              reason?: string
              instruction?: string
            }>
          }
        >(extractTextFromInteraction(qaResp)) || {}
      styleCohesionScore = Math.max(0, Math.min(100, Math.round(Number(parsed.styleCohesionScore) || 85)))
      figureGroundScore = Math.max(0, Math.min(100, Math.round(Number(parsed.figureGroundScore) || 83)))
      visionCleanlinessScore = Math.max(
        0,
        Math.min(100, Math.round(Number(parsed.layerCleanlinessScore) || pm.objectiveCleanlinessScore))
      )
      if (typeof parsed.passed === 'boolean') {
        vlmPassedFlag = parsed.passed
      }
      summary = String(parsed.summary || '').trim()
      visionSuggestions = Array.isArray(parsed.suggestions)
        ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean)
        : []
      if (Array.isArray(parsed.autoActions)) {
        for (const rawAct of parsed.autoActions.slice(0, 4)) {
          const lid = String(rawAct.layerId || '').trim()
          const label = layerLabelMap.get(lid)
          if (!lid || !label) continue
          const sev: SceneAuditAutoAction['severity'] =
            rawAct.severity === 'blocker' || rawAct.severity === 'major' ? rawAct.severity : 'minor'
          const reason = String(rawAct.reason || '').trim()
          const instruction = String(rawAct.instruction || '').trim()
          if (!reason || !instruction) continue
          const prev = autoActionMap.get(lid)
          // Keep higher-severity action when both deterministic pixel check & VLM flagged same layer
          const rank = (s: SceneAuditAutoAction['severity']) =>
            s === 'blocker' ? 3 : s === 'major' ? 2 : 1
          if (!prev || rank(sev) > rank(prev.severity)) {
            autoActionMap.set(lid, {
              type: 'regenerate_layer',
              layerId: lid,
              layerLabel: label,
              severity: sev,
              reason,
              instruction,
            })
          }
        }
      }
      auditCost = estimateTextCostUsd()
    } catch (err) {
      if (params.signal?.aborted || isAbortError(err)) {
        throw err
      }
      // Non-fatal vision audit skip; deterministic pixel metrics still apply!
    }
  }

  const autoActions = Array.from(autoActionMap.values())
  const hasBlockerOrMajor = autoActions.some(
    (a) => a.severity === 'blocker' || a.severity === 'major'
  )

  // Hard pixel cap + strict gate: never let optimistic VLM pass hide blocker/major/pixel failures
  const layerCleanlinessScore = Math.min(visionCleanlinessScore, pm.objectiveCleanlinessScore)
  const pixelHardPass =
    pm.nonTransparentLayerIds.length === 0 && pm.maxPairOverlapRatio <= DEFAULT_OVERLAP_FAIL_THRESHOLD
  const strictPass =
    pixelHardPass &&
    vlmPassedFlag &&
    !hasBlockerOrMajor &&
    styleCohesionScore >= 75 &&
    figureGroundScore >= 72 &&
    layerCleanlinessScore >= 70

  const mergedSuggestions = [...pixelSuggestions]
  for (const s of visionSuggestions) {
    if (!mergedSuggestions.includes(s)) mergedSuggestions.push(s)
  }

  if (!summary) {
    const anchorNote =
      pm.opticalAnchoringApplied &&
      pm.rawRecompositeDiffRatio !== undefined &&
      pm.rawRecompositeDiffRatio !== null &&
      pm.recompositeDiffRatio !== null
        ? `（光学锚定已将回叠偏差 ${(pm.rawRecompositeDiffRatio * 100).toFixed(1)}% → ${(pm.recompositeDiffRatio * 100).toFixed(1)}%）`
        : ''
    summary = strictPass
      ? `像素体检通过（最高层间重叠 ${Math.round(pm.maxPairOverlapRatio * 100)}%，纯净度 ${layerCleanlinessScore} 分）${anchorNote}。`
      : `检测到图层重叠、透明异常或热力图偏差（最高层间重叠 ${Math.round(pm.maxPairOverlapRatio * 100)}%，客观纯净度 ${pm.objectiveCleanlinessScore} 分），建议点击下方一键修复对应层。`
  }

  return {
    audit: {
      styleCohesionScore,
      figureGroundScore,
      layerCleanlinessScore,
      passed: strictPass,
      strictPass,
      summary,
      suggestions: mergedSuggestions.slice(0, 6),
      autoActions,
      pixelMetrics: pm,
    },
    recompositedPngBuffer: analysis.recompositedPngBuffer,
    diffHeatmapPngBuffer: analysis.diffHeatmapPngBuffer,
    estimatedCostUsd: auditCost,
  }
}

export interface DecomposedSceneLayerOutput {
  id: string
  index: number
  label: string
  role: SceneLayerRole
  isOpaque: boolean
  transparentRatio: number
  parallaxSpeed: number
  inFrontOfCharacter: boolean
  keepObjects: string[]
  removeObjects: string[]
  inpaintHint: string
  semanticColorHex?: string
  imageDataUrl: string
}

/**
 * Two-stage Mutually-Exclusive Scene Layer Decomposition (`v1beta`):
 * 1. Gemini 4 Vision plans mutually-exclusive depth layers (3..5 or auto) with whole-object & ground-reference rules.
 * 2. Nano Banana 3 extracts each layer independently via `runGeminiBatch` (strict max 3 concurrent + 429/503 fail-fast).
 * 3. Deterministic `pngjs` pixel overlap/alpha/recomposite QA + optional Vision readability audit.
 */
export async function decomposeSceneIntoLayers(params: {
  masterSceneDataUrl: string
  aspectRatio: SceneAspectRatio
  layerCount?: number | 'auto'
  existingPlan?: SceneDecompositionPlan | null
  existingPartSegDataUrl?: string | null
  skipPartSeg?: boolean
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  settings: ModelSettings
  signal?: AbortSignal
  onStage?: (stage: SceneDecomposeStage, detail: string) => void
}): Promise<{
  plan: SceneDecompositionPlan
  layers: DecomposedSceneLayerOutput[]
  failedLayers: { layerId: string; label: string; message: string; isQuotaError?: boolean }[]
  skippedLayers: { layerId: string; label: string }[]
  abortedByQuota: boolean
  quotaWarning?: string
  audit: SceneReadabilityAudit | null
  recompositedPngBuffer: Buffer | null
  diffHeatmapPngBuffer: Buffer | null
  partSegPngBuffer: Buffer | null
  estimatedCostUsd: number
}> {
  const imageSize = params.imageSize || '1K'
  let totalCost = 0

  // Stage 1: Mutually-exclusive depth planning
  params.onStage?.('plan', '阶段 1/6 规划：正在分析场景景深与互斥分层清单…')
  let plan: SceneDecompositionPlan
  if (params.existingPlan && params.existingPlan.layers.length >= 2) {
    plan = normalizeSceneDecompositionPlan(params.existingPlan, params.existingPlan.layers.length)
  } else {
    const planStart = Date.now()
    try {
      const planned = await planSceneLayerDecomposition({
        masterSceneDataUrl: params.masterSceneDataUrl,
        layerCount: params.layerCount,
        settings: params.settings,
        signal: params.signal,
      })
      plan = planned.plan
      totalCost += planned.estimatedCostUsd
      console.log(
        `[sceneDirector] Stage 1 depth plan ready in ${((Date.now() - planStart) / 1000).toFixed(1)}s: ${plan.layerCount} layers (${plan.layers.map((l) => `${l.id}:${l.label}`).join(' | ')})`
      )
    } catch (err) {
      if (params.signal?.aborted || isAbortError(err)) {
        throw err
      }
      const errText = err instanceof Error ? err.message : String(err)
      const isFatalNetOrAuth =
        isGeminiQuotaOrCapacityError(err) ||
        errText.includes('CONNECT_TIMEOUT') ||
        errText.includes('PROXY_CONNECT') ||
        errText.includes('ECONNREFUSED') ||
        errText.includes('401') ||
        errText.includes('403') ||
        errText.includes('API_KEY_INVALID')
      if (isFatalNetOrAuth) {
        throw err
      }
      console.warn('[sceneDirector] planSceneLayerDecomposition fallback used:', err)
      plan = buildFallbackScenePlan(typeof params.layerCount === 'number' ? params.layerCount : 4)
    }
  }

  // Pre-compact Master Scene ONCE for Stage 1.5 & all parallel layer extractions
  const rawMaster = parseDataUrl(params.masterSceneDataUrl)
  const precompactedMaster = await compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 768)

  // Stage 1.5: Generate (or reuse) pixel-aligned flat solid-color semantic partition map (`part_seg`)
  params.onStage?.('part_seg', '阶段 2/6 部件分割：正在生成语义分区图 (part_seg)…')
  let partSegPngBuffer: Buffer | null = null
  let precompactedPartSeg: { data: string; mime_type: string } | null = null
  if (params.existingPartSegDataUrl) {
    const rawSeg = parseDataUrl(params.existingPartSegDataUrl)
    partSegPngBuffer = Buffer.from(rawSeg.data, 'base64')
    precompactedPartSeg = await compactReferencePngBase64(rawSeg.data, rawSeg.mime_type, 768)
  } else if (!params.skipPartSeg) {
    try {
      const segStart = Date.now()
      const segRes = await generateScenePartSegMap({
        masterSceneDataUrl: params.masterSceneDataUrl,
        aspectRatio: params.aspectRatio,
        plan,
        precompactedMaster,
        signal: params.signal,
        callLabel: 'part-seg',
      })
      partSegPngBuffer = segRes.pngBuffer
      totalCost += segRes.estimatedCostUsd
      precompactedPartSeg = await compactReferencePngBase64(
        segRes.pngBuffer.toString('base64'),
        'image/png',
        768
      )
      console.log(
        `[sceneDirector] Stage 1.5 part_seg ready in ${((Date.now() - segStart) / 1000).toFixed(1)}s ($${segRes.estimatedCostUsd})`
      )
    } catch (segErr) {
      if (params.signal?.aborted || isAbortError(segErr) || isGeminiQuotaOrCapacityError(segErr)) {
        throw segErr
      }
      console.warn('[sceneDirector] Stage 1.5 part_seg skipped (non-fatal):', segErr)
    }
  }

  // Stage 2: Per-layer dedicated Nano Banana 3 extraction (process-wide concurrency governed by geminiScheduler)
  params.onStage?.('layers', `阶段 3/6 各图层：正在逐层提取 ${plan.layers.length} 个独立图层…`)
  const batch = await runGeminiBatch(
    plan.layers,
    async (layerPlan) =>
      extractSingleSceneLayer({
        masterSceneDataUrl: params.masterSceneDataUrl,
        aspectRatio: params.aspectRatio,
        layer: layerPlan,
        allLayers: plan.layers,
        stylePack: params.stylePack,
        imageSize,
        precompactedMaster,
        precompactedPartSeg,
        signal: params.signal,
        callLabel: `layer-${layerPlan.id}`,
      })
  )

  const abortFailure = batch.failed.find((f) => isAbortError(f.error))
  if (params.signal?.aborted && abortFailure) {
    throw abortFailure.error
  }

  const layers: DecomposedSceneLayerOutput[] = batch.succeeded.map((ok) => {
    totalCost += ok.value.estimatedCostUsd
    const lp = ok.item
    return {
      id: lp.id,
      index: lp.index,
      label: lp.label,
      role: lp.role,
      isOpaque: lp.isOpaque,
      transparentRatio: ok.value.transparentRatio,
      parallaxSpeed: lp.parallaxSpeed,
      inFrontOfCharacter: lp.inFrontOfCharacter,
      keepObjects: lp.keepObjects,
      removeObjects: lp.removeObjects,
      inpaintHint: lp.inpaintHint,
      semanticColorHex: lp.semanticColorHex,
      imageDataUrl: ok.value.imageDataUrl,
    }
  })

  const failedLayers = batch.failed.map((f) => ({
    layerId: f.item.id,
    label: f.item.label,
    message: f.message,
    isQuotaError: f.isQuotaError,
  }))
  const skippedLayers = batch.skipped.map((s) => ({
    layerId: s.item.id,
    label: s.item.label,
  }))

  if (layers.length === 0) {
    throw new Error(failedLayers[0]?.message || '多图层拆解失败：模型未返回任何图层图像。')
  }

  // Stage 2.2 ($0 Pure Node): Safe Semantic Gate trims out-of-region leaks using `part_seg`
  // while preserving continuous `ground_base` floors & bbox-clamped behind-occluder parallax fill.
  params.onStage?.('semantic_gate', '阶段 4/6 语义门控：正在执行 $0 语义溢出裁剪…')
  let semanticGateApplied = false
  let semanticGateTrimmedRatio: number | undefined = undefined
  if (partSegPngBuffer && layers.length >= 2) {
    try {
      const gate = applySafeSemanticGateToSceneLayers({
        partSegPngBuffer,
        layers: layers.map((l) => ({
          id: l.id,
          index: l.index,
          role: l.role,
          isOpaque: l.isOpaque,
          semanticColorHex: l.semanticColorHex,
          pngBuffer: Buffer.from(parseDataUrl(l.imageDataUrl).data, 'base64'),
        })),
      })
      if (gate.applied) {
        for (const layer of layers) {
          const gatedBuf = gate.gatedBuffers.get(layer.id)
          if (gatedBuf) {
            layer.imageDataUrl = toDataUrl(gatedBuf.toString('base64'), 'image/png')
            try {
              layer.transparentRatio = measurePngAlphaStats(decodePngBuffer(gatedBuf)).transparentRatio
            } catch {
              // keep prior transparentRatio
            }
          }
        }
        semanticGateApplied = true
        semanticGateTrimmedRatio = gate.totalTrimmedRatio
        console.log(
          `[sceneDirector] Safe semantic gate ($0): trimmed ${(gate.totalTrimmedRatio * 100).toFixed(1)}% leaked pixels`
        )
      }
    } catch (gateErr) {
      console.warn('[sceneDirector] Safe semantic gate skipped (non-fatal):', gateErr)
    }
  }

  // Stage 2.5 ($0 Pure Node): Optical Anchoring locks unoccluded visible pixels back to Master RGB
  // while smoothly color-matching hidden inpainted regions behind foreground occluders.
  params.onStage?.('optical_anchor', '阶段 5/6 光学对位：正在执行 $0 像素锚定与色漂对齐…')
  let rawRecompositeDiffRatio: number | null = null
  let opticalAnchoringApplied = false
  try {
    const masterBuf = Buffer.from(rawMaster.data, 'base64')
    const anchored = applyOpticalAnchoringToSceneLayers({
      masterPngBuffer: masterBuf,
      layers: layers.map((l) => ({
        id: l.id,
        isOpaque: l.isOpaque,
        pngBuffer: Buffer.from(parseDataUrl(l.imageDataUrl).data, 'base64'),
      })),
    })
    rawRecompositeDiffRatio = anchored.rawRecompositeDiffRatio
    for (const layer of layers) {
      const anchoredBuf = anchored.anchoredBuffers.get(layer.id)
      if (anchoredBuf) {
        layer.imageDataUrl = toDataUrl(anchoredBuf.toString('base64'), 'image/png')
      }
    }
    opticalAnchoringApplied = true
    if (rawRecompositeDiffRatio !== null && anchored.anchoredRecompositeDiffRatio !== null) {
      console.log(
        `[sceneDirector] Optical anchoring ($0): diff ${(rawRecompositeDiffRatio * 100).toFixed(2)}% -> ${(anchored.anchoredRecompositeDiffRatio * 100).toFixed(2)}%`
      )
    }
  } catch (anchorErr) {
    console.warn('[sceneDirector] Optical anchoring skipped (non-fatal):', anchorErr)
  }

  // Stage 3: Deterministic pixel metrics + 3-panel 5x Diff Heatmap + Vision audit
  params.onStage?.('audit', '阶段 6/6 审计：正在执行重叠体检、5×热力图与视觉可读性审计…')
  const qa = await evaluateSceneLayersAudit({
    masterSceneDataUrl: params.masterSceneDataUrl,
    layers: layers.map((l) => ({
      id: l.id,
      label: l.label,
      role: l.role,
      isOpaque: l.isOpaque,
      imageDataUrl: l.imageDataUrl,
    })),
    settings: params.settings,
    skipVisionAudit: batch.abortedByQuota,
    rawRecompositeDiffRatio,
    opticalAnchoringApplied,
    semanticGateApplied: semanticGateApplied || undefined,
    semanticGateTrimmedRatio,
    signal: params.signal,
  })
  totalCost += qa.estimatedCostUsd

  return {
    plan,
    layers,
    failedLayers,
    skippedLayers,
    abortedByQuota: batch.abortedByQuota,
    quotaWarning: batch.abortedByQuota ? batch.abortReason : undefined,
    audit: qa.audit,
    recompositedPngBuffer: qa.recompositedPngBuffer,
    diffHeatmapPngBuffer: qa.diffHeatmapPngBuffer,
    partSegPngBuffer,
    estimatedCostUsd: Number(totalCost.toFixed(4)),
  }
}

/** Extract ONE named or red-circled standalone transparent Scene Prop cutout from the Master Scene.
 * Supports:
 * - `placementMode: 'centered'` (1:1 reusable game sprite) or `'placed'` (pixel-registered at exact original coordinates)
 * - `removeFromBackdrop: true`: 1 single NB3 call returns BOTH Image 1 (cleaned scene with object removed & inpainted)
 *   AND Image 2 (isolated transparent prop with occluded bits painted in)!
 */
export async function extractSceneProp(params: {
  masterSceneDataUrl: string
  aspectRatio?: SceneAspectRatio
  propName: string
  propHint?: string
  markupDataUrl?: string | null
  placementMode?: 'centered' | 'placed'
  removeFromBackdrop?: boolean
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  imageDataUrl: string
  cleanedSceneDataUrl?: string
  interactionId: string
  estimatedCostUsd: number
}> {
  const imageSize = params.imageSize || '1K'
  const aspectRatio: SceneAspectRatio = params.aspectRatio || '16:9'
  const placementMode = params.placementMode || 'centered'
  const removeFromBackdrop = Boolean(params.removeFromBackdrop)
  const raw = parseDataUrl(params.masterSceneDataUrl)
  const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 768)

  const inputParts: Array<Record<string, unknown>> = [
    { type: 'image', data: compact.data, mime_type: compact.mime_type },
  ]
  const hasMarkup = Boolean(params.markupDataUrl)
  if (hasMarkup && params.markupDataUrl) {
    const rawMarkup = parseDataUrl(params.markupDataUrl)
    const compactMarkup = await compactReferencePngBase64(rawMarkup.data, rawMarkup.mime_type, 768)
    inputParts.push({ type: 'image', data: compactMarkup.data, mime_type: compactMarkup.mime_type })
  }

  const targetDesc = hasMarkup
    ? `the object circled/marked in red in Image 2 (${params.propName.trim() || 'circled object'})`
    : `"${params.propName.trim()}"`

  const placementRule =
    placementMode === 'placed'
      ? `EXACT PIXEL-REGISTERED PLACEMENT: Leave the extracted object in its EXACT original position, same size, same scale, and facing the exact same direction as Image 1 — DO NOT move, DO NOT center, DO NOT enlarge or crop it! Output on a full-size ${aspectRatio} transparent RGBA PNG canvas so overlaying it on the cleaned scene reproduces the original scene pixel-for-pixel.`
      : `CENTERED REUSABLE SPRITE: Center the isolated prop cleanly inside the transparent canvas (~76% fill, ~12% margin all around, ZERO cropped edges, ZERO cast ground shadow, ZERO text).`

  if (removeFromBackdrop) {
    const styleNote = params.stylePack
      ? `Match the exact brushwork and material craft of Style Pack "${params.stylePack.name}".`
      : 'Match the exact art style, palette, and lighting of Image 1.'
    const twoOutPrompt = `Return TWO separate images in order.
- Image 1 (CLEANED SCENE BACKDROP): Take Image 1 (the clean original scene) with ${targetDesc} completely removed, seamlessly paint in the occluded background terrain/floor/architecture behind where it stood, leave ZERO red marks or ghostly outlines, and keep EVERY other pixel of the scene identical.
- Image 2 (ISOLATED TRANSPARENT PROP): Extract ONLY ${targetDesc} on its own on a 100% pure native transparent RGBA background, cleanly painting in any hidden/occluded edges so the object is 100% whole. ${placementRule}
${params.propHint?.trim() ? `Extra guidance: ${params.propHint.trim()}` : ''}
${styleNote}
STRICTLY ZERO red circles, ZERO arrows, ZERO text labels in either output image.`

    inputParts.push({ type: 'text', text: twoOutPrompt })
    const interaction = await callGemini(
      {
        model: IMAGE_MODEL,
        input: toUserInput(inputParts),
        response_modalities: ['text', 'image'],
        generation_config: { thinking_level: getNb3ThinkingLevel('scene_extract') },
        response_format: {
          type: 'image',
          aspect_ratio: aspectRatio,
          image_size: imageSize,
        },
      },
      {
        lane: 'image',
        background: true,
        label: `scene:prop-2out:${params.propName}`,
        callLabel: params.callLabel ?? 'extract-prop-2out',
        signal: params.signal,
      }
    )

    const imgs = extractAllImagesFromInteraction(interaction)
    if (imgs.length === 0) {
      throw new Error(`双出拆取场景物件「${params.propName}」失败：模型未返回图像。`)
    }
    const interactionId = getInteractionId(interaction)
    if (imgs.length >= 2) {
      const cleaned = imgs[0]
      const propRaw = imgs[imgs.length - 1]
      const cleanPropB64 = propRaw.mimeType.toLowerCase().includes('png')
        ? peelOpaqueOuterBackdropPng(propRaw.data)
        : propRaw.data
      return {
        cleanedSceneDataUrl: toDataUrl(cleaned.data, cleaned.mimeType),
        imageDataUrl: toDataUrl(
          cleanPropB64,
          propRaw.mimeType.toLowerCase().includes('png') ? 'image/png' : propRaw.mimeType
        ),
        interactionId,
        estimatedCostUsd: Number((estimateImageCostUsd(IMAGE_MODEL, imageSize) * 1.5).toFixed(4)),
      }
    }
    const only = imgs[0]
    const cleanPropB64 = only.mimeType.toLowerCase().includes('png')
      ? peelOpaqueOuterBackdropPng(only.data)
      : only.data
    return {
      imageDataUrl: toDataUrl(cleanPropB64, 'image/png'),
      interactionId,
      estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
    }
  }

  const basePrompt = buildExtractScenePropPrompt({
    propName: params.propName,
    propHint: params.propHint,
    stylePack: params.stylePack,
  })
  const finalPrompt = hasMarkup
    ? `Image 1 is the clean master scene. Image 2 has red circles/markups pointing to the EXACT object to extract (${params.propName.trim()}). Leave ZERO red marks in your output!\n${placementRule}\n\n${basePrompt}`
    : placementMode === 'placed'
      ? `${placementRule}\n\n${basePrompt}`
      : basePrompt

  inputParts.push({ type: 'text', text: finalPrompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(inputParts),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_extract') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: placementMode === 'placed' ? aspectRatio : '1:1',
        image_size: imageSize,
        background: 'transparent',
      },
    },
    {
      lane: 'image',
      background: true,
      label: `scene:prop:${params.propName}`,
      callLabel: params.callLabel ?? 'extract-prop',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error(`提取场景物件「${params.propName}」失败：模型未返回图像。`)
  return {
    imageDataUrl: toDataUrl(img.data, img.mimeType),
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

/**
 * Batch Scene Prop Sheet Extractor (`1 NB3 call` -> optional cleaned scene + 1 transparent sprite sheet ->
 * local $0 connected-component slicer splits into individual props!).
 */
export async function extractScenePropsBatchSheet(params: {
  masterSceneDataUrl: string
  aspectRatio?: SceneAspectRatio
  propNames: string[]
  markupDataUrl?: string | null
  removeFromBackdrop?: boolean
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  items: Array<{ name: string; imageDataUrl: string }>
  sheetDataUrl: string
  cleanedSceneDataUrl?: string
  interactionId: string
  estimatedCostUsd: number
}> {
  const imageSize: GeminiImageSize = params.imageSize || '2K'
  const aspectRatio: SceneAspectRatio = params.aspectRatio || '16:9'
  const removeFromBackdrop = Boolean(params.removeFromBackdrop)
  const cleanNames = params.propNames.map((n) => n.trim()).filter(Boolean).slice(0, 12)
  const hasMarkup = Boolean(params.markupDataUrl)
  if (!hasMarkup && cleanNames.length === 0) {
    throw new Error('请至少在场景上圈选标号物件，或输入要批量拆出的物件名称列表。')
  }

  const raw = parseDataUrl(params.masterSceneDataUrl)
  const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 768)
  const inputParts: Array<Record<string, unknown>> = [
    { type: 'image', data: compact.data, mime_type: compact.mime_type },
  ]
  if (hasMarkup && params.markupDataUrl) {
    const rawMarkup = parseDataUrl(params.markupDataUrl)
    const compactMarkup = await compactReferencePngBase64(rawMarkup.data, rawMarkup.mime_type, 768)
    inputParts.push({ type: 'image', data: compactMarkup.data, mime_type: compactMarkup.mime_type })
  }

  const targetCount = cleanNames.length > 0 ? cleanNames.length : undefined
  const numberedList =
    cleanNames.length > 0
      ? cleanNames.map((n, i) => `  ${i + 1}. ${n}`).join('\n')
      : '  (Extract every object circled/numbered in red in Image 2 in ascending number order 1, 2, 3...)'

  const styleNote = params.stylePack
    ? `Preserve the exact rendering craft of Style Pack "${params.stylePack.name}".`
    : 'Preserve the exact art style, palette, and lighting of Image 1.'

  const sheetSpec = `SPRITE SHEET LAYOUT RULES (CRITICAL FOR AUTOMATIC CONNECTED-COMPONENT SLICING):
- Arrange ALL extracted objects cleanly in reading order (left-to-right, top-to-bottom rows) on ONE single 100% pure native transparent RGBA PNG canvas.
- Leave generous empty transparent margins (at least 10% empty transparent gap) between EVERY adjacent object so NO two objects ever touch or overlap!
- Paint in any hidden/occluded edges so EVERY extracted prop is 100% whole and game-ready.
- STRICTLY ZERO grid lines, ZERO boxes, ZERO numbers, ZERO text labels, ZERO red circles, ZERO cast ground shadows.`

  const prompt = removeFromBackdrop
    ? `Return TWO separate images in order.
- Image 1 (CLEANED SCENE BACKDROP): Take Image 1 (the clean original scene) with ALL target objects below completely removed, seamlessly paint in the hidden floor/walls/scenery behind every removed object, leave ZERO red marks, and keep all other pixels untouched.
- Image 2 (TRANSPARENT PROP SPRITE SHEET): Extract EVERY target object below onto ONE single transparent RGBA sprite sheet.
${hasMarkup ? 'Image 2 in the input shows red circles/numbers marking the exact target objects in Image 1.' : ''}
TARGET OBJECTS:
${numberedList}
${sheetSpec}
${styleNote}`
    : `BATCH SCENE PROP SPRITE SHEET EXTRACTION:
Inspect Image 1 (clean master scene)${hasMarkup ? ' and Image 2 (red circles/numbered guide marking the exact target objects)' : ''}, and extract EVERY target object below onto ONE single transparent RGBA PNG sprite sheet.
TARGET OBJECTS:
${numberedList}
${sheetSpec}
${styleNote}`

  inputParts.push({ type: 'text', text: prompt })

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(inputParts),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_extract') },
      response_format: removeFromBackdrop
        ? {
            type: 'image',
            aspect_ratio: aspectRatio,
            image_size: imageSize,
          }
        : {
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
      label: `scene:props-batch:${cleanNames.length || 'marked'}`,
      callLabel: params.callLabel ?? 'extract-props-batch',
      signal: params.signal,
    }
  )

  const imgs = extractAllImagesFromInteraction(interaction)
  if (imgs.length === 0) {
    throw new Error('批量拆件失败：模型未返回图像。')
  }

  let cleanedSceneDataUrl: string | undefined
  let sheetImg = imgs[0]
  if (removeFromBackdrop && imgs.length >= 2) {
    cleanedSceneDataUrl = toDataUrl(imgs[0].data, imgs[0].mimeType)
    sheetImg = imgs[imgs.length - 1]
  }

  const peeledB64 = sheetImg.mimeType.toLowerCase().includes('png')
    ? peelOpaqueOuterBackdropPng(sheetImg.data)
    : sheetImg.data
  const sheetBuf = Buffer.from(peeledB64, 'base64')
  const sliced = sliceAlphaConnectedComponentsPng(sheetBuf, {
    expectedCount: targetCount,
    maxComponents: 12,
    readingOrder: 'grid',
    squareOutput: true,
    paddingRatio: 0.12,
  })

  if (sliced.length === 0) {
    throw new Error('批量拆件切图未检测到有效透明前景物件，请确保目标区域有足够清晰物件。')
  }

  const items = sliced.map((comp, idx) => ({
    name: cleanNames[idx] || `场景拆件 #${idx + 1}`,
    imageDataUrl: toDataUrl(comp.pngBuffer.toString('base64'), 'image/png'),
  }))

  return {
    items,
    sheetDataUrl: toDataUrl(peeledB64, 'image/png'),
    cleanedSceneDataUrl,
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: Number(
      (
        estimateImageCostUsd(IMAGE_MODEL, imageSize) *
        (removeFromBackdrop && cleanedSceneDataUrl ? 1.5 : 1)
      ).toFixed(4)
    ),
  }
}

/**
 * Pure-Node half-roll + Nano Banana 3 center-cross seam mend + locked-border patch composite:
 * 1. Measures objective seam jump (`beforeMetrics`, $0).
 * 2. Toroidally rolls the tile by `(W/2, H/2)` so the wrap seam sits dead-center.
 * 3. Sends `[rolled tile, center-cross white-on-black mask]` to NB3 to heal ONLY the center seam.
 * 4. Composites ONLY the center-cross patch onto the rolled original via `applyLocalizedEditPatch`
 *    (locking outer borders 100% pixel-identical to eliminate exposure drift).
 * 5. Rolls back by `(-W/2, -H/2)` and re-measures `afterMetrics` ($0).
 */
export async function mendSeamlessTileSeam(params: {
  tileDataUrl: string
  axis?: TileRollAxis
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  imageDataUrl: string
  beforeMetrics: SeamlessTileSeamMetrics
  afterMetrics: SeamlessTileSeamMetrics
  interactionId: string
  estimatedCostUsd: number
}> {
  const axis: TileRollAxis = params.axis || 'both'
  const imageSize: GeminiImageSize = params.imageSize || '1K'
  const raw = parseDataUrl(params.tileDataUrl)
  const origBuf = Buffer.from(raw.data, 'base64')
  const origPng = decodePngBuffer(origBuf)
  const beforeMetrics = measureSeamlessTileScore(origBuf)

  const rolledBuf = rollPngHalfOffset(origBuf, axis, false)
  const maskBuf = buildCenterCrossSeamMaskPng(origPng.width, origPng.height, axis, 0.24)
  const compactRolled = await compactReferencePngBase64(rolledBuf.toString('base64'), 'image/png', 1024)
  const compactMask = await compactReferencePngBase64(maskBuf.toString('base64'), 'image/png', 1024)

  const isPixel = params.stylePack?.fusion.artRoute === 'pixel'
  const axisDesc =
    axis === 'x'
      ? 'ONLY the vertical seam line running down the center'
      : axis === 'y'
        ? 'ONLY the horizontal seam line running across the center'
        : 'ONLY the vertical and horizontal seam cross intersecting at the center'

  const prompt = `SEAMLESS TILE HALF-ROLL SEAM MEND TASK:
- Image 1 is a 2D game texture tile that has been shifted by half a tile so its repeating seam edge sits visibly in the center.
- Image 2 is a binary edit mask: WHITE marks the narrow center seam band to heal, BLACK marks the outer regions that MUST remain 100% unchanged.

MENDING RULES (CRITICAL):
1. Seamlessly paint over and heal ${axisDesc} inside the WHITE band of Image 2 so stone slabs, grass blades, dirt cracks, moss, or floor patterns flow continuously across the center with ZERO visible straight cut, ZERO step discontinuity, and ZERO brightness jump.
2. Preserve EVERY pixel in the BLACK regions of Image 2 identically — exact same colors, brightness, scale, perspective, and ${
    isPixel ? 'crisp hard-edged pixel grid density (zero blur)' : 'brushwork and surface lighting'
  }.
3. Keep the outer 4 image borders identical to Image 1 so when shifted back, the tile wraps 100% seamlessly in all directions.
4. Output a 100% OPAQUE edge-to-edge PNG with ZERO borders, ZERO frames, ZERO text.`

  const aspectRatio: '1:1' | '16:9' =
    origPng.width > origPng.height * 1.35 ? '16:9' : '1:1'

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput([
        { type: 'image', data: compactRolled.data, mime_type: compactRolled.mime_type },
        { type: 'image', data: compactMask.data, mime_type: compactMask.mime_type },
        { type: 'text', text: prompt },
      ]),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_tile') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: aspectRatio,
        image_size: imageSize,
        background: 'opaque',
      },
    },
    {
      lane: 'image',
      background: true,
      label: `scene:mend-seam:${axis}`,
      callLabel: params.callLabel ?? `fix-seam-${axis}`,
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('半格修缝失败：模型未返回图像。')
  }
  const aiEditedBuf = Buffer.from(img.data, 'base64')

  const patched = applyLocalizedEditPatch({
    originalPngBuffer: rolledBuf,
    editedPngBuffer: aiEditedBuf,
    maskPngBuffer: maskBuf,
    featherPx: isPixel ? 2 : 10,
    matchBorderColor: true,
  })

  const unrolledBuf = rollPngHalfOffset(patched.compositedPngBuffer, axis, true)
  const afterMetrics = measureSeamlessTileScore(unrolledBuf)

  return {
    imageDataUrl: toDataUrl(unrolledBuf.toString('base64'), 'image/png'),
    beforeMetrics,
    afterMetrics,
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}

/**
 * Pure prompt builder for 3×3 Island Auto-Tile (`island_3x3`) and 3-Tile Side-Scrolling Platform
 * (`platform_3tile`) tilesets generated via Nano Banana 3 native transparent RGBA.
 */
export function buildSceneAutoTilePrompt(params: {
  prompt: string
  mode: SceneAutoTileMode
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

  if (params.mode === 'platform_3tile') {
    return `${roles}Create a game-ready 3-PIECE SIDE-SCROLLING PLATFORM TILESET STRIP on a 100% pure native transparent RGBA background.

PLATFORM TERRAIN BRIEF:
- Material / Biome: ${params.prompt.trim()}

STRICT 3-TILE HORIZONTAL LAYOUT (CRITICAL FOR AUTOMATIC ENGINE SLICING):
- Draw EXACTLY THREE (3) equal-height modular platform tiles arranged cleanly left-to-right on ONE single horizontal row, separated by clear empty transparent gaps (~12% width gap between Piece 1, Piece 2, and Piece 3 so they NEVER touch!):
  1. LEFT PIECE (Left End Cap): Rounded/weathered left edge tapering cleanly downward on its left side, while its RIGHT vertical cut edge is flat and flush to connect seamlessly into Piece 2.
  2. MIDDLE PIECE (Seamless Repeating Center): Both LEFT and RIGHT vertical cut edges are flat, flush, and identical in top surface height and bottom rock/wood thickness so repeating Piece 2 endlessly creates a seamless horizontal bridge/platform!
  3. RIGHT PIECE (Right End Cap): Flat flush LEFT vertical cut edge matching Piece 2, while its RIGHT side tapers cleanly into a rounded/weathered right end cap.
- Orthogonal 2D side-view camera (flat top walkable surface at identical Y height across all 3 pieces).
- Background discipline: Keep colors calm and 20–30% softer than foreground heroes so playable characters pop clearly on top of the platform.
- STRICTLY ZERO characters, ZERO items, ZERO grid lines, ZERO boxes, ZERO numbers, ZERO text labels, ZERO background sky.

${styleBlock}`
  }

  return `${roles}Create a game-ready 3×3 MODULAR ISLAND AUTO-TILE TILESET (9-patch terrain island) on a 100% pure native transparent RGBA background.

ISLAND AUTO-TILE BRIEF:
- Material / Biome: ${params.prompt.trim()}

STRICT 3×3 GRID AUTO-TILE RULES (CRITICAL FOR GODOT / UNITY TILEMAP SLICING):
- Fill the 1:1 square canvas as ONE unified, clean, perfectly aligned 3-columns × 3-rows (9 equal square cells) modular terrain island viewed strictly top-down / orthographic 3/4:
  - Top Row: [Top-Left Outer Corner] | [Top Edge (repeats horizontally)] | [Top-Right Outer Corner]
  - Middle Row: [Left Edge (repeats vertically)] | [Center Walkable Fill Tile (repeats seamlessly in all 4 directions)] | [Right Edge (repeats vertically)]
  - Bottom Row: [Bottom-Left Outer Corner / Cliff Base] | [Bottom Edge / Cliff Front (repeats horizontally)] | [Bottom-Right Outer Corner / Cliff Base]
- All 9 cells form ONE continuous, unbroken 3×3 island filling the 1:1 canvas edge-to-edge (ZERO transparent gaps, ZERO white/transparent gutter lines separating the 9 tiles; pure alpha=0 transparency appears ONLY outside the rounded outer silhouette edges of the island!).
- Keep the outer island boundary aligned closely to the 3×3 cell grid so cutting the image into 3 equal columns × 3 equal rows produces 9 immediately usable auto-tile pieces with matching edge height, grass/stone overhang, and shading.
- Background discipline: Keep the walkable top surface calm and 20–30% softer in contrast so characters walking on the tiles pop unmistakably.
- STRICTLY ZERO characters, ZERO buildings/trees sticking outside cell edges, ZERO drawn grid lines, ZERO gutter gaps between tiles, ZERO borders, ZERO text or labels.

${styleBlock}`
}

/**
 * Pure Node ($0) 3-Tile Platform strip aligner:
 * Detects the 3 separated transparent platform pieces via connected-component slicing
 * and stitches them onto an exact uniform `3×1` horizontal sprite strip (`3*tileSize × tileSize`).
 */
export function alignPlatform3TileStripPngBuffer(
  rawPngBuffer: Buffer,
  tileSize = 256
): { pngBuffer: Buffer; aligned: boolean; detectedCount: number } {
  const sliced = sliceAlphaConnectedComponentsPng(rawPngBuffer, {
    expectedCount: 3,
    maxComponents: 3,
    readingOrder: 'horizontal',
    squareOutput: true,
    paddingRatio: 0.02,
  })
  if (sliced.length !== 3) {
    return {
      pngBuffer: rawPngBuffer,
      aligned: false,
      detectedCount: sliced.length,
    }
  }
  const tiles = sliced.map((c) => toDataUrl(c.pngBuffer.toString('base64'), 'image/png'))
  const stitchedUrl = stitchHorizontalPngsToDataUrl(tiles, tileSize)
  return {
    pngBuffer: Buffer.from(parseDataUrl(stitchedUrl).data, 'base64'),
    aligned: true,
    detectedCount: 3,
  }
}

/**
 * Pure Node ($0) 3×3 Island Auto-Tile packer:
 * - If NB3 drew 9 separated cells with transparent gutters between them, detects all 9 cells in
 *   3×3 reading order and packs them flush edge-to-edge with ZERO internal gaps (`3*tileSize × 3*tileSize`).
 * - If NB3 drew 1 continuous island with empty outer margin, tightly crops to its alpha bbox and
 *   normalizes to `3*tileSize × 3*tileSize` so Godot/Unity 3×3 grid slicing fits flush with zero margin drift.
 */
export function packIsland3x3AutoTilePngBuffer(
  rawPngBuffer: Buffer,
  tileSize = 256
): { pngBuffer: Buffer; packed: boolean; mode: 'packed_9_cells' | 'tight_crop_island' | 'raw' } {
  const src = decodePngBuffer(rawPngBuffer)
  const outSize = tileSize * 3
  const comps = sliceAlphaConnectedComponentsPng(rawPngBuffer, {
    maxComponents: 12,
    readingOrder: 'grid',
    squareOutput: false,
    paddingRatio: 0,
  })

  if (comps.length === 9) {
    const out = new PNG({ width: outSize, height: outSize })
    out.data.fill(0)
    for (let idx = 0; idx < 9; idx++) {
      const col = idx % 3
      const row = Math.floor(idx / 3)
      const { x: bx, y: by, width: bw, height: bh } = comps[idx].bbox
      // Trim 2px of semi-transparent AA feather ONLY on inner shared seam edges (never outer silhouette!)
      const insetL = col > 0 ? Math.min(2, Math.floor(bw * 0.012)) : 0
      const insetR = col < 2 ? Math.min(2, Math.floor(bw * 0.012)) : 0
      const insetT = row > 0 ? Math.min(2, Math.floor(bh * 0.012)) : 0
      const insetB = row < 2 ? Math.min(2, Math.floor(bh * 0.012)) : 0
      const sx0 = bx + insetL
      const sy0 = by + insetT
      const cw = Math.max(1, bw - insetL - insetR)
      const ch = Math.max(1, bh - insetT - insetB)
      const rawCell = new PNG({ width: cw, height: ch })
      for (let y = 0; y < ch; y++) {
        const sRow = (sy0 + y) * src.width + sx0
        const dRow = y * cw
        for (let x = 0; x < cw; x++) {
          const so = (sRow + x) * 4
          const doff = (dRow + x) * 4
          rawCell.data[doff] = src.data[so]
          rawCell.data[doff + 1] = src.data[so + 1]
          rawCell.data[doff + 2] = src.data[so + 2]
          rawCell.data[doff + 3] = src.data[so + 3]
        }
      }
      const resized = resizePngToMatch(rawCell, tileSize, tileSize)
      const dx0 = col * tileSize
      const dy0 = row * tileSize
      for (let y = 0; y < tileSize; y++) {
        const sRow = y * tileSize
        const dRow = (dy0 + y) * outSize + dx0
        for (let x = 0; x < tileSize; x++) {
          const so = (sRow + x) * 4
          const doff = (dRow + x) * 4
          out.data[doff] = resized.data[so]
          out.data[doff + 1] = resized.data[so + 1]
          out.data[doff + 2] = resized.data[so + 2]
          out.data[doff + 3] = resized.data[so + 3]
        }
      }
    }
    return { pngBuffer: PNG.sync.write(out), packed: true, mode: 'packed_9_cells' }
  }

  // Continuous island: tightly crop to opaque alpha bounding box so 3×3 edges sit flush
  let minX = src.width
  let minY = src.height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < src.height; y++) {
    const row = y * src.width
    for (let x = 0; x < src.width; x++) {
      if (src.data[(row + x) * 4 + 3] >= 24) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX <= minX || maxY <= minY) {
    return { pngBuffer: rawPngBuffer, packed: false, mode: 'raw' }
  }
  const cw = maxX - minX + 1
  const ch = maxY - minY + 1
  const cropped = new PNG({ width: cw, height: ch })
  for (let y = 0; y < ch; y++) {
    const sRow = (minY + y) * src.width + minX
    const dRow = y * cw
    for (let x = 0; x < cw; x++) {
      const so = (sRow + x) * 4
      const doff = (dRow + x) * 4
      cropped.data[doff] = src.data[so]
      cropped.data[doff + 1] = src.data[so + 1]
      cropped.data[doff + 2] = src.data[so + 2]
      cropped.data[doff + 3] = src.data[so + 3]
    }
  }
  const normalized = resizePngToMatch(cropped, outSize, outSize)
  return { pngBuffer: PNG.sync.write(normalized), packed: true, mode: 'tight_crop_island' }
}

/**
 * Generate a 3×3 Island Auto-Tile (`1:1`, 3×3 grid) or 3-Tile Side-Scrolling Platform (`21:9` -> `3×1`
 * aligned uniform strip) via Gemini Nano Banana 3 (`v1beta`).
 */
export async function generateSceneAutoTile(params: {
  prompt: string
  mode: SceneAutoTileMode
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  masterSceneDataUrl?: string | null
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  imageDataUrl: string
  cols: number
  rows: number
  aligned?: boolean
  interactionId: string
  estimatedCostUsd: number
}> {
  const imageSize: GeminiImageSize = params.imageSize || '1K'
  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []

  if (params.masterSceneDataUrl) {
    const raw = parseDataUrl(params.masterSceneDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(
      `Image ${input.length} is the approved MASTER SCENE for this level — match ONLY its ground/cliff material palette, surface grain, and rendering craft.`
    )
  } else if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(input.length, params.stylePack, 'scene_tile'))
  }

  const prompt = buildSceneAutoTilePrompt({
    prompt: params.prompt,
    mode: params.mode,
    stylePack: params.stylePack,
    fallbackStyle: params.fallbackStyle,
    fallbackPerspective: params.fallbackPerspective,
    roleNotes,
  })
  input.push({ type: 'text', text: prompt })

  const aspectRatio = params.mode === 'platform_3tile' ? '21:9' : '1:1'
  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('scene_tile') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: aspectRatio,
        image_size: imageSize,
        background: 'transparent',
      },
    },
    {
      lane: 'image',
      background: true,
      label: `scene:auto-tile:${params.mode}`,
      callLabel: params.callLabel ?? `autotile-${params.mode}`,
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error('生成自动砖块套装失败：模型未返回图像。')
  }

  let finalDataUrl = toDataUrl(img.data, img.mimeType)
  let aligned = false
  if (img.mimeType.toLowerCase().includes('png')) {
    try {
      const tileSz = imageSize === '1K' ? 256 : 384
      if (params.mode === 'platform_3tile') {
        const res = alignPlatform3TileStripPngBuffer(Buffer.from(img.data, 'base64'), tileSz)
        if (res.aligned) {
          finalDataUrl = toDataUrl(res.pngBuffer.toString('base64'), 'image/png')
          aligned = true
        }
      } else {
        const res = packIsland3x3AutoTilePngBuffer(Buffer.from(img.data, 'base64'), tileSz)
        if (res.packed) {
          finalDataUrl = toDataUrl(res.pngBuffer.toString('base64'), 'image/png')
          aligned = true
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }

  return {
    imageDataUrl: finalDataUrl,
    cols: 3,
    rows: params.mode === 'platform_3tile' ? 1 : 3,
    aligned,
    interactionId: getInteractionId(interaction),
    estimatedCostUsd: estimateImageCostUsd(IMAGE_MODEL, imageSize),
  }
}
