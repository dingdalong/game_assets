import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Request, Response } from 'express'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createDefaultCharacterProcessConfig } from '../../../shared/character.js'
import type { JobScope } from '../../../shared/jobs.js'
import {
  DEFAULT_STYLE_FUSION,
  DEFAULT_STYLE_TECH_SPECS,
  type CharacterConfig,
} from '../../../shared/types.js'
import { createGameAssetScope } from '../../assets/registry.js'
import { maskProxyUrl, redactSensitiveText } from '../../config.js'
import { createGeminiScheduler, GeminiCircuitOpenError } from '../../jobs/geminiScheduler.js'
import { createJobEngine, defineJobKind, JobLockConflictError } from '../../jobs/jobEngine.js'
import { createBundleJobKinds } from '../../jobs/kinds/bundleJobs.js'
import { createModularJobKinds } from '../../jobs/kinds/modularJobs.js'
import { createPropJobKinds } from '../../jobs/kinds/propJobs.js'
import { createSceneJobKinds } from '../../jobs/kinds/sceneJobs.js'
import { createUiJobKinds } from '../../jobs/kinds/uiJobs.js'
import { getUploadsDirForScope } from '../../routes/uploadRoutes.js'
import { createGeminiClient, formatGeminiError } from '../../services/geminiClient.js'
import { assertSafeCharId, createCharacterStore } from '../../storage/characterStore.js'
import * as gameStoreMod from '../../storage/gameProjectStore.js'
import * as styleStoreMod from '../../storage/stylePackStore.js'
import { validateSyncTargetDir } from '../../storage/syncExport.js'
import { createBundleRouter } from '../routers/bundle.js'
import {
  createCharacterDraftFlushRouter,
  createCharacterRouter,
} from '../routers/character.js'
import { createMotionsRouter } from '../routers/motions.js'
import { createPropRouter } from '../routers/prop.js'
import { createSceneRouter } from '../routers/scene.js'
import { createUiRouter } from '../routers/ui.js'
import { createCallerFactory, publicProcedure, router } from '../trpc.js'

const tmpDirs: string[] = []

function makeTmpDir(prefix = 'pixelforge-sec-conc-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function makePngBuffer(width = 32, height = 32, rgba: [number, number, number, number] = [200, 80, 60, 255]): Buffer {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0]
    png.data[i + 1] = rgba[1]
    png.data[i + 2] = rgba[2]
    png.data[i + 3] = rgba[3]
  }
  return PNG.sync.write(png)
}

function makePngDataUrl(width = 32, height = 32, rgba: [number, number, number, number] = [200, 80, 60, 255]): string {
  return `data:image/png;base64,${makePngBuffer(width, height, rgba).toString('base64')}`
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function writeUploadFile(
  scope: JobScope,
  uploadId: string,
  data: Buffer,
  gamesRootDir: string
): string {
  const dir = getUploadsDirForScope(scope, { gamesRootDir })
  fs.mkdirSync(dir, { recursive: true })
  const absPath = path.join(dir, uploadId)
  fs.writeFileSync(absPath, data)
  return absPath
}

function createWorkspace() {
  const root = makeTmpDir()
  const gamesRootDir = path.join(root, 'games')
  const stylesRootDir = path.join(root, 'styles')
  const styleStore = styleStoreMod.createStylePackStore(stylesRootDir, { seedStarters: false })
  const stylePack = styleStore.createStylePack({
    name: '测试高清2D风格',
    fusion: { ...DEFAULT_STYLE_FUSION, artRoute: 'hd_2d' },
    techSpecs: { ...DEFAULT_STYLE_TECH_SPECS, defaultSpriteSize: 128 },
  })
  const gameStore = gameStoreMod.createGameProjectStore(gamesRootDir, styleStore)
  const game = gameStore.createGameProject({
    name: '安全回归测试项目',
    stylePackId: stylePack.id,
  })
  const stores = gameStore.getScopedStores(game.id)
  const scope: JobScope = { kind: 'game', gameId: game.id }
  const assetScope = createGameAssetScope(game.id, gamesRootDir)

  vi.spyOn(gameStoreMod, 'loadGameProject').mockImplementation((id) => gameStore.loadGameProject(id))
  vi.spyOn(gameStoreMod, 'updateGameProject').mockImplementation((id, patch) =>
    gameStore.updateGameProject(id, patch)
  )
  vi.spyOn(gameStoreMod, 'getGameScopedStores').mockImplementation((id) =>
    gameStore.getScopedStores(id)
  )
  vi.spyOn(gameStoreMod, 'findGamesReferencingStylePack').mockImplementation((id) =>
    gameStore.findGamesReferencingStylePack(id)
  )
  vi.spyOn(styleStoreMod, 'loadStylePack').mockImplementation((id, findRefs) =>
    styleStore.loadStylePack(id, findRefs)
  )
  vi.spyOn(styleStoreMod, 'readStyleAnchorDataUrl').mockImplementation((id, slot) =>
    styleStore.readStyleAnchorDataUrl(id, slot)
  )

  return { root, gamesRootDir, stylesRootDir, styleStore, stylePack, gameStore, game, stores, scope, assetScope }
}

const SAMPLE_CHAR_CONFIG: CharacterConfig = {
  prompt: 'silver knight',
  style: 'hd_2d',
  perspective: 'topdown_34',
  spriteSize: 128,
  directionMode: 'mirror_5',
  actionFrameCount: 8,
  actionEngine: 'video_omni',
  sourceRenderMode: 'hd_2d_art',
}

const SAMPLE_PROCESS_CONFIG = createDefaultCharacterProcessConfig()

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tmpDirs.splice(0, tmpDirs.length)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup race
    }
  }
})

