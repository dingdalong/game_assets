/**
 * Shared filesystem utilities for all local asset and job stores.
 * Centralizes atomic file/JSON writes, base64/data-URL decoding, ID sanitization,
 * and path-traversal boundary assertions.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { JobScope } from '../../shared/jobs.js'
import type { AssetLineageEntry } from '../../shared/types.js'
import { getJobContext } from '../jobs/jobContext.js'

const DEFAULT_GAMES_DIR = path.join(process.cwd(), 'games')
const DEFAULT_STYLES_DIR = path.join(process.cwd(), 'styles')
const UPLOADS_DIR_NAME = '_uploads'
const JOBS_DIR_NAME = '_jobs'

export interface UploadStorageOptions {
  gamesRootDir?: string
  stylesRootDir?: string
  verifyGameExists?: (gameId: string) => boolean
  /** Optional explicit jobId for resolving staged job inputs in `_jobs/<jobId>_inputs/`. */
  jobId?: string
}

export interface AssertInsideDirOptions {
  /** Allow `targetPath` to equal `rootDir` itself (default: false, strictly inside `rootDir`). */
  allowSelf?: boolean
  /** Custom error message thrown when a path escapes `rootDir`. */
  errorMessage?: string
}

/**
 * Atomically write bytes or UTF-8 text to `filePath` via a unique sibling `.tmp` file + rename.
 * Ensures parent directories exist and cleans up the temp file if writing fails.
 */
export function atomicWriteFile(
  filePath: string,
  data: Buffer | Uint8Array | string
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const rand = crypto.randomBytes(4).toString('hex')
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${rand}.tmp`
  try {
    fs.writeFileSync(tmpPath, data)
    fs.renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath)
    } catch {
      // ignore temp cleanup failure
    }
    throw err
  }
}

/**
 * Atomically serialize `value` as pretty-printed JSON with a single trailing LF.
 */
export function atomicWriteJson(filePath: string, value: unknown): void {
  atomicWriteFile(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * Decode a `data:<mime>;base64,<payload>` Data URL or raw base64 string into a Buffer.
 */
export function decodeDataUrl(dataUrlOrBase64: string): Buffer {
  const commaIdx = dataUrlOrBase64.indexOf(',')
  const payload = commaIdx >= 0 ? dataUrlOrBase64.slice(commaIdx + 1) : dataUrlOrBase64
  return Buffer.from(payload, 'base64')
}

/**
 * Sanitize an external identifier into a safe lowercase path segment (`[a-z0-9_-]`).
 * Falls back to `<fallbackPrefix>_<base36Timestamp>` if empty after sanitization.
 */
export function sanitizeId(
  raw: string,
  fallbackPrefix = 'item',
  maxLength = 64
): string {
  const cleaned = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength)
  return cleaned || `${fallbackPrefix}_${Date.now().toString(36)}`
}

/**
 * Assert that `targetPath` resolves inside `rootDir` (preventing `../` traversal and null bytes).
 * Returns the resolved absolute target path.
 */
export function assertInsideDir(
  rootDir: string,
  targetPath: string,
  options: AssertInsideDirOptions = {}
): string {
  if (typeof targetPath !== 'string' || targetPath.includes('\0')) {
    throw new Error(options.errorMessage || '访问路径越界，已拒绝操作。')
  }
  const resolvedRoot = path.resolve(rootDir)
  const resolvedTarget = path.resolve(targetPath)
  const insidePrefix = resolvedRoot.endsWith(path.sep)
    ? resolvedRoot
    : `${resolvedRoot}${path.sep}`
  const isInside =
    resolvedTarget.startsWith(insidePrefix) ||
    (Boolean(options.allowSelf) && resolvedTarget === resolvedRoot)
  if (!isInside) {
    throw new Error(options.errorMessage || '访问路径越界，已拒绝操作。')
  }
  return resolvedTarget
}

/**
 * Resolve a relative asset path inside `rootDir`, rejecting null bytes, backslashes, and `..` escapes.
 * Throws if invalid or outside `rootDir`.
 */
export function resolveInsideDir(
  rootDir: string,
  relPath: string,
  options: AssertInsideDirOptions = {}
): string {
  if (typeof relPath !== 'string' || relPath.includes('\0')) {
    throw new Error(options.errorMessage || '访问路径越界，已拒绝操作。')
  }
  const cleaned = relPath.replace(/^\/+/, '')
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\\')) {
    throw new Error(options.errorMessage || '访问路径越界，已拒绝操作。')
  }
  return assertInsideDir(rootDir, path.resolve(rootDir, cleaned), options)
}

/**
 * Single source of truth for checking whether a raw identifier contains unsafe path/hidden characters.
 * Always trims first; rejects empty strings, leading `.`/`_`, `..`, `/`, `\`, and null bytes.
 */
export function hasUnsafeRawId(raw: unknown): boolean {
  if (typeof raw !== 'string') return true
  const trimmed = raw.trim()
  return (
    !trimmed ||
    trimmed.startsWith('.') ||
    trimmed.startsWith('_') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  )
}

/**
 * Assert that a raw resource ID is safe for directory/key lookup and return the trimmed value.
 */
export function assertSafeResourceId(raw: string, label = '资源 ID'): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (hasUnsafeRawId(trimmed)) {
    throw new Error(`非法${label}，已拒绝操作。`)
  }
  return trimmed
}

/**
 * Assert that a raw ID is path-safe and contains at least one valid identifier character after normalization,
 * then return its sanitized canonical ID.
 */
export function assertSafeNormalizedId(
  raw: string,
  label = '资源 ID',
  fallbackPrefix = 'item',
  maxLength = 48
): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (hasUnsafeRawId(trimmed)) {
    throw new Error(`非法的${label}。`)
  }
  const cleaned = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!cleaned) {
    throw new Error(`非法的${label}。`)
  }
  return sanitizeId(trimmed, fallbackPrefix, maxLength)
}

/**
 * Normalize and deduplicate asset lineage entries by `(kind, id, slot, relation)`.
 */
export function deduplicateLineage(raw: unknown): AssetLineageEntry[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: AssetLineageEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Partial<AssetLineageEntry>
    if (!entry.ref || typeof entry.ref.kind !== 'string' || !entry.ref.kind) continue
    if (typeof entry.ref.id !== 'string' || !entry.ref.id) continue
    const relation =
      typeof entry.relation === 'string' && entry.relation ? entry.relation : 'derived_from'
    const slot = typeof entry.ref.slot === 'string' && entry.ref.slot ? entry.ref.slot : undefined
    const key = `${entry.ref.kind}:${entry.ref.id}:${slot ?? ''}:${relation}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      ref: {
        kind: entry.ref.kind,
        id: entry.ref.id,
        ...(slot ? { slot } : {}),
      },
      relation,
      ...(typeof entry.label === 'string' && entry.label ? { label: entry.label } : {}),
    })
  }
  return out
}

/**
 * Resolve a non-empty PNG Buffer from either a raw Buffer/Uint8Array or a data URL / base64 string.
 */
export function resolvePngBuffer(input: {
  pngBuffer?: Buffer | Uint8Array
  imageDataUrl?: string
}): Buffer {
  if (input.pngBuffer && input.pngBuffer.length > 0) {
    return Buffer.isBuffer(input.pngBuffer) ? input.pngBuffer : Buffer.from(input.pngBuffer)
  }
  if (typeof input.imageDataUrl === 'string' && input.imageDataUrl.trim()) {
    const decoded = decodeDataUrl(input.imageDataUrl)
    if (decoded.length > 0) return decoded
  }
  throw new Error('缺少有效的图像数据。')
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
