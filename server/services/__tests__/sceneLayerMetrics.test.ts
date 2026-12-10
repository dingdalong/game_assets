import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  analyzeSceneLayersQuality,
  applyOpticalAnchoringToSceneLayers,
  applySafeSemanticGateToSceneLayers,
  compositeSceneLayersPng,
  measurePngAlphaStats,
  renderSceneDiffHeatmapSheetPng,
} from '../sceneLayerMetrics.js'
import {
  auditMasterConceptEntry,
  buildMasterEntryAuditChecklist,
  buildMasterEntryRulesPromptBlock,
  inspectMasterEntryPixels,
  MASTER_ENTRY_RULES,
} from '../characterDirector.js'
import {
  buildScenePartSegPrompt,
  buildSingleLayerExtractionPrompt,
  normalizeSceneDecompositionPlan,
} from '../sceneDirector.js'
import {
  buildRelightMapPrompt,
  packRelightDepthMetalPng,
  sanitizeNormalMapPng,
} from '../relightDirector.js'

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

describe('Step 1: 5x diff heatmap, optical anchoring & master entry gate', () => {
  it('renders a 3-panel 5x diff heatmap highlighting RGB drift while keeping identical regions dark', () => {
    const w = 160
    const h = 90
    const master = makeRectPng(w, h, [60, 90, 120, 255], {
      x0: 20,
      y0: 20,
      x1: 60,
      y1: 70,
      rgba: [200, 150, 90, 255],
    })
    const shifted = makeRectPng(w, h, [60, 90, 120, 255], {
      x0: 20,
      y0: 20,
      x1: 60,
      y1: 70,
      rgba: [150, 100, 40, 255],
    })
    const sheetBuf = renderSceneDiffHeatmapSheetPng(PNG.sync.read(master), PNG.sync.read(shifted), {
      panelWidth: 160,
      amplify: 5,
    })
    const sheet = PNG.sync.read(sheetBuf)
    expect(sheet.width).toBe(160 * 3 + 4)
    expect(sheet.height).toBe(90)

    // Heatmap panel starts at x = 160 * 2 + 4 = 324
    const heatOx = 324
    const unchangedIdx = (5 * sheet.width + (heatOx + 5)) * 4
    const driftedIdx = (40 * sheet.width + (heatOx + 40)) * 4
    expect(sheet.data[unchangedIdx]).toBe(0)
    expect(sheet.data[driftedIdx]).toBeGreaterThan(200)
  })

  it('optically anchors mild color/brightness drift without stamping missing foreground objects onto lower layers', () => {
    const w = 120
    const h = 80
    // Master = blue-grey sky + warm stone pillar on right + bright red lantern on left
    const baseSky = makeRectPng(w, h, [60, 90, 130, 255])
    const pillarMaster = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 70,
      y0: 16,
      x1: 110,
      y1: 72,
      rgba: [165, 145, 120, 255],
    })
    const redLanternMaster = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 12,
      y0: 20,
      x1: 42,
      y1: 58,
      rgba: [240, 55, 45, 255],
    })
    const masterComp = compositeSceneLayersPng([
      PNG.sync.read(baseSky),
      PNG.sync.read(pillarMaster),
      PNG.sync.read(redLanternMaster),
    ])!
    const masterBuf = PNG.sync.write(masterComp)

    // Extracted layers:
    // - L0 sky drifted slightly darker (-18 RGB) and cleanly omitted the missing red lantern!
    // - L1 pillar drifted slightly cooler/darker (-16 RGB)
    const driftedL0 = makeRectPng(w, h, [42, 72, 112, 255])
    const driftedL1 = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 70,
      y0: 16,
      x1: 110,
      y1: 72,
      rgba: [149, 129, 104, 255],
    })

    const res = applyOpticalAnchoringToSceneLayers({
      masterPngBuffer: masterBuf,
      layers: [
        { id: 'layer_0', isOpaque: true, pngBuffer: driftedL0 },
        { id: 'layer_1', isOpaque: false, pngBuffer: driftedL1 },
      ],
    })

    expect(res.rawRecompositeDiffRatio).not.toBeNull()
    expect(res.anchoredRecompositeDiffRatio).not.toBeNull()
    expect(res.anchoredRecompositeDiffRatio!).toBeLessThan(res.rawRecompositeDiffRatio!)

    // Material gate check: inside the missing red lantern zone (x=25, y=35),
    // L0 must NOT have bright red stamped onto the blue sky!
    const anchoredL0 = PNG.sync.read(res.anchoredBuffers.get('layer_0')!)
    const lanternIdx = (35 * w + 25) * 4
    expect(anchoredL0.data[lanternIdx]).toBeLessThan(110)
    // Inside the visible sky zone (x=55, y=10), L0 should move close to master [60, 90, 130]
    const skyIdx = (10 * w + 55) * 4
    expect(Math.abs(anchoredL0.data[skyIdx] - 60)).toBeLessThan(8)
    expect(Math.abs(anchoredL0.data[skyIdx + 1] - 90)).toBeLessThan(8)
    expect(Math.abs(anchoredL0.data[skyIdx + 2] - 130)).toBeLessThan(8)
  })

  it('shares single-source MASTER_ENTRY_RULES and enforces deterministic framing/halo checks in local entry audit', async () => {
    expect(MASTER_ENTRY_RULES.length).toBeGreaterThanOrEqual(5)
    const promptBlock = buildMasterEntryRulesPromptBlock()
    const checklist = buildMasterEntryAuditChecklist()
    for (const rule of MASTER_ENTRY_RULES) {
      expect(promptBlock).toContain(rule.ruleEn)
      expect(checklist).toContain(rule.id)
    }

    // 1) Clean centered transparent sprite -> passes strict local gate ($0)
    const cleanPng = makeRectPng(64, 64, [0, 0, 0, 0], {
      x0: 16,
      y0: 10,
      x1: 48,
      y1: 54,
      rgba: [180, 120, 90, 255],
    })
    const cleanStats = inspectMasterEntryPixels(cleanPng).stats
    expect(cleanStats.hasNativeAlpha).toBe(true)
    expect(cleanStats.touchesCanvasEdge).toBe(false)
    expect(cleanStats.semiHaloRatio).toBe(0)

    const cleanAudit = await auditMasterConceptEntry({
      masterImageDataUrl: `data:image/png;base64,${cleanPng.toString('base64')}`,
      skipVisionAudit: true,
    })
    expect(cleanAudit.estimatedCostUsd).toBe(0)
    expect(cleanAudit.report.strictPass).toBe(true)
    expect(cleanAudit.report.issues).toHaveLength(0)

    // 2) Sprite clipped against bottom border -> fails strict local gate with framing issue
    const clippedPng = makeRectPng(64, 64, [0, 0, 0, 0], {
      x0: 16,
      y0: 12,
      x1: 48,
      y1: 64,
      rgba: [180, 120, 90, 255],
    })
    const clippedAudit = await auditMasterConceptEntry({
      masterImageDataUrl: `data:image/png;base64,${clippedPng.toString('base64')}`,
      skipVisionAudit: true,
    })
    expect(clippedAudit.report.strictPass).toBe(false)
    expect(clippedAudit.report.issues.some((i) => i.category === 'framing')).toBe(true)
    expect(clippedAudit.report.suggestedEditPrompt).toBeTruthy()
  })
})

