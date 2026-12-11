/**
 * Shared filesystem utilities for all local asset and job stores.
 * Centralizes atomic file/JSON writes, base64/data-URL decoding, ID sanitization,
 * and path-traversal boundary assertions.
 */

import fs from 'node:fs'
import path from 'node:path'

let atomicWriteSeq = 0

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
  atomicWriteSeq = (atomicWriteSeq + 1) % 1_000_000
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${atomicWriteSeq}.tmp`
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
