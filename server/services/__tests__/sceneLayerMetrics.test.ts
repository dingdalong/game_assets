import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  analyzeSceneLayersQuality,
  compositeSceneLayersPng,
  measurePngAlphaStats,
} from '../sceneLayerMetrics.js'
import {
  buildSingleLayerExtractionPrompt,
  normalizeSceneDecompositionPlan,
} from '../sceneDirector.js'

function makeRectPng(
  w: number,
  h: number,
  fill: [number, number, number, number],
  rect?: { x0: number; y0: number; x1: number; y1: number; rgba: [number, number, number, number] }
): Buffer {
  const png = new PNG({ width: w, height: h })
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      const inRect = rect && x >= rect.x0 && x < rect.x1 && y >= rect.y0 && y < rect.y1
      const c = inRect ? rect.rgba : fill
      png.data[o] = c[0]
      png.data[o + 1] = c[1]
      png.data[o + 2] = c[2]
      png.data[o + 3] = c[3]
    }
  }
  return PNG.sync.write(png)
}

describe('sceneLayerMetrics', () => {
  it('scores clean mutually-exclusive layers at 100 with zero overlap and zero recomposite diff', () => {
    const w = 80
    const h = 40
    const l0 = makeRectPng(w, h, [30, 60, 120, 255])
    const l1 = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 4,
      y0: 10,
      x1: 30,
      y1: 36,
      rgba: [200, 80, 60, 255],
    })
    const l2 = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 48,
      y0: 8,
      x1: 74,
      y1: 36,
      rgba: [40, 180, 90, 255],
    })

    // Exact master = 0-offset recomposite of L0 + L1 + L2
    const comp = compositeSceneLayersPng([PNG.sync.read(l0), PNG.sync.read(l1), PNG.sync.read(l2)])!
    const master = PNG.sync.write(comp)

    const out = analyzeSceneLayersQuality({
      masterPngBuffer: master,
      layers: [
        { id: 'layer_0', label: '远景底图', isOpaque: true, pngBuffer: l0 },
        { id: 'layer_1', label: '左侧石柱', isOpaque: false, pngBuffer: l1 },
        { id: 'layer_2', label: '右侧古树', isOpaque: false, pngBuffer: l2 },
      ],
    })

    expect(out.metrics.maxPairOverlapRatio).toBe(0)
    expect(out.metrics.overlapPairs).toHaveLength(0)
    expect(out.metrics.nonTransparentLayerIds).toHaveLength(0)
    expect(out.metrics.recompositeDiffRatio).toBe(0)
    expect(out.metrics.objectiveCleanlinessScore).toBe(100)
    expect(out.recompositedPngBuffer).not.toBeNull()
  })

  it('detects heavy overlap between transparent layers and penalizes cleanliness score', () => {
    const w = 100
    const h = 60
    const l0 = makeRectPng(w, h, [20, 20, 30, 255])
    // Both L1 and L2 paint the exact same central 40x30 staircase region (100% overlap on L2)
    const l1 = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 20,
      y0: 15,
      x1: 80,
      y1: 45,
      rgba: [180, 180, 160, 255],
    })
    const l2 = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 30,
      y0: 15,
      x1: 70,
      y1: 45,
      rgba: [180, 180, 160, 255],
    })

    const out = analyzeSceneLayersQuality({
      masterPngBuffer: l0,
      layers: [
        { id: 'layer_0', label: '底层背景', isOpaque: true, pngBuffer: l0 },
        { id: 'layer_1', label: '拱门与台阶', isOpaque: false, pngBuffer: l1 },
        { id: 'layer_2', label: '石栏与台阶', isOpaque: false, pngBuffer: l2 },
      ],
    })

    expect(out.metrics.maxPairOverlapRatio).toBe(1)
    expect(out.metrics.overlapPairs).toHaveLength(1)
    expect(out.metrics.overlapPairs[0]).toMatchObject({
      layerAId: 'layer_1',
      layerBId: 'layer_2',
      overlapPixels: 1200,
      overlapRatio: 1,
    })
    expect(out.metrics.objectiveCleanlinessScore).toBeLessThanOrEqual(45)
  })

  it('does not falsely penalize a continuous ground_base floor plate beneath foreground props or non-duplicate occluder inpainting', () => {
    const w = 100
    const h = 60
    const l0 = makeRectPng(w, h, [40, 80, 120, 255])
    // Continuous inpainted stone floor plate (`role: 'ground_base'`) covering bottom half
    const floor = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 0,
      y0: 25,
      x1: 100,
      y1: 60,
      rgba: [185, 175, 150, 255],
    })
    // Midground tree trunk inpainted cleanly behind foreground fern (different RGB color!)
    const midTree = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 10,
      y0: 10,
      x1: 35,
      y1: 55,
      rgba: [110, 75, 45, 255],
    })
    // Foreground bright green fern overlapping both the floor and the lower trunk
    const fgFern = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 10,
      y0: 35,
      x1: 35,
      y1: 58,
      rgba: [40, 165, 60, 255],
    })

    const comp = compositeSceneLayersPng([
      PNG.sync.read(l0),
      PNG.sync.read(floor),
      PNG.sync.read(midTree),
      PNG.sync.read(fgFern),
    ])!

    const out = analyzeSceneLayersQuality({
      masterPngBuffer: PNG.sync.write(comp),
      layers: [
        { id: 'layer_0', label: '远景', role: 'background', isOpaque: true, pngBuffer: l0 },
        { id: 'layer_1', label: '可通行地面', role: 'ground_base', isOpaque: false, pngBuffer: floor },
        { id: 'layer_2', label: '中景树干', role: 'midground', isOpaque: false, pngBuffer: midTree },
        { id: 'layer_3', label: '前景蕨类', role: 'foreground', isOpaque: false, pngBuffer: fgFern },
      ],
    })

    expect(out.metrics.maxPairOverlapRatio).toBe(0)
    expect(out.metrics.overlapPairs).toHaveLength(0)
    expect(out.metrics.objectiveCleanlinessScore).toBe(100)
  })

  it('flags non-transparent foreground layers that output solid opaque fill', () => {
    const w = 64
    const h = 36
    const l0 = makeRectPng(w, h, [50, 70, 90, 255])
    const solidBadL1 = makeRectPng(w, h, [255, 255, 255, 255])

    const stats = measurePngAlphaStats(PNG.sync.read(solidBadL1))
    expect(stats.transparentRatio).toBe(0)
    expect(stats.transparentCornerCount).toBe(0)

    const out = analyzeSceneLayersQuality({
      masterPngBuffer: l0,
      layers: [
        { id: 'layer_0', label: '底层', isOpaque: true, pngBuffer: l0 },
        { id: 'layer_1', label: '异常白底层', isOpaque: false, pngBuffer: solidBadL1 },
      ],
    })

    expect(out.metrics.nonTransparentLayerIds).toEqual(['layer_1'])
    expect(out.metrics.objectiveCleanlinessScore).toBeLessThanOrEqual(65)
  })

  it('handles mismatched layer dimensions safely without throwing', () => {
    const master = makeRectPng(80, 40, [40, 80, 100, 255])
    const l0 = makeRectPng(80, 40, [40, 80, 100, 255])
    const halfResL1 = makeRectPng(40, 20, [0, 0, 0, 0], {
      x0: 2,
      y0: 2,
      x1: 12,
      y1: 12,
      rgba: [220, 120, 40, 255],
    })

    const out = analyzeSceneLayersQuality({
      masterPngBuffer: master,
      layers: [
        { id: 'layer_0', label: '底层', isOpaque: true, pngBuffer: l0 },
        { id: 'layer_1', label: '半分辨率前景', isOpaque: false, pngBuffer: halfResL1 },
      ],
    })

    expect(out.metrics.nonTransparentLayerIds).toHaveLength(0)
    expect(out.recompositedPngBuffer).not.toBeNull()
  })
})

