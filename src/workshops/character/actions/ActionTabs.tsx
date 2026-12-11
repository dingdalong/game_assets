import { Film, Footprints, Plus, Swords, User, X, Zap } from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  isCoreStudioAction,
  type ActionType,
  type MotionClipMeta,
} from '@shared/types'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'

export interface ActionTabsProps {
  pinnedActions: readonly ActionType[]
  activeAction: ActionType
  onSelectAction: (action: ActionType) => void
  onUnpinAction: (action: ActionType) => void
  motionCatalog: readonly MotionClipMeta[]
  actionReadyCounts: Record<string, number>
  canonicalDirCount: number
  onOpenMotionLibrary: () => void
  demoMode: boolean
  actionBatchVersions: readonly VersionPanelEntry[]
  activeActionBatchVersionId?: string | null
  onActivateVersion: (versionId: string) => void | Promise<void>
  onToggleStarVersion: (versionId: string, starred: boolean) => void | Promise<void>
  onDeleteVersion: (versionId: string) => void | Promise<void>
}

export function ActionTabs({
  pinnedActions,
  activeAction,
  onSelectAction,
  onUnpinAction,
  motionCatalog,
  actionReadyCounts,
  canonicalDirCount,
  onOpenMotionLibrary,
  demoMode,
  actionBatchVersions,
  activeActionBatchVersionId,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
}: ActionTabsProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-3 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div
          role="tablist"
          aria-label="动作列表"
          className="studio-scroll flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg border border-slate-800 bg-[#0D111A] p-1"
        >
          {pinnedActions.map((act) => {
            const active = activeAction === act
            const meta = motionCatalog.find((m) => m.id === act)
            const label =
              act === 'walk'
                ? '行走'
                : act === 'idle'
                  ? '待机'
                  : act === 'attack'
                    ? '攻击'
                    : meta?.labelZh ||
                      (ACTION_LABELS_ZH[act] ? ACTION_LABELS_ZH[act].split(' ')[0] : act)
            const readyCnt = actionReadyCounts[act] || 0
            const isFixedCore = isCoreStudioAction(act)
            return (
              <div key={act} className="inline-flex shrink-0 items-center">
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectAction(act)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/30'
                      : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                  }`}
                >
                  {act === 'walk' ? (
                    <Footprints className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : act === 'idle' ? (
                    <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : act === 'attack' ? (
                    <Swords className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : act === 'run' ? (
                    <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Film className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{label}</span>
                  <span className="rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                    {readyCnt > 0 ? `${readyCnt}/${canonicalDirCount}` : '静态'}
                  </span>
                </button>
                {!isFixedCore && (
                  <button
                    type="button"
                    aria-label={`移除 ${label}`}
                    onClick={() => onUnpinAction(act)}
                    className="-ml-0.5 mr-0.5 cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          })}
        </div>

        <button
          type="button"
          onClick={onOpenMotionLibrary}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-700/80 bg-[#0D111A] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-400/50 hover:text-cyan-200"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>动作库</span>
          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
            ({motionCatalog.length})
          </span>
        </button>
      </div>

      {!demoMode && actionBatchVersions.length > 0 && (
        <VersionQuickPopover
          entries={actionBatchVersions}
          activeVersionId={activeActionBatchVersionId}
          triggerLabel="批次版本"
          panelTitle="当前动作批次版本"
          showQuickCompare
          quickCompareLabel="切上一批"
          onActivate={(e) => onActivateVersion(e.id)}
          onToggleStar={(e, s) => onToggleStarVersion(e.id, s)}
          onDelete={(e) => onDeleteVersion(e.id)}
        />
      )}
    </div>
  )
}
