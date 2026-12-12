import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import {
  actionBatchSlot,
  actionDirSlot,
  anchorsBatchSlot,
  anchorSlot,
  buildImmutableAssetUrl,
  masterSlot,
  parseCharacterSlot,
  summarizeCharacterProgress,
  variantSlot,
  type CharacterRecord,
} from '../character.js'
import {
  assertStepReady,
  CHARACTER_STEPS,
  MOTION_STEPS,
  resolveSteps,
  StepNotReadyError,
} from '../pipelines.js'
import { createPixelBuffer, processSpriteBatch, type PixelBuffer } from '../pixelCore.js'
import {
  computeBakedProcessHash,
  createEmptyCalibrationMap,
  type CharacterConfig,
  type PixelProcessConfig,
} from '../types.js'
import { detectPngChromaSource } from '../../server/storage/versionStore.js'

const TEST_PROCESS_CONFIG: PixelProcessConfig = {
  outputMode: 'hd_smooth',
  removeBackground: true,
  chromaHex: 'auto',
  chromaTolerance: 90,
  despillStrength: 70,
  quantizeToGrid: false,
  targetSize: 128,
  sampleMethod: 'center',
  lockGlobalPalette: false,
  maxColors: 32,
  alignFeetBaseline: true,
  footMarginPx: 4,
  addOutline: false,
  outlineColor: '#14141F',
}

function makePngBuffer(
  width: number,
  height: number,
  bgRgba: [number, number, number, number],
  fgRgba: [number, number, number, number] = [180, 40, 40, 255]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const inCenter =
        x >= Math.floor(width * 0.3) &&
        x < Math.ceil(width * 0.7) &&
        y >= Math.floor(height * 0.25) &&
        y < Math.ceil(height * 0.8)
      const c = inCenter ? fgRgba : bgRgba
      png.data[idx] = c[0]
      png.data[idx + 1] = c[1]
      png.data[idx + 2] = c[2]
      png.data[idx + 3] = c[3]
    }
  }
  return PNG.sync.write(png)
}

function makePixelBufWithBackdrop(
  size: number,
  bgRgba: [number, number, number, number],
  fgRgba: [number, number, number, number] = [200, 60, 50, 255]
): PixelBuffer {
  const pb = createPixelBuffer(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4
      const inCenter =
        x >= Math.floor(size * 0.3) &&
        x < Math.ceil(size * 0.7) &&
        y >= Math.floor(size * 0.2) &&
        y < Math.ceil(size * 0.85)
      const c = inCenter ? fgRgba : bgRgba
      pb.data[idx] = c[0]
      pb.data[idx + 1] = c[1]
      pb.data[idx + 2] = c[2]
      pb.data[idx + 3] = c[3]
    }
  }
  return pb
}

