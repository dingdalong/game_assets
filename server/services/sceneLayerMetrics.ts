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
  diffHeatmapPngBuffer: Buffer | null
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function clampU8(v: number): number {
  const r = Math.round(v)
  return r < 0 ? 0 : r > 255 ? 255 : r
}

/** O(W*H) separable Chebyshev binary mask dilation. */
function dilateMaskBox(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  if (radius <= 0) return mask
  const tmp = new Uint8Array(w * h)
  const out = new Uint8Array(w * h)

  for (let y = 0; y < h; y++) {
    const row = y * w
    let count = 0
    for (let x = 0; x <= Math.min(w - 1, radius); x++) {
      if (mask[row + x]) count++
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = count > 0 ? 1 : 0
      const addX = x + radius + 1
      const remX = x - radius
      if (addX < w && mask[row + addX]) count++
      if (remX >= 0 && mask[row + remX]) count--
    }
  }

  for (let x = 0; x < w; x++) {
    let count = 0
    for (let y = 0; y <= Math.min(h - 1, radius); y++) {
      if (tmp[y * w + x]) count++
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = count > 0 ? 1 : 0
      const addY = y + radius + 1
      const remY = y - radius
      if (addY < h && tmp[addY * w + x]) count++
      if (remY >= 0 && tmp[remY * w + x]) count--
    }
  }

  return out
}

/** O(W*H) separable multi-pass box blur approximating Gaussian smoothing. */
function smoothFieldSeparable(
  src: Float32Array,
  w: number,
  h: number,
  radius: number,
  passes = 2
): Float32Array {
  if (radius <= 0 || w <= 1 || h <= 1) return new Float32Array(src)
  let cur = new Float32Array(src)
  const tmp = new Float32Array(w * h)

  for (let pass = 0; pass < passes; pass++) {
    // Horizontal pass
    for (let y = 0; y < h; y++) {
      const row = y * w
      let sum = 0
      let cnt = 0
      for (let x = 0; x <= Math.min(w - 1, radius); x++) {
        sum += cur[row + x]
        cnt++
      }
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / Math.max(1, cnt)
        const addX = x + radius + 1
        const remX = x - radius
        if (addX < w) {
          sum += cur[row + addX]
          cnt++
        }
        if (remX >= 0) {
          sum -= cur[row + remX]
          cnt--
        }
      }
    }

    // Vertical pass
    const next = new Float32Array(w * h)
    for (let x = 0; x < w; x++) {
      let sum = 0
      let cnt = 0
      for (let y = 0; y <= Math.min(h - 1, radius); y++) {
        sum += tmp[y * w + x]
        cnt++
      }
      for (let y = 0; y < h; y++) {
        next[y * w + x] = sum / Math.max(1, cnt)
        const addY = y + radius + 1
        const remY = y - radius
        if (addY < h) {
          sum += tmp[addY * w + x]
          cnt++
        }
        if (remY >= 0) {
          sum -= tmp[remY * w + x]
          cnt--
        }
      }
    }
    cur = next
  }

  return cur
}

