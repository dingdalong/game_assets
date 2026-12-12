import { useMemo } from 'react'
import {
  ArrowUpRight,
  PackageCheck,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  COLOR_GRADE_PRESETS,
  type AssetUpscaleTargetSize,
  type BundleOrphanCharacter,
  type ColorGradePresetId,
  type CrossAssetStyleAudit,
  type StylePack,
} from '@shared/types'
import { AuditBanner, adaptBundleCrossAssetAudit } from '@/components/AuditBanner'
import { GenerateButton } from '@/components/GenerateButton'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { AssetUpscaleCard, type BlockedDeleteInfo } from '../components/AssetUpscaleCard'
import {
  BUNDLE_WORKSHOP_LABELS,
  buildBundleUpscaleLockPath,
  type BundleAssetCounts,
  type BundleAssetItem,
  type BundleWorkshopCategory,
  type BundleWorkshopFilter,
} from '../bundleHelpers'

export interface AuditStepProps {
  activeStylePack: StylePack | null
  items: readonly BundleAssetItem[]
  orphanCharacters: readonly BundleOrphanCharacter[]
  counts: BundleAssetCounts
  workshopFilter: BundleWorkshopFilter
  onWorkshopFilterChange: (next: BundleWorkshopFilter) => void
  selectedAssetKey: string | null
  onSelectAssetKey: (key: string) => void
  manifestLoading: boolean
  onRefreshManifest: () => void
  onCleanupOrphans: () => Promise<void>
  cleaningOrphans: boolean
  bundleAudit: CrossAssetStyleAudit | null
  auditJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  isStartingAudit: boolean
  onStartAudit: () => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onApplyRecommendedPreset: (presetId: Exclude<ColorGradePresetId, 'custom'>) => void
  isPixelUpscaleRoute: boolean
  upscalingKeys: ReadonlySet<string>
  managingKey: string | null
  blockedDeleteMap: Readonly<Record<string, BlockedDeleteInfo>>
  onClearBlockedDelete: (key: string) => void
  onRenameAsset: (item: BundleAssetItem, nextName: string) => Promise<void>
  onRestorePreviousVersion: (item: BundleAssetItem) => Promise<void>
  onDeleteAsset: (item: BundleAssetItem, force?: boolean) => Promise<void>
  onStartUpscale: (item: BundleAssetItem, target: AssetUpscaleTargetSize) => Promise<void>
  onJumpToWorkshop: (
    workshop: BundleWorkshopCategory,
    assetId?: string | null,
    slot?: string | null,
    href?: string
  ) => void
  onGoToGrade: () => void
  apiKeyMissing: boolean
}

/**
 * Step ①: Cross-Asset Holistic Audit, Unified Registry Asset Manager & L-024 Upscaler.
 * Strictly uses `@container` breakpoints so 1440×900 3-column (~648px center column) never squeezes.
 */
