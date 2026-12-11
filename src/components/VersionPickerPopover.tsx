import { useId, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  BookmarkPlus,
  Check,
  ChevronDown,
  Film,
  History,
  Loader2,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react'
import type { ProjectHistoryEntry, WalkEngineMode } from '@shared/types'

interface VersionPickerPopoverProps {
  /** All fixed versions for this slot (newest first, including the currently active version!) */
  entries: ProjectHistoryEntry[]
  /** ID of the currently active version in this slot (highlighted as `当前生效 ✓`) */
  activeVersionId?: string | null
  /** Trigger button label prefix, e.g. '定妆版本', '转向批次', '批次版本', '历史' */
  triggerLabel: string
  /** Header title inside the popover */
  panelTitle: string
  /** Optional compact styling for dense cards / 8-direction matrix rows */
  compact?: boolean
  /** Align popover to inline-start of trigger (useful on left-edge controls) */
  alignStart?: boolean
  /** Show a 1-click A/B toggle button (`⇄ 切上一批`) next to the dropdown when >= 2 versions exist */
  showQuickCompare?: boolean
  quickCompareLabel?: string
  /** Optional explicit manual snapshot button inside the popover (`+ 存为新版本`) */
  onCreateManualSnapshot?: () => Promise<void>
  disabled?: boolean
  onSelectVersion: (snapshotId: string) => Promise<void>
  onToggleStar?: (snapshotId: string) => Promise<void>
  onDeleteVersion?: (snapshotId: string) => Promise<void>
}

function formatVersionTime(iso: string): string {
  try {
    const d = new Date(iso)
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const mi = String(d.getMinutes()).padStart(2, '0')
    return `${mm}-${dd} ${hh}:${mi}`
  } catch {
    return iso
  }
}

function formatEngineBadge(engine?: WalkEngineMode): { text: string; cls: string } | null {
  if (!engine) return null
  if (engine === 'video_omni') {
    return { text: 'AI 视频', cls: 'bg-cyan-500/15 text-cyan-200 border-cyan-500/30' }
  }
  if (engine === 'nb3_mocap_strip') {
    return { text: 'NB3 动捕', cls: 'bg-violet-500/15 text-violet-200 border-violet-500/30' }
  }
  return { text: 'AI 静图', cls: 'bg-sky-500/15 text-sky-200 border-sky-500/30' }
}

export function VersionPickerPopover({
  entries,
  activeVersionId = null,
  triggerLabel,
  panelTitle,
  compact = false,
  alignStart = false,
  showQuickCompare = false,
  quickCompareLabel = '切上一批',
  onCreateManualSnapshot,
  disabled = false,
  onSelectVersion,
  onToggleStar,
  onDeleteVersion,
}: VersionPickerPopoverProps) {
  const reactId = useId()
  const panelId = `pf-ver-pop-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const panelRef = useRef<HTMLDivElement>(null)
  const [workingId, setWorkingId] = useState<string | null>(null)

  if (entries.length === 0) return null

  const activeEntry = activeVersionId
    ? entries.find((e) => e.id === activeVersionId) ?? null
    : null
  const quickTarget = entries.find((e) => e.id !== activeVersionId) ?? null

  const closePanel = () => {
    try {
      const el = panelRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null
      el?.hidePopover?.()
    } catch {
      // Ignore if already closed or unsupported
    }
  }

  const handleSelect = async (snapshotId: string) => {
    if (disabled || workingId || snapshotId === activeVersionId) return
    setWorkingId(`select:${snapshotId}`)
    try {
      await onSelectVersion(snapshotId)
      closePanel()
    } finally {
      setWorkingId(null)
    }
  }

  const handleStar = async (snapshotId: string) => {
    if (!onToggleStar || disabled || workingId) return
    setWorkingId(`star:${snapshotId}`)
    try {
      await onToggleStar(snapshotId)
    } finally {
      setWorkingId(null)
    }
  }

  const handleDelete = async (snapshotId: string) => {
    if (!onDeleteVersion || disabled || workingId || snapshotId === activeVersionId) return
    setWorkingId(`del:${snapshotId}`)
    try {
      await onDeleteVersion(snapshotId)
    } finally {
      setWorkingId(null)
    }
  }

  const handleManualSnapshot = async () => {
    if (!onCreateManualSnapshot || disabled || workingId) return
    setWorkingId('manual_snap')
    try {
      await onCreateManualSnapshot()
    } finally {
      setWorkingId(null)
    }
  }

  const isQuickBusy = Boolean(quickTarget && workingId === `select:${quickTarget.id}`)
  const activeVerTag = activeEntry?.versionNumber ? ` v${activeEntry.versionNumber}` : ''

  return (
    <div className="inline-flex shrink-0 items-center gap-1">
      {showQuickCompare && !compact && quickTarget && (
        <button
          type="button"
          disabled={disabled || Boolean(workingId)}
          onClick={() => void handleSelect(quickTarget.id)}
          title={`一键切换至${quickTarget.versionNumber ? ` v${quickTarget.versionNumber}` : ''}「${quickTarget.label}」（仅切换选中指针，不新增重复版本）`}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-500/12 px-2.5 py-1.5 text-xs font-medium text-amber-200 transition-colors duration-150 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {isQuickBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>{quickCompareLabel}</span>
        </button>
      )}

      <button
        type="button"
        disabled={disabled || Boolean(workingId)}
        {...({ popoverTarget: panelId } as Record<string, unknown>)}
        title={`打开「${panelTitle}」版本库（共 ${entries.length} 个版本；切换仅挪动当前生效指针，不增加版本数）`}
        className={
          compact
            ? 'inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 transition-colors duration-150 hover:border-amber-400/60 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40'
            : 'inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-400/40 bg-indigo-500/12 px-2.5 py-1.5 text-xs font-medium text-indigo-100 transition-colors duration-150 hover:border-indigo-400/65 hover:bg-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-45'
        }
      >
        <History className={compact ? 'h-2.5 w-2.5' : 'h-3.5 w-3.5 text-indigo-300'} aria-hidden="true" />
        <span className="tabular-nums">
          {triggerLabel}
          {!compact ? activeVerTag : ''} ({entries.length})
        </span>
        {!compact && <ChevronDown className="h-3 w-3 opacity-75" aria-hidden="true" />}
      </button>

      <div
        ref={panelRef}
        id={panelId}
        {...({ popover: 'auto' } as Record<string, unknown>)}
        className={`pf-anchored-popover ${alignStart ? 'pf-popover-align-start' : ''}`}
      >
        <div className="w-[min(23rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-slate-700/90 bg-[#111622] shadow-2xl shadow-black/70">
          <div className="flex items-start justify-between gap-2 border-b border-slate-800 bg-[#0D111A] px-3 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <History className="h-3.5 w-3.5 shrink-0 text-indigo-300" aria-hidden="true" />
                <span className="truncate">{panelTitle}</span>
                <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[10px] text-indigo-200 tabular-nums">
                  {entries.length}
                </span>
              </div>
              <p className="mt-0.5 text-[10px] leading-snug text-slate-400">
                切换只挪动「当前生效」指针，不新增版本；调尺寸/抠图等滤镜参数仅更新缓存
              </p>
            </div>
            {onCreateManualSnapshot && (
              <button
                type="button"
                disabled={disabled || Boolean(workingId)}
                onClick={() => void handleManualSnapshot()}
                title="将当前状态主动另存为一个新的独立版本"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-500/12 px-2 py-1 text-[10px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/22 disabled:opacity-45"
              >
                {workingId === 'manual_snap' ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <BookmarkPlus className="h-3 w-3" aria-hidden="true" />
                )}
                <span>存为新版</span>
              </button>
            )}
          </div>

          <div className="studio-scroll max-h-[min(24rem,62dvh)] space-y-2 overflow-y-auto p-2.5">
            {entries.map((snap) => {
              const isActive = Boolean(activeVersionId && snap.id === activeVersionId)
              const engine = snap.walkEngine || snap.context?.configPatch?.walkEngine
              const engineBadge = formatEngineBadge(engine)
              const dirCount = snap.directions?.length
              const hasBaked = Boolean(
                snap.bakedFile ||
                  snap.bakedProcessHash ||
                  Object.values(snap.context?.dirMeta || {}).some((m) =>
                    Boolean(m?.bakedProcessHash)
                  ) ||
                  Object.values(snap.context?.anchorBakedMeta || {}).some((m) =>
                    Boolean(m?.processHash)
                  )
              )
              const isRowWorking = workingId !== null && workingId.endsWith(`:${snap.id}`)

              return (
                <div
                  key={snap.id}
                  className={`rounded-lg border p-2 transition-colors ${
                    isActive
                      ? 'border-emerald-400/55 bg-emerald-950/22 ring-1 ring-emerald-400/20'
                      : snap.starred
                        ? 'border-amber-400/45 bg-amber-950/15'
                        : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <img
                      src={snap.previewUrl}
                      alt={snap.label}
                      loading="lazy"
                      className="h-12 w-12 shrink-0 rounded-md border border-slate-700/80 object-contain pixel-checker-sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {typeof snap.versionNumber === 'number' && (
                            <span
                              className={`shrink-0 rounded px-1 py-0.5 font-mono text-[10px] font-bold leading-none tabular-nums ${
                                isActive
                                  ? 'bg-emerald-500/25 text-emerald-200'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              v{snap.versionNumber}
                            </span>
                          )}
                          <span className="truncate text-[11px] font-semibold leading-snug text-slate-100">
                            {snap.label}
                          </span>
                        </div>
                        {snap.starred && (
                          <Star
                            className="mt-0.5 h-3 w-3 shrink-0 fill-amber-400 text-amber-400"
                            aria-label="已星标锁定"
                          />
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-1 font-mono text-[10px]">
                        {engineBadge && (
                          <span className={`rounded border px-1 py-0.5 leading-none ${engineBadge.cls}`}>
                            {engineBadge.text}
                          </span>
                        )}
                        {dirCount && dirCount > 1 && (
                          <span className="rounded border border-slate-700 bg-slate-800/90 px-1 py-0.5 leading-none text-slate-200 tabular-nums">
                            {dirCount}向
                          </span>
                        )}
                        {snap.direction && (
                          <span className="rounded border border-indigo-500/30 bg-indigo-500/15 px-1 py-0.5 leading-none text-indigo-200">
                            {snap.direction}
                          </span>
                        )}
                        {snap.hasVideo && (
                          <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/30 bg-emerald-500/12 px-1 py-0.5 leading-none text-emerald-300">
                            <Film className="h-2.5 w-2.5" aria-hidden="true" />
                            视频
                          </span>
                        )}
                        {hasBaked && (
                          <span
                            title="已缓存后期透明成品，切到此版秒开"
                            className="inline-flex items-center gap-0.5 rounded border border-cyan-500/25 bg-cyan-500/10 px-1 py-0.5 leading-none text-cyan-300"
                          >
                            <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                            已缓存
                          </span>
                        )}
                      </div>

                      <div className="mt-1 font-mono text-[10px] text-slate-500 tabular-nums">
                        {formatVersionTime(snap.createdAt)}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2 flex items-center justify-end gap-1.5 border-t border-slate-800/80 pt-1.5">
                    {onToggleStar && (
                      <button
                        type="button"
                        disabled={disabled || Boolean(workingId)}
                        onClick={() => void handleStar(snap.id)}
                        title={snap.starred ? '取消星标（恢复自动淘汰）' : '星标锁定（永不被自动淘汰）'}
                        aria-label={snap.starred ? '取消星标锁定' : '星标锁定此版本'}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-colors disabled:opacity-45 ${
                          snap.starred
                            ? 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                            : 'border-slate-700/80 bg-[#111622] text-slate-400 hover:border-amber-400/40 hover:text-amber-200'
                        }`}
                      >
                        <Star
                          className={`h-3 w-3 ${snap.starred ? 'fill-amber-400 text-amber-400' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{snap.starred ? '已锁' : '锁存'}</span>
                      </button>
                    )}

                    {onDeleteVersion && !isActive && (
                      <button
                        type="button"
                        disabled={disabled || Boolean(workingId)}
                        onClick={() => void handleDelete(snap.id)}
                        title="删除该版本"
                        aria-label={`删除版本 ${snap.label}`}
                        className="inline-flex cursor-pointer items-center rounded-md border border-slate-800 bg-[#111622] p-1 text-slate-400 transition-colors hover:border-rose-500/40 hover:text-rose-200 disabled:opacity-45"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    )}

                    {isActive ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/50 bg-emerald-500/18 px-2.5 py-1 text-[11px] font-semibold text-emerald-200">
                        <Check className="h-3 w-3" aria-hidden="true" />
                        <span>当前生效</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={disabled || Boolean(workingId)}
                        onClick={() => void handleSelect(snap.id)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-cyan-400/45 bg-cyan-500/18 px-2.5 py-1 text-[11px] font-semibold text-cyan-100 transition-colors hover:bg-cyan-500/30 disabled:opacity-45"
                      >
                        {isRowWorking && workingId?.startsWith('select:') ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Check className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>切换此版</span>
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
