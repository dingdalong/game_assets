import { describe, expect, it } from 'vitest'
import { DEFAULT_COLOR_GRADE_CONFIG, type BundleManifestEntry } from '@shared/types'
import { resolveSyncUploadContentType } from '@/app/syncExportClient'
import {
  buildBundleAssetDeepLink,
  buildBundleAssetKey,
  buildBundleUpscaleLockPath,
  computeBundleProgress,
  evaluateUpscaleTargetState,
  formatResolutionBadge,
  formatResolutionTier,
  L024_UPSCALE_8K_BLOCKED_REASON,
  L024_UPSCALE_8K_MIN_DIM,
  mapManifestEntryToBundleAssetItem,
  resolveBundlePipelineSteps,
  searchAndFilterBundleAssets,
  slugifyBundleName,
  type BundleAssetItem,
} from '../bundleHelpers'

describe('bundleHelpers', () => {
  describe('L-024 8K upscale <=4x source dimension gate', () => {
    it('blocks 8K upscale with explicit <=4x guidance when max(w, h) < 1200px', () => {
      const eval1k = evaluateUpscaleTargetState(1024, 1024, '8K')
      expect(eval1k.disabled).toBe(true)
      expect(eval1k.blockedByL024).toBe(true)
      expect(eval1k.alreadySatisfied).toBe(false)
      expect(eval1k.reason).toBe(L024_UPSCALE_8K_BLOCKED_REASON)
      expect(eval1k.shortLabel).toBe('8K 需≥2K')

      const evalEdgeBelow = evaluateUpscaleTargetState(1199, 900, '8K')
      expect(evalEdgeBelow.disabled).toBe(true)
      expect(evalEdgeBelow.blockedByL024).toBe(true)

      const evalUnknown = evaluateUpscaleTargetState(0, 0, '8K')
      expect(evalUnknown.disabled).toBe(true)
      expect(evalUnknown.blockedByL024).toBe(true)
    })

    it('allows 8K upscale once source long edge reaches >= 1200px (e.g. 2K or 4K)', () => {
      const evalAtThreshold = evaluateUpscaleTargetState(L024_UPSCALE_8K_MIN_DIM, 800, '8K')
      expect(evalAtThreshold.disabled).toBe(false)
      expect(evalAtThreshold.blockedByL024).toBe(false)

      const eval2k = evaluateUpscaleTargetState(2048, 2048, '8K')
      expect(eval2k.disabled).toBe(false)
      expect(eval2k.blockedByL024).toBe(false)
      expect(eval2k.shortLabel).toContain('8K')

      const eval4k = evaluateUpscaleTargetState(4096, 4096, '8K')
      expect(eval4k.disabled).toBe(false)
      expect(eval4k.blockedByL024).toBe(false)
    })

    it('marks 2K / 4K / 8K alreadySatisfied appropriately and enforces apiKeyMissing & pixel caps', () => {
      expect(evaluateUpscaleTargetState(1024, 1024, '2K').disabled).toBe(false)
      expect(evaluateUpscaleTargetState(2048, 2048, '2K').alreadySatisfied).toBe(true)
      expect(evaluateUpscaleTargetState(2048, 2048, '2K').disabled).toBe(true)
      expect(evaluateUpscaleTargetState(4096, 4096, '4K').alreadySatisfied).toBe(true)
      expect(evaluateUpscaleTargetState(8192, 8192, '8K').alreadySatisfied).toBe(true)
      expect(evaluateUpscaleTargetState(8192, 8192, '8K').blockedByL024).toBe(false)

      const noKeyEval = evaluateUpscaleTargetState(1024, 1024, '2K', { apiKeyMissing: true })
      expect(noKeyEval.disabled).toBe(true)
      expect(noKeyEval.reason).toContain('API Key')

      const px2 = evaluateUpscaleTargetState(512, 512, 'pixel_2x')
      expect(px2.disabled).toBe(false)
      expect(px2.estimatedCostUsd).toBe(0)

      const px4Overflow = evaluateUpscaleTargetState(2500, 2500, 'pixel_4x')
      expect(px4Overflow.disabled).toBe(true)
      expect(px4Overflow.reason).toContain('8192px')
    })
  })

  describe('resolution formatting, asset keys, lock paths & deep links', () => {
    it('formats resolution badges and tiers cleanly', () => {
      expect(formatResolutionBadge(0, 0)).toBe('未知尺寸')
      expect(formatResolutionBadge(1024, 1024)).toBe('1024×1024 · 1K')
      expect(formatResolutionBadge(2048, 1152)).toBe('2048×1152 · 2K')
      expect(formatResolutionBadge(4096, 4096)).toBe('4096×4096 · 4K')
      expect(formatResolutionBadge(8192, 8192)).toBe('8192×8192 · 8K')
      expect(formatResolutionTier(2048, 2048)).toBe('2K')
    })

    it('builds deterministic asset keys and hierarchical lock paths', () => {
      expect(buildBundleAssetKey({ kind: 'character', id: 'hero_1', slot: 'master' })).toBe(
        'character:hero_1:master'
      )
      expect(buildBundleAssetKey({ kind: 'ui', id: 'panel_1' })).toBe('ui:panel_1')
      expect(buildBundleUpscaleLockPath({ kind: 'character', id: 'hero_1', slot: 'master' })).toBe(
        'character:hero_1/master'
      )
      expect(
        buildBundleUpscaleLockPath({ kind: 'character', id: 'hero_1', slot: 'portrait:full_body' })
      ).toBe('character:hero_1/portrait/full_body')
      expect(
        buildBundleUpscaleLockPath({ kind: 'modular', id: 'body_1', slot: 'image' }, 'body')
      ).toBe('modular:body:body_1/image')
      expect(
        buildBundleUpscaleLockPath({ kind: 'scene', id: 'sc_1', slot: 'object:pillar' })
      ).toBe('scene:sc_1/objects/pillar')
      expect(
        buildBundleUpscaleLockPath({ kind: 'prop', id: 'sword_1', slot: 'variant:gold' })
      ).toBe('prop:sword_1/variants/gold')
      expect(buildBundleUpscaleLockPath({ kind: 'prop', id: 'sword_1' })).toBe('prop:sword_1')
    })

    it('generates workshop deep links for all 5 categories', () => {
      expect(buildBundleAssetDeepLink('g1', 'character', 'hero_1', 'master')).toBe(
        '/g/g1/character/hero_1/master'
      )
      expect(buildBundleAssetDeepLink('g1', 'character', 'hero_1', 'portrait:full_body')).toBe(
        '/g/g1/character/hero_1/portrait'
      )
      expect(buildBundleAssetDeepLink('g1', 'character', 'hero_1', 'anchor:E')).toBe(
        '/g/g1/motion/hero_1/anchors'
      )
      expect(buildBundleAssetDeepLink('g1', 'character', 'hero_1', 'action:walk:S')).toBe(
        '/g/g1/motion/hero_1/actions'
      )
      expect(buildBundleAssetDeepLink('g1', 'modular', 'body_1')).toBe('/g/g1/modular/body_1')
      expect(buildBundleAssetDeepLink('g1', 'scene', 'sc_1', 'layer:bg')).toBe(
        '/g/g1/scene/sc_1/layers'
      )
      expect(buildBundleAssetDeepLink('g1', 'prop', 'p_1')).toBe('/g/g1/prop/p_1/create')
      expect(buildBundleAssetDeepLink('g1', 'ui', 'u_1')).toBe('/g/g1/ui/u_1/create')
      expect(buildBundleAssetDeepLink('g1', 'prop')).toBe('/g/g1/prop')
    })
  })

  describe('filtering, pipeline progress & slugify', () => {
    const sampleItems: BundleAssetItem[] = [
      {
        key: 'character:c1:master',
        ref: { kind: 'character', id: 'c1', slot: 'master' },
        workshop: 'character',
        name: '星辰骑士',
        categoryLabel: '角色定妆',
        imageUrl: '/api/assets/character/c1/v/v1/image.png',
        width: 1024,
        height: 1024,
        hasAlphaBorder: true,
        versionCount: 2,
        canRestorePrevious: true,
        canRename: true,
        canUpscale: true,
        upstreamRefs: [],
        downstreamRefs: [],
        updatedAt: '2026-12-11T00:00:00Z',
      },
      {
        key: 'scene:s1:master',
        ref: { kind: 'scene', id: 's1', slot: 'master' },
        workshop: 'scene',
        name: '圣殿废墟',
        categoryLabel: '主场景',
        imageUrl: '/api/assets/scene/s1/v/v1/image.png',
        width: 2048,
        height: 1152,
        hasAlphaBorder: false,
        versionCount: 1,
        canRestorePrevious: false,
        canRename: true,
        canUpscale: true,
        upstreamRefs: [],
        downstreamRefs: [],
        updatedAt: '2026-12-11T00:00:00Z',
      },
    ]

    it('filters by workshop category and keyword', () => {
      expect(searchAndFilterBundleAssets(sampleItems, 'all')).toHaveLength(2)
      expect(searchAndFilterBundleAssets(sampleItems, 'character')).toHaveLength(1)
      expect(searchAndFilterBundleAssets(sampleItems, 'all', '废墟')).toHaveLength(1)
      expect(searchAndFilterBundleAssets(sampleItems, 'scene', '骑士')).toHaveLength(0)
    })

    it('resolves 3-step bundle pipeline progress', () => {
      const progress = computeBundleProgress({
        lastAudit: null,
        colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG, enabled: true },
        hasExported: false,
      })
      expect(progress).toEqual({ hasAudit: false, hasGrade: true, hasExported: false })
      const steps = resolveBundlePipelineSteps(progress)
      expect(steps.map((s) => `${s.id}:${s.state}`)).toEqual([
        'audit:ready',
        'grade:done',
        'export:ready',
      ])
    })

    it('slugifies bundle archive names safely', () => {
      expect(slugifyBundleName('  Dark Fantasy / RPG!  ')).toBe('Dark_Fantasy_RPG')
      expect(slugifyBundleName('   ', 'fallback_slug')).toBe('fallback_slug')
    })

    it('maps BundleManifestEntry into UI BundleAssetItem with href, rename rules, and lineage', () => {
      const charEntry: BundleManifestEntry = {
        key: 'character:hero_1:master',
        ref: { kind: 'character', id: 'hero_1', slot: 'master' },
        kind: 'character',
        workshop: 'character',
        subKind: 'master',
        name: '圣殿骑士',
        categoryLabel: '角色定妆',
        imageUrl: '/api/assets/character/hero_1/v/v2/image.png?gameId=g1',
        activeVersionId: 'v2',
        width: 1024,
        height: 1024,
        hasAlphaBorder: true,
        versionCount: 2,
        canRestorePrevious: true,
        downstreamCount: 1,
        downstreamRefs: [
          {
            ref: { kind: 'scene', id: 'sc_1' },
            workshop: 'scene',
            name: '古堡大厅',
            relation: 'featured_in',
            label: '场景引用',
          },
        ],
        upstreamRefs: [],
        href: '/g/g1/character/hero_1/master',
        updatedAt: '2026-12-11T00:00:00Z',
      }
      const mappedChar = mapManifestEntryToBundleAssetItem(charEntry, false)
      expect(mappedChar.canRename).toBe(true)
      expect(mappedChar.canRestorePrevious).toBe(true)
      expect(mappedChar.href).toBe('/g/g1/character/hero_1/master')
      expect(mappedChar.downstreamRefs).toHaveLength(1)
      expect(mappedChar.downstreamRefs[0].relation).toBe('场景引用')

      const variantEntry: BundleManifestEntry = {
        ...charEntry,
        key: 'prop:p1:variant:v_open',
        ref: { kind: 'prop', id: 'p1', slot: 'variant:v_open' },
        kind: 'prop',
        workshop: 'prop',
        subKind: 'variant',
      }
      const mappedVar = mapManifestEntryToBundleAssetItem(variantEntry, true)
      expect(mappedVar.canRename).toBe(false)
      expect(mappedVar.isPixelStyle).toBe(true)
    })

    it('resolves exact MIME content types for large syncExport uploads', () => {
      expect(resolveSyncUploadContentType('ui/svg/panel.svg', 'utf8')).toBe('image/svg+xml')
      expect(resolveSyncUploadContentType('game_bundle_manifest.json', 'utf8')).toBe(
        'application/json'
      )
      expect(resolveSyncUploadContentType('grading/game_lut17.cube', 'utf8')).toBe(
        'text/plain;charset=utf-8'
      )
      expect(resolveSyncUploadContentType('grading/godot_color_grade.gdshader', 'utf8')).toBe(
        'text/plain;charset=utf-8'
      )
      expect(resolveSyncUploadContentType('shaders/PixelForgeRelight2D.shader', 'utf8')).toBe(
        'text/plain;charset=utf-8'
      )
      expect(resolveSyncUploadContentType('scenes/ruins/parallax_stage.tscn', 'utf8')).toBe(
        'text/plain;charset=utf-8'
      )
      expect(resolveSyncUploadContentType('ui/godot/panel.tres', 'utf8')).toBe(
        'text/plain;charset=utf-8'
      )
      expect(resolveSyncUploadContentType('characters/hero/master.png', 'base64')).toBe(
        'image/png'
      )
      expect(resolveSyncUploadContentType('characters/hero/walk_S.gif', 'base64')).toBe(
        'image/gif'
      )
    })
  })
})
