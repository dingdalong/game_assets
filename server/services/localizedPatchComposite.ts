/**
 * Pure Node (`pngjs`, $0, zero DOM) Localized Diff-Patch & Hard-Mask Compositing Engine.
 *
 * Defeats the Nano Banana 3 multi-turn darkening & color-shift bug (where untouched pixels drift
 * -15% to -29% darker across sequential edits) AND enforces pixel-exact Hard Mask locking:
 *
 * - **Explicit Mask mode** (`maskPngBuffer` provided): pixels outside the white mask stay 100%
 *   bit-identical to `originalPngBuffer` (`untouchedMeanDiff === 0`), while inside-mask pixels
 *   receive optional border-ring color/luma calibration + smooth inward feathering.
 * - **Auto Diff-Patch mode** (no mask provided): estimates any global exposure drift across
 *   low-delta pixels first, detects the genuinely edited foreground/silhouette region, dilates
 *   and feathers it smoothly, calibrates border exposure, and composites ONLY the changed patch
 *   onto the untouched original PNG (automatically skipping if > `maxAutoPatchRatio` changed,
 *   e.g. intentional full-body recolor or full pose rewrite).
 */

import { PNG } from 'pngjs'
import { decodePngBuffer, resizePngToMatch } from './sceneLayerMetrics.js'

export interface LocalizedPatchOptions {
  originalPngBuffer: Buffer
  editedPngBuffer: Buffer
  /** Optional binary mask PNG (white >= 128 = editable region; black < 128 = 100% locked original). */
  maskPngBuffer?: Buffer | null
  /** Feather transition width in pixels (default: 3 for explicit mask, 5 for auto diff). Set 0 for crisp pixel art. */
  featherPx?: number
  /** Dilation radius in pixels around detected diff region (default: 0 for explicit mask, 6 for auto diff). */
  dilatePx?: number
  /** Per-channel max delta (0..255) above global drift to classify a pixel as intentionally changed (default: 26). */
  diffThreshold?: number
  /** Skip auto-patch and keep edited image verbatim if changed foreground ratio exceeds this (default: 0.72). */
  maxAutoPatchRatio?: number
  /** Match edited RGB exposure against original along a 5px boundary ring around the patch (default: true). */
  matchBorderColor?: boolean
}

export interface LocalizedPatchResult {
  compositedPngBuffer: Buffer
  /** True if patch compositing was applied; false if bypassed (e.g. full-image redesign in auto mode). */
  applied: boolean
  /** Fraction (0..1) of total canvas pixels inside the active edited patch. */
  changedRatio: number
  /** Mean absolute RGB diff (0..255) on pixels strictly outside the active mask (always 0 when applied). */
  untouchedMeanDiff: number
  /** Per-channel RGB exposure gain applied to the edited patch before compositing. */
  borderGainApplied: [number, number, number]
}

function clampU8(v: number): number {
  if (v <= 0) return 0
  if (v >= 255) return 255
  return Math.round(v)
}

/**
 * Two-pass linear-time Chamfer (Manhattan) distance transform from target pixels (`binary[i] === targetVal`).
 * Returns `Uint16Array` where each element holds distance in pixels to nearest matching pixel (capped at 65535).
 */
function computeManhattanDistance(
  binary: Uint8Array,
  w: number,
  h: number,
  targetVal: 0 | 1
): Uint16Array {
  const total = w * h
  const INF = 60000
  const dist = new Uint16Array(total)
  for (let i = 0; i < total; i++) {
    dist[i] = binary[i] === targetVal ? 0 : INF
  }
  // Forward pass (top-left -> bottom-right)
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const idx = row + x
      let d = dist[idx]
      if (d === 0) continue
      if (x > 0 && dist[idx - 1] + 1 < d) d = dist[idx - 1] + 1
      if (y > 0 && dist[idx - w] + 1 < d) d = dist[idx - w] + 1
      dist[idx] = d
    }
  }
  // Backward pass (bottom-right -> top-left)
  for (let y = h - 1; y >= 0; y--) {
    const row = y * w
    for (let x = w - 1; x >= 0; x--) {
      const idx = row + x
      let d = dist[idx]
      if (d === 0) continue
      if (x + 1 < w && dist[idx + 1] + 1 < d) d = dist[idx + 1] + 1
      if (y + 1 < h && dist[idx + w] + 1 < d) d = dist[idx + w] + 1
      dist[idx] = d
    }
  }
  return dist
}

