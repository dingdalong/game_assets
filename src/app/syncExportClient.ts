import type { SyncExportFilePayload, SyncExportResult } from '@shared/types'
import { uploadFile } from './uploadFile'

/** Files whose serialized payload exceeds 750KB are uploaded via raw `/api/uploads` instead of inline JSON */
export const SYNC_UPLOAD_THRESHOLD_BYTES = 750_000

/** Maximum serialized JSON budget per `syncExport` tRPC batch (strictly below Express 2MB cap) */
export const SYNC_BATCH_JSON_BUDGET_BYTES = 1_100_000

export interface SyncExportWireFile {
  relativePath: string
  encoding: 'base64' | 'utf8'
  content?: string
  uploadId?: string
}

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null

function utf8ByteLength(text: string): number {
  return utf8Encoder ? utf8Encoder.encode(text).length : text.length
}

function base64ToBlob(b64: string, mimeType = 'application/octet-stream'): Blob {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return new Blob([bytes], { type: mimeType })
}

/**
 * Map a sync-export relative file path to an exact MIME accepted by `POST /api/uploads`.
 */
export function resolveSyncUploadContentType(
  relativePath: string,
  encoding: 'base64' | 'utf8'
): string {
  const lower = relativePath.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.json')) return 'application/json'
  if (
    lower.endsWith('.cube') ||
    lower.endsWith('.tres') ||
    lower.endsWith('.tscn') ||
    lower.endsWith('.gdshader') ||
    lower.endsWith('.shader') ||
    lower.endsWith('.css') ||
    lower.endsWith('.meta') ||
    lower.endsWith('.txt')
  ) {
    return 'text/plain;charset=utf-8'
  }
  return encoding === 'utf8' ? 'text/plain;charset=utf-8' : 'application/octet-stream'
}

/**
 * Partition wire files into sequential JSON batches safely below Express's 2MB body cap.
 */
export function chunkSyncExportWireFiles(
  wireFiles: readonly SyncExportWireFile[],
  maxBatchBytes = SYNC_BATCH_JSON_BUDGET_BYTES
): SyncExportWireFile[][] {
  const batches: SyncExportWireFile[][] = []
  let currentBatch: SyncExportWireFile[] = []
  let currentBytes = 0

  for (const wf of wireFiles) {
    const estSize = utf8ByteLength(JSON.stringify(wf)) + 4
    if (currentBatch.length > 0 && currentBytes + estSize > maxBatchBytes) {
      batches.push(currentBatch)
      currentBatch = []
      currentBytes = 0
    }
    currentBatch.push(wf)
    currentBytes += estSize
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch)
  }
  return batches
}

export interface SyncExportFilesParams {
  gameId: string
  targetDir: string
  files: readonly SyncExportFilePayload[]
  sendBatch: (
    wireFiles: SyncExportWireFile[],
    batchIndex: number,
    batchCount: number
  ) => Promise<SyncExportResult>
  onProgress?: (label: string) => void
  upload?: typeof uploadFile
  uploadThresholdBytes?: number
  batchJsonBudgetBytes?: number
}

/**
 * Shared chunked + auto-upload client for all 5 workshops' `syncExport` endpoints:
 * - Any file whose serialized payload exceeds `750KB` is uploaded raw to `POST /api/uploads`
 *   with an exact MIME type and referenced by `uploadId`.
 * - Remaining inline payloads + `uploadId` pointers are chunked into sequential `<= 1.1MB`
 *   JSON batches so Express's `2mb` JSON limit can never trigger HTTP 413.
 */
export async function syncExportFiles(params: SyncExportFilesParams): Promise<SyncExportResult> {
  const {
    gameId,
    targetDir,
    files,
    sendBatch,
    onProgress,
    upload = uploadFile,
    uploadThresholdBytes = SYNC_UPLOAD_THRESHOLD_BYTES,
    batchJsonBudgetBytes = SYNC_BATCH_JSON_BUDGET_BYTES,
  } = params

  if (files.length === 0) {
    throw new Error('没有可同步导出的文件。')
  }

  const wireFiles: SyncExportWireFile[] = []
  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    const payloadSize =
      f.encoding === 'base64'
        ? f.content.length
        : utf8ByteLength(JSON.stringify(f.content))
    if (payloadSize > uploadThresholdBytes) {
      onProgress?.(`正在上传大文件 (${i + 1}/${files.length})：${f.relativePath}`)
      const mimeType = resolveSyncUploadContentType(f.relativePath, f.encoding)
      const blob =
        f.encoding === 'base64'
          ? base64ToBlob(f.content, mimeType)
          : new Blob([f.content], { type: mimeType })
      const uploaded = await upload(blob, { kind: 'game', gameId }, {
        filename: f.relativePath.split('/').pop() || 'asset.bin',
        contentType: mimeType,
      })
      wireFiles.push({
        relativePath: f.relativePath,
        encoding: f.encoding,
        uploadId: uploaded.uploadId,
      })
    } else {
      wireFiles.push({
        relativePath: f.relativePath,
        encoding: f.encoding,
        content: f.content,
      })
    }
  }

  const batches = chunkSyncExportWireFiles(wireFiles, batchJsonBudgetBytes)
  const allWritten: SyncExportResult['writtenFiles'] = []
  let outputDir = targetDir
  let syncedAt = new Date().toISOString()

  for (let b = 0; b < batches.length; b++) {
    onProgress?.(
      batches.length > 1
        ? `正在写入本地工程目录（批次 ${b + 1}/${batches.length}）…`
        : '正在写入本地工程目录…'
    )
    const res = await sendBatch(batches[b], b, batches.length)
    outputDir = res.outputDir
    syncedAt = res.syncedAt
    allWritten.push(...res.writtenFiles)
  }

  return {
    ok: true,
    outputDir,
    writtenFiles: allWritten,
    syncedAt,
  }
}
