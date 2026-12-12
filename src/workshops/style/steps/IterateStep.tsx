import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Expand,
  FlaskConical,
  Infinity as InfinityIcon,
  Lock,
  Settings,
  SlidersHorizontal,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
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
  estimateTextCallFallbackUsd,
  formatUsdApprox,
  type StyleAssetCategory,
  type StyleAutoLoopConfig,
  type StyleAutoLoopStopReason,
  type StyleExploreRound,
  type StyleExploreVariant,
  type StyleExploreVote,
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
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { formatUsd } from '@/lib/format'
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
  apiKeyMissing: boolean
  isStyleLocked?: boolean
  isJobRunning: boolean
  isTagMutatingJobRunning: boolean
  iterateJob: JobRecord | null
  exploreJob: JobRecord | null
  autoIterateJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  csdEnabled: boolean
  onUnlockPack?: () => void | Promise<void>
  onRunIterate: (params: {
    categories: StyleAssetCategory[]
    customSubjects?: Record<string, string>
  }) => Promise<void>
  onRunAutoIterate: (params: {
    config: StyleAutoLoopConfig
    customSubjects?: Record<string, string>
  }) => Promise<void>
  onRunExplore: (params: {
    category: StyleAssetCategory
    subjectPrompt?: string
    instruction?: string
    count: number
  }) => Promise<void>
  onVoteExploreVariant: (
    roundId: string,
    variantId: string,
    vote: StyleExploreVote
  ) => Promise<void>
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

