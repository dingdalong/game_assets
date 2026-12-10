/**
 * Pure Node (`pngjs`) Scene Layer Quality & Overlap Analyzer ($0, deterministic, zero DOM).
 * - Measures true RGBA transparency and corner alpha hygiene per layer.
 * - Computes pairwise opaque-pixel overlap ratios across transparent layers to catch duplicate objects.
 * - Builds a 0-offset painter's-order recomposited PNG and computes pixel fidelity vs Master Scene.
 */

import { PNG } from 'pngjs'
import type {
  SceneLayerOverlapPair,
  SceneLayerPixelMetrics,
  SceneLayerRole,
} from '../../shared/types.js'

export interface PngAlphaStats {
  width: number
  height: number
  transparentRatio: number
  opaquePixels: number
  semiPixels: number
  transparentCornerCount: number
}

export function decodePngBuffer(buffer: Buffer): PNG {
  return PNG.sync.read(buffer)
}

export function measurePngAlphaStats(png: PNG): PngAlphaStats {
  const { width, height, data } = png
  const total = width * height
  if (total === 0) {
    return {
      width,
      height,
      transparentRatio: 0,
      opaquePixels: 0,
      semiPixels: 0,
      transparentCornerCount: 0,
    }
  }

  let transparent = 0
  let opaque = 0
  let semi = 0
  for (let i = 3; i < data.length; i += 4) {
    const a = data[i]
    if (a < 16) transparent++
    else if (a > 128) opaque++
    else semi++
  }

  const corners: Array<[number, number]> = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ]
  let transparentCornerCount = 0
  for (const [x, y] of corners) {
    if (data[(y * width + x) * 4 + 3] < 24) {
      transparentCornerCount++
    }
  }

  return {
    width,
    height,
    transparentRatio: Number((transparent / total).toFixed(3)),
    opaquePixels: opaque,
    semiPixels: semi,
    transparentCornerCount,
  }
}

export function resizePngToMatch(src: PNG, targetW: number, targetH: number): PNG {
  if (src.width === targetW && src.height === targetH) return src
  const out = new PNG({ width: targetW, height: targetH })
  for (let y = 0; y < targetH; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / targetH))
    for (let x = 0; x < targetW; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / targetW))
      const si = (sy * src.width + sx) * 4
      const di = (y * targetW + x) * 4
      out.data[di] = src.data[si]
      out.data[di + 1] = src.data[si + 1]
      out.data[di + 2] = src.data[si + 2]
      out.data[di + 3] = src.data[si + 3]
    }
  }
  return out
}

/**
 * Straight-alpha Porter-Duff `source-over` recomposite of ordered layers at 0-offset.
 */
export function compositeSceneLayersPng(layers: PNG[], targetW?: number, targetH?: number): PNG | null {
  if (layers.length === 0) return null
  const w = targetW || layers[0].width
  const h = targetH || layers[0].height
  if (w <= 0 || h <= 0) return null

  const out = new PNG({ width: w, height: h })
  // Start with transparent black buffer; Layer 0 (opaque) fills the canvas cleanly
  out.data.fill(0)

  for (const rawLayer of layers) {
    const layer = resizePngToMatch(rawLayer, w, h)
    const src = layer.data
    const dst = out.data
    for (let i = 0; i < dst.length; i += 4) {
      const sa = src[i + 3] / 255
      if (sa <= 0) continue
      if (sa >= 0.999) {
        dst[i] = src[i]
        dst[i + 1] = src[i + 1]
        dst[i + 2] = src[i + 2]
        dst[i + 3] = 255
        continue
      }
      const da = dst[i + 3] / 255
      const outA = sa + da * (1 - sa)
      if (outA <= 0) continue
      dst[i] = Math.round((src[i] * sa + dst[i] * da * (1 - sa)) / outA)
      dst[i + 1] = Math.round((src[i + 1] * sa + dst[i + 1] * da * (1 - sa)) / outA)
      dst[i + 2] = Math.round((src[i + 2] * sa + dst[i + 2] * da * (1 - sa)) / outA)
      dst[i + 3] = Math.round(outA * 255)
    }
  }

  return out
}

