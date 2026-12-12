import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'
import { PNG } from 'pngjs'

const execFileAsync = promisify(execFile)
import {
  DIRECTION_ANGLES_EN,
  isCombatVfxAction,
  type ActionChoreographySpec,
  type ActionFramingProfile,
  type ActionType,
  type CharacterBible,
  type ChromaKeyColor,
  type Direction8,
  type IdleMotionPreset,
  type ModelSettings,
  type MotionAmplitudeTier,
  type MotionLoopMode,
  type MotionRenderStyle,
  type PerspectiveMode,
  type PixelArtStyle,
  type SourceRenderMode,
  type StylePack,
  type ActionFrameCount,
  type ActionStripResult,
} from '../../shared/types.js'
import { computeTemplateLoopCycles } from '../../shared/mannequinMesh.js'
import { estimateVideoCostUsd } from '../config.js'
import { getStylePromptText, summarizeStylePackCraftEn } from './promptBlocks.js'
import {
  callGemini,
  createGeminiClient,
  extractInteractionCostUsd,
  extractVideoFromInteraction,
  isGeminiCircuitOpenError,
  isGeminiQuotaOrCapacityError,
  parseDataUrl,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'
import { isAbortError } from '../jobs/jobContext.js'
import { invalidateCachedGeminiFile, uploadCachedVideoForGemini } from './geminiFiles.js'
import { getMotionEntry } from './motionLibrary.js'
import { ensureMotionTemplateMp4 } from './motionTemplates.js'
import { decodePngDataUrl } from './sceneLayerMetrics.js'
import { getChromaRgb } from './templateRenderer.js'

export interface CycleExtractionMeta {
  decodedFrames: number
  startIdx: number
  period: number
  selectedIndices: number[]
  seamError: number
  halfCycleDiff: number
  maxSilhouetteDrift?: number
}

export interface OmniActionStripResult extends ActionStripResult {
  videoDataUrl: string
  cycleMeta: CycleExtractionMeta
}

/**
 * Normalize outer chroma-key background pixels on an anchor PNG to exact solid `chromaHex`
 * before compositing into a 16:9 video canvas or multi-view reference strip.
 * Prevents two-tone box seams when AI turnaround sheets drift e.g. #FF00FF -> pastel #FF8CF8!
 */
function normalizeOuterChromaToSolid(src: PNG, chromaHex: ChromaKeyColor): PNG {
  const w = src.width
  const h = src.height
  const out = new PNG({ width: w, height: h })
  out.data.set(src.data)
  const bg = getChromaRgb(chromaHex)
  const isMagenta = chromaHex === '#FF00FF'
  const isGreen = chromaHex === '#00FF00'
  const isCyan = chromaHex === '#00FFFF'

  // Sample border median to catch shifted same-hue backdrops
  const rs: number[] = []
  const gs: number[] = []
  const bs: number[] = []
  const stepX = Math.max(1, Math.floor(w / 24))
  const stepY = Math.max(1, Math.floor(h / 24))
  const sample = (x: number, y: number) => {
    const p = (y * w + x) * 4
    if (out.data[p + 3] < 24) return
    rs.push(out.data[p])
    gs.push(out.data[p + 1])
    bs.push(out.data[p + 2])
  }
  for (let x = 0; x < w; x += stepX) {
    sample(x, 0)
    sample(x, h - 1)
  }
  for (let y = 0; y < h; y += stepY) {
    sample(0, y)
    sample(w - 1, y)
  }
  const sortedR = [...rs].sort((a, b) => a - b)
  const sortedG = [...gs].sort((a, b) => a - b)
  const sortedB = [...bs].sort((a, b) => a - b)
  const mid = Math.floor(sortedR.length / 2)
  const br = sortedR.length ? sortedR[mid] : bg.r
  const bgG = sortedG.length ? sortedG[mid] : bg.g
  const bb = sortedB.length ? sortedB[mid] : bg.b
  let closeBorder = 0
  for (let i = 0; i < rs.length; i++) {
    if (Math.hypot(rs[i] - br, gs[i] - bgG, bs[i] - bb) <= 26) closeBorder++
  }
  const uniformBorder = rs.length > 0 && closeBorder / rs.length >= 0.72
  const borderSameHue =
    (isMagenta && Math.min(br, bb) - bgG >= (uniformBorder ? 18 : 44) && Math.abs(br - bb) <= 44) ||
    (isGreen && bgG - Math.max(br, bb) >= (uniformBorder ? 18 : 48)) ||
    (isCyan && Math.min(bgG, bb) - br >= (uniformBorder ? 18 : 44) && Math.abs(bgG - bb) <= 44)

  const matchesChroma = (r: number, g: number, b: number, a: number): boolean => {
    if (a < 24) return true
    if (Math.hypot(r - bg.r, g - bg.g, b - bg.b) <= 82) return true
    if (borderSameHue && Math.hypot(r - br, g - bgG, b - bb) <= 58) return true
    if (isMagenta && r >= 205 && b >= 195 && Math.abs(r - b) <= 38 && Math.min(r, b) - g >= 52) {
      return true
    }
    if (isGreen && g >= 205 && g - Math.max(r, b) >= 55 && Math.abs(r - b) <= 45) return true
    if (isCyan && g >= 205 && b >= 195 && Math.abs(g - b) <= 38 && Math.min(g, b) - r >= 52) {
      return true
    }
    return false
  }

  const visited = new Uint8Array(w * h)
  const queue = new Int32Array(w * h)
  let qHead = 0
  let qTail = 0
  const seed = (x: number, y: number) => {
    const idx = y * w + x
    if (visited[idx]) return
    const p = idx * 4
    if (matchesChroma(out.data[p], out.data[p + 1], out.data[p + 2], out.data[p + 3])) {
      visited[idx] = 1
      queue[qTail++] = idx
    }
  }
  for (let x = 0; x < w; x++) {
    seed(x, 0)
    seed(x, h - 1)
  }
  for (let y = 1; y < h - 1; y++) {
    seed(0, y)
    seed(w - 1, y)
  }

  while (qHead < qTail) {
    const idx = queue[qHead++]
    const p = idx * 4
    out.data[p] = bg.r
    out.data[p + 1] = bg.g
    out.data[p + 2] = bg.b
    out.data[p + 3] = 255
    const x = idx % w
    const y = (idx - x) / w
    const tryNeighbor = (n: number) => {
      if (visited[n]) return
      const np = n * 4
      if (matchesChroma(out.data[np], out.data[np + 1], out.data[np + 2], out.data[np + 3])) {
        visited[n] = 1
        queue[qTail++] = n
      }
    }
    if (x > 0) tryNeighbor(idx - 1)
    if (x < w - 1) tryNeighbor(idx + 1)
    if (y > 0) tryNeighbor(idx - w)
    if (y < h - 1) tryNeighbor(idx + w)
  }

  return out
}

/**
 * Convenience data-URL wrapper around `normalizeOuterChromaToSolid` so stitched turnaround anchors
 * share an exact uniform chroma-key backdrop with zero left-to-right color drift.
 */
export function normalizeOuterChromaDataUrl(dataUrl: string, chromaHex: ChromaKeyColor): string {
  const norm = normalizeOuterChromaToSolid(decodePngDataUrl(dataUrl), chromaHex)
  return `data:image/png;base64,${PNG.sync.write(norm).toString('base64')}`
}

function hasNativeTransparentAlphaBorder(png: PNG): boolean {
  const w = png.width
  const h = png.height
  let total = 0
  let transparent = 0
  const stepX = Math.max(1, Math.floor(w / 24))
  const stepY = Math.max(1, Math.floor(h / 24))
  const check = (x: number, y: number) => {
    total++
    if (png.data[(y * w + x) * 4 + 3] < 24) transparent++
  }
  for (let x = 0; x < w; x += stepX) {
    check(x, 0)
    check(x, h - 1)
  }
  for (let y = 0; y < h; y += stepY) {
    check(0, y)
    check(w - 1, y)
  }
  return total > 0 && transparent / total > 0.5
}

/**
 * Composite a square PNG (either native RGBA transparent PNG from Nano Banana 3 OR legacy chroma PNG)
 * cleanly onto a target solid chroma canvas using premultiplied-alpha area resampling.
 */
function compositeSquareOntoSolidChroma(
  rawPng: PNG,
  chromaHex: ChromaKeyColor,
  dst: PNG,
  offsetX: number,
  offsetY: number,
  innerSide: number
): void {
  const isTransparent = hasNativeTransparentAlphaBorder(rawPng)
  const src = isTransparent ? rawPng : normalizeOuterChromaToSolid(rawPng, chromaHex)
  const bg = getChromaRgb(chromaHex)
  const scaleX = src.width / innerSide
  const scaleY = src.height / innerSide

  for (let y = 0; y < innerSide; y++) {
    const sy0 = y * scaleY
    const sy1 = (y + 1) * scaleY
    const iy0 = Math.max(0, Math.floor(sy0))
    const iy1 = Math.min(src.height - 1, Math.ceil(sy1) - 1)
    for (let x = 0; x < innerSide; x++) {
      const sx0 = x * scaleX
      const sx1 = (x + 1) * scaleX
      const ix0 = Math.max(0, Math.floor(sx0))
      const ix1 = Math.min(src.width - 1, Math.ceil(sx1) - 1)
      let wSum = 0
      let aSum = 0
      let prSum = 0
      let pgSum = 0
      let pbSum = 0
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
        if (wy <= 0) continue
        const rowOff = sy * src.width
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
          if (wx <= 0) continue
          const w = wx * wy
          const sp = (rowOff + sx) * 4
          const a = src.data[sp + 3] / 255
          wSum += w
          aSum += w * a
          prSum += w * src.data[sp] * a
          pgSum += w * src.data[sp + 1] * a
          pbSum += w * src.data[sp + 2] * a
        }
      }
      const dp = ((offsetY + y) * dst.width + (offsetX + x)) * 4
      if (wSum <= 0 || aSum <= 1e-4) continue
      const alpha = Math.min(1, aSum / wSum)
      if (alpha < 0.06) continue
      const fr = prSum / aSum
      const fg = pgSum / aSum
      const fb = pbSum / aSum
      if (alpha >= 0.96 || !isTransparent) {
        dst.data[dp] = Math.min(255, Math.round(fr))
        dst.data[dp + 1] = Math.min(255, Math.round(fg))
        dst.data[dp + 2] = Math.min(255, Math.round(fb))
        dst.data[dp + 3] = 255
      } else {
        // Clean alpha blend over solid chroma so Omni sees natural smooth contours with zero dark halo
        const inv = 1 - alpha
        dst.data[dp] = Math.min(255, Math.round(fr * alpha + bg.r * inv))
        dst.data[dp + 1] = Math.min(255, Math.round(fg * alpha + bg.g * inv))
        dst.data[dp + 2] = Math.min(255, Math.round(fb * alpha + bg.b * inv))
        dst.data[dp + 3] = 255
      }
    }
  }
}

