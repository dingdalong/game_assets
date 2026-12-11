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
import { redactSensitiveText } from '../config.js'
import { hasUnsafeRawId } from '../storage/fsUtils.js'
import { resolveHttpScope } from '../trpc/gameContext.js'
import { getAssetRegistryEntry, type AssetScopeContext } from './registry.js'

export interface AssetRoutesOptions {
  gamesRootDir?: string
  stylesRootDir?: string
  verifyGameExists?: (gameId: string) => boolean
}

const IMMUTABLE_MAX_AGE_MS = 31_536_000 * 1000 // 365 days

function hasUnsafeRelPath(raw: string): boolean {
  return !raw || raw.includes('..') || raw.includes('\\') || raw.includes('\0')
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

      const scopeResult = resolveHttpScope(req, {
        expectedScopeKind: entry.scopeKind,
        verifyGameExists: options.verifyGameExists,
        missingScopeMessage: '缺少资产作用域：请提供 ?gameId=<id>（或 X-Game-Id）查询参数。',
      })
      if ('error' in scopeResult) {
        res.status(scopeResult.status).json({ error: scopeResult.error })
        return
      }

      if (hasUnsafeRawId(id) || hasUnsafeRawId(versionId)) {
        res.status(400).json({ error: '访问路径越界，已拒绝操作。' })
        return
      }
      if (hasUnsafeRelPath(relPath)) {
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
        const safeMsg = redactSensitiveText(err instanceof Error ? err.message : String(err))
        const isClientError = safeMsg.includes('越界') || safeMsg.includes('非法')
        console.error(
          `[AssetRoutes] !! GET /api/assets/${kind}/${id}/v/${versionId}/${relPath} failed (${isClientError ? 400 : 500}): ${safeMsg}`
        )
        res.status(isClientError ? 400 : 500).json({
          error: isClientError ? safeMsg : '读取资产文件失败。',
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