describe('Step 3: Stage 0 part_seg prompt & bbox-clamped safe semantic gate', () => {
  it('assigns deterministic semanticColorHex colors and builds flat part_seg + Image 2 extraction prompts', () => {
    const plan = normalizeSceneDecompositionPlan({
      rationale: '四层景深拆分',
      layers: [
        { label: '远景天空', role: 'background', keepObjects: ['distant misty sky'] },
        { label: '石板地面', role: 'ground_base', keepObjects: ['stone floor'] },
        { label: '中景古树', role: 'midground', keepObjects: ['ancient oak tree'] },
        { label: '前景蕨叶', role: 'foreground', keepObjects: ['foreground fern'] },
      ],
    })
    expect(plan.layers.every((l) => /^#[0-9A-F]{6}$/i.test(l.semanticColorHex || ''))).toBe(true)
    const segPrompt = buildScenePartSegPrompt({ plan, aspectRatio: '16:9' })
    expect(segPrompt).toContain(plan.layers[0].semanticColorHex!)
    expect(segPrompt).toContain(plan.layers[2].semanticColorHex!)
    expect(segPrompt).toContain('ancient oak tree')

    const extractPrompt = buildSingleLayerExtractionPrompt({
      layer: plan.layers[2],
      allLayers: plan.layers,
      aspectRatio: '16:9',
      hasPartSegMap: true,
    })
    expect(extractPrompt).toContain('Image 2')
    expect(extractPrompt).toContain(plan.layers[2].semanticColorHex!)
  })

  it('trims out-of-region leaks & distant hallucinations while preserving ground_base and bbox-clamped behind-occluder parallax fill', () => {
    const w = 160
    const h = 90
    const seg = new PNG({ width: w, height: h })
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4
        let rgb: [number, number, number] = [37, 99, 235] // L0 sky
        if (y >= 55) rgb = [22, 163, 74] // L1 floor
        if (x >= 100 && x < 130 && y >= 15 && y < 70) rgb = [239, 68, 68] // L2 tree on right
        if (x >= 110 && x < 135 && y >= 50 && y < 80) rgb = [234, 179, 8] // L3 fern occluding bottom of L2 tree
        if (x >= 5 && x < 25 && y >= 50 && y < 80) rgb = [234, 179, 8] // L3 distant left fern (outside L2 bbox!)
        seg.data[o] = rgb[0]
        seg.data[o + 1] = rgb[1]
        seg.data[o + 2] = rgb[2]
        seg.data[o + 3] = 255
      }
    }
    const partSegBuf = PNG.sync.write(seg)

    const l0 = makeRectPng(w, h, [40, 80, 120, 255])
    const l1Floor = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 0,
      y0: 50,
      x1: w,
      y1: h,
      rgba: [150, 145, 130, 255],
    })
    const l2Png = new PNG({ width: w, height: h })
    const paintRect = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const o = (y * w + x) * 4
          l2Png.data[o] = 120
          l2Png.data[o + 1] = 85
          l2Png.data[o + 2] = 50
          l2Png.data[o + 3] = 255
        }
      }
    }
    paintRect(100, 15, 130, 70)
    paintRect(30, 15, 50, 35)
    paintRect(10, 58, 20, 72)
    const l2Buf = PNG.sync.write(l2Png)
    const l3Fern = makeRectPng(w, h, [0, 0, 0, 0], {
      x0: 110,
      y0: 50,
      x1: 135,
      y1: 80,
      rgba: [50, 175, 70, 255],
    })

    const res = applySafeSemanticGateToSceneLayers({
      partSegPngBuffer: partSegBuf,
      layers: [
        { id: 'layer_0', index: 0, role: 'background', isOpaque: true, pngBuffer: l0 },
        { id: 'layer_1', index: 1, role: 'ground_base', isOpaque: false, pngBuffer: l1Floor },
        { id: 'layer_2', index: 2, role: 'midground', isOpaque: false, pngBuffer: l2Buf },
        { id: 'layer_3', index: 3, role: 'foreground', isOpaque: false, pngBuffer: l3Fern },
      ],
    })

    expect(res.applied).toBe(true)
    expect(res.trimmedPixelsByLayer.layer_1).toBe(0)
    expect(res.trimmedPixelsByLayer.layer_2).toBeGreaterThan(400)

    const gatedL2 = PNG.sync.read(res.gatedBuffers.get('layer_2')!)
    expect(gatedL2.data[(30 * w + 115) * 4 + 3]).toBe(255)
    expect(gatedL2.data[(60 * w + 118) * 4 + 3]).toBe(255)
    expect(gatedL2.data[(25 * w + 40) * 4 + 3]).toBe(0)
    expect(gatedL2.data[(65 * w + 15) * 4 + 3]).toBe(0)
  })
})

