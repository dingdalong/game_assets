import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  Infinity as InfinityIcon,
  Trophy,
} from 'lucide-react'
import {
  DEFAULT_ITERATION_SUBJECTS,
  STYLE_ASSET_CATEGORIES,
  STYLE_CATEGORY_BY_ID,
} from '@shared/styleTagPresets'
import {
  formatUsdApprox,
  type StyleAssetCategory,
  type StyleAutoLoopConfig,
  type StyleBenchmarkMode,
  type StylePack,
  type StyleReferenceCategory,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { Button } from '@/components/ui/button'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { formatUsd } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  AUTO_STOP_REASON_LABELS,
  formatAutoLoopRulesSummary,
  parseNullableNumberInput,
  pickDefaultStyleCategory,
} from '../styleHelpers'
import type { StyleReferenceItem } from '../steps/StartStep'

export interface AutoRunTriggerPayload {
  config: StyleAutoLoopConfig
  customSubjects?: Record<string, string>
}

export interface StyleAutoModePanelProps {
  /** `'start'` enables end-to-end defaults (auto-extract + auto-benchmark); `'iterate'` focuses on loop controls */
  context: 'start' | 'iterate'
  pack: StylePack
  references: readonly StyleReferenceItem[]
  /** Selected iteration categories from Step 2 (omitted on Step 1 where auto/manual picker is built in) */
  selectedCategories?: readonly StyleAssetCategory[]
  /** Optional custom subjects from Step 2 */
  customSubjects?: Record<string, string>
  /** True on Step 1 when a character ref or >=1 reference image is ready for Stage 1 extract */
  hasExtractSource?: boolean
  /** True on Step 1 when an existing game character master is selected as extraction source */
  hasCharacterRef?: boolean
  apiKeyMissing: boolean
  isStyleLocked?: boolean
  csdEnabled: boolean
  autoIterateJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onRunAutoIterate: (payload: AutoRunTriggerPayload) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onJumpToStep?: (step: 'start' | 'iterate' | 'benchmark') => void
  onJumpToRound?: (roundId: string) => void
}

interface NullableNumberFieldProps {
  id: string
  name: string
  label: string
  badgeText: string
  badgeColorCls?: string
  placeholder?: string
  rawValue: string
  numericValue: number | null
  allowDecimal?: boolean
  disabled?: boolean
  helperText?: string
  errorText?: string | null
  presets: readonly { label: string; value: number }[]
  inputRef?: (el: HTMLInputElement | null) => void
  onRawChange: (nextRaw: string) => void
  onBlurValidate: () => void
  onSelectValue: (nextVal: number | null) => void
}

function NullableNumberField({
  id,
  name,
  label,
  badgeText,
  badgeColorCls = 'text-amber-200',
  placeholder = '∞ 不设上限',
  rawValue,
  numericValue,
  allowDecimal = false,
  disabled = false,
  helperText,
  errorText,
  presets,
  inputRef,
  onRawChange,
  onBlurValidate,
  onSelectValue,
}: NullableNumberFieldProps) {
  const hintId = `${id}-hint`
  const errId = `${id}-err`
  const describedBy = [helperText ? hintId : null, errorText ? errId : null]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={cn(
        'space-y-1.5 rounded-lg border bg-[#0D111A] p-2.5 transition-colors',
        errorText
          ? 'border-rose-500/60'
          : disabled
            ? 'border-slate-800/60 opacity-65'
            : 'border-slate-800/80'
      )}
    >
      <div className="flex items-center justify-between gap-1.5">
        <label htmlFor={id} className="text-[11px] font-medium text-slate-200">
          {label}
        </label>
        <span className={cn('font-mono text-[11px] font-semibold tabular-nums', badgeColorCls)}>
          {badgeText}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <input
          ref={inputRef}
          id={id}
          name={name}
          type="text"
          inputMode={allowDecimal ? 'decimal' : 'numeric'}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={rawValue}
          placeholder={placeholder}
          aria-invalid={errorText ? true : undefined}
          aria-describedby={describedBy || undefined}
          onChange={(e) => onRawChange(e.target.value)}
          onBlur={onBlurValidate}
          className={cn(
            'w-20 rounded border bg-[#111622] px-2 py-1 font-mono text-xs text-white outline-none transition-colors placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-50',
            errorText
              ? 'border-rose-400 focus-visible:outline-rose-400'
              : 'border-slate-700 focus-visible:border-emerald-400 focus-visible:outline-emerald-400/70'
          )}
        />

        {presets.map((preset) => {
          const active = !errorText && numericValue === preset.value
          return (
            <button
              key={preset.label}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => onSelectValue(preset.value)}
              className={cn(
                'cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                active
                  ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                  : 'border-slate-800 bg-[#111622] text-slate-400 hover:border-slate-700 hover:text-slate-200'
              )}
            >
              {preset.label}
            </button>
          )
        })}

        <button
          type="button"
          disabled={disabled}
          aria-pressed={!errorText && numericValue === null}
          onClick={() => onSelectValue(null)}
          className={cn(
            'inline-flex cursor-pointer items-center gap-0.5 rounded border px-2 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-45',
            !errorText && numericValue === null
              ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
              : 'border-slate-800 bg-[#111622] text-slate-400 hover:border-slate-700 hover:text-slate-200'
          )}
        >
          <InfinityIcon className="size-2.5" aria-hidden="true" />
          <span>不设上限</span>
        </button>
      </div>

      {helperText && (
        <p id={hintId} className="text-[10px] leading-relaxed text-slate-400">
          {helperText}
        </p>
      )}
      {errorText && (
        <p id={errId} role="alert" className="text-[10px] font-medium text-rose-300">
          {errorText}
        </p>
      )}
    </div>
  )
}

