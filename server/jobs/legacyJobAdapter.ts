/**
 * Transitional Express adapter for legacy generation endpoints (Phase 0A–4; removed in Phase 5).
 * Keeps every existing Express request/response contract 100% compatible while:
 * 1. Recording a non-retryable (`retryable: false`) job in the matching scope (`game` or `styles`),
 *    capturing `estimatedCostUsd` from the JSON response body.
 * 2. Running the handler inside `runWithJobContext` so AbortSignal, remote `interactions.cancel(id)`,
 *    progress updates, and scheduler lane accounting work transparently.
 * 3. Detecting client disconnect (`res.on('close')` with `!res.writableFinished`) or TaskTray
 *    cancellation (`jobs.cancel`), aborting underlying Gemini calls and suppressing broken writes.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express'
import type { JobScope, JobTarget } from '../../shared/jobs.js'
import { formatGeminiError } from '../services/geminiClient.js'
import { loadGameProject } from '../storage/gameProjectStore.js'
import { extractGameIdFromRequest } from '../routes/routeUtils.js'
import { createAbortError, getJobContext, isAbortError, runWithJobContext } from './jobContext.js'
import { jobEngine, type JobEngine } from './jobEngine.js'

export type LegacyRouteRequest = Request<Record<string, string>>

export interface LegacyJobAdapterOptions {
  kind: string
  title: string | ((req: LegacyRouteRequest) => string)
  resolveScope: (req: Request) => JobScope | null
  target?: JobTarget | ((req: LegacyRouteRequest) => JobTarget | undefined)
  itemLabel?: string | ((req: LegacyRouteRequest) => string)
  summarizeInput?: (req: LegacyRouteRequest) => unknown
  engine?: JobEngine
}

/**
 * Standard game scope resolver for legacy Express routes.
 * Returns `null` when no valid existing gameId is supplied so the wrapped handler
 * still returns its original 400/404 response untouched.
 */
export function resolveLegacyGameScope(req: Request): JobScope | null {
  const gameId = extractGameIdFromRequest(req)
  if (!gameId) return null
  const game = loadGameProject(gameId)
  if (!game) return null
  return { kind: 'game', gameId: game.id }
}

/**
 * Standard style lab scope resolver for legacy Express routes.
 */
export function resolveLegacyStylesScope(): JobScope {
  return { kind: 'styles' }
}

/**
 * Guard helper for legacy route handlers right before persisting generated artifacts to disk.
 * Prevents stale outputs from being written if the job was cancelled right as Gemini resolved.
 */
export function assertLegacyJobNotAborted(): void {
  const signal = getJobContext()?.signal
  if (signal?.aborted) {
    throw createAbortError(signal)
  }
}

function extractEstimatedCostFromBody(body: unknown): number | undefined {
  if (!body || typeof body !== 'object') return undefined
  const raw = (body as { estimatedCostUsd?: unknown }).estimatedCostUsd
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw
  }
  return undefined
}

function extractErrorFromBody(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const raw = (body as { error?: unknown }).error
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim()
  }
  return undefined
}

/**
 * Wrap a legacy Express async route handler so it is tracked by `jobEngine`
 * without altering the external HTTP request/response protocol.
 */
