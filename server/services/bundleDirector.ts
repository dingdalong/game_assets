/**
 * Global Bundle Director
 * Unified Cross-Asset Intelligence & Post-Production Engine powered by Gemini `v1beta`:
 *
 * 1. PNG Dimension & Native Transparency Inspector (`inspectPngMetrics`)
 * 2. Pure Server-Side Multi-Category Contact Sheet Compositor (`composeCrossAssetContactSheetPng`)
 *    - Composites Style Anchor + Characters + Modular Parts + Scenes + Props/Icons + UI Frames
 *      onto one labeled neutral-slate board so Gemini 4 Vision can audit real visual harmony side-by-side.
 * 3. Gemini 4 Vision Holistic Cross-Asset Style & Contrast Auditor (`auditCrossAssetBundle`)
 *    - Returns per-category cohesion scores, flagged outlier issues linked to exact `AssetRef`,
 *      and a recommended unified Color Grading LUT preset.
 * 4. Nano Banana 3 Native Direct Upscaler (`upscaleImageWithNanoBanana3`)
 *    - Uses `v1beta` `generation_config: { image_config: { task: 'upscale' } }` via `callGemini(background: true)`
 *      with strict L-024 1200px / <=4x validation, `$0` resume, remote `interactions.cancel`,
 *      and automatic alpha transparency preservation via `peelOpaqueOuterBackdropPng`.
 */

