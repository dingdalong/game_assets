import PQueue from 'p-queue'
import type { GeminiLane, GeminiLaneStats } from '../../shared/jobs.js'
import { redactSensitiveText } from '../config.js'
import {
  bindJobContext,
  createAbortError,
  getJobContext,
  isAbortError,
  isInSchedulerSlot,
  mergeAbortSignals,
  withSchedulerSlot,
} from './jobContext.js'

export const GEMINI_LANE_CONCURRENCY: Record<GeminiLane, number> = {
  image: 3,
  video: 3,
  text: 6,
}

export const DEFAULT_CIRCUIT_OPEN_MS = 60_000

const ALL_LANES: readonly GeminiLane[] = ['image', 'video', 'text'] as const

export function unwrapErrorChain(err: unknown): string {
  const parts: string[] = []
  let cur: unknown = err
  let depth = 0
  while (cur && depth < 4) {
    const msg = cur instanceof Error ? cur.message : String(cur)
    if (msg && !parts.some((p) => p.includes(msg))) {
      parts.push(msg)
    }
    cur = cur instanceof Error ? (cur as { cause?: unknown }).cause : undefined
    depth++
  }
  return parts.join(' | ') || String(err)
}

export class GeminiCircuitOpenError extends Error {
  readonly code = 'GEMINI_CIRCUIT_OPEN'
  readonly skipped = true
  readonly lane: GeminiLane
  readonly openUntilMs: number
  readonly reason?: string

  constructor(lane: GeminiLane, openUntilMs: number, reason?: string, nowMs = Date.now()) {
    const remainingSec = Math.max(1, Math.ceil((openUntilMs - nowMs) / 1000))
    const detail = reason ? `（触发原因：${reason}）` : ''
    super(`Gemini ${lane} 通道处于限流熔断保护期（约剩余 ${remainingSec}s），已跳过排队请求${detail}`)
    this.name = 'GeminiCircuitOpenError'
    this.lane = lane
    this.openUntilMs = openUntilMs
    this.reason = reason
  }
}

export function isGeminiCircuitOpenError(err: unknown): err is GeminiCircuitOpenError {
  return (
    err instanceof GeminiCircuitOpenError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { code?: unknown }).code === 'GEMINI_CIRCUIT_OPEN' &&
      (err as { skipped?: unknown }).skipped === true)
  )
}

export function isGeminiQuotaOrCapacityError(err: unknown): boolean {
  if (isAbortError(err) || isGeminiCircuitOpenError(err)) return false
  const msg = unwrapErrorChain(err).toLowerCase()
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('service unavailable')
  )
}

/**
 * Infer the appropriate scheduler lane from a Gemini Interactions request payload.
 */
export function inferGeminiLane(params: Record<string, unknown> | null | undefined): GeminiLane {
  if (!params || typeof params !== 'object') return 'text'

  const modalities = Array.isArray(params.response_modalities)
    ? params.response_modalities.map((m) => String(m).toLowerCase())
    : []
  if (modalities.includes('video')) return 'video'
  if (modalities.includes('image')) return 'image'

  const genConfig = params.generation_config as Record<string, unknown> | undefined
  if (genConfig && typeof genConfig === 'object') {
    if ('video_config' in genConfig && genConfig.video_config) return 'video'
    if ('image_config' in genConfig && genConfig.image_config) return 'image'
  }

  const model = typeof params.model === 'string' ? params.model.toLowerCase() : ''
  if (model.includes('omni') || model.includes('veo') || model.includes('video')) {
    return 'video'
  }
  if (model.includes('banana') || model.includes('imagen') || model.includes('image')) {
    return 'image'
  }
  return 'text'
}

export interface GeminiScheduleOptions {
  priority?: number
  signal?: AbortSignal
}

export interface GeminiSchedulerConfig {
  concurrency?: Partial<Record<GeminiLane, number>>
  circuitOpenMs?: number
  now?: () => number
  isCircuitTrippingError?: (err: unknown) => boolean
}

interface LaneState {
  queue: PQueue
  calls: number
  active: number
  circuitOpenUntilMs: number
  circuitReason?: string
}

export class GeminiScheduler {
  private readonly lanes: Record<GeminiLane, LaneState>
  private readonly circuitOpenMs: number
  private readonly now: () => number
  private readonly isCircuitTrippingError: (err: unknown) => boolean

  constructor(config?: GeminiSchedulerConfig) {
    this.circuitOpenMs = Math.max(1, config?.circuitOpenMs ?? DEFAULT_CIRCUIT_OPEN_MS)
    this.now = config?.now ?? (() => Date.now())
    this.isCircuitTrippingError = config?.isCircuitTrippingError ?? isGeminiQuotaOrCapacityError

    const concurrency: Record<GeminiLane, number> = {
      image: Math.max(1, config?.concurrency?.image ?? GEMINI_LANE_CONCURRENCY.image),
      video: Math.max(1, config?.concurrency?.video ?? GEMINI_LANE_CONCURRENCY.video),
      text: Math.max(1, config?.concurrency?.text ?? GEMINI_LANE_CONCURRENCY.text),
    }

    this.lanes = {
      image: {
        queue: new PQueue({ concurrency: concurrency.image }),
        calls: 0,
        active: 0,
        circuitOpenUntilMs: 0,
      },
      video: {
        queue: new PQueue({ concurrency: concurrency.video }),
        calls: 0,
        active: 0,
        circuitOpenUntilMs: 0,
      },
      text: {
        queue: new PQueue({ concurrency: concurrency.text }),
        calls: 0,
        active: 0,
        circuitOpenUntilMs: 0,
      },
    }
  }