export function withLegacyJob(
  options: LegacyJobAdapterOptions,
  handler: (req: LegacyRouteRequest, res: Response, next: NextFunction) => unknown | Promise<unknown>
): RequestHandler {
  const engine = options.engine ?? jobEngine

  return (rawReq: Request, res: Response, next: NextFunction) => {
    const req = rawReq as LegacyRouteRequest
    const scope = options.resolveScope(req)
    if (!scope) {
      Promise.resolve(handler(req, res, next)).catch(next)
      return
    }

    const title = typeof options.title === 'function' ? options.title(req) : options.title
    const target = typeof options.target === 'function' ? options.target(req) : options.target
    const itemLabel =
      typeof options.itemLabel === 'function' ? options.itemLabel(req) : options.itemLabel
    const input = options.summarizeInput ? options.summarizeInput(req) : { route: req.path }

    const handle = engine.beginExternalJob({
      scope,
      kind: options.kind,
      title,
      target,
      input,
      itemLabel: itemLabel ?? title,
      retryable: false,
    })

    let clientDisconnected = false
    let observedCostUsd: number | undefined
    let observedError: string | undefined
    let observedStatusCode = 200
    let responseDispatched = false

    const origJson = res.json.bind(res)
    const origSend = res.send.bind(res)
    const origEnd = res.end.bind(res)

    const restoreResponseMethods = () => {
      res.json = origJson
      res.send = origSend
      res.end = origEnd
    }

    const shouldSuppressWrite = (): boolean =>
      clientDisconnected || res.destroyed || res.writableEnded

    const onClose = () => {
      if (!res.writableFinished && !responseDispatched) {
        clientDisconnected = true
        if (!handle.isCancelled()) {
          handle.cancel()
        }
      }
    }
    res.on('close', onClose)

    // Observe JSON response body for cost/error tracking while keeping protocol identical.
    res.json = ((body: unknown) => {
      if (shouldSuppressWrite()) {
        return res
      }
      if (handle.isCancelled()) {
        // Task was cancelled via TaskTray while HTTP client is still waiting:
        // never deliver stale success payloads; reply once with 499 JSON error.
        if (!res.headersSent) {
          responseDispatched = true
          res.status(499)
          return origJson({ error: '任务已取消' })
        }
        return res
      }
      responseDispatched = true
      observedStatusCode = res.statusCode || 200
      const bodyCost = extractEstimatedCostFromBody(body)
      if (bodyCost !== undefined) {
        observedCostUsd = bodyCost
      }
      if (observedStatusCode >= 400) {
        observedError = extractErrorFromBody(body) ?? `HTTP ${observedStatusCode}`
      }
      return origJson(body)
    }) as Response['json']

    res.send = ((body?: unknown) => {
      if (shouldSuppressWrite()) {
        return res
      }
      if (handle.isCancelled() && !responseDispatched) {
        if (!res.headersSent) {
          responseDispatched = true
          res.status(499)
          return origJson({ error: '任务已取消' })
        }
        return res
      }
      responseDispatched = true
      observedStatusCode = res.statusCode || 200
      return origSend(body)
    }) as Response['send']

    res.end = ((...args: Parameters<Response['end']>) => {
      if (shouldSuppressWrite()) {
        return res
      }
      responseDispatched = true
      return origEnd(...args)
    }) as Response['end']

    void runWithJobContext(handle.contextInit, async () => {
      try {
        await handler(req, res, next)

        if (handle.isCancelled()) {
          if (!shouldSuppressWrite() && !res.headersSent) {
            responseDispatched = true
            res.status(499)
            origJson({ error: '任务已取消' })
          }
          return
        }

        if (observedStatusCode >= 400) {
          handle.fail(observedError || `请求失败（HTTP ${observedStatusCode}）`, {
            costUsd: observedCostUsd,
          })
        } else {
          handle.complete({ costUsd: observedCostUsd })
        }
      } catch (err) {
        if (handle.isCancelled() || isAbortError(err)) {
          if (!handle.isCancelled()) {
            handle.cancel()
          }
          if (!shouldSuppressWrite() && !res.headersSent) {
            responseDispatched = true
            res.status(499)
            origJson({ error: '任务已取消' })
          }
          return
        }

        const formatted = formatGeminiError(err)
        handle.fail(formatted, { costUsd: observedCostUsd })
        if (!shouldSuppressWrite() && !res.headersSent) {
          responseDispatched = true
          res.status(500)
          origJson({ error: formatted })
        }
      } finally {
        res.off('close', onClose)
        restoreResponseMethods()
      }
    })
  }
}
