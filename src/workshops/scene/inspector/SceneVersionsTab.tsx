import { useCallback, useMemo } from 'react'
import { Layers } from 'lucide-react'
import type { SceneProject } from '@shared/types'
import { VersionPanel, type VersionPanelEntry } from '@/components/VersionPanel'
import { formatSceneSlotLabel } from '../sceneHelpers'

export interface SceneVersionsTabProps {
  scene: SceneProject
  entries: readonly VersionPanelEntry[]
  activeBySlot: Readonly<Record<string, string | undefined>>
  disabled?: boolean
  disabledReason?: string
  onActivate: (entry: VersionPanelEntry) => Promise<void>
  onToggleStar: (entry: VersionPanelEntry, nextStarred: boolean) => Promise<void>
  onDelete: (entry: VersionPanelEntry) => Promise<void>
}

export function SceneVersionsTab({
  scene,
  entries,
  activeBySlot,
  disabled = false,
  disabledReason,
  onActivate,
  onToggleStar,
  onDelete,
}: SceneVersionsTabProps) {
  const layerLabelById = useMemo(() => {
    const map: Record<string, string> = {}
    for (const l of scene.layers) {
      map[l.id] = l.label
    }
    for (const p of scene.decompositionPlan?.layers ?? []) {
      if (!map[p.id]) map[p.id] = p.label
    }
    return map
  }, [scene.layers, scene.decompositionPlan])

  const formatSlotLabel = useCallback(
    (slot: string) => formatSceneSlotLabel(slot, layerLabelById),
    [layerLabelById]
  )

  const layersBatchCount = useMemo(
    () => entries.filter((e) => e.slot === 'layers').length,
    [entries]
  )

  return (
    <div className="@container min-w-0 space-y-3">
      {layersBatchCount > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-indigo-500/35 bg-indigo-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-indigo-100">
          <Layers className="mt-0.5 size-3.5 shrink-0 text-indigo-300" aria-hidden="true" />
          <span>
            已归档 <strong>{layersBatchCount}</strong> 个「拆层批次」版本：点击任意历史批次的「切换生效」即可一键无损回退整套旧图层，无需重花费用重拆。
          </span>
        </div>
      )}

      <VersionPanel
        entries={entries}
        activeBySlot={activeBySlot}
        formatSlotLabel={formatSlotLabel}
        disabled={disabled}
        disabledReason={disabledReason}
        onActivate={onActivate}
        onToggleStar={onToggleStar}
        onDelete={onDelete}
        emptyText="当前场景暂无版本记录。生成定调图、地砖、自动砖、拆层或重光照后会自动留存独立版本与拆层批次。"
      />
    </div>
  )
}
