import { useCallback, useMemo } from 'react'
import type { PropIconAsset } from '@shared/types'
import { VersionPanel, type VersionPanelEntry } from '@/components/VersionPanel'
import { formatPropSlotLabel } from '../propHelpers'

export interface PropVersionsTabProps {
  prop: PropIconAsset
  entries: readonly VersionPanelEntry[]
  activeBySlot: Readonly<Record<string, string | undefined>>
  disabled?: boolean
  disabledReason?: string
  onActivate: (entry: VersionPanelEntry) => Promise<void>
  onToggleStar: (entry: VersionPanelEntry, nextStarred: boolean) => Promise<void>
  onDelete: (entry: VersionPanelEntry) => Promise<void>
}

/**
 * Right Inspector Tab 3 (`版本`):
 * Reuses shared `<VersionPanel>` across `base` and `variant:<id>` slots with `chromaSource` swatches,
 * star protection, instant pointer activation, and delete guards.
 */
export function PropVersionsTab({
  prop,
  entries,
  activeBySlot,
  disabled = false,
  disabledReason,
  onActivate,
  onToggleStar,
  onDelete,
}: PropVersionsTabProps) {
  const variantLabelById = useMemo(() => {
    const map: Record<string, string> = {}
    for (const v of prop.variants) {
      map[v.id] = v.label
    }
    return map
  }, [prop.variants])

  const formatSlotLabel = useCallback(
    (slot: string) => formatPropSlotLabel(slot, variantLabelById),
    [variantLabelById]
  )

  return (
    <div className="@container min-w-0 space-y-3">
      <VersionPanel
        entries={entries}
        activeBySlot={activeBySlot}
        formatSlotLabel={formatSlotLabel}
        disabled={disabled}
        disabledReason={disabledReason}
        onActivate={onActivate}
        onToggleStar={onToggleStar}
        onDelete={onDelete}
        emptyText="当前道具暂无历史版本。生成主图、局部遮罩修改、上传底图或生成变体后会自动留存独立版本。"
      />
    </div>
  )
}