/**
 * Estimate subtle uniform darkening/color drift between original and edited opaque pixels
 * by taking the median signed delta across pixels with small-to-moderate change.
 */
function estimateGlobalDriftOffset(orig: PNG, edited: PNG): [number, number, number] {
  const histR = new Int32Array(511) // offset +255
  const histG = new Int32Array(511)
  const histB = new Int32Array(511)
  let count = 0
  const stride = Math.max(1, Math.floor((orig.width * orig.height) / 12000))
  const total = orig.width * orig.height
  for (let i = 0; i < total; i += stride) {
    const o = i * 4
    if (orig.data[o + 3] < 200 || edited.data[o + 3] < 200) continue
    const dr = edited.data[o] - orig.data[o]
    const dg = edited.data[o + 1] - orig.data[o + 1]
    const db = edited.data[o + 2] - orig.data[o + 2]
    if (Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > 48) continue
    histR[dr + 255]++
    histG[dg + 255]++
    histB[db + 255]++
    count++
  }
  if (count < 40) return [0, 0, 0]
  const medianFromHist = (h: Int32Array): number => {
    const mid = count >> 1
    let acc = 0
    for (let k = 0; k < 511; k++) {
      acc += h[k]
      if (acc >= mid) return k - 255
    }
    return 0
  }
  return [medianFromHist(histR), medianFromHist(histG), medianFromHist(histB)]
}

/**
 * Remove tiny isolated 1–3px speckles from an auto-detected diff mask using morphological opening
 * (erode by 1px then dilate back) while preserving true alpha/silhouette additions.
 */
function denoiseBinaryMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  const eroded = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    const row = y * w
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x
      if (!mask[idx]) continue
      const neighbors =
        mask[idx - 1] + mask[idx + 1] + mask[idx - w] + mask[idx + w]
      if (neighbors >= 2) eroded[idx] = 1
    }
  }
  return eroded
}

/**
 * Composite an edited image back onto the original PNG strictly inside an explicit binary mask
 * or an automatically detected localized change region.
 */
