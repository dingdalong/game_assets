import { describe, expect, it } from 'vitest'
import {
  applyPixelOutline,
  composeSpriteSheet,
  createPixelBuffer,
  getOpaqueBBox,
  hexToRgb,
  matchGroupFramesToAnchorColor,
  measureCoreBodySpan,
  mirrorHorizontal,
  processSpriteBatch,
  quantizeGlobalPalette,
  removeChromaBackground,
  sliceGridBuffer,
} from '../pixelCore.js'
import { resolveImmediateProcessConfig, type PixelProcessConfig } from '../types.js'

function generateNonMagentaPalette(count: number): string[] {
  const result: string[] = []
  const steps = [24, 68, 112, 156, 200, 236]
  for (const r of steps) {
    for (const g of steps) {
      for (const b of steps) {
        // Stay far from chroma magenta (#FF00FF) so flood-fill / despill never alters these swatches
        if (r > 130 && b > 130 && g < 130) continue
        result.push(
          `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
        )
        if (result.length >= count) return result
      }
    }
  }
  return result
}

function countUniqueOpaqueColors(frames: readonly ReturnType<typeof createPixelBuffer>[]): number {
  const seen = new Set<number>()
  for (const f of frames) {
    for (let i = 0; i < f.data.length; i += 4) {
      if (f.data[i + 3] >= 128) {
        seen.add((f.data[i] << 16) | (f.data[i + 1] << 8) | f.data[i + 2])
      }
    }
  }
  return seen.size
}

function makeSyntheticWalkFrames(frameCount: number, size: number, colors: readonly string[]) {
  const frames: ReturnType<typeof createPixelBuffer>[] = []
  const cell = Math.max(4, Math.floor(size / 24))
  for (let i = 0; i < frameCount; i++) {
    const buf = createPixelBuffer(size, size)
    fillRect(buf, 0, 0, size, size, '#FF00FF')
    const bob = i % 2 === 0 ? 0 : Math.max(1, Math.round(size * 0.02))
    const stride =
      i % 2 === 0 ? -Math.max(1, Math.round(size * 0.04)) : Math.max(1, Math.round(size * 0.04))
    // Head
    fillRect(
      buf,
      Math.round(size * 0.36),
      Math.round(size * 0.14) - bob,
      Math.round(size * 0.28),
      Math.round(size * 0.2),
      colors[0]
    )
    // Torso mosaic: 2D grid of solid swatches large enough to survive majority downsampling
    const torsoX = Math.round(size * 0.24)
    const torsoY = Math.round(size * 0.34) - bob
    const torsoW = Math.round(size * 0.52)
    const torsoH = Math.round(size * 0.32)
    fillRect(buf, torsoX, torsoY, torsoW, torsoH, colors[1 % colors.length])
    const cols = Math.max(1, Math.floor(torsoW / cell))
    const rows = Math.max(1, Math.floor(torsoH / cell))
    for (let idx = 0; idx < colors.length; idx++) {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      if (row >= rows) break
      fillRect(buf, torsoX + col * cell, torsoY + row * cell, cell, cell, colors[idx])
    }
    // Legs
    fillRect(
      buf,
      Math.round(size * 0.33) + stride,
      Math.round(size * 0.66) - bob,
      Math.round(size * 0.12),
      Math.round(size * 0.2),
      colors[2 % colors.length]
    )
    fillRect(
      buf,
      Math.round(size * 0.55) - stride,
      Math.round(size * 0.66) - bob,
      Math.round(size * 0.12),
      Math.round(size * 0.2),
      colors[3 % colors.length]
    )
    frames.push(buf)
  }
  return frames
}

function fillRect(
  buf: ReturnType<typeof createPixelBuffer>,
  x0: number,
  y0: number,
  w: number,
  h: number,
  hex: string
) {
  const { r, g, b } = hexToRgb(hex)
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const p = (y * buf.width + x) * 4
      buf.data[p] = r
      buf.data[p + 1] = g
      buf.data[p + 2] = b
      buf.data[p + 3] = 255
    }
  }
}

describe('pixelCore true-pixel post-processing engine', () => {
  it('removes outer chroma magenta via flood-fill without puncturing protected interior pixels', () => {
    const buf = createPixelBuffer(32, 32)
    fillRect(buf, 0, 0, 32, 32, '#FF00FF') // solid magenta bg
    fillRect(buf, 8, 6, 16, 20, '#3366CC') // blue torso
    fillRect(buf, 14, 14, 4, 4, '#CC44AA') // reddish-purple gem inside torso (should remain opaque!)

    const cleaned = removeChromaBackground(buf, '#FF00FF', 65, 60)

    // Corner background should be transparent
    expect(cleaned.data[3]).toBe(0)
    // Interior torso pixel should stay fully opaque
    const centerIdx = (15 * 32 + 15) * 4
    expect(cleaned.data[centerIdx + 3]).toBe(255)
    // Tight bbox should match torso
    const bbox = getOpaqueBBox(cleaned)
    expect(bbox).not.toBeNull()
    expect(bbox!.minX).toBeGreaterThanOrEqual(7)
    expect(bbox!.maxX).toBeLessThanOrEqual(24)
  })

  it('slices a 4:1 sheet into 4 equal tiles and mirrors horizontally accurately', () => {
    const sheet = createPixelBuffer(128, 32)
    fillRect(sheet, 2, 4, 4, 4, '#FF0000') // tile 0 left marker
    fillRect(sheet, 64 + 10, 4, 4, 4, '#00FF00') // tile 2 marker

    const tiles = sliceGridBuffer(sheet, 4, 1)
    expect(tiles).toHaveLength(4)
    expect(tiles[0].width).toBe(32)
    expect(tiles[0].height).toBe(32)

    const mirrored = mirrorHorizontal(tiles[0])
    // Original marker was at x=2..5, mirrored should appear at x=26..29
    const mirroredPx = (5 * 32 + 28) * 4
    expect(mirrored.data[mirroredPx]).toBe(255)
    expect(mirrored.data[mirroredPx + 3]).toBe(255)
  })

  it('quantizes high-res synthetic sprites (Retro 32px & HD-2D 96px) into target grid, locks global palette, and aligns feet', () => {
    const retroColors = generateNonMagentaPalette(36)
    const hdColors = generateNonMagentaPalette(72)

    // Tier A: Retro 32px (4 frames)
    const retroRawFrames = makeSyntheticWalkFrames(4, 128, retroColors)
    const retroConfig: PixelProcessConfig = {
      removeBackground: true,
      chromaHex: 'auto',
      chromaTolerance: 72,
      despillStrength: 65,
      quantizeToGrid: true,
      targetSize: 32,
      sampleMethod: 'majority',
      lockGlobalPalette: true,
      maxColors: 16,
      alignFeetBaseline: true,
      footMarginPx: 2,
      addOutline: false,
      outlineColor: '#14182E',
    }

    // Confirm downsampled input strictly exceeds maxColors before quantization so quantizeGlobalPalette truly runs
    const retroUnquantized = processSpriteBatch(retroRawFrames, {
      ...retroConfig,
      lockGlobalPalette: false,
    })
    expect(countUniqueOpaqueColors(retroUnquantized.frames)).toBeGreaterThan(16)

    const retroRes = processSpriteBatch(retroRawFrames, retroConfig)
    expect(retroRes.frames).toHaveLength(4)
    expect(retroRes.frames[0].width).toBe(32)
    expect(retroRes.palette.length).toBeGreaterThan(0)
    expect(retroRes.palette.length).toBeLessThanOrEqual(16)
    expect(countUniqueOpaqueColors(retroRes.frames)).toBeLessThanOrEqual(16)

    // Verify Retro 32px feet baseline locked near y = 32 - 1 - footMarginPx (29)
    for (const f of retroRes.frames) {
      const bb = getOpaqueBBox(f)
      expect(bb).not.toBeNull()
      expect(bb!.maxY).toBeGreaterThanOrEqual(27)
      expect(bb!.maxY).toBeLessThanOrEqual(30)
    }

    // Tier B: HD-2D 96px (6 frames)
    const hdRawFrames = makeSyntheticWalkFrames(6, 192, hdColors)
    const hdConfig: PixelProcessConfig = {
      ...retroConfig,
      targetSize: 96,
      maxColors: 48,
    }
    const hdUnquantized = processSpriteBatch(hdRawFrames, {
      ...hdConfig,
      lockGlobalPalette: false,
    })
    expect(countUniqueOpaqueColors(hdUnquantized.frames)).toBeGreaterThan(48)

    const hdRes = processSpriteBatch(hdRawFrames, hdConfig)
    expect(hdRes.frames).toHaveLength(6)
    expect(hdRes.frames[0].width).toBe(96)
    expect(hdRes.frames[0].height).toBe(96)
    expect(hdRes.palette.length).toBeGreaterThan(0)
    expect(hdRes.palette.length).toBeLessThanOrEqual(48)
    expect(countUniqueOpaqueColors(hdRes.frames)).toBeLessThanOrEqual(48)

    // Verify HD-2D 96px feet baseline locked near y = 96 - 1 - footMarginPx (93)
    for (const f of hdRes.frames) {
      const bb = getOpaqueBBox(f)
      expect(bb).not.toBeNull()
      expect(bb!.maxY).toBeGreaterThanOrEqual(90)
      expect(bb!.maxY).toBeLessThanOrEqual(94)
    }

    // Verify 1px outline expands silhouette without overflowing
    const outlined = applyPixelOutline(retroRes.frames[0], '#000000')
    expect(outlined.width).toBe(32)
    const bbBefore = getOpaqueBBox(retroRes.frames[0])!
    const bbAfter = getOpaqueBBox(outlined)!
    expect(bbAfter.width).toBeGreaterThanOrEqual(bbBefore.width)
  })

  it('locks global palette strictly within maxColors and composes 8x4 sheet', () => {
    const f1 = createPixelBuffer(16, 16)
    const f2 = createPixelBuffer(16, 16)
    for (let i = 0; i < 16; i++) {
      fillRect(f1, i, 0, 1, 16, `#${(i * 15).toString(16).padStart(2, '0')}4080`)
      fillRect(f2, i, 0, 1, 16, `#80${(i * 15).toString(16).padStart(2, '0')}40`)
    }
    const { frames, palette } = quantizeGlobalPalette([f1, f2], 8)
    expect(palette.length).toBeLessThanOrEqual(8)

    const sheet = composeSpriteSheet(Array.from({ length: 8 }, () => [frames[0], frames[1], frames[0], frames[1]]))
    expect(sheet.width).toBe(64)
    expect(sheet.height).toBe(128)
  })

  it('peels dark-purple AA fringe and enclosed magenta holes while preserving crimson cape pixels', () => {
    // Use 240x240 high-res buffer to exercise multi-pass high-res AA fringe peeling
    const buf = createPixelBuffer(240, 240)
    fillRect(buf, 0, 0, 240, 240, '#FF00FF') // solid magenta background
    // 2px anti-aliased dark-purple fringe band surrounding sprite (simulates AI dark outline + magenta AA)
    fillRect(buf, 58, 58, 124, 124, '#7B2088')
    fillRect(buf, 60, 60, 120, 120, '#1E1C2A') // crisp dark outline
    fillRect(buf, 64, 64, 112, 112, '#D82436') // vibrant crimson battle cape (must survive intact!)
    // Enclosed magenta gap trapped between arm & spear loop (with thin AA rim)
    fillRect(buf, 100, 100, 24, 24, '#A812B0')
    fillRect(buf, 102, 102, 20, 20, '#FF00FF')

    const cleaned = removeChromaBackground(buf, '#FF00FF', 58, 65)

    // Outer purple AA fringe band must be completely stripped
    expect(cleaned.data[(58 * 240 + 100) * 4 + 3]).toBe(0)
    expect(cleaned.data[(59 * 240 + 100) * 4 + 3]).toBe(0)
    // Enclosed magenta hole and its purple AA rim must be cleared
    expect(cleaned.data[(110 * 240 + 110) * 4 + 3]).toBe(0)
    expect(cleaned.data[(100 * 240 + 110) * 4 + 3]).toBe(0)
    // Crimson cape pixels must remain 100% opaque and true crimson
    const capeIdx = (70 * 240 + 70) * 4
    expect(cleaned.data[capeIdx + 3]).toBe(255)
    expect(cleaned.data[capeIdx]).toBe(0xd8)
    expect(cleaned.data[capeIdx + 1]).toBe(0x24)
    expect(cleaned.data[capeIdx + 2]).toBe(0x36)
  })

  it('locks cross-direction core head-to-foot body height even when one angle has a tall thin spear and different scale', () => {
    const makeChar = (bodyTopY: number, bodyH: number, bodyW: number, withTallSpear: boolean) => {
      const b = createPixelBuffer(256, 256)
      fillRect(b, 0, 0, 256, 256, '#FF00FF')
      // Solid torso + legs block
      fillRect(b, Math.round(128 - bodyW / 2), bodyTopY, bodyW, bodyH, '#446699')
      if (withTallSpear) {
        // Thin 4px-wide upright spear rising 36px above head crown
        fillRect(b, Math.round(128 - bodyW / 2) - 10, bodyTopY - 36, 4, bodyH + 36, '#4DE8FF')
      }
      return b
    }

    // Direction S: tall body (160px) + tall upright spear; Direction N: 15% shorter body (136px)
    const dirS = makeChar(66, 160, 72, true)
    const dirN = makeChar(84, 136, 64, false)

    const cfg: PixelProcessConfig = {
      removeBackground: true,
      chromaHex: '#FF00FF',
      chromaTolerance: 58,
      despillStrength: 65,
      quantizeToGrid: true,
      targetSize: 96,
      sampleMethod: 'majority',
      lockGlobalPalette: false,
      maxColors: 32,
      alignFeetBaseline: true,
      footMarginPx: 2,
      addOutline: false,
      outlineColor: '#1E1C2A',
    }

    const res = processSpriteBatch([dirS, dirN], cfg, ['S', 'N'])
    const spanS = measureCoreBodySpan(res.frames[0])!
    const spanN = measureCoreBodySpan(res.frames[1])!

    // Core body heights across directions must match closely (within +/- 2px)
    expect(Math.abs(spanS.bodyHeight - spanN.bodyHeight)).toBeLessThanOrEqual(2)
    // Foot baselines must both lock near y = 93
    expect(Math.abs(spanS.coreMaxY - spanN.coreMaxY)).toBeLessThanOrEqual(2)
    // Tall spear tip must remain inside canvas (not clipped off top)
    expect(spanS.totalBBox.minY).toBeGreaterThanOrEqual(1)
    expect(spanS.headClearance).toBeGreaterThanOrEqual(8)
  })

  it('processSpriteBatch avoids mutating native-transparent inputs and clones safely on passthrough', () => {
    const src = createPixelBuffer(32, 32)
    // Native transparent border + opaque character box in center
    for (let y = 6; y <= 26; y++) {
      for (let x = 10; x <= 21; x++) {
        const idx = (y * 32 + x) * 4
        src.data[idx] = 80
        src.data[idx + 1] = 180
        src.data[idx + 2] = 240
        src.data[idx + 3] = 255
      }
    }
    const snapshot = new Uint8ClampedArray(src.data)

    // Passthrough branch: pixel mode, quantizeToGrid=false, exact targetSize
    const passRes = processSpriteBatch([src], {
      outputMode: 'pixel',
      targetSize: 32,
      removeBackground: true,
      chromaHex: '#00FF00',
      chromaTolerance: 0.25,
      despillStrength: 0.5,
      quantizeToGrid: false,
      sampleMethod: 'center',
      lockGlobalPalette: false,
      maxColors: 16,
      alignFeetBaseline: false,
      verticalAlignMode: 'lock_feet',
      footMarginPx: 2,
      addOutline: true,
      outlineColor: '#111111',
    })
    expect(passRes.frames[0]).not.toBe(src)
    expect(Array.from(src.data)).toEqual(Array.from(snapshot))

    // HD smooth branch also keeps input immutable while skipping unnecessary upfront clone
    const hdRes = processSpriteBatch([src], {
      outputMode: 'hd_smooth',
      targetSize: 64,
      removeBackground: true,
      chromaHex: '#00FF00',
      chromaTolerance: 0.25,
      despillStrength: 0.5,
      quantizeToGrid: false,
      sampleMethod: 'center',
      lockGlobalPalette: false,
      maxColors: 16,
      alignFeetBaseline: true,
      verticalAlignMode: 'lock_feet',
      footMarginPx: 2,
      addOutline: false,
      outlineColor: '#111111',
    })
    expect(hdRes.frames[0].width).toBe(64)
    expect(getOpaqueBBox(hdRes.frames[0])).not.toBeNull()
    expect(Array.from(src.data)).toEqual(Array.from(snapshot))
  })

  it('locks camera-space horizontal pivot and ground baseline across video frames so swaying capes or weapons never float stationary feet', () => {
    // Reproduce the exact real-world bug: stationary body & boots at x=[240..300], y=[120..420],
    // while a trailing cape on the left sways 40px inward/outward AND an attack blade swings right!
    const capeOffsets = [0, 8, 22, 36, 28, 14, 4, 0]
    const makeVideoFrame = (capeLeftDelta: number) => {
      const b = createPixelBuffer(512, 512)
      fillRect(b, 0, 0, 512, 512, '#00FF00')
      // Stationary head & torso & boots (ZERO motion in source camera space!)
      fillRect(b, 240, 120, 60, 300, '#E2E8F0')
      // Distinct crimson boot bar at very bottom [248..292, y=406..420]
      fillRect(b, 248, 406, 44, 14, '#DC2626')
      // Trailing blue cape extending left from x=240 down to x=(160 + capeLeftDelta)
      const capeLeft = 160 + capeLeftDelta
      fillRect(b, capeLeft, 180, 240 - capeLeft, 200, '#2563EB')
      return b
    }

    const rawSeq = capeOffsets.map(makeVideoFrame)

    const measureRedBootCenter = (buf: ReturnType<typeof createPixelBuffer>) => {
      let minX = 999
      let maxX = -1
      let maxY = -1
      for (let y = 0; y < buf.height; y++) {
        for (let x = 0; x < buf.width; x++) {
          const p = (y * buf.width + x) * 4
          if (buf.data[p + 3] >= 128 && buf.data[p] > 180 && buf.data[p + 1] < 80 && buf.data[p + 2] < 80) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y > maxY) maxY = y
          }
        }
      }
      return { minX, maxX, cx: (minX + maxX) / 2, maxY }
    }

    // 1. HD 2D smooth (Lanczos3) mode
    const hdOut = processSpriteBatch(
      rawSeq,
      {
        outputMode: 'hd_smooth',
        removeBackground: true,
        chromaHex: '#00FF00',
        chromaTolerance: 70,
        despillStrength: 60,
        quantizeToGrid: false,
        targetSize: 256,
        sampleMethod: 'majority',
        lockGlobalPalette: false,
        maxColors: 32,
        alignFeetBaseline: true,
        footMarginPx: 4,
        addOutline: false,
        outlineColor: '#1E1C2A',
      },
      Array(8).fill('E'),
      { fixedTargetBodyPx: 160 }
    )
    const hdBoots = hdOut.frames.map(measureRedBootCenter)
    const hdCxSpread = Math.max(...hdBoots.map((b) => b.cx)) - Math.min(...hdBoots.map((b) => b.cx))
    const hdYSpread = Math.max(...hdBoots.map((b) => b.maxY)) - Math.min(...hdBoots.map((b) => b.maxY))
    expect(hdCxSpread).toBe(0)
    expect(hdYSpread).toBe(0)

    // 2. Pixel Art quantized mode
    const pxOut = processSpriteBatch(
      rawSeq,
      {
        outputMode: 'pixel',
        removeBackground: true,
        chromaHex: '#00FF00',
        chromaTolerance: 70,
        despillStrength: 60,
        quantizeToGrid: true,
        targetSize: 96,
        sampleMethod: 'majority',
        lockGlobalPalette: false,
        maxColors: 32,
        alignFeetBaseline: true,
        footMarginPx: 2,
        addOutline: false,
        outlineColor: '#1E1C2A',
      },
      Array(8).fill('E'),
      { fixedTargetBodyPx: 64 }
    )
    const pxBoots = pxOut.frames.map(measureRedBootCenter)
    const pxCxSpread = Math.max(...pxBoots.map((b) => b.cx)) - Math.min(...pxBoots.map((b) => b.cx))
    const pxYSpread = Math.max(...pxBoots.map((b) => b.maxY)) - Math.min(...pxBoots.map((b) => b.maxY))
    expect(pxCxSpread).toBe(0)
    expect(pxYSpread).toBe(0)
  })

  it('measureCoreBodySpan ignores overhead broad spearheads & crossguards, and matchGroupFramesToAnchorColor restores MP4 dullness without outline washout', () => {
    // 1. Slim side-profile character (torso 96px wide, head crown y=100, boots y=440 -> real height 340px)
    //    holding an upright spear with a wide 28px diamond spearhead (y=25..78) AND a wide 80px crossguard (y=78..88) above head!
    const makeSideProfile = (withOverheadSpear: boolean) => {
      const b = createPixelBuffer(512, 512)
      // Head dome tapering upward from y=140 (68px wide) to y=100 (28px wide)
      for (let y = 100; y <= 140; y++) {
        const halfW = Math.round(14 + ((y - 100) / 40) * 20)
        fillRect(b, 260 - halfW, y, halfW * 2, 1, '#E6B87A')
      }
      // Solid torso + armor + legs from y=141..440 (96px wide centered at x=260)
      fillRect(b, 212, 141, 96, 300, '#C8D0DC')
      if (withOverheadSpear) {
        // Upright shaft at x=196..202
        fillRect(b, 196, 85, 6, 320, '#94A3B8')
        // Wide diamond spearhead at y=25..76 reaching 28px width (exceeds legacy 25% threshold on slim side profile!)
        for (let y = 25; y <= 76; y++) {
          const halfW = Math.max(1, Math.round(14 - Math.abs(y - 62) * 0.45))
          fillRect(b, 199 - halfW, y, halfW * 2, 1, '#38BDF8')
        }
        // Wide ornate horizontal crossguard right above the head (y=80..88, 76px wide overlapping body column!)
        fillRect(b, 224, 80, 76, 9, '#F5C14C')
      }
      return b
    }

    const plainSpan = measureCoreBodySpan(makeSideProfile(false))
    const spearSpan = measureCoreBodySpan(makeSideProfile(true))
    expect(plainSpan).not.toBeNull()
    expect(spearSpan).not.toBeNull()
    // True crown is y=100; overhead diamond spearhead (y=25..76) and crossguard (y=80..88) MUST be ignored!
    expect(plainSpan!.coreMinY).toBeGreaterThanOrEqual(99)
    expect(plainSpan!.coreMinY).toBeLessThanOrEqual(103)
    expect(Math.abs(spearSpan!.coreMinY - plainSpan!.coreMinY)).toBeLessThanOrEqual(2)
    expect(Math.abs(spearSpan!.bodyHeight - plainSpan!.bodyHeight)).toBeLessThanOrEqual(2)

    // 2. Hue-locked luminance calibration: uniformly dimmer MP4 video frames vs NB3 anchor + bright VFX peak frame,
    //    AND strict zero-hue-shift guarantee when anchor is crimson-cape-heavy while walk exposes cool silver armor!
    const makeCharColors = (
      cape: string,
      hair: string,
      silver: string,
      outline: string,
      withGiantVfx = false
    ) => {
      const b = createPixelBuffer(128, 128)
      fillRect(b, 30, 20, 68, 88, outline)
      fillRect(b, 34, 24, 60, 20, hair)
      fillRect(b, 34, 44, 60, 30, silver)
      fillRect(b, 34, 74, 60, 30, cape)
      if (withGiantVfx) {
        // Huge glowing cyan slash VFX added outside the body on peak attack frame
        fillRect(b, 98, 12, 26, 96, '#7DF9FF')
      }
      return b
    }

    // ~14% uniformly darker MP4 encoding (same hue ratios, lower brightness)
    const nb3Anchor = makeCharColors('#A02A36', '#E0B472', '#CFD6E2', '#0A0A0E')
    const mp4Calm0 = makeCharColors('#89242E', '#C09A62', '#B1B7C2', '#0A0A0E')
    const mp4Calm1 = makeCharColors('#89242E', '#C09A62', '#B1B7C2', '#0A0A0E')
    const mp4PeakVfx = makeCharColors('#89242E', '#C09A62', '#B1B7C2', '#0A0A0E', true)

    const matched = matchGroupFramesToAnchorColor([mp4Calm0, mp4Calm1, mp4PeakVfx], nb3Anchor)
    expect(matched).toHaveLength(3)

    const samplePx = (buf: ReturnType<typeof createPixelBuffer>, x: number, y: number) => {
      const p = (y * buf.width + x) * 4
      return [buf.data[p], buf.data[p + 1], buf.data[p + 2]]
    }
    const distRgb = (a: number[], b: number[]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

    // Uniform luminance lift moves cape & silver much closer to NB3 anchor brightness
    const targetCape = samplePx(nb3Anchor, 60, 88)
    const beforeCape = samplePx(mp4Calm0, 60, 88)
    const afterCape = samplePx(matched[0], 60, 88)
    expect(distRgb(afterCape, targetCape)).toBeLessThan(distRgb(beforeCape, targetCape) * 0.5)

    const targetSilver = samplePx(nb3Anchor, 60, 58)
    const beforeSilver = samplePx(mp4Calm0, 60, 58)
    const afterSilver = samplePx(matched[0], 60, 58)
    expect(distRgb(afterSilver, targetSilver)).toBeLessThan(distRgb(beforeSilver, targetSilver) * 0.5)

    // Deep dark ink outline stays crisp and dark (protected from milky washout)
    const afterOutline = samplePx(matched[0], 31, 58)
    expect(Math.max(...afterOutline)).toBeLessThan(24)

    // Peak VFX frame receives the EXACT same torso color as calm frame 0 (0% frame-to-frame color flicker!)
    expect(samplePx(matched[2], 60, 88)).toEqual(afterCape)
    expect(samplePx(matched[2], 60, 58)).toEqual(afterSilver)

    // NW crimson-cape regression guard: anchor is mostly red cape, walk frame exposes cool silver armor (B > R).
    // Hue-locked scalar gain MUST NEVER shift silver armor toward red/pink!
    const crimsonHeavyAnchor = createPixelBuffer(128, 128)
    fillRect(crimsonHeavyAnchor, 24, 20, 80, 88, '#B82830') // huge crimson cape
    const silverExposedWalk = createPixelBuffer(128, 128)
    fillRect(silverExposedWalk, 24, 20, 80, 88, '#8E98A8') // cool neutral silver (R=142 < G=152 < B=168)
    const [lockedWalk] = matchGroupFramesToAnchorColor([silverExposedWalk], crimsonHeavyAnchor)
    const silverAfter = samplePx(lockedWalk, 64, 64)
    // Cool hue ordering R < G < B and R/B ratio remain locked (ZERO reddish tint!)
    expect(silverAfter[0]).toBeLessThan(silverAfter[1])
    expect(silverAfter[1]).toBeLessThan(silverAfter[2])
    const origRatioRB = 142 / 168
    const afterRatioRB = silverAfter[0] / silverAfter[2]
    expect(Math.abs(afterRatioRB - origRatioRB)).toBeLessThan(0.02)

    // Per-direction opt-in (default OFF): without `matchAnchorColorDirs` stays OFF;
    // enabling only `E` adjusts ONLY `E` and leaves `NW` untouched!
    const baseCfg = {
      outputMode: 'hd_smooth' as const,
      removeBackground: false,
      chromaHex: '#00FF00' as const,
      chromaTolerance: 72,
      despillStrength: 65,
      quantizeToGrid: false,
      targetSize: 128 as const,
      sampleMethod: 'majority' as const,
      lockGlobalPalette: false,
      maxColors: 32,
      alignFeetBaseline: false,
      verticalAlignMode: 'auto' as const,
      footMarginPx: 0,
      addOutline: false,
      outlineColor: '#1A1528',
    }
    const batchDefaultOff = processSpriteBatch([mp4Calm0, mp4Calm1], baseCfg, ['NW', 'E'], {
      referenceAnchorsByGroup: { NW: nb3Anchor, E: nb3Anchor },
    })
    expect(samplePx(batchDefaultOff.frames[0], 60, 58)).toEqual(beforeSilver)
    expect(samplePx(batchDefaultOff.frames[1], 60, 58)).toEqual(beforeSilver)

    const batchOnlyE = processSpriteBatch(
      [mp4Calm0, mp4Calm1],
      { ...baseCfg, matchAnchorColorDirs: { E: true } },
      ['NW', 'E'],
      {
        referenceAnchorsByGroup: { NW: nb3Anchor, E: nb3Anchor },
      }
    )
    expect(samplePx(batchOnlyE.frames[0], 60, 58)).toEqual(beforeSilver) // NW stays untouched
    expect(samplePx(batchOnlyE.frames[1], 60, 58)[0]).toBeGreaterThan(beforeSilver[0] + 6) // E lifted!
  })

  it('systemic height lock handles slim side-spear, crossguard, AND wide-caped front/back views identically, and resolveImmediateProcessConfig prevents stale small-size flashes', () => {
    // Wide-caped front/back view (like S/N walk cycles): real head is 44px wide (y=115..165),
    // while billowing crimson cape flares to 200px wide across the middle band (y=170..380) and boots end at y=435 (real H=321px).
    // Even with a huge cape inflating torsoW to 200px, headMassThr MUST stay height-capped so the head is NEVER skipped!
    const wideCapedFront = createPixelBuffer(512, 512)
    // Thin spear tip above right shoulder (x=175..181, y=90..150)
    fillRect(wideCapedFront, 176, 90, 6, 80, '#38BDF8')
    // Head dome (y=115..165, width 22 -> 46px centered at x=256)
    for (let y = 115; y <= 165; y++) {
      const halfW = Math.round(11 + ((y - 115) / 50) * 12)
      fillRect(wideCapedFront, 256 - halfW, y, halfW * 2, 1, '#E6B87A')
    }
    // Wide billowing cape + shoulders (y=166..385, 200px wide centered at x=256)
    fillRect(wideCapedFront, 156, 166, 200, 220, '#9E1B28')
    // Boots (y=386..435, 56px wide centered at x=256)
    fillRect(wideCapedFront, 228, 386, 56, 50, '#C8D0DC')

    const spanWideCape = measureCoreBodySpan(wideCapedFront)
    expect(spanWideCape).not.toBeNull()
    // Head crown at y=115 MUST be caught cleanly (NOT skipped down to shoulders y=166!)
    expect(spanWideCape!.coreMinY).toBeGreaterThanOrEqual(114)
    expect(spanWideCape!.coreMinY).toBeLessThanOrEqual(120)
    expect(spanWideCape!.coreMaxY).toBeGreaterThanOrEqual(434)
    expect(spanWideCape!.bodyHeight).toBeGreaterThanOrEqual(316)
    expect(spanWideCape!.bodyHeight).toBeLessThanOrEqual(324)

    // Verify resolveImmediateProcessConfig: discrete size/mode hydration bypasses stale 96px deferred config immediately,
    // while continuous slider drags (chromaTolerance / despillStrength / footMarginPx) still keep the deferred copy.
    const stalePixel96 = {
      outputMode: 'pixel' as const,
      removeBackground: true,
      chromaHex: 'auto' as const,
      chromaTolerance: 72,
      despillStrength: 65,
      quantizeToGrid: true,
      targetSize: 96,
      sampleMethod: 'majority' as const,
      lockGlobalPalette: true,
      maxColors: 32,
      alignFeetBaseline: true,
      verticalAlignMode: 'auto' as const,
      footMarginPx: 2,
      addOutline: false,
      outlineColor: '#1A1528',
    }
    const hydratedHd256 = {
      ...stalePixel96,
      outputMode: 'hd_smooth' as const,
      quantizeToGrid: false,
      lockGlobalPalette: false,
      targetSize: 256,
      footMarginPx: 4,
    }
    expect(resolveImmediateProcessConfig(hydratedHd256, stalePixel96)).toBe(hydratedHd256)

    const sizeClick512 = { ...hydratedHd256, targetSize: 512 }
    expect(resolveImmediateProcessConfig(sizeClick512, hydratedHd256)).toBe(sizeClick512)

    const sliderDrag = { ...hydratedHd256, chromaTolerance: 95, despillStrength: 40 }
    expect(resolveImmediateProcessConfig(sliderDrag, hydratedHd256)).toBe(hydratedHd256)

    const perDirToggle = { ...hydratedHd256, matchAnchorColorDirs: { NW: true } }
    expect(resolveImmediateProcessConfig(perDirToggle, hydratedHd256)).toBe(perDirToggle)
  })
})
