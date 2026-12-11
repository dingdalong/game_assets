import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  CHARACTER_EXPRESSION_PRESETS,
  CHARACTER_PALETTE_SWAP_PRESETS,
  PROP_ICON_CATEGORY_META,
  PROP_ICON_PRESETS,
  type CharacterConfig,
  type PixelProcessConfig,
} from '../../../shared/types.js'
import {
  applyLocalizedEditPatch,
  buildUpperHeadLockMaskPng,
} from '../localizedPatchComposite.js'
import {
  alignPlatform3TileStripPngBuffer,
  buildSceneAutoTilePrompt,
  packIsland3x3AutoTilePngBuffer,
} from '../sceneDirector.js'
import {
  buildCharacterExpressionPrompt,
  buildCharacterPaletteSwapPrompt,
} from '../spriteGenerator.js'
import { pickSafestChromaKeyFromPng } from '../characterDirector.js'
import { sliceAlphaConnectedComponentsPng } from '../sceneLayerMetrics.js'
import {
  alignVfxStripPngBuffer,
  buildVfxSheetPrompt,
} from '../propDirector.js'
import { createProjectStore } from '../../storage/projectStore.js'
import { createSceneStore } from '../../storage/sceneStore.js'
import { createPropStore } from '../../storage/propStore.js'

