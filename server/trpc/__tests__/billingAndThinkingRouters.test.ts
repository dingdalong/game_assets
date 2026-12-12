import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createJobEngine } from '../../jobs/jobEngine.js'
import { createBillingStore } from '../../storage/billingStore.js'
import { createGameProjectStore } from '../../storage/gameProjectStore.js'
import { createStylePackStore } from '../../storage/stylePackStore.js'
import { createJobsRouter } from '../routers/jobs.js'
import { createSystemRouter } from '../routers/system.js'
import { createCallerFactory, router } from '../trpc.js'
import { hydrateModelSettingsFromConfig } from '../../config.js'

const tmpDirs: string[] = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-billing-trpc-'))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

describe('tRPC jobs & system billing/thinking routers', () => {
  it('serves billingOverview ranges and requires explicit confirmation token on resetBillingLedger', async () => {
    const tmp = makeTmpDir()
    const engine = createJobEngine({
      gamesRootDir: path.join(tmp, 'games'),
      stylesRootDir: path.join(tmp, 'styles'),
    })
    const billing = createBillingStore({
      ledgerPath: path.join(tmp, 'games', '_billing_ledger.jsonl'),
    })
    billing.record({
      interactionId: 'int_trpc_1',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'prop:base',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.0512,
      breakdown: { inputUsd: 0.002, outputMediaUsd: 0.0336, outputTextUsd: 0, thoughtUsd: 0.0156 },
      tokens: { input: 1333, cached: 0, outputImage: 1120, outputVideo: 0, outputText: 0, thought: 2080, total: 4533 },
    })

    const app = router({
      jobs: createJobsRouter({ engine, billing }),
    })
    const caller = createCallerFactory(app)({})

    const ov = await caller.jobs.billingOverview({ range: '30d' })
    expect(ov.allTimeUsd).toBeCloseTo(0.0512, 4)
    expect(ov.rangeCalls).toBe(1)

    // Rejects invalid range
    await expect(
      caller.jobs.billingOverview({ range: '90d' as never })
    ).rejects.toThrow()

    // Rejects reset without exact confirmation token
    await expect(
      caller.jobs.resetBillingLedger({ confirm: 'WRONG' as never })
    ).rejects.toThrow()

    // Succeeds with explicit confirmation token and returns zeroed overview
    const afterReset = await caller.jobs.resetBillingLedger({ confirm: 'RESET_BILLING_LEDGER' })
    expect(afterReset.allTimeUsd).toBe(0)
    expect(afterReset.rangeCalls).toBe(0)
    // Pre-reset interactionId remains tombstoned against accidental re-billing
    expect(billing.hasInteraction('int_trpc_1')).toBe(true)
  })

  it('persists thinking-level & model preferences cleanly and tests draft textModel in system.testConnection', async () => {
    const tmp = makeTmpDir()
    const styleStore = createStylePackStore(path.join(tmp, 'styles'), { seedStarters: false })
    const gameStore = createGameProjectStore(path.join(tmp, 'games'), styleStore)

    const testConnSpy = vi.fn(async (_key: string, model: string) => ({
      ok: true,
      model,
      reply: 'PIXELFORGE_OK',
      latencyMs: 120,
      egressLabel: 'direct',
    }))

    const app = router({
      system: createSystemRouter({
        getApiKey: () => 'AIzaFakeTestKeyForRouter1234',
        getStudioConfig: gameStore.getStudioConfig,
        updateStudioConfig: gameStore.updateStudioConfig,
        testGeminiConnection: testConnSpy,
      }),
    })
    const caller = createCallerFactory(app)({})

    // Rejects unsupported thinking levels (`low` on NB3, `minimal` on text preference)
    await expect(
      caller.system.updateStudioConfig({ imageThinkingLevel: 'low' as never })
    ).rejects.toThrow()
    await expect(
      caller.system.updateStudioConfig({ textThinkingLevel: 'minimal' as never })
    ).rejects.toThrow()

    // Persists valid thinking levels across disk reload
    const updated = await caller.system.updateStudioConfig({
      imageThinkingLevel: 'minimal',
      textThinkingLevel: 'high',
    })
    expect(updated.imageThinkingLevel).toBe('minimal')
    expect(updated.textThinkingLevel).toBe('high')

    const reloadedStore = createGameProjectStore(path.join(tmp, 'games'), styleStore)
    expect(reloadedStore.getStudioConfig().imageThinkingLevel).toBe('minimal')
    expect(reloadedStore.getStudioConfig().textThinkingLevel).toBe('high')

    // Persisted model preferences hydrate cleanly across simulated restart
    reloadedStore.updateStudioConfig({
      models: { textModel: 'gemini-3.5-flash-lite', imageSize: '2K', batchImageSize: '1K' },
    })
    const hydrated = hydrateModelSettingsFromConfig(reloadedStore.getStudioConfig())
    expect(hydrated.textModel).toBe('gemini-3.5-flash-lite')
    expect(hydrated.imageSize).toBe('2K')
    // Restore default runtimeModels for other test files
    hydrateModelSettingsFromConfig({
      ...reloadedStore.getStudioConfig(),
      models: { textModel: 'gemini-4-hydrogen', imageSize: '1K', batchImageSize: '1K' },
    })

    // testConnection tests draft `textModel` instead of saved model
    const testRes = await caller.system.testConnection({
      textModel: 'gemini-4-neon',
    })
    expect(testRes.ok).toBe(true)
    if (testRes.ok) {
      expect(testRes.model).toBe('gemini-4-neon')
    }
    expect(testConnSpy).toHaveBeenCalledWith(
      'AIzaFakeTestKeyForRouter1234',
      'gemini-4-neon',
      undefined
    )
  })
})
