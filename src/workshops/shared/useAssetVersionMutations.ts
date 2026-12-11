/**
 * Shared activate / star / delete version mutation handlers reused across all versioned workshops.
 */

import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import type { VersionPanelEntry } from '@/components/VersionPanel'
import { formatErrorMessage } from '@/lib/format'

export interface UseAssetVersionMutationsOptions {
  enabled: boolean
  beforeActivate?: () => Promise<unknown>
  activate: (entry: VersionPanelEntry) => Promise<unknown>
  star: (entry: VersionPanelEntry, starred: boolean) => Promise<unknown>
  remove: (entry: VersionPanelEntry) => Promise<unknown>
  onAfterMutate?: (action: 'activate' | 'star' | 'delete', result: unknown) => Promise<void> | void
  activateSuccessMessage?: (entry: VersionPanelEntry) => string
  starSuccessMessage?: (entry: VersionPanelEntry, starred: boolean) => string | null
  deleteSuccessMessage?: (entry: VersionPanelEntry) => string | null
}

export function useAssetVersionMutations(options: UseAssetVersionMutationsOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const handleActivateVersion = useCallback(async (entry: VersionPanelEntry) => {
    const o = optsRef.current
    if (!o.enabled) return
    try {
      await o.beforeActivate?.()
      const res = await o.activate(entry)
      await o.onAfterMutate?.('activate', res)
      toast.success(
        o.activateSuccessMessage?.(entry) ?? `已切换生效版本「${entry.label}」`
      )
    } catch (err) {
      toast.error('切换版本失败', { description: formatErrorMessage(err) })
    }
  }, [])

  const handleToggleStarVersion = useCallback(
    async (entry: VersionPanelEntry, starred: boolean) => {
      const o = optsRef.current
      if (!o.enabled) return
      try {
        const res = await o.star(entry, starred)
        await o.onAfterMutate?.('star', res)
        const msg = o.starSuccessMessage?.(entry, starred)
        if (msg) toast.success(msg)
      } catch (err) {
        toast.error('星标保护操作失败', { description: formatErrorMessage(err) })
      }
    },
    []
  )

  const handleDeleteVersion = useCallback(async (entry: VersionPanelEntry) => {
    const o = optsRef.current
    if (!o.enabled) return
    try {
      const res = await o.remove(entry)
      await o.onAfterMutate?.('delete', res)
      const msg = o.deleteSuccessMessage?.(entry)
      if (msg) toast.success(msg)
    } catch (err) {
      toast.error('删除版本失败', { description: formatErrorMessage(err) })
    }
  }, [])

  return {
    handleActivateVersion,
    handleToggleStarVersion,
    handleDeleteVersion,
  }
}
