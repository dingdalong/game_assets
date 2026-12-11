import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Request, Response } from 'express'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveSteps, SCENE_STEPS } from '../../../shared/pipelines.js'
import type {
  SceneDecompositionPlan,
  SceneReadabilityAudit,
  SeamlessTileSeamMetrics,
} from '../../../shared/types.js'
import { createAssetRouter } from '../../assets/assetRoutes.js'
import { findDownstreamLineage, getAssetRegistryEntry } from '../../assets/registry.js'
import { createCharacterStore } from '../characterStore.js'
import {
  createSceneStore,
  parseSceneSlot,
  sanitizeSceneId,
  SCENE_LAYERS_BATCH_SLOT,
  SCENE_MASTER_SLOT,
  SCENE_RELIGHT_MASTER_LAYER_ID,
  SCENE_TILE_SLOT,
  sceneAutoTileSlot,
  sceneLayerSlot,
  sceneObjectSlot,
  sceneRelightSlot,
  summarizeSceneProgress,
} from '../sceneStore.js'

const tempDirs: string[] = []

function makeTempDir(prefix = 'pf-scenestore-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makePngBuffer(
  width: number,
  height: number,
  bgRgba: [number, number, number, number],
  fgRgba: [number, number, number, number] = [210, 80, 50, 255]
): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      const inCenter = x >= width * 0.3 && x < width * 0.7 && y >= height * 0.25 && y < height * 0.8
      const c = inCenter ? fgRgba : bgRgba
      png.data[idx] = c[0]
      png.data[idx + 1] = c[1]
      png.data[idx + 2] = c[2]
      png.data[idx + 3] = c[3]
    }
  }
  return PNG.sync.write(png)
}

function makePlan(labelPrefix: string, layerIds: string[]): SceneDecompositionPlan {
  return {
    layerCount: layerIds.length,
    rationale: `${labelPrefix} plan`,
    createdAt: new Date().toISOString(),
    layers: layerIds.map((id, idx) => ({
      id,
      index: idx,
      label: `${labelPrefix}-${id}`,
      role: idx === 0 ? 'ground_base' : idx === layerIds.length - 1 ? 'foreground' : 'midground',
      isOpaque: idx === 0,
      parallaxSpeed: idx === 0 ? 0.6 : 1.0 + idx * 0.1,
      inFrontOfCharacter: idx === layerIds.length - 1,
      keepObjects: [id],
      removeObjects: [],
      inpaintHint: 'clean',
    })),
  }
}

function makeAudit(score: number, summary: string): SceneReadabilityAudit {
  return {
    styleCohesionScore: score,
    figureGroundScore: score,
    layerCleanlinessScore: score,
    passed: score >= 75,
    strictPass: score >= 85,
    summary,
    suggestions: [],
    pixelMetrics: null,
  }
}

interface MockRouteResult {
  statusCode: number
  headers: Record<string, string>
  jsonBody?: unknown
  sentFile?: { absPath: string; options: Record<string, unknown> }
}

