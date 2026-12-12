import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Expand,
  FlaskConical,
  Lock,
  Settings,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
} from 'lucide-react'
import {
  DEFAULT_ITERATION_SUBJECTS,
  STYLE_ASSET_CATEGORIES,
  STYLE_CATEGORY_BY_ID,
  STYLE_DIMENSION_BY_ID,
} from '@shared/styleTagPresets'
import {
  estimateImageUnitUsd,
  formatUsdApprox,
  type StyleAssetCategory,
  type StyleIterationRound,
  type StyleIterationSample,
  type StylePack,
  type StyleTag,
  type StyleTagSuggestion,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { TagBoard } from '../components/TagBoard'
import {
  isPixelCategoryRender,
  TAG_STRENGTH_LABELS_ZH,
  type OverrideRevertSection,
} from '../styleHelpers'
import type { StyleReferenceItem } from './StartStep'

export interface IterateStepProps {
  pack: StylePack
  references: readonly StyleReferenceItem[]
  demoMode: boolean
  isJobRunning: boolean
  isTagMutatingJobRunning: boolean
  iterateJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  csdEnabled: boolean
  onRunIterate: (params: {
    categories: StyleAssetCategory[]
    customSubjects?: Record<string, string>
  }) => Promise<void>
  onDecideSuggestion: (
    roundId: string,
    suggestionId: string,
    decision: 'accepted' | 'rejected'
  ) => Promise<void>
  onAddTag: (tag: StyleTag) => void
  onUpdateTag: (tagId: string, patch: Partial<Omit<StyleTag, 'id'>>) => void
  onRemoveTag: (tagId: string) => void
  onToggleTagLock: (tagId: string) => void
  onSetAllTagsLocked: (locked: boolean) => void
  onAddBlacklistTag: (tag: string) => void
  onRemoveBlacklistTag: (tag: string) => void
  onRevertOverrideSection: (section: OverrideRevertSection) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onOpenSettings: () => void
  onJumpToStep: (step: 'start' | 'benchmark') => void
}

function pickDefaultCategory(references: readonly StyleReferenceItem[]): StyleAssetCategory {
  const counts = new Map<StyleAssetCategory, number>()
  for (const r of references) {
    if (r.category !== 'auto') {
      counts.set(r.category, (counts.get(r.category) ?? 0) + 1)
    }
  }
  let best: StyleAssetCategory = 'character'
  let bestCount = 0
  for (const cat of STYLE_ASSET_CATEGORIES) {
    const c = counts.get(cat.id) ?? 0
    if (c > bestCount) {
      bestCount = c
      best = cat.id
    }
  }
  return best
}

function scoreColorClass(score: number): string {
  if (score >= 85) return 'text-emerald-300'
  if (score >= 70) return 'text-amber-300'
  return 'text-rose-300'
}

function scoreBarClass(score: number): string {
  if (score >= 85) return 'bg-emerald-400'
  if (score >= 70) return 'bg-amber-400'
  return 'bg-rose-400'
}

export function IterateStep({
  pack,
  references,
  demoMode,
  isJobRunning,
  isTagMutatingJobRunning,
  iterateJob,
  activeJobs,
  csdEnabled,
  onRunIterate,
  onDecideSuggestion,
  onAddTag,
  onUpdateTag,
  onRemoveTag,
  onToggleTagLock,
  onSetAllTagsLocked,
  onAddBlacklistTag,
  onRemoveBlacklistTag,
  onRevertOverrideSection,
  onCancelJob,
  onOpenSettings,
  onJumpToStep,
}: IterateStepProps) {
  const [selectionMode, setSelectionMode] = useState<'single' | 'mixed'>('single')
  const [selectedCategories, setSelectedCategories] = useState<StyleAssetCategory[]>(() => [
    pickDefaultCategory(references),
  ])
  const [customSubjectsOpen, setCustomSubjectsOpen] = useState(false)
  const [customSubjects, setCustomSubjects] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [decidingId, setDecidingId] = useState<string | null>(null)
  const [showTagBoard, setShowTagBoard] = useState(false)
  const [lightboxSample, setLightboxSample] = useState<StyleIterationSample | null>(null)

  const rounds = pack.iterations ?? []
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(
    rounds.length > 0 ? rounds[rounds.length - 1].id : null
  )

  // Reset default focus category when switching packs
  useEffect(() => {
    setSelectionMode('single')
    setSelectedCategories([pickDefaultCategory(references)])
    setCustomSubjects({})
  }, [pack.id])

  // Auto-focus latest round whenever a new round finishes
  const latestRoundId = rounds.length > 0 ? rounds[rounds.length - 1].id : null
  useEffect(() => {
    if (latestRoundId) {
      setSelectedRoundId(latestRoundId)
    } else {
      setSelectedRoundId(null)
    }
  }, [latestRoundId, pack.id])

  const refCountByCategory = useMemo(() => {
    const map = new Map<StyleAssetCategory, number>()
    for (const r of references) {
      if (r.category !== 'auto') {
        map.set(r.category, (map.get(r.category) ?? 0) + 1)
      }
    }
    return map
  }, [references])

  const activeRound: StyleIterationRound | null = useMemo(() => {
    if (rounds.length === 0) return null
    return rounds.find((r) => r.id === selectedRoundId) ?? rounds[rounds.length - 1]
  }, [rounds, selectedRoundId])

  const plannedSubjects = useMemo(() => {
    if (selectedCategories.length === 1) {
      const cat = selectedCategories[0]
      return DEFAULT_ITERATION_SUBJECTS[cat].map((s) => ({ ...s, category: cat }))
    }
    return selectedCategories.map((cat) => ({
      ...DEFAULT_ITERATION_SUBJECTS[cat][0],
      category: cat,
    }))
  }, [selectedCategories])

  const unit1k = estimateImageUnitUsd('1K')
  const estimatedRoundCostUsd = plannedSubjects.length * unit1k + 0.002

  const lockedTagIds = useMemo(
    () => new Set(pack.tags.filter((t) => t.locked).map((t) => t.id)),
    [pack.tags]
  )

  const handleSelectMode = (nextMode: 'single' | 'mixed') => {
    setSelectionMode(nextMode)
    if (nextMode === 'single' && selectedCategories.length > 1) {
      setSelectedCategories([selectedCategories[0]])
    }
  }

  const handleCategoryClick = (cat: StyleAssetCategory) => {
    if (selectionMode === 'single') {
      setSelectedCategories([cat])
      return
    }
    setSelectedCategories((prev) => {
      if (prev.includes(cat)) {
        return prev.length > 1 ? prev.filter((c) => c !== cat) : prev
      }
      return [...prev, cat]
    })
  }

  const handleRunRound = async () => {
    if (demoMode || selectedCategories.length === 0) return
    setSubmitting(true)
    try {
      const filteredCustom: Record<string, string> = {}
      for (const s of plannedSubjects) {
        const val = customSubjects[s.key]?.trim()
        if (val) filteredCustom[s.key] = val
      }
      await onRunIterate({
        categories: selectedCategories,
        ...(Object.keys(filteredCustom).length > 0 ? { customSubjects: filteredCustom } : {}),
      })
    } finally {
      setSubmitting(false)
    }
  }

  const handleDecide = async (
    roundId: string,
    suggestion: StyleTagSuggestion,
    decision: 'accepted' | 'rejected'
  ) => {
    setDecidingId(suggestion.id)
    try {
      await onDecideSuggestion(roundId, suggestion.id, decision)
    } finally {
      setDecidingId(null)
    }
  }

  const isDerived = Boolean(pack.parentStylePackId)
  const iterateLockPath = `style:${pack.id}/iterate`

  return (
    <div className="space-y-4 p-4">
      {/* Top Category-Focused Control Panel */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-[240px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-white">
                第 2 步 · 分品类还原打磨（可选）
              </h2>
              <Badge variant="outline" className="h-5 border-cyan-500/40 bg-cyan-500/10 text-[10px] text-cyan-200">
                仅用文字标签出图 · 绝不偷看参考图
              </Badge>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              建议先挑 1 个品类专门跑，连续 1–2 轮对比固定测试题，把标签打磨满意后点「锁住全局标签 🔒」，再换下一个品类或直接去第 3 步出 7 槽样板图。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onJumpToStep('benchmark')}
              className="border-slate-700 bg-[#0D111A] text-slate-200 hover:border-amber-400/50 hover:text-amber-200"
            >
              <span>跳过 / 去 ③ 试样</span>
              <ArrowRight className="size-3" aria-hidden="true" />
            </Button>

            <GenerateButton
              label={rounds.length > 0 ? `再跑第 ${rounds.length + 1} 轮验证` : '跑第 1 轮还原验证'}
              icon={<FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />}
              estimatedCostUsd={estimatedRoundCostUsd}
              demoMode={demoMode}
              submitting={submitting}
              job={iterateJob}
              requestedLocks={[iterateLockPath]}
              activeJobs={activeJobs}
              disabled={selectedCategories.length === 0 || pack.tags.length === 0}
              disabledReason={
                pack.tags.length === 0 ? '请先在第 1 步添加或反推风格标签' : undefined
              }
              onClick={handleRunRound}
              onCancel={iterateJob ? () => onCancelJob(iterateJob.id) : undefined}
              variant="primary"
              size="sm"
            />
          </div>
        </div>

        {/* Mode & Category Picker */}
        <fieldset className="space-y-2.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <legend className="text-xs font-semibold text-slate-200">选择本轮打磨品类</legend>
            <div
              role="group"
              aria-label="品类打磨模式"
              className="inline-flex items-center rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]"
            >
              <button
                type="button"
                aria-pressed={selectionMode === 'single'}
                onClick={() => handleSelectMode('single')}
                className={cn(
                  'cursor-pointer rounded px-2 py-0.5 font-medium transition-colors',
                  selectionMode === 'single'
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                单品类专注（推荐 · 2张）
              </button>
              <button
                type="button"
                aria-pressed={selectionMode === 'mixed'}
                onClick={() => handleSelectMode('mixed')}
                className={cn(
                  'cursor-pointer rounded px-2 py-0.5 font-medium transition-colors',
                  selectionMode === 'mixed'
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                多品类混合（每类1张）
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {STYLE_ASSET_CATEGORIES.map((cat) => {
              const selected = selectedCategories.includes(cat.id)
              const refCount = refCountByCategory.get(cat.id) ?? 0
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleCategoryClick(cat.id)}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-amber-400',
                    selected
                      ? 'border-amber-400/70 bg-amber-500/18 text-amber-100'
                      : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700 hover:text-white'
                  )}
                >
                  <span>{cat.label}</span>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0 font-mono text-[10px] tabular-nums',
                      refCount > 0
                        ? 'bg-cyan-500/18 text-cyan-200'
                        : 'bg-slate-800/90 text-slate-500'
                    )}
                  >
                    {refCount > 0 ? `${refCount} 参考图` : '无参考图'}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              本轮将生成 <strong className="text-slate-200">{plannedSubjects.length} 张</strong>{' '}
              固定对照测试图（{plannedSubjects.map((s) => s.labelZh).join('、')} · 约{' '}
              <span className="font-mono text-amber-200">{formatUsdApprox(estimatedRoundCostUsd)}</span>
              ）
            </span>
            <button
              type="button"
              aria-expanded={customSubjectsOpen}
              onClick={() => setCustomSubjectsOpen((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
            >
              {customSubjectsOpen ? (
                <ChevronUp className="size-3" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-3" aria-hidden="true" />
              )}
              <span>自定义测试主体（选填）</span>
            </button>
          </div>

          {customSubjectsOpen && (
            <div className="grid grid-cols-1 gap-2 border-t border-slate-800/80 pt-2.5 md:grid-cols-2">
              {plannedSubjects.map((subj) => (
                <div key={subj.key} className="space-y-1">
                  <label
                    htmlFor={`iter-subj-${subj.key}`}
                    className="text-[11px] text-slate-300"
                  >
                    {subj.labelZh}（默认保持固定以便跨轮对照）
                  </label>
                  <input
                    id={`iter-subj-${subj.key}`}
                    type="text"
                    value={customSubjects[subj.key] || ''}
                    onChange={(e) =>
                      setCustomSubjects((prev) => ({ ...prev, [subj.key]: e.target.value }))
                    }
                    placeholder={subj.promptEn}
                    className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
                  />
                </div>
              ))}
            </div>
          )}
        </fieldset>

        {references.length === 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-950/15 px-3 py-2 text-[11px] text-amber-200/90">
            <span>
              当前还未上传参考图：仍可仅用标签出图做肉眼验证；如需自动对比参考图打分与 CSD 相似度，可回第 1 步上传。
            </span>
            <button
              type="button"
              onClick={() => onJumpToStep('start')}
              className="shrink-0 cursor-pointer underline underline-offset-2 hover:text-white"
            >
              去第 1 步传参考图
            </button>
          </div>
        )}
      </section>

      {/* Round Timeline & Inspection Area */}
      {rounds.length === 0 ? (
        <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622]/70 px-6 py-10 text-center">
          <FlaskConical className="mx-auto size-8 text-slate-600" aria-hidden="true" />
          <h3 className="mt-2.5 text-sm font-semibold text-slate-200">还没有还原打磨记录</h3>
          <p className="mx-auto mt-1 max-w-lg text-xs leading-relaxed text-slate-400">
            点击上方「跑第 1 轮还原验证」，系统会只看你的文字标签画 2 张固定测试图，再和参考图并排做 8 维度还原打分与 CSD 客观相似度评估，并给出可一键采纳的标签修改建议。
          </p>
        </section>
      ) : (
        activeRound && (
          <div className="space-y-4">
            {/* Round Switcher Pills */}
            <div
              role="tablist"
              aria-label="历史打磨轮次"
              className="flex flex-wrap items-center gap-2"
            >
              {rounds.map((round) => {
                const isActive = round.id === activeRound.id
                const catsText = round.categories
                  .map((c) => STYLE_CATEGORY_BY_ID[c].shortLabel)
                  .join('+')
                return (
                  <button
                    key={round.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setSelectedRoundId(round.id)}
                    className={cn(
                      'inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors',
                      isActive
                        ? 'border-amber-400/70 bg-amber-500/18 text-amber-100'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                    )}
                  >
                    <span className="font-semibold">第 {round.roundNumber} 轮</span>
                    <span className="text-[11px] text-slate-400">{catsText}</span>
                    <span
                      className={cn(
                        'font-mono text-[11px] font-semibold tabular-nums',
                        scoreColorClass(round.overallScore)
                      )}
                    >
                      {round.overallScore}分
                    </span>
                    {csdEnabled &&
                      round.csdStatus === 'scored' &&
                      typeof round.csdAvgScore === 'number' && (
                        <span className="rounded bg-violet-500/20 px-1.5 py-0 font-mono text-[10px] text-violet-200 tabular-nums">
                          CSD {round.csdAvgScore}
                        </span>
                      )}
                  </button>
                )
              })}
            </div>

            {/* Explicit CSD Error Alert (Never Silently Hidden When Enabled & Broken) */}
            {csdEnabled && activeRound.csdStatus === 'failed' && activeRound.csdError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-950/25 px-4 py-2.5 text-xs text-rose-100"
              >
                <div className="flex min-w-0 items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-400" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="font-semibold">
                      本轮本地 CSD 画风相似度打分失败（Gemini 8 维度打分与标签建议已正常完成）
                    </div>
                    <div className="mt-0.5 text-[11px] text-rose-200/90">
                      原因：{activeRound.csdError}
                    </div>
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={onOpenSettings}
                  className="shrink-0 border-rose-400/45 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25"
                >
                  <Settings className="size-3" aria-hidden="true" />
                  <span>打开设置检查模型</span>
                </Button>
              </div>
            )}

            {/* Generated Candidate Samples */}
            <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    第 {activeRound.roundNumber} 轮候选图（纯文字标签还原）
                  </h3>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    综合还原分：
                    <span className={cn('ml-1 font-mono font-semibold tabular-nums', scoreColorClass(activeRound.overallScore))}>
                      {activeRound.overallScore}/100
                    </span>
                    {csdEnabled && activeRound.csdStatus === 'scored' && typeof activeRound.csdAvgScore === 'number' && (
                      <span className="ml-3 text-violet-200">
                        CSD 均分：
                        <strong className="font-mono tabular-nums">{activeRound.csdAvgScore}/100</strong>
                        {typeof activeRound.csdDelta === 'number' && activeRound.csdDelta !== 0 && (
                          <span
                            className={cn(
                              'ml-1 font-mono tabular-nums',
                              activeRound.csdDelta > 0 ? 'text-emerald-300' : 'text-rose-300'
                            )}
                          >
                            ({activeRound.csdDelta > 0 ? `+${activeRound.csdDelta}` : activeRound.csdDelta})
                          </span>
                        )}
                      </span>
                    )}
                  </p>
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  本轮成本 {formatUsdApprox(activeRound.costUsd)}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {activeRound.samples.map((sample) => {
                  const isPixelSample = isPixelCategoryRender(pack, sample.category)
                  return (
                    <div
                      key={`${activeRound.id}_${sample.key}`}
                      className="flex flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#0D111A]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800/80 px-3 py-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0 whitespace-nowrap rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200">
                            {STYLE_CATEGORY_BY_ID[sample.category].label}
                          </span>
                          <span className="truncate text-xs font-semibold text-slate-100">
                            {sample.labelZh}
                          </span>
                        </div>

                        {/* Per-Sample CSD Badge */}
                        {csdEnabled && sample.csdStatus && sample.csdStatus !== 'disabled' && (
                          <div className="flex items-center gap-1 text-[10px]">
                            {sample.csdStatus === 'scored' && typeof sample.csdScore === 'number' ? (
                              <span
                                className="inline-flex items-center gap-1 rounded border border-violet-500/40 bg-violet-500/15 px-1.5 py-0.5 font-mono text-violet-100 tabular-nums"
                                title={`对比 ${sample.csdRefCount ?? 0} 张同品类参考图计算的本地 CSD 客观画风相似度`}
                              >
                                <span>CSD {sample.csdScore}</span>
                                {typeof sample.csdDelta === 'number' && sample.csdDelta !== 0 && (
                                  <span
                                    className={cn(
                                      'inline-flex items-center',
                                      sample.csdDelta > 0 ? 'text-emerald-300' : 'text-rose-300'
                                    )}
                                  >
                                    {sample.csdDelta > 0 ? (
                                      <TrendingUp className="size-2.5" aria-hidden="true" />
                                    ) : (
                                      <TrendingDown className="size-2.5" aria-hidden="true" />
                                    )}
                                    <span>
                                      {sample.csdDelta > 0
                                        ? `+${sample.csdDelta}`
                                        : sample.csdDelta}
                                    </span>
                                  </span>
                                )}
                              </span>
                            ) : sample.csdStatus === 'no_category_refs' ? (
                              <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-slate-400">
                                CSD 未评（缺同品类参考图）
                              </span>
                            ) : sample.csdStatus === 'failed' ? (
                              <span
                                className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-rose-200"
                                title={sample.csdError || 'CSD 打分失败'}
                              >
                                <XCircle className="size-2.5" aria-hidden="true" />
                                <span>CSD 失败</span>
                              </span>
                            ) : null}
                          </div>
                        )}
                      </div>

                      <div className="group relative flex aspect-square items-center justify-center overflow-hidden p-3 pixel-checker">
                        <img
                          src={sample.imageUrl}
                          alt={sample.labelZh}
                          loading="lazy"
                          className={cn(
                            'max-h-full max-w-full object-contain',
                            isPixelSample && 'pixel-crisp'
                          )}
                        />
                        <button
                          type="button"
                          onClick={() => setLightboxSample(sample)}
                          aria-label={`放大查看 ${sample.labelZh}`}
                          className="absolute right-2 bottom-2 inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-slate-950/85 px-2 py-1 text-[10px] font-medium text-slate-200 opacity-0 backdrop-blur-xs transition-opacity hover:border-cyan-400/60 hover:text-cyan-200 focus-visible:opacity-100 group-hover:opacity-100"
                        >
                          <Expand className="size-3" aria-hidden="true" />
                          <span>大图</span>
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>

            {/* 8-Dimension Scores + Actionable Suggestions */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              {/* 8-Dimension Rubric */}
              <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-6">
                <div>
                  <h3 className="text-xs font-semibold text-white">Gemini 8 维度画风还原打分</h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    {activeRound.summary}
                  </p>
                </div>

                <div className="space-y-2">
                  {activeRound.dimensionScores.map((ds) => {
                    const meta = STYLE_DIMENSION_BY_ID[ds.dimension]
                    return (
                      <div
                        key={ds.dimension}
                        className="space-y-1 rounded-lg border border-slate-800/80 bg-[#0D111A] px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-100">{meta.label}</span>
                          <span
                            className={cn(
                              'font-mono font-semibold tabular-nums',
                              scoreColorClass(ds.score)
                            )}
                          >
                            {ds.score}/100
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={cn('h-full rounded-full transition-all', scoreBarClass(ds.score))}
                            style={{ width: `${Math.max(0, Math.min(100, ds.score))}%` }}
                          />
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-400">{ds.gap}</p>
                      </div>
                    )
                  })}
                </div>
              </section>

              {/* Actionable Tag Suggestions */}
              <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-6">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Sparkles className="size-3.5 text-amber-300" aria-hidden="true" />
                    <h3 className="text-xs font-semibold text-white">
                      可采纳标签改进建议（{activeRound.suggestions.length}）
                    </h3>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    接受后立即写入风格标签，再跑一轮即可验证提升
                  </span>
                </div>

                {activeRound.suggestions.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-4 text-center text-xs text-slate-400">
                    本轮还原度已很稳定，AI 未提出新的标签修改建议。可以锁定满意标签并进入第 3 步出 7 槽样板图。
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {activeRound.suggestions.map((sug) => {
                      const dimMeta = STYLE_DIMENSION_BY_ID[sug.dimension]
                      const isTargetLocked = Boolean(
                        sug.targetTagId && lockedTagIds.has(sug.targetTagId)
                      )
                      const isBusy = decidingId === sug.id || isJobRunning
                      const actionBadge =
                        sug.action === 'add'
                          ? { text: '新增标签', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200' }
                          : sug.action === 'update'
                            ? { text: '微调标签', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200' }
                            : { text: '移除标签', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200' }

                      return (
                        <div
                          key={sug.id}
                          className={cn(
                            'space-y-2 rounded-lg border p-3 text-xs',
                            sug.status === 'accepted'
                              ? 'border-emerald-500/35 bg-emerald-950/15'
                              : sug.status === 'rejected'
                                ? 'border-slate-800/70 bg-[#0D111A]/60 opacity-65'
                                : 'border-slate-800 bg-[#0D111A]'
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  'rounded border px-1.5 py-0.5 text-[10px] font-semibold',
                                  actionBadge.cls
                                )}
                              >
                                {actionBadge.text}
                              </span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                {dimMeta.label}
                              </span>
                              {sug.proposedTag && (
                                <span className="font-semibold text-white">
                                  「{sug.proposedTag.label}」
                                </span>
                              )}
                              {sug.proposedTag?.strength && (
                                <span className="rounded border border-slate-700 px-1 py-0 text-[10px] text-slate-300">
                                  {TAG_STRENGTH_LABELS_ZH[sug.proposedTag.strength]}
                                </span>
                              )}
                              {sug.proposedTag?.categories && sug.proposedTag.categories.length > 0 && (
                                <span className="rounded border border-violet-500/35 bg-violet-500/15 px-1.5 py-0 text-[10px] text-violet-200">
                                  仅限{' '}
                                  {sug.proposedTag.categories
                                    .map((c) => STYLE_CATEGORY_BY_ID[c].shortLabel)
                                    .join('/')}
                                </span>
                              )}
                            </div>

                            {sug.status === 'accepted' && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                                <span>已采纳</span>
                              </span>
                            )}
                            {sug.status === 'rejected' && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                                <XCircle className="size-3.5" aria-hidden="true" />
                                <span>已忽略</span>
                              </span>
                            )}
                          </div>

                          <p className="text-[11px] leading-relaxed text-slate-300">{sug.reason}</p>

                          {sug.proposedTag?.promptEn && (
                            <p className="rounded bg-[#111622] px-2 py-1 font-mono text-[10px] text-slate-400">
                              {sug.proposedTag.promptEn}
                            </p>
                          )}

                          {sug.status === 'pending' && (
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              {isTargetLocked ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                                  <Lock className="size-3" aria-hidden="true" />
                                  <span>目标标签已锁定，如需修改请先在下方标签板解锁</span>
                                </span>
                              ) : (
                                <span />
                              )}
                              <div className="flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={isBusy}
                                  aria-label={`忽略建议：${sug.proposedTag?.label || sug.reason}`}
                                  onClick={() => void handleDecide(activeRound.id, sug, 'rejected')}
                                  className="border-slate-700 bg-[#111622] text-slate-300 hover:border-rose-400/50 hover:text-rose-200"
                                >
                                  <X className="size-3" aria-hidden="true" />
                                  <span>拒绝</span>
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  disabled={isBusy || isTargetLocked}
                                  aria-label={`接受建议：${sug.proposedTag?.label || sug.reason}`}
                                  onClick={() => void handleDecide(activeRound.id, sug, 'accepted')}
                                  className="bg-emerald-400 font-semibold text-slate-950 hover:bg-emerald-300 disabled:opacity-45"
                                >
                                  <Check className="size-3" aria-hidden="true" />
                                  <span>接受并更新标签</span>
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        )
      )}

      {/* Collapsible Quick TagBoard for Locking / Tweaking Between Rounds */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <button
          type="button"
          aria-expanded={showTagBoard}
          onClick={() => setShowTagBoard((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
        >
          <div>
            <div className="text-xs font-semibold text-white">
              展开当前风格标签板（共 {pack.tags.length} 条 · 已锁{' '}
              {pack.tags.filter((t) => t.locked).length} 条）
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              采纳建议满意后，在这里锁定全局标签 🔒，再换下一个品类或回到第 1 步补传参考图。
            </div>
          </div>
          {showTagBoard ? (
            <ChevronUp className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-4 shrink-0 text-slate-400" aria-hidden="true" />
          )}
        </button>

        {showTagBoard && (
          <div className="mt-4 border-t border-slate-800/80 pt-4">
            <TagBoard
              pack={pack}
              compact
              lockedForJob={isTagMutatingJobRunning}
              onAddTag={onAddTag}
              onUpdateTag={onUpdateTag}
              onRemoveTag={onRemoveTag}
              onToggleTagLock={onToggleTagLock}
              onSetAllTagsLocked={onSetAllTagsLocked}
              onAddBlacklistTag={onAddBlacklistTag}
              onRemoveBlacklistTag={onRemoveBlacklistTag}
              onRevertTagsOverride={
                isDerived ? () => onRevertOverrideSection('tags') : undefined
              }
              onRevertBlacklistOverride={
                isDerived ? () => onRevertOverrideSection('blacklist') : undefined
              }
            />
          </div>
        )}
      </section>

      {/* Lightbox Dialog */}
      <Dialog
        open={lightboxSample !== null}
        onOpenChange={(open) => !open && setLightboxSample(null)}
      >
        <DialogContent className="flex max-h-[90dvh] flex-col gap-3 border-slate-800 bg-[#0E131E] text-slate-100 sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-sm text-white">
              {lightboxSample?.labelZh} · 还原验证大图
            </DialogTitle>
            <DialogDescription className="text-[11px] text-slate-400">
              {lightboxSample && STYLE_CATEGORY_BY_ID[lightboxSample.category].label} · 仅由文字风格标签生成（未使用任何参考图）
            </DialogDescription>
          </DialogHeader>
          {lightboxSample && (
            <div className="flex min-h-[300px] flex-1 items-center justify-center overflow-auto rounded-lg border border-slate-800 p-4 pixel-checker">
              <img
                src={lightboxSample.imageUrl}
                alt={lightboxSample.labelZh}
                className={cn(
                  'max-h-[62dvh] max-w-full object-contain',
                  isPixelCategoryRender(pack, lightboxSample.category) && 'pixel-crisp'
                )}
              />
            </div>
          )}
          {lightboxSample?.subjectPrompt && (
            <p className="rounded-md border border-slate-800 bg-[#0A0E17] px-3 py-2 text-[11px] text-slate-400">
              <span className="font-semibold text-slate-300">固定测试题：</span>
              {lightboxSample.subjectPrompt}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