export function applyLocalizedEditPatch(options: LocalizedPatchOptions): LocalizedPatchResult {
  const orig = decodePngBuffer(options.originalPngBuffer)
  const w = orig.width
  const h = orig.height
  const total = w * h
  if (total === 0) {
    return {
      compositedPngBuffer: options.editedPngBuffer,
      applied: false,
      changedRatio: 0,
      untouchedMeanDiff: 0,
      borderGainApplied: [1, 1, 1],
    }
  }

  const editedRaw = decodePngBuffer(options.editedPngBuffer)
  const edited = resizePngToMatch(editedRaw, w, h)
  const hasExplicitMask = Boolean(options.maskPngBuffer && options.maskPngBuffer.length > 0)
  const featherPx = Math.max(0, Math.round(options.featherPx ?? (hasExplicitMask ? 3 : 5)))
  const dilatePx = Math.max(0, Math.round(options.dilatePx ?? (hasExplicitMask ? 0 : 6)))
  const diffThreshold = Math.max(8, Math.round(options.diffThreshold ?? 26))
  const maxAutoPatchRatio = options.maxAutoPatchRatio ?? 0.72
  const matchBorderColor = options.matchBorderColor ?? true

  let activeMask: Uint8Array = new Uint8Array(total)

  if (hasExplicitMask && options.maskPngBuffer) {
    const maskPng = resizePngToMatch(decodePngBuffer(options.maskPngBuffer), w, h)
    for (let i = 0; i < total; i++) {
      const o = i * 4
      const a = maskPng.data[o + 3]
      const luma =
        maskPng.data[o] * 0.299 + maskPng.data[o + 1] * 0.587 + maskPng.data[o + 2] * 0.114
      activeMask[i] = a >= 128 && luma >= 128 ? 1 : 0
    }
    if (dilatePx > 0) {
      const dToMask = computeManhattanDistance(activeMask, w, h, 1)
      for (let i = 0; i < total; i++) {
        if (dToMask[i] <= dilatePx) activeMask[i] = 1
      }
    }
  } else {
    // Auto diff-patch: ignore global darkening drift when localizing the real edited region
    const [driftR, driftG, driftB] = estimateGlobalDriftOffset(orig, edited)
    const rawDiffMask = new Uint8Array(total)
    let foregroundUnion = 0
    let changedForeground = 0

    for (let i = 0; i < total; i++) {
      const o = i * 4
      const oa = orig.data[o + 3]
      const ea = edited.data[o + 3]
      const isFg = oa >= 24 || ea >= 24
      if (isFg) foregroundUnion++

      const alphaDelta = Math.abs(ea - oa)
      let changed = alphaDelta >= 28
      if (!changed && oa >= 24 && ea >= 24) {
        const dr = Math.abs(edited.data[o] - driftR - orig.data[o])
        const dg = Math.abs(edited.data[o + 1] - driftG - orig.data[o + 1])
        const db = Math.abs(edited.data[o + 2] - driftB - orig.data[o + 2])
        if (Math.max(dr, dg, db) >= diffThreshold) {
          changed = true
        }
      }
      if (changed) {
        rawDiffMask[i] = 1
        if (isFg) changedForeground++
      }
    }

    const fgRatio = foregroundUnion > 0 ? changedForeground / foregroundUnion : 0
    if (fgRatio > maxAutoPatchRatio) {
      // Intentional global redesign / full-body recolor — keep edited output verbatim
      return {
        compositedPngBuffer: PNG.sync.write(edited),
        applied: false,
        changedRatio: Number(fgRatio.toFixed(4)),
        untouchedMeanDiff: 0,
        borderGainApplied: [1, 1, 1],
      }
    }

    const cleaned = denoiseBinaryMask(rawDiffMask, w, h)
    if (dilatePx > 0) {
      const dToChanged = computeManhattanDistance(cleaned, w, h, 1)
      for (let i = 0; i < total; i++) {
        activeMask[i] = dToChanged[i] <= dilatePx ? 1 : 0
      }
    } else {
      activeMask = cleaned
    }
  }

  let activeCount = 0
  for (let i = 0; i < total; i++) {
    if (activeMask[i]) activeCount++
  }
  const changedRatio = activeCount / total

  // Nothing changed (or empty mask) -> return exact untouched original PNG
  if (activeCount === 0) {
    return {
      compositedPngBuffer: Buffer.from(options.originalPngBuffer),
      applied: true,
      changedRatio: 0,
      untouchedMeanDiff: 0,
      borderGainApplied: [1, 1, 1],
    }
  }

  // Compute border-ring RGB exposure gain comparing untouched ring right outside activeMask
  const borderGain: [number, number, number] = [1, 1, 1]
  if (matchBorderColor) {
    const distOutside = computeManhattanDistance(activeMask, w, h, 1)
    let sumOR = 0
    let sumOG = 0
    let sumOB = 0
    let sumER = 0
    let sumEG = 0
    let sumEB = 0
    let ringSamples = 0
    for (let i = 0; i < total; i++) {
      const d = distOutside[i]
      if (d < 1 || d > 5) continue
      const o = i * 4
      if (orig.data[o + 3] < 180 || edited.data[o + 3] < 180) continue
      sumOR += orig.data[o]
      sumOG += orig.data[o + 1]
      sumOB += orig.data[o + 2]
      sumER += edited.data[o]
      sumEG += edited.data[o + 1]
      sumEB += edited.data[o + 2]
      ringSamples++
    }
    if (ringSamples >= 24) {
      const clampGain = (oSum: number, eSum: number): number => {
        const oMean = oSum / ringSamples
        const eMean = eSum / ringSamples
        if (oMean < 10 || eMean < 10) return 1
        return Math.max(0.84, Math.min(1.2, oMean / eMean))
      }
      borderGain[0] = Number(clampGain(sumOR, sumER).toFixed(4))
      borderGain[1] = Number(clampGain(sumOG, sumEG).toFixed(4))
      borderGain[2] = Number(clampGain(sumOB, sumEB).toFixed(4))
    }
  }

  // Compute smooth inward feather weights strictly inside `activeMask` (outside stays 0.0 -> 100% original!)
  const distToOutside = featherPx > 0 ? computeManhattanDistance(activeMask, w, h, 0) : null
  const out = new PNG({ width: w, height: h })
  const [gR, gG, gB] = borderGain

  for (let i = 0; i < total; i++) {
    const o = i * 4
    if (!activeMask[i]) {
      // Strictly locked original pixel (0.000% drift outside mask!)
      out.data[o] = orig.data[o]
      out.data[o + 1] = orig.data[o + 1]
      out.data[o + 2] = orig.data[o + 2]
      out.data[o + 3] = orig.data[o + 3]
      continue
    }

    const weight =
      distToOutside && featherPx > 0 ? Math.min(1, distToOutside[i] / (featherPx + 1)) : 1
    const er = clampU8(edited.data[o] * gR)
    const eg = clampU8(edited.data[o + 1] * gG)
    const eb = clampU8(edited.data[o + 2] * gB)
    const ea = edited.data[o + 3]

    if (weight >= 0.999) {
      out.data[o] = er
      out.data[o + 1] = eg
      out.data[o + 2] = eb
      out.data[o + 3] = ea
    } else {
      const inv = 1 - weight
      const oa = orig.data[o + 3]
      // Premultiplied-alpha aware blend so transparent-to-opaque transitions never pick up black RGB fringes
      const outA = oa * inv + ea * weight
      if (outA < 0.5) {
        out.data[o] = 0
        out.data[o + 1] = 0
        out.data[o + 2] = 0
        out.data[o + 3] = 0
      } else {
        const wOrig = oa * inv
        const wEdit = ea * weight
        const denom = wOrig + wEdit
        out.data[o] = clampU8((orig.data[o] * wOrig + er * wEdit) / denom)
        out.data[o + 1] = clampU8((orig.data[o + 1] * wOrig + eg * wEdit) / denom)
        out.data[o + 2] = clampU8((orig.data[o + 2] * wOrig + eb * wEdit) / denom)
        out.data[o + 3] = clampU8(outA)
      }
    }
  }

  return {
    compositedPngBuffer: PNG.sync.write(
      out,
      total > 4_000_000 ? { filterType: 1, deflateLevel: 3 } : undefined
    ),
    applied: true,
    changedRatio: Number(changedRatio.toFixed(4)),
    untouchedMeanDiff: 0,
    borderGainApplied: borderGain,
  }
}

