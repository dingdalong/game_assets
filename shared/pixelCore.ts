/**
 * Pure TypeScript True-Pixel Post-Processing Core (zero DOM dependency, 100% unit-testable).
 *
 * Handles:
 *  1. Smart outer-perimeter BFS Flood-Fill chroma removal + interior pure-chroma hole cleanup
 *  2. Magenta/Green/Cyan edge spill suppression (despill) + crisp binary alpha hardening
 *  3. High-res AI sprite -> true logical pixel grid quantization (majority/median/center voting)
 *  4. Cross-frame uniform scale normalization + foot-center baseline auto-alignment
 *  5. Global K-means++ color palette lock across all 8 directions
 *  6. Optional 1px crisp pixel outline & horizontal mirroring
 */

import type {
  AssetChromaSource,
  Direction8,
  PixelProcessConfig,
  SpriteCalibrationAnchor,
} from './types.js'

export interface PixelBuffer {
  width: number
  height: number
  data: Uint8ClampedArray
}

export interface RGB {
  r: number
  g: number
  b: number
}

export interface BBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

export interface CoreBodySpan {
  totalBBox: BBox
  coreMinY: number
  coreMaxY: number
  bodyHeight: number
  headClearance: number
}

export function createPixelBuffer(width: number, height: number): PixelBuffer {
  return {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  }
}

export function clonePixelBuffer(src: PixelBuffer): PixelBuffer {
  return {
    width: src.width,
    height: src.height,
    data: new Uint8ClampedArray(src.data),
  }
}

