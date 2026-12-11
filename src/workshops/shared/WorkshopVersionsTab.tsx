import type { ReactNode } from 'react'
import type { CharacterVersionInfo } from '@shared/character'
import { VersionPanel, type VersionPanelEntry } from '@/components/VersionPanel'

export function toCharacterVersionPanelEntry(v: CharacterVersionInfo): VersionPanelEntry {
  const badges: string[] = []
  if (v.hasVideo) badges.push('含原视频')
  if (v.actionEngine === 'nb3_mocap_strip') badges.push('NB3 动捕')
  else if (v.actionEngine === 'video_omni') badges.push(`Omni ${v.videoResolution || '720p'}`)
  if (v.bakedProcessHash) badges.push('已烘焙')
  return {
    id: v.id,
    slot: v.slot,
    number: v.number,
    label: v.label,
    createdAt: v.createdAt,
    starred: v.starred,
    isActive: v.isActive,
    isBatch: Boolean(v.members && Object.keys(v.members).length > 0),
    jobId: v.jobId,
    previewUrl: v.previewUrl || v.imageUrl || null,
    chromaSource: v.chromaSource ?? null,
    members: v.members,
    badges: badges.length > 0 ? badges : undefined,
    meta: {
      chromaSource: v.chromaSource,
      hasVideo: v.hasVideo,
      actionEngine: v.actionEngine,
      videoResolution: v.videoResolution,
    },
  }
}

export interface WorkshopVersionsTabProps {
  entries: readonly VersionPanelEntry[]
  activeBySlot?: Readonly<Record<string, string | undefined>>
  formatSlotLabel?: (slot: string) => string
  banner?: ReactNode
  disabled?: boolean
  disabledReason?: string
  emptyText: string
  onActivate: (entry: VersionPanelEntry) => void | Promise<void>
  onToggleStar: (entry: VersionPanelEntry, nextStarred: boolean) => void | Promise<void>
  onDelete: (entry: VersionPanelEntry) => void | Promise<void>
}

export function WorkshopVersionsTab({
  entries,
  activeBySlot,
  formatSlotLabel,
  banner,
  disabled = false,
  disabledReason,
  emptyText,
  onActivate,
  onToggleStar,
  onDelete,
}: WorkshopVersionsTabProps) {
  return (
    <div className="@container min-w-0 space-y-3">
      {banner}
      <VersionPanel
        entries={entries}
        activeBySlot={activeBySlot}
        formatSlotLabel={formatSlotLabel}
        disabled={disabled}
        disabledReason={disabledReason}
        onActivate={onActivate}
        onToggleStar={onToggleStar}
        onDelete={onDelete}
        emptyText={emptyText}
      />
    </div>
  )
}
