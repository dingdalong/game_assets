import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Anchor,
  ChevronDown,
  ChevronUp,
  Expand,
  FlaskConical,
  Loader2,
  Lock,
  RefreshCw,
  Settings,
  Wand2,
  XCircle,
} from 'lucide-react'
import {
  estimateImageUnitUsd,
  estimateTextCallFallbackUsd,
  formatUsdApprox,
  type StyleBenchmarkCsdScore,
  type StyleBenchmarkMode,
  type StyleBenchmarkSlot,
  type StylePack,
} from '@shared/types'
import type { JobItemState, JobRecord } from '@shared/jobs'
import {
  adaptStyleBenchmarkAudit,
  AuditBanner,
  type UnifiedAuditReport,
} from '@/components/AuditBanner'
import { GenerateButton } from '@/components/GenerateButton'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { cn } from '@/lib/utils'
import {
  computeRetinaPhysicalCssPx,
  isPixelBenchmarkSlot,
  STYLE_BENCHMARK_SLOTS,
  type BenchmarkSlotUiMeta,
} from '../styleHelpers'

export interface BenchmarkSlotJobStatus {
  state: JobItemState
  error?: string
  progressMessage?: string
  jobId?: string
}

export interface BenchmarkStepProps {
  pack: StylePack
  versionsBySlot: Readonly<Record<string, readonly VersionPanelEntry[]>>
  activeVersionIdBySlot: Readonly<Record<string, string | undefined>>
  slotJobStates: Partial<Record<StyleBenchmarkSlot, BenchmarkSlotJobStatus>>
  apiKeyMissing: boolean
  isStyleLocked?: boolean
  csdEnabled: boolean
  benchmarkJob: JobRecord | null
  refineJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onRunBenchmark: (params: {
    mode?: StyleBenchmarkMode
    slots?: StyleBenchmarkSlot[]
    customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
    reuseExistingNeutral?: boolean
  }) => Promise<void>
  onRefineStyle: (instruction: string) => Promise<boolean>
  onUnlockPack?: () => void | Promise<void>
  onAddBlacklistTag: (tag: string) => void
  onActivateVersion: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion: (entry: VersionPanelEntry, nextStarred: boolean) => Promise<void>
  onDeleteVersion: (entry: VersionPanelEntry) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onOpenSettings: () => void
}

interface LightboxState {
  meta: BenchmarkSlotUiMeta
  imageUrl: string
  prompt: string
  isInherited: boolean
}

