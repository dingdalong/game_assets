/**
 * Step 4: HD-2D Real-Time PBR Relighting Map Director
 * Generates pixel-registered tangent-space `normals`, `depth`, and `metalness` maps via
 * Nano Banana 3 (`v1beta` Interactions API, `background: true`, max 3 concurrent) and packs
 * `depth(R) + metalness(G) + binary skinFlag(B)` into a single 2-texture PBR pair
 * (`normals.png` + `depth_metal.png`) following battle-tested 2D relighting channel rules.
 */

import { PNG } from 'pngjs'
import type { GeminiImageSize, SceneAspectRatio } from '../../shared/types.js'
import { estimateImageCostUsd, getNb3ThinkingLevel } from '../config.js'
import {
  createGeminiClient,
  extractImageFromInteraction,
  GEMINI_BATCH_MAX_CONCURRENCY,
  parseDataUrl,
  runBackgroundInteraction,
  runGeminiBatch,
  toUserInput,
} from './geminiClient.js'
import { decodePngBuffer, resizePngToMatch } from './sceneLayerMetrics.js'
import { compactReferencePngBase64 } from './templateRenderer.js'

const IMAGE_MODEL = 'gemini-nano-banana-3' as const

export type RelightMapKind = 'normals' | 'depth' | 'metalness'

function clampU8(v: number): number {
  if (v <= 0) return 0
  if (v >= 255) return 255
  return Math.round(v)
}

export function buildRelightMapPrompt(params: {
  kind: RelightMapKind
  aspectRatio: SceneAspectRatio
  subjectKind: 'scene' | 'character'
}): string {
  const subjectLabel =
    params.subjectKind === 'character' ? '2D game character sprite' : '2D game environment scene'
  const sharedLock = `STRICT PIXEL-LOCK INVARIANTS (${params.aspectRatio}):
- Match Image 1 pixel-for-pixel in exact framing, scale, silhouette, and geometry — ZERO cropping, shifting, zooming, redrawing, borders, or text labels.
- Output a 100% opaque ${params.aspectRatio} PNG encoding ONLY the requested technical data pass (NO painted albedo color, NO black ink outlines, NO painterly texture noise).`

  if (params.kind === 'normals') {
    return `TANGENT-SPACE NORMAL MAP PASS (${subjectLabel}):
Convert Image 1 into a clean, smooth 3D tangent-space normal map (OpenGL +X right, +Y up, +Z facing camera):
- Flat surfaces facing straight toward the camera MUST be neutral lavender-blue #8080FF (R=128, G=128, B=255).
- Surfaces tilting RIGHT = brighter Red (R>128); tilting LEFT = lower Red (R<128).
- Surfaces tilting UP = brighter Green (G>128); tilting DOWN = lower Green (G<128).
- Encode smooth macro 3D form (cylindrical tree trunks, rounded stones, slanted steps, beveled pillars, curved folds/armor, domed foliage) without harsh black linework or high-frequency speckle noise.
- Empty/distant flat backdrop areas stay clean neutral #8080FF.
${sharedLock}`
  }

  if (params.kind === 'depth') {
    return `CAMERA-SPACE DEPTH MAP PASS (${subjectLabel}):
Convert Image 1 into a smooth, clean monochrome grayscale depth map (R=G=B):
- CLOSEST foreground objects = brightest white (RGB 235–255).
- MIDGROUND structures/characters/trees = mid gray (RGB 110–195), cleanly separating overlapping planes.
- DISTANT background sky/horizon = darkest charcoal (RGB 25–65).
- Smooth continuous depth gradients across ground floors and rounded volumes — NO texture patterns, NO painted shadows, NO outlines, NO text.
${sharedLock}`
  }

  return `METALLIC & SPECULAR REFLECTANCE MASK PASS (${subjectLabel}):
Convert Image 1 into a clean grayscale metalness/specular mask (R=G=B):
- Pure bright white (RGB 220–255) ONLY on polished metal, gold trim, bronze lanterns, blades, armor plates, glowing gems/crystals, glass, or wet glossy puddles.
- Pure matte black (RGB 0–20) on matte stone, rough brick, wood, bark, soil, foliage, grass, matte cloth, paper, sky, and bare skin.
- Crisp material separation matching Image 1's exact silhouettes — NO shaded lighting, NO text labels.
${sharedLock}`
}

