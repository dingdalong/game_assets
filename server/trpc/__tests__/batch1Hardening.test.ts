import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import {
  createJobEngine,
  defineJobKind,
  JobLockConflictError,
  toWireJobRecord,
} from '../../jobs/jobEngine.js'
import { createGeminiFilesCache } from '../../services/geminiFiles.js'
import { createCharacterStore } from '../../storage/characterStore.js'
import {
  assertSafeNormalizedId,
  assertSafeResourceId,
  deduplicateLineage,
  getJobInputsDirForScope,
  getUploadsDirForScope,
  hasUnsafeRawId,
  resolvePngBuffer,
  resolveUploadFilePath,
} from '../../storage/fsUtils.js'
import { createGameProjectStore } from '../../storage/gameProjectStore.js'
import { createSceneStore } from '../../storage/sceneStore.js'
import { createStylePackStore } from '../../storage/stylePackStore.js'
import { createVersionStore } from '../../storage/versionStore.js'
import { createGamesRouter } from '../routers/games.js'
import { createMotionsRouter } from '../routers/motions.js'
import { createSystemRouter } from '../routers/system.js'
import { createCallerFactory, router } from '../trpc.js'

const tmpDirs: string[] = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-b1-'))
  tmpDirs.push(dir)
  return dir
}

function makePngBuffer(r = 255, g = 0, b = 255, a = 255): Buffer {
  const png = new PNG({ width: 8, height: 8 })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r
    png.data[i + 1] = g
    png.data[i + 2] = b
    png.data[i + 3] = a
  }
  return PNG.sync.write(png)
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Batch 1.1: Unified ID validation, lineage dedup, and single-write character draft patch', () => {
  it('enforces consistent trimming and traversal/dot/underscore rejection in fsUtils', () => {
    for (const bad of ['', '   ', '.hidden', '_jobs', '../etc', 'a/b', 'a\\b', 'a\0b']) {
      expect(hasUnsafeRawId(bad)).toBe(true)
      expect(() => assertSafeResourceId(bad, '资源 ID')).toThrow(/非法资源 ID/)
    }
    expect(hasUnsafeRawId('  hero_01  ')).toBe(false)
    expect(assertSafeResourceId('  hero_01  ', '角色 ID')).toBe('hero_01')
    expect(assertSafeNormalizedId('  Hero_01 ', '游戏项目 ID', 'game')).toBe('hero_01')
    expect(() => assertSafeNormalizedId('!!!', '游戏项目 ID', 'game')).toThrow(/非法的游戏项目 ID/)
  })

  it('deduplicates lineage entries and resolves PNG buffers cleanly', () => {
    const deduped = deduplicateLineage([
      { ref: { kind: 'character', id: 'c1', slot: 'master' }, relation: 'derived_from', label: 'A' },
      { ref: { kind: 'character', id: 'c1', slot: 'master' }, relation: 'derived_from', label: 'A2' },
      { ref: { kind: 'character', id: 'c2' }, relation: 'uses_body' },
      null,
      { ref: { kind: '', id: 'bad' } },
    ])
    expect(deduped).toHaveLength(2)
    expect(deduped[0].ref.id).toBe('c1')
    expect(deduped[1].ref.id).toBe('c2')

    const buf = makePngBuffer(10, 20, 30, 255)
    expect(resolvePngBuffer({ pngBuffer: buf }).equals(buf)).toBe(true)
    expect(
      resolvePngBuffer({ imageDataUrl: `data:image/png;base64,${buf.toString('base64')}` }).equals(
        buf
      )
    ).toBe(true)
    expect(() => resolvePngBuffer({})).toThrow(/缺少有效/)
  })

  it('applies multi-action/direction draft patch in a single asset.json write', () => {
    const tmp = makeTmpDir()
    const store = createCharacterStore(path.join(tmp, 'characters'), { gameId: 'g1' })
    const created = store.create({
      id: 'hero_batch',
      name: '初始英雄',
      config: {
        prompt: 'knight',
        style: 'hd_2d',
        perspective: 'topdown_34',
        sourceRenderMode: 'hd_2d_art',
        spriteSize: 128,
        directionMode: 'mirror_5',
        actionEngine: 'video_omni',
        actionFrameCount: 8,
      },
    })

    const writeSpy = vi.spyOn(fs, 'writeFileSync')
    writeSpy.mockClear()

    const updated = store.applyDraftPatch(created.id, {
      name: '批量英雄',
      actionOffsets: {
        walk: {
          S: [{ dx: 1, dy: -2 }],
          E: [{ dx: 2, dy: 0 }],
          N: [{ dx: 0, dy: 1 }],
        },
        attack: {
          S: [{ dx: -1, dy: 0 }],
          SE: [{ dx: 3, dy: -1 }],
        },
      },
    })

    // All 5 (action, dir) offset maps + name persisted with exactly ONE writeFileSync!
    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(updated.name).toBe('批量英雄')
    expect(updated.actionOffsets.walk?.S).toEqual([{ dx: 1, dy: -2 }])
    expect(updated.actionOffsets.attack?.SE).toEqual([{ dx: 3, dy: -1 }])
  })
})