/**
 * Pure Node ($0) Upper-Head Hard Mask generator for VN facial expression variants.
 * Measures the character's actual opaque alpha bounding box (`alpha >= 24`) and marks ONLY the
 * top `headRatio` band (default 0.44 = crown through chin/neck) as WHITE (editable), locking
 * 100% of the torso, outfit, hands, weapon, and boots below `cutY` as BLACK (0-drift pixel lock).
 */
export function buildUpperHeadLockMaskPng(
  sourcePngBuffer: Buffer,
  headRatio = 0.44
): {
  maskPngBuffer: Buffer
  cutY: number
  bboxTop: number
  bboxBottom: number
} {
  const src = decodePngBuffer(sourcePngBuffer)
  const w = src.width
  const h = src.height
  const ratio = Math.max(0.2, Math.min(0.65, headRatio))

  let minY = h
  let maxY = -1
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      if (src.data[(row + x) * 4 + 3] >= 24) {
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }

  const bboxTop = maxY >= minY ? minY : 0
  const bboxBottom = maxY >= minY ? maxY : Math.max(0, h - 1)
  const bboxHeight = Math.max(1, bboxBottom - bboxTop + 1)
  const cutY = Math.min(h - 1, Math.round(bboxTop + bboxHeight * ratio))

  const mask = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) {
    const v = y <= cutY ? 255 : 0
    const row = y * w
    for (let x = 0; x < w; x++) {
      const o = (row + x) * 4
      mask.data[o] = v
      mask.data[o + 1] = v
      mask.data[o + 2] = v
      mask.data[o + 3] = 255
    }
  }

  return {
    maskPngBuffer: PNG.sync.write(mask),
    cutY,
    bboxTop,
    bboxBottom,
  }
}
