import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bleedRgbaTransparentPixels,
  cleanFringeBleed,
  inpaintTelea,
  type PixelBuffer,
} from '../pixelCore'
import { encodeLayeredPsd } from '../psdEncoder'
import { peelOpaqueOuterBackdropPng } from '../../../server/services/uiDirector'
import {
  buildGodot4Relight2DShader,
  buildUnityUrpRelight2DShader,
  RELIGHT_MOOD_ORDER,
  RELIGHT_MOOD_PRESETS,
} from '../relight2d'
import { PNG } from 'pngjs'
import {
  applyPixelOutline,
  composeSpriteSheet,
  createPixelBuffer,
  getOpaqueBBox,
  hexToRgb,
  matchGroupFramesToAnchorColor,
  measureCoreBodySpan,
  mirrorHorizontal,
  pickActionPeakFrameIndexFromBuffers,
  pickCalibrationBaselineFrameIndex,
  processSpriteBatch,
  quantizeGlobalPalette,
  removeChromaBackground,
  sliceGridBuffer,
  snapCalibrationToPixels,
} from '../pixelCore'
import { buildAtlasJson, buildGodot4SpriteFramesTres } from '../exporters'
import { buildProcessed8DirWalk } from '../pixelEngine'
import { generateDemoPack } from '../demoSprites'
import {
  compactReferencePngBase64,
  measureLowerHalfDiffRatio,
  renderSingleWalkPoseGuideBase64,
  renderTurnaroundGuideBase64,
  renderWalkGaitGuideBase64,
  stitchHorizontalPngsToDataUrl,
} from '../../../server/services/templateRenderer'
import {
  buildAnatomicalSideProjectionRule,
  buildBackAndMultiViewGuidance,
  planTurnaroundWaves,
} from '../../../server/services/spriteGenerator'
import {
  composeCalibrationGridPng,
  sanitizeCalibrationResult,
} from '../../../server/services/spriteCalibrator'
import { formatGeminiError } from '../../../server/services/geminiClient'
import {
  createProxyAwareFetch,
  maskProxyUrl,
  normalizeProxyInput,
  parseMacOsScutilProxy,
  resolveEffectiveProxy,
} from '../../../server/services/proxyFetch'
import {
  appendNotification,
  countUnreadNotifications,
  createNotificationRecord,
  createToastFromNotification,
  filterNotifications,
  formatDurationSec,
  markAllNotificationsRead,
} from '../notifications'
import {
  buildOmniWalkPrompt,
  composeIdentityRefSheetPngBuffer,
  computeAdaptiveVideoSquareCrop,
  evaluateFirstFrameAnchorDrift,
  normalizeHeroAttackKeyframePngBuffer,
  normalizeOuterChromaDataUrl,
  padSquareAnchorTo16x9PngBuffer,
  pickActionPeakFrameIndex,
  selectBestWalkCycleIndices,
  selectOneshotActionIndices,
} from '../../../server/services/videoWalkPipeline'
import {
  ensureMotionTemplateMp4,
  mapTemplateFrameToClipTime,
  renderPuppetMotionFrame,
} from '../../../server/services/motionTemplates'
import {
  computeTemplateLoopCycles,
  matchClipToMannequinRig,
  skinMannequinFrame,
} from '../../../shared/mannequinMesh'
import {
  inferHandPropsFromBible,
  loadSharedMannequinMesh,
  renderSkinnedMannequinFrame,
  renderTurnaroundMannequinProxyPng,
} from '../../../server/services/mannequinRasterizer'
import { listMotionLibrary } from '../../../server/services/motionLibrary'
import { createProjectStore, validateSyncTargetDir } from '../../../server/storage/projectStore'
import { createStylePackStore, sanitizeStylePackId } from '../../../server/storage/stylePackStore'
import {
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
} from '../../../server/services/styleDirector'
import { estimateImageCostUsd, estimateVideoCostUsd } from '../../../server/config'
import {
  inferMotionAmplitudeTier,
  parseBvhSkeleton,
  parseGlbSkeleton,
  projectSkeletonFrame,
} from '../../../shared/skeletonCore'
import {
  buildStyleBibleFromFusion,
  computeCanonicalBodyPx,
  CORE_STUDIO_ACTIONS,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_STYLE_FUSION,
  DEFAULT_STYLE_TECH_SPECS,
  defaultScaleClassForBodyType,
  DIRECTIONS_8,
  estimateDataUrlBytes,
  estimateImageUnitUsd,
  resolveActionCanvasScale,
  resolveImmediateProcessConfig,
  estimateVideoUnitUsd,
  formatBytesApprox,
  formatUsdApprox,
  GEMINI_IMAGE_SIZE_PIXELS,
  normalizeHexColor,
  normalizePinnedActions,
  pickHydratedProjectView,
  resolveWorldMetrics,
  type CharacterBible,
  type Direction8,
  type PixelProcessConfig,
  type ProjectManifest,
} from '@shared/types'
import { selectRecommendedIndicesFromPool } from '../videoFrameExtractor'
import { createModularStore } from '../../../server/storage/modularStore'
import { createSceneStore } from '../../../server/storage/sceneStore'
import { createPropStore } from '../../../server/storage/propStore'
import { buildMasterScenePrompt } from '../../../server/services/sceneDirector'
import { buildWorldPropPrompt } from '../../../server/services/propDirector'
import { buildGameBundleManifest } from '../bundleExport'
import {
  createInitialPreviewState,
  resolveAnimatedDirections,
  STATIC_ATTACK_HOLD_SEC,
  stepPreviewController,
} from '../previewState'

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

    // 3. Verify SSM aligns cleanly with 4-cycle fast sprint (18 frames/cycle) & 1-cycle slow idle (~68 frames/cycle)
    const makeOscFrames = (total: number, period: number) => {
      const out: PNG[] = []
      for (let t = 0; t < total; t++) {
        const p = new PNG({ width: 64, height: 64 })
        for (let i = 0; i < 64 * 64 * 4; i += 4) {
          p.data[i] = 255
          p.data[i + 1] = 0
          p.data[i + 2] = 255
          p.data[i + 3] = 255
        }
        const phase = (t / period) * Math.PI * 2
        const lx = Math.round(28 + Math.sin(phase) * 14)
        const rx = Math.round(28 - Math.sin(phase) * 14)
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
        paint(24, 14, 16, 20, 120, 130, 150)
        paint(lx, 36, 7, 20, 240, 170, 30)
        paint(rx, 36, 7, 20, 40, 80, 160)
        out.push(p)
      }
      return out
    }
    const fastRunMeta = selectBestWalkCycleIndices(makeOscFrames(72, 18), 8, '#FF00FF', 'run', 0.667)
    expect(fastRunMeta.period).toBeGreaterThanOrEqual(16)
    expect(fastRunMeta.period).toBeLessThanOrEqual(20)

    const slowIdleMeta = selectBestWalkCycleIndices(makeOscFrames(72, 68), 8, '#FF00FF', 'idle', 2.5)
    expect(slowIdleMeta.period).toBeGreaterThanOrEqual(64)
    expect(slowIdleMeta.period).toBeLessThanOrEqual(69)
  })

  it('composes S/E/N multi-view identity ref sheets and builds Phase 1 & Phase 2 HD-Cel Omni prompts', () => {
    const makeTileUrl = (r: number, g: number, b: number) => {
      const p = new PNG({ width: 32, height: 32 })
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          const i = (y * 32 + x) * 4
          const inside = x >= 8 && x < 24 && y >= 6 && y < 28
          p.data[i] = inside ? r : 255
          p.data[i + 1] = inside ? g : 0
          p.data[i + 2] = inside ? b : 255
          p.data[i + 3] = 255
        }
      }
      return `data:image/png;base64,${PNG.sync.write(p).toString('base64')}`
    }

    const urlS = makeTileUrl(40, 120, 220)
    const urlE = makeTileUrl(220, 140, 40)
    const urlN = makeTileUrl(40, 200, 120)

    // 1. 3-view composition (S, E, N) -> exact 3*128 x 128 solid chroma PNG
    const sheet3 = composeIdentityRefSheetPngBuffer({
      referenceAnchors: { S: urlS, E: urlE, N: urlN },
      masterDataUrl: urlS,
      currentDirection: 'NE',
      chromaHex: '#FF00FF',
      cellSize: 128,
    })
    expect(sheet3).not.toBeNull()
    expect(sheet3!.directionsIncluded).toEqual(['S', 'E', 'N'])
    const png3 = PNG.sync.read(sheet3!.buffer)
    expect(png3.width).toBe(384)
    expect(png3.height).toBe(128)
    expect(png3.data[0]).toBe(255)
    expect(png3.data[1]).toBe(0)
    expect(png3.data[2]).toBe(255)

    // 2. Single master fallback when generating non-S direction -> includes ['S']
    const sheet1 = composeIdentityRefSheetPngBuffer({
      masterDataUrl: urlS,
      currentDirection: 'E',
      chromaHex: '#FF00FF',
      cellSize: 128,
    })
    expect(sheet1).not.toBeNull()
    expect(sheet1!.directionsIncluded).toEqual(['S'])

    // 3. Redundant skip when only S exists and currentDirection === 'S'
    const skipped = composeIdentityRefSheetPngBuffer({
      masterDataUrl: urlS,
      currentDirection: 'S',
      chromaHex: '#FF00FF',
      cellSize: 128,
    })
    expect(skipped).toBeNull()

    // 4. Verify natural-language Image 3 binding & HD-Cel vs Native Pixel prompt crafts
    const mockBible: CharacterBible = {
      name: 'Cyber Ronin',
      englishPrompt: 'Cyberpunk samurai with teal visor and glowing katana',
      silhouetteSummary: 'Wide straw hat, trench coat, katana',
      colorPalette: ['#101828', '#22D3EE', '#F43F5E', '#E2E8F0'],
      outfitDetails: 'Dark navy trench coat with neon cyan trim',
      accessoriesAndWeapons: 'Plasma katana held in right hand',
      proportionsNote: '3.5-head heroic RPG proportions',
      isAsymmetrical: false,
      recommendedChromaHex: '#FF00FF',
      negativeConstraints: 'floor shadow, blur',
    }

    const promptMulti = buildOmniWalkPrompt({
      direction: 'E',
      bible: mockBible,
      chromaHex: '#FF00FF',
      identityRefDirs: ['S', 'E', 'N'],
      sourceRenderMode: 'native_pixel',
    })
    expect(promptMulti).toContain('multi-view turnaround reference strip: S / E / N')
    expect(promptMulti).toContain('NEVER render multiple characters')
    expect(promptMulti).toContain('HD-2D pixel art')

    const promptCel = buildOmniWalkPrompt({
      direction: 'E',
      bible: mockBible,
      chromaHex: '#FF00FF',
      identityRefDirs: ['S'],
      sourceRenderMode: 'hd_cel',
    })
    expect(promptCel).toContain('cel-shaded anime')
    expect(promptCel).toContain('ZERO motion blur')
    expect(promptCel).toContain('Image 3 (S view) STRICTLY as an appearance reference')

    // 5. Pastel-drifted magenta backdrop (#FF9BF8) must be normalized to exact #FF00FF before 16:9 padding
    //    AND cleanly stripped by removeChromaBackground without harming the character body
    const driftedPng = new PNG({ width: 48, height: 48 })
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 48; x++) {
        const i = (y * 48 + x) * 4
        const isChar = x >= 16 && x < 32 && y >= 10 && y < 40
        driftedPng.data[i] = isChar ? 28 : 255
        driftedPng.data[i + 1] = isChar ? 36 : 155
        driftedPng.data[i + 2] = isChar ? 78 : 248
        driftedPng.data[i + 3] = 255
      }
    }
    const driftedUrl = `data:image/png;base64,${PNG.sync.write(driftedPng).toString('base64')}`
    const normPadded = PNG.sync.read(padSquareAnchorTo16x9PngBuffer(driftedUrl, '#FF00FF', 160, 90))
    // Inner margin just outside the character (inside the pasted square) should now be pure #FF00FF (G === 0)
    const sampleIdx = (10 * 160 + 44) * 4
    expect(normPadded.data[sampleIdx]).toBe(255)
    expect(normPadded.data[sampleIdx + 1]).toBe(0)
    expect(normPadded.data[sampleIdx + 2]).toBe(255)

    // Two-tone box (#FF00FF outer ring + #FF8AF7 inner pastel pink) should also strip 100% cleanly in pixelCore
    const twoTone = createPixelBuffer(48, 48)
    fillRect(twoTone, 0, 0, 48, 48, '#FF00FF')
    fillRect(twoTone, 6, 6, 36, 36, '#FF8AF7')
    fillRect(twoTone, 16, 12, 16, 24, '#1E2852')
    const stripped = removeChromaBackground(twoTone, '#FF00FF', 72, 65)
    expect(stripped.data[(8 * 48 + 8) * 4 + 3]).toBe(0)
    expect(stripped.data[(24 * 48 + 24) * 4 + 3]).toBe(255)

    // 6. Pale mint-green (#D0FAD9, rgb 208,250,217) chroma drift normalization & removal for dark-indigo characters
    const greenDrifted = new PNG({ width: 32, height: 32 })
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const i = (y * 32 + x) * 4
        const isChar = x >= 10 && x < 22 && y >= 6 && y < 28
        greenDrifted.data[i] = isChar ? 28 : 208
        greenDrifted.data[i + 1] = isChar ? 36 : 250
        greenDrifted.data[i + 2] = isChar ? 84 : 217
        greenDrifted.data[i + 3] = 255
      }
    }
    const greenUrl = `data:image/png;base64,${PNG.sync.write(greenDrifted).toString('base64')}`
    const greenNormUrl = normalizeOuterChromaDataUrl(greenUrl, '#00FF00')
    const greenNormPng = PNG.sync.read(Buffer.from(greenNormUrl.split(',')[1], 'base64'))
    expect(greenNormPng.data[0]).toBe(0)
    expect(greenNormPng.data[1]).toBe(255)
    expect(greenNormPng.data[2]).toBe(0)

    // Verify raw un-normalized pale mint #D0FAD9 also strips 100% cleanly in removeChromaBackground
    const paleGreenBuf = createPixelBuffer(32, 32)
    paleGreenBuf.data.set(greenDrifted.data)
    const greenStripped = removeChromaBackground(paleGreenBuf, '#00FF00', 72, 65)
    expect(greenStripped.data[3]).toBe(0)
    expect(greenStripped.data[(16 * 32 + 16) * 4 + 3]).toBe(255)
  })

  it('renders offline 720p skinned mannequin & OpenPose templates, builds run prompts, and exports multi-action Godot .tres', async () => {
    // 0. Shared CC0 13,743-triangle skinned mannequin mesh loads cleanly
    const sharedMesh = loadSharedMannequinMesh()
    expect(sharedMesh).not.toBeNull()
    expect(sharedMesh!.totalTriangles).toBe(13743)
    expect(sharedMesh!.jointNames).toHaveLength(53)

    // Integer seamless loop cycles: idle (2.5s -> 1), walk (1.333s -> 2), jog (0.917s -> 3), run (0.667s -> 4)
    expect(computeTemplateLoopCycles(2.5)).toBe(1)
    expect(computeTemplateLoopCycles(1.333)).toBe(2)
    expect(computeTemplateLoopCycles(0.917)).toBe(3)
    expect(computeTemplateLoopCycles(0.667)).toBe(4)

    // Seamless integer wrap on 72-frame loop: frame 0 = 0s, frame 36 = exact midpoint, frame 71 approaches dur
    const idleMidT = mapTemplateFrameToClipTime({
      frameIndex: 36,
      totalFrames: 72,
      clipDurationSec: 2.5,
      loopMode: 'loop',
    })
    const idleLastT = mapTemplateFrameToClipTime({
      frameIndex: 71,
      totalFrames: 72,
      clipDurationSec: 2.5,
      loopMode: 'loop',
    })
    expect(idleMidT).toBeCloseTo(1.25, 4)
    expect(idleLastT).toBeCloseTo((71 / 72) * 2.5, 4)

    // Verify shared skinning core directly (used by both Node rasterizer and Browser WebGL)
    const walkGlbBytes = new Uint8Array(
      fs.readFileSync(path.join(process.cwd(), 'assets', 'motions', 'walk.glb'))
    )
    const walkClip = parseGlbSkeleton(walkGlbBytes).clips[0]
    const jointMatch = matchClipToMannequinRig(sharedMesh!, walkClip)
    expect(jointMatch).not.toBeNull()
    const skinnedFrame = skinMannequinFrame({
      mesh: sharedMesh!,
      clip: walkClip,
      jointToNode: jointMatch!,
      timeSec: 0.4,
      width: 960,
      height: 540,
      direction: 'E',
    })
    expect(skinnedFrame.primitives.length).toBeGreaterThan(0)
    expect(skinnedFrame.primitives[0].sx[0]).toBeGreaterThan(0)
    expect(skinnedFrame.primitives[0].sx[0]).toBeLessThan(960)

    // 1. Offline 720p skinned mannequin frames across canonical directions for walk & run
    for (const dir of ['S', 'SE', 'E', 'NE', 'N'] as Direction8[]) {
      const wf = renderPuppetMotionFrame({ action: 'walk', direction: dir, frameIndex: 20 })
      const rf = renderPuppetMotionFrame({ action: 'run', direction: dir, frameIndex: 20 })
      expect(wf.width).toBe(1280)
      expect(wf.height).toBe(720)
      expect(rf.width).toBe(1280)
      expect(rf.height).toBe(720)
    }

    // 2. Real ffmpeg-static 720p 3D CC0 MP4 encoding & local disk cache hit (default style is now OpenPose)
    const first = await ensureMotionTemplateMp4('run', 'E')
    expect(fs.existsSync(first.mp4Path)).toBe(true)
    expect(fs.statSync(first.mp4Path).size).toBeGreaterThan(10000)
    expect(first.cacheKey).toContain('run_E_topdown_34_openpose_y0_v5_mesh')
    const second = await ensureMotionTemplateMp4('run', 'E')
    expect(second.fromCache).toBe(true)
    const catalog = listMotionLibrary()
    const catalogIds = catalog.map((m) => m.id)
    expect(catalogIds).toEqual(
      expect.arrayContaining(['idle', 'walk', 'run', 'jump', 'attack', 'cast', 'roll', 'hit', 'death'])
    )
    expect(catalog.find((m) => m.id === 'attack')?.yawOffsetDeg).toBe(-25)

    // 3. Run prompt with puppet video reference forbids mannequin color/backdrop bleed & matches integer cycles
    const mockBible: CharacterBible = {
      name: 'Cyber Ronin',
      englishPrompt: 'Cyberpunk samurai with cyan katana',
      silhouetteSummary: 'Navy haori, cyan blade',
      colorPalette: ['#101828', '#22D3EE', '#F59E0B'],
      outfitDetails: 'Dark navy haori jacket with orange belt',
      accessoriesAndWeapons: 'Glowing cyan katana',
      proportionsNote: '3.5-head RPG proportions',
      isAsymmetrical: false,
      recommendedChromaHex: '#00FF00',
      negativeConstraints: 'blur',
    }
    const runPrompt = buildOmniWalkPrompt({
      direction: 'E',
      bible: mockBible,
      chromaHex: '#00FF00',
      actionType: 'run',
      identityRefDirs: ['S', 'E', 'N'],
      sourceRenderMode: 'hd_cel',
      hasMotionTemplateVideo: true,
      motionRenderStyle: 'clay_mannequin',
      clipDurationSec: 0.667,
    })
    expect(runPrompt).toContain('RUNNING IN PLACE sprint')
    expect(runPrompt).toContain('Perform 4 complete, brisk, athletic alternating sprint cycles')
    expect(runPrompt).toContain('transfer ONLY the energetic sprinting body motion')
    expect(runPrompt).toContain("NEVER copy the 3D clay mannequin's gray colors")

    const idlePrompt = buildOmniWalkPrompt({
      direction: 'S',
      bible: mockBible,
      chromaHex: '#00FF00',
      actionType: 'idle',
      loopMode: 'loop',
      hasMotionTemplateVideo: true,
      clipDurationSec: 2.5,
    })
    expect(idlePrompt).toContain('Perform 1 complete, unhurried, smooth looping cycle')

    const openPoseJumpPrompt = buildOmniWalkPrompt({
      direction: 'E',
      bible: mockBible,
      chromaHex: '#00FF00',
      actionType: 'jump',
      loopMode: 'oneshot_return',
      identityRefDirs: ['S', 'E', 'N'],
      sourceRenderMode: 'hd_cel',
      hasMotionTemplateVideo: true,
      motionRenderStyle: 'openpose',
      preserveVerticalArc: true,
    })
    expect(openPoseJumpPrompt).toContain('OpenPose skeleton')
    expect(openPoseJumpPrompt).toContain('NEVER copy the black OpenPose background')
    expect(openPoseJumpPrompt).toContain('AIRBORNE JUMP ARC')

    // Verify OpenPose mode renders pure black backdrop & produces valid MP4 alongside Clay Mannequin
    const opFrame = renderPuppetMotionFrame({
      action: 'jump',
      direction: 'E',
      frameIndex: 28,
      style: 'openpose',
    })
    expect(opFrame.data[0]).toBe(0)
    expect(opFrame.data[1]).toBe(0)
    expect(opFrame.data[2]).toBe(0)
    const opMp4 = await ensureMotionTemplateMp4('jump', 'E', { style: 'openpose' })
    expect(fs.existsSync(opMp4.mp4Path)).toBe(true)
    expect(fs.statSync(opMp4.mp4Path).size).toBeGreaterThan(4000)
    expect(opMp4.cacheKey).toContain('jump_E_topdown_34_openpose')

    // 4. Multi-action Godot 4 .tres embeds both walk_* and run_* sheets cleanly
    const multiTres = buildGodot4SpriteFramesTres({
      sheetFilename: 'cyber_ronin_walk_8dir_96px.png',
      frameSize: 96,
      frameCount: 8,
      fps: 10,
      actionType: 'walk',
      extraActions: [
        {
          actionType: 'run',
          sheetFilename: 'cyber_ronin_run_8dir_96px.png',
          frameSize: 96,
          frameCount: 8,
          fps: 14,
        },
      ],
    })
    expect(multiTres).toContain('path="res://cyber_ronin_walk_8dir_96px.png" id="1_walk"')
    expect(multiTres).toContain('path="res://cyber_ronin_run_8dir_96px.png" id="2_run"')
    expect(multiTres).toContain('"name": &"walk_e"')
    expect(multiTres).toContain('"name": &"run_e"')
    expect(multiTres).toContain('"name": &"idle_e"')

    // 5. full_8 mode must gracefully mirror SW/W/NW when only canonical 5 directions exist (no blank rows!)
    const tile = createPixelBuffer(32, 32)
    fillRect(tile, 0, 0, 32, 32, '#FF00FF')
    fillRect(tile, 10, 6, 12, 22, '#2244AA')
    const only5Raw: Partial<Record<Direction8, ReturnType<typeof createPixelBuffer>[]>> = {
      S: [tile, tile, tile, tile],
      SE: [tile, tile, tile, tile],
      E: [tile, tile, tile, tile],
      NE: [tile, tile, tile, tile],
      N: [tile, tile, tile, tile],
    }
    const full8Fallback = buildProcessed8DirWalk({
      rawFramesByDir: only5Raw,
      directionMode: 'full_8',
      frameCount: 4,
      processConfig: {
        removeBackground: true,
        chromaHex: '#FF00FF',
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
        outlineColor: '#1E1C2A',
      },
    })
    for (const dir of ['SW', 'W', 'NW'] as Direction8[]) {
      expect(full8Fallback.framesByDir[dir]).toHaveLength(4)
      expect(getOpaqueBBox(full8Fallback.framesByDir[dir][0])).not.toBeNull()
    }

    // 6. Down-stepping 8 raw frames to 4 frames evenly subsamples [0, 2, 4, 6] across the full cycle
    const eightDistinct = Array.from({ length: 8 }, (_, idx) => {
      const b = createPixelBuffer(32, 32)
      fillRect(b, 0, 0, 32, 32, '#FF00FF')
      // Distinct bar width/position per frame index to identify which source frame was picked
      fillRect(b, 6 + idx * 2, 8, 8, 18, idx >= 4 ? '#DD4444' : '#2266CC')
      return b
    })
    const sub4 = buildProcessed8DirWalk({
      rawFramesByDir: { S: eightDistinct, SE: eightDistinct, E: eightDistinct, NE: eightDistinct, N: eightDistinct },
      directionMode: 'mirror_5',
      frameCount: 4,
      processConfig: {
        removeBackground: true,
        chromaHex: '#FF00FF',
        chromaTolerance: 72,
        despillStrength: 65,
        quantizeToGrid: true,
        targetSize: 32,
        sampleMethod: 'majority',
        lockGlobalPalette: false,
        maxColors: 16,
        alignFeetBaseline: false,
        footMarginPx: 2,
        addOutline: false,
        outlineColor: '#1E1C2A',
      },
    })
    // Frame 2 & 3 of 4-frame output must come from second half of 8-frame cycle (indices 4 & 6 -> reddish #DD4444)
    const countRed = (buf: ReturnType<typeof createPixelBuffer>) => {
      let n = 0
      for (let i = 0; i < buf.data.length; i += 4) {
        if (buf.data[i + 3] > 128 && buf.data[i] > 180 && buf.data[i + 2] < 120) n++
      }
      return n
    }
    expect(countRed(sub4.framesByDir.S[0])).toBe(0)
    expect(countRed(sub4.framesByDir.S[2])).toBeGreaterThan(20)
    expect(countRed(sub4.framesByDir.S[3])).toBeGreaterThan(20)
  }, 20000)

  it('parses built-in CC0 GLB & standard BVH skeletons, locks root XZ, extracts oneshot arcs, and exports loop/oneshot Godot .tres', () => {
    // 1. All 25 built-in CC0 GLB files parse with zero extensions, bilingual tags, forearms, and consistent normalization
    const catalog = listMotionLibrary().filter((m) => m.source === 'builtin_cc0')
    expect(catalog).toHaveLength(25)
    expect(catalog.map((m) => m.id)).toEqual(
      expect.arrayContaining([
        'idle',
        'walk',
        'jog',
        'run',
        'crouch_idle',
        'crouch_walk',
        'jump',
        'jump_start',
        'jump_air',
        'jump_land',
        'roll',
        'swim',
        'sword_idle',
        'attack',
        'punch_jab',
        'punch_cross',
        'cast',
        'spell_idle',
        'shoot',
        'hit',
        'hit_head',
        'death',
        'interact',
        'sit',
        'dance',
      ])
    )
    for (const item of catalog) {
      expect((item.tags || []).length).toBeGreaterThanOrEqual(4)
    }
    const jumpMeta = catalog.find((m) => m.id === 'jump')
    expect(jumpMeta?.preserveVerticalArc).toBe(true)
    expect(catalog.find((m) => m.id === 'jump_start')?.preserveVerticalArc).toBe(false)

    // Verify composite airborne jump.glb keeps true standing refHeight (~1.76m) while capturing high maxApexY!
    const jumpClip = parseGlbSkeleton(new Uint8Array(fs.readFileSync('assets/motions/jump.glb'))).clips[0]
    expect(jumpClip.autoYawDeg).toBe(0)
    expect(jumpClip.refHeight).toBeGreaterThan(1.5)
    expect(jumpClip.refHeight).toBeLessThan(2.0)
    expect(jumpClip.maxApexY).toBeGreaterThan(jumpClip.refGroundY + jumpClip.refHeight * 1.35)

    // Verify dual-mode vertical alignment: preserve_arc keeps airborne lift while lock_feet pins every frame to ground
    const synthJumpFrames = [0, 0, 22, 42, 46, 30, 8, 0].map((liftY) => {
      const b = createPixelBuffer(128, 128)
      fillRect(b, 0, 0, 128, 128, '#FF00FF')
      // Standing body occupies y=56..118 (62px tall); lifted frames rise cleanly upward by liftY pixels
      fillRect(b, 48, 56 - liftY, 32, 62, '#3366CC')
      return b
    })
    const jumpBaseCfg = {
      removeBackground: true,
      chromaHex: '#FF00FF' as const,
      chromaTolerance: 72,
      despillStrength: 65,
      quantizeToGrid: true,
      targetSize: 64 as const,
      sampleMethod: 'majority' as const,
      lockGlobalPalette: false,
      maxColors: 16,
      alignFeetBaseline: true,
      footMarginPx: 2,
      addOutline: false,
      outlineColor: '#1E1C2A',
    }
    const arcOut = processSpriteBatch(
      synthJumpFrames,
      { ...jumpBaseCfg, verticalAlignMode: 'auto' },
      Array(8).fill('E'),
      { actionPreserveVerticalArc: true }
    )
    const groundBBox = getOpaqueBBox(arcOut.frames[0])!
    const apexBBox = getOpaqueBBox(arcOut.frames[4])!
    expect(apexBBox.minY).toBeGreaterThanOrEqual(0)
    expect(groundBBox.maxY - apexBBox.maxY).toBeGreaterThanOrEqual(14)

    const lockedOut = processSpriteBatch(
      synthJumpFrames,
      { ...jumpBaseCfg, verticalAlignMode: 'lock_feet' },
      Array(8).fill('E'),
      { actionPreserveVerticalArc: true }
    )
    const lockedGround = getOpaqueBBox(lockedOut.frames[0])!
    const lockedApex = getOpaqueBBox(lockedOut.frames[4])!
    expect(Math.abs(lockedGround.maxY - lockedApex.maxY)).toBeLessThanOrEqual(1)

    const attackBytes = fs.readFileSync('assets/motions/attack.glb')
    const parsedAttack = parseGlbSkeleton(new Uint8Array(attackBytes))
    expect(parsedAttack.clips).toHaveLength(1)
    const attackClip = parsedAttack.clips[0]
    expect(attackClip.autoYawDeg).toBe(0)
    expect(attackClip.refHeight).toBeGreaterThan(1.5)
    // Forearms must NOT be filtered out as accessory/ear bones!
    const forearmNode = attackClip.nodes.find((n) => /forearm/i.test(n.name))
    expect(forearmNode).toBeDefined()
    expect(forearmNode!.isFingerOrLeaf).toBe(false)

    const projIso = projectSkeletonFrame(attackClip, attackClip.durationSec * 0.4, {
      width: 640,
      height: 360,
      direction: 'E',
      perspective: 'isometric',
    })
    expect(projIso.commands.length).toBeGreaterThanOrEqual(16)
    expect(projIso.commands.some((c) => c.role === 'left_arm')).toBe(true)
    expect(projIso.commands.some((c) => c.role === 'right_arm')).toBe(true)

    // 2. Standard BVH text parsing + automatic in-place root XZ locking
    const sampleBvh = `HIERARCHY
ROOT Hips
{
  OFFSET 0.0 90.0 0.0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT Spine
  {
    OFFSET 0.0 30.0 0.0
    CHANNELS 3 Zrotation Xrotation Yrotation
    JOINT Head
    {
      OFFSET 0.0 40.0 0.0
      CHANNELS 3 Zrotation Xrotation Yrotation
      End Site
      {
        OFFSET 0.0 20.0 0.0
      }
    }
  }
  JOINT LeftUpLeg
  {
    OFFSET 15.0 0.0 0.0
    CHANNELS 3 Zrotation Xrotation Yrotation
    JOINT LeftFoot
    {
      OFFSET 0.0 -85.0 0.0
      CHANNELS 3 Zrotation Xrotation Yrotation
      End Site
      {
        OFFSET 0.0 -5.0 10.0
      }
    }
  }
  JOINT RightUpLeg
  {
    OFFSET -15.0 0.0 0.0
    CHANNELS 3 Zrotation Xrotation Yrotation
    JOINT RightFoot
    {
      OFFSET 0.0 -85.0 0.0
      CHANNELS 3 Zrotation Xrotation Yrotation
      End Site
      {
        OFFSET 0.0 -5.0 10.0
      }
    }
  }
}
MOTION
Frames: 4
Frame Time: 0.1
0.0 90.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0
50.0 95.0 80.0 0.0 10.0 0.0 0.0 5.0 0.0 0.0 0.0 0.0 0.0 20.0 0.0 0.0 0.0 0.0 0.0 -20.0 0.0 0.0 0.0 0.0
100.0 90.0 160.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 -15.0 0.0 0.0 0.0 0.0 0.0 15.0 0.0 0.0 0.0 0.0
150.0 92.0 240.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0
`
    const parsedBvh = parseBvhSkeleton(sampleBvh, 'TestJump')
    expect(parsedBvh.format).toBe('bvh')
    expect(parsedBvh.clips[0].durationSec).toBeCloseTo(0.3, 2)
    // Despite root moving +150cm in X and +240cm in Z, in-place root lock keeps puppet centered!
    const bvhFrame0 = projectSkeletonFrame(parsedBvh.clips[0], 0, {
      width: 320,
      height: 180,
      direction: 'S',
      lockRootXZ: true,
    })
    const bvhFrameEnd = projectSkeletonFrame(parsedBvh.clips[0], 0.3, {
      width: 320,
      height: 180,
      direction: 'S',
      lockRootXZ: true,
    })
    const head0 = bvhFrame0.commands.find((c) => c.kind === 'sphere' && c.role === 'head')!
    const headEnd = bvhFrameEnd.commands.find((c) => c.kind === 'sphere' && c.role === 'head')!
    if (head0.kind === 'sphere' && headEnd.kind === 'sphere') {
      expect(Math.abs(headEnd.cx - head0.cx)).toBeLessThan(12)
    }
    // Non-Quaternius BVH rig gracefully returns null from skinned mannequin rasterizer (triggers parametric fallback)
    expect(
      renderSkinnedMannequinFrame({
        clip: parsedBvh.clips[0],
        timeSec: 0,
        width: 320,
        height: 180,
        direction: 'E',
      })
    ).toBeNull()

    // 3. Oneshot arc extractor skips static lead-in/tail-out padding and captures peak + end pose
    const oneshotFrames: PNG[] = []
    for (let t = 0; t < 40; t++) {
      const p = new PNG({ width: 48, height: 48 })
      for (let i = 0; i < 48 * 48 * 4; i += 4) {
        p.data[i] = 255
        p.data[i + 1] = 0
        p.data[i + 2] = 255
        p.data[i + 3] = 255
      }
      // Static for t < 8 and t > 30; sweeping horizontally during t = 8..30
      const u = t <= 8 ? 0 : t >= 30 ? 1 : (t - 8) / 22
      const x0 = Math.round(10 + u * 22)
      for (let y = 12; y < 38; y++) {
        for (let x = x0; x < x0 + 10; x++) {
          const idx = (y * 48 + x) * 4
          p.data[idx] = 40
          p.data[idx + 1] = 180
          p.data[idx + 2] = 240
          p.data[idx + 3] = 255
        }
      }
      oneshotFrames.push(p)
    }
    const oneshotMeta = selectOneshotActionIndices(oneshotFrames, 8, '#FF00FF', 'oneshot_hold')
    expect(oneshotMeta.selectedIndices).toHaveLength(8)
    expect(oneshotMeta.startIdx).toBeGreaterThanOrEqual(6)
    expect(oneshotMeta.selectedIndices[7]).toBeLessThanOrEqual(33)
    expect(oneshotMeta.selectedIndices[7]).toBeGreaterThanOrEqual(28)

    // 4. Godot 4 .tres respects loop:false for oneshot actions and avoids duplicate idle when explicit idle exists
    const multiTres = buildGodot4SpriteFramesTres({
      sheetFilename: 'hero_walk_8dir_96px.png',
      frameSize: 96,
      frameCount: 8,
      fps: 10,
      actionType: 'walk',
      loop: true,
      extraActions: [
        {
          actionType: 'idle',
          sheetFilename: 'hero_idle_8dir_96px.png',
          frameSize: 96,
          frameCount: 8,
          fps: 8,
          loop: true,
        },
        {
          actionType: 'attack',
          sheetFilename: 'hero_attack_8dir_96px.png',
          frameSize: 96,
          frameCount: 8,
          fps: 12,
          loop: false,
        },
      ],
    })
    expect(multiTres).toContain('"loop": false,\n"name": &"attack_e"')
    expect(multiTres).toContain('"loop": true,\n"name": &"walk_e"')
    // Explicit idle_e should appear only once (no duplicate synthetic 1-frame idle_e!)
    expect(multiTres.match(/"name": &"idle_e"/g)).toHaveLength(1)
  })

  it('persists folder-based character assets, auto-snapshots & restores history, blocks unsafe export paths, and sync-exports to disk', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-proj-test-'))
    const tmpExport = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-export-test-'))
    try {
      const store = createProjectStore(tmpRoot)

      const makePngDataUrl = (r: number, g: number, b: number) => {
        const p = new PNG({ width: 8, height: 8 })
        for (let i = 0; i < 8 * 8 * 4; i += 4) {
          p.data[i] = r
          p.data[i + 1] = g
          p.data[i + 2] = b
          p.data[i + 3] = 255
        }
        return `data:image/png;base64,${PNG.sync.write(p).toString('base64')}`
      }

      const created = store.createProject({
        name: 'Cyber Ronin',
        config: {
          prompt: 'cyberpunk samurai',
          style: 'cyberpunk_neon',
          perspective: 'topdown_34',
          spriteSize: 96,
          directionMode: 'mirror_5',
          walkFrameCount: 8,
          walkEngine: 'video_omni',
          videoResolution: '720p',
          sourceRenderMode: 'native_pixel',
          useMultiViewVideoRef: true,
          useMotionTemplate: true,
        },
        bible: null,
        chromaHex: '#00FF00',
        processConfig: {
          removeBackground: true,
          chromaHex: 'auto',
          chromaTolerance: 72,
          despillStrength: 65,
          quantizeToGrid: true,
          targetSize: 96,
          sampleMethod: 'majority',
          lockGlobalPalette: true,
          maxColors: 48,
          alignFeetBaseline: true,
          footMarginPx: 2,
          addOutline: false,
          outlineColor: '#1E1C2A',
        },
      })
      expect(created.id).toBe('cyber_ronin')
      expect(store.listProjects()).toHaveLength(1)

      // 1. Save master v1 (red), then overwrite with master v2 (blue) -> Fixed Version Library stores BOTH v1 & v2 and points activeVersions.master to v2!
      const redUrl = makePngDataUrl(220, 20, 20)
      const blueUrl = makePngDataUrl(20, 60, 220)
      const afterV1 = store.saveProjectMaster(created.id, { imageDataUrl: redUrl })
      expect(afterV1.history).toHaveLength(1)
      const v1Id = afterV1.activeVersions?.master
      expect(v1Id).toBeTruthy()
      const afterV2 = store.saveProjectMaster(created.id, {
        imageDataUrl: blueUrl,
        label: '定妆 v2',
      })
      expect(afterV2.history).toHaveLength(2)
      expect(afterV2.history[0].kind).toBe('master')
      expect(afterV2.activeVersions?.master).toBe(afterV2.history[0].id)

      // Confirm active master.png is blue
      const activeMasterPath = store.resolveProjectAssetFile(created.id, 'master.png')!.absPath
      expect(PNG.sync.read(fs.readFileSync(activeMasterPath)).data[2]).toBe(220)

      // 2. Switch to v1 (red) -> moves active pointer only (`count + 0`, ZERO duplicate entries!)
      const afterRestore = store.restoreHistorySnapshot(created.id, v1Id!)
      expect(afterRestore.history).toHaveLength(2)
      expect(afterRestore.activeVersions?.master).toBe(v1Id)
      expect(PNG.sync.read(fs.readFileSync(activeMasterPath)).data[0]).toBe(220)

      // 3. Rolling retention guard: never exceeds 40 snapshots on disk
      for (let k = 0; k < 42; k++) {
        store.saveProjectAnchor(created.id, {
          direction: 'E',
          imageDataUrl: makePngDataUrl((k * 10) % 255, 100, 150),
          label: `锚点留档 ${k}`,
        })
      }
      const capped = store.loadProject(created.id)!
      expect(capped.history.length).toBeLessThanOrEqual(40)

      // 4. Path traversal & OS system directory security checks
      expect(store.resolveProjectAssetFile(created.id, '../_studio_config.json')).toBeNull()
      expect(() => validateSyncTargetDir('/etc')).toThrow(/安全拦截/)
      expect(() => validateSyncTargetDir('relative/path')).toThrow(/绝对路径/)
      expect(() =>
        store.syncExportToDisk({
          projectId: created.id,
          targetDir: tmpExport,
          createSubfolder: true,
          subfolderSlug: 'cyber_ronin',
          files: [{ relativePath: '../escape.txt', encoding: 'utf8', content: 'bad' }],
        })
      ).toThrow(/非法导出子路径/)

      // 5. Real one-click sync export to disk writes files & records lastSyncedAt/Dir on manifest
      const syncRes = store.syncExportToDisk({
        projectId: created.id,
        targetDir: tmpExport,
        createSubfolder: true,
        subfolderSlug: 'cyber_ronin',
        files: [
          { relativePath: 'cyber_ronin_walk_8dir_96px.png', encoding: 'base64', content: redUrl },
          { relativePath: 'cyber_ronin_godot4.tres', encoding: 'utf8', content: '[gd_resource]\n' },
        ],
      })
      expect(syncRes.ok).toBe(true)
      expect(syncRes.writtenFiles).toHaveLength(2)
      expect(fs.existsSync(path.join(syncRes.outputDir, 'cyber_ronin_walk_8dir_96px.png'))).toBe(true)
      expect(fs.existsSync(path.join(syncRes.outputDir, 'cyber_ronin_godot4.tres'))).toBe(true)
      const reloaded = store.loadProject(created.id)!
      expect(reloaded.lastSyncedDir).toBe(syncRes.outputDir)

      // 6. Duplicate & delete
      const copy = store.duplicateProject(created.id, 'Cyber Ronin Alt')
      expect(copy.id).not.toBe(created.id)
      expect(store.listProjects()).toHaveLength(2)
      expect(store.deleteProject(copy.id)).toBe(true)
      expect(store.listProjects()).toHaveLength(1)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
      fs.rmSync(tmpExport, { recursive: true, force: true })
    }
  })

  it('supports Nano Banana 3 native transparent RGBA compositing and non-pixel HD 2D soft-alpha smooth pipeline', () => {
    // 1. Nano Banana 3 pricing check
    expect(estimateImageCostUsd('gemini-nano-banana-3', '1K')).toBeCloseTo(0.0336, 4)
    expect(estimateImageCostUsd('gemini-nano-banana-3', '2K')).toBeCloseTo(0.0504, 4)

    // 2. Soft-alpha chroma matting preserves smooth intermediate alpha & unmixes green spill
    const greenShot = createPixelBuffer(64, 64)
    for (let i = 0; i < 64 * 64 * 4; i += 4) {
      greenShot.data[i] = 0
      greenShot.data[i + 1] = 255
      greenShot.data[i + 2] = 0
      greenShot.data[i + 3] = 255
    }
    // Draw solid dark hair core (22..42) surrounded by a 1px 50%-green blended anti-aliased edge
    for (let y = 16; y <= 48; y++) {
      for (let x = 22; x <= 42; x++) {
        const isEdge = x === 22 || x === 42 || y === 16 || y === 48
        const p = (y * 64 + x) * 4
        greenShot.data[p] = isEdge ? 18 : 36
        greenShot.data[p + 1] = isEdge ? 142 : 34
        greenShot.data[p + 2] = isEdge ? 20 : 40
        greenShot.data[p + 3] = 255
      }
    }
    const softMatted = removeChromaBackground(greenShot, '#00FF00', 72, 70, { softEdge: true })
    expect(softMatted.data[3]).toBe(0) // corner transparent
    const centerP = (32 * 64 + 32) * 4
    expect(softMatted.data[centerP + 3]).toBe(255) // interior fully opaque
    const edgeP = (32 * 64 + 22) * 4
    expect(softMatted.data[edgeP + 3]).toBeGreaterThan(0)
    expect(softMatted.data[edgeP + 3]).toBeLessThan(255) // smooth continuous alpha preserved!
    expect(softMatted.data[edgeP + 1]).toBeLessThan(90) // green spill unmixed!

    // 3. Non-pixel HD 2D batch pipeline (`outputMode: 'hd_smooth'`, 256px) preserves native RGBA soft alpha
    const nativeRgba = createPixelBuffer(512, 512)
    for (let y = 80; y < 440; y++) {
      for (let x = 180; x < 332; x++) {
        const edgeDist = Math.min(x - 180, 331 - x, y - 80, 439 - y)
        const alpha = edgeDist < 3 ? Math.round(((edgeDist + 1) / 4) * 255) : 255
        const p = (y * 512 + x) * 4
        nativeRgba.data[p] = 200
        nativeRgba.data[p + 1] = 80 + ((y - 80) % 120)
        nativeRgba.data[p + 2] = 110
        nativeRgba.data[p + 3] = alpha
      }
    }
    const hdRes = processSpriteBatch([nativeRgba], {
      outputMode: 'hd_smooth',
      removeBackground: true,
      chromaHex: '#00FF00',
      chromaTolerance: 72,
      despillStrength: 65,
      quantizeToGrid: false,
      targetSize: 256,
      sampleMethod: 'majority',
      lockGlobalPalette: false,
      maxColors: 32,
      alignFeetBaseline: true,
      footMarginPx: 4,
      addOutline: false,
      outlineColor: '#1E1C2A',
    })
    const out256 = hdRes.frames[0]
    expect(out256.width).toBe(256)
    expect(out256.height).toBe(256)
    let softPx = 0
    for (let i = 3; i < out256.data.length; i += 4) {
      if (out256.data[i] > 0 && out256.data[i] < 255) softPx++
    }
    expect(softPx).toBeGreaterThan(50) // continuous soft alpha edges preserved after 512 -> 256 downscale!

    // 4. Padding a native transparent PNG onto 16:9 solid chroma for Gemini Omni produces pure chroma outside
    const pngNative = new PNG({ width: 64, height: 64 })
    for (let y = 16; y < 48; y++) {
      for (let x = 20; x < 44; x++) {
        const p = (y * 64 + x) * 4
        pngNative.data[p] = 220
        pngNative.data[p + 1] = 40
        pngNative.data[p + 2] = 60
        pngNative.data[p + 3] = 255
      }
    }
    const nativeUrl = `data:image/png;base64,${PNG.sync.write(pngNative).toString('base64')}`
    const padded = PNG.sync.read(padSquareAnchorTo16x9PngBuffer(nativeUrl, '#00FF00', 320, 180))
    expect(padded.data[0]).toBe(0)
    expect(padded.data[1]).toBe(255)
    expect(padded.data[2]).toBe(0)
    expect(padded.data[3]).toBe(255)
    const midP = (90 * 320 + 160) * 4
    expect(padded.data[midP]).toBeGreaterThan(180)
    expect(padded.data[midP + 1]).toBeLessThan(80)

    // 5. Non-pixel HD 2D Omni prompt explicitly preserves smooth 2D style and forbids pixelation
    const hdPrompt = buildOmniWalkPrompt({
      direction: 'E',
      bible: {
        name: 'Valkyrie',
        englishPrompt: 'Anime cel-shaded valkyrie',
        silhouetteSummary: 'Tall spear, flowing silver hair',
        colorPalette: ['#D92638', '#F8FAFC', '#F59E0B'],
        outfitDetails: 'Crimson armor and white cloak',
        accessoriesAndWeapons: 'Golden spear',
        proportionsNote: '6-head anime game sprite proportions',
        isAsymmetrical: true,
        recommendedChromaHex: '#00FF00',
        negativeConstraints: 'pixelation',
      },
      chromaHex: '#00FF00',
      actionType: 'walk',
      style: 'anime_cel',
      sourceRenderMode: 'hd_2d_art',
      hasMotionTemplateVideo: true,
    })
    expect(hdPrompt).toContain('high-resolution non-pixel 2D game character')
    expect(hdPrompt).toContain('ZERO pixelation')
  })

  it('computes unified Nano Banana 3 & Omni 1.2 Flash unit costs and approx labels across frontend and backend', () => {
    expect(estimateImageUnitUsd('1K')).toBe(0.0336)
    expect(estimateImageUnitUsd('2K')).toBe(0.0504)
    expect(estimateImageCostUsd('gemini-nano-banana-3', '1K')).toBe(estimateImageUnitUsd('1K'))
    expect(estimateImageCostUsd('gemini-nano-banana-3', '2K')).toBe(estimateImageUnitUsd('2K'))

    expect(estimateVideoUnitUsd('720p', 3)).toBe(0.21)
    expect(estimateVideoUnitUsd('360p', 3)).toBe(0.069)
    expect(estimateVideoCostUsd('720p', 3)).toBe(estimateVideoUnitUsd('720p', 3))
    expect(estimateVideoCostUsd('360p', 3)).toBe(estimateVideoUnitUsd('360p', 3))

    expect(formatUsdApprox(0)).toBe('$0')
    expect(formatUsdApprox(0.002)).toBe('<$0.01')
    expect(formatUsdApprox(estimateImageUnitUsd('1K'))).toBe('~$0.03')
    expect(formatUsdApprox(4 * estimateImageUnitUsd('1K'))).toBe('~$0.13')
    expect(formatUsdApprox(7 * estimateImageUnitUsd('1K'))).toBe('~$0.24')
    expect(formatUsdApprox(estimateVideoUnitUsd('720p', 3))).toBe('~$0.21')
    expect(formatUsdApprox(5 * estimateVideoUnitUsd('720p', 3))).toBe('~$1.05')
  })

  it('picks populated studio step/action when hydrating saved projects and normalizes hex colors', async () => {
    expect(normalizeHexColor('F2F4F8')).toBe('#F2F4F8')
    expect(normalizeHexColor(' #1e1c2a ')).toBe('#1E1C2A')
    expect(normalizeHexColor('#abc')).toBe('#ABC')

    const baseManifest = {
      version: 2,
      id: 'test',
      name: 'Test',
      tags: [],
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
      config: {} as ProjectManifest['config'],
      bible: null,
      chromaHex: '#FF00FF',
      processConfig: {} as ProjectManifest['processConfig'],
      pinnedActions: ['walk', 'run'],
      actionFps: { walk: 10, run: 14 },
      actionOffsets: {},
      history: [],
    } satisfies Omit<ProjectManifest, 'assets'>

    // 1. Master-only project (e.g. HD 2D Valkyrie) routes straight to Step 1 concept
    const masterOnly = pickHydratedProjectView({
      ...baseManifest,
      assets: { hasMaster: true, hasTurnaround: false, anchors: { S: 'anchors/S.png' }, actions: {}, overrides: {} },
    })
    expect(masterOnly.step).toBe('concept')
    expect(masterOnly.action).toBe('walk')

    // 2. Turnaround-ready project without actions routes to Step 2 turnaround
    const turnaroundOnly = pickHydratedProjectView({
      ...baseManifest,
      assets: {
        hasMaster: true,
        hasTurnaround: true,
        anchors: { S: 'anchors/S.png', E: 'anchors/E.png', N: 'anchors/N.png' },
        actions: {},
        overrides: {},
      },
    })
    expect(turnaroundOnly.step).toBe('turnaround')

    // 3. Action project with only custom jump_start routes to Step 3, selects jump_start, keeps fixed 3 core actions first and appends jump_start
    const jumpOnly = pickHydratedProjectView({
      ...baseManifest,
      assets: {
        hasMaster: false,
        hasTurnaround: false,
        anchors: {},
        actions: {
          jump_start: {
            E: { file: 'actions/jump_start/E_strip.png', cols: 8, rows: 1, frameCount: 8 },
          },
        },
        overrides: {},
      },
    })
    expect(jumpOnly.step).toBe('studio')
    expect(jumpOnly.action).toBe('jump_start')
    expect(jumpOnly.pinnedActions.slice(0, 3)).toEqual(['walk', 'idle', 'attack'])
    expect(jumpOnly.pinnedActions).toContain('jump_start')

    // 4. Media size & data-URL byte estimation formatters
    expect(formatBytesApprox(512)).toBe('512 B')
    expect(formatBytesApprox(320 * 1024)).toBe('320 KB')
    expect(formatBytesApprox(1.75 * 1024 * 1024)).toBe('1.8 MB')
    expect(estimateDataUrlBytes('data:image/png;base64,AAAA')).toBe(3)
    expect(estimateDataUrlBytes('data:image/png;base64,AA==')).toBe(1)
    expect(estimateDataUrlBytes('/api/projects/x/asset/E_raw.mp4')).toBeNull()

    // 5. Verified Nano Banana 3 (1K/2K/4K) & Omni 1.2 Flash (360p/720p/1080p + input refs) pricing
    expect(GEMINI_IMAGE_SIZE_PIXELS).toEqual({ '1K': 1024, '2K': 2048, '4K': 4096 })
    expect(estimateImageUnitUsd('1K')).toBeCloseTo(0.0336, 4)
    expect(estimateImageUnitUsd('2K')).toBeCloseTo(0.0504, 4)
    expect(estimateImageUnitUsd('4K')).toBeCloseTo(0.1134, 4)
    expect(estimateImageCostUsd('gemini-nano-banana-3', '4K')).toBeCloseTo(0.1134, 4)
    expect(formatUsdApprox(estimateImageUnitUsd('4K'))).toBe('~$0.11')
    expect(estimateVideoUnitUsd('1080p', 3)).toBeCloseTo(0.312, 4)
    expect(
      estimateVideoUnitUsd('1080p', 3, { multiViewRef: true, motionTemplate: true })
    ).toBeCloseTo(0.3159, 4)
    expect(
      estimateVideoCostUsd('720p', 3, { multiViewRef: true, motionTemplate: true })
    ).toBeCloseTo(0.2139, 4)
    expect(
      estimateVideoCostUsd('720p', 3, {
        multiViewRef: true,
        motionTemplate: true,
        heroAttackRef: true,
      })
    ).toBeCloseTo(0.2147, 4)
    expect(formatUsdApprox(estimateVideoUnitUsd('1080p', 3))).toBe('~$0.31')
    expect(
      formatUsdApprox(estimateVideoUnitUsd('1080p', 3, { multiViewRef: true, motionTemplate: true }))
    ).toBe('~$0.32')

    // 6. Oversized QA/reference PNG compaction keeps aspect ratio & caps longest edge <= 1024px
    const bigSheet = new PNG({ width: 2048, height: 1024 })
    const compacted = await compactReferencePngBase64(
      PNG.sync.write(bigSheet).toString('base64'),
      'image/png',
      1024,
      { preferWebp: false }
    )
    const compactedPng = PNG.sync.read(Buffer.from(compacted.data, 'base64'))
    expect(compactedPng.width).toBe(1024)
    expect(compactedPng.height).toBe(512)

    // 7. Universal anatomical-chirality turnaround guide (AMBER=Right, SLATE=Left) & 3D projection prompt
    const measureSideX = (dir: Direction8) => {
      const png = PNG.sync.read(Buffer.from(renderTurnaroundGuideBase64([dir]), 'base64'))
      let amberSumX = 0
      let amberCnt = 0
      let slateSumX = 0
      let slateCnt = 0
      for (let y = 0; y < png.height; y++) {
        for (let x = 0; x < png.width; x++) {
          const p = (y * png.width + x) * 4
          const r = png.data[p]
          const g = png.data[p + 1]
          const b = png.data[p + 2]
          if (r > 220 && g > 130 && b < 40) {
            amberSumX += x
            amberCnt++
          } else if (r > 30 && r < 60 && g > 48 && g < 76 && b > 78 && b < 108) {
            slateSumX += x
            slateCnt++
          }
        }
      }
      return {
        amberMeanX: amberCnt > 0 ? amberSumX / amberCnt : -1,
        amberCnt,
        slateMeanX: slateCnt > 0 ? slateSumX / slateCnt : -1,
        slateCnt,
      }
    }

    const sGuide = measureSideX('S')
    const nGuide = measureSideX('N')
    const nwGuide = measureSideX('NW')
    const eGuide = measureSideX('E')
    const wGuide = measureSideX('W')
    // S (front): character's right (amber) on viewer's LEFT; left (slate) on viewer's RIGHT
    expect(sGuide.amberMeanX).toBeLessThan(128)
    expect(sGuide.slateMeanX).toBeGreaterThan(128)
    // N & NW (back / back-left): character's right (amber) flips to viewer's RIGHT; left (slate) on viewer's LEFT
    expect(nGuide.amberMeanX).toBeGreaterThan(128)
    expect(nGuide.slateMeanX).toBeLessThan(128)
    expect(nwGuide.amberMeanX).toBeGreaterThan(128)
    expect(nwGuide.slateMeanX).toBeLessThan(128)
    // E (facing right): right (amber) is foreground on top of torso -> more visible pixels than occluded slate
    expect(eGuide.amberCnt).toBeGreaterThan(eGuide.slateCnt)
    // W (facing left): left (slate) is foreground on top of torso -> more visible pixels than occluded amber
    expect(wGuide.slateCnt).toBeGreaterThan(wGuide.amberCnt)

    const customAsymBible: CharacterBible = {
      name: 'Sky Ranger',
      englishPrompt: 'Asymmetrical ranger',
      silhouetteSummary: 'Bow and eye-patch',
      colorPalette: ['#223344'],
      outfitDetails: 'Green cloak',
      accessoriesAndWeapons: 'Left hand recurve bow, right hand empty',
      characterRightSide: 'Right eye-patch, leather quiver strap, empty gloved right hand',
      characterLeftSide: 'Left hand holding glowing wooden bow, single spiked left pauldron',
      proportionsNote: '6-head',
      isAsymmetrical: true,
      recommendedChromaHex: '#FF00FF',
      negativeConstraints: 'blur',
    }
    const eRule = buildAnatomicalSideProjectionRule('E', customAsymBible)
    expect(eRule).toContain('Right eye-patch')
    expect(eRule).toContain('single spiked left pauldron')
    expect(eRule).toContain('OWN ANATOMICAL RIGHT ARM')
    expect(eRule).toContain('empty/relaxed')
    const wRule = buildAnatomicalSideProjectionRule('W', customAsymBible)
    expect(wRule).toContain('DARK BLUE-SLATE')
    expect(wRule).toContain('90 degrees forward')
    const nwRule = buildAnatomicalSideProjectionRule('NW', customAsymBible)
    expect(nwRule).toContain("VIEWER'S RIGHT")
    expect(nwRule).toContain("VIEWER'S LEFT in the FOREGROUND")

    // 8. Universal 3D mannequin turnaround proxy & hand-prop inference
    expect(inferHandPropsFromBible(customAsymBible)).toEqual({
      rightProp: 'none',
      leftProp: 'bow',
    })
    expect(
      inferHandPropsFromBible({
        ...customAsymBible,
        characterRightSide: 'Right hand grips tall glowing spear',
        characterLeftSide: 'Left hand holds iron kite shield',
      })
    ).toEqual({ rightProp: 'polearm', leftProp: 'shield' })

    const proxyS = renderTurnaroundMannequinProxyPng({
      direction: 'S',
      size: 256,
      rightProp: 'polearm',
      leftProp: 'none',
    })
    const proxyN = renderTurnaroundMannequinProxyPng({
      direction: 'N',
      size: 256,
      rightProp: 'polearm',
      leftProp: 'none',
    })
    expect(proxyS?.width).toBe(256)
    expect(proxyN?.height).toBe(256)
    // Warm-clay right-hand polearm pixels appear on viewer's LEFT at S, and physically rotate to viewer's RIGHT at N!
    const meanWarmPropX = (png: PNG) => {
      let sumX = 0
      let cnt = 0
      for (let y = 0; y < png.height; y++) {
        for (let x = 0; x < png.width; x++) {
          const p = (y * png.width + x) * 4
          // Warm right-hand clay has R clearly above B (whereas neutral mannequin/bg has B >= R)
          if (png.data[p] - png.data[p + 2] > 18) {
            sumX += x
            cnt++
          }
        }
      }
      return cnt > 0 ? sumX / cnt : -1
    }
    expect(meanWarmPropX(proxyS!)).toBeLessThan(128)
    expect(meanWarmPropX(proxyN!)).toBeGreaterThan(128)
  })

  it('supports manual master snapshots, syncs anchors/S on master restore, translates network errors, and manages notification records cleanly', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-notif-hist-test-'))
    try {
      const store = createProjectStore(tmpRoot)
      const makePngDataUrl = (r: number, g: number, b: number) => {
        const p = new PNG({ width: 8, height: 8 })
        for (let i = 0; i < 8 * 8 * 4; i += 4) {
          p.data[i] = r
          p.data[i + 1] = g
          p.data[i + 2] = b
          p.data[i + 3] = 255
        }
        return `data:image/png;base64,${PNG.sync.write(p).toString('base64')}`
      }

      const created = store.createProject({
        name: 'Valkyrie',
        config: {
          prompt: 'valkyrie paladin',
          style: 'anime_cel',
          perspective: 'topdown_34',
          spriteSize: 256,
          directionMode: 'full_8',
          walkFrameCount: 8,
          walkEngine: 'video_omni',
          videoResolution: '720p',
          sourceRenderMode: 'hd_2d_art',
          useMultiViewVideoRef: true,
          useMotionTemplate: true,
        },
        bible: null,
        chromaHex: '#FF00FF',
        processConfig: {
          outputMode: 'hd_smooth',
          removeBackground: true,
          chromaHex: 'auto',
          chromaTolerance: 72,
          despillStrength: 65,
          quantizeToGrid: false,
          targetSize: 256,
          sampleMethod: 'majority',
          lockGlobalPalette: false,
          maxColors: 40,
          alignFeetBaseline: true,
          footMarginPx: 4,
          addOutline: false,
          outlineColor: '#1A1528',
        },
      })

      // Manual snapshot before any master exists throws a clear error
      expect(() => store.createManualMasterSnapshot(created.id)).toThrow(/尚未生成正面定妆图/)

      // Save master v1 (red) + anchor S (red), take manual snapshot (v2), then overwrite with v3 (blue)
      const redUrl = makePngDataUrl(210, 30, 30)
      const blueUrl = makePngDataUrl(30, 70, 210)
      store.saveProjectMaster(created.id, { imageDataUrl: redUrl })
      store.saveProjectAnchor(created.id, { direction: 'S', imageDataUrl: redUrl, skipHistory: true })
      const afterManual = store.createManualMasterSnapshot(created.id, '满意版手动留档')
      expect(afterManual.history).toHaveLength(2)
      expect(afterManual.history[0].kind).toBe('master')
      expect(afterManual.history[0].label).toBe('满意版手动留档')
      const manualSnapId = afterManual.history[0].id

      store.saveProjectMaster(created.id, {
        imageDataUrl: blueUrl,
        label: '重新生成正面定妆',
      })
      store.saveProjectAnchor(created.id, { direction: 'S', imageDataUrl: blueUrl, skipHistory: true })
      // Subsequent metadata update must preserve history entries untouched (`count + 0`)
      const afterMeta = store.updateProjectMetadata(created.id, { name: 'Valkyrie Renamed' })
      expect(afterMeta.history).toHaveLength(3)

      // Switching back to red snapshot moves active pointer (`count + 0`) and syncs BOTH master.png AND anchors/S.png to red!
      const restored = store.restoreHistorySnapshot(created.id, manualSnapId)
      expect(restored.history).toHaveLength(3)
      expect(restored.activeVersions?.master).toBe(manualSnapId)
      const masterPath = store.resolveProjectAssetFile(created.id, 'master.png')!.absPath
      const southAnchorPath = store.resolveProjectAssetFile(created.id, 'anchors/S.png')!.absPath
      expect(PNG.sync.read(fs.readFileSync(masterPath)).data[0]).toBe(210)
      expect(PNG.sync.read(fs.readFileSync(southAnchorPath)).data[0]).toBe(210)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    // Network/timeout Gemini errors translate to clear Chinese diagnostics
    const netMsg = formatGeminiError(new Error('Unable to make request: TypeError: fetch failed'))
    expect(netMsg).toContain('无法连接 Gemini API')
    expect(netMsg).toContain('fetch failed')

    // Notification helpers: persistence defaults, unread counting, filtering, capping, read marking
    const okRec = createNotificationRecord({
      level: 'success',
      title: '正面定妆已重新生成',
      durationMs: 42300,
      costUsd: 0.031,
      shortcut: 'open_history',
    })
    const errRec = createNotificationRecord({
      level: 'error',
      title: '重新生成正面定妆失败',
      detail: '无法连接 Gemini API',
      durationMs: 59400,
    })
    const infoRec = createNotificationRecord({
      level: 'info',
      title: '已切换角色',
    })
    expect(createToastFromNotification(okRec).persistent).toBe(false)
    expect(createToastFromNotification(errRec).persistent).toBe(true)
    expect(formatDurationSec(42300)).toBe('42.3s')
    expect(formatDurationSec(380)).toBe('380ms')

    let list = appendNotification([], infoRec, 2)
    list = appendNotification(list, okRec, 2)
    list = appendNotification(list, errRec, 2)
    expect(list).toHaveLength(2)
    expect(list[0].id).toBe(errRec.id)
    expect(countUnreadNotifications(list)).toEqual({ total: 2, errors: 1 })
    expect(filterNotifications(list, 'error')).toHaveLength(1)
    expect(filterNotifications(list, 'success')).toHaveLength(1)

    const readList = markAllNotificationsRead(list)
    expect(countUnreadNotifications(readList)).toEqual({ total: 0, errors: 0 })
  })

  it('auto-detects macOS system proxy, honors manual/env/direct precedence, and masks proxy credentials cleanly', () => {
    const scutilSample = `
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
}
`
    expect(parseMacOsScutilProxy(scutilSample)).toBe('http://127.0.0.1:7897')
    expect(parseMacOsScutilProxy('<dictionary> {\n  HTTPSEnable : 0\n}\n')).toBeNull()

    expect(normalizeProxyInput('')).toBe('')
    expect(normalizeProxyInput('direct')).toBe('direct')
    expect(normalizeProxyInput('NONE')).toBe('direct')
    expect(normalizeProxyInput('127.0.0.1:7897')).toBe('http://127.0.0.1:7897')
    expect(normalizeProxyInput('https://proxy.example.com:8443/')).toBe(
      'https://proxy.example.com:8443'
    )
    expect(() => normalizeProxyInput('socks5://127.0.0.1:7897')).toThrow(/HTTP \/ HTTPS/)
    expect(maskProxyUrl('http://alice:secret@127.0.0.1:7897')).toBe(
      'http://***:***@127.0.0.1:7897'
    )

    // Precedence: manual 'direct' overrides env & macOS system proxy
    expect(
      resolveEffectiveProxy({
        configuredProxyUrl: 'direct',
        env: { HTTPS_PROXY: 'http://127.0.0.1:9999' },
        platform: 'darwin',
        readMacOsProxy: () => 'http://127.0.0.1:7897',
      })
    ).toMatchObject({ effectiveProxyUrl: null, source: 'direct' })

    // Precedence: manual URL overrides env & macOS system proxy
    expect(
      resolveEffectiveProxy({
        configuredProxyUrl: '127.0.0.1:6152',
        env: { HTTPS_PROXY: 'http://127.0.0.1:9999' },
        platform: 'darwin',
        readMacOsProxy: () => 'http://127.0.0.1:7897',
      })
    ).toMatchObject({ effectiveProxyUrl: 'http://127.0.0.1:6152', source: 'manual' })

    // Precedence: env HTTPS_PROXY overrides macOS system proxy
    expect(
      resolveEffectiveProxy({
        configuredProxyUrl: '',
        env: { HTTPS_PROXY: 'http://127.0.0.1:9999' },
        platform: 'darwin',
        readMacOsProxy: () => 'http://127.0.0.1:7897',
      })
    ).toMatchObject({ effectiveProxyUrl: 'http://127.0.0.1:9999', source: 'env' })

    // Precedence: macOS system proxy auto-detected when no manual/env configured
    expect(
      resolveEffectiveProxy({
        configuredProxyUrl: '',
        env: {},
        platform: 'darwin',
        readMacOsProxy: () => 'http://127.0.0.1:7897',
      })
    ).toMatchObject({ effectiveProxyUrl: 'http://127.0.0.1:7897', source: 'macos_system' })

    // Direct fallback when nothing detected
    expect(
      resolveEffectiveProxy({
        configuredProxyUrl: '',
        env: {},
        platform: 'linux',
      })
    ).toMatchObject({ effectiveProxyUrl: null, source: 'direct' })

    // Pure proxy-aware fetch factory returns a callable fetch function
    expect(typeof createProxyAwareFetch({ proxyUrl: 'http://127.0.0.1:7897' })).toBe('function')
  })

  it('plans universal two-wave S->N->multi-view turnaround batches and generates archetype-agnostic dorsal locking rules', () => {
    // 1. Full 8-direction default places N in Wave 1 and remaining 6 directions in Wave 2
    const full8 = planTurnaroundWaves({ directionMode: 'full_8' })
    expect(full8.wave1).toEqual(['N'])
    expect(full8.wave2).toEqual(['SE', 'E', 'NE', 'NW', 'W', 'SW'])
    expect(full8.reusesExistingBack).toBe(false)

    // 2. Mirror-5 default places N in Wave 1 and SE/E/NE in Wave 2
    const mirror5 = planTurnaroundWaves({ directionMode: 'mirror_5' })
    expect(mirror5.wave1).toEqual(['N'])
    expect(mirror5.wave2).toEqual(['SE', 'E', 'NE'])

    // 3. 3-view axis preview (N + E) generates N first so E already bridges S + N
    const axisOnly = planTurnaroundWaves({
      directionMode: 'full_8',
      targetDirections: ['S', 'E', 'N'],
    })
    expect(axisOnly.wave1).toEqual(['N'])
    expect(axisOnly.wave2).toEqual(['E'])

    // 4. Reusing an already-approved N skips Wave 1 and runs diagonals immediately with S + N
    const reuseBack = planTurnaroundWaves({
      directionMode: 'full_8',
      targetDirections: ['SE', 'E', 'NE', 'NW', 'W', 'SW'],
      existingAnchors: { N: 'data:image/png;base64,abc' },
    })
    expect(reuseBack.wave1).toEqual([])
    expect(reuseBack.wave2).toEqual(['SE', 'E', 'NE', 'NW', 'W', 'SW'])
    expect(reuseBack.reusesExistingBack).toBe(true)

    // 5. Universal back & multi-view rules work for ANY archetype (e.g., backpack/hoodie, not just capes!)
    const backpackRunnerBible = {
      name: 'Neon Courier',
      englishPrompt: 'Cyberpunk courier with tech backpack',
      silhouetteSummary: 'Sleek hoodie and boxy cyber backpack',
      colorPalette: ['#1E293B', '#38BDF8', '#F59E0B'],
      outfitDetails: 'Front: dark zip jacket; Back: cyan tech backpack over hooded jacket',
      backDesign: 'Boxy matte-black cyber backpack with dual glowing cyan straps over hooded jacket',
      accessoriesAndWeapons: 'Right hand holds holographic parcel',
      characterRightSide: 'Right hand grips holographic parcel',
      characterLeftSide: 'Left hand empty',
      proportionsNote: '5-head',
      isAsymmetrical: true,
      recommendedChromaHex: '#00FF00' as const,
      negativeConstraints: 'blur',
    }
    const backNRule = buildBackAndMultiViewGuidance('N', backpackRunnerBible, false)
    expect(backNRule).toContain('ZERO FRONT BLEED-THROUGH')
    expect(backNRule).toContain('matte-black cyber backpack')
    const backDiagRule = buildBackAndMultiViewGuidance('NW', backpackRunnerBible, true)
    expect(backDiagRule).toContain('DUAL-VIEW BACK LOCK')
    expect(backDiagRule).toContain('Image 2')
    expect(backDiagRule).toContain('matte-black cyber backpack')
    const sideRule = buildBackAndMultiViewGuidance('E', backpackRunnerBible, true)
    expect(sideRule).toContain('3-VIEW FRONT-TO-BACK PROFILE BRIDGE')
    // When Image 2 is Back N, 3D mannequin guide label shifts cleanly to Image 3
    const shiftedChirality = buildAnatomicalSideProjectionRule('NW', backpackRunnerBible, 'Image 3')
    expect(shiftedChirality).toContain('Image 3')
    expect(shiftedChirality).not.toContain('Image 2')
  })

  it('pins fixed walk/idle/attack actions, switches 3-state preview cleanly, and falls back to static 8-dir anchors', () => {
    // 1. Core 3 fixed studio actions always stay first in exact order
    expect([...CORE_STUDIO_ACTIONS]).toEqual(['walk', 'idle', 'attack'])
    expect(normalizePinnedActions([])).toEqual(['walk', 'idle', 'attack'])
    expect(normalizePinnedActions(['attack', 'jump'], ['walk', 'roll'])).toEqual([
      'walk',
      'idle',
      'attack',
      'jump',
      'roll',
    ])

    // 2. Animated direction detection respects mirror_5 vs full_8 without fabricating ungenerated dirs
    const partialWalk = { E: ['f0', 'f1', 'f2', 'f3'] }
    expect(resolveAnimatedDirections(partialWalk, 'full_8')).toEqual(['E'])
    expect(resolveAnimatedDirections(partialWalk, 'mirror_5')).toEqual(['W', 'E'])
    expect(resolveAnimatedDirections({}, 'full_8')).toEqual([])

    // 3. 3-state preview controller: idle -> walk -> idle -> attack -> idle, and walk -> attack -> walk
    const fpsByState = { idle: 8, walk: 10, attack: 12 }
    const allReady = () => true
    let st = createInitialPreviewState('S')

    // Resting idle loops frames cleanly without moving
    let out = stepPreviewController(st, {
      dt: 0.25,
      dx: 0,
      dy: 0,
      attackTriggered: false,
      fpsByState,
      frameCount: 8,
      hasRealFrames: allReady,
    })
    expect(out.state.mode).toBe('idle')
    expect(out.shouldTranslate).toBe(false)
    expect(out.isStaticFallback).toBe(false)
    expect(out.frameIndex).toBe(2)
    st = out.state

    // Start moving NE -> enters walk at frame 0 with normalized diagonal velocity
    out = stepPreviewController(st, {
      dt: 0.1,
      dx: 1,
      dy: -1,
      attackTriggered: false,
      fpsByState,
      frameCount: 8,
      hasRealFrames: allReady,
    })
    expect(out.state.mode).toBe('walk')
    expect(out.state.direction).toBe('NE')
    expect(out.frameIndex).toBe(0)
    expect(out.shouldTranslate).toBe(true)
    expect(Math.hypot(out.moveVx, out.moveVy)).toBeCloseTo(1, 5)
    st = out.state

    // Stop moving -> returns immediately to idle preserving NE facing
    out = stepPreviewController(st, {
      dt: 0.1,
      dx: 0,
      dy: 0,
      attackTriggered: false,
      fpsByState,
      frameCount: 8,
      hasRealFrames: allReady,
    })
    expect(out.state.mode).toBe('idle')
    expect(out.state.direction).toBe('NE')
    expect(out.shouldTranslate).toBe(false)
    st = out.state

    // Trigger attack while moving E -> pauses translation, plays full 8-frame oneshot, then returns to walk
    out = stepPreviewController(st, {
      dt: 0.05,
      dx: 1,
      dy: 0,
      attackTriggered: true,
      fpsByState,
      frameCount: 8,
      hasRealFrames: allReady,
    })
    expect(out.state.mode).toBe('attack')
    expect(out.state.direction).toBe('E')
    expect(out.shouldTranslate).toBe(false)
    expect(out.frameIndex).toBe(0)
    st = out.state

    out = stepPreviewController(st, {
      dt: 0.5, // 6 frames at 12fps -> still mid-swing
      dx: 1,
      dy: 0,
      attackTriggered: false,
      fpsByState,
      frameCount: 8,
      hasRealFrames: allReady,
    })
    expect(out.state.mode).toBe('attack')
    expect(out.frameIndex).toBe(6)
    st = out.state

    out = stepPreviewController(st, {
      dt: 0.25, // +3 frames -> >= 8 -> attack finishes and resumes walk because dx=1 is still held
      dx: 1,
      dy: 0,
      attackTriggered: false,
      fpsByState,
      frameCount: 8,
      hasRealFrames: allReady,
    })
    expect(out.state.mode).toBe('walk')
    expect(out.state.direction).toBe('E')
    expect(out.shouldTranslate).toBe(true)
    st = out.state

    // 4. Missing action / partial direction fallback: only walk-E is animated; idle, attack & walk-N use static 8-dir fallback
    const onlyWalkEast = (mode: 'idle' | 'walk' | 'attack', dir: Direction8) =>
      mode === 'walk' && dir === 'E'

    // Moving North -> still walks/translates, uses static fallback frame 0 (never blank!)
    out = stepPreviewController(st, {
      dt: 0.1,
      dx: 0,
      dy: -1,
      attackTriggered: false,
      fpsByState,
      frameCount: 8,
      hasRealFrames: onlyWalkEast,
    })
    expect(out.state.mode).toBe('walk')
    expect(out.state.direction).toBe('N')
    expect(out.shouldTranslate).toBe(true)
    expect(out.isStaticFallback).toBe(true)
    expect(out.frameIndex).toBe(0)
    st = out.state

    // Trigger missing attack -> enters attack with static fallback hold, then auto-returns to idle
    out = stepPreviewController(st, {
      dt: 0.05,
      dx: 0,
      dy: 0,
      attackTriggered: true,
      fpsByState,
      frameCount: 8,
      hasRealFrames: onlyWalkEast,
    })
    expect(out.state.mode).toBe('attack')
    expect(out.isStaticFallback).toBe(true)
    expect(out.frameIndex).toBe(0)
    expect(out.state.staticAttackRemainingSec).toBeCloseTo(STATIC_ATTACK_HOLD_SEC, 4)
    st = out.state

    out = stepPreviewController(st, {
      dt: STATIC_ATTACK_HOLD_SEC + 0.05,
      dx: 0,
      dy: 0,
      attackTriggered: false,
      fpsByState,
      frameCount: 8,
      hasRealFrames: onlyWalkEast,
    })
    expect(out.state.mode).toBe('idle')
    expect(out.isStaticFallback).toBe(true)
    expect(out.frameIndex).toBe(0)

    // 5. buildProcessed8DirWalk fills every ungenerated direction with its static 8-dir anchor (zero blank frames)
    const dirColors: Record<Direction8, string> = {
      S: '#FF3333',
      SW: '#FF8833',
      W: '#FFEE33',
      NW: '#66DD33',
      N: '#33CCAA',
      NE: '#3399FF',
      E: '#7755FF',
      SE: '#DD44CC',
    }
    const staticAnchors: Partial<Record<Direction8, ReturnType<typeof createPixelBuffer>>> = {}
    for (const dir of DIRECTIONS_8) {
      const a = createPixelBuffer(32, 32)
      fillRect(a, 10, 6, 12, 22, dirColors[dir])
      staticAnchors[dir] = a
    }
    const rawEastFrames = Array.from({ length: 4 }, (_, idx) => {
      const f = createPixelBuffer(32, 32)
      fillRect(f, 8 + idx, 6, 12, 22, '#00EEFF')
      return f
    })
    const cfg: PixelProcessConfig = {
      outputMode: 'pixel',
      removeBackground: false,
      chromaHex: '#00FF00',
      chromaTolerance: 50,
      despillStrength: 0,
      quantizeToGrid: false,
      targetSize: 32,
      sampleMethod: 'majority',
      lockGlobalPalette: false,
      maxColors: 32,
      alignFeetBaseline: false,
      footMarginPx: 2,
      addOutline: false,
      outlineColor: '#111111',
    }

    // full_8 with ONLY E generated: E uses raw walk frames, W keeps static W anchor (not mirrored E), all 8 non-blank!
    const full8Partial = buildProcessed8DirWalk({
      rawFramesByDir: { E: rawEastFrames },
      directionMode: 'full_8',
      frameCount: 4,
      processConfig: cfg,
      fallbackAnchors: staticAnchors,
    })
    for (const dir of DIRECTIONS_8) {
      expect(full8Partial.framesByDir[dir]).toHaveLength(4)
      expect(getOpaqueBBox(full8Partial.framesByDir[dir][0])).not.toBeNull()
    }
    expect(full8Partial.framesByDir.W[0]).toBe(staticAnchors.W)
    expect(full8Partial.framesByDir.N[0]).toBe(staticAnchors.N)
    expect(full8Partial.framesByDir.E[0]).not.toBe(staticAnchors.E)

    // mirror_5 with ONLY E generated: E and W animate (W mirrors E), other 6 keep their static anchors!
    const mirror5Partial = buildProcessed8DirWalk({
      rawFramesByDir: { E: rawEastFrames },
      directionMode: 'mirror_5',
      frameCount: 4,
      processConfig: cfg,
      fallbackAnchors: staticAnchors,
    })
    for (const dir of DIRECTIONS_8) {
      expect(getOpaqueBBox(mirror5Partial.framesByDir[dir][0])).not.toBeNull()
    }
    expect(mirror5Partial.framesByDir.W[0]).not.toBe(staticAnchors.W)
    expect(mirror5Partial.framesByDir.N[0]).toBe(staticAnchors.N)
    expect(mirror5Partial.framesByDir.S[0]).toBe(staticAnchors.S)

    // Empty action (0 generated directions): all 8 directions cleanly display static 8-dir anchors
    const emptyAction = buildProcessed8DirWalk({
      rawFramesByDir: {},
      directionMode: 'full_8',
      frameCount: 4,
      processConfig: cfg,
      fallbackAnchors: staticAnchors,
    })
    for (const dir of DIRECTIONS_8) {
      expect(emptyAction.framesByDir[dir][0]).toBe(staticAnchors[dir])
    }
  })

  it('compiles 3-layer orthogonal style fusion, builds anti-copy category rules, and persists StylePacks safely', () => {
    // 1. Orthogonal 3-layer fusion (Medium × Genre × Mood) with secondary blend weights
    const fusion = {
      ...DEFAULT_STYLE_FUSION,
      artRoute: 'hd_2d' as const,
      primaryMedium: 'realistic_stylized' as const,
      secondaryAccent: 'ink_brush' as const,
      mediumPrimaryWeight: 75,
      primaryGenre: 'eastern_xianxia' as const,
      secondaryGenre: 'cyberpunk_scifi' as const,
      genrePrimaryWeight: 70,
      mood: 'mineral_elegant' as const,
      fusionNote: '克制矿石青绿配微弱全息细纹',
    }
    const tech = {
      ...DEFAULT_STYLE_TECH_SPECS,
      perspective: 'topdown_34' as const,
      defaultSpriteSize: 256 as const,
      tileUnitPx: 64,
    }
    const bible = buildStyleBibleFromFusion(fusion, tech, ['金色高马尾', '绯红披风'])
    expect(bible.renderingCraft).toContain('75%')
    expect(bible.renderingCraft).toContain('25%')
    expect(bible.worldMotifs).toContain('70%')
    expect(bible.worldMotifs).toContain('30%')
    expect(bible.excludedContentTags).toEqual(['金色高马尾', '绯红披风'])

    // 2. Category-specific commercial art-direction sub-rules + Anti-Copy Content Firewall
    const mockPack = { name: '青绿赛博仙侠', fusion, techSpecs: tech, bible }
    const charBlock = buildStyleGrammarPromptBlock(mockPack, 'character')
    expect(charBlock).toContain('PLAYABLE CHARACTER')
    expect(charBlock).toContain('60-30-10')
    expect(charBlock).toContain('ANTI-COPY CONTENT FIREWALL')
    expect(charBlock).toContain('金色高马尾, 绯红披风')

    const tileBlock = buildStyleGrammarPromptBlock(mockPack, 'scene_tile')
    expect(tileBlock).toContain('SEAMLESS ENVIRONMENT GROUND TILE')
    expect(tileBlock).toContain('20–35%')

    const uiBlock = buildStyleGrammarPromptBlock(mockPack, 'ui_frame')
    expect(uiBlock).toContain('9-slice')
    expect(uiBlock).toContain('ZERO letters/numbers/text inside')

    const refInstr = buildStyleOnlyReferenceInstruction(1, mockPack, 'character')
    expect(refInstr).toContain('Image 1')
    expect(refInstr).toContain('STYLE-ONLY ANCHOR')
    expect(refInstr).toContain('金色高马尾')

    // 3. Isolated local StylePack folder store (CRUD, benchmark PNGs, anchor read, path safety)
    expect(sanitizeStylePackId('  ../Evil Style!! ')).toBe('evil_style')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-style-test-'))
    try {
      const store = createStylePackStore(tmpDir)
      const created = store.createStylePack({
        name: '青绿赛博仙侠',
        fusion,
        techSpecs: tech,
        bible,
      })
      expect(created.status).toBe('draft')
      expect(store.listStylePacks()).toHaveLength(1)

      const tinyPng = new PNG({ width: 4, height: 4 })
      tinyPng.data.fill(200)
      const tinyDataUrl = `data:image/png;base64,${PNG.sync.write(tinyPng).toString('base64')}`
      const withBench = store.saveStyleBenchmarkImage(created.id, 'neutral_char', tinyDataUrl, {
        labelZh: '中立标杆角色',
        prompt: 'neutral traveler',
      })
      expect(withBench.benchmarks.neutral_char?.imageUrl).toContain(`/api/style-packs/${created.id}/asset/benchmarks/neutral_char.png`)
      expect(store.readStyleAnchorDataUrl(created.id, 'neutral_char')).toMatch(/^data:image\/png;base64,/)

      const locked = store.updateStylePack(created.id, { status: 'locked' })
      expect(locked.status).toBe('locked')
      expect(store.listStylePacks()[0].hasNeutralAnchor).toBe(true)
      expect(store.listStylePacks()[0].status).toBe('locked')

      // Path traversal inside asset resolver is strictly neutralized
      const escaped = store.resolveStyleAssetPath(created.id, '../../etc/passwd')
      expect(escaped === null || escaped.startsWith(path.resolve(tmpDir, created.id))).toBe(true)

      expect(store.deleteStylePack(created.id)).toBe(true)
      expect(store.listStylePacks()).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('builds modular base-body/part/extraction/fusion prompts, computes tight square icon bounds, and persists ModularStore safely', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { PNG } = await import('pngjs')
    const {
      buildBaseBodyPrompt,
      buildEquipmentPartPrompt,
      buildExtractPartPrompt,
      buildModularComposePrompt,
    } = await import('../../../server/services/modularDirector')
    const { createModularStore, sanitizeModularId } = await import(
      '../../../server/storage/modularStore'
    )
    const { computeTightAlphaBounds, computeCenteredSquareIconRect } = await import('../iconExport')

    // 1. Prompt builders across base body, all 4 equipment slots, extraction, full_dress & swap_slot
    const bodyPrompt = buildBaseBodyPrompt({
      bodyType: 'female_standard',
      skinTone: '自然白皙',
      hairStyle: '利落齐肩短发',
    })
    expect(bodyPrompt).toContain('BASE BODY')
    expect(bodyPrompt).toContain('STRICTLY ZERO armor plates')
    expect(bodyPrompt).toContain('BOTH hands completely empty')

    const outfitPrompt = buildEquipmentPartPrompt({
      slot: 'outfit',
      prompt: '翡翠绿游侠皮甲套装',
      paletteNote: '60% 森林绿，30% 深棕，10% 古铜',
    })
    expect(outfitPrompt).toContain('invisible ghost mannequin')
    expect(outfitPrompt).toContain('ZERO human head')

    const weaponPrompt = buildEquipmentPartPrompt({
      slot: 'weapon_main',
      prompt: '符文长剑',
    })
    expect(weaponPrompt).toContain('35-degree diagonal angle')
    expect(weaponPrompt).toContain('32px–64px inventory icons')

    const extractPrompt = buildExtractPartPrompt({
      slot: 'weapon_main',
      extraHint: '提取蓝晶长枪',
    })
    expect(extractPrompt).toContain('OBJECT EXTRACTION')
    expect(extractPrompt).toContain('reconstruct the occluded handle grip')

    const fullComposePrompt = buildModularComposePrompt({
      mode: 'full_dress',
      body: { name: '女素体', bodyType: 'female_standard', prompt: '' },
      parts: [
        { slot: 'outfit', name: '游侠皮甲', prompt: '绿皮甲', imageIndex: 2 },
        { slot: 'weapon_main', name: '蓝晶长枪', prompt: '长枪', imageIndex: 3 },
      ],
      roleNotes: ['Image 1 is Base Body', 'Image 2 is Outfit', 'Image 3 is Weapon'],
    })
    expect(fullComposePrompt).toContain('AI SECONDARY MODULAR DRESSING')
    expect(fullComposePrompt).toContain('ANATOMICAL RIGHT HAND')
    expect(fullComposePrompt).toContain('NO paper-doll')

    const swapPrompt = buildModularComposePrompt({
      mode: 'swap_slot',
      body: { name: '女素体', bodyType: 'female_standard', prompt: '' },
      parts: [{ slot: 'weapon_main', name: '暗影法杖', prompt: '法杖', imageIndex: 2 }],
      swapSlot: 'weapon_main',
      roleNotes: ['Image 1 is Current Character', 'Image 2 is New Weapon'],
    })
    expect(swapPrompt).toContain('LOCALIZED MODULAR EQUIPMENT SWAP')
    expect(swapPrompt).toContain('STRICT PRESERVATION LOCK')

    // 2. Tight alpha bounding box & centered square icon rect calculation
    const w = 20
    const h = 20
    const rgba = new Uint8ClampedArray(w * h * 4)
    // Paint opaque 4x10 sword blade from x=8..11, y=5..14
    for (let y = 5; y <= 14; y++) {
      for (let x = 8; x <= 11; x++) {
        const idx = (y * w + x) * 4
        rgba[idx] = 200
        rgba[idx + 1] = 220
        rgba[idx + 2] = 255
        rgba[idx + 3] = 255
      }
    }
    const bounds = computeTightAlphaBounds(rgba, w, h)
    expect(bounds).toEqual({ minX: 8, minY: 5, maxX: 11, maxY: 14, width: 4, height: 10 })
    const rect = computeCenteredSquareIconRect(bounds, 100, 0.1)
    expect(rect.dh).toBe(80)
    expect(rect.dw).toBe(32)
    expect(rect.dx).toBe(34)
    expect(rect.dy).toBe(10)

    // 3. Isolated ModularStore CRUD, style filtering, dataUrl reading & path traversal protection
    expect(sanitizeModularId('  ../../Bad Body!! ', 'body')).toBe('bad_body')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-modular-test-'))
    try {
      const store = createModularStore(tmpDir)
      const tinyPng = new PNG({ width: 4, height: 4 })
      tinyPng.data.fill(210)
      const tinyDataUrl = `data:image/png;base64,${PNG.sync.write(tinyPng).toString('base64')}`

      const body = store.saveBaseBody(
        {
          name: '测试女素体',
          bodyType: 'female_standard',
          stylePackId: 'style_a',
          prompt: 'neutral base',
        },
        tinyDataUrl
      )
      expect(body.imageUrl).toContain(`/api/modular/asset/bodies/${body.id}/body.png`)
      expect(store.listBaseBodies('style_a')).toHaveLength(1)
      expect(store.listBaseBodies('style_b')).toHaveLength(0)
      expect(store.readBaseBodyDataUrl(body.id)).toMatch(/^data:image\/png;base64,/)

      const part = store.saveEquipmentPart(
        {
          name: '测试蓝晶枪',
          slot: 'weapon_main',
          stylePackId: 'style_a',
          prompt: 'crystal lance',
          extractedFromProjectId: 'valkyrie_paladin',
        },
        tinyDataUrl
      )
      expect(part.imageUrl).toContain(`/api/modular/asset/parts/${part.id}/part.png`)
      expect(store.listEquipmentParts({ stylePackId: 'style_a', slot: 'weapon_main' })).toHaveLength(1)
      expect(store.listEquipmentParts({ slot: 'head' })).toHaveLength(0)
      expect(store.readEquipmentPartDataUrl(part.id)).toMatch(/^data:image\/png;base64,/)

      // Path traversal blocked
      expect(store.resolveModularAssetPath('parts', part.id, '../../etc/passwd')).toBeNull()

      expect(store.deleteBaseBody(body.id)).toBe(true)
      expect(store.deleteEquipmentPart(part.id)).toBe(true)
      expect(store.listBaseBodies()).toHaveLength(0)
      expect(store.listEquipmentParts()).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('builds Scene Workshop master/tile/layer-decomposition/prop prompts, extracts multi-image turns, and persists SceneStore safely', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { PNG } = await import('pngjs')
    const {
      buildMasterScenePrompt,
      buildSeamlessGroundTilePrompt,
      buildFallbackScenePlan,
      buildSingleLayerExtractionPrompt,
      buildExtractScenePropPrompt,
    } = await import('../../../server/services/sceneDirector')
    const { extractAllImagesFromInteraction } = await import('../../../server/services/geminiClient')
    const { createSceneStore, sanitizeSceneId } = await import('../../../server/storage/sceneStore')

    // 1. Prompt builders
    const masterPrompt = buildMasterScenePrompt({
      prompt: '晨雾古林遗迹广场',
      aspectRatio: '16:9',
    })
    expect(masterPrompt).toContain('20–35%')
    expect(masterPrompt).toContain('STRICTLY ZERO playable characters')

    const tilePrompt = buildSeamlessGroundTilePrompt({
      prompt: '青苔风化石板路',
    })
    expect(tilePrompt).toContain('seamlessly tileable')
    expect(tilePrompt).toContain('ZERO visible seam lines')

    const fallbackPlan = buildFallbackScenePlan(4)
    expect(fallbackPlan.layers).toHaveLength(4)
    const opaquePrompt = buildSingleLayerExtractionPrompt({
      layer: fallbackPlan.layers[0],
      allLayers: fallbackPlan.layers,
      aspectRatio: '16:9',
    })
    expect(opaquePrompt).toContain('100% OPAQUE')
    expect(opaquePrompt).toContain('DO NOT crop, zoom, pan, re-center, rescale, shift')
    const transpPrompt = buildSingleLayerExtractionPrompt({
      layer: fallbackPlan.layers[2],
      allLayers: fallbackPlan.layers,
      aspectRatio: '16:9',
    })
    expect(transpPrompt).toContain('100% pure native transparent alpha')
    expect(transpPrompt).not.toContain('#00FF00')

    const propPrompt = buildExtractScenePropPrompt({ propName: '风化石碑拱门' })
    expect(propPrompt).toContain('SCENE OBJECT CUTOUT EXTRACTION')
    expect(propPrompt).toContain('风化石碑拱门')

    // 2. Multi-image interaction extraction preserves order and preceding captions
    const multi = extractAllImagesFromInteraction({
      steps: [
        {
          type: 'model_output',
          content: [
            { type: 'text', text: '底层地面与远景' },
            { type: 'image', data: 'AAA=', mime_type: 'image/png' },
            { type: 'text', text: '前景树叶遮挡' },
            { type: 'image', data: 'BBB=', mime_type: 'image/png' },
          ],
        },
      ],
    })
    expect(multi).toHaveLength(2)
    expect(multi[0].precedingText).toBe('底层地面与远景')
    expect(multi[1].data).toBe('BBB=')

    // 3. Isolated SceneStore CRUD, master/tile/layers/props persistence & path traversal safety
    expect(sanitizeSceneId('  ../My Forest!! ')).toBe('my_forest')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-scene-test-'))
    try {
      const store = createSceneStore(tmpDir)
      const tinyPng = new PNG({ width: 4, height: 4 })
      tinyPng.data.fill(180)
      const tinyDataUrl = `data:image/png;base64,${PNG.sync.write(tinyPng).toString('base64')}`

      const created = store.createScene({ name: '古林遗迹', aspectRatio: '16:9', stylePackId: 'style_a' })
      const withMaster = store.saveSceneMaster(created.id, tinyDataUrl, { masterPrompt: 'forest' })
      expect(withMaster.masterUrl).toContain(`/api/scenes/${created.id}/asset/master.png`)

      const withTile = store.saveSceneTile(created.id, tinyDataUrl, { tilePrompt: 'moss stone' })
      expect(withTile.tileUrl).toContain(`/api/scenes/${created.id}/asset/tile.png`)

      const withLayers = store.saveSceneLayers(created.id, [
        {
          label: '底层地面',
          role: 'ground_base',
          isOpaque: true,
          transparentRatio: 0,
          parallaxSpeed: 0.6,
          inFrontOfCharacter: false,
          imageDataUrl: tinyDataUrl,
        },
        {
          label: '前景树叶',
          role: 'foreground',
          isOpaque: false,
          transparentRatio: 0.85,
          parallaxSpeed: 1.25,
          inFrontOfCharacter: true,
          imageDataUrl: tinyDataUrl,
        },
      ])
      expect(withLayers.layers).toHaveLength(2)
      expect(withLayers.layers[1].imageUrl).toContain('layers/layer_1.png')

      const withProp = store.saveSceneProp(created.id, {
        name: '古石柱',
        prompt: 'weathered stone pillar',
        imageDataUrl: tinyDataUrl,
      })
      expect(withProp.props).toHaveLength(1)
      expect(store.listScenes()[0].layerCount).toBe(2)
      expect(store.listScenes()[0].propCount).toBe(1)

      // Path traversal blocked
      expect(store.resolveSceneAssetPath(created.id, '../../etc/passwd')).toBeNull()

      const afterPropDel = store.deleteSceneProp(created.id, withProp.props[0].id)
      expect(afterPropDel.props).toHaveLength(0)

      expect(store.deleteScene(created.id)).toBe(true)
      expect(store.listScenes()).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('builds unified 3-state 8-direction PlayableCharacterRuntime shared across Character and Scene workshops', async () => {
    const { buildPlayableCharacterRuntime } = await import('../characterRuntime')

    // Synthesize simple 16x16 opaque colored character blocks (S anchor, N anchor, E animated 4 frames)
    const makeSolid = (r: number, g: number, b: number) => {
      const buf = createPixelBuffer(16, 16)
      for (let y = 3; y < 14; y++) {
        for (let x = 5; x < 11; x++) {
          const i = (y * 16 + x) * 4
          buf.data[i] = r
          buf.data[i + 1] = g
          buf.data[i + 2] = b
          buf.data[i + 3] = 255
        }
      }
      return buf
    }

    const masterS = makeSolid(220, 80, 90)
    const anchorN = makeSolid(60, 120, 210)
    const walkEFrames = [
      makeSolid(40, 200, 120),
      makeSolid(50, 210, 130),
      makeSolid(60, 220, 140),
      makeSolid(70, 230, 150),
    ]

    const runtime = buildPlayableCharacterRuntime({
      projectId: 'hero_shared',
      name: '共享动画测试角色',
      config: { directionMode: 'mirror_5', walkFrameCount: 4 },
      processConfig: {
        outputMode: 'hd_smooth',
        removeBackground: false,
        chromaHex: '#FF00FF',
        chromaTolerance: 60,
        despillStrength: 0,
        quantizeToGrid: false,
        targetSize: 32,
        sampleMethod: 'majority',
        lockGlobalPalette: false,
        maxColors: 32,
        alignFeetBaseline: true,
        verticalAlignMode: 'lock_feet',
        footMarginPx: 1,
        addOutline: false,
        outlineColor: '#111111',
      },
      chromaHex: '#FF00FF',
      rawMasterBuf: masterS,
      rawAnchors: { S: masterS, N: anchorN },
      rawActionFrames: { walk: { E: walkEFrames }, idle: {}, attack: {} },
    })

    expect(runtime.projectId).toBe('hero_shared')
    expect(runtime.isHdSmooth).toBe(true)
    expect(runtime.frameCount).toBe(4)
    // mirror_5 automatically expands animated walk.E -> walk.W
    expect(runtime.pools.walk.animatedDirs).toEqual(['W', 'E'])
    expect(runtime.pools.idle.animatedDirs).toEqual([])
    expect(runtime.pools.attack.animatedDirs).toEqual([])
    // Every direction across all 3 pools is non-blank (static 8-dir fallback guarantees zero blanks)
    for (const state of ['walk', 'idle', 'attack'] as const) {
      for (const dir of DIRECTIONS_8) {
        expect(runtime.pools[state].framesByDir[dir]).toHaveLength(4)
        expect(getOpaqueBBox(runtime.pools[state].framesByDir[dir][0])).not.toBeNull()
      }
    }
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

  it('builds Prop & Icon Workshop prompts (world/inventory/skill/variant), packs icon atlases, and persists PropStore safely', async () => {
    const {
      buildWorldPropPrompt,
      buildInventoryIconPrompt,
      buildSkillIconPrompt,
      buildPropStateVariantPrompt,
    } = await import('../../../server/services/propDirector')
    const { createPropStore, sanitizePropId } = await import('../../../server/storage/propStore')
    const { computeIconAtlasLayout } = await import('../iconExport')

    const stylePack = {
      version: 1 as const,
      id: 'style_prop_test',
      name: '青翠手绘奇幻',
      status: 'locked' as const,
      fusion: { ...DEFAULT_STYLE_FUSION, artRoute: 'hd_2d' as const },
      techSpecs: { ...DEFAULT_STYLE_TECH_SPECS, perspective: 'topdown_34' as const },
      bible: {
        ...buildStyleBibleFromFusion(DEFAULT_STYLE_FUSION, DEFAULT_STYLE_TECH_SPECS),
        excludedContentTags: ['blonde valkyrie hair', 'crimson knight cape'],
      },
      benchmarks: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    // 1. Category-differentiated prompts + anti-copy firewall
    const worldPrompt = buildWorldPropPrompt({
      prompt: '符文秘银宝箱（关闭状态）',
      paletteNote: '深胡桃木与冷银',
      stylePack,
    })
    expect(worldPrompt).toContain('WORLD PICKUP / INTERACTABLE MAP PROP')
    expect(worldPrompt).toContain('ZERO cast ground shadow')
    expect(worldPrompt).toContain('blonde valkyrie hair')

    const invPrompt = buildInventoryIconPrompt({
      prompt: '绯红生命药剂瓶',
      stylePack,
    })
    expect(invPrompt).toContain('ONE-FEATURE RULE')
    expect(invPrompt).toContain('32×32px')
    expect(invPrompt).toContain('MODULAR FRAME SEPARATION')

    const skillFullPrompt = buildSkillIconPrompt({
      prompt: '炽焰弧光斩',
      framing: 'full_bleed',
      stylePack,
    })
    expect(skillFullPrompt).toContain('FULL-BLEED SQUARE SKILL TILE')

    const skillEmblemPrompt = buildSkillIconPrompt({
      prompt: '圣光庇护盾',
      framing: 'transparent_emblem',
      stylePack,
    })
    expect(skillEmblemPrompt).toContain('TRANSPARENT SKILL / BUFF EMBLEM')

    const variantPrompt = buildPropStateVariantPrompt({
      category: 'world_prop',
      framing: 'transparent_emblem',
      variantPrompt: '宝箱盖子完全打开并溢出温暖金光',
      stylePack,
    })
    expect(variantPrompt).toContain('PIXEL-ALIGNED PROP / ICON STATE VARIANT')
    expect(variantPrompt).toContain('ZERO jumping or size drift')

    // 2. Deterministic icon atlas layout packing + Retina physical CSS size & alpha-safe unsharp mask
    const { applyGentleIconUnsharpMask, getRetinaPhysicalCssSize } = await import('../iconExport')
    expect(getRetinaPhysicalCssSize(128, 2)).toBe(64)
    expect(getRetinaPhysicalCssSize(64, 2)).toBe(32)
    expect(getRetinaPhysicalCssSize(32, 1)).toBe(32)

    const sharpBuf = new Uint8ClampedArray(5 * 5 * 4)
    for (let y = 1; y <= 3; y++) {
      for (let x = 1; x <= 3; x++) {
        const i = (y * 5 + x) * 4
        const v = x === 2 && y === 2 ? 180 : 120
        sharpBuf[i] = v
        sharpBuf[i + 1] = v
        sharpBuf[i + 2] = v
        sharpBuf[i + 3] = 255
      }
    }
    applyGentleIconUnsharpMask(sharpBuf, 5, 5, 0.35)
    expect(sharpBuf[3]).toBe(0) // transparent outer border stays strictly untouched
    expect(sharpBuf[(2 * 5 + 2) * 4]).toBeGreaterThan(180) // interior contrast boosted cleanly

    const layout = computeIconAtlasLayout(['potion', 'chest', 'key', 'shield', 'scroll'], 64, 2)
    expect(layout.cols).toBe(3)
    expect(layout.rows).toBe(2)
    expect(layout.sheetWidth).toBe(3 * 66 + 2)
    expect(layout.sheetHeight).toBe(2 * 66 + 2)
    expect(layout.frames.potion.frame).toEqual({ x: 2, y: 2, w: 64, h: 64 })
    expect(layout.frames.shield.frame).toEqual({ x: 2, y: 68, w: 64, h: 64 })
    expect(layout.frames.scroll.frame).toEqual({ x: 68, y: 68, w: 64, h: 64 })

    // 3. Local folder PropStore CRUD, variants, and path traversal guard
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-props-'))
    try {
      const store = createPropStore(tmpDir)
      const png = new PNG({ width: 16, height: 16 })
      png.data.fill(255)
      const dummyUrl = `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`

      expect(sanitizePropId('../evil/Chest!!')).toBe('evil_chest')

      const created = store.createProp({
        name: '符文秘银宝箱',
        category: 'world_prop',
        rarityHint: 'epic',
        prompt: '奇幻银边宝箱',
        stylePackId: stylePack.id,
        imageDataUrl: dummyUrl,
      })
      expect(created.imageUrl).toContain(`/api/props/${created.id}/asset/base.png`)
      expect(store.listProps()).toHaveLength(1)
      expect(store.resolveAssetPath(created.id, '../secret.json')).toBeNull()
      expect(store.resolveAssetPath(created.id, 'base.png')).not.toBeNull()

      const withVar = store.addVariant(created.id, {
        label: '打开态',
        prompt: '盖子打开散发金光',
        imageDataUrl: dummyUrl,
      })
      expect(withVar.variants).toHaveLength(1)
      expect(withVar.variants[0].imageUrl).toContain('/variants/')

      const renamed = store.updateProp(created.id, { name: '秘银宝藏箱', rarityHint: 'legendary' })
      expect(renamed.name).toBe('秘银宝藏箱')
      expect(renamed.rarityHint).toBe('legendary')

      const afterDelVar = store.deleteVariant(created.id, withVar.variants[0].id)
      expect(afterDelVar.variants).toHaveLength(0)

      store.deleteProp(created.id)
      expect(store.listProps()).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('builds UI Workshop 9-slice prompts, generates Godot 4 StyleBoxTexture & Unity border configs, and persists UiStore with SVG safely', async () => {
    const {
      buildUiPanelPrompt,
      buildUiButtonPrompt,
      buildUiBarFramePrompt,
      buildUiSlotFramePrompt,
      peelOpaqueOuterBackdropPng,
      peelSvgEmbeddedBackdropPngs,
    } = await import('../../../server/services/uiDirector')
    const {
      clampNineSliceMargins,
      createUiStore,
      sanitizeUiAssetId,
    } = await import('../../../server/storage/uiStore')
    const {
      buildGodot4StyleBoxTextureTres,
      buildUnityNineSliceManifest,
      resolvePixelNineSliceMargins,
    } = await import('../uiExport')

    const stylePack = {
      version: 1 as const,
      id: 'style_ui_test',
      name: '圣殿奇幻赛璐璐',
      status: 'locked' as const,
      fusion: { ...DEFAULT_STYLE_FUSION, artRoute: 'hd_2d' as const },
      techSpecs: { ...DEFAULT_STYLE_TECH_SPECS, perspective: 'topdown_34' as const },
      bible: {
        ...buildStyleBibleFromFusion(DEFAULT_STYLE_FUSION, DEFAULT_STYLE_TECH_SPECS),
        excludedContentTags: ['valkyrie spear'],
      },
      benchmarks: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    // 1. Strict 0° flat orthographic + category-specific rules
    const panelPrompt = buildUiPanelPrompt({ prompt: '银金对称弹窗', stylePack })
    expect(panelPrompt).toContain('0° FLAT ORTHOGRAPHIC 2D FRONT VIEW')
    expect(panelPrompt).toContain('CALM LOW-NOISE TEXT INTERIOR')
    expect(panelPrompt).toContain('valkyrie spear')

    const btnPrompt = buildUiButtonPrompt({ prompt: '确认按钮', stylePack })
    expect(btnPrompt).toContain('PERFECT LEFT-RIGHT SYMMETRY')
    expect(btnPrompt).toContain('STRICTLY ZERO text')

    const barPrompt = buildUiBarFramePrompt({ prompt: '骑士血条框', stylePack })
    expect(barPrompt).toContain('HOLLOW / DARK RECESSED EMPTY TRACK')
    expect(barPrompt).toContain('DO NOT paint red health liquid')

    const slotPrompt = buildUiSlotFramePrompt({ prompt: '技能方槽', stylePack })
    expect(slotPrompt).toContain('1:1 square frame')

    // 2. 9-slice pixel math + Godot 4 StyleBoxTexture .tres + Unity border manifest
    const pm = resolvePixelNineSliceMargins(512, 384, { left: 0.25, right: 0.25, top: 0.2, bottom: 0.2 })
    expect(pm).toEqual({ left: 128, right: 128, top: 77, bottom: 77 })

    const tres = buildGodot4StyleBoxTextureTres({
      textureFilename: 'ui/dialog_panel.png',
      pixelMargins: pm,
      contentPaddingPx: 16,
    })
    expect(tres).toContain('type="StyleBoxTexture"')
    expect(tres).toContain('texture_margin_left = 128.0')
    expect(tres).toContain('texture_margin_bottom = 77.0')

    const unityManifest = buildUnityNineSliceManifest([
      {
        id: 'dialog_panel',
        name: '圣殿对话框',
        category: 'panel',
        textureFile: 'ui/dialog_panel.png',
        svgFile: 'ui/dialog_panel.svg',
        width: 512,
        height: 384,
        pixelMargins: pm,
      },
    ])
    expect(unityManifest.assets[0].unitySpriteBorderLBRT).toEqual({
      left: 128,
      bottom: 77,
      right: 128,
      top: 77,
    })
    expect(unityManifest.assets[0].svgFile).toBe('ui/dialog_panel.svg')

    // 3. UiStore persistence (PNG + SVG + 9-slice margins + path traversal protection)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-ui-'))
    try {
      const store = createUiStore(tmpDir)
      const png = new PNG({ width: 16, height: 16 })
      png.data.fill(255)
      const dummyUrl = `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`

      expect(sanitizeUiAssetId('../bad/Panel!')).toBe('bad_panel')
      expect(clampNineSliceMargins({ left: 0.99, right: -1, top: 0.2, bottom: 0.2 })).toEqual({
        left: 0.44,
        right: 0.04,
        top: 0.2,
        bottom: 0.2,
      })

      const created = store.createUiAsset({
        name: '圣殿对话框',
        category: 'panel',
        outputMode: 'svg_layering',
        prompt: '银金对称对话框',
        stylePackId: stylePack.id,
        imageDataUrl: dummyUrl,
        svgText: '<svg xmlns="http://www.w3.org/2000/svg"><g id="frame"></g><g id="bg"></g></svg>',
        svgGroupCount: 2,
      })
      expect(created.imageUrl).toContain(`/api/ui-assets/${created.id}/asset/base.png`)
      expect(created.svgUrl).toContain(`/api/ui-assets/${created.id}/asset/vector.svg`)
      expect(created.svgGroupCount).toBe(2)
      expect(store.resolveAssetPath(created.id, '../ui.json')).toBeNull()
      expect(store.resolveAssetPath(created.id, 'vector.svg')).not.toBeNull()

      const updated = store.updateUiAsset(created.id, {
        sliceMargins: { left: 0.18, right: 0.18, top: 0.22, bottom: 0.22 },
      })
      expect(updated.sliceMargins.left).toBe(0.18)

      store.deleteUiAsset(created.id)
      expect(store.listUiAssets()).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }

    // 4. Universal svg_layering opaque outer backdrop peel (preserves interior bright highlights & skips already-transparent PNGs)
    const opaqueSlot = new PNG({ width: 32, height: 32 })
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const i = (y * 32 + x) * 4
        const inFrame = x >= 6 && x < 26 && y >= 6 && y < 26
        const inInteriorHighlight = x >= 14 && x < 18 && y >= 14 && y < 18
        if (!inFrame) {
          // Opaque solid white outer canvas (simulating Nano Banana 3 svg_layering output)
          opaqueSlot.data[i] = 255
          opaqueSlot.data[i + 1] = 255
          opaqueSlot.data[i + 2] = 255
          opaqueSlot.data[i + 3] = 255
        } else if (inInteriorHighlight) {
          // Pure white specular gleam enclosed inside the frame MUST survive untouched
          opaqueSlot.data[i] = 255
          opaqueSlot.data[i + 1] = 255
          opaqueSlot.data[i + 2] = 255
          opaqueSlot.data[i + 3] = 255
        } else {
          // Dark silver frame bevel
          opaqueSlot.data[i] = 42
          opaqueSlot.data[i + 1] = 56
          opaqueSlot.data[i + 2] = 84
          opaqueSlot.data[i + 3] = 255
        }
      }
    }
    const rawSlotB64 = PNG.sync.write(opaqueSlot).toString('base64')
    const peeledSlotB64 = peelOpaqueOuterBackdropPng(rawSlotB64)
    const peeledPng = PNG.sync.read(Buffer.from(peeledSlotB64, 'base64'))
    expect(peeledPng.data[3]).toBe(0) // corner (0,0) peeled to transparent
    expect(peeledPng.data[(8 * 32 + 8) * 4 + 3]).toBe(255) // dark bevel intact
    expect(peeledPng.data[(16 * 32 + 16) * 4 + 3]).toBe(255) // enclosed bright white specular intact!

    // Embedded PNG inside layered SVG is also cleaned identically
    const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg"><g id="slot"><image href="data:image/png;base64,${rawSlotB64}" /></g></svg>`
    const cleanedSvg = peelSvgEmbeddedBackdropPngs(rawSvg)
    const matchB64 = cleanedSvg.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)
    expect(matchB64).not.toBeNull()
    const embeddedPng = PNG.sync.read(Buffer.from(matchB64![1], 'base64'))
    expect(embeddedPng.data[3]).toBe(0)
    expect(embeddedPng.data[(16 * 32 + 16) * 4 + 3]).toBe(255)

    // Already natively transparent PNG must return byte-identical (no-op)
    expect(peelOpaqueOuterBackdropPng(peeledSlotB64)).toBe(peeledSlotB64)
  })

  it('generates 17x17x17 .cube 3D LUTs, Godot/Unity grading & 2D Paper-Doll rigs, composites audit contact sheets, and persists workspace grading config', async () => {
    const {
      applyColorGradeToRgbaBuffer,
      buildColorGradeCubeLutText,
      buildGodot4ColorGradeShader,
      buildUnityUrpGradingJson,
      getColorGradePresetConfig,
      gradeRgbNorm,
    } = await import('../colorGrading')
    const {
      buildGodot4PaperDollTscn,
      buildSpineCompatibleRigJson,
      mapModularSlotToPaperDollSlot,
    } = await import('../paperDollRig')
    const { buildGameBundleManifest, buildGodot4SceneParallaxTscn } = await import('../bundleExport')
    const { composeCrossAssetContactSheetPng, inspectPngMetrics } = await import(
      '../../../server/services/bundleDirector'
    )

    // 1. Color Grading LUT math + 17^3 .cube + Godot .gdshader + Unity URP JSON
    const neutral = getColorGradePresetConfig('neutral')
    expect(gradeRgbNorm(0.5, 0.25, 0.75, neutral)).toEqual([0.5, 0.25, 0.75])

    const filmic = getColorGradePresetConfig('hd2d_filmic')
    expect(filmic.enabled).toBe(true)
    const [rOut, gOut, bOut] = gradeRgbNorm(0.6, 0.5, 0.4, filmic)
    expect(rOut).toBeGreaterThan(0.5)
    expect(rOut).toBeLessThanOrEqual(1)
    expect(bOut).toBeGreaterThanOrEqual(0)
    expect(gOut).toBeGreaterThanOrEqual(0)

    const rgba = new Uint8ClampedArray([0, 0, 0, 0, 128, 128, 128, 255])
    const gradedRgba = applyColorGradeToRgbaBuffer(rgba, filmic)
    expect(gradedRgba[3]).toBe(0) // transparent pixel strictly untouched
    expect(gradedRgba[7]).toBe(255) // opaque pixel alpha preserved

    const cubeText = buildColorGradeCubeLutText(filmic, 17, 'Test_HD2D')
    expect(cubeText).toContain('TITLE "Test_HD2D"')
    expect(cubeText).toContain('LUT_3D_SIZE 17')
    const dataLines = cubeText
      .split('\n')
      .filter((l) => /^\d+\.\d{6} \d+\.\d{6} \d+\.\d{6}$/.test(l))
    expect(dataLines).toHaveLength(17 * 17 * 17)

    const gdShader = buildGodot4ColorGradeShader(filmic)
    expect(gdShader).toContain('shader_type canvas_item;')
    expect(gdShader).toContain('uniform bool grade_enabled = true;')

    const unityProfile = buildUnityUrpGradingJson(filmic, 'test_lut17.cube')
    expect(unityProfile.recommendedLutFile).toBe('test_lut17.cube')
    expect(unityProfile.splitToning.shadowsHex).toBe(filmic.shadowTintHex)

    // 2. 2D Modular Paper-Doll Socket Rig (Spine JSON + Godot 4 Node2D .tscn)
    expect(mapModularSlotToPaperDollSlot('back_or_offhand')).toBe('cloak')
    expect(mapModularSlotToPaperDollSlot('outfit')).toBe('chest')
    expect(mapModularSlotToPaperDollSlot('weapon_main')).toBe('weapon_main')

    const equippedRefs = [
      {
        slotId: 'cloak' as const,
        partId: 'part_cloak',
        partName: '星辰披风',
        textureRelPath: 'modular/parts/back_or_offhand_cloak.png',
        transform: { x: 0, y: 0.04, scale: 0.9, rotationDeg: 0, zIndex: -10 },
      },
      {
        slotId: 'weapon_main' as const,
        partId: 'part_bow',
        partName: '翡翠符文战弓',
        textureRelPath: 'modular/parts/weapon_main_bow.png',
        transform: { x: -0.3, y: 0.04, scale: 0.62, rotationDeg: -8, zIndex: 40 },
      },
    ]
    const spineJson = buildSpineCompatibleRigJson({
      rigName: 'valkyrie_rig',
      bodyTextureRelPath: 'modular/bodies/base.png',
      equippedParts: equippedRefs,
    })
    expect(spineJson.slots.map((s) => s.name)).toEqual([
      'socket_cloak',
      'base_body',
      'socket_weapon_main',
    ])
    expect(spineJson.animations.idle_breathe).toBeDefined()

    const dollTscn = buildGodot4PaperDollTscn({
      nodeName: 'ValkyrieRig',
      bodyResPath: 'modular/bodies/base.png',
      equippedParts: equippedRefs,
    })
    expect(dollTscn).toContain('[gd_scene load_steps=4 format=3]')
    expect(dollTscn).toContain('[node name="CloakSocket" type="Sprite2D" parent="."]')
    expect(dollTscn).toContain('z_index = -10')
    expect(dollTscn).toContain('[node name="MainWeaponSocket" type="Sprite2D" parent="."]')

    // 3. Godot Parallax Stage .tscn + Full-Game Bundle Manifest
    const parallaxTscn = buildGodot4SceneParallaxTscn({
      sceneSlug: 'forest_ruins',
      sceneName: 'ForestRuins',
      masterRelPath: 'scenes/forest_ruins/master.png',
      layers: [
        {
          id: 'bg',
          labelZh: '远景',
          relPath: 'scenes/forest_ruins/layers/0_bg.png',
          parallaxFactor: 0.35,
          zIndex: 0,
        },
        {
          id: 'fg',
          labelZh: '前景',
          relPath: 'scenes/forest_ruins/layers/1_fg.png',
          parallaxFactor: 1.2,
          zIndex: 1,
        },
      ],
    })
    expect(parallaxTscn).toContain('type="Parallax2D"')
    expect(parallaxTscn).toContain('scroll_scale = Vector2(0.35, 0.17)')

    const manifest = buildGameBundleManifest({
      selection: {
        includeCharacters: true,
        includeModularRig: true,
        includeScenes: true,
        includeProps: true,
        includeUi: true,
        includeColorGrading: true,
        bakeColorGradeIntoPngs: false,
        targetEngine: 'all',
      },
      colorGrade: filmic,
      counts: {
        characters: 1,
        modularBodies: 1,
        modularParts: 2,
        scenes: 1,
        props: 3,
        uiAssets: 4,
      },
      files: ['grading/game_lut17.cube'],
    })
    expect(manifest.counts.totalFiles).toBe(2)
    expect(manifest.colorGrading.godotShader).toBe('grading/godot_color_grade.gdshader')

    // 4. Server PNG Inspector + Multi-Category Contact Sheet Compositor + Workspace Grading Persistence
    const alphaPng = new PNG({ width: 32, height: 32 })
    alphaPng.data.fill(0)
    for (let y = 8; y < 24; y++) {
      for (let x = 8; x < 24; x++) {
        const i = (y * 32 + x) * 4
        alphaPng.data[i] = 200
        alphaPng.data[i + 1] = 80
        alphaPng.data[i + 2] = 90
        alphaPng.data[i + 3] = 255
      }
    }
    const alphaBuf = PNG.sync.write(alphaPng)
    const opaquePng = new PNG({ width: 48, height: 27 })
    opaquePng.data.fill(120)
    const opaqueBuf = PNG.sync.write(opaquePng)

    expect(inspectPngMetrics(alphaBuf)).toEqual({ width: 32, height: 32, hasAlphaBorder: true })
    expect(inspectPngMetrics(opaqueBuf)).toEqual({ width: 48, height: 27, hasAlphaBorder: false })

    const sheetBuf = composeCrossAssetContactSheetPng(
      [
        { label: 'Hero', categoryColor: [16, 185, 129], pngBuffer: alphaBuf },
        { label: 'Ruins', categoryColor: [20, 184, 166], pngBuffer: opaqueBuf },
      ],
      { cellSize: 96, padding: 8, columns: 2 }
    )
    const sheetMeta = inspectPngMetrics(sheetBuf)
    expect(sheetMeta.width).toBe(2 * 96 + 3 * 8)
    expect(sheetMeta.height).toBe(96 + 2 * 8)
    expect(sheetMeta.hasAlphaBorder).toBe(false)

    // Workspace config persists globalColorGrade cleanly
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-ws-'))
    try {
      const store = createProjectStore(tmpWs)
      const savedWs = store.updateStudioConfig({ globalColorGrade: filmic })
      expect(savedWs.globalColorGrade?.presetId).toBe('hd2d_filmic')
      const reloadedWs = store.getStudioConfig()
      expect(reloadedWs.globalColorGrade?.enabled).toBe(true)
      expect(reloadedWs.globalColorGrade?.contrast).toBe(filmic.contrast)
    } finally {
      fs.rmSync(tmpWs, { recursive: true, force: true })
    }
  })

  it('persists modular composites lookbook, rolling asset snapshots, per-StylePack workspace profiles, character QA, and full-strip Godot .tres', async () => {
    const {
      listAssetSnapshots,
      MAX_ASSET_SNAPSHOTS,
      recordAssetFileSnapshot,
      restoreAssetFileSnapshot,
    } = await import('../../../server/storage/historyUtils')
    const { createModularStore } = await import('../../../server/storage/modularStore')
    const { createSceneStore } = await import('../../../server/storage/sceneStore')
    const { buildGodot4CharacterStripsTres } = await import('../bundleExport')
    const { getColorGradePresetConfig } = await import('../colorGrading')

    const makeSolidPngDataUrl = (r: number, g: number, b: number) => {
      const png = new PNG({ width: 8, height: 8 })
      for (let i = 0; i < png.data.length; i += 4) {
        png.data[i] = r
        png.data[i + 1] = g
        png.data[i + 2] = b
        png.data[i + 3] = 255
      }
      return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
    }

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-planb-'))
    try {
      // 1. Unified rolling snapshot utility (cap = MAX_ASSET_SNAPSHOTS = 5 & byte-exact rollback)
      const snapDir = path.join(tmpRoot, 'snap_asset')
      fs.mkdirSync(snapDir, { recursive: true })
      const targetFile = path.join(snapDir, 'base.png')
      for (let ver = 1; ver <= MAX_ASSET_SNAPSHOTS + 2; ver++) {
        fs.writeFileSync(targetFile, Buffer.from(`png-v${ver}`))
        recordAssetFileSnapshot(snapDir, 'base.png', `v${ver}`)
      }
      fs.writeFileSync(targetFile, Buffer.from('png-latest'))
      const snaps = listAssetSnapshots(snapDir, 'base.png')
      expect(snaps).toHaveLength(MAX_ASSET_SNAPSHOTS)
      const restored = restoreAssetFileSnapshot(snapDir, 'base.png')
      expect(restored).not.toBeNull()
      expect(fs.readFileSync(targetFile, 'utf8')).toBe(`png-v${MAX_ASSET_SNAPSHOTS + 2}`)
      expect(listAssetSnapshots(snapDir, 'base.png')).toHaveLength(MAX_ASSET_SNAPSHOTS - 1)

      // 2. Modular Composites Lookbook CRUD + overwrite snapshot rollback
      const modStore = createModularStore(path.join(tmpRoot, 'modular'))
      const v1Png = makeSolidPngDataUrl(20, 180, 90)
      const v2Png = makeSolidPngDataUrl(210, 60, 40)
      const mockBible: CharacterBible = {
        name: '翡翠游侠',
        englishPrompt: 'Emerald ranger',
        silhouetteSummary: 'Bow and cloak',
        colorPalette: ['#20B45A'],
        outfitDetails: 'Ranger tunic',
        accessoriesAndWeapons: 'Emerald bow',
        proportionsNote: 'Standard',
        isAsymmetrical: true,
        recommendedChromaHex: '#00FF00',
        negativeConstraints: 'blur',
      }
      const savedComp = modStore.saveComposite(
        {
          name: '翡翠游侠·初版融合',
          mode: 'full_dress',
          stylePackId: 'style_a',
          interactionId: 'inter_test_1',
          bible: mockBible,
          chromaHex: '#00FF00',
          recipe: {
            baseBodyId: 'body_1',
            equippedPartIds: { outfit: 'part_1', weapon_main: 'part_2' },
          },
          audit: {
            proportionLockScore: 95,
            fusionNaturalnessScore: 94,
            partFidelityScore: 96,
            passed: true,
            summary: '融合自然无穿帮',
            missingParts: [],
            suggestions: [],
          },
        },
        v1Png
      )
      expect(modStore.listComposites('style_a')).toHaveLength(1)
      expect(modStore.listComposites('style_b')).toHaveLength(0)

      const renamedComp = modStore.updateComposite(savedComp.id, {
        name: '翡翠游侠·定稿',
        linkedProjectId: 'proj_ranger',
      })
      expect(renamedComp.name).toBe('翡翠游侠·定稿')
      expect(renamedComp.linkedProjectId).toBe('proj_ranger')

      modStore.replaceCompositeImage(savedComp.id, v2Png, '超分前留档')
      expect(modStore.countModularSnapshots('composites', savedComp.id)).toBe(1)
      expect(modStore.readCompositeDataUrl(savedComp.id)).toBe(v2Png)
      expect(modStore.restoreModularSnapshot('composites', savedComp.id)).toBe(true)
      expect(modStore.readCompositeDataUrl(savedComp.id)).toBe(v1Png)
      expect(modStore.deleteComposite(savedComp.id)).toBe(true)
      expect(modStore.listComposites()).toHaveLength(0)

      // 3. Scene store snapshots + scene prop rename/replace/rollback
      const scStore = createSceneStore(path.join(tmpRoot, 'scenes'))
      const sc = scStore.createScene({ name: '遗迹测试', stylePackId: 'style_a' })
      scStore.saveSceneMaster(sc.id, v1Png)
      scStore.saveSceneMaster(sc.id, v2Png)
      expect(scStore.countSceneSnapshots(sc.id, 'master.png')).toBe(1)
      const scRestored = scStore.restoreSceneSnapshot(sc.id, 'master.png')
      expect(scRestored).not.toBeNull()
      expect(scStore.readSceneAssetDataUrl(sc.id, 'master.png')).toBe(v1Png)

      const withProp = scStore.saveSceneProp(sc.id, {
        name: '旧石柱',
        prompt: 'stone pillar',
        imageDataUrl: v1Png,
      })
      const propId = withProp.props[0].id
      const renamedSc = scStore.renameSceneProp(sc.id, propId, '青苔石柱')
      expect(renamedSc.props[0].name).toBe('青苔石柱')
      scStore.replaceScenePropImage(sc.id, propId, v2Png)
      expect(scStore.countSceneSnapshots(sc.id, renamedSc.props[0].file)).toBe(1)

      // 4. Project store: lastQaReport + per-StylePack isolated profiles + bundle audit sheet PNG
      const pStore = createProjectStore(path.join(tmpRoot, 'projects'))
      const createdProj = pStore.createProject({
        name: '测试主角',
        config: {
          prompt: 'hero',
          style: 'anime_cel',
          perspective: 'topdown_34',
          spriteSize: 256,
          directionMode: 'full_8',
          walkFrameCount: 8,
          walkEngine: 'video_omni',
          sourceRenderMode: 'hd_2d_art',
        },
        processConfig: {
          outputMode: 'hd_smooth',
          removeBackground: true,
          chromaHex: 'auto',
          chromaTolerance: 72,
          despillStrength: 65,
          quantizeToGrid: false,
          targetSize: 256,
          sampleMethod: 'majority',
          lockGlobalPalette: false,
          maxColors: 32,
          alignFeetBaseline: true,
          footMarginPx: 0,
          addOutline: false,
          outlineColor: '#1A1528',
        },
      })
      pStore.updateProjectMetadata(createdProj.id, {
        lastQaReport: {
          overallScore: 93,
          consistencyScore: 94,
          silhouetteScore: 92,
          issues: [],
          suggestion: '8 向一致性优秀',
        },
      })
      expect(pStore.loadProject(createdProj.id)?.lastQaReport?.overallScore).toBe(93)

      pStore.updateStudioConfig({
        styleProfiles: {
          style_a: {
            colorGrade: getColorGradePresetConfig('jrpg_sunlit'),
            uiHudBinding: { panelId: 'p_a', buttonId: 'b_a', barFrameId: null, slotFrameId: null },
          },
          style_b: {
            colorGrade: getColorGradePresetConfig('dungeon_steel'),
            uiHudBinding: { panelId: 'p_b', buttonId: null, barFrameId: 'bar_b', slotFrameId: null },
          },
        },
      })
      const ws = pStore.getStudioConfig()
      expect(ws.styleProfiles?.style_a?.colorGrade?.presetId).toBe('jrpg_sunlit')
      expect(ws.styleProfiles?.style_b?.colorGrade?.presetId).toBe('dungeon_steel')
      expect(ws.styleProfiles?.style_a?.uiHudBinding?.panelId).toBe('p_a')
      expect(ws.styleProfiles?.style_b?.uiHudBinding?.barFrameId).toBe('bar_b')

      const sheetUrl = pStore.saveBundleAuditSheetPng('style_a', Buffer.from([137, 80, 78, 71]))
      expect(sheetUrl).toContain('/api/bundle/audit-sheet/style_a')
      expect(pStore.resolveBundleAuditSheetPath('style_a')).not.toBeNull()

      // 5. Full-strip Godot 4 SpriteFrames .tres generator for per-direction bundle strips
      const stripsTres = buildGodot4CharacterStripsTres({
        strips: [
          {
            action: 'walk',
            direction: 'S',
            relPath: 'characters/hero/actions/walk/S_strip.png',
            cols: 8,
            rows: 1,
            frameCount: 8,
            frameWidth: 256,
            frameHeight: 256,
            fps: 10,
          },
          {
            action: 'attack',
            direction: 'E',
            relPath: 'characters/hero/actions/attack/E_strip.png',
            cols: 6,
            rows: 1,
            frameCount: 6,
            frameWidth: 256,
            frameHeight: 256,
            fps: 12,
          },
        ],
      })
      expect(stripsTres).toContain('path="res://characters/hero/actions/walk/S_strip.png"')
      expect(stripsTres).toContain('"name": &"walk_s"')
      expect(stripsTres).toContain('"loop": true')
      expect(stripsTres).toContain('"name": &"attack_e"')
      expect(stripsTres).toContain('"loop": false')
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('enforces micro-idle restraint, steady micro-loop selection, cross-action fixedTargetBodyPx lock, 1.5x attack canvas, and 3-layer WorldMetrics across all workshops', () => {
    // 1. All 25 built-in motions carry amplitudeTier & framingProfile, and auto-inference matches idle vs walk vs attack
    const catalog = listMotionLibrary().filter((m) => m.source === 'builtin_cc0')
    expect(catalog).toHaveLength(25)
    for (const m of catalog) {
      expect(['micro', 'moderate', 'dynamic']).toContain(m.amplitudeTier)
    }
    expect(catalog.find((m) => m.id === 'idle')?.amplitudeTier).toBe('micro')
    expect(catalog.find((m) => m.id === 'sword_idle')?.amplitudeTier).toBe('micro')
    expect(catalog.find((m) => m.id === 'walk')?.amplitudeTier).toBe('moderate')
    expect(catalog.find((m) => m.id === 'attack')?.amplitudeTier).toBe('dynamic')
    expect(catalog.find((m) => m.id === 'attack')?.framingProfile).toBe('wide_attack')
    expect(catalog.find((m) => m.id === 'jump')?.framingProfile).toBe('airborne')

    const idleClip = parseGlbSkeleton(new Uint8Array(fs.readFileSync('assets/motions/idle.glb'))).clips[0]
    const attackClip = parseGlbSkeleton(new Uint8Array(fs.readFileSync('assets/motions/attack.glb'))).clips[0]
    expect(inferMotionAmplitudeTier(idleClip)).toBe('micro')
    expect(inferMotionAmplitudeTier(attackClip)).toBe('dynamic')

    // 2. Prompt restraint for micro-idle (`micro_calm`) & wide_attack clearance
    const sampleBible: CharacterBible = {
      name: 'Valkyrie',
      englishPrompt: 'Armored valkyrie holding a silver spear',
      silhouetteSummary: 'Armored valkyrie holding a silver spear',
      outfitDetails: 'Silver plate armor with white cloak draped down back',
      accessoriesAndWeapons: 'silver spear in right hand, winged tiara',
      proportionsNote: '4.5 head heroic proportions',
      negativeConstraints: 'no text, no watermark',
      colorPalette: ['#E2E8F0', '#2563EB', '#F59E0B'],
      isAsymmetrical: true,
      recommendedChromaHex: '#00FF00',
    }
    const microPrompt = buildOmniWalkPrompt({
      bible: sampleBible,
      direction: 'E',
      style: 'anime_cel',
      sourceRenderMode: 'hd_2d_art',
      chromaHex: '#00FF00',
      hasMotionTemplateVideo: true,
      actionType: 'idle',
      amplitudeTier: 'micro',
      idleMotionPreset: 'micro_calm',
      framingProfile: 'standard',
    })
    expect(microPrompt).toContain('MICRO-MOTION RESTRAINT')
    expect(microPrompt).toContain('STRICTLY ZERO wind')
    expect(microPrompt).toContain('ZERO billowing or whipping cape')
    expect(microPrompt).not.toContain('secondary hair/cloak motion')

    const widePrompt = buildOmniWalkPrompt({
      bible: sampleBible,
      direction: 'E',
      style: 'anime_cel',
      sourceRenderMode: 'hd_2d_art',
      chromaHex: '#00FF00',
      hasMotionTemplateVideo: true,
      actionType: 'attack',
      amplitudeTier: 'dynamic',
      framingProfile: 'wide_attack',
    })
    expect(widePrompt).toContain('WIDE WEAPON CLEARANCE')

    // 3. Steady Micro-Loop Selector (both backend & browser Filmstrip Picker) avoids billowing-cape bursts
    const makeSynthPng = (capeWidth: number, breathShift: number) => {
      const png = new PNG({ width: 64, height: 64 })
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const p = (y * 64 + x) * 4
          png.data[p] = 0
          png.data[p + 1] = 255
          png.data[p + 2] = 0
          png.data[p + 3] = 255
        }
      }
      const paint = (x0: number, y0: number, w: number, h: number, r: number, g: number, b: number) => {
        for (let y = Math.max(0, y0); y < Math.min(64, y0 + h); y++) {
          for (let x = Math.max(0, x0); x < Math.min(64, x0 + w); x++) {
            const p = (y * 64 + x) * 4
            png.data[p] = r
            png.data[p + 1] = g
            png.data[p + 2] = b
            png.data[p + 3] = 255
          }
        }
      }
      // Stationary core character body + tiny vertical chest shift
      paint(24, 14 + breathShift, 16, 40, 220, 225, 235)
      // Cape extending to the left: 2px when calm, 22px when hurricane wind blows!
      if (capeWidth > 0) paint(24 - capeWidth, 18, capeWidth, 32, 30, 64, 175)
      return png
    }

    // Frames 0..15 = calm subtle breathing (capeWidth = 2), Frames 16..27 = huge billowing cape (capeWidth = 22)
    const mixedPngs = Array.from({ length: 28 }, (_, i) => {
      const calm = i < 16
      const breath = i % 4 === 2 ? 1 : 0
      return makeSynthPng(calm ? 2 : 22, breath)
    })
    const microSel = selectBestWalkCycleIndices(mixedPngs, 8, '#00FF00', 'idle', undefined, {
      amplitudeTier: 'micro',
    })
    expect(microSel.selectedIndices).toHaveLength(8)
    expect(microSel.selectedIndices.every((idx) => idx < 16)).toBe(true)
    expect(microSel.maxSilhouetteDrift).toBeLessThan(0.15)

    // Browser Filmstrip Picker `selectRecommendedIndicesFromPool` produces the same calm-window guarantee
    const mixedBufs = mixedPngs.map((p) => ({
      width: p.width,
      height: p.height,
      data: new Uint8ClampedArray(p.data),
    }))
    const filmstripPick = selectRecommendedIndicesFromPool(mixedBufs, 8, '#00FF00', 'micro')
    expect(filmstripPick.indices.length).toBeGreaterThanOrEqual(4)
    expect(filmstripPick.indices.every((idx) => idx < 16)).toBe(true)
    expect(filmstripPick.anchorDrifts[20]).toBeGreaterThan(0.25)
    expect(filmstripPick.anchorDrifts[4]).toBeLessThan(0.12)

    // Wide-attack anchor framing gives generous horizontal padding without clipping
    const squareAnchor = new PNG({ width: 128, height: 128 })
    for (let y = 16; y < 112; y++) {
      for (let x = 44; x < 84; x++) {
        const p = (y * 128 + x) * 4
        squareAnchor.data[p] = 200
        squareAnchor.data[p + 1] = 80
        squareAnchor.data[p + 2] = 60
        squareAnchor.data[p + 3] = 255
      }
    }
    const anchorDataUrl = `data:image/png;base64,${PNG.sync.write(squareAnchor).toString('base64')}`
    const widePadded = PNG.sync.read(
      padSquareAnchorTo16x9PngBuffer(anchorDataUrl, '#00FF00', 320, 180, {
        framingProfile: 'wide_attack',
      })
    )
    expect(widePadded.width).toBe(320)
    expect(widePadded.height).toBe(180)

    // 4. Absolute Cross-Action Body Height Lock (`fixedTargetBodyPx`) + 1.5x Expanded Attack Canvas
    const makeCharacterRaw = (opts: { bodyW: number; bodyH: number; spearAbove: number; swordReach: number }) => {
      const b = createPixelBuffer(512, 512)
      // Transparent background; draw core body centered around x=256, boots at y=460
      const bx0 = Math.round(256 - opts.bodyW / 2)
      const by0 = 460 - opts.bodyH
      fillRect(b, bx0, by0, opts.bodyW, opts.bodyH, '#3B82F6')
      if (opts.spearAbove > 0) {
        // Thin vertical spear extending above head (ignored by core body measurement, expands totalBBox)
        fillRect(b, 254, Math.max(4, by0 - opts.spearAbove), 4, opts.spearAbove, '#E2E8F0')
      }
      if (opts.swordReach > 0) {
        // Wide horizontal slash reaching far to the right
        fillRect(b, bx0 + opts.bodyW, by0 + 80, opts.swordReach, 14, '#F59E0B')
      }
      return b
    }

    const idleRaw = makeCharacterRaw({ bodyW: 72, bodyH: 320, spearAbove: 0, swordReach: 0 })
    const walkRaw = makeCharacterRaw({ bodyW: 260, bodyH: 320, spearAbove: 110, swordReach: 0 })
    const wideAttackRaw = makeCharacterRaw({ bodyW: 110, bodyH: 320, spearAbove: 0, swordReach: 230 })

    const hdCfg: PixelProcessConfig = {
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
    }

    // Without fixedTargetBodyPx, narrow Idle jumps way taller than wide Walk (reproducing the original +14% bug!)
    const unlockedIdle = processSpriteBatch([idleRaw], hdCfg)
    const unlockedWalk = processSpriteBatch([walkRaw], hdCfg)
    const unlockedIdleH = measureCoreBodySpan(unlockedIdle.frames[0])!.bodyHeight
    const unlockedWalkH = measureCoreBodySpan(unlockedWalk.frames[0])!.bodyHeight
    expect(unlockedIdleH - unlockedWalkH).toBeGreaterThan(15)

    // With WorldMetrics `fixedTargetBodyPx = 160` (256 * 0.625), Idle, Walk, AND 1.5x Expanded Attack all lock to ~160px!
    const hdWm = resolveWorldMetrics(null, false)
    const lockedBodyPx = computeCanonicalBodyPx(256, hdWm, 1.0)
    expect(lockedBodyPx).toBe(160)
    expect(computeCanonicalBodyPx(96, resolveWorldMetrics(null, true), 1.0)).toBe(64)

    const lockedIdle = processSpriteBatch([idleRaw], hdCfg, ['E'], { fixedTargetBodyPx: lockedBodyPx })
    const lockedWalk = processSpriteBatch([walkRaw], hdCfg, ['E'], { fixedTargetBodyPx: lockedBodyPx })
    const lockedAttack15x = processSpriteBatch(
      [wideAttackRaw],
      { ...hdCfg, targetSize: 384 },
      ['E'],
      { fixedTargetBodyPx: lockedBodyPx }
    )

    const idleH = measureCoreBodySpan(lockedIdle.frames[0])!.bodyHeight
    const walkH = measureCoreBodySpan(lockedWalk.frames[0])!.bodyHeight
    const attack15xH = measureCoreBodySpan(lockedAttack15x.frames[0])!.bodyHeight
    expect(Math.abs(idleH - lockedBodyPx)).toBeLessThanOrEqual(2)
    expect(Math.abs(walkH - lockedBodyPx)).toBeLessThanOrEqual(2)
    expect(Math.abs(idleH - walkH)).toBeLessThanOrEqual(2)
    expect(Math.abs(attack15xH - walkH)).toBeLessThanOrEqual(2)
    expect(lockedAttack15x.scaleClamped).toBe(false)
    // On standard 256px canvas, a massive 340px-wide sword slash triggers scaleClamped warning (totalW * 0.5 = 170 < 252 so test 490px total width!)
    const giantSlashRaw = makeCharacterRaw({ bodyW: 110, bodyH: 320, spearAbove: 0, swordReach: 380 })
    const clampedRes = processSpriteBatch([giantSlashRaw], hdCfg, ['E'], {
      fixedTargetBodyPx: lockedBodyPx,
    })
    expect(clampedRes.scaleClamped).toBe(true)
    const unclampedWide = processSpriteBatch(
      [giantSlashRaw],
      { ...hdCfg, targetSize: 384 },
      ['E'],
      { fixedTargetBodyPx: lockedBodyPx }
    )
    expect(unclampedWide.scaleClamped).toBe(false)

    // 5. Persistence & prompt hooks across Modular / Scene / Prop / Project / Bundle `worldRuler`
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-ruler-'))
    try {
      const pStore = createProjectStore(path.join(tmpRoot, 'projects'))
      pStore.updateStudioConfig({ qualityTier: 'production_2k' })
      expect(pStore.getStudioConfig().qualityTier).toBe('production_2k')

      const mStore = createModularStore(path.join(tmpRoot, 'modular'))
      const tinyPngUrl = `data:image/png;base64,${PNG.sync.write(new PNG({ width: 8, height: 8 })).toString('base64')}`
      const heavyBody = mStore.saveBaseBody(
        { name: '重装体模', bodyType: 'heavy_warrior', prompt: 'heavy armor base' },
        tinyPngUrl
      )
      expect(heavyBody.scaleClass).toBe(defaultScaleClassForBodyType('heavy_warrior').scaleClass)
      expect(heavyBody.heightScale).toBeCloseTo(1.15, 2)

      const sStore = createSceneStore(path.join(tmpRoot, 'scenes'))
      const sc = sStore.createScene({
        name: '王城广场',
        sceneHeightHeroes: 5.0,
        tileSpanUnits: 6,
      })
      expect(sc.sceneHeightHeroes).toBe(5.0)
      expect(sc.tileSpanUnits).toBe(6)
      const scenePrompt = buildMasterScenePrompt({
        prompt: 'Ancient sunlit courtyard',
        aspectRatio: '16:9',
        sceneHeightHeroes: 5.0,
      })
      expect(scenePrompt).toContain('WORLD SCALE ANCHOR')
      expect(scenePrompt).toContain('20% of the vertical frame height')

      const prStore = createPropStore(path.join(tmpRoot, 'props'))
      const chest = prStore.createProp({
        name: '黄金宝箱',
        category: 'world_prop',
        worldHeightRatio: 0.55,
        prompt: 'Golden ornate treasure chest',
        imageDataUrl: tinyPngUrl,
      })
      expect(chest.worldHeightRatio).toBe(0.55)
      const updatedChest = prStore.updateProp(chest.id, { worldHeightRatio: 0.72 })
      expect(updatedChest.worldHeightRatio).toBe(0.72)
      const propPrompt = buildWorldPropPrompt({
        prompt: 'Ornate wooden chest',
        worldHeightRatio: 0.55,
      })
      expect(propPrompt).toContain('0.55× standard adult hero height')

      const manifest = buildGameBundleManifest({
        selection: {
          includeCharacters: true,
          includeModularRig: true,
          includeScenes: true,
          includeProps: true,
          includeUi: true,
          includeColorGrading: true,
          bakeColorGradeIntoPngs: false,
          targetEngine: 'all',
        },
        stylePack: null,
        colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG },
        counts: {
          characters: 1,
          modularBodies: 1,
          modularParts: 0,
          scenes: 1,
          props: 1,
          uiAssets: 0,
        },
        files: ['characters/hero/master.png'],
      })
      expect(manifest.worldRuler.ppu).toBe(64)
      expect(manifest.worldRuler.canonicalBodyPx).toBe(160)
      expect(manifest.worldRuler.sceneHeightHeroes).toBe(4.5)
      expect(manifest.worldRuler.uiReferenceResolution).toEqual({ width: 1920, height: 1080 })
      expect(manifest.worldRuler.iconFillRatio).toBe(0.78)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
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

  it('adaptive 16:9 video square crop preserves wide spears/slash VFX & 2x expanded canvas prevents clamping', () => {
    // 1. Helper to build a synthetic 1280x720 compressed-green-screen PNG frame
    const make16x9Png = (fgMinX: number, fgMaxX: number): PNG => {
      const png = new PNG({ width: 1280, height: 720 })
      for (let y = 0; y < 720; y++) {
        for (let x = 0; x < 1280; x++) {
          const p = (y * 1280 + x) * 4
          const isFg = x >= fgMinX && x <= fgMaxX && y >= 200 && y <= 560
          png.data[p] = isFg ? 50 : 4
          png.data[p + 1] = isFg ? 180 : 252
          png.data[p + 2] = isFg ? 240 : 6
          png.data[p + 3] = 255
        }
      }
      return png
    }

    // 1a. Narrow idle/walk inside center square [280..999] -> stays exact 720x720 (zero detail loss)
    const narrowCrop = computeAdaptiveVideoSquareCrop([make16x9Png(480, 800)], '#00FF00')
    expect(narrowCrop.clippedIfCenterCropped).toBe(false)
    expect(narrowCrop.squareSide).toBe(720)
    expect(narrowCrop.padHex).toBe('#04fc06')

    // 1b. Wide spear thrust + crescent VFX reaching x=1090 (86px past center square right edge 999)
    const wideCrop = computeAdaptiveVideoSquareCrop(
      [make16x9Png(500, 780), make16x9Png(264, 1090)],
      '#00FF00'
    )
    expect(wideCrop.clippedIfCenterCropped).toBe(true)
    expect(wideCrop.squareSide).toBeGreaterThanOrEqual(940)
    expect(wideCrop.squareSide).toBeLessThanOrEqual(1280)
    expect(wideCrop.squareSide % 2).toBe(0)

    // 2. Action canvas scale defaults & explicit 1x / 1.5x / 2x overrides
    expect(resolveActionCanvasScale('walk')).toBe(1)
    expect(resolveActionCanvasScale('idle')).toBe(1)
    expect(resolveActionCanvasScale('attack')).toBe(1.5)
    expect(resolveActionCanvasScale('cast', undefined, 'wide_attack')).toBe(1.5)
    expect(resolveActionCanvasScale('attack', { attack: 2 })).toBe(2)
    expect(resolveActionCanvasScale('attack', { attack: 1 })).toBe(1)

    // 3. Process wide spear+slash attack frame at fixedTargetBodyPx=160 on 1x (256px) vs 2x (512px)
    const wideRaw = createPixelBuffer(768, 768)
    fillRect(wideRaw, 0, 0, 768, 768, '#00FF00')
    // Character core body: 100px wide × 240px tall centered around x=340..440, y=280..520
    fillRect(wideRaw, 340, 280, 100, 240, '#334477')
    // Extended glowing spear + crescent VFX reaching right from x=440..720 (total foreground width = 540px!)
    fillRect(wideRaw, 180, 340, 160, 80, '#B91C1C') // flowing cape behind
    fillRect(wideRaw, 440, 360, 280, 40, '#38BDF8') // spear shaft + crescent arc tip

    const baseCfg = {
      outputMode: 'hd_smooth' as const,
      removeBackground: true,
      chromaHex: '#00FF00' as const,
      chromaTolerance: 70,
      despillStrength: 60,
      quantizeToGrid: false,
      targetSize: 256,
      sampleMethod: 'majority' as const,
      lockGlobalPalette: false,
      maxColors: 32,
      alignFeetBaseline: true,
      footMarginPx: 4,
      addOutline: false,
      outlineColor: '#1E1C2A',
    }

    const res1x = processSpriteBatch([wideRaw], baseCfg, ['E'], { fixedTargetBodyPx: 160 })
    expect(res1x.scaleClamped).toBe(true)

    const res2x = processSpriteBatch(
      [wideRaw],
      { ...baseCfg, targetSize: 512 },
      ['E'],
      { fixedTargetBodyPx: 160 }
    )
    expect(res2x.scaleClamped).toBe(false)
    const bbox2x = getOpaqueBBox(res2x.frames[0])
    expect(bbox2x).not.toBeNull()
    // Character body stays locked ~160px tall (240px raw * 160/240 = 160px) and full 360px spear+cape span fits cleanly inside 512px!
    expect(bbox2x!.height).toBeGreaterThanOrEqual(156)
    expect(bbox2x!.height).toBeLessThanOrEqual(164)
    expect(bbox2x!.width).toBeGreaterThan(330)
    expect(bbox2x!.minX).toBeGreaterThan(2)
    expect(bbox2x!.maxX).toBeLessThan(509)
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

    // Per-direction opt-in (default OFF): legacy global `matchAnchorColor: true` WITHOUT `matchAnchorColorDirs`
    // stays OFF; enabling only `E` adjusts ONLY `E` and leaves `NW` untouched!
    const baseCfg = {
      outputMode: 'hd_smooth' as const,
      removeBackground: false,
      chromaHex: '#00FF00' as const,
      chromaTolerance: 72,
      despillStrength: 65,
      matchAnchorColor: true, // legacy flag ignored unless per-dir opted in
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
      { ...baseCfg, matchAnchorColor: false, matchAnchorColorDirs: { E: true } },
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
      matchAnchorColor: true,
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

  it('AI vision calibration grid, sanitization, pixel-edge snapping, crouching action lock & single-dir store invalidation work end-to-end', () => {
    // 1. Compose 4x2 neutral-gray ruler-ticked grid PNG and validate coordinate sanitization
    const makePngChar = (topY: number, botY: number) => {
      const png = new PNG({ width: 128, height: 128 })
      for (let y = topY; y <= botY; y++) {
        for (let x = 44; x <= 84; x++) {
          const p = (y * 128 + x) * 4
          png.data[p] = 180
          png.data[p + 1] = 60
          png.data[p + 2] = 80
          png.data[p + 3] = 255
        }
      }
      return png
    }
    const items = [
      { direction: 'S' as const, png: makePngChar(24, 112) },
      { direction: 'W' as const, png: makePngChar(28, 110) },
      { direction: 'N' as const, png: makePngChar(26, 114) },
      { direction: 'E' as const, png: makePngChar(24, 112) },
      { direction: 'NW' as const, png: makePngChar(30, 110) },
    ]
    const grid = composeCalibrationGridPng(items, 128)
    expect(grid.cols).toBe(4)
    expect(grid.rows).toBe(2)
    expect(grid.png.width).toBe(512)
    expect(grid.png.height).toBe(256)

    const sanitized = sanitizeCalibrationResult(
      [
        { direction: 'S', coreTop: 190, coreBottom: 875, pivotX: 500, note: '标准头脚定标' },
        // W intentionally inverted -> must be rejected into fallbackDirs without breaking others!
        { direction: 'W', coreTop: 800, coreBottom: 200, pivotX: 500 },
        // N collapsed height (<120) -> rejected into fallbackDirs
        { direction: 'N', coreTop: 400, coreBottom: 460, pivotX: 500 },
        // E points at blank upper band [0..140] with no opaque pixels -> rejected into fallbackDirs
        { direction: 'E', coreTop: 10, coreBottom: 140, pivotX: 500 },
        { direction: 'NW', coreTop: 235, coreBottom: 860, pivotX: 500, note: '已排除护手' },
      ],
      items,
      '2026-12-10T15:40:00.000Z'
    )
    expect(Object.keys(sanitized.calibrations).sort()).toEqual(['NW', 'S'])
    expect(sanitized.fallbackDirs.sort()).toEqual(['E', 'N', 'W'])
    expect(sanitized.calibrations.S?.source).toBe('ai')
    expect(sanitized.calibrations.NW?.note).toBe('已排除护手')

    // 2. snapCalibrationToPixels: AI mode snaps slightly-off boot edge to exact 0.0px ground contact
    //    WITHOUT jumping across air to an overhead weapon; manual mode preserves exact dragged lines!
    const wizard = createPixelBuffer(256, 256)
    // Floating orb / tall hat spike at y=18..42 (separated by empty gap y=43..59!)
    fillRect(wizard, 118, 18, 20, 25, '#38BDF8')
    // Real head + body at y=60..220 (height = 161px)
    fillRect(wizard, 96, 60, 64, 161, '#8B5CF6')

    const aiSnapped = snapCalibrationToPixels(wizard, {
      coreTopNorm: 58 / 256, // 2px into empty air above real crown y=60
      coreBottomNorm: 217 / 256, // 3px above real boot sole y=220
      pivotXNorm: 0.5,
      source: 'ai',
      updatedAt: '2026-12-10T15:40:00.000Z',
    })
    expect(aiSnapped).not.toBeNull()
    expect(aiSnapped!.coreMinY).toBe(60) // walked down to true crown without grabbing orb at y=18..42!
    expect(aiSnapped!.coreMaxY).toBe(220) // snapped tightly to exact ground contact y=220!

    const manualSnapped = snapCalibrationToPixels(wizard, {
      coreTopNorm: 70 / 256,
      coreBottomNorm: 210 / 256,
      pivotXNorm: 0.48,
      source: 'manual',
      updatedAt: '2026-12-10T15:40:00.000Z',
    })
    expect(manualSnapped!.coreMinY).toBe(70)
    expect(manualSnapped!.coreMaxY).toBe(210)

    // 3. pickCalibrationBaselineFrameIndex + crouching action scale lock:
    //    Standing Frame 0 (y=60..220, H=161) vs crouched/fallen Frame 1 (y=140..220, H=81) + giant VFX Frame 2
    const standing = createPixelBuffer(256, 256)
    fillRect(standing, 0, 0, 256, 256, '#00FF00')
    fillRect(standing, 96, 60, 64, 161, '#445588')

    const crouched = createPixelBuffer(256, 256)
    fillRect(crouched, 0, 0, 256, 256, '#00FF00')
    fillRect(crouched, 96, 140, 64, 81, '#445588')

    const giantVfx = createPixelBuffer(256, 256)
    fillRect(giantVfx, 0, 0, 256, 256, '#00FF00')
    fillRect(giantVfx, 20, 20, 210, 200, '#38BDF8')

    expect(pickCalibrationBaselineFrameIndex([giantVfx, standing])).toBe(1)
    expect(pickCalibrationBaselineFrameIndex([standing, giantVfx])).toBe(0)

    const calBatch = processSpriteBatch(
      [standing, crouched],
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
        outlineColor: '#1A1528',
      },
      ['E', 'E'],
      {
        fixedTargetBodyPx: 160,
        calibrationsByGroup: {
          E: {
            coreTopNorm: 60 / 256,
            coreBottomNorm: 220 / 256,
            pivotXNorm: 0.5,
            source: 'ai',
            updatedAt: '2026-12-10T15:40:00.000Z',
          },
        },
      }
    )
    const standOut = getOpaqueBBox(calBatch.frames[0])!
    const crouchOut = getOpaqueBBox(calBatch.frames[1])!
    // Standing frame locks to ~160px, while crouched frame naturally stays ~80px (half height, NEVER inflated to 160px!)
    expect(standOut.height).toBeGreaterThanOrEqual(156)
    expect(standOut.height).toBeLessThanOrEqual(164)
    expect(crouchOut.height).toBeGreaterThanOrEqual(76)
    expect(crouchOut.height).toBeLessThanOrEqual(85)

    // 4. projectStore persistence & single-direction invalidation
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-cal-store-'))
    try {
      const store = createProjectStore(tmpRoot)
      const proj = store.createProject({
        name: 'CalTest',
        config: {
          prompt: 'test',
          style: 'anime_cel',
          perspective: 'topdown_34',
          spriteSize: 256,
          directionMode: 'full_8',
          walkFrameCount: 8,
        },
        processConfig: {
          outputMode: 'hd_smooth',
          removeBackground: true,
          chromaHex: 'auto',
          chromaTolerance: 72,
          despillStrength: 65,
          quantizeToGrid: false,
          targetSize: 256,
          sampleMethod: 'majority',
          lockGlobalPalette: false,
          maxColors: 32,
          alignFeetBaseline: true,
          footMarginPx: 4,
          addOutline: false,
          outlineColor: '#1A1528',
        },
      })
      const calEntry = {
        coreTopNorm: 0.16,
        coreBottomNorm: 0.88,
        pivotXNorm: 0.5,
        source: 'ai' as const,
        updatedAt: '2026-12-10T15:40:00.000Z',
      }
      store.updateProjectMetadata(proj.id, {
        calibrations: {
          master: calEntry,
          anchors: { S: calEntry, W: calEntry, E: calEntry },
          actions: { attack: { E: calEntry, W: calEntry } },
        },
      })
      expect(store.loadProject(proj.id)?.calibrations?.anchors.W?.coreTopNorm).toBe(0.16)

      const dummyPng = `data:image/png;base64,${PNG.sync.write(makePngChar(24, 112)).toString('base64')}`
      // Regenerating anchor W invalidates ONLY W (keeps S, E, and actions intact!)
      store.saveProjectAnchor(proj.id, { direction: 'W', imageDataUrl: dummyPng, skipHistory: true })
      const afterW = store.loadProject(proj.id)!
      expect(afterW.calibrations?.anchors.W).toBeUndefined()
      expect(afterW.calibrations?.anchors.S).toBeDefined()
      expect(afterW.calibrations?.anchors.E).toBeDefined()

      // Updating action attack/E invalidates ONLY attack/E (keeps attack/W intact!)
      store.saveProjectActionDir(proj.id, {
        actionType: 'attack',
        direction: 'E',
        stripDataUrl: dummyPng,
        cols: 1,
        rows: 1,
        frameCount: 1,
        skipHistory: true,
      })
      const afterAtkE = store.loadProject(proj.id)!
      expect(afterAtkE.calibrations?.actions.attack?.E).toBeUndefined()
      expect(afterAtkE.calibrations?.actions.attack?.W).toBeDefined()
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('defaults to OpenPose, locks 512px identity + combat VFX dual modes, and catches first-frame orientation drift', () => {
    const mockBible: CharacterBible = {
      name: 'Crimson Valkyrie',
      englishPrompt: '2D anime paladin in silver-white engraved armor and red cape holding a blue crystal lance',
      silhouetteSummary: 'High blonde ponytail, red cape, blue crystal lance',
      colorPalette: ['#E6ECF5', '#C81D32', '#F2C14E', '#38D6FF'],
      outfitDetails: 'Silver-white engraved chestplate with gold filigree, dark charcoal tights, silver greaves',
      accessoriesAndWeapons: 'Glowing sky-blue crystal holy lance',
      backDesign: 'Full red cape covering torso down to mid-calf',
      proportionsNote: '256px smooth 2D anime sprite',
      isAsymmetrical: true,
      recommendedChromaHex: '#00FF00',
      negativeConstraints: '3d mannequin',
    }

    // 1. Default buildOmniWalkPrompt uses OpenPose + universal back-view disocclusion & North strike vector lock
    const unifiedBackPrompt = buildOmniWalkPrompt({
      direction: 'N',
      bible: mockBible,
      chromaHex: '#00FF00',
      actionType: 'attack',
      framingProfile: 'wide_attack',
      identityRefDirs: ['S', 'E', 'N'],
      hasMotionTemplateVideo: true,
      actionChoreography: {
        vfxMode: 'unified_baked_vfx',
        vfxPrompt: '冰蓝月牙斩弧与细碎微粒',
        heroDirection: 'E',
      },
      hasHeroAttackFrameRef: true,
      heroAttackDirection: 'E',
    })
    expect(unifiedBackPrompt).toContain('OpenPose skeleton')
    expect(unifiedBackPrompt).toContain('OCCLUDED BODY CONTINUITY LOCK')
    expect(unifiedBackPrompt).toContain('STRIKE VECTOR LOCK (NORTH / BACK VIEW)')
    expect(unifiedBackPrompt).toContain('UNIFIED ATTACK CHOREOGRAPHY & VFX LOCK (MATCH IMAGE 4)')
    expect(unifiedBackPrompt).toContain('冰蓝月牙斩弧与细碎微粒')
    expect(unifiedBackPrompt).toContain('NEVER use Image 4 as the starting frame')

    // 2. Pure physical mode forbids all slash arcs / glow / sparkles cleanly
    const pureNoVfxPrompt = buildOmniWalkPrompt({
      direction: 'NW',
      bible: mockBible,
      chromaHex: '#00FF00',
      actionType: 'attack',
      framingProfile: 'wide_attack',
      identityRefDirs: ['S', 'E', 'N'],
      hasMotionTemplateVideo: true,
      actionChoreography: { vfxMode: 'pure_no_vfx' },
    })
    expect(pureNoVfxPrompt).toContain('PURE PHYSICAL ACTION (STRICTLY ZERO VFX)')
    expect(pureNoVfxPrompt).not.toContain('UNIFIED ATTACK CHOREOGRAPHY & VFX LOCK')

    // 3. Default composeIdentityRefSheetPngBuffer upgrades to crisp 512px per cell & single peak keyframe normalizes to 512x512
    const makeSolidCharPng = (r: number, g: number, b: number, x0: number, x1: number) => {
      const png = new PNG({ width: 96, height: 96 })
      for (let i = 0; i < 96 * 96; i++) {
        const p = i * 4
        png.data[p] = 0
        png.data[p + 1] = 255
        png.data[p + 2] = 0
        png.data[p + 3] = 255
      }
      for (let y = 16; y < 84; y++) {
        for (let x = x0; x < x1; x++) {
          const p = (y * 96 + x) * 4
          png.data[p] = r
          png.data[p + 1] = g
          png.data[p + 2] = b
          png.data[p + 3] = 255
        }
      }
      return png
    }
    const pngToDataUrl = (p: PNG) => `data:image/png;base64,${PNG.sync.write(p).toString('base64')}`

    // Distinct visual silhouettes/colors: S = silver-white front armor, NW = crimson red cape back view
    const frontSPng = makeSolidCharPng(230, 236, 245, 30, 66)
    const sideEPng = makeSolidCharPng(210, 170, 80, 34, 62)
    const backNWPng = makeSolidCharPng(200, 28, 46, 28, 68)

    const idSheet = composeIdentityRefSheetPngBuffer({
      referenceAnchors: {
        S: pngToDataUrl(frontSPng),
        E: pngToDataUrl(sideEPng),
        N: pngToDataUrl(backNWPng),
      },
      currentDirection: 'NW',
      chromaHex: '#00FF00',
    })
    expect(idSheet).not.toBeNull()
    const parsedSheet = PNG.sync.read(idSheet!.buffer)
    expect(parsedSheet.width).toBe(1536)
    expect(parsedSheet.height).toBe(512)

    const normHero = PNG.sync.read(
      normalizeHeroAttackKeyframePngBuffer(pngToDataUrl(sideEPng), '#00FF00')
    )
    expect(normHero.width).toBe(512)
    expect(normHero.height).toBe(512)

    // 4. Peak action frame picker selects the widest/most dynamic interior strike frame (index 3)
    const calmPng = makeSolidCharPng(200, 28, 46, 36, 60)
    const windupPng = makeSolidCharPng(200, 28, 46, 30, 64)
    const peakSlashPng = makeSolidCharPng(60, 220, 255, 8, 88)
    const seqPngs = [calmPng, calmPng, windupPng, peakSlashPng, windupPng, calmPng]
    expect(pickActionPeakFrameIndex(seqPngs, '#00FF00')).toBe(3)

    const seqBufs = seqPngs.map((p) => ({
      width: p.width,
      height: p.height,
      data: new Uint8ClampedArray(p.data),
    }))
    expect(pickActionPeakFrameIndexFromBuffers(seqBufs, '#00FF00')).toBe(3)

    // 5. Local $0 first-frame drift guard catches NW mistakenly starting as Front S, and passes true NW
    const okDrift = evaluateFirstFrameAnchorDrift({
      firstDecodedFrame: backNWPng,
      targetAnchorPng: backNWPng,
      decoyAnchors: { S: frontSPng, E: sideEPng },
      direction: 'NW',
      chromaHex: '#00FF00',
    })
    expect(okDrift.drifted).toBe(false)
    expect(okDrift.distToTarget).toBeLessThan(0.05)

    const badDrift = evaluateFirstFrameAnchorDrift({
      firstDecodedFrame: frontSPng,
      targetAnchorPng: backNWPng,
      decoyAnchors: { S: frontSPng, E: sideEPng },
      direction: 'NW',
      chromaHex: '#00FF00',
    })
    expect(badDrift.drifted).toBe(true)
    expect(badDrift.bestDecoyDir).toBe('S')

    // 6. actionChoreographies persists cleanly in CharacterConfig via projectStore
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-choreo-test-'))
    try {
      const store = createProjectStore(tmpRoot)
      const proj = store.createProject({
        name: 'Choreo Test',
        config: {
          prompt: 'paladin',
          style: 'anime_cel',
          perspective: 'topdown_34',
          spriteSize: 256,
          directionMode: 'full_8',
          walkFrameCount: 8,
          motionRenderStyle: 'openpose',
          actionChoreographies: {
            attack: {
              vfxMode: 'unified_baked_vfx',
              vfxPrompt: '冰蓝月牙斩',
              heroDirection: 'E',
              heroPeakFrameIndex: 3,
            },
          },
        },
        processConfig: {
          outputMode: 'hd_smooth',
          removeBackground: true,
          chromaHex: 'auto',
          chromaTolerance: 72,
          despillStrength: 65,
          quantizeToGrid: false,
          targetSize: 256,
          sampleMethod: 'majority',
          lockGlobalPalette: false,
          maxColors: 32,
          alignFeetBaseline: true,
          footMarginPx: 4,
          addOutline: false,
          outlineColor: '#1A1528',
        },
      })
      const loaded = store.loadProject(proj.id)!
      expect(loaded.config.motionRenderStyle).toBe('openpose')
      expect(loaded.config.actionChoreographies?.attack?.vfxMode).toBe('unified_baked_vfx')
      expect(loaded.config.actionChoreographies?.attack?.heroDirection).toBe('E')
      expect(loaded.config.actionChoreographies?.attack?.heroPeakFrameIndex).toBe(3)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('Step 4: exports 4 HD-2D relighting mood presets and valid Godot 4 / Unity URP 2D relighting shaders', () => {
    expect(RELIGHT_MOOD_ORDER).toEqual(['off', 'golden', 'candle', 'moon'])
    expect(RELIGHT_MOOD_PRESETS.golden.rayStrength).toBeGreaterThan(0.5)
    expect(RELIGHT_MOOD_PRESETS.candle.flicker).toBe(1)

    const godot = buildGodot4Relight2DShader()
    expect(godot).toContain('shader_type canvas_item;')
    expect(godot).toContain('march_self_shadow')
    expect(godot).toContain('depth_metal_map')
    expect(godot).toContain('lantern_enabled')

    const unity = buildUnityUrpRelight2DShader()
    expect(unity).toContain('Shader "PixelForge/HD2DRelight2D"')
    expect(unity).toContain('MarchSelfShadow')
    expect(unity).toContain('_DepthMetalMap')
    expect(unity).toContain('_LanternPos')
  })

  it('Step 5: EDT pigment bleed, Telea inpaint, layered .psd encoder, and enclosed white-hole punch work cleanly', () => {
    // 1) EDT pigment bleed copies nearest opaque RGB into alpha=0 pixels without changing alpha
    const buf: PixelBuffer = { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4) }
    for (let y = 5; y < 11; y++) {
      for (let x = 5; x < 11; x++) {
        const o = (y * 16 + x) * 4
        buf.data[o] = 220
        buf.data[o + 1] = 60
        buf.data[o + 2] = 40
        buf.data[o + 3] = 255
      }
    }
    const bled = bleedRgbaTransparentPixels(buf, 16)
    expect(bled.data[3]).toBe(0) // corner alpha stays 0
    expect(bled.data[0]).toBe(220) // corner RGB bled from nearest opaque crimson pixel
    expect(bled.data[1]).toBe(60)
    expect(bled.data[2]).toBe(40)

    // Semi-transparent halo decontamination via cleanFringeBleed
    const haloBuf = { width: 16, height: 16, data: new Uint8ClampedArray(buf.data) }
    const edgeIdx = (5 * 16 + 4) * 4
    haloBuf.data[edgeIdx] = 255
    haloBuf.data[edgeIdx + 1] = 255
    haloBuf.data[edgeIdx + 2] = 255
    haloBuf.data[edgeIdx + 3] = 100 // white halo fringe
    const cleaned = cleanFringeBleed(haloBuf, 10, 180)
    expect(cleaned.data[edgeIdx + 3]).toBe(100) // preserves smooth anti-alias alpha
    expect(cleaned.data[edgeIdx]).toBe(220) // replaces contaminated white with interior crimson
    expect(cleaned.data[edgeIdx + 1]).toBe(60)

    // 2) Pure-TS Telea inpaint fills a masked 4x4 hole inside a smooth green patch
    const holeBuf: PixelBuffer = { width: 20, height: 20, data: new Uint8ClampedArray(20 * 20 * 4) }
    const mask = new Uint8Array(20 * 20)
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 20; x++) {
        const idx = y * 20 + x
        const o = idx * 4
        const inHole = x >= 8 && x < 12 && y >= 8 && y < 12
        holeBuf.data[o] = inHole ? 255 : 40
        holeBuf.data[o + 1] = inHole ? 0 : 185
        holeBuf.data[o + 2] = inHole ? 255 : 90
        holeBuf.data[o + 3] = 255
        if (inHole) mask[idx] = 1
      }
    }
    const repaired = inpaintTelea(holeBuf, mask, 4)
    const centerO = (10 * 20 + 10) * 4
    expect(Math.abs(repaired.data[centerO] - 40)).toBeLessThan(10)
    expect(Math.abs(repaired.data[centerO + 1] - 185)).toBeLessThan(10)
    expect(Math.abs(repaired.data[centerO + 2] - 90)).toBeLessThan(10)

    // 3) Zero-dep layered `.psd` writer encodes valid 8BPS header, PackBits channels & UTF-16BE Chinese names
    const layer0 = new Uint8Array(16 * 16 * 4)
    for (let i = 0; i < 16 * 16; i++) {
      layer0[i * 4] = 30
      layer0[i * 4 + 1] = 60
      layer0[i * 4 + 2] = 120
      layer0[i * 4 + 3] = 255
    }
    const psd = encodeLayeredPsd(16, 16, [
      { name: '远景背景', visible: true, opacity: 255, rgba: layer0 },
      { name: '中景石柱', visible: true, opacity: 255, rgba: new Uint8Array(buf.data) },
    ])
    const view = new DataView(psd.buffer, psd.byteOffset, psd.byteLength)
    expect(String.fromCharCode(psd[0], psd[1], psd[2], psd[3])).toBe('8BPS')
    expect(view.getUint16(4, false)).toBe(1) // PSD v1
    expect(view.getUint16(12, false)).toBe(4) // 4 RGBA channels
    expect(view.getUint32(14, false)).toBe(16) // height
    expect(view.getUint32(18, false)).toBe(16) // width
    expect(view.getUint16(22, false)).toBe(8) // 8-bit
    expect(view.getUint16(24, false)).toBe(3) // RGB mode
    // Layer count at offset 26 (header) + 4 (color) + 4 (res) + 4 (lmi len) + 4 (layer info len) = 42
    expect(view.getUint16(42, false)).toBe(2)
    // Contains UTF-16BE `8BIMluni` markers
    const latinText = Array.from(psd)
      .map((b) => String.fromCharCode(b))
      .join('')
    expect(latinText).toContain('8BIMluni')

    // 4) Enclosed white-hole punch: punches hole inside dark gold UI frame, protects white highlight inside light pastel cloth!
    const uiPng = new PNG({ width: 64, height: 64 })
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const o = (y * 64 + x) * 4
        // White backdrop everywhere by default
        let rgba: [number, number, number, number] = [252, 252, 252, 255]
        // Dark ornate frame outer rectangle (x=6..30, y=10..54) with an enclosed white hole (x=12..24, y=18..46)
        if (x >= 6 && x < 30 && y >= 10 && y < 54) {
          rgba = [70, 52, 34, 255]
        }
        if (x >= 12 && x < 24 && y >= 18 && y < 46) {
          rgba = [252, 252, 252, 255] // enclosed white hole -> MUST be punched!
        }
        // Soft pastel white badge on right (x=36..58, y=14..50) with pure white highlight center (x=43..51, y=22..38)
        if (x >= 36 && x < 58 && y >= 14 && y < 50) {
          rgba = [212, 214, 220, 255] // bright light pastel surround (luma ~214, sat ~8)
        }
        if (x >= 43 && x < 51 && y >= 22 && y < 38) {
          rgba = [252, 252, 252, 255] // white highlight on light fabric -> MUST stay opaque!
        }
        uiPng.data[o] = rgba[0]
        uiPng.data[o + 1] = rgba[1]
        uiPng.data[o + 2] = rgba[2]
        uiPng.data[o + 3] = rgba[3]
      }
    }
    const peeledB64 = peelOpaqueOuterBackdropPng(PNG.sync.write(uiPng).toString('base64'))
    const peeled = PNG.sync.read(Buffer.from(peeledB64, 'base64'))
    // Outer white corner peeled
    expect(peeled.data[3]).toBe(0)
    // Enclosed white hole inside dark frame punched!
    expect(peeled.data[(30 * 64 + 18) * 4 + 3]).toBe(0)
    // Bright white highlight inside light pastel surface PROTECTED!
    expect(peeled.data[(30 * 64 + 47) * 4 + 3]).toBe(255)
  })
})