export function hexToRgb(hex: string): RGB {
  const clean = hex.replace('#', '').trim()
  if (clean.length === 3) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    }
  }
  const num = parseInt(clean.slice(0, 6), 16)
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  }
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toH = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${toH(r)}${toH(g)}${toH(b)}`.toUpperCase()
}

/** Perceptual weighted Euclidean RGB distance (0..~765) */
export function colorDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2
  const dg = g1 - g2
  const db = b1 - b2
  return Math.sqrt(dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114) * 2.2
}

/** Sample corners and perimeter edges to determine background chroma color and uniformity */
function detectBorderChromaStats(buf: PixelBuffer): { rgb: RGB; uniformity: number } {
  const { width: w, height: h, data } = buf
  const samplesR: number[] = []
  const samplesG: number[] = []
  const samplesB: number[] = []

  const addPx = (x: number, y: number) => {
    const i = (y * w + x) * 4
    if (data[i + 3] < 20) return
    samplesR.push(data[i])
    samplesG.push(data[i + 1])
    samplesB.push(data[i + 2])
  }

  const stepX = Math.max(1, Math.floor(w / 24))
  const stepY = Math.max(1, Math.floor(h / 24))
  for (let x = 0; x < w; x += stepX) {
    addPx(x, 0)
    addPx(x, h - 1)
  }
  for (let y = 0; y < h; y += stepY) {
    addPx(0, y)
    addPx(w - 1, y)
  }

  if (samplesR.length === 0) return { rgb: { r: 255, g: 0, b: 255 }, uniformity: 1 }
  const sortedR = [...samplesR].sort((a, b) => a - b)
  const sortedG = [...samplesG].sort((a, b) => a - b)
  const sortedB = [...samplesB].sort((a, b) => a - b)
  const mid = Math.floor(sortedR.length / 2)
  const rgb = { r: sortedR[mid], g: sortedG[mid], b: sortedB[mid] }

  let close = 0
  for (let i = 0; i < samplesR.length; i++) {
    if (colorDist(samplesR[i], samplesG[i], samplesB[i], rgb.r, rgb.g, rgb.b) <= 26) {
      close++
    }
  }
  return { rgb, uniformity: close / samplesR.length }
}

/** Sample corners and perimeter edges to determine background chroma color automatically */
export function detectBorderChroma(buf: PixelBuffer): RGB {
  return detectBorderChromaStats(buf).rgb
}

/**
 * Compute how strongly a pixel exhibits the background chroma hue (magenta / green / cyan).
 * Returns 0 when the pixel's hue does not match the chroma family (e.g., pure crimson cape
 * has high R-B difference so it returns 0 against a magenta chroma key).
 */
function measureChromaHueExcess(
  r: number,
  g: number,
  b: number,
  keyKind: 'magenta' | 'green' | 'cyan' | 'other'
): number {
  if (keyKind === 'magenta') {
    const excess = Math.min(r, b) - g
    if (excess <= 0) return 0
    // Reject reds/oranges/blues whose R and B diverge sharply
    if (Math.abs(r - b) > Math.max(68, excess * 1.45)) return 0
    return excess
  }
  if (keyKind === 'green') {
    const excess = g - Math.max(r, b)
    return excess > 0 ? excess : 0
  }
  if (keyKind === 'cyan') {
    const excess = Math.min(g, b) - r
    if (excess <= 0) return 0
    if (Math.abs(g - b) > Math.max(68, excess * 1.45)) return 0
    return excess
  }
  return 0
}

/**
 * Outer BFS Flood-Fill chroma key removal + interior enclosed chroma gap removal +
 * multi-pass high-res frontier anti-aliasing fringe peeling & chroma spill decontamination.
 */
export function removeChromaBackground(
  src: PixelBuffer,
  chromaHex: string | 'auto',
  tolerance: number,
  despillStrength: number,
  options?: { softEdge?: boolean }
): PixelBuffer {
  const softEdge = Boolean(options?.softEdge)
  const out = clonePixelBuffer(src)
  const { width: w, height: h, data } = out
  if (w === 0 || h === 0) return out

  const detected = detectBorderChromaStats(out)
  const target = chromaHex === 'auto' ? detected.rgb : hexToRgb(chromaHex)
  const borderSample = detected.rgb
  const tol = Math.max(8, tolerance)

  const keyKind: 'magenta' | 'green' | 'cyan' | 'other' =
    target.r > 180 && target.b > 180 && target.g < 90
      ? 'magenta'
      : target.g > 180 && target.r < 90 && target.b < 90
        ? 'green'
        : target.g > 180 && target.b > 180 && target.r < 90
          ? 'cyan'
          : 'other'

  // Detect pastel-drifted same-hue chroma background (e.g., #FF00FF -> #FF8CF8 or #00FF00 -> #D0FAD9)
  const borderExcess = measureChromaHueExcess(
    borderSample.r,
    borderSample.g,
    borderSample.b,
    keyKind
  )
  const hasDriftedBorder =
    keyKind !== 'other' &&
    colorDist(borderSample.r, borderSample.g, borderSample.b, target.r, target.g, target.b) > 20 &&
    (borderExcess >= 50 || (detected.uniformity >= 0.72 && borderExcess >= 18))

  const isBrightDriftedChromaBackdrop = (r: number, g: number, b: number): boolean => {
    if (keyKind === 'magenta') {
      return r >= 205 && b >= 195 && Math.abs(r - b) <= 38 && Math.min(r, b) - g >= 52
    }
    if (keyKind === 'green') {
      return g >= 205 && g - Math.max(r, b) >= 55 && Math.abs(r - b) <= 45
    }
    if (keyKind === 'cyan') {
      return g >= 205 && b >= 195 && Math.abs(g - b) <= 38 && Math.min(g, b) - r >= 52
    }
    return false
  }

  const tr = target.r
  const tg = target.g
  const tb = target.b
  const br = borderSample.r
  const bg = borderSample.g
  const bb = borderSample.b
  const tolSq = tol * tol
  const tolSeedSq = (tol * 1.05) * (tol * 1.05)

  // Track pixels cleared as background
  const total = w * h
  const visited = new Uint8Array(total)
  const queue = new Int32Array(total)
  let qHead = 0
  let qTail = 0

  const isBgLikeSq = (idx: number, maxDistSq: number): boolean => {
    const p = idx * 4
    if (data[p + 3] < 24) return true
    const r = data[p]
    const g = data[p + 1]
    const b = data[p + 2]
    const dr = r - tr
    const dg = g - tg
    const db = b - tb
    if (dr * dr + dg * dg + db * db <= maxDistSq) return true
    if (hasDriftedBorder) {
      const bdr = r - br
      const bdg = g - bg
      const bdb = b - bb
      if (bdr * bdr + bdg * bdg + bdb * bdb <= maxDistSq) return true
    }
    if (isBrightDriftedChromaBackdrop(r, g, b)) return true
    return false
  }

  const enqueueIfBg = (x: number, y: number) => {
    const idx = y * w + x
    if (visited[idx]) return
    if (isBgLikeSq(idx, tolSeedSq)) {
      visited[idx] = 1
      queue[qTail++] = idx
    }
  }

  // Seed all 4 border edges
  for (let x = 0; x < w; x++) {
    enqueueIfBg(x, 0)
    enqueueIfBg(x, h - 1)
  }
  for (let y = 1; y < h - 1; y++) {
    enqueueIfBg(0, y)
    enqueueIfBg(w - 1, y)
  }

  // 4-connected flood fill from outside inward
  while (qHead < qTail) {
    const idx = queue[qHead++]
    const p = idx * 4
    data[p] = 0
    data[p + 1] = 0
    data[p + 2] = 0
    data[p + 3] = 0

    const x = idx % w
    const y = (idx - x) / w

    if (x > 0) {
      const n = idx - 1
      if (!visited[n] && isBgLikeSq(n, tolSq)) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
    if (x < w - 1) {
      const n = idx + 1
      if (!visited[n] && isBgLikeSq(n, tolSq)) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
    if (y > 0) {
      const n = idx - w
      if (!visited[n] && isBgLikeSq(n, tolSq)) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
    if (y < h - 1) {
      const n = idx + w
      if (!visited[n] && isBgLikeSq(n, tolSq)) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
  }

  // Clean enclosed pure-chroma gaps (e.g., space between legs, under bent elbow, or between arm & spear).
  // Track tight surviving foreground bounding box simultaneously so all downstream passes skip empty border pixels!
  const innerTolSq = (tol * 0.95) * (tol * 0.95)
  const innerAaMaxDistSq = Math.max(95, tol * 1.5) ** 2
  const driftedBorderHoleSq = Math.min(48, tol * 0.65) ** 2
  let fgMinX = w
  let fgMaxX = -1
  let fgMinY = h
  let fgMaxY = -1

  for (let y = 0; y < h; y++) {
    const rowOff = y * w
    for (let x = 0; x < w; x++) {
      const idx = rowOff + x
      if (visited[idx]) continue
      const p = idx * 4
      if (data[p + 3] < 24) continue
      const r = data[p]
      const g = data[p + 1]
      const b = data[p + 2]
      const dr = r - tr
      const dg = g - tg
      const db = b - tb
      const dSq = dr * dr + dg * dg + db * db
      const excess = measureChromaHueExcess(r, g, b, keyKind)
      const balancedVideoChromaHole =
        (keyKind === 'magenta' && excess >= 116 && Math.abs(r - b) <= 22) ||
        (keyKind === 'green' && excess >= 110 && g >= 165)
      let driftedBorderHole = false
      if (hasDriftedBorder) {
        const bdr = r - br
        const bdg = g - bg
        const bdb = b - bb
        driftedBorderHole = bdr * bdr + bdg * bdg + bdb * bdb <= driftedBorderHoleSq
      }
      const brightPastelHole = isBrightDriftedChromaBackdrop(r, g, b)
      if (
        dSq <= innerTolSq ||
        (dSq <= innerAaMaxDistSq && excess >= 145) ||
        balancedVideoChromaHole ||
        driftedBorderHole ||
        brightPastelHole
      ) {
        data[p] = 0
        data[p + 1] = 0
        data[p + 2] = 0
        data[p + 3] = 0
        visited[idx] = 1
      } else {
        if (x < fgMinX) fgMinX = x
        if (x > fgMaxX) fgMaxX = x
        if (y < fgMinY) fgMinY = y
        if (y > fgMaxY) fgMaxY = y
      }
    }
  }

  if (fgMaxX < fgMinX || fgMaxY < fgMinY) {
    return out
  }

  // Multi-pass anti-aliasing fringe handling + chroma spill decontamination:
  // Reuses `queue` as compact frontier index list and restricts all passes strictly to `[fgMin..fgMax]`!
  const despill = Math.max(0, Math.min(1, despillStrength / 100))
  if (despill > 0) {
    if (softEdge) {
      const bandPasses = Math.min(w, h) >= 200 ? 3 : 1
      const bgRefR = hasDriftedBorder ? br : tr
      const bgRefG = hasDriftedBorder ? bg : tg
      const bgRefB = hasDriftedBorder ? bb : tb
      const lowDist = tol * 0.92
      const highDist = tol * (1.85 + 0.55 * despill)
      const excessMax = Math.max(155, 235 - despill * 35)

      for (let pass = 0; pass < bandPasses; pass++) {
        let fLen = 0
        for (let y = fgMinY; y <= fgMaxY; y++) {
          const rowOff = y * w
          for (let x = fgMinX; x <= fgMaxX; x++) {
            const idx = rowOff + x
            if (data[idx * 4 + 3] < 200) continue
            const touchesTrans =
              (x > 0 && data[(idx - 1) * 4 + 3] < 128) ||
              (x < w - 1 && data[(idx + 1) * 4 + 3] < 128) ||
              (y > 0 && data[(idx - w) * 4 + 3] < 128) ||
              (y < h - 1 && data[(idx + w) * 4 + 3] < 128)
            if (touchesTrans) queue[fLen++] = idx
          }
        }

        let updatedAny = false
        for (let fi = 0; fi < fLen; fi++) {
          const idx = queue[fi]
          const p = idx * 4
          const r = data[p]
          const g = data[p + 1]
          const b = data[p + 2]
          const dTarget = colorDist(r, g, b, tr, tg, tb)
          const dBorder = hasDriftedBorder ? colorDist(r, g, b, br, bg, bb) : dTarget
          const d = Math.min(dTarget, dBorder)
          const excess = measureChromaHueExcess(r, g, b, keyKind)

          if (d <= lowDist) {
            data[p] = 0
            data[p + 1] = 0
            data[p + 2] = 0
            data[p + 3] = 0
            updatedAny = true
            continue
          }

          if (d < highDist || excess >= 18) {
            const tDist =
              d < highDist ? Math.max(0, Math.min(1, (d - lowDist) / Math.max(1, highDist - lowDist))) : 1
            const tExcess =
              excess >= 18 ? Math.max(0.06, Math.min(1, 1 - (excess - 18) / excessMax)) : 1
            const alphaNorm = Math.min(tDist, tExcess)
            if (alphaNorm < 0.08) {
              data[p] = 0
              data[p + 1] = 0
              data[p + 2] = 0
              data[p + 3] = 0
            } else {
              const invA = 1 - alphaNorm
              const safeA = Math.max(0.22, alphaNorm)
              data[p] = Math.max(0, Math.min(255, Math.round((r - invA * bgRefR) / safeA)))
              data[p + 1] = Math.max(0, Math.min(255, Math.round((g - invA * bgRefG) / safeA)))
              data[p + 2] = Math.max(0, Math.min(255, Math.round((b - invA * bgRefB) / safeA)))
              data[p + 3] = Math.max(1, Math.min(254, Math.round(alphaNorm * 255)))
            }
            updatedAny = true
          }
        }
        if (!updatedAny) break
      }
    } else {
      const peelPasses = Math.min(w, h) >= 200 ? 4 : 1
      const peelExcessThr = Math.round(46 - despill * 24)
      const peelDistSq = (tol * (1.1 + 0.55 * despill)) ** 2

      for (let pass = 0; pass < peelPasses; pass++) {
        let fLen = 0
        for (let y = fgMinY; y <= fgMaxY; y++) {
          const rowOff = y * w
          for (let x = fgMinX; x <= fgMaxX; x++) {
            const idx = rowOff + x
            if (data[idx * 4 + 3] === 0) continue
            const touchesBg =
              (x > 0 && data[(idx - 1) * 4 + 3] === 0) ||
              (x < w - 1 && data[(idx + 1) * 4 + 3] === 0) ||
              (y > 0 && data[(idx - w) * 4 + 3] === 0) ||
              (y < h - 1 && data[(idx + w) * 4 + 3] === 0)
            if (touchesBg) queue[fLen++] = idx
          }
        }

        let peeledAny = false
        for (let fi = 0; fi < fLen; fi++) {
          const idx = queue[fi]
          const p = idx * 4
          const r = data[p]
          const g = data[p + 1]
          const b = data[p + 2]
          const dr = r - tr
          const dg = g - tg
          const db = b - tb
          const dSq = dr * dr + dg * dg + db * db
          const excess = measureChromaHueExcess(r, g, b, keyKind)

          if (dSq <= peelDistSq || excess >= peelExcessThr) {
            data[p] = 0
            data[p + 1] = 0
            data[p + 2] = 0
            data[p + 3] = 0
            peeledAny = true
          }
        }
        if (!peeledAny) break
      }
    }

    // Final inner decontamination ring over tight padded foreground box (zero full-canvas scans!)
    const ringRadius = Math.min(w, h) >= 200 ? 3 : 2
    const padMinX = Math.max(0, fgMinX - ringRadius)
    const padMaxX = Math.min(w - 1, fgMaxX + ringRadius)
    const padMinY = Math.max(0, fgMinY - ringRadius)
    const padMaxY = Math.min(h - 1, fgMaxY + ringRadius)
    const fgW = fgMaxX - fgMinX + 1
    const padH = padMaxY - padMinY + 1
    const horizBg = new Uint8Array(fgW * padH)

    for (let y = padMinY; y <= padMaxY; y++) {
      const rowOff = y * w
      const hbRow = (y - padMinY) * fgW
      let count = 0
      const winStart = Math.max(0, fgMinX - ringRadius)
      const winEnd = Math.min(w - 1, fgMinX + ringRadius)
      for (let x = winStart; x <= winEnd; x++) {
        if (data[(rowOff + x) * 4 + 3] < 128) count++
      }
      for (let x = fgMinX; x <= fgMaxX; x++) {
        if (count > 0) horizBg[hbRow + (x - fgMinX)] = 1
        const outX = x - ringRadius
        if (outX >= 0 && data[(rowOff + outX) * 4 + 3] < 128) count--
        const inX = x + ringRadius + 1
        if (inX < w && data[(rowOff + inX) * 4 + 3] < 128) count++
      }
    }
    void padMinX
    void padMaxX

    const despillFactor = Math.min(1, 0.85 + despill * 0.15)
    for (let y = fgMinY; y <= fgMaxY; y++) {
      const rowOff = y * w
      const yLo = Math.max(padMinY, y - ringRadius)
      const yHi = Math.min(padMaxY, y + ringRadius)
      for (let x = fgMinX; x <= fgMaxX; x++) {
        const p = (rowOff + x) * 4
        if (data[p + 3] === 0) continue
        const rx = x - fgMinX
        let inRing = false
        for (let yy = yLo; yy <= yHi; yy++) {
          if (horizBg[(yy - padMinY) * fgW + rx]) {
            inRing = true
            break
          }
        }
        if (!inRing) continue

        let r = data[p]
        let g = data[p + 1]
        let b = data[p + 2]
        const excess = measureChromaHueExcess(r, g, b, keyKind)
        if (excess > 10) {
          if (keyKind === 'magenta') {
            const pull = excess * despillFactor
            r = Math.max(0, Math.round(r - pull))
            b = Math.max(0, Math.round(b - pull))
          } else if (keyKind === 'green') {
            g = Math.max(0, Math.round(g - excess * despillFactor))
          } else if (keyKind === 'cyan') {
            const pull = excess * despillFactor
            g = Math.max(0, Math.round(g - pull))
            b = Math.max(0, Math.round(b - pull))
          }
        }
        data[p] = r
        data[p + 1] = g
        data[p + 2] = b
        if (!softEdge) {
          data[p + 3] = 255
        }
      }
    }
  }

  // Remove isolated 1-2px noise dust speckles far from main character (scoped strictly to tight fg bbox!)
  removeTinySpeckles(
    out,
    Math.max(2, Math.floor(total / 40000)),
    fgMinX,
    fgMaxX,
    fgMinY,
    fgMaxY,
    visited,
    queue
  )
  return out
}

function removeTinySpeckles(
  buf: PixelBuffer,
  minArea: number,
  fgMinX = 0,
  fgMaxX = buf.width - 1,
  fgMinY = 0,
  fgMaxY = buf.height - 1,
  reusableSeen?: Uint8Array,
  reusableStack?: Int32Array
): void {
  if (minArea <= 1) return
  const { width: w, height: h, data } = buf
  const seen = reusableSeen && reusableSeen.length >= w * h ? reusableSeen : new Uint8Array(w * h)
  // Clear only the foreground bbox inside reusableSeen
  for (let y = fgMinY; y <= fgMaxY; y++) {
    seen.fill(0, y * w + fgMinX, y * w + fgMaxX + 1)
  }
  const stack =
    reusableStack && reusableStack.length >= w * h ? reusableStack : new Int32Array(w * h)
  const tinyBuf = new Int32Array(minArea)

  for (let y = fgMinY; y <= fgMaxY; y++) {
    const rowOff = y * w
    for (let x = fgMinX; x <= fgMaxX; x++) {
      const i = rowOff + x
      if (seen[i] || data[i * 4 + 3] < 128) continue
      let sp = 0
      let compCount = 0
      stack[sp++] = i
      seen[i] = 1

      while (sp > 0) {
        const cur = stack[--sp]
        if (compCount < minArea) tinyBuf[compCount] = cur
        compCount++
        const cx = cur % w
        const cy = (cur - cx) / w
        if (cx > fgMinX) {
          const nb = cur - 1
          if (!seen[nb] && data[nb * 4 + 3] >= 128) {
            seen[nb] = 1
            stack[sp++] = nb
          }
        }
        if (cx < fgMaxX) {
          const nb = cur + 1
          if (!seen[nb] && data[nb * 4 + 3] >= 128) {
            seen[nb] = 1
            stack[sp++] = nb
          }
        }
        if (cy > fgMinY) {
          const nb = cur - w
          if (!seen[nb] && data[nb * 4 + 3] >= 128) {
            seen[nb] = 1
            stack[sp++] = nb
          }
        }
        if (cy < fgMaxY) {
          const nb = cur + w
          if (!seen[nb] && data[nb * 4 + 3] >= 128) {
            seen[nb] = 1
            stack[sp++] = nb
          }
        }
      }

      if (compCount < minArea) {
        for (let k = 0; k < compCount; k++) {
          const p = tinyBuf[k] * 4
          data[p] = 0
          data[p + 1] = 0
          data[p + 2] = 0
          data[p + 3] = 0
        }
      }
    }
  }
}

export function getOpaqueBBox(buf: PixelBuffer, alphaThreshold = 128): BBox | null {
  const { width: w, height: h, data } = buf
  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] >= alphaThreshold) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }

  if (maxX < minX || maxY < minY) return null
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  }
}

/**
 * Measure the character's core head-to-foot body span, ignoring thin protruding weapons
 * (e.g. tall upright spear tips or thin dangling staff butts) so cross-direction height
 * normalization locks the actual human head crown and boots to identical height.
 */
export function measureCoreBodySpan(buf: PixelBuffer, alphaThreshold = 128): CoreBodySpan | null {
  const totalBBox = getOpaqueBBox(buf, alphaThreshold)
  if (!totalBBox) return null

  const { width: w, data } = buf
  const h = totalBBox.height
  const rowCounts = new Int32Array(h)
  const rowMaxRun = new Int32Array(h)
  const rowMaxRunCenter = new Float32Array(h)
  let maxRowWidth = 0

  for (let i = 0; i < h; i++) {
    const y = totalBBox.minY + i
    const rowOff = y * w
    let cnt = 0
    let bestRun = 0
    let bestStart = totalBBox.minX
    let cur = 0
    let curStart = totalBBox.minX
    for (let x = totalBBox.minX; x <= totalBBox.maxX; x++) {
      if (data[(rowOff + x) * 4 + 3] >= alphaThreshold) {
        cnt++
        if (cur === 0) curStart = x
        cur++
        if (cur > bestRun) {
          bestRun = cur
          bestStart = curStart
        }
      } else {
        cur = 0
      }
    }
    rowCounts[i] = cnt
    rowMaxRun[i] = bestRun
    rowMaxRunCenter[i] = bestRun > 0 ? bestStart + bestRun / 2 : 0
    if (cnt > maxRowWidth) maxRowWidth = cnt
  }

  if (maxRowWidth <= 0) {
    return {
      totalBBox,
      coreMinY: totalBBox.minY,
      coreMaxY: totalBBox.maxY,
      bodyHeight: totalBBox.height,
      headClearance: 0,
    }
  }

  // Use 55th-percentile non-zero row width as the robust body-width reference instead of raw maxRowWidth:
  // immune to both thin upright spears/sparkles (bottom tail) AND ultra-wide horizontal attack thrusts /
  // billowing capes / crescent slash VFX (top outlier tail) that would otherwise raise thresholds above the head!
  const nonZeroWidths: number[] = []
  for (let i = 0; i < h; i++) {
    if (rowCounts[i] > 0) nonZeroWidths.push(rowCounts[i])
  }
  nonZeroWidths.sort((a, b) => a - b)
  const refRowWidth =
    nonZeroWidths.length > 0
      ? nonZeroWidths[Math.min(nonZeroWidths.length - 1, Math.floor(nonZeroWidths.length * 0.55))]
      : maxRowWidth

  // Estimate the character's torso horizontal axis & contiguous body width from the middle-lower band [35%..75%]
  const midStart = Math.floor(h * 0.35)
  const midEnd = Math.min(h - 1, Math.floor(h * 0.75))
  const midWidths: number[] = []
  const midCenters: number[] = []
  for (let i = midStart; i <= midEnd; i++) {
    if (rowMaxRun[i] > 0) {
      midWidths.push(rowMaxRun[i])
      midCenters.push(rowMaxRunCenter[i])
    }
  }
  midWidths.sort((a, b) => a - b)
  midCenters.sort((a, b) => a - b)
  const torsoW =
    midWidths.length > 0 ? midWidths[Math.floor(midWidths.length * 0.5)] : refRowWidth
  const torsoCx =
    midCenters.length > 0
      ? midCenters[Math.floor(midCenters.length * 0.5)]
      : totalBBox.minX + totalBBox.width / 2

  // Measure longest contiguous horizontal run inside the body-axis corridor.
  // Cap corridor half-width relative to height `h` so billowing capes/wings don't pull in far-off side spears!
  const corrHalf = Math.min(torsoW * 0.72, Math.max(torsoW * 0.45, h * 0.22))
  const corrMinX = Math.max(totalBBox.minX, Math.floor(torsoCx - corrHalf))
  const corrMaxX = Math.min(totalBBox.maxX, Math.ceil(torsoCx + corrHalf))
  const corrRun = new Int32Array(h)
  for (let i = 0; i < h; i++) {
    const rowOff = (totalBBox.minY + i) * w
    let best = 0
    let cur = 0
    for (let x = corrMinX; x <= corrMaxX; x++) {
      if (data[(rowOff + x) * 4 + 3] >= alphaThreshold) {
        cur++
        if (cur > best) best = cur
      } else {
        cur = 0
      }
    }
    corrRun[i] = best
  }

  // Locate the real head mass: a sustained contiguous span over >= 5.5% of total height.
  // Crucially cap thresholds by character HEIGHT (`h * 0.105`) as well as `torsoW * 0.42`:
  // - Slim side profiles (`W`) use `torsoW * 0.42` -> rejects tall broad diamond spearheads;
  // - Wide caped/winged front & back views (`S`/`N`) use `h * 0.105` -> wide capes NEVER inflate the threshold above the head!
  const sustainRows = Math.max(2, Math.round(h * 0.055))
  const headMassThr = Math.max(3, Math.min(Math.floor(torsoW * 0.42), Math.floor(h * 0.105)))
  const crownEdgeThr = Math.max(2, Math.min(Math.floor(torsoW * 0.16), Math.floor(h * 0.045)))
  const swellTol = Math.max(3, Math.min(Math.round(torsoW * 0.06), Math.round(h * 0.025)))

  let solidHeadIdx = -1
  for (let i = 0; i <= h - sustainRows; i++) {
    let ok = true
    for (let k = 0; k < sustainRows; k++) {
      if (corrRun[i + k] < headMassThr) {
        ok = false
        break
      }
    }
    if (ok) {
      solidHeadIdx = i
      break
    }
  }

  let coreMinY = totalBBox.minY
  if (solidHeadIdx >= 0) {
    // Walk upward from solidHeadIdx to the true hair/helmet crown:
    // stop as soon as width tapers below crownEdgeThr OR swells wider again after pinching narrower
    // (a real head dome tapers monotonically upward; swelling wider indicates an overhanging weapon crossguard/blade!).
    let crownIdx = solidHeadIdx
    let minWidthSeen = corrRun[solidHeadIdx]
    for (let i = solidHeadIdx - 1; i >= 0; i--) {
      const rw = corrRun[i]
      if (rw < crownEdgeThr) break
      if (rw > minWidthSeen + swellTol) break
      if (rw < minWidthSeen) minWidthSeen = rw
      crownIdx = i
    }
    coreMinY = totalBBox.minY + crownIdx
  } else {
    // Fallback for tiny or unusual silhouettes: 2-row P55 threshold scan
    const headThr = Math.max(3, Math.floor(Math.min(refRowWidth, h * 0.45) * 0.25))
    for (let i = 0; i < h - 1; i++) {
      if (rowCounts[i] >= headThr && rowCounts[i + 1] >= headThr) {
        coreMinY = totalBBox.minY + i
        break
      }
    }
  }

  // Bottom-up: find last sustained row >= 7% of reference body width (capped by height so wide capes never skip a single boot!)
  const footThr = Math.max(2, Math.floor(Math.min(refRowWidth, h * 0.45) * 0.07))
  let coreMaxY = totalBBox.maxY
  for (let i = h - 1; i >= 1; i--) {
    if (rowCounts[i] >= footThr && rowCounts[i - 1] >= footThr) {
      coreMaxY = totalBBox.minY + i
      break
    }
  }

  if (coreMaxY <= coreMinY + 4) {
    coreMinY = totalBBox.minY
    coreMaxY = totalBBox.maxY
  }

  return {
    totalBBox,
    coreMinY,
    coreMaxY,
    bodyHeight: coreMaxY - coreMinY + 1,
    headClearance: Math.max(0, coreMinY - totalBBox.minY),
  }
}

/**
 * Measure the character's anatomical spine-to-feet horizontal center X (in source pixels),
 * averaging opaque pixels in the head crown band and planted foot band so trailing capes,
 * backpacks, or extended side spears never drag the sprite's horizontal pivot off-center.
 */
export function measureCoreAnchorX(
  buf: PixelBuffer,
  span: CoreBodySpan,
  alphaThreshold = 128
): number {
  const { width: w, height: h, data } = buf
  const b = span.totalBBox
  const bh = Math.max(1, span.bodyHeight)

  const avgBandX = (y0: number, y1: number): number | null => {
    let sumX = 0
    let cnt = 0
    const cy0 = Math.max(0, Math.min(h - 1, y0))
    const cy1 = Math.max(cy0, Math.min(h - 1, y1))
    for (let y = cy0; y <= cy1; y++) {
      const rowOff = y * w
      for (let x = b.minX; x <= b.maxX; x++) {
        if (data[(rowOff + x) * 4 + 3] >= alphaThreshold) {
          sumX += x
          cnt++
        }
      }
    }
    return cnt > 0 ? sumX / cnt : null
  }

  const headX = avgBandX(span.coreMinY, span.coreMinY + Math.max(3, Math.round(bh * 0.22)))
  const footX = avgBandX(span.coreMaxY - Math.max(3, Math.round(bh * 0.14)), span.coreMaxY)

  if (headX !== null && footX !== null) return headX * 0.55 + footX * 0.45
  if (footX !== null) return footX
  if (headX !== null) return headX
  return (b.minX + b.maxX) / 2
}

/** Slice a raw sprite sheet buffer into cols * rows equal tiles (left-to-right, top-to-bottom) */
export function sliceGridBuffer(buf: PixelBuffer, cols: number, rows: number): PixelBuffer[] {
  const tiles: PixelBuffer[] = []
  const tileW = Math.floor(buf.width / cols)
  const tileH = Math.floor(buf.height / rows)

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const tile = createPixelBuffer(tileW, tileH)
      const ox = Math.round((c * buf.width) / cols)
      const oy = Math.round((r * buf.height) / rows)
      for (let y = 0; y < tileH; y++) {
        const sy = Math.min(buf.height - 1, oy + y)
        const srcRow = sy * buf.width * 4
        const dstRow = y * tileW * 4
        for (let x = 0; x < tileW; x++) {
          const sx = Math.min(buf.width - 1, ox + x)
          const sp = srcRow + sx * 4
          const dp = dstRow + x * 4
          tile.data[dp] = buf.data[sp]
          tile.data[dp + 1] = buf.data[sp + 1]
          tile.data[dp + 2] = buf.data[sp + 2]
          tile.data[dp + 3] = buf.data[sp + 3]
        }
      }
      tiles.push(tile)
    }
  }
  return tiles
}

export function clampU8(v: number): number {
  if (v <= 0) return 0
  if (v >= 255) return 255
  return Math.round(v)
}

export interface AlphaConnectedComponent {
  id: number
  minX: number
  maxX: number
  minY: number
  maxY: number
  area: number
  cx: number
  cy: number
  mergedInto: number | null
}

export interface MergedAlphaComponentsResult {
  labels: Int32Array
  labelToRoot: Int32Array
  hosts: AlphaConnectedComponent[]
}

/**
 * Shared 8-connected alpha component finder with tiny-fragment host merging,
 * optional `expectedCount` pairwise merge-down, and horizontal/grid reading-order sort.
 */
export function findMergedAlphaComponents(
  width: number,
  height: number,
  data: Uint8Array | Uint8ClampedArray,
  options?: {
    alphaThreshold?: number
    minAreaPx?: number
    mergeProximityPx?: number
    expectedCount?: number
    maxComponents?: number
    readingOrder?: 'horizontal' | 'grid'
    minRowBandPx?: number
  }
): MergedAlphaComponentsResult {
  const w = width
  const h = height
  const total = w * h
  const emptyLabels = new Int32Array(total)
  if (total === 0) {
    return { labels: emptyLabels, labelToRoot: new Int32Array(1), hosts: [] }
  }

  const alphaThreshold = options?.alphaThreshold ?? 16
  const minAreaPx = options?.minAreaPx ?? Math.max(12, Math.round(total * 0.0003))
  const mergeProximityPx =
    options?.mergeProximityPx ?? Math.max(8, Math.round(Math.min(w, h) * 0.03))
  const readingOrder = options?.readingOrder ?? 'horizontal'
  const minRowBandPx = options?.minRowBandPx ?? 12

  const labels = emptyLabels
  const queue = new Int32Array(total)
  const comps: AlphaConnectedComponent[] = []
  let nextId = 1

  for (let start = 0; start < total; start++) {
    if (labels[start] !== 0 || data[start * 4 + 3] < alphaThreshold) continue
    const cid = nextId++
    let head = 0
    let tail = 0
    queue[tail++] = start
    labels[start] = cid

    let minX = w
    let maxX = 0
    let minY = h
    let maxY = 0
    let area = 0
    let sumX = 0
    let sumY = 0

    while (head < tail) {
      const idx = queue[head++]
      const x = idx % w
      const y = (idx - x) / w
      area++
      sumX += x
      sumY += y
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        const nRow = ny * w
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          const nIdx = nRow + nx
          if (labels[nIdx] === 0 && data[nIdx * 4 + 3] >= alphaThreshold) {
            labels[nIdx] = cid
            queue[tail++] = nIdx
          }
        }
      }
    }

    comps.push({
      id: cid,
      minX,
      maxX,
      minY,
      maxY,
      area,
      cx: sumX / area,
      cy: sumY / area,
      mergedInto: null,
    })
  }

  if (comps.length === 0) {
    return { labels, labelToRoot: new Int32Array(nextId), hosts: [] }
  }

  const bboxDist = (a: AlphaConnectedComponent, b: AlphaConnectedComponent): number => {
    const dx = Math.max(0, Math.max(a.minX - b.maxX, b.minX - a.maxX))
    const dy = Math.max(0, Math.max(a.minY - b.maxY, b.minY - a.maxY))
    return Math.hypot(dx, dy)
  }

  const maxArea = Math.max(...comps.map((c) => c.area))
  const minorCutoff = Math.max(minAreaPx * 2, Math.round(maxArea * 0.08))
  const majorHosts = comps.filter((c) => c.area >= minorCutoff)
  if (majorHosts.length > 0) {
    for (const c of comps) {
      if (c.area >= minorCutoff) continue
      let best: AlphaConnectedComponent | null = null
      let bestD = Infinity
      for (const hComp of majorHosts) {
        if (hComp.id === c.id) continue
        const d = bboxDist(c, hComp)
        if (d < bestD) {
          bestD = d
          best = hComp
        }
      }
      if (best && bestD <= mergeProximityPx * 2.5) {
        c.mergedInto = best.id
        best.minX = Math.min(best.minX, c.minX)
        best.maxX = Math.max(best.maxX, c.maxX)
        best.minY = Math.min(best.minY, c.minY)
        best.maxY = Math.max(best.maxY, c.maxY)
        best.area += c.area
      }
    }
  }

  let active = comps.filter((c) => c.mergedInto === null && c.area >= minAreaPx)
  if (options?.expectedCount && options.expectedCount > 0) {
    while (active.length > options.expectedCount) {
      active.sort((a, b) => a.area - b.area)
      const smallest = active[0]
      let nearest: AlphaConnectedComponent | null = null
      let bestD = Infinity
      for (let i = 1; i < active.length; i++) {
        const d = bboxDist(smallest, active[i])
        if (d < bestD) {
          bestD = d
          nearest = active[i]
        }
      }
      if (!nearest) break
      smallest.mergedInto = nearest.id
      nearest.minX = Math.min(nearest.minX, smallest.minX)
      nearest.maxX = Math.max(nearest.maxX, smallest.maxX)
      nearest.minY = Math.min(nearest.minY, smallest.minY)
      nearest.maxY = Math.max(nearest.maxY, smallest.maxY)
      nearest.area += smallest.area
      active = active.filter((c) => c.mergedInto === null)
    }
  }

  const byId = new Map(comps.map((c) => [c.id, c]))
  const labelToRoot = new Int32Array(nextId)
  for (let id = 1; id < nextId; id++) {
    let cur = id
    let guard = 0
    while (guard++ < 32) {
      const node = byId.get(cur)
      if (!node || node.mergedInto === null) break
      cur = node.mergedInto
    }
    labelToRoot[id] = cur
  }

  if (readingOrder === 'horizontal') {
    active.sort((a, b) => a.cx - b.cx)
  } else if (active.length > 0) {
    const heights = active.map((c) => c.maxY - c.minY + 1).sort((a, b) => a - b)
    const band = Math.max(minRowBandPx, heights[Math.floor(heights.length / 2)] * 0.55)
    active.sort((a, b) => (Math.abs(a.cy - b.cy) > band ? a.cy - b.cy : a.cx - b.cx))
  }

  const hosts =
    options?.maxComponents && options.maxComponents > 0
      ? active.slice(0, options.maxComponents)
      : active
  return { labels, labelToRoot, hosts }
}

/**
 * Pure TypeScript zero-DOM 8-connected alpha component frame slicer for transparent sprite strips
 * & VFX sheets where AI spacing between frames may be uneven.
 * - Finds all alpha-nonzero islands (`alpha >= alphaThreshold`).
 * - Merges tiny detached sparks / weapon tips into their nearest host frame.
 * - Sorts frames left-to-right (or row-major reading order) and centers each inside a uniform canvas.
 */
export function sliceFramesByConnectedComponents(
  buf: PixelBuffer,
  expectedCount?: number,
  options?: {
    alphaThreshold?: number
    readingOrder?: 'horizontal' | 'grid'
    paddingRatio?: number
    uniformCell?: boolean
  }
): PixelBuffer[] {
  const { width: w, height: h, data } = buf
  const total = w * h
  if (total === 0) return []

  const paddingRatio = options?.paddingRatio ?? 0.08
  const uniformCell = options?.uniformCell ?? true
  const { labels, labelToRoot: rootMap, hosts: active } = findMergedAlphaComponents(w, h, data, {
    alphaThreshold: options?.alphaThreshold ?? 16,
    readingOrder: options?.readingOrder ?? 'horizontal',
    expectedCount,
    minRowBandPx: 12,
  })

  if (active.length === 0) {
    return expectedCount && expectedCount > 0 ? sliceGridBuffer(buf, expectedCount, 1) : []
  }

  const maxW = Math.max(...active.map((c) => c.maxX - c.minX + 1))
  const maxH = Math.max(...active.map((c) => c.maxY - c.minY + 1))
  const uniformPad = Math.max(2, Math.round(Math.max(maxW, maxH) * paddingRatio))
  const uniformSide = Math.max(maxW, maxH) + uniformPad * 2

  return active.map((host) => {
    const bw = host.maxX - host.minX + 1
    const bh = host.maxY - host.minY + 1
    const pad = Math.max(2, Math.round(Math.max(bw, bh) * paddingRatio))
    const outW = uniformCell ? uniformSide : bw + pad * 2
    const outH = uniformCell ? uniformSide : bh + pad * 2
    const ox = Math.floor((outW - bw) / 2)
    const oy = Math.floor((outH - bh) / 2)
    const tile = createPixelBuffer(outW, outH)

    for (let y = host.minY; y <= host.maxY; y++) {
      const sRow = y * w
      const dRow = (y - host.minY + oy) * outW
      for (let x = host.minX; x <= host.maxX; x++) {
        const sIdx = sRow + x
        if (rootMap[labels[sIdx]] !== host.id) continue
        const sp = sIdx * 4
        const dp = (dRow + (x - host.minX + ox)) * 4
        tile.data[dp] = data[sp]
        tile.data[dp + 1] = data[sp + 1]
        tile.data[dp + 2] = data[sp + 2]
        tile.data[dp + 3] = data[sp + 3]
      }
    }
    return tile
  })
}

/**
 * Downsample a transparent sprite onto a crisp `targetSize x targetSize` logical pixel canvas
 * using majority/median/center cell sampling, direction-consistent scale, and foot-baseline lock.
 */
export function quantizeAndAlignFrame(
  src: PixelBuffer,
  opts: {
    targetSize: number
    sampleMethod: 'majority' | 'median' | 'center'
    alignFeetBaseline: boolean
    footMarginPx: number
    /** Shared reference total height in source pixels (legacy single-group fallback) */
    sharedContentHeight?: number
    /** Explicit target scale factor (dstPx / srcPx) computed per direction group from core body height */
    explicitScale?: number
    /** Pre-computed core body span for foot baseline anchoring */
    coreSpan?: CoreBodySpan | null
    /** Upward airborne lift above group ground baseline in source pixels (0 = planted on ground) */
    verticalLiftSrcPx?: number
    /** Locked camera-space horizontal pivot X in source pixels mapped to canvas center (eliminates cape/weapon counter-slide) */
    anchorSrcX?: number
    /** Locked camera-space ground baseline Y in source pixels mapped to bottom foot line (eliminates vertical shimmer) */
    anchorSrcY?: number
  }
): PixelBuffer {
  const {
    targetSize,
    sampleMethod,
    alignFeetBaseline,
    footMarginPx,
    sharedContentHeight,
    explicitScale,
    coreSpan,
    verticalLiftSrcPx = 0,
    anchorSrcX,
    anchorSrcY,
  } = opts
  const out = createPixelBuffer(targetSize, targetSize)
  const span = coreSpan === undefined ? measureCoreBodySpan(src) : coreSpan
  if (!span) return out
  const bbox = span.totalBBox

  const topMargin = Math.max(1, Math.round(targetSize * 0.04))
  const bottomMargin = Math.max(0, Math.min(Math.floor(targetSize / 4), footMarginPx))
  const availH = Math.max(8, targetSize - topMargin - bottomMargin)
  const availW = Math.max(8, targetSize - 2)

  let scale: number
  if (explicitScale && explicitScale > 0) {
    // Clamp only if weapon/cape would otherwise clip outside canvas bounds
    scale = Math.min(explicitScale, availW / Math.max(bbox.width, 1), (targetSize - 2) / Math.max(bbox.height, 1))
  } else {
    const refH = sharedContentHeight && sharedContentHeight > 0 ? sharedContentHeight : bbox.height
    scale = Math.min(availH / refH, availW / Math.max(bbox.width, 1))
  }

  // Exact continuous camera-locked transform when anchorSrcX is provided:
  // maps source (anchorSrcX, anchorSrcY) directly to (targetCenterX, targetFootY) with zero per-frame bbox drift!
  if (anchorSrcX !== undefined) {
    const targetCenterX = targetSize / 2
    const targetFootY = alignFeetBaseline ? targetSize - bottomMargin : targetSize / 2
    const refY =
      anchorSrcY !== undefined
        ? anchorSrcY
        : alignFeetBaseline
          ? span.coreMaxY + 1 + verticalLiftSrcPx
          : (bbox.minY + bbox.maxY + 1) / 2
    const invScale = 1 / Math.max(1e-5, scale)

    const outMinX = Math.max(0, Math.floor(targetCenterX + (bbox.minX - anchorSrcX) * scale) - 1)
    const outMaxX = Math.min(
      targetSize - 1,
      Math.ceil(targetCenterX + (bbox.maxX + 1 - anchorSrcX) * scale)
    )
    const outMinY = Math.max(0, Math.floor(targetFootY + (bbox.minY - refY) * scale) - 1)
    const outMaxY = Math.min(
      targetSize - 1,
      Math.ceil(targetFootY + (bbox.maxY + 1 - refY) * scale)
    )

    for (let ty = outMinY; ty <= outMaxY; ty++) {
      const sy0 = Math.max(0, Math.floor(refY + (ty - targetFootY) * invScale))
      const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.ceil(refY + (ty + 1 - targetFootY) * invScale)))
      if (sy0 >= src.height || sy1 <= 0) continue

      for (let tx = outMinX; tx <= outMaxX; tx++) {
        const sx0 = Math.max(0, Math.floor(anchorSrcX + (tx - targetCenterX) * invScale))
        const sx1 = Math.min(
          src.width,
          Math.max(sx0 + 1, Math.ceil(anchorSrcX + (tx + 1 - targetCenterX) * invScale))
        )
        if (sx0 >= src.width || sx1 <= 0) continue

        const sampled = sampleSourceCell(src, sx0, sy0, sx1, sy1, sampleMethod)
        if (sampled) {
          const dp = (ty * targetSize + tx) * 4
          out.data[dp] = sampled.r
          out.data[dp + 1] = sampled.g
          out.data[dp + 2] = sampled.b
          out.data[dp + 3] = 255
        }
      }
    }
    return out
  }

  const dstW = Math.max(1, Math.round(bbox.width * scale))
  const dstH = Math.max(1, Math.round(bbox.height * scale))

  // Horizontal center of bbox maps to exact canvas center
  const dstStartX = Math.round((targetSize - dstW) / 2)

  // Anchor core boots (coreMaxY) to bottom baseline OR preserve true airborne lift above ground plane
  let dstStartY: number
  if (alignFeetBaseline) {
    const footOffsetInBBoxPx = Math.round((span.coreMaxY - bbox.minY + 1) * scale)
    const liftDstPx = verticalLiftSrcPx > 0 ? Math.round(verticalLiftSrcPx * scale) : 0
    const desiredFootY = targetSize - bottomMargin - liftDstPx
    dstStartY = desiredFootY - footOffsetInBBoxPx
    // Prevent clipping top of spear/hat or bottom of dangling weapon tip
    if (dstStartY < 0) dstStartY = 0
    if (dstStartY + dstH > targetSize) dstStartY = Math.max(0, targetSize - dstH)
  } else {
    dstStartY = Math.round((targetSize - dstH) / 2)
  }

  for (let ty = 0; ty < targetSize; ty++) {
    const relY = ty - dstStartY
    if (relY < 0 || relY >= dstH) continue
    const sy0 = Math.max(0, Math.floor(bbox.minY + relY / scale))
    const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.ceil(bbox.minY + (relY + 1) / scale)))

    for (let tx = 0; tx < targetSize; tx++) {
      const relX = tx - dstStartX
      if (relX < 0 || relX >= dstW) continue
      const sx0 = Math.max(0, Math.floor(bbox.minX + relX / scale))
      const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.ceil(bbox.minX + (relX + 1) / scale)))

      const sampled = sampleSourceCell(src, sx0, sy0, sx1, sy1, sampleMethod)
      if (sampled) {
        const dp = (ty * targetSize + tx) * 4
        out.data[dp] = sampled.r
        out.data[dp + 1] = sampled.g
        out.data[dp + 2] = sampled.b
        out.data[dp + 3] = 255
      }
    }
  }

  return out
}

function lanczos3Weight(x: number): number {
  const ax = Math.abs(x)
  if (ax < 1e-6) return 1
  if (ax >= 3) return 0
  const px = Math.PI * ax
  return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px)
}

/**
 * Smooth premultiplied-alpha resampling + foot-baseline / airborne-arc alignment for Non-Pixel HD 2D sprites
 * (`128px` / `256px` / `512px`). Uses 2-pass separable Lanczos3 filtering when downscaling (preserving crisp
 * anime lineart, eyes, and armor speculars like Photoshop/Unity Bicubic-Sharper) and bilinear when upscaling.
 */
export function resizeAndAlignSmoothFrame(
  src: PixelBuffer,
  opts: {
    targetSize: number
    alignFeetBaseline: boolean
    footMarginPx: number
    sharedContentHeight?: number
    explicitScale?: number
    coreSpan?: CoreBodySpan | null
    verticalLiftSrcPx?: number
    /** Locked camera-space horizontal pivot X in source pixels mapped to canvas center */
    anchorSrcX?: number
    /** Locked camera-space ground baseline Y in source pixels mapped to bottom foot line */
    anchorSrcY?: number
  }
): PixelBuffer {
  const {
    targetSize,
    alignFeetBaseline,
    footMarginPx,
    sharedContentHeight,
    explicitScale,
    coreSpan,
    verticalLiftSrcPx = 0,
    anchorSrcX,
    anchorSrcY,
  } = opts
  const out = createPixelBuffer(targetSize, targetSize)
  const span = coreSpan === undefined ? measureCoreBodySpan(src) : coreSpan
  if (!span) return out
  const bbox = span.totalBBox

  const topMargin = Math.max(2, Math.round(targetSize * 0.04))
  const bottomMargin = Math.max(0, Math.min(Math.floor(targetSize / 4), footMarginPx))
  const availH = Math.max(8, targetSize - topMargin - bottomMargin)
  const availW = Math.max(8, targetSize - 4)

  let scale: number
  if (explicitScale && explicitScale > 0) {
    scale = Math.min(
      explicitScale,
      availW / Math.max(bbox.width, 1),
      (targetSize - 4) / Math.max(bbox.height, 1)
    )
  } else {
    const refH = sharedContentHeight && sharedContentHeight > 0 ? sharedContentHeight : bbox.height
    scale = Math.min(availH / refH, availW / Math.max(bbox.width, 1))
  }

  const invScale = 1 / Math.max(1e-5, scale)
  const sw = src.width
  const sh = src.height
  const sdata = src.data

  // Continuous camera-locked subpixel resampling:
  // maps source (anchorSrcX, anchorSrcY) -> (targetCenterX, targetFootY) using exact uniform `scale`
  // with ZERO dependence on per-frame bbox width/height rounding -> bit-exact stability on stationary pixels!
  if (anchorSrcX !== undefined) {
    const targetCenterX = targetSize / 2
    const targetFootY = alignFeetBaseline ? targetSize - bottomMargin : targetSize / 2
    const refY =
      anchorSrcY !== undefined
        ? anchorSrcY
        : alignFeetBaseline
          ? span.coreMaxY + 1 + verticalLiftSrcPx
          : (bbox.minY + bbox.maxY + 1) / 2

    if (scale < 1) {
      const radius = 3 * invScale
      const outMinX = Math.max(
        0,
        Math.floor(targetCenterX + (bbox.minX - anchorSrcX) * scale) - 2
      )
      const outMaxX = Math.min(
        targetSize - 1,
        Math.ceil(targetCenterX + (bbox.maxX + 1 - anchorSrcX) * scale) + 1
      )
      const outMinY = Math.max(0, Math.floor(targetFootY + (bbox.minY - refY) * scale) - 2)
      const outMaxY = Math.min(
        targetSize - 1,
        Math.ceil(targetFootY + (bbox.maxY + 1 - refY) * scale) + 1
      )
      const dstW = Math.max(0, outMaxX - outMinX + 1)
      const dstH = Math.max(0, outMaxY - outMinY + 1)
      if (dstW === 0 || dstH === 0) return out

      const srcYStart = Math.max(0, Math.floor(bbox.minY - radius - 1))
      const srcYEnd = Math.min(sh - 1, Math.ceil(bbox.maxY + radius + 1))
      const bandH = srcYEnd - srcYStart + 1

      // Precompute exact horizontal 1D Lanczos3 kernel taps in continuous camera space
      const xStarts = new Int32Array(dstW)
      const xLens = new Int32Array(dstW)
      const xWeights: Float32Array[] = new Array(dstW)
      for (let i = 0; i < dstW; i++) {
        const tx = outMinX + i
        const cx = anchorSrcX + (tx + 0.5 - targetCenterX) * invScale - 0.5
        const ix0 = Math.max(0, Math.floor(cx - radius))
        const ix1 = Math.min(sw - 1, Math.ceil(cx + radius))
        const len = Math.max(0, ix1 - ix0 + 1)
        const wArr = new Float32Array(len)
        let wSum = 0
        for (let k = 0; k < len; k++) {
          const w = lanczos3Weight((ix0 + k - cx) * scale)
          wArr[k] = w
          wSum += w
        }
        if (Math.abs(wSum) > 1e-6) {
          const invW = 1 / wSum
          for (let k = 0; k < len; k++) wArr[k] *= invW
        }
        xStarts[i] = ix0
        xLens[i] = len
        xWeights[i] = wArr
      }

      // Pass 1: horizontal resample over active vertical source band
      const inv255 = 1 / 255
      const tmp = new Float32Array(dstW * bandH * 4)
      for (let by = 0; by < bandH; by++) {
        const sy = srcYStart + by
        const srcRowOff = sy * sw
        const tmpRowOff = by * dstW * 4
        for (let i = 0; i < dstW; i++) {
          const ix0 = xStarts[i]
          const len = xLens[i]
          const wArr = xWeights[i]
          let pr = 0
          let pg = 0
          let pb = 0
          let aSum = 0
          for (let k = 0; k < len; k++) {
            const sp = (srcRowOff + ix0 + k) * 4
            const aByte = sdata[sp + 3]
            if (aByte === 0) continue
            const w = wArr[k]
            if (w === 0) continue
            const wa = w * aByte * inv255
            aSum += wa
            pr += wa * sdata[sp]
            pg += wa * sdata[sp + 1]
            pb += wa * sdata[sp + 2]
          }
          const tp = tmpRowOff + i * 4
          tmp[tp] = pr
          tmp[tp + 1] = pg
          tmp[tp + 2] = pb
          tmp[tp + 3] = aSum
        }
      }

      // Pass 2: loop-interchanged row-major vertical resample (100% sequential L1 cache streaming!)
      const rowAcc = new Float32Array(dstW * 4)
      for (let j = 0; j < dstH; j++) {
        const ty = outMinY + j
        const cy = refY + (ty + 0.5 - targetFootY) * invScale - 0.5
        const iy0 = Math.max(srcYStart, Math.floor(cy - radius))
        const iy1 = Math.min(srcYEnd, Math.ceil(cy + radius))
        const len = Math.max(0, iy1 - iy0 + 1)
        if (len === 0) continue
        const wArr = new Float32Array(len)
        let wSum = 0
        for (let k = 0; k < len; k++) {
          const w = lanczos3Weight((iy0 + k - cy) * scale)
          wArr[k] = w
          wSum += w
        }
        if (Math.abs(wSum) > 1e-6) {
          const invW = 1 / wSum
          for (let k = 0; k < len; k++) wArr[k] *= invW
        }

        rowAcc.fill(0)
        for (let k = 0; k < len; k++) {
          const w = wArr[k]
          if (w === 0) continue
          const srcRowBase = (iy0 + k - srcYStart) * dstW * 4
          for (let i = 0; i < dstW; i++) {
            const tp = srcRowBase + i * 4
            const ta = tmp[tp + 3]
            if (ta === 0) continue
            const ap = i * 4
            rowAcc[ap] += w * tmp[tp]
            rowAcc[ap + 1] += w * tmp[tp + 1]
            rowAcc[ap + 2] += w * tmp[tp + 2]
            rowAcc[ap + 3] += w * ta
          }
        }

        const dstRowOff = ty * targetSize
        for (let i = 0; i < dstW; i++) {
          const ap = i * 4
          const clampedA = Math.max(0, Math.min(1, rowAcc[ap + 3]))
          if (clampedA >= 1 / 510) {
            const invA = 1 / clampedA
            const dp = (dstRowOff + outMinX + i) * 4
            out.data[dp] = Math.max(0, Math.min(255, Math.round(rowAcc[ap] * invA)))
            out.data[dp + 1] = Math.max(0, Math.min(255, Math.round(rowAcc[ap + 1] * invA)))
            out.data[dp + 2] = Math.max(0, Math.min(255, Math.round(rowAcc[ap + 2] * invA)))
            out.data[dp + 3] = Math.max(0, Math.min(255, Math.round(clampedA * 255)))
          }
        }
      }
      return out
    }

    // Smooth premultiplied-alpha bilinear filtering when upscaling in continuous camera space
    const outMinX = Math.max(0, Math.floor(targetCenterX + (bbox.minX - anchorSrcX) * scale) - 1)
    const outMaxX = Math.min(
      targetSize - 1,
      Math.ceil(targetCenterX + (bbox.maxX + 1 - anchorSrcX) * scale) + 1
    )
    const outMinY = Math.max(0, Math.floor(targetFootY + (bbox.minY - refY) * scale) - 1)
    const outMaxY = Math.min(
      targetSize - 1,
      Math.ceil(targetFootY + (bbox.maxY + 1 - refY) * scale) + 1
    )
    for (let ty = outMinY; ty <= outMaxY; ty++) {
      const syf = refY + (ty + 0.5 - targetFootY) * invScale - 0.5
      if (syf < -1 || syf > sh) continue
      const y0 = Math.max(0, Math.min(sh - 1, Math.floor(syf)))
      const y1 = Math.min(sh - 1, y0 + 1)
      const fy = Math.max(0, Math.min(1, syf - y0))

      for (let tx = outMinX; tx <= outMaxX; tx++) {
        const sxf = anchorSrcX + (tx + 0.5 - targetCenterX) * invScale - 0.5
        if (sxf < -1 || sxf > sw) continue
        const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sxf)))
        const x1 = Math.min(sw - 1, x0 + 1)
        const fx = Math.max(0, Math.min(1, sxf - x0))

        const w00 = (1 - fx) * (1 - fy)
        const w10 = fx * (1 - fy)
        const w01 = (1 - fx) * fy
        const w11 = fx * fy

        const p00 = (y0 * sw + x0) * 4
        const p10 = (y0 * sw + x1) * 4
        const p01 = (y1 * sw + x0) * 4
        const p11 = (y1 * sw + x1) * 4

        const a00 = sdata[p00 + 3] / 255
        const a10 = sdata[p10 + 3] / 255
        const a01 = sdata[p01 + 3] / 255
        const a11 = sdata[p11 + 3] / 255

        const aSum = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11
        if (aSum <= 1e-4) continue

        const pr =
          w00 * sdata[p00] * a00 +
          w10 * sdata[p10] * a10 +
          w01 * sdata[p01] * a01 +
          w11 * sdata[p11] * a11
        const pg =
          w00 * sdata[p00 + 1] * a00 +
          w10 * sdata[p10 + 1] * a10 +
          w01 * sdata[p01 + 1] * a01 +
          w11 * sdata[p11 + 1] * a11
        const pb =
          w00 * sdata[p00 + 2] * a00 +
          w10 * sdata[p10 + 2] * a10 +
          w01 * sdata[p01 + 2] * a01 +
          w11 * sdata[p11 + 2] * a11

        const dp = (ty * targetSize + tx) * 4
        out.data[dp] = Math.min(255, Math.round(pr / aSum))
        out.data[dp + 1] = Math.min(255, Math.round(pg / aSum))
        out.data[dp + 2] = Math.min(255, Math.round(pb / aSum))
        out.data[dp + 3] = Math.min(255, Math.round(aSum * 255))
      }
    }
    return out
  }

  const dstW = Math.max(1, Math.round(bbox.width * scale))
  const dstH = Math.max(1, Math.round(bbox.height * scale))
  const dstStartX = Math.round((targetSize - dstW) / 2)

  let dstStartY: number
  if (alignFeetBaseline) {
    const footOffsetInBBoxPx = Math.round((span.coreMaxY - bbox.minY + 1) * scale)
    const liftDstPx = verticalLiftSrcPx > 0 ? Math.round(verticalLiftSrcPx * scale) : 0
    const desiredFootY = targetSize - bottomMargin - liftDstPx
    dstStartY = desiredFootY - footOffsetInBBoxPx
    if (dstStartY < 0) dstStartY = 0
    if (dstStartY + dstH > targetSize) dstStartY = Math.max(0, targetSize - dstH)
  } else {
    dstStartY = Math.round((targetSize - dstH) / 2)
  }

  if (scale < 1) {
    // 2-pass separable Lanczos3 premultiplied-alpha downscaling (crisp edges, zero black halo!)
    const cropW = Math.max(1, bbox.width)
    const cropH = Math.max(1, bbox.height)
    const scaleX = dstW / cropW
    const scaleY = dstH / cropH
    const radiusX = 3 / Math.max(1e-5, scaleX)
    const radiusY = 3 / Math.max(1e-5, scaleY)

    // Precompute horizontal 1D Lanczos3 kernel taps
    const xStarts = new Int32Array(dstW)
    const xLens = new Int32Array(dstW)
    const xWeights: Float32Array[] = new Array(dstW)
    for (let tx = 0; tx < dstW; tx++) {
      const cx = (tx + 0.5) / scaleX - 0.5
      const ix0 = Math.max(0, Math.floor(cx - radiusX))
      const ix1 = Math.min(cropW - 1, Math.ceil(cx + radiusX))
      const len = ix1 - ix0 + 1
      const wArr = new Float32Array(len)
      let wSum = 0
      for (let i = 0; i < len; i++) {
        const w = lanczos3Weight((ix0 + i - cx) * scaleX)
        wArr[i] = w
        wSum += w
      }
      if (Math.abs(wSum) > 1e-6) {
        const invW = 1 / wSum
        for (let i = 0; i < len; i++) wArr[i] *= invW
      }
      xStarts[tx] = ix0
      xLens[tx] = len
      xWeights[tx] = wArr
    }

    // Pass 1: horizontal resample [cropW x cropH] -> [dstW x cropH] premultiplied floats
    const tmp = new Float32Array(dstW * cropH * 4)
    for (let cy = 0; cy < cropH; cy++) {
      const sy = bbox.minY + cy
      const srcRowOff = sy * sw
      const tmpRowOff = cy * dstW * 4
      for (let tx = 0; tx < dstW; tx++) {
        const ix0 = xStarts[tx]
        const len = xLens[tx]
        const wArr = xWeights[tx]
        let pr = 0
        let pg = 0
        let pb = 0
        let aSum = 0
        for (let i = 0; i < len; i++) {
          const w = wArr[i]
          if (w === 0) continue
          const sx = bbox.minX + ix0 + i
          const sp = (srcRowOff + sx) * 4
          const a = sdata[sp + 3] / 255
          if (a === 0) continue
          const wa = w * a
          aSum += wa
          pr += wa * sdata[sp]
          pg += wa * sdata[sp + 1]
          pb += wa * sdata[sp + 2]
        }
        const tp = tmpRowOff + tx * 4
        tmp[tp] = pr
        tmp[tp + 1] = pg
        tmp[tp + 2] = pb
        tmp[tp + 3] = aSum
      }
    }

    // Pass 2: vertical resample [dstW x cropH] -> [dstW x dstH] and unpremultiply safely
    for (let ry = 0; ry < dstH; ry++) {
      const ty = dstStartY + ry
      if (ty < 0 || ty >= targetSize) continue
      const cyCenter = (ry + 0.5) / scaleY - 0.5
      const iy0 = Math.max(0, Math.floor(cyCenter - radiusY))
      const iy1 = Math.min(cropH - 1, Math.ceil(cyCenter + radiusY))
      const len = iy1 - iy0 + 1
      const wArr = new Float32Array(len)
      let wSum = 0
      for (let i = 0; i < len; i++) {
        const w = lanczos3Weight((iy0 + i - cyCenter) * scaleY)
        wArr[i] = w
        wSum += w
      }
      if (Math.abs(wSum) > 1e-6) {
        const invW = 1 / wSum
        for (let i = 0; i < len; i++) wArr[i] *= invW
      }

      const dstRowOff = ty * targetSize
      for (let tx = 0; tx < dstW; tx++) {
        const ox = dstStartX + tx
        if (ox < 0 || ox >= targetSize) continue
        let pr = 0
        let pg = 0
        let pb = 0
        let aSum = 0
        for (let i = 0; i < len; i++) {
          const w = wArr[i]
          if (w === 0) continue
          const tp = ((iy0 + i) * dstW + tx) * 4
          pr += w * tmp[tp]
          pg += w * tmp[tp + 1]
          pb += w * tmp[tp + 2]
          aSum += w * tmp[tp + 3]
        }
        const clampedA = Math.max(0, Math.min(1, aSum))
        if (clampedA >= 1 / 510) {
          const invA = 1 / clampedA
          const dp = (dstRowOff + ox) * 4
          out.data[dp] = Math.max(0, Math.min(255, Math.round(pr * invA)))
          out.data[dp + 1] = Math.max(0, Math.min(255, Math.round(pg * invA)))
          out.data[dp + 2] = Math.max(0, Math.min(255, Math.round(pb * invA)))
          out.data[dp + 3] = Math.max(0, Math.min(255, Math.round(clampedA * 255)))
        }
      }
    }
  } else {
    // Smooth premultiplied-alpha bilinear filtering when upscaling
    for (let ty = 0; ty < targetSize; ty++) {
      const relY = ty - dstStartY
      if (relY < 0 || relY >= dstH) continue
      const syf = bbox.minY + (relY + 0.5) * invScale - 0.5
      const y0 = Math.max(0, Math.min(sh - 1, Math.floor(syf)))
      const y1 = Math.min(sh - 1, y0 + 1)
      const fy = Math.max(0, Math.min(1, syf - y0))

      for (let tx = 0; tx < targetSize; tx++) {
        const relX = tx - dstStartX
        if (relX < 0 || relX >= dstW) continue
        const sxf = bbox.minX + (relX + 0.5) * invScale - 0.5
        const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sxf)))
        const x1 = Math.min(sw - 1, x0 + 1)
        const fx = Math.max(0, Math.min(1, sxf - x0))

        const w00 = (1 - fx) * (1 - fy)
        const w10 = fx * (1 - fy)
        const w01 = (1 - fx) * fy
        const w11 = fx * fy

        const p00 = (y0 * sw + x0) * 4
        const p10 = (y0 * sw + x1) * 4
        const p01 = (y1 * sw + x0) * 4
        const p11 = (y1 * sw + x1) * 4

        const a00 = sdata[p00 + 3] / 255
        const a10 = sdata[p10 + 3] / 255
        const a01 = sdata[p01 + 3] / 255
        const a11 = sdata[p11 + 3] / 255

        const aSum = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11
        if (aSum <= 1e-4) continue

        const pr =
          w00 * sdata[p00] * a00 +
          w10 * sdata[p10] * a10 +
          w01 * sdata[p01] * a01 +
          w11 * sdata[p11] * a11
        const pg =
          w00 * sdata[p00 + 1] * a00 +
          w10 * sdata[p10 + 1] * a10 +
          w01 * sdata[p01 + 1] * a01 +
          w11 * sdata[p11 + 1] * a11
        const pb =
          w00 * sdata[p00 + 2] * a00 +
          w10 * sdata[p10 + 2] * a10 +
          w01 * sdata[p01 + 2] * a01 +
          w11 * sdata[p11 + 2] * a11

        const dp = (ty * targetSize + tx) * 4
        out.data[dp] = Math.min(255, Math.round(pr / aSum))
        out.data[dp + 1] = Math.min(255, Math.round(pg / aSum))
        out.data[dp + 2] = Math.min(255, Math.round(pb / aSum))
        out.data[dp + 3] = Math.min(255, Math.round(aSum * 255))
      }
    }
  }

  return out
}

// Reusable scratch buffers for zero-allocation majority cell downsampling
const MAJORITY_KEYS = new Int32Array(64)
const MAJORITY_COUNTS = new Int32Array(64)
const MAJORITY_SR = new Int32Array(64)
const MAJORITY_SG = new Int32Array(64)
const MAJORITY_SB = new Int32Array(64)

function sampleSourceCell(
  src: PixelBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  method: 'majority' | 'median' | 'center'
): RGB | null {
  const { width: w, data } = src

  if (method === 'center') {
    const cx = Math.min(w - 1, Math.floor((x0 + x1) / 2))
    const cy = Math.min(src.height - 1, Math.floor((y0 + y1) / 2))
    const p = (cy * w + cx) * 4
    if (data[p + 3] < 128) return null
    return { r: data[p], g: data[p + 1], b: data[p + 2] }
  }

  if (method === 'majority') {
    let total = 0
    let opaqueCount = 0
    let uniqueCount = 0

    for (let y = y0; y < y1; y++) {
      const rowOff = y * w
      for (let x = x0; x < x1; x++) {
        total++
        const p = (rowOff + x) * 4
        if (data[p + 3] < 128) continue
        opaqueCount++
        const r = data[p]
        const g = data[p + 1]
        const b = data[p + 2]
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)

        let found = -1
        for (let k = 0; k < uniqueCount; k++) {
          if (MAJORITY_KEYS[k] === key) {
            found = k
            break
          }
        }
        if (found >= 0) {
          MAJORITY_COUNTS[found]++
          MAJORITY_SR[found] += r
          MAJORITY_SG[found] += g
          MAJORITY_SB[found] += b
        } else if (uniqueCount < 64) {
          MAJORITY_KEYS[uniqueCount] = key
          MAJORITY_COUNTS[uniqueCount] = 1
          MAJORITY_SR[uniqueCount] = r
          MAJORITY_SG[uniqueCount] = g
          MAJORITY_SB[uniqueCount] = b
          uniqueCount++
        }
      }
    }

    if (total === 0 || opaqueCount === 0 || opaqueCount < total * 0.42) return null

    let bestIdx = 0
    let bestCount = MAJORITY_COUNTS[0]
    for (let k = 1; k < uniqueCount; k++) {
      if (MAJORITY_COUNTS[k] > bestCount) {
        bestCount = MAJORITY_COUNTS[k]
        bestIdx = k
      }
    }
    return {
      r: Math.round(MAJORITY_SR[bestIdx] / bestCount),
      g: Math.round(MAJORITY_SG[bestIdx] / bestCount),
      b: Math.round(MAJORITY_SB[bestIdx] / bestCount),
    }
  }

  let total = 0
  const rs: number[] = []
  const gs: number[] = []
  const bs: number[] = []

  for (let y = y0; y < y1; y++) {
    const rowOff = y * w
    for (let x = x0; x < x1; x++) {
      total++
      const p = (rowOff + x) * 4
      if (data[p + 3] < 128) continue
      rs.push(data[p])
      gs.push(data[p + 1])
      bs.push(data[p + 2])
    }
  }

  if (total === 0 || rs.length === 0 || rs.length < total * 0.42) return null

  rs.sort((a, b) => a - b)
  gs.sort((a, b) => a - b)
  bs.sort((a, b) => a - b)
  const mid = Math.floor(rs.length / 2)
  return { r: rs[mid], g: gs[mid], b: bs[mid] }
}

/**
 * Lock all sprite frames across all 8 directions to ONE shared palette (deterministic K-means).
 */
export function quantizeGlobalPalette(frames: PixelBuffer[], maxColors: number): {
  frames: PixelBuffer[]
  palette: string[]
} {
  const k = Math.max(4, Math.min(64, Math.round(maxColors)))
  const colorCounts = new Map<number, { r: number; g: number; b: number; count: number }>()

  for (const frame of frames) {
    const d = frame.data
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue
      const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]
      const entry = colorCounts.get(key)
      if (entry) {
        entry.count++
      } else {
        colorCounts.set(key, { r: d[i], g: d[i + 1], b: d[i + 2], count: 1 })
      }
    }
  }

  const uniqueColors = Array.from(colorCounts.values())
  if (uniqueColors.length === 0) {
    return { frames: frames.map(clonePixelBuffer), palette: [] }
  }

  if (uniqueColors.length <= k) {
    const palette = uniqueColors
      .sort((a, b) => b.count - a.count)
      .map((c) => rgbToHex(c.r, c.g, c.b))
    return { frames: frames.map(clonePixelBuffer), palette }
  }

  // Deterministic farthest-point seeding starting from the most frequent color (incremental minDists -> 24x faster!)
  uniqueColors.sort((a, b) => b.count - a.count)
  const nUnique = uniqueColors.length
  const centroids: RGB[] = [{ r: uniqueColors[0].r, g: uniqueColors[0].g, b: uniqueColors[0].b }]
  const minDists = new Float32Array(nUnique)
  const logWeights = new Float32Array(nUnique)
  for (let i = 0; i < nUnique; i++) {
    const c = uniqueColors[i]
    logWeights[i] = Math.log2(c.count + 2)
    minDists[i] = colorDist(c.r, c.g, c.b, centroids[0].r, centroids[0].g, centroids[0].b)
  }

  while (centroids.length < k) {
    let bestIdx = 0
    let bestScore = -1
    for (let i = 0; i < nUnique; i++) {
      const score = minDists[i] * logWeights[i]
      if (score > bestScore) {
        bestScore = score
        bestIdx = i
      }
    }
    const chosen = uniqueColors[bestIdx]
    const nextC = { r: chosen.r, g: chosen.g, b: chosen.b }
    centroids.push(nextC)
    if (centroids.length < k) {
      for (let i = 0; i < nUnique; i++) {
        const c = uniqueColors[i]
        const d = colorDist(c.r, c.g, c.b, nextC.r, nextC.g, nextC.b)
        if (d < minDists[i]) minDists[i] = d
      }
    }
  }

  // Weighted Lloyd K-means iterations using squared perceptual distance (no sqrt in hot loop)
  for (let iter = 0; iter < 8; iter++) {
    const accR = new Float64Array(k)
    const accG = new Float64Array(k)
    const accB = new Float64Array(k)
    const accW = new Float64Array(k)

    for (let i = 0; i < nUnique; i++) {
      const c = uniqueColors[i]
      let bestC = 0
      let bestD2 = Infinity
      for (let j = 0; j < k; j++) {
        const dr = c.r - centroids[j].r
        const dg = c.g - centroids[j].g
        const db = c.b - centroids[j].b
        const d2 = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114
        if (d2 < bestD2) {
          bestD2 = d2
          bestC = j
        }
      }
      accR[bestC] += c.r * c.count
      accG[bestC] += c.g * c.count
      accB[bestC] += c.b * c.count
      accW[bestC] += c.count
    }

    for (let j = 0; j < k; j++) {
      if (accW[j] > 0) {
        centroids[j] = {
          r: Math.round(accR[j] / accW[j]),
          g: Math.round(accG[j] / accW[j]),
          b: Math.round(accB[j] / accW[j]),
        }
      }
    }
  }

  // Map every pixel to nearest centroid with lookup cache
  const cache = new Map<number, RGB>()
  const lookupNearest = (r: number, g: number, b: number): RGB => {
    const key = (r << 16) | (g << 8) | b
    const cached = cache.get(key)
    if (cached) return cached
    let best = centroids[0]
    let bestD = Infinity
    for (const ct of centroids) {
      const d = colorDist(r, g, b, ct.r, ct.g, ct.b)
      if (d < bestD) {
        bestD = d
        best = ct
      }
    }
    cache.set(key, best)
    return best
  }

  const outFrames = frames.map((frame) => {
    const copy = clonePixelBuffer(frame)
    const d = copy.data
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue
      const mapped = lookupNearest(d[i], d[i + 1], d[i + 2])
      d[i] = mapped.r
      d[i + 1] = mapped.g
      d[i + 2] = mapped.b
      d[i + 3] = 255
    }
    return copy
  })

  return {
    frames: outFrames,
    palette: centroids.map((c) => rgbToHex(c.r, c.g, c.b)),
  }
}

/** Add a crisp 1px 4-connected outline around opaque pixels */
export function applyPixelOutline(src: PixelBuffer, outlineHex: string): PixelBuffer {
  const out = clonePixelBuffer(src)
  const { width: w, height: h, data } = src
  const oc = hexToRgb(outlineHex)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4
      if (data[idx + 3] >= 128) continue

      const hasOpaqueNeighbor =
        (x > 0 && data[idx - 4 + 3] >= 128) ||
        (x < w - 1 && data[idx + 4 + 3] >= 128) ||
        (y > 0 && data[idx - w * 4 + 3] >= 128) ||
        (y < h - 1 && data[idx + w * 4 + 3] >= 128)

      if (hasOpaqueNeighbor) {
        out.data[idx] = oc.r
        out.data[idx + 1] = oc.g
        out.data[idx + 2] = oc.b
        out.data[idx + 3] = 255
      }
    }
  }
  return out
}

/** Exact pixel-perfect horizontal mirror */
export function mirrorHorizontal(src: PixelBuffer): PixelBuffer {
  const out = createPixelBuffer(src.width, src.height)
  const { width: w, height: h } = src
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sp = (y * w + x) * 4
      const dp = (y * w + (w - 1 - x)) * 4
      out.data[dp] = src.data[sp]
      out.data[dp + 1] = src.data[sp + 1]
      out.data[dp + 2] = src.data[sp + 2]
      out.data[dp + 3] = src.data[sp + 3]
    }
  }
  return out
}

/** Translate a frame by integer pixel offsets (dx, dy) */
export function shiftPixelBuffer(src: PixelBuffer, dx: number, dy: number): PixelBuffer {
  if (dx === 0 && dy === 0) return clonePixelBuffer(src)
  const out = createPixelBuffer(src.width, src.height)
  const { width: w, height: h } = src
  for (let y = 0; y < h; y++) {
    const ny = y + dy
    if (ny < 0 || ny >= h) continue
    for (let x = 0; x < w; x++) {
      const nx = x + dx
      if (nx < 0 || nx >= w) continue
      const sp = (y * w + x) * 4
      const dp = (ny * w + nx) * 4
      out.data[dp] = src.data[sp]
      out.data[dp + 1] = src.data[sp + 1]
      out.data[dp + 2] = src.data[sp + 2]
      out.data[dp + 3] = src.data[sp + 3]
    }
  }
  return out
}

/** Compose an array of direction rows (each row has N equal-sized frames) into one RGBA sheet */
export function composeSpriteSheet(rows: PixelBuffer[][]): PixelBuffer {
  if (rows.length === 0 || rows[0].length === 0) {
    return createPixelBuffer(1, 1)
  }
  const frameW = rows[0][0].width
  const frameH = rows[0][0].height
  const maxCols = Math.max(...rows.map((r) => r.length))
  const sheet = createPixelBuffer(frameW * maxCols, frameH * rows.length)

  rows.forEach((row, rIdx) => {
    row.forEach((frame, cIdx) => {
      const ox = cIdx * frameW
      const oy = rIdx * frameH
      for (let y = 0; y < frameH; y++) {
        const srcRow = y * frame.width * 4
        const dstRow = (oy + y) * sheet.width * 4 + ox * 4
        for (let x = 0; x < frameW; x++) {
          const sp = srcRow + x * 4
          const dp = dstRow + x * 4
          sheet.data[dp] = frame.data[sp]
          sheet.data[dp + 1] = frame.data[sp + 1]
          sheet.data[dp + 2] = frame.data[sp + 2]
          sheet.data[dp + 3] = frame.data[sp + 3]
        }
      }
    })
  })

  return sheet
}

interface InteriorRgbStats {
  n: number
  sR: number
  sG: number
  sB: number
  qR: number
  qG: number
  qB: number
  sChroma: number
}

function computeInteriorRgbStats(buf: PixelBuffer): InteriorRgbStats | null {
  const { width: w, height: h, data: d } = buf
  if (w < 4 || h < 4) return null
  let n = 0
  let sR = 0
  let sG = 0
  let sB = 0
  let qR = 0
  let qG = 0
  let qB = 0
  let sChroma = 0
  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * w
    for (let x = 1; x < w - 1; x++) {
      const idx = rowOff + x
      const i = idx * 4
      if (d[i + 3] < 245) continue
      // Strictly interior opaque pixels (all 4 orthogonal neighbors opaque -> zero edge AA / chroma fringe bias)
      if (
        d[(idx - w) * 4 + 3] < 245 ||
        d[(idx + w) * 4 + 3] < 245 ||
        d[(idx - 1) * 4 + 3] < 245 ||
        d[(idx + 1) * 4 + 3] < 245
      ) {
        continue
      }
      const r = d[i]
      const g = d[i + 1]
      const b = d[i + 2]
      // Skip pure white-out glowing VFX core pixels so attack flashes never skew outfit color statistics
      if (r > 248 && g > 248 && b > 248) continue
      n++
      sR += r
      sG += g
      sB += b
      qR += r * r
      qG += g * g
      qB += b * b
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b
      sChroma += mx - mn
    }
  }
  if (n < 32) return null
  return { n, sR, sG, sB, qR, qG, qB, sChroma }
}

/**
 * Harmonize a direction group's chroma-keyed video/action frames to its corresponding static 8-dir
 * NB3 anchor using strictly **hue-locked luminance-only brightness calibration** ($0 local, 0% hue shift):
 * - Fits on the calmest (smallest-area) 1-2 frames in the group so huge glowing attack slash VFX never skew the fit;
 * - Computes ONE single scalar brightness gain (`lumGain`, clamped `[0.84..1.18]`) from mean luminance
 *   and scales `(R, G, B)` by the EXACT SAME multiplier so `R:G:B` hue ratios stay 100% locked
 *   (prevents cape-vs-armor viewing angle shifts from tinting silver armor reddish or greenish!);
 * - Preserves deep dark ink outlines (`lum < 14`).
 */
export function matchGroupFramesToAnchorColor(
  frames: PixelBuffer[],
  refAnchor: PixelBuffer,
  strength = 0.88
): PixelBuffer[] {
  if (frames.length === 0 || strength <= 0) return frames
  const targetStats = computeInteriorRgbStats(refAnchor)
  if (!targetStats) return frames

  const perFrameStats: { idx: number; st: InteriorRgbStats }[] = []
  for (let i = 0; i < frames.length; i++) {
    const st = computeInteriorRgbStats(frames[i])
    if (st) perFrameStats.push({ idx: i, st })
  }
  if (perFrameStats.length === 0) return frames

  // Pick up to the 2 calmest (smallest opaque interior area) frames to avoid attack/spell VFX bursts skewing brightness
  perFrameStats.sort((a, b) => a.st.n - b.st.n)
  const chosen = perFrameStats.slice(0, Math.min(2, perFrameStats.length))
  let sN = 0
  let sR = 0
  let sG = 0
  let sB = 0
  for (const item of chosen) {
    sN += item.st.n
    sR += item.st.sR
    sG += item.st.sG
    sB += item.st.sB
  }
  if (sN < 32) return frames

  const smLum = (0.299 * sR + 0.587 * sG + 0.114 * sB) / sN
  const tmLum = (0.299 * targetStats.sR + 0.587 * targetStats.sG + 0.114 * targetStats.sB) / targetStats.n
  if (smLum < 8 || tmLum < 8) return frames

  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  const rawGain = tmLum / smLum
  if (Math.abs(rawGain - 1) < 0.012) {
    return frames
  }
  const lumGain = 1 + (clamp(rawGain, 0.84, 1.18) - 1) * strength

  return frames.map((src) => {
    const out = clonePixelBuffer(src)
    const d = out.data
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue
      const r0 = d[i]
      const g0 = d[i + 1]
      const b0 = d[i + 2]
      const lum0 = 0.299 * r0 + 0.587 * g0 + 0.114 * b0
      // Protect deep dark ink outlines (lum < 14) while scaling R, G, B by the EXACT SAME scalar to lock hue 100%
      const weight = clamp((lum0 - 14) / 36, 0.15, 1.0)
      const k = 1 + (lumGain - 1) * weight
      const r = r0 * k
      const g = g0 * k
      const b = b0 * k
      d[i] = r <= 0 ? 0 : r >= 255 ? 255 : Math.round(r)
      d[i + 1] = g <= 0 ? 0 : g >= 255 ? 255 : Math.round(g)
      d[i + 2] = b <= 0 ? 0 : b >= 255 ? 255 : Math.round(b)
    }
    return out
  })
}

export interface SnappedCalibrationSpan extends CoreBodySpan {
  pivotX: number
}

/**
 * Deterministically pick the calmest standing/baseline frame index from a multi-frame action group
 * so BOTH AI calibration (`POST /api/calibrate-sprites` / ruler modal) and `processSpriteBatch`
 * always calibrate on the EXACT same frame (avoiding giant mid-attack VFX explosions!).
 */
export function pickCalibrationBaselineFrameIndex(
  frames: PixelBuffer[],
  alphaThreshold = 128
): number {
  if (frames.length <= 1) return 0
  const isTransparent = hasNativeTransparentBorder(frames[0])
  const counts = frames.map((buf) => {
    const d = buf.data
    let n = 0
    if (isTransparent) {
      for (let i = 3; i < d.length; i += 16) {
        if (d[i] >= alphaThreshold) n++
      }
    } else {
      // Sample top-left corner chroma RGB so raw green/magenta/cyan video frames match matted area ranking 1:1
      const cIdx = (Math.min(2, buf.height - 1) * buf.width + Math.min(2, buf.width - 1)) * 4
      const bgR = d[cIdx]
      const bgG = d[cIdx + 1]
      const bgB = d[cIdx + 2]
      for (let i = 0; i < d.length; i += 16) {
        if (d[i + 3] < alphaThreshold) continue
        const dr = d[i] - bgR
        const dg = d[i + 1] - bgG
        const db = d[i + 2] - bgB
        if (dr * dr + dg * dg + db * db > 4225) n++
      }
    }
    return n
  })
  let minNonZero = Infinity
  let minIdx = 0
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] > 0 && counts[i] < minNonZero) {
      minNonZero = counts[i]
      minIdx = i
    }
  }
  if (!Number.isFinite(minNonZero)) return 0
  // Prefer Frame 0 (opening anchor-matched stance) whenever it is not an extreme VFX burst (>1.25x min area)
  if (counts[0] > 0 && counts[0] <= minNonZero * 1.25) return 0
  return minIdx
}

/**
 * Convert a persisted normalized calibration (`ai` or `manual`) into pixel-accurate `CoreBodySpan` + `pivotX`.
 * - `manual`: honors the user's exact dragged lines with zero auto-override (100% WYSIWYG).
 * - `ai`: performs tight local pixel-edge snapping (±3% at boots for 0.0px ground contact, ±2.5% at crown
 *   without ever crossing empty air to grab an overhead weapon), bounded to ±6% height tolerance.
 */
export function snapCalibrationToPixels(
  buf: PixelBuffer,
  cal: SpriteCalibrationAnchor,
  alphaThreshold = 128
): SnappedCalibrationSpan | null {
  const totalBBox = getOpaqueBBox(buf, alphaThreshold)
  if (!totalBBox) return null

  const { width: w, height: h, data } = buf
  if (w < 4 || h < 4) return null

  const rawTop = Math.max(0, Math.min(h - 2, Math.round(cal.coreTopNorm * h)))
  const rawBottom = Math.max(rawTop + 4, Math.min(h - 1, Math.round(cal.coreBottomNorm * h)))
  const pivotX = Math.max(0, Math.min(w - 1, cal.pivotXNorm * w))

  if (cal.source === 'manual') {
    const bodyHeight = Math.max(4, rawBottom - rawTop + 1)
    return {
      totalBBox,
      coreMinY: rawTop,
      coreMaxY: rawBottom,
      bodyHeight,
      headClearance: Math.max(0, rawTop - totalBBox.minY),
      pivotX,
    }
  }

  // AI calibration: snap bottom tightly to ground contact inside standing boot corridor around pivotX (±3% window)
  // Require real boot width (>=1.5% of frame width) so tiny 2px dangling spear butts below boots are NEVER grabbed!
  const rawHeight = rawBottom - rawTop + 1
  const botWin = Math.max(2, Math.round(h * 0.03))
  const footX0 = Math.max(totalBBox.minX, Math.floor(pivotX - w * 0.16))
  const footX1 = Math.min(totalBBox.maxX, Math.ceil(pivotX + w * 0.16))
  const minBootPx = Math.max(2, Math.round(w * 0.015))
  let snappedBottom = rawBottom
  const botSearchLo = Math.max(rawTop + 4, rawBottom - botWin)
  const botSearchHi = Math.min(totalBBox.maxY, rawBottom + botWin)
  for (let y = botSearchHi; y >= botSearchLo; y--) {
    const rowOff = y * w
    let cnt = 0
    for (let x = footX0; x <= footX1; x++) {
      if (data[(rowOff + x) * 4 + 3] >= alphaThreshold) cnt++
    }
    if (cnt >= minBootPx) {
      snappedBottom = y
      break
    }
  }

  // Snap top gently inside tight central head corridor (pivotX ± 10% frame width, excluding side-held spears/staves!)
  // Allow up to 4% downward snap through empty headroom air, and 2.5% upward snap across contiguous solid head rows.
  const topDownWin = Math.max(3, Math.round(h * 0.045))
  const topUpWin = Math.max(2, Math.round(h * 0.025))
  const headX0 = Math.max(totalBBox.minX, Math.floor(pivotX - w * 0.1))
  const headX1 = Math.min(totalBBox.maxX, Math.ceil(pivotX + w * 0.1))
  const maxHeadRun = (y: number): number => {
    if (y < 0 || y >= h) return 0
    const rowOff = y * w
    let best = 0
    let cur = 0
    for (let x = headX0; x <= headX1; x++) {
      if (data[(rowOff + x) * 4 + 3] >= alphaThreshold) {
        cur++
        if (cur > best) best = cur
      } else {
        cur = 0
      }
    }
    return best
  }
  const minHeadRun = Math.max(3, Math.round(w * 0.03))
  let snappedTop = rawTop
  if (maxHeadRun(rawTop) < minHeadRun) {
    // AI left slight empty headroom above crown -> walk downward inside tight central corridor to true crown edge
    const hi = Math.min(snappedBottom - 4, rawTop + topDownWin)
    for (let y = rawTop + 1; y <= hi; y++) {
      if (maxHeadRun(y) >= minHeadRun) {
        snappedTop = y
        break
      }
    }
  } else {
    // AI landed slightly inside top of hair -> walk upward ONLY across contiguous solid rows
    const lo = Math.max(totalBBox.minY, rawTop - topUpWin)
    let cur = rawTop
    for (let y = rawTop - 1; y >= lo; y--) {
      if (maxHeadRun(y) >= minHeadRun) {
        cur = y
      } else {
        break
      }
    }
    snappedTop = cur
  }

  // Guard: never allow local edge snapping to alter AI height by more than ±8%
  const snappedH = snappedBottom - snappedTop + 1
  if (snappedH < 4 || Math.abs(snappedH - rawHeight) > rawHeight * 0.085) {
    snappedTop = rawTop
    snappedBottom = Math.min(h - 1, Math.max(rawTop + 4, snappedBottom))
  }

  const finalBodyH = Math.max(4, snappedBottom - snappedTop + 1)
  return {
    totalBBox,
    coreMinY: snappedTop,
    coreMaxY: snappedBottom,
    bodyHeight: finalBodyH,
    headClearance: Math.max(0, snappedTop - totalBBox.minY),
    pivotX,
  }
}

/**
 * Full batch true-pixel pipeline across a collection of raw frames:
 * chroma removal + AA fringe peel -> optional per-direction anchor color matching ->
 * per-direction core body-height normalization -> logical grid quantization & foot lock ->
 * optional global palette lock -> optional crisp 1px outline.
 *
 * Passing `groupIds` (e.g. direction name per frame) normalizes EACH direction's median core
 * body height to the exact same target height while preserving intra-direction walk bob!
 */
// WeakMap keyed by raw PixelBuffer so evicted/unreferenced frames are GC'd automatically with zero retention.
// Downstream steps in processSpriteBatch never mutate `matted` frames, so size/align/brightness
// switches skip expensive 512/768px chroma BFS + fringe peeling in 0ms without pinning freed buffers.
const chromaMatteCache = new WeakMap<PixelBuffer, { key: string; matted: PixelBuffer }>()

function setChromaMatteCache(frame: PixelBuffer, key: string, matted: PixelBuffer): void {
  chromaMatteCache.set(frame, { key, matted })
}

export function processSpriteBatch(
  rawFrames: PixelBuffer[],
  config: PixelProcessConfig,
  groupIds?: string[],
  opts?: {
    actionPreserveVerticalArc?: boolean
    /**
     * Absolute head-to-foot body height lock in output pixels (Single Source of Truth from WorldMetrics).
     * Guarantees Master, 8-Dir Anchors, Walk, Idle, Attack, Jump, and custom actions share identical character height.
     */
    fixedTargetBodyPx?: number
    /**
     * Optional static reference anchor per groupId (e.g. NB3 8-direction anchors) used to eliminate
     * Omni MP4 video desaturation/color drift relative to native transparent PNG art for directions enabled in `matchAnchorColorDirs`.
     */
    referenceAnchorsByGroup?: Partial<Record<string, PixelBuffer>>
    /**
     * Optional persisted AI vision or manual ruler calibrations keyed by `groupId` (e.g. `'S'`, `'W'`, `'__all__'`).
     * Takes top priority over heuristic `measureCoreBodySpan` so tall weapons, wizard hats, wings, capes,
     * quadrupeds, slimes, and bosses all normalize identically with zero species-specific hacks!
     */
    calibrationsByGroup?: Partial<Record<string, SpriteCalibrationAnchor>>
    /**
     * Optional true recorded chroma backdrop per group (`#00FF00` / `#FF00FF` / `#00FFFF` / `'transparent'`).
     * Used when `config.chromaHex === 'auto'` so mixed-history Takes (green Omni + magenta Omni + transparent NB3)
     * NEVER key out the wrong backdrop color! Verified against actual border pixels to guard against stale metadata.
     */
    chromaHexByGroup?: Partial<Record<string, AssetChromaSource>>
  }
): { frames: PixelBuffer[]; palette: string[]; scaleClamped?: boolean } {
  const isHdSmooth = config.outputMode === 'hd_smooth'

  // 1. Chroma key removal (skipped automatically when user turned off or asset already has native RGBA alpha from Nano Banana 3!)
  // Downstream measurement & resampling are strictly read-only, so bounded FIFO caching is 100% safe.
  const matted = rawFrames.map((frame, i) => {
    if (!config.removeBackground) return frame
    if (hasNativeTransparentBorder(frame)) return frame
    const gid = groupIds?.[i] ?? '__all__'
    let effectiveChroma: string | 'auto' = config.chromaHex
    if (effectiveChroma === 'auto') {
      const recorded = opts?.chromaHexByGroup?.[gid]
      if (recorded === 'transparent') return frame
      if (recorded) {
        const border = detectBorderChromaStats(frame)
        const recRgb = hexToRgb(recorded)
        // Trust recorded chroma hint when border pixels agree; otherwise let removeChromaBackground auto-detect from border!
        effectiveChroma =
          colorDist(border.rgb.r, border.rgb.g, border.rgb.b, recRgb.r, recRgb.g, recRgb.b) <= 115
            ? recorded
            : 'auto'
      }
    }
    const matteKey = `${effectiveChroma}|${config.chromaTolerance}|${config.despillStrength}|${isHdSmooth ? 1 : 0}`
    const cached = chromaMatteCache.get(frame)
    if (cached && cached.key === matteKey) return cached.matted
    const result = removeChromaBackground(
      frame,
      effectiveChroma,
      config.chromaTolerance,
      config.despillStrength,
      { softEdge: isHdSmooth }
    )
    setChromaMatteCache(frame, matteKey, result)
    return result
  })

  // Resolve effective vertical alignment mode:
  // 'preserve_arc' keeps true off-ground jump/flight height relative to each group's lowest ground baseline;
  // 'lock_feet' anchors every frame's boots tightly onto the bottom floor baseline (ideal for walk/run or engine-driven jump).
  const modeSetting = config.verticalAlignMode ?? 'auto'
  const preserveVerticalArc =
    config.alignFeetBaseline &&
    (modeSetting === 'preserve_arc' ||
      (modeSetting === 'auto' && Boolean(opts?.actionPreserveVerticalArc)))

  // 2. Measure core head-to-foot body span per frame:
  //    Priority 1/2: persisted manual or AI visual calibration (`opts.calibrationsByGroup`) snapped to local pixel edges;
  //    Priority 3: deterministic `measureCoreBodySpan` heuristic fallback (offline / uncalibrated).
  const groupCalMap = new Map<string, SnappedCalibrationSpan>()
  if (opts?.calibrationsByGroup) {
    const groupIndices = new Map<string, number[]>()
    for (let i = 0; i < matted.length; i++) {
      const gid = groupIds?.[i] ?? '__all__'
      const list = groupIndices.get(gid)
      if (list) list.push(i)
      else groupIndices.set(gid, [i])
    }
    for (const [gid, indices] of groupIndices.entries()) {
      const cal = opts.calibrationsByGroup[gid]
      if (!cal) continue
      const groupBufs = indices.map((idx) => matted[idx])
      const baseLocalIdx = pickCalibrationBaselineFrameIndex(groupBufs)
      const snapped = snapCalibrationToPixels(groupBufs[baseLocalIdx], cal)
      if (snapped) groupCalMap.set(gid, snapped)
    }
  }

  const spans = matted.map((frame, i) => {
    const gid = groupIds?.[i] ?? '__all__'
    const calSpan = groupCalMap.get(gid)
    if (calSpan) {
      const totalBBox = getOpaqueBBox(frame)
      if (!totalBBox) return null
      // Preserve each frame's true `totalBBox` for union clamping while locking anatomical core height/ground to the calibrated baseline
      if (modeSetting === 'lock_feet' && matted.length > 1) {
        const dyn = measureCoreBodySpan(frame)
        return {
          totalBBox,
          coreMinY: calSpan.coreMinY,
          coreMaxY: dyn ? dyn.coreMaxY : calSpan.coreMaxY,
          bodyHeight: calSpan.bodyHeight,
          headClearance: Math.max(0, calSpan.coreMinY - totalBBox.minY),
        }
      }
      return {
        totalBBox,
        coreMinY: calSpan.coreMinY,
        coreMaxY: calSpan.coreMaxY,
        bodyHeight: calSpan.bodyHeight,
        headClearance: Math.max(0, calSpan.coreMinY - totalBBox.minY),
      }
    }
    return measureCoreBodySpan(frame)
  })

  // Compute global headroom ratio above the head crown (for tall spears/hats) & max width ratio
  let maxHeadroomRatio = 0.06
  let maxBelowFootRatio = 0.02
  let maxWidthToBodyRatio = 0.65
  for (const sp of spans) {
    if (!sp || sp.bodyHeight <= 0) continue
    maxHeadroomRatio = Math.max(maxHeadroomRatio, Math.min(0.36, sp.headClearance / sp.bodyHeight))
    const belowFoot = Math.max(0, sp.totalBBox.maxY - sp.coreMaxY)
    maxBelowFootRatio = Math.max(maxBelowFootRatio, Math.min(0.12, belowFoot / sp.bodyHeight))
    maxWidthToBodyRatio = Math.max(maxWidthToBodyRatio, sp.totalBBox.width / sp.bodyHeight)
  }

  const usableH = Math.max(8, config.targetSize - config.footMarginPx - 2)
  const usableW = Math.max(8, config.targetSize - 2)
  const hasFixedBodyLock = Boolean(opts?.fixedTargetBodyPx && opts.fixedTargetBodyPx > 0)
  const dynamicTargetBodyPx = Math.min(
    usableH / (1 + maxHeadroomRatio + maxBelowFootRatio),
    usableW / Math.max(0.5, maxWidthToBodyRatio)
  )
  const targetBodyPx = hasFixedBodyLock
    ? Math.min(usableH, Math.max(8, opts!.fixedTargetBodyPx!))
    : dynamicTargetBodyPx

  // Compute per-direction camera registration & union bounds so locked-off AI videos
  // preserve exact pixel stability on stationary feet/body instead of counter-sliding when capes or weapons move!
  const frameAnchorXs = matted.map((frame, i) => {
    const gid = groupIds?.[i] ?? '__all__'
    const calSpan = groupCalMap.get(gid)
    if (calSpan) return calSpan.pivotX
    const sp = spans[i]
    return sp ? measureCoreAnchorX(frame, sp) : frame.width / 2
  })

  interface GroupStats {
    bodyHeights: number[]
    anchorXs: number[]
    coreMaxYs: number[]
    minX: number
    maxX: number
    minY: number
    maxY: number
    srcW: number
    srcH: number
    sameDims: boolean
  }
  const groupStatsMap = new Map<string, GroupStats>()
  spans.forEach((sp, i) => {
    if (!sp) return
    const gid = groupIds?.[i] ?? '__all__'
    const f = matted[i]
    const b = sp.totalBBox
    const ax = frameAnchorXs[i]
    const existing = groupStatsMap.get(gid)
    if (!existing) {
      groupStatsMap.set(gid, {
        bodyHeights: [sp.bodyHeight],
        anchorXs: [ax],
        coreMaxYs: [sp.coreMaxY],
        minX: b.minX,
        maxX: b.maxX,
        minY: b.minY,
        maxY: b.maxY,
        srcW: f.width,
        srcH: f.height,
        sameDims: true,
      })
    } else {
      existing.bodyHeights.push(sp.bodyHeight)
      existing.anchorXs.push(ax)
      existing.coreMaxYs.push(sp.coreMaxY)
      if (b.minX < existing.minX) existing.minX = b.minX
      if (b.maxX > existing.maxX) existing.maxX = b.maxX
      if (b.minY < existing.minY) existing.minY = b.minY
      if (b.maxY > existing.maxY) existing.maxY = b.maxY
      if (f.width !== existing.srcW || f.height !== existing.srcH) existing.sameDims = false
    }
  })

  // For preserve_arc, compute tightest body scale so even the highest jump apex fits cleanly inside usableH!
  let sharedArcScaleCap = Infinity
  if (preserveVerticalArc) {
    for (const st of groupStatsMap.values()) {
      const groundY = Math.max(...st.coreMaxYs)
      const envH = Math.max(1, groundY - st.minY + 1)
      const cap = usableH / envH
      if (cap < sharedArcScaleCap) sharedArcScaleCap = cap
    }
  }

  let scaleClamped = false
  const safeBound = config.targetSize - (isHdSmooth ? 4 : 2)
  const edgePad = isHdSmooth ? 2 : 1
  const bottomMarginEff = Math.max(0, Math.min(Math.floor(config.targetSize / 4), config.footMarginPx))
  const targetFootY = config.targetSize - bottomMarginEff

  interface GroupTransform {
    scale: number
    useSharedX: boolean
    sharedAnchorX: number
    useSharedY: boolean
    sharedAnchorY: number
    groundMaxY: number
  }
  const groupTransformMap = new Map<string, GroupTransform>()

  for (const [gid, st] of groupStatsMap.entries()) {
    const sortedH = [...st.bodyHeights].sort((a, b) => a - b)
    const medianBodyH = sortedH[Math.floor(sortedH.length / 2)] || 1
    let scale = targetBodyPx / medianBodyH
    if (preserveVerticalArc && Number.isFinite(sharedArcScaleCap) && sharedArcScaleCap < scale) {
      scale = sharedArcScaleCap
      scaleClamped = true
    }

    const sortedX = [...st.anchorXs].sort((a, b) => a - b)
    const medianAnchorX = sortedX[Math.floor(sortedX.length / 2)] || st.srcW / 2
    const spreadX = sortedX[sortedX.length - 1] - sortedX[0]
    const useSharedX = st.sameDims && st.anchorXs.length >= 2 && spreadX <= st.srcW * 0.12

    const groundMaxY = Math.max(...st.coreMaxYs)
    const minCoreMaxY = Math.min(...st.coreMaxYs)
    const spreadY = groundMaxY - minCoreMaxY
    // Lock camera vertical ground plane across locked-off video strips (idle / walk / attack / jump)
    // unless user explicitly selected per-frame `lock_feet` or video exhibits heavy vertical drift (>12% bodyH)
    const useSharedY =
      config.alignFeetBaseline &&
      modeSetting !== 'lock_feet' &&
      (preserveVerticalArc || (useSharedX && spreadY <= medianBodyH * 0.12))

    // Cap scale once at group level when camera-locked so every frame shares identical scale (zero 1-frame size pops!)
    if (useSharedX) {
      const unionW = Math.max(1, st.maxX - st.minX + 1)
      const unionH = Math.max(1, st.maxY - st.minY + 1)
      const maxUnionScale = Math.min(safeBound / unionW, safeBound / unionH)
      if (scale > maxUnionScale * 1.001) {
        scale = maxUnionScale
        scaleClamped = true
      }
    }

    // Clamp shared horizontal pivot once so the entire group's union fits cleanly inside [edgePad .. targetSize - edgePad]
    const halfSafe = config.targetSize / 2 - edgePad
    const minValidAnchorX = st.maxX + 1 - halfSafe / Math.max(1e-5, scale)
    const maxValidAnchorX = st.minX + halfSafe / Math.max(1e-5, scale)
    const sharedAnchorX =
      minValidAnchorX <= maxValidAnchorX
        ? Math.max(minValidAnchorX, Math.min(maxValidAnchorX, medianAnchorX))
        : (st.minX + st.maxX + 1) / 2

    // Clamp shared vertical baseline once so neither tall spears at top nor hanging boots at bottom clip
    let sharedAnchorY = groundMaxY + 1
    if (useSharedY) {
      const minValidRefY = st.maxY + 1 - (config.targetSize - targetFootY) / Math.max(1e-5, scale)
      const maxValidRefY = st.minY + targetFootY / Math.max(1e-5, scale)
      if (minValidRefY <= maxValidRefY) {
        sharedAnchorY = Math.max(minValidRefY, Math.min(maxValidRefY, sharedAnchorY))
      } else {
        sharedAnchorY = (st.minY + st.maxY + 1) / 2 + (targetFootY - config.targetSize / 2) / Math.max(1e-5, scale)
      }
    }

    groupTransformMap.set(gid, {
      scale,
      useSharedX,
      sharedAnchorX,
      useSharedY,
      sharedAnchorY,
      groundMaxY,
    })
  }

  // 3. Resize & align:
  // - Non-pixel HD 2D mode (`hd_smooth`): smooth premultiplied-alpha Lanczos3 resampling in continuous camera space.
  // - Pixel art mode (`pixel`): crisp logical grid quantization in continuous camera space.
  let quantized = matted.map((frame, i) => {
    if (
      !isHdSmooth &&
      !config.quantizeToGrid &&
      frame.width === config.targetSize &&
      frame.height === config.targetSize
    ) {
      return frame === rawFrames[i] ? clonePixelBuffer(frame) : frame
    }
    const gid = groupIds?.[i] ?? '__all__'
    const gt = groupTransformMap.get(gid)
    const explicitScale = gt?.scale
    const sp = spans[i]
    let effectiveScale = explicitScale
    if (explicitScale && sp) {
      const maxFrameSafeScale = Math.min(
        safeBound / Math.max(sp.totalBBox.width, 1),
        safeBound / Math.max(sp.totalBBox.height, 1)
      )
      if (explicitScale > maxFrameSafeScale * 1.01) {
        scaleClamped = true
        effectiveScale = maxFrameSafeScale
      }
    }

    // Resolve horizontal & vertical camera anchor for this frame
    let anchorSrcX: number | undefined
    let anchorSrcY: number | undefined
    if (sp && gt && effectiveScale) {
      if (gt.useSharedX) {
        anchorSrcX = gt.sharedAnchorX
      } else {
        // Single-frame or unaligned batch: anchor to core body X clamped safely within canvas bounds
        const halfSafe = config.targetSize / 2 - edgePad
        const minAx = sp.totalBBox.maxX + 1 - halfSafe / Math.max(1e-5, effectiveScale)
        const maxAx = sp.totalBBox.minX + halfSafe / Math.max(1e-5, effectiveScale)
        anchorSrcX =
          minAx <= maxAx
            ? Math.max(minAx, Math.min(maxAx, frameAnchorXs[i]))
            : (sp.totalBBox.minX + sp.totalBBox.maxX + 1) / 2
      }

      if (config.alignFeetBaseline) {
        if (gt.useSharedY) {
          anchorSrcY = gt.sharedAnchorY
        } else {
          const lift = preserveVerticalArc ? Math.max(0, gt.groundMaxY - sp.coreMaxY) : 0
          let refY = sp.coreMaxY + 1 + lift
          const minRefY = sp.totalBBox.maxY + 1 - (config.targetSize - targetFootY) / Math.max(1e-5, effectiveScale)
          const maxRefY = sp.totalBBox.minY + targetFootY / Math.max(1e-5, effectiveScale)
          if (minRefY <= maxRefY) {
            refY = Math.max(minRefY, Math.min(maxRefY, refY))
          }
          anchorSrcY = refY
        }
      }
    }

    const verticalLiftSrcPx =
      preserveVerticalArc && sp && gt ? Math.max(0, gt.groundMaxY - sp.coreMaxY) : 0
    if (isHdSmooth) {
      return resizeAndAlignSmoothFrame(frame, {
        targetSize: config.targetSize,
        alignFeetBaseline: config.alignFeetBaseline,
        footMarginPx: config.footMarginPx,
        explicitScale: effectiveScale,
        coreSpan: sp,
        verticalLiftSrcPx,
        anchorSrcX,
        anchorSrcY,
      })
    }
    return quantizeAndAlignFrame(frame, {
      targetSize: config.targetSize,
      sampleMethod: config.sampleMethod,
      alignFeetBaseline: config.alignFeetBaseline,
      footMarginPx: config.footMarginPx,
      explicitScale: effectiveScale,
      coreSpan: sp,
      verticalLiftSrcPx,
      anchorSrcX,
      anchorSrcY,
    })
  })

  // 3b. Optional per-direction hue-locked luminance matching ($0 local scalar brightness gain, OFF by default):
  // Only runs on directions explicitly checked in `config.matchAnchorColorDirs[dir]`.
  const enabledDirs = config.matchAnchorColorDirs
  if (enabledDirs && opts?.referenceAnchorsByGroup) {
    const refs = opts.referenceAnchorsByGroup
    const groupIndices = new Map<string, number[]>()
    for (let i = 0; i < quantized.length; i++) {
      const gid = groupIds?.[i] ?? '__all__'
      if (!enabledDirs[gid as Direction8]) continue
      const list = groupIndices.get(gid)
      if (list) list.push(i)
      else groupIndices.set(gid, [i])
    }
    for (const [gid, indices] of groupIndices.entries()) {
      const refAnchor = refs[gid] || refs.S
      if (!refAnchor) continue
      const groupBufs = indices.map((idx) => quantized[idx])
      const harmonized = matchGroupFramesToAnchorColor(groupBufs, refAnchor)
      indices.forEach((flatIdx, k) => {
        quantized[flatIdx] = harmonized[k]
      })
    }
  }

  // 4. Optional shared global palette lock across every direction & frame (pixel mode only)
  let palette: string[] = []
  if (!isHdSmooth && config.lockGlobalPalette) {
    const res = quantizeGlobalPalette(quantized, config.maxColors)
    quantized = res.frames
    palette = res.palette
  } else if (isHdSmooth) {
    // Full-color anti-aliased HD sprites have 100k+ unique 24-bit colors; sample up to 4 frames at stride 4
    // to extract representative swatches in <1ms instead of hashing 4M+ pixels into hex strings (550ms+!).
    palette = extractUniquePalette(quantized.slice(0, 4), 32, 4)
  } else {
    palette = extractUniquePalette(quantized, 32)
  }

  // 5. Optional 1px pixel-art silhouette outline (pixel mode only)
  if (!isHdSmooth && config.addOutline) {
    quantized = quantized.map((f) => applyPixelOutline(f, config.outlineColor))
  }

  return { frames: quantized, palette, scaleClamped }
}

