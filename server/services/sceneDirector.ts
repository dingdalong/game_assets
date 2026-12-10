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

import {
  resolveWorldMetrics,
  type GeminiImageSize,
  type ModelSettings,
  type PerspectiveMode,
  type PixelArtStyle,
  type SceneAspectRatio,
  type SceneDecompositionPlan,
  type SceneLayerPlanItem,
  type SceneLayerRole,
  type SceneReadabilityAudit,
  type StylePack,
} from '../../shared/types.js'
import { estimateImageCostUsd } from '../config.js'
import {
  createGeminiClient,
  extractImageFromInteraction,
  extractTextFromInteraction,
  GEMINI_BATCH_MAX_CONCURRENCY,
  isGeminiQuotaOrCapacityError,
  parseDataUrl,
  runGeminiBatch,
  toDataUrl,
  toUserInput,
  withGeminiRetry,
} from './geminiClient.js'
import {
  analyzeSceneLayersQuality,
  decodePngBuffer,
  DEFAULT_OVERLAP_FAIL_THRESHOLD,
  measurePngAlphaStats,
} from './sceneLayerMetrics.js'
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
}): Promise<{ plan: SceneDecompositionPlan; estimatedCostUsd: number }> {
  const ai = createGeminiClient(undefined, { connectTimeoutMs: 15_000, maxRetries: 1 })
  const rawMaster = parseDataUrl(params.masterSceneDataUrl)
  const compactMaster = compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 512)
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

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: params.settings.textModel,
      input: toUserInput([
        { type: 'image', data: compactMaster.data, mime_type: compactMaster.mime_type },
        { type: 'text', text: prompt },
      ]) as never,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: SCENE_DECOMPOSITION_PLAN_SCHEMA,
      } as never,
      store: false,
    })
  )

  const parsed = JSON.parse(extractTextFromInteraction(interaction)) as {
    rationale?: unknown
    layers?: Array<Partial<SceneLayerPlanItem>>
  }
  const plan = normalizeSceneDecompositionPlan(parsed, explicitCount)
  return { plan, estimatedCostUsd: 0.001 }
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
}): string {
  const { layer, allLayers, aspectRatio, stylePack, userInstruction } = params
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
${refinementBlock}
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
${refinementBlock}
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
}): Promise<{
  imageDataUrl: string
  pngBuffer: Buffer
  transparentRatio: number
  estimatedCostUsd: number
}> {
  const startedAt = Date.now()
  // Single clean retry handled by withGeminiRetry; disable inner SDK retry to prevent 4x timeout stacking
  const ai = createGeminiClient(undefined, {
    timeoutMs: 150_000,
    connectTimeoutMs: 15_000,
    maxRetries: 0,
  })
  const imageSize = params.imageSize || '1K'
  const compactMaster =
    params.precompactedMaster ??
    (() => {
      const rawMaster = parseDataUrl(params.masterSceneDataUrl)
      return compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 768)
    })()

  const prompt = buildSingleLayerExtractionPrompt({
    layer: params.layer,
    allLayers: params.allLayers,
    aspectRatio: params.aspectRatio,
    stylePack: params.stylePack,
    userInstruction: params.userInstruction,
  })

  console.log(
    `[sceneDirector] -> extract ${params.layer.id} (${params.layer.label}, bg=${params.layer.isOpaque ? 'opaque' : 'transparent'})`
  )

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
        background: params.layer.isOpaque ? 'opaque' : 'transparent',
      } as never,
      store: false,
    })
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
}): Promise<{
  audit: SceneReadabilityAudit
  recompositedPngBuffer: Buffer | null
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
  })
  const pm = analysis.metrics

  // Build deterministic Chinese pixel-level warnings
  const pixelSuggestions: string[] = []
  for (const badId of pm.nonTransparentLayerIds) {
    const label = params.layers.find((l) => l.id === badId)?.label || badId
    pixelSuggestions.push(
      `图层「${label}」未输出有效透明底（存在实色底），建议点击该层「单层重拆」重新提取原生透明 PNG。`
    )
  }
  for (const pair of pm.overlapPairs.slice(0, 3)) {
    const pct = Math.round(pair.overlapRatio * 100)
    pixelSuggestions.push(
      `图层「${pair.layerALabel}」与「${pair.layerBLabel}」存在 ${pct}% 像素重叠，建议对其中一层点「单层重拆」并写明排除重复物件。`
    )
  }
  if (pm.recompositeDiffRatio !== null && pm.recompositeDiffRatio > 0.14) {
    pixelSuggestions.push(
      `原位回叠图与定调原图偏差偏高（${Math.round(pm.recompositeDiffRatio * 100)}%），建议切换「0偏移回叠」对比排查缺失或错位层。`
    )
  }

  let styleCohesionScore = 86
  let figureGroundScore = 84
  let visionCleanlinessScore = pm.objectiveCleanlinessScore
  let summary = ''
  let visionSuggestions: string[] = []
  let auditCost = 0

  if (!params.skipVisionAudit && params.settings && params.layers.length > 0) {
    try {
      const qaAi = createGeminiClient()
      const qaInput: Array<Record<string, unknown>> = [
        {
          type: 'image',
          data: compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 384).data,
          mime_type: 'image/png',
        },
      ]
      params.layers.slice(0, 5).forEach((l) => {
        const r = parseDataUrl(l.imageDataUrl)
        qaInput.push({
          type: 'image',
          data: compactReferencePngBase64(r.data, r.mime_type, 384).data,
          mime_type: 'image/png',
        })
      })
      qaInput.push({
        type: 'text',
        text: `You are a 2D Game Environment Art Director auditing Image 1 (Master Scene) and Images 2..${qaInput.length} (${params.layers.length} decomposed full-canvas layers).
Measured pixel telemetry (ground truth):
- Max pairwise overlap ratio between transparent layers: ${(pm.maxPairOverlapRatio * 100).toFixed(1)}%
- Non-transparent foreground layers: ${pm.nonTransparentLayerIds.length}
- 0-offset recomposite diff vs master: ${pm.recompositeDiffRatio !== null ? `${(pm.recompositeDiffRatio * 100).toFixed(1)}%` : 'N/A'}

Score objectively (0-100):
1. styleCohesionScore: Do all layers preserve the master scene's art style and color palette?
2. figureGroundScore: Is the walkable ground calm and uncluttered enough for playable characters to stand out clearly?
3. layerCleanlinessScore: Are layers cleanly mutually exclusive with zero duplicate structures, intact whole trees, clean Layer 0 inpainting, and crisp transparent alpha edges?
Return strict JSON with concise Chinese summary & actionable tips.`,
      })
      const qaResp = await withGeminiRetry(() =>
        qaAi.interactions.create({
          model: params.settings!.textModel,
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
      styleCohesionScore = Math.max(0, Math.min(100, Math.round(Number(parsed.styleCohesionScore) || 85)))
      figureGroundScore = Math.max(0, Math.min(100, Math.round(Number(parsed.figureGroundScore) || 83)))
      visionCleanlinessScore = Math.max(
        0,
        Math.min(100, Math.round(Number(parsed.layerCleanlinessScore) || pm.objectiveCleanlinessScore))
      )
      summary = String(parsed.summary || '').trim()
      visionSuggestions = Array.isArray(parsed.suggestions)
        ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean)
        : []
      auditCost = 0.001
    } catch {
      // Non-fatal vision audit skip; deterministic pixel metrics still apply!
    }
  }

  // Hard pixel cap: objective cleanliness prevents optimistic vision scores from hiding overlap/alpha errors
  const layerCleanlinessScore = Math.min(visionCleanlinessScore, pm.objectiveCleanlinessScore)
  const pixelHardPass =
    pm.nonTransparentLayerIds.length === 0 && pm.maxPairOverlapRatio <= DEFAULT_OVERLAP_FAIL_THRESHOLD
  const passed =
    pixelHardPass &&
    styleCohesionScore >= 75 &&
    figureGroundScore >= 72 &&
    layerCleanlinessScore >= 70

  const mergedSuggestions = [...pixelSuggestions]
  for (const s of visionSuggestions) {
    if (!mergedSuggestions.includes(s)) mergedSuggestions.push(s)
  }

  if (!summary) {
    summary = pixelHardPass
      ? `像素体检通过（最高层间重叠 ${Math.round(pm.maxPairOverlapRatio * 100)}%，纯净度 ${layerCleanlinessScore} 分）。`
      : `检测到图层重叠或透明异常（最高层间重叠 ${Math.round(pm.maxPairOverlapRatio * 100)}%，客观纯净度 ${pm.objectiveCleanlinessScore} 分），建议对标注层执行「单层重拆」。`
  }

  return {
    audit: {
      styleCohesionScore,
      figureGroundScore,
      layerCleanlinessScore,
      passed,
      summary,
      suggestions: mergedSuggestions.slice(0, 6),
      pixelMetrics: pm,
    },
    recompositedPngBuffer: analysis.recompositedPngBuffer,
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
  stylePack?: StylePack | null
  imageSize?: GeminiImageSize
  settings: ModelSettings
}): Promise<{
  plan: SceneDecompositionPlan
  layers: DecomposedSceneLayerOutput[]
  failedLayers: { layerId: string; label: string; message: string; isQuotaError?: boolean }[]
  skippedLayers: { layerId: string; label: string }[]
  abortedByQuota: boolean
  quotaWarning?: string
  audit: SceneReadabilityAudit | null
  recompositedPngBuffer: Buffer | null
  estimatedCostUsd: number
}> {
  const imageSize = params.imageSize || '1K'
  let totalCost = 0

  // Stage 1: Mutually-exclusive depth planning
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
      })
      plan = planned.plan
      totalCost += planned.estimatedCostUsd
      console.log(
        `[sceneDirector] Stage 1 depth plan ready in ${((Date.now() - planStart) / 1000).toFixed(1)}s: ${plan.layerCount} layers (${plan.layers.map((l) => `${l.id}:${l.label}`).join(' | ')})`
      )
    } catch (err) {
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

  // Pre-compact Master Scene ONCE for all parallel layer extractions
  const rawMaster = parseDataUrl(params.masterSceneDataUrl)
  const precompactedMaster = compactReferencePngBase64(rawMaster.data, rawMaster.mime_type, 768)

  // Stage 2: Per-layer dedicated Nano Banana 3 extraction (max 3 concurrent + 429/503 circuit breaker)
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
      }),
    { maxConcurrency: GEMINI_BATCH_MAX_CONCURRENCY }
  )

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

  // Stage 3: Deterministic pixel metrics + optional Vision audit (skip Vision when aborted by quota)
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
    estimatedCostUsd: Number(totalCost.toFixed(4)),
  }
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