// ============================================================================
// 1. Secret & Proxy Credential Redaction Regression Tests
// ============================================================================

describe('Secret & proxy credential redaction across config, Gemini client, scheduler & tRPC', () => {
  it('redacts trailing-hyphen API keys, AQ tokens, Bearer tokens, and proxy user:pass URLs', () => {
    const text =
      'upstream failed key=AIzaSyB1234567890abcdefghij- token=AQ.Ab8R_secret_token_999- auth=Bearer sk_live_abc123456789- via https://alice:p4ssw0rd@proxy.corp.local:7897/path'
    const scrubbed = redactSensitiveText(text)
    expect(scrubbed).not.toContain('AIzaSyB1234567890abcdefghij-')
    expect(scrubbed).not.toContain('AQ.Ab8R_secret_token_999-')
    expect(scrubbed).not.toContain('sk_live_abc123456789-')
    expect(scrubbed).not.toContain('alice')
    expect(scrubbed).not.toContain('p4ssw0rd')
    expect(scrubbed).toContain('key=••••REDACTED')
    expect(scrubbed).toContain('token=••••REDACTED')
    expect(scrubbed).toContain('auth=Bearer ••••REDACTED')
    expect(scrubbed).toContain('https://***:***@proxy.corp.local:7897/path')
  })

  it('masks credentials in maskProxyUrl even for malformed URLs and inside formatGeminiError fallback', () => {
    expect(maskProxyUrl('http://alice:topsecret@bad host:7897')).toBe(
      'http://***:***@bad host:7897'
    )
    expect(maskProxyUrl('bob:pw123@127.0.0.1:7897')).toBe('***:***@127.0.0.1:7897')

    const formatted = formatGeminiError(
      new Error(
        'PROXY_CONNECT_FAILED using AIzaSyB1234567890abcdefghij- via http://alice:topsecret@127.0.0.1:7897'
      ),
      'socks5://bob:supersecret@127.0.0.1:1080'
    )
    expect(formatted).not.toContain('topsecret')
    expect(formatted).not.toContain('supersecret')
    expect(formatted).not.toContain('AIzaSyB1234567890abcdefghij-')
    expect(formatted).toContain('••••REDACTED')
    expect(formatted).toContain('***:***@127.0.0.1:7897')
  })

  it('uses updated bottom-left settings copy when GEMINI_API_KEY is missing', () => {
    expect(() => createGeminiClient('')).toThrow(/左下角「设置」/)
  })

  it('redacts circuit-breaker reasons in GeminiScheduler.tripCircuit', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const scheduler = createGeminiScheduler()
    scheduler.tripCircuit(
      'image',
      '429 key=AIzaSyB1234567890abcdefghij- proxy=http://user:pw99@127.0.0.1:7897'
    )

    expect(warnSpy).toHaveBeenCalledTimes(1)
    const logged = String(warnSpy.mock.calls[0]?.[0] ?? '')
    expect(logged).not.toContain('AIzaSyB1234567890abcdefghij-')
    expect(logged).not.toContain('pw99')
    expect(logged).toContain('••••REDACTED')
    expect(logged).toContain('http://***:***@127.0.0.1:7897')

    await expect(scheduler.enqueue('image', async () => 'ok')).rejects.toThrow(GeminiCircuitOpenError)
    try {
      await scheduler.enqueue('image', async () => 'ok')
    } catch (err) {
      const msg = (err as Error).message
      expect(msg).not.toContain('AIzaSyB1234567890abcdefghij-')
      expect(msg).not.toContain('pw99')
    }
  })

  it('redacts tRPC errorFormatter stack in dev and omits stack in production', async () => {
    const testRouter = router({
      boom: publicProcedure.query(() => {
        const err = new Error(
          'boom AIzaSyB1234567890abcdefghij- http://alice:s3cr3t@127.0.0.1:7897'
        )
        err.stack =
          'Error: leak AIzaSyB1234567890abcdefghij- http://alice:s3cr3t@127.0.0.1:7897\n    at boom (test.ts:1:1)'
        throw err
      }),
    })
    const formatter = testRouter._def._config.errorFormatter
    const dummyErr = new Error(
      'boom AIzaSyB1234567890abcdefghij- http://alice:s3cr3t@127.0.0.1:7897'
    )
    const rawShape = {
      code: -32603,
      message: dummyErr.message,
      data: {
        code: 'INTERNAL_SERVER_ERROR',
        httpStatus: 500,
        path: 'boom',
        stack:
          'Error: leak AIzaSyB1234567890abcdefghij- http://alice:s3cr3t@127.0.0.1:7897\n    at boom (test.ts:1:1)',
      },
    }

    const prevNodeEnv = process.env.NODE_ENV
    try {
      process.env.NODE_ENV = 'development'
      const devFormatted = formatter({
        shape: rawShape as never,
        error: { code: 'INTERNAL_SERVER_ERROR', cause: dummyErr, message: dummyErr.message } as never,
        type: 'query',
        path: 'boom',
        input: undefined,
        ctx: {},
      })
      expect(devFormatted.message).not.toContain('s3cr3t')
      expect(devFormatted.message).not.toContain('AIzaSyB1234567890abcdefghij-')
      const devStack = String((devFormatted.data as { stack?: string }).stack || '')
      expect(devStack).toContain('••••REDACTED')
      expect(devStack).toContain('http://***:***@127.0.0.1:7897')
      expect(devStack).not.toContain('s3cr3t')
      expect(devStack).not.toContain('AIzaSyB1234567890abcdefghij-')

      process.env.NODE_ENV = 'production'
      const prodFormatted = formatter({
        shape: rawShape as never,
        error: { code: 'INTERNAL_SERVER_ERROR', cause: dummyErr, message: dummyErr.message } as never,
        type: 'query',
        path: 'boom',
        input: undefined,
        ctx: {},
      })
      expect((prodFormatted.data as { stack?: string }).stack).toBeUndefined()
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = prevNodeEnv
    }
  })
})