describe('Batch 1.2: JobEngine bounded retention, O(1) costSummary, upload staging & wire slimming', () => {
  it('enforces maxJobsPerScope & 30d age eviction, stages uploads into _jobs/<id>_inputs, and maintains O(1) costSummary', async () => {
    const tmp = makeTmpDir()
    const gamesRootDir = path.join(tmp, 'games')
    const stylesRootDir = path.join(tmp, 'styles')
    const scope: JobScope = { kind: 'game', gameId: 'game_cap' }
    let fakeNow = Date.parse('2026-12-01T00:00:00.000Z')

    const engine = createJobEngine({
      gamesRootDir,
      stylesRootDir,
      maxJobsPerScope: 3,
      maxJobRetentionMs: 5 * 24 * 60 * 60 * 1000, // 5 days for test
      now: () => fakeNow,
    })

    const uploadKind = defineJobKind({
      kind: 'test.upload',
      input: z.object({
        characterId: z.string(),
        referenceUploadId: z.string().optional(),
        hugePayload: z.string().optional(),
      }),
      locks: (i) => [`test:${i.characterId}`],
      prepare: (input) => ({
        title: `Task ${input.characterId}`,
        items: [{ key: 'main', label: '主项' }],
      }),
      run: async (input, helpers) => {
        await helpers.runItem('main', async (ctx) => {
          if (input.referenceUploadId) {
            // Must resolve staged file inside `_jobs/<jobId>_inputs/` via active JobContext
            const resolved = resolveUploadFilePath(helpers.scope, input.referenceUploadId, {
              gamesRootDir,
              stylesRootDir,
            })
            expect(resolved).toContain(`${ctx.job.id}_inputs`)
            expect(fs.existsSync(resolved)).toBe(true)
          }
          ctx.addCost(0.05)
        })
      },
    })
    engine.register(uploadKind)

    // Write upload file for job 1
    const uploadsDir = getUploadsDirForScope(scope, { gamesRootDir, stylesRootDir })
    fs.mkdirSync(uploadsDir, { recursive: true })
    const uploadId = 'upl_stage_test_1.png'
    fs.writeFileSync(path.join(uploadsDir, uploadId), makePngBuffer(1, 2, 3, 255))

    const job1 = await engine.start(uploadKind, scope, {
      characterId: 'c1',
      referenceUploadId: uploadId,
      hugePayload: 'x'.repeat(20_000),
    })
    // Upload is copied (not moved) into `_jobs/<job1.id>_inputs/` so subsequent jobs can reuse the same uploadId
    expect(fs.existsSync(path.join(uploadsDir, uploadId))).toBe(true)
    expect(
      fs.existsSync(
        path.join(getJobInputsDirForScope(scope, job1.id, { gamesRootDir, stylesRootDir }), uploadId)
      )
    ).toBe(true)
    await engine.waitForJob(scope, job1.id)

    // Reusing the exact same uploadId in a second job (e.g. Character Bible -> Master, or Prop generate -> edit) succeeds!
    fakeNow += 60_000
    const jobReuse = await engine.start(uploadKind, scope, {
      characterId: 'c1_reuse',
      referenceUploadId: uploadId,
    })
    const jobReuseDone = await engine.waitForJob(scope, jobReuse.id)
    expect(jobReuseDone.state).toBe('succeeded')
    expect(
      fs.existsSync(
        path.join(
          getJobInputsDirForScope(scope, jobReuse.id, { gamesRootDir, stylesRootDir }),
          uploadId
        )
      )
    ).toBe(true)

    // Verify wire slimming strips bulky `hugePayload` while preserving `characterId`
    const wire = toWireJobRecord(engine.get(scope, job1.id)!)
    expect((wire.input as Record<string, unknown>).characterId).toBe('c1')
    expect((wire.input as Record<string, unknown>).hugePayload).toBeUndefined()

    // Create 2 more jobs -> total 4 -> oldest (job1) evicted along with its `_inputs` dir!
    for (let idx = 3; idx <= 4; idx++) {
      fakeNow += 60_000
      const j = await engine.start(uploadKind, scope, { characterId: `c${idx}` })
      await engine.waitForJob(scope, j.id)
    }

    const listed = engine.list(scope, { wire: true })
    expect(listed).toHaveLength(3)
    expect(listed.some((j) => j.id === job1.id)).toBe(false)
    expect(
      fs.existsSync(getJobInputsDirForScope(scope, job1.id, { gamesRootDir, stylesRootDir }))
    ).toBe(false)

    // costSummary matches retained 3 jobs ($0.15)
    const summary = engine.costSummary(scope)
    expect(summary.totalJobs).toBe(3)
    expect(summary.runningJobs).toBe(0)
    expect(summary.totalCostUsd).toBeCloseTo(0.15, 4)
    expect(summary.byKind['test.upload']?.count).toBe(3)
    expect(summary.byKind['test.upload']?.costUsd).toBeCloseTo(0.15, 4)

    // Advance clock 10 days (>5d retention) and run a 5th job -> older 3 evicted by age!
    fakeNow += 10 * 24 * 60 * 60 * 1000
    const job5 = await engine.start(uploadKind, scope, { characterId: 'c5' })
    await engine.waitForJob(scope, job5.id)
    expect(engine.list(scope)).toHaveLength(1)
    expect(engine.costSummary(scope).totalJobs).toBe(1)
    expect(engine.costSummary(scope).totalCostUsd).toBeCloseTo(0.05, 4)
  })

  it('prevents two concurrent start() calls with synchronous commit() from acquiring the same lock', async () => {
    const tmp = makeTmpDir()
    const engine = createJobEngine({
      gamesRootDir: path.join(tmp, 'games'),
      stylesRootDir: path.join(tmp, 'styles'),
    })
    let releaseRun!: () => void
    const runGate = new Promise<void>((r) => {
      releaseRun = r
    })
    let commitCount = 0
    const syncCommitKind = defineJobKind({
      kind: 'test.sync_commit',
      input: z.object({ id: z.string() }),
      locks: (i) => [`asset:${i.id}`],
      prepare: (input) => ({
        title: `Sync ${input.id}`,
        items: [{ key: 'main', label: '主项' }],
        commit: () => {
          commitCount++
          return { locks: [`asset:${input.id}`] }
        },
      }),
      run: async (_input, helpers) => {
        await helpers.runItem('main', async () => {
          await runGate
        })
      },
    })
    engine.register(syncCommitKind)

    const [r1, r2] = await Promise.allSettled([
      engine.start(syncCommitKind, { kind: 'styles' }, { id: 'same_lock' }),
      engine.start(syncCommitKind, { kind: 'styles' }, { id: 'same_lock' }),
    ])
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled')
    const rejected = [r1, r2].filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(JobLockConflictError)
    expect(commitCount).toBe(1)

    releaseRun()
    await engine.waitForJob({ kind: 'styles' }, (fulfilled[0] as PromiseFulfilledResult<{ id: string }>).value.id)
  })

  it('logs sanitized errors on item and job failures', async () => {
    const tmp = makeTmpDir()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const engine = createJobEngine({
      gamesRootDir: path.join(tmp, 'games'),
      stylesRootDir: path.join(tmp, 'styles'),
    })
    const failingKind = defineJobKind({
      kind: 'test.fail',
      input: z.object({ id: z.string() }),
      locks: (i) => [`fail:${i.id}`],
      run: async (_input, helpers) => {
        await helpers.runItem('main', async () => {
          throw new Error('Upstream failed with AIzaSySuperSecretKey1234567890')
        })
      },
    })
    const started = await engine.start(failingKind, { kind: 'styles' }, { id: 'f1' })
    const done = await engine.waitForJob({ kind: 'styles' }, started.id)
    expect(done.state).toBe('failed')
    const logged = errSpy.mock.calls.flat().map(String).join('\n')
    expect(logged).toContain('[JobEngine]')
    expect(logged).not.toContain('AIzaSySuperSecretKey1234567890')
  })
})

