/**
 * Step 6: Synthetic Defect Mutation Self-Test Suite (Server Scene, Entry Gate & UI Cutout QA)
 *
 * Pattern adopted from `live2d-forge/packages/qa`:
 * 1. Every clean baseline fixture MUST produce 0 false positives.
 * 2. Every injected synthetic defect mutation MUST achieve 100% catch recall so silent QA
 *    regressions (L-017 duplicate pillars, opaque alpha, missing foregrounds, lighting drift,
 *    semantic leaks, clipped/foggy masters, enclosed white UI holes) can never ship unnoticed.
 */

import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  analyzeSceneLayersQuality,
  applyOpticalAnchoringToSceneLayers,
  applySafeSemanticGateToSceneLayers,
  compositeSceneLayersPng,
} from '../sceneLayerMetrics.js'
import { auditMasterConceptEntry } from '../characterDirector.js'
import { peelOpaqueOuterBackdropPng } from '../uiDirector.js'

function paintCanvas(
  w: number,
  h: number,
  fn: (x: number, y: number) => [number, number, number, number]
): Buffer {
  const png = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      const [r, g, b, a] = fn(x, y)
      png.data[o] = r
      png.data[o + 1] = g
      png.data[o + 2] = b
      png.data[o + 3] = a
    }
  }
  return PNG.sync.write(png)
}

function buildCleanSceneFixture() {
  const w = 160
  const h = 90
  const l0 = paintCanvas(w, h, () => [45, 85, 130, 255])
  const l1Floor = paintCanvas(w, h, (_x, y) =>
    y >= 54 ? [155, 148, 132, 255] : [0, 0, 0, 0]
  )
  const l2Pillar = paintCanvas(w, h, (x, y) =>
    x >= 102 && x < 134 && y >= 14 && y < 72 ? [175, 152, 124, 255] : [0, 0, 0, 0]
  )
  const l3Fern = paintCanvas(w, h, (x, y) =>
    x >= 112 && x < 142 && y >= 50 && y < 84 ? [46, 168, 66, 255] : [0, 0, 0, 0]
  )
  const master = PNG.sync.write(
    compositeSceneLayersPng([
      PNG.sync.read(l0),
      PNG.sync.read(l1Floor),
      PNG.sync.read(l2Pillar),
      PNG.sync.read(l3Fern),
    ])!
  )
  const partSeg = paintCanvas(w, h, (x, y) => {
    if (x >= 112 && x < 142 && y >= 50 && y < 84) return [234, 179, 8, 255] // L3 yellow
    if (x >= 102 && x < 134 && y >= 14 && y < 72) return [239, 68, 68, 255] // L2 red
    if (y >= 54) return [22, 163, 74, 255] // L1 green
    return [37, 99, 235, 255] // L0 blue
  })
  return { w, h, l0, l1Floor, l2Pillar, l3Fern, master, partSeg }
}

