import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { createStarterPixelHd2dTags } from '../../../shared/styleTagPresets.js'
import {
  DEFAULT_STYLE_TECH_SPECS,
  estimateImageUnitUsd,
  estimateSvgLayeringUnitUsd,
  estimateUpscaleUnitUsd,
  resolveNb3ThinkingLevel,
  type Nb3TaskKind,
  type StudioQualityTier,
  type StylePack,
} from '../../../shared/types.js'
import {
  upscaleImageWithNanoBanana3,
  upscalePixelArtIntegerNearest,
} from '../bundleDirector.js'
import { generateUiAsset } from '../uiDirector.js'

function makeTestPngDataUrl(
  width: number,
  height: number,
  pixelFn: (x: number, y: number) => [number, number, number, number]
): string {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y)
      const o = (y * width + x) * 4
      png.data[o] = r
      png.data[o + 1] = g
      png.data[o + 2] = b
      png.data[o + 3] = a
    }
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`
}

function decodeDataUrlPng(dataUrl: string): PNG {
  const b64 = dataUrl.split(',')[1] || ''
  return PNG.sync.read(Buffer.from(b64, 'base64'))
}

function makePixelStylePack(): StylePack {
  const techSpecs = {
    ...DEFAULT_STYLE_TECH_SPECS,
    artRoute: 'pixel' as const,
    portraitRoute: 'match_game' as const,
    sourceRenderMode: 'native_pixel' as const,
  }
  return {
    version: 2,
    id: 'style_pixel_test',
    name: '测试像素画风',
    status: 'draft',
    techSpecs,
    tags: createStarterPixelHd2dTags(),
    excludedContentTags: [],
    benchmarks: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
}

describe('Stage 1: Nano Banana 3 Thinking Tier & Guardrails', () => {
  it('resolveNb3ThinkingLevel never returns unsupported "low" and scales by task & tier', () => {
    const allTasks: Nb3TaskKind[] = [
      'prop_single',
      'equipment_single',
      'quick_edit',
      'expression_variant',
      'palette_swap',
      'character_master',
      'anchor_generation',
      'scene_master',
      'scene_tile',
      'ui_raster',
      'base_body',
      'prop_variant',
      'relight_map',
      'vfx_sheet',
      'ui_svg_layering',
      'style_benchmark',
      'modular_fusion',
      'scene_decompose',
      'scene_part_seg',
      'scene_extract',
      'action_mocap_strip',
    ]
    const tiers: StudioQualityTier[] = ['preview_1k', 'production_2k']
    const allowed = new Set(['minimal', 'medium', 'high'])

    for (const tier of tiers) {
      for (const task of allTasks) {
        const level = resolveNb3ThinkingLevel(task, tier)
        expect(allowed.has(level)).toBe(true)
        expect(level).not.toBe('low')
      }
    }

    // Simple tasks use minimal in preview_1k, medium in production_2k
    expect(resolveNb3ThinkingLevel('prop_single', 'preview_1k')).toBe('minimal')
    expect(resolveNb3ThinkingLevel('prop_single', 'production_2k')).toBe('medium')
    expect(resolveNb3ThinkingLevel('quick_edit', 'preview_1k')).toBe('minimal')

    // Standard structured tasks use medium in preview_1k, high in production_2k
    expect(resolveNb3ThinkingLevel('character_master', 'preview_1k')).toBe('medium')
    expect(resolveNb3ThinkingLevel('character_master', 'production_2k')).toBe('high')
    expect(resolveNb3ThinkingLevel('scene_master', 'preview_1k')).toBe('medium')
    expect(resolveNb3ThinkingLevel('scene_master', 'production_2k')).toBe('high')

    // High spatial complexity tasks remain high across tiers; preview 7-slot benchmarks default to medium (high on 2K or explicit override)
    expect(resolveNb3ThinkingLevel('scene_decompose', 'preview_1k')).toBe('high')
    expect(resolveNb3ThinkingLevel('style_benchmark', 'preview_1k')).toBe('medium')
    expect(resolveNb3ThinkingLevel('style_benchmark', 'production_2k')).toBe('high')
    expect(resolveNb3ThinkingLevel('style_benchmark', 'preview_1k', 'high')).toBe('high')
    expect(resolveNb3ThinkingLevel('action_mocap_strip', 'preview_1k')).toBe('high')

    // SVG layering stays capped at medium even when user overrides default to high
    expect(resolveNb3ThinkingLevel('ui_svg_layering', 'preview_1k')).toBe('medium')
    expect(resolveNb3ThinkingLevel('ui_svg_layering', 'production_2k')).toBe('medium')
    expect(resolveNb3ThinkingLevel('ui_svg_layering', 'preview_1k', 'high')).toBe('medium')
  })

  it('upscalePixelArtIntegerNearest replicates every pixel identically with zero interpolation blur', () => {
    const src = makeTestPngDataUrl(4, 3, (x, y) => {
      if (x === 0 && y === 0) return [0, 0, 0, 0] // pure transparent
      if (x === 1 && y === 0) return [255, 40, 80, 255]
      if (x === 3 && y === 2) return [12, 220, 180, 128]
      return [30 + x * 20, 50 + y * 40, 200, 255]
    })

    const res2x = upscalePixelArtIntegerNearest({ imageDataUrl: src, scaleFactor: 2 })
    expect(res2x.beforeWidth).toBe(4)
    expect(res2x.beforeHeight).toBe(3)
    expect(res2x.afterWidth).toBe(8)
    expect(res2x.afterHeight).toBe(6)
    expect(res2x.mode).toBe('pixel_nearest')
    expect(res2x.estimatedCostUsd).toBe(0)

    const out2 = decodeDataUrlPng(res2x.imageDataUrl)
    expect(out2.width).toBe(8)
    expect(out2.height).toBe(6)

    // Verify 2x2 block of (0,0) stays pure transparent
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const o = (dy * 8 + dx) * 4
        expect([out2.data[o], out2.data[o + 1], out2.data[o + 2], out2.data[o + 3]]).toEqual([
          0, 0, 0, 0,
        ])
      }
    }
    // Verify 2x2 block of (1,0) stays exact [255,40,80,255]
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 2; dx < 4; dx++) {
        const o = (dy * 8 + dx) * 4
        expect([out2.data[o], out2.data[o + 1], out2.data[o + 2], out2.data[o + 3]]).toEqual([
          255, 40, 80, 255,
        ])
      }
    }

    // Verify 4x scale
    const res4x = upscalePixelArtIntegerNearest({ imageDataUrl: src, scaleFactor: 4 })
    expect(res4x.afterWidth).toBe(16)
    expect(res4x.afterHeight).toBe(12)
    const out4 = decodeDataUrlPng(res4x.imageDataUrl)
    const cornerO = (11 * 16 + 15) * 4
    expect([
      out4.data[cornerO],
      out4.data[cornerO + 1],
      out4.data[cornerO + 2],
      out4.data[cornerO + 3],
    ]).toEqual([12, 220, 180, 128])
  })

  it('upscalePixelArtIntegerNearest rejects upscales exceeding 8192px cap', () => {
    const big = makeTestPngDataUrl(2500, 16, () => [100, 100, 100, 255])
    expect(() =>
      upscalePixelArtIntegerNearest({ imageDataUrl: big, scaleFactor: 4 })
    ).toThrow(/8192/)
  })

  it('upscaleImageWithNanoBanana3 enforces pixel-art guardrail and handles $0 local nearest mode', async () => {
    const src = makeTestPngDataUrl(8, 8, () => [20, 200, 120, 255])

    // Local pixel_2x runs with zero API calls
    const local = await upscaleImageWithNanoBanana3({
      imageDataUrl: src,
      targetSize: 'pixel_2x',
      isPixelStyle: true,
    })
    expect(local.mode).toBe('pixel_nearest')
    expect(local.estimatedCostUsd).toBe(0)
    expect(local.afterWidth).toBe(16)

    // AI upscale on pixel art must be rejected before calling Gemini
    await expect(
      upscaleImageWithNanoBanana3({
        imageDataUrl: src,
        targetSize: '2K',
        isPixelStyle: true,
      })
    ).rejects.toThrow(/像素风/)

    await expect(
      upscaleImageWithNanoBanana3({
        imageDataUrl: src,
        targetSize: '8K',
        isPixelStyle: true,
      })
    ).rejects.toThrow(/像素风/)

    // Non-pixel < 1200px input requesting 8K must fail fast locally before calling Gemini
    await expect(
      upscaleImageWithNanoBanana3({
        imageDataUrl: src,
        targetSize: '8K',
        isPixelStyle: false,
      })
    ).rejects.toThrow(/1200px/)
  })

  it('generateUiAsset blocks svg_layering for pixel-art StylePacks and fallback pixel styles', async () => {
    await expect(
      generateUiAsset({
        category: 'panel',
        outputMode: 'svg_layering',
        prompt: '木质像素对话框',
        stylePack: makePixelStylePack(),
      })
    ).rejects.toThrow(/像素风/)

    await expect(
      generateUiAsset({
        category: 'button',
        outputMode: 'svg_layering',
        prompt: '复古按钮',
        fallbackStyle: 'snes_16bit',
      })
    ).rejects.toThrow(/像素风/)
  })

  it('cost estimators report accurate tiers for 512/1K/2K/4K/8K, pixel nearest, and svg_layering', () => {
    expect(estimateUpscaleUnitUsd('pixel_2x')).toBe(0)
    expect(estimateUpscaleUnitUsd('pixel_4x')).toBe(0)
    expect(estimateUpscaleUnitUsd('8K')).toBeGreaterThan(estimateUpscaleUnitUsd('4K'))
    expect(estimateUpscaleUnitUsd('4K')).toBeGreaterThan(estimateUpscaleUnitUsd('2K'))
    expect(estimateImageUnitUsd('512')).toBeLessThan(estimateImageUnitUsd('1K'))
    expect(estimateSvgLayeringUnitUsd('1K')).toBeGreaterThan(estimateImageUnitUsd('1K') * 10)
  })
})