describe('Batch 1.3: versionStore zombie slot cleanup, orphan reaping & geminiFiles cross-key isolation', () => {
  it('clears obsolete layer/relight active slots on scene re-decomposition so old layers can be evicted', () => {
    const tmp = makeTmpDir()
    const sceneStore = createSceneStore(path.join(tmp, 'scenes'), {
      gameId: 'g1',
      versionLimits: { layers: 1, layer: 1, relight: 1 },
    })
    const scene = sceneStore.create({ name: '森林场景', aspectRatio: '16:9' })
    const png = makePngBuffer(10, 120, 40, 255)

    // Decomposition 1: old_sky + old_tree + relight on old_tree
    sceneStore.saveLayersBatch(
      scene.id,
      [
        {
          id: 'old_sky',
          index: 0,
          label: '旧天空',
          role: 'background',
          isOpaque: true,
          transparentRatio: 0,
          parallaxSpeed: 0.4,
          inFrontOfCharacter: false,
          pngBuffer: png,
        },
        {
          id: 'old_tree',
          index: 1,
          label: '旧树',
          role: 'midground',
          isOpaque: false,
          transparentRatio: 0.5,
          parallaxSpeed: 1,
          inFrontOfCharacter: false,
          pngBuffer: png,
        },
      ],
      { archivePrevious: false }
    )
    sceneStore.saveRelightVersion(scene.id, {
      layerId: 'old_tree',
      moodId: 'moon',
      pngBuffer: png,
    })

    const vStore = sceneStore.getVersionStore(scene.id)!
    expect(vStore.getActiveMap()['layer:old_tree']).toBeTruthy()
    expect(vStore.getActiveMap()['relight:old_tree']).toBeTruthy()

    // Decomposition 2: completely new layer IDs (archivePrevious: false, layers limit = 1)
    sceneStore.saveLayersBatch(
      scene.id,
      [
        {
          id: 'new_ground',
          index: 0,
          label: '新地面',
          role: 'ground_base',
          isOpaque: true,
          transparentRatio: 0,
          parallaxSpeed: 1,
          inFrontOfCharacter: false,
          pngBuffer: png,
        },
      ],
      { archivePrevious: false }
    )

    const activeAfter = vStore.getActiveMap()
    expect(activeAfter['layer:old_sky']).toBeUndefined()
    expect(activeAfter['layer:old_tree']).toBeUndefined()
    expect(activeAfter['relight:old_tree']).toBeUndefined()
    expect(activeAfter['layer:new_ground']).toBeTruthy()
    // Because limit=1 and old_sky/old_tree are no longer pinned in active or retained batch,
    // old_sky & old_tree remain <= 1 or evicted when cap triggers on unstar/activate
  })

  it('prunes unstarred versions immediately on star(id, false) and sweeps orphan directories in v/', () => {
    const tmp = makeTmpDir()
    const assetDir = path.join(tmp, 'asset_1')
    const vStore = createVersionStore(assetDir, { limits: { master: 1 } })
    const png = makePngBuffer(20, 40, 60, 255)

    const v1 = vStore.add({ slot: 'master', label: 'v1', files: { image: { filename: 'image.png', data: png } } })
    vStore.star(v1.id, true)
    const v2 = vStore.add({ slot: 'master', label: 'v2', files: { image: { filename: 'image.png', data: png } } })
    expect(vStore.list('master').map((v) => v.id)).toContain(v1.id)
    expect(vStore.list('master').map((v) => v.id)).toContain(v2.id)

    // Drop an orphan directory inside v/
    const orphanDir = path.join(assetDir, 'v', 'v_orphan_dir_999')
    fs.mkdirSync(orphanDir, { recursive: true })
    fs.writeFileSync(path.join(orphanDir, 'stale.png'), png)

    // Unstarring v1 triggers pruneManifest -> v1 evicted (since v2 is active and limit=1) AND orphanDir swept!
    vStore.star(v1.id, false)
    expect(vStore.list('master').map((v) => v.id)).toEqual([v2.id])
    expect(fs.existsSync(orphanDir)).toBe(false)
  })

  it('isolates geminiFiles cache entries by API key fingerprint and deduplicates concurrent uploads', async () => {
    const tmp = makeTmpDir()
    const cacheFile = path.join(tmp, 'gemini-files-cache.json')
    const filesCache = createGeminiFilesCache(cacheFile)

    let uploadCounter = 0
    const mockAi = {
      files: {
        upload: vi.fn(async () => {
          uploadCounter++
          await new Promise((r) => setTimeout(r, 20))
          return {
            state: 'ACTIVE',
            uri: `https://files.example/video_${uploadCounter}`,
            name: `files/video_${uploadCounter}`,
          }
        }),
        get: vi.fn(),
      },
    }

    // Concurrent calls under Key A deduplicate into 1 upload
    const [a1, a2] = await Promise.all([
      filesCache.uploadCachedVideo({
        ai: mockAi as never,
        localPath: '/tmp/fake.mp4',
        cacheKey: 'walk_E',
        apiKey: 'AIzaSyKeyAlpha1111111111111111',
      }),
      filesCache.uploadCachedVideo({
        ai: mockAi as never,
        localPath: '/tmp/fake.mp4',
        cacheKey: 'walk_E',
        apiKey: 'AIzaSyKeyAlpha1111111111111111',
      }),
    ])
    expect(uploadCounter).toBe(1)
    expect(a1.uri).toBe(a2.uri)

    // Switching to Key B MUST NOT reuse Key A's file URI!
    const b1 = await filesCache.uploadCachedVideo({
      ai: mockAi as never,
      localPath: '/tmp/fake.mp4',
      cacheKey: 'walk_E',
      apiKey: 'AIzaSyKeyBeta22222222222222222',
    })
    expect(uploadCounter).toBe(2)
    expect(b1.fromCache).toBe(false)
    expect(b1.uri).not.toBe(a1.uri)

    // Raw API keys never appear on disk in cache JSON
    const rawCacheText = fs.readFileSync(cacheFile, 'utf8')
    expect(rawCacheText).not.toContain('AIzaSyKeyAlpha')
    expect(rawCacheText).not.toContain('AIzaSyKeyBeta')
  })
})