/**
 * Pad a square (1:1) direction anchor PNG (native transparent RGBA or chroma-key) into an exact 16:9
 * solid chroma-key frame (default 1280x720) with generous headroom/footroom so Gemini Omni 1.2 Flash
 * never stretches the character or clips tall weapons / boots during vertical walking bob.
 */
export function padSquareAnchorTo16x9PngBuffer(
  anchorDataUrl: string,
  chromaHex: ChromaKeyColor,
  outW = 1280,
  outH = 720,
  options?: { airborneHeadroom?: boolean; framingProfile?: ActionFramingProfile }
): Buffer {
  const rawPng = decodePngDataUrl(anchorDataUrl)
  const bg = getChromaRgb(chromaHex)
  const out = new PNG({ width: outW, height: outH })

  for (let i = 0; i < outW * outH; i++) {
    const p = i * 4
    out.data[p] = bg.r
    out.data[p + 1] = bg.g
    out.data[p + 2] = bg.b
    out.data[p + 3] = 255
  }

  // Dynamic camera safety margin per action envelope:
  // - `airborne` (0.62 low-anchored): reserves ~28% upper sky for full jump apex
  // - `wide_attack` (0.64 centered): reserves generous left/right/top room for broad sword/spear/spell sweeps
  // - `standard` (0.84 centered): maximizes pixel detail for idle/walk/run
  const profile: ActionFramingProfile =
    options?.framingProfile || (options?.airborneHeadroom ? 'airborne' : 'standard')
  const innerSide = Math.round(
    outH * (profile === 'airborne' ? 0.62 : profile === 'wide_attack' ? 0.64 : 0.84)
  )
  const offsetX = Math.floor((outW - innerSide) / 2)
  const offsetY =
    profile === 'airborne'
      ? Math.max(0, Math.round(outH * 0.9 - innerSide))
      : Math.floor((outH - innerSide) / 2)

  compositeSquareOntoSolidChroma(rawPng, chromaHex, out, offsetX, offsetY, innerSide)
  return PNG.sync.write(out)
}

/**
 * Compose a compact horizontal multi-angle identity reference sheet (`S`, `E`, `N`) on solid chroma background
 * to pass as Image 3 to Gemini Omni 1.2 Flash ($0 extra API cost).
 * Locks facial features, outfit details, cape/back design, and weapon proportions across camera angles.
 */
export function composeIdentityRefSheetPngBuffer(params: {
  referenceAnchors?: Partial<Record<Direction8, string>>
  masterDataUrl?: string
  currentDirection: Direction8
  chromaHex: ChromaKeyColor
  cellSize?: number
}): { buffer: Buffer; directionsIncluded: Direction8[] } | null {
  const { referenceAnchors, masterDataUrl, currentDirection, chromaHex, cellSize = 512 } = params

  const candidateOrder: Direction8[] = ['S', 'E', 'N']
  const picked: Array<{ dir: Direction8; dataUrl: string }> = []

  for (const dir of candidateOrder) {
    const url = referenceAnchors?.[dir] || (dir === 'S' ? masterDataUrl : undefined)
    if (url) {
      picked.push({ dir, dataUrl: url })
    }
  }

  // If the only available reference is literally the same direction as the current start/end anchor, skip redundant Image 3
  if (picked.length === 0) return null
  if (picked.length === 1 && picked[0].dir === currentDirection) return null

  const cols = picked.length
  const outW = cols * cellSize
  const outH = cellSize
  const bg = getChromaRgb(chromaHex)
  const out = new PNG({ width: outW, height: outH })

  for (let i = 0; i < outW * outH; i++) {
    const p = i * 4
    out.data[p] = bg.r
    out.data[p + 1] = bg.g
    out.data[p + 2] = bg.b
    out.data[p + 3] = 255
  }

  const innerSide = Math.round(cellSize * 0.88)
  const pad = Math.floor((cellSize - innerSide) / 2)

  picked.forEach((item, colIdx) => {
    const rawPng = decodePngDataUrl(item.dataUrl)
    const xBase = colIdx * cellSize + pad
    const yBase = pad
    compositeSquareOntoSolidChroma(rawPng, chromaHex, out, xBase, yBase, innerSide)
  })

  return {
    buffer: PNG.sync.write(out),
    directionsIncluded: picked.map((p) => p.dir),
  }
}

/**
 * Normalize a single approved 1:1 hero-direction peak attack frame onto exact solid `chromaHex`
 * at `size x size` (default 512x512) so Gemini Omni receives ONE crisp choreography + VFX reference
 * without multi-panel strip confusion.
 */
export function normalizeHeroAttackKeyframePngBuffer(
  frameDataUrl: string,
  chromaHex: ChromaKeyColor,
  size = 512
): Buffer {
  const rawPng = decodePngDataUrl(frameDataUrl)
  const bg = getChromaRgb(chromaHex)
  const out = new PNG({ width: size, height: size })
  for (let i = 0; i < size * size; i++) {
    const p = i * 4
    out.data[p] = bg.r
    out.data[p + 1] = bg.g
    out.data[p + 2] = bg.b
    out.data[p + 3] = 255
  }
  const innerSide = Math.round(size * 0.92)
  const pad = Math.floor((size - innerSide) / 2)
  compositeSquareOntoSolidChroma(rawPng, chromaHex, out, pad, pad, innerSide)
  return PNG.sync.write(out)
}

/**
 * Automatically pick the single peak action/VFX frame index inside an action strip (`0..n-1`).
 * Scores each interior frame by pose/color divergence from frame 0 plus foreground silhouette expansion
 * (wide weapon extension + slash VFX arc peak).
 */
