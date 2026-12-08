import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  applyPixelOutline,
  composeSpriteSheet,
  createPixelBuffer,
  getOpaqueBBox,
  hexToRgb,
  mirrorHorizontal,
  processSpriteBatch,
  quantizeGlobalPalette,
  removeChromaBackground,
  sliceGridBuffer,
} from '../pixelCore'
import { buildAtlasJson, buildGodot4SpriteFramesTres } from '../exporters'
import { generateDemoPack } from '../demoSprites'
import {
  renderTurnaroundGuideBase64,
  renderWalkGaitGuideBase64,
} from '../../../server/services/templateRenderer'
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
  })
})