/**
 * Pure-Node ($0) tangent-space normal sanitizer:
 * Ensures every encoded pixel represents a valid unit-length normal with positive +Z facing camera,
 * preventing dark/zero artifacts from causing black NaN spots in WebGL/Godot/Unity shaders.
 */
export function sanitizeNormalMapPng(normalPngBuf: Buffer, targetW?: number, targetH?: number): Buffer {
  let src = decodePngBuffer(normalPngBuf)
  if (targetW && targetH && (src.width !== targetW || src.height !== targetH)) {
    src = resizePngToMatch(src, targetW, targetH)
  }
  const out = new PNG({ width: src.width, height: src.height })
  for (let i = 0; i < src.data.length; i += 4) {
    const r = src.data[i]
    const g = src.data[i + 1]
    const b = src.data[i + 2]
    let nx = (r / 255) * 2 - 1
    let ny = (g / 255) * 2 - 1
    let nz = (b / 255) * 2 - 1
    if (r < 12 && g < 12 && b < 12) {
      nx = 0
      ny = 0
      nz = 1
    } else {
      if (nz < 0.08) nz = 0.08
      const len = Math.hypot(nx, ny, nz)
      if (len < 0.05) {
        nx = 0
        ny = 0
        nz = 1
      } else {
        nx /= len
        ny /= len
        nz /= len
      }
    }
    out.data[i] = clampU8((nx * 0.5 + 0.5) * 255)
    out.data[i + 1] = clampU8((ny * 0.5 + 0.5) * 255)
    out.data[i + 2] = clampU8((nz * 0.5 + 0.5) * 255)
    out.data[i + 3] = 255
  }
  return PNG.sync.write(out)
}

/**
 * Pure-Node ($0) 2-texture PBR channel packer:
 * Packs `R = depth`, `G = metalness`, `B = binary skinFlag (0 or 255, NEVER anti-aliased multi-enum)`,
 * `A = 255` into a single compact PNG (`depth_metal.png`) aligned to the target normal map resolution.
 */
export function packRelightDepthMetalPng(params: {
  depthPngBuf: Buffer
  metalnessPngBuf: Buffer
  sourceAlbedoPngBuf?: Buffer | null
  detectCharacterSkin?: boolean
  targetWidth?: number
  targetHeight?: number
}): Buffer {
  const depthRaw = decodePngBuffer(params.depthPngBuf)
  const w = params.targetWidth || depthRaw.width
  const h = params.targetHeight || depthRaw.height
  const depth = depthRaw.width === w && depthRaw.height === h ? depthRaw : resizePngToMatch(depthRaw, w, h)
  const metalRaw = decodePngBuffer(params.metalnessPngBuf)
  const metal = metalRaw.width === w && metalRaw.height === h ? metalRaw : resizePngToMatch(metalRaw, w, h)
  const albedo =
    params.detectCharacterSkin && params.sourceAlbedoPngBuf
      ? (() => {
          const rawA = decodePngBuffer(params.sourceAlbedoPngBuf)
          return rawA.width === w && rawA.height === h ? rawA : resizePngToMatch(rawA, w, h)
        })()
      : null

  const out = new PNG({ width: w, height: h })
  for (let i = 0; i < out.data.length; i += 4) {
    const dLuma = clampU8(
      depth.data[i] * 0.299 + depth.data[i + 1] * 0.587 + depth.data[i + 2] * 0.114
    )
    const mLuma = clampU8(
      metal.data[i] * 0.299 + metal.data[i + 1] * 0.587 + metal.data[i + 2] * 0.114
    )
    // Strictly binary 0 or 255 skin flag (Rule 3: never store multi-enum integers in an AA channel!)
    let skinFlag = 0
    if (albedo && albedo.data[i + 3] > 180 && mLuma < 50) {
      const r = albedo.data[i]
      const g = albedo.data[i + 1]
      const b = albedo.data[i + 2]
      const luma = r * 0.299 + g * 0.587 + b * 0.114
      if (luma >= 120 && luma <= 242 && r - b >= 16 && r - g >= 4 && g - b >= 4) {
        skinFlag = 255
      }
    }
    out.data[i] = dLuma
    out.data[i + 1] = skinFlag > 0 ? 0 : mLuma
    out.data[i + 2] = skinFlag
    out.data[i + 3] = 255
  }
  return PNG.sync.write(out)
}

