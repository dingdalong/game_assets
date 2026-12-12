import { useState } from 'react'
import {
  Check,
  ExternalLink,
  GitBranch,
  History,
  Loader2,
  Pencil,
  ShieldAlert,
  Trash2,
  Undo2,
} from 'lucide-react'
import type { AssetUpscaleTargetSize } from '@shared/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  BUNDLE_WORKSHOP_BADGE_CLASSES,
  BUNDLE_WORKSHOP_LABELS,
  evaluateUpscaleTargetState,
  formatResolutionBadge,
  type BundleAssetItem,
  type BundleLineageItem,
} from '../bundleHelpers'

export interface BlockedDeleteInfo {
  message: string
  refs: BundleLineageItem[]
}

export interface AssetUpscaleCardProps {
  item: BundleAssetItem
  selected: boolean
  isPixelUpscaleRoute: boolean
  isUpscalingThis: boolean
  isManagingThis: boolean
  blockedDelete?: BlockedDeleteInfo | null
  apiKeyMissing: boolean
  onSelect: () => void
  onJumpToWorkshop: () => void
  onRename: (nextName: string) => Promise<void>
  onRestorePrevious: () => Promise<void>
  onDelete: (force?: boolean) => Promise<void>
  onClearBlockedDelete: () => void
  onStartUpscale: (target: AssetUpscaleTargetSize) => Promise<void>
}

/**
 * Unified Asset Management & Upscale Card (Step ① Audit):
 * - Displays preview, resolution tier, version count, workshop badge, and upstream/downstream lineage
 * - Supports inline rename, safe-delete with lineage guard, one-click restorePreviousVersion,
 *   deep-link jump to source workshop, and L-024 gated 2K/4K/8K (or pixel 2×/4×) upscale triggers.
 */