async function invokeAssetRouter(
  router: ReturnType<typeof createAssetRouter>,
  urlPath: string
): Promise<MockRouteResult> {
  const parsed = new URL(urlPath, 'http://localhost')
  const query: Record<string, string> = {}
  parsed.searchParams.forEach((v, k) => {
    query[k] = v
  })
  const headers: Record<string, string> = {}
  const result: MockRouteResult = { statusCode: 200, headers }

  await new Promise<void>((resolve, reject) => {
    const req = {
      method: 'GET',
      url: parsed.pathname + parsed.search,
      originalUrl: parsed.pathname + parsed.search,
      path: parsed.pathname,
      query,
      params: {},
      headers: {},
      header: () => undefined,
    } as unknown as Request

    const res = {
      statusCode: 200,
      status(code: number) {
        result.statusCode = code
        return res
      },
      setHeader(name: string, val: string) {
        headers[name.toLowerCase()] = String(val)
        return res
      },
      getHeader(name: string) {
        return headers[name.toLowerCase()]
      },
      json(body: unknown) {
        result.jsonBody = body
        resolve()
        return res
      },
      sendFile(absPath: string, opts?: Record<string, unknown>) {
        result.sentFile = { absPath, options: opts || {} }
        resolve()
        return res
      },
    } as unknown as Response

    router(req, res, (err?: unknown) => {
      if (err) reject(err)
      else {
        result.statusCode = 404
        resolve()
      }
    })
  })

  return result
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('sceneStore', () => {
  it('stores versioned master/tile/autotile/relight/object slots with per-version chromaSource and immutable URLs', () => {
    const dir = makeTempDir('pf-scene-slots-')
    const gameId = 'game_alpha'
    const store = createSceneStore(dir, { gameId })

    const created = store.create({
      name: '晨雾古林遗迹',
      stylePackId: 'style_hd',
      aspectRatio: '16:9',
      sceneHeightHeroes: 4.5,
      tileSpanUnits: 4,
      masterPrompt: 'misty ruins courtyard',
    })

    expect(created.id).toBeTruthy()
    expect(created.progress).toEqual({
      hasMaster: false,
      hasLayers: false,
      hasPlaytested: false,
    })

    // 1. Master versions: verify per-version chromaSource detection (#00FF00 -> #FF00FF -> transparent)
    const greenPng = makePngBuffer(24, 24, [0, 255, 0, 255], [160, 40, 40, 255])
    const magentaPng = makePngBuffer(24, 24, [255, 0, 255, 255], [40, 120, 220, 255])
    const opaqueScenePng = makePngBuffer(24, 24, [45, 70, 62, 255], [190, 175, 130, 255])

    const m1 = store.saveMasterVersion(created.id, {
      pngBuffer: greenPng,
      label: '定调 v1 绿底',
      aspectRatio: '16:9',
      jobId: 'job_m1',
    })
    expect(m1.version.slot).toBe(SCENE_MASTER_SLOT)
    expect(m1.version.meta.chromaSource).toBe('#00FF00')
    expect(m1.view.masterChromaSource).toBe('#00FF00')
    expect(m1.view.masterUrl).toBe(
      `/api/assets/scene/${created.id}/v/${m1.version.id}/image.png?gameId=${gameId}`
    )

    const m2 = store.saveMasterVersion(created.id, {
      pngBuffer: magentaPng,
      label: '定调 v2 粉底',
      aspectRatio: '1:1',
    })
    expect(m2.version.meta.chromaSource).toBe('#FF00FF')
    expect(m2.view.aspectRatio).toBe('1:1')

    const m3 = store.saveMasterVersion(created.id, {
      pngBuffer: opaqueScenePng,
      label: '定调 v3 实景',
      aspectRatio: '16:9',
    })
    expect(m3.version.meta.chromaSource).toBe('transparent')
    expect(m3.view.activeMasterVersionId).toBe(m3.version.id)

    // Switch back to m1 -> chromaSource & aspectRatio & bytes restore cleanly without losing m2/m3
    const restoredM1 = store.activateVersion(created.id, m1.version.id)
    expect(restoredM1.activeMasterVersionId).toBe(m1.version.id)
    expect(restoredM1.masterChromaSource).toBe('#00FF00')
    expect(restoredM1.versions.filter((v) => v.slot === SCENE_MASTER_SLOT)).toHaveLength(3)
    const activeMasterBuf = store.readActiveFileBuffer(created.id, SCENE_MASTER_SLOT)
    expect(activeMasterBuf && Buffer.compare(activeMasterBuf.buffer, greenPng)).toBe(0)

    // 2. Tile versions with seam metrics restored per version
    const tileMetricsV1: SeamlessTileSeamMetrics = {
      scoreX: 2.1,
      scoreY: 1.9,
      overallScore: 2.1,
      passed: false,
      verdict: 'visible_seam',
      measuredAt: new Date().toISOString(),
    }
    const tileMetricsV2: SeamlessTileSeamMetrics = {
      scoreX: 1.12,
      scoreY: 1.08,
      overallScore: 1.12,
      passed: true,
      verdict: 'seamless',
      measuredAt: new Date().toISOString(),
    }
    const t1 = store.saveTileVersion(created.id, {
      pngBuffer: opaqueScenePng,
      tilePrompt: 'mossy stone floor',
      tileSeamMetrics: tileMetricsV1,
      label: '初版地砖',
    })
    const t2 = store.saveTileVersion(created.id, {
      pngBuffer: greenPng,
      tileSeamMetrics: tileMetricsV2,
      label: '修缝后地砖',
    })
    expect(t2.view.tileUrl).toBe(
      `/api/assets/scene/${created.id}/v/${t2.version.id}/image.png?gameId=${gameId}`
    )
    expect(t2.view.tileSeamMetrics?.passed).toBe(true)

    const backToT1 = store.activateVersion(created.id, t1.version.id)
    expect(backToT1.tileSeamMetrics?.verdict).toBe('visible_seam')

    // 3. Auto-tile slots coexist per mode (`autotile:island_3x3` & `autotile:platform_3tile`)
    const atIsland = store.saveAutoTileVersion(created.id, {
      mode: 'island_3x3',
      prompt: 'grass island',
      cols: 3,
      rows: 3,
      pngBuffer: opaqueScenePng,
    })
    const atPlatform = store.saveAutoTileVersion(created.id, {
      mode: 'platform_3tile',
      prompt: 'stone bridge',
      cols: 3,
      rows: 1,
      pngBuffer: greenPng,
    })
    expect(atIsland.version.slot).toBe(sceneAutoTileSlot('island_3x3'))
    expect(atPlatform.version.slot).toBe(sceneAutoTileSlot('platform_3tile'))
    expect(atPlatform.view.autoTile?.mode).toBe('platform_3tile')
    expect(atPlatform.view.autoTiles.island_3x3?.imageUrl).toContain(
      `/api/assets/scene/${created.id}/v/${atIsland.version.id}/auto_tile.png?gameId=${gameId}`
    )
    expect(atPlatform.view.autoTiles.platform_3tile?.imageUrl).toContain(
      `/api/assets/scene/${created.id}/v/${atPlatform.version.id}/auto_tile.png?gameId=${gameId}`
    )

    // 4. Relight slots: master PBR maps (`relight:master`) + per-layer multi-mood coexistence (`relight:<layerId>`)
    const normPng = makePngBuffer(16, 16, [128, 128, 255, 255], [160, 128, 240, 255])
    const depthPng = makePngBuffer(16, 16, [80, 0, 0, 255], [220, 200, 0, 255])
    const withPbr = store.saveSceneRelightMaps(created.id, {
      normalPngBuffer: normPng,
      depthMetalPngBuffer: depthPng,
      relightAudit: {
        passed: true,
        normalQualityScore: 92,
        depthConsistencyScore: 88,
        summary: 'PBR 贴图通过',
      },
    })
    expect(withPbr.relightMaps?.normalUrl).toContain('/normals.png?gameId=game_alpha')
    expect(withPbr.relightMaps?.depthMetalUrl).toContain('/depth_metal.png?gameId=game_alpha')
    expect(withPbr.relightAudit?.normalQualityScore).toBe(92)
    expect(withPbr.relightLayers[SCENE_RELIGHT_MASTER_LAYER_ID]).toBeDefined()

    // Per-layer relight with 2 moods (`candle` + `moon`) coexisting without losing history
    const candleImg = makePngBuffer(16, 16, [0, 0, 0, 0], [255, 180, 80, 255])
    const moonImg = makePngBuffer(16, 16, [0, 0, 0, 0], [110, 150, 245, 255])
    const rCandle = store.saveRelightVersion(created.id, {
      layerId: 'layer_1',
      moodId: 'candle',
      pngBuffer: candleImg,
      label: '烛火重光照',
    })
    const rMoon = store.saveRelightVersion(created.id, {
      layerId: 'layer_1',
      moodId: 'moon',
      pngBuffer: moonImg,
      label: '月夜重光照',
    })
    expect(rCandle.version.slot).toBe(sceneRelightSlot('layer_1'))
    expect(rMoon.view.relightLayers['layer_1']?.moodId).toBe('moon')
    expect(rMoon.view.relightByMood.candle?.['layer_1']?.versionId).toBe(rCandle.version.id)
    expect(rMoon.view.relightByMood.moon?.['layer_1']?.versionId).toBe(rMoon.version.id)

    // Activating candle mood switches active pointer while keeping moon in `relightByMood`
    const backToCandle = store.activateVersion(created.id, rCandle.version.id)
    expect(backToCandle.relightLayers['layer_1']?.moodId).toBe('candle')
    expect(backToCandle.relightByMood.moon?.['layer_1']?.versionId).toBe(rMoon.version.id)

    // 5. Extracted objects (`object:<id>`) CRUD & version replacement
    const objPng1 = makePngBuffer(16, 16, [0, 0, 0, 0], [180, 140, 90, 255])
    const objPng2 = makePngBuffer(16, 16, [0, 0, 0, 0], [220, 190, 110, 255])
    const objSaved = store.saveExtractedObject(created.id, {
      name: '风化石碑',
      prompt: 'weathered stone stele',
      pngBuffer: objPng1,
      placementMode: 'centered',
    })
    expect(objSaved.version.slot).toBe(sceneObjectSlot(objSaved.object.id))
    expect(objSaved.object.imageUrl).toBe(
      `/api/assets/scene/${created.id}/v/${objSaved.version.id}/image.png?gameId=${gameId}`
    )
    expect(objSaved.view.extractedObjects).toHaveLength(1)
    expect(objSaved.view.props).toHaveLength(1)

    const objUpdated = store.replaceExtractedObjectImage(created.id, objSaved.object.id, {
      pngBuffer: objPng2,
      label: '2K 超分石碑',
    })
    expect(store.countSlotVersions(created.id, sceneObjectSlot(objSaved.object.id))).toBe(2)
    expect(objUpdated.object.versionId).toBe(objUpdated.version.id)

    // Slot parser sanity check
    expect(parseSceneSlot('master')).toEqual({ kind: 'master' })
    expect(parseSceneSlot('tile')).toEqual({ kind: 'tile' })
    expect(parseSceneSlot('layers')).toEqual({ kind: 'layers' })
    expect(parseSceneSlot('autotile:island_3x3')).toEqual({ kind: 'autotile', mode: 'island_3x3' })
    expect(parseSceneSlot('layer:bg_0')).toEqual({ kind: 'layer', layerId: 'bg_0' })
    expect(parseSceneSlot('relight:fg_2')).toEqual({ kind: 'relight', layerId: 'fg_2' })
    expect(parseSceneSlot('object:obj_1')).toEqual({ kind: 'object', objectId: 'obj_1' })
    expect(parseSceneSlot('_recomposite')).toBeNull()
  })

  it('archives existing layers into a protected `layers` batch before re-decomposing and restores any historical batch losslessly', () => {
    const dir = makeTempDir('pf-scene-layers-batch-')
    const store = createSceneStore(dir, { gameId: 'game_rpg' })
    const scene = store.create({ name: '古殿拆层测试' })

    const b1Layer0Png = makePngBuffer(16, 16, [40, 50, 60, 255], [70, 80, 90, 255])
    const b1Layer1Png = makePngBuffer(16, 16, [0, 0, 0, 0], [180, 60, 60, 255])
    const b1Layer2Png = makePngBuffer(16, 16, [0, 0, 0, 0], [60, 180, 80, 255])
    const b1RecompPng = makePngBuffer(16, 16, [55, 65, 75, 255])
    const b1HeatmapPng = makePngBuffer(16, 16, [255, 40, 40, 255])
    const b1PartSegPng = makePngBuffer(16, 16, [37, 99, 235, 255])

    const plan1 = makePlan('初次', ['layer_0', 'layer_1', 'layer_2'])
    const audit1 = makeAudit(82, '初次拆层审计')

    // Batch 1: initial 3-layer decomposition
    const batch1Res = store.saveLayersBatch(
      scene.id,
      [
        {
          id: 'layer_0',
          index: 0,
          label: '底层地面',
          role: 'ground_base',
          isOpaque: true,
          transparentRatio: 0,
          parallaxSpeed: 0.6,
          inFrontOfCharacter: false,
          pngBuffer: b1Layer0Png,
        },
        {
          id: 'layer_1',
          index: 1,
          label: '中景石柱',
          role: 'midground',
          isOpaque: false,
          transparentRatio: 0.72,
          parallaxSpeed: 1.0,
          inFrontOfCharacter: false,
          pngBuffer: b1Layer1Png,
        },
        {
          id: 'layer_2',
          index: 2,
          label: '前景藤蔓',
          role: 'foreground',
          isOpaque: false,
          transparentRatio: 0.86,
          parallaxSpeed: 1.25,
          inFrontOfCharacter: true,
          pngBuffer: b1Layer2Png,
        },
      ],
      {
        label: '第 1 次拆层（3 层）',
        decompositionPlan: plan1,
        recompositedPngBuffer: b1RecompPng,
        diffHeatmapPngBuffer: b1HeatmapPng,
        partSegPngBuffer: b1PartSegPng,
        audit: audit1,
      }
    )

    expect(batch1Res.batch.slot).toBe(SCENE_LAYERS_BATCH_SLOT)
    expect(batch1Res.view.layers).toHaveLength(3)
    expect(batch1Res.view.activeLayersBatchVersionId).toBe(batch1Res.batch.id)
    expect(batch1Res.view.recompositedUrl).toContain(`/v/${batch1Res.batch.id}/recomposited.png`)
    expect(batch1Res.view.diffHeatmapUrl).toContain(`/v/${batch1Res.batch.id}/diff_heatmap.png`)
    expect(batch1Res.view.partSegUrl).toContain(`/v/${batch1Res.batch.id}/part_seg.png`)

    // Single-layer resplit on layer_1 diverges active batch, updates recomposite immutably, preserves partSeg
    const b1Layer1ResplitPng = makePngBuffer(16, 16, [0, 0, 0, 0], [240, 120, 40, 255])
    const postResplitRecompPng = makePngBuffer(16, 16, [90, 90, 90, 255])
    const resplitRes = store.saveLayerVersion(scene.id, {
      id: 'layer_1',
      index: 1,
      label: '中景石柱（重拆）',
      role: 'midground',
      isOpaque: false,
      transparentRatio: 0.78,
      parallaxSpeed: 1.0,
      inFrontOfCharacter: false,
      pngBuffer: b1Layer1ResplitPng,
      recompositedPngBuffer: postResplitRecompPng,
      audit: makeAudit(91, '单层重拆后审计'),
    })
    expect(resplitRes.view.activeLayersBatchVersionId).toBeNull()
    expect(resplitRes.view.recompositedUrl).not.toBe(batch1Res.view.recompositedUrl)
    // Stage 0 partSeg from Batch 1 remains readable for subsequent single-layer resplits
    const partSegStillReadable = store.readDiagnosticFileBuffer(scene.id, 'partSeg')
    expect(partSegStillReadable && Buffer.compare(partSegStillReadable.buffer, b1PartSegPng)).toBe(0)

    // Archive current diverged layers before re-decomposition -> creates Batch 2 (idempotent on second call)
    const archived = store.archiveCurrentLayersAsBatch(scene.id, { label: '重拆前旧图层快照' })
    expect(archived).not.toBeNull()
    expect(archived!.created).toBe(true)
    const archivedAgain = store.archiveCurrentLayersAsBatch(scene.id)
    expect(archivedAgain?.created).toBe(false)
    expect(archivedAgain?.batch.id).toBe(archived!.batch.id)

    // Re-decompose into a completely different 2-layer layout -> Batch 3
    const b3BgPng = makePngBuffer(16, 16, [15, 25, 45, 255])
    const b3FgPng = makePngBuffer(16, 16, [0, 0, 0, 0], [100, 220, 255, 255])
    const plan3 = makePlan('重拆新版', ['sky_base', 'neon_fg'])
    const audit3 = makeAudit(95, '新版 2 层审计')

    const batch3Res = store.saveLayersBatch(
      scene.id,
      [
        {
          id: 'sky_base',
          index: 0,
          label: '夜空底层',
          role: 'ground_base',
          isOpaque: true,
          transparentRatio: 0,
          parallaxSpeed: 0.45,
          inFrontOfCharacter: false,
          pngBuffer: b3BgPng,
        },
        {
          id: 'neon_fg',
          index: 1,
          label: '前景霓虹牌',
          role: 'foreground',
          isOpaque: false,
          transparentRatio: 0.88,
          parallaxSpeed: 1.3,
          inFrontOfCharacter: true,
          pngBuffer: b3FgPng,
        },
      ],
      {
        label: '第 2 次拆层（2 层）',
        decompositionPlan: plan3,
        audit: audit3,
      }
    )

    expect(batch3Res.view.layers.map((l) => l.id)).toEqual(['sky_base', 'neon_fg'])
    expect(batch3Res.view.versions.filter((v) => v.slot === SCENE_LAYERS_BATCH_SLOT)).toHaveLength(3)

    // Old layer versions referenced by Batch 1 & Batch 2 MUST be protected from manual deletion
    const oldLayer1V1Id = batch1Res.layerVersions.layer_1.id
    expect(() => store.deleteVersion(scene.id, oldLayer1V1Id)).toThrow(/仍被批次/)

    // 1-click activate Batch 1 -> atomically restores original 3 layers, original v1 bytes, Plan 1, Audit 1 & Batch 1 diagnostics
    const restoredB1 = store.activateVersion(scene.id, batch1Res.batch.id)
    expect(restoredB1.activeLayersBatchVersionId).toBe(batch1Res.batch.id)
    expect(restoredB1.layers.map((l) => l.id)).toEqual(['layer_0', 'layer_1', 'layer_2'])
    expect(restoredB1.layers[1].versionId).toBe(oldLayer1V1Id)
    expect(restoredB1.decompositionPlan?.rationale).toBe(plan1.rationale)
    expect(restoredB1.lastAudit?.summary).toBe('初次拆层审计')
    expect(restoredB1.recompositedUrl).toBe(batch1Res.view.recompositedUrl)
    const restoredL1Bytes = store.readActiveFileBuffer(scene.id, sceneLayerSlot('layer_1'))
    expect(restoredL1Bytes && Buffer.compare(restoredL1Bytes.buffer, b1Layer1Png)).toBe(0)

    // 1-click activate archived Batch 2 -> restores resplit layer_1 bytes & post-resplit recomposite
    const restoredB2 = store.activateVersion(scene.id, archived!.batch.id)
    expect(restoredB2.layers[1].versionId).toBe(resplitRes.version.id)
    const restoredL1V2Bytes = store.readActiveFileBuffer(scene.id, sceneLayerSlot('layer_1'))
    expect(restoredL1V2Bytes && Buffer.compare(restoredL1V2Bytes.buffer, b1Layer1ResplitPng)).toBe(0)
    const restoredB2Recomp = store.readDiagnosticFileBuffer(scene.id, 'recomposited')
    expect(restoredB2Recomp && Buffer.compare(restoredB2Recomp.buffer, postResplitRecompPng)).toBe(0)

    // 1-click activate Batch 3 -> switches cleanly back to 2-layer layout
    const restoredB3 = store.activateVersion(scene.id, batch3Res.batch.id)
    expect(restoredB3.layers.map((l) => l.id)).toEqual(['sky_base', 'neon_fg'])
    expect(restoredB3.decompositionPlan?.rationale).toBe(plan3.rationale)
  })

  it('enforces star/active/batch version deletion protection and supports progress summarization + syncExport', () => {
    const dir = makeTempDir('pf-scene-star-progress-')
    const store = createSceneStore(dir, { gameId: 'game_star' })
    const scene = store.create({ name: '版本保护测试' })

    // Step gating via SCENE_STEPS
    expect(resolveSteps(SCENE_STEPS, summarizeSceneProgress(scene)).map((s) => s.state)).toEqual([
      'ready',
      'locked',
      'locked',
    ])

    const png1 = makePngBuffer(16, 16, [0, 255, 0, 255])
    const png2 = makePngBuffer(16, 16, [255, 0, 255, 255])
    const v1 = store.saveMasterVersion(scene.id, { pngBuffer: png1, label: 'v1' })
    const v2 = store.saveMasterVersion(scene.id, { pngBuffer: png2, label: 'v2' })

    expect(resolveSteps(SCENE_STEPS, v2.view.progress).map((s) => s.state)).toEqual([
      'done',
      'ready',
      'ready',
    ])

    // Active version cannot be deleted
    expect(() => store.deleteVersion(scene.id, v2.version.id)).toThrow(/当前正在使用的版本不能删除/)

    // Star v1 -> starred version cannot be deleted
    const starredView = store.starVersion(scene.id, v1.version.id, true)
    expect(starredView.versions.find((v) => v.id === v1.version.id)?.starred).toBe(true)
    expect(() => store.deleteVersion(scene.id, v1.version.id)).toThrow(/已星标保护的版本不能删除/)

    // Unstar v1 -> now deletable
    store.starVersion(scene.id, v1.version.id, false)
    const afterDel = store.deleteVersion(scene.id, v1.version.id)
    expect(afterDel.versions.filter((v) => v.slot === SCENE_MASTER_SLOT)).toHaveLength(1)

    // Starred object slot cannot be deleted until unstarred
    const obj = store.saveExtractedObject(scene.id, {
      name: '神殿火盆',
      prompt: 'temple brazier',
      pngBuffer: png1,
    })
    store.starVersion(scene.id, obj.version.id, true)
    expect(() => store.deleteExtractedObject(scene.id, obj.object.id)).toThrow(/星标保护/)
    store.starVersion(scene.id, obj.version.id, false)
    const afterObjDel = store.deleteExtractedObject(scene.id, obj.object.id)
    expect(afterObjDel.extractedObjects).toHaveLength(0)

    // Layers + syncExport -> completes all 3 steps in SCENE_STEPS
    store.saveLayersBatch(scene.id, [
      {
        id: 'layer_0',
        index: 0,
        label: '地面',
        role: 'ground_base',
        isOpaque: true,
        transparentRatio: 0,
        parallaxSpeed: 1,
        inFrontOfCharacter: false,
        pngBuffer: png1,
      },
    ])
    const exportDir = makeTempDir('pf-scene-export-')
    const syncRes = store.syncExport(scene.id, {
      targetDir: exportDir,
      createSubfolder: true,
      subfolderSlug: 'ruins_export',
      files: [{ relativePath: 'manifest.json', encoding: 'utf8', content: '{"ok":true}' }],
    })
    expect(syncRes.ok).toBe(true)
    expect(fs.existsSync(path.join(syncRes.outputDir, 'manifest.json'))).toBe(true)

    const finalView = store.getView(scene.id)!
    expect(finalView.lastSyncedAt).toBeTruthy()
    expect(resolveSteps(SCENE_STEPS, finalView.progress).map((s) => s.state)).toEqual([
      'done',
      'done',
      'done',
    ])
  })

  it('registers `scene` in asset registry, tracks cross-asset lineage, serves immutable files via assetRoutes, and blocks path traversal', async () => {
    const gamesRoot = makeTempDir('pf-games-scene-')
    const gameId = 'game_world'
    const scenesDir = path.join(gamesRoot, gameId, 'scenes')
    const charsDir = path.join(gamesRoot, gameId, 'characters')

    const sceneStore = createSceneStore(scenesDir, { gameId })
    const charStore = createCharacterStore(charsDir, { gameId })

    const entry = getAssetRegistryEntry('scene')
    expect(entry).toBeDefined()
    expect(entry?.scopeKind).toBe('game')
    expect(entry?.primarySlot).toBe('master')
    expect(entry?.exportSlots).toEqual(['master', 'tile', 'layers'])

    const pngBuf = makePngBuffer(24, 24, [0, 255, 0, 255], [180, 90, 40, 255])
    const scene = sceneStore.create({ name: '王城石桥' })
    const { version: masterVer } = sceneStore.saveMasterVersion(scene.id, { pngBuffer: pngBuf })
    const { object } = sceneStore.saveExtractedObject(scene.id, {
      name: '石桥路灯',
      prompt: 'stone bridge lantern',
      pngBuffer: pngBuf,
    })

    // Promote scene object to prop -> records lineage on scene so `findDownstreamLineage` finds it
    const afterPromote = sceneStore.markObjectPromotedToProp(scene.id, object.id, {
      propId: 'prop_lantern_01',
      propName: '石桥路灯',
    })
    expect(afterPromote.extractedObjects[0].promotedPropId).toBe('prop_lantern_01')
    expect(afterPromote.lineage).toContainEqual(
      expect.objectContaining({
        ref: { kind: 'prop', id: 'prop_lantern_01', slot: 'base' },
        relation: 'promoted_to_prop',
      })
    )

    const ctx = { scope: { kind: 'game' as const, gameId }, gamesRootDir: gamesRoot }
    const propRefs = findDownstreamLineage(ctx, { kind: 'prop', id: 'prop_lantern_01' })
    expect(propRefs).toHaveLength(1)
    expect(propRefs[0].ref).toEqual({ kind: 'scene', id: scene.id })
    expect(propRefs[0].relation).toBe('promoted_to_prop')

    // Reverse check: a character referencing this scene protects the scene from unguarded deletion
    const hero = charStore.create({
      name: '守桥骑士',
      config: {
        prompt: 'bridge knight',
        style: 'anime_cel',
        perspective: 'topdown_34',
        spriteSize: 256,
        directionMode: 'mirror_5',
        walkFrameCount: 6,
        walkEngine: 'nb3_mocap_strip',
        sourceRenderMode: 'hd_2d_art',
      },
      lineage: [
        {
          ref: { kind: 'scene', id: scene.id },
          relation: 'featured_in_scene',
          label: '场景试跑主角',
        },
      ],
    })
    const sceneDownstream = findDownstreamLineage(ctx, { kind: 'scene', id: scene.id })
    expect(sceneDownstream).toHaveLength(1)
    expect(sceneDownstream[0].ref).toEqual({ kind: 'character', id: hero.id })

    // Serve immutable file via `assetRoutes.ts` (L-012 compliant)
    const router = createAssetRouter({
      gamesRootDir: gamesRoot,
      verifyGameExists: (id) => id === gameId,
    })

    const okRes = await invokeAssetRouter(
      router,
      `/api/assets/scene/${scene.id}/v/${masterVer.id}/image.png?gameId=${gameId}`
    )
    expect(okRes.statusCode).toBe(200)
    expect(okRes.headers['cache-control']).toBeUndefined()
    expect(okRes.sentFile?.options).toMatchObject({
      dotfiles: 'allow',
      maxAge: 31_536_000 * 1000,
      immutable: true,
      headers: { 'Content-Type': 'image/png' },
    })
    expect(Buffer.compare(fs.readFileSync(okRes.sentFile!.absPath), pngBuf)).toBe(0)

    // Missing file -> 404 without Cache-Control
    const notFoundRes = await invokeAssetRouter(
      router,
      `/api/assets/scene/${scene.id}/v/${masterVer.id}/missing.png?gameId=${gameId}`
    )
    expect(notFoundRes.statusCode).toBe(404)
    expect(notFoundRes.headers['cache-control']).toBeUndefined()

    // Encoded traversal -> 400 without Cache-Control
    const traversalRes = await invokeAssetRouter(
      router,
      `/api/assets/scene/${scene.id}/v/${masterVer.id}/..%2F..%2Fasset.json?gameId=${gameId}`
    )
    expect(traversalRes.statusCode).toBe(400)
    expect(traversalRes.headers['cache-control']).toBeUndefined()

    // Store-level path traversal & input validation guards
    expect(sanitizeSceneId('  ../My Forest!! ')).toBe('my_forest')
    expect(sceneStore.getView('../escape')).toBeNull()
    expect(sceneStore.deleteScene('../escape')).toBe(false)
    expect(sceneStore.resolveSceneAssetPath(scene.id, '../../etc/passwd')).toBeNull()
    expect(() => sceneStore.resolveAssetFile('../escape', masterVer.id, 'image.png')).toThrow(
      /非法场景目录路径/
    )
    expect(() => sceneStore.resolveAssetFile(scene.id, '../bad', 'image.png')).toThrow(/越界/)
    expect(() => sceneStore.resolveAssetFile(scene.id, masterVer.id, '../../asset.json')).toThrow(
      /越界/
    )
    expect(() => sceneStore.saveRelightVersion(scene.id, { layerId: 'layer_0' })).toThrow(
      /至少需要提供/
    )
    expect(() => sceneStore.saveLayersBatch(scene.id, [])).toThrow(/至少需要包含 1 个图层/)

    // Registry rename & remove work end-to-end
    entry!.store.rename!(ctx, scene.id, '王城古石桥')
    expect(sceneStore.getView(scene.id)?.name).toBe('王城古石桥')
    expect(entry!.store.exists(ctx, scene.id)).toBe(true)
    expect(entry!.store.remove!(ctx, scene.id)).toBe(true)
    expect(entry!.store.exists(ctx, scene.id)).toBe(false)
  })
})