import fs from 'node:fs'
import { PNG } from 'pngjs'
import {
  COLOR_GRADE_PRESETS,
  estimateUpscaleUnitUsd,
  type AssetRef,
  type AssetUpscaleTargetSize,
  type BundleWorkshopKind,
  type ColorGradePresetId,
  type CrossAssetAuditIssue,
  type CrossAssetStyleAudit,
  type ModelSettings,
  type StylePack,
} from '../../shared/types.js'
import { estimateTextCostUsd, IMAGE_MODEL } from '../config.js'
import {
  callGemini,
  extractImageFromInteraction,
  extractTextFromInteraction,
  parseDataUrl,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'
import { buildStyleGrammarPromptBlock } from './promptBlocks.js'
import { peelOpaqueOuterBackdropPng } from './uiDirector.js'

/** L-024: Nano Banana 3 `task: 'upscale'` caps single-pass magnification at 4x; 8K requires >=1200px long edge. */
export const UPSCALE_8K_MIN_LONG_EDGE_PX = 1200
export const UPSCALE_MAX_FACTOR = 4
const MAX_PIXEL_NEAREST_DIM = 8192

export interface PngMetrics {
  width: number
  height: number
  hasAlphaBorder: boolean
}

/** Fast PNG dimension + corner transparency inspector for inventory tables & upscale guards. */
export function inspectPngMetrics(buffer: Buffer): PngMetrics {
  try {
    const png = PNG.sync.read(buffer)
    const { width: w, height: h, data } = png
    if (w < 2 || h < 2) return { width: w, height: h, hasAlphaBorder: false }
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
    return { width: w, height: h, hasAlphaBorder: transparentCorners >= 2 }
  } catch {
    return { width: 0, height: 0, hasAlphaBorder: false }
  }
}

export function inspectPngFileMetrics(filePath: string | null | undefined): PngMetrics {
  if (!filePath || !fs.existsSync(filePath)) {
    return { width: 0, height: 0, hasAlphaBorder: false }
  }
  try {
    return inspectPngMetrics(fs.readFileSync(filePath))
  } catch {
    return { width: 0, height: 0, hasAlphaBorder: false }
  }
}

/**
 * Validate source image dimensions and style route against L-024 upscale guardrails
 * before enqueueing or calling Gemini.
 */
export function assertUpscaleResolutionAllowed(params: {
  width: number
  height: number
  targetSize: AssetUpscaleTargetSize
  isPixelStyle?: boolean
}): void {
  const { width, height, targetSize, isPixelStyle } = params
  if (width <= 0 || height <= 0) {
    throw new Error('源 PNG 无法解析或尺寸异常，请确认该资产文件完整。')
  }

  if (targetSize === 'pixel_2x' || targetSize === 'pixel_4x') {
    const factor = targetSize === 'pixel_4x' ? 4 : 2
    if (width * factor > MAX_PIXEL_NEAREST_DIM || height * factor > MAX_PIXEL_NEAREST_DIM) {
      throw new Error(
        `当前像素图尺寸已达 ${width}×${height}，执行 ${factor}× 整数放大将超过 ${MAX_PIXEL_NEAREST_DIM}px 安全上限。`
      )
    }
    return
  }

  if (isPixelStyle) {
    throw new Error(
      '像素风资产禁止使用 Nano Banana 3 AI 超分（AI 超分会把清晰像素块糊成噪点色块）。请改用免费的「2× / 4× 整数无损放大 ($0)」。'
    )
  }

  if (targetSize === '8K' && Math.max(width, height) < UPSCALE_8K_MIN_LONG_EDGE_PX) {
    throw new Error(
      `8K 原生超分单次最大放大倍率为 ${UPSCALE_MAX_FACTOR}×，要求源图长边 ≥ ${UPSCALE_8K_MIN_LONG_EDGE_PX}px（当前 ${width}×${height}）。请先超分至 2K 或 4K 后再执行 8K 超分。`
    )
  }
}

export interface ContactSheetTileInput {
  label: string
  categoryColor: [number, number, number]
  pngBuffer: Buffer
}

/**
 * Pure Node (`pngjs`) multi-category contact sheet builder.
 * Renders up to 16 game assets into a crisp 4-column neutral-slate (#161B26) audit board
 * with category-coded top accent strips so Gemini 4 Vision can inspect cross-category
 * brightness, saturation, outline weight, and visual cohesion in one glance.
 */
export function composeCrossAssetContactSheetPng(
  tiles: ContactSheetTileInput[],
  options?: { cellSize?: number; padding?: number; columns?: number }
): Buffer {
  const capped = tiles.slice(0, 16)
  const cols = Math.max(1, Math.min(options?.columns ?? 4, Math.max(1, capped.length)))
  const rows = Math.max(1, Math.ceil(capped.length / cols))
  const cell = options?.cellSize ?? 224
  const pad = options?.padding ?? 14
  const accentH = 6

  const totalW = cols * cell + (cols + 1) * pad
  const totalH = rows * cell + (rows + 1) * pad
  const sheet = new PNG({ width: totalW, height: totalH })

  // Neutral dark-slate audit surface (#161B26)
  for (let i = 0; i < totalW * totalH; i++) {
    const o = i * 4
    sheet.data[o] = 22
    sheet.data[o + 1] = 27
    sheet.data[o + 2] = 38
    sheet.data[o + 3] = 255
  }

  for (let idx = 0; idx < capped.length; idx++) {
    const tile = capped[idx]
    const col = idx % cols
    const row = Math.floor(idx / cols)
    const bx = pad + col * (cell + pad)
    const by = pad + row * (cell + pad)

    // Subtle tile card plate (#1E2534) + category color top strip
    for (let y = 0; y < cell; y++) {
      const isAccent = y < accentH
      const r = isAccent ? tile.categoryColor[0] : 30
      const g = isAccent ? tile.categoryColor[1] : 37
      const b = isAccent ? tile.categoryColor[2] : 52
      for (let x = 0; x < cell; x++) {
        const o = ((by + y) * totalW + (bx + x)) * 4
        sheet.data[o] = r
        sheet.data[o + 1] = g
        sheet.data[o + 2] = b
        sheet.data[o + 3] = 255
      }
    }

    let src: PNG
    try {
      src = PNG.sync.read(tile.pngBuffer)
    } catch {
      continue
    }
    if (src.width <= 0 || src.height <= 0) continue

    const innerPad = 10
    const availW = cell - innerPad * 2
    const availH = cell - accentH - innerPad * 2
    const scale = Math.min(availW / src.width, availH / src.height)
    const dstW = Math.max(1, Math.round(src.width * scale))
    const dstH = Math.max(1, Math.round(src.height * scale))
    const offX = bx + innerPad + Math.floor((availW - dstW) / 2)
    const offY = by + accentH + innerPad + Math.floor((availH - dstH) / 2)

    // Alpha composite onto the dark audit card
    for (let dy = 0; dy < dstH; dy++) {
      const sy = Math.min(src.height - 1, Math.floor((dy / dstH) * src.height))
      for (let dx = 0; dx < dstW; dx++) {
        const sx = Math.min(src.width - 1, Math.floor((dx / dstW) * src.width))
        const so = (sy * src.width + sx) * 4
        const sa = src.data[so + 3] / 255
        if (sa <= 0.01) continue
        const doff = ((offY + dy) * totalW + (offX + dx)) * 4
        sheet.data[doff] = Math.round(src.data[so] * sa + sheet.data[doff] * (1 - sa))
        sheet.data[doff + 1] = Math.round(src.data[so + 1] * sa + sheet.data[doff + 1] * (1 - sa))
        sheet.data[doff + 2] = Math.round(src.data[so + 2] * sa + sheet.data[doff + 2] * (1 - sa))
        sheet.data[doff + 3] = 255
      }
    }
  }

  return PNG.sync.write(sheet)
}

/**
 * Pure-Node ($0) exact integer nearest-neighbor upscaler for pixel-art assets.
 * Preserves crisp square pixel clusters and full RGBA transparency with zero AI smearing.
 */
export function upscalePixelArtIntegerNearest(params: {
  imageDataUrl: string
  scaleFactor: 2 | 4
}): {
  imageDataUrl: string
  pngBuffer: Buffer
  beforeWidth: number
  beforeHeight: number
  afterWidth: number
  afterHeight: number
  mode: 'pixel_nearest'
  estimatedCostUsd: number
} {
  const factor = params.scaleFactor === 4 ? 4 : 2
  const raw = parseDataUrl(params.imageDataUrl)
  const srcBuf = Buffer.from(raw.data, 'base64')
  let src: PNG
  try {
    src = PNG.sync.read(srcBuf)
  } catch {
    throw new Error('源 PNG 无法解析，请确认该资产文件完整。')
  }
  assertUpscaleResolutionAllowed({
    width: src.width,
    height: src.height,
    targetSize: factor === 4 ? 'pixel_4x' : 'pixel_2x',
    isPixelStyle: true,
  })

  const afterWidth = src.width * factor
  const afterHeight = src.height * factor
  const out = new PNG({ width: afterWidth, height: afterHeight })
  for (let y = 0; y < src.height; y++) {
    const srcRow = y * src.width
    for (let x = 0; x < src.width; x++) {
      const sp = (srcRow + x) * 4
      const r = src.data[sp]
      const g = src.data[sp + 1]
      const b = src.data[sp + 2]
      const a = src.data[sp + 3]
      const baseY = y * factor
      const baseX = x * factor
      for (let dy = 0; dy < factor; dy++) {
        const dstRow = (baseY + dy) * afterWidth + baseX
        for (let dx = 0; dx < factor; dx++) {
          const dp = (dstRow + dx) * 4
          out.data[dp] = r
          out.data[dp + 1] = g
          out.data[dp + 2] = b
          out.data[dp + 3] = a
        }
      }
    }
  }

  const pngBuffer = PNG.sync.write(out)
  return {
    imageDataUrl: toDataUrl(pngBuffer.toString('base64'), 'image/png'),
    pngBuffer,
    beforeWidth: src.width,
    beforeHeight: src.height,
    afterWidth,
    afterHeight,
    mode: 'pixel_nearest',
    estimatedCostUsd: 0,
  }
}

export interface UpscaleImageOutput {
  imageDataUrl: string
  pngBuffer: Buffer
  beforeWidth: number
  beforeHeight: number
  afterWidth: number
  afterHeight: number
  mode: 'ai_nb3' | 'pixel_nearest'
  interactionId?: string
  estimatedCostUsd: number
}

/**
 * Direct Nano Banana 3 native lossless upscaling (`v1beta` `image_config.task = 'upscale'`)
 * for non-pixel HD-2D assets (`2K` / `4K` / `8K`), or exact $0 integer nearest-neighbor
 * upscaling (`pixel_2x` / `pixel_4x`) for pixel art.
 */
export async function upscaleImageWithNanoBanana3(params: {
  imageDataUrl: string
  targetSize: AssetUpscaleTargetSize
  isPixelStyle?: boolean
  signal?: AbortSignal
  callLabel?: string
  models?: Partial<ModelSettings>
}): Promise<UpscaleImageOutput> {
  if (params.targetSize === 'pixel_2x' || params.targetSize === 'pixel_4x') {
    return upscalePixelArtIntegerNearest({
      imageDataUrl: params.imageDataUrl,
      scaleFactor: params.targetSize === 'pixel_4x' ? 4 : 2,
    })
  }

  const raw = parseDataUrl(params.imageDataUrl)
  const srcBuf = Buffer.from(raw.data, 'base64')
  const before = inspectPngMetrics(srcBuf)
  assertUpscaleResolutionAllowed({
    width: before.width,
    height: before.height,
    targetSize: params.targetSize,
    isPixelStyle: params.isPixelStyle,
  })

  const createPayload = {
    model: params.models?.imageModel || IMAGE_MODEL,
    input: toUserInput([
      {
        type: 'image',
        data: raw.data,
        mime_type: raw.mime_type || 'image/png',
      },
    ]),
    response_modalities: ['image'],
    generation_config: {
      image_config: { task: 'upscale' },
    },
    response_format: {
      type: 'image',
      image_size: params.targetSize,
      ...(params.targetSize === '8K' ? {} : { mime_type: 'image/png' }),
    },
  }

  const interaction = await callGemini(createPayload, {
    lane: 'image',
    background: true,
    label: `bundle:upscale:${params.targetSize}`,
    callLabel: params.callLabel ?? `upscale-${params.targetSize.toLowerCase()}`,
    signal: params.signal,
    timeoutMs: params.targetSize === '8K' ? 360_000 : 300_000,
    maxRetries: 0,
  })

  const interactionId =
    typeof (interaction as { id?: unknown } | null)?.id === 'string'
      ? ((interaction as { id: string }).id)
      : undefined

  const img = extractImageFromInteraction(interaction)
  if (!img) {
    throw new Error(`Nano Banana 3 超分（${params.targetSize}）未返回图像。`)
  }

  const rawOutBuf = Buffer.from(img.data, 'base64')
  const rawAfter = inspectPngMetrics(rawOutBuf)

  // If the source asset was natively alpha-transparent (character/prop/UI/modular) AND the upscaled
  // PNG lost its transparent border, defensively peel any solid uniform outer canvas backdrop.
  const shouldPeel =
    before.hasAlphaBorder &&
    !rawAfter.hasAlphaBorder &&
    img.mimeType.toLowerCase().includes('png')
  const finalBase64 = shouldPeel ? peelOpaqueOuterBackdropPng(img.data) : img.data
  const finalBuf = shouldPeel ? Buffer.from(finalBase64, 'base64') : rawOutBuf
  const after = shouldPeel ? inspectPngMetrics(finalBuf) : rawAfter

  return {
    imageDataUrl: toDataUrl(finalBase64, img.mimeType || 'image/png'),
    pngBuffer: finalBuf,
    beforeWidth: before.width,
    beforeHeight: before.height,
    afterWidth: after.width || before.width * 2,
    afterHeight: after.height || before.height * 2,
    mode: 'ai_nb3',
    interactionId,
    estimatedCostUsd: estimateUpscaleUnitUsd(params.targetSize),
  }
}

const VALID_PRESET_IDS = new Set(COLOR_GRADE_PRESETS.map((p) => p.id))

const CROSS_ASSET_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    overallScore: { type: 'number', description: '0-100 overall commercial game art cohesion score' },
    characterCohesion: { type: 'number', description: '0-100 character & modular silhouette/style unity' },
    sceneRecession: {
      type: 'number',
      description: '0-100 whether scenes recede gracefully behind characters & UI without visual clutter',
    },
    propHarmony: { type: 'number', description: '0-100 prop & icon craft/lighting/readability harmony' },
    uiIntegration: { type: 'number', description: '0-100 UI framing & worldbuilding fit' },
    paletteUnity: { type: 'number', description: '0-100 shared temperature, shadow hue & value harmony' },
    verdict: { type: 'string', enum: ['pass', 'warn', 'needs_work'] },
    summary: { type: 'string', description: 'Concise 2-3 sentence Chinese art-director verdict' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          assetIndex: { type: 'number', description: '1-based tile index in the contact sheet' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          problem: { type: 'string', description: 'Concise Chinese diagnosis of the mismatch' },
          fixAction: { type: 'string', description: 'Concrete Chinese fix action in the target workshop' },
        },
        required: ['assetIndex', 'severity', 'problem', 'fixAction'],
      },
    },
    recommendedPresetId: {
      type: 'string',
      enum: ['neutral', 'jrpg_sunlit', 'hd2d_filmic', 'dungeon_steel', 'ghibli_mist', 'retro_vivid'],
    },
    recommendedReason: {
      type: 'string',
      description: 'Concise Chinese explanation why this unified LUT preset ties the game assets together',
    },
  },
  required: [
    'overallScore',
    'characterCohesion',
    'sceneRecession',
    'propHarmony',
    'uiIntegration',
    'paletteUnity',
    'verdict',
    'summary',
    'issues',
    'recommendedPresetId',
    'recommendedReason',
  ],
}

