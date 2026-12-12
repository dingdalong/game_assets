/**
 * Permanent append-only global API billing ledger (`games/_billing_ledger.jsonl`).
 *
 * Unlike per-scope `_jobs/*.json`, this ledger is never cleared by game project deletion
 * (`purgeScope`), job hiding, or 30-day job pruning. Every billed Gemini interaction is
 * recorded at most once (idempotently deduplicated in O(1) by `interactionId`).
 *
 * Crash-safety & reset semantics:
 * - If a previous crash left a truncated/corrupted trailing line without a newline,
 *   `ensureLoaded()` atomically rewrites the clean lines before any future `appendFileSync`
 *   so new entries can never get concatenated onto a broken tail.
 * - Calling `reset()` clears the visible ledger to `$0` while retaining a compact tombstone
 *   set of pre-reset `interactionId`s (`_billing_tombstones.json`) so retrying an old job
 *   that `$0`-resumes an already-paid remote interaction cannot falsely re-bill into the
 *   clean post-reset ledger.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  BillingDayBreakdown,
  BillingLedgerEntry,
  BillingModelBreakdown,
  BillingOverview,
  BillingOverviewRange,
  BillingScopeBreakdown,
} from '../../shared/jobs.js'
import { roundMicroUsd, type BillingTokenBreakdown } from '../../shared/pricing.js'
import { atomicWriteFile, atomicWriteJson } from './fsUtils.js'

const DEFAULT_LEDGER_PATH = path.join(process.cwd(), 'games', '_billing_ledger.jsonl')
const MAX_RECENT_CALLS = 50
const MAX_TOMBSTONES = 2_000

export interface BillingStoreOptions {
  /** Override ledger file path; pass `null` for in-memory only */
  ledgerPath?: string | null
  /** Optional resolver translating a `gameId` to its current display name */
  resolveGameName?: (gameId: string) => string | null
  now?: () => number
}

export interface ResetBillingOptions {
  /** Also clear pre-reset deduplication tombstones (intended for unit test isolation only). */
  clearTombstones?: boolean
}

export type RecordBillingInput = Omit<BillingLedgerEntry, 'id' | 'ts'> & {
  id?: string
  ts?: string
}

function emptyTokens(): BillingTokenBreakdown {
  return {
    input: 0,
    cached: 0,
    outputImage: 0,
    outputVideo: 0,
    outputText: 0,
    thought: 0,
    total: 0,
  }
}

function addTokens(target: BillingTokenBreakdown, delta: BillingTokenBreakdown): void {
  target.input += delta.input
  target.cached += delta.cached
  target.outputImage += delta.outputImage
  target.outputVideo += delta.outputVideo
  target.outputText += delta.outputText
  target.thought += delta.thought
  target.total += delta.total
}

