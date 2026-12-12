import { useEffect, useState } from 'react'
import {
  Check,
  ExternalLink,
  History,
  Loader2,
  Pencil,
  ShieldAlert,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import type { AssetUpscaleTargetSize } from '@shared/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { BlockedDeleteInfo } from '../components/AssetUpscaleCard'
import {
  buildBundleUpscaleLockPath,
  evaluateUpscaleTargetState,
  formatResolutionBadge,
  type BundleAssetItem,
} from '../bundleHelpers'

export interface BundleVersionsActionsTabProps {
  selectedAsset: BundleAssetItem | null
  isPixelUpscaleRoute: boolean
  activeJobs: readonly JobRecord[]
  upscalingKeys: ReadonlySet<string>
  managingKey: string | null
  blockedDelete: BlockedDeleteInfo | null
  apiKeyMissing: boolean
  onClearBlockedDelete: () => void
  onRename: (nextName: string) => Promise<void>
  onRestorePrevious: () => Promise<void>
  onDelete: (force?: boolean) => Promise<void>
  onStartUpscale: (target: AssetUpscaleTargetSize) => Promise<void>
  onJumpToWorkshop: () => void
}

/**
 * Right Inspector Tab 3: 「版本与操作」
 * Dedicated management panel for the currently selected asset:
 * - One-click `restorePreviousVersion` (including Character `master` lossless pointer rollback)
 * - L-024 gated 2K / 4K / 8K AI upscale (or pixel 2× / 4×)
 * - Inline rename & safe-delete with generic lineage protection warning
 */
export function BundleVersionsActionsTab({
  selectedAsset,
  isPixelUpscaleRoute,
  activeJobs,
  upscalingKeys,
  managingKey,
  blockedDelete,
  apiKeyMissing,
  onClearBlockedDelete,
  onRename,
  onRestorePrevious,
  onDelete,
  onStartUpscale,
  onJumpToWorkshop,
}: BundleVersionsActionsTabProps) {
  const [nameDraft, setNameDraft] = useState(selectedAsset?.name ?? '')
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  useEffect(() => {
    setNameDraft(selectedAsset?.name ?? '')
    setConfirmingDelete(false)
  }, [selectedAsset?.key, selectedAsset?.name])

  if (!selectedAsset) {
    return (
      <div className="rounded-xl border border-dashed border-slate-800 bg-[#0D111A]/60 p-4 text-center text-xs leading-relaxed text-slate-400">
        请在左侧资产列表或「体检」步骤中先选中一件资产，即可管理其版本恢复、重命名、安全删除与 AI 超分。
      </div>
    )
  }

  const lockPath = buildBundleUpscaleLockPath(selectedAsset.ref)
  const isUpscalingThis =
    upscalingKeys.has(selectedAsset.key) ||
    activeJobs.some(
      (j) =>
        j.state === 'running' &&
        j.kind === 'bundle.upscale' &&
        j.locks.some(
          (l) => l === lockPath || l === `${selectedAsset.ref.kind}:${selectedAsset.ref.id}`
        )
    )
  const isManagingThis = managingKey === selectedAsset.key

  const upscaleTargets: readonly AssetUpscaleTargetSize[] = isPixelUpscaleRoute
    ? (['pixel_2x', 'pixel_4x'] as const)
    : (['2K', '4K', '8K'] as const)
  const evaluations = upscaleTargets.map((target) =>
    evaluateUpscaleTargetState(selectedAsset.width, selectedAsset.height, target, {
      apiKeyMissing,
      busy: isUpscalingThis || isManagingThis,
      canUpscale: selectedAsset.canUpscale,
    })
  )
  const l024BlockedEval = evaluations.find((ev) => ev.blockedByL024)

  const handleSaveName = async () => {
    const trimmed = nameDraft.trim()
    if (!trimmed || trimmed === selectedAsset.name) return
    await onRename(trimmed)
  }

  return (
    <div className="min-w-0 space-y-4">
      {/* Version Rollback Section */}
      <section className="space-y-2.5 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <History className="size-3.5 text-amber-300" aria-hidden="true" />
            <span>版本指针与无损回退</span>
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-200 tabular-nums">
            共 {selectedAsset.versionCount} 版
          </span>
        </div>

        <p className="text-[11px] leading-relaxed text-slate-400">
          整包注册表直接操作底层 `versionStore` 指针：恢复上一版不会覆盖当前文件（包含角色定妆图 `master`），随时可再次切回。
        </p>

        <button
          type="button"
          disabled={!selectedAsset.canRestorePrevious || isManagingThis || isUpscalingThis}
          onClick={() => void onRestorePrevious()}
          className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-amber-500/45 bg-amber-500/14 px-3 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/24 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {isManagingThis ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Undo2 className="size-3.5" aria-hidden="true" />
          )}
          <span>
            {selectedAsset.canRestorePrevious ? '一键恢复上一版' : '当前仅有 1 个版本，暂无上一版'}
          </span>
        </button>

        <button
          type="button"
          onClick={onJumpToWorkshop}
          className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-teal-400/50 hover:text-teal-200"
        >
          <ExternalLink className="size-3" aria-hidden="true" />
          <span>前往源工坊查看完整版本历史</span>
        </button>
      </section>

      {/* Upscale Section (L-024 strictly enforced) */}
      <section className="space-y-2.5 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <Sparkles className="size-3.5 text-cyan-300" aria-hidden="true" />
            <span>{isPixelUpscaleRoute ? '像素整数倍无损放大' : 'AI 原生高清超分'}</span>
          </span>
          <span className="font-mono text-[10px] text-cyan-200 tabular-nums">
            {formatResolutionBadge(selectedAsset.width, selectedAsset.height)}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-1.5">
          {evaluations.map((ev) => {
            const btn = (
              <button
                key={ev.target}
                type="button"
                disabled={ev.disabled}
                onClick={() => void onStartUpscale(ev.target)}
                className={cn(
                  'inline-flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                  ev.target === '8K'
                    ? 'border-amber-500/40 bg-amber-500/12 text-amber-100 hover:bg-amber-500/22'
                    : ev.target === '4K'
                      ? 'border-violet-500/40 bg-violet-500/12 text-violet-100 hover:bg-violet-500/22'
                      : 'border-cyan-500/40 bg-cyan-500/12 text-cyan-100 hover:bg-cyan-500/22',
                  ev.disabled && ev.reason && 'pointer-events-none'
                )}
              >
                <span className="inline-flex items-center gap-1.5">
                  {isUpscalingThis ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="size-3.5" aria-hidden="true" />
                  )}
                  <span>{ev.shortLabel}</span>
                </span>
                <span className="font-mono text-[10px] opacity-80">
                  {ev.alreadySatisfied ? '已达标' : ev.blockedByL024 ? '≤4× 限制' : '启动任务'}
                </span>
              </button>
            )

            if (ev.reason) {
              return (
                <Tooltip key={ev.target}>
                  <TooltipTrigger asChild>
                    <span
                      tabIndex={ev.disabled ? 0 : -1}
                      className={cn('inline-flex w-full', ev.disabled && 'cursor-not-allowed')}
                    >
                      {btn}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="left" className="max-w-xs">
                    {ev.reason}
                  </TooltipContent>
                </Tooltip>
              )
            }
            return btn
          })}
        </div>

        {l024BlockedEval && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-200">
            {l024BlockedEval.reason}
          </div>
        )}
      </section>

      {/* Rename Section */}
      {selectedAsset.canRename && (
        <section className="space-y-2 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3">
          <label
            htmlFor="bundle-inspector-rename-input"
            className="flex items-center gap-1.5 text-xs font-semibold text-slate-200"
          >
            <Pencil className="size-3.5 text-slate-400" aria-hidden="true" />
            <span>重命名资产</span>
          </label>
          <div className="flex items-center gap-1.5">
            <input
              id="bundle-inspector-rename-input"
              type="text"
              value={nameDraft}
              disabled={isManagingThis}
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSaveName()
              }}
              className="h-8 min-w-0 flex-1 rounded-md border border-slate-700 bg-[#111622] px-2.5 text-xs text-slate-100 outline-none focus-visible:border-teal-400"
            />
            <button
              type="button"
              disabled={isManagingThis || !nameDraft.trim() || nameDraft.trim() === selectedAsset.name}
              onClick={() => void handleSaveName()}
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-teal-400 px-2.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-teal-300 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Check className="size-3.5" aria-hidden="true" />
              <span>保存</span>
            </button>
          </div>
        </section>
      )}

      {/* Safe Delete Section with Lineage Protection */}
      <section className="space-y-2 rounded-xl border border-rose-500/30 bg-rose-950/12 p-3">
        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-rose-200">
          <span className="inline-flex items-center gap-1.5">
            <Trash2 className="size-3.5" aria-hidden="true" />
            <span>安全删除资产</span>
          </span>
          {selectedAsset.downstreamRefs.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-200">
              <ShieldAlert className="size-3" aria-hidden="true" />
              {selectedAsset.downstreamRefs.length} 项引用
            </span>
          )}
        </div>

        {blockedDelete ? (
          <div className="space-y-2 rounded-lg border border-rose-500/45 bg-rose-500/12 p-2.5 text-[11px]">
            <div className="font-semibold text-rose-100">{blockedDelete.message}</div>
            {blockedDelete.refs.length > 0 && (
              <ul className="space-y-0.5 text-rose-100/90">
                {blockedDelete.refs.map((r) => (
                  <li key={`${r.kind}:${r.id}`} className="truncate">
                    • [{r.relation}] {r.name}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onClearBlockedDelete}
                className="flex-1 cursor-pointer rounded-md border border-slate-700 bg-slate-900 py-1.5 font-medium text-slate-200 hover:bg-slate-800"
              >
                保留资产
              </button>
              <button
                type="button"
                disabled={isManagingThis}
                onClick={() => void onDelete(true)}
                className="flex-1 cursor-pointer rounded-md bg-rose-500 py-1.5 font-bold text-white hover:bg-rose-400 disabled:opacity-45"
              >
                仍然强制删除
              </button>
            </div>
          </div>
        ) : confirmingDelete ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              className="flex-1 cursor-pointer rounded-md border border-slate-700 bg-slate-900 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="button"
              disabled={isManagingThis}
              onClick={() => {
                setConfirmingDelete(false)
                void onDelete(false)
              }}
              className="flex-1 cursor-pointer rounded-md bg-rose-500 py-1.5 text-xs font-bold text-white hover:bg-rose-400 disabled:opacity-45"
            >
              确认永久删除
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={isManagingThis || isUpscalingThis}
            onClick={() => {
              if (selectedAsset.downstreamRefs.length > 0) {
                void onDelete(false)
              } else {
                setConfirmingDelete(true)
              }
            }}
            className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/12 px-3 py-1.5 text-xs font-semibold text-rose-200 transition-colors hover:bg-rose-500/22 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            <span>
              {selectedAsset.downstreamRefs.length > 0 ? '检查下游引用并删除' : '删除该资产'}
            </span>
          </button>
        )}
      </section>
    </div>
  )
}
