/**
 * Shared tRPC router helpers reused across workshop & system routers:
 * - Uniform domain-to-TRPCError mapping
 * - Plain-object guard for Zod custom schemas
 * - Upload file consumption (from game/style `_uploads`)
 * - Unified `syncExport` (`content | uploadId`) Zod schema & payload resolver
 */

import fs from 'node:fs'
import path from 'node:path'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobScope } from '../../shared/jobs.js'
import { StepNotReadyError } from '../../shared/pipelines.js'
import type { SyncExportFilePayload } from '../../shared/types.js'
import { JobLockConflictError } from '../jobs/jobEngine.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../routes/uploadRoutes.js'

export type DomainErrorCode =
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'FORBIDDEN'
  | 'PRECONDITION_FAILED'

/**
 * Explicit typed domain error mapped directly to a tRPC error code without fragile keyword matching.
 */
export class DomainError extends Error {
  readonly code: DomainErrorCode

  constructor(code: DomainErrorCode, message: string) {
    super(message)
    this.name = 'DomainError'
    this.code = code
  }
}

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
}

const NOT_FOUND_ERROR_KEYWORDS = ['不存在', '未找到', '缺失'] as const

const BAD_REQUEST_ERROR_KEYWORDS = [
  '非法',
  '越界',
  '不能为空',
  '为空',
  '不能删除',
  '不可删除',
  '无法删除',
  '不能切换',
  '不可更换',
  '已锁定',
  '不能修改',
  '不能超过',
  '不能隐藏',
  '必须',
  '请先',
  '请使用',
  '请输入',
  '请描述',
  '请填写',
  '缺少',
  '至少',
  '未开放',
  '安全拦截',
  '没有可同步导出',
  '暂无可恢复',
  '禁止',
  '要求源图',
  '不支持',
  '暂不支持',
  '暂仅支持',
  '仅支持',
  '格式无效',
  '未检测到',
  '不包含',
  '无法重试',
  '没有需要重试',
] as const

export function mapRouterError(err: unknown): never {
  if (err instanceof TRPCError) throw err
  if (err instanceof DomainError) {
    throw new TRPCError({
      code: err.code,
      message: err.message,
      cause: err,
    })
  }
  if (err instanceof StepNotReadyError) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: err.message,
      cause: err,
    })
  }
  if (err instanceof JobLockConflictError) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: err.message,
      cause: err,
    })
  }
  const message = err instanceof Error ? err.message : String(err)
  if (NOT_FOUND_ERROR_KEYWORDS.some((kw) => message.includes(kw))) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message,
      cause: err,
    })
  }
  if (BAD_REQUEST_ERROR_KEYWORDS.some((kw) => message.includes(kw))) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message,
      cause: err,
    })
  }
  throw new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message,
    cause: err,
  })
}

export function inferImageMimeFromExt(ext: string): string {
  const lower = ext.toLowerCase()
  if (lower === '.jpg' || lower === '.jpeg') return 'image/jpeg'
  if (lower === '.webp') return 'image/webp'
  if (lower === '.gif') return 'image/gif'
  if (lower === '.svg') return 'image/svg+xml'
  return 'image/png'
}

export interface ConsumedUploadedFile {
  buffer: Buffer
  extension: string
  mimeType: string
  filename: string
  isSvg: boolean
}

export function consumeUploadedFile(
  scope: JobScope,
  uploadId: string,
  uploadOptions?: UploadStorageOptions
): ConsumedUploadedFile {
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `上传文件 "${uploadId}" 不存在或已过期，请重新上传。`,
    })
  }
  const buffer = fs.readFileSync(filePath)
  const extension = path.extname(filePath).toLowerCase() || '.png'
  try {
    fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup race
  }
  const headText = buffer.subarray(0, 512).toString('utf8').trimStart()
  const isSvg = extension === '.svg' || headText.startsWith('<svg') || headText.includes('<svg')
  return {
    buffer,
    extension,
    mimeType: inferImageMimeFromExt(extension),
    filename: `image${extension}`,
    isSvg,
  }
}

export function consumeUploadedBuffer(
  scope: JobScope,
  uploadId: string,
  uploadOptions?: UploadStorageOptions
): Buffer {
  return consumeUploadedFile(scope, uploadId, uploadOptions).buffer
}

export const syncExportFileSchema = z
  .object({
    relativePath: z.string().trim().min(1).max(256),
    encoding: z.enum(['base64', 'utf8']),
    content: z.string().optional(),
    uploadId: z.string().trim().min(1).max(128).optional(),
  })
  .refine(
    (file) => typeof file.content === 'string' || typeof file.uploadId === 'string',
    '同步导出文件必须提供 content 或 uploadId。'
  )

export type SyncExportWireFileInput = z.infer<typeof syncExportFileSchema>

/**
 * Resolve a batch of `syncExport` wire files (`content | uploadId`) into disk-ready payloads.
 * Verifies every referenced `uploadId` exists before unlinking any temporary upload files.
 */
export function resolveSyncExportFiles(
  scope: JobScope,
  files: readonly SyncExportWireFileInput[],
  uploadOptions?: UploadStorageOptions
): SyncExportFilePayload[] {
  const uploadPaths = new Map<number, string>()
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    if (!file.uploadId) continue
    const absUploadPath = resolveUploadFilePath(scope, file.uploadId, uploadOptions)
    if (!fs.existsSync(absUploadPath)) {
      throw new Error(`未找到待导出上传文件 "${file.uploadId}"，请重试导出。`)
    }
    uploadPaths.set(i, absUploadPath)
  }

  const resolved: SyncExportFilePayload[] = files.map((file, idx) => {
    const absUploadPath = uploadPaths.get(idx)
    if (absUploadPath) {
      const buf = fs.readFileSync(absUploadPath)
      return {
        relativePath: file.relativePath,
        encoding: file.encoding,
        content: file.encoding === 'base64' ? buf.toString('base64') : buf.toString('utf8'),
      }
    }
    return {
      relativePath: file.relativePath,
      encoding: file.encoding,
      content: file.content ?? '',
    }
  })

  for (const absUploadPath of uploadPaths.values()) {
    try {
      fs.unlinkSync(absUploadPath)
    } catch {
      // Ignore cleanup races
    }
  }

  return resolved
}
