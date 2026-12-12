import { useMemo, useState } from 'react'
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Loader2,
  Lock,
  Search,
  User,
} from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  CORE_STUDIO_ACTIONS,
  type ActionType,
} from '@shared/types'
import type { CharacterSummary } from '@shared/character'
import { MOTION_STEPS, resolveSteps } from '@shared/pipelines'
import { cn } from '@/lib/utils'
import type { RunningJobBadge } from '@/workshops/shared/useAssetJobs'

export interface MotionTreeCharacterItem {
  id: string
  name: string
  thumbnailUrl?: string | null
  hasMaster: boolean
  directionMode: 'mirror_5' | 'full_8'
  actionCounts: Record<string, number>
  progress: CharacterSummary['progress']
  running?: RunningJobBadge
  pixelated?: boolean
}

export interface MotionCharacterTreeProps {
  items: readonly MotionTreeCharacterItem[]
  selectedCharId: string | null
  activeAction: ActionType
  currentStep: 'anchors' | 'actions' | 'refine' | 'playtest'
  loading?: boolean
  demoMode?: boolean
  onSelectCharacter: (charId: string) => void
  onSelectCharacterAction: (charId: string, actionType: ActionType) => void
  onGoToCharacterMaster: (charId: string) => void
}

function getActionShortLabel(act: string): string {
  const full = ACTION_LABELS_ZH[act]
  if (full) return full.split(' ')[0]
  return act
}

/**
 * Two-level navigation panel for Motion Workshop (`动作工坊`):
 * Level 1 = Characters with approved Master sprite
 * Level 2 = Each character's individual actions (walk / idle / attack / custom)
 * Footer  = Characters still awaiting Master sprite (1-click jump to Character Workshop)
 */