export function hasNativeTransparentBorder(buf: PixelBuffer): boolean {
  const { width: w, height: h, data } = buf
  let borderSamples = 0
  let transparentSamples = 0
  const check = (x: number, y: number) => {
    borderSamples++
    if (data[(y * w + x) * 4 + 3] < 20) transparentSamples++
  }
  const stepX = Math.max(1, Math.floor(w / 16))
  const stepY = Math.max(1, Math.floor(h / 16))
  for (let x = 0; x < w; x += stepX) {
    check(x, 0)
    check(x, h - 1)
  }
  for (let y = 0; y < h; y += stepY) {
    check(0, y)
    check(w - 1, y)
  }
  return borderSamples > 0 && transparentSamples / borderSamples > 0.5
}

export function extractUniquePalette(
  frames: PixelBuffer[],
  limit = 32,
  pixelStride = 1
): string[] {
  const counts = new Map<number, number>()
  const step = Math.max(1, pixelStride) * 4
  for (const frame of frames) {
    const d = frame.data
    for (let i = 0; i < d.length; i += step) {
      if (d[i + 3] < 128) continue
      const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key]) => rgbToHex((key >> 16) & 255, (key >> 8) & 255, key & 255))
}

/**
 * Automatically select the single peak action/VFX frame index inside a PixelBuffer sequence (`0..n-1`).
 * Works identically on raw green/magenta-screen strips and already-matted transparent frames.
 */
