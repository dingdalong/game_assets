import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  computeBakedProcessHash,
  type CharacterBible,
  type CharacterConfig,
  type Direction8,
  type PixelProcessConfig,
} from '../../../shared/types.js'
import { createProjectStore, detectPngChromaSource } from '../../storage/projectStore.js'
import { createPixelBuffer, processSpriteBatch, type PixelBuffer } from '../../../shared/pixelCore.js'

const TEST_CONFIG: CharacterConfig = {
  prompt: 'blonde valkyrie paladin',
  style: 'anime_cel',
  perspective: 'topdown_34',
  spriteSize: 128,
  directionMode: 'full_8',
  walkFrameCount: 4,
  walkEngine: 'video_omni',
  sourceRenderMode: 'hd_2d_art',
  videoResolution: '720p',
}

const TEST_PROCESS_CONFIG: PixelProcessConfig = {
  outputMode: 'hd_smooth',
  removeBackground: true,
  chromaHex: 'auto',
  chromaTolerance: 90,
  despillStrength: 0.7,
  quantizeToGrid: false,
  targetSize: 128,
  sampleMethod: 'center',
  lockGlobalPalette: false,
  maxColors: 32,
  alignFeetBaseline: true,
  footMarginPx: 4,
  addOutline: false,
  outlineColor: '#14141F',
}

function makePngBuffer(
  width: number,
  height: number,
  bgRgba: [number, number, number, number],
  fgRgba: [number, number, number, number] = [180, 40, 40, 255]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const inCenter =
        x >= Math.floor(width * 0.3) &&
        x < Math.ceil(width * 0.7) &&
        y >= Math.floor(height * 0.25) &&
        y < Math.ceil(height * 0.8)
      const c = inCenter ? fgRgba : bgRgba
      png.data[idx] = c[0]
      png.data[idx + 1] = c[1]
      png.data[idx + 2] = c[2]
      png.data[idx + 3] = c[3]
    }
  }
  return PNG.sync.write(png)
}

function toDataUrl(buf: Buffer, mime = 'image/png'): string {
  return `data:${mime};base64,${buf.toString('base64')}`
}

function makePixelBufWithBackdrop(
  size: number,
  bgRgba: [number, number, number, number],
  fgRgba: [number, number, number, number] = [200, 60, 50, 255]
): PixelBuffer {
  const pb = createPixelBuffer(size, size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4
      const inCenter =
        x >= Math.floor(size * 0.3) &&
        x < Math.ceil(size * 0.7) &&
        y >= Math.floor(size * 0.2) &&
        y < Math.ceil(size * 0.85)
      const c = inCenter ? fgRgba : bgRgba
      pb.data[idx] = c[0]
      pb.data[idx + 1] = c[1]
      pb.data[idx + 2] = c[2]
      pb.data[idx + 3] = c[3]
    }
  }
  return pb
}

function makeBible(name: string): CharacterBible {
  return {
    name,
    englishPrompt: `${name} armored paladin with spear`,
    silhouetteSummary: `${name} armored paladin with spear`,
    outfitDetails: 'silver armor and crimson cape',
    accessoriesAndWeapons: 'crystal spear in right hand',
    characterRightSide: 'crystal spear',
    characterLeftSide: 'open hand',
    backDesign: 'red hooded cape with silver clasp',
    proportionsNote: 'anime 6-head hero',
    colorPalette: ['#E0B050', '#C02028', '#D0D8E4'],
    recommendedChromaHex: '#00FF00',
    isAsymmetrical: true,
    negativeConstraints: 'no text, no watermark',
  }
}

