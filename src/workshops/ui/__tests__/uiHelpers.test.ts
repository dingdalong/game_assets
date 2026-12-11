import { describe, expect, it } from 'vitest'
import { adaptUiReadabilityAudit } from '@/components/AuditBanner'
import {
  buildSingleAssetGodotTres,
  buildSingleUiCssSnippet,
  buildUiKitCssVariables,
  buildUnitySpriteMeta,
  computeNineSliceDragMargin,
  formatUiSlotLabel,
  getUiModeCostSummary,
  resolveUiAssetProgress,
  toCssVarSlug,
} from '../uiHelpers'

describe('UI Workshop helpers', () => {
  it('computes raster vs svg_layering cost difference accurately', () => {
    const raster1k = getUiModeCostSummary('png_rgba', '1K')
    const svg1k = getUiModeCostSummary('svg_layering', '1K')

    expect(raster1k.isHighCostSvg).toBe(false)
    expect(svg1k.isHighCostSvg).toBe(true)
    expect(svg1k.activeUsd).toBeGreaterThan(raster1k.activeUsd * 10)
    expect(svg1k.ratio).toBeGreaterThanOrEqual(10)
    expect(raster1k.activeUsd).toBe(raster1k.rasterUsd)
    expect(svg1k.activeUsd).toBe(svg1k.svgUsd)
  })

  it('clamps interactive 9-slice drag guides and prevents opposite edges from crossing', () => {
    const base = { left: 0.22, right: 0.22, top: 0.24, bottom: 0.24 }

    const movedLeft = computeNineSliceDragMargin({
      edge: 'left',
      pointerClientCoord: 160,
      rectStart: 100,
      rectSize: 200,
      current: base,
    })
    expect(movedLeft.left).toBe(0.3)
    expect(movedLeft.right).toBe(0.22)

    // Pushing right guide past max limit (0.44) clamps safely
    const clampedRight = computeNineSliceDragMargin({
      edge: 'right',
      pointerClientCoord: 100,
      rectStart: 100,
      rectSize: 200,
      current: base,
    })
    expect(clampedRight.right).toBe(0.44)

    // Minimum floor 0.04
    const minTop = computeNineSliceDragMargin({
      edge: 'top',
      pointerClientCoord: 90,
      rectStart: 100,
      rectSize: 200,
      current: base,
    })
    expect(minTop.top).toBe(0.04)
  })

  it('generates deterministic Unity .meta with spriteBorder LBRT and pixel filterMode', () => {
    const pixelMeta = buildUnitySpriteMeta({
      assetId: 'panel_royal',
      pixelMargins: { left: 48, right: 48, top: 36, bottom: 36 },
      isPixelStyle: true,
    })
    const pixelMetaAgain = buildUnitySpriteMeta({
      assetId: 'panel_royal',
      pixelMargins: { left: 48, right: 48, top: 36, bottom: 36 },
      isPixelStyle: true,
    })
    expect(pixelMeta).toBe(pixelMetaAgain)
    expect(pixelMeta).toContain('spriteBorder: {x: 48, y: 36, z: 48, w: 36}')
    expect(pixelMeta).toContain('filterMode: 0')

    const hdMeta = buildUnitySpriteMeta({
      assetId: 'panel_royal',
      pixelMargins: { left: 48, right: 48, top: 36, bottom: 36 },
      isPixelStyle: false,
    })
    expect(hdMeta).toContain('filterMode: 1')
  })

  it('generates CSS custom properties & border-image rules for single and batch UI kits', () => {
    const singleCss = buildSingleUiCssSnippet({
      asset: { id: 'dialog_panel_01', name: '圣殿对话框', category: 'panel', isPixelStyle: true },
      textureFile: 'dialog_panel_01.png',
      pixelMargins: { top: 40, right: 44, bottom: 40, left: 44 },
    })
    expect(singleCss).toContain('--pf-ui-dialog-panel-01-slice: 40 44 40 44 fill;')
    expect(singleCss).toContain('image-rendering: pixelated;')

    const kitCss = buildUiKitCssVariables([
      {
        asset: { id: 'btn_cta', name: '确认按钮', category: 'button', isPixelStyle: false },
        textureFile: 'ui/btn_cta.png',
        pixelMargins: { top: 18, right: 32, bottom: 18, left: 32 },
      },
    ])
    expect(kitCss).toContain(':root {')
    expect(kitCss).toContain('--pf-ui-btn-cta-image: url(\'./ui/btn_cta.png\');')
    expect(kitCss).toContain('.pf-ui-btn-cta {')
    expect(kitCss).not.toContain('image-rendering: pixelated;')
  })

  it('builds single-asset Godot 4 StyleBoxTexture .tres and resolves progress & audit adapters', () => {
    const tres = buildSingleAssetGodotTres(
      {
        version: 1,
        id: 'bar_hp',
        name: '骑士血条',
        category: 'bar_frame',
        outputMode: 'png_rgba',
        aspectRatio: '4:1',
        prompt: '骑士血条框',
        stylePackId: null,
        isPixelStyle: false,
        file: 'image.png',
        sliceMargins: { left: 0.14, right: 0.14, top: 0.24, bottom: 0.24 },
        createdAt: '2026-12-11T00:00:00Z',
        updatedAt: '2026-12-11T00:00:00Z',
      },
      512
    )
    expect(tres).toContain('type="StyleBoxTexture"')
    expect(tres).toContain('res://ui/bar_hp.png')
    expect(tres).toContain('texture_margin_left = 72.0')

    expect(formatUiSlotLabel('base')).toBe('UI 主图')
    expect(toCssVarSlug('UI Panel #1!')).toBe('ui-panel-1')
    expect(resolveUiAssetProgress({ imageUrl: undefined, lastAudit: null })).toEqual({
      hasAssets: false,
      hasPreviewed: false,
      hasExported: false,
    })

    const adapted = adaptUiReadabilityAudit({
      orthographicFlatnessScore: 95,
      textContrastScore: 92,
      nineSliceReadinessScore: 90,
      styleCohesionScore: 94,
      passed: true,
      summary: '正视平面干净，适合 9-Slice 拉伸。',
      suggestions: [],
    })
    expect(adapted.verdict).toBe('pass')
    expect(adapted.score).toBe(93)
    expect(adapted.metrics).toHaveLength(4)
  })
})
