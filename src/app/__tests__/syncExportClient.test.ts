import { describe, expect, it, vi } from 'vitest'
import type { SyncExportFilePayload, SyncExportResult } from '@shared/types'
import {
  chunkSyncExportWireFiles,
  resolveSyncUploadContentType,
  SYNC_BATCH_JSON_BUDGET_BYTES,
  SYNC_UPLOAD_THRESHOLD_BYTES,
  syncExportFiles,
  type SyncExportWireFile,
} from '../syncExportClient'

describe('syncExportClient', () => {
  it('resolves exact MIME types accepted by /api/uploads across all workshop export formats', () => {
    expect(resolveSyncUploadContentType('sheet.png', 'base64')).toBe('image/png')
    expect(resolveSyncUploadContentType('preview.webp', 'base64')).toBe('image/webp')
    expect(resolveSyncUploadContentType('bg.jpg', 'base64')).toBe('image/jpeg')
    expect(resolveSyncUploadContentType('bg.jpeg', 'base64')).toBe('image/jpeg')
    expect(resolveSyncUploadContentType('walk_S.gif', 'base64')).toBe('image/gif')
    expect(resolveSyncUploadContentType('panel.svg', 'utf8')).toBe('image/svg+xml')
    expect(resolveSyncUploadContentType('manifest.json', 'utf8')).toBe('application/json')
    expect(resolveSyncUploadContentType('lut.cube', 'utf8')).toBe('text/plain;charset=utf-8')
    expect(resolveSyncUploadContentType('anim.tres', 'utf8')).toBe('text/plain;charset=utf-8')
    expect(resolveSyncUploadContentType('stage.tscn', 'utf8')).toBe('text/plain;charset=utf-8')
    expect(resolveSyncUploadContentType('grade.gdshader', 'utf8')).toBe('text/plain;charset=utf-8')
    expect(resolveSyncUploadContentType('relight.shader', 'utf8')).toBe('text/plain;charset=utf-8')
    expect(resolveSyncUploadContentType('theme.css', 'utf8')).toBe('text/plain;charset=utf-8')
    expect(resolveSyncUploadContentType('panel.png.meta', 'utf8')).toBe('text/plain;charset=utf-8')
    expect(resolveSyncUploadContentType('readme.txt', 'utf8')).toBe('text/plain;charset=utf-8')
    expect(resolveSyncUploadContentType('custom.bin', 'base64')).toBe('application/octet-stream')
  })

  it('rejects empty file lists before sending any request', async () => {
    const sendBatch = vi.fn()
    await expect(
      syncExportFiles({
        gameId: 'g1',
        targetDir: '/tmp/out',
        files: [],
        sendBatch,
      })
    ).rejects.toThrow('没有可同步导出的文件')
    expect(sendBatch).not.toHaveBeenCalled()
  })

  it('auto-uploads files over 750KB with exact MIME and chunks inline payloads strictly under 1.1MB', async () => {
    const smallPng = Buffer.from('small-png-bytes').toString('base64')
    const mediumTextA = 'a'.repeat(500_000)
    const mediumTextB = 'b'.repeat(500_000)
    const mediumTextC = 'c'.repeat(500_000)
    // >750KB base64 PNG & >750KB base64 GIF
    const largePng = 'A'.repeat(SYNC_UPLOAD_THRESHOLD_BYTES + 1024)
    const largeGif = 'B'.repeat(SYNC_UPLOAD_THRESHOLD_BYTES + 2048)

    const files: SyncExportFilePayload[] = [
      { relativePath: 'sprites/small.png', encoding: 'base64', content: smallPng },
      { relativePath: 'meta/part_a.tres', encoding: 'utf8', content: mediumTextA },
      { relativePath: 'meta/part_b.tres', encoding: 'utf8', content: mediumTextB },
      { relativePath: 'meta/part_c.tres', encoding: 'utf8', content: mediumTextC },
      { relativePath: 'sprites/hero_master.png', encoding: 'base64', content: largePng },
      { relativePath: 'gifs/hero_walk_S.gif', encoding: 'base64', content: largeGif },
    ]

    const uploadedCalls: Array<{
      scope: unknown
      filename?: string
      contentType?: string
      blobSize: number
    }> = []
    let uploadSeq = 0
    const upload = vi.fn(async (blob: Blob, scope: unknown, options?: { filename?: string; contentType?: string }) => {
      uploadSeq++
      uploadedCalls.push({
        scope,
        filename: options?.filename,
        contentType: options?.contentType,
        blobSize: blob.size,
      })
      return {
        uploadId: `up_${uploadSeq}`,
        scope: { kind: 'game' as const, gameId: 'game_1' },
        mimeType: options?.contentType ?? 'application/octet-stream',
        extension: '.bin',
        sizeBytes: blob.size,
        createdAt: '2026-12-11T00:00:00.000Z',
      }
    })

    const receivedBatches: SyncExportWireFile[][] = []
    const sendBatch = vi.fn(async (batch: SyncExportWireFile[]): Promise<SyncExportResult> => {
      // Every single serialized batch must stay strictly below 1.1MB (and well below Express 2MB cap)
      const batchBytes = Buffer.byteLength(JSON.stringify(batch), 'utf8')
      expect(batchBytes).toBeLessThanOrEqual(SYNC_BATCH_JSON_BUDGET_BYTES)
      receivedBatches.push(batch)
      return {
        ok: true,
        outputDir: '/tmp/export/hero',
        writtenFiles: batch.map((f) => ({ relativePath: f.relativePath, bytes: 100 })),
        syncedAt: '2026-12-11T12:00:00.000Z',
      }
    })

    const progressLabels: string[] = []
    const result = await syncExportFiles({
      gameId: 'game_1',
      targetDir: '/tmp/export',
      files,
      upload,
      sendBatch,
      onProgress: (label) => progressLabels.push(label),
    })

    // Only the two >750KB files went through raw upload
    expect(upload).toHaveBeenCalledTimes(2)
    expect(uploadedCalls[0]).toMatchObject({
      scope: { kind: 'game', gameId: 'game_1' },
      filename: 'hero_master.png',
      contentType: 'image/png',
    })
    expect(uploadedCalls[1]).toMatchObject({
      scope: { kind: 'game', gameId: 'game_1' },
      filename: 'hero_walk_S.gif',
      contentType: 'image/gif',
    })

    // Inline files (3 x 500KB) were split into multiple sequential <= 1.1MB batches
    expect(receivedBatches.length).toBeGreaterThanOrEqual(2)
    const flatWire = receivedBatches.flat()
    expect(flatWire).toHaveLength(6)
    const pngWire = flatWire.find((w) => w.relativePath === 'sprites/hero_master.png')
    const gifWire = flatWire.find((w) => w.relativePath === 'gifs/hero_walk_S.gif')
    expect(pngWire).toEqual({
      relativePath: 'sprites/hero_master.png',
      encoding: 'base64',
      uploadId: 'up_1',
    })
    expect(gifWire).toEqual({
      relativePath: 'gifs/hero_walk_S.gif',
      encoding: 'base64',
      uploadId: 'up_2',
    })

    // Aggregated result includes every written file across all batches
    expect(result.ok).toBe(true)
    expect(result.outputDir).toBe('/tmp/export/hero')
    expect(result.writtenFiles).toHaveLength(6)
    expect(progressLabels.some((l) => l.includes('正在上传大文件'))).toBe(true)
    expect(progressLabels.some((l) => l.includes('批次'))).toBe(true)
  })

  it('accounts for multi-byte UTF-8 JSON size when chunking wire files', () => {
    // 200,000 Chinese chars = ~600,000 UTF-8 bytes each; 2 of them exceed 1.1MB budget
    const cnA = '圣'.repeat(200_000)
    const cnB = '焰'.repeat(200_000)
    const batches = chunkSyncExportWireFiles(
      [
        { relativePath: 'a.json', encoding: 'utf8', content: cnA },
        { relativePath: 'b.json', encoding: 'utf8', content: cnB },
      ],
      SYNC_BATCH_JSON_BUDGET_BYTES
    )
    expect(batches).toHaveLength(2)
  })
})