describe('Step 6 Mutation Self-Tests: Server Quality & Cutout Gates (0 FP / 100% Recall)', () => {
  it('baseline clean fixtures produce ZERO false positives across all quality gates', async () => {
    const fx = buildCleanSceneFixture()
    const qa = analyzeSceneLayersQuality({
      masterPngBuffer: fx.master,
      layers: [
        { id: 'layer_0', label: '远景', role: 'background', isOpaque: true, pngBuffer: fx.l0 },
        { id: 'layer_1', label: '地面', role: 'ground_base', isOpaque: false, pngBuffer: fx.l1Floor },
        { id: 'layer_2', label: '石柱', role: 'midground', isOpaque: false, pngBuffer: fx.l2Pillar },
        { id: 'layer_3', label: '蕨叶', role: 'foreground', isOpaque: false, pngBuffer: fx.l3Fern },
      ],
    })
    expect(qa.metrics.maxPairOverlapRatio).toBe(0)
    expect(qa.metrics.nonTransparentLayerIds).toHaveLength(0)
    expect(qa.metrics.recompositeDiffRatio).toBe(0)
    expect(qa.metrics.objectiveCleanlinessScore).toBe(100)

    const cleanMaster = paintCanvas(96, 96, (x, y) =>
      x >= 26 && x < 70 && y >= 14 && y < 82 ? [170, 120, 90, 255] : [0, 0, 0, 0]
    )
    const entry = await auditMasterConceptEntry({
      masterImageDataUrl: `data:image/png;base64,${cleanMaster.toString('base64')}`,
      skipVisionAudit: true,
    })
    expect(entry.report.strictPass).toBe(true)
    expect(entry.report.issues).toHaveLength(0)
  })

  it('mut_duplicate_pillar (L-017): catches duplicated standing architecture across midground & foreground', () => {
    const fx = buildCleanSceneFixture()
    // Duplicate L2 stone pillar pixels straight into L3 foreground
    const mutL3 = paintCanvas(fx.w, fx.h, (x, y) => {
      if (x >= 112 && x < 142 && y >= 50 && y < 84) return [46, 168, 66, 255]
      if (x >= 102 && x < 134 && y >= 14 && y < 72) return [175, 152, 124, 255]
      return [0, 0, 0, 0]
    })
    const qa = analyzeSceneLayersQuality({
      masterPngBuffer: fx.master,
      layers: [
        { id: 'layer_0', label: '远景', role: 'background', isOpaque: true, pngBuffer: fx.l0 },
        { id: 'layer_1', label: '地面', role: 'ground_base', isOpaque: false, pngBuffer: fx.l1Floor },
        { id: 'layer_2', label: '石柱', role: 'midground', isOpaque: false, pngBuffer: fx.l2Pillar },
        { id: 'layer_3', label: '蕨叶', role: 'foreground', isOpaque: false, pngBuffer: mutL3 },
      ],
    })
    expect(qa.metrics.maxPairOverlapRatio).toBeGreaterThan(0.5)
    expect(qa.metrics.overlapPairs.length).toBeGreaterThanOrEqual(1)
    expect(qa.metrics.objectiveCleanlinessScore).toBeLessThan(65)
  })

  it('mut_solid_alpha_layer (L-017): catches non-transparent foreground layer outputting solid backdrop', () => {
    const fx = buildCleanSceneFixture()
    const solidL2 = paintCanvas(fx.w, fx.h, () => [45, 85, 130, 255])
    const qa = analyzeSceneLayersQuality({
      masterPngBuffer: fx.master,
      layers: [
        { id: 'layer_0', label: '远景', role: 'background', isOpaque: true, pngBuffer: fx.l0 },
        { id: 'layer_1', label: '地面', role: 'ground_base', isOpaque: false, pngBuffer: fx.l1Floor },
        { id: 'layer_2', label: '石柱', role: 'midground', isOpaque: false, pngBuffer: solidL2 },
      ],
    })
    expect(qa.metrics.nonTransparentLayerIds).toContain('layer_2')
    expect(qa.metrics.objectiveCleanlinessScore).toBeLessThanOrEqual(65)
  })

  it('mut_lighting_drift & mut_missing_object: optical anchoring fixes drift without stamping missing objects', () => {
    const fx = buildCleanSceneFixture()
    const masterDecoded = PNG.sync.read(fx.master)
    // Add a bright crimson banner to master only (missing from extracted layers!) + darken L0/L2 by -22 RGB
    const bannerMaster = paintCanvas(fx.w, fx.h, (x, y) => {
      if (x >= 18 && x < 44 && y >= 14 && y < 44) return [235, 45, 45, 255]
      const o = (y * fx.w + x) * 4
      return [
        masterDecoded.data[o],
        masterDecoded.data[o + 1],
        masterDecoded.data[o + 2],
        masterDecoded.data[o + 3],
      ]
    })
    const darkL0 = paintCanvas(fx.w, fx.h, () => [23, 63, 108, 255])
    const darkL2 = paintCanvas(fx.w, fx.h, (x, y) =>
      x >= 102 && x < 134 && y >= 14 && y < 72 ? [153, 130, 102, 255] : [0, 0, 0, 0]
    )

    const anchored = applyOpticalAnchoringToSceneLayers({
      masterPngBuffer: bannerMaster,
      layers: [
        { id: 'layer_0', isOpaque: true, pngBuffer: darkL0 },
        { id: 'layer_1', isOpaque: false, pngBuffer: fx.l1Floor },
        { id: 'layer_2', isOpaque: false, pngBuffer: darkL2 },
        { id: 'layer_3', isOpaque: false, pngBuffer: fx.l3Fern },
      ],
    })
    expect(anchored.anchoredRecompositeDiffRatio!).toBeLessThan(anchored.rawRecompositeDiffRatio! * 0.55)
    // Material gate must NOT stamp crimson banner onto blue sky L0!
    const l0Out = PNG.sync.read(anchored.anchoredBuffers.get('layer_0')!)
    expect(l0Out.data[(28 * fx.w + 30) * 4]).toBeLessThan(110)
  })

  it('mut_semantic_leak_and_far_hallucination: safe semantic gate trims leaks & distant clones cleanly', () => {
    const fx = buildCleanSceneFixture()
    const leakyL2 = paintCanvas(fx.w, fx.h, (x, y) => {
      if (x >= 102 && x < 134 && y >= 14 && y < 72) return [175, 152, 124, 255] // true pillar
      if (x >= 20 && x < 42 && y >= 16 && y < 38) return [175, 152, 124, 255] // rogue leak in L0 sky
      return [0, 0, 0, 0]
    })
    const gate = applySafeSemanticGateToSceneLayers({
      partSegPngBuffer: fx.partSeg,
      layers: [
        { id: 'layer_0', index: 0, role: 'background', isOpaque: true, pngBuffer: fx.l0 },
        { id: 'layer_1', index: 1, role: 'ground_base', isOpaque: false, pngBuffer: fx.l1Floor },
        { id: 'layer_2', index: 2, role: 'midground', isOpaque: false, pngBuffer: leakyL2 },
        { id: 'layer_3', index: 3, role: 'foreground', isOpaque: false, pngBuffer: fx.l3Fern },
      ],
    })
    expect(gate.applied).toBe(true)
    expect(gate.trimmedPixelsByLayer.layer_1).toBe(0)
    expect(gate.trimmedPixelsByLayer.layer_2).toBeGreaterThan(400)
    const outL2 = PNG.sync.read(gate.gatedBuffers.get('layer_2')!)
    expect(outL2.data[(25 * fx.w + 30) * 4 + 3]).toBe(0)
    expect(outL2.data[(30 * fx.w + 115) * 4 + 3]).toBe(255)
  })

  it('mut_clipped_master & mut_foggy_halo_master: entry gate catches framing clip and translucent aura', async () => {
    const clipped = paintCanvas(96, 96, (x, y) =>
      x >= 26 && x < 70 && y >= 14 && y < 96 ? [170, 120, 90, 255] : [0, 0, 0, 0]
    )
    const resClip = await auditMasterConceptEntry({
      masterImageDataUrl: `data:image/png;base64,${clipped.toString('base64')}`,
      skipVisionAudit: true,
    })
    expect(resClip.report.strictPass).toBe(false)
    expect(resClip.report.issues.some((i) => i.category === 'framing')).toBe(true)

    const foggy = paintCanvas(96, 96, (x, y) => {
      if (x >= 34 && x < 62 && y >= 24 && y < 72) return [170, 120, 90, 255]
      if (x >= 16 && x < 80 && y >= 12 && y < 84) return [190, 220, 255, 80] // >15% foggy halo!
      return [0, 0, 0, 0]
    })
    const resFog = await auditMasterConceptEntry({
      masterImageDataUrl: `data:image/png;base64,${foggy.toString('base64')}`,
      skipVisionAudit: true,
    })
    expect(resFog.report.strictPass).toBe(false)
    expect(resFog.report.issues.some((i) => i.category === 'transparency')).toBe(true)
  })

  it('mut_enclosed_white_ui_hole_vs_highlight: punches dark-framed hole while protecting pastel white highlight', () => {
    const uiBuf = paintCanvas(80, 80, (x, y) => {
      // Dark bronze UI ring on left with large enclosed white hole
      if (x >= 6 && x < 38 && y >= 10 && y < 70) {
        if (x >= 14 && x < 30 && y >= 20 && y < 60) return [252, 252, 252, 255] // hole -> punch!
        return [68, 48, 30, 255]
      }
      // Bright pastel white fabric panel on right with pure white center gleam
      if (x >= 44 && x < 74 && y >= 14 && y < 66) {
        if (x >= 52 && x < 66 && y >= 26 && y < 54) return [252, 252, 252, 255] // cloth highlight -> keep!
        return [215, 218, 224, 255]
      }
      return [252, 252, 252, 255]
    })
    const out = PNG.sync.read(
      Buffer.from(peelOpaqueOuterBackdropPng(uiBuf.toString('base64')), 'base64')
    )
    expect(out.data[3]).toBe(0) // outer white backdrop peeled
    expect(out.data[(40 * 80 + 22) * 4 + 3]).toBe(0) // dark-framed hole punched
    expect(out.data[(40 * 80 + 58) * 4 + 3]).toBe(255) // pastel-surrounded highlight protected!
  })
})
