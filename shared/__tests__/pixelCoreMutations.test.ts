/**
 * Step 6: Synthetic Defect Mutation Self-Test Suite (Frontend Pixel, Height Lock, EDT Bleed & Telea Inpaint)
 *
 * Verifies 0 false positives on clean baselines and 100% catch/fix recall on injected mutations
 * covering L-007 (purple fringe vs protected chest gem), L-018/L-019 (wide spear / wide cape height lock),
 * Step 5 EDT transparent RGB bleed, and Telea fast-marching hole reconstruction.
 */

import { describe, expect, it } from 'vitest'
import {
  bleedRgbaTransparentPixels,
  cleanFringeBleed,
  inpaintTelea,
  measureCoreBodySpan,
  removeChromaBackground,
  type PixelBuffer,
} from '../pixelCore.js'

function makeBuf(
  w: number,
  h: number,
  fn: (x: number, y: number) => [number, number, number, number]
): PixelBuffer {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      const [r, g, b, a] = fn(x, y)
      data[o] = r
      data[o + 1] = g
      data[o + 2] = b
      data[o + 3] = a
    }
  }
  return { width: w, height: h, data }
}

describe('Step 6 Mutation Self-Tests: Frontend Pixel & Geometry Invariants (0 FP / 100% Recall)', () => {
  it('mut_l007_purple_fringe_vs_gem: strips outer dark-purple chroma fringe while preserving interior purple chest gem', () => {
    const buf = makeBuf(48, 48, (x, y) => {
      // Interior bright royal-purple chest gem (x=21..27, y=21..27) MUST survive!
      if (x >= 21 && x < 27 && y >= 21 && y < 27) return [150, 40, 175, 255]
      // Crimson armor torso (x=14..34, y=12..36)
      if (x >= 14 && x < 34 && y >= 12 && y < 36) return [185, 42, 48, 255]
      // 1px dark-purple AA fringe hugging the outer silhouette against magenta chroma
      if (x >= 13 && x < 35 && y >= 11 && y < 37) return [125, 25, 130, 255]
      // Pure magenta chroma backdrop
      return [255, 0, 255, 255]
    })

    const out = removeChromaBackground(buf, '#FF00FF', 72, 65)
    // Outer magenta backdrop removed
    expect(out.data[3]).toBe(0)
    // Outer dark-purple AA fringe ring peeled cleanly!
    expect(out.data[(11 * 48 + 20) * 4 + 3]).toBe(0)
    // Crimson armor & interior purple chest gem strictly protected!
    expect(out.data[(16 * 48 + 20) * 4 + 3]).toBe(255)
    expect(out.data[(24 * 48 + 24) * 4 + 3]).toBe(255)
  })

  it('mut_l018_wide_spear_and_l019_wide_cape: measureCoreBodySpan locks core head-to-foot height regardless of overhead weapon or flared cape', () => {
    // Baseline front standing character (head y=20..36, torso/legs y=36..84 -> height 64)
    const baseFront = makeBuf(96, 96, (x, y) => {
      if (x >= 38 && x < 58 && y >= 20 && y < 84) return [160, 120, 95, 255]
      return [0, 0, 0, 0]
    })

    // Side view with tall thin spear + wide overhead spearhead & crossguard extending up to y=4!
    const spearSide = makeBuf(96, 96, (x, y) => {
      if (x >= 40 && x < 56 && y >= 20 && y < 84) return [160, 120, 95, 255] // exact same 64px body
      if (x >= 68 && x < 72 && y >= 6 && y < 78) return [180, 210, 240, 255] // spear shaft
      if (x >= 64 && x < 76 && y >= 4 && y < 14) return [220, 240, 255, 255] // wide spearhead above head
      return [0, 0, 0, 0]
    })

    // Back view with wide flared cape (width 56px at hem, same head-to-foot y=20..84)
    const wideCapeBack = makeBuf(96, 96, (x, y) => {
      if (x >= 39 && x < 57 && y >= 20 && y < 38) return [160, 120, 95, 255] // head & shoulders
      if (y >= 38 && y < 84) {
        const half = 12 + Math.round(((y - 38) / 46) * 20)
        if (x >= 48 - half && x < 48 + half) return [140, 40, 50, 255]
      }
      return [0, 0, 0, 0]
    })

    const spanFront = measureCoreBodySpan(baseFront)
    const spanSpear = measureCoreBodySpan(spearSide)
    const spanCape = measureCoreBodySpan(wideCapeBack)

    expect(spanFront).not.toBeNull()
    expect(spanSpear).not.toBeNull()
    expect(spanCape).not.toBeNull()
    expect(Math.abs(spanSpear!.bodyHeight - spanFront!.bodyHeight)).toBeLessThanOrEqual(3)
    expect(Math.abs(spanCape!.bodyHeight - spanFront!.bodyHeight)).toBeLessThanOrEqual(3)
  })

  it('mut_edt_transparent_halo_kill: removes black/white RGB halo around HD-2D sprite edges without altering silhouette alpha', () => {
    const sprite = makeBuf(24, 24, (x, y) => {
      if (x >= 6 && x < 18 && y >= 6 && y < 18) return [240, 185, 65, 255] // golden armor
      if (x >= 5 && x < 19 && y >= 5 && y < 19) return [255, 255, 255, 110] // contaminated white AA rim
      return [0, 0, 0, 0] // black transparent exterior
    })

    const cleaned = bleedRgbaTransparentPixels(cleanFringeBleed(sprite, 10, 180), 16)
    // Exterior alpha=0 corner now holds golden RGB (zero GPU bilinear black halo!)
    expect(cleaned.data[3]).toBe(0)
    expect(cleaned.data[0]).toBe(240)
    expect(cleaned.data[1]).toBe(185)
    expect(cleaned.data[2]).toBe(65)
    // Semi-transparent edge pixel keeps exact alpha=110 with pure golden RGB (zero white halo!)
    const rimO = (5 * 24 + 12) * 4
    expect(cleaned.data[rimO + 3]).toBe(110)
    expect(cleaned.data[rimO]).toBe(240)
    expect(cleaned.data[rimO + 1]).toBe(185)
  })

  it('mut_telea_hole_inpaint_accuracy: smoothly repairs a magenta blotch inside a shaded gradient surface', () => {
    const w = 24
    const h = 24
    const mask = new Uint8Array(w * h)
    const src = makeBuf(w, h, (x, y) => {
      const inHole = x >= 10 && x < 14 && y >= 10 && y < 14
      if (inHole) {
        mask[y * w + x] = 1
        return [255, 0, 255, 255]
      }
      return [60 + x * 4, 100 + y * 3, 180, 255]
    })

    const repaired = inpaintTelea(src, mask, 4)
    const cx = 12
    const cy = 12
    const o = (cy * w + cx) * 4
    const expectedR = 60 + cx * 4
    const expectedG = 100 + cy * 3
    expect(Math.abs(repaired.data[o] - expectedR)).toBeLessThan(14)
    expect(Math.abs(repaired.data[o + 1] - expectedG)).toBeLessThan(14)
    expect(Math.abs(repaired.data[o + 2] - 180)).toBeLessThan(10)
  })
})
