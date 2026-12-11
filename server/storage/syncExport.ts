/**
 * Shared local-engine directory sync export utility reused across all workshops
 * (character, scene, prop, UI, bundle).
 * Enforces forbidden system root protection, safe subfolder slugging, path-traversal
 * boundary checks, and atomic file writes.
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  SyncExportConfig,
  SyncExportFilePayload,
  SyncExportResult,
} from '../../shared/types.js'
import {
  assertInsideDir,
  atomicWriteFile,
  decodeDataUrl,
} from './fsUtils.js'

const FORBIDDEN_EXPORT_ROOTS = [
  '/',
  '/System',
  '/Library',
  '/Applications',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/dev',
  '/proc',
  '/sys',
  '/private/etc',
  '/var/db',
  '/var/log',
  '/var/root',
  '/private/var/db',
  '/private/var/log',
  '/private/var/root',
  '/boot',
  '/root',
] as const

export const DEFAULT_SYNC_EXPORT_CONFIG: SyncExportConfig = {
  targetDir: '',
  preset: 'godot4',
  createSubfolder: true,
}

export function sanitizeSubfolderSlug(raw: string, fallback = 'pixel_asset'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return cleaned || fallback
}

function assertNotForbiddenExportRoot(
  candidatePath: string,
  caseInsensitive: boolean
): void {
  const normalized = path.resolve(candidatePath)
  const cmpTarget = caseInsensitive ? normalized.toLowerCase() : normalized
  for (const forbidden of FORBIDDEN_EXPORT_ROOTS) {
    const cmpForbidden = caseInsensitive ? forbidden.toLowerCase() : forbidden
    if (
      cmpTarget === cmpForbidden ||
      (forbidden !== '/' && cmpTarget.startsWith(`${cmpForbidden}${path.sep}`))
    ) {
      throw new Error(`安全拦截：不允许向系统目录（${forbidden}）写入导出文件。`)
    }
  }
  if (/^[a-zA-Z]:\\(Windows|Program Files|Program Files \(x86\))(\\|$)/i.test(normalized)) {
    throw new Error('安全拦截：不允许向系统目录写入导出文件。')
  }
}

function resolveNearestExistingRealpath(resolvedTarget: string): string {
  const trailingSegments: string[] = []
  let cursor = resolvedTarget
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    trailingSegments.unshift(path.basename(cursor))
    cursor = parent
  }
  if (!fs.existsSync(cursor)) {
    return resolvedTarget
  }
  try {
    const realBase = fs.realpathSync(cursor)
    return trailingSegments.length > 0 ? path.join(realBase, ...trailingSegments) : realBase
  } catch {
    return resolvedTarget
  }
}

export function validateSyncTargetDir(
  rawDir: string,
  options?: { platform?: NodeJS.Platform }
): string {
  const raw = String(rawDir || '')
  if (raw.includes('\0')) {
    throw new Error('同步导出目录包含非法空字符。')
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('请先设置本地游戏工程导出目录（绝对路径）。')
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(
      '同步导出目录必须是绝对路径（例如 /Users/你的用户名/my_game/assets/sprites）。'
    )
  }
  const platform = options?.platform ?? process.platform
  const caseInsensitive = platform === 'darwin' || platform === 'win32'
  const resolved = path.resolve(trimmed)
  assertNotForbiddenExportRoot(resolved, caseInsensitive)

  const realResolved = resolveNearestExistingRealpath(resolved)
  if (realResolved !== resolved) {
    assertNotForbiddenExportRoot(realResolved, caseInsensitive)
  }
  return resolved
}

export interface SyncExportDiskInput {
  targetDir: string
  createSubfolder: boolean
  subfolderSlug?: string
  files: SyncExportFilePayload[]
  /** Optional callback invoked immediately after all files are written atomically */
  onSynced?: (info: { outputDir: string; syncedAt: string }) => void
}

/**
 * Safely write a batch of UTF-8 or base64 files into a validated local game-engine directory.
 */
export function syncFilesToDisk(input: SyncExportDiskInput): SyncExportResult {
  const baseDir = validateSyncTargetDir(input.targetDir)
  const safeSlug = sanitizeSubfolderSlug(input.subfolderSlug || 'pixel_asset')
  const outputDir = input.createSubfolder
    ? assertInsideDir(baseDir, path.join(baseDir, safeSlug))
    : baseDir

  if (!Array.isArray(input.files) || input.files.length === 0) {
    throw new Error('没有可同步导出的文件。')
  }

  fs.mkdirSync(outputDir, { recursive: true })
  const writtenFiles: { relativePath: string; bytes: number }[] = []

  for (const file of input.files) {
    const rel = String(file.relativePath || '')
      .replace(/^\/+/, '')
      .replace(/\\/g, '/')
    if (!rel || rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
      throw new Error(`非法导出子路径：${file.relativePath}`)
    }
    const absTarget = assertInsideDir(outputDir, path.join(outputDir, rel))
    const buf =
      file.encoding === 'base64' ? decodeDataUrl(file.content) : Buffer.from(file.content, 'utf8')
    atomicWriteFile(absTarget, buf)
    writtenFiles.push({ relativePath: rel, bytes: buf.length })
  }

  const syncedAt = new Date().toISOString()
  input.onSynced?.({ outputDir, syncedAt })

  return {
    ok: true,
    outputDir,
    writtenFiles,
    syncedAt,
  }
}