export function AssetUpscaleCard({
  item,
  selected,
  isPixelUpscaleRoute,
  isUpscalingThis,
  isManagingThis,
  blockedDelete = null,
  apiKeyMissing,
  onSelect,
  onJumpToWorkshop,
  onRename,
  onRestorePrevious,
  onDelete,
  onClearBlockedDelete,
  onStartUpscale,
}: AssetUpscaleCardProps) {
  const [editing, setEditing] = useState(false)
  const [nameInput, setNameInput] = useState(item.name)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const upscaleTargets: readonly AssetUpscaleTargetSize[] = isPixelUpscaleRoute
    ? (['pixel_2x', 'pixel_4x'] as const)
    : (['2K', '4K', '8K'] as const)

  const evaluations = upscaleTargets.map((target) =>
    evaluateUpscaleTargetState(item.width, item.height, target, {
      apiKeyMissing,
      busy: isUpscalingThis || isManagingThis,
      canUpscale: item.canUpscale,
    })
  )
  const l024BlockedEval = evaluations.find((ev) => ev.blockedByL024)

  const commitRename = async () => {
    const trimmed = nameInput.trim()
    setEditing(false)
    if (!trimmed || trimmed === item.name) return
    await onRename(trimmed)
  }

  return (
    <div
      onClick={onSelect}
      className={cn(
        'flex min-w-0 cursor-pointer flex-col justify-between rounded-xl border p-3 transition-colors',
        selected
          ? 'border-teal-400/70 bg-teal-500/8 ring-1 ring-teal-400/20'
          : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
      )}
    >
      <div className="min-w-0">
        {/* Preview Thumbnail + Resolution & Version Badges */}
        <div className="relative flex h-32 items-center justify-center overflow-hidden rounded-lg border border-slate-800/90 pixel-checker-sm">
          {item.imageUrl ? (
            <img
              src={item.imageUrl}
              alt={item.name}
              loading="lazy"
              className={cn(
                'max-h-full max-w-full object-contain p-1.5',
                item.isPixelStyle && 'pixel-crisp'
              )}
            />
          ) : (
            <span className="text-[11px] text-slate-500">暂无图像</span>
          )}

          <span className="absolute top-1.5 left-1.5 rounded bg-slate-950/88 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200 tabular-nums">
            {formatResolutionBadge(item.width, item.height)}
          </span>

          <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
            {item.versionCount > 0 && (
              <span
                title={`当前槽位共 ${item.versionCount} 个版本`}
                className="inline-flex items-center gap-0.5 rounded bg-amber-500/25 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-200 tabular-nums"
              >
                <History className="size-2.5" aria-hidden="true" />
                {item.versionCount}
              </span>
            )}
            {item.hasSvg && (
              <span className="rounded bg-sky-500/25 px-1.5 py-0.5 text-[9px] font-bold text-sky-200">
                SVG
              </span>
            )}
          </div>
        </div>

        {/* Title + Inline Rename + Jump Button */}
        <div className="mt-2.5 flex items-start justify-between gap-1.5">
          <div className="min-w-0 flex-1">
            {editing ? (
              <div
                className="flex items-center gap-1"
                onClick={(e) => e.stopPropagation()}
              >
                <input
                  type="text"
                  autoFocus
                  value={nameInput}
                  aria-label="编辑资产名称"
                  onChange={(e) => setNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitRename()
                    if (e.key === 'Escape') setEditing(false)
                  }}
                  className="w-full min-w-0 rounded border border-teal-400/70 bg-slate-950 px-1.5 py-0.5 text-xs text-white outline-none"
                />
                <button
                  type="button"
                  aria-label="保存资产名称"
                  onClick={() => void commitRename()}
                  className="cursor-pointer rounded bg-teal-400 p-1 text-slate-950 hover:bg-teal-300"
                >
                  <Check className="size-3" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className="truncate text-xs font-semibold text-slate-100" title={item.name}>
                {item.name}
              </div>
            )}

            <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
              <span
                className={cn(
                  'shrink-0 rounded border px-1 py-0.25 text-[9px] font-semibold',
                  BUNDLE_WORKSHOP_BADGE_CLASSES[item.workshop]
                )}
              >
                {BUNDLE_WORKSHOP_LABELS[item.workshop]}
              </span>
              <span className="truncate">{item.categoryLabel}</span>
              <span>·</span>
              <span className="shrink-0">{item.hasAlphaBorder ? '透明 RGBA' : '不透明'}</span>
            </div>
          </div>

          <div
            className="flex shrink-0 items-center gap-0.5"
            onClick={(e) => e.stopPropagation()}
          >
            {item.canRename && (
              <button
                type="button"
                aria-label={`重命名 ${item.name}`}
                title="重命名"
                disabled={isManagingThis}
                onClick={() => {
                  setNameInput(item.name)
                  setEditing(true)
                }}
                className="cursor-pointer rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 disabled:opacity-45"
              >
                <Pencil className="size-3" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              aria-label={`直达工坊 ${item.name}`}
              title="直达该资产所在工坊"
              onClick={onJumpToWorkshop}
              className="cursor-pointer rounded p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-teal-200"
            >
              <ExternalLink className="size-3" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Lineage Badges */}
        {(item.upstreamRefs.length > 0 || item.downstreamRefs.length > 0) && (
          <div className="mt-2 space-y-1 rounded-lg border border-slate-800/80 bg-[#080B12] px-2 py-1.5 text-[10px]">
            {item.upstreamRefs.length > 0 && (
              <div className="flex items-start gap-1 text-slate-400">
                <GitBranch className="mt-0.5 size-3 shrink-0 text-cyan-400/80" aria-hidden="true" />
                <span className="min-w-0 break-words leading-snug">
                  源自：
                  {item.upstreamRefs
                    .slice(0, 3)
                    .map((p) => p.name)
                    .join(' / ')}
                  {item.upstreamRefs.length > 3 ? ` 等 ${item.upstreamRefs.length} 项` : ''}
                </span>
              </div>
            )}
            {item.downstreamRefs.length > 0 && (
              <div className="flex items-start gap-1 text-amber-200/90">
                <ShieldAlert className="mt-0.5 size-3 shrink-0 text-amber-300" aria-hidden="true" />
                <span className="min-w-0 break-words leading-snug">
                  被 {item.downstreamRefs.length} 项引用：
                  {item.downstreamRefs
                    .slice(0, 2)
                    .map((c) => c.name)
                    .join('、')}
                  {item.downstreamRefs.length > 2 ? '…' : ''}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Generic Lineage Safe-Delete Guard Warning */}
        {blockedDelete && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="mt-2 space-y-1.5 rounded-lg border border-rose-500/45 bg-rose-500/12 p-2 text-[10px]"
          >
            <div className="font-semibold text-rose-200">
              安全拦截：{blockedDelete.message}
            </div>
            {blockedDelete.refs.length > 0 && (
              <ul className="space-y-0.5 text-rose-100/90">
                {blockedDelete.refs.slice(0, 4).map((r) => (
                  <li key={`${r.kind}:${r.id}`} className="truncate">
                    • [{r.relation}] {r.name}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-1.5 pt-1">
              <button
                type="button"
                onClick={onClearBlockedDelete}
                className="flex-1 cursor-pointer rounded border border-slate-700 bg-slate-900 py-1 font-medium text-slate-200 hover:bg-slate-800"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isManagingThis}
                onClick={() => void onDelete(true)}
                className="flex-1 cursor-pointer rounded bg-rose-500 py-1 font-bold text-white hover:bg-rose-400 disabled:opacity-45"
              >
                强制删除
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Controls: Restore Previous Version + Safe Delete + Upscale */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="mt-2.5 space-y-1.5 border-t border-slate-800/80 pt-2"
      >
        <div className="flex items-center justify-between gap-1.5">
          {item.canRestorePrevious ? (
            <button
              type="button"
              aria-label={`恢复上一版 ${item.name}`}
              title={`一键恢复到上一版（无损移动版本指针，共 ${item.versionCount} 版）`}
              disabled={isManagingThis || isUpscalingThis}
              onClick={() => void onRestorePrevious()}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-amber-500/40 bg-amber-500/12 px-2 py-1 text-[10px] font-semibold text-amber-200 transition-colors hover:bg-amber-500/22 disabled:opacity-45"
            >
              {isManagingThis ? (
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
              ) : (
                <Undo2 className="size-3" aria-hidden="true" />
              )}
              <span>恢复上一版</span>
            </button>
          ) : (
            <span className="text-[10px] text-slate-500">
              {item.versionCount <= 1 ? '仅 1 版' : `${item.versionCount} 版`}
            </span>
          )}

          {confirmingDelete ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="cursor-pointer rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
              >
                取消
              </button>
              <button
                type="button"
                aria-label={`确认删除 ${item.name}`}
                disabled={isManagingThis}
                onClick={() => {
                  setConfirmingDelete(false)
                  void onDelete(false)
                }}
                className="cursor-pointer rounded bg-rose-500 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-rose-400"
              >
                确认删?
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label={`删除 ${item.name}`}
              title={
                item.downstreamRefs.length > 0
                  ? `安全删除（正被 ${item.downstreamRefs.length} 项下游资产引用）`
                  : '删除该资产'
              }
              disabled={isManagingThis || isUpscalingThis}
              onClick={() => {
                if (item.downstreamRefs.length > 0) {
                  void onDelete(false)
                } else {
                  setConfirmingDelete(true)
                }
              }}
              className="cursor-pointer rounded border border-slate-800 bg-slate-900 p-1 text-slate-400 transition-colors hover:border-rose-500/45 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-45"
            >
              <Trash2 className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Upscale Action Row (L-024 strictly enforced for 8K) */}
        <div className="flex flex-wrap items-center gap-1">
          {evaluations.map((ev) => {
            const colorCls =
              ev.target === 'pixel_2x'
                ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/22'
                : ev.target === 'pixel_4x'
                  ? 'border-teal-500/35 bg-teal-500/12 text-teal-200 hover:bg-teal-500/22'
                  : ev.target === '2K'
                    ? 'border-cyan-500/35 bg-cyan-500/12 text-cyan-200 hover:bg-cyan-500/22'
                    : ev.target === '4K'
                      ? 'border-violet-500/35 bg-violet-500/12 text-violet-200 hover:bg-violet-500/22'
                      : 'border-amber-500/35 bg-amber-500/12 text-amber-200 hover:bg-amber-500/22'

            const btn = (
              <button
                key={ev.target}
                type="button"
                disabled={ev.disabled}
                onClick={() => void onStartUpscale(ev.target)}
                className={cn(
                  'inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border px-1 py-1.5 text-[10px] font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                  colorCls,
                  ev.disabled && ev.reason && 'pointer-events-none'
                )}
              >
                {isUpscalingThis && (ev.target === '2K' || ev.target === 'pixel_2x') && (
                  <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
                )}
                <span className="tabular-nums">{ev.shortLabel}</span>
              </button>
            )

            if (ev.reason) {
              return (
                <Tooltip key={ev.target}>
                  <TooltipTrigger asChild>
                    <span
                      tabIndex={ev.disabled ? 0 : -1}
                      className={cn(
                        'inline-flex min-w-0 flex-1',
                        ev.disabled && 'cursor-not-allowed'
                      )}
                    >
                      {btn}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="max-w-xs">
                    {ev.reason}
                  </TooltipContent>
                </Tooltip>
              )
            }

            return btn
          })}
        </div>

        {l024BlockedEval && (
          <p className="text-[10px] leading-snug text-amber-300/80">
            8K 锁定：{l024BlockedEval.reason}
          </p>
        )}
      </div>
    </div>
  )
}