describe('Batch 1.4: Proper HTTP/tRPC status codes (500 vs 400/404)', () => {
  it('returns BAD_REQUEST when deleting a built-in motion and NOT_FOUND for unknown motion', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const testRouter = router({ motions: createMotionsRouter() })
    const caller = createCallerFactory(testRouter)({})

    await expect(caller.motions.delete({ id: 'walk' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(caller.motions.delete({ id: 'nonexistent_custom_motion_xyz' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('maps unexpected disk IO errors to INTERNAL_SERVER_ERROR instead of BAD_REQUEST in games & system routers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const tmp = makeTmpDir()
    const styleStore = createStylePackStore(path.join(tmp, 'styles'), { seedStarters: true })
    const gameStore = createGameProjectStore(path.join(tmp, 'games'), styleStore)
    const starter = styleStore.listStylePacks()[0]!

    const failingGameStore = {
      ...gameStore,
      createGameProject: () => {
        throw new Error('ENOSPC: no space left on device')
      },
    }
    const testRouter = router({
      games: createGamesRouter({ gameStore: failingGameStore, styleStore }),
      system: createSystemRouter({
        saveApiKeyToLocalEnv: () => {
          throw new Error('EACCES: permission denied .env.local')
        },
        updateStudioConfig: () => {
          throw new Error('EIO: disk write failure')
        },
      }),
    })
    const caller = createCallerFactory(testRouter)({})

    await expect(
      caller.games.create({ name: 'Test', stylePackId: starter.id })
    ).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })

    await expect(caller.system.saveSettings({ apiKey: 'AIzaSyValidKey1234567890' })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    })

    await expect(caller.system.updateStudioConfig({ qualityTier: 'production_2k' })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
    })
  })
})