const tempDirs: string[] = []
function makeTempStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-version-test-'))
  tempDirs.push(root)
  return { root, store: createProjectStore(root) }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('True chroma detection, processHash & green-box prevention', () => {
  it('detectPngChromaSource accurately identifies transparent, green, magenta, and cyan backdrops', () => {
    expect(detectPngChromaSource(makePngBuffer(32, 32, [0, 0, 0, 0]), '#FF00FF')).toBe('transparent')
    expect(detectPngChromaSource(makePngBuffer(32, 32, [0, 255, 0, 255]), '#FF00FF')).toBe('#00FF00')
    expect(detectPngChromaSource(makePngBuffer(32, 32, [255, 0, 255, 255]), '#00FF00')).toBe('#FF00FF')
    expect(detectPngChromaSource(makePngBuffer(32, 32, [0, 255, 255, 255]), '#00FF00')).toBe('#00FFFF')
  })

  it('computeBakedProcessHash is deterministic and sensitive to every post-processing knob', () => {
    const baseCfg: PixelProcessConfig = { ...TEST_PROCESS_CONFIG, outputMode: 'hd_smooth', targetSize: 256 }
    const h1 = computeBakedProcessHash({ processConfig: baseCfg, canonicalBodyPx: 160, targetSize: 256 })
    const h2 = computeBakedProcessHash({ processConfig: baseCfg, canonicalBodyPx: 160, targetSize: 256 })
    expect(h1).toBe(h2)

    const hSize = computeBakedProcessHash({ processConfig: { ...baseCfg, targetSize: 512 }, canonicalBodyPx: 320, targetSize: 512 })
    const hTol = computeBakedProcessHash({ processConfig: { ...baseCfg, chromaTolerance: baseCfg.chromaTolerance + 10 }, canonicalBodyPx: 160, targetSize: 256 })
    const hCal = computeBakedProcessHash({
      processConfig: baseCfg,
      canonicalBodyPx: 160,
      targetSize: 256,
      calibration: {
        coreTopNorm: 0.12,
        coreBottomNorm: 0.9,
        pivotXNorm: 0.5,
        source: 'manual',
        updatedAt: '2026-12-11T00:00:00.000Z',
      },
    })
    const hOv = computeBakedProcessHash({ processConfig: baseCfg, canonicalBodyPx: 160, targetSize: 256, overrideKeys: [2] })
    const hColor = computeBakedProcessHash({ processConfig: baseCfg, canonicalBodyPx: 160, targetSize: 256, matchAnchorColorDir: true })

    expect(new Set([h1, hSize, hTol, hCal, hOv, hColor]).size).toBe(6)
  })

  it('processSpriteBatch keys mixed green & magenta Takes cleanly under chromaHex=auto and rejects stale wrong hints', () => {
    const greenFrame = makePixelBufWithBackdrop(64, [0, 255, 0, 255], [210, 50, 50, 255])
    const magentaFrame = makePixelBufWithBackdrop(64, [255, 0, 255, 255], [40, 140, 220, 255])
    const cfg: PixelProcessConfig = {
      ...TEST_PROCESS_CONFIG,
      outputMode: 'hd_smooth',
      targetSize: 64,
      chromaHex: 'auto',
      quantizeToGrid: false,
      lockGlobalPalette: false,
      addOutline: false,
    }

    // Even when a stale WRONG hint (#FF00FF) is supplied for a green-screen frame, border validation
    // falls back to true corner detection and removes the green background completely (0 green box!).
    const { frames } = processSpriteBatch([greenFrame, magentaFrame], cfg, ['S', 'E'], {
      chromaHexByGroup: { S: '#FF00FF', E: '#FF00FF' },
    })
    expect(frames).toHaveLength(2)

    for (const f of frames) {
      // All 4 corners MUST be fully transparent (alpha === 0)
      expect(f.data[3]).toBe(0)
      expect(f.data[(f.width - 1) * 4 + 3]).toBe(0)
      expect(f.data[((f.height - 1) * f.width) * 4 + 3]).toBe(0)
      expect(f.data[(f.width * f.height - 1) * 4 + 3]).toBe(0)
      // Foreground character pixels must remain intact
      let opaqueCount = 0
      for (let i = 3; i < f.data.length; i += 4) {
        if (f.data[i] >= 200) opaqueCount++
      }
      expect(opaqueCount).toBeGreaterThan(200)
    }
  })
})