export function pickActionPeakFrameIndex(frames: PNG[], chromaHex: string): number {
  const n = frames.length
  if (n <= 1) return 0
  if (n === 2) return 1
  const descs = frames.map((f) => buildCompactDescriptor(f, chromaHex, 64))
  const countFg = (d: CompactFrameDesc) => {
    let c = 0
    for (let i = 0; i < d.mask.length; i++) c += d.mask[i]
    return c
  }
  const baseFg = Math.max(1, countFg(descs[0]))
  const start = 1
  const end = n >= 4 ? n - 2 : n - 1
  let bestIdx = Math.min(end, Math.floor(n / 2))
  let bestScore = -Infinity
  for (let i = start; i <= end; i++) {
    const poseDist = framePoseDistance(descs[0], descs[i], 64, true)
    const fgRatio = countFg(descs[i]) / baseFg
    const areaGrowth = Math.max(0, fgRatio - 1)
    const score = poseDist * 0.65 + Math.min(1.5, areaGrowth) * 0.35
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  return bestIdx
}

interface TightBboxDesc {
  mask: Uint8Array
  rgb: Uint8Array
  fgCount: number
}

function buildTightForegroundDescriptor(png: PNG, chromaHex: string, grid = 48): TightBboxDesc {
  const isTransparent = hasNativeTransparentAlphaBorder(png)
  const bg = getChromaRgb(chromaHex)
  // Sample exact corner chroma color for MP4-compressed green screen frames
  const cornerIdx = (Math.min(4, png.height - 1) * png.width + Math.min(4, png.width - 1)) * 4
  const cR = png.data[cornerIdx]
  const cG = png.data[cornerIdx + 1]
  const cB = png.data[cornerIdx + 2]
  const useCorner =
    !isTransparent &&
    png.data[cornerIdx + 3] >= 128 &&
    Math.hypot(cR - bg.r, cG - bg.g, cB - bg.b) <= 96
  const refR = useCorner ? cR : bg.r
  const refG = useCorner ? cG : bg.g
  const refB = useCorner ? cB : bg.b

  const isFg = (p: number): boolean => {
    const a = png.data[p + 3]
    if (a < 40) return false
    if (isTransparent) return true
    return Math.hypot(png.data[p] - refR, png.data[p + 1] - refG, png.data[p + 2] - refB) > 74
  }

  let minX = png.width
  let minY = png.height
  let maxX = -1
  let maxY = -1
  const step = Math.max(1, Math.floor(Math.min(png.width, png.height) / 160))
  for (let y = 0; y < png.height; y += step) {
    const rowOff = y * png.width
    for (let x = 0; x < png.width; x += step) {
      if (isFg((rowOff + x) * 4)) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }

  const mask = new Uint8Array(grid * grid)
  const rgb = new Uint8Array(grid * grid * 3)
  if (maxX <= minX || maxY <= minY) {
    return { mask, rgb, fgCount: 0 }
  }

  const bw = maxX - minX + 1
  const bh = maxY - minY + 1
  const side = Math.max(bw, bh)
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  const x0 = cx - side / 2
  const y0 = cy - side / 2
  let fgCount = 0

  for (let gy = 0; gy < grid; gy++) {
    const sy = Math.round(y0 + ((gy + 0.5) / grid) * side)
    if (sy < 0 || sy >= png.height) continue
    const rowOff = sy * png.width
    for (let gx = 0; gx < grid; gx++) {
      const sx = Math.round(x0 + ((gx + 0.5) / grid) * side)
      if (sx < 0 || sx >= png.width) continue
      const sp = (rowOff + sx) * 4
      if (!isFg(sp)) continue
      const idx = gy * grid + gx
      mask[idx] = 1
      rgb[idx * 3] = png.data[sp]
      rgb[idx * 3 + 1] = png.data[sp + 1]
      rgb[idx * 3 + 2] = png.data[sp + 2]
      fgCount++
    }
  }
  return { mask, rgb, fgCount }
}

function tightDescriptorDistance(a: TightBboxDesc, b: TightBboxDesc): number {
  let diff = 0
  let union = 0
  for (let i = 0; i < a.mask.length; i++) {
    const ma = a.mask[i]
    const mb = b.mask[i]
    if (!ma && !mb) continue
    union++
    if (ma !== mb) {
      diff += 1
    } else {
      const p = i * 3
      const cDiff =
        (Math.abs(a.rgb[p] - b.rgb[p]) +
          Math.abs(a.rgb[p + 1] - b.rgb[p + 1]) +
          Math.abs(a.rgb[p + 2] - b.rgb[p + 2])) /
        765
      diff += Math.min(1, cDiff * 1.65)
    }
  }
  return union > 0 ? diff / union : 1
}

export interface FirstFrameAnchorDriftReport {
  drifted: boolean
  distToTarget: number
  bestDecoyDir: Direction8 | null
  bestDecoyDist: number | null
}

/**
 * Zero-cost local first-frame orientation guard.
 * Compares decoded video Frame 0 against the intended direction anchor (scale-invariant tight bbox)
 * and optional decoy views (e.g. Front 'S' when generating back views NW/N/NE). Flags drift only
 * when Frame 0 clearly matches a wrong compass angle far better than the intended start anchor.
 */
export function evaluateFirstFrameAnchorDrift(params: {
  firstDecodedFrame: PNG
  targetAnchorPng: PNG
  decoyAnchors?: Partial<Record<Direction8, PNG>>
  direction: Direction8
  chromaHex: string
}): FirstFrameAnchorDriftReport {
  const { firstDecodedFrame, targetAnchorPng, decoyAnchors, direction, chromaHex } = params
  const frameDesc = buildTightForegroundDescriptor(firstDecodedFrame, chromaHex, 48)
  const targetDesc = buildTightForegroundDescriptor(targetAnchorPng, chromaHex, 48)
  if (frameDesc.fgCount < 16 || targetDesc.fgCount < 16) {
    return { drifted: false, distToTarget: 0, bestDecoyDir: null, bestDecoyDist: null }
  }

  const distToTarget = tightDescriptorDistance(frameDesc, targetDesc)
  let bestDecoyDir: Direction8 | null = null
  let bestDecoyDist: number | null = null

  if (decoyAnchors) {
    for (const [dirKey, decoyPng] of Object.entries(decoyAnchors) as Array<[Direction8, PNG | undefined]>) {
      if (!decoyPng || dirKey === direction) continue
      const decoyDesc = buildTightForegroundDescriptor(decoyPng, chromaHex, 48)
      if (decoyDesc.fgCount < 16) continue
      const d = tightDescriptorDistance(frameDesc, decoyDesc)
      if (bestDecoyDist === null || d < bestDecoyDist) {
        bestDecoyDist = d
        bestDecoyDir = dirKey
      }
    }
  }

  // Flag drift if Frame 0 is clearly closer to a wrong view (e.g. 'S') than the intended anchor,
  // or severely divorced from the intended anchor even without decoys.
  const matchedWrongDecoy =
    bestDecoyDist !== null && distToTarget > 0.34 && bestDecoyDist + 0.08 < distToTarget
  const severelyDivergent = distToTarget > 0.62

  return {
    drifted: matchedWrongDecoy || severelyDivergent,
    distToTarget: Number(distToTarget.toFixed(4)),
    bestDecoyDir,
    bestDecoyDist: bestDecoyDist !== null ? Number(bestDecoyDist.toFixed(4)) : null,
  }
}

/**
 * Probe foreground horizontal bounds across sampled frames of an MP4 video so wide weapons,
 * spears, or slash VFX that extend past the center `height x height` square are NEVER clipped.
 * Returns the symmetric centered square side (`[height .. width]`) plus corner background hex.
 */
export function computeAdaptiveVideoSquareCrop(
  fullFrames: PNG[],
  fallbackChromaHex: string
): {
  videoWidth: number
  videoHeight: number
  squareSide: number
  padHex: string
  clippedIfCenterCropped: boolean
} {
  const first = fullFrames[0]
  if (!first) {
    return {
      videoWidth: 1280,
      videoHeight: 720,
      squareSide: 720,
      padHex: fallbackChromaHex,
      clippedIfCenterCropped: false,
    }
  }
  const vw = first.width
  const vh = first.height
  if (vw <= vh) {
    return {
      videoWidth: vw,
      videoHeight: vh,
      squareSide: vw,
      padHex: fallbackChromaHex,
      clippedIfCenterCropped: false,
    }
  }

  // Sample exact corner chroma pixel from frame 0 so top/bottom pad blends seamlessly with compressed MP4 green screen
  const cornerIdx = (4 * vw + 4) * 4
  const bgR = first.data[cornerIdx]
  const bgG = first.data[cornerIdx + 1]
  const bgB = first.data[cornerIdx + 2]
  const toHex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  const padHex = `#${toHex2(bgR)}${toHex2(bgG)}${toHex2(bgB)}`

  const centerX = vw / 2
  const centerSqLeft = Math.floor((vw - vh) / 2)
  const centerSqRight = centerSqLeft + vh - 1
  const step = Math.max(1, Math.floor(fullFrames.length / 12))
  let minX = vw
  let maxX = -1

  for (let i = 0; i < fullFrames.length; i += step) {
    const f = fullFrames[i]
    for (let y = 4; y < vh - 4; y += 2) {
      const rowOff = y * vw
      for (let x = 4; x < vw - 4; x += 2) {
        const p = (rowOff + x) * 4
        if (f.data[p + 3] < 128) continue
        const dist = Math.hypot(f.data[p] - bgR, f.data[p + 1] - bgG, f.data[p + 2] - bgB)
        if (dist > 68) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
        }
      }
    }
  }

  if (maxX < minX) {
    return {
      videoWidth: vw,
      videoHeight: vh,
      squareSide: vh,
      padHex,
      clippedIfCenterCropped: false,
    }
  }

  const clippedIfCenterCropped = minX < centerSqLeft + 8 || maxX > centerSqRight - 8
  const safetyMargin = Math.max(16, Math.round(vh * 0.035))
  const neededHalfW = Math.max(
    vh / 2,
    centerX - Math.max(0, minX - safetyMargin),
    Math.min(vw, maxX + safetyMargin) - centerX
  )
  // Keep even pixel count for ffmpeg crop/pad filter cleanliness
  const rawSide = Math.min(vw, Math.max(vh, Math.ceil(neededHalfW * 2)))
  const squareSide = rawSide % 2 === 0 ? rawSide : Math.min(vw, rawSide + 1)

  return {
    videoWidth: vw,
    videoHeight: vh,
    squareSide,
    padHex,
    clippedIfCenterCropped,
  }
}

/**
 * Decode an MP4 buffer into centered square PNG frames using the bundled `ffmpeg-static` binary.
 * Automatically probes 16:9 foreground bounds first:
 * - Standard narrow motions (`idle`/`walk`): exact centered `height x height` square (maximum detail).
 * - Wide weapons/VFX extending past center square (`attack`/`cast`/etc.): dynamically widens the
 *   square crop up to full `width x width` (letterbox-padded with exact corner chroma color) so
 *   spears, swords, and slash arcs are NEVER clipped!
 */
export async function decodeVideoToSquareFrames(
  mp4Buffer: Buffer,
  options?: { fps?: number; outSize?: number; chromaHex?: string; preferWide?: boolean }
): Promise<PNG[]> {
  const fps = options?.fps ?? 24
  const baseOutSize = options?.outSize ?? 384
  const chromaHex = options?.chromaHex || '#00FF00'
  const bin = ffmpegPath
  if (!bin || !fs.existsSync(bin)) {
    throw new Error('ffmpeg-static 二进制不存在，请运行 npm install ffmpeg-static。')
  }

  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pixelforge-omni-'))
  try {
    const inPath = path.join(tmpDir, 'input.mp4')
    await fs.promises.writeFile(inPath, mp4Buffer)

    // Pass 1 (ultra-fast probe at 8fps): detect whether weapons/VFX exceed the center 1:1 square
    const probePattern = path.join(tmpDir, 'probe_%04d.png')
    await execFileAsync(bin, ['-y', '-v', 'error', '-i', inPath, '-vf', 'fps=8', probePattern], {
      maxBuffer: 4 * 1024 * 1024,
    })
    const probeFiles = (await fs.promises.readdir(tmpDir))
      .filter((f) => f.startsWith('probe_') && f.endsWith('.png'))
      .sort()
    const probePngs = await Promise.all(
      probeFiles.map(async (f) => PNG.sync.read(await fs.promises.readFile(path.join(tmpDir, f))))
    )
    const adaptive = computeAdaptiveVideoSquareCrop(probePngs, chromaHex)

    const isExpanded = adaptive.squareSide > adaptive.videoHeight
    const targetOutSize = isExpanded ? Math.max(baseOutSize, 768) : baseOutSize
    const outPattern = path.join(tmpDir, 'frame_%04d.png')

    let filter: string
    if (isExpanded) {
      const side = adaptive.squareSide
      const cropX = Math.max(0, Math.floor((adaptive.videoWidth - side) / 2))
      const padTop = Math.max(0, Math.floor((side - adaptive.videoHeight) / 2))
      const hexColor = `0x${adaptive.padHex.replace(/^#/, '')}`
      // Crop wide band around center, pad top & bottom with exact video corner chroma into square, then downscale cleanly
      filter = `fps=${fps},crop=${side}:${adaptive.videoHeight}:${cropX}:0,pad=${side}:${side}:0:${padTop}:color=${hexColor},scale=${targetOutSize}:${targetOutSize}:flags=area`
    } else {
      // Exact centered height x height square (matches standard padSquareAnchorTo16x9PngBuffer framing)
      filter = `fps=${fps},crop=ih:ih:(iw-ih)/2:0,scale=${targetOutSize}:${targetOutSize}:flags=area`
    }

    await execFileAsync(bin, ['-y', '-v', 'error', '-i', inPath, '-vf', filter, outPattern], {
      maxBuffer: 4 * 1024 * 1024,
    })

    const files = (await fs.promises.readdir(tmpDir))
      .filter((f) => f.startsWith('frame_') && f.endsWith('.png'))
      .sort()

    return await Promise.all(
      files.map(async (f) => PNG.sync.read(await fs.promises.readFile(path.join(tmpDir, f))))
    )
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

interface CompactFrameDesc {
  mask: Uint8Array
  rgb: Uint8Array
}

function buildCompactDescriptor(png: PNG, chromaHex: string, grid = 64): CompactFrameDesc {
  const bg = getChromaRgb(chromaHex)
  const mask = new Uint8Array(grid * grid)
  const rgb = new Uint8Array(grid * grid * 3)

  for (let y = 0; y < grid; y++) {
    const sy = Math.min(png.height - 1, Math.floor(((y + 0.5) * png.height) / grid))
    for (let x = 0; x < grid; x++) {
      const sx = Math.min(png.width - 1, Math.floor(((x + 0.5) * png.width) / grid))
      const sp = (sy * png.width + sx) * 4
      const r = png.data[sp]
      const g = png.data[sp + 1]
      const b = png.data[sp + 2]
      const a = png.data[sp + 3]
      const idx = y * grid + x
      const dist = Math.hypot(r - bg.r, g - bg.g, b - bg.b)
      if (a >= 128 && dist > 78) {
        mask[idx] = 1
        rgb[idx * 3] = r
        rgb[idx * 3 + 1] = g
        rgb[idx * 3 + 2] = b
      }
    }
  }
  return { mask, rgb }
}

function framePoseDistance(
  a: CompactFrameDesc,
  b: CompactFrameDesc,
  grid = 64,
  uniformWeight = false
): number {
  let weightedDiff = 0
  let weightedUnion = 0
  const lowerStartRow = Math.floor(grid * 0.52)

  for (let y = 0; y < grid; y++) {
    // Weight legs/boots/lower hem 2.5x heavier for walk/run strides; use uniform weight for micro-idles
    const rowWeight = !uniformWeight && y >= lowerStartRow ? 2.5 : 1.0
    for (let x = 0; x < grid; x++) {
      const idx = y * grid + x
      const ma = a.mask[idx]
      const mb = b.mask[idx]
      if (!ma && !mb) continue
      weightedUnion += rowWeight
      if (ma !== mb) {
        weightedDiff += rowWeight
      } else {
        const p = idx * 3
        const cDiff =
          (Math.abs(a.rgb[p] - b.rgb[p]) +
            Math.abs(a.rgb[p + 1] - b.rgb[p + 1]) +
            Math.abs(a.rgb[p + 2] - b.rgb[p + 2])) /
          765
        weightedDiff += rowWeight * Math.min(1, cDiff * 1.4)
      }
    }
  }

  return weightedUnion > 0 ? weightedDiff / weightedUnion : 0
}

/** Pure silhouette XOR / Union ratio (0 = identical shape, 1 = disjoint) used to detect billowing capes on micro idles */
function frameSilhouetteDrift(a: CompactFrameDesc, b: CompactFrameDesc): number {
  let xor = 0
  let union = 0
  for (let i = 0; i < a.mask.length; i++) {
    const ma = a.mask[i]
    const mb = b.mask[i]
    if (!ma && !mb) continue
    union++
    if (ma !== mb) xor++
  }
  return union > 0 ? xor / union : 0
}

/**
 * Automatic Self-Similarity Matrix (SSM) single-cycle loop extractor.
 * - For `moderate` / `dynamic` locomotion (`walk`, `run`), maximizes half-cycle stride alternation while minimizing seam error.
 * - For `micro` calm loops (`idle`, `sword_idle`, `sit`), switches to a **Steady Micro-Loop Selector** that penalizes
 *   excessive silhouette drift (e.g. sudden billowing capes or wind bursts) relative to Frame 0 while maintaining smooth breathing.
 */
export function selectBestActionCycleIndices(
  frames: PNG[],
  targetCount: number,
  chromaHex: string,
  actionType: ActionType = 'walk',
  clipDurationSec?: number,
  options?: { amplitudeTier?: MotionAmplitudeTier }
): CycleExtractionMeta {
  const n = frames.length
  const safeTarget = Math.max(2, targetCount)
  const amplitudeTier: MotionAmplitudeTier =
    options?.amplitudeTier ||
    (['idle', 'crouch_idle', 'sword_idle', 'spell_idle', 'sit'].includes(actionType)
      ? 'micro'
      : 'moderate')
  const isMicro = amplitudeTier === 'micro'

  if (n <= safeTarget) {
    const indices = Array.from({ length: safeTarget }, (_, k) =>
      Math.min(n - 1, Math.floor((k * n) / safeTarget))
    )
    return {
      decodedFrames: n,
      startIdx: 0,
      period: Math.max(1, n),
      selectedIndices: indices,
      seamError: 0,
      halfCycleDiff: 0,
      maxSilhouetteDrift: 0,
    }
  }

  const grid = 64
  const descs = frames.map((f) => buildCompactDescriptor(f, chromaHex, grid))

  // Build symmetric Self-Similarity Distance Matrix D[i][j]
  const distMatrix = new Float32Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = framePoseDistance(descs[i], descs[j], grid, isMicro)
      distMatrix[i * n + j] = d
      distMatrix[j * n + i] = d
    }
  }
  const dist = (i: number, j: number) => distMatrix[i * n + j]

  // Frame-to-frame motion energy & silhouette drift from Frame 0
  const stepMotion = new Float32Array(n)
  const anchorDrift = new Float32Array(n)
  for (let i = 0; i < n - 1; i++) {
    stepMotion[i] = dist(i, i + 1)
  }
  for (let i = 0; i < n; i++) {
    anchorDrift[i] = frameSilhouetteDrift(descs[0], descs[i])
  }

  // Align SSM search period directly with the exact integer loop cycles rendered in the 3s reference video:
  // e.g. idle (2.5s -> 1 cycle: 72%-96%), walk (1.33s -> 2 cycles: 36%-68%), run (0.67s -> 4 cycles: 18%-34%).
  const expectedCycles =
    clipDurationSec !== undefined ? computeTemplateLoopCycles(clipDurationSec) : undefined
  const isFullClipLoop = expectedCycles === 1
  const skipStart = isMicro ? 0 : isFullClipLoop ? 1 : Math.max(2, Math.min(4, Math.floor(n * 0.08)))
  const skipEnd = isMicro ? 0 : isFullClipLoop ? 1 : Math.max(2, Math.min(4, Math.floor(n * 0.08)))
  const minRatio = isMicro
    ? 0.35
    : expectedCycles !== undefined
      ? Math.max(0.18, (1 / expectedCycles) * 0.72)
      : actionType === 'run'
        ? 0.18
        : 0.34
  const maxRatio = isMicro
    ? 0.96
    : expectedCycles !== undefined
      ? Math.min(0.96, (1 / expectedCycles) * 1.35)
      : actionType === 'run'
        ? 0.6
        : 0.68
  const maxSpan = Math.max(safeTarget, n - 1 - skipStart - skipEnd)
  const minPeriod = Math.min(maxSpan, Math.max(safeTarget, Math.round(n * minRatio)))
  const maxPeriod = Math.max(minPeriod, Math.min(maxSpan, Math.round(n * maxRatio)))

  // Velocity-aware 5-frame windowed seam error (SIGGRAPH Video Textures principle)
  const windowedSeamError = (i: number, j: number): number => {
    let sum = 0
    let wSum = 0
    const offsets: Array<[number, number]> = [
      [-2, 0.15],
      [-1, 0.25],
      [0, 0.4],
      [1, 0.25],
      [2, 0.15],
    ]
    for (const [dt, w] of offsets) {
      const a = i + dt
      const b = j + dt
      if (a >= 0 && a < n && b >= 0 && b < n) {
        sum += dist(a, b) * w
        wSum += w
      }
    }
    return wSum > 0 ? sum / wSum : dist(i, j)
  }

  interface Candidate {
    start: number
    period: number
    seamErr: number
    halfDiff: number
    oppositeQDiff: number
    quarterDiff: number
    meanMotion: number
    maxDrift: number
    meanDrift: number
  }

  const candidates: Candidate[] = []
  let maxMeanMotion = 0

  for (let i = skipStart; i <= n - 1 - skipEnd - minPeriod; i++) {
    for (let p = minPeriod; p <= maxPeriod && i + p <= n - 1 - skipEnd; p++) {
      let motionSum = 0
      let maxDrift = 0
      let driftSum = 0
      for (let t = i; t < i + p; t++) {
        motionSum += stepMotion[t]
        const d0 = anchorDrift[t]
        if (d0 > maxDrift) maxDrift = d0
        driftSum += d0
      }
      const meanMotion = motionSum / p
      if (meanMotion > maxMeanMotion) maxMeanMotion = meanMotion

      const halfIdx = i + Math.round(p / 2)
      const q1Idx = i + Math.round(p / 4)
      const q3Idx = i + Math.round((3 * p) / 4)
      const seamErr = windowedSeamError(i, i + p)
      const halfDiff = dist(i, halfIdx)
      const oppositeQDiff = dist(q1Idx, q3Idx)
      const quarterDiff = 0.5 * (dist(i, q1Idx) + dist(halfIdx, q3Idx))

      candidates.push({
        start: i,
        period: p,
        seamErr,
        halfDiff,
        oppositeQDiff,
        quarterDiff,
        meanMotion,
        maxDrift,
        meanDrift: driftSum / p,
      })
    }
  }

  let best: Candidate | null = null
  let bestLoss = Infinity

  if (isMicro) {
    // Steady Micro-Loop Selector: strictly avoid billowing cape bursts (penalize maxDrift & meanDrift),
    // require gentle real breathing motion, and pick the cleanest seamless breathing span!
    const minBreathMotion = Math.min(0.0025, maxMeanMotion * 0.12)
    for (const c of candidates) {
      if (maxMeanMotion > 0.001 && c.meanMotion < minBreathMotion) continue
      const excessDriftPenalty = Math.max(0, c.maxDrift - 0.12) * 4.5
      const loss =
        c.seamErr * 2.6 +
        c.maxDrift * 2.8 +
        c.meanDrift * 1.4 +
        excessDriftPenalty -
        Math.min(0.05, c.halfDiff) * 0.4
      if (loss < bestLoss) {
        bestLoss = loss
        best = c
      }
    }
  } else {
    // Pass 1: strictly require real motion AND strong half-cycle or quadrature alternation
    const motionFloor = maxMeanMotion * 0.3
    for (const c of candidates) {
      if (c.meanMotion < motionFloor) continue
      const peakAlt = Math.max(c.halfDiff, c.oppositeQDiff)
      if (peakAlt <= c.seamErr * 1.15) continue
      const loss =
        c.seamErr * 2.4 -
        peakAlt * 0.55 -
        Math.min(c.halfDiff, c.oppositeQDiff) * 0.25 -
        c.quarterDiff * 0.2
      if (loss < bestLoss) {
        bestLoss = loss
        best = c
      }
    }

    // Pass 2 fallback: relax half-cycle ratio guard if video had subtle vertical motion (e.g. strict front/back)
    if (!best) {
      for (const c of candidates) {
        if (c.meanMotion < maxMeanMotion * 0.15) continue
        const loss = c.seamErr * 1.5 - c.halfDiff * 0.5 - c.quarterDiff * 0.2
        if (loss < bestLoss) {
          bestLoss = loss
          best = c
        }
      }
    }
  }

  const chosen = best ?? {
    start: skipStart,
    period: Math.max(safeTarget, n - skipStart - skipEnd - 1),
    seamErr: 0,
    halfDiff: 0,
    quarterDiff: 0,
    meanMotion: 0,
    maxDrift: 0,
    meanDrift: 0,
  }

  // Sample exact half-open interval [start, start + period) so last frame flows seamlessly into frame 0
  const selectedIndices: number[] = []
  let selectedMaxDrift = 0
  for (let k = 0; k < safeTarget; k++) {
    const idx = Math.min(n - 1, Math.round(chosen.start + (k * chosen.period) / safeTarget))
    selectedIndices.push(idx)
    const d0 = frameSilhouetteDrift(descs[selectedIndices[0]], descs[idx])
    if (d0 > selectedMaxDrift) selectedMaxDrift = d0
  }

  return {
    decodedFrames: n,
    startIdx: chosen.start,
    period: chosen.period,
    selectedIndices,
    seamError: Number(chosen.seamErr.toFixed(4)),
    halfCycleDiff: Number(chosen.halfDiff.toFixed(4)),
    maxSilhouetteDrift: Number(selectedMaxDrift.toFixed(4)),
  }
}

/**
 * Stitch N decoded PNG frames side-by-side into one crisp horizontal strip (`cols = frames.length, rows = 1`).
 */
export function stitchPngFramesHorizontal(frames: PNG[], cellSize = 384): Buffer {
  const out = new PNG({ width: frames.length * cellSize, height: cellSize })
  frames.forEach((src, frameIdx) => {
    const xOffset = frameIdx * cellSize
    for (let y = 0; y < cellSize; y++) {
      const sy = Math.min(src.height - 1, Math.floor((y * src.height) / cellSize))
      for (let x = 0; x < cellSize; x++) {
        const sx = Math.min(src.width - 1, Math.floor((x * src.width) / cellSize))
        const sp = (sy * src.width + sx) * 4
        const dp = (y * out.width + (xOffset + x)) * 4
        out.data[dp] = src.data[sp]
        out.data[dp + 1] = src.data[sp + 1]
        out.data[dp + 2] = src.data[sp + 2]
        out.data[dp + 3] = src.data[sp + 3]
      }
    }
  })
  return PNG.sync.write(out)
}

/**
 * Active-arc uniform frame extractor for non-looping one-shot actions (`attack`, `cast`, `roll`, `hit`, `death`).
 * Detects where real motion starts/ends to trim static standing padding, then samples `targetCount`
 * evenly spaced keyframes across the complete action arc (ending on the final held pose for `oneshot_hold`).
 */
export function selectOneshotActionIndices(
  frames: PNG[],
  targetCount: number,
  chromaHex: string,
  loopMode: MotionLoopMode = 'oneshot_return'
): CycleExtractionMeta {
  const n = frames.length
  const safeTarget = Math.max(2, targetCount)

  if (n <= safeTarget) {
    const indices = Array.from({ length: safeTarget }, (_, k) =>
      Math.min(n - 1, Math.round((k * (n - 1)) / Math.max(1, safeTarget - 1)))
    )
    return {
      decodedFrames: n,
      startIdx: 0,
      period: Math.max(1, n - 1),
      selectedIndices: indices,
      seamError: 0,
      halfCycleDiff: 0,
    }
  }

  const grid = 64
  const descs = frames.map((f) => buildCompactDescriptor(f, chromaHex, grid))
  const stepMotion = new Float32Array(n - 1)
  let maxMotion = 0
  for (let i = 0; i < n - 1; i++) {
    const d = framePoseDistance(descs[i], descs[i + 1], grid)
    stepMotion[i] = d
    if (d > maxMotion) maxMotion = d
  }

  const thresh = maxMotion * 0.16
  let activeStart = 0
  let activeEnd = n - 1
  if (maxMotion > 0.005) {
    for (let i = 0; i < n - 1; i++) {
      if (stepMotion[i] >= thresh) {
        activeStart = Math.max(0, i - 1)
        break
      }
    }
    for (let i = n - 2; i >= activeStart; i--) {
      if (stepMotion[i] >= thresh) {
        activeEnd = Math.min(n - 1, i + 2)
        break
      }
    }
  }

  // Ensure a reasonable span so sudden 1-frame spikes never collapse the whole clip
  if (activeEnd - activeStart < Math.max(safeTarget, Math.floor(n * 0.35))) {
    activeStart = Math.floor(n * 0.06)
    activeEnd = Math.min(n - 1, Math.ceil(n * (loopMode === 'oneshot_hold' ? 0.92 : 0.9)))
  }

  const period = Math.max(1, activeEnd - activeStart)
  const selectedIndices: number[] = []
  for (let k = 0; k < safeTarget; k++) {
    const idx = Math.min(
      n - 1,
      Math.round(activeStart + (k * period) / Math.max(1, safeTarget - 1))
    )
    selectedIndices.push(idx)
  }

  const seamError = framePoseDistance(
    descs[selectedIndices[0]],
    descs[selectedIndices[selectedIndices.length - 1]],
    grid
  )
  const midIdx = selectedIndices[Math.floor(selectedIndices.length / 2)]
  const halfCycleDiff = framePoseDistance(descs[selectedIndices[0]], descs[midIdx], grid)

  return {
    decodedFrames: n,
    startIdx: activeStart,
    period,
    selectedIndices,
    seamError: Number(seamError.toFixed(4)),
    halfCycleDiff: Number(halfCycleDiff.toFixed(4)),
  }
}

/**
 * Re-extract a uniform horizontal sprite strip directly from an existing MP4 buffer using
 * either explicit decoded frame indices or a normalized `[startNorm, startNorm + periodNorm]` window.
 */
export async function extractActionStripFromVideoBuffer(params: {
  mp4Buffer: Buffer
  chromaHex: ChromaKeyColor
  frameCount?: number
  startNorm?: number
  periodNorm?: number
  selectedIndices?: number[]
  fps?: number
  cellSize?: number
  preferWide?: boolean
}): Promise<{
  stripBuffer: Buffer
  cols: number
  rows: number
  frameCount: number
  startNorm: number
  periodNorm: number
  decodedFrames: number
}> {
  const fps = params.fps ?? 24
  const cellSize = params.cellSize ?? 384
  const decodedFrames = await decodeVideoToSquareFrames(params.mp4Buffer, {
    fps,
    outSize: cellSize,
    chromaHex: params.chromaHex,
    preferWide: params.preferWide,
  })
  const total = decodedFrames.length
  if (total < 2) {
    throw new Error(`视频有效帧数不足（${total}），无法重新抽帧。`)
  }

  let indices: number[]
  let resolvedStartNorm: number
  let resolvedPeriodNorm: number

  if (Array.isArray(params.selectedIndices) && params.selectedIndices.length >= 2) {
    indices = params.selectedIndices.map((idx) => Math.max(0, Math.min(total - 1, Math.round(idx))))
    const first = indices[0]
    const last = indices[indices.length - 1]
    resolvedStartNorm = Number((first / total).toFixed(4))
    resolvedPeriodNorm = Number((Math.max(1, last - first + 1) / total).toFixed(4))
  } else {
    const safeCount = Math.max(2, Math.min(16, Math.round(params.frameCount ?? 8)))
    const startNorm = Math.max(0, Math.min(0.95, params.startNorm ?? 0.12))
    const periodNorm = Math.max(0.05, Math.min(1 - startNorm, params.periodNorm ?? 0.48))
    const startIdx = Math.max(0, Math.min(total - 1, Math.round(startNorm * total)))
    const span = Math.max(1, Math.min(total - 1 - startIdx, Math.round(periodNorm * total)))
    indices = Array.from({ length: safeCount }, (_, k) =>
      Math.min(total - 1, Math.round(startIdx + (k * span) / safeCount))
    )
    resolvedStartNorm = Number((startIdx / total).toFixed(4))
    resolvedPeriodNorm = Number((span / total).toFixed(4))
  }

  const chosenFrames = indices.map((idx) => decodedFrames[idx])
  const effectiveCellSize = Math.max(cellSize, chosenFrames[0]?.width ?? cellSize)
  const stripBuffer = stitchPngFramesHorizontal(chosenFrames, effectiveCellSize)

  return {
    stripBuffer,
    cols: chosenFrames.length,
    rows: 1,
    frameCount: chosenFrames.length,
    startNorm: resolvedStartNorm,
    periodNorm: resolvedPeriodNorm,
    decodedFrames: total,
  }
}

export function buildOmniActionPrompt(params: {
  direction: Direction8
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  actionType?: ActionType
  loopMode?: MotionLoopMode
  amplitudeTier?: MotionAmplitudeTier
  framingProfile?: ActionFramingProfile
  idleMotionPreset?: IdleMotionPreset
  motionLabel?: string
  motionPromptHint?: string
  identityRefDirs?: Direction8[]
  style?: PixelArtStyle
  stylePack?: StylePack | null
  sourceRenderMode?: SourceRenderMode
  hasMotionTemplateVideo?: boolean
  motionRenderStyle?: MotionRenderStyle
  preserveVerticalArc?: boolean
  clipDurationSec?: number
  actionChoreography?: ActionChoreographySpec | null
  hasHeroAttackFrameRef?: boolean
  heroAttackDirection?: Direction8
  extraStartFrameLock?: boolean
}): string {
  const {
    direction,
    bible,
    chromaHex,
    actionType = 'walk',
    loopMode = actionType === 'death'
      ? 'oneshot_hold'
      : ['attack', 'cast', 'roll', 'hit'].includes(actionType)
        ? 'oneshot_return'
        : 'loop',
    amplitudeTier = ['idle', 'crouch_idle', 'sword_idle', 'spell_idle', 'sit'].includes(actionType)
      ? 'micro'
      : ['walk', 'crouch_walk', 'jog', 'swim', 'interact'].includes(actionType)
        ? 'moderate'
        : 'dynamic',
    framingProfile,
    idleMotionPreset = 'micro_calm',
    motionLabel,
    motionPromptHint,
    identityRefDirs = [],
    style,
    stylePack,
    sourceRenderMode = 'native_pixel',
    hasMotionTemplateVideo = false,
    motionRenderStyle = 'openpose',
    preserveVerticalArc = false,
    clipDurationSec,
    actionChoreography,
    hasHeroAttackFrameRef = false,
    heroAttackDirection,
    extraStartFrameLock = false,
  } = params
  const isFront = direction === 'S'
  const isBack = direction === 'N'
  const isBackOrBackDiag = direction === 'N' || direction === 'NW' || direction === 'NE'
  const isSide = direction === 'E' || direction === 'W'
  const isHd2dArt = sourceRenderMode === 'hd_2d_art'
  const isHdCel = sourceRenderMode === 'hd_cel'
  const isRun = actionType === 'run'
  const isWalk = actionType === 'walk'
  const isMicro = amplitudeTier === 'micro'
  const isWideAttack = framingProfile === 'wide_attack'
  const isCombatVfx = isCombatVfxAction(actionType, {
    category: ['attack', 'cast', 'shoot', 'punch_jab', 'punch_cross'].includes(actionType)
      ? 'combat'
      : 'locomotion',
    framingProfile,
  })
  const vfxMode = actionChoreography?.vfxMode || 'unified_baked_vfx'
  const customVfxPrompt = actionChoreography?.vfxPrompt?.trim() || ''
  const isOneshotHold = loopMode === 'oneshot_hold'
  const isLoop = loopMode === 'loop'

  const dirMotionCue = isRun
    ? isFront
      ? 'The character RUNS / SPRINTS energetically straight toward the viewer IN PLACE (facing directly forward/south): slight athletic forward crouch, left and right knees drive HIGH alternately with energetic vertical flight bounce, bent elbows pump vigorously opposite to the legs, hair and clothing stream dramatically.'
      : isBack
        ? 'The character RUNS / SPRINTS energetically straight away from the viewer IN PLACE (facing directly away/north): athletic forward lean, left and right boots kick HIGH behind alternately showing dark boot soles, bent elbows pump opposite to the legs, cloak and hair flutter vigorously.'
        : isSide
          ? `The character RUNS / SPRINTS energetically strictly in side profile IN PLACE (${DIRECTION_ANGLES_EN[direction]}): unmistakable forward torso sprint lean, wide athletic left-and-right strides with high front knee drive and high trailing heel kick, brief dynamic flight bounce, sharp ~90-degree bent elbows pumping vigorously, weapon swinging naturally in hand, and dramatic flowing trail on hair and cloth.`
          : `The character RUNS / SPRINTS energetically strictly at a 3/4 diagonal angle IN PLACE (${DIRECTION_ANGLES_EN[direction]}): clear forward sprint lean, wide alternating strides with high knee drive and trailing heel kick, dynamic vertical bounce, bent pumping arms, and briskly streaming hair/cloak.`
    : isWalk
      ? isFront
        ? 'The character walks straight toward the viewer IN PLACE (facing directly forward/south): left leg and right leg clearly alternate stepping forward and lifting high at the knee, shoulders and arms counter-swing gently, cape and ponytail bounce naturally in rhythm.'
        : isBack
          ? 'The character walks straight away from the viewer IN PLACE (facing directly away/north): left boot and right boot clearly alternate lifting high behind showing the dark boot soles, cape hem sways left and right with each step, ponytail bounces gently.'
          : isSide
            ? `The character walks strictly in side profile IN PLACE (${DIRECTION_ANGLES_EN[direction]}): full natural rhythmic left-and-right alternating strides with clear knee bend, trailing heel lift, subtle vertical head and torso bob on every step, counter-swinging shoulders/arms, rhythmic slight vertical bob of the weapon, and flowing secondary wave motion on the hair and cape.`
            : `The character walks strictly at a 3/4 diagonal angle IN PLACE (${DIRECTION_ANGLES_EN[direction]}): natural rhythmic alternating left and right leg strides with knee bends and heel lifts, subtle vertical head and torso bobbing, natural counter-swinging arms, and flowing secondary motion on the hair and cape.`
      : isMicro
        ? `Perform the calm "${motionLabel || actionType}" standing loop strictly IN PLACE facing ${DIRECTION_ANGLES_EN[direction]}: ${
            motionPromptHint ||
            'feet planted motionless, limbs & weapon locked in place, ONLY a subtle 1-2% breathing chest/shoulder rise-and-fall with heavy draped cloth and settled hair.'
          }`
        : `Perform the "${motionLabel || actionType}" action strictly IN PLACE facing ${DIRECTION_ANGLES_EN[direction]}: ${
            motionPromptHint ||
            'follow the full-body posture, limb timing, weight shift, and secondary hair/cloak motion cleanly in place.'
          }`

  const actionNoun = isRun
    ? 'RUNNING IN PLACE sprint'
    : isWalk
      ? 'walk-in-place'
      : isOneshotHold
        ? `${actionType} one-shot fall-and-hold`
        : isLoop
          ? `${actionType} seamless loop`
          : `${actionType} one-shot action`
  const loopPrefix = isLoop ? 'seamless looping' : 'crisp one-shot'
  const styleDesc = stylePack
    ? summarizeStylePackCraftEn(stylePack, 'character')
    : style
      ? getStylePromptText(style)
      : ''
  const styleHeader = isHd2dArt
    ? `${loopPrefix} high-resolution non-pixel 2D game character ${actionNoun} animation (${styleDesc || 'crisp hand-drawn 2D game art with smooth clean contours and rich shading'})`
    : isHdCel
      ? `${loopPrefix} 2D hand-drawn cel-shaded anime game sprite ${actionNoun} animation (bold crisp dark ink lineart, flat solid color fills, hard cel-shading edges)`
      : `${loopPrefix} 2D HD-2D pixel art RPG ${actionNoun} sprite animation`

  const identityImageIndex = isOneshotHold ? 2 : 3
  const heroImageIndex = identityImageIndex + (identityRefDirs.length > 0 ? 1 : 0)

  const identityRefLine =
    identityRefDirs.length > 1
      ? ` Image ${identityImageIndex} (multi-view turnaround reference strip: ${identityRefDirs.join(' / ')}) shows this same character's front, side, and back outfit details: use it STRICTLY as an appearance reference so face, outfit, cape, and weapon stay 100% faithful during motion — NEVER render multiple characters, split screens, or turnaround sheets, and NEVER use Image ${identityImageIndex} as the starting frame!`
      : identityRefDirs.length === 1
        ? ` Use Image ${identityImageIndex} (${identityRefDirs[0]} view) STRICTLY as an appearance reference for face, armor, and weapon continuity — NEVER rotate to face that view's angle, NEVER use it as the starting frame, and NEVER render a second character!`
        : ''

  const heroAttackRefLine =
    isCombatVfx && vfxMode === 'unified_baked_vfx' && hasHeroAttackFrameRef
      ? ` Image ${heroImageIndex} (single peak strike reference from ${heroAttackDirection || 'E'} angle) shows this action's APPROVED attack choreography and VFX style${customVfxPrompt ? ` (${customVfxPrompt})` : ''}: use Image ${heroImageIndex} STRICTLY as a choreography & VFX visual style reference — NEVER copy Image ${heroImageIndex}'s viewing angle and NEVER use Image ${heroImageIndex} as the starting frame!`
      : ''

  const isOpenPoseRef = motionRenderStyle === 'openpose'
  const refForbidden = isOpenPoseRef
    ? 'NEVER copy the black OpenPose background, neon colored skeleton sticks, or joint dots!'
    : "NEVER copy the 3D clay mannequin's gray colors, robotic joint spheres, floor turntable ring, ground shadow, or gray studio background!"
  const motionRefLine = hasMotionTemplateVideo
    ? isMicro
      ? ` Use the attached ${isOpenPoseRef ? 'OpenPose skeleton' : '3D clay mannequin'} reference video STRICTLY as a LOW-AMPLITUDE micro-motion timing guide: match its EXACT tiny, restrained breathing cadence ONLY — DO NOT amplify or invent larger body/arm/cloth movements than the mannequin performs — ${refForbidden}`
      : isRun
        ? ` Use the attached ${isOpenPoseRef ? 'OpenPose skeleton' : '3D clay mannequin'} reference video STRICTLY as a motion choreography and timing guide: transfer ONLY the energetic sprinting body motion (forward torso lean, wide athletic stride, high knee drive, trailing heel kick, bent-elbow arm pumping, and crisp vertical bounce) to the character from Image 1 — ${refForbidden}`
        : isWalk
          ? ` Use the attached ${isOpenPoseRef ? 'OpenPose skeleton' : '3D clay mannequin'} reference video STRICTLY as a motion choreography and timing guide: transfer ONLY the steady bipedal walking cadence, alternating left-right leg stride timing, counter-swinging arms, and subtle vertical bob to the character from Image 1 — ${refForbidden}`
          : ` Use the attached ${isOpenPoseRef ? 'OpenPose skeleton' : '3D clay mannequin'} reference video STRICTLY as a 3D motion choreography and timing guide: transfer ONLY the exact limb trajectories, body lean, weight shift, ${preserveVerticalArc ? 'airborne vertical jump height, ' : ''}and timing to the character from Image 1 — ${refForbidden}`
    : ''

  const backNote =
    (direction === 'N' || direction === 'NE' || direction === 'NW') && bible.backDesign?.trim()
      ? ` Back-view design: ${bible.backDesign.trim()}.`
      : ''
  const craftRule = isHd2dArt
    ? `Preserve exact smooth high-resolution non-pixel 2D art style from Image 1 (ZERO pixelation, ZERO retro pixel blocks, ZERO motion blur, ZERO depth-of-field blur, ZERO background bloom/fog), keeping outfit (${bible.outfitDetails}), accessories (${bible.accessoriesAndWeapons}),${backNote} facial clarity, and exact colors consistent across every frame.`
    : isHdCel
      ? `Preserve exact crisp 2D cel-shaded anime style with clean uniform dark ink outlines, flat solid ungraded color fills (NO soft painterly airbrushing, NO motion blur, NO depth-of-field blur, NO bloom), outfit (${bible.outfitDetails}), accessories (${bible.accessoriesAndWeapons}),${backNote} and exact color palette from Image 1.`
      : `Preserve exact crisp pixel-art aesthetic, outfit (${bible.outfitDetails}), accessories (${bible.accessoriesAndWeapons}),${backNote} and exact color palette from Image 1.`

  const qualityCue = isHd2dArt
    ? `Keep ${isRun ? 'sprinting strides' : isWalk ? 'footsteps' : 'body poses and weapon arcs'} fluid, crisp, and production-ready like Hades / Hollow Knight / Vanillaware 2D hand-animated game sprites with ZERO motion blur and ZERO pixelation.`
    : isHdCel
      ? `Keep ${isRun ? 'sprinting strides' : isWalk ? 'footsteps' : 'body poses and weapon arcs'} crisp, clean, and animation-cel sharp (like Dead Cells / Hades / crisp Japanese 2D frame-by-frame anime sprite animation) with ZERO motion blur.`
      : `Keep ${isRun ? 'sprinting strides' : isWalk ? 'footsteps' : 'body poses and weapon arcs'} steady, crisp, and game-ready (like Octopath Traveler / Sea of Stars HD-2D sprite animation).`

  const loopCycles = clipDurationSec !== undefined ? computeTemplateLoopCycles(clipDurationSec) : isRun ? 4 : 2
  const cycleCountLine = isRun
    ? `Perform ${loopCycles} complete, brisk, athletic alternating sprint cycles from start to end (Left sprint stride -> Flight -> Right sprint stride -> Flight -> smooth loop back into the final frame).`
    : isWalk
      ? `Perform ${loopCycles} complete, steady, rhythmic alternating walk cycles from start to end (Left stride -> Passing -> Right stride -> Passing -> smooth loop back into the final frame).`
      : isLoop
        ? loopCycles === 1
          ? 'Perform 1 complete, unhurried, smooth looping cycle across the full 3 seconds so the motion flows seamlessly back into the final frame.'
          : `Perform ${loopCycles} complete, smooth, rhythmic looping cycles from start to end so the motion flows seamlessly back into the final frame.`
        : isOneshotHold
          ? 'Perform ONE complete action from the starting standing frame through collapse onto the ground, then hold the final fallen pose completely still until the end of the clip — DO NOT stand back up.'
          : 'Perform ONE complete, well-timed action arc: brief starting stance -> clear wind-up -> decisive peak action -> clean recovery returning smoothly back to the final standing stance.'

  const opener = isOneshotHold
    ? `Use Image 1 (${direction} standing view facing ${DIRECTION_ANGLES_EN[direction]}) as the exact starting frame to create a ${styleHeader} in a single unbroken locked-off static camera shot.`
    : `Use Image 1 (${direction} standing view facing ${DIRECTION_ANGLES_EN[direction]}) as the exact starting frame and Image 2 (identical ${direction} view) as the exact final frame to create a ${styleHeader} in a single unbroken locked-off static camera shot.`

  const extraStartLockLine = extraStartFrameLock
    ? `\n- CRITICAL FIRST-FRAME LOCK: Frame 0 MUST be visually identical to Image 1 (${direction}, facing ${DIRECTION_ANGLES_EN[direction]}) — NEVER start facing front/South or any angle from reference sheets!`
    : ''

  const disocclusionLockRule =
    identityRefDirs.length > 0 && (isBackOrBackDiag || amplitudeTier === 'dynamic')
      ? `\n- OCCLUDED BODY CONTINUITY LOCK (CRITICAL): Whenever a cape, cloak, coat, wings, or long hair swings aside or the torso twists to reveal body regions hidden in Image 1, EVERY newly visible area (torso, waist, hips, inner undersuit, thighs, arms, and boots) MUST strictly inherit the exact detailed outfit (${bible.outfitDetails}) shown in the Front/Side views of Image ${identityImageIndex} — STRICTLY FORBIDDEN to render blank gray skin/armor, smooth plastic limbs, featureless anatomy, or mannequin joint spheres anywhere!`
      : ''

  const strikeVectorRule = isCombatVfx
    ? isBack
      ? `\n- STRIKE VECTOR LOCK (NORTH / BACK VIEW): Keep the character's back predominantly toward the viewer while lunging and striking forward-away toward North (top of screen) — allow natural shoulder torque for power, but STRICTLY DO NOT turn 90 degrees sideways to attack West/East across the screen!`
      : `\n- STRIKE VECTOR LOCK: Launch the decisive strike cleanly forward along the character's facing vector (${direction}: ${DIRECTION_ANGLES_EN[direction]}), then recover smoothly back into the exact Image 2 standing stance.`
    : ''

  const combatVfxRule = !isCombatVfx
    ? ''
    : vfxMode === 'pure_no_vfx'
      ? `\n- PURE PHYSICAL ACTION (STRICTLY ZERO VFX): Render ONLY the crisp physical character body, clothing/cape motion, and solid weapon swing — STRICTLY ZERO glowing slash arcs, ZERO magic trails, ZERO light streaks, ZERO energy beams, ZERO sparkles or particles anywhere on screen! Keep the ${chromaHex} backdrop 100% pure flat solid color around the weapon so an external game engine can layer separate VFX cleanly.`
      : hasHeroAttackFrameRef
        ? `\n- UNIFIED ATTACK CHOREOGRAPHY & VFX LOCK (MATCH IMAGE ${heroImageIndex}): Replicate the EXACT same weapon swing style and the EXACT same VFX shape, thickness, color palette, and particle density shown in Image ${heroImageIndex}${customVfxPrompt ? ` (${customVfxPrompt})` : ''}, projected naturally into the ${direction} (${DIRECTION_ANGLES_EN[direction]}) viewing angle — NEVER invent a different attack move, giant 360-degree halo, huge starburst, or mismatched VFX color!`
        : `\n- UNIFIED SIGNATURE VFX SPEC: Accompany the decisive weapon strike with ONE crisp, restrained, repeatable signature attack VFX${customVfxPrompt ? `: ${customVfxPrompt}` : ` matching the character's weapon (${bible.accessoriesAndWeapons})`} — keep the slash/energy arc clean, crisp-edged, and well-proportioned (NO chaotic screen-filling 360-degree rings, NO diffuse background fog/bloom bleeding into ${chromaHex}) so every other compass direction can replicate this exact VFX identically.`

  const motionHeading = isRun
    ? 'FULL-BODY ATHLETIC RPG SPRINT / RUN CYCLE'
    : isWalk
      ? 'FULL-BODY NATURAL RPG WALK CYCLE'
      : `FULL-BODY RPG ACTION (${(motionLabel || actionType).toUpperCase()})`

  const airborneRule = preserveVerticalArc
    ? `\n- AIRBORNE JUMP ARC: The character MUST physically leave the ground and rise high into the empty upper ${chromaHex} sky above their starting head height at the jump apex, then descend cleanly back onto the starting ground baseline. NEVER pan or tilt the camera upward to follow the jump!`
    : ''

  const microRestraintRule = isMicro
    ? idleMotionPreset === 'gentle_breeze'
      ? `\n- MICRO-MOTION RESTRAINT (GENTLE BREEZE IDLE): Feet stay 100% bolted to the ground; hands and weapons stay firmly in their Frame 1 grip; torso/shoulders breathe subtly (1-2% vertical rise/fall); cape/hair experience ONLY a soft, low-amplitude breeze ripple (< 6% silhouette width change) — STRICTLY NO wind gusts, NO whipping cape, NO wild flying hair, NO exaggerated arm swings.`
      : `\n- MICRO-MOTION RESTRAINT (STRICT CALM BREATHING IDLE): Feet stay 100% bolted motionless to the ground; legs, hips, arms, hands, and weapons remain LOCKED in their exact Frame 1 pose with ZERO stepping or arm swinging; ONLY the chest/shoulders perform a tiny, subtle 1-2% breathing rise-and-fall. Treat any cape, cloak, ribbon, or long hair as HEAVY, DENSE DRAPED FABRIC & SETTLED HAIR hanging close to the body with barest passive breathing micro-settle (< 3% silhouette change) — STRICTLY ZERO wind, ZERO wind gusts, ZERO billowing or whipping cape, ZERO flying hair, ZERO body drift!`
    : ''

  const wideAttackRule = isWideAttack
    ? `\n- WIDE WEAPON CLEARANCE: Keep the character's torso anchored at the exact same scale and center position as Frame 1 while letting weapon arcs, thrusts, or spell casts extend cleanly into the generous empty ${chromaHex} margin around them — NEVER zoom in or pan the camera to follow the weapon!`
    : ''

  const chiralityLockLine =
    bible.characterRightSide || bible.characterLeftSide
      ? `\n- NEVER swap left and right hands/sides mid-animation! Character's RIGHT side: ${bible.characterRightSide || 'matches starting frame'}. Character's LEFT side: ${bible.characterLeftSide || 'matches starting frame'}.`
      : ''

  return `${opener}${identityRefLine}${heroAttackRefLine}${motionRefLine}

CHARACTER & ANGLE LOCK:
- Exact character: "${bible.name}" (${bible.englishPrompt}).${chiralityLockLine}${extraStartLockLine}
- Keep ONLY ONE single character in the center of the frame, STRICTLY facing ${DIRECTION_ANGLES_EN[direction]} for the entire clip — NEVER rotate to another angle, NEVER move across the screen!
- The character stays centered at the exact same horizontal screen position (performing the action in place) at the exact same scale.${disocclusionLockRule}

MOTION (${motionHeading}):
- ${cycleCountLine}
- ${dirMotionCue}
- ${qualityCue}${strikeVectorRule}${combatVfxRule}${microRestraintRule}${wideAttackRule}${airborneRule}

STRICT TECHNICAL RULES:
- Static locked-off orthographic camera: ZERO zoom, ZERO pan, ZERO camera shake, ZERO cuts.
- Background MUST remain 100% pure flat solid ${chromaHex} across every frame — ZERO gray backdrop, ZERO floor tiles, ZERO ground shadow, ZERO dust clouds, ZERO lighting gradients, ZERO glow bloom into the background.
- ${craftRule}
- Completely silent video: no dialogue, no music, no sound effects.`
}

/**
 * End-to-end Video-to-Sprite Action Generator (supports ALL built-in CC0 & user-uploaded `.glb`/`.bvh` actions):
 * 1. Pads the square direction anchor to exact 16:9 solid chroma canvas (1280x720)
 * 2. Optionally composes a compact S/E/N identity reference strip ($0 extra cost)
 * 3. Optionally attaches a cached 3s 3D skeletal puppet motion template MP4 ($0 extra cost)
 * 4. Generates a 3s video via Gemini Omni 1.2 Flash (first===last for loops & return-oneshots; first-only for hold-oneshots like Death)
 * 5. Decodes 24fps center-square frames & extracts either ONE seamless SSM cycle (loop) or active action arc (oneshot)
 * 6. Stitches exact `targetFrameCount` crisp frames into a horizontal PNG strip ready for pixelCore!
 */
export async function generateOmniActionStrip(params: {
  anchorDataUrl: string
  masterDataUrl?: string
  referenceAnchors?: Partial<Record<Direction8, string>>
  useMultiViewRef?: boolean
  useMotionTemplate?: boolean
  motionRenderStyle?: MotionRenderStyle
  actionType?: ActionType
  idleMotionPreset?: IdleMotionPreset
  actionChoreography?: ActionChoreographySpec | null
  heroAttackFrameDataUrl?: string | null
  heroAttackDirection?: Direction8 | null
  perspective?: PerspectiveMode
  style?: PixelArtStyle
  stylePack?: StylePack | null
  sourceRenderMode?: SourceRenderMode
  direction: Direction8
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  targetFrameCount: ActionFrameCount
  settings: ModelSettings
  durationSec?: number
  resolution?: '360p' | '720p' | '1080p'
  cellSize?: number
}): Promise<OmniActionStripResult> {
  // Disable SDK POST auto-retries on paid background video creation to avoid duplicate remote charges
  const ai = createGeminiClient(undefined, { maxRetries: 0 })
  const {
    anchorDataUrl,
    masterDataUrl,
    referenceAnchors,
    useMultiViewRef = true,
    useMotionTemplate = true,
    motionRenderStyle = 'openpose',
    actionType = 'walk',
    idleMotionPreset = 'micro_calm',
    actionChoreography,
    heroAttackFrameDataUrl,
    heroAttackDirection,
    perspective = 'topdown_34',
    style,
    stylePack,
    sourceRenderMode = 'native_pixel',
    direction,
    bible,
    chromaHex,
    targetFrameCount,
    settings,
    durationSec = 3,
    resolution = '720p',
    cellSize = 384,
  } = params

  const motionEntry = getMotionEntry(actionType)
  const loopMode: MotionLoopMode =
    motionEntry?.meta.loopMode ||
    (actionType === 'death'
      ? 'oneshot_hold'
      : ['attack', 'cast', 'roll', 'hit'].includes(actionType)
        ? 'oneshot_return'
        : 'loop')
  const isOneshotHold = loopMode === 'oneshot_hold'
  const preserveVerticalArc = Boolean(motionEntry?.meta.preserveVerticalArc)
  const amplitudeTier: MotionAmplitudeTier =
    motionEntry?.meta.amplitudeTier ||
    (['idle', 'crouch_idle', 'sword_idle', 'spell_idle', 'sit'].includes(actionType)
      ? 'micro'
      : ['walk', 'crouch_walk', 'jog', 'swim', 'interact'].includes(actionType)
        ? 'moderate'
        : 'dynamic')
  const framingProfile: ActionFramingProfile =
    motionEntry?.meta.framingProfile ||
    (preserveVerticalArc
      ? 'airborne'
      : ['attack', 'cast', 'roll', 'shoot'].includes(actionType)
        ? 'wide_attack'
        : 'standard')

  const clampedDuration = Math.max(3, Math.min(10, Math.round(durationSec)))
  const paddedPngBuf = padSquareAnchorTo16x9PngBuffer(anchorDataUrl, chromaHex, 1280, 720, {
    airborneHeadroom: preserveVerticalArc,
    framingProfile,
  })
  const paddedB64 = paddedPngBuf.toString('base64')

  const identityRef = useMultiViewRef
    ? composeIdentityRefSheetPngBuffer({
        referenceAnchors,
        masterDataUrl,
        currentDirection: direction,
        chromaHex,
        cellSize: 512,
      })
    : null

  const isCombatVfx = isCombatVfxAction(actionType, motionEntry?.meta)
  const resolvedChoreography: ActionChoreographySpec | null = isCombatVfx
    ? {
        vfxMode: actionChoreography?.vfxMode || 'unified_baked_vfx',
        vfxPrompt: actionChoreography?.vfxPrompt?.trim() || undefined,
        heroDirection: actionChoreography?.heroDirection ?? heroAttackDirection ?? null,
        heroPeakFrameIndex: actionChoreography?.heroPeakFrameIndex ?? null,
      }
    : null

  const heroAttackRefBuf =
    isCombatVfx &&
    resolvedChoreography?.vfxMode === 'unified_baked_vfx' &&
    heroAttackFrameDataUrl &&
    heroAttackDirection !== direction
      ? normalizeHeroAttackKeyframePngBuffer(heroAttackFrameDataUrl, chromaHex, 512)
      : null

  const runOmniCall = async (
    templateUri: string | null,
    options?: {
      skipHeroAttackRef?: boolean
      extraStartFrameLock?: boolean
      callLabel?: string
    }
  ) => {
    const attachHeroRef = Boolean(heroAttackRefBuf) && !options?.skipHeroAttackRef
    const prompt = buildOmniActionPrompt({
      direction,
      bible,
      chromaHex,
      actionType,
      loopMode,
      amplitudeTier,
      framingProfile,
      idleMotionPreset,
      motionLabel: motionEntry?.meta.labelZh,
      motionPromptHint: motionEntry?.meta.promptHint,
      identityRefDirs: identityRef?.directionsIncluded ?? [],
      style,
      stylePack,
      sourceRenderMode,
      hasMotionTemplateVideo: Boolean(templateUri),
      motionRenderStyle,
      preserveVerticalArc,
      clipDurationSec: motionEntry?.clip.durationSec,
      actionChoreography: resolvedChoreography,
      hasHeroAttackFrameRef: attachHeroRef,
      heroAttackDirection: heroAttackDirection || undefined,
      extraStartFrameLock: Boolean(options?.extraStartFrameLock),
    })

    const inputParts: Array<Record<string, unknown>> = [
      { type: 'image', data: paddedB64, mime_type: 'image/png' },
    ]
    // Lock final frame === start frame for loops & return-to-idle oneshots; omit final lock for fall-and-hold (e.g. death)
    if (!isOneshotHold) {
      inputParts.push({ type: 'image', data: paddedB64, mime_type: 'image/png' })
    }
    if (identityRef) {
      inputParts.push({
        type: 'image',
        data: identityRef.buffer.toString('base64'),
        mime_type: 'image/png',
      })
    }
    if (attachHeroRef && heroAttackRefBuf) {
      console.log(
        `[videoActionPipeline] Attaching 512px hero peak reference: action=${actionType}, targetDir=${direction}, heroDir=${heroAttackDirection || 'E'}, refBytes=${heroAttackRefBuf.length}`
      )
      inputParts.push({
        type: 'image',
        data: heroAttackRefBuf.toString('base64'),
        mime_type: 'image/png',
      })
    }
    if (templateUri) {
      inputParts.push({
        type: 'video',
        uri: templateUri,
        mime_type: 'video/mp4',
      })
    }
    inputParts.push({ type: 'text', text: prompt })

    const callLabel = options?.callLabel ?? 'video'
    return callGemini(
      {
        model: settings.videoModel,
        input: toUserInput(inputParts),
        response_format: {
          type: 'video',
          aspect_ratio: '16:9',
          resolution,
          duration: `${clampedDuration}s`,
        },
      },
      {
        client: ai as never,
        label: `video:${actionType}:${direction}:${callLabel}`,
        callLabel,
        background: true,
      }
    )
  }

  let interaction: unknown
  let video: { data: string; mimeType: string } | null = null
  let activeTemplateUri: string | null = null
  let usedMotionTemplate = false
  let usedHeroAttackRef = Boolean(heroAttackRefBuf)
  let firstFrameGuardRetried = false
  let extraRetryCostUsd = 0
  let motionTemplateFallbackNote: string | undefined

  if (useMotionTemplate && motionEntry) {
    try {
      const { mp4Path, cacheKey } = await ensureMotionTemplateMp4(actionType, direction, {
        perspective,
        style: motionRenderStyle,
      })
      let uploaded = await uploadCachedVideoForGemini({
        ai,
        localPath: mp4Path,
        cacheKey,
        displayName: `pixelforge-motion-${actionType}-${direction}-${perspective}-${motionRenderStyle}`,
      })
      try {
        interaction = await runOmniCall(uploaded.uri, { callLabel: 'video' })
      } catch (err) {
        if (
          isAbortError(err) ||
          isGeminiQuotaOrCapacityError(err) ||
          isGeminiCircuitOpenError(err)
        ) {
          throw err
        }
        if (uploaded.fromCache) {
          invalidateCachedGeminiFile(cacheKey)
          uploaded = await uploadCachedVideoForGemini({
            ai,
            localPath: mp4Path,
            cacheKey,
            displayName: `pixelforge-motion-${actionType}-${direction}-${perspective}`,
          })
          interaction = await runOmniCall(uploaded.uri, { callLabel: 'video' })
        } else {
          throw err
        }
      }
      video = extractVideoFromInteraction(interaction)
      if (video) {
        activeTemplateUri = uploaded.uri
        usedMotionTemplate = true
      } else {
        motionTemplateFallbackNote =
          '当前 API 区域不支持参考视频输入（或返回空视频），已自动降级为纯首尾帧 + 多图人设模式生成。'
      }
    } catch (err) {
      if (
        isAbortError(err) ||
        isGeminiQuotaOrCapacityError(err) ||
        isGeminiCircuitOpenError(err)
      ) {
        throw err
      }
      const reason = err instanceof Error ? err.message : String(err)
      motionTemplateFallbackNote = `动作模板参考已自动降级为纯首尾帧模式（${reason.slice(0, 80)}）`
    }
  }

  if (!video) {
    interaction = await runOmniCall(null, {
      callLabel: useMotionTemplate && motionEntry ? 'video-fallback' : 'video',
    })
    video = extractVideoFromInteraction(interaction)
  }

  if (!video) {
    throw new Error(`Gemini Omni 1.2 Flash 未返回 ${direction} 方向（${actionType}）视频数据。`)
  }

  let mp4Buffer = Buffer.from(video.data, 'base64')
  let decodedFrames = await decodeVideoToSquareFrames(mp4Buffer, {
    fps: 24,
    outSize: cellSize,
    chromaHex,
    preferWide: framingProfile === 'wide_attack',
  })
  if (decodedFrames.length < 2) {
    throw new Error(`解码 ${direction} 方向视频失败：有效帧数不足（${decodedFrames.length}）。`)
  }

  // Zero-cost local first-frame orientation guard: catches rare multi-image start-frame misbinding
  // (e.g. NW accidentally starting as front 'S') and automatically rescues once without regressing.
  if (identityRef || heroAttackRefBuf) {
    const targetAnchorPng = decodePngDataUrl(anchorDataUrl)
    const decoyAnchors: Partial<Record<Direction8, PNG>> = {}
    const frontUrl = referenceAnchors?.S || masterDataUrl
    if (frontUrl && direction !== 'S') decoyAnchors.S = decodePngDataUrl(frontUrl)
    if (referenceAnchors?.N && direction !== 'N') decoyAnchors.N = decodePngDataUrl(referenceAnchors.N)
    if (referenceAnchors?.E && direction !== 'E') decoyAnchors.E = decodePngDataUrl(referenceAnchors.E)

    const drift = evaluateFirstFrameAnchorDrift({
      firstDecodedFrame: decodedFrames[0],
      targetAnchorPng,
      decoyAnchors,
      direction,
      chromaHex,
    })
    if (drift.drifted) {
      console.warn(
        `[videoActionPipeline] First-frame drift on ${actionType}/${direction} (distToTarget=${drift.distToTarget}, bestDecoy=${drift.bestDecoyDir}:${drift.bestDecoyDist}); auto-retrying once with reinforced start-frame lock.`
      )
      firstFrameGuardRetried = true
      try {
        const retryInteraction = await runOmniCall(activeTemplateUri, {
          skipHeroAttackRef: Boolean(heroAttackRefBuf),
          extraStartFrameLock: true,
          callLabel: 'drift-retry',
        })
        const retryVideo = extractVideoFromInteraction(retryInteraction)
        extraRetryCostUsd = extractInteractionCostUsd(
          settings.videoModel,
          retryInteraction,
          estimateVideoCostUsd(resolution, clampedDuration, {
            multiViewRef: Boolean(identityRef),
            motionTemplate: usedMotionTemplate,
            heroAttackRef: false,
          }),
          'video'
        )
        if (retryVideo) {
          const retryBuf = Buffer.from(retryVideo.data, 'base64')
          const retryFrames = await decodeVideoToSquareFrames(retryBuf, {
            fps: 24,
            outSize: cellSize,
            chromaHex,
            preferWide: framingProfile === 'wide_attack',
          })
          if (retryFrames.length >= 2) {
            const retryDrift = evaluateFirstFrameAnchorDrift({
              firstDecodedFrame: retryFrames[0],
              targetAnchorPng,
              decoyAnchors,
              direction,
              chromaHex,
            })
            if (retryDrift.distToTarget < drift.distToTarget) {
              interaction = retryInteraction
              video = retryVideo
              mp4Buffer = retryBuf
              decodedFrames = retryFrames
              usedHeroAttackRef = false
            }
          }
        }
      } catch (retryErr) {
        if (isAbortError(retryErr)) {
          throw retryErr
        }
        console.warn(
          `[videoActionPipeline] First-frame guard retry failed (keeping original): ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`
        )
      }
    }
  }

  const cycleMeta =
    loopMode === 'loop'
      ? selectBestActionCycleIndices(
          decodedFrames,
          targetFrameCount,
          chromaHex,
          actionType,
          motionEntry?.clip.durationSec,
          { amplitudeTier }
        )
      : selectOneshotActionIndices(decodedFrames, targetFrameCount, chromaHex, loopMode)
  const chosenFrames = cycleMeta.selectedIndices.map((idx) => decodedFrames[idx])
  const effectiveCellSize = Math.max(cellSize, chosenFrames[0]?.width ?? cellSize)
  const stripBuf = stitchPngFramesHorizontal(chosenFrames, effectiveCellSize)

  const baseCostUsd = extractInteractionCostUsd(
    settings.videoModel,
    interaction,
    estimateVideoCostUsd(resolution, clampedDuration, {
      multiViewRef: Boolean(identityRef),
      motionTemplate: usedMotionTemplate,
      heroAttackRef: Boolean(heroAttackRefBuf),
    }),
    'video'
  )

  return {
    direction,
    actionType,
    interactionId: (interaction as { id?: string }).id || '',
    stripDataUrl: toDataUrl(stripBuf.toString('base64'), 'image/png'),
    videoDataUrl: toDataUrl(video.data, video.mimeType || 'video/mp4'),
    cols: targetFrameCount,
    rows: 1,
    frameCount: targetFrameCount,
    chromaHex,
    cycleMeta,
    framingProfile,
    usedIdentityRef: Boolean(identityRef),
    usedMotionTemplate,
    usedHeroAttackRef,
    firstFrameGuardRetried: firstFrameGuardRetried || undefined,
    motionTemplateFallbackNote,
    estimatedCostUsd: Number((baseCostUsd + extraRetryCostUsd).toFixed(4)),
  }
}
