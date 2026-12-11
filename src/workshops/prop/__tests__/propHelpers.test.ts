import { describe, expect, it } from 'vitest'
import { getFirstAccessibleStep, nextStep, PROP_STEPS, resolveSteps } from '@shared/pipelines'
import type { ModularEquipmentPart, PropIconAsset } from '@shared/types'
import { formatErrorMessage } from '@/lib/format'
import { computeIconAtlasLayout, getRetinaPhysicalCssSize } from '@/lib/iconExport'
import {
  buildGodot4AtlasIconTres,
  buildGodot4IconAtlasTresFiles,
  buildGodot4VfxSpriteFramesTres,
  buildUnifiedIconEntries,
  clampDevicePixelRatio,
  formatPropSlotLabel,
  resolveRetinaSlotBitmapSize,
  slugifyPropSegment,
} from '../propHelpers'

function makeProp(overrides: Partial<PropIconAsset> = {}): PropIconAsset {
  const now = '2026-12-11T00:00:00.000Z'
  return {
    version: 1,
    id: 'prop_potion',
    name: '绯红生命药剂',
    category: 'inventory_icon',
    framing: 'transparent_emblem',
    rarityHint: 'rare',
    prompt: '红宝石生命药水瓶',
    stylePackId: 'style_1',
    perspective: 'topdown_34',
    isPixelStyle: false,
    file: 'base.png',
    imageUrl: '/api/assets/prop/prop_potion/v/v1/image.png?gameId=g1',
    variants: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

describe('propHelpers · L-013 Retina bitmap sizing', () => {
  it('guarantees physical bitmap pixels >= slotCss * dpr across 1x / 2x / 3x displays', () => {
    expect(resolveRetinaSlotBitmapSize(32, 1)).toBe(32)
    expect(resolveRetinaSlotBitmapSize(32, 2)).toBe(64)
    expect(resolveRetinaSlotBitmapSize(48, 2)).toBe(128)
    expect(resolveRetinaSlotBitmapSize(64, 1)).toBe(64)
    expect(resolveRetinaSlotBitmapSize(64, 2)).toBe(128)
    expect(resolveRetinaSlotBitmapSize(64, 3)).toBe(256)
  })

  it('pairs with getRetinaPhysicalCssSize for exact 1:1 physical pixel inspection', () => {
    expect(getRetinaPhysicalCssSize(128, 2)).toBe(64)
    expect(getRetinaPhysicalCssSize(64, 2)).toBe(32)
    expect(getRetinaPhysicalCssSize(32, 2)).toBe(16)
    expect(clampDevicePixelRatio(NaN)).toBe(1)
    expect(clampDevicePixelRatio(5)).toBe(3)
    expect(clampDevicePixelRatio(0.5)).toBe(1)
  })
})

describe('propHelpers · Unified cross-workshop icon pool', () => {
  it('merges props, variants, modular parts, and scene props while excluding vfx_sheet strips', () => {
    const potion = makeProp({
      id: 'prop_potion',
      variants: [
        {
          id: 'var_gold',
          label: '强化金',
          prompt: '金边强化',
          file: 'variants/var_gold.png',
          imageUrl: '/api/assets/prop/prop_potion/v/v2/image.png?gameId=g1',
          createdAt: '2026-12-11T00:01:00.000Z',
        },
      ],
    })
    const skill = makeProp({
      id: 'prop_slash',
      name: '炽焰弧光斩',
      category: 'skill_icon',
      framing: 'full_bleed',
      rarityHint: 'epic',
    })
    const vfx = makeProp({
      id: 'prop_vfx',
      name: '火球爆裂',
      category: 'vfx_sheet',
      frameCount: 6,
      sheetCols: 6,
      sheetRows: 1,
    })
    const part: ModularEquipmentPart = {
      version: 1,
      id: 'part_sword',
      name: '星辉长剑',
      slot: 'weapon_main',
      stylePackId: 'style_1',
      prompt: '长剑',
      imageFile: 'image.png',
      imageUrl: '/api/assets/modular_part/part_sword/v/v1/image.png?gameId=g1',
      createdAt: '2026-12-11T00:00:00.000Z',
      updatedAt: '2026-12-11T00:00:00.000Z',
    }

    const entries = buildUnifiedIconEntries({
      propsList: [potion, skill, vfx],
      modularParts: [part],
      sceneProps: [
        {
          sceneId: 'scene_1',
          sceneName: '古林',
          stylePackId: 'style_1',
          prop: {
            id: 'obj_lantern',
            name: '石灯笼',
            prompt: '石灯笼',
            file: 'obj.png',
            imageUrl: '/api/assets/scene/scene_1/v/v3/image.png?gameId=g1',
            createdAt: '2026-12-11T00:00:00.000Z',
          },
        },
      ],
      isPixelStyle: true,
    })

    expect(entries.map((e) => e.uid)).toEqual([
      'prop:prop_potion',
      'propvar:prop_potion:var_gold',
      'prop:prop_slash',
      'part:part_sword',
      'sceneprop:scene_1:obj_lantern',
    ])
    expect(entries.find((e) => e.uid === 'prop:prop_slash')?.fullBleed).toBe(true)
    expect(entries.find((e) => e.uid === 'part:part_sword')?.pixelCrisp).toBe(true)
    expect(entries.some((e) => e.propId === 'prop_vfx')).toBe(false)
  })
})

describe('propHelpers · Slot labels & Godot 4 .tres builders', () => {
  it('formats base, reference, and variant slot labels clearly', () => {
    expect(formatPropSlotLabel('base')).toBe('主图（默认态）')
    expect(formatPropSlotLabel('reference')).toBe('设计参考图')
    expect(formatPropSlotLabel('variant:v_open', { v_open: '打开态' })).toBe('变体 · 打开态')
    expect(formatPropSlotLabel('variant:v_raw')).toBe('变体 · v_raw')
  })

  it('builds valid Godot 4 AtlasTexture .tres files for every icon in a packed atlas', () => {
    const layout = computeIconAtlasLayout(['potion', 'sword'], 64, 2)
    const files = buildGodot4IconAtlasTresFiles('icons_atlas_64px.png', layout, 64)
    expect(files).toHaveLength(2)
    expect(files[0].relativePath).toBe('godot_tres_64px/potion.tres')
    expect(files[0].content).toContain('[gd_resource type="AtlasTexture"')
    expect(files[0].content).toContain('path="res://icons_atlas_64px.png"')
    expect(files[0].content).toContain('region = Rect2(2, 2, 64, 64)')

    const single = buildGodot4AtlasIconTres({
      atlasPngFilename: 'icon.png',
      x: 0,
      y: 0,
      w: 128,
      h: 128,
    })
    expect(single).toContain('region = Rect2(0, 0, 128, 128)')
  })

  it('builds valid Godot 4 SpriteFrames .tres for soft-alpha VFX strips', () => {
    const tres = buildGodot4VfxSpriteFramesTres({
      pngFilename: 'fire_vfx_6f.png',
      cols: 6,
      rows: 1,
      frameCount: 6,
      fps: 12,
      frameWidth: 128,
      frameHeight: 128,
    })
    expect(tres).toContain('[gd_resource type="SpriteFrames" load_steps=8 format=3]')
    expect(tres).toContain('path="res://fire_vfx_6f.png"')
    expect(tres).toContain('region = Rect2(640, 0, 128, 128)')
    expect(tres).toContain('"speed": 12.0')
  })

  it('sanitizes slugs and formats errors cleanly', () => {
    expect(slugifyPropSegment('  My Sword! #1 ')).toBe('my_sword_1')
    expect(slugifyPropSegment('!!!', 'fallback')).toBe('fallback')
    expect(formatErrorMessage(new Error('网络错误'))).toBe('网络错误')
    expect(formatErrorMessage('')).toBe('操作失败')
  })

  it('clamps VFX SpriteFrames rows/frameCount and handles multi-row grids', () => {
    const tres = buildGodot4VfxSpriteFramesTres({
      pngFilename: 'spark_grid.png',
      cols: 4,
      rows: 2,
      frameCount: 6,
      fps: 15,
      frameWidth: 64,
      frameHeight: 64,
    })
    expect(tres).toContain('load_steps=8')
    expect(tres).toContain('region = Rect2(0, 64, 64, 64)')
    expect(tres).toContain('region = Rect2(64, 64, 64, 64)')
    expect(tres).not.toContain('AtlasTexture_f6')
  })

  it('locks inspect and export steps in PROP_STEPS until create has an asset', () => {
    const emptySteps = resolveSteps(PROP_STEPS, { hasProps: false })
    expect(emptySteps.map((s) => s.state)).toEqual(['ready', 'locked', 'locked'])
    expect(getFirstAccessibleStep(emptySteps)?.id).toBe('create')

    const readySteps = resolveSteps(PROP_STEPS, { hasProps: true, hasInspected: false })
    expect(readySteps.map((s) => s.state)).toEqual(['done', 'ready', 'ready'])
    expect(nextStep(readySteps, 'create')?.id).toBe('inspect')
    expect(nextStep(readySteps, 'inspect')?.id).toBe('export')
  })
})
