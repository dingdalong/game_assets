import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import express, { Router, type NextFunction, type Request, type Response } from 'express'
import type { JobScope } from '../../shared/jobs.js'
import { redactSensitiveText } from '../config.js'
import { getJobContext } from '../jobs/jobContext.js'
import {
  assertInsideDir,
  atomicWriteFile,
  resolveInsideDir,
  sanitizeId,
} from '../storage/fsUtils.js'
import { resolveHttpScope } from '../trpc/gameContext.js'

const DEFAULT_GAMES_DIR = path.join(process.cwd(), 'games')
const DEFAULT_STYLES_DIR = path.join(process.cwd(), 'styles')
const UPLOADS_DIR_NAME = '_uploads'
const JOBS_DIR_NAME = '_jobs'

export const DEFAULT_STALE_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000 // 24h
export const DEFAULT_UPLOAD_CLEANUP_INTERVAL_MS = 60 * 60 * 1000 // 60m
const MAX_RAW_BODY_BYTES = 100 * 1024 * 1024 // 100MB hard envelope

interface UploadTypeRule {
  canonicalMime: string
  defaultExt: string
  allowedExts: readonly string[]
  maxBytes: number
  category: 'image' | 'video' | 'motion' | 'export_text'
}

const TEXT_EXPORT_RULE: UploadTypeRule = {
  canonicalMime: 'text/plain; charset=utf-8',
  defaultExt: '.txt',
  allowedExts: ['.cube', '.tres', '.tscn', '.gdshader', '.shader', '.css', '.meta'],
  maxBytes: 25 * 1024 * 1024,
  category: 'export_text',
}

const TEXT_PLAIN_ALLOWED_EXTS = new Set<string>([
  '.bvh',
  '.svg',
  '.json',
  '.cube',
  '.tres',
  '.tscn',
  '.gdshader',
  '.shader',
  '.css',
  '.meta',
])

const MIME_RULES: Record<string, UploadTypeRule> = {
  'image/png': {
    canonicalMime: 'image/png',
    defaultExt: '.png',
    allowedExts: ['.png'],
    maxBytes: 25 * 1024 * 1024,
    category: 'image',
  },
  'image/jpeg': {
    canonicalMime: 'image/jpeg',
    defaultExt: '.jpg',
    allowedExts: ['.jpg', '.jpeg'],
    maxBytes: 25 * 1024 * 1024,
    category: 'image',
  },
  'image/webp': {
    canonicalMime: 'image/webp',
    defaultExt: '.webp',
    allowedExts: ['.webp'],
    maxBytes: 25 * 1024 * 1024,
    category: 'image',
  },
  'image/gif': {
    canonicalMime: 'image/gif',
    defaultExt: '.gif',
    allowedExts: ['.gif'],
    maxBytes: 25 * 1024 * 1024,
    category: 'image',
  },
  'image/svg+xml': {
    canonicalMime: 'image/svg+xml',
    defaultExt: '.svg',
    allowedExts: ['.svg'],
    maxBytes: 25 * 1024 * 1024,
    category: 'image',
  },
  'application/json': {
    canonicalMime: 'application/json',
    defaultExt: '.json',
    allowedExts: ['.json'],
    maxBytes: 25 * 1024 * 1024,
    category: 'export_text',
  },
  'text/css': {
    canonicalMime: 'text/css; charset=utf-8',
    defaultExt: '.css',
    allowedExts: ['.css'],
    maxBytes: 25 * 1024 * 1024,
    category: 'export_text',
  },
  'video/mp4': {
    canonicalMime: 'video/mp4',
    defaultExt: '.mp4',
    allowedExts: ['.mp4'],
    maxBytes: 100 * 1024 * 1024,
    category: 'video',
  },
  'video/webm': {
    canonicalMime: 'video/webm',
    defaultExt: '.webm',
    allowedExts: ['.webm'],
    maxBytes: 100 * 1024 * 1024,
    category: 'video',
  },
  'video/quicktime': {
    canonicalMime: 'video/quicktime',
    defaultExt: '.mov',
    allowedExts: ['.mov'],
    maxBytes: 100 * 1024 * 1024,
    category: 'video',
  },
  'model/gltf-binary': {
    canonicalMime: 'model/gltf-binary',
    defaultExt: '.glb',
    allowedExts: ['.glb'],
    maxBytes: 50 * 1024 * 1024,
    category: 'motion',
  },
  'model/bvh': {
    canonicalMime: 'model/bvh',
    defaultExt: '.bvh',
    allowedExts: ['.bvh'],
    maxBytes: 20 * 1024 * 1024,
    category: 'motion',
  },
  'application/x-bvh': {
    canonicalMime: 'model/bvh',
    defaultExt: '.bvh',
    allowedExts: ['.bvh'],
    maxBytes: 20 * 1024 * 1024,
    category: 'motion',
  },
}