export function AuditStep({
  activeStylePack,
  items,
  orphanCharacters,
  counts,
  workshopFilter,
  onWorkshopFilterChange,
  selectedAssetKey,
  onSelectAssetKey,
  manifestLoading,
  onRefreshManifest,
  onCleanupOrphans,
  cleaningOrphans,
  bundleAudit,
  auditJob,
  activeJobs,
  isStartingAudit,
  onStartAudit,
  onCancelJob,
  onApplyRecommendedPreset,
  isPixelUpscaleRoute,
  upscalingKeys,
  managingKey,
  blockedDeleteMap,
  onClearBlockedDelete,
  onRenameAsset,
  onRestorePreviousVersion,
  onDeleteAsset,
  onStartUpscale,
  onJumpToWorkshop,
  onGoToGrade,
  apiKeyMissing,
}: AuditStepProps) {
  const { estimateText } = useStudioPricing()
  const auditEstUsd = estimateText('bundle_audit', { imageCount: 1, expectedOutputTokens: 1400 })
  const adaptedAuditReport = useMemo(() => {
    if (!bundleAudit) return null
    return adaptBundleCrossAssetAudit(bundleAudit, (issue) => {
      onJumpToWorkshop(issue.workshop, issue.assetId, issue.slot)
    })
  }, [bundleAudit, onJumpToWorkshop])

  const visibleItems = useMemo(() => {
    if (workshopFilter === 'all') return items
    return items.filter((item) => item.workshop === workshopFilter)
  }, [items, workshopFilter])

  const workshopCards: readonly {
    mod: BundleWorkshopCategory
    label: string
    count: number
    accent: string
  }[] = [
    {
      mod: 'character',
      label: '角色工坊',
      count: counts.character,
      accent: 'text-cyan-300 border-cyan-500/30 bg-cyan-500/8',
    },
    {
      mod: 'modular',
      label: '体模与装备',
      count: counts.modular,
      accent: 'text-violet-300 border-violet-500/30 bg-violet-500/8',
    },
    {
      mod: 'scene',
      label: '场景工坊',
      count: counts.scene,
      accent: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/8',
    },
    {
      mod: 'prop',
      label: '道具与图标',
      count: counts.prop,
      accent: 'text-rose-300 border-rose-500/30 bg-rose-500/8',
    },
    {
      mod: 'ui',
      label: 'UI 组件',
      count: counts.ui,
      accent: 'text-sky-300 border-sky-500/30 bg-sky-500/8',
    },
  ]

  const recommendedPresetLabel = bundleAudit
    ? (COLOR_GRADE_PRESETS.find((p) => p.id === bundleAudit.recommendedPresetId)?.label ??
      bundleAudit.recommendedPresetId)
    : null

  return (
    <div className="@container min-w-0 space-y-4 p-4">
      {/* 1. Production Readiness Overview across 5 Workshops */}
      <section className="min-w-0 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
              <PackageCheck className="size-4 shrink-0 text-teal-300" aria-hidden="true" />
              <span className="truncate">
                全项目资产全景总控
                {activeStylePack ? ` · ${activeStylePack.name}` : ''}
              </span>
              <span className="shrink-0 rounded-full border border-teal-500/35 bg-teal-500/12 px-2 py-0.5 text-[10px] font-medium text-teal-200">
                共 {counts.total} 项注册资产
              </span>
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              统一盘点 5 大工坊全部持久化资产，支持血缘删除保护、无损版本指针撤回（含角色定妆图）、跨工坊深链接直达与 L-024 门控原生超分。
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRefreshManifest}
              disabled={manifestLoading}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw
                className={`size-3.5 ${manifestLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>刷新清单</span>
            </button>
            <button
              type="button"
              onClick={onGoToGrade}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3 py-1.5 text-xs font-semibold text-teal-200 transition-colors hover:bg-teal-500/25"
            >
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              <span>下一步：调色试玩 →</span>
            </button>
          </div>
        </div>

        {/* Orphan Empty Character Drafts Cleanup Banner */}
        {orphanCharacters.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs">
            <div className="flex min-w-0 items-start gap-2">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-300" aria-hidden="true" />
              <div className="min-w-0">
                <div className="font-semibold text-amber-100">
                  发现 {orphanCharacters.length} 个未生成定妆图的空壳角色草稿
                </div>
                <div className="mt-0.5 break-words text-[11px] text-amber-200/80">
                  {orphanCharacters.map((o) => `${o.name} (${o.id})`).join('、')}
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={cleaningOrphans}
              onClick={() => void onCleanupOrphans()}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              <span>{cleaningOrphans ? '清理中…' : '一键清理空壳草稿'}</span>
            </button>
          </div>
        )}

        <div className="mt-3.5 grid grid-cols-2 gap-2.5 @[520px]:grid-cols-3 @[760px]:grid-cols-5">
          {workshopCards.map((card) => (
            <button
              key={card.mod}
              type="button"
              onClick={() => onJumpToWorkshop(card.mod)}
              className={`group flex min-w-0 cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-colors hover:brightness-110 ${card.accent}`}
            >
              <div className="min-w-0">
                <div className="truncate text-[11px] font-medium text-slate-300">{card.label}</div>
                <div className="mt-0.5 font-mono text-lg font-bold tabular-nums">{card.count}</div>
              </div>
              <ArrowUpRight className="size-4 shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100" />
            </button>
          ))}
        </div>
      </section>

      {/* 2. Cross-Asset Style Audit (Unified AuditBanner + Contact Sheet + Recommended LUT) */}
      <section className="min-w-0 space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <ScanSearch className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
              <span>跨资产画风与对比度全景巡检</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              自动拼合 5 大品类真实样本至同屏中立灰底板，统一评估角色、场景退让、道具与 UI 的世界观协调度并推荐 LUT。
            </p>
          </div>

          <GenerateButton
            label={bundleAudit ? '重新执行跨资产巡检' : '启动跨资产画风巡检'}
            estimatedCostUsd={auditEstUsd}
            apiKeyMissing={apiKeyMissing}
            submitting={isStartingAudit}
            job={auditJob}
            requestedLocks={['bundle:audit']}
            activeJobs={activeJobs}
            disabled={counts.total === 0}
            disabledReason={counts.total === 0 ? '请先在任意工坊生成至少 1 件资产' : undefined}
            onClick={onStartAudit}
            onCancel={auditJob ? () => onCancelJob(auditJob.id) : undefined}
            size="xs"
          />
        </div>

        <AuditBanner
          report={adaptedAuditReport}
          title="整包跨资产风格体检"
          emptyText="尚未执行跨资产画风巡检，点击上方「启动跨资产画风巡检」发起后台巡检。"
          apiKeyMissing={apiKeyMissing}
          extraActions={
            bundleAudit && recommendedPresetLabel ? (
              <button
                type="button"
                onClick={() => onApplyRecommendedPreset(bundleAudit.recommendedPresetId)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-teal-400 px-2.5 py-1 text-[11px] font-bold text-slate-950 transition-colors hover:bg-teal-300"
              >
                <Wand2 className="size-3 shrink-0" aria-hidden="true" />
                <span>应用推荐 LUT「{recommendedPresetLabel}」</span>
              </button>
            ) : undefined
          }
        />

        {/* Contact Sheet Preview when available */}
        {bundleAudit && (bundleAudit.contactSheetUrl || bundleAudit.contactSheetDataUrl) && (
          <div className="rounded-lg border border-slate-800 bg-[#0D111A] p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>跨品类同屏巡检拼板（中立灰底）</span>
              <span className="font-mono tabular-nums">{bundleAudit.assetCount} 项样本</span>
            </div>
            <img
              src={bundleAudit.contactSheetUrl || bundleAudit.contactSheetDataUrl}
              alt="全品类跨资产巡检拼板"
              className="max-h-72 w-full rounded-md border border-slate-800 object-contain"
            />
          </div>
        )}
      </section>

      {/* 3. Unified Registry Asset Matrix & L-024 Upscaler */}
      <section className="@container min-w-0 space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-bold text-white">
              <Sparkles className="size-4 shrink-0 text-cyan-300" aria-hidden="true" />
              <span>全工坊资产管理与原生超分（2K / 4K / 8K）</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {isPixelUpscaleRoute
                ? '当前风格为像素路线：锁定本地 2× / 4× 最近邻整数倍无损放大（$0），防止 AI 糊化硬边缘。'
                : '支持 Nano Banana 3 原生 2K / 4K / 8K 后台超分（严守 L-024：8K 需源图长边 ≥ 1200px），每次超分自动保存新版本，可一键撤回。'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1">
            {(
              [
                { id: 'all', label: `全部 (${counts.total})` },
                { id: 'character', label: `${BUNDLE_WORKSHOP_LABELS.character} (${counts.character})` },
                { id: 'modular', label: `${BUNDLE_WORKSHOP_LABELS.modular} (${counts.modular})` },
                { id: 'scene', label: `${BUNDLE_WORKSHOP_LABELS.scene} (${counts.scene})` },
                { id: 'prop', label: `${BUNDLE_WORKSHOP_LABELS.prop} (${counts.prop})` },
                { id: 'ui', label: `${BUNDLE_WORKSHOP_LABELS.ui} (${counts.ui})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-pressed={workshopFilter === tab.id}
                onClick={() => onWorkshopFilterChange(tab.id)}
                className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  workshopFilter === tab.id
                    ? 'bg-teal-500/20 text-teal-200 ring-1 ring-teal-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {visibleItems.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/60 py-10 text-center text-xs text-slate-500">
            当前筛选分类下暂无本地持久化资产。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 @[540px]:grid-cols-2 @[880px]:grid-cols-3 @[1180px]:grid-cols-4">
            {visibleItems.map((item) => {
              const lockPath = buildBundleUpscaleLockPath(item.ref, item.subKind)
              const hasRunningUpscaleJob =
                upscalingKeys.has(item.key) ||
                activeJobs.some(
                  (j) =>
                    j.state === 'running' &&
                    j.kind === 'bundle.upscale' &&
                    j.locks.some((l) => l === lockPath || l === `${item.ref.kind}:${item.ref.id}`)
                )

              return (
                <AssetUpscaleCard
                  key={item.key}
                  item={item}
                  selected={selectedAssetKey === item.key}
                  isPixelUpscaleRoute={isPixelUpscaleRoute}
                  isUpscalingThis={hasRunningUpscaleJob}
                  isManagingThis={managingKey === item.key}
                  blockedDelete={blockedDeleteMap[item.key] ?? null}
                  apiKeyMissing={apiKeyMissing}
                  onSelect={() => onSelectAssetKey(item.key)}
                  onJumpToWorkshop={() =>
                    onJumpToWorkshop(item.workshop, item.ref.id, item.ref.slot, item.href)
                  }
                  onRename={(nextName) => onRenameAsset(item, nextName)}
                  onRestorePrevious={() => onRestorePreviousVersion(item)}
                  onDelete={(force) => onDeleteAsset(item, force)}
                  onClearBlockedDelete={() => onClearBlockedDelete(item.key)}
                  onStartUpscale={(target) => onStartUpscale(item, target)}
                />
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
