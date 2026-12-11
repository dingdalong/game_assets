import type { JobScope } from '@shared/jobs'

export interface UploadFileResult {
  uploadId: string
  scope: JobScope
  mimeType: string
  extension: string
  sizeBytes: number
  originalName?: string
  createdAt: string
}

export interface UploadFileOptions {
  filename?: string
  contentType?: string
  signal?: AbortSignal
}

/**
 * Upload a binary Blob/File directly to the Express raw upload endpoint (`POST /api/uploads`).
 * Large binary payloads stay off tRPC and return a scoped `uploadId` for subsequent JSON mutations.
 */
export async function uploadFile(
  file: Blob | File,
  scopeOrGameId: JobScope | string,
  options: UploadFileOptions = {}
): Promise<UploadFileResult> {
  const scope: JobScope =
    typeof scopeOrGameId === 'string'
      ? { kind: 'game', gameId: scopeOrGameId }
      : scopeOrGameId

  const params = new URLSearchParams()
  if (scope.kind === 'styles') {
    params.set('scope', 'styles')
  } else {
    const trimmedGameId = scope.gameId.trim()
    if (!trimmedGameId) {
      throw new Error('缺少游戏项目 ID，无法上传文件。')
    }
    params.set('gameId', trimmedGameId)
  }

  const filename =
    options.filename ??
    (typeof File !== 'undefined' && file instanceof File ? file.name : undefined)
  if (filename && filename.trim()) {
    params.set('filename', filename.trim())
  }

  const contentType =
    options.contentType?.trim() || file.type?.trim() || 'application/octet-stream'

  const resp = await fetch(`/api/uploads?${params.toString()}`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
    },
    body: file,
    signal: options.signal,
  })

  const data = (await resp.json().catch(() => ({}))) as Partial<UploadFileResult> & {
    error?: string
  }
  if (!resp.ok || !data.uploadId) {
    throw new Error(data.error || `上传文件失败 (${resp.status})`)
  }
  return data as UploadFileResult
}