describe('Full-context versioning, dual-track baked cache, star protection & legacy migration', () => {
  it('archives and losslessly restores Master, Turnaround Batch, and Action Batch with complete workflow context + baked cache', () => {
    const { store } = makeTempStore()
    const created = store.createProject({
      name: '圣骑士测试',
      config: { ...TEST_CONFIG, directionMode: 'full_8', walkEngine: 'video_omni', videoResolution: '720p' },
      bible: makeBible('Valkyrie v1'),
      chromaHex: '#00FF00',
      masterInteractionId: 'inter_master_v1',
      processConfig: { ...TEST_PROCESS_CONFIG, outputMode: 'hd_smooth', targetSize: 128 },
    })

    // 1. Step 1 Master v1 + baked cache (cache write MUST NOT add a new version!), then v2 -> switch back to v1 (`count + 0`)
    const masterV1 = makePngBuffer(64, 64, [0, 255, 0, 255], [220, 40, 40, 255])
    const masterV1Baked = makePngBuffer(64, 64, [0, 0, 0, 0], [220, 40, 40, 255])
    const afterM1 = store.saveProjectMaster(created.id, { imageDataUrl: toDataUrl(masterV1), label: '正面定妆 v1' })
    expect(afterM1.history.filter((h) => h.kind === 'master')).toHaveLength(1)
    const v1MasterId = afterM1.activeVersions?.master!
    const afterM1Bake = store.saveBakedAsset(created.id, {
      kind: 'master',
      imageDataUrl: toDataUrl(masterV1Baked),
      processHash: 'hash_master_v1',
      frameSize: 64,
    })
    // Pure cache write NEVER adds a version!
    expect(afterM1Bake.history.filter((h) => h.kind === 'master')).toHaveLength(1)

    const masterV2 = makePngBuffer(64, 64, [255, 0, 255, 255], [40, 120, 240, 255])
    store.saveProjectMaster(created.id, { imageDataUrl: toDataUrl(masterV2), label: '正面定妆 v2' })
    store.updateProjectMetadata(created.id, {
      bible: makeBible('Valkyrie v2'),
      chromaHex: '#FF00FF',
      masterInteractionId: 'inter_master_v2',
    })
    const afterV2 = store.loadProject(created.id)!
    const masterList = afterV2.history.filter((h) => h.kind === 'master')
    expect(masterList).toHaveLength(2)
    const masterSnapV1 = masterList.find((h) => h.id === v1MasterId)!
    const v2MasterId = afterV2.activeVersions?.master!
    expect(v2MasterId).not.toBe(v1MasterId)
    expect(masterSnapV1.context?.masterInteractionId).toBe('inter_master_v1')
    expect(masterSnapV1.context?.bible?.name).toBe('Valkyrie v1')
    expect(masterSnapV1.bakedProcessHash).toBe('hash_master_v1')
    // Deleting the currently active version is blocked
    expect(() => store.deleteHistorySnapshot(created.id, v2MasterId)).toThrow(/当前正在使用的版本不能删除/)

    // Switch pointer back to v1 -> version count stays EXACTLY 2 (`+0`!), full v1 context + baked cache return!
    const restoredMaster = store.restoreHistorySnapshot(created.id, masterSnapV1.id)
    expect(restoredMaster.activeVersions?.master).toBe(v1MasterId)
    expect(restoredMaster.masterInteractionId).toBe('inter_master_v1')
    expect(restoredMaster.bible?.name).toBe('Valkyrie v1')
    expect(restoredMaster.chromaHex).toBe('#00FF00')
    expect(restoredMaster.assets.bakedMaster?.processHash).toBe('hash_master_v1')
    expect(restoredMaster.history.filter((h) => h.kind === 'master')).toHaveLength(2)
    // Switch back to v2 -> STILL exactly 2 versions (`+0`!) and v2 context returns intact!
    const backToV2 = store.restoreHistorySnapshot(created.id, v2MasterId)
    expect(backToV2.history.filter((h) => h.kind === 'master')).toHaveLength(2)
    expect(backToV2.activeVersions?.master).toBe(v2MasterId)
    expect(backToV2.bible?.name).toBe('Valkyrie v2')

    // 2. Step 2 Turnaround batch snapshot & restore
    const anchorDirs: Direction8[] = ['S', 'SE', 'E', 'NE', 'N']
    for (const d of anchorDirs) {
      store.saveProjectAnchor(created.id, {
        direction: d,
        imageDataUrl: toDataUrl(makePngBuffer(32, 32, [0, 255, 0, 255])),
        skipHistory: true,
      })
      store.saveBakedAsset(created.id, {
        kind: 'anchor',
        direction: d,
        imageDataUrl: toDataUrl(makePngBuffer(32, 32, [0, 0, 0, 0])),
        processHash: `hash_anchor_${d}_v1`,
        frameSize: 32,
      })
    }
    const afterTurnSnap = store.createTurnaroundBatchSnapshot(created.id, '初始绿幕转向批次')
    const turnSnap = afterTurnSnap.history.find((h) => h.kind === 'turnaround_batch')!
    expect(turnSnap).toBeDefined()
    expect(new Set(turnSnap.directions)).toEqual(new Set(anchorDirs))

    // Overwrite anchors with magenta v2 and register Turnaround Take 2
    for (const d of anchorDirs) {
      store.saveProjectAnchor(created.id, {
        direction: d,
        imageDataUrl: toDataUrl(makePngBuffer(32, 32, [255, 0, 255, 255])),
        skipHistory: true,
      })
    }
    store.createTurnaroundBatchSnapshot(created.id, '粉幕转向批次 v2')
    expect(store.loadProject(created.id)!.assets.anchorChroma?.E).toBe('#FF00FF')
    const restoredTurn = store.restoreHistorySnapshot(created.id, turnSnap.id)
    expect(restoredTurn.activeVersions?.turnaroundBatch).toBe(turnSnap.id)
    expect(restoredTurn.assets.anchorChroma?.E).toBe('#00FF00')
    expect(restoredTurn.assets.bakedAnchors?.E?.processHash).toBe('hash_anchor_E_v1')
    expect(restoredTurn.history.filter((h) => h.kind === 'turnaround_batch')).toHaveLength(2)

    // 3. Step 3 Action Batch Take #1 (Omni green-screen + MP4 + baked + override + context) -> Take #2 (NB3 transparent) -> A/B restore Take #1
    const walkDirs: Direction8[] = ['S', 'E', 'N', 'W']
    const fakeMp4 = `data:video/mp4;base64,${Buffer.from('fake-mp4-bytes').toString('base64')}`
    for (const d of walkDirs) {
      store.saveProjectActionDir(created.id, {
        actionType: 'walk',
        direction: d,
        stripDataUrl: toDataUrl(makePngBuffer(128, 32, [0, 255, 0, 255])),
        cols: 4,
        rows: 1,
        frameCount: 4,
        videoDataUrl: fakeMp4,
        startNorm: 0.15,
        periodNorm: 0.55,
        walkEngine: 'video_omni',
        videoResolution: '720p',
        skipHistory: true,
      })
      store.saveBakedAsset(created.id, {
        kind: 'action_dir',
        actionType: 'walk',
        direction: d,
        imageDataUrl: toDataUrl(makePngBuffer(128, 32, [0, 0, 0, 0])),
        processHash: `hash_walk_${d}_omni`,
        frameSize: 32,
        cols: 4,
        rows: 1,
        frameCount: 4,
      })
    }
    store.saveProjectOverride(created.id, {
      actionType: 'walk',
      direction: 'E',
      frameIdx: 1,
      imageDataUrl: toDataUrl(makePngBuffer(32, 32, [0, 0, 0, 0], [10, 220, 240, 255])),
    })
    store.updateProjectMetadata(created.id, {
      actionFps: { walk: 12, idle: 6, attack: 12 },
      processConfig: {
        ...store.loadProject(created.id)!.processConfig,
        matchAnchorColorDirs: { NW: true },
      },
    })

    const withTake1Snap = store.createActionBatchSnapshot(created.id, 'walk', '行走 · AI 视频 Take 1')
    const take1 = withTake1Snap.history.find((h) => h.kind === 'action_batch')!
    expect(take1).toBeDefined()
    expect(take1.walkEngine).toBe('video_omni')
    expect(take1.hasVideo).toBe(true)

    // Switch to NB3 Take #2 (transparent PNG, no video, fps 8) and register it as v2
    for (const d of walkDirs) {
      store.saveProjectActionDir(created.id, {
        actionType: 'walk',
        direction: d,
        stripDataUrl: toDataUrl(makePngBuffer(128, 32, [0, 0, 0, 0])),
        cols: 4,
        rows: 1,
        frameCount: 4,
        walkEngine: 'nb3_mocap_strip',
        skipHistory: true,
      })
    }
    store.updateProjectMetadata(created.id, {
      config: { ...store.loadProject(created.id)!.config, walkEngine: 'nb3_mocap_strip' },
      actionFps: { walk: 8, idle: 6, attack: 12 },
      processConfig: { ...store.loadProject(created.id)!.processConfig, matchAnchorColorDirs: {} },
    })
    const withTake2 = store.createActionBatchSnapshot(created.id, 'walk', '行走 · NB3 动捕 Take 2')
    const take2Id = withTake2.activeVersions?.actionBatches?.walk!
    expect(take2Id).not.toBe(take1.id)

    const beforeRestore = store.loadProject(created.id)!
    expect(beforeRestore.assets.actions.walk?.E?.chromaHex).toBe('transparent')
    expect(beforeRestore.assets.actions.walk?.E?.walkEngine).toBe('nb3_mocap_strip')
    expect(beforeRestore.history.filter((h) => h.kind === 'action_batch')).toHaveLength(2)

    // Switch pointer to Take #1 -> count stays EXACTLY 2 (`+0`!) and ALL Take #1 data returns!
    const restoredTake1 = store.restoreHistorySnapshot(created.id, take1.id)
    expect(restoredTake1.activeVersions?.actionBatches?.walk).toBe(take1.id)
    expect(restoredTake1.config.walkEngine).toBe('video_omni')
    expect(restoredTake1.actionFps.walk).toBe(12)
    expect(restoredTake1.processConfig.matchAnchorColorDirs?.NW).toBe(true)
    expect(restoredTake1.assets.actions.walk?.E?.chromaHex).toBe('#00FF00')
    expect(restoredTake1.assets.actions.walk?.E?.bakedProcessHash).toBe('hash_walk_E_omni')
    expect(restoredTake1.assets.actions.walk?.E?.videoFile).toBeTruthy()
    expect(restoredTake1.assets.actions.walk?.E?.startNorm).toBe(0.15)
    expect(restoredTake1.assets.overrides.walk?.E?.[1]).toBeTruthy()
    expect(restoredTake1.history.filter((h) => h.kind === 'action_batch')).toHaveLength(2)

    // Toggle back to Take #2 and back to Take #1 repeatedly -> ALWAYS 2 versions (`count + 0`)!
    const toggledBack = store.restoreHistorySnapshot(created.id, take2Id)
    expect(toggledBack.history.filter((h) => h.kind === 'action_batch')).toHaveLength(2)
    expect(toggledBack.activeVersions?.actionBatches?.walk).toBe(take2Id)
    expect(toggledBack.config.walkEngine).toBe('nb3_mocap_strip')
    const toggledAgain = store.restoreHistorySnapshot(created.id, take1.id)
    expect(toggledAgain.history.filter((h) => h.kind === 'action_batch')).toHaveLength(2)
    expect(toggledAgain.activeVersions?.actionBatches?.walk).toBe(take1.id)
  })

  it('enforces per-slot retention limits while protecting starred entries from eviction', () => {
    const { store } = makeTempStore()
    const created = store.createProject({
      name: '星标保护测试',
      config: TEST_CONFIG,
      bible: makeBible('StarTester'),
      chromaHex: '#00FF00',
      processConfig: TEST_PROCESS_CONFIG,
    })

    const img = toDataUrl(makePngBuffer(32, 32, [0, 255, 0, 255]))
    store.saveProjectAnchor(created.id, { direction: 'E', imageDataUrl: img, skipHistory: true })
    store.saveProjectAnchor(created.id, { direction: 'E', imageDataUrl: img, label: '珍藏锚点 E' })
    const firstSnap = store.loadProject(created.id)!.history.find((h) => h.kind === 'anchor')!
    store.toggleHistoryStar(created.id, firstSnap.id, true)

    // Create 10 more unstarred E anchor snapshots (cap is 6 per dir)
    for (let i = 0; i < 10; i++) {
      store.saveProjectAnchor(created.id, {
        direction: 'E',
        imageDataUrl: img,
        label: `普通锚点 E #${i}`,
      })
    }

    const finalManifest = store.loadProject(created.id)!
    const eAnchors = finalManifest.history.filter((h) => h.kind === 'anchor' && h.direction === 'E')
    expect(eAnchors.some((h) => h.id === firstSnap.id && h.starred)).toBe(true)
    expect(eAnchors.filter((h) => !h.starred).length).toBeLessThanOrEqual(6)
  })

  it('auto-migrates legacy manifests: backfills true chromaHex and synthesizes action_batch Takes from clustered action_dir entries', () => {
    const { root, store } = makeTempStore()
    const created = store.createProject({
      name: '旧版迁移测试',
      config: { ...TEST_CONFIG, directionMode: 'full_8' },
      bible: makeBible('LegacyHero'),
      chromaHex: '#FF00FF',
      processConfig: TEST_PROCESS_CONFIG,
    })

    const projDir = path.join(root, created.id)
    const manifestPath = path.join(projDir, 'character.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))

    // Simulate legacy green-screen active walk strips + 4 clustered green-screen action_dir history snapshots (no chromaHex, no action_batch)
    const greenStrip = makePngBuffer(128, 32, [0, 255, 0, 255])
    fs.mkdirSync(path.join(projDir, 'actions', 'walk'), { recursive: true })
    fs.mkdirSync(path.join(projDir, 'history'), { recursive: true })
    const dirs: Direction8[] = ['S', 'SE', 'E', 'N']
    const baseTime = Date.parse('2026-12-10T10:00:00.000Z')
    manifest.assets.actions.walk = {}
    manifest.history = []

    dirs.forEach((d, idx) => {
      const activeRel = `actions/walk/${d}.png`
      fs.writeFileSync(path.join(projDir, activeRel), greenStrip)
      manifest.assets.actions.walk[d] = {
        file: activeRel,
        cols: 4,
        rows: 1,
        frameCount: 4,
      }
      const histId = `h_legacy_${d}`
      const snapSubDir = path.join(projDir, 'history', histId)
      fs.mkdirSync(snapSubDir, { recursive: true })
      fs.writeFileSync(path.join(snapSubDir, 'payload.png'), greenStrip)
      manifest.history.push({
        id: histId,
        kind: 'action_dir',
        label: `重新生成「行走 · ${d}」前留档`,
        createdAt: new Date(baseTime + idx * 15_000).toISOString(),
        direction: d,
        actionType: 'walk',
        cols: 4,
        rows: 1,
        frameCount: 4,
        hasVideo: true,
        previewUrl: `/api/projects/${created.id}/asset/history/${histId}/payload.png`,
      })
    })
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8')

    // Calling loadProject triggers automatic $0 one-time legacy migration!
    const migrated = store.loadProject(created.id)!
    expect(migrated.assets.actions.walk?.S?.chromaHex).toBe('#00FF00')
    expect(migrated.assets.actions.walk?.E?.chromaHex).toBe('#00FF00')
    const synthesizedBatch = migrated.history.find(
      (h) => h.kind === 'action_batch' && h.actionType === 'walk'
    )
    expect(synthesizedBatch).toBeDefined()
    expect(synthesizedBatch!.directions).toHaveLength(4)
    expect(synthesizedBatch!.chromaHex).toBe('#00FF00')
    expect(synthesizedBatch!.walkEngine).toBe('video_omni')
  })
})