function resizePngBilinear(src: PNG, targetW: number, targetH: number): PNG {
  if (src.width === targetW && src.height === targetH) return src
  const out = new PNG({ width: targetW, height: targetH })
  const sw = src.width
  const sh = src.height
  for (let y = 0; y < targetH; y++) {
    const fy = ((y + 0.5) * sh) / targetH - 0.5
    const y0 = clampNum(Math.floor(fy), 0, sh - 1)
    const y1 = clampNum(y0 + 1, 0, sh - 1)
    const ty = clampNum(fy - y0, 0, 1)
    for (let x = 0; x < targetW; x++) {
      const fx = ((x + 0.5) * sw) / targetW - 0.5
      const x0 = clampNum(Math.floor(fx), 0, sw - 1)
      const x1 = clampNum(x0 + 1, 0, sw - 1)
      const tx = clampNum(fx - x0, 0, 1)

      const i00 = (y0 * sw + x0) * 4
      const i10 = (y0 * sw + x1) * 4
      const i01 = (y1 * sw + x0) * 4
      const i11 = (y1 * sw + x1) * 4
      const di = (y * targetW + x) * 4

      const w00 = (1 - tx) * (1 - ty)
      const w10 = tx * (1 - ty)
      const w01 = (1 - tx) * ty
      const w11 = tx * ty

      out.data[di] = clampU8(
        src.data[i00] * w00 + src.data[i10] * w10 + src.data[i01] * w01 + src.data[i11] * w11
      )
      out.data[di + 1] = clampU8(
        src.data[i00 + 1] * w00 +
          src.data[i10 + 1] * w10 +
          src.data[i01 + 1] * w01 +
          src.data[i11 + 1] * w11
      )
      out.data[di + 2] = clampU8(
        src.data[i00 + 2] * w00 +
          src.data[i10 + 2] * w10 +
          src.data[i01 + 2] * w01 +
          src.data[i11 + 2] * w11
      )
      out.data[di + 3] = clampU8(
        src.data[i00 + 3] * w00 +
          src.data[i10 + 3] * w10 +
          src.data[i01 + 3] * w01 +
          src.data[i11 + 3] * w11
      )
    }
  }
  return out
}

function flattenOnDarkSlate(src: PNG, bgR = 26, bgG = 31, bgB = 39): PNG {
  const out = new PNG({ width: src.width, height: src.height })
  for (let i = 0; i < src.data.length; i += 4) {
    const a = src.data[i + 3] / 255
    out.data[i] = clampU8(src.data[i] * a + bgR * (1 - a))
    out.data[i + 1] = clampU8(src.data[i + 1] * a + bgG * (1 - a))
    out.data[i + 2] = clampU8(src.data[i + 2] * a + bgB * (1 - a))
    out.data[i + 3] = 255
  }
  return out
}

/**
 * Pure Node ($0) 3-panel visual audit sheet:
 *   [Master Scene] | [0-Offset Layer Recomposite] | [5x Amplified RGB Difference Heatmap]
 * Makes color shifts, missing elements, and shifted silhouettes jump out immediately for both
 * Gemini 4 Vision and human reviewers.
 */
export function renderSceneDiffHeatmapSheetPng(
  masterPng: PNG,
  recompositedPng: PNG,
  options?: { panelWidth?: number; amplify?: number }
): Buffer {
  const w = masterPng.width
  const h = masterPng.height
  const alignedComp = resizePngToMatch(recompositedPng, w, h)
  const amp = options?.amplify ?? 5

  const masterFlat = flattenOnDarkSlate(masterPng)
  const compFlat = flattenOnDarkSlate(alignedComp)
  const heatmap = new PNG({ width: w, height: h })

  for (let i = 0; i < masterFlat.data.length; i += 4) {
    const em =
      (Math.abs(masterFlat.data[i] - compFlat.data[i]) +
        Math.abs(masterFlat.data[i + 1] - compFlat.data[i + 1]) +
        Math.abs(masterFlat.data[i + 2] - compFlat.data[i + 2])) /
      3
    const eAmp = clampNum(em * amp, 0, 255)
    heatmap.data[i] = clampU8(eAmp)
    heatmap.data[i + 1] = clampU8(clampNum((eAmp - 120) * 1.5, 0, 255))
    heatmap.data[i + 2] = 35
    heatmap.data[i + 3] = 255
  }

  const panelW = Math.max(128, Math.min(options?.panelWidth ?? 480, w))
  const panelH = Math.max(64, Math.round((panelW * h) / Math.max(1, w)))
  const dividerW = 2
  const outW = panelW * 3 + dividerW * 2
  const out = new PNG({ width: outW, height: panelH })

  // Fill dark slate dividers
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 15
    out.data[i + 1] = 23
    out.data[i + 2] = 42
    out.data[i + 3] = 255
  }

  const panels = [
    resizePngBilinear(masterFlat, panelW, panelH),
    resizePngBilinear(compFlat, panelW, panelH),
    resizePngBilinear(heatmap, panelW, panelH),
  ]

  for (let pIdx = 0; pIdx < 3; pIdx++) {
    const panel = panels[pIdx]
    const ox = pIdx * (panelW + dividerW)
    for (let y = 0; y < panelH; y++) {
      for (let x = 0; x < panelW; x++) {
        const si = (y * panelW + x) * 4
        const di = (y * outW + (ox + x)) * 4
        out.data[di] = panel.data[si]
        out.data[di + 1] = panel.data[si + 1]
        out.data[di + 2] = panel.data[si + 2]
        out.data[di + 3] = 255
      }
    }
  }

  return PNG.sync.write(out)
}

