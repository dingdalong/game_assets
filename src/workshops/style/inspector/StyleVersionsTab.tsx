import { VersionPanel, type VersionPanelEntry } from '@/components/VersionPanel'
import { formatStyleVersionSlotLabel } from '../styleHelpers'

export interface StyleVersionsTabProps {
  entries: readonly VersionPanelEntry[]
  activeBySlot?: Readonly<Record<string, string | undefined>>
  disabled?: boolean
  disabledReason?: string
  onActivate: (entry: VersionPanelEntry) => Promise<void>
  onToggleStar: (entry: VersionPanelEntry, nextStarred: boolean) => Promise<void>
  onDelete: (entry: VersionPanelEntry) => Promise<void>
}

export function StyleVersionsTab({
  entries,
  activeBySlot,
  disabled = false,
  disabledReason,
  onActivate,
  onToggleStar,
  onDelete,
}: StyleVersionsTabProps) {
  return (
    <VersionPanel
      entries={entries}
      activeBySlot={activeBySlot}
      formatSlotLabel={formatStyleVersionSlotLabel}
      disabled={disabled}
      disabledReason={disabledReason}
      onActivate={onActivate}
      onToggleStar={onToggleStar}
      onDelete={onDelete}
      emptyText="暂无试样或参考图版本记录。在第 2 步生成风格试样后，每个槽位会自动保留独立历史版本，切换仅移动指针不丢图。"
    />
  )
}