function formatLocalDay(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function startOfLocalDayMs(nowMs: number): number {
  const d = new Date(nowMs)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** DST-safe calendar-day subtraction anchored to local midnight. */
function subtractLocalDaysMs(localMidnightMs: number, days: number): number {
  const d = new Date(localMidnightMs)
  d.setDate(d.getDate() - days)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function generateEntryId(): string {
  return `bill_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`
}

function isValidLedgerEntry(raw: unknown): raw is BillingLedgerEntry {
  if (!raw || typeof raw !== 'object') return false
  const r = raw as Record<string, unknown>
  return (
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    typeof r.ts === 'string' &&
    Number.isFinite(Date.parse(r.ts)) &&
    typeof r.model === 'string' &&
    r.model.length > 0 &&
    typeof r.costUsd === 'number' &&
    Number.isFinite(r.costUsd) &&
    r.costUsd >= 0
  )
}

function normalizeLoadedEntry(raw: BillingLedgerEntry): BillingLedgerEntry {
  const tokens = raw.tokens ?? emptyTokens()
  const breakdown = raw.breakdown ?? {
    inputUsd: 0,
    outputMediaUsd: 0,
    outputTextUsd: 0,
    thoughtUsd: 0,
  }
  return {
    id: raw.id,
    ts: raw.ts,
    ...(typeof raw.interactionId === 'string' && raw.interactionId
      ? { interactionId: raw.interactionId }
      : {}),
    model: raw.model,
    lane: raw.lane === 'image' || raw.lane === 'video' ? raw.lane : 'text',
    label: typeof raw.label === 'string' && raw.label ? raw.label : raw.model,
    scopeKey: typeof raw.scopeKey === 'string' && raw.scopeKey ? raw.scopeKey : 'system',
    ...(typeof raw.jobId === 'string' && raw.jobId ? { jobId: raw.jobId } : {}),
    ...(typeof raw.itemKey === 'string' && raw.itemKey ? { itemKey: raw.itemKey } : {}),
    status:
      raw.status === 'failed' || raw.status === 'cancelled' || raw.status === 'incomplete'
        ? raw.status
        : 'completed',
    costSource: raw.costSource === 'estimate' ? 'estimate' : 'usage',
    costUsd: roundMicroUsd(raw.costUsd),
    breakdown: {
      inputUsd: roundMicroUsd(breakdown.inputUsd),
      outputMediaUsd: roundMicroUsd(breakdown.outputMediaUsd),
      outputTextUsd: roundMicroUsd(breakdown.outputTextUsd),
      thoughtUsd: roundMicroUsd(breakdown.thoughtUsd),
    },
    tokens: {
      input: Math.max(0, Math.floor(Number(tokens.input) || 0)),
      cached: Math.max(0, Math.floor(Number(tokens.cached) || 0)),
      outputImage: Math.max(0, Math.floor(Number(tokens.outputImage) || 0)),
      outputVideo: Math.max(0, Math.floor(Number(tokens.outputVideo) || 0)),
      outputText: Math.max(0, Math.floor(Number(tokens.outputText) || 0)),
      thought: Math.max(0, Math.floor(Number(tokens.thought) || 0)),
      total: Math.max(0, Math.floor(Number(tokens.total) || 0)),
    },
  }
}

function shouldUpgradeBillingEntry(
  existing: BillingLedgerEntry,
  incoming: BillingLedgerEntry
): boolean {
  // Never downgrade verified usage to a heuristic estimate
  if (existing.costSource === 'usage' && incoming.costSource === 'estimate') {
    return false
  }
  // Always upgrade a fallback estimate once verified Google usage arrives
  if (existing.costSource === 'estimate' && incoming.costSource === 'usage') {
    return true
  }
  const hasMoreSpendOrTokens =
    incoming.costUsd > existing.costUsd + 1e-6 || incoming.tokens.total > existing.tokens.total
  // Upgrade a partial/cancelled record when a later terminal status brings more complete usage
  if (existing.status === 'cancelled' && incoming.status !== 'cancelled' && hasMoreSpendOrTokens) {
    return true
  }
  // Upgrade verified usage if a subsequent poll returns strictly fuller usage for the same interaction
  if (incoming.costSource === 'usage' && hasMoreSpendOrTokens) {
    return true
  }
  return false
}

function mergeUpgradedEntry(
  existing: BillingLedgerEntry,
  incoming: BillingLedgerEntry
): BillingLedgerEntry {
  return {
    ...existing,
    ts: incoming.ts || existing.ts,
    status: incoming.status,
    costSource: incoming.costSource,
    costUsd: incoming.costUsd,
    breakdown: incoming.breakdown,
    tokens: incoming.tokens,
    ...(incoming.jobId ? { jobId: incoming.jobId } : {}),
    ...(incoming.itemKey ? { itemKey: incoming.itemKey } : {}),
  }
}

export class BillingStore {
  private readonly ledgerPath: string | null
  private readonly tombstonePath: string | null
  private readonly resolveGameName?: (gameId: string) => string | null
  private readonly now: () => number
  private loaded = false
  private entries: BillingLedgerEntry[] = []
  private readonly billedByInteractionId = new Map<string, BillingLedgerEntry>()
  private readonly tombstoneInteractionIds = new Set<string>()

  constructor(options: BillingStoreOptions = {}) {
    if (options.ledgerPath === null) {
      this.ledgerPath = null
    } else if (typeof options.ledgerPath === 'string') {
      this.ledgerPath = path.resolve(options.ledgerPath)
    } else if (Boolean(process.env.VITEST)) {
      // Never write unit-test mocks into the real workspace billing ledger
      this.ledgerPath = null
    } else {
      this.ledgerPath = DEFAULT_LEDGER_PATH
    }
    this.tombstonePath = this.ledgerPath
      ? path.join(path.dirname(this.ledgerPath), '_billing_tombstones.json')
      : null
    this.resolveGameName = options.resolveGameName
    this.now = options.now ?? (() => Date.now())
  }

  private loadTombstones(): void {
    if (!this.tombstonePath || !fs.existsSync(this.tombstonePath)) return
    try {
      const raw = JSON.parse(fs.readFileSync(this.tombstonePath, 'utf8')) as unknown
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (typeof item === 'string' && item.trim()) {
            this.tombstoneInteractionIds.add(item.trim())
          }
        }
      }
    } catch {
      // Non-fatal tombstone read error
    }
  }

  private persistTombstones(): void {
    if (!this.tombstonePath) return
    try {
      if (this.tombstoneInteractionIds.size === 0) {
        if (fs.existsSync(this.tombstonePath)) {
          fs.unlinkSync(this.tombstonePath)
        }
        return
      }
      const list = Array.from(this.tombstoneInteractionIds).slice(-MAX_TOMBSTONES)
      atomicWriteJson(this.tombstonePath, list)
    } catch (err) {
      console.error(`[BillingStore] Failed to persist tombstones ${this.tombstonePath}:`, err)
    }
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    this.entries = []
    this.billedByInteractionId.clear()
    this.tombstoneInteractionIds.clear()
    this.loadTombstones()

    if (!this.ledgerPath || !fs.existsSync(this.ledgerPath)) return

    try {
      const raw = fs.readFileSync(this.ledgerPath, 'utf8')
      let needsRepair = raw.length > 0 && !raw.endsWith('\n')
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed) as unknown
          if (!isValidLedgerEntry(parsed)) {
            needsRepair = true
            continue
          }
          const entry = normalizeLoadedEntry(parsed)
          if (entry.interactionId) {
            const prev = this.billedByInteractionId.get(entry.interactionId)
            if (prev) {
              needsRepair = true
              if (shouldUpgradeBillingEntry(prev, entry)) {
                const merged = mergeUpgradedEntry(prev, entry)
                const prevIdx = this.entries.indexOf(prev)
                if (prevIdx >= 0) this.entries[prevIdx] = merged
                this.billedByInteractionId.set(entry.interactionId, merged)
              }
              continue
            }
            this.billedByInteractionId.set(entry.interactionId, entry)
          }
          this.entries.push(entry)
        } catch {
          // Malformed partial line (e.g. abrupt power loss mid-write) — schedule atomic repair
          needsRepair = true
        }
      }

      // Repair corrupted/unterminated tail immediately so the next append never merges onto garbage
      if (needsRepair) {
        const cleanPayload =
          this.entries.length > 0
            ? `${this.entries.map((e) => JSON.stringify(e)).join('\n')}\n`
            : ''
        try {
          atomicWriteFile(this.ledgerPath, cleanPayload)
        } catch (repairErr) {
          console.error(`[BillingStore] Failed to repair ledger ${this.ledgerPath}:`, repairErr)
        }
      }
    } catch (err) {
      console.error(`[BillingStore] Failed to load ledger ${this.ledgerPath}:`, err)
    }
  }

  reload(): void {
    this.loaded = false
    this.ensureLoaded()
  }

  hasInteraction(interactionId: string | undefined | null): boolean {
    if (!interactionId) return false
    this.ensureLoaded()
    const id = interactionId.trim()
    return this.billedByInteractionId.has(id) || this.tombstoneInteractionIds.has(id)
  }

  getEntryByInteractionId(interactionId: string | undefined | null): BillingLedgerEntry | undefined {
    if (!interactionId) return undefined
    this.ensureLoaded()
    const found = this.billedByInteractionId.get(interactionId.trim())
    return found ? { ...found, breakdown: { ...found.breakdown }, tokens: { ...found.tokens } } : undefined
  }

  /** Sum recorded USD across a set of unique `interactionId`s (for accurate cross-retry round/batch totals). */
  sumByInteractionIds(interactionIds: Iterable<string>): number {
    this.ensureLoaded()
    const seen = new Set<string>()
    let sum = 0
    for (const rawId of interactionIds) {
      const id = rawId?.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const entry = this.billedByInteractionId.get(id)
      if (entry) sum += entry.costUsd
    }
    return roundMicroUsd(sum)
  }

  record(
    input: RecordBillingInput
  ): { recorded: boolean; updated?: boolean; deltaCostUsd: number; entry: BillingLedgerEntry } {
    this.ensureLoaded()
    const interactionId = input.interactionId?.trim() || undefined
    const safeTs =
      input.ts && Number.isFinite(Date.parse(input.ts))
        ? input.ts
        : new Date(this.now()).toISOString()

    if (interactionId) {
      const existing = this.billedByInteractionId.get(interactionId)
      if (existing) {
        const candidate = normalizeLoadedEntry({
          ...input,
          id: existing.id,
          ts: safeTs,
          interactionId,
        })
        if (shouldUpgradeBillingEntry(existing, candidate)) {
          const upgraded = mergeUpgradedEntry(existing, candidate)
          const deltaCostUsd = Math.max(0, roundMicroUsd(upgraded.costUsd - existing.costUsd))
          const prevIdx = this.entries.indexOf(existing)
          if (prevIdx >= 0) {
            this.entries[prevIdx] = upgraded
          } else {
            this.entries.push(upgraded)
          }
          this.billedByInteractionId.set(interactionId, upgraded)

          if (this.ledgerPath) {
            try {
              fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true })
              fs.appendFileSync(this.ledgerPath, `${JSON.stringify(upgraded)}\n`, 'utf8')
            } catch (err) {
              console.error(`[BillingStore] Failed to append upgraded entry to ${this.ledgerPath}:`, err)
            }
          }
          return { recorded: true, updated: true, deltaCostUsd, entry: upgraded }
        }
        return { recorded: false, deltaCostUsd: 0, entry: existing }
      }
      if (this.tombstoneInteractionIds.has(interactionId)) {
        // Historical interaction settled before a user ledger reset: never re-bill into clean ledger
        const synthetic = normalizeLoadedEntry({
          ...input,
          id: input.id || generateEntryId(),
          ts: safeTs,
          interactionId,
          costUsd: 0,
          breakdown: { inputUsd: 0, outputMediaUsd: 0, outputTextUsd: 0, thoughtUsd: 0 },
        })
        return { recorded: false, deltaCostUsd: 0, entry: synthetic }
      }
    }

    const entry = normalizeLoadedEntry({
      ...input,
      id: input.id || generateEntryId(),
      ts: safeTs,
      ...(interactionId ? { interactionId } : {}),
    })

    if (interactionId) {
      this.billedByInteractionId.set(interactionId, entry)
    }
    this.entries.push(entry)

    if (this.ledgerPath) {
      try {
        fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true })
        fs.appendFileSync(this.ledgerPath, `${JSON.stringify(entry)}\n`, 'utf8')
      } catch (err) {
        console.error(`[BillingStore] Failed to append ledger entry to ${this.ledgerPath}:`, err)
      }
    }

    return { recorded: true, deltaCostUsd: entry.costUsd, entry }
  }

  private resolveScopeLabel(scopeKey: string): string {
    if (scopeKey === 'styles') return '风格实验室'
    if (scopeKey === 'system') return '系统设置 / 独立调用'
    if (scopeKey.startsWith('game:')) {
      const gameId = scopeKey.slice('game:'.length)
      const resolved = this.resolveGameName?.(gameId)
      return resolved ? resolved : `已删除项目 (${gameId})`
    }
    return scopeKey
  }

  getOverview(range: BillingOverviewRange = '30d'): BillingOverview {
    this.ensureLoaded()
    const nowMs = this.now()
    const todayStartMs = startOfLocalDayMs(nowMs)
    const last7StartMs = subtractLocalDaysMs(todayStartMs, 6)
    const last30StartMs = subtractLocalDaysMs(todayStartMs, 29)
    const rangeStartMs =
      range === '7d' ? last7StartMs : range === '30d' ? last30StartMs : Number.NEGATIVE_INFINITY

    let todayUsd = 0
    let last7DaysUsd = 0
    let last30DaysUsd = 0
    let allTimeUsd = 0

    let rangeTotalUsd = 0
    let rangeThoughtUsd = 0
    let rangeCalls = 0
    let estimatedCalls = 0

    const modelMap = new Map<string, BillingModelBreakdown>()
    const scopeMap = new Map<string, BillingScopeBreakdown>()
    const dayMap = new Map<string, BillingDayBreakdown>()
    const rangedEntries: Array<{ entry: BillingLedgerEntry; tsMs: number }> = []

    for (const entry of this.entries) {
      const tsMs = Date.parse(entry.ts)
      const hasValidTs = Number.isFinite(tsMs)
      allTimeUsd += entry.costUsd
      if (hasValidTs) {
        if (tsMs >= todayStartMs) todayUsd += entry.costUsd
        if (tsMs >= last7StartMs) last7DaysUsd += entry.costUsd
        if (tsMs >= last30StartMs) last30DaysUsd += entry.costUsd
      }

      if (range !== 'all' && (!hasValidTs || tsMs < rangeStartMs)) continue

      rangedEntries.push({ entry, tsMs: hasValidTs ? tsMs : 0 })
      rangeTotalUsd += entry.costUsd
      rangeThoughtUsd += entry.breakdown.thoughtUsd
      rangeCalls++
      if (entry.costSource === 'estimate') estimatedCalls++

      let mBucket = modelMap.get(entry.model)
      if (!mBucket) {
        mBucket = {
          model: entry.model,
          calls: 0,
          costUsd: 0,
          inputUsd: 0,
          outputMediaUsd: 0,
          outputTextUsd: 0,
          thoughtUsd: 0,
          thoughtRatio: 0,
          tokens: emptyTokens(),
        }
        modelMap.set(entry.model, mBucket)
      }
      mBucket.calls++
      mBucket.costUsd += entry.costUsd
      mBucket.inputUsd += entry.breakdown.inputUsd
      mBucket.outputMediaUsd += entry.breakdown.outputMediaUsd
      mBucket.outputTextUsd += entry.breakdown.outputTextUsd
      mBucket.thoughtUsd += entry.breakdown.thoughtUsd
      addTokens(mBucket.tokens, entry.tokens)

      let sBucket = scopeMap.get(entry.scopeKey)
      if (!sBucket) {
        sBucket = {
          scopeKey: entry.scopeKey,
          label: this.resolveScopeLabel(entry.scopeKey),
          calls: 0,
          costUsd: 0,
        }
        scopeMap.set(entry.scopeKey, sBucket)
      }
      sBucket.calls++
      sBucket.costUsd += entry.costUsd

      if (hasValidTs) {
        const dayKey = formatLocalDay(new Date(tsMs))
        let dBucket = dayMap.get(dayKey)
        if (!dBucket) {
          dBucket = { day: dayKey, calls: 0, costUsd: 0, thoughtUsd: 0 }
          dayMap.set(dayKey, dBucket)
        }
        dBucket.calls++
        dBucket.costUsd += entry.costUsd
        dBucket.thoughtUsd += entry.breakdown.thoughtUsd
      }
    }

    const byModel = Array.from(modelMap.values())
      .map((m) => ({
        ...m,
        costUsd: roundMicroUsd(m.costUsd),
        inputUsd: roundMicroUsd(m.inputUsd),
        outputMediaUsd: roundMicroUsd(m.outputMediaUsd),
        outputTextUsd: roundMicroUsd(m.outputTextUsd),
        thoughtUsd: roundMicroUsd(m.thoughtUsd),
        thoughtRatio: m.costUsd > 0 ? Number((m.thoughtUsd / m.costUsd).toFixed(4)) : 0,
      }))
      .sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls)

    const byScope = Array.from(scopeMap.values())
      .map((s) => ({
        ...s,
        costUsd: roundMicroUsd(s.costUsd),
      }))
      .sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls)

    const byDay = Array.from(dayMap.values())
      .map((d) => ({
        ...d,
        costUsd: roundMicroUsd(d.costUsd),
        thoughtUsd: roundMicroUsd(d.thoughtUsd),
      }))
      .sort((a, b) => a.day.localeCompare(b.day))

    const recentCalls = rangedEntries
      .sort((a, b) => b.tsMs - a.tsMs)
      .slice(0, MAX_RECENT_CALLS)
      .map((item) => item.entry)

    return {
      range,
      todayUsd: roundMicroUsd(todayUsd),
      last7DaysUsd: roundMicroUsd(last7DaysUsd),
      last30DaysUsd: roundMicroUsd(last30DaysUsd),
      allTimeUsd: roundMicroUsd(allTimeUsd),
      rangeTotalUsd: roundMicroUsd(rangeTotalUsd),
      rangeThoughtUsd: roundMicroUsd(rangeThoughtUsd),
      rangeCalls,
      estimatedCalls,
      byModel,
      byScope,
      byDay,
      recentCalls,
    }
  }

  listAll(): BillingLedgerEntry[] {
    this.ensureLoaded()
    return this.entries.map((e) => ({
      ...e,
      breakdown: { ...e.breakdown },
      tokens: { ...e.tokens },
    }))
  }

  reset(options?: ResetBillingOptions): void {
    this.ensureLoaded()
    if (options?.clearTombstones) {
      this.tombstoneInteractionIds.clear()
    } else {
      for (const id of this.billedByInteractionId.keys()) {
        this.tombstoneInteractionIds.add(id)
      }
      // Trim tombstone set if huge
      if (this.tombstoneInteractionIds.size > MAX_TOMBSTONES) {
        const keep = Array.from(this.tombstoneInteractionIds).slice(-MAX_TOMBSTONES)
        this.tombstoneInteractionIds.clear()
        for (const id of keep) this.tombstoneInteractionIds.add(id)
      }
    }

    this.entries = []
    this.billedByInteractionId.clear()
    this.loaded = true

    if (this.ledgerPath && fs.existsSync(this.ledgerPath)) {
      try {
        fs.unlinkSync(this.ledgerPath)
      } catch (err) {
        console.error(`[BillingStore] Failed to remove ledger ${this.ledgerPath}:`, err)
      }
    }
    this.persistTombstones()
  }
}

export function createBillingStore(options?: BillingStoreOptions): BillingStore {
  return new BillingStore(options)
}

/** Lazy game-name lookup with short-lived cache to avoid synchronous disk scans on every overview poll */
let registeredGameNameResolver: ((gameId: string) => string | null) | undefined
const gameNameCache = new Map<string, { name: string | null; expiresAt: number }>()
const GAME_NAME_CACHE_TTL_MS = 10_000

export function registerBillingGameNameResolver(
  resolver: (gameId: string) => string | null
): void {
  registeredGameNameResolver = resolver
  gameNameCache.clear()
}

export function invalidateBillingGameNameCache(gameId?: string): void {
  if (gameId) {
    gameNameCache.delete(gameId)
  } else {
    gameNameCache.clear()
  }
}

export const billingStore = new BillingStore({
  resolveGameName: (gameId) => {
    const now = Date.now()
    const cached = gameNameCache.get(gameId)
    if (cached && cached.expiresAt > now) {
      return cached.name
    }
    const name = registeredGameNameResolver?.(gameId) ?? null
    gameNameCache.set(gameId, { name, expiresAt: now + GAME_NAME_CACHE_TTL_MS })
    return name
  },
})