/**
 * Mean absolute RGB difference normalized to 0..1 between two same-framing images.
 */
export function computeMeanAbsRgbDiff(a: PNG, b: PNG): number {
  const w = a.width
  const h = a.height
  if (w <= 0 || h <= 0) return 0
  const rb = resizePngToMatch(b, w, h)
  let sum = 0
  const totalChannels = w * h * 3
  for (let i = 0; i < a.data.length; i += 4) {
    sum +=
      Math.abs(a.data[i] - rb.data[i]) +
      Math.abs(a.data[i + 1] - rb.data[i + 1]) +
      Math.abs(a.data[i + 2] - rb.data[i + 2])
  }
  return Number((sum / (totalChannels * 255)).toFixed(4))
}

export interface SceneLayerMetricsInputItem {
  id: string
  label: string
  role?: SceneLayerRole
  isOpaque: boolean
  pngBuffer: Buffer
}

export interface SceneLayerAnalysisOutput {
  metrics: SceneLayerPixelMetrics
  transparentRatios: Record<string, number>
  recompositedPngBuffer: Buffer | null
}

export const DEFAULT_OVERLAP_WARN_THRESHOLD = 0.1
export const DEFAULT_OVERLAP_FAIL_THRESHOLD = 0.14
/** Mean per-channel RGB difference (0..255) below which overlapping opaque pixels are treated as duplicate copies */
const DUPLICATE_RGB_TOLERANCE = 28

/**
 * Analyze a decomposed scene layer stack deterministically:
 * - Verifies native RGBA transparency on non-opaque layers
 * - Computes pairwise duplicate-object pixel overlap across standing/overlay transparent layers
 *   (excluding `ground_base` continuous floor plates, which MUST be inpainted underneath standing props,
 *   and requiring similar RGB values so healthy behind-object inpainting is not mistaken for duplicates)
 * - Builds a 0-offset recomposite PNG and compares RGB fidelity against Master Scene
 */
