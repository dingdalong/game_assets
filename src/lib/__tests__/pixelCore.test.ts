import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  applyPixelOutline,
  composeSpriteSheet,
  createPixelBuffer,
  getOpaqueBBox,
  hexToRgb,
  measureCoreBodySpan,
  mirrorHorizontal,
  processSpriteBatch,
  quantizeGlobalPalette,
  removeChromaBackground,
  sliceGridBuffer,
} from '../pixelCore'
import { buildAtlasJson, buildGodot4SpriteFramesTres } from '../exporters'
import { generateDemoPack } from '../demoSprites'
import {
  measureLowerHalfDiffRatio,
  renderSingleWalkPoseGuideBase64,
  renderTurnaroundGuideBase64,
  renderWalkGaitGuideBase64,
  stitchHorizontalPngsToDataUrl,
} from '../../../server/services/templateRenderer'
import {
  padSquareAnchorTo16x9PngBuffer,
  selectBestWalkCycleIndices,
} from '../../../server/services/videoWalkPipeline'
import type { PixelProcessConfig } from '@shared/types'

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

  it('quantizes high-res demo sprites (Retro 32px & HD-2D 96px) into target grid, locks global palette, and aligns feet', () => {
    // Tier A: Retro 32px (4 frames)
    const retroPack = generateDemoPack('retro-knight', 4, 32)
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

    const retroRes = processSpriteBatch(retroPack.rawWalkFrames.S, retroConfig)
    expect(retroRes.frames).toHaveLength(4)
    expect(retroRes.frames[0].width).toBe(32)
    expect(retroRes.palette.length).toBeLessThanOrEqual(16)

    // Tier B: HD-2D 96px (6 frames)
    const hdPack = generateDemoPack('hd-valkyrie', 6, 96)
    const hdConfig: PixelProcessConfig = {
      ...retroConfig,
      targetSize: 96,
      maxColors: 48,
    }
    const hdRes = processSpriteBatch(hdPack.rawWalkFrames.S, hdConfig)
    expect(hdRes.frames).toHaveLength(6)
    expect(hdRes.frames[0].width).toBe(96)
    expect(hdRes.frames[0].height).toBe(96)
    expect(hdRes.palette.length).toBeLessThanOrEqual(48)

    // Verify feet baseline locked near y = 96 - 1 - footMarginPx (93)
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
})