export function pickActionPeakFrameIndexFromBuffers(
  frames: readonly PixelBuffer[],
  chromaHex?: string
): number {
  const n = frames.length
  if (n <= 1) return 0
  if (n === 2) return 1

  const grid = 48
  const fallbackBg = chromaHex ? hexToRgb(chromaHex) : null

  const buildDesc = (buf: PixelBuffer) => {
    const transparent = hasNativeTransparentBorder(buf)
    const cw = buf.width
    const ch = buf.height
    const cIdx = (Math.min(4, ch - 1) * cw + Math.min(4, cw - 1)) * 4
    const bgR = transparent ? 0 : buf.data[cIdx + 3] >= 128 ? buf.data[cIdx] : (fallbackBg?.r ?? 0)
    const bgG = transparent ? 0 : buf.data[cIdx + 3] >= 128 ? buf.data[cIdx + 1] : (fallbackBg?.g ?? 255)
    const bgB = transparent ? 0 : buf.data[cIdx + 3] >= 128 ? buf.data[cIdx + 2] : (fallbackBg?.b ?? 0)
    const mask = new Uint8Array(grid * grid)
    const rgb = new Uint8Array(grid * grid * 3)
    let fgCount = 0

    for (let y = 0; y < grid; y++) {
      const sy = Math.min(ch - 1, Math.floor(((y + 0.5) * ch) / grid))
      for (let x = 0; x < grid; x++) {
        const sx = Math.min(cw - 1, Math.floor(((x + 0.5) * cw) / grid))
        const sp = (sy * cw + sx) * 4
        const a = buf.data[sp + 3]
        if (a < 40) continue
        const r = buf.data[sp]
        const g = buf.data[sp + 1]
        const b = buf.data[sp + 2]
        if (!transparent && Math.hypot(r - bgR, g - bgG, b - bgB) <= 74) continue
        const idx = y * grid + x
        mask[idx] = 1
        rgb[idx * 3] = r
        rgb[idx * 3 + 1] = g
        rgb[idx * 3 + 2] = b
        fgCount++
      }
    }
    return { mask, rgb, fgCount }
  }

  const descs = frames.map(buildDesc)
  const base = descs[0]
  const baseFg = Math.max(1, base.fgCount)
  const start = 1
  const end = n >= 4 ? n - 2 : n - 1
  let bestIdx = Math.min(end, Math.floor(n / 2))
  let bestScore = -Infinity

  for (let i = start; i <= end; i++) {
    const cur = descs[i]
    let diff = 0
    let union = 0
    for (let k = 0; k < base.mask.length; k++) {
      const ma = base.mask[k]
      const mb = cur.mask[k]
      if (!ma && !mb) continue
      union++
      if (ma !== mb) {
        diff += 1
      } else {
        const p = k * 3
        const cDiff =
          (Math.abs(base.rgb[p] - cur.rgb[p]) +
            Math.abs(base.rgb[p + 1] - cur.rgb[p + 1]) +
            Math.abs(base.rgb[p + 2] - cur.rgb[p + 2])) /
          765
        diff += Math.min(1, cDiff * 1.4)
      }
    }
    const poseDist = union > 0 ? diff / union : 0
    const areaGrowth = Math.max(0, cur.fgCount / baseFg - 1)
    const score = poseDist * 0.65 + Math.min(1.5, areaGrowth) * 0.35
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }

  return bestIdx
}