const EXT_TO_RULE: Record<string, UploadTypeRule> = {
  '.png': MIME_RULES['image/png'],
  '.jpg': MIME_RULES['image/jpeg'],
  '.jpeg': MIME_RULES['image/jpeg'],
  '.webp': MIME_RULES['image/webp'],
  '.gif': MIME_RULES['image/gif'],
  '.svg': MIME_RULES['image/svg+xml'],
  '.json': MIME_RULES['application/json'],
  '.mp4': MIME_RULES['video/mp4'],
  '.webm': MIME_RULES['video/webm'],
  '.mov': MIME_RULES['video/quicktime'],
  '.glb': MIME_RULES['model/gltf-binary'],
  '.bvh': MIME_RULES['model/bvh'],
  '.cube': TEXT_EXPORT_RULE,
  '.tres': TEXT_EXPORT_RULE,
  '.tscn': TEXT_EXPORT_RULE,
  '.gdshader': TEXT_EXPORT_RULE,
  '.shader': TEXT_EXPORT_RULE,
  '.css': MIME_RULES['text/css'],
  '.meta': TEXT_EXPORT_RULE,
}

export interface UploadStorageOptions {
  gamesRootDir?: string
  stylesRootDir?: string
  verifyGameExists?: (gameId: string) => boolean
  /** Optional explicit jobId for resolving staged job inputs in `_jobs/<jobId>_inputs/`. */
  jobId?: string
}

export interface UploadMetadataResponse {
  uploadId: string
  scope: JobScope
  mimeType: string
  extension: string
  sizeBytes: number
  originalName?: string
  createdAt: string
}

export interface CleanupUploadsResult {
  scannedDirs: number
  removedCount: number
}

