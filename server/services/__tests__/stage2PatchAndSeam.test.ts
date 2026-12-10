import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { applyLocalizedEditPatch } from '../localizedPatchComposite.js'
import {
  buildCenterCrossSeamMaskPng,
  decodePngBuffer,
  measureSeamlessTileScore,
  rollPngHalfOffset,
} from '../sceneLayerMetrics.js'

function makePng(
  width: number,
  height: number,
  fn: (x: number, y: number) => [number, number, number, number]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fn(x, y)
      const o = (y * width + x) * 4
      png.data[o] = r
      png.data[o + 1] = g
      png.data[o + 2] = b
      png.data[o + 3] = a
    }
  }
  return PNG.sync.write(png)
}

describe('Stage 2: Localized Diff-Patch Compositing & Half-Roll Seam Mend', () => {
  it('explicit Hard Mask locks outside-mask pixels 100% bit-identical and compensates darkening inside mask', () => {
    const w = 64
    const h = 64
    const origBuf = makePng(w, h, (x, y) => {
      if (x < 8 || x >= w - 8 || y < 8 || y >= h - 8) return [0, 0, 0, 0]
      return [180, 150, 120, 255]
    })

    // Mask covers ONLY center 20x20 box (22..41)
    const maskBuf = makePng(w, h, (x, y) => {
      const inside = x >= 22 && x < 42 && y >= 22 && y < 42
      return inside ? [255, 255, 255, 255] : [0, 0, 0, 255]
    })

    // Simulated NB3 output: globally darkened by -15% EVERYWHERE + drew a golden gem at center
    const editedBuf = makePng(w, h, (x, y) => {
      if (x < 8 || x >= w - 8 || y < 8 || y >= h - 8) return [0, 0, 0, 0]
      if (x >= 28 && x < 36 && y >= 28 && y < 36) return [210, 180, 30, 255]
      return [Math.round(180 * 0.85), Math.round(150 * 0.85), Math.round(120 * 0.85), 255]
    })

    const res = applyLocalizedEditPatch({
      originalPngBuffer: origBuf,
      editedPngBuffer: editedBuf,
      maskPngBuffer: maskBuf,
      featherPx: 2,
      matchBorderColor: true,
    })

    expect(res.applied).toBe(true)
    expect(res.untouchedMeanDiff).toBe(0)
    // Border gain should lift the 0.85 darkened edit back toward ~1.176
    expect(res.borderGainApplied[0]).toBeGreaterThan(1.1)

    const orig = decodePngBuffer(origBuf)
    const out = decodePngBuffer(res.compositedPngBuffer)

    // Verify EVERY single outside-mask pixel is 100% bit-identical to original
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const inside = x >= 22 && x < 42 && y >= 22 && y < 42
        if (!inside) {
          const o = (y * w + x) * 4
          expect([out.data[o], out.data[o + 1], out.data[o + 2], out.data[o + 3]]).toEqual([
            orig.data[o],
            orig.data[o + 1],
            orig.data[o + 2],
            orig.data[o + 3],
          ])
        }
      }
    }

    // Center gem pixel should reflect the bright edited gem (NOT original beige)
    const centerO = (32 * w + 32) * 4
    expect(out.data[centerO]).toBeGreaterThan(220)
    expect(out.data[centerO + 2]).toBeLessThan(60)
  })

  it('auto diff-patch prevents cumulative multi-turn darkening over 5 sequential local edits', () => {
    const w = 64
    const h = 64
    const initialBuf = makePng(w, h, (x, y) => {
      if (x < 6 || x >= w - 6 || y < 6 || y >= h - 6) return [0, 0, 0, 0]
      return [170, 140, 110, 255]
    })

    let currentBuf = initialBuf
    // Run 5 sequential edits in top-left quadrant, each time simulating -10% global NB3 darkening
    for (let turn = 0; turn < 5; turn++) {
      const prev = decodePngBuffer(currentBuf)
      const simEdited = makePng(w, h, (x, y) => {
        const o = (y * w + x) * 4
        if (prev.data[o + 3] === 0) return [0, 0, 0, 0]
        // Localized badge drawn in upper-left patch only
        if (x >= 10 && x < 22 && y >= 10 && y < 22) {
          return [40 + turn * 20, 220, 240, 255]
        }
        return [
          Math.round(prev.data[o] * 0.9),
          Math.round(prev.data[o + 1] * 0.9),
          Math.round(prev.data[o + 2] * 0.9),
          255,
        ]
      })

      const patched = applyLocalizedEditPatch({
        originalPngBuffer: currentBuf,
        editedPngBuffer: simEdited,
        featherPx: 3,
        dilatePx: 3,
      })
      expect(patched.applied).toBe(true)
      currentBuf = patched.compositedPngBuffer
    }

    // Untouched bottom-right body pixel after 5 turns MUST remain exact [170, 140, 110, 255] (zero darkening!)
    const finalPng = decodePngBuffer(currentBuf)
    const sampleO = (48 * w + 48) * 4
    expect([
      finalPng.data[sampleO],
      finalPng.data[sampleO + 1],
      finalPng.data[sampleO + 2],
      finalPng.data[sampleO + 3],
    ]).toEqual([170, 140, 110, 255])
  })

  it('auto diff-patch gracefully bypasses when user requests a global full-body recolor', () => {
    const origBuf = makePng(32, 32, () => [180, 40, 40, 255])
    const recoloredBuf = makePng(32, 32, () => [40, 80, 220, 255])

    const res = applyLocalizedEditPatch({
      originalPngBuffer: origBuf,
      editedPngBuffer: recoloredBuf,
    })
    expect(res.applied).toBe(false)
    const out = decodePngBuffer(res.compositedPngBuffer)
    expect([out.data[0], out.data[1], out.data[2]]).toEqual([40, 80, 220])
  })

  it('measureSeamlessTileScore separates smooth periodic tiles from hard-seamed tiles', () => {
    const smoothBuf = makePng(64, 64, (x, y) => {
      const vx = Math.sin((x / 64) * Math.PI * 2) * 35
      const vy = Math.cos((y / 64) * Math.PI * 2) * 35
      const v = Math.round(128 + vx + vy)
      return [v, v, v, 255]
    })
    const smoothMetrics = measureSeamlessTileScore(smoothBuf)
    expect(smoothMetrics.passed).toBe(true)
    expect(smoothMetrics.verdict).toBe('seamless')
    expect(smoothMetrics.overallScore).toBeLessThanOrEqual(1.6)

    // Left-to-right linear ramp creates a huge jump between x=63 (230) and x=0 (30)
    const seamedBuf = makePng(64, 64, (x, y) => {
      const r = Math.round(30 + (x / 63) * 200)
      const g = Math.round(40 + (y / 63) * 180)
      return [r, g, 120, 255]
    })
    const seamedMetrics = measureSeamlessTileScore(seamedBuf)
    expect(seamedMetrics.passed).toBe(false)
    expect(seamedMetrics.verdict).toBe('visible_seam')
    expect(seamedMetrics.overallScore).toBeGreaterThan(5)
  })

  it('rollPngHalfOffset is an exact bit-for-bit involution for even and odd dimensions', () => {
    for (const [w, h] of [
      [64, 64],
      [65, 63],
    ] as const) {
      const origBuf = makePng(w, h, (x, y) => [(x * 7) & 255, (y * 11) & 255, (x ^ y) & 255, 255])
      const orig = decodePngBuffer(origBuf)
      for (const axis of ['both', 'x', 'y'] as const) {
        const rolled = rollPngHalfOffset(origBuf, axis, false)
        const restored = decodePngBuffer(rollPngHalfOffset(rolled, axis, true))
        expect(Buffer.compare(Buffer.from(restored.data), Buffer.from(orig.data))).toBe(0)
      }
    }
  })

  it('half-roll seam mend with center-cross mask reduces seam jump dramatically while locking center interior', () => {
    const w = 64
    const h = 64
    // Tile with bright left/top (210) and dark right/bottom (60) -> sharp wrap seam
    const origBuf = makePng(w, h, (x, y) => {
      const r = Math.round(210 - (x / (w - 1)) * 150)
      const g = Math.round(200 - (y / (h - 1)) * 140)
      return [r, g, 130, 255]
    })
    const before = measureSeamlessTileScore(origBuf)
    expect(before.passed).toBe(false)

    const rolledBuf = rollPngHalfOffset(origBuf, 'both', false)
    const maskBuf = buildCenterCrossSeamMaskPng(w, h, 'both', 0.28)
    const rolled = decodePngBuffer(rolledBuf)

    // Simulate an ideal AI seam-mend pass that smooths symmetrically across the rolled seam center (31.5)
    const mendedRolledBuf = makePng(w, h, (x, y) => {
      const o = (y * w + x) * 4
      const dx = Math.abs(x - (w - 1) / 2)
      const dy = Math.abs(y - (h - 1) / 2)
      if (dx <= 10 || dy <= 10) {
        const tX = dx <= 10 ? Math.min(1, Math.max(0, 1 - Math.max(0, dx - 1) / 9)) : 0
        const tY = dy <= 10 ? Math.min(1, Math.max(0, 1 - Math.max(0, dy - 1) / 9)) : 0
        const t = Math.max(tX, tY)
        return [
          Math.round(rolled.data[o] * (1 - t) + 135 * t),
          Math.round(rolled.data[o + 1] * (1 - t) + 130 * t),
          130,
          255,
        ]
      }
      return [rolled.data[o], rolled.data[o + 1], rolled.data[o + 2], 255]
    })

    const patched = applyLocalizedEditPatch({
      originalPngBuffer: rolledBuf,
      editedPngBuffer: mendedRolledBuf,
      maskPngBuffer: maskBuf,
      featherPx: 4,
      matchBorderColor: false,
    })
    const unrolledBuf = rollPngHalfOffset(patched.compositedPngBuffer, 'both', true)
    const after = measureSeamlessTileScore(unrolledBuf)

    expect(after.overallScore).toBeLessThan(before.overallScore * 0.25)
    expect(after.passed).toBe(true)

    // Original center pixel (32, 32) sat at rolled (0, 0) outside mask -> 100% unchanged!
    const orig = decodePngBuffer(origBuf)
    const unrolled = decodePngBuffer(unrolledBuf)
    const midO = (32 * w + 32) * 4
    expect([unrolled.data[midO], unrolled.data[midO + 1], unrolled.data[midO + 2]]).toEqual([
      orig.data[midO],
      orig.data[midO + 1],
      orig.data[midO + 2],
    ])
  })
})
