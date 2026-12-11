import { Router, type Request, type Response } from 'express'
import type { JobEvent } from '../../shared/jobs.js'
import { jobEngine, toWireJobEvent, type JobEngine } from '../jobs/jobEngine.js'
import { resolveHttpScope } from '../trpc/gameContext.js'

export const DEFAULT_SSE_HEARTBEAT_MS = 15_000
export const DEFAULT_SSE_SNAPSHOT_LIMIT = 100

export interface JobStreamRouterOptions {
  engine?: JobEngine
  heartbeatIntervalMs?: number
  snapshotLimit?: number
  verifyGameExists?: (gameId: string) => boolean
}

/**
 * Native SSE route pushing scoped background job snapshots and real-time delta events.
 * Endpoint: `GET /api/jobs/stream?gameId=<id>` or `GET /api/jobs/stream?scope=styles`.
 */
export function createJobStreamRouter(options: JobStreamRouterOptions = {}): Router {
  const router = Router()
  const engine = options.engine ?? jobEngine
  const heartbeatIntervalMs = Math.max(100, options.heartbeatIntervalMs ?? DEFAULT_SSE_HEARTBEAT_MS)

  router.get('/api/jobs/stream', (req: Request, res: Response) => {
    const scopeResult = resolveHttpScope(req, {
      expectedScopeKind: 'any',
      verifyGameExists: options.verifyGameExists,
      missingScopeMessage: '缺少任务流作用域：请提供 ?gameId=<id> 或 ?scope=styles。',
    })
    if ('error' in scopeResult) {
      res.status(scopeResult.status).json({ error: scopeResult.error })
      return
    }
    const { scope } = scopeResult

    // Disable per-request/response socket timeouts for long-lived SSE connections
    req.setTimeout(0)
    res.setTimeout(0)

    res.status(200)
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('X-Accel-Buffering', 'no')
    res.setHeader('Connection', 'keep-alive')
    res.flushHeaders()

    let closed = false
    let seq = 0

    const writeEvent = (event: JobEvent) => {
      if (closed || res.writableEnded || res.destroyed) return
      seq++
      try {
        res.write(`id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`)
      } catch {
        cleanup()
      }
    }

    const writeHeartbeat = () => {
      if (closed || res.writableEnded || res.destroyed) return
      try {
        res.write(`: heartbeat ${new Date().toISOString()}\n\n`)
      } catch {
        cleanup()
      }
    }

    // Subscribe before reading snapshot so no delta between snapshot and subscribe is missed
    const unsubscribe = engine.subscribeScope(scope, (event) => {
      writeEvent(toWireJobEvent(event))
    })

    const heartbeatTimer = setInterval(writeHeartbeat, heartbeatIntervalMs)
    heartbeatTimer.unref?.()

    const cleanup = () => {
      if (closed) return
      closed = true
      clearInterval(heartbeatTimer)
      unsubscribe()
      req.off('close', cleanup)
      res.off('close', cleanup)
      res.off('error', cleanup)
      if (!res.writableEnded && !res.destroyed) {
        try {
          res.end()
        } catch {
          // Ignore teardown errors on already-closed socket
        }
      }
    }

    req.on('close', cleanup)
    res.on('close', cleanup)
    res.on('error', cleanup)

    // Send initial bounded wire snapshot for this scope immediately on connect
    const snapshotLimit = Math.max(1, options.snapshotLimit ?? DEFAULT_SSE_SNAPSHOT_LIMIT)
    const snapshotEvent: JobEvent = {
      type: 'snapshot',
      scope,
      jobs: engine.list(scope, { limit: snapshotLimit, wire: true }),
      costSummary: engine.costSummary(scope),
      timestamp: new Date().toISOString(),
    }
    writeEvent(snapshotEvent)
  })

  return router
}
