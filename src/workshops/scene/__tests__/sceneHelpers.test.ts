import { describe, expect, it } from 'vitest'
import type { JobRecord } from '@shared/jobs'
import type { SceneProject } from '@shared/types'
import { adaptRelightAudit } from '@/components/AuditBanner'
import {
  BLOB_BIT_E,
  BLOB_BIT_N,
  BLOB_BIT_NE,
  BLOB_BIT_S,
  BLOB_BIT_W,
  buildGodot4AutoTileTres,
  buildSceneManifestObject,
  buildSceneRelightAuditReport,
  CANONICAL_47_BLOB_MASKS,
  computeGridCellBlobMask,
  formatSceneSlotLabel,
  parseDecomposeProgress,
  reduceToCanonical47Mask,
  resolveBlobMaskQuadrants,
} from '../sceneHelpers'

function makeJob(overrides: Partial<JobRecord>): JobRecord {
  const now = '2026-12-11T10:00:00.000Z'
  return {
    id: 'job_test_1',
    kind: 'scene.decomposeLayers',
    scope: { kind: 'game', gameId: 'game_demo' },
    title: '拆解场景图层',
    input: {},
    locks: ['scene:sc_1/layers'],
    state: 'running',
    items: [],
    costUsd: 0,
    retryable: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

function makeScene(overrides: Partial<SceneProject> = {}): SceneProject {
  const now = '2026-12-11T10:00:00.000Z'
  return {
    version: 1,
    id: 'sc_forest',
    name: '晨雾古林',
    stylePackId: 'style_1',
    perspective: 'topdown_34',
    aspectRatio: '16:9',
    masterPrompt: 'forest ruins',
    tilePrompt: 'moss stone',
    layers: [],
    props: [],
    lastAudit: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

describe('sceneHelpers', () => {
  it('parses 6-stage decomposition progress across explicit items and partial failures', () => {
    const runningJob = makeJob({
      state: 'running',
      items: [
        { key: 'plan', label: '景深规划', state: 'succeeded', costUsd: 0.001, interactions: {}, cancellable: true },
        { key: 'partseg', label: '部件分割', state: 'succeeded', costUsd: 0.03, interactions: {}, cancellable: true },
        { key: 'layer:ground_base', label: '底层地面', state: 'succeeded', costUsd: 0.03, interactions: {}, cancellable: true },
        {
          key: 'layer:mid_pillars',
          label: '中景石柱',
          state: 'running',
          progressMessage: '正在提取中景石柱…',
          costUsd: 0,
          interactions: {},
          cancellable: true,
        },
        { key: 'layer:fg_leaves', label: '前景树叶', state: 'queued', costUsd: 0, interactions: {}, cancellable: true },
        { key: 'semantic_gate', label: '语义门控', state: 'queued', costUsd: 0, interactions: {}, cancellable: true },
        { key: 'optical_anchor', label: '光学对位', state: 'queued', costUsd: 0, interactions: {}, cancellable: true },
        { key: 'audit', label: '审计', state: 'queued', costUsd: 0, interactions: {}, cancellable: true },
      ],
    })

    const parsed = parseDecomposeProgress(runningJob)
    expect(parsed).not.toBeNull()
    expect(parsed!.stages).toHaveLength(6)
    expect(parsed!.stages[0].status).toBe('done')
    expect(parsed!.stages[1].status).toBe('done')
    expect(parsed!.stages[2].status).toBe('running')
    expect(parsed!.stages[3].status).toBe('pending')
    expect(parsed!.layerDoneCount).toBe(1)
    expect(parsed!.layerTotalCount).toBe(3)
    expect(parsed!.activeStageIndex).toBe(2)
    expect(parsed!.percent).toBeGreaterThan(30)
    expect(parsed!.percent).toBeLessThan(70)

    // Partial completion preserves completed vs failed layer counts
    const partialJob = makeJob({
      state: 'partial',
      items: [
        { key: 'layer:l0', label: '底层', state: 'succeeded', costUsd: 0.03, interactions: {}, cancellable: true },
        { key: 'layer:l1', label: '前景', state: 'failed', error: '429 rate limit', costUsd: 0, interactions: {}, cancellable: true },
      ],
    })
    const parsedPartial = parseDecomposeProgress(partialJob)
    expect(parsedPartial!.layerDoneCount).toBe(1)
    expect(parsedPartial!.layerFailedCount).toBe(1)
    expect(parsedPartial!.headline).toContain('部分完成')
  })

  it('handles backend fixed 6-stage keys with single combined stage:layers without misreporting 1 layer', () => {
    const fixedSucceeded = makeJob({
      state: 'succeeded',
      items: [
        { key: 'stage:plan', label: '规划', state: 'succeeded', costUsd: 0.001, interactions: {}, cancellable: true },
        { key: 'stage:part_seg', label: '部件分割', state: 'succeeded', costUsd: 0.03, interactions: {}, cancellable: true },
        { key: 'stage:layers', label: '各图层', state: 'succeeded', costUsd: 0.12, interactions: {}, cancellable: true },
        { key: 'stage:semantic_gate', label: '语义门控', state: 'succeeded', costUsd: 0, interactions: {}, cancellable: true },
        { key: 'stage:optical_anchor', label: '光学对位', state: 'succeeded', costUsd: 0, interactions: {}, cancellable: true },
        { key: 'stage:audit', label: '审计', state: 'succeeded', costUsd: 0.002, interactions: {}, cancellable: true },
      ],
    })
    const parsedDone = parseDecomposeProgress(fixedSucceeded)!
    expect(parsedDone.percent).toBe(100)
    expect(parsedDone.headline).toBe('全部 6 阶段完成')
    expect(parsedDone.headline).not.toContain('共 1 层')

    const fixedPartial = makeJob({
      state: 'partial',
      items: [
        { key: 'stage:plan', label: '规划', state: 'succeeded', costUsd: 0.001, interactions: {}, cancellable: true },
        { key: 'stage:part_seg', label: '部件分割', state: 'succeeded', costUsd: 0.03, interactions: {}, cancellable: true },
        { key: 'stage:layers', label: '各图层', state: 'failed', error: '部分层失败', costUsd: 0.06, interactions: {}, cancellable: true },
        { key: 'stage:semantic_gate', label: '语义门控', state: 'skipped', costUsd: 0, interactions: {}, cancellable: true },
        { key: 'stage:optical_anchor', label: '光学对位', state: 'skipped', costUsd: 0, interactions: {}, cancellable: true },
        { key: 'stage:audit', label: '审计', state: 'skipped', costUsd: 0, interactions: {}, cancellable: true },
      ],
    })
    const parsedPartial = parseDecomposeProgress(fixedPartial)!
    expect(parsedPartial.headline).toContain('部分完成')
    expect(parsedPartial.headline).not.toContain('0/1 层')
  })

  it('infers stage progress from text progressMessage when job uses a single combined item', () => {
    const job = makeJob({
      state: 'running',
      items: [
        {
          key: 'decompose',
          label: '拆层流水线',
          state: 'running',
          progressMessage: '正在执行语义门控裁剪越界像素…',
          costUsd: 0,
          interactions: {},
          cancellable: true,
        },
      ],
    })
    const parsed = parseDecomposeProgress(job)!
    expect(parsed.stages[0].status).toBe('done')
    expect(parsed.stages[1].status).toBe('done')
    expect(parsed.stages[2].status).toBe('done')
    expect(parsed.stages[3].status).toBe('running')
    expect(parsed.stages[4].status).toBe('pending')
    expect(parsed.stages[5].status).toBe('pending')
  })

  it('produces exact 47 canonical blob autotile masks and detects concave inner corners', () => {
    expect(CANONICAL_47_BLOB_MASKS).toHaveLength(47)
    expect(CANONICAL_47_BLOB_MASKS[0]).toBe(0)
    expect(CANONICAL_47_BLOB_MASKS[CANONICAL_47_BLOB_MASKS.length - 1]).toBe(255)

    // Diagonal NE bit without N or E must be stripped
    expect(reduceToCanonical47Mask(BLOB_BIT_NE)).toBe(0)
    expect(reduceToCanonical47Mask(BLOB_BIT_N | BLOB_BIT_NE)).toBe(BLOB_BIT_N)
    expect(reduceToCanonical47Mask(BLOB_BIT_N | BLOB_BIT_E | BLOB_BIT_NE)).toBe(
      BLOB_BIT_N | BLOB_BIT_E | BLOB_BIT_NE
    )

    // L-shaped grid where (1,1) has N=1 and E=1 but NE=0 -> inner concave top-right corner
    const grid = [
      [0, 1, 0],
      [0, 1, 1],
      [0, 0, 0],
    ]
    const mask = computeGridCellBlobMask(grid, 1, 1)
    expect(mask).toBe(BLOB_BIT_N | BLOB_BIT_E)

    const quads = resolveBlobMaskQuadrants(mask)
    expect(quads.tr.isInnerCorner).toBe(true)
    expect(quads.bl.isInnerCorner).toBe(false)
    expect(quads.bl.srcCol).toBe(0)
    expect(quads.bl.srcRow).toBe(2)

    // Fully surrounded interior cell (all 8 neighbors = 1) -> all 4 quadrants sample center (1,1)
    const fullQuads = resolveBlobMaskQuadrants(255)
    for (const q of [fullQuads.tl, fullQuads.tr, fullQuads.bl, fullQuads.br]) {
      expect(q.srcCol).toBe(1)
      expect(q.srcRow).toBe(1)
      expect(q.isInnerCorner).toBe(false)
    }

    // Isolated island cell -> cardinal bits 0
    expect(computeGridCellBlobMask([[0, 0, 0], [0, 1, 0], [0, 0, 0]], 1, 1)).toBe(0)
    expect(BLOB_BIT_S | BLOB_BIT_W).toBe(80)
  })

  it('formats all scene version slots into clear Chinese labels', () => {
    const names = { ground_base: '底层地面', fg_trees: '前景古树' }
    expect(formatSceneSlotLabel('master', names)).toBe('定调原图')
    expect(formatSceneSlotLabel('tile', names)).toBe('无缝地砖')
    expect(formatSceneSlotLabel('layers', names)).toBe('拆层批次（整套图层）')
    expect(formatSceneSlotLabel('autotile:island_3x3', names)).toBe('自动砖 · 3×3 岛屿')
    expect(formatSceneSlotLabel('autotile:platform_3tile', names)).toBe('自动砖 · 3 格平台')
    expect(formatSceneSlotLabel('layer:fg_trees', names)).toBe('图层 · 前景古树')
    expect(formatSceneSlotLabel('relight:golden:ground_base', names)).toBe('重光照 · 暮光 · 底层地面')
    expect(formatSceneSlotLabel('relight:master', names)).toBe('重光照 · 主场景 PBR')
    expect(formatSceneSlotLabel('relight:golden:master', names)).toBe('重光照 · 暮光 · 主场景 PBR')
    expect(formatSceneSlotLabel('relight:fg_trees', names)).toBe('重光照 · 前景古树')
  })

  it('builds relight audit report compatible with adaptRelightAudit for both partial failures and ready maps', () => {
    const scene = makeScene({
      relightMaps: {
        normalUrl: '/api/assets/scene/sc_forest/v/v1/normals.png?gameId=g1',
        depthMetalUrl: '/api/assets/scene/sc_forest/v/v1/depth_metal.png?gameId=g1',
      },
    })

    const readyRaw = buildSceneRelightAuditReport({ scene, latestRelightJob: null })
    expect(readyRaw).not.toBeNull()
    const readyAdapted = adaptRelightAudit(readyRaw!)
    expect(readyAdapted.verdict).toBe('pass')

    const partialRelightJob = makeJob({
      kind: 'scene.relight',
      state: 'partial',
      items: [
        { key: 'relight:l0', label: '底层地面', state: 'succeeded', costUsd: 0.03, interactions: {}, cancellable: true },
        { key: 'relight:l1', label: '前景古树', state: 'failed', error: 'timeout', costUsd: 0, interactions: {}, cancellable: true },
      ],
    })
    const partialRaw = buildSceneRelightAuditReport({
      scene,
      latestRelightJob: partialRelightJob,
    })
    const partialAdapted = adaptRelightAudit(partialRaw!)
    expect(partialAdapted.verdict).toBe('fail')
    expect(partialAdapted.issues).toHaveLength(1)
    expect(partialAdapted.issues[0].tag).toBe('前景古树')
  })

  it('builds Godot 4 TileSet .tres and scene manifest JSON accurately', () => {
    const tres = buildGodot4AutoTileTres({
      sceneId: 'sc_forest',
      cols: 3,
      rows: 3,
      mode: 'island_3x3',
    })
    expect(tres).toContain('[gd_resource type="TileSet"')
    expect(tres).toContain('res://sc_forest_auto_tile.png')
    expect(tres).toContain('3 columns x 3 rows')

    const manifest = buildSceneManifestObject(makeScene({ sceneHeightHeroes: 5.0 }))
    expect(manifest.id).toBe('sc_forest')
    expect(manifest.sceneHeightHeroes).toBe(5.0)
    expect(manifest.aspectRatio).toBe('16:9')
  })
})
