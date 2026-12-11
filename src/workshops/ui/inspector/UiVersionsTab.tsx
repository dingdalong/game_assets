import { VersionPanel, type VersionPanelEntry } from '@/components/VersionPanel'
import { formatUiSlotLabel } from '../uiHelpers'

export interface UiVersionsTabProps {
  entries: readonly VersionPanelEntry[]
  activeBySlot: Readonly<Record<string, string | undefined>>
  disabled?: boolean
  disabledReason?: string
  onActivate: (entry: VersionPanelEntry) => Promise<void>
  onToggleStar: (entry: VersionPanelEntry, nextStarred: boolean) => Promise<void>
  onDelete: (entry: VersionPanelEntry) => Promise<void>
}

export function UiVersionsTab({
  entries,
  activeBySlot,
  disabled = false,
  disabledReason,
  onActivate,
  onToggleStar,
  onDelete,
}: UiVersionsTabProps) {
  return (
    <div className="@container min-w-0 space-y-3">
      <VersionPanel
        entries={entries}
        activeBySlot={activeBySlot}
        formatSlotLabel={formatUiSlotLabel}
        disabled={disabled}
        disabledReason={disabledReason}
        onActivate={onActivate}
        onToggleStar={onToggleStar}
        onDelete={onDelete}
        emptyText="当前 UI 组件暂无历史版本。生成光栅 PNG、矢量分层 SVG 或上传自绘图后会自动保留独立版本（含 chromaSource 与 .svg）。"
      />
    </div>
  )
}