export function BenchmarkStep({
  pack,
  versionsBySlot,
  activeVersionIdBySlot,
  slotJobStates,
  apiKeyMissing,
  isStyleLocked = false,
  csdEnabled,
  benchmarkJob,
  refineJob,
  activeJobs,
  onRunBenchmark,
  onRefineStyle,
  onUnlockPack,
  onAddBlacklistTag,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onCancelJob,
  onOpenSettings,
}: BenchmarkStepProps) {
  const [benchmarkMode, setBenchmarkMode] = useState<StyleBenchmarkMode>('full_7_panel')
  const [customPromptOpen, setCustomPromptOpen] = useState(false)
  const [customPrompts, setCustomPrompts] = useState<Partial<Record<StyleBenchmarkSlot, string>>>({})
  const [refineInput, setRefineInput] = useState('')
  const [submittingBatch, setSubmittingBatch] = useState(false)
  const [submittingSlot, setSubmittingSlot] = useState<StyleBenchmarkSlot | null>(null)
  const [submittingRefine, setSubmittingRefine] = useState(false)
  const [pixelCrispPreview, setPixelCrispPreview] = useState(pack.techSpecs.artRoute === 'pixel')
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)
  const [lightboxNaturalSize, setLightboxNaturalSize] = useState<{ w: number; h: number } | null>(
    null
  )
  const [lightboxRetina1to1, setLightboxRetina1to1] = useState(false)

  useEffect(() => {
    setPixelCrispPreview(pack.techSpecs.artRoute === 'pixel')
  }, [pack.techSpecs.artRoute])

  const { estimateImage, estimateText } = useStudioPricing()
  const hasNeutralAnchor = Boolean(pack.benchmarks.neutral_char?.imageUrl)
  const unit1k = estimateImage('1K', 'style_benchmark')
  const audit7EstUsd = estimateText('style_benchmark_audit', {
    imageCount: 7,
    expectedOutputTokens: 900,
  })
  const audit2EstUsd = estimateText('style_benchmark_audit', {
    imageCount: 2,
    expectedOutputTokens: 900,
  })
  const refineEstUsd = estimateText('style_refine', { expectedOutputTokens: 1200 })
  const canReuseNeutralFor7Panel = benchmarkMode === 'full_7_panel' && hasNeutralAnchor
  const benchmarkImageCount =
    benchmarkMode === 'character_pair' ? 2 : canReuseNeutralFor7Panel ? 6 : 7
  const estimatedBatchCostUsd =
    benchmarkImageCount * unit1k +
    (benchmarkMode === 'character_pair' ? audit2EstUsd : audit7EstUsd)

  const csdBySlot = useMemo(() => {
    const map = new Map<StyleBenchmarkSlot, StyleBenchmarkCsdScore>()
    for (const s of pack.lastAudit?.csdScores ?? []) {
      map.set(s.slot, s)
    }
    return map
  }, [pack.lastAudit?.csdScores])

  const hasActiveStyleMutationJob = useMemo(() => {
    if (benchmarkJob || refineJob) return true
    const lockPrefix = `style:${pack.id}`
    return activeJobs.some(
      (j) =>
        j.state === 'running' &&
        j.kind !== 'style.pitch' &&
        j.locks.some((l) => l === lockPrefix || l.startsWith(`${lockPrefix}/`))
    )
  }, [benchmarkJob, refineJob, activeJobs, pack.id])

  const auditReport = useMemo<UnifiedAuditReport | null>(() => {
    if (!pack.lastAudit) return null
    // Suppress duplicate CSD error inside AuditBanner since BenchmarkStep renders a dedicated CSD alert bar when enabled
    const base = adaptStyleBenchmarkAudit(pack.lastAudit, { includeCsdError: false })
    const disableFix = isStyleLocked || hasActiveStyleMutationJob
    return {
      ...base,
      issues: base.issues.map((iss) => ({
        ...iss,
        fixLabel: disableFix ? undefined : '拉黑防抄',
        onFix: disableFix ? undefined : () => onAddBlacklistTag(iss.message),
      })),
    }
  }, [pack.lastAudit, isStyleLocked, hasActiveStyleMutationJob, onAddBlacklistTag])

  const modeSlots: readonly StyleBenchmarkSlot[] =
    benchmarkMode === 'character_pair'
      ? ['neutral_char', 'contrast_char']
      : STYLE_BENCHMARK_SLOTS.map((m) => m.slot)

  const handleRunBatch = async () => {
    if (apiKeyMissing) return
    setSubmittingBatch(true)
    try {
      await onRunBenchmark({
        mode: benchmarkMode,
        customPrompts,
        reuseExistingNeutral: canReuseNeutralFor7Panel,
      })
    } finally {
      setSubmittingBatch(false)
    }
  }

  const handleRunSingleSlot = async (slot: StyleBenchmarkSlot) => {
    if (apiKeyMissing) return
    setSubmittingSlot(slot)
    try {
      await onRunBenchmark({
        slots: [slot],
        customPrompts,
        reuseExistingNeutral: slot !== 'neutral_char' && hasNeutralAnchor,
      })
    } finally {
      setSubmittingSlot(null)
    }
  }

  const handleSubmitRefine = async () => {
    const trimmed = refineInput.trim()
    if (!trimmed || apiKeyMissing || isStyleLocked) return
    setSubmittingRefine(true)
    try {
      const ok = await onRefineStyle(trimmed)
      if (ok) setRefineInput('')
    } finally {
      setSubmittingRefine(false)
    }
  }

  const styleBenchmarksLock = `style:${pack.id}/benchmarks`
  const hasAnyBenchmark = STYLE_BENCHMARK_SLOTS.some((m) =>
    Boolean(pack.benchmarks[m.slot]?.imageUrl)
  )

  return (
    <div className="space-y-4 p-4">
      {isStyleLocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/25 px-4 py-2.5 text-xs text-amber-100">
          <div className="flex min-w-0 items-center gap-2">
            <Lock className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              该风格包已锁定为正式基准，无法重跑样板或切换样板版本以防下游画风漂移；如需调整请先解锁。
            </span>
          </div>
          {onUnlockPack && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={Boolean(benchmarkJob)}
              onClick={() => void onUnlockPack()}
              className="shrink-0 border-amber-400/50 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25"
            >
              解锁继续微调
            </Button>
          )}
        </div>
      )}

      {/* Top Benchmark Mode & Trigger Bar */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-[220px] flex-1">
            <h2 className="text-sm font-semibold text-white">
              第 3 步 · 7 槽全品类样板与防抄体检
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              覆盖立绘、游戏内小人（中立+反差防抄）、场景地砖、场景道具、背包/技能图标与 UI 边框。
              <strong className="text-slate-200">
                每个样板槽的当前激活版本，会直接作为对应下游工坊的画风样板图生效
              </strong>
              （切换历史版本即刻切换样板，无需额外确认）。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="试样验证模式"
              className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
            >
              <button
                type="button"
                aria-pressed={benchmarkMode === 'full_7_panel'}
                onClick={() => setBenchmarkMode('full_7_panel')}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
                  benchmarkMode === 'full_7_panel'
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                7 槽全品类 (
                {hasNeutralAnchor
                  ? `补6张 · ${formatUsdApprox(6 * unit1k + audit7EstUsd)}`
                  : `7张 · ${formatUsdApprox(7 * unit1k + audit7EstUsd)}`}
                )
              </button>
              <button
                type="button"
                aria-pressed={benchmarkMode === 'character_pair'}
                onClick={() => setBenchmarkMode('character_pair')}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
                  benchmarkMode === 'character_pair'
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                双角色防抄快测 (2张 · {formatUsdApprox(2 * unit1k + audit2EstUsd)})
              </button>
            </div>

            <GenerateButton
              label={hasNeutralAnchor ? '重新生成试样并体检' : '生成试样并体检'}
              icon={<FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />}
              estimatedCostUsd={estimatedBatchCostUsd}
              apiKeyMissing={apiKeyMissing}
              submitting={submittingBatch}
              disabled={isStyleLocked}
              disabledReason={isStyleLocked ? '该风格包已锁定，请先点击「解锁继续微调」' : undefined}
              job={benchmarkJob}
              requestedLocks={[styleBenchmarksLock]}
              activeJobs={activeJobs}
              onClick={handleRunBatch}
              onCancel={benchmarkJob ? () => onCancelJob(benchmarkJob.id) : undefined}
              variant="primary"
              size="sm"
            />
          </div>
        </div>

        {/* Custom Prompts Collapsible */}
        <button
          type="button"
          aria-expanded={customPromptOpen}
          onClick={() => setCustomPromptOpen((v) => !v)}
          className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-200"
        >
          {customPromptOpen ? (
            <ChevronUp className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-3.5" aria-hidden="true" />
          )}
          <span>自定义各槽测试主体（选填 · 默认已内置 7 槽标准检验主体）</span>
        </button>

        {customPromptOpen && (
          <div className="grid grid-cols-1 gap-2.5 border-t border-slate-800/80 pt-3 md:grid-cols-2">
            {modeSlots.map((slot) => {
              const meta = STYLE_BENCHMARK_SLOTS.find((m) => m.slot === slot)!
              return (
                <div key={slot} className="space-y-1">
                  <label htmlFor={`bench-prompt-${slot}`} className="text-[11px] text-slate-300">
                    {meta.promptLabel}
                  </label>
                  <input
                    id={`bench-prompt-${slot}`}
                    type="text"
                    value={customPrompts[slot] || ''}
                    onChange={(e) =>
                      setCustomPrompts((prev) => ({ ...prev, [slot]: e.target.value }))
                    }
                    placeholder={meta.placeholder}
                    className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
                  />
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Unified AuditBanner (adaptStyleBenchmarkAudit + one-click ban leaked element) */}
      <AuditBanner
        report={auditReport}
        title="AI 风格一致性与防抄自动体检"
        emptyText="生成试样后将自动执行风格一致性与防抄纯净度体检"
        hideWhenEmpty={!hasAnyBenchmark}
        apiKeyMissing={apiKeyMissing}
      />

      {/* Explicit CSD Error Bar when CSD enabled & failed */}
      {csdEnabled && pack.lastAudit?.csdError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-950/25 px-4 py-2 text-xs text-rose-100"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-rose-400" aria-hidden="true" />
            <span className="truncate">
              CSD 画风相似度打分失败：{pack.lastAudit.csdError}
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onOpenSettings}
            className="shrink-0 border-rose-400/45 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25"
          >
            <Settings className="size-3" aria-hidden="true" />
            <span>检查模型</span>
          </Button>
        </div>
      )}

      {/* 7-Slot Benchmark Gallery */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              7 槽样板同框验收（单槽可独立重跑与切换版本）
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              带锚图标的 6 个品类槽当前激活图会自动喂给下游工坊（道具工坊按类型自动选「场景道具」或「图标」）；「反差防抄」仅用于检测是否抄参考图。
            </p>
          </div>
          {pack.techSpecs.artRoute === 'pixel' && (
            <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={pixelCrispPreview}
                onChange={(e) => setPixelCrispPreview(e.target.checked)}
                className="cursor-pointer accent-cyan-400"
              />
              <span>
                像素锐利插值
                {pack.techSpecs.portraitRoute === 'hd_illustration' ? '（高清立绘除外）' : ''}
              </span>
            </label>
          )}
        </div>

        <div className="@container">
          <div className="grid grid-cols-1 gap-3 @md:grid-cols-2 @3xl:grid-cols-3">
          {STYLE_BENCHMARK_SLOTS.map((meta) => {
            const sample = pack.benchmarks[meta.slot]
            const isInherited = Boolean(pack.inheritedBenchmarkSlots?.includes(meta.slot))
            const slotKey = `benchmark:${meta.slot}`
            const slotVersions = versionsBySlot[slotKey] ?? []
            const activeVersionId = activeVersionIdBySlot[slotKey] ?? null
            const itemJob = slotJobStates[meta.slot]
            const isSlotRunning = itemJob?.state === 'running'
            const isSlotFailed = itemJob?.state === 'failed'
            const slotLockPath = `style:${pack.id}/benchmarks/${meta.slot}`
            const slotCsd = csdBySlot.get(meta.slot)
            const shouldCrisp = pixelCrispPreview && isPixelBenchmarkSlot(pack, meta.slot)

            return (
              <div
                key={meta.slot}
                className={cn(
                  'flex flex-col overflow-hidden rounded-lg border bg-[#0D111A] transition-colors',
                  isSlotRunning
                    ? 'border-cyan-400/55 ring-1 ring-cyan-400/20'
                    : isSlotFailed
                      ? 'border-rose-500/45'
                      : 'border-slate-800'
                )}
              >
                {/* Slot Header */}
                <div className="flex items-center justify-between gap-1.5 border-b border-slate-800/80 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {meta.isDownstreamAnchor && (
                      <Anchor
                        className="size-3 shrink-0 text-cyan-300"
                        aria-label="下游工坊激活样板槽"
                      />
                    )}
                    <span className="truncate text-xs font-semibold text-slate-100">
                      {sample?.labelZh || meta.labelZh}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {isInherited && (
                      <span className="rounded border border-violet-500/35 bg-violet-500/15 px-1.5 py-0.5 text-[9px] font-medium text-violet-200">
                        继承父风格
                      </span>
                    )}
                    <span
                      className={cn(
                        'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                        meta.badgeCls
                      )}
                    >
                      {meta.badge}
                    </span>
                  </div>
                </div>

                {/* Preview Canvas */}
                <div className="group relative flex aspect-square items-center justify-center overflow-hidden p-3 pixel-checker">
                  {sample?.imageUrl ? (
                    <>
                      <img
                        src={sample.imageUrl}
                        alt={sample.labelZh || meta.labelZh}
                        loading="lazy"
                        className={cn(
                          'max-h-full max-w-full object-contain',
                          shouldCrisp && 'pixel-crisp'
                        )}
                      />

                      {/* Per-slot CSD similarity pill */}
                      {csdEnabled && slotCsd && slotCsd.status !== 'disabled' && (
                        <div className="absolute top-2 left-2">
                          {slotCsd.status === 'scored' && typeof slotCsd.score === 'number' ? (
                            <span
                              className="inline-flex items-center rounded border border-violet-500/45 bg-slate-950/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-violet-200 backdrop-blur-xs tabular-nums"
                              title={`对比 ${slotCsd.refCount ?? 0} 张同品类参考图计算的本地 CSD 相似度`}
                            >
                              CSD {slotCsd.score}
                            </span>
                          ) : slotCsd.status === 'no_category_refs' ? (
                            <span className="inline-flex items-center rounded border border-slate-700/80 bg-slate-950/80 px-1.5 py-0.5 text-[10px] text-slate-400 backdrop-blur-xs">
                              无同品类参考图
                            </span>
                          ) : slotCsd.status === 'failed' ? (
                            <span
                              className="inline-flex items-center gap-1 rounded border border-rose-500/50 bg-rose-950/90 px-1.5 py-0.5 text-[10px] text-rose-200"
                              title={slotCsd.error || 'CSD 打分失败'}
                            >
                              <XCircle className="size-2.5" aria-hidden="true" />
                              <span>CSD 失败</span>
                            </span>
                          ) : null}
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setLightboxNaturalSize(null)
                          setLightboxRetina1to1(false)
                          setLightbox({
                            meta,
                            imageUrl: sample.imageUrl!,
                            prompt: sample.prompt,
                            isInherited,
                          })
                        }}
                        aria-label={`放大检视 ${meta.labelZh}`}
                        title="高分屏大图 / 1:1 物理像素检视"
                        className="absolute right-2 bottom-2 inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-slate-950/85 px-2 py-1 text-[10px] font-medium text-slate-200 opacity-0 backdrop-blur-xs transition-opacity hover:border-cyan-400/60 hover:text-cyan-200 focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <Expand className="size-3" aria-hidden="true" />
                        <span>大图检视</span>
                      </button>
                    </>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-1.5 px-4 text-center">
                      <FlaskConical className="size-6 text-slate-600" aria-hidden="true" />
                      <span className="text-[11px] font-medium text-slate-400">尚未生成</span>
                      <span className="line-clamp-2 text-[10px] text-slate-500">
                        {meta.placeholder}
                      </span>
                    </div>
                  )}

                  {/* Live Slot Job Overlay */}
                  {isSlotRunning && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-slate-950/75 px-3 text-center backdrop-blur-[1px]">
                      <Loader2 className="size-5 animate-spin text-cyan-300" aria-hidden="true" />
                      <span className="text-[11px] font-semibold text-cyan-100">
                        {itemJob.progressMessage || `正在生成「${meta.shortLabel}」…`}
                      </span>
                    </div>
                  )}

                  {isSlotFailed && !isSlotRunning && (
                    <div className="absolute inset-x-2 bottom-2 flex items-center gap-1.5 rounded-md border border-rose-500/45 bg-rose-950/90 px-2 py-1 text-[10px] text-rose-200">
                      <AlertTriangle className="size-3 shrink-0 text-rose-300" aria-hidden="true" />
                      <span className="truncate">{itemJob.error || '该槽位生成失败，可点击重跑'}</span>
                    </div>
                  )}
                </div>

                {/* Seamless 2x2 Tile Preview for scene_tile */}
                {meta.slot === 'scene_tile' && sample?.imageUrl && (
                  <div className="border-t border-slate-800/80 px-3 py-1.5 text-[10px] text-slate-400">
                    <span>2×2 无缝平铺验收：</span>
                    <div
                      className={cn(
                        'mt-1 h-14 w-full rounded border border-slate-800',
                        shouldCrisp && 'pixel-crisp'
                      )}
                      style={{
                        backgroundImage: `url(${sample.imageUrl})`,
                        backgroundSize: '50% 100%',
                        backgroundRepeat: 'repeat',
                      }}
                    />
                  </div>
                )}

                {/* Small-size 32px & 64px readability strip for icon_item */}
                {meta.slot === 'icon_item' && sample?.imageUrl && (
                  <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 px-3 py-1.5 text-[10px] text-slate-400">
                    <span>小尺寸可读性预览：</span>
                    <div className="flex items-center gap-2">
                      <img
                        src={sample.imageUrl}
                        alt="图标 48px 预览"
                        width={40}
                        height={40}
                        className={cn(
                          'size-10 rounded border border-slate-800 object-contain pixel-checker-sm p-0.5',
                          shouldCrisp && 'pixel-crisp'
                        )}
                      />
                      <img
                        src={sample.imageUrl}
                        alt="图标 28px 预览"
                        width={28}
                        height={28}
                        className={cn(
                          'size-7 rounded border border-slate-800 object-contain pixel-checker-sm p-0.5',
                          shouldCrisp && 'pixel-crisp'
                        )}
                      />
                    </div>
                  </div>
                )}

                {/* Slot Footer: Version Picker + Single-Slot Re-run */}
                <div className="mt-auto flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-800/80 bg-[#0A0E17] px-2.5 py-2">
                  {slotVersions.length > 0 ? (
                    <VersionQuickPopover
                      entries={slotVersions}
                      activeVersionId={activeVersionId}
                      triggerLabel="版本"
                      panelTitle={`${meta.labelZh} · 切换即生效`}
                      compact
                      disabled={isStyleLocked || Boolean(benchmarkJob)}
                      onActivate={onActivateVersion}
                      onToggleStar={onToggleStarVersion}
                      onDelete={onDeleteVersion}
                    />
                  ) : (
                    <span className="text-[10px] text-slate-500">
                      {isInherited ? '继承父版本' : '0 版本'}
                    </span>
                  )}

                  <GenerateButton
                    label={sample?.imageUrl ? '单槽重跑' : '生成此槽'}
                    icon={<RefreshCw className="size-3 shrink-0" aria-hidden="true" />}
                    estimatedCostUsd={unit1k}
                    apiKeyMissing={apiKeyMissing}
                    submitting={submittingSlot === meta.slot}
                    running={isSlotRunning}
                    progressText="生成中…"
                    disabled={isStyleLocked}
                    disabledReason={isStyleLocked ? '该风格包已锁定，请先解锁' : undefined}
                    requestedLocks={[slotLockPath]}
                    activeJobs={activeJobs}
                    onClick={() => handleRunSingleSlot(meta.slot)}
                    onCancel={
                      itemJob?.jobId ?? benchmarkJob?.id
                        ? () => onCancelJob((itemJob?.jobId ?? benchmarkJob?.id)!)
                        : undefined
                    }
                    variant="outline"
                    size="xs"
                  />
                </div>
              </div>
            )
          })}
          </div>
        </div>

        {/* Quick Natural-Language Style Refinement Bar */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
          <input
            type="text"
            disabled={isStyleLocked}
            value={refineInput}
            onChange={(e) => setRefineInput(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.nativeEvent.isComposing &&
                refineInput.trim() &&
                !apiKeyMissing &&
                !isStyleLocked
              ) {
                e.preventDefault()
                void handleSubmitRefine()
              }
            }}
            placeholder="觉得描边太粗、太亮或偏写实？输入一句话让 AI 微调未锁定风格标签（改完再单槽重跑）"
            aria-label="试样后快捷微调风格标签"
            className="min-w-[240px] flex-1 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <GenerateButton
            label="AI 微调标签"
            icon={<Wand2 className="size-3.5 shrink-0" aria-hidden="true" />}
            estimatedCostUsd={refineEstUsd}
            apiKeyMissing={apiKeyMissing}
            submitting={submittingRefine}
            job={refineJob}
            requestedLocks={[`style:${pack.id}`]}
            activeJobs={activeJobs}
            disabled={isStyleLocked || !refineInput.trim()}
            disabledReason={
              isStyleLocked
                ? '该风格包已锁定，请先点击「解锁继续微调」'
                : !refineInput.trim()
                  ? '请先输入微调指令'
                  : undefined
            }
            onClick={handleSubmitRefine}
            onCancel={refineJob ? () => onCancelJob(refineJob.id) : undefined}
            variant="secondary"
            size="sm"
          />
        </div>
      </section>

      {/* High-DPI Retina Inspection Lightbox */}
      <Dialog open={lightbox !== null} onOpenChange={(open) => !open && setLightbox(null)}>
        <DialogContent className="flex max-h-[90dvh] flex-col gap-3 border-slate-800 bg-[#0E131E] text-slate-100 sm:max-w-3xl">
          <DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
              <div>
                <DialogTitle className="text-sm text-white">
                  {lightbox?.meta.labelZh} · 高分屏检视
                </DialogTitle>
                <DialogDescription className="mt-0.5 text-[11px] text-slate-400">
                  {lightboxNaturalSize
                    ? `原图物理像素 ${lightboxNaturalSize.w}×${lightboxNaturalSize.h}px · 当前屏幕 DPR ${
                        typeof window !== 'undefined' ? window.devicePixelRatio : 1
                      }×`
                    : '加载物理尺寸中…'}
                </DialogDescription>
              </div>
              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-800 bg-[#0A0E17] px-2 py-1 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={lightboxRetina1to1}
                    onChange={(e) => setLightboxRetina1to1(e.target.checked)}
                    className="cursor-pointer accent-cyan-400"
                  />
                  <span>1:1 物理像素实寸</span>
                </label>
                {lightbox && isPixelBenchmarkSlot(pack, lightbox.meta.slot) && (
                  <label className="flex cursor-pointer items-center gap-1.5 rounded border border-slate-800 bg-[#0A0E17] px-2 py-1 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={pixelCrispPreview}
                      onChange={(e) => setPixelCrispPreview(e.target.checked)}
                      className="cursor-pointer accent-cyan-400"
                    />
                    <span>pixel-crisp</span>
                  </label>
                )}
              </div>
            </div>
          </DialogHeader>

          {lightbox && (
            <div className="studio-scroll flex min-h-[320px] flex-1 items-center justify-center overflow-auto rounded-lg border border-slate-800 p-4 pixel-checker">
              <img
                src={lightbox.imageUrl}
                alt={lightbox.meta.labelZh}
                onLoad={(e) => {
                  setLightboxNaturalSize({
                    w: e.currentTarget.naturalWidth,
                    h: e.currentTarget.naturalHeight,
                  })
                }}
                style={
                  lightboxRetina1to1 && lightboxNaturalSize
                    ? {
                        width: computeRetinaPhysicalCssPx(lightboxNaturalSize.w),
                        height: computeRetinaPhysicalCssPx(lightboxNaturalSize.h),
                      }
                    : undefined
                }
                className={cn(
                  !lightboxRetina1to1 && 'max-h-[62dvh] max-w-full object-contain',
                  pixelCrispPreview && isPixelBenchmarkSlot(pack, lightbox.meta.slot) && 'pixel-crisp'
                )}
              />
            </div>
          )}

          {lightbox?.prompt && (
            <p className="rounded-md border border-slate-800/80 bg-[#0A0E17] px-3 py-2 text-[11px] leading-relaxed text-slate-400">
              <span className="font-semibold text-slate-300">试样提示词：</span>
              {lightbox.prompt}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
