/**
 * Shared mask data-URL upload helper replacing duplicated `dataUrlToBlob` + `uploadFile`
 * sequences in Character, Scene, Prop, and Modular workshops.
 */

import { useCallback } from 'react'
import { uploadFile } from '@/app/uploadFile'
import { dataUrlToBlob } from '@/lib/download'

export async function uploadDataUrlPng(
  dataUrl: string | null | undefined,
  gameId: string,
  filename: string
): Promise<string | null> {
  if (!dataUrl) return null
  const blob = await dataUrlToBlob(dataUrl)
  const uploaded = await uploadFile(blob, gameId, {
    filename,
    contentType: 'image/png',
  })
  return uploaded.uploadId
}

export function useMaskUpload(gameId: string | null) {
  return useCallback(
    async (dataUrl: string | null | undefined, filename = 'mask.png'): Promise<string | null> => {
      if (!gameId || !dataUrl) return null
      return uploadDataUrlPng(dataUrl, gameId, filename)
    },
    [gameId]
  )
}