function formatNumDraft(val: number | null | undefined, decimals?: number): string {
  if (val == null || !Number.isFinite(val)) return ''
  return decimals !== undefined ? String(Number(val.toFixed(decimals))) : String(val)
}

export function StyleAutoModePanel({
  context,
  pack,
  references,
  selectedCategories: externalCategories,
  customSubjects,
  hasExtractSource = false,
  hasCharacterRef = false,
  apiKeyMissing,
  isStyleLocked = false,
  csdEnabled,
  autoIterateJob,
  activeJobs,
  onRunAutoIterate,
  onCancelJob,
  onJumpToStep,
  onJumpToRound,
}: StyleAutoModePanelProps) {
  const uid = useId()
  const savedCfg = pack.lastAutoLoop?.config
  const hasExistingTags = pack.tags.length > 0
  const canExtract = hasExtractSource || references.length > 0

  // Stage switches
  const [autoExtractFirst, setAutoExtractFirst] = useState<boolean>(() => {
    if (context === 'start') {
      if (!hasExistingTags) return true
      return Boolean(savedCfg?.autoExtractFirst)
    }
    return false
  })
  const [autoRunBenchmark, setAutoRunBenchmark] = useState<boolean>(() => {
    if (savedCfg?.autoRunBenchmark !== undefined) return Boolean(savedCfg.autoRunBenchmark)
    return context === 'start'
  })
  const [benchmarkMode, setBenchmarkMode] = useState<StyleBenchmarkMode>(
    () => savedCfg?.benchmarkMode ?? 'full_7_panel'
  )

  // Step 1 built-in category override: empty array = auto-detect from references after extract
  const [startCatMode, setStartCatMode] = useState<'auto' | 'custom'>(() =>
    savedCfg?.categories && savedCfg.categories.length > 0 && context === 'start'
      ? 'custom'
      : 'auto'
  )
  const [startCategories, setStartCategories] = useState<StyleAssetCategory[]>(() =>
    savedCfg?.categories && savedCfg.categories.length > 0
      ? [...savedCfg.categories]
      : [pickDefaultStyleCategory(references)]
  )

  // Keep autoExtractFirst forced ON if user has 0 tags yet, and OFF if no extract source is available
  const effectiveExtractFirst = !hasExistingTags ? true : canExtract && autoExtractFirst

  // All 5 nullable limit controls (numeric state + free-typing draft string + blur/submit error)
  const [targetScore, setTargetScore] = useState<number | null>(() =>
    savedCfg !== undefined ? savedCfg.targetOverallScore : 85
  )
  const [targetScoreRaw, setTargetScoreRaw] = useState<string>(() =>
    formatNumDraft(savedCfg !== undefined ? savedCfg.targetOverallScore : 85)
  )
  const [targetScoreErr, setTargetScoreErr] = useState<string | null>(null)

  const [targetCsd, setTargetCsd] = useState<number | null>(() =>
    savedCfg?.targetCsdScore !== undefined ? savedCfg.targetCsdScore : null
  )
  const [targetCsdRaw, setTargetCsdRaw] = useState<string>(() =>
    formatNumDraft(savedCfg?.targetCsdScore !== undefined ? savedCfg.targetCsdScore : null)
  )
  const [targetCsdErr, setTargetCsdErr] = useState<string | null>(null)

  const [maxRounds, setMaxRounds] = useState<number | null>(() =>
    savedCfg !== undefined ? savedCfg.maxRounds : 5
  )
  const [maxRoundsRaw, setMaxRoundsRaw] = useState<string>(() =>
    formatNumDraft(savedCfg !== undefined ? savedCfg.maxRounds : 5)
  )
  const [maxRoundsErr, setMaxRoundsErr] = useState<string | null>(null)

  const [maxBudgetUsd, setMaxBudgetUsd] = useState<number | null>(() =>
    savedCfg !== undefined ? savedCfg.maxBudgetUsd : context === 'start' ? 1.5 : 1.0
  )
  const [maxBudgetRaw, setMaxBudgetRaw] = useState<string>(() =>
    formatNumDraft(savedCfg !== undefined ? savedCfg.maxBudgetUsd : context === 'start' ? 1.5 : 1.0, 2)
  )
  const [maxBudgetErr, setMaxBudgetErr] = useState<string | null>(null)

  const [maxStaleRounds, setMaxStaleRounds] = useState<number | null>(() =>
    savedCfg?.maxStaleRounds !== undefined ? savedCfg.maxStaleRounds : 3
  )
  const [maxStaleRaw, setMaxStaleRaw] = useState<string>(() =>
    formatNumDraft(savedCfg?.maxStaleRounds !== undefined ? savedCfg.maxStaleRounds : 3)
  )
  const [maxStaleErr, setMaxStaleErr] = useState<string | null>(null)

  const [submitting, setSubmitting] = useState(false)

  const scoreInputRef = useRef<HTMLInputElement | null>(null)
  const csdInputRef = useRef<HTMLInputElement | null>(null)
  const roundsInputRef = useRef<HTMLInputElement | null>(null)
  const budgetInputRef = useRef<HTMLInputElement | null>(null)
  const staleInputRef = useRef<HTMLInputElement | null>(null)

  // Sync pack's lastAutoLoop config when pack refreshes after a completed run (only when idle & untouched)
  const savedBatchId = pack.lastAutoLoop?.batchId
  useEffect(() => {
    if (!savedCfg || !savedBatchId) return
    setTargetScore(savedCfg.targetOverallScore)
    setTargetScoreRaw(formatNumDraft(savedCfg.targetOverallScore))
    setTargetScoreErr(null)
    setTargetCsd(savedCfg.targetCsdScore ?? null)
    setTargetCsdRaw(formatNumDraft(savedCfg.targetCsdScore ?? null))
    setTargetCsdErr(null)
    setMaxRounds(savedCfg.maxRounds)
    setMaxRoundsRaw(formatNumDraft(savedCfg.maxRounds))
    setMaxRoundsErr(null)
    setMaxBudgetUsd(savedCfg.maxBudgetUsd)
    setMaxBudgetRaw(formatNumDraft(savedCfg.maxBudgetUsd, 2))
    setMaxBudgetErr(null)
    setMaxStaleRounds(savedCfg.maxStaleRounds ?? null)
    setMaxStaleRaw(formatNumDraft(savedCfg.maxStaleRounds ?? null))
    setMaxStaleErr(null)
    if (savedCfg.autoRunBenchmark !== undefined) {
      setAutoRunBenchmark(Boolean(savedCfg.autoRunBenchmark))
    }
    if (savedCfg.benchmarkMode) {
      setBenchmarkMode(savedCfg.benchmarkMode)
    }
    if (context === 'start') {
      if (savedCfg.autoExtractFirst !== undefined) {
        setAutoExtractFirst(Boolean(savedCfg.autoExtractFirst))
      }
      if (savedCfg.categories && savedCfg.categories.length > 0) {
        setStartCatMode('custom')
        setStartCategories([...savedCfg.categories])
      } else if (savedCfg.autoExtractFirst) {
        setStartCatMode('auto')
      }
    }
  }, [savedBatchId, context])

  const effectiveCategories: StyleAssetCategory[] = useMemo(() => {
    if (context === 'iterate') {
      return externalCategories && externalCategories.length > 0 ? [...externalCategories] : ['character']
    }
    if (effectiveExtractFirst && startCatMode === 'auto') {
      return []
    }
    return startCategories.length > 0 ? startCategories : ['character']
  }, [context, externalCategories, effectiveExtractFirst, startCatMode, startCategories])

  const refCountByCategory = useMemo(() => {
    const map = new Map<StyleAssetCategory, number>()
    for (const r of references) {
      if (r.category !== 'auto') {
        map.set(r.category, (map.get(r.category) ?? 0) + 1)
      }
    }
    return map
  }, [references])

  const canRequireCsd = useMemo(() => {
    if (!csdEnabled) return false
    if (effectiveExtractFirst) {
      const candidateCats: StyleReferenceCategory[] = references.map((r) => r.category)
      if (references.length === 0 && hasCharacterRef) {
        candidateCats.push('character')
      }
      if (candidateCats.length === 0) return false
      if (effectiveCategories.length === 0) return true
      return candidateCats.some((cat) => cat === 'auto' || effectiveCategories.includes(cat))
    }
    return effectiveCategories.some((cat) => (refCountByCategory.get(cat) ?? 0) > 0)
  }, [
    csdEnabled,
    effectiveExtractFirst,
    references,
    hasCharacterRef,
    effectiveCategories,
    refCountByCategory,
  ])

  useEffect(() => {
    if (!canRequireCsd) setTargetCsdErr(null)
  }, [canRequireCsd])

  // Estimate live costs using the shared pricing hook (matches backend guards!)
  const { estimateImage, estimateText } = useStudioPricing()
  const previewSampleCount = useMemo(() => {
    if (effectiveCategories.length === 1) return 2
    if (effectiveCategories.length > 1) return effectiveCategories.length
    const distinctLabeled = refCountByCategory.size
    return distinctLabeled > 1 ? distinctLabeled : 2
  }, [effectiveCategories, refCountByCategory])

  const estimatedExtractUsd = effectiveExtractFirst
    ? estimateText('style_extract', {
        imageCount: Math.max(1, Math.min(10, references.length || 1)),
        expectedOutputTokens: 1600,
      })
    : 0
  const estimatedRoundUsd =
    previewSampleCount * estimateImage('1K', 'style_iterate') +
    estimateText('style_evaluate', {
      imageCount: Math.min(8, references.length) + previewSampleCount,
      expectedOutputTokens: 1600,
    })
  const benchmarkSlotsCount = benchmarkMode === 'character_pair' ? 2 : 7
  const estimatedBenchmarkUsd = autoRunBenchmark
    ? benchmarkSlotsCount * estimateImage('1K', 'style_benchmark') +
      estimateText('style_benchmark_audit', {
        imageCount: benchmarkSlotsCount,
        expectedOutputTokens: 1400,
      })
    : 0

  const effectiveTargetCsd = canRequireCsd ? targetCsd : null
  const previewConfig: StyleAutoLoopConfig = useMemo(
    () => ({
      categories: effectiveCategories,
      targetOverallScore: targetScore,
      targetCsdScore: effectiveTargetCsd,
      maxRounds,
      maxBudgetUsd,
      maxStaleRounds,
      autoExtractFirst: effectiveExtractFirst,
      autoRunBenchmark,
      benchmarkMode,
    }),
    [
      effectiveCategories,
      targetScore,
      effectiveTargetCsd,
      maxRounds,
      maxBudgetUsd,
      maxStaleRounds,
      effectiveExtractFirst,
      autoRunBenchmark,
      benchmarkMode,
    ]
  )

  const allUnlimited =
    targetScore === null &&
    effectiveTargetCsd === null &&
    maxRounds === null &&
    maxBudgetUsd === null &&
    maxStaleRounds === null

  const rounds = pack.iterations ?? []
  const lastAuto = pack.lastAutoLoop ?? null
  const isRunning = Boolean(autoIterateJob && autoIterateJob.state === 'running')
  const hasConflictingPackJob = useMemo(() => {
    const packLock = `style:${pack.id}`
    return activeJobs.some(
      (j) =>
        j.state === 'running' &&
        j.id !== autoIterateJob?.id &&
        j.kind !== 'style.pitch' &&
        j.locks.some((l) => l === packLock || l.startsWith(`${packLock}/`))
    )
  }, [activeJobs, pack.id, autoIterateJob?.id])
  const controlsDisabled = isStyleLocked || isRunning || submitting || hasConflictingPackJob

  // Input handlers (clear error on valid typing; validate strictly on blur/submit)
  const parseScore = (raw: string) =>
    parseNullableNumberInput(raw, { min: 1, max: 100, integer: true, label: '目标综合分' })
  const parseCsd = (raw: string) =>
    parseNullableNumberInput(raw, { min: 1, max: 100, integer: true, label: '目标 CSD 分' })
  const parseRounds = (raw: string) =>
    parseNullableNumberInput(raw, { min: 1, integer: true, label: '最大轮次' })
  const parseBudget = (raw: string) =>
    parseNullableNumberInput(raw, { min: 0.05, decimals: 2, label: '预算上限' })
  const parseStale = (raw: string) =>
    parseNullableNumberInput(raw, { min: 1, integer: true, label: '连续无提升轮数' })

  const handleToggleStartCat = (cat: StyleAssetCategory) => {
    setStartCategories((prev) => {
      if (prev.includes(cat)) {
        return prev.length > 1 ? prev.filter((c) => c !== cat) : prev
      }
      return [...prev, cat]
    })
  }

  const handleSubmit = async () => {
    if (apiKeyMissing || isStyleLocked) return

    const rScore = parseScore(targetScoreRaw)
    const rCsd = canRequireCsd ? parseCsd(targetCsdRaw) : { ok: true as const, value: null }
    const rRounds = parseRounds(maxRoundsRaw)
    const rBudget = parseBudget(maxBudgetRaw)
    const rStale = parseStale(maxStaleRaw)

    setTargetScoreErr(rScore.ok ? null : rScore.error)
    setTargetCsdErr(rCsd.ok ? null : rCsd.error)
    setMaxRoundsErr(rRounds.ok ? null : rRounds.error)
    setMaxBudgetErr(rBudget.ok ? null : rBudget.error)
    setMaxStaleErr(rStale.ok ? null : rStale.error)

    if (!rScore.ok) {
      scoreInputRef.current?.focus()
      return
    }
    if (!rCsd.ok) {
      csdInputRef.current?.focus()
      return
    }
    if (!rRounds.ok) {
      roundsInputRef.current?.focus()
      return
    }
    if (!rBudget.ok) {
      budgetInputRef.current?.focus()
      return
    }
    if (!rStale.ok) {
      staleInputRef.current?.focus()
      return
    }

    const filteredCustom: Record<string, string> = {}
    if (customSubjects && effectiveCategories.length > 0) {
      const plannedKeys =
        effectiveCategories.length === 1
          ? DEFAULT_ITERATION_SUBJECTS[effectiveCategories[0]].map((s) => s.key)
          : effectiveCategories.map((c) => DEFAULT_ITERATION_SUBJECTS[c][0].key)
      for (const k of plannedKeys) {
        const val = customSubjects[k]?.trim()
        if (val) filteredCustom[k] = val
      }
    }

    setSubmitting(true)
    try {
      await onRunAutoIterate({
        config: {
          categories: effectiveCategories,
          targetOverallScore: rScore.value,
          targetCsdScore: rCsd.value,
          maxRounds: rRounds.value,
          maxBudgetUsd: rBudget.value,
          maxStaleRounds: rStale.value,
          autoExtractFirst: effectiveExtractFirst,
          autoRunBenchmark,
          ...(autoRunBenchmark ? { benchmarkMode } : {}),
        },
        ...(Object.keys(filteredCustom).length > 0 ? { customSubjects: filteredCustom } : {}),
      })
    } finally {
      setSubmitting(false)
    }
  }

  // Disabled reasons
  const missingExtractSource = effectiveExtractFirst && !canExtract
  const missingTags = !effectiveExtractFirst && !hasExistingTags
  const disabledReason = isStyleLocked
    ? '该风格包已锁定，请先点击「解锁继续微调」'
    : missingExtractSource
      ? '请先上传 1~10 张参考图（或选择已有角色定妆图）'
      : missingTags
        ? '请先在第 1 步添加/反推风格标签，或勾选「① 先自动反推参考图」'
        : undefined

  // Only show total estimated button badge when rounds are bounded (avoid misleading 1-round price for unlimited!)
  const boundedEstimateUsd =
    maxRounds !== null
      ? (() => {
          const rawTotal = estimatedExtractUsd + estimatedRoundUsd * maxRounds + estimatedBenchmarkUsd
          return maxBudgetUsd !== null ? Math.min(rawTotal, maxBudgetUsd) : rawTotal
        })()
      : null

  const lastAutoPureCsd = Boolean(
    lastAuto &&
      lastAuto.config.targetOverallScore === null &&
      lastAuto.config.targetCsdScore != null
  )
  const bestRoundTargetId =
    lastAuto?.bestRoundId && rounds.some((r) => r.id === lastAuto.bestRoundId)
      ? lastAuto.bestRoundId
      : null
  const bestRoundTargetNum = bestRoundTargetId ? (lastAuto?.bestRoundNumber ?? null) : null
  const bestRoundTargetLabel = bestRoundTargetId
    ? lastAutoPureCsd
      ? (lastAuto?.bestRoundCsdScore ?? lastAuto?.bestCsdScore) != null
        ? `CSD ${lastAuto?.bestRoundCsdScore ?? lastAuto?.bestCsdScore}分`
        : null
      : (lastAuto?.bestRoundScore ?? lastAuto?.bestScore) != null
        ? `${lastAuto?.bestRoundScore ?? lastAuto?.bestScore}分`
        : null
    : null

  return (
    <section className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-950/15 p-3.5">
      <fieldset disabled={controlsDisabled} className="space-y-3">
        <legend className="flex w-full flex-wrap items-center justify-between gap-2 pb-1">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-100">
            <Bot className="size-3.5 text-emerald-300" aria-hidden="true" />
            <span>
              {context === 'start'
                ? '全流程 Auto 模式（参考图反推 → 自动循环打磨 → 可选试样体检）'
                : 'Auto 全自动打磨（按条件自动出图 → 评分 → 采纳未锁建议 → 循环）'}
            </span>
          </span>
          <span className="text-[11px] font-normal text-emerald-200/80">
            每阶段/每轮自动落盘 · 随时可取消 · 已锁标签 🔒 绝对不动
          </span>
        </legend>

        {/* Pipeline Stage Controls */}
        <div className="space-y-2 rounded-lg border border-slate-800/80 bg-[#0D111A] p-2.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {canExtract && (
              <div className="inline-flex items-center gap-1.5">
                <input
                  id={`${uid}-stage-extract`}
                  name="autoExtractFirst"
                  type="checkbox"
                  checked={effectiveExtractFirst}
                  disabled={controlsDisabled || !hasExistingTags}
                  onChange={(e) => setAutoExtractFirst(e.target.checked)}
                  className="size-3.5 cursor-pointer accent-emerald-400 disabled:cursor-not-allowed"
                />
                <label
                  htmlFor={`${uid}-stage-extract`}
                  className="cursor-pointer font-medium text-slate-200"
                >
                  ① 先自动反推参考图
                  {!hasExistingTags ? '（尚无标签，必选）' : pack.tags.some((t) => t.locked) ? '（增量保锁）' : ''}
                </label>
              </div>
            )}

            <div className="inline-flex items-center gap-1.5 text-emerald-200">
              <CheckCircle2 className="size-3.5 text-emerald-400" aria-hidden="true" />
              <span className="font-medium">② 自动循环打磨还原</span>
            </div>

            <div className="inline-flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1.5">
                <input
                  id={`${uid}-stage-benchmark`}
                  name="autoRunBenchmark"
                  type="checkbox"
                  checked={autoRunBenchmark}
                  disabled={controlsDisabled}
                  onChange={(e) => setAutoRunBenchmark(e.target.checked)}
                  className="size-3.5 cursor-pointer accent-emerald-400 disabled:cursor-not-allowed"
                />
                <label
                  htmlFor={`${uid}-stage-benchmark`}
                  className="cursor-pointer font-medium text-slate-200"
                >
                  ③ 结束后自动生成试样并体检
                </label>
              </div>

              {autoRunBenchmark && (
                <div
                  role="group"
                  aria-label="自动试样规格"
                  className="inline-flex items-center rounded border border-slate-800 bg-[#111622] p-0.5 text-[10px]"
                >
                  <button
                    type="button"
                    aria-pressed={benchmarkMode === 'full_7_panel'}
                    onClick={() => setBenchmarkMode('full_7_panel')}
                    className={cn(
                      'cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors',
                      benchmarkMode === 'full_7_panel'
                        ? 'bg-emerald-500/20 text-emerald-100'
                        : 'text-slate-400 hover:text-slate-200'
                    )}
                  >
                    7 槽全品类
                  </button>
                  <button
                    type="button"
                    aria-pressed={benchmarkMode === 'character_pair'}
                    onClick={() => setBenchmarkMode('character_pair')}
                    className={cn(
                      'cursor-pointer rounded px-1.5 py-0.5 font-medium transition-colors',
                      benchmarkMode === 'character_pair'
                        ? 'bg-emerald-500/20 text-emerald-100'
                        : 'text-slate-400 hover:text-slate-200'
                    )}
                  >
                    双角色快测
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Step 1 Category Selection (Auto from refs vs Custom) */}
          {context === 'start' && (
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-2">
              <span className="text-[10px] font-medium text-slate-400">打磨品类：</span>
              {effectiveExtractFirst && (
                <button
                  type="button"
                  aria-pressed={startCatMode === 'auto'}
                  onClick={() => setStartCatMode('auto')}
                  className={cn(
                    'cursor-pointer rounded border px-2 py-0.5 text-[10px] transition-colors',
                    startCatMode === 'auto'
                      ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                      : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                  )}
                >
                  按参考图品类自动选择（推荐）
                </button>
              )}
              <button
                type="button"
                aria-pressed={!effectiveExtractFirst || startCatMode === 'custom'}
                onClick={() => setStartCatMode('custom')}
                className={cn(
                  'cursor-pointer rounded border px-2 py-0.5 text-[10px] transition-colors',
                  !effectiveExtractFirst || startCatMode === 'custom'
                    ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
                    : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                )}
              >
                手动指定品类
              </button>

              {(!effectiveExtractFirst || startCatMode === 'custom') && (
                <div className="flex flex-wrap items-center gap-1">
                  {STYLE_ASSET_CATEGORIES.map((cat) => {
                    const picked = startCategories.includes(cat.id)
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        aria-pressed={picked}
                        onClick={() => handleToggleStartCat(cat.id)}
                        className={cn(
                          'cursor-pointer rounded border px-2 py-0.5 text-[10px] transition-colors',
                          picked
                            ? 'border-amber-400/70 bg-amber-500/18 text-amber-100'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        )}
                      >
                        {STYLE_CATEGORY_BY_ID[cat.id].shortLabel}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 5 Configurable Limits (ALL support custom values OR ∞ Unlimited) */}
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          <NullableNumberField
            id={`${uid}-target-score`}
            name="targetOverallScore"
            label="目标 Gemini 综合分"
            badgeText={targetScore === null ? '不设上限' : `≥ ${targetScore} 分`}
            badgeColorCls={targetScore === null ? 'text-amber-200' : 'text-emerald-300'}
            rawValue={targetScoreRaw}
            numericValue={targetScore}
            disabled={controlsDisabled}
            helperText={
              targetScore === null
                ? '不按 Gemini 综合分提前停止'
                : '达到或超过此分即判定画风达标（1~100）'
            }
            errorText={targetScoreErr}
            presets={[
              { label: '80', value: 80 },
              { label: '85', value: 85 },
              { label: '90', value: 90 },
            ]}
            inputRef={(el) => {
              scoreInputRef.current = el
            }}
            onRawChange={(raw) => {
              setTargetScoreRaw(raw)
              const parsed = parseScore(raw)
              if (parsed.ok) {
                setTargetScore(parsed.value)
                setTargetScoreErr(null)
              }
            }}
            onBlurValidate={() => {
              const parsed = parseScore(targetScoreRaw)
              if (parsed.ok) {
                setTargetScore(parsed.value)
                setTargetScoreRaw(formatNumDraft(parsed.value))
                setTargetScoreErr(null)
              } else {
                setTargetScoreErr(parsed.error)
              }
            }}
            onSelectValue={(val) => {
              setTargetScore(val)
              setTargetScoreRaw(formatNumDraft(val))
              setTargetScoreErr(null)
            }}
          />

          <NullableNumberField
            id={`${uid}-target-csd`}
            name="targetCsdScore"
            label="目标 CSD 客观相似度"
            badgeText={
              !canRequireCsd
                ? '不可用'
                : effectiveTargetCsd === null
                  ? '不设上限'
                  : `≥ ${effectiveTargetCsd} 分`
            }
            badgeColorCls={
              !canRequireCsd
                ? 'text-slate-500'
                : effectiveTargetCsd === null
                  ? 'text-amber-200'
                  : 'text-violet-300'
            }
            rawValue={canRequireCsd ? targetCsdRaw : ''}
            numericValue={effectiveTargetCsd}
            disabled={controlsDisabled || !canRequireCsd}
            helperText={
              !csdEnabled
                ? '设置中已关闭本地 CSD 评分'
                : !canRequireCsd
                  ? effectiveExtractFirst && references.length === 0 && !hasCharacterRef
                    ? '上传参考图或选择角色后可设 CSD 停止条件'
                    : '选定品类暂无同品类参考图，暂不可设 CSD 停止条件'
                  : effectiveTargetCsd === null
                    ? '仅作展示参考，不作为停止门控'
                    : targetScore !== null
                      ? '需与 Gemini 分同时达标才停止'
                      : '仅按 CSD 达标即停止'
            }
            errorText={canRequireCsd ? targetCsdErr : null}
            presets={[
              { label: '70', value: 70 },
              { label: '75', value: 75 },
              { label: '80', value: 80 },
            ]}
            inputRef={(el) => {
              csdInputRef.current = el
            }}
            onRawChange={(raw) => {
              setTargetCsdRaw(raw)
              const parsed = parseCsd(raw)
              if (parsed.ok) {
                setTargetCsd(parsed.value)
                setTargetCsdErr(null)
              }
            }}
            onBlurValidate={() => {
              if (!canRequireCsd) return
              const parsed = parseCsd(targetCsdRaw)
              if (parsed.ok) {
                setTargetCsd(parsed.value)
                setTargetCsdRaw(formatNumDraft(parsed.value))
                setTargetCsdErr(null)
              } else {
                setTargetCsdErr(parsed.error)
              }
            }}
            onSelectValue={(val) => {
              setTargetCsd(val)
              setTargetCsdRaw(formatNumDraft(val))
              setTargetCsdErr(null)
            }}
          />

          <NullableNumberField
            id={`${uid}-max-rounds`}
            name="maxRounds"
            label="最大打磨轮次"
            badgeText={maxRounds === null ? '不设上限' : `≤ ${maxRounds} 轮`}
            rawValue={maxRoundsRaw}
            numericValue={maxRounds}
            disabled={controlsDisabled}
            helperText="留空或点不设上限，支持填任意正整数"
            errorText={maxRoundsErr}
            presets={[
              { label: '3 轮', value: 3 },
              { label: '5 轮', value: 5 },
              { label: '10 轮', value: 10 },
            ]}
            inputRef={(el) => {
              roundsInputRef.current = el
            }}
            onRawChange={(raw) => {
              setMaxRoundsRaw(raw)
              const parsed = parseRounds(raw)
              if (parsed.ok) {
                setMaxRounds(parsed.value)
                setMaxRoundsErr(null)
              }
            }}
            onBlurValidate={() => {
              const parsed = parseRounds(maxRoundsRaw)
              if (parsed.ok) {
                setMaxRounds(parsed.value)
                setMaxRoundsRaw(formatNumDraft(parsed.value))
                setMaxRoundsErr(null)
              } else {
                setMaxRoundsErr(parsed.error)
              }
            }}
            onSelectValue={(val) => {
              setMaxRounds(val)
              setMaxRoundsRaw(formatNumDraft(val))
              setMaxRoundsErr(null)
            }}
          />

          <NullableNumberField
            id={`${uid}-max-budget`}
            name="maxBudgetUsd"
            label="总预算上限 (USD)"
            badgeText={maxBudgetUsd === null ? '不设上限' : `≤ $${maxBudgetUsd.toFixed(2)}`}
            rawValue={maxBudgetRaw}
            numericValue={maxBudgetUsd}
            allowDecimal
            disabled={controlsDisabled}
            helperText="覆盖反推 + 打磨 + 试样全程花费（支持小数，无封顶）"
            errorText={maxBudgetErr}
            presets={[
              { label: '$0.50', value: 0.5 },
              { label: '$1.00', value: 1.0 },
              { label: '$3.00', value: 3.0 },
            ]}
            inputRef={(el) => {
              budgetInputRef.current = el
            }}
            onRawChange={(raw) => {
              setMaxBudgetRaw(raw)
              const parsed = parseBudget(raw)
              if (parsed.ok) {
                setMaxBudgetUsd(parsed.value)
                setMaxBudgetErr(null)
              }
            }}
            onBlurValidate={() => {
              const parsed = parseBudget(maxBudgetRaw)
              if (parsed.ok) {
                setMaxBudgetUsd(parsed.value)
                setMaxBudgetRaw(formatNumDraft(parsed.value, 2))
                setMaxBudgetErr(null)
              } else {
                setMaxBudgetErr(parsed.error)
              }
            }}
            onSelectValue={(val) => {
              setMaxBudgetUsd(val)
              setMaxBudgetRaw(formatNumDraft(val, 2))
              setMaxBudgetErr(null)
            }}
          />

          <NullableNumberField
            id={`${uid}-max-stale`}
            name="maxStaleRounds"
            label="连续无提升早停"
            badgeText={maxStaleRounds === null ? '不设上限' : `连续 ${maxStaleRounds} 轮`}
            rawValue={maxStaleRaw}
            numericValue={maxStaleRounds}
            disabled={controlsDisabled}
            helperText="连续 N 轮未超过历史最高分即自动止损"
            errorText={maxStaleErr}
            presets={[
              { label: '2 轮', value: 2 },
              { label: '3 轮', value: 3 },
              { label: '5 轮', value: 5 },
            ]}
            inputRef={(el) => {
              staleInputRef.current = el
            }}
            onRawChange={(raw) => {
              setMaxStaleRaw(raw)
              const parsed = parseStale(raw)
              if (parsed.ok) {
                setMaxStaleRounds(parsed.value)
                setMaxStaleErr(null)
              }
            }}
            onBlurValidate={() => {
              const parsed = parseStale(maxStaleRaw)
              if (parsed.ok) {
                setMaxStaleRounds(parsed.value)
                setMaxStaleRaw(formatNumDraft(parsed.value))
                setMaxStaleErr(null)
              } else {
                setMaxStaleErr(parsed.error)
              }
            }}
            onSelectValue={(val) => {
              setMaxStaleRounds(val)
              setMaxStaleRaw(formatNumDraft(val))
              setMaxStaleErr(null)
            }}
          />

          {/* Compact Cost Breakdown Card */}
          <div className="flex flex-col justify-between rounded-lg border border-slate-800/80 bg-[#0D111A] p-2.5 text-[11px]">
            <div className="font-medium text-slate-200">预估费用参考</div>
            <div className="mt-1 space-y-0.5 text-[10px] text-slate-400 tabular-nums">
              {effectiveExtractFirst && (
                <div className="flex items-center justify-between gap-2">
                  <span>① 反推参考图</span>
                  <span className="font-mono text-slate-200">{formatUsdApprox(estimatedExtractUsd)}</span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span>② 每轮打磨（{previewSampleCount} 张+打分）</span>
                <span className="font-mono text-amber-200">{formatUsdApprox(estimatedRoundUsd)}/轮</span>
              </div>
              {autoRunBenchmark && (
                <div className="flex items-center justify-between gap-2">
                  <span>③ 自动试样（{benchmarkSlotsCount} 槽+体检）</span>
                  <span className="font-mono text-cyan-200">{formatUsdApprox(estimatedBenchmarkUsd)}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </fieldset>

      {/* One-line Rules Preview + Unlimited Warning */}
      <div className="space-y-1.5 rounded-lg border border-slate-800/80 bg-[#0D111A]/90 px-3 py-2 text-[11px]">
        <div className="text-slate-300">
          {formatAutoLoopRulesSummary(previewConfig, {
            autoCategoryHint: effectiveExtractFirst && effectiveCategories.length === 0,
          })}
        </div>
        {allUnlimited && !isRunning && (
          <div className="flex items-start gap-1.5 text-amber-200">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              当前 5 项条件均设为「不设上限」：系统会持续循环打磨，直到没有可自动采纳的新建议，或你手动点击停止。
            </span>
          </div>
        )}
      </div>

      {/* Live Status & Launch CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="status"
          aria-live="polite"
          className="min-w-[220px] flex-1 text-[11px] leading-relaxed text-emerald-200/90"
        >
          {isRunning && autoIterateJob ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>
                {autoIterateJob.items[0]?.progressMessage || '正在执行全流程 Auto 模式…'}（累计花费{' '}
                <span className="font-mono font-semibold tabular-nums">
                  {formatUsd(autoIterateJob.costUsd)}
                </span>
                {maxBudgetUsd !== null ? ` / $${maxBudgetUsd.toFixed(2)}` : ''}）
              </span>
              {context === 'start' && rounds.length > 0 && onJumpToStep && (
                <button
                  type="button"
                  onClick={() => onJumpToStep('iterate')}
                  className="inline-flex cursor-pointer items-center gap-0.5 text-cyan-300 underline underline-offset-2 hover:text-cyan-100"
                >
                  <span>去 ② 实时看打磨记录 ({rounds.length} 轮)</span>
                  <ArrowRight className="size-3" aria-hidden="true" />
                </button>
              )}
            </div>
          ) : (
            <span>
              单轮约 <strong className="font-mono text-amber-200">{formatUsdApprox(estimatedRoundUsd)}</strong>
              {maxRounds === null ? ' · 轮次不设上限' : ` · 至多 ${maxRounds} 轮`}
              {maxBudgetUsd !== null ? ` · 总预算 ≤ $${maxBudgetUsd.toFixed(2)}` : ' · 预算不设上限'}
            </span>
          )}
        </div>

        <div className="shrink-0">
          <GenerateButton
            label={
              effectiveExtractFirst || autoRunBenchmark ? '启动全流程 Auto 模式' : '启动 Auto 自动打磨'
            }
            icon={<Bot className="size-3.5 shrink-0" aria-hidden="true" />}
            estimatedCostUsd={boundedEstimateUsd}
            apiKeyMissing={apiKeyMissing}
            submitting={submitting}
            job={autoIterateJob}
            requestedLocks={[`style:${pack.id}`]}
            activeJobs={activeJobs}
            disabled={isStyleLocked || missingExtractSource || missingTags}
            disabledReason={disabledReason}
            onClick={handleSubmit}
            onCancel={autoIterateJob ? () => onCancelJob(autoIterateJob.id) : undefined}
            variant="primary"
            size="sm"
          />
        </div>
      </div>

      {/* Last Auto Run Summary Banner with Fast Jump to Best Round & Benchmark */}
      {lastAuto && !isRunning && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-[11px]"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={cn(
                'shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold',
                AUTO_STOP_REASON_LABELS[lastAuto.stopReason].cls
              )}
            >
              上次 Auto：{AUTO_STOP_REASON_LABELS[lastAuto.stopReason].label}
            </span>
            <span className="text-slate-200">{lastAuto.message}</span>
            {lastAuto.benchmarkCompleted && (
              <span className="rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200">
                已自动生成试样
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[10px] text-slate-400 tabular-nums">
              采纳 {lastAuto.appliedSuggestionCount} 条
              {lastAuto.skippedLockedSuggestionCount > 0
                ? ` · 跳过 ${lastAuto.skippedLockedSuggestionCount} 条锁定项`
                : ''}
            </span>

            {bestRoundTargetId && bestRoundTargetNum !== null && onJumpToRound && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onJumpToRound(bestRoundTargetId)}
                className="border-amber-400/50 bg-amber-500/12 text-amber-100 hover:bg-amber-500/22"
              >
                <Trophy className="size-3 text-amber-300" aria-hidden="true" />
                <span>
                  回看最高分第 #{bestRoundTargetNum} 轮
                  {bestRoundTargetLabel ? ` (${bestRoundTargetLabel})` : ''}
                </span>
              </Button>
            )}

            {context === 'start' && lastAuto.benchmarkCompleted && onJumpToStep && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onJumpToStep('benchmark')}
                className="border-cyan-500/45 bg-cyan-500/12 text-cyan-100 hover:bg-cyan-500/22"
              >
                <span>查看 ③ 试样结果</span>
                <ArrowRight className="size-3" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
