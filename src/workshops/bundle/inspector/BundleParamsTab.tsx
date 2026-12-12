import {
  ExternalLink,
  GitBranch,
  History,
  Layers,
  PackageCheck,
  ScanSearch,
  ShieldAlert,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import type { StyleCapabilities, StylePack } from '@shared/types'
import { GenerateButton } from '@/components/GenerateButton'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { cn } from '@/lib/utils'
import {
  BUNDLE_WORKSHOP_BADGE_CLASSES,
  BUNDLE_WORKSHOP_LABELS,
  formatResolutionBadge,
  type BundleAssetCounts,
  type BundleAssetItem,
} from '../bundleHelpers'

export interface BundleParamsTabProps {
  selectedAsset: BundleAssetItem | null
  activeStylePack: StylePack | null
  capabilities: StyleCapabilities
  counts: BundleAssetCounts
  auditJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  isStartingAudit: boolean
  apiKeyMissing: boolean
  onStartAudit: () => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onJumpToSelectedWorkshop: () => void
  onOpenStyleLab: () => void
}

/**
 * Right Inspector Tab 1: 「参数」
 * Shows selected asset metadata, dimensions, lineage summary, locked style capabilities,
 * and quick cross-asset audit trigger.
 */
export function BundleParamsTab({
  selectedAsset,
  activeStylePack,
  capabilities,
  counts,
  auditJob,
  activeJobs,
  isStartingAudit,
  apiKeyMissing,
  onStartAudit,
  onCancelJob,
  onJumpToSelectedWorkshop,
  onOpenStyleLab,
}: BundleParamsTabProps) {
  const { estimateText } = useStudioPricing()
  const auditEstUsd = estimateText('bundle_audit', { imageCount: 1, expectedOutputTokens: 1400 })
  return (
    <div className="min-w-0 space-y-4">
      {/* Selected Asset Summary Card */}
      {selectedAsset ? (
        <section className="space-y-2.5 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-bold text-white" title={selectedAsset.name}>
                {selectedAsset.name}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px]">
                <span
                  className={cn(
                    'rounded border px-1.5 py-0.5 font-semibold',
                    BUNDLE_WORKSHOP_BADGE_CLASSES[selectedAsset.workshop]
                  )}
                >
                  {BUNDLE_WORKSHOP_LABELS[selectedAsset.workshop]}
                </span>
                <span className="text-slate-400">{selectedAsset.categoryLabel}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={onJumpToSelectedWorkshop}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#111622] px-2 py-1 text-[11px] font-medium text-teal-200 transition-colors hover:border-teal-400/50 hover:bg-slate-800"
            >
              <span>打开工坊</span>
              <ExternalLink className="size-3" aria-hidden="true" />
            </button>
          </div>

          {selectedAsset.imageUrl && (
            <div className="flex h-36 items-center justify-center overflow-hidden rounded-lg border border-slate-800 pixel-checker-sm">
              <img
                src={selectedAsset.imageUrl}
                alt={selectedAsset.name}
                className={cn(
                  'max-h-full max-w-full object-contain p-1.5',
                  selectedAsset.isPixelStyle && 'pixel-crisp'
                )}
              />
            </div>
          )}

          <dl className="grid grid-cols-2 gap-1.5 text-[11px]">
            <div className="rounded-lg border border-slate-800/80 bg-[#111622] px-2.5 py-1.5">
              <dt className="text-[10px] text-slate-500">分辨率</dt>
              <dd className="mt-0.5 truncate font-mono font-semibold text-cyan-200 tabular-nums">
                {formatResolutionBadge(selectedAsset.width, selectedAsset.height)}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-[#111622] px-2.5 py-1.5">
              <dt className="text-[10px] text-slate-500">版本与引用</dt>
              <dd className="mt-0.5 flex items-center gap-2 font-mono font-semibold text-slate-200 tabular-nums">
                <span className="inline-flex items-center gap-0.5 text-amber-200">
                  <History className="size-3" aria-hidden="true" />
                  {selectedAsset.versionCount}
                </span>
                <span className="inline-flex items-center gap-0.5 text-slate-300">
                  <ShieldAlert className="size-3" aria-hidden="true" />
                  {selectedAsset.downstreamRefs.length}
                </span>
              </dd>
            </div>
          </dl>

          {selectedAsset.ref.slot && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-slate-800/70 bg-[#111622] px-2.5 py-1.5 text-[10px]">
              <span className="text-slate-400">当前槽位</span>
              <span className="truncate font-mono text-slate-200">{selectedAsset.ref.slot}</span>
            </div>
          )}

          {(selectedAsset.upstreamRefs.length > 0 || selectedAsset.downstreamRefs.length > 0) && (
            <div className="space-y-1.5 border-t border-slate-800/80 pt-2 text-[11px]">
              {selectedAsset.upstreamRefs.length > 0 && (
                <div className="flex items-start gap-1.5 text-slate-400">
                  <GitBranch className="mt-0.5 size-3.5 shrink-0 text-cyan-400" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    上游来源：{selectedAsset.upstreamRefs.map((r) => r.name).join('、')}
                  </span>
                </div>
              )}
              {selectedAsset.downstreamRefs.length > 0 && (
                <div className="flex items-start gap-1.5 text-amber-200">
                  <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    下游引用（删除受保护）：
                    {selectedAsset.downstreamRefs.map((r) => r.name).join('、')}
                  </span>
                </div>
              )}
            </div>
          )}
        </section>
      ) : (
        <div className="rounded-xl border border-dashed border-slate-800 bg-[#0D111A]/60 p-4 text-center text-xs text-slate-400">
          在左侧资产列表或中间矩阵中选中任意资产，即可查看详情、执行版本恢复与超分。
        </div>
      )}

      {/* Project Style & Capabilities Summary */}
      <section className="space-y-2 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
            <PackageCheck className="size-3.5 text-teal-300" aria-hidden="true" />
            <span>项目锁定风格与能力</span>
          </span>
          <button
            type="button"
            onClick={onOpenStyleLab}
            className="cursor-pointer text-[11px] text-amber-300 hover:text-amber-200 hover:underline"
          >
            查看风格
          </button>
        </div>
        <div className="text-[11px] font-medium text-white">
          {activeStylePack?.name ?? '未绑定风格包'}
        </div>
        <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
          <span className="rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 text-slate-300">
            超分：{capabilities.upscaleMode === 'pixel_nearest' ? '像素最近邻' : 'NB3 AI 原生'}
          </span>
          <span className="rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 text-slate-300">
            LUT：{capabilities.allowGlobalLut ? '开放' : '关闭'}
          </span>
          <span className="rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 text-slate-300">
            总资产：{counts.total}
          </span>
        </div>
      </section>

      {/* Quick Cross-Asset Audit Action */}
      <section className="space-y-2 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <ScanSearch className="size-3.5 text-amber-300" aria-hidden="true" />
          <span>全品类跨资产画风体检</span>
        </div>
        <p className="text-[11px] leading-relaxed text-slate-400">
          抽样拼合当前项目的 5 大工坊产物，检查色调一致性、前景与背景对比度，并给出推荐 LUT 预设。
        </p>
        <GenerateButton
          label="启动跨资产风格巡检"
          estimatedCostUsd={auditEstUsd}
          apiKeyMissing={apiKeyMissing}
          submitting={isStartingAudit}
          job={auditJob}
          requestedLocks={['bundle:audit']}
          activeJobs={activeJobs}
          disabled={counts.total === 0}
          disabledReason={counts.total === 0 ? '请先在工坊中生成资产' : undefined}
          onClick={onStartAudit}
          onCancel={auditJob ? () => onCancelJob(auditJob.id) : undefined}
          fullWidth
          size="xs"
        />
      </section>

      {/* Asset Count Breakdown */}
      <section className="space-y-1.5 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3 text-[11px]">
        <div className="flex items-center gap-1.5 font-semibold text-slate-300">
          <Layers className="size-3.5 text-cyan-300" aria-hidden="true" />
          <span>工坊资产分布</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 pt-1 font-mono text-[10px] text-slate-300 tabular-nums">
          <div>角色：{counts.character}</div>
          <div>体模装备：{counts.modular}</div>
          <div>场景：{counts.scene}</div>
          <div>道具图标：{counts.prop}</div>
          <div>UI 组件：{counts.ui}</div>
          <div className="font-semibold text-teal-200">合计：{counts.total}</div>
        </div>
      </section>
    </div>
  )
}