const AUTO_STOP_REASON_LABELS: Record<StyleAutoLoopStopReason, { label: string; cls: string }> = {
  target_reached: {
    label: '已达目标分数',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  },
  max_rounds: {
    label: '达到轮次上限',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  max_budget: {
    label: '达到预算上限',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  no_applicable_suggestions: {
    label: '无更多未锁建议',
    cls: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
  },
  cancelled: {
    label: '已手动停止',
    cls: 'border-slate-600 bg-slate-800 text-slate-300',
  },
  interrupted: {
    label: '中途中断（可重试）',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  error: {
    label: '中途出错停止',
    cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
  },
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
  apiKeyMissing,
  isStyleLocked = false,
  isJobRunning,
  isTagMutatingJobRunning,
  iterateJob,
  exploreJob,
  autoIterateJob,
  activeJobs,
  csdEnabled,
  onUnlockPack,
  onRunIterate,
  onRunAutoIterate,
  onRunExplore,
  onVoteExploreVariant,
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
  const [subMode, setSubMode] = useState<'restore' | 'explore'>('restore')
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

  // Full Auto-Loop state
  const [autoPanelOpen, setAutoPanelOpen] = useState(
    Boolean(autoIterateJob || pack.lastAutoLoop)
  )
  const [autoTargetScore, setAutoTargetScore] = useState<number>(85)
  const [autoUseCsdTarget, setAutoUseCsdTarget] = useState<boolean>(false)
  const [autoTargetCsd, setAutoTargetCsd] = useState<number>(75)
  const [autoMaxRounds, setAutoMaxRounds] = useState<number | null>(5)
  const [autoMaxBudget, setAutoMaxBudget] = useState<number | null>(0.5)
  const [submittingAuto, setSubmittingAuto] = useState(false)

  // Micro-Variant Explore state
  const [exploreCategory, setExploreCategory] = useState<StyleAssetCategory>(() =>
    pickDefaultCategory(references)
  )
  const [exploreSubject, setExploreSubject] = useState('')
  const [exploreInstruction, setExploreInstruction] = useState('')
  const [exploreCount, setExploreCount] = useState<3 | 4>(4)
  const [submittingExplore, setSubmittingExplore] = useState(false)
  const [votingVariantId, setVotingVariantId] = useState<string | null>(null)
  const [lightboxVariant, setLightboxVariant] = useState<StyleExploreVariant | null>(null)

  const rounds = pack.iterations ?? []
  const exploreRounds = pack.exploreRounds ?? []
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(
    rounds.length > 0 ? rounds[rounds.length - 1].id : null
  )
  const [selectedExploreRoundId, setSelectedExploreRoundId] = useState<string | null>(
    exploreRounds.length > 0 ? exploreRounds[exploreRounds.length - 1].id : null
  )

  useEffect(() => {
    if (autoIterateJob) setAutoPanelOpen(true)
  }, [autoIterateJob])

  const latestExploreRoundId =
    exploreRounds.length > 0 ? exploreRounds[exploreRounds.length - 1].id : null
  useEffect(() => {
    setSelectedExploreRoundId(latestExploreRoundId)
  }, [latestExploreRoundId, pack.id])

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

  const canRequireCsd = useMemo(
    () => csdEnabled && selectedCategories.some((cat) => (refCountByCategory.get(cat) ?? 0) > 0),
    [csdEnabled, selectedCategories, refCountByCategory]
  )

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

  const { estimateImage, estimateText } = useStudioPricing()
  const unit1k = estimateImage('1K', 'style_iterate')
  const estimatedEvalUsd = estimateText('style_evaluate', {
    imageCount: Math.min(8, references.length) + plannedSubjects.length,
    expectedOutputTokens: 1600,
  })
  const estimatedRoundCostUsd = plannedSubjects.length * unit1k + estimatedEvalUsd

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
    if (apiKeyMissing || selectedCategories.length === 0) return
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

  const handleRunAutoLoop = async () => {
    if (apiKeyMissing || selectedCategories.length === 0) return
    setSubmittingAuto(true)
    try {
      const filteredCustom: Record<string, string> = {}
      for (const s of plannedSubjects) {
        const val = customSubjects[s.key]?.trim()
        if (val) filteredCustom[s.key] = val
      }
      await onRunAutoIterate({
        config: {
          categories: selectedCategories,
          targetOverallScore: Math.max(50, Math.min(99, Math.round(autoTargetScore || 85))),
          targetCsdScore:
            canRequireCsd && autoUseCsdTarget
              ? Math.max(40, Math.min(99, Math.round(autoTargetCsd || 75)))
              : null,
          maxRounds: autoMaxRounds,
          maxBudgetUsd: autoMaxBudget,
        },
        ...(Object.keys(filteredCustom).length > 0 ? { customSubjects: filteredCustom } : {}),
      })
    } finally {
      setSubmittingAuto(false)
    }
  }

  const handleRunExplore = async () => {
    if (apiKeyMissing) return
    setSubmittingExplore(true)
    try {
      await onRunExplore({
        category: exploreCategory,
        subjectPrompt: exploreSubject.trim() || undefined,
        instruction: exploreInstruction.trim() || undefined,
        count: exploreCount,
      })
    } finally {
      setSubmittingExplore(false)
    }
  }

  const handleVoteVariant = async (
    roundId: string,
    variantId: string,
    currentVote: StyleExploreVote,
    nextVote: 'liked' | 'disliked'
  ) => {
    setVotingVariantId(variantId)
    try {
      await onVoteExploreVariant(roundId, variantId, currentVote === nextVote ? null : nextVote)
    } finally {
      setVotingVariantId(null)
    }
  }

  const activeExploreRound: StyleExploreRound | null = useMemo(() => {
    if (exploreRounds.length === 0) return null
    return (
      exploreRounds.find((r) => r.id === selectedExploreRoundId) ??
      exploreRounds[exploreRounds.length - 1]
    )
  }, [exploreRounds, selectedExploreRoundId])

  const exploreEstCostUsd =
    exploreCount * estimateImage('1K', 'style_explore') +
    estimateText('style_explore', { expectedOutputTokens: 1400 })

  const isDerived = Boolean(pack.parentStylePackId)
  const iterateLockPath = `style:${pack.id}/iterate`

  return (
    <div className="space-y-4 p-4">
      {isStyleLocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/25 px-4 py-2.5 text-xs text-amber-100">
          <div className="flex min-w-0 items-center gap-2">
            <Lock className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              该风格包已锁定为正式基准，已禁止直接跑打磨、采纳建议或修改标签以防误改；如需继续打磨请先解锁。
            </span>
          </div>
          {onUnlockPack && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={isJobRunning}
              onClick={() => void onUnlockPack()}
              className="shrink-0 border-amber-400/50 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25"
            >
              解锁继续微调
            </Button>
          )}
        </div>
      )}

      {/* Sub-mode Tab Bar: Restoration Loop vs Micro-Variant Taste Explore */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-2.5">
        <div
          role="tablist"
          aria-label="风格打磨与探索模式"
          className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'restore'}
            onClick={() => setSubMode('restore')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors',
              subMode === 'restore'
                ? 'bg-amber-500/20 text-amber-200'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <FlaskConical className="size-3.5" aria-hidden="true" />
            <span>还原打磨（对标参考图 · {rounds.length} 轮）</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subMode === 'explore'}
            onClick={() => setSubMode('explore')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors',
              subMode === 'explore'
                ? 'bg-cyan-500/20 text-cyan-200'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            <span>微变体探索（👍/👎 调口味 · {exploreRounds.length} 轮）</span>
          </button>
        </div>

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
      </div>

      {subMode === 'explore' ? (
        <div className="space-y-4">
          <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-[240px] flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-white">
                    微变体探索 · 同主图控制变量调口味
                  </h2>
                  <Badge variant="outline" className="h-5 border-cyan-500/40 bg-cyan-500/10 text-[10px] text-cyan-200">
                    每次只改 1~2 项未锁定维度
                  </Badge>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  没有明确参考图、或者想试试「光影更戏剧 / 线条更柔和 / 色温更偏冷」时用它：4 张候选图画同一个主体，点 👍 立刻把那 1~2 项差异合并进风格标签（已锁标签不动），点 👎 下一轮自动避开。
                </p>
              </div>

              <GenerateButton
                label={`生成 ${exploreCount} 组微变体`}
                icon={<Sparkles className="size-3.5 shrink-0" aria-hidden="true" />}
                estimatedCostUsd={exploreEstCostUsd}
                apiKeyMissing={apiKeyMissing}
                submitting={submittingExplore}
                job={exploreJob}
                requestedLocks={[iterateLockPath]}
                activeJobs={activeJobs}
                disabled={isStyleLocked || pack.tags.length === 0}
                disabledReason={
                  isStyleLocked
                    ? '该风格包已锁定，请先点击「解锁继续微调」'
                    : pack.tags.length === 0
                      ? '请先在第 1 步设置基础风格标签'
                      : undefined
                }
                onClick={handleRunExplore}
                onCancel={exploreJob ? () => onCancelJob(exploreJob.id) : undefined}
                variant="primary"
                size="sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="explore-cat" className="text-[11px] font-medium text-slate-300">
                  对照品类
                </label>
                <select
                  id="explore-cat"
                  value={exploreCategory}
                  onChange={(e) => setExploreCategory(e.target.value as StyleAssetCategory)}
                  className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                >
                  {STYLE_ASSET_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="explore-count" className="text-[11px] font-medium text-slate-300">
                  变体数量
                </label>
                <select
                  id="explore-count"
                  value={exploreCount}
                  onChange={(e) => setExploreCount(Number(e.target.value) === 3 ? 3 : 4)}
                  className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                >
                  <option value={4}>4 组对照</option>
                  <option value={3}>3 组对照</option>
                </select>
              </div>

              <div className="space-y-1 sm:col-span-2">
                <label htmlFor="explore-hint" className="text-[11px] font-medium text-slate-300">
                  探索方向提示（选填）
                </label>
                <input
                  id="explore-hint"
                  type="text"
                  value={exploreInstruction}
                  onChange={(e) => setExploreInstruction(e.target.value)}
                  placeholder="例：试试不同的光影对比度、轮廓线粗细或偏暖/偏冷的整体色调"
                  className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                />
              </div>

              <div className="space-y-1 sm:col-span-2">
                <label htmlFor="explore-subject" className="text-[11px] font-medium text-slate-300">
                  固定测试主体（留空则使用默认固定题，保证只比画风不比构图）
                </label>
                <input
                  id="explore-subject"
                  type="text"
                  value={exploreSubject}
                  onChange={(e) => setExploreSubject(e.target.value)}
                  placeholder={DEFAULT_ITERATION_SUBJECTS[exploreCategory][0].promptEn}
                  className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                />
              </div>
            </div>
          </section>

          {exploreRounds.length === 0 ? (
            <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622]/70 px-6 py-10 text-center">
              <SlidersHorizontal className="mx-auto size-8 text-slate-600" aria-hidden="true" />
              <h3 className="mt-2.5 text-sm font-semibold text-slate-200">还没有微变体探索记录</h3>
              <p className="mx-auto mt-1 max-w-lg text-xs text-slate-400">
                点击「生成 4 组微变体」，AI 会保持其他条件完全一致，只微调 1~2 项未锁定维度，用同一张主体并排展示给你投票挑选。
              </p>
            </section>
          ) : (
            activeExploreRound && (
              <div className="space-y-3">
                <div role="tablist" aria-label="探索历史轮次" className="flex flex-wrap gap-2">
                  {exploreRounds.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      role="tab"
                      aria-selected={r.id === activeExploreRound.id}
                      onClick={() => setSelectedExploreRoundId(r.id)}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-colors',
                        r.id === activeExploreRound.id
                          ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-100'
                          : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                      )}
                    >
                      <span className="font-semibold">探索 #{r.roundNumber}</span>
                      <span className="text-[11px] text-slate-400">
                        {STYLE_CATEGORY_BY_ID[r.category].shortLabel}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {activeExploreRound.variants.map((variant, idx) => {
                    const isPixelVar = isPixelCategoryRender(pack, activeExploreRound.category)
                    const isLiked = variant.vote === 'liked'
                    const isDisliked = variant.vote === 'disliked'
                    const busy = isStyleLocked || votingVariantId === variant.id || isJobRunning
                    return (
                      <article
                        key={variant.id}
                        className={cn(
                          'flex flex-col overflow-hidden rounded-xl border bg-[#111622] transition-colors',
                          isLiked
                            ? 'border-emerald-500/60'
                            : isDisliked
                              ? 'border-rose-500/40 opacity-75'
                              : 'border-slate-800'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                变体 {idx + 1}
                              </span>
                              <h3 className="truncate text-xs font-semibold text-white">
                                {variant.title}
                              </h3>
                              {variant.mutatedDimensions.map((d) => (
                                <span
                                  key={d}
                                  className="rounded border border-cyan-500/35 bg-cyan-500/12 px-1.5 py-0 text-[10px] text-cyan-200"
                                >
                                  改：{STYLE_DIMENSION_BY_ID[d]?.label ?? d}
                                </span>
                              ))}
                            </div>
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              {variant.changeSummary}
                            </p>
                          </div>
                          {variant.imageUrl && (
                            <button
                              type="button"
                              aria-label={`放大查看变体 ${idx + 1}：${variant.title}`}
                              onClick={() => setLightboxVariant(variant)}
                              className="shrink-0 cursor-pointer rounded border border-slate-700 bg-[#0D111A] p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white"
                            >
                              <Expand className="size-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>

                        <div className="relative aspect-[4/3] overflow-hidden pixel-checker-sm">
                          {variant.imageUrl ? (
                            <button
                              type="button"
                              aria-label={`查看变体 ${variant.title} 大图`}
                              onClick={() => setLightboxVariant(variant)}
                              className="flex size-full cursor-zoom-in items-center justify-center p-2"
                            >
                              <img
                                src={variant.imageUrl}
                                alt={variant.title}
                                loading="lazy"
                                className={cn(
                                  'max-h-full max-w-full object-contain',
                                  isPixelVar && 'pixel-crisp'
                                )}
                              />
                            </button>
                          ) : (
                            <div className="flex size-full items-center justify-center text-xs text-slate-500">
                              未生成预览
                            </div>
                          )}
                        </div>

                        <div className="flex flex-1 flex-col justify-between gap-2.5 border-t border-slate-800/80 p-3">
                          <div className="space-y-1 text-[11px]">
                            {variant.tagChanges.map((ch, cIdx) => (
                              <div key={cIdx} className="flex items-start gap-1.5 text-slate-300">
                                <span
                                  className={cn(
                                    'shrink-0 rounded px-1 py-0 font-mono text-[10px]',
                                    ch.action === 'add'
                                      ? 'bg-emerald-500/20 text-emerald-200'
                                      : ch.action === 'update'
                                        ? 'bg-amber-500/20 text-amber-200'
                                        : 'bg-rose-500/20 text-rose-200'
                                  )}
                                >
                                  {ch.action === 'add' ? '+增' : ch.action === 'update' ? '~改' : '-删'}
                                </span>
                                <span className="text-slate-400">
                                  [{STYLE_DIMENSION_BY_ID[ch.dimension]?.label}]
                                </span>
                                <span className="min-w-0 flex-1 truncate">
                                  {ch.proposedTag?.label || ch.targetTagId}
                                </span>
                              </div>
                            ))}
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              aria-pressed={isLiked}
                              aria-label={`喜欢并采纳变体 ${idx + 1}：${variant.title}`}
                              disabled={busy}
                              onClick={() =>
                                void handleVoteVariant(
                                  activeExploreRound.id,
                                  variant.id,
                                  variant.vote,
                                  'liked'
                                )
                              }
                              className={cn(
                                isLiked
                                  ? 'border-emerald-400/70 bg-emerald-500/25 text-emerald-100'
                                  : 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-emerald-400/50 hover:text-emerald-200'
                              )}
                            >
                              <ThumbsUp className="size-3" aria-hidden="true" />
                              <span>{isLiked ? '已喜欢 · 已合并' : '👍 喜欢并合并'}</span>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              aria-pressed={isDisliked}
                              aria-label={`标记不喜欢变体 ${idx + 1}：${variant.title}`}
                              disabled={busy}
                              onClick={() =>
                                void handleVoteVariant(
                                  activeExploreRound.id,
                                  variant.id,
                                  variant.vote,
                                  'disliked'
                                )
                              }
                              className={cn(
                                isDisliked
                                  ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                                  : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:border-rose-400/50 hover:text-rose-200'
                              )}
                            >
                              <ThumbsDown className="size-3" aria-hidden="true" />
                              <span>{isDisliked ? '已避开' : '👎 下轮避开'}</span>
                            </Button>
                          </div>
                        </div>
                      </article>
                    )
                  })}
                </div>
              </div>
            )
          )}
        </div>
      ) : (
        <>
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
                  建议先挑 1 个品类专门跑，手动单轮验证或开启「全自动连跑」一直刷到目标分数达标，满意后锁住全局标签 🔒 再换下一个品类。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-expanded={autoPanelOpen}
                  onClick={() => setAutoPanelOpen((v) => !v)}
                  className={cn(
                    autoPanelOpen || autoIterateJob
                      ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-100'
                      : 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-emerald-400/50'
                  )}
                >
                  <Bot className="size-3.5" aria-hidden="true" />
                  <span>{autoIterateJob ? '全自动运行中…' : '全自动连跑设置'}</span>
                </Button>

                <GenerateButton
                  label={rounds.length > 0 ? `手动跑第 ${rounds.length + 1} 轮` : '跑第 1 轮还原验证'}
                  icon={<FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />}
                  estimatedCostUsd={estimatedRoundCostUsd}
                  apiKeyMissing={apiKeyMissing}
                  submitting={submitting}
                  job={iterateJob}
                  requestedLocks={[iterateLockPath]}
                  activeJobs={activeJobs}
                  disabled={isStyleLocked || selectedCategories.length === 0 || pack.tags.length === 0}
                  disabledReason={
                    isStyleLocked
                      ? '该风格包已锁定，请先点击「解锁继续微调」'
                      : pack.tags.length === 0
                        ? '请先在第 1 步添加或反推风格标签'
                        : undefined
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

        {/* Full-Auto Configurable Restoration Loop Panel */}
        {autoPanelOpen && (
          <fieldset className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-950/15 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <legend className="flex items-center gap-1.5 text-xs font-semibold text-emerald-100">
                <Bot className="size-3.5 text-emerald-300" aria-hidden="true" />
                <span>全自动连跑打磨（自动出图 → 评分 → 采纳未锁建议 → 循环直到达标）</span>
              </legend>
              <span className="text-[11px] text-emerald-200/80">
                每轮结束立刻落盘保存 · 随时可手动停止
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* Target Gemini Overall Score */}
              <div className="space-y-1.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor="auto-target-score" className="text-[11px] font-medium text-slate-200">
                    目标 Gemini 综合分
                  </label>
                  <span className="font-mono text-xs font-semibold text-emerald-300 tabular-nums">
                    ≥ {autoTargetScore}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    id="auto-target-score"
                    type="number"
                    min={50}
                    max={99}
                    value={autoTargetScore}
                    onChange={(e) => setAutoTargetScore(Number(e.target.value) || 85)}
                    className="w-16 rounded border border-slate-700 bg-[#111622] px-2 py-1 font-mono text-xs text-white outline-none focus-visible:border-emerald-400"
                  />
                  {([80, 85, 90] as const).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={autoTargetScore === preset}
                      onClick={() => setAutoTargetScore(preset)}
                      className={cn(
                        'cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px]',
                        autoTargetScore === preset
                          ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                          : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                      )}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              {/* Optional Target CSD Score */}
              <div className="space-y-1.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor="auto-csd-toggle" className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-200">
                    <input
                      id="auto-csd-toggle"
                      type="checkbox"
                      disabled={!canRequireCsd}
                      checked={canRequireCsd && autoUseCsdTarget}
                      onChange={(e) => setAutoUseCsdTarget(e.target.checked)}
                      className="accent-violet-400"
                    />
                    <span>同时要求 CSD 达标</span>
                  </label>
                  {canRequireCsd && autoUseCsdTarget && (
                    <span className="font-mono text-xs font-semibold text-violet-300 tabular-nums">
                      ≥ {autoTargetCsd}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor="auto-target-csd" className="sr-only">
                    目标 CSD 分数
                  </label>
                  <input
                    id="auto-target-csd"
                    type="number"
                    min={40}
                    max={99}
                    disabled={!canRequireCsd || !autoUseCsdTarget}
                    value={autoTargetCsd}
                    onChange={(e) => setAutoTargetCsd(Number(e.target.value) || 75)}
                    className="w-16 rounded border border-slate-700 bg-[#111622] px-2 py-1 font-mono text-xs text-white outline-none focus-visible:border-violet-400 disabled:opacity-40"
                  />
                  <span className="text-[10px] text-slate-400">
                    {!csdEnabled
                      ? '设置中已关闭 CSD'
                      : !canRequireCsd
                        ? '选定品类暂无同品类参考图，无法设为停止条件'
                        : autoUseCsdTarget
                          ? '须两项同时达标才停'
                          : '仅作参考，按 Gemini 停'}
                  </span>
                </div>
              </div>

              {/* Max Rounds (with Unlimited null option + custom numeric input) */}
              <div className="space-y-1.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor="auto-max-rounds" className="text-[11px] font-medium text-slate-200">
                    最大轮次上限
                  </label>
                  <span className="font-mono text-[11px] text-amber-200">
                    {autoMaxRounds == null ? '无上限' : `≤ ${autoMaxRounds} 轮`}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <input
                    id="auto-max-rounds"
                    type="number"
                    min={1}
                    max={100}
                    placeholder="∞"
                    value={autoMaxRounds ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value.trim()
                      if (!raw) {
                        setAutoMaxRounds(null)
                      } else {
                        const n = Math.max(1, Math.min(100, Math.round(Number(raw) || 1)))
                        setAutoMaxRounds(n)
                      }
                    }}
                    aria-label="自定义最大轮次（留空为无上限）"
                    className="w-14 rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 font-mono text-[11px] text-white outline-none focus-visible:border-amber-400"
                  />
                  {([2, 3, 5, 10, null] as const).map((r) => (
                    <button
                      key={String(r)}
                      type="button"
                      aria-pressed={autoMaxRounds === r}
                      onClick={() => setAutoMaxRounds(r)}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-0.5 rounded border px-2 py-0.5 text-[10px]',
                        autoMaxRounds === r
                          ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
                          : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                      )}
                    >
                      {r == null ? (
                        <>
                          <InfinityIcon className="size-2.5" aria-hidden="true" />
                          <span>无上限</span>
                        </>
                      ) : (
                        <span>{r} 轮</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              {/* Max Budget USD (with Unlimited null option + custom numeric input) */}
              <div className="space-y-1.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-2.5">
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor="auto-max-budget" className="text-[11px] font-medium text-slate-200">
                    预算上限 (USD)
                  </label>
                  <span className="font-mono text-[11px] text-amber-200">
                    {autoMaxBudget == null ? '无上限' : `≤ $${autoMaxBudget.toFixed(2)}`}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <input
                    id="auto-max-budget"
                    type="number"
                    min={0.05}
                    max={100}
                    step={0.1}
                    placeholder="∞"
                    value={autoMaxBudget ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value.trim()
                      if (!raw) {
                        setAutoMaxBudget(null)
                      } else {
                        const n = Math.max(0.05, Math.min(100, Number(raw) || 0.5))
                        setAutoMaxBudget(Number(n.toFixed(2)))
                      }
                    }}
                    aria-label="自定义预算上限美元（留空为无上限）"
                    className="w-16 rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 font-mono text-[11px] text-white outline-none focus-visible:border-amber-400"
                  />
                  {([0.3, 0.5, 1.0, 2.0, null] as const).map((b) => (
                    <button
                      key={String(b)}
                      type="button"
                      aria-pressed={autoMaxBudget === b}
                      onClick={() => setAutoMaxBudget(b)}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-0.5 rounded border px-1.5 py-0.5 font-mono text-[10px]',
                        autoMaxBudget === b
                          ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
                          : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                      )}
                    >
                      {b == null ? (
                        <>
                          <InfinityIcon className="size-2.5" aria-hidden="true" />
                          <span>无上限</span>
                        </>
                      ) : (
                        <span>${b.toFixed(2)}</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Live running status OR Launch CTA */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div role="status" className="min-w-[220px] flex-1 text-[11px] leading-relaxed text-emerald-200/90">
                {autoIterateJob ? (
                  <span>
                    {autoIterateJob.items[0]?.progressMessage || '正在执行全自动循环打磨…'}（当前累计花费{' '}
                    <span className="font-mono font-semibold">{formatUsd(autoIterateJob.costUsd)}</span>）
                  </span>
                ) : autoMaxRounds == null && autoMaxBudget == null ? (
                  <span className="text-amber-200">
                    当前轮次与预算均设为「无上限」：系统会持续连跑，直到分数达标、没有可自动应用的新建议，或你手动点击停止。
                  </span>
                ) : (
                  <span>
                    每轮约 {formatUsdApprox(estimatedRoundCostUsd)}，只自动采纳未锁定标签建议，所有已锁标签 🔒 绝对不动。
                  </span>
                )}
              </div>

              <div className="shrink-0">
                <GenerateButton
                  label="启动全自动连跑打磨"
                  icon={<Bot className="size-3.5 shrink-0" aria-hidden="true" />}
                  estimatedCostUsd={
                    autoMaxRounds != null
                      ? estimatedRoundCostUsd * autoMaxRounds
                      : estimatedRoundCostUsd
                  }
                  apiKeyMissing={apiKeyMissing}
                  submitting={submittingAuto}
                  job={autoIterateJob}
                  requestedLocks={[`style:${pack.id}`]}
                  activeJobs={activeJobs}
                  disabled={selectedCategories.length === 0 || pack.tags.length === 0}
                  disabledReason={
                    pack.tags.length === 0 ? '请先在第 1 步设置基础风格标签' : undefined
                  }
                  onClick={handleRunAutoLoop}
                  onCancel={autoIterateJob ? () => onCancelJob(autoIterateJob.id) : undefined}
                  variant="primary"
                  size="sm"
                />
              </div>
            </div>

            {/* Last Auto-Loop Summary Banner */}
            {pack.lastAutoLoop && !autoIterateJob && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-[11px]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      'rounded border px-1.5 py-0.5 text-[10px] font-semibold',
                      AUTO_STOP_REASON_LABELS[pack.lastAutoLoop.stopReason].cls
                    )}
                  >
                    上次自动连跑：{AUTO_STOP_REASON_LABELS[pack.lastAutoLoop.stopReason].label}
                  </span>
                  <span className="text-slate-200">{pack.lastAutoLoop.message}</span>
                </div>
                <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                  自动采纳 {pack.lastAutoLoop.appliedSuggestionCount} 条建议
                  {pack.lastAutoLoop.skippedLockedSuggestionCount > 0
                    ? ` · 跳过 ${pack.lastAutoLoop.skippedLockedSuggestionCount} 条锁定项`
                    : ''}
                </span>
              </div>
            )}
          </fieldset>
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
                  本轮实付 {formatUsd(activeRound.costUsd)}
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
        </>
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
              lockedForJob={isTagMutatingJobRunning || isStyleLocked}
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

      {/* Explore Variant Lightbox */}
      <Dialog
        open={lightboxVariant !== null}
        onOpenChange={(open) => !open && setLightboxVariant(null)}
      >
        <DialogContent className="flex max-h-[90dvh] flex-col gap-3 border-slate-800 bg-[#0E131E] text-slate-100 sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-sm text-white">
              {lightboxVariant?.title} · 微变体对比大图
            </DialogTitle>
            <DialogDescription className="text-[11px] text-slate-400">
              {lightboxVariant?.changeSummary}
            </DialogDescription>
          </DialogHeader>
          {lightboxVariant?.imageUrl && (
            <div className="flex min-h-[300px] flex-1 items-center justify-center overflow-auto rounded-lg border border-slate-800 p-4 pixel-checker">
              <img
                src={lightboxVariant.imageUrl}
                alt={lightboxVariant.title}
                className="max-h-[64dvh] max-w-full object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