// ============================================================================
// Step 5: Exact 2D EDT Pigment Bleed + Anti-Halo Fringe Cleanup + Telea Inpaint
// ============================================================================

export interface EdtResult {
  distSq: Float32Array
  nnX: Int32Array
  nnY: Int32Array
}

/**
 * 1D squared Euclidean Distance Transform via Felzenszwalb-Huttenlocher parabolic lower envelope (O(N)).
 * Tracks the exact source coordinate `srcIdx` that achieved the minimum squared distance.
 */
function edt1D(
  f: Float32Array,
  n: number,
  dOut: Float32Array,
  argOut: Int32Array,
  v: Int32Array,
  z: Float32Array
): void {
  let k = 0
  v[0] = 0
  z[0] = -Infinity
  z[1] = Infinity
  for (let q = 1; q < n; q++) {
    const fq = f[q]
    if (fq >= 1e18) continue
    let s = ((fq + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    while (s <= z[k]) {
      k--
      if (k < 0) break
      s = ((fq + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    const vk = v[k]
    const dq = q - vk
    dOut[q] = dq * dq + f[vk]
    argOut[q] = vk
  }
}

/**
 * Exact O(W * H) 2D Euclidean Distance Transform to nearest non-zero mask pixel,
 * returning squared distances and exact `(nnX, nnY)` nearest feature coordinates.
 */
export function edtToNonZero(mask: Uint8Array, w: number, h: number): EdtResult {
  const n = w * h
  const INF = 1e19
  const distSq = new Float32Array(n)
  const nnX = new Int32Array(n)
  const nnY = new Int32Array(n)

  const colF = new Float32Array(h)
  const colD = new Float32Array(h)
  const colArg = new Int32Array(h)
  const colV = new Int32Array(h)
  const colZ = new Float32Array(h + 1)

  const midDist = new Float32Array(n)
  const midY = new Int32Array(n)

  let anySolid = false
  for (let x = 0; x < w; x++) {
    let colHas = false
    for (let y = 0; y < h; y++) {
      if (mask[y * w + x]) {
        colF[y] = 0
        colHas = true
        anySolid = true
      } else {
        colF[y] = INF
      }
    }
    if (!colHas) {
      for (let y = 0; y < h; y++) {
        midDist[y * w + x] = INF
        midY[y * w + x] = y
      }
    } else {
      edt1D(colF, h, colD, colArg, colV, colZ)
      for (let y = 0; y < h; y++) {
        midDist[y * w + x] = colD[y]
        midY[y * w + x] = colArg[y]
      }
    }
  }

  if (!anySolid) {
    distSq.fill(INF)
    return { distSq, nnX, nnY }
  }

  const rowF = new Float32Array(w)
  const rowD = new Float32Array(w)
  const rowArg = new Int32Array(w)
  const rowV = new Int32Array(w)
  const rowZ = new Float32Array(w + 1)

  for (let y = 0; y < h; y++) {
    const rowOff = y * w
    for (let x = 0; x < w; x++) {
      rowF[x] = midDist[rowOff + x]
    }
    edt1D(rowF, w, rowD, rowArg, rowV, rowZ)
    for (let x = 0; x < w; x++) {
      const idx = rowOff + x
      const sx = rowArg[x]
      distSq[idx] = rowD[x]
      nnX[idx] = sx
      nnY[idx] = midY[rowOff + sx]
    }
  }

  return { distSq, nnX, nnY }
}

/**
 * Pure-TS EDT Transparent RGB Pigment Bleed (`bleed_rgba`):
 * Copies RGB from the nearest opaque pixel (`alpha > alphaThresh`) into every transparent/semi-transparent
 * pixel while preserving the exact alpha channel, eliminating GPU bilinear black/white mipmap halos
 * around HD-2D sprites, scene layers, and UI frames.
 */
export function bleedRgbaTransparentPixels(buf: PixelBuffer, alphaThresh = 16): PixelBuffer {
  const { width: w, height: h, data } = buf
  const n = w * h
  const out = clonePixelBuffer(buf)
  const solid = new Uint8Array(n)
  let solidCount = 0
  for (let i = 0; i < n; i++) {
    if (data[i * 4 + 3] > alphaThresh) {
      solid[i] = 1
      solidCount++
    }
  }
  if (solidCount === 0 || solidCount === n) return out

  const { nnX, nnY } = edtToNonZero(solid, w, h)
  for (let i = 0; i < n; i++) {
    const dp = i * 4
    if (data[dp + 3] <= alphaThresh) {
      const sp = (nnY[i] * w + nnX[i]) * 4
      out.data[dp] = data[sp]
      out.data[dp + 1] = data[sp + 1]
      out.data[dp + 2] = data[sp + 2]
    }
  }
  return out
}

/**
 * Clean faint alpha fringe dust (`<= alphaCut`) and decontaminate semi-transparent anti-aliased
 * border RGB by bleeding pure interior pigment (`>= coreAlpha`) outward via exact EDT.
 */
export function cleanFringeBleed(
  buf: PixelBuffer,
  alphaCut = 10,
  coreAlpha = 180
): PixelBuffer {
  const out = clonePixelBuffer(buf)
  const { width: w, height: h, data } = out
  const n = w * h
  const core = new Uint8Array(n)
  let coreCount = 0
  for (let i = 0; i < n; i++) {
    const o = i * 4
    if (data[o + 3] <= alphaCut) {
      data[o] = 0
      data[o + 1] = 0
      data[o + 2] = 0
      data[o + 3] = 0
    } else if (data[o + 3] >= coreAlpha) {
      core[i] = 1
      coreCount++
    }
  }
  if (coreCount === 0) return out
  const { nnX, nnY } = edtToNonZero(core, w, h)
  for (let i = 0; i < n; i++) {
    const dp = i * 4
    const a = data[dp + 3]
    if (a < coreAlpha) {
      const sp = (nnY[i] * w + nnX[i]) * 4
      data[dp] = data[sp]
      data[dp + 1] = data[sp + 1]
      data[dp + 2] = data[sp + 2]
    }
  }
  return out
}

function solveEikonal(t1: number, t2: number): number {
  const INF = 1e9
  if (t1 >= INF && t2 >= INF) return INF
  if (t1 >= INF) return t2 + 1
  if (t2 >= INF) return t1 + 1
  const diff = Math.abs(t1 - t2)
  if (diff >= 1) {
    return Math.min(t1, t2) + 1
  }
  return 0.5 * (t1 + t2 + Math.sqrt(2 - diff * diff))
}

/**
 * Pure-TS Fast Marching Telea Inpaint (matching OpenCV `INPAINT_TELEA` & `live2d-forge/packages/cv/src/inpaint.pion`).
 * Smoothly reconstructs masked small holes/artifacts (`mask[idx] !== 0`) from surrounding known opaque pixels
 * at $0 directly in the browser or Node!
 */
export function inpaintTelea(
  buf: PixelBuffer,
  mask: Uint8Array,
  radius = 4
): PixelBuffer {
  const { width: w, height: h } = buf
  const n = w * h
  const rad = Math.max(1, Math.round(radius))
  const out = clonePixelBuffer(buf)
  const INF = 1e9

  // flag: 0 = KNOWN, 1 = BAND, 2 = INSIDE
  const flag = new Uint8Array(n)
  const dist = new Float64Array(n)
  const heapKeys: number[] = []
  const heapIdxs: number[] = []

  const heapPush = (key: number, idx: number) => {
    heapKeys.push(key)
    heapIdxs.push(idx)
    let i = heapKeys.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (heapKeys[p] <= heapKeys[i]) break
      const tk = heapKeys[p]
      const ti = heapIdxs[p]
      heapKeys[p] = heapKeys[i]
      heapIdxs[p] = heapIdxs[i]
      heapKeys[i] = tk
      heapIdxs[i] = ti
      i = p
    }
  }

  const heapPop = (): number => {
    const top = heapIdxs[0]
    const lastK = heapKeys.pop()!
    const lastI = heapIdxs.pop()!
    const len = heapKeys.length
    if (len > 0) {
      heapKeys[0] = lastK
      heapIdxs[0] = lastI
      let i = 0
      while (true) {
        const l = i * 2 + 1
        const r = l + 1
        let best = i
        if (l < len && heapKeys[l] < heapKeys[best]) best = l
        if (r < len && heapKeys[r] < heapKeys[best]) best = r
        if (best === i) break
        const tk = heapKeys[i]
        const ti = heapIdxs[i]
        heapKeys[i] = heapKeys[best]
        heapIdxs[i] = heapIdxs[best]
        heapKeys[best] = tk
        heapIdxs[best] = ti
        i = best
      }
    }
    return top
  }

  for (let i = 0; i < n; i++) {
    if (mask[i]) {
      flag[i] = 2
      dist[i] = INF
    }
  }

  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const idx = row + x
      if (flag[idx] !== 2) continue
      const adj =
        (x > 0 && flag[idx - 1] === 0) ||
        (x + 1 < w && flag[idx + 1] === 0) ||
        (y > 0 && flag[idx - w] === 0) ||
        (y + 1 < h && flag[idx + w] === 0)
      if (adj) {
        flag[idx] = 1
        dist[idx] = 0
        heapPush(0, idx)
      }
    }
  }

  const r2 = rad * rad
  while (heapIdxs.length > 0) {
    const idx = heapPop()
    if (flag[idx] === 0) continue
    flag[idx] = 0
    const cx = idx % w
    const cy = (idx - cx) / w

    const gx =
      cx > 0 && cx + 1 < w && flag[idx - 1] === 0 && flag[idx + 1] === 0
        ? (dist[idx + 1] - dist[idx - 1]) * 0.5
        : cx > 0 && flag[idx - 1] === 0
          ? dist[idx] - dist[idx - 1]
          : cx + 1 < w && flag[idx + 1] === 0
            ? dist[idx + 1] - dist[idx]
            : 0

    const gy =
      cy > 0 && cy + 1 < h && flag[idx - w] === 0 && flag[idx + w] === 0
        ? (dist[idx + w] - dist[idx - w]) * 0.5
        : cy > 0 && flag[idx - w] === 0
          ? dist[idx] - dist[idx - w]
          : cy + 1 < h && flag[idx + w] === 0
            ? dist[idx + w] - dist[idx]
            : 0

    let sr = 0
    let sg = 0
    let sb = 0
    let sa = 0
    let sw = 0
    const y0 = Math.max(0, cy - rad)
    const y1 = Math.min(h - 1, cy + rad)
    const x0 = Math.max(0, cx - rad)
    const x1 = Math.min(w - 1, cx + rad)

    for (let ny = y0; ny <= y1; ny++) {
      const dy = cy - ny
      const nrow = ny * w
      for (let nx = x0; nx <= x1; nx++) {
        const nidx = nrow + nx
        if (flag[nidx] === 0 && nidx !== idx) {
          const dx = cx - nx
          const d2 = dx * dx + dy * dy
          if (d2 <= r2) {
            const d = Math.sqrt(d2)
            const dir = Math.abs(dx * gx + dy * gy) / d
            const wDir = dir > 1e-6 ? dir : 1e-6
            const wDst = 1 / (d2 + 1e-6)
            const wLev = 1 / (1 + Math.abs(dist[idx] - dist[nidx]))
            const wt = wDir * wDst * wLev
            const sp = nidx * 4
            const na = out.data[sp + 3]
            if (na > 8) {
              sr += out.data[sp] * wt
              sg += out.data[sp + 1] * wt
              sb += out.data[sp + 2] * wt
              sa += na * wt
              sw += wt
            }
          }
        }
      }
    }

    if (sw > 0) {
      const dp = idx * 4
      out.data[dp] = Math.min(255, Math.max(0, Math.round(sr / sw)))
      out.data[dp + 1] = Math.min(255, Math.max(0, Math.round(sg / sw)))
      out.data[dp + 2] = Math.min(255, Math.max(0, Math.round(sb / sw)))
      out.data[dp + 3] = Math.min(255, Math.max(0, Math.round(sa / sw)))
    }

    const nxs = [cx - 1, cx + 1, cx, cx]
    const nys = [cy, cy, cy - 1, cy + 1]
    for (let k = 0; k < 4; k++) {
      const ux = nxs[k]
      const uy = nys[k]
      if (ux < 0 || ux >= w || uy < 0 || uy >= h) continue
      const uidx = uy * w + ux
      if (flag[uidx] === 0) continue
      const txL = ux > 0 && flag[uidx - 1] === 0 ? dist[uidx - 1] : INF
      const txR = ux + 1 < w && flag[uidx + 1] === 0 ? dist[uidx + 1] : INF
      const tyU = uy > 0 && flag[uidx - w] === 0 ? dist[uidx - w] : INF
      const tyD = uy + 1 < h && flag[uidx + w] === 0 ? dist[uidx + w] : INF
      const nt = solveEikonal(Math.min(txL, txR), Math.min(tyU, tyD))
      if (nt < dist[uidx]) {
        dist[uidx] = nt
        flag[uidx] = 1
        heapPush(nt, uidx)
      }
    }
  }

  return out
}
