import { describe, expect, it } from 'vitest'
import { createStarterHdAnimeTags } from '@shared/styleTagPresets'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_STYLE_TECH_SPECS,
  type StyleIterationRound,
  type StylePack,
} from '@shared/types'
import {
  applyBlacklistTagAdd,
  applyBlacklistTagRemove,
  applyCapabilitiesPatch,
  applyTagAdd,
  applyTagRemove,
  applyTagToggleLock,
  applyTagUpdate,
  applyTechSpecsPatch,
  buildRevertedOverrides,
  computeRetinaPhysicalCssPx,
  countPackOverrides,
  createCustomStyleTag,
  findBestIterationRound,
  formatAutoLoopRulesSummary,
  formatStyleVersionSlotLabel,
  isPixelBenchmarkSlot,
  orderStylePacksAsTree,
  parseNullableNumberInput,
  pickDefaultStyleCategory,
} from '../styleHelpers'

function makeTestPack(overrides: Partial<StylePack> = {}): StylePack {
  const techSpecs = { ...DEFAULT_STYLE_TECH_SPECS, ...(overrides.techSpecs || {}) }
  return {
    version: 2,
    id: 'style_root',
    name: '奇幻基准',
    status: 'draft',
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    techSpecs,
    tags: createStarterHdAnimeTags(),
    excludedContentTags: [],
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
    const switched = applyTechSpecsPatch(unlocked, {
      artRoute: 'pixel',
      portraitRoute: 'hd_illustration',
      perspective: 'isometric',
    })
    expect(switched.techSpecs.artRoute).toBe('pixel')
    expect(switched.techSpecs.portraitRoute).toBe('hd_illustration')
    expect(switched.techSpecs.perspective).toBe('isometric')
    expect(switched.techSpecs.defaultSpriteSize).toBe(96)
    expect(isPixelBenchmarkSlot(switched, 'neutral_char')).toBe(true)
    expect(isPixelBenchmarkSlot(switched, 'portrait')).toBe(false)

    const referenced = makeTestPack({
      referencedGames: [{ id: 'game_1', name: '星辉物语' }],
    })
    const blocked = applyTechSpecsPatch(referenced, {
      artRoute: 'pixel',
      perspective: 'isometric',
      tileUnitPx: 128,
    })
    expect(blocked.techSpecs.artRoute).toBe('hd_2d')
    expect(blocked.techSpecs.perspective).toBe('topdown_34')
    expect(blocked.techSpecs.tileUnitPx).toBe(128)
  })

  it('adds, edits, locks, and protects tags from deletion when locked', () => {
    const pack = makeTestPack({ tags: [] })
    const custom = createCustomStyleTag({
      id: 'tag_custom_1',
      dimension: 'linework',
      label: '细墨外描边',
      promptEn: 'fine dark ink outline',
      strength: 'dominant',
    })!
    const withTag = applyTagAdd(pack, custom)
    expect(withTag.tags).toHaveLength(1)

    const updated = applyTagUpdate(withTag, 'tag_custom_1', {
      strength: 'subtle',
      categories: ['portrait', 'character'],
    })
    expect(updated.tags[0].strength).toBe('subtle')
    expect(updated.tags[0].categories).toEqual(['portrait', 'character'])

    const locked = applyTagToggleLock(updated, 'tag_custom_1')
    expect(locked.tags[0].locked).toBe(true)

    // Locked tags cannot be removed until unlocked
    const attemptRemove = applyTagRemove(locked, 'tag_custom_1')
    expect(attemptRemove.tags).toHaveLength(1)

    const unlocked = applyTagToggleLock(locked, 'tag_custom_1')
    const removed = applyTagRemove(unlocked, 'tag_custom_1')
    expect(removed.tags).toHaveLength(0)
  })

  it('records sparse overrides on derived style packs and reverts individual sections cleanly', () => {
    const derived = makeTestPack({
      id: 'style_child',
      parentStylePackId: 'style_root',
      overrides: {
        tags: {
          removedIds: ['hd_mood_1'],
        },
      },
    })

    const withTech = applyTechSpecsPatch(derived, { tileUnitPx: 128 })
    expect(withTech.overrides?.techSpecs?.tileUnitPx).toBe(128)

    const withBlacklist = applyBlacklistTagAdd(withTech, '红色披风')
    expect(withBlacklist.excludedContentTags).toEqual(['红色披风'])
    expect(withBlacklist.overrides?.excludedContentTags).toEqual(['红色披风'])
    expect(countPackOverrides(withBlacklist.overrides)).toBe(3)

    // Reverting tags preserves blacklist & techSpecs overrides
    const revertedTags = buildRevertedOverrides(withBlacklist, 'tags')
    expect(revertedTags.tags).toBeUndefined()
    expect(revertedTags.excludedContentTags).toEqual(['红色披风'])
    expect(revertedTags.techSpecs?.tileUnitPx).toBe(128)

    // Reverting blacklist removes excludedContentTags only
    const revertedBlacklist = buildRevertedOverrides(withBlacklist, 'blacklist')
    expect(revertedBlacklist.excludedContentTags).toBeUndefined()
    expect(revertedBlacklist.tags?.removedIds).toEqual(['hd_mood_1'])

    const removedTag = applyBlacklistTagRemove(withBlacklist, '红色披风')
    expect(removedTag.excludedContentTags).toEqual([])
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

  it('formats 7-slot benchmark, iteration, and reference labels and computes Retina physical CSS px', () => {
    expect(formatStyleVersionSlotLabel('benchmark:portrait')).toBe('试样 · 角色立绘样板')
    expect(formatStyleVersionSlotLabel('benchmark:neutral_char')).toBe('试样 · 小人 · 中立标杆')
    expect(formatStyleVersionSlotLabel('benchmark:contrast_char')).toBe('试样 · 小人 · 反差防抄')
    expect(formatStyleVersionSlotLabel('benchmark:scene_tile')).toBe('试样 · 场景无缝地砖')
    expect(formatStyleVersionSlotLabel('benchmark:prop_item')).toBe('试样 · 场景道具样本')
    expect(formatStyleVersionSlotLabel('benchmark:icon_item')).toBe('试样 · 背包与技能图标')
    expect(formatStyleVersionSlotLabel('benchmark:ui_frame')).toBe('试样 · UI 弹窗边框')
    expect(formatStyleVersionSlotLabel('reference:ref_01')).toBe('参考图 · ref_01')
    expect(formatStyleVersionSlotLabel('iteration:r2_abc_scene_a')).toBe('打磨样本 · 第 2 轮 · 场景')

    expect(computeRetinaPhysicalCssPx(1024, 2)).toBe(512)
    expect(computeRetinaPhysicalCssPx(128, 2)).toBe(64)
    expect(computeRetinaPhysicalCssPx(64, 1)).toBe(64)
  })

  it('parses nullable numeric Auto inputs without artificial upper caps and rejects malformed values', () => {
    expect(parseNullableNumberInput('', { min: 1, integer: true, label: '最大轮次' })).toEqual({
      ok: true,
      value: null,
    })
    expect(parseNullableNumberInput('   ', { min: 0.05, decimals: 2, label: '预算上限' })).toEqual({
      ok: true,
      value: null,
    })
    expect(parseNullableNumberInput('0.2', { min: 0.05, decimals: 2, label: '预算上限' })).toEqual({
      ok: true,
      value: 0.2,
    })
    expect(parseNullableNumberInput('250', { min: 1, integer: true, label: '最大轮次' })).toEqual({
      ok: true,
      value: 250,
    })
    expect(parseNullableNumberInput('500.556', { min: 0.05, decimals: 2, label: '预算上限' })).toEqual({
      ok: true,
      value: 500.56,
    })

    expect(parseNullableNumberInput('0.01', { min: 0.05, decimals: 2, label: '预算上限' }).ok).toBe(
      false
    )
    expect(parseNullableNumberInput('3.5', { min: 1, integer: true, label: '最大轮次' }).ok).toBe(
      false
    )
    expect(
      parseNullableNumberInput('105', { min: 1, max: 100, integer: true, label: '目标分' }).ok
    ).toBe(false)
    expect(parseNullableNumberInput('abc', { min: 1, integer: true, label: '最大轮次' }).ok).toBe(
      false
    )
  })

  it('picks the best historical iteration round and formats Auto rules summaries clearly', () => {
    const mkRound = (
      roundNumber: number,
      overallScore: number,
      csdAvgScore: number | null = null
    ): StyleIterationRound => ({
      id: `auto_r${roundNumber}`,
      roundNumber,
      createdAt: '2026-12-12T00:00:00.000Z',
      categories: ['character'],
      tagsSnapshot: [],
      excludedContentSnapshot: [],
      samples: [],
      overallScore,
      dimensionScores: [],
      summary: '',
      suggestions: [],
      csdAvgScore,
      costUsd: 0.1,
    })

    expect(findBestIterationRound([])).toBeNull()
    const sampleRounds = [
      mkRound(1, 78, 70),
      mkRound(2, 86, 75),
      mkRound(3, 86, 81),
      mkRound(4, 83, 84),
    ]
    expect(findBestIterationRound(sampleRounds)?.id).toBe('auto_r3')
    expect(findBestIterationRound(sampleRounds, { preferCsd: true })?.id).toBe('auto_r4')

    expect(pickDefaultStyleCategory([])).toBe('character')
    expect(
      pickDefaultStyleCategory([
        { category: 'auto' },
        { category: 'scene' },
        { category: 'ui' },
        { category: 'scene' },
      ])
    ).toBe('scene')

    const summary = formatAutoLoopRulesSummary(
      {
        categories: [],
        targetOverallScore: null,
        targetCsdScore: 80,
        maxRounds: null,
        maxBudgetUsd: null,
        maxStaleRounds: 3,
        autoExtractFirst: true,
        autoRunBenchmark: true,
        benchmarkMode: 'full_7_panel',
      },
      { autoCategoryHint: true }
    )
    expect(summary).toContain('反推参考图 → 循环打磨(自动识别品类) → 7槽试样体检')
    expect(summary).toContain('Gemini 不限')
    expect(summary).toContain('CSD ≥80')
    expect(summary).toContain('轮次不限')
    expect(summary).toContain('预算不限')
    expect(summary).toContain('连续 3 轮无提升早停')
  })
})
