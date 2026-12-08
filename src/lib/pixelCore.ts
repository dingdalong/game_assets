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

import type { PixelProcessConfig } from '@shared/types'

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

/** Sample corners and perimeter edges to determine background chroma color automatically */
export function detectBorderChroma(buf: PixelBuffer): RGB {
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

  if (samplesR.length === 0) return { r: 255, g: 0, b: 255 }
  samplesR.sort((a, b) => a - b)
  samplesG.sort((a, b) => a - b)
  samplesB.sort((a, b) => a - b)
  const mid = Math.floor(samplesR.length / 2)
  return { r: samplesR[mid], g: samplesG[mid], b: samplesB[mid] }
}

/**
 * Outer BFS Flood-Fill chroma key removal + interior enclosed chroma gap removal +
 * frontier chroma spill decontamination.
 */
export function removeChromaBackground(
  src: PixelBuffer,
  chromaHex: string | 'auto',
  tolerance: number,
  despillStrength: number
): PixelBuffer {
  const out = clonePixelBuffer(src)
  const { width: w, height: h, data } = out
  if (w === 0 || h === 0) return out

  const target = chromaHex === 'auto' ? detectBorderChroma(out) : hexToRgb(chromaHex)
  const tol = Math.max(8, tolerance)

  // Track pixels cleared as background
  const visited = new Uint8Array(w * h)
  const queue = new Int32Array(w * h)
  let qHead = 0
  let qTail = 0

  const isBgLike = (idx: number, strictFactor = 1.0): boolean => {
    const p = idx * 4
    if (data[p + 3] < 24) return true
    const d = colorDist(data[p], data[p + 1], data[p + 2], target.r, target.g, target.b)
    return d <= tol * strictFactor
  }

  const enqueueIfBg = (x: number, y: number) => {
    const idx = y * w + x
    if (visited[idx]) return
    if (isBgLike(idx, 1.05)) {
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
      if (!visited[n] && isBgLike(n, 1.0)) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
    if (x < w - 1) {
      const n = idx + 1
      if (!visited[n] && isBgLike(n, 1.0)) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
    if (y > 0) {
      const n = idx - w
      if (!visited[n] && isBgLike(n, 1.0)) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
    if (y < h - 1) {
      const n = idx + w
      if (!visited[n] && isBgLike(n, 1.0)) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
  }

  // Clean enclosed pure-chroma gaps (e.g., space between legs or under bent elbow)
  const innerTol = tol * 0.62
  for (let idx = 0; idx < w * h; idx++) {
    if (visited[idx]) continue
    const p = idx * 4
    if (data[p + 3] < 24) continue
    const d = colorDist(data[p], data[p + 1], data[p + 2], target.r, target.g, target.b)
    if (d <= innerTol) {
      data[p] = 0
      data[p + 1] = 0
      data[p + 2] = 0
      data[p + 3] = 0
      visited[idx] = 1
    }
  }

  // Frontier chroma despill & anti-halo cleanup (only touches pixels adjacent to transparent bg)
  const despill = Math.max(0, Math.min(1, despillStrength / 100))
  if (despill > 0) {
    const isMagenta = target.r > 180 && target.b > 180 && target.g < 90
    const isGreen = target.g > 180 && target.r < 90 && target.b < 90
    const isCyan = target.g > 180 && target.b > 180 && target.r < 90

    // Identify 2-ring border around cleared pixels
    const borderMask = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x
        if (data[idx * 4 + 3] === 0) continue
        let touchesBg = false
        for (let dy = -2; dy <= 2 && !touchesBg; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx
            const ny = y + dy
            if (nx >= 0 && ny >= 0 && nx < w && ny < h) {
              if (data[(ny * w + nx) * 4 + 3] === 0) {
                touchesBg = true
                break
              }
            }
          }
        }
        if (touchesBg) borderMask[idx] = 1
      }
    }

    for (let idx = 0; idx < w * h; idx++) {
      if (!borderMask[idx]) continue
      const p = idx * 4
      let r = data[p]
      let g = data[p + 1]
      let b = data[p + 2]

      // Remove semi-blended chroma halo fringe
      const d = colorDist(r, g, b, target.r, target.g, target.b)
      if (d <= tol * (1.0 + 0.45 * despill)) {
        data[p] = 0
        data[p + 1] = 0
        data[p + 2] = 0
        data[p + 3] = 0
        continue
      }

      // Suppress color bleed along hard edge
      if (isMagenta) {
        const rbMin = Math.min(r, b)
        if (rbMin > g + 24) {
          const excess = (rbMin - g) * despill * 0.75
          r = Math.max(0, Math.round(r - excess))
          b = Math.max(0, Math.round(b - excess))
        }
      } else if (isGreen) {
        const rbMax = Math.max(r, b)
        if (g > rbMax + 24) {
          g = Math.max(0, Math.round(g - (g - rbMax) * despill * 0.8))
        }
      } else if (isCyan) {
        const gbMin = Math.min(g, b)
        if (gbMin > r + 24) {
          const excess = (gbMin - r) * despill * 0.75
          g = Math.max(0, Math.round(g - excess))
          b = Math.max(0, Math.round(b - excess))
        }
      }

      data[p] = r
      data[p + 1] = g
      data[p + 2] = b
      data[p + 3] = 255
    }
  }

  // Remove isolated 1-2px noise dust speckles far from main character
  removeTinySpeckles(out, Math.max(2, Math.floor((w * h) / 40000)))
  return out
}

function removeTinySpeckles(buf: PixelBuffer, minArea: number): void {
  if (minArea <= 1) return
  const { width: w, height: h, data } = buf
  const n = w * h
  const seen = new Uint8Array(n)
  const stack: number[] = []
  const component: number[] = []

  for (let i = 0; i < n; i++) {
    if (seen[i] || data[i * 4 + 3] < 128) continue
    stack.length = 0
    component.length = 0
    stack.push(i)
    seen[i] = 1

    while (stack.length > 0) {
      const cur = stack.pop()!
      component.push(cur)
      const x = cur % w
      const y = (cur - x) / w
      const neighbors = [
        x > 0 ? cur - 1 : -1,
        x < w - 1 ? cur + 1 : -1,
        y > 0 ? cur - w : -1,
        y < h - 1 ? cur + w : -1,
      ]
      for (const nb of neighbors) {
        if (nb >= 0 && !seen[nb] && data[nb * 4 + 3] >= 128) {
          seen[nb] = 1
          stack.push(nb)
        }
      }
    }

    if (component.length < minArea) {
      for (const px of component) {
        const p = px * 4
        data[p] = 0
        data[p + 1] = 0
        data[p + 2] = 0
        data[p + 3] = 0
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

/**
 * Downsample a transparent sprite onto a crisp `targetSize x targetSize` logical pixel canvas
 * using majority/median/center cell sampling, uniform cross-frame scale, and bottom-center foot lock.
 */
export function quantizeAndAlignFrame(
  src: PixelBuffer,
  opts: {
    targetSize: number
    sampleMethod: 'majority' | 'median' | 'center'
    alignFeetBaseline: boolean
    footMarginPx: number
    /** Shared reference content height in source pixels to preserve uniform character height */
    sharedContentHeight?: number
  }
): PixelBuffer {
  const { targetSize, sampleMethod, alignFeetBaseline, footMarginPx, sharedContentHeight } = opts
  const out = createPixelBuffer(targetSize, targetSize)
  const bbox = getOpaqueBBox(src)
  if (!bbox) return out

  const topMargin = Math.max(2, Math.round(targetSize * 0.08))
  const bottomMargin = Math.max(0, Math.min(Math.floor(targetSize / 4), footMarginPx))
  const availH = Math.max(8, targetSize - topMargin - bottomMargin)
  const availW = Math.max(8, targetSize - 4)

  const refH = sharedContentHeight && sharedContentHeight > 0 ? sharedContentHeight : bbox.height
  const scaleFromH = availH / refH
  const scaleFromW = availW / Math.max(bbox.width, 1)
  const scale = Math.min(scaleFromH, scaleFromW)

  const dstW = Math.max(1, Math.round(bbox.width * scale))
  const dstH = Math.max(1, Math.round(bbox.height * scale))

  // Horizontal center of bbox maps to exact canvas center
  const dstStartX = Math.round((targetSize - dstW) / 2)
  // Bottom of bbox locks to foot baseline (or vertical center if alignFeetBaseline is off)
  const dstStartY = alignFeetBaseline
    ? targetSize - bottomMargin - dstH
    : Math.round((targetSize - dstH) / 2)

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

  let total = 0
  const rs: number[] = []
  const gs: number[] = []
  const bs: number[] = []
  const buckets = new Map<number, { count: number; sr: number; sg: number; sb: number }>()

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      total++
      const p = (y * w + x) * 4
      if (data[p + 3] < 128) continue
      const r = data[p]
      const g = data[p + 1]
      const b = data[p + 2]
      rs.push(r)
      gs.push(g)
      bs.push(b)

      if (method === 'majority') {
        // 5-bit quantized bucket for crisp dominant pixel color selection
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
        const cur = buckets.get(key)
        if (cur) {
          cur.count++
          cur.sr += r
          cur.sg += g
          cur.sb += b
        } else {
          buckets.set(key, { count: 1, sr: r, sg: g, sb: b })
        }
      }
    }
  }

  // Require >= 45% coverage to avoid bloated silhouettes while keeping crisp 1px outlines
  if (total === 0 || rs.length === 0 || rs.length < total * 0.42) return null

  if (method === 'majority') {
    let best: { count: number; sr: number; sg: number; sb: number } | null = null
    for (const entry of buckets.values()) {
      if (!best || entry.count > best.count) best = entry
    }
    if (!best) return null
    return {
      r: Math.round(best.sr / best.count),
      g: Math.round(best.sg / best.count),
      b: Math.round(best.sb / best.count),
    }
  }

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

  // Deterministic farthest-point seeding starting from the most frequent color
  uniqueColors.sort((a, b) => b.count - a.count)
  const centroids: RGB[] = [{ r: uniqueColors[0].r, g: uniqueColors[0].g, b: uniqueColors[0].b }]

  while (centroids.length < k) {
    let bestIdx = 0
    let bestScore = -1
    for (let i = 0; i < uniqueColors.length; i++) {
      const c = uniqueColors[i]
      let minDist = Infinity
      for (const ct of centroids) {
        const d = colorDist(c.r, c.g, c.b, ct.r, ct.g, ct.b)
        if (d < minDist) minDist = d
      }
      const score = minDist * Math.log2(c.count + 2)
      if (score > bestScore) {
        bestScore = score
        bestIdx = i
      }
    }
    const chosen = uniqueColors[bestIdx]
    centroids.push({ r: chosen.r, g: chosen.g, b: chosen.b })
  }

  // Weighted Lloyd K-means iterations (fast because we iterate over unique colors)
  for (let iter = 0; iter < 8; iter++) {
    const accR = new Float64Array(k)
    const accG = new Float64Array(k)
    const accB = new Float64Array(k)
    const accW = new Float64Array(k)

    for (const c of uniqueColors) {
      let bestC = 0
      let bestD = Infinity
      for (let j = 0; j < k; j++) {
        const d = colorDist(c.r, c.g, c.b, centroids[j].r, centroids[j].g, centroids[j].b)
        if (d < bestD) {
          bestD = d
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

/**
 * Full batch true-pixel pipeline across a collection of raw frames:
 * chroma removal -> uniform reference height detection -> logical grid quantization & foot lock ->
 * optional global palette lock -> optional crisp 1px pixel outline.
 */
export function processSpriteBatch(
  rawFrames: PixelBuffer[],
  config: PixelProcessConfig
): { frames: PixelBuffer[]; palette: string[] } {
  // 1. Chroma key removal (skipped if user turned off or asset is already transparent)
  const matted = rawFrames.map((frame) => {
    if (!config.removeBackground) return clonePixelBuffer(frame)
    // If image already has significant transparency (>25% transparent border), respect native alpha!
    if (hasNativeTransparentBorder(frame)) return clonePixelBuffer(frame)
    return removeChromaBackground(
      frame,
      config.chromaHex,
      config.chromaTolerance,
      config.despillStrength
    )
  })

  // 2. Compute shared reference character height (85th percentile across non-empty frames)
  const heights: number[] = []
  for (const frame of matted) {
    const bb = getOpaqueBBox(frame)
    if (bb) heights.push(bb.height)
  }
  heights.sort((a, b) => a - b)
  const sharedHeight =
    heights.length > 0 ? heights[Math.min(heights.length - 1, Math.floor(heights.length * 0.85))] : undefined

  // 3. Quantize to crisp logical pixel grid + align feet baseline
  let quantized = matted.map((frame) => {
    if (!config.quantizeToGrid && frame.width === config.targetSize && frame.height === config.targetSize) {
      return frame
    }
    return quantizeAndAlignFrame(frame, {
      targetSize: config.targetSize,
      sampleMethod: config.sampleMethod,
      alignFeetBaseline: config.alignFeetBaseline,
      footMarginPx: config.footMarginPx,
      sharedContentHeight: sharedHeight,
    })
  })

  // 4. Optional shared global palette lock across every direction & frame
  let palette: string[] = []
  if (config.lockGlobalPalette) {
    const res = quantizeGlobalPalette(quantized, config.maxColors)
    quantized = res.frames
    palette = res.palette
  } else {
    palette = extractUniquePalette(quantized, 32)
  }

  // 5. Optional 1px pixel-art silhouette outline
  if (config.addOutline) {
    quantized = quantized.map((f) => applyPixelOutline(f, config.outlineColor))
  }

  return { frames: quantized, palette }
}

function hasNativeTransparentBorder(buf: PixelBuffer): boolean {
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

export function extractUniquePalette(frames: PixelBuffer[], limit = 32): string[] {
  const counts = new Map<string, number>()
  for (const frame of frames) {
    const d = frame.data
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue
      const hex = rgbToHex(d[i], d[i + 1], d[i + 2])
      counts.set(hex, (counts.get(hex) ?? 0) + 1)
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([hex]) => hex)
}