// ============================================================================
// 2. Path Security: assertSafeCharId, flush-draft Zod, motions.create, syncExport
// ============================================================================

describe('Path boundary & input validation guards', () => {
  it('rejects traversal/hidden character IDs in assertSafeCharId & characterStore without deleting real characters', () => {
    const dir = makeTmpDir('pixelforge-char-sec-')
    const store = createCharacterStore(dir, { gameId: 'game_sec' })
    const hero = store.create({
      id: 'hero',
      name: '圣骑士',
      config: SAMPLE_CHAR_CONFIG,
      processConfig: SAMPLE_PROCESS_CONFIG,
    })
    expect(hero.id).toBe('hero')

    for (const badId of ['../hero', '.hidden', '_internal', 'a/b', 'a\\b', 'hero\0', '']) {
      expect(() => assertSafeCharId(badId)).toThrow(/非法角色 ID/)
      expect(() => store.deleteCharacter(badId)).toThrow(/非法角色 ID/)
    }
    // Real character `hero` MUST still exist untouched
    expect(store.get('hero')?.name).toBe('圣骑士')
  })

  it('validates flush-draft charId & Zod body and persists bible, calibrations, and actionOffsets', () => {
    const ws = createWorkspace()
    const created = ws.stores.characters.create({
      id: 'hero',
      name: '初始主角',
      config: SAMPLE_CHAR_CONFIG,
      processConfig: SAMPLE_PROCESS_CONFIG,
    })

    const draftRouter = createCharacterDraftFlushRouter()
    const invokeFlush = (
      idParam: string,
      body: unknown,
      queryGameId = ws.game.id
    ): { status: number; json: unknown } => {
      let status = 200
      let payload: unknown = null
      const req = {
        method: 'POST',
        url: `/api/characters/${encodeURIComponent(idParam)}/flush-draft?gameId=${encodeURIComponent(queryGameId)}`,
        params: { id: idParam },
        query: { gameId: queryGameId },
        body,
        header: () => undefined,
      } as unknown as Request
      const res = {
        status(code: number) {
          status = code
          return this
        },
        json(data: unknown) {
          payload = data
          return this
        },
      } as unknown as Response

      const layer = (draftRouter as unknown as {
        stack: Array<{ route?: { stack: Array<{ handle: (req: Request, res: Response) => void }> } }>
      }).stack.find((l) => l.route)
      layer!.route!.stack[0].handle(req, res)
      return { status, json: payload }
    }

    // 1) Traversal charId rejected with 400 and does NOT mutate `hero`
    const badIdRes = invokeFlush('../hero', { name: 'HACKED' })
    expect(badIdRes.status).toBe(400)
    expect(ws.stores.characters.get(created.id)?.name).toBe('初始主角')

    // 2) Invalid Zod body rejected with 400 (out-of-range FPS / invalid direction key)
    const badFpsRes = invokeFlush(created.id, { actionFps: { walk: 999 } })
    expect(badFpsRes.status).toBe(400)
    const badOffsetDirRes = invokeFlush(created.id, {
      actionOffsets: { walk: { INVALID_DIR: [{ dx: 1, dy: 0 }] } },
    })
    expect(badOffsetDirRes.status).toBe(400)

    // 3) Valid extended payload persists bible, calibrations, and actionOffsets
    const okRes = invokeFlush(created.id, {
      name: '卸载前保存主角',
      bible: {
        name: '新圣骑士',
        englishPrompt: 'radiant knight',
        characterRightSide: 'blue crystal spear',
        characterLeftSide: 'silver kite shield',
        colorPalette: ['#ffffff', '#3366ff'],
        outfitDetails: 'engraved silver plate',
        backDesign: 'crimson cloak',
        accessoriesAndWeapons: 'crystal spear',
        proportionsNote: '3.5 head',
        recommendedChromaHex: '#00FF00',
        negativeConstraints: 'no shadow',
      },
      calibrations: {
        master: {
          coreTopNorm: 0.14,
          coreBottomNorm: 0.88,
          pivotXNorm: 0.5,
          source: 'manual',
          updatedAt: '2026-12-11T00:00:00.000Z',
        },
      },
      actionOffsets: {
        walk: {
          S: [{ dx: 2, dy: -1 }],
        },
      },
    })
    expect(okRes.status).toBe(200)
    const reloaded = ws.stores.characters.get(created.id)!
    expect(reloaded.name).toBe('卸载前保存主角')
    expect(reloaded.bible?.name).toBe('新圣骑士')
    expect(reloaded.calibrations.master?.coreTopNorm).toBeCloseTo(0.14, 4)
    expect(reloaded.actionOffsets.walk?.S).toEqual([{ dx: 2, dy: -1 }])
  })

  it('rejects traversal and nonexistent gameId in motions.create without consuming uploads', async () => {
    const ws = createWorkspace()
    const uploadPath = writeUploadFile(
      ws.scope,
      'upl_motion_1.bvh',
      Buffer.from('HIERARCHY\n', 'utf8'),
      ws.gamesRootDir
    )
    const motionsRouter = createMotionsRouter({
      uploadOptions: { gamesRootDir: ws.gamesRootDir, stylesRootDir: ws.stylesRootDir },
    })
    const caller = createCallerFactory(motionsRouter)({})

    // Path traversal gameId -> BAD_REQUEST and upload file remains untouched
    await expect(
      caller.create({
        uploadId: 'upl_motion_1.bvh',
        scope: { kind: 'game', gameId: `../${ws.game.id}` },
        labelZh: '非法越界动作',
        filename: 'test.bvh',
      })
    ).rejects.toThrow(/非法的游戏项目 ID/)
    expect(fs.existsSync(uploadPath)).toBe(true)

    // Nonexistent gameId -> NOT_FOUND
    await expect(
      caller.create({
        uploadId: 'upl_motion_1.bvh',
        scope: { kind: 'game', gameId: 'ghost_game_404' },
        labelZh: '不存在游戏动作',
        filename: 'test.bvh',
      })
    ).rejects.toThrow(/不存在/)
    expect(fs.existsSync(uploadPath)).toBe(true)
  })

  it('blocks null bytes, macOS case-insensitive system paths, /private/var/log, and symlinks in validateSyncTargetDir', () => {
    expect(() => validateSyncTargetDir('/tmp/ok\0evil')).toThrow(/非法空字符/)
    expect(() => validateSyncTargetDir('/private/var/log/pixelforge')).toThrow(/安全拦截/)

    // Case-insensitive macOS APFS system root guards
    for (const bypassPath of ['/system/Library', '/library/Preferences', '/ETC/pixelforge', '/PRIVATE/VAR/LOG/out']) {
      expect(() => validateSyncTargetDir(bypassPath, { platform: 'darwin' })).toThrow(/安全拦截/)
    }

    // Symlink escaping into forbidden system directory (/etc -> /private/etc)
    const linkDir = makeTmpDir('pixelforge-symlink-sec-')
    const symlinkToEtc = path.join(linkDir, 'sneaky_link')
    fs.symlinkSync('/etc', symlinkToEtc)
    expect(() => validateSyncTargetDir(path.join(symlinkToEtc, 'sub_export'))).toThrow(/安全拦截/)
  })
})

