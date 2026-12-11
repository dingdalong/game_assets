import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Expand,
  FlaskConical,
  Loader2,
  RefreshCw,
  Wand2,
} from 'lucide-react'
import {
  estimateImageUnitUsd,
  formatUsdApprox,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import {
  computeRetinaPhysicalCssPx,
  STYLE_BENCHMARK_SLOTS,
  type BenchmarkSlotMeta,
} from '../styleHelpers'

export interface BenchmarkSlotJobStatus {
  state: JobItemState
  error?: string
  progressMessage?: string
}

export interface BenchmarkStepProps {
  pack: StylePack
  versionsBySlot: Readonly<Record<string, readonly VersionPanelEntry[]>>
  activeVersionIdBySlot: Readonly<Record<string, string | undefined>>
  slotJobStates: Partial<Record<StyleBenchmarkSlot, BenchmarkSlotJobStatus>>
  demoMode: boolean
  benchmarkJob: JobRecord | null
  refineJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onRunBenchmark: (params: {
    mode?: StyleBenchmarkMode
    slots?: StyleBenchmarkSlot[]
    customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
    reuseExistingNeutral?: boolean
  }) => Promise<void>
  onRefineStyle: (instruction: string) => Promise<void>
  onAddBlacklistTag: (tag: string) => void
  onActivateVersion: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion: (entry: VersionPanelEntry, nextStarred: boolean) => Promise<void>
  onDeleteVersion: (entry: VersionPanelEntry) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
}

interface LightboxState {
  meta: BenchmarkSlotMeta
  imageUrl: string
  prompt: string
  isInherited: boolean
}

export function BenchmarkStep({
  pack,
  versionsBySlot,
  activeVersionIdBySlot,
  slotJobStates,
  demoMode,
  benchmarkJob,
  refineJob,
  activeJobs,
  onRunBenchmark,
  onRefineStyle,
  onAddBlacklistTag,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onCancelJob,
}: BenchmarkStepProps) {
  const [benchmarkMode, setBenchmarkMode] = useState<StyleBenchmarkMode>('character_pair')
  const [customPromptOpen, setCustomPromptOpen] = useState(false)
  const [customPrompts, setCustomPrompts] = useState<Partial<Record<StyleBenchmarkSlot, string>>>({})
  const [refineInput, setRefineInput] = useState('')
  const [submittingBatch, setSubmittingBatch] = useState(false)
  const [submittingSlot, setSubmittingSlot] = useState<StyleBenchmarkSlot | null>(null)
  const [submittingRefine, setSubmittingRefine] = useState(false)
  const [pixelCrispPreview, setPixelCrispPreview] = useState(pack.fusion.artRoute === 'pixel')
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)
  const [lightboxNaturalSize, setLightboxNaturalSize] = useState<{ w: number; h: number } | null>(
    null
  )
  const [lightboxRetina1to1, setLightboxRetina1to1] = useState(false)

  useEffect(() => {
    setPixelCrispPreview(pack.fusion.artRoute === 'pixel')
  }, [pack.fusion.artRoute])

  const hasNeutralAnchor = Boolean(pack.benchmarks.neutral_char?.imageUrl)
  const unit1k = estimateImageUnitUsd('1K')
  const canReuseNeutralFor4Panel = benchmarkMode === 'full_4_panel' && hasNeutralAnchor
  const benchmarkImageCount =
    benchmarkMode === 'character_pair' ? 2 : canReuseNeutralFor4Panel ? 3 : 4
  const estimatedBatchCostUsd = benchmarkImageCount * unit1k + 0.001

  const auditReport = useMemo<UnifiedAuditReport | null>(() => {
    if (!pack.lastAudit) return null
    const base = adaptStyleBenchmarkAudit(pack.lastAudit)
    return {
      ...base,
      issues: base.issues.map((iss) => ({
        ...iss,
        fixLabel: '拉黑防抄',
        onFix: () => onAddBlacklistTag(iss.message),
      })),
    }
  }, [pack.lastAudit, onAddBlacklistTag])

  const modeSlots: readonly StyleBenchmarkSlot[] =
    benchmarkMode === 'character_pair'
      ? ['neutral_char', 'contrast_char']
      : ['neutral_char', 'scene_tile', 'prop_item', 'ui_frame']

  const handleRunBatch = async () => {
    if (demoMode) return
    setSubmittingBatch(true)
    try {
      await onRunBenchmark({
        mode: benchmarkMode,
        customPrompts,
        reuseExistingNeutral: canReuseNeutralFor4Panel,
      })
    } finally {
      setSubmittingBatch(false)
    }
  }

  const handleRunSingleSlot = async (slot: StyleBenchmarkSlot) => {
    if (demoMode) return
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
    if (!trimmed || demoMode) return
    setSubmittingRefine(true)
    try {
      await onRefineStyle(trimmed)
      setRefineInput('')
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
      {/* Top Benchmark Mode & Trigger Bar */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-[220px] flex-1">
            <h2 className="text-sm font-semibold text-white">
              第 2 步 · 多槽位风格试样与防抄体检
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              先出「中立标杆角色」建立画风锚点，再出高反差样本与场景/道具/UI 切片，每完成一槽立刻写入版本库并自动执行 AI 防抄质检。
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
                aria-pressed={benchmarkMode === 'character_pair'}
                onClick={() => setBenchmarkMode('character_pair')}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
                  benchmarkMode === 'character_pair'
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                双角色反差 (2张 · {formatUsdApprox(2 * unit1k + 0.001)})
              </button>
              <button
                type="button"
                aria-pressed={benchmarkMode === 'full_4_panel'}
                onClick={() => setBenchmarkMode('full_4_panel')}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
                  benchmarkMode === 'full_4_panel'
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                4 品类全切片 (
                {hasNeutralAnchor
                  ? `补3张 · ${formatUsdApprox(3 * unit1k + 0.001)}`
                  : `4张 · ${formatUsdApprox(4 * unit1k + 0.001)}`}
                )
              </button>
            </div>

            <GenerateButton
              label={hasNeutralAnchor ? '重新生成试样并体检' : '生成试样并体检'}
              icon={<FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />}
              estimatedCostUsd={estimatedBatchCostUsd}
              demoMode={demoMode}
              submitting={submittingBatch}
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
          <span>自定义测试样本内容（选填 · 默认已内置高反差检验主体）</span>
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
        demoMode={demoMode}
      />

      {/* Retina-Compliant Benchmark Gallery */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">试样板同框验收（支持单槽重跑与版本回溯）</h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              重点核查：描边粗细、主光方向、头身比例是否像同一款游戏，以及反差样本是否被原图污染。
            </p>
          </div>
          {pack.fusion.artRoute === 'pixel' && (
            <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={pixelCrispPreview}
                onChange={(e) => setPixelCrispPreview(e.target.checked)}
                className="cursor-pointer accent-cyan-400"
              />
              <span>像素锐利插值</span>
            </label>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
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
                  <span className="truncate text-xs font-semibold text-slate-100">
                    {sample?.labelZh || meta.labelZh}
                  </span>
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

                {/* Preview Canvas (L-013 Retina-safe container: 1024px natural >= <=360px CSS × 2 DPR) */}
                <div className="group relative flex aspect-square items-center justify-center overflow-hidden p-3 pixel-checker">
                  {sample?.imageUrl ? (
                    <>
                      <img
                        src={sample.imageUrl}
                        alt={sample.labelZh || meta.labelZh}
                        loading="lazy"
                        className={cn(
                          'max-h-full max-w-full object-contain',
                          pixelCrispPreview && 'pixel-crisp'
                        )}
                      />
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
                        pixelCrispPreview && 'pixel-crisp'
                      )}
                      style={{
                        backgroundImage: `url(${sample.imageUrl})`,
                        backgroundSize: '50% 100%',
                        backgroundRepeat: 'repeat',
                      }}
                    />
                  </div>
                )}

                {/* Slot Footer: Version Picker + Single-Slot Re-run */}
                <div className="mt-auto flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-800/80 bg-[#0A0E17] px-2.5 py-2">
                  {slotVersions.length > 0 ? (
                    <VersionQuickPopover
                      entries={slotVersions}
                      activeVersionId={activeVersionId}
                      triggerLabel="版本"
                      panelTitle={`${meta.labelZh} · 历史版本`}
                      compact
                      disabled={Boolean(benchmarkJob)}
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
                    demoMode={demoMode}
                    submitting={submittingSlot === meta.slot}
                    running={isSlotRunning}
                    progressText="生成中…"
                    requestedLocks={[slotLockPath]}
                    activeJobs={activeJobs}
                    onClick={() => handleRunSingleSlot(meta.slot)}
                    onCancel={benchmarkJob ? () => onCancelJob(benchmarkJob.id) : undefined}
                    variant="outline"
                    size="xs"
                  />
                </div>
              </div>
            )
          })}
        </div>

        {/* Quick Natural-Language Style Refinement Bar */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
          <input
            type="text"
            value={refineInput}
            onChange={(e) => setRefineInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && refineInput.trim() && !demoMode) {
                e.preventDefault()
                void handleSubmitRefine()
              }
            }}
            placeholder="觉得描边太粗、太亮或偏写实？输入一句话微调风格圣经（改完再重跑试样）"
            aria-label="试样后快捷微调风格圣经"
            className="min-w-[240px] flex-1 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
          />
          <GenerateButton
            label="AI 微调风格"
            icon={<Wand2 className="size-3.5 shrink-0" aria-hidden="true" />}
            estimatedCostUsd={0.001}
            demoMode={demoMode}
            submitting={submittingRefine}
            job={refineJob}
            requestedLocks={[`style:${pack.id}`]}
            activeJobs={activeJobs}
            disabled={!refineInput.trim()}
            disabledReason={!refineInput.trim() ? '请先输入微调指令' : undefined}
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
                {pack.fusion.artRoute === 'pixel' && (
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
                  pixelCrispPreview && 'pixel-crisp'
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
