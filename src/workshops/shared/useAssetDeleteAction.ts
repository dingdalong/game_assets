/**
 * Shared asset delete + fallback navigation helper reused across Scene, Prop, UI, Style,
 * and Character workshops.
 */

import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { formatErrorMessage } from '@/lib/format'

export interface UseAssetDeleteActionOptions<TItem extends { id: string }> {
  enabled: boolean
  items: readonly TItem[]
  activeId: string | null
  deleteAsset: (id: string, force?: boolean) => Promise<unknown>
  invalidate: () => Promise<void>
  buildFallbackPath: (nextItem: TItem | null) => string
  navigate: (to: string, opts?: { replace?: boolean }) => void
  onAfterDelete?: (deletedId: string) => void
  successToast?: (item: TItem | undefined) => string
  successToastKind?: 'success' | 'info'
  errorTitle: string
  rethrowOnError?: boolean
}

export function useAssetDeleteAction<TItem extends { id: string }>(
  options: UseAssetDeleteActionOptions<TItem>
) {
  const optsRef = useRef(options)
  optsRef.current = options

  return useCallback(async (id: string, force?: boolean) => {
    const o = optsRef.current
    if (!o.enabled) return
    const target = o.items.find((it) => it.id === id)
    try {
      await o.deleteAsset(id, force)
      await o.invalidate()
      o.onAfterDelete?.(id)
      const msg = o.successToast?.(target) ?? '已删除资产'
      if (o.successToastKind === 'info') toast.info(msg)
      else toast.success(msg)
      if (o.activeId === id) {
        const nextItem = o.items.find((it) => it.id !== id) ?? null
        o.navigate(o.buildFallbackPath(nextItem), { replace: true })
      }
    } catch (err) {
      toast.error(o.errorTitle, { description: formatErrorMessage(err) })
      if (o.rethrowOnError) throw err
    }
  }, [])
}
