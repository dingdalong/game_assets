/**
 * Shared workshop route & initialization guards:
 * - `useDefaultImageSize`: initializes default `imageSize` once from server `statusQuery`
 * - `useNewAssetAutoCreate`: handles `/new` auto-creation with StrictMode dedup & error state
 * - `useStepClampRedirect`: redirects when the URL step is clamped by pipeline gating
 */

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { GeminiImageSize } from '@shared/types'
import { formatErrorMessage } from '@/lib/format'

export function useDefaultImageSize(
  serverSize: string | undefined,
  options?: { capAt2K?: boolean; initial?: GeminiImageSize }
): [GeminiImageSize, React.Dispatch<React.SetStateAction<GeminiImageSize>>] {
  const [imageSize, setImageSize] = useState<GeminiImageSize>(options?.initial ?? '1K')
  const initializedRef = useRef(false)

  useEffect(() => {
    if (initializedRef.current) return
    if (serverSize === '1K' || serverSize === '2K' || serverSize === '4K') {
      initializedRef.current = true
      setImageSize(options?.capAt2K && serverSize === '4K' ? '2K' : serverSize)
    }
  }, [serverSize, options?.capAt2K])

  return [imageSize, setImageSize]
}

export interface UseNewAssetAutoCreateOptions {
  active: boolean
  create: () => Promise<void>
  errorTitle: string
}

export function useNewAssetAutoCreate({
  active,
  create,
  errorTitle,
}: UseNewAssetAutoCreateOptions): {
  creatingNewError: string | null
  resetCreatingError: () => void
} {
  const creatingRef = useRef(false)
  const createRef = useRef(create)
  createRef.current = create
  const [creatingNewError, setCreatingNewError] = useState<string | null>(null)

  useEffect(() => {
    if (!active) {
      creatingRef.current = false
      return
    }
    if (creatingRef.current) return
    creatingRef.current = true
    setCreatingNewError(null)

    void (async () => {
      try {
        await createRef.current()
      } catch (err) {
        const msg = formatErrorMessage(err)
        setCreatingNewError(msg)
        toast.error(errorTitle, { description: msg })
      }
    })()
  }, [active, errorTitle])

  return {
    creatingNewError,
    resetCreatingError: () => setCreatingNewError(null),
  }
}

export function useStepClampRedirect(params: {
  enabled: boolean
  routeStep: string | undefined
  resolvedStep: string
  targetPath: string | null
  navigate: (to: string, opts?: { replace?: boolean }) => void
}): void {
  const { enabled, routeStep, resolvedStep, targetPath, navigate } = params
  useEffect(() => {
    if (!enabled || !targetPath) return
    if (routeStep !== resolvedStep) {
      navigate(targetPath, { replace: true })
    }
  }, [enabled, routeStep, resolvedStep, targetPath, navigate])
}