/**
 * Generate a pixel-aligned HD-2D PBR relighting map pair (`normals.png` + packed `depth_metal.png`)
 * from an existing scene or character master PNG via Nano Banana 3 (3 parallel 1K calls, ~$0.10 total).
 */
export async function generateRelightMaps(params: {
  sourceImageDataUrl: string
  aspectRatio: SceneAspectRatio
  subjectKind: 'scene' | 'character'
  imageSize?: GeminiImageSize
}): Promise<{
  normalPngBuffer: Buffer
  depthMetalPngBuffer: Buffer
  estimatedCostUsd: number
}> {
  const ai = createGeminiClient(undefined, {
    timeoutMs: 180_000,
    connectTimeoutMs: 15_000,
    maxRetries: 0,
  })
  const imageSize: GeminiImageSize = params.imageSize || '1K'
  const raw = parseDataUrl(params.sourceImageDataUrl)
  const rawBuf = Buffer.from(raw.data, 'base64')
  const compact = compactReferencePngBase64(raw.data, raw.mime_type, 768)

  const kinds: RelightMapKind[] = ['normals', 'depth', 'metalness']
  const batch = await runGeminiBatch(
    kinds,
    async (kind) => {
      const prompt = buildRelightMapPrompt({
        kind,
        aspectRatio: params.aspectRatio,
        subjectKind: params.subjectKind,
      })
      const interaction = await runBackgroundInteraction(
        ai as never,
        {
          model: IMAGE_MODEL,
          input: toUserInput([
            { type: 'image', data: compact.data, mime_type: compact.mime_type },
            { type: 'text', text: prompt },
          ]),
          response_modalities: ['text', 'image'],
          generation_config: { thinking_level: getNb3ThinkingLevel('relight_map') },
          response_format: {
            type: 'image',
            mime_type: 'image/png',
            aspect_ratio: params.aspectRatio,
            image_size: imageSize,
            background: 'opaque',
          },
        },
        { label: `relight:${params.subjectKind}:${kind}` }
      )
      const img = extractImageFromInteraction(interaction)
      if (!img) {
        throw new Error(`生成 HD-2D 重光照贴图 (${kind}) 失败：模型未返回图像。`)
      }
      return Buffer.from(img.data, 'base64')
    },
    { maxConcurrency: GEMINI_BATCH_MAX_CONCURRENCY }
  )

  if (batch.failed.length > 0 || batch.succeeded.length < 3) {
    throw new Error(
      batch.failed[0]?.message || '生成 HD-2D 法线/深度/金属度贴图未全部成功，请重试。'
    )
  }

  const mapByKind = new Map<RelightMapKind, Buffer>()
  for (const ok of batch.succeeded) {
    mapByKind.set(ok.item, ok.value)
  }

  const normalRaw = mapByKind.get('normals')!
  const depthRaw = mapByKind.get('depth')!
  const metalRaw = mapByKind.get('metalness')!

  const normDecoded = decodePngBuffer(normalRaw)
  const normalPngBuffer = sanitizeNormalMapPng(normalRaw, normDecoded.width, normDecoded.height)
  const depthMetalPngBuffer = packRelightDepthMetalPng({
    depthPngBuf: depthRaw,
    metalnessPngBuf: metalRaw,
    sourceAlbedoPngBuf: params.subjectKind === 'character' ? rawBuf : null,
    detectCharacterSkin: params.subjectKind === 'character',
    targetWidth: normDecoded.width,
    targetHeight: normDecoded.height,
  })

  return {
    normalPngBuffer,
    depthMetalPngBuffer,
    estimatedCostUsd: Number((estimateImageCostUsd(IMAGE_MODEL, imageSize) * 3).toFixed(4)),
  }
}