describe('engine exporters & server template renderer', () => {
  it('generates valid TexturePacker JSON Atlas and Godot 4 .tres SpriteFrames', () => {
    const atlas = buildAtlasJson({
      characterName: 'Azure Knight',
      sheetFilename: 'azure_knight_8dir_48px.png',
      frameSize: 48,
      frameCount: 4,
      fps: 8,
    })
    const frames = atlas.frames as Record<string, unknown>
    const animations = atlas.animations as Record<string, string[]>
    expect(Object.keys(frames)).toHaveLength(32)
    expect(animations.walk_s).toHaveLength(4)
    expect(animations.walk_ne).toHaveLength(4)

    const tres = buildGodot4SpriteFramesTres({
      sheetFilename: 'azure_knight_8dir_48px.png',
      frameSize: 48,
      frameCount: 4,
      fps: 8,
    })
    expect(tres).toContain('[gd_resource type="SpriteFrames"')
    expect(tres).toContain('path="res://azure_knight_8dir_48px.png"')
    expect(tres).toContain('"name": &"walk_s"')
    expect(tres).toContain('"name": &"walk_se"')
    expect(tres).toContain('"name": &"idle_nw"')
  })

  it('renders valid PNG pose blueprints for 4:1 turnaround and 3:2 6-frame gait guides', () => {
    const turnaroundPng = PNG.sync.read(
      Buffer.from(renderTurnaroundGuideBase64(['SE', 'E', 'NE', 'N']), 'base64')
    )
    expect(turnaroundPng.width).toBe(1024)
    expect(turnaroundPng.height).toBe(256)

    const walk4Png = PNG.sync.read(Buffer.from(renderWalkGaitGuideBase64('E', 4), 'base64'))
    expect(walk4Png.width).toBe(1024)
    expect(walk4Png.height).toBe(256)

    const walk6Png = PNG.sync.read(Buffer.from(renderWalkGaitGuideBase64('NW', 6), 'base64'))
    expect(walk6Png.width).toBe(768)
    expect(walk6Png.height).toBe(512)

    const stepAB64 = renderSingleWalkPoseGuideBase64('E', 'step_a')
    const stepBB64 = renderSingleWalkPoseGuideBase64('E', 'step_b')
    const stepAPng = PNG.sync.read(Buffer.from(stepAB64, 'base64'))
    const stepBPng = PNG.sync.read(Buffer.from(stepBB64, 'base64'))
    expect(stepAPng.width).toBe(256)
    expect(stepBPng.height).toBe(256)

    const stepAUrl = `data:image/png;base64,${stepAB64}`
    const stepBUrl = `data:image/png;base64,${stepBB64}`
    const stitched = stitchHorizontalPngsToDataUrl([stepAUrl, stepAUrl, stepBUrl, stepAUrl], 384)
    const stitchedPng = PNG.sync.read(Buffer.from(stitched.split(',')[1], 'base64'))
    expect(stitchedPng.width).toBe(1536)
    expect(stitchedPng.height).toBe(384)

    // Identical frames yield 0 lower-half diff; opposite-leg step_a vs step_b yields clear diff
    expect(measureLowerHalfDiffRatio(stepAUrl, stepAUrl, '#F5F7FA')).toBe(0)
    expect(measureLowerHalfDiffRatio(stepAUrl, stepBUrl, '#F5F7FA')).toBeGreaterThan(0.35)
  })

  it('pads 1:1 anchor to 16:9 chroma frame and extracts one seamless walk cycle via SSM', () => {
    // 1. Verify 1:1 -> 16:9 padding preserves exact chroma corners & dimensions
    const square = new PNG({ width: 64, height: 64 })
    for (let i = 0; i < 64 * 64 * 4; i += 4) {
      square.data[i] = 255
      square.data[i + 1] = 0
      square.data[i + 2] = 255
      square.data[i + 3] = 255
    }
    const anchorUrl = `data:image/png;base64,${PNG.sync.write(square).toString('base64')}`
    const padded = PNG.sync.read(padSquareAnchorTo16x9PngBuffer(anchorUrl, '#FF00FF', 320, 180))
    expect(padded.width).toBe(320)
    expect(padded.height).toBe(180)
    expect(padded.data[0]).toBe(255)
    expect(padded.data[1]).toBe(0)
    expect(padded.data[2]).toBe(255)

    // 2. Build a synthetic 60-frame walking oscillator (exact period = 24 frames, opposite legs at +12!)
    const synthFrames: PNG[] = []
    for (let t = 0; t < 60; t++) {
      const p = new PNG({ width: 64, height: 64 })
      for (let i = 0; i < 64 * 64 * 4; i += 4) {
        p.data[i] = 255
        p.data[i + 1] = 0
        p.data[i + 2] = 255
        p.data[i + 3] = 255
      }
      const phase = ((t - 6) / 24) * Math.PI * 2
      const active = t >= 6 && t <= 54
      const lx = active ? Math.round(28 + Math.sin(phase) * 14) : 28
      const rx = active ? Math.round(28 - Math.sin(phase) * 14) : 28
      // Torso (upper half) + Left amber leg & Right blue leg (lower half)
      const paint = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
        for (let y = y0; y < y0 + h; y++) {
          for (let x = x0; x < x0 + w; x++) {
            const idx = (y * 64 + x) * 4
            p.data[idx] = r
            p.data[idx + 1] = g
            p.data[idx + 2] = b
            p.data[idx + 3] = 255
          }
        }
      }
      paint(24, 14, 16, 20, 120, 130, 150) // torso
      paint(lx, 36, 7, 20, 240, 170, 30) // left leg
      paint(rx, 36, 7, 20, 40, 80, 160) // right leg
      synthFrames.push(p)
    }

    const meta = selectBestWalkCycleIndices(synthFrames, 8, '#FF00FF')
    expect(meta.selectedIndices).toHaveLength(8)
    // Should lock closely onto the true 24-frame full cycle (NOT 12-frame half cycle!)
    expect(meta.period).toBeGreaterThanOrEqual(21)
    expect(meta.period).toBeLessThanOrEqual(27)
    expect(meta.seamError).toBeLessThan(0.08)
    expect(meta.halfCycleDiff).toBeGreaterThan(meta.seamError * 2)
  })
})
