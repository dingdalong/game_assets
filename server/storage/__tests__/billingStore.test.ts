import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createBillingStore } from '../billingStore.js'

const tmpDirs: string[] = []

function makeTmpLedgerPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-billing-test-'))
  tmpDirs.push(dir)
  return path.join(dir, '_billing_ledger.jsonl')
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('server/storage/billingStore — global persistent JSONL ledger', () => {
  it('persists entries to JSONL, deduplicates by interactionId, reloads cleanly, and resets to $0', () => {
    const ledgerPath = makeTmpLedgerPath()
    const store = createBillingStore({
      ledgerPath,
      resolveGameName: (id) => (id === 'game_live' ? '星海纪元' : null),
    })

    const r1 = store.record({
      interactionId: 'int_nb3_001',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'benchmark-scene',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.0847,
      breakdown: { inputUsd: 0.0024, outputMediaUsd: 0.0336, outputTextUsd: 0, thoughtUsd: 0.0486 },
      tokens: { input: 1622, cached: 0, outputImage: 1120, outputVideo: 0, outputText: 0, thought: 6483, total: 9225 },
    })
    expect(r1.recorded).toBe(true)

    // Duplicate interactionId MUST be ignored idempotently (no double billing!)
    const dup = store.record({
      interactionId: 'int_nb3_001',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'benchmark-scene',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.0847,
      breakdown: { inputUsd: 0.0024, outputMediaUsd: 0.0336, outputTextUsd: 0, thoughtUsd: 0.0486 },
      tokens: { input: 1622, cached: 0, outputImage: 1120, outputVideo: 0, outputText: 0, thought: 6483, total: 9225 },
    })
    expect(dup.recorded).toBe(false)

    // Record spend for a live game AND a deleted game
    store.record({
      interactionId: 'int_txt_002',
      model: 'gemini-4-hydrogen',
      lane: 'text',
      label: 'bible-generate',
      scopeKey: 'game:game_live',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.015,
      breakdown: { inputUsd: 0.003, outputMediaUsd: 0, outputTextUsd: 0.006, thoughtUsd: 0.006 },
      tokens: { input: 2000, cached: 0, outputImage: 0, outputVideo: 0, outputText: 800, thought: 800, total: 3600 },
    })
    store.record({
      interactionId: 'int_del_003',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'character-master',
      scopeKey: 'game:game_deleted_99',
      status: 'failed',
      costSource: 'usage',
      costUsd: 0.05,
      breakdown: { inputUsd: 0.002, outputMediaUsd: 0, outputTextUsd: 0, thoughtUsd: 0.048 },
      tokens: { input: 1333, cached: 0, outputImage: 0, outputVideo: 0, outputText: 0, thought: 6400, total: 7733 },
    })

    // Fresh instance reloads all 3 entries from disk and keeps deleted game's spend intact
    const reloaded = createBillingStore({
      ledgerPath,
      resolveGameName: (id) => (id === 'game_live' ? '星海纪元' : null),
    })
    const overview = reloaded.getOverview('all')
    expect(overview.allTimeUsd).toBeCloseTo(0.1497, 4)
    expect(overview.rangeCalls).toBe(3)
    expect(overview.byModel).toHaveLength(2)

    const nb3Row = overview.byModel.find((m) => m.model === 'gemini-nano-banana-3')!
    expect(nb3Row.calls).toBe(2)
    expect(nb3Row.costUsd).toBeCloseTo(0.1347, 4)
    expect(nb3Row.thoughtUsd).toBeCloseTo(0.0966, 4)
    expect(nb3Row.thoughtRatio).toBeGreaterThan(0.7)

    const liveScope = overview.byScope.find((s) => s.scopeKey === 'game:game_live')!
    expect(liveScope.label).toBe('星海纪元')
    const deletedScope = overview.byScope.find((s) => s.scopeKey === 'game:game_deleted_99')!
    expect(deletedScope.label).toContain('已删除项目')
    expect(deletedScope.costUsd).toBeCloseTo(0.05, 4)

    // Duplicate interactionId remains blocked even after reload from disk
    expect(reloaded.hasInteraction('int_nb3_001')).toBe(true)

    // Reset clears both disk and memory back to $0
    reloaded.reset()
    const afterReset = reloaded.getOverview('all')
    expect(afterReset.allTimeUsd).toBe(0)
    expect(afterReset.rangeCalls).toBe(0)
    expect(fs.existsSync(ledgerPath)).toBe(false)
  })

  it('filters 7d / 30d / all ranges accurately while preserving allTimeUsd', () => {
    const ledgerPath = makeTmpLedgerPath()
    const store = createBillingStore({ ledgerPath })
    const now = Date.now()

    store.record({
      ts: new Date(now - 2 * 86_400_000).toISOString(),
      model: 'gemini-4-hydrogen',
      lane: 'text',
      label: 'recent-2d',
      scopeKey: 'system',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.1,
      breakdown: { inputUsd: 0.02, outputMediaUsd: 0, outputTextUsd: 0.04, thoughtUsd: 0.04 },
      tokens: { input: 1000, cached: 0, outputImage: 0, outputVideo: 0, outputText: 500, thought: 500, total: 2000 },
    })
    store.record({
      ts: new Date(now - 15 * 86_400_000).toISOString(),
      model: 'gemini-4-hydrogen',
      lane: 'text',
      label: 'mid-15d',
      scopeKey: 'system',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.2,
      breakdown: { inputUsd: 0.04, outputMediaUsd: 0, outputTextUsd: 0.08, thoughtUsd: 0.08 },
      tokens: { input: 2000, cached: 0, outputImage: 0, outputVideo: 0, outputText: 1000, thought: 1000, total: 4000 },
    })
    store.record({
      ts: new Date(now - 45 * 86_400_000).toISOString(),
      model: 'gemini-4-hydrogen',
      lane: 'text',
      label: 'old-45d',
      scopeKey: 'system',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.5,
      breakdown: { inputUsd: 0.1, outputMediaUsd: 0, outputTextUsd: 0.2, thoughtUsd: 0.2 },
      tokens: { input: 5000, cached: 0, outputImage: 0, outputVideo: 0, outputText: 2500, thought: 2500, total: 10000 },
    })

    const ov7 = store.getOverview('7d')
    expect(ov7.rangeTotalUsd).toBeCloseTo(0.1, 4)
    expect(ov7.last7DaysUsd).toBeCloseTo(0.1, 4)
    expect(ov7.last30DaysUsd).toBeCloseTo(0.3, 4)
    expect(ov7.allTimeUsd).toBeCloseTo(0.8, 4)

    const ov30 = store.getOverview('30d')
    expect(ov30.rangeTotalUsd).toBeCloseTo(0.3, 4)
    expect(ov30.rangeCalls).toBe(2)

    const ovAll = store.getOverview('all')
    expect(ovAll.rangeTotalUsd).toBeCloseTo(0.8, 4)
    expect(ovAll.rangeCalls).toBe(3)
    expect(ovAll.byDay).toHaveLength(3)
    // recentCalls sorts strictly newest-first regardless of append order
    expect(ovAll.recentCalls.map((e) => e.label)).toEqual(['recent-2d', 'mid-15d', 'old-45d'])
  })

  it('repairs truncated/corrupted trailing JSONL lines before appending so new entries survive reload', () => {
    const ledgerPath = makeTmpLedgerPath()
    const validLine = JSON.stringify({
      id: 'bill_ok_1',
      ts: new Date().toISOString(),
      interactionId: 'int_ok_1',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'ok-1',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.05,
      breakdown: { inputUsd: 0.002, outputMediaUsd: 0.0336, outputTextUsd: 0, thoughtUsd: 0.0144 },
      tokens: { input: 1000, cached: 0, outputImage: 1120, outputVideo: 0, outputText: 0, thought: 1920, total: 4040 },
    })
    // Simulate mid-write crash: valid line + partial JSON tail WITHOUT trailing newline
    fs.writeFileSync(ledgerPath, `${validLine}\n{"id":"bill_corrupt","ts":"2026-12-12`, 'utf8')

    const store = createBillingStore({ ledgerPath })
    store.record({
      interactionId: 'int_after_crash_2',
      model: 'gemini-omni-1.2-flash',
      lane: 'video',
      label: 'after-crash-video',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.3,
      breakdown: { inputUsd: 0.004, outputMediaUsd: 0.287, outputTextUsd: 0, thoughtUsd: 0.009 },
      tokens: { input: 2000, cached: 0, outputImage: 0, outputVideo: 23900, outputText: 0, thought: 1000, total: 26900 },
    })

    // Fresh instance MUST read BOTH the pre-crash valid entry AND the post-crash appended entry!
    const reloaded = createBillingStore({ ledgerPath })
    const ov = reloaded.getOverview('all')
    expect(ov.rangeCalls).toBe(2)
    expect(ov.allTimeUsd).toBeCloseTo(0.35, 4)
    expect(reloaded.sumByInteractionIds(['int_ok_1', 'int_after_crash_2', 'int_ok_1'])).toBeCloseTo(
      0.35,
      4
    )
  })

  it('persists pre-reset tombstones so retrying pre-reset resumed interactions cannot re-bill into a $0 ledger', () => {
    const ledgerPath = makeTmpLedgerPath()
    const store = createBillingStore({ ledgerPath })
    store.record({
      interactionId: 'int_pre_reset_paid',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'pre-reset',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.08,
      breakdown: { inputUsd: 0.002, outputMediaUsd: 0.0336, outputTextUsd: 0, thoughtUsd: 0.0444 },
      tokens: { input: 1333, cached: 0, outputImage: 1120, outputVideo: 0, outputText: 0, thought: 5920, total: 8373 },
    })

    store.reset()
    expect(store.getOverview('all').allTimeUsd).toBe(0)

    // Even after server restart, resuming `int_pre_reset_paid` MUST be deduped at $0!
    const reloaded = createBillingStore({ ledgerPath })
    expect(reloaded.hasInteraction('int_pre_reset_paid')).toBe(true)
    const rebill = reloaded.record({
      interactionId: 'int_pre_reset_paid',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'pre-reset',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.08,
      breakdown: { inputUsd: 0.002, outputMediaUsd: 0.0336, outputTextUsd: 0, thoughtUsd: 0.0444 },
      tokens: { input: 1333, cached: 0, outputImage: 1120, outputVideo: 0, outputText: 0, thought: 5920, total: 8373 },
    })
    expect(rebill.recorded).toBe(false)
    expect(reloaded.getOverview('all').allTimeUsd).toBe(0)

    // Meanwhile a brand-new post-reset interaction bills normally
    const fresh = reloaded.record({
      interactionId: 'int_post_reset_fresh',
      model: 'gemini-3.5-flash-lite',
      lane: 'text',
      label: 'tiny-flash-lite',
      scopeKey: 'system',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.000044,
      breakdown: { inputUsd: 0.000006, outputMediaUsd: 0, outputTextUsd: 0.000013, thoughtUsd: 0.000025 },
      tokens: { input: 20, cached: 0, outputImage: 0, outputVideo: 0, outputText: 5, thought: 10, total: 35 },
    })
    expect(fresh.recorded).toBe(true)
    expect(reloaded.getOverview('all').allTimeUsd).toBeCloseTo(0.000044, 6)
    expect(reloaded.getOverview('all').rangeCalls).toBe(1)
  })

  it('upgrades a partial/estimate ledger entry when fuller verified usage arrives and compacts on reload', () => {
    const ledgerPath = makeTmpLedgerPath()
    const store = createBillingStore({ ledgerPath })

    // 1. Initial partial cancelled record ($0.003 input only)
    const first = store.record({
      interactionId: 'int_upgrade_me',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'cancel-partial',
      scopeKey: 'styles',
      status: 'cancelled',
      costSource: 'usage',
      costUsd: 0.003,
      breakdown: { inputUsd: 0.003, outputMediaUsd: 0, outputTextUsd: 0, thoughtUsd: 0 },
      tokens: { input: 2000, cached: 0, outputImage: 0, outputVideo: 0, outputText: 0, thought: 0, total: 2000 },
    })
    expect(first.recorded).toBe(true)
    expect(first.deltaCostUsd).toBeCloseTo(0.003, 6)

    // 2. Later full completed verified usage arrives ($0.0366) -> upgrades in-place & returns exact delta ($0.0336)
    const upgraded = store.record({
      interactionId: 'int_upgrade_me',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'completed-full',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'usage',
      costUsd: 0.0366,
      breakdown: { inputUsd: 0.003, outputMediaUsd: 0.0336, outputTextUsd: 0, thoughtUsd: 0 },
      tokens: { input: 2000, cached: 0, outputImage: 1120, outputVideo: 0, outputText: 0, thought: 0, total: 3120 },
    })
    expect(upgraded.recorded).toBe(true)
    expect(upgraded.updated).toBe(true)
    expect(upgraded.deltaCostUsd).toBeCloseTo(0.0336, 6)
    expect(store.getOverview('all').allTimeUsd).toBeCloseTo(0.0366, 6)
    expect(store.getOverview('all').rangeCalls).toBe(1)
    expect(store.getEntryByInteractionId('int_upgrade_me')?.status).toBe('completed')

    // 3. Verified usage is NEVER downgraded by a later estimate
    const downgrade = store.record({
      interactionId: 'int_upgrade_me',
      model: 'gemini-nano-banana-3',
      lane: 'image',
      label: 'late-estimate',
      scopeKey: 'styles',
      status: 'completed',
      costSource: 'estimate',
      costUsd: 0.05,
      breakdown: { inputUsd: 0, outputMediaUsd: 0.05, outputTextUsd: 0, thoughtUsd: 0 },
      tokens: { input: 0, cached: 0, outputImage: 0, outputVideo: 0, outputText: 0, thought: 0, total: 0 },
    })
    expect(downgrade.recorded).toBe(false)
    expect(downgrade.deltaCostUsd).toBe(0)
    expect(store.getOverview('all').allTimeUsd).toBeCloseTo(0.0366, 6)

    // 4. Reload from disk replays upgraded entry and compacts duplicate lines cleanly
    const reloaded = createBillingStore({ ledgerPath })
    expect(reloaded.getOverview('all').rangeCalls).toBe(1)
    expect(reloaded.getOverview('all').allTimeUsd).toBeCloseTo(0.0366, 6)
    expect(reloaded.getEntryByInteractionId('int_upgrade_me')?.status).toBe('completed')
    const diskLines = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n')
    expect(diskLines).toHaveLength(1)
  })
})
