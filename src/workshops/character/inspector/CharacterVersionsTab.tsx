import { useMemo } from 'react'
import type { CharacterVersionInfo, CharacterView } from '@shared/character'
import { VersionPanel, type VersionPanelEntry } from '@/components/VersionPanel'

export function toVersionPanelEntry(v: CharacterVersionInfo): VersionPanelEntry {
  const badges: string[] = []
  if (v.hasVideo) badges.push('含原视频')
  if (v.walkEngine === 'nb3_mocap_strip') badges.push('NB3 动捕')
  else if (v.walkEngine === 'video_omni') badges.push(`Omni ${v.videoResolution || '720p'}`)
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
      walkEngine: v.walkEngine,
      videoResolution: v.videoResolution,
    },
  }
}

export interface CharacterVersionsTabProps {
  view: CharacterView | null
  demoMode: boolean
  disabled?: boolean
  disabledReason?: string
  onActivateVersion: (versionId: string) => void | Promise<void>
  onToggleStar: (versionId: string, nextStarred: boolean) => void | Promise<void>
  onDeleteVersion: (versionId: string) => void | Promise<void>
}

export function CharacterVersionsTab({
  view,
  demoMode,
  disabled = false,
  disabledReason,
  onActivateVersion,
  onToggleStar,
  onDeleteVersion,
}: CharacterVersionsTabProps) {
  const entries = useMemo<VersionPanelEntry[]>(
    () => (view?.versions ?? []).map(toVersionPanelEntry),
    [view?.versions]
  )

  return (
    <VersionPanel
      entries={entries}
      disabled={disabled || demoMode}
      disabledReason={
        demoMode ? '演示模式仅展示内置范例版本，配置 API Key 后支持版本切换与星标保护' : disabledReason
      }
      onActivate={(entry) => onActivateVersion(entry.id)}
      onToggleStar={(entry, nextStarred) => onToggleStar(entry.id, nextStarred)}
      onDelete={(entry) => onDeleteVersion(entry.id)}
      emptyText="生成定妆、8 向锚点或动作后，每个槽位版本与批次都会自动留档在此。"
    />
  )
}