export function MotionCharacterTree({
  items,
  selectedCharId,
  activeAction,
  currentStep,
  loading = false,
  demoMode = false,
  onSelectCharacter,
  onSelectCharacterAction,
  onGoToCharacterMaster,
}: MotionCharacterTreeProps) {
  const [query, setQuery] = useState('')
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})

  const normalizedQuery = query.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!normalizedQuery) return items
    return items.filter((item) => {
      if (item.name.toLowerCase().includes(normalizedQuery)) return true
      return Object.keys(item.actionCounts).some((act) =>
        `${act} ${getActionShortLabel(act)}`.toLowerCase().includes(normalizedQuery)
      )
    })
  }, [items, normalizedQuery])

  const readyItems = useMemo(() => filtered.filter((i) => i.hasMaster), [filtered])
  const unreadyItems = useMemo(() => filtered.filter((i) => !i.hasMaster), [filtered])

  const isExpanded = (id: string) => {
    if (id in expandedIds) return expandedIds[id]
    return id === selectedCharId
  }

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !isExpanded(id) }))
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#0D111A]">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <Clapperboard className="size-3.5 text-indigo-300" aria-hidden="true" />
          <span className="text-xs font-semibold text-slate-100">
            {demoMode ? '演示角色与动作' : '人物 ▸ 动作列表'}
          </span>
        </div>
        <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
          {readyItems.length}
        </span>
      </div>

      {/* Search */}
      <div className="border-b border-slate-800/70 p-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <label htmlFor="motion-tree-search" className="sr-only">
            搜索角色或动作
          </label>
          <input
            id="motion-tree-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索角色名或动作…"
            className="w-full rounded-md border border-slate-800 bg-[#090C13] py-1.5 pr-2.5 pl-8 text-[11px] text-slate-200 outline-none placeholder:text-slate-500 focus-visible:border-indigo-400"
          />
        </div>
      </div>

      {/* Scrollable Two-Level Tree */}
      <div className="studio-scroll flex-1 space-y-1.5 overflow-y-auto p-2">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
            <Loader2 className="size-4 animate-spin text-indigo-400" aria-hidden="true" />
            <span>正在加载…</span>
          </div>
        ) : readyItems.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 px-3 py-6 text-center text-[11px] text-slate-400">
            {normalizedQuery
              ? '没有匹配的已定妆角色或动作'
              : '暂无已完成「定妆」的角色，请先在人物工坊完成正面定妆。'}
          </div>
        ) : (
          readyItems.map((item) => {
            const selected = item.id === selectedCharId
            const expanded = isExpanded(item.id)
            const targetDirCount = item.directionMode === 'mirror_5' ? 5 : 8
            const actionKeys = Array.from(
              new Set<string>([...CORE_STUDIO_ACTIONS, ...Object.keys(item.actionCounts)])
            )
            const steps = resolveSteps(MOTION_STEPS, item.progress)

            return (
              <div
                key={item.id}
                className={cn(
                  'rounded-lg border transition-colors',
                  selected
                    ? 'border-indigo-400/55 bg-indigo-500/12'
                    : 'border-slate-800/80 bg-[#111622] hover:border-slate-700'
                )}
              >
                {/* Level 1: Character Row */}
                <div className="flex items-center gap-1.5 p-2">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? '收起' : '展开'} ${item.name} 的动作列表`}
                    onClick={() => toggleExpand(item.id)}
                    className="shrink-0 cursor-pointer rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    {expanded ? (
                      <ChevronDown className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelectCharacter(item.id)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                  >
                    {item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt=""
                        className={cn(
                          'size-8 shrink-0 rounded border border-slate-700/80 object-contain pixel-checker-sm',
                          item.pixelated && 'pixel-crisp'
                        )}
                      />
                    ) : (
                      <div className="flex size-8 shrink-0 items-center justify-center rounded border border-slate-800 bg-[#090C13]">
                        <User className="size-4 text-slate-500" aria-hidden="true" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-xs font-semibold text-white">
                          {item.name}
                        </span>
                        {item.running && (
                          <Loader2
                            className="size-3 shrink-0 animate-spin text-indigo-300"
                            aria-label={item.running.label}
                          />
                        )}
                      </div>

                      {/* Motion Step Dots */}
                      <div className="mt-1 flex items-center gap-1">
                        {steps.map((s) => (
                          <span
                            key={s.id}
                            title={`${s.label}：${s.state === 'done' ? '已完成' : s.state === 'ready' ? '可开始' : '未解锁'}`}
                            className={cn(
                              'h-1.5 flex-1 rounded-full',
                              s.state === 'done'
                                ? 'bg-emerald-400'
                                : s.state === 'ready'
                                  ? 'bg-indigo-400/45'
                                  : 'bg-slate-800'
                            )}
                          />
                        ))}
                      </div>
                    </div>
                  </button>
                </div>

                {/* Level 2: Nested Action List */}
                {expanded && (
                  <div className="space-y-0.5 border-t border-slate-800/70 bg-[#0A0E17]/75 px-2 py-1.5">
                    {!item.progress.hasAnchors && (
                      <div className="flex items-center gap-1 px-2 pb-1 text-[10px] text-slate-500">
                        <Lock className="size-2.5 shrink-0" aria-hidden="true" />
                        <span>需先完成「8 向锚点」解锁动作生成</span>
                      </div>
                    )}
                    {actionKeys.map((act) => {
                      const count = item.actionCounts[act] ?? 0
                      const actionsLocked = !item.progress.hasAnchors
                      const isActiveActionRow =
                        !actionsLocked && selected && currentStep === 'actions' && activeAction === act
                      return (
                        <button
                          key={act}
                          type="button"
                          disabled={actionsLocked}
                          title={
                            actionsLocked
                              ? '请先完成至少 1 个方向的 8 向锚点再进入动作生成'
                              : undefined
                          }
                          aria-current={isActiveActionRow ? 'page' : undefined}
                          onClick={() => onSelectCharacterAction(item.id, act)}
                          className={cn(
                            'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-[11px] transition-colors',
                            actionsLocked
                              ? 'cursor-not-allowed text-slate-600 opacity-65'
                              : isActiveActionRow
                                ? 'cursor-pointer bg-indigo-500/25 font-semibold text-indigo-100'
                                : 'cursor-pointer text-slate-300 hover:bg-slate-800/80 hover:text-white'
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-1.5 truncate">
                            <span
                              aria-hidden="true"
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                count >= targetDirCount
                                  ? 'bg-emerald-400'
                                  : count > 0
                                    ? 'bg-amber-400'
                                    : 'bg-slate-600'
                              )}
                            />
                            <span className="truncate">{getActionShortLabel(act)}</span>
                          </span>
                          <span
                            className={cn(
                              'shrink-0 font-mono text-[10px] tabular-nums',
                              count >= targetDirCount
                                ? 'text-emerald-300'
                                : count > 0
                                  ? 'text-amber-300'
                                  : 'text-slate-500'
                            )}
                          >
                            {count}/{targetDirCount}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })
        )}

        {/* Unready Characters Footer Section */}
        {unreadyItems.length > 0 && !demoMode && (
          <div className="mt-3 space-y-1 border-t border-slate-800/80 pt-2.5">
            <div className="px-1 text-[10px] font-medium text-slate-500">
              待定妆角色（需先在人物工坊定妆）
            </div>
            {unreadyItems.map((u) => (
              <div
                key={u.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/60 bg-[#0A0E17]/60 px-2.5 py-1.5 text-[11px] text-slate-400"
              >
                <span className="truncate">{u.name}</span>
                <button
                  type="button"
                  onClick={() => onGoToCharacterMaster(u.id)}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 text-[10px] text-cyan-300 hover:text-cyan-200"
                >
                  <span>去定妆</span>
                  <ArrowRight className="size-2.5" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