export function analyzeSceneLayersQuality(params: {
  masterPngBuffer?: Buffer | null
  layers: SceneLayerMetricsInputItem[]
  overlapWarnThreshold?: number
}): SceneLayerAnalysisOutput {
  const warnThreshold = params.overlapWarnThreshold ?? DEFAULT_OVERLAP_WARN_THRESHOLD
  const decoded: Array<{
    id: string
    label: string
    role?: SceneLayerRole
    isOpaque: boolean
    png: PNG
    stats: PngAlphaStats
  }> = []
  const transparentRatios: Record<string, number> = {}

  for (const item of params.layers) {
    try {
      const png = decodePngBuffer(item.pngBuffer)
      const stats = measurePngAlphaStats(png)
      transparentRatios[item.id] = stats.transparentRatio
      decoded.push({
        id: item.id,
        label: item.label,
        role: item.role,
        isOpaque: item.isOpaque,
        png,
        stats,
      })
    } catch {
      transparentRatios[item.id] = 0
    }
  }

  let masterPng: PNG | null = null
  if (params.masterPngBuffer) {
    try {
      masterPng = decodePngBuffer(params.masterPngBuffer)
    } catch {
      masterPng = null
    }
  }

  const baseW = masterPng?.width || decoded[0]?.png.width || 0
  const baseH = masterPng?.height || decoded[0]?.png.height || 0

  const nonTransparentLayerIds: string[] = []
  const overlayTransparentLayers: Array<{
    id: string
    label: string
    png: PNG
    opaquePixels: number
  }> = []

  for (const entry of decoded) {
    if (!entry.isOpaque) {
      if (entry.stats.transparentRatio < 0.05) {
        nonTransparentLayerIds.push(entry.id)
      } else if (entry.role !== 'ground_base') {
        // Only standing/overlay transparent layers must be mutually exclusive;
        // `ground_base` is a continuous walkable surface intentionally inpainted underneath standing props.
        const aligned = baseW && baseH ? resizePngToMatch(entry.png, baseW, baseH) : entry.png
        let alignedOpaque = 0
        for (let i = 3; i < aligned.data.length; i += 4) {
          if (aligned.data[i] > 128) alignedOpaque++
        }
        overlayTransparentLayers.push({
          id: entry.id,
          label: entry.label,
          png: aligned,
          opaquePixels: alignedOpaque,
        })
      }
    }
  }

  // Pairwise same-object duplicate overlap across overlay transparent layers
  let maxPairOverlapRatio = 0
  const overlapPairs: SceneLayerOverlapPair[] = []
  const minOverlapPxNoiseFloor = Math.max(120, Math.round(baseW * baseH * 0.0002))

  for (let i = 0; i < overlayTransparentLayers.length; i++) {
    for (let j = i + 1; j < overlayTransparentLayers.length; j++) {
      const a = overlayTransparentLayers[i]
      const b = overlayTransparentLayers[j]
      const denom = Math.min(a.opaquePixels, b.opaquePixels)
      if (denom <= 0) continue

      let duplicatePx = 0
      const len = Math.min(a.png.data.length, b.png.data.length)
      for (let k = 0; k < len; k += 4) {
        if (a.png.data[k + 3] > 128 && b.png.data[k + 3] > 128) {
          const meanRgbDiff =
            (Math.abs(a.png.data[k] - b.png.data[k]) +
              Math.abs(a.png.data[k + 1] - b.png.data[k + 1]) +
              Math.abs(a.png.data[k + 2] - b.png.data[k + 2])) /
            3
          if (meanRgbDiff <= DUPLICATE_RGB_TOLERANCE) {
            duplicatePx++
          }
        }
      }
      const ratio = Number((duplicatePx / denom).toFixed(3))
      if (ratio > maxPairOverlapRatio) {
        maxPairOverlapRatio = ratio
      }
      if (ratio >= warnThreshold && duplicatePx >= minOverlapPxNoiseFloor) {
        overlapPairs.push({
          layerAId: a.id,
          layerALabel: a.label,
          layerBId: b.id,
          layerBLabel: b.label,
          overlapPixels: duplicatePx,
          overlapRatio: ratio,
        })
      }
    }
  }
  overlapPairs.sort((x, y) => y.overlapRatio - x.overlapRatio)

  // 0-offset recomposite & master fidelity diff
  const recompositedPng =
    decoded.length > 0 && baseW > 0 && baseH > 0
      ? compositeSceneLayersPng(
          decoded.map((d) => d.png),
          baseW,
          baseH
        )
      : null
  const recompositeDiffRatio =
    recompositedPng && masterPng ? computeMeanAbsRgbDiff(masterPng, recompositedPng) : null

  // Deterministic 0..100 cleanliness score
  let score = 100
  score -= nonTransparentLayerIds.length * 35
  score -= Math.min(55, Math.round(maxPairOverlapRatio * 140))
  if (recompositeDiffRatio !== null && recompositeDiffRatio > 0.045) {
    score -= Math.min(35, Math.round((recompositeDiffRatio - 0.045) * 220))
  }
  const objectiveCleanlinessScore = Math.max(0, Math.min(100, Math.round(score)))

  return {
    metrics: {
      maxPairOverlapRatio: Number(maxPairOverlapRatio.toFixed(3)),
      overlapPairs,
      nonTransparentLayerIds,
      recompositeDiffRatio,
      objectiveCleanlinessScore,
    },
    transparentRatios,
    recompositedPngBuffer: recompositedPng ? PNG.sync.write(recompositedPng) : null,
  }
}