// ============================================================================
// 3. Concurrency, Lock Alignment, 409 Zero-Side-Effects & Draining Lock Tests
// ============================================================================

describe('JobEngine 409 zero-side-effects, cancel draining locks & bundle.upscale lock alignment', () => {
  it('never writes to disk or deletes upload files on 409 lock conflict (ui, bundle.audit, modular, prop)', async () => {
    const ws = createWorkspace()
    const engine = createJobEngine({ gamesRootDir: ws.gamesRootDir, stylesRootDir: ws.stylesRootDir })

    // Seed existing assets
    const uiAsset = ws.stores.ui.create({
      name: '原始面板',
      category: 'panel',
      prompt: 'original ui prompt',
      stylePackId: ws.stylePack.id,
      isPixelStyle: false,
    })
    const body = ws.stores.modular.createBaseBody({
      name: '原始素体',
      bodyType: 'female_standard',
      stylePackId: ws.stylePack.id,
      prompt: 'original body',
    })
    const part = ws.stores.modular.createEquipmentPart({
      name: '原始护甲',
      slot: 'outfit',
      stylePackId: ws.stylePack.id,
      prompt: 'original armor',
    })
    const prop = ws.stores.props.create({
      name: '原始药水',
      category: 'inventory_icon',
      prompt: 'original potion',
      stylePackId: ws.stylePack.id,
      isPixelStyle: false,
    })

    // Hold blocking locks on all 5 targets
    const blockerGate = deferred<void>()
    const blockerKind = defineJobKind({
      kind: 'test.lockHolder',
      input: z.object({ locks: z.array(z.string()) }),
      locks: (inp) => inp.locks,
      run: async () => {
        await blockerGate.promise
      },
    })
    const blocker = await engine.start(blockerKind, ws.scope, {
      locks: [
        `ui:${uiAsset.id}`,
        'bundle:audit',
        `modular:body:${body.id}`,
        `modular:part:${part.id}`,
        `prop:${prop.id}`,
      ],
    })

    const uiUploadPath = writeUploadFile(ws.scope, 'upl_ui_ref.png', makePngBuffer(), ws.gamesRootDir)
    const auditUploadPath = writeUploadFile(
      ws.scope,
      'upl_audit_sheet.png',
      makePngBuffer(),
      ws.gamesRootDir
    )

    const uiKinds = createUiJobKinds({
      uploadOptions: { gamesRootDir: ws.gamesRootDir },
    })
    const bundleKinds = createBundleJobKinds({
      gamesRootDir: ws.gamesRootDir,
      uploadOptions: { gamesRootDir: ws.gamesRootDir },
    })
    const modularKinds = createModularJobKinds({
      uploadOptions: { gamesRootDir: ws.gamesRootDir },
    })
    const propKinds = createPropJobKinds({
      uploadOptions: { gamesRootDir: ws.gamesRootDir },
    })

    // 1) ui.generate 409: must NOT mutate uiAsset name/prompt and must NOT unlink upl_ui_ref.png
    await expect(
      engine.start(uiKinds.generate, ws.scope, {
        uiId: uiAsset.id,
        name: '应被拒绝的脏改名',
        prompt: 'dirty prompt',
        referenceUploadId: 'upl_ui_ref.png',
      })
    ).rejects.toThrow(JobLockConflictError)
    expect(ws.stores.ui.get(uiAsset.id)?.name).toBe('原始面板')
    expect(ws.stores.ui.get(uiAsset.id)?.activeReferenceVersionId).toBeNull()
    expect(fs.existsSync(uiUploadPath)).toBe(true)

    // 2) bundle.audit 409: must NOT unlink upl_audit_sheet.png
    await expect(
      engine.start(bundleKinds.audit, ws.scope, {
        sheetUploadId: 'upl_audit_sheet.png',
      })
    ).rejects.toThrow(JobLockConflictError)
    expect(fs.existsSync(auditUploadPath)).toBe(true)

    // 3) modular.body 409: must NOT mutate body name
    await expect(
      engine.start(modularKinds.body, ws.scope, {
        bodyId: body.id,
        name: '脏素体名',
      })
    ).rejects.toThrow(JobLockConflictError)
    expect(ws.stores.modular.loadBaseBody(body.id)?.name).toBe('原始素体')

    // 4) modular.part 409: must NOT mutate part name
    await expect(
      engine.start(modularKinds.part, ws.scope, {
        partId: part.id,
        name: '脏装备名',
        prompt: 'dirty armor',
      })
    ).rejects.toThrow(JobLockConflictError)
    expect(ws.stores.modular.loadEquipmentPart(part.id)?.name).toBe('原始护甲')

    // 5) prop.generate 409: must NOT mutate prop name
    await expect(
      engine.start(propKinds.generate, ws.scope, {
        propId: prop.id,
        name: '脏药水名',
        prompt: 'dirty potion',
      })
    ).rejects.toThrow(JobLockConflictError)
    expect(ws.stores.props.getView(prop.id)?.name).toBe('原始药水')

    blockerGate.resolve()
    await engine.waitForJob(ws.scope, blocker.id)
  })

  it('keeps draining lock held after cancel() until def.run() finishes teardown', async () => {
    const ws = createWorkspace()
    const engine = createJobEngine({ gamesRootDir: ws.gamesRootDir, stylesRootDir: ws.stylesRootDir })

    const cleanupGate = deferred<void>()
    let runCount = 0
    const slowCleanupKind = defineJobKind({
      kind: 'test.slowCleanup',
      input: z.object({ id: z.string() }),
      locks: (inp) => [`character:${inp.id}`],
      run: async (_inp, helpers) => {
        runCount++
        await helpers.runItem('main', async (itemCtx) => {
          await new Promise<void>((resolve) => {
            if (itemCtx.signal.aborted) {
              resolve()
              return
            }
            itemCtx.signal.addEventListener('abort', () => resolve(), { once: true })
          })
          // Simulate async teardown / remote cancel after abort signal
          await cleanupGate.promise
        })
      },
    })

    const first = await engine.start(slowCleanupKind, ws.scope, { id: 'knight' })
    const cancelled = engine.cancel(ws.scope, first.id)
    expect(cancelled.state).toBe('cancelled')

    // While teardown is still running, both start() and retry() on the same lock MUST throw 409
    await expect(
      engine.start(slowCleanupKind, ws.scope, { id: 'knight' })
    ).rejects.toThrow(JobLockConflictError)
    await expect(engine.retry(ws.scope, first.id)).rejects.toThrow(JobLockConflictError)
    expect(runCount).toBe(1)

    // Finish teardown -> finalizeJob releases draining lock -> new start succeeds
    cleanupGate.resolve()
    await engine.waitForJob(ws.scope, first.id)

    const second = await engine.start(slowCleanupKind, ws.scope, { id: 'knight' })
    expect(second.state).toBe('running')
    engine.cancel(ws.scope, second.id)
    await engine.waitForJob(ws.scope, second.id)
  })

  it('aligns bundle.upscale locks with modular, scene objects, and prop variants for mutual exclusion', async () => {
    const ws = createWorkspace()
    const engine = createJobEngine({ gamesRootDir: ws.gamesRootDir, stylesRootDir: ws.stylesRootDir })
    const pngBuf = makePngBuffer(64, 64)
    const pngDataUrl = makePngDataUrl(64, 64)

    const body = ws.stores.modular.createBaseBody(
      { name: '素体A', bodyType: 'female_standard', stylePackId: ws.stylePack.id },
      { pngBuffer: pngBuf }
    )
    const part = ws.stores.modular.createEquipmentPart(
      { name: '头盔A', slot: 'head', stylePackId: ws.stylePack.id, prompt: 'iron helm' },
      { pngBuffer: pngBuf }
    )
    const comp = ws.stores.modular.createComposite(
      {
        name: '融合A',
        mode: 'full_dress',
        stylePackId: ws.stylePack.id,
        interactionId: 'int_1',
        bible: {
          name: '融合A',
          englishPrompt: 'hero',
          silhouetteSummary: 'armored hero',
          isAsymmetrical: false,
          characterRightSide: 'sword',
          characterLeftSide: 'shield',
          colorPalette: ['#ffffff'],
          outfitDetails: 'plate',
          backDesign: 'cloak',
          accessoriesAndWeapons: 'sword',
          proportionsNote: '3.5',
          recommendedChromaHex: '#00FF00',
          negativeConstraints: 'none',
        },
        chromaHex: '#00FF00',
        recipe: { baseBodyId: body.id, equippedPartIds: { head: part.id } },
        audit: null,
      },
      { pngBuffer: pngBuf }
    )
    const scene = ws.stores.scenes.create({ name: '城镇', stylePackId: ws.stylePack.id })
    ws.stores.scenes.saveMasterVersion(scene.id, { pngBuffer: pngBuf })
    const objSaved = ws.stores.scenes.saveExtractedObject(scene.id, {
      name: '灯柱',
      prompt: 'lamp post',
      pngBuffer: pngBuf,
    })
    const prop = ws.stores.props.create({
      name: '宝箱',
      category: 'world_prop',
      prompt: 'chest',
      stylePackId: ws.stylePack.id,
      isPixelStyle: false,
    })
    ws.stores.props.saveBaseVersion(prop.id, { imageDataUrl: pngDataUrl })
    const varSaved = ws.stores.props.saveVariantVersion(prop.id, {
      label: '开启态',
      prompt: 'open chest',
      imageDataUrl: pngDataUrl,
    })

    const upscaleGate = deferred<void>()
    const bundleKinds = createBundleJobKinds({
      gamesRootDir: ws.gamesRootDir,
      services: {
        upscaleImageWithNanoBanana3: async () => {
          await upscaleGate.promise
          const outBuf = makePngBuffer(128, 128)
          return {
            pngBuffer: outBuf,
            imageDataUrl: `data:image/png;base64,${outBuf.toString('base64')}`,
            beforeWidth: 64,
            beforeHeight: 64,
            afterWidth: 128,
            afterHeight: 128,
            mode: 'ai_nb3',
            estimatedCostUsd: 0.04,
            interactionId: 'int_up_1',
          }
        },
      },
    })

    // Hold workshop locks and verify bundle.upscale conflicts for modular body/part/composite, scene object, prop variant
    const holdGate = deferred<void>()
    const holdKind = defineJobKind({
      kind: 'test.workshopLock',
      input: z.object({ locks: z.array(z.string()) }),
      locks: (inp) => inp.locks,
      run: async () => {
        await holdGate.promise
      },
    })

    const held = await engine.start(holdKind, ws.scope, {
      locks: [
        `modular:body:${body.id}`,
        `modular:part:${part.id}`,
        `modular:composite:${comp.id}`,
        `scene:${scene.id}/objects`,
        `prop:${prop.id}/variants`,
      ],
    })

    await expect(
      engine.start(bundleKinds.upscale, ws.scope, {
        ref: { kind: 'modular', id: body.id, slot: 'image' },
        targetResolution: '2K',
      })
    ).rejects.toThrow(JobLockConflictError)

    await expect(
      engine.start(bundleKinds.upscale, ws.scope, {
        ref: { kind: 'modular', id: part.id, slot: 'image' },
        targetResolution: '2K',
      })
    ).rejects.toThrow(JobLockConflictError)

    await expect(
      engine.start(bundleKinds.upscale, ws.scope, {
        ref: { kind: 'modular', id: comp.id, slot: 'image' },
        targetResolution: '2K',
      })
    ).rejects.toThrow(JobLockConflictError)

    await expect(
      engine.start(bundleKinds.upscale, ws.scope, {
        ref: { kind: 'scene', id: scene.id, slot: `object:${objSaved.object.id}` },
        targetResolution: '2K',
      })
    ).rejects.toThrow(JobLockConflictError)

    await expect(
      engine.start(bundleKinds.upscale, ws.scope, {
        ref: { kind: 'prop', id: prop.id, slot: `variant:${varSaved.variant.id}` },
        targetResolution: '2K',
      })
    ).rejects.toThrow(JobLockConflictError)

    holdGate.resolve()
    await engine.waitForJob(ws.scope, held.id)

    // Verify exact lock path persisted on upscale job when started freely
    const upBody = await engine.start(bundleKinds.upscale, ws.scope, {
      ref: { kind: 'modular', id: body.id, slot: 'image' },
      targetResolution: '2K',
    })
    expect(upBody.locks).toEqual([`modular:body:${body.id}/image`])

    const upObj = await engine.start(bundleKinds.upscale, ws.scope, {
      ref: { kind: 'scene', id: scene.id, slot: `object:${objSaved.object.id}` },
      targetResolution: '2K',
    })
    expect(upObj.locks).toEqual([`scene:${scene.id}/objects/${objSaved.object.id}`])

    const upVar = await engine.start(bundleKinds.upscale, ws.scope, {
      ref: { kind: 'prop', id: prop.id, slot: `variant:${varSaved.variant.id}` },
      targetResolution: '2K',
    })
    expect(upVar.locks).toEqual([`prop:${prop.id}/variants/${varSaved.variant.id}`])

    upscaleGate.resolve()
    await Promise.all([
      engine.waitForJob(ws.scope, upBody.id),
      engine.waitForJob(ws.scope, upObj.id),
      engine.waitForJob(ws.scope, upVar.id),
    ])
  })

  it('archives old scene layers only when stage:plan runs, not on subsequent stage retries', async () => {
    const ws = createWorkspace()
    const engine = createJobEngine({ gamesRootDir: ws.gamesRootDir, stylesRootDir: ws.stylesRootDir })
    const pngBuf = makePngBuffer(64, 64)
    const pngDataUrl = makePngDataUrl(64, 64)

    const scene = ws.stores.scenes.create({ name: '重拆归档测试场景', stylePackId: ws.stylePack.id })
    ws.stores.scenes.saveMasterVersion(scene.id, { pngBuffer: pngBuf })
    ws.stores.scenes.saveLayersBatch(
      scene.id,
      [
        {
          id: 'layer_0',
          index: 0,
          label: '远景',
          role: 'background',
          isOpaque: true,
          transparentRatio: 0,
          parallaxSpeed: 0.2,
          inFrontOfCharacter: false,
          pngBuffer: pngBuf,
        },
        {
          id: 'layer_1',
          index: 1,
          label: '地面',
          role: 'ground_base',
          isOpaque: false,
          transparentRatio: 0.2,
          parallaxSpeed: 1,
          inFrontOfCharacter: false,
          pngBuffer: pngBuf,
        },
      ],
      { label: '初始旧图层' }
    )

    let failLayersOnce = true
    const sceneKinds = createSceneJobKinds({
      services: {
        planSceneLayerDecomposition: async () => ({
          plan: {
            layerCount: 2,
            rationale: '2-layer test plan',
            createdAt: '2026-12-11T00:00:00.000Z',
            layers: [
              {
                id: 'layer_0',
                index: 0,
                label: '远景',
                role: 'background',
                isOpaque: true,
                parallaxSpeed: 0.2,
                inFrontOfCharacter: false,
                keepObjects: ['sky'],
                removeObjects: ['ground'],
                inpaintHint: '',
                semanticColorHex: '#3366ff',
              },
              {
                id: 'layer_1',
                index: 1,
                label: '地面',
                role: 'ground_base',
                isOpaque: false,
                parallaxSpeed: 1,
                inFrontOfCharacter: false,
                keepObjects: ['road'],
                removeObjects: ['sky'],
                inpaintHint: '',
                semanticColorHex: '#33cc66',
              },
            ],
          },
          estimatedCostUsd: 0.001,
        }),
        extractSingleSceneLayer: async () => {
          if (failLayersOnce) {
            throw new Error('模拟第 3 阶段提取失败')
          }
          return {
            imageDataUrl: pngDataUrl,
            pngBuffer: pngBuf,
            transparentRatio: 0.1,
            interactionId: 'int_layer_ok',
            estimatedCostUsd: 0.02,
          }
        },
        evaluateSceneLayersAudit: async () => ({
          audit: {
            overallScore: 92,
            styleCohesionScore: 93,
            figureGroundScore: 91,
            layerCleanlinessScore: 94,
            passed: true,
            summary: 'ok',
            issues: [],
            suggestions: [],
          },
          recompositedPngBuffer: pngBuf,
          diffHeatmapPngBuffer: pngBuf,
          estimatedCostUsd: 0.001,
        }),
      },
    })

    // Run 1: stage:plan succeeds & archives old layers (batch count: 1 -> 2), then stage:layers fails
    const run1 = await engine.start(sceneKinds.decomposeLayers, ws.scope, {
      sceneId: scene.id,
      layerCount: 3,
      skipPartSeg: true,
      skipVisionAudit: true,
    })
    const res1 = await engine.waitForJob(ws.scope, run1.id)
    expect(res1.state).toBe('partial')
    const batchesAfterRun1 = ws.stores.scenes.getVersionStore(scene.id)!.list('layers').length

    // Run 2: retry narrows out stage:plan -> MUST NOT create another archive batch before writing the new layers batch
    failLayersOnce = false
    const run2 = await engine.retry(ws.scope, res1.id)
    const res2 = await engine.waitForJob(ws.scope, run2.id)
    expect(res2.state).toBe('succeeded')
    const batchesAfterRun2 = ws.stores.scenes.getVersionStore(scene.id)!.list('layers').length
    // Exactly +1 for the newly committed layers batch (NOT +2 with an extra duplicate archive batch!)
    expect(batchesAfterRun2).toBe(batchesAfterRun1 + 1)
  })
})

