import { describe, expect, it } from 'vitest'
import { buildStyleArtBibleMarkdown, createStarterPixelHd2dTags } from '@shared/styleTagPresets'
import { DEFAULT_CHARACTER_CONFIG, DEFAULT_CHARACTER_PROCESS_CONFIG } from '../constants'
import {
  useCharacterEditorStore,
  type CharacterDraftSnapshot,
} from '../editorStore'

function makeSnapshot(characterId: string, pinnedActions = ['walk', 'idle', 'attack']): CharacterDraftSnapshot {
  return {
    characterId,
    name: `角色_${characterId}`,
    config: { ...DEFAULT_CHARACTER_CONFIG },
    processConfig: { ...DEFAULT_CHARACTER_PROCESS_CONFIG },
    bible: null,
    pinnedActions,
    actionFps: { walk: 8, idle: 6, attack: 10 },
    calibrations: { anchors: {}, actions: {} },
    actionOffsets: {},
  }
}

describe('editorStore cross-character action jump & Art Bible numbering', () => {
  it('preserves preferredAction when hydrating a different character from MotionCharacterTree', () => {
    useCharacterEditorStore.getState().reset()

    // Start on char A viewing walk
    useCharacterEditorStore.getState().hydrateFromSnapshot(makeSnapshot('char_a'), { force: true })
    expect(useCharacterEditorStore.getState().characterId).toBe('char_a')
    expect(useCharacterEditorStore.getState().activeAction).toBe('walk')

    // Click 'attack' under char B -> preferredAction preserves 'attack' instead of resetting to 'walk'
    useCharacterEditorStore.getState().hydrateFromSnapshot(makeSnapshot('char_b'), {
      force: true,
      preferredAction: 'attack',
    })
    expect(useCharacterEditorStore.getState().characterId).toBe('char_b')
    expect(useCharacterEditorStore.getState().activeAction).toBe('attack')

    // Switching to char C without preferredAction defaults cleanly to 'walk'
    useCharacterEditorStore.getState().hydrateFromSnapshot(makeSnapshot('char_c'), {
      force: true,
    })
    expect(useCharacterEditorStore.getState().characterId).toBe('char_c')
    expect(useCharacterEditorStore.getState().activeAction).toBe('walk')
  })

  it('numbers Art Direction Spec Markdown headings sequentially with or without categoryRuleOverrides', () => {
    const basePack = {
      version: 2 as const,
      id: 'style_md_test',
      name: '规范编号测试风格',
      status: 'draft' as const,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      techSpecs: {
        artRoute: 'pixel' as const,
        portraitRoute: 'hd_illustration' as const,
        perspective: 'rpg_classic' as const,
        defaultSpriteSize: 64 as const,
        tileUnitPx: 32,
        sourceRenderMode: 'native_pixel' as const,
      },
      tags: createStarterPixelHd2dTags(),
      excludedContentTags: [],
      benchmarks: {},
      lastAudit: null,
    }

    const mdWithoutRules = buildStyleArtBibleMarkdown(basePack)
    expect(mdWithoutRules).toContain('## 三、内容防抄黑名单')
    expect(mdWithoutRules).toContain('## 四、下游工坊能力契约')
    expect(mdWithoutRules).not.toContain('## 五、')

    const mdWithRules = buildStyleArtBibleMarkdown({
      ...basePack,
      categoryRuleOverrides: { ui: '金色雕花边框' },
    })
    expect(mdWithRules).toContain('## 四、分品类补充细则')
    expect(mdWithRules).toContain('## 五、下游工坊能力契约')
  })
})