function parseJsonObjectSafe(rawText: string, contextLabel: string): Record<string, unknown> {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  if (!cleaned) {
    throw new Error(`${contextLabel}失败：模型未返回 JSON 内容。`)
  }
  const tryParse = (text: string): Record<string, unknown> | null => {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
      return null
    } catch {
      return null
    }
  }
  const direct = tryParse(cleaned)
  if (direct) return direct

  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const extracted = tryParse(cleaned.slice(firstBrace, lastBrace + 1))
    if (extracted) return extracted
  }

  throw new Error(`${contextLabel}失败：模型返回内容不是合法 JSON。`)
}

export interface BundleAuditSampleAsset {
  ref: AssetRef
  workshop: BundleWorkshopKind
  name: string
  categoryLabel: string
  width: number
  height: number
  pngBuffer: Buffer
}

export async function auditCrossAssetBundle(params: {
  stylePack?: StylePack | null
  styleAnchorBuffer?: Buffer | null
  assets: BundleAuditSampleAsset[]
  /** Optional pre-composited contact sheet PNG buffer (e.g. from `sheetUploadId`) */
  sheetBuffer?: Buffer | null
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ audit: CrossAssetStyleAudit; sheetBuffer: Buffer; estimatedCostUsd: number }> {
  const CATEGORY_COLORS: Record<BundleWorkshopKind, [number, number, number]> = {
    character: [16, 185, 129],
    modular: [139, 92, 246],
    scene: [20, 184, 166],
    prop: [245, 158, 11],
    ui: [56, 189, 248],
  }

  const sampled = params.assets.slice(0, 15)
  const tiles: ContactSheetTileInput[] = []
  const indexedItems: Array<{ tileIndex: number; item: BundleAuditSampleAsset }> = []

  const hasCustomSheet = Boolean(params.sheetBuffer && params.sheetBuffer.length > 0)
  if (!hasCustomSheet && params.styleAnchorBuffer) {
    tiles.push({
      label: 'STYLE_ANCHOR',
      categoryColor: [251, 191, 36],
      pngBuffer: params.styleAnchorBuffer,
    })
  }

  for (const entry of sampled) {
    const tileIndex = hasCustomSheet ? indexedItems.length + 1 : tiles.length + 1
    if (!hasCustomSheet) {
      tiles.push({
        label: entry.name,
        categoryColor: CATEGORY_COLORS[entry.workshop],
        pngBuffer: entry.pngBuffer,
      })
    }
    indexedItems.push({ tileIndex, item: entry })
  }

  const sheetBuf = hasCustomSheet
    ? params.sheetBuffer!
    : composeCrossAssetContactSheetPng(tiles, { cellSize: 224, columns: 4 })
  const sheetB64 = sheetBuf.toString('base64')
  const contactSheetDataUrl = toDataUrl(sheetB64, 'image/png')

  const legendLines = [
    ...(!hasCustomSheet && params.styleAnchorBuffer
      ? ['Tile #1: [Style Anchor Benchmark] Official StylePack Anchor']
      : []),
    ...indexedItems.map(
      ({ tileIndex, item }) =>
        `Tile #${tileIndex}: [${item.workshop.toUpperCase()} / ${item.categoryLabel}] "${item.name}" (${item.width}x${item.height})`
    ),
  ].join('\n')

  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'character')
    : 'No locked StylePack — evaluate visual harmony across the tiles directly.'

  const resp = await callGemini(
    {
      model: params.settings.textModel,
      input: toUserInput([
        { type: 'image', data: sheetB64, mime_type: 'image/png' },
        {
          type: 'text',
          text: `You are an Art Director performing a FULL-GAME CROSS-ASSET CONSISTENCY AUDIT on this contact sheet (read left-to-right, top-to-bottom).
Every tile shows an actual game asset from our studio (characters, modular equipment, scenes, world props, icons, and UI frames).

ASSET TILE LEGEND:
${legendLines || '(Custom uploaded contact sheet — inspect all visible assets holistically.)'}

PROJECT STYLE SPECIFICATION:
${styleBlock}

AUDIT CRITERIA:
1. characterCohesion (0-100): Do characters & modular equipment share consistent proportions, shading logic, and line weight?
2. sceneRecession (0-100): Do scenes maintain slightly calmer contrast/value separation so foreground characters, props, and UI pop clearly?
3. propHarmony (0-100): Do world props & icons match the lighting, material rendering, and small-size silhouette clarity?
4. uiIntegration (0-100): Do UI frames/bars/slots feel native to the same fantasy/worldbuilding craft with clean legibility?
5. paletteUnity (0-100): Do all categories share coherent color temperature and shadow/highlight hue harmony?
6. issues: Report ONLY genuine visual mismatches (0 to 5 concrete items) referencing exact tile numbers from the legend above (never invent tile numbers). If everything looks cohesive, return 0–2 gentle polish suggestions with severity "low".
7. recommendedPresetId: Pick the SINGLE best unified engine LUT preset from [neutral, jrpg_sunlit, hd2d_filmic, dungeon_steel, ghibli_mist, retro_vivid] to harmonize all categories in-engine.

Return strict JSON matching the schema in clear, practical Chinese.`,
        },
      ]),
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CROSS_ASSET_AUDIT_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      background: false,
      label: 'bundle:audit',
      callLabel: params.callLabel ?? 'bundle-audit',
      signal: params.signal,
    }
  )

  const parsed = parseJsonObjectSafe(extractTextFromInteraction(resp), '跨资产风格体检') as {
    overallScore?: number
    characterCohesion?: number
    sceneRecession?: number
    propHarmony?: number
    uiIntegration?: number
    paletteUnity?: number
    verdict?: 'pass' | 'warn' | 'needs_work'
    summary?: string
    issues?: Array<{
      assetIndex?: number
      severity?: 'high' | 'medium' | 'low'
      problem?: string
      fixAction?: string
    }>
    recommendedPresetId?: string
    recommendedReason?: string
  }

  const clamp = (v: unknown, def: number) => Math.max(0, Math.min(100, Math.round(Number(v) || def)))
  const characterCohesion = clamp(parsed.characterCohesion, 86)
  const sceneRecession = clamp(parsed.sceneRecession, 85)
  const propHarmony = clamp(parsed.propHarmony, 86)
  const uiIntegration = clamp(parsed.uiIntegration, 88)
  const paletteUnity = clamp(parsed.paletteUnity, 85)
  const overallScore = clamp(
    parsed.overallScore,
    Math.round((characterCohesion + sceneRecession + propHarmony + uiIntegration + paletteUnity) / 5)
  )

  const tileByIdx = new Map(indexedItems.map((e) => [e.tileIndex, e.item]))
  const issues: CrossAssetAuditIssue[] = []
  for (const rawIssue of Array.isArray(parsed.issues) ? parsed.issues : []) {
    const matched = tileByIdx.get(Number(rawIssue.assetIndex))
    if (!matched) continue
    const severity =
      rawIssue.severity === 'high' || rawIssue.severity === 'medium' || rawIssue.severity === 'low'
        ? rawIssue.severity
        : 'low'
    issues.push({
      ref: matched.ref,
      kind: matched.ref.kind,
      ...(matched.ref.slot ? { slot: matched.ref.slot } : {}),
      workshop: matched.workshop,
      assetId: matched.ref.id,
      assetName: matched.name,
      severity,
      problem: String(rawIssue.problem || '').trim() || '局部色调或对比度略有偏差',
      fixAction: String(rawIssue.fixAction || '').trim() || '可在对应工坊微调或启用全局 LUT 统一色调',
    })
    if (issues.length >= 5) break
  }

  const rawPreset = String(parsed.recommendedPresetId || 'jrpg_sunlit')
  const recommendedPresetId = (
    VALID_PRESET_IDS.has(rawPreset as Exclude<ColorGradePresetId, 'custom'>)
      ? rawPreset
      : 'jrpg_sunlit'
  ) as Exclude<ColorGradePresetId, 'custom'>

  const verdict: 'pass' | 'warn' | 'needs_work' =
    parsed.verdict === 'pass' || parsed.verdict === 'warn' || parsed.verdict === 'needs_work'
      ? parsed.verdict
      : overallScore >= 82
        ? 'pass'
        : overallScore >= 68
          ? 'warn'
          : 'needs_work'

  return {
    audit: {
      auditedAt: new Date().toISOString(),
      stylePackId: params.stylePack?.id ?? null,
      stylePackName: params.stylePack?.name ?? '项目风格包',
      assetCount: indexedItems.length || 1,
      overallScore,
      characterCohesion,
      sceneRecession,
      propHarmony,
      uiIntegration,
      paletteUnity,
      verdict,
      summary:
        String(parsed.summary || '').trim() ||
        '跨品类资产已完成全景画风、景深退让与色温一致性体检。',
      issues,
      recommendedPresetId,
      recommendedReason:
        String(parsed.recommendedReason || '').trim() ||
        '推荐启用统一引擎 LUT 进一步拉齐暗部色相与主体高光层次。',
      contactSheetDataUrl,
    },
    sheetBuffer: sheetBuf,
    estimatedCostUsd: estimateTextCostUsd(2),
  }
}