export function getUploadsDirForScope(
  scope: JobScope,
  options: UploadStorageOptions = {}
): string {
  const gamesRoot = path.resolve(options.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const stylesRoot = path.resolve(options.stylesRootDir ?? DEFAULT_STYLES_DIR)

  if (scope.kind === 'styles') {
    return assertInsideDir(stylesRoot, path.join(stylesRoot, UPLOADS_DIR_NAME), {
      errorMessage: '非法风格上传目录路径。',
    })
  }
  const safeGameId = sanitizeId(scope.gameId, 'game', 48)
  const gameDir = assertInsideDir(gamesRoot, path.join(gamesRoot, safeGameId), {
    errorMessage: '非法游戏上传目录路径。',
  })
  return assertInsideDir(gameDir, path.join(gameDir, UPLOADS_DIR_NAME), {
    errorMessage: '非法游戏上传目录路径。',
  })
}

export function getJobInputsDirForScope(
  scope: JobScope,
  jobId: string,
  options: UploadStorageOptions = {}
): string {
  const gamesRoot = path.resolve(options.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const stylesRoot = path.resolve(options.stylesRootDir ?? DEFAULT_STYLES_DIR)
  const safeJobId = sanitizeId(jobId, 'job', 96)
  const jobsDir =
    scope.kind === 'styles'
      ? assertInsideDir(stylesRoot, path.join(stylesRoot, JOBS_DIR_NAME), {
          errorMessage: '非法风格任务目录路径。',
        })
      : (() => {
          const safeGameId = sanitizeId(scope.gameId, 'game', 48)
          const gameDir = assertInsideDir(gamesRoot, path.join(gamesRoot, safeGameId), {
            errorMessage: '非法游戏任务目录路径。',
          })
          return assertInsideDir(gameDir, path.join(gameDir, JOBS_DIR_NAME), {
            errorMessage: '非法游戏任务目录路径。',
          })
        })()
  return assertInsideDir(jobsDir, path.join(jobsDir, `${safeJobId}_inputs`), {
    errorMessage: '非法任务输入目录路径。',
  })
}

export function resolveUploadFilePath(
  scope: JobScope,
  uploadId: string,
  options: UploadStorageOptions = {}
): string {
  const trimmed = String(uploadId || '').trim()
  if (!/^[a-z0-9_-]+\.[a-z0-9]{2,8}$/i.test(trimmed)) {
    throw new Error('非法的 uploadId 格式。')
  }
  const activeJobId = options.jobId ?? getJobContext()?.jobId
  if (activeJobId) {
    const stagedDir = getJobInputsDirForScope(scope, activeJobId, options)
    const stagedPath = resolveInsideDir(stagedDir, trimmed, {
      errorMessage: '上传文件路径越界，已拒绝访问。',
    })
    if (fs.existsSync(stagedPath)) {
      return stagedPath
    }
  }
  const dir = getUploadsDirForScope(scope, options)
  return resolveInsideDir(dir, trimmed, {
    errorMessage: '上传文件路径越界，已拒绝访问。',
  })
}

function resolveUploadType(
  rawContentType: string | undefined,
  rawFilename: string | undefined
): { rule: UploadTypeRule; ext: string; originalName?: string } | { error: string } {
  const baseMime = String(rawContentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  const originalName = rawFilename ? path.basename(String(rawFilename).trim()) : undefined
  const rawExt = originalName ? path.extname(originalName).toLowerCase() : ''

  // Generic binary/text MIME types must supply a recognized whitelisted file extension
  if (!baseMime || baseMime === 'application/octet-stream' || baseMime === 'text/plain') {
    const rule = rawExt ? EXT_TO_RULE[rawExt] : undefined
    if (!rule) {
      return {
        error:
          '无法识别上传文件类型，请设置正确的 Content-Type 或提供合法扩展名（png/jpg/webp/gif/svg/json/mp4/webm/mov/glb/bvh/cube/tres/tscn/gdshader/shader/css/meta）。',
      }
    }
    if (baseMime === 'text/plain' && !TEXT_PLAIN_ALLOWED_EXTS.has(rawExt)) {
      return {
        error:
          'text/plain 仅允许上传白名单文本导出或动作文件（.bvh/.svg/.json/.cube/.tres/.tscn/.gdshader/.shader/.css/.meta）。',
      }
    }
    return { rule, ext: rawExt, originalName }
  }

  const rule = MIME_RULES[baseMime]
  if (!rule) {
    return {
      error: `不支持的上传文件类型：${baseMime}（仅支持常见图片/SVG、JSON、白名单引擎导出文本、视频与 .glb/.bvh 动作文件）。`,
    }
  }
  if (rawExt && !rule.allowedExts.includes(rawExt)) {
    return {
      error: `文件扩展名 ${rawExt} 与 Content-Type（${baseMime}）不匹配。`,
    }
  }
  return {
    rule,
    ext: rawExt || rule.defaultExt,
    originalName,
  }
}

function resolveScopeFromUploadRequest(
  req: Request,
  options: UploadStorageOptions
): { scope: JobScope } | { status: number; error: string } {
  return resolveHttpScope(req, {
    expectedScopeKind: 'any',
    verifyGameExists: options.verifyGameExists,
    missingScopeMessage: '缺少上传作用域：请提供 ?gameId=<id>（或 X-Game-Id）或 ?scope=styles。',
    notFoundSuffix: '，无法接收上传文件',
  })
}

function formatMaxSizeLabel(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))}MB`
}

interface ValidatedUploadLocals {
  uploadScope?: JobScope
  uploadType?: { rule: UploadTypeRule; ext: string; originalName?: string }
  uploadMaxBytes?: number
}

export function createUploadRouter(options: UploadStorageOptions = {}): Router {
  const router = Router()
  const rawParsersByLimit = new Map<number, ReturnType<typeof express.raw>>()
  const getRawParserForLimit = (limitBytes: number) => {
    const capped = Math.min(limitBytes, MAX_RAW_BODY_BYTES)
    let parser = rawParsersByLimit.get(capped)
    if (!parser) {
      parser = express.raw({
        type: () => true,
        limit: capped,
      })
      rawParsersByLimit.set(capped, parser)
    }
    return parser
  }

  // Pre-validate scope, MIME/extension, and Content-Length BEFORE buffering body into RAM.
  const preValidateUpload = (req: Request, res: Response, next: NextFunction): void => {
    const scopeResult = resolveScopeFromUploadRequest(req, options)
    if ('error' in scopeResult) {
      res.status(scopeResult.status).json({ error: scopeResult.error })
      return
    }

    const rawFilename =
      (typeof req.query.filename === 'string' ? req.query.filename : undefined) ||
      req.header('x-upload-filename') ||
      req.header('x-filename')

    const typeResult = resolveUploadType(req.header('content-type'), rawFilename)
    if ('error' in typeResult) {
      res.status(400).json({ error: typeResult.error })
      return
    }

    const rawContentLength = req.header('content-length')
    if (rawContentLength !== undefined) {
      const declaredBytes = Number(rawContentLength)
      if (Number.isFinite(declaredBytes) && declaredBytes >= 0) {
        if (declaredBytes === 0) {
          res.status(400).json({ error: '上传文件内容为空。' })
          return
        }
        if (declaredBytes > typeResult.rule.maxBytes) {
          res.status(413).json({
            error: `文件体积超限（当前 ${(declaredBytes / (1024 * 1024)).toFixed(1)}MB，该类型上限为 ${formatMaxSizeLabel(typeResult.rule.maxBytes)}）。`,
          })
          return
        }
      }
    }

    const locals = res.locals as ValidatedUploadLocals
    locals.uploadScope = scopeResult.scope
    locals.uploadType = typeResult
    locals.uploadMaxBytes = typeResult.rule.maxBytes

    getRawParserForLimit(typeResult.rule.maxBytes)(req, res, next)
  }

  router.post(
    '/api/uploads',
    preValidateUpload,
    (req: Request, res: Response) => {
      const locals = res.locals as ValidatedUploadLocals
      const scope = locals.uploadScope
      const typeResult = locals.uploadType
      if (!scope || !typeResult) {
        console.error('[Uploads] POST /api/uploads missing pre-validated scope/type state')
        res.status(500).json({ error: '上传预校验状态缺失。' })
        return
      }

      const body = req.body
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({ error: '上传文件内容为空。' })
        return
      }

      if (body.length > typeResult.rule.maxBytes) {
        res.status(413).json({
          error: `文件体积超限（当前 ${(body.length / (1024 * 1024)).toFixed(1)}MB，该类型上限为 ${formatMaxSizeLabel(typeResult.rule.maxBytes)}）。`,
        })
        return
      }

      try {
        const uploadId = `upl_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}${typeResult.ext}`
        const targetPath = resolveUploadFilePath(scope, uploadId, options)
        atomicWriteFile(targetPath, body)

        const payload: UploadMetadataResponse = {
          uploadId,
          scope,
          mimeType: typeResult.rule.canonicalMime,
          extension: typeResult.ext,
          sizeBytes: body.length,
          ...(typeResult.originalName ? { originalName: typeResult.originalName } : {}),
          createdAt: new Date().toISOString(),
        }
        res.status(201).json(payload)
      } catch (err) {
        const safeMsg = redactSensitiveText(err instanceof Error ? err.message : String(err))
        console.error(`[Uploads] POST /api/uploads failed to write file: ${safeMsg}`)
        res.status(500).json({
          error: safeMsg,
        })
      }
    }
  )

  // Handle PayloadTooLargeError from express.raw as structured JSON
  router.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path !== '/api/uploads') {
      next(err)
      return
    }
    const status = (err as { status?: number; type?: string } | null)?.status
    if (status === 413 || (err as { type?: string } | null)?.type === 'entity.too.large') {
      const locals = res.locals as ValidatedUploadLocals
      const limitBytes = locals.uploadMaxBytes ?? MAX_RAW_BODY_BYTES
      res.status(413).json({
        error: `上传文件体积超出限制（该类型上限为 ${formatMaxSizeLabel(limitBytes)}）。`,
      })
      return
    }
    next(err)
  })

  return router
}

/**
 * Scan `styles/_uploads` and all `games/<gameId>/_uploads` directories on startup
 * and remove any unused uploaded files older than `maxAgeMs` (default 24 hours).
 */
export function cleanupStaleUploadsOnStartup(
  options: UploadStorageOptions & { maxAgeMs?: number; nowMs?: number } = {}
): CleanupUploadsResult {
  const gamesRoot = path.resolve(options.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const stylesRoot = path.resolve(options.stylesRootDir ?? DEFAULT_STYLES_DIR)
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_STALE_UPLOAD_TTL_MS
  const nowMs = options.nowMs ?? Date.now()

  const candidateDirs: string[] = [path.join(stylesRoot, UPLOADS_DIR_NAME)]
  if (fs.existsSync(gamesRoot)) {
    try {
      for (const ent of fs.readdirSync(gamesRoot, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue
        candidateDirs.push(path.join(gamesRoot, ent.name, UPLOADS_DIR_NAME))
      }
    } catch (err) {
      console.error('[Uploads] Failed to enumerate games directory during cleanup:', err)
    }
  }

  let scannedDirs = 0
  let removedCount = 0

  for (const dir of candidateDirs) {
    if (!fs.existsSync(dir)) continue
    scannedDirs++
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      console.error(`[Uploads] Failed to read uploads directory ${dir}:`, err)
      continue
    }
    for (const ent of entries) {
      if (!ent.isFile()) continue
      const fullPath = path.join(dir, ent.name)
      try {
        const stat = fs.statSync(fullPath)
        if (nowMs - stat.mtimeMs >= maxAgeMs) {
          fs.unlinkSync(fullPath)
          removedCount++
        }
      } catch (err) {
        console.error(`[Uploads] Failed to clean stale upload ${fullPath}:`, err)
      }
    }
  }

  return { scannedDirs, removedCount }
}

/**
 * Start a low-frequency background timer (`.unref()` so it never blocks process shutdown)
 * that periodically sweeps unconsumed `_uploads/` files older than 24h during long server runs.
 */
export function startPeriodicUploadCleanup(
  options: UploadStorageOptions & { maxAgeMs?: number; intervalMs?: number } = {}
): ReturnType<typeof setInterval> {
  const intervalMs = Math.max(60_000, options.intervalMs ?? DEFAULT_UPLOAD_CLEANUP_INTERVAL_MS)
  const timer = setInterval(() => {
    try {
      const res = cleanupStaleUploadsOnStartup(options)
      if (res.removedCount > 0) {
        console.log(
          `[Uploads] Periodic sweep removed ${res.removedCount} stale uploads across ${res.scannedDirs} dirs`
        )
      }
    } catch (err) {
      console.error('[Uploads] Periodic stale upload cleanup failed:', err)
    }
  }, intervalMs)
  timer.unref?.()
  return timer
}