function makePng(
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number, number]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y)
      const o = (y * width + x) * 4
      png.data[o] = r
      png.data[o + 1] = g
      png.data[o + 2] = b
      png.data[o + 3] = a
    }
  }
  return PNG.sync.write(png)
}

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('Stage 5: Auto-Tile, Character Expressions/Palette Swaps & Soft-Alpha VFX Sheets', () => {
  it('builds distinct 3x3 island & 3-tile platform prompts and aligns 3 unevenly spaced platform tiles to 3x1', () => {
    const islandPrompt = buildSceneAutoTilePrompt({
      prompt: 'emerald mossy cliff island',
      mode: 'island_3x3',
    })
    expect(islandPrompt).toContain('3×3')
    expect(islandPrompt).toContain('Top-Left Outer Corner')
    expect(islandPrompt).toContain('pure native transparent RGBA')

    const platPrompt = buildSceneAutoTilePrompt({
      prompt: 'ancient stone bridge platform',
      mode: 'platform_3tile',
    })
    expect(platPrompt).toContain('EXACTLY THREE (3)')
    expect(platPrompt).toContain('LEFT PIECE')
    expect(platPrompt).toContain('MIDDLE PIECE')
    expect(platPrompt).toContain('RIGHT PIECE')

    // Synthetic 3 unevenly spaced opaque tiles on a transparent 360x120 strip
    const rawPlat = makePng(360, 120, (x, y) => {
      if (y >= 30 && y <= 95) {
        if (x >= 12 && x <= 78) return [120, 160, 90, 255]
        if (x >= 135 && x <= 215) return [110, 150, 85, 255]
        if (x >= 275 && x <= 345) return [100, 140, 80, 255]
      }
      return [0, 0, 0, 0]
    })

    const aligned = alignPlatform3TileStripPngBuffer(rawPlat, 128)
    expect(aligned.aligned).toBe(true)
    expect(aligned.detectedCount).toBe(3)
    const outPng = PNG.sync.read(aligned.pngBuffer)
    expect(outPng.width).toBe(384)
    expect(outPng.height).toBe(128)

    // Verify 3x3 island auto-tile packer closes internal gutters when NB3 draws 9 separated tiles
    const gutteredIsland = makePng(200, 200, (x, y) => {
      const inCol = (x >= 10 && x <= 60) || (x >= 70 && x <= 120) || (x >= 130 && x <= 180)
      const inRow = (y >= 10 && y <= 60) || (y >= 70 && y <= 120) || (y >= 130 && y <= 180)
      return inCol && inRow ? [90, 175, 85, 255] : [0, 0, 0, 0]
    })
    const packed9 = packIsland3x3AutoTilePngBuffer(gutteredIsland, 64)
    expect(packed9.packed).toBe(true)
    expect(packed9.mode).toBe('packed_9_cells')
    const packed9Png = PNG.sync.read(packed9.pngBuffer)
    expect(packed9Png.width).toBe(192)
    expect(packed9Png.height).toBe(192)
    // Seam pixel right at cell boundary x=63 & x=64 must be solid opaque (zero gutter!)
    expect(packed9Png.data[(96 * 192 + 63) * 4 + 3]).toBe(255)
    expect(packed9Png.data[(96 * 192 + 64) * 4 + 3]).toBe(255)

    // Verify tight-crop fallback for 1 continuous island with empty outer border
    const continuousIsland = makePng(160, 160, (x, y) =>
      x >= 30 && x <= 129 && y >= 30 && y <= 129 ? [95, 180, 90, 255] : [0, 0, 0, 0]
    )
    const packed1 = packIsland3x3AutoTilePngBuffer(continuousIsland, 64)
    expect(packed1.packed).toBe(true)
    expect(packed1.mode).toBe('tight_crop_island')
    const packed1Png = PNG.sync.read(packed1.pngBuffer)
    expect(packed1Png.data[3]).toBe(255) // Top-left corner sits flush after tight crop
  })

  it('locks 100% of lower-body character pixels bit-identically on VN facial expression edits', () => {
    // Character occupies y=20..119 inside 128x128 transparent canvas
    const master = makePng(128, 128, (x, y) => {
      if (x >= 44 && x <= 84 && y >= 20 && y <= 55) return [245, 210, 185, 255] // head
      if (x >= 36 && x <= 92 && y >= 56 && y <= 119) return [50, 110, 210, 255] // armor/legs
      return [0, 0, 0, 0]
    })

    const { maskPngBuffer, cutY, bboxTop, bboxBottom } = buildUpperHeadLockMaskPng(master, 0.44)
    expect(bboxTop).toBe(20)
    expect(bboxBottom).toBe(119)
    expect(cutY).toBe(64)

    // Simulated NB3 expression output: new smile in head + unwanted -25% darkening on lower body!
    const aiEdited = makePng(128, 128, (x, y) => {
      if (x >= 44 && x <= 84 && y >= 20 && y <= 55) {
        if (x >= 56 && x <= 72 && y >= 42 && y <= 48) return [230, 80, 95, 255] // smile
        return [245, 210, 185, 255]
      }
      if (x >= 36 && x <= 92 && y >= 56 && y <= 119) return [36, 82, 158, 255] // darkened body!
      return [0, 0, 0, 0]
    })

    const patched = applyLocalizedEditPatch({
      originalPngBuffer: master,
      editedPngBuffer: aiEdited,
      maskPngBuffer,
      featherPx: 0,
      matchBorderColor: false,
    })

    expect(patched.applied).toBe(true)
    expect(patched.untouchedMeanDiff).toBe(0)

    const origPng = PNG.sync.read(master)
    const outPng = PNG.sync.read(patched.compositedPngBuffer)
    // Verify EVERY pixel strictly below cutY is 100% bit-identical to original master
    let lowerDiffCount = 0
    for (let y = cutY + 1; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const o = (y * 128 + x) * 4
        if (
          outPng.data[o] !== origPng.data[o] ||
          outPng.data[o + 1] !== origPng.data[o + 1] ||
          outPng.data[o + 2] !== origPng.data[o + 2] ||
          outPng.data[o + 3] !== origPng.data[o + 3]
        ) {
          lowerDiffCount++
        }
      }
    }
    expect(lowerDiffCount).toBe(0)
    // Verify smile inside head region WAS applied
    const smileOff = (45 * 128 + 64) * 4
    expect(outPng.data[smileOff]).toBe(230)
    expect(outPng.data[smileOff + 1]).toBe(80)

    expect(CHARACTER_EXPRESSION_PRESETS.length).toBeGreaterThanOrEqual(6)
    expect(CHARACTER_PALETTE_SWAP_PRESETS.length).toBeGreaterThanOrEqual(4)
    expect(
      buildCharacterExpressionPrompt({
        expressionLabel: '开心微笑',
        expressionPrompt: 'warm joyful smile',
      })
    ).toContain('BLACK locks the entire body')
    expect(
      buildCharacterPaletteSwapPrompt({
        paletteLabel: '暗影军团',
        palettePrompt: 'obsidian charcoal armor',
      })
    ).toContain('STRICT SILHOUETTE & POSE LOCK RULES')
  })

  it('persists character variants, deletes them, and forks palette swap into a standalone character project', () => {
    const store = createProjectStore(makeTempDir('pf-stage5-proj-'))
    const dummyConfig = {
      prompt: 'test hero',
      style: 'anime_cel',
      perspective: 'topdown_34',
      spriteSize: 128,
      directionMode: 'mirror_5',
      walkFrameCount: 6,
      sourceRenderMode: 'hd_2d_art',
    } as CharacterConfig
    const dummyProcess = {
      targetSize: 128,
      outputMode: 'hd_smooth',
      quantizeToGrid: false,
      lockGlobalPalette: false,
      maxColors: 64,
      chromaTolerance: 42,
      despillStrength: 0.7,
      alignFeetBaseline: true,
      footMarginPx: 0,
      addOutline: false,
      outlineColor: '#14111F',
      chromaHex: 'auto',
    } as PixelProcessConfig

    const proj = store.createProject({
      name: '圣骑士测试',
      config: dummyConfig,
      processConfig: dummyProcess,
    })
    const pngBuf = makePng(32, 32, () => [180, 50, 220, 255])
    const pngDataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`

    const saved = store.saveProjectVariant(proj.id, {
      kind: 'palette_swap',
      label: '暗影军团',
      prompt: 'obsidian armor',
      imageDataUrl: pngDataUrl,
    })
    expect(saved.project.variants?.length).toBe(1)
    expect(saved.variant.imageUrl).toContain(`/api/projects/${proj.id}/asset/variants/`)

    const forked = store.forkVariantToProject(proj.id, saved.variant.id)
    expect(forked.id).not.toBe(proj.id)
    expect(forked.name).toContain('暗影军团')
    expect(forked.assets.hasMaster).toBe(true)
    expect(forked.assets.anchors.S).toBe('anchors/S.png')

    const afterDel = store.deleteProjectVariant(proj.id, saved.variant.id)
    expect(afterDel.variants?.length).toBe(0)
  })

  it('persists scene auto-tile and aligns 6 soft-alpha VFX frames while preserving semi-transparent halos', () => {
    const sceneStore = createSceneStore(makeTempDir('pf-stage5-scene-'))
    const scene = sceneStore.createScene({ name: '岛屿测试' })
    const tilePng = makePng(96, 96, () => [80, 170, 90, 255])
    const withAuto = sceneStore.saveSceneAutoTile(scene.id, {
      mode: 'island_3x3',
      prompt: 'grass island',
      cols: 3,
      rows: 3,
      imageDataUrl: `data:image/png;base64,${tilePng.toString('base64')}`,
    })
    expect(withAuto.autoTile?.mode).toBe('island_3x3')
    expect(withAuto.autoTile?.cols).toBe(3)
    expect(withAuto.autoTile?.rows).toBe(3)
    expect(withAuto.autoTile?.imageUrl).toContain('auto_tile.png')

    expect(PROP_ICON_CATEGORY_META.vfx_sheet.shortLabel).toBe('特效序列帧')
    expect(PROP_ICON_PRESETS.filter((p) => p.category === 'vfx_sheet').length).toBeGreaterThanOrEqual(
      4
    )
    const vfxPrompt = buildVfxSheetPrompt({
      prompt: 'fireball explosion with translucent smoke wisps',
      frameCount: 6,
    })
    expect(vfxPrompt).toContain('6-FRAME HORIZONTAL')
    expect(vfxPrompt).toContain('NATIVE SOFT-ALPHA TRANSPARENCY')

    // Synthetic 6 unevenly spaced soft-alpha fireball frames (core alpha=255 + soft smoke ring alpha=96)
    const centers = [45, 130, 225, 325, 420, 520]
    const rawVfx = makePng(580, 110, (x, y) => {
      for (const cx of centers) {
        const d = Math.hypot(x - cx, y - 55)
        if (d <= 14) return [255, 220, 110, 255]
        if (d <= 24) return [255, 120, 40, 96] // soft translucent smoke/glow halo!
      }
      return [0, 0, 0, 0]
    })

    const alignedVfx = alignVfxStripPngBuffer(rawVfx, 6, 128)
    expect(alignedVfx.aligned).toBe(true)
    expect(alignedVfx.detectedCount).toBe(6)
    const outVfx = PNG.sync.read(alignedVfx.pngBuffer)
    expect(outVfx.width).toBe(128 * 6)
    expect(outVfx.height).toBe(128)

    // Verify genuine soft-alpha semi-transparent pixels (10 < alpha < 245) survived slicing + stitching!
    let softAlphaCount = 0
    for (let i = 3; i < outVfx.data.length; i += 4) {
      if (outVfx.data[i] > 10 && outVfx.data[i] < 245) softAlphaCount++
    }
    expect(softAlphaCount).toBeGreaterThan(200)

    const pStore = createPropStore(makeTempDir('pf-stage5-prop-'))
    const createdVfx = pStore.createProp({
      name: '火球爆裂',
      category: 'vfx_sheet',
      sheetCols: 6,
      sheetRows: 1,
      frameCount: 6,
      fps: 12,
      prompt: 'fireball burst',
      imageDataUrl: `data:image/png;base64,${alignedVfx.pngBuffer.toString('base64')}`,
    })
    expect(createdVfx.category).toBe('vfx_sheet')
    expect(createdVfx.sheetCols).toBe(6)
    expect(createdVfx.frameCount).toBe(6)
    expect(createdVfx.fps).toBe(12)
  })

  it('picks safest chroma key directly from rendered PNG pixels ($0) and aligns mocap strips by core torso X + foot baseline', () => {
    // 1. Crimson-caped silver paladin -> MUST choose #00FF00 green (NEVER #FF00FF magenta!)
    const crimsonPaladin = makePng(128, 128, (x, y) => {
      if (x >= 32 && x <= 96 && y >= 24 && y <= 104) {
        return y > 56 ? [185, 32, 52, 255] : [205, 212, 224, 255]
      }
      return [0, 0, 0, 0]
    })
    const crimsonPick = pickSafestChromaKeyFromPng(crimsonPaladin, '#FF00FF')
    expect(crimsonPick.chromaHex).toBe('#00FF00')
    expect(crimsonPick.scores['#00FF00']).toBeLessThan(crimsonPick.scores['#FF00FF'])

    // 2. Emerald-green forest ranger -> MUST choose #FF00FF magenta
    const greenRanger = makePng(128, 128, (x, y) => {
      if (x >= 32 && x <= 96 && y >= 24 && y <= 104) {
        return [42, 178, 72, 255]
      }
      return [0, 0, 0, 0]
    })
    expect(pickSafestChromaKeyFromPng(greenRanger, '#00FF00').chromaHex).toBe('#FF00FF')

    // 3. Crimson/magenta-red + forest-green hero -> MUST choose #00FFFF cyan
    const redGreenHero = makePng(128, 128, (x, y) => {
      if (x >= 32 && x <= 96 && y >= 24 && y <= 104) {
        return x < 64 ? [205, 36, 86, 255] : [56, 185, 42, 255]
      }
      return [0, 0, 0, 0]
    })
    expect(pickSafestChromaKeyFromPng(redGreenHero, '#00FF00').chromaHex).toBe('#00FFFF')

    // 4. torso_baseline alignment prevents billowing capes (like SW) from shoving character horizontally!
    // Frame 0: compact torso centered at x=60 (x=48..72, y=20..100)
    // Frame 1: identical torso centered at x=210 (x=198..222, y=20..100) + thin long billowing cape extending 34px right (x=223..256, y=68..96)
    const swayingStrip = makePng(300, 120, (x, y) => {
      // Frame 0 torso + legs
      if (x >= 48 && x <= 72 && y >= 20 && y <= 100) return [190, 200, 215, 255]
      // Frame 1 torso + legs
      if (x >= 198 && x <= 222 && y >= 20 && y <= 100) return [190, 200, 215, 255]
      // Frame 1 cape billowing right ONLY in lower half (below torso band!)
      if (x >= 223 && x <= 256 && y >= 68 && y <= 96) return [180, 28, 42, 255]
      return [0, 0, 0, 0]
    })

    const alignedFrames = sliceAlphaConnectedComponentsPng(swayingStrip, {
      expectedCount: 2,
      maxComponents: 2,
      readingOrder: 'horizontal',
      squareOutput: true,
      paddingRatio: 0.1,
      alignMode: 'torso_baseline',
    })
    expect(alignedFrames).toHaveLength(2)
    const f0 = PNG.sync.read(alignedFrames[0].pngBuffer)
    const f1 = PNG.sync.read(alignedFrames[1].pngBuffer)
    // Shared uniform cell dimensions across all frames (0% scale drift!)
    expect(f0.width).toBe(f1.width)
    expect(f0.height).toBe(f1.height)

    // Measure torso left-edge X (at y = mid-head/shoulder where cape isn't present) and bottom boot Y in both output frames
    const measureTorsoEdgeAndFoot = (png: PNG) => {
      let minY = png.height
      let maxY = -1
      for (let y = 0; y < png.height; y++) {
        for (let x = 0; x < png.width; x++) {
          if (png.data[(y * png.width + x) * 4 + 3] >= 128) {
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      const probeY = minY + 12
      let torsoLeft = png.width
      let torsoRight = -1
      for (let x = 0; x < png.width; x++) {
        if (png.data[(probeY * png.width + x) * 4 + 3] >= 128) {
          if (x < torsoLeft) torsoLeft = x
          if (x > torsoRight) torsoRight = x
        }
      }
      return { torsoCenterX: (torsoLeft + torsoRight) / 2, maxY }
    }
    const m0 = measureTorsoEdgeAndFoot(f0)
    const m1 = measureTorsoEdgeAndFoot(f1)
    // Torso horizontal center stays locked within <= 1px even with a 34px billowing cape!
    expect(Math.abs(m0.torsoCenterX - m1.torsoCenterX)).toBeLessThanOrEqual(1)
    // Shared ground foot baseline stays locked identically!
    expect(m0.maxY).toBe(m1.maxY)
  })
})