// ============================================================================
// 4. Unified `syncExport` (`content | uploadId`) Across All 5 Workshops
// ============================================================================

describe('All 5 workshops syncExport support uploadId alongside inline content', () => {
  it('writes binary PNG and UTF-8 text files via uploadId in character, scene, prop, ui, and bundle routers', async () => {
    const ws = createWorkspace()
    const uploadOpts = { gamesRootDir: ws.gamesRootDir, stylesRootDir: ws.stylesRootDir }
    const exportBaseDir = makeTmpDir('pixelforge-sync5-out-')
    const pngBytes = makePngBuffer(24, 24, [40, 180, 220, 255])

    const character = ws.stores.characters.create({
      name: '导出角色',
      config: SAMPLE_CHAR_CONFIG,
      processConfig: SAMPLE_PROCESS_CONFIG,
    })
    const scene = ws.stores.scenes.create({ name: '导出场景', stylePackId: ws.stylePack.id })
    const prop = ws.stores.props.create({
      name: '导出道具',
      category: 'inventory_icon',
      prompt: 'gem',
      stylePackId: ws.stylePack.id,
      isPixelStyle: false,
    })
    const uiAsset = ws.stores.ui.create({
      name: '导出UI',
      category: 'panel',
      prompt: 'panel',
      stylePackId: ws.stylePack.id,
      isPixelStyle: false,
    })

    const combinedRouter = router({
      character: createCharacterRouter({ uploadOptions: uploadOpts }),
      scene: createSceneRouter({ uploadOptions: uploadOpts }),
      prop: createPropRouter({ uploadOptions: uploadOpts }),
      ui: createUiRouter({ uploadOptions: uploadOpts }),
      bundle: createBundleRouter({ gamesRootDir: ws.gamesRootDir, uploadOptions: uploadOpts }),
    })
    const caller = createCallerFactory(combinedRouter)({})

    const cases: Array<{
      name: string
      slug: string
      invoke: (pngUploadId: string, textUploadId: string) => Promise<{ ok: boolean; outputDir: string }>
    }> = [
      {
        name: 'character',
        slug: 'out_character',
        invoke: (pngUploadId, textUploadId) =>
          caller.character.syncExport({
            gameId: ws.game.id,
            id: character.id,
            targetDir: exportBaseDir,
            createSubfolder: true,
            subfolderSlug: 'out_character',
            files: [
              { relativePath: 'sheet.png', encoding: 'base64', uploadId: pngUploadId },
              { relativePath: 'meta.tres', encoding: 'utf8', uploadId: textUploadId },
              { relativePath: 'inline.json', encoding: 'utf8', content: '{"ok":true}' },
            ],
          }),
      },
      {
        name: 'scene',
        slug: 'out_scene',
        invoke: (pngUploadId, textUploadId) =>
          caller.scene.syncExport({
            gameId: ws.game.id,
            id: scene.id,
            targetDir: exportBaseDir,
            createSubfolder: true,
            subfolderSlug: 'out_scene',
            files: [
              { relativePath: 'master.png', encoding: 'base64', uploadId: pngUploadId },
              { relativePath: 'parallax.tscn', encoding: 'utf8', uploadId: textUploadId },
              { relativePath: 'inline.json', encoding: 'utf8', content: '{"ok":true}' },
            ],
          }),
      },
      {
        name: 'prop',
        slug: 'out_prop',
        invoke: (pngUploadId, textUploadId) =>
          caller.prop.syncExport({
            gameId: ws.game.id,
            id: prop.id,
            targetDir: exportBaseDir,
            createSubfolder: true,
            subfolderSlug: 'out_prop',
            files: [
              { relativePath: 'atlas.png', encoding: 'base64', uploadId: pngUploadId },
              { relativePath: 'icon.tres', encoding: 'utf8', uploadId: textUploadId },
              { relativePath: 'inline.json', encoding: 'utf8', content: '{"ok":true}' },
            ],
          }),
      },
      {
        name: 'ui',
        slug: 'out_ui',
        invoke: (pngUploadId, textUploadId) =>
          caller.ui.syncExport({
            gameId: ws.game.id,
            id: uiAsset.id,
            targetDir: exportBaseDir,
            createSubfolder: true,
            subfolderSlug: 'out_ui',
            files: [
              { relativePath: 'panel.png', encoding: 'base64', uploadId: pngUploadId },
              { relativePath: 'ui.css', encoding: 'utf8', uploadId: textUploadId },
              { relativePath: 'inline.json', encoding: 'utf8', content: '{"ok":true}' },
            ],
          }),
      },
      {
        name: 'bundle',
        slug: 'out_bundle',
        invoke: (pngUploadId, textUploadId) =>
          caller.bundle.syncExport({
            gameId: ws.game.id,
            targetDir: exportBaseDir,
            createSubfolder: true,
            subfolderSlug: 'out_bundle',
            files: [
              { relativePath: 'bundle.png', encoding: 'base64', uploadId: pngUploadId },
              { relativePath: 'lut.gdshader', encoding: 'utf8', uploadId: textUploadId },
              { relativePath: 'inline.json', encoding: 'utf8', content: '{"ok":true}' },
            ],
          }),
      },
    ]

    for (const c of cases) {
      const pngId = `upl_${c.name}_bin.png`
      const txtId = `upl_${c.name}_txt.tres`
      const pngPath = writeUploadFile(ws.scope, pngId, pngBytes, ws.gamesRootDir)
      const txtPath = writeUploadFile(
        ws.scope,
        txtId,
        Buffer.from(`# exported by ${c.name}\n`, 'utf8'),
        ws.gamesRootDir
      )

      const res = await c.invoke(pngId, txtId)
      expect(res.ok).toBe(true)
      expect(fs.existsSync(pngPath)).toBe(false)
      expect(fs.existsSync(txtPath)).toBe(false)

      const outSubdir = path.join(exportBaseDir, c.slug)
      const writtenEntries = fs.readdirSync(outSubdir)
      expect(writtenEntries.length).toBe(3)
      const writtenPng = writtenEntries.find((f) => f.endsWith('.png'))!
      expect(fs.readFileSync(path.join(outSubdir, writtenPng)).equals(pngBytes)).toBe(true)
      expect(fs.readFileSync(path.join(outSubdir, 'inline.json'), 'utf8')).toBe('{"ok":true}')
    }
  })
})
