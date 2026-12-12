import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveSteps, STYLE_STEPS } from '../../../shared/pipelines.js'
import {
  clampProcessConfigToCapabilities,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  normalizeStyleCapabilities,
  resolveEffectiveStylePack,
  type CharacterConfig,
  type PixelProcessConfig,
  type StylePack,
} from '../../../shared/types.js'
import { createGameProjectStore } from '../../storage/gameProjectStore.js'
import {
  createStyleAssetRegistryEntry,
  createStylePackStore,
  styleBenchmarkSlot,
  summarizeStyleProgress,
} from '../../storage/stylePackStore.js'

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_B64}`

function makeSolidPng(r: number, g: number, b: number, a = 255): Buffer {
  const png = new PNG({ width: 8, height: 8 })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = a
  }
  return PNG.sync.write(png)
}

const tmpDirs: string[] = []
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-game-style-test-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('StyleCapabilities normalization & safe processConfig clamping', () => {
  it('enforces route guardrails for HD 2D vs Pixel styles', () => {
    const hdCaps = normalizeStyleCapabilities('hd_2d', {
      allowedSpriteSizes: [32, 64, 256, 512],
      allowGlobalPaletteLock: true,
      allowAutoOutline: true,
      allowPixelSampleMethod: true,
      allowUiSvgLayering: true,
      upscaleMode: 'pixel_nearest',
    })
    expect(hdCaps.outputMode).toBe('hd_smooth')
    expect(hdCaps.upscaleMode).toBe('ai_hd')
    expect(hdCaps.allowedSpriteSizes).toEqual([256, 512])
    expect(hdCaps.allowGlobalPaletteLock).toBe(false)
    expect(hdCaps.allowAutoOutline).toBe(false)
    expect(hdCaps.allowPixelSampleMethod).toBe(false)
    expect(hdCaps.allowUiSvgLayering).toBe(true)

    const pxCaps = normalizeStyleCapabilities('pixel', {
      allowedSpriteSizes: [64, 256, 512],
      allowUiSvgLayering: true,
      maxPaletteColorsCap: 999,
      upscaleMode: 'ai_hd',
    })
    expect(pxCaps.outputMode).toBe('pixel')
    expect(pxCaps.upscaleMode).toBe('pixel_nearest')
    expect(pxCaps.allowedSpriteSizes).toEqual([64])
    expect(pxCaps.allowUiSvgLayering).toBe(false)
    expect(pxCaps.maxPaletteColorsCap).toBe(64)
  })

  it('safely clamps character PixelProcessConfig when StylePack narrows capabilities', () => {
    const rawCfg: PixelProcessConfig = {
      outputMode: 'pixel',
      removeBackground: true,
      chromaHex: 'auto',
      chromaTolerance: 72,
      despillStrength: 65,
      matchAnchorColorDirs: { N: true, NW: true },
      quantizeToGrid: true,
      targetSize: 512,
      sampleMethod: 'center',
      lockGlobalPalette: true,
      maxColors: 48,
      alignFeetBaseline: true,
      verticalAlignMode: 'auto',
      footMarginPx: 2,
      addOutline: true,
      outlineColor: '#1A1528',
    }

    const strictPixelCaps = normalizeStyleCapabilities('pixel', {
      ...DEFAULT_PIXEL_STYLE_CAPABILITIES,
      allowedSpriteSizes: [48, 64],
      allowAnchorLuminanceMatch: false,
      allowPixelSampleMethod: false,
      allowGlobalPaletteLock: true,
      maxPaletteColorsCap: 16,
      allowAutoOutline: false,
    })
    const clampedPx = clampProcessConfigToCapabilities(rawCfg, strictPixelCaps, 64)
    expect(clampedPx.outputMode).toBe('pixel')
    expect(clampedPx.targetSize).toBe(64)
    expect(clampedPx.sampleMethod).toBe('majority')
    expect(clampedPx.maxColors).toBe(16)
    expect(clampedPx.addOutline).toBe(false)
    expect(clampedPx.matchAnchorColorDirs).toEqual({})

    const hdCaps = normalizeStyleCapabilities('hd_2d', {
      ...DEFAULT_HD_STYLE_CAPABILITIES,
      allowedSpriteSizes: [256],
    })
    const clampedHd = clampProcessConfigToCapabilities(rawCfg, hdCaps, 256)
    expect(clampedHd.outputMode).toBe('hd_smooth')
    expect(clampedHd.targetSize).toBe(256)
    expect(clampedHd.quantizeToGrid).toBe(false)
    expect(clampedHd.lockGlobalPalette).toBe(false)
    expect(clampedHd.addOutline).toBe(false)
  })
})

describe('StylePack inheritance, diff overrides, detach, clone & layered lock', () => {
  it('supports deriving B from A without mutating A, live parent sync, override revert & detach', () => {
    const tmp = makeTmpDir()
    const styleStore = createStylePackStore(path.join(tmp, 'styles'))

    const styleA = styleStore.createStylePack({
      name: '母版风格 A',
      status: 'locked',
      techSpecs: {
        artRoute: 'hd_2d',
        portraitRoute: 'match_game',
        perspective: 'topdown_34',
        defaultSpriteSize: 256,
        tileUnitPx: 64,
      },
      tags: [
        {
          id: 'tag_med',
          dimension: 'medium',
          label: '日系赛璐璐',
          promptEn: 'crisp 2D anime cel shading',
          strength: 'dominant',
          locked: false,
          source: 'preset',
        },
        {
          id: 'tag_light',
          dimension: 'lighting',
          label: '左上 45° 主光',
          promptEn: 'top-left 45-degree primary key light',
          strength: 'dominant',
          locked: false,
          source: 'preset',
        },
        {
          id: 'tag_mood',
          dimension: 'mood',
          label: '明快冒险',
          promptEn: 'vibrant heroic fantasy mood',
          strength: 'notable',
          locked: false,
          source: 'preset',
        },
      ],
      capabilities: {
        allowedSpriteSizes: [128, 256, 512],
        allowUiSvgLayering: true,
        allowSceneRelight: true,
        allowGlobalLut: true,
      },
    })
    styleStore.saveBenchmarkVersion(styleA.id, {
      slot: 'neutral_char',
      pngBuffer: Buffer.from(TINY_PNG_B64, 'base64'),
      labelZh: '中立标杆角色',
      prompt: 'neutral traveler',
    })

    const viewA = styleStore.getView(styleA.id)!
    const benchVerA = viewA.benchmarks.neutral_char!
    expect(benchVerA.versionId).toBeTruthy()
    expect(benchVerA.imageUrl).toBe(
      `/api/assets/style/${encodeURIComponent(styleA.id)}/v/${encodeURIComponent(benchVerA.versionId!)}/image.png?scope=styles`
    )
    expect(viewA.progress).toEqual({
      hasStart: true,
      hasIterated: false,
      hasBenchmark: true,
      hasPitch: false,
      isLocked: true,
    })

    // Derive child Style B from A
    const styleB = styleStore.deriveStylePack(styleA.id, { name: '暗黑派生风格 B' })
    expect(styleB.parentStylePackId).toBe(styleA.id)
    expect(styleB.parentStylePackName).toBe('母版风格 A')
    expect(styleB.inheritedBenchmarkSlots).toContain('neutral_char')
    expect(styleB.benchmarks.neutral_char?.imageUrl).toBe(benchVerA.imageUrl)
    expect(styleStore.readStyleAnchorDataUrl(styleB.id, 'neutral_char')).toBe(TINY_PNG_DATA_URL)
    const viewB = styleStore.getView(styleB.id)!
    expect(viewB.benchmarks.neutral_char?.inherited).toBe(true)
    expect(viewB.benchmarks.neutral_char?.ownerStylePackId).toBe(styleA.id)
    expect(viewB.benchmarks.neutral_char?.versionId).toBe(benchVerA.versionId)

    // Override only mood tag & narrow capabilities on B — must NOT affect A
    const updatedB = styleStore.updateStylePack(styleB.id, {
      overrides: {
        tags: {
          updated: {
            tag_mood: { label: '暗黑压抑', promptEn: 'dark grim dungeon mood' },
          },
        },
        capabilities: { allowedSpriteSizes: [256], allowUiSvgLayering: false },
      },
    })
    expect(updatedB.tags.find((t) => t.id === 'tag_mood')?.label).toBe('暗黑压抑')
    expect(updatedB.tags.find((t) => t.id === 'tag_light')?.label).toBe('左上 45° 主光')
    expect(updatedB.capabilities?.allowedSpriteSizes).toEqual([256])
    expect(updatedB.capabilities?.allowUiSvgLayering).toBe(false)

    const freshA = styleStore.loadStylePack(styleA.id)!
    expect(freshA.tags.find((t) => t.id === 'tag_mood')?.label).toBe('明快冒险')
    expect(freshA.capabilities?.allowedSpriteSizes).toEqual([128, 256, 512])
    expect(freshA.capabilities?.allowUiSvgLayering).toBe(true)
    expect(freshA.childStylePacks?.map((c) => c.id)).toEqual([styleB.id])

    // Locked parent A rejects direct tag/config mutations until explicitly unlocked
    expect(() =>
      styleStore.updateStylePack(styleA.id, {
        tags: freshA.tags.map((t) =>
          t.id === 'tag_light'
            ? { ...t, label: '右上 45° 主光', promptEn: 'top-right 45-degree key light' }
            : t
        ),
      })
    ).toThrow(/已锁定/)

    // Unlock A -> update non-overridden tag on A -> automatically propagates to B, while B's override stays intact!
    styleStore.updateStylePack(styleA.id, { status: 'draft' })
    styleStore.updateStylePack(styleA.id, {
      tags: freshA.tags.map((t) =>
        t.id === 'tag_light'
          ? { ...t, label: '右上 45° 主光', promptEn: 'top-right 45-degree key light' }
          : t
      ),
      capabilities: { allowSceneRelight: false },
    })
    const syncedB = styleStore.loadStylePack(styleB.id)!
    expect(syncedB.tags.find((t) => t.id === 'tag_light')?.label).toBe('右上 45° 主光')
    expect(syncedB.capabilities?.allowSceneRelight).toBe(false)
    expect(syncedB.tags.find((t) => t.id === 'tag_mood')?.label).toBe('暗黑压抑') // B's override preserved
    expect(syncedB.capabilities?.allowedSpriteSizes).toEqual([256]) // B's override preserved

    // Revert B's tags override -> follows A again
    const revertedB = styleStore.updateStylePack(styleB.id, {
      overrides: {
        capabilities: { allowedSpriteSizes: [256], allowUiSvgLayering: false },
      },
    })
    expect(revertedB.tags.find((t) => t.id === 'tag_mood')?.label).toBe('明快冒险')

    // Parent A has child B -> chassis lock & delete protection active!
    expect(() =>
      styleStore.updateStylePack(styleA.id, {
        techSpecs: { ...freshA.techSpecs, artRoute: 'pixel' },
      })
    ).toThrow(/不能切换/)
    expect(() => styleStore.deleteStylePack(styleA.id)).toThrow(/正被子风格/)

    // Detach B -> materializes inherited neutral_char anchor into B's own versionStore & cuts link from A
    const detachedB = styleStore.detachStylePack(styleB.id)
    expect(detachedB.parentStylePackId).toBeNull()
    expect(detachedB.inheritedBenchmarkSlots).toEqual([])
    expect(detachedB.benchmarks.neutral_char?.imageUrl).toContain(
      `/api/assets/style/${encodeURIComponent(detachedB.id)}/v/`
    )
    expect(detachedB.benchmarks.neutral_char?.imageUrl).toContain('?scope=styles')
    expect(styleStore.readStyleAnchorDataUrl(detachedB.id, 'neutral_char')).toBe(TINY_PNG_DATA_URL)

    // Subsequent change on A no longer affects detached B
    const latestA = styleStore.loadStylePack(styleA.id)!
    styleStore.updateStylePack(styleA.id, {
      tags: latestA.tags.map((t) =>
        t.id === 'tag_light' ? { ...t, label: '正顶均匀光' } : t
      ),
    })
    expect(
      styleStore.loadStylePack(detachedB.id)!.tags.find((t) => t.id === 'tag_light')?.label
    ).toBe('右上 45° 主光')

    // Clone A -> brand new independent draft pack with its own versionStore benchmark copy
    const cloned = styleStore.cloneStylePack(styleA.id, { name: '像素实验副本' })
    expect(cloned.parentStylePackId).toBeNull()
    expect(cloned.benchmarks.neutral_char?.imageUrl).toContain(
      `/api/assets/style/${encodeURIComponent(cloned.id)}/v/`
    )
    const switchedClone = styleStore.updateStylePack(cloned.id, {
      techSpecs: { ...cloned.techSpecs, artRoute: 'pixel' },
    })
    expect(switchedClone.techSpecs.artRoute).toBe('pixel')
    expect(switchedClone.capabilities?.outputMode).toBe('pixel')
  })

  it('stores benchmark & reference versions in versionStore with per-version chromaSource, registry lookup, and STYLE_STEPS progress', () => {
    const tmp = makeTmpDir()
    const stylesRoot = path.join(tmp, 'styles')
    const styleStore = createStylePackStore(stylesRoot)

    const emptyCreated = styleStore.createStylePack({ name: '版本库试样风格' })
    expect(summarizeStyleProgress(emptyCreated)).toEqual({
      hasStart: false,
      hasIterated: false,
      hasBenchmark: false,
      hasPitch: false,
      isLocked: false,
    })
    expect(resolveSteps(STYLE_STEPS, summarizeStyleProgress(emptyCreated)).map((s) => s.state)).toEqual([
      'ready',
      'locked',
      'locked',
      'locked',
      'locked',
    ])

    const created = styleStore.updateStylePack(emptyCreated.id, {
      tags: [
        {
          id: 'tag_v_med',
          dimension: 'medium',
          label: '日系赛璐璐',
          promptEn: 'crisp 2D anime cel art',
          strength: 'dominant',
          locked: false,
          source: 'preset',
        },
      ],
    })
    expect(summarizeStyleProgress(created)).toEqual({
      hasStart: true,
      hasIterated: false,
      hasBenchmark: false,
      hasPitch: false,
      isLocked: false,
    })
    expect(resolveSteps(STYLE_STEPS, summarizeStyleProgress(created)).map((s) => s.state)).toEqual([
      'done',
      'ready',
      'ready',
      'locked',
      'locked',
    ])

    // Save two benchmark versions with distinct chroma backdrops (green vs transparent)
    const greenPng = makeSolidPng(0, 255, 0, 255)
    const transparentPng = makeSolidPng(0, 0, 0, 0)
    const v1 = styleStore.saveBenchmarkVersion(created.id, {
      slot: 'neutral_char',
      pngBuffer: greenPng,
      labelZh: '中立标杆 v1',
      prompt: 'v1 traveler',
    })
    const v2 = styleStore.saveBenchmarkVersion(created.id, {
      slot: 'neutral_char',
      pngBuffer: transparentPng,
      labelZh: '中立标杆 v2',
      prompt: 'v2 traveler',
    })

    expect(v1.version.slot).toBe(styleBenchmarkSlot('neutral_char'))
    expect(v1.version.meta.chromaSource).toBe('#00FF00')
    expect(v2.version.meta.chromaSource).toBe('transparent')
    expect(v2.view.benchmarks.neutral_char?.versionId).toBe(v2.version.id)
    expect(v2.view.benchmarks.neutral_char?.chromaSource).toBe('transparent')
    expect(v2.view.progress.hasBenchmark).toBe(true)

    // Switch back to v1 -> immutable URL & chromaSource restore cleanly
    const restored = styleStore.activateVersion(created.id, v1.version.id)
    expect(restored.benchmarks.neutral_char?.versionId).toBe(v1.version.id)
    expect(restored.benchmarks.neutral_char?.chromaSource).toBe('#00FF00')
    expect(restored.benchmarks.neutral_char?.imageUrl).toContain(`/v/${v1.version.id}/image.png?scope=styles`)

    // Attach and resolve reference image via versionStore & asset registry entry
    const addedRef = styleStore.addReferenceImage(created.id, {
      buffer: transparentPng,
      mimeType: 'image/png',
      label: '参考主视觉',
    })
    expect(addedRef.reference.imageUrl).toBe(
      `/api/assets/style/${encodeURIComponent(created.id)}/v/${encodeURIComponent(addedRef.reference.versionId)}/image.png?scope=styles`
    )
    expect(styleStore.readReferenceDataUrl(created.id, addedRef.reference.refId)).toMatch(
      /^data:image\/png;base64,/
    )

    const registryEntry = createStyleAssetRegistryEntry()
    const resolvedBench = registryEntry.store.resolveVersionFile(
      { scope: { kind: 'styles' }, stylesRootDir: stylesRoot },
      created.id,
      v1.version.id,
      'image.png'
    )
    expect(resolvedBench?.mimeType).toBe('image/png')
    expect(resolvedBench && fs.existsSync(resolvedBench.absPath)).toBe(true)

    const resolvedRef = registryEntry.store.resolveVersionFile(
      { scope: { kind: 'styles' }, stylesRootDir: stylesRoot },
      created.id,
      addedRef.reference.versionId,
      'image.png'
    )
    expect(resolvedRef?.mimeType).toBe('image/png')
    expect(resolvedRef && fs.existsSync(resolvedRef.absPath)).toBe(true)

    // Path traversal is rejected by resolveAssetFile
    expect(() => styleStore.resolveAssetFile('../escape', v1.version.id, 'image.png')).toThrow(/越界/)
    expect(() => styleStore.resolveAssetFile(created.id, v1.version.id, '../../style.json')).toThrow(/越界/)

    // Remove reference cleanly
    const afterRemove = styleStore.removeReferenceImage(created.id, addedRef.reference.refId)
    expect(afterRemove.references).toEqual([])
  })

  it('guards against accidental cycles in resolveEffectiveStylePack', () => {
    const base: StylePack = {
      version: 2,
      id: 'a',
      name: 'A',
      status: 'locked',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      parentStylePackId: 'b',
      techSpecs: {
        artRoute: 'hd_2d',
        portraitRoute: 'match_game',
        perspective: 'topdown_34',
        sourceRenderMode: 'hd_2d_art',
        defaultSpriteSize: 256,
        tileUnitPx: 64,
      },
      tags: [],
      excludedContentTags: [],
      benchmarks: {},
    }
    const b: StylePack = { ...base, id: 'b', name: 'B', parentStylePackId: 'a' }
    const map = new Map<string, StylePack>([
      ['a', base],
      ['b', b],
    ])
    const resolved = resolveEffectiveStylePack(base, map)
    expect(resolved.id).toBe('a')
    expect(resolved.capabilities?.outputMode).toBe('hd_smooth')
  })
})

describe('GameProject physical isolation, immutable style lock & starter styles', () => {
  it('isolates assets across games, locks stylePackId on game, and protects referenced styles', () => {
    const tmp = makeTmpDir()
    const styleStore = createStylePackStore(path.join(tmp, 'styles'), { seedStarters: true })
    const gameStore = createGameProjectStore(path.join(tmp, 'games'), styleStore)

    // Starter styles auto-seeded when empty
    const starters = styleStore.listStylePacks(gameStore.findGamesReferencingStylePack)
    expect(starters.length).toBe(2)
    const hdStyle = starters.find((s) => s.artRoute === 'hd_2d')!
    const pxStyle = starters.find((s) => s.artRoute === 'pixel')!
    expect(hdStyle).toBeTruthy()
    expect(pxStyle).toBeTruthy()

    // Create two isolated Game Projects
    const game1 = gameStore.createGameProject({
      name: '圣殿英雄传',
      stylePackId: hdStyle.id,
    })
    const game2 = gameStore.createGameProject({
      name: '地牢像素探险',
      stylePackId: pxStyle.id,
    })

    // Game stylePackId is immutable after creation
    expect(() =>
      gameStore.updateGameProject(game1.id, { stylePackId: pxStyle.id })
    ).toThrow(/已锁定/)

    // StylePack referenced by game1 rejects edits while locked, and even when unlocked cannot change chassis or be deleted
    const refGames = gameStore.findGamesReferencingStylePack(hdStyle.id)
    expect(refGames.map((g) => g.id)).toEqual([game1.id])
    expect(() =>
      styleStore.updateStylePack(
        hdStyle.id,
        { name: '直接改名被拦' },
        { referencedGames: refGames }
      )
    ).toThrow(/已锁定/)
    styleStore.updateStylePack(hdStyle.id, { status: 'draft' }, { referencedGames: refGames })
    expect(() =>
      styleStore.updateStylePack(
        hdStyle.id,
        {
          techSpecs: {
            ...styleStore.loadStylePack(hdStyle.id)!.techSpecs,
            artRoute: 'pixel',
          },
        },
        { referencedGames: refGames }
      )
    ).toThrow(/不能切换/)
    expect(() => styleStore.deleteStylePack(hdStyle.id, { referencedGames: refGames })).toThrow(
      /圣殿英雄传/
    )

    // Physical isolation of characters, scenes, props, UI across games
    const stores1 = gameStore.getScopedStores(game1.id)
    const stores2 = gameStore.getScopedStores(game2.id)

    const charConfig: CharacterConfig = {
      prompt: '圣骑士',
      style: 'anime_cel',
      perspective: 'topdown_34',
      spriteSize: 256,
      directionMode: 'full_8',
      actionFrameCount: 8,
      sourceRenderMode: 'hd_2d_art',
      stylePackId: hdStyle.id,
    }
    const charProc: PixelProcessConfig = {
      outputMode: 'hd_smooth',
      removeBackground: true,
      chromaHex: 'auto',
      chromaTolerance: 72,
      despillStrength: 65,
      quantizeToGrid: false,
      targetSize: 256,
      sampleMethod: 'majority',
      lockGlobalPalette: false,
      maxColors: 32,
      alignFeetBaseline: true,
      footMarginPx: 4,
      addOutline: false,
      outlineColor: '#1A1528',
    }
    const char1 = stores1.characters.create({
      name: '瓦尔基里',
      config: charConfig,
      processConfig: charProc,
    })
    stores1.characters.saveMasterVersion(char1.id, {
      pngBuffer: Buffer.from(TINY_PNG_B64, 'base64'),
    })
    const scene1 = stores1.scenes.create({
      name: '晨雾庭院',
      stylePackId: hdStyle.id,
    })
    stores1.props.create({
      name: '生命药剂',
      category: 'inventory_icon',
      prompt: 'red potion',
      stylePackId: hdStyle.id,
      imageDataUrl: TINY_PNG_DATA_URL,
    })
    stores1.ui.create({
      name: '对话窗',
      category: 'panel',
      prompt: 'panel',
      stylePackId: hdStyle.id,
      imageDataUrl: TINY_PNG_DATA_URL,
    })

    // Game 1 sees its assets with gameId-scoped URLs; Game 2 sees 0 assets!
    const chars1 = stores1.characters.list()
    expect(chars1).toHaveLength(1)
    expect(chars1[0].masterUrl).toContain(`gameId=${encodeURIComponent(game1.id)}`)
    expect(stores1.scenes.getView(scene1.id)?.id).toBe(scene1.id)
    expect(stores2.characters.list()).toHaveLength(0)
    expect(stores2.scenes.list()).toHaveLength(0)
    expect(stores2.props.list()).toHaveLength(0)
    expect(stores2.ui.list()).toHaveLength(0)

    const summaries = gameStore.listGameProjects()
    const sum1 = summaries.find((s) => s.id === game1.id)!
    const sum2 = summaries.find((s) => s.id === game2.id)!
    expect(sum1.counts.characters).toBe(1)
    expect(sum1.counts.scenes).toBe(1)
    expect(sum1.counts.props).toBe(1)
    expect(sum1.counts.uiAssets).toBe(1)
    expect(sum2.counts.total).toBe(0)

    // Deleting Game 1 cleans its directory and unlocks hdStyle
    expect(gameStore.deleteGameProject(game1.id)).toBe(true)
    expect(gameStore.findGamesReferencingStylePack(hdStyle.id)).toEqual([])
    expect(gameStore.loadGameProject(game2.id)).not.toBeNull()
  })
})