export interface OpticalAnchoringResult {
  anchoredBuffers: Map<string, Buffer>
  rawRecompositeDiffRatio: number | null
  anchoredRecompositeDiffRatio: number | null
}

/**
 * Pure Node ($0) Optical Anchoring for decomposed scene stacks:
 * - Preserves 100% of hidden inpainted pixels behind upper occluders (with smooth low-frequency
 *   lighting/color drift compensation so panning never reveals color seams).
 * - Locks unoccluded, material-consistent visible pixels back to Master Scene RGB so NB3's slight
 *   contrast/palette/sharpness drift vanishes at 0-offset rest.
 * - Material similarity gate (`meanDiff < 38`) prevents stamping a missing upper-layer object onto
 *   an exposed lower floor/background plate.
 */
export function applyOpticalAnchoringToSceneLayers(params: {
  masterPngBuffer: Buffer
  layers: Array<{ id: string; isOpaque: boolean; pngBuffer: Buffer }>
}): OpticalAnchoringResult {
  const anchoredBuffers = new Map<string, Buffer>()
  if (params.layers.length === 0) {
    return {
      anchoredBuffers,
      rawRecompositeDiffRatio: null,
      anchoredRecompositeDiffRatio: null,
    }
  }

  const master = decodePngBuffer(params.masterPngBuffer)
  const w = master.width
  const h = master.height
  const npix = w * h
  if (w < 8 || h < 8) {
    for (const l of params.layers) anchoredBuffers.set(l.id, l.pngBuffer)
    return {
      anchoredBuffers,
      rawRecompositeDiffRatio: null,
      anchoredRecompositeDiffRatio: null,
    }
  }

  const decoded = params.layers.map((l) => ({
    ...l,
    png: resizePngToMatch(decodePngBuffer(l.pngBuffer), w, h),
  }))

  const rawComp = compositeSceneLayersPng(
    decoded.map((d) => d.png),
    w,
    h
  )
  const rawRecompositeDiffRatio = rawComp ? computeMeanAbsRgbDiff(master, rawComp) : null

  // Compute accumulated alpha strictly ABOVE each layer k
  const n = decoded.length
  const aboveAlpha: Float32Array[] = Array.from({ length: n }, () => new Float32Array(npix))
  const running = new Float32Array(npix)
  for (let k = n - 1; k >= 0; k--) {
    aboveAlpha[k].set(running)
    const d = decoded[k].png.data
    for (let p = 0; p < npix; p++) {
      const a = d[p * 4 + 3] / 255
      if (a > 0) {
        const r = running[p]
        running[p] = r + a * (1 - r)
      }
    }
  }

  const dsW = Math.max(4, Math.floor(w / 4))
  const dsH = Math.max(4, Math.floor(h / 4))
  const dsN = dsW * dsH
  const anchoredPngs: PNG[] = []

  for (let k = 0; k < n; k++) {
    const entry = decoded[k]
    const src = entry.png
    const ab = aboveAlpha[k]

    const occMask = new Uint8Array(npix)
    for (let p = 0; p < npix; p++) {
      if (ab[p] > 0.05) occMask[p] = 1
    }
    const occNear = dilateMaskBox(occMask, w, h, 4)

    const visHard = new Uint8Array(npix)
    let vhCount = 0
    let inlierCount = 0
    for (let p = 0; p < npix; p++) {
      const sp = p * 4
      if (src.data[sp + 3] > 234 && occNear[p] === 0 && master.data[sp + 3] > 234) {
        visHard[p] = 1
        vhCount++
        const md =
          (Math.abs(master.data[sp] - src.data[sp]) +
            Math.abs(master.data[sp + 1] - src.data[sp + 1]) +
            Math.abs(master.data[sp + 2] - src.data[sp + 2])) /
          3
        if (md < 38) inlierCount++
      }
    }

    if (vhCount < 64) {
      anchoredPngs.push(src)
      anchoredBuffers.set(entry.id, entry.pngBuffer)
      continue
    }

    // 2-scale smooth color-drift bias field on 1/4-res grid (shifts occluded regions coherently)
    const brDs = new Float32Array(dsN)
    const bgDs = new Float32Array(dsN)
    const bbDs = new Float32Array(dsN)
    if (inlierCount >= 32) {
      const wDs = new Float32Array(dsN)
      const drDs = new Float32Array(dsN)
      const dgDs = new Float32Array(dsN)
      const dbDs = new Float32Array(dsN)

      for (let dy = 0; dy < dsH; dy++) {
        const sy = Math.min(h - 1, dy * 4)
        for (let dx = 0; dx < dsW; dx++) {
          const sx = Math.min(w - 1, dx * 4)
          const idx = sy * w + sx
          if (visHard[idx]) {
            const sp = idx * 4
            const dr = master.data[sp] - src.data[sp]
            const dg = master.data[sp + 1] - src.data[sp + 1]
            const db = master.data[sp + 2] - src.data[sp + 2]
            if ((Math.abs(dr) + Math.abs(dg) + Math.abs(db)) / 3 < 38) {
              const dp = dy * dsW + dx
              wDs[dp] = 1
              drDs[dp] = dr
              dgDs[dp] = dg
              dbDs[dp] = db
            }
          }
        }
      }

      const rNear = Math.max(2, Math.min(12, Math.floor(Math.min(dsW, dsH) / 8)))
      const rFar = Math.max(4, Math.min(36, Math.floor(Math.min(dsW, dsH) / 3)))
      const wNear = smoothFieldSeparable(wDs, dsW, dsH, rNear, 2)
      const wFar = smoothFieldSeparable(wDs, dsW, dsH, rFar, 2)
      const nrNear = smoothFieldSeparable(drDs, dsW, dsH, rNear, 2)
      const nrFar = smoothFieldSeparable(drDs, dsW, dsH, rFar, 2)
      const ngNear = smoothFieldSeparable(dgDs, dsW, dsH, rNear, 2)
      const ngFar = smoothFieldSeparable(dgDs, dsW, dsH, rFar, 2)
      const nbNear = smoothFieldSeparable(dbDs, dsW, dsH, rNear, 2)
      const nbFar = smoothFieldSeparable(dbDs, dsW, dsH, rFar, 2)

      for (let dp = 0; dp < dsN; dp++) {
        const wn = Math.max(1e-4, wNear[dp])
        const wf = Math.max(1e-4, wFar[dp])
        const mix = clampNum(wNear[dp] / 0.08, 0, 1)
        brDs[dp] = clampNum(
          mix * (nrNear[dp] / wn) + (1 - mix) * (nrFar[dp] / wf),
          -28,
          28
        )
        bgDs[dp] = clampNum(
          mix * (ngNear[dp] / wn) + (1 - mix) * (ngFar[dp] / wf),
          -28,
          28
        )
        bbDs[dp] = clampNum(
          mix * (nbNear[dp] / wn) + (1 - mix) * (nbFar[dp] / wf),
          -28,
          28
        )
      }
    }

    // Material-gated visibility lock field (never stamps missing foreground objects onto lower layers!)
    const lockField = new Float32Array(npix)
    for (let y = 0; y < h; y++) {
      const dy = Math.min(dsH - 1, Math.floor(y / 4))
      for (let x = 0; x < w; x++) {
        const p = y * w + x
        if (!visHard[p]) continue
        const sp = p * 4
        const dp = dy * dsW + Math.min(dsW - 1, Math.floor(x / 4))
        const rh = clampNum(src.data[sp] + brDs[dp], 0, 255)
        const gh = clampNum(src.data[sp + 1] + bgDs[dp], 0, 255)
        const bh = clampNum(src.data[sp + 2] + bbDs[dp], 0, 255)
        const md =
          (Math.abs(master.data[sp] - rh) +
            Math.abs(master.data[sp + 1] - gh) +
            Math.abs(master.data[sp + 2] - bh)) /
          3
        lockField[p] = clampNum((38 - md) / 16, 0, 1)
      }
    }
    const smoothLock = smoothFieldSeparable(lockField, w, h, 2, 2)

    const outPng = new PNG({ width: w, height: h })
    for (let y = 0; y < h; y++) {
      const dy = Math.min(dsH - 1, Math.floor(y / 4))
      for (let x = 0; x < w; x++) {
        const p = y * w + x
        const sp = p * 4
        const aU8 = src.data[sp + 3]
        if (aU8 === 0) {
          outPng.data[sp] = 0
          outPng.data[sp + 1] = 0
          outPng.data[sp + 2] = 0
          outPng.data[sp + 3] = 0
          continue
        }
        const dp = dy * dsW + Math.min(dsW - 1, Math.floor(x / 4))
        const rh = clampNum(src.data[sp] + brDs[dp], 0, 255)
        const gh = clampNum(src.data[sp + 1] + bgDs[dp], 0, 255)
        const bh = clampNum(src.data[sp + 2] + bbDs[dp], 0, 255)
        const ak = aU8 / 255
        const wv =
          smoothLock[p] * clampNum((ak - 0.5) * 2, 0, 1) * clampNum(1 - ab[p] * 4, 0, 1)

        outPng.data[sp] = clampU8(rh * (1 - wv) + master.data[sp] * wv)
        outPng.data[sp + 1] = clampU8(gh * (1 - wv) + master.data[sp + 1] * wv)
        outPng.data[sp + 2] = clampU8(bh * (1 - wv) + master.data[sp + 2] * wv)
        outPng.data[sp + 3] = aU8
      }
    }

    anchoredPngs.push(outPng)
    anchoredBuffers.set(entry.id, PNG.sync.write(outPng))
  }

  const anchoredComp = compositeSceneLayersPng(anchoredPngs, w, h)
  const anchoredRecompositeDiffRatio = anchoredComp
    ? computeMeanAbsRgbDiff(master, anchoredComp)
    : null

  return {
    anchoredBuffers,
    rawRecompositeDiffRatio,
    anchoredRecompositeDiffRatio,
  }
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
  rawRecompositeDiffRatio?: number | null
  opticalAnchoringApplied?: boolean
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
  const diffHeatmapPngBuffer =
    recompositedPng && masterPng
      ? renderSceneDiffHeatmapSheetPng(masterPng, recompositedPng)
      : null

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
      ...(params.rawRecompositeDiffRatio !== undefined
        ? { rawRecompositeDiffRatio: params.rawRecompositeDiffRatio }
        : {}),
      ...(params.opticalAnchoringApplied !== undefined
        ? { opticalAnchoringApplied: params.opticalAnchoringApplied }
        : {}),
      objectiveCleanlinessScore,
    },
    transparentRatios,
    recompositedPngBuffer: recompositedPng ? PNG.sync.write(recompositedPng) : null,
    diffHeatmapPngBuffer,
  }
}