describe('sceneDirector plan normalization & exclusive prompts', () => {
  it('enforces Layer 0 opaque, monotonic parallax speeds, and cross-layer exclusion lists', () => {
    const plan = normalizeSceneDecompositionPlan({
      rationale: '远景与可走地面分离',
      layers: [
        {
          label: 'Layer 0: 远景森林',
          role: 'background',
          parallaxSpeed: 0.9,
          inFrontOfCharacter: true, // should be forced false on Layer 0
          keepObjects: ['distant sky', 'misty forest'],
          removeObjects: ['stone floor'],
          inpaintHint: 'extend misty sky',
        },
        {
          label: '主石板地面',
          role: 'ground_base',
          parallaxSpeed: 0.7, // lower than L0 -> should be raised monotonically
          inFrontOfCharacter: false,
          keepObjects: ['walkable stone courtyard', 'stone stairs'],
          removeObjects: [],
          inpaintHint: 'clean stone paving',
        },
        {
          label: '中景完整古树与石柱',
          role: 'midground',
          parallaxSpeed: 1.05,
          inFrontOfCharacter: false,
          keepObjects: ['complete left oak tree with canopy', 'stone lantern'],
          removeObjects: [],
          inpaintHint: 'transparent alpha',
        },
      ],
    })

    expect(plan.layers).toHaveLength(3)
    expect(plan.layers[0].isOpaque).toBe(true)
    expect(plan.layers[0].inFrontOfCharacter).toBe(false)
    expect(plan.layers[1].isOpaque).toBe(false)
    expect(plan.layers[1].parallaxSpeed).toBeGreaterThanOrEqual(plan.layers[0].parallaxSpeed)
    expect(plan.layers[2].parallaxSpeed).toBeGreaterThanOrEqual(plan.layers[1].parallaxSpeed)

    // Layer 2 prompt must automatically exclude Layer 0 & Layer 1 objects and never mention green screen
    const promptL2 = buildSingleLayerExtractionPrompt({
      layer: plan.layers[2],
      allLayers: plan.layers,
      aspectRatio: '16:9',
      userInstruction: '移除底部碎石残影',
    })
    expect(promptL2).toContain('complete left oak tree with canopy')
    expect(promptL2).toContain('walkable stone courtyard')
    expect(promptL2).toContain('stone stairs')
    expect(promptL2).toContain('移除底部碎石残影')
    expect(promptL2).not.toContain('#00FF00')
    expect(promptL2.toLowerCase()).not.toContain('green screen')
  })
})
