import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TRPCError } from '@trpc/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ZodError, z } from 'zod'
import {
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_PAPER_DOLL_SOCKETS,
  type ModelSettings,
  type NetworkProxyStatus,
  type StudioWorkspaceConfig,
} from '../../../shared/types.js'
import { createJobEngine, defineJobKind } from '../../jobs/jobEngine.js'
import { createSystemRouter as createExpressSystemRouter } from '../../routes/systemRoutes.js'
import { normalizeProxyInput, resolveEffectiveProxy } from '../../services/proxyFetch.js'
import { createGameProjectStore } from '../../storage/gameProjectStore.js'
import { createStylePackStore } from '../../storage/stylePackStore.js'
import { createAppCaller } from '../appRouter.js'
import { createGamesRouter } from '../routers/games.js'
import { createStylesRouter } from '../routers/styles.js'
import { createSystemRouter } from '../routers/system.js'
import { createCallerFactory, router } from '../trpc.js'

const tmpDirs: string[] = []

function makeTmpDir(prefix = 'pixelforge-phase0b-trpc-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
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

afterEach(() => {
  vi.restoreAllMocks()
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Phase 0B tRPC system router', () => {
  function createIsolatedSystemHarness(initial?: {
    apiKey?: string
    keySource?: 'env' | 'local_file' | 'none'
    proxyUrl?: string
    testConnectionImpl?: (
      apiKey: string,
      textModel: string,
      overrideProxyUrl?: string
    ) => Promise<{ ok: boolean; reply: string; latencyMs: number; egressLabel: string }>
  }) {
    const tmp = makeTmpDir()
    const styleStore = createStylePackStore(path.join(tmp, 'styles'), { seedStarters: false })
    const gameStore = createGameProjectStore(path.join(tmp, 'games'), styleStore)

    let currentKey = initial?.apiKey ?? ''
    let currentSource: 'env' | 'local_file' | 'none' =
      initial?.keySource ?? (currentKey ? 'local_file' : 'none')
    let currentProxy = initial?.proxyUrl ?? ''
    let currentModels: ModelSettings = {
      imageModel: 'gemini-nano-banana-3',
      textModel: 'gemini-4-hydrogen',
      videoModel: 'gemini-omni-1.2-flash',
      imageSize: '1K',
      batchImageSize: '1K',
    }
    const envLocalFile = path.join(tmp, '.env.local')

    const maskKey = (): string | null => {
      if (!currentKey) return null
      if (currentKey.length <= 10) return '****'
      return `${currentKey.slice(0, 6)}••••${currentKey.slice(-4)}`
    }

    const readNetwork = (overrideProxyUrl?: string): NetworkProxyStatus =>
      resolveEffectiveProxy({
        configuredProxyUrl: overrideProxyUrl !== undefined ? overrideProxyUrl : currentProxy,
        env: {},
        platform: 'linux',
      })

    const saveApiKeySpy = vi.fn((newKey: string) => {
      const cleaned = newKey.trim()
      currentKey = cleaned
      currentSource = cleaned ? 'local_file' : 'none'
      fs.writeFileSync(envLocalFile, cleaned ? `GEMINI_API_KEY=${cleaned}\n` : '', 'utf8')
    })

    const saveProxySpy = vi.fn((rawProxyUrl: string) => {
      currentProxy = normalizeProxyInput(rawProxyUrl)
      return readNetwork()
    })

    const updateModelsSpy = vi.fn((patch: Partial<ModelSettings>) => {
      currentModels = {
        ...currentModels,
        ...patch,
        imageModel: 'gemini-nano-banana-3',
      }
      return { ...currentModels }
    })

    const testConnectionSpy = vi.fn(
      initial?.testConnectionImpl ??
        (async (_apiKey: string, _textModel: string, overrideProxyUrl?: string) => ({
          ok: true,
          reply: 'PIXELFORGE_OK',
          latencyMs: 42,
          egressLabel: readNetwork(overrideProxyUrl).label,
        }))
    )

    const testRouter = router({
      system: createSystemRouter({
        getApiKey: () => currentKey,
        getKeySource: () => currentSource,
        getMaskedApiKey: maskKey,
        getModelSettings: () => ({ ...currentModels }),
        getNetworkProxyStatus: readNetwork,
        getSdkVersion: () => '3.7.0-test',
        saveApiKeyToLocalEnv: saveApiKeySpy,
        saveProxyUrlToLocalEnv: saveProxySpy,
        updateModelSettings: updateModelsSpy,
        testGeminiConnection: testConnectionSpy,
        getStudioConfig: gameStore.getStudioConfig,
        updateStudioConfig: gameStore.updateStudioConfig,
      }),
    })

    const caller = createCallerFactory(testRouter)({})
    return {
      caller,
      envLocalFile,
      gameStore,
      saveApiKeySpy,
      saveProxySpy,
      updateModelsSpy,
      testConnectionSpy,
    }
  }

  it('returns status with maskedKey only and never exposes plaintext API key', async () => {
    const secretKey = 'AIzaSyTestSecretKeyForStatus1234567890'
    const { caller } = createIsolatedSystemHarness({ apiKey: secretKey, keySource: 'local_file' })

    const status = await caller.system.status()
    expect(status.configured).toBe(true)
    expect(status.keySource).toBe('local_file')
    expect(status.maskedKey).toBe('AIzaSy••••7890')
    expect(status.sdkVersion).toBe('3.7.0-test')
    expect(JSON.stringify(status)).not.toContain(secretKey)
  })

  it('saves settings without leaking plaintext API key in response or logs, and supports clearing key', async () => {
    const secretKey = 'AIzaSyVerySecretApiKeyValue9876543210'
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { caller, envLocalFile, saveApiKeySpy, saveProxySpy, updateModelsSpy } =
      createIsolatedSystemHarness()

    const saved = await caller.system.saveSettings({
      apiKey: secretKey,
      proxyUrl: '127.0.0.1:7897',
      models: {
        textModel: 'gemini-4-neon',
        imageSize: '2K',
        batchImageSize: '1K',
      },
    })

    expect(saveApiKeySpy).toHaveBeenCalledWith(secretKey)
    expect(saveProxySpy).toHaveBeenCalledWith('127.0.0.1:7897')
    expect(updateModelsSpy).toHaveBeenCalledWith({
      textModel: 'gemini-4-neon',
      imageSize: '2K',
      batchImageSize: '1K',
    })
    expect(fs.readFileSync(envLocalFile, 'utf8')).toContain(`GEMINI_API_KEY=${secretKey}`)

    expect(saved.configured).toBe(true)
    expect(saved.keySource).toBe('local_file')
    expect(saved.maskedKey).toBe('AIzaSy••••3210')
    expect(saved.models.textModel).toBe('gemini-4-neon')
    expect(saved.models.imageSize).toBe('2K')
    expect(saved.network?.effectiveProxyUrl).toBe('http://127.0.0.1:7897')
    expect(JSON.stringify(saved)).not.toContain(secretKey)

    const allLogs = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().map(String).join('\n')
    expect(allLogs).not.toContain(secretKey)

    // Omitting apiKey leaves existing key untouched
    saveApiKeySpy.mockClear()
    const partial = await caller.system.saveSettings({ models: { imageSize: '4K' } })
    expect(saveApiKeySpy).not.toHaveBeenCalled()
    expect(partial.configured).toBe(true)
    expect(partial.models.imageSize).toBe('4K')

    // Clearing apiKey with empty string resets configured state
    const cleared = await caller.system.saveSettings({ apiKey: '' })
    expect(cleared.configured).toBe(false)
    expect(cleared.keySource).toBe('none')
    expect(cleared.maskedKey).toBeNull()
  })

  it('rejects invalid model enums and invalid proxy URLs with BAD_REQUEST without leaking secrets', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { caller } = createIsolatedSystemHarness()

    let caughtZod: unknown
    try {
      await caller.system.saveSettings({
        models: {
          imageSize: '16K' as unknown as '1K',
        },
      })
    } catch (err) {
      caughtZod = err
    }
    expect(caughtZod).toBeInstanceOf(TRPCError)
    expect((caughtZod as TRPCError).code).toBe('BAD_REQUEST')
    expect((caughtZod as TRPCError).cause).toBeInstanceOf(ZodError)

    await expect(
      caller.system.saveSettings({
        proxyUrl: 'socks5://127.0.0.1:1080',
      })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('HTTP / HTTPS'),
    })
    expect(errSpy).toHaveBeenCalled()
  })

  it('runs testConnection with fallback/override key and scrubs echoed secrets on error', async () => {
    const savedKey = 'AIzaSySavedFallbackKey0000001111'
    const overrideSecret = 'custom_secret_token_do_not_leak_999'
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { caller, testConnectionSpy } = createIsolatedSystemHarness({
      apiKey: savedKey,
      testConnectionImpl: async (key, textModel, proxyUrl) => {
        if (key === overrideSecret) {
          throw new Error(`Upstream rejected key=${overrideSecret} and AIzaSyLeakedRawKey1234567890`)
        }
        return {
          ok: true,
          reply: `OK:${textModel}`,
          latencyMs: 25,
          egressLabel: proxyUrl || '直连（未检测到代理）',
        }
      },
    })

    // Default fallback when input is omitted
    const okRes = await caller.system.testConnection()
    expect(okRes).toEqual({
      ok: true,
      reply: 'OK:gemini-4-hydrogen',
      latencyMs: 25,
      egressLabel: '直连（未检测到代理）',
    })
    expect(testConnectionSpy).toHaveBeenCalledWith(savedKey, 'gemini-4-hydrogen', undefined)

    // Failure path scrubs both custom override key and AIza... pattern from return and logs
    const failRes = await caller.system.testConnection({
      apiKey: `  ${overrideSecret}  `,
      proxyUrl: 'direct',
    })
    expect(failRes.ok).toBe(false)
    if (!failRes.ok) {
      expect(failRes.error).not.toContain(overrideSecret)
      expect(failRes.error).not.toContain('AIzaSyLeakedRawKey1234567890')
      expect(failRes.error).toContain('••••REDACTED')
    }
    const errLogs = errSpy.mock.calls.flat().map(String).join('\n')
    expect(errLogs).not.toContain(overrideSecret)
    expect(errLogs).not.toContain('AIzaSyLeakedRawKey1234567890')
  })

  it('reads and merges studioConfig updates and validates studioConfig constraints', async () => {
    const { caller } = createIsolatedSystemHarness()

    const initial: StudioWorkspaceConfig = await caller.system.getStudioConfig()
    expect(initial.qualityTier).toBe('preview_1k')
    expect(initial.autoCalibrateOnGenerate).toBe(true)
    expect(initial.defaultSyncExport).toEqual({
      targetDir: '',
      preset: 'godot4',
      createSubfolder: true,
    })

    // Partial update merges nested defaultSyncExport without erasing untouched keys
    const updated1 = await caller.system.updateStudioConfig({
      defaultSyncExport: { targetDir: '/tmp/godot-game' },
      qualityTier: 'production_2k',
      autoCalibrateOnGenerate: false,
      lastOpenedGameId: 'game_rpg_01',
    })
    expect(updated1.defaultSyncExport).toEqual({
      targetDir: '/tmp/godot-game',
      preset: 'godot4',
      createSubfolder: true,
    })
    expect(updated1.qualityTier).toBe('production_2k')
    expect(updated1.autoCalibrateOnGenerate).toBe(false)
    expect(updated1.lastOpenedGameId).toBe('game_rpg_01')

    const reloaded = await caller.system.getStudioConfig()
    expect(reloaded).toEqual(updated1)

    // Reject null byte in targetDir & invalid enum
    await expect(
      caller.system.updateStudioConfig({
        defaultSyncExport: { targetDir: '/tmp/bad\0dir' },
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    await expect(
      caller.system.updateStudioConfig({
        qualityTier: 'ultra_8k' as unknown as 'preview_1k',
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })
})

describe('Phase 0B/2 tRPC games & styles routers', () => {
  function createIsolatedWorkspaceHarness() {
    const tmp = makeTmpDir()
    const gamesRootDir = path.join(tmp, 'games')
    const stylesRootDir = path.join(tmp, 'styles')
    const styleStore = createStylePackStore(stylesRootDir, { seedStarters: true })
    const gameStore = createGameProjectStore(gamesRootDir, styleStore)
    const engine = createJobEngine({ gamesRootDir, stylesRootDir })

    const testRouter = router({
      games: createGamesRouter({ gameStore, styleStore, engine }),
      styles: createStylesRouter({
        styleStore,
        findGamesReferencingStylePack: gameStore.findGamesReferencingStylePack,
        getStudioConfig: gameStore.getStudioConfig,
        updateStudioConfig: gameStore.updateStudioConfig,
        engine,
      }),
    })
    const caller = createCallerFactory(testRouter)({})

    return {
      tmp,
      gamesRootDir,
      stylesRootDir,
      styleStore,
      gameStore,
      engine,
      caller,
    }
  }

  it('lists and reads starter & derived styles with inheritance, progress, and reference counts', async () => {
    const { caller, styleStore, gameStore } = createIsolatedWorkspaceHarness()

    const packs = await caller.styles.list()
    expect(packs.length).toBe(2)
    const hdStarter = packs.find((p) => p.artRoute === 'hd_2d')!
    const pxStarter = packs.find((p) => p.artRoute === 'pixel')!
    expect(hdStarter).toBeTruthy()
    expect(pxStarter).toBeTruthy()
    expect(hdStarter.progress).toEqual({
      hasConfig: true,
      hasBenchmark: false,
      isLocked: true,
    })

    // Derive a child pack and bind a game to parent
    const derived = styleStore.deriveStylePack(hdStarter.id, {
      name: '暗影奇幻派生',
      overrides: { fusion: { mood: 'dark_grim' } },
    })
    const created = await caller.games.create({
      name: '星辉传说',
      stylePackId: hdStarter.id,
    })

    const refreshedList = await caller.styles.list()
    const hdSummary = refreshedList.find((p) => p.id === hdStarter.id)!
    expect(hdSummary.referencedGameCount).toBe(1)
    expect(hdSummary.childStyleCount).toBe(1)

    // styles.get resolves inheritance and remains strictly read-only by default (no lastOpenedStylePackId write)
    const beforeCfg = gameStore.getStudioConfig()
    expect(beforeCfg.lastOpenedStylePackId).toBeNull()

    const fullDerived = await caller.styles.get({ id: derived.id })
    expect(fullDerived.id).toBe(derived.id)
    expect(fullDerived.parentStylePackId).toBe(hdStarter.id)
    expect(fullDerived.parentStylePackName).toBe(hdStarter.name)
    expect(fullDerived.fusion.mood).toBe('dark_grim')
    expect(fullDerived.isChassisLocked).toBe(true)

    const fullParent = await caller.styles.get({ id: hdStarter.id })
    expect(fullParent.referencedGames?.map((g) => g.id)).toEqual([created.game.id])
    expect(fullParent.childStylePacks?.map((c) => c.id)).toEqual([derived.id])
    expect(fullParent.isChassisLocked).toBe(true)

    expect(gameStore.getStudioConfig().lastOpenedStylePackId).toBeNull()

    // Traversal and nonexistent style IDs
    for (const badId of ['../etc', 'foo/bar', 'foo\\bar', '.hidden', '_jobs', '!!!', 'a\0b']) {
      await expect(caller.styles.get({ id: badId })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      })
    }
    await expect(caller.styles.get({ id: 'nonexistent_style_pack_99' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('supports games CRUD, immutable stylePackId lock, recordLastOpened, and traversal guards', async () => {
    const { caller, gameStore, gamesRootDir } = createIsolatedWorkspaceHarness()

    const packs = await caller.styles.list()
    const hdStyle = packs.find((p) => p.artRoute === 'hd_2d')!
    const pxStyle = packs.find((p) => p.artRoute === 'pixel')!

    expect(await caller.games.list()).toEqual([])

    // Create two games (custom ID + Chinese name auto-ID)
    const created1 = await caller.games.create({
      id: 'Hero_RPG',
      name: '圣殿英雄传',
      description: '  奇幻 SRPG  ',
      stylePackId: hdStyle.id,
    })
    expect(created1.game.id).toBe('hero_rpg')
    expect(created1.game.name).toBe('圣殿英雄传')
    expect(created1.game.description).toBe('奇幻 SRPG')
    expect(created1.game.stylePackId).toBe(hdStyle.id)
    expect(created1.summary.styleArtRoute).toBe('hd_2d')
    expect(created1.stylePack?.id).toBe(hdStyle.id)
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBe('hero_rpg')
    for (const sub of ['characters', 'modular', 'scenes', 'props', 'ui_assets']) {
      expect(fs.existsSync(path.join(gamesRootDir, 'hero_rpg', sub))).toBe(true)
    }

    const created2 = await caller.games.create({
      name: '像素地牢',
      stylePackId: pxStyle.id,
    })
    expect(created2.game.id).toMatch(/^game_/)
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBe(created2.game.id)

    // Passive get with recordLastOpened: false does not change lastOpenedGameId
    const passive = await caller.games.get({ id: created1.game.id, recordLastOpened: false })
    expect(passive.game.id).toBe(created1.game.id)
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBe(created2.game.id)

    // Default get records lastOpenedGameId
    const loaded = await caller.games.get({ id: created1.game.id })
    expect(loaded.game.id).toBe(created1.game.id)
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBe(created1.game.id)

    // Update name, description, colorGrade, paperDollRig, uiHudBinding, lastOpenedCharacterId
    const updated = await caller.games.update({
      id: created1.game.id,
      name: '圣殿英雄传·终章',
      description: '',
      stylePackId: hdStyle.id, // same stylePackId is permitted
      colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG, enabled: true, temperature: 12 },
      paperDollRig: {
        baseBodyId: 'body_1',
        equippedPartIds: { head: 'helm_1' },
        sockets: DEFAULT_PAPER_DOLL_SOCKETS,
      },
      uiHudBinding: { panelId: 'p1', buttonId: null, barFrameId: null, slotFrameId: null },
      lastOpenedCharacterId: 'char_hero',
      lastOpenedSceneId: null,
    })
    expect(updated.game.name).toBe('圣殿英雄传·终章')
    expect(updated.game.description).toBeUndefined()
    expect(updated.game.colorGrade?.temperature).toBe(12)
    expect(updated.game.paperDollRig?.baseBodyId).toBe('body_1')
    expect(updated.game.uiHudBinding?.panelId).toBe('p1')
    expect(updated.game.lastOpenedCharacterId).toBe('char_hero')

    // Changing locked stylePackId is rejected with BAD_REQUEST
    await expect(
      caller.games.update({
        id: created1.game.id,
        stylePackId: pxStyle.id,
      })
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringContaining('已锁定'),
    })

    // Nonexistent stylePackId on create -> BAD_REQUEST
    await expect(
      caller.games.create({
        name: '幽灵项目',
        stylePackId: 'missing_style_pack',
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    // Whitespace name & invalid nested objects rejected by Zod
    await expect(
      caller.games.create({ name: '   ', stylePackId: hdStyle.id })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(
      caller.games.update({ id: created1.game.id, name: '   ' })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(
      caller.games.update({
        id: created1.game.id,
        colorGrade: ['not-an-object'] as unknown as typeof DEFAULT_COLOR_GRADE_CONFIG,
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })

    // Path traversal & illegal IDs rejected on create/get/update/delete
    for (const badId of ['../escape', 'foo/bar', 'foo\\bar', '.git', '_jobs', '!!!', 'a\0b']) {
      await expect(
        caller.games.create({ id: badId, name: 'Bad', stylePackId: hdStyle.id })
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
      await expect(caller.games.get({ id: badId })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
      await expect(caller.games.update({ id: badId, name: 'X' })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      })
      await expect(caller.games.delete({ id: badId })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      })
    }

    // Nonexistent valid ID -> NOT_FOUND
    await expect(caller.games.get({ id: 'missing_game_01' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await expect(
      caller.games.update({ id: 'missing_game_01', name: 'X' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(caller.games.delete({ id: 'missing_game_01' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('purges jobEngine scope before removing disk directory on games.delete and updates lastOpenedGameId', async () => {
    const { caller, engine, gameStore, gamesRootDir } = createIsolatedWorkspaceHarness()

    const packs = await caller.styles.list()
    const hdStyle = packs.find((p) => p.artRoute === 'hd_2d')!
    const pxStyle = packs.find((p) => p.artRoute === 'pixel')!

    const game1 = await caller.games.create({ id: 'alpha_game', name: 'Alpha', stylePackId: hdStyle.id })
    const game2 = await caller.games.create({ id: 'beta_game', name: 'Beta', stylePackId: pxStyle.id })
    // Select alpha_game so deleting it must fall back to beta_game
    await caller.games.get({ id: game1.game.id })
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBe('alpha_game')

    // Start an in-flight job inside alpha_game so `_jobs/` exists on disk
    const gate = deferred<void>()
    let observedAbort = false
    const slowJobKind = defineJobKind({
      kind: 'test.deleteGamePurge',
      input: z.object({}),
      locks: () => ['character:hero_1'],
      run: async (_input, helpers) => {
        await helpers.runItem('main', async ({ signal }) => {
          signal.addEventListener(
            'abort',
            () => {
              observedAbort = true
            },
            { once: true }
          )
          await gate.promise
        })
      },
    })
    const scope = { kind: 'game' as const, gameId: game1.game.id }
    const runningJob = await engine.start(slowJobKind, scope, {})
    const waitPromise = engine.waitForJob(scope, runningJob.id)

    const gameDir = path.join(gamesRootDir, game1.game.id)
    const jobsDir = path.join(gameDir, '_jobs')
    expect(fs.existsSync(jobsDir)).toBe(true)

    // Spy call order: purgeScope MUST run before deleteGameProject
    const callOrder: string[] = []
    const origPurge = engine.purgeScope.bind(engine)
    vi.spyOn(engine, 'purgeScope').mockImplementation((s) => {
      callOrder.push('purgeScope')
      if (s.kind === 'game') {
        expect(fs.existsSync(path.join(gamesRootDir, s.gameId))).toBe(true)
      }
      origPurge(s)
    })
    const origDelete = gameStore.deleteGameProject
    const deleteSpy = vi.fn((id: string) => {
      callOrder.push('deleteGameProject')
      return origDelete(id)
    })
    const orderedRouter = router({
      games: createGamesRouter({
        gameStore: { ...gameStore, deleteGameProject: deleteSpy },
        engine,
      }),
    })
    const orderedCaller = createCallerFactory(orderedRouter)({})

    const delRes = await orderedCaller.games.delete({ id: game1.game.id })
    expect(delRes).toEqual({
      ok: true,
      deletedId: 'alpha_game',
      nextGameId: game2.game.id,
    })
    expect(callOrder).toEqual(['purgeScope', 'deleteGameProject'])
    expect(observedAbort).toBe(true)
    expect(fs.existsSync(gameDir)).toBe(false)
    expect(fs.existsSync(jobsDir)).toBe(false)
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBe(game2.game.id)

    // Resolve the cancelled job's async gate and confirm `_jobs/` is NOT recreated on teardown
    gate.resolve()
    await waitPromise
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fs.existsSync(jobsDir)).toBe(false)
    expect(fs.existsSync(gameDir)).toBe(false)
    expect(engine.get(scope, runningJob.id)).toBeNull()

    // Deleting a non-active game preserves lastOpenedGameId
    const game3 = await caller.games.create({ id: 'gamma_game', name: 'Gamma', stylePackId: hdStyle.id })
    await caller.games.get({ id: game2.game.id })
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBe(game2.game.id)

    const delNonActive = await caller.games.delete({ id: game3.game.id })
    expect(delNonActive).toEqual({
      ok: true,
      deletedId: 'gamma_game',
      nextGameId: game2.game.id,
    })
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBe(game2.game.id)

    // Deleting the last remaining game sets lastOpenedGameId to null
    const delLast = await caller.games.delete({ id: game2.game.id })
    expect(delLast).toEqual({
      ok: true,
      deletedId: 'beta_game',
      nextGameId: null,
    })
    expect(gameStore.getStudioConfig().lastOpenedGameId).toBeNull()
  })
})

describe('appRouter registration & trimmed Express systemRoutes', () => {
  it('exposes system, games, styles, and jobs namespaces on appRouter', async () => {
    const caller = createAppCaller({})
    const status = await caller.system.status()
    expect(typeof status.configured).toBe('boolean')
    expect(status.models.imageModel).toBe('gemini-nano-banana-3')

    const config = await caller.system.getStudioConfig()
    expect(config.defaultSyncExport).toBeDefined()

    const games = await caller.games.list()
    expect(Array.isArray(games)).toBe(true)

    const styles = await caller.styles.list()
    expect(Array.isArray(styles)).toBe(true)

    const styleJobs = await caller.jobs.list({ scope: { kind: 'styles' } })
    expect(Array.isArray(styleJobs)).toBe(true)
  })

  it('keeps only POST /api/sync-export in Express systemRoutes', () => {
    const expressRouter = createExpressSystemRouter()
    const routes = (
      expressRouter.stack as Array<{ route?: { path?: string; methods?: Record<string, boolean> } }>
    )
      .filter((layer) => Boolean(layer.route))
      .map((layer) => ({
        path: layer.route!.path,
        methods: Object.keys(layer.route!.methods || {}),
      }))

    expect(routes).toEqual([{ path: '/api/sync-export', methods: ['post'] }])
  })
})
