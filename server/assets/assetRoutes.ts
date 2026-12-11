/**
 * Immutable versioned static asset route shared across all workshops:
 * `GET /api/assets/:kind/:id/v/:versionId/{*relPath}?gameId=<gameId>`
 * (or `?scope=styles` for Style Lab assets).
 *
 * Strictly enforces:
 * - Registry lookup & scope matching (`gameId` vs `scope=styles`)
 * - Path-traversal rejection via `versionStore.resolveFile` (`assertInsideDir`)
 * - L-012 compliance: NEVER pre-sets `Cache-Control` before `res.sendFile`; immutable
 *   cache headers are passed strictly via `res.sendFile` options so 400/404 responses
 *   are never cached by browsers.
 */

import { Router, type Request, type Response } from 'express'
import type { JobScope } from '../../shared/jobs.js'
import { sanitizeId } from '../storage/fsUtils.js'
import { loadGameProject } from '../storage/gameProjectStore.js'
import { getAssetRegistryEntry, type AssetScopeContext } from './registry.js'

export interface AssetRoutesOptions {
  gamesRootDir?: string
  stylesRootDir?: string
  verifyGameExists?: (gameId: string) => boolean
}

const IMMUTABLE_MAX_AGE_MS = 31_536_000 * 1000 // 365 days

function hasUnsafePathChars(raw: string): boolean {
  return (
    raw.includes('..') ||
    raw.includes('/') ||
    raw.includes('\\') ||
    raw.includes('\0')
  )
}

function hasUnsafeAssetId(raw: string): boolean {
  return !raw || raw.startsWith('.') || raw.startsWith('_') || hasUnsafePathChars(raw)
}

function resolveScopeFromAssetRequest(
  req: Request,
  expectedScopeKind: 'game' | 'styles',
  options: AssetRoutesOptions
): { scope: JobScope } | { status: number; error: string } {
  const scopeParam = typeof req.query.scope === 'string' ? req.query.scope.trim() : ''
  if (scopeParam === 'styles') {
    if (expectedScopeKind !== 'styles') {
      return { status: 400, error: '该资产类型属于具体游戏项目，请提供 gameId。' }
    }
    return { scope: { kind: 'styles' } }
  }

  if (expectedScopeKind === 'styles') {
    return { status: 400, error: '风格资产请求请指定 ?scope=styles。' }
  }

  const rawGameId =
    (typeof req.query.gameId === 'string' && req.query.gameId.trim()) ||
    (typeof req.header('x-game-id') === 'string' && req.header('x-game-id')!.trim()) ||
    ''

  if (!rawGameId) {
    return {
      status: 400,
      error: '缺少资产作用域：请提供 ?gameId=<id>（或 X-Game-Id）查询参数。',
    }
  }
  if (hasUnsafePathChars(rawGameId)) {
    return { status: 400, error: '非法的游戏项目 ID。' }
  }

  const safeGameId = sanitizeId(rawGameId, 'game', 48)
  const exists = options.verifyGameExists
    ? options.verifyGameExists(safeGameId)
    : Boolean(loadGameProject(safeGameId))
  if (!exists) {
    return { status: 404, error: `游戏项目 "${safeGameId}" 不存在。` }
  }

  return { scope: { kind: 'game', gameId: safeGameId } }
}

function extractRelPath(rawParam: string | string[] | undefined): string {
  if (Array.isArray(rawParam)) return rawParam.join('/')
  if (typeof rawParam === 'string') return rawParam
  return ''
}

export function createAssetRouter(options: AssetRoutesOptions = {}): Router {
  const router = Router()

  router.get(
    '/api/assets/:kind/:id/v/:versionId/{*relPath}',
    (req: Request, res: Response) => {
      const kind = String(req.params.kind || '').trim()
      const id = String(req.params.id || '').trim()
      const versionId = String(req.params.versionId || '').trim()
      const relPath = extractRelPath(
        req.params.relPath as string | string[] | undefined
      )

      const entry = getAssetRegistryEntry(kind)
      if (!entry) {
        res.status(404).json({ error: `未注册的资产类型：${kind}` })
        return
      }

      const scopeResult = resolveScopeFromAssetRequest(req, entry.scopeKind, options)
      if ('error' in scopeResult) {
        res.status(scopeResult.status).json({ error: scopeResult.error })
        return
      }

      if (hasUnsafeAssetId(id) || !versionId || hasUnsafePathChars(versionId)) {
        res.status(400).json({ error: '访问路径越界，已拒绝操作。' })
        return
      }
      if (!relPath || relPath.includes('..') || relPath.includes('\\') || relPath.includes('\0')) {
        res.status(400).json({ error: '访问路径越界，已拒绝操作。' })
        return
      }

      const ctx: AssetScopeContext = {
        scope: scopeResult.scope,
        gamesRootDir: options.gamesRootDir,
        stylesRootDir: options.stylesRootDir,
      }

      let resolved: { absPath: string; mimeType: string } | null
      try {
        resolved = entry.store.resolveVersionFile(ctx, id, versionId, relPath)
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '访问路径越界，已拒绝操作。',
        })
        return
      }

      if (!resolved) {
        res.status(404).json({ error: '未找到指定版本的资源文件。' })
        return
      }

      // L-012: Set immutable Cache-Control strictly inside res.sendFile options (never before!)
      res.sendFile(resolved.absPath, {
        dotfiles: 'allow',
        maxAge: IMMUTABLE_MAX_AGE_MS,
        immutable: true,
        headers: {
          'Content-Type': resolved.mimeType,
        },
      })
    }
  )

  return router
}