describe('True chroma detection, processHash & green-box prevention', () => {
  it('detectPngChromaSource accurately identifies transparent, green, magenta, cyan, and falls back safely', () => {
    expect(detectPngChromaSource(makePngBuffer(32, 32, [0, 0, 0, 0]), '#FF00FF')).toBe('transparent')
    expect(detectPngChromaSource(makePngBuffer(32, 32, [0, 255, 0, 255]), '#FF00FF')).toBe('#00FF00')
    expect(detectPngChromaSource(makePngBuffer(32, 32, [255, 0, 255, 255]), '#00FF00')).toBe('#FF00FF')
    expect(detectPngChromaSource(makePngBuffer(32, 32, [0, 255, 255, 255]), '#00FF00')).toBe('#00FFFF')
    // Neutral grey backdrop falls back to supplied fallback
    expect(detectPngChromaSource(makePngBuffer(32, 32, [120, 120, 120, 255]), '#00FF00')).toBe('#00FF00')
    // Invalid non-PNG bytes fall back cleanly without throwing
    expect(detectPngChromaSource(Buffer.from('not-a-png'), '#FF00FF')).toBe('#FF00FF')
  })

  it('computeBakedProcessHash is deterministic and sensitive to every post-processing knob', () => {
    const baseCfg: PixelProcessConfig = {
      ...TEST_PROCESS_CONFIG,
      outputMode: 'hd_smooth',
      targetSize: 256,
    }
    const h1 = computeBakedProcessHash({
      processConfig: baseCfg,
      canonicalBodyPx: 160,
      targetSize: 256,
    })
    const h2 = computeBakedProcessHash({
      processConfig: baseCfg,
      canonicalBodyPx: 160,
      targetSize: 256,
    })
    expect(h1).toBe(h2)

    const hSize = computeBakedProcessHash({
      processConfig: { ...baseCfg, targetSize: 512 },
      canonicalBodyPx: 320,
      targetSize: 512,
    })
    const hTol = computeBakedProcessHash({
      processConfig: { ...baseCfg, chromaTolerance: baseCfg.chromaTolerance + 10 },
      canonicalBodyPx: 160,
      targetSize: 256,
    })
    const hCal = computeBakedProcessHash({
      processConfig: baseCfg,
      canonicalBodyPx: 160,
      targetSize: 256,
      calibration: {
        coreTopNorm: 0.12,
        coreBottomNorm: 0.9,
        pivotXNorm: 0.5,
        source: 'manual',
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
    })
    const hOff = computeBakedProcessHash({
      processConfig: baseCfg,
      canonicalBodyPx: 160,
      targetSize: 256,
      offsets: [{ dx: 2, dy: -1 }],
    })
    const hOv = computeBakedProcessHash({
      processConfig: baseCfg,
      canonicalBodyPx: 160,
      targetSize: 256,
      overrideKeys: [2],
    })
    const hColor = computeBakedProcessHash({
      processConfig: baseCfg,
      canonicalBodyPx: 160,
      targetSize: 256,
      matchAnchorColorDir: true,
    })
    const hArc = computeBakedProcessHash({
      processConfig: baseCfg,
      canonicalBodyPx: 160,
      targetSize: 256,
      preserveVerticalArc: true,
    })
    const hPixel = computeBakedProcessHash({
      processConfig: { ...baseCfg, outputMode: 'pixel', quantizeToGrid: true, addOutline: true },
      canonicalBodyPx: 160,
      targetSize: 256,
    })

    expect(new Set([h1, hSize, hTol, hCal, hOff, hOv, hColor, hArc, hPixel]).size).toBe(9)
  })

  it('processSpriteBatch keys mixed green & magenta Takes cleanly under chromaHex=auto and rejects stale wrong hints', () => {
    const greenFrame = makePixelBufWithBackdrop(64, [0, 255, 0, 255], [210, 50, 50, 255])
    const magentaFrame = makePixelBufWithBackdrop(64, [255, 0, 255, 255], [40, 140, 220, 255])
    const cfg: PixelProcessConfig = {
      ...TEST_PROCESS_CONFIG,
      outputMode: 'hd_smooth',
      targetSize: 64,
      chromaHex: 'auto',
      quantizeToGrid: false,
      lockGlobalPalette: false,
      addOutline: false,
    }

    const { frames } = processSpriteBatch([greenFrame, magentaFrame], cfg, ['S', 'E'], {
      chromaHexByGroup: { S: '#FF00FF', E: '#FF00FF' },
    })
    expect(frames).toHaveLength(2)

    for (const f of frames) {
      expect(f.data[3]).toBe(0)
      expect(f.data[(f.width - 1) * 4 + 3]).toBe(0)
      expect(f.data[(f.height - 1) * f.width * 4 + 3]).toBe(0)
      expect(f.data[(f.width * f.height - 1) * 4 + 3]).toBe(0)

      let opaqueCount = 0
      for (let i = 3; i < f.data.length; i += 4) {
        if (f.data[i] >= 200) opaqueCount++
      }
      expect(opaqueCount).toBeGreaterThan(200)
    }
  })
})

describe('Shared character slot helpers, immutable URLs & progress gating', () => {
  it('constructs and parses all character single & batch slots accurately', () => {
    expect(parseCharacterSlot(masterSlot())).toEqual({ kind: 'master' })
    expect(parseCharacterSlot(anchorsBatchSlot())).toEqual({ kind: 'anchors' })
    expect(parseCharacterSlot(anchorSlot('NE'))).toEqual({ kind: 'anchor', direction: 'NE' })
    expect(parseCharacterSlot(actionBatchSlot('attack'))).toEqual({
      kind: 'action_batch',
      actionType: 'attack',
    })
    expect(parseCharacterSlot(actionDirSlot('walk', 'E'))).toEqual({
      kind: 'action_dir',
      actionType: 'walk',
      direction: 'E',
    })
    expect(parseCharacterSlot(variantSlot('expr_happy'))).toEqual({
      kind: 'variant',
      variantId: 'expr_happy',
    })
    expect(parseCharacterSlot('anchor:INVALID')).toBeNull()
    expect(parseCharacterSlot('action:walk:INVALID')).toBeNull()
    expect(parseCharacterSlot('unknown:slot')).toBeNull()
  })

  it('builds canonical immutable asset URLs for game and style scopes', () => {
    expect(
      buildImmutableAssetUrl('game_rpg', 'character', 'hero_01', 'v_123', 'baked/abc123.png')
    ).toBe('/api/assets/character/hero_01/v/v_123/baked/abc123.png?gameId=game_rpg')

    expect(buildImmutableAssetUrl(null, 'style', 'ink_pack', 'v_99', 'image.png')).toBe(
      '/api/assets/style/ink_pack/v/v_99/image.png?scope=styles'
    )
  })

  it('summarizes CharacterProgress cleanly for CHARACTER_STEPS pipeline gating', () => {
    const baseRecord: CharacterRecord = {
      version: 3,
      id: 'hero_1',
      name: 'Hero',
      tags: [],
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
      config: {
        prompt: 'hero knight',
        style: 'anime_cel',
        perspective: 'topdown_34',
        spriteSize: 256,
        directionMode: 'mirror_5',
        actionFrameCount: 6,
      } as CharacterConfig,
      bible: null,
      chromaHex: '#00FF00',
      processConfig: TEST_PROCESS_CONFIG,
      pinnedActions: ['walk', 'idle', 'attack'],
      actionFps: { walk: 10, idle: 8, attack: 12 },
      choreography: {},
      actionOffsets: {},
      calibrations: createEmptyCalibrationMap(),
    }

    // 1. Empty record (with prompt): CHARACTER_STEPS has design done, portrait & master ready;
    //    MOTION_STEPS are all locked until master is completed.
    const emptyProgress = summarizeCharacterProgress(baseRecord, { activeSlots: {} })
    expect(emptyProgress).toEqual({
      hasBible: true,
      hasPortrait: false,
      hasMaster: false,
      hasAnchors: false,
      hasActions: false,
      hasRefined: false,
      hasExported: false,
    })
    expect(() => assertStepReady(MOTION_STEPS, emptyProgress, 'anchors')).toThrow(StepNotReadyError)
    expect(() => assertStepReady(MOTION_STEPS, emptyProgress, 'refine')).toThrow(StepNotReadyError)

    // 2. Master only (even with anchor:S): MOTION_STEPS `refine` and `anchors` unlock, `actions` stays locked
    const masterOnly = summarizeCharacterProgress(baseRecord, {
      activeSlots: { master: 'v_m1', 'anchor:S': 'v_s1' },
    })
    expect(masterOnly.hasMaster).toBe(true)
    expect(masterOnly.hasAnchors).toBe(false)
    expect(resolveSteps(MOTION_STEPS, masterOnly).find((s) => s.id === 'refine')?.state).toBe('ready')
    expect(() => assertStepReady(MOTION_STEPS, masterOnly, 'actions')).toThrow(StepNotReadyError)

    // 3. With portrait + directional anchors + actions + calibration + export
    const fullProgress = summarizeCharacterProgress(
      {
        ...baseRecord,
        calibrations: {
          ...createEmptyCalibrationMap(),
          master: {
            coreTopNorm: 0.1,
            coreBottomNorm: 0.9,
            pivotXNorm: 0.5,
            source: 'manual',
            updatedAt: '2026-12-11T00:00:00.000Z',
          },
        },
        lastSyncedAt: '2026-12-11T01:00:00.000Z',
      },
      {
        activeSlots: {
          'portrait:full_body': 'v_p1',
          master: 'v_m1',
          'anchor:N': 'v_n1',
          'action:walk:E': 'v_w1',
        },
      }
    )
    expect(fullProgress).toEqual({
      hasBible: true,
      hasPortrait: true,
      hasMaster: true,
      hasAnchors: true,
      hasActions: true,
      hasRefined: true,
      hasExported: true,
    })
    expect(resolveSteps(CHARACTER_STEPS, fullProgress).every((s) => s.state === 'done')).toBe(true)
    expect(resolveSteps(MOTION_STEPS, fullProgress).every((s) => s.state === 'done')).toBe(true)
  })
})