describe('Step 4: HD-2D PBR relight map packing & Godot/Unity shader exporters', () => {
  it('sanitizes tangent normals to unit length with positive +Z and packs depth(R) + metal(G) + binary skinFlag(B)', () => {
    const w = 32
    const h = 32
    // Normal map containing an invalid black pixel block + neutral lavender background
    const rawNorm = makeRectPng(w, h, [128, 128, 255, 255], {
      x0: 0,
      y0: 0,
      x1: 8,
      y1: 8,
      rgba: [0, 0, 0, 255],
    })
    const cleanNorm = PNG.sync.read(sanitizeNormalMapPng(rawNorm))
    // Invalid black pixel must be sanitized to positive +Z > 128
    expect(cleanNorm.data[2]).toBeGreaterThan(135)
    // Neutral pixel stays ~[128, 128, 255]
    const midO = (16 * w + 16) * 4
    expect(Math.abs(cleanNorm.data[midO] - 128)).toBeLessThanOrEqual(2)
    expect(cleanNorm.data[midO + 2]).toBeGreaterThan(250)

    const depth = makeRectPng(w, h, [180, 180, 180, 255])
    const metal = makeRectPng(w, h, [20, 20, 20, 255], {
      x0: 16,
      y0: 0,
      x1: 32,
      y1: 32,
      rgba: [240, 240, 240, 255],
    })
    // Warm skin on left half, bright armor on right half
    const albedo = makeRectPng(w, h, [235, 195, 165, 255], {
      x0: 16,
      y0: 0,
      x1: 32,
      y1: 32,
      rgba: [210, 220, 235, 255],
    })

    const packed = PNG.sync.read(
      packRelightDepthMetalPng({
        depthPngBuf: depth,
        metalnessPngBuf: metal,
        sourceAlbedoPngBuf: albedo,
        detectCharacterSkin: true,
      })
    )
    // Skin pixel (x=4, y=4): R=180 depth, G=0 metal (zeroed on skin!), B=255 strictly binary skinFlag
    const skinO = (4 * w + 4) * 4
    expect(packed.data[skinO]).toBe(180)
    expect(packed.data[skinO + 1]).toBe(0)
    expect(packed.data[skinO + 2]).toBe(255)
    // Metal pixel (x=24, y=4): R=180 depth, G=240 metal, B=0 strictly binary non-skin
    const metalO = (4 * w + 24) * 4
    expect(packed.data[metalO]).toBe(180)
    expect(packed.data[metalO + 1]).toBe(240)
    expect(packed.data[metalO + 2]).toBe(0)
  })

  it('builds pixel-locked PBR map prompts for normals, depth, and metalness', () => {
    expect(buildRelightMapPrompt({ kind: 'normals', aspectRatio: '16:9', subjectKind: 'scene' })).toContain('#8080FF')
    expect(buildRelightMapPrompt({ kind: 'depth', aspectRatio: '16:9', subjectKind: 'scene' })).toContain('DEPTH MAP')
    expect(buildRelightMapPrompt({ kind: 'metalness', aspectRatio: '16:9', subjectKind: 'scene' })).toContain('METALLIC')
  })
})
