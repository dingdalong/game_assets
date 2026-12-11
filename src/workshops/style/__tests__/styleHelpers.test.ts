import { describe, expect, it } from 'vitest'
import {
  buildStyleBibleFromFusion,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_STYLE_FUSION,
  DEFAULT_STYLE_TECH_SPECS,
  type StylePack,
} from '@shared/types'
import {
  applyBibleFieldPatch,
  applyBlacklistTagAdd,
  applyBlacklistTagRemove,
  applyCapabilitiesPatch,
  applyFusionAndTechPatch,
  buildRevertedOverrides,
  computeRetinaPhysicalCssPx,
  countPackOverrides,
  formatStyleVersionSlotLabel,
  orderStylePacksAsTree,
} from '../styleHelpers'

function makeTestPack(overrides: Partial<StylePack> = {}): StylePack {
  const fusion = { ...DEFAULT_STYLE_FUSION, ...(overrides.fusion || {}) }
  const techSpecs = { ...DEFAULT_STYLE_TECH_SPECS, ...(overrides.techSpecs || {}) }
  return {
    version: 1,
    id: 'style_root',
    name: '奇幻基准',
    status: 'draft',
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    fusion,
    techSpecs,
    bible: buildStyleBibleFromFusion(fusion, techSpecs),
    capabilities: { ...DEFAULT_HD_STYLE_CAPABILITIES },
    benchmarks: {},
    lastAudit: null,
    ...overrides,
  }
}

describe('styleHelpers', () => {
  it('orders style packs as a cycle-safe inheritance tree', () => {
    const items = [
      { id: 'child_a1', parentStylePackId: 'root_a' },
      { id: 'grandchild', parentStylePackId: 'child_a1' },
      { id: 'root_b', parentStylePackId: null },
      { id: 'root_a', parentStylePackId: null },
      { id: 'orphan', parentStylePackId: 'missing_parent' },
    ]
    const ordered = orderStylePacksAsTree(items)
    expect(ordered.map((x) => `${x.pack.id}:${x.depth}`)).toEqual([
      'root_b:0',
      'root_a:0',
      'child_a1:1',
      'grandchild:2',
      'orphan:0',
    ])

    // Cycle safety
    const cyclic = [
      { id: 'a', parentStylePackId: 'b' },
      { id: 'b', parentStylePackId: 'a' },
    ]
    const cyclicOrdered = orderStylePacksAsTree(cyclic)
    expect(cyclicOrdered.map((x) => x.pack.id).sort()).toEqual(['a', 'b'])
  })

  it('enforces chassis lock on artRoute and perspective when referenced or derived', () => {
    const unlocked = makeTestPack()
    const switched = applyFusionAndTechPatch(
      unlocked,
      { artRoute: 'pixel' },
      { perspective: 'isometric' }
    )
    expect(switched.fusion.artRoute).toBe('pixel')
    expect(switched.fusion.primaryMedium).toBe('pixel_hd2d')
    expect(switched.techSpecs.perspective).toBe('isometric')
    expect(switched.techSpecs.defaultSpriteSize).toBe(96)

    const referenced = makeTestPack({
      referencedGames: [{ id: 'game_1', name: '星辉物语' }],
    })
    const blocked = applyFusionAndTechPatch(
      referenced,
      { artRoute: 'pixel', mood: 'dark_grim' },
      { perspective: 'isometric', tileUnitPx: 128 }
    )
    expect(blocked.fusion.artRoute).toBe('hd_2d')
    expect(blocked.techSpecs.perspective).toBe('topdown_34')
    expect(blocked.fusion.mood).toBe('dark_grim')
    expect(blocked.techSpecs.tileUnitPx).toBe(128)
  })

  it('records sparse overrides on derived style packs and reverts individual sections cleanly', () => {
    const derived = makeTestPack({
      id: 'style_child',
      parentStylePackId: 'style_root',
      overrides: {},
    })

    const withMood = applyFusionAndTechPatch(derived, { mood: 'dark_grim' })
    expect(withMood.overrides?.fusion).toEqual({ mood: 'dark_grim' })
    expect(withMood.overrides?.bible?.colorDiscipline).toBeTruthy()
    expect(withMood.overrides?.bible?.worldMotifs).toBeUndefined()

    const withBlacklist = applyBlacklistTagAdd(withMood, '红色披风')
    expect(withBlacklist.bible.excludedContentTags).toEqual(['红色披风'])
    expect(withBlacklist.overrides?.bible?.excludedContentTags).toEqual(['红色披风'])
    expect(countPackOverrides(withBlacklist.overrides)).toBeGreaterThan(2)

    const withManualBible = applyBibleFieldPatch(withBlacklist, 'renderingCraft', '自定义笔触')
    expect(withManualBible.overrides?.bible?.renderingCraft).toBe('自定义笔触')

    // Reverting bible preserves excludedContentTags
    const revertedBible = buildRevertedOverrides(withManualBible, 'bible')
    expect(revertedBible.bible).toEqual({ excludedContentTags: ['红色披风'] })

    // Reverting mood_lighting removes mood + colorDiscipline
    const revertedMood = buildRevertedOverrides(withBlacklist, 'mood_lighting')
    expect(revertedMood.fusion).toBeUndefined()
    expect(revertedMood.bible).toEqual({ excludedContentTags: ['红色披风'] })

    const removedTag = applyBlacklistTagRemove(withBlacklist, '红色披风')
    expect(removedTag.bible.excludedContentTags).toEqual([])
  })

  it('clamps defaultSpriteSize when allowedSpriteSizes narrows and preserves sparse capability overrides', () => {
    const derived = makeTestPack({
      id: 'style_child',
      parentStylePackId: 'style_root',
      overrides: {},
    })
    const narrowed = applyCapabilitiesPatch(derived, { allowedSpriteSizes: [128] })
    expect(narrowed.techSpecs.defaultSpriteSize).toBe(128)
    expect(narrowed.overrides?.capabilities?.allowedSpriteSizes).toEqual([128])
    expect(narrowed.overrides?.techSpecs?.defaultSpriteSize).toBe(128)
  })

  it('formats benchmark & reference version slot labels and computes Retina physical CSS px', () => {
    expect(formatStyleVersionSlotLabel('benchmark:neutral_char')).toBe('试样 · 中立标杆角色')
    expect(formatStyleVersionSlotLabel('benchmark:scene_tile')).toBe('试样 · 无缝场景地砖')
    expect(formatStyleVersionSlotLabel('benchmark:prop_item')).toBe('试样 · 道具与拾取物')
    expect(formatStyleVersionSlotLabel('benchmark:ui_frame')).toBe('试样 · UI 弹窗边框')
    expect(formatStyleVersionSlotLabel('reference:ref_01')).toBe('参考图 · ref_01')

    expect(computeRetinaPhysicalCssPx(1024, 2)).toBe(512)
    expect(computeRetinaPhysicalCssPx(128, 2)).toBe(64)
    expect(computeRetinaPhysicalCssPx(64, 1)).toBe(64)
  })
})