  isCircuitOpen(lane: GeminiLane): boolean {
    const state = this.lanes[lane]
    if (state.circuitOpenUntilMs <= 0) return false
    if (this.now() >= state.circuitOpenUntilMs) {
      state.circuitOpenUntilMs = 0
      state.circuitReason = undefined
      return false
    }
    return true
  }

  getCircuitOpenUntil(lane: GeminiLane): number | null {
    return this.isCircuitOpen(lane) ? this.lanes[lane].circuitOpenUntilMs : null
  }

  tripCircuit(lane: GeminiLane, reason?: string, durationMs?: number): void {
    const state = this.lanes[lane]
    const openMs = Math.max(1, durationMs ?? this.circuitOpenMs)
    const until = this.now() + openMs
    if (until > state.circuitOpenUntilMs) {
      state.circuitOpenUntilMs = until
    }
    const safeReason = reason ? redactSensitiveText(reason) : undefined
    if (safeReason) {
      state.circuitReason = safeReason
    }
    console.warn(
      `[GeminiScheduler] 通道 ${lane} 触发熔断 ${Math.round(openMs / 1000)}s${safeReason ? ` — ${safeReason}` : ''}`
    )
  }

  resetCircuit(lane?: GeminiLane): void {
    const targets = lane ? [lane] : ALL_LANES
    for (const target of targets) {
      this.lanes[target].circuitOpenUntilMs = 0
      this.lanes[target].circuitReason = undefined
    }
  }

  resetStats(): void {
    for (const lane of ALL_LANES) {
      this.lanes[lane].calls = 0
    }
  }

  clear(lane?: GeminiLane): void {
    const targets = lane ? [lane] : ALL_LANES
    for (const target of targets) {
      this.lanes[target].queue.clear()
    }
  }

  getLaneStats(): Record<GeminiLane, GeminiLaneStats> {
    const result = {} as Record<GeminiLane, GeminiLaneStats>
    for (const lane of ALL_LANES) {
      const state = this.lanes[lane]
      const openUntil = this.getCircuitOpenUntil(lane)
      result[lane] = {
        calls: state.calls,
        active: state.active,
        queued: state.queue.size,
        circuitOpenUntil: openUntil !== null ? new Date(openUntil).toISOString() : null,
      }
    }
    return result
  }

  async enqueue<T>(
    lane: GeminiLane,
    task: (ctx: { signal?: AbortSignal }) => Promise<T>,
    options?: GeminiScheduleOptions
  ): Promise<T> {
    const effectiveSignal = mergeAbortSignals(options?.signal, getJobContext()?.signal)
    if (effectiveSignal?.aborted) {
      throw createAbortError(effectiveSignal)
    }

    // Prevent nested-slot deadlock: callers already holding a scheduler slot pass through directly.
    if (isInSchedulerSlot()) {
      return task({ signal: effectiveSignal })
    }

    const state = this.lanes[lane]
    if (this.isCircuitOpen(lane)) {
      throw new GeminiCircuitOpenError(
        lane,
        state.circuitOpenUntilMs,
        state.circuitReason,
        this.now()
      )
    }

    // Use a wait-phase AbortController so p-queue removes waiting items immediately on abort,
    // while already-running tasks receive `effectiveSignal` directly and finish clean teardown
    // (such as remote `interactions.cancel(id)`) before settling.
    let queueWaitController: AbortController | undefined
    let onQueueWaitAbort: (() => void) | undefined
    if (effectiveSignal) {
      queueWaitController = new AbortController()
      onQueueWaitAbort = () => {
        queueWaitController!.abort(createAbortError(effectiveSignal))
      }
      effectiveSignal.addEventListener('abort', onQueueWaitAbort, { once: true })
    }

    const detachWaitAbort = () => {
      if (effectiveSignal && onQueueWaitAbort) {
        effectiveSignal.removeEventListener('abort', onQueueWaitAbort)
        onQueueWaitAbort = undefined
      }
    }

    const boundRunner = bindJobContext(async () => {
      detachWaitAbort()
      if (effectiveSignal?.aborted) {
        throw createAbortError(effectiveSignal)
      }
      if (this.isCircuitOpen(lane)) {
        throw new GeminiCircuitOpenError(
          lane,
          state.circuitOpenUntilMs,
          state.circuitReason,
          this.now()
        )
      }
      state.calls++
      state.active++
      try {
        return await withSchedulerSlot(() => task({ signal: effectiveSignal }))
      } catch (err) {
        if (
          !isAbortError(err) &&
          !isGeminiCircuitOpenError(err) &&
          this.isCircuitTrippingError(err)
        ) {
          this.tripCircuit(lane, unwrapErrorChain(err))
        }
        throw err
      } finally {
        state.active--
      }
    })

    try {
      return await state.queue.add(boundRunner, {
        priority: options?.priority ?? 0,
        signal: queueWaitController?.signal,
      })
    } finally {
      detachWaitAbort()
    }
  }
}

export function createGeminiScheduler(config?: GeminiSchedulerConfig): GeminiScheduler {
  return new GeminiScheduler(config)
}

export const geminiScheduler = createGeminiScheduler()
