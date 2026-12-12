import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Bot,
  Check,
  Compass,
  Expand,
  GitBranch,
  ImagePlus,
  Loader2,
  Lock,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import {
  STYLE_ASSET_CATEGORIES,
  STYLE_CATEGORY_BY_ID,
  STYLE_DIMENSION_BY_ID,
} from '@shared/styleTagPresets'
import {
  type StyleArtRoute,
  type StyleAssetCategory,
  type StyleAutoLoopConfig,
  type StyleDirectionProposal,
  type StylePack,
  type StyleReferenceCategory,
  type StyleTag,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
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
import { StyleAutoModePanel } from '../components/StyleAutoModePanel'
import { TagBoard } from '../components/TagBoard'
import {
  countPackOverrides,
  isPixelCategoryRender,
  type OverrideRevertSection,
} from '../styleHelpers'

export const MAX_STYLE_REFERENCES = 10

export interface StyleReferenceItem {
  id: string
  url: string
  label?: string
  category: StyleReferenceCategory
}

export interface ExtractCharacterOption {
  gameId: string
  gameName: string
  characterId: string
  characterName: string
}

export interface StartStepProps {
  pack: StylePack
  references: readonly StyleReferenceItem[]
  characterOptions: readonly ExtractCharacterOption[]
  apiKeyMissing: boolean
  isStyleLocked?: boolean
  isJobRunning: boolean
  isTagMutatingJobRunning: boolean
  uploadingRef: boolean
  extractJob: JobRecord | null
  brainstormJob: JobRecord | null
  autoIterateJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  csdEnabled: boolean
  onNameChange: (name: string) => void
  onUnlockPack?: () => void | Promise<void>
  onAddTag: (tag: StyleTag) => void
  onUpdateTag: (tagId: string, patch: Partial<Omit<StyleTag, 'id'>>) => void
  onRemoveTag: (tagId: string) => void
  onToggleTagLock: (tagId: string) => void
  onSetAllTagsLocked: (locked: boolean) => void
  onAddBlacklistTag: (tag: string) => void
  onRemoveBlacklistTag: (tag: string) => void
  onRevertOverrideSection: (section: OverrideRevertSection) => Promise<void>
  onSelectStylePack: (styleId: string) => void
  onUploadReferenceFiles: (files: FileList) => Promise<void>
  onUpdateReferenceCategory: (refId: string, category: StyleReferenceCategory) => Promise<void>
  onRemoveReference: (refId: string) => Promise<void>
  onExtractStyle: (params: {
    referenceIds?: string[]
    characterRef?: { gameId: string; characterId: string }
    note?: string
    incremental?: boolean
    preferredArtRoute?: StyleArtRoute
  }) => Promise<void>
  onBrainstormDirections: (params: {
    prompt: string
    previewCategory: StyleAssetCategory
    artRoute?: StyleArtRoute
  }) => Promise<void>
  onRunAutoIterate: (params: {
    config: StyleAutoLoopConfig
    referenceIds?: string[]
    sourceGameId?: string
    sourceCharacterId?: string
    extractNote?: string
    preferredArtRoute?: StyleArtRoute
    customSubjects?: Record<string, string>
  }) => Promise<void>
  onApplyBrainstormProposal: (proposalId: string) => Promise<void>
  onDeriveBrainstormProposal: (proposalId: string) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onJumpToStep: (step: 'iterate' | 'benchmark') => void
  onJumpToRound: (roundId: string) => void
}

const BRAINSTORM_SAMPLE_PROMPTS = [
  { label: '黑暗奇幻战棋', text: '哥特风黑暗奇幻策略战棋 RPG，烛火照耀的古堡地牢与精致厚涂铠甲' },
  { label: '治愈浮空岛种田', text: '温暖清新的吉卜力感浮空岛生活模拟种田游戏，阳光柔和、色彩明快' },
  { label: '水墨国风武侠', text: '写意宣纸水墨与朱砂青绿点缀的横版东方武侠动作游戏，飘逸侠气' },
  { label: '雨夜赛博像素', text: '近未来霓虹雨夜侦探推理像素 RPG，冷蓝暗调与高对比霓虹光影' },
] as const

export function StartStep({
  pack,
  references,
  characterOptions,
  apiKeyMissing,
  isStyleLocked = false,
  isJobRunning,
  isTagMutatingJobRunning,
  uploadingRef,
  extractJob,
  brainstormJob,
  autoIterateJob,
  activeJobs,
  csdEnabled,
  onNameChange,
  onUnlockPack,
  onAddTag,
  onUpdateTag,
  onRemoveTag,
  onToggleTagLock,
  onSetAllTagsLocked,
  onAddBlacklistTag,
  onRemoveBlacklistTag,
  onRevertOverrideSection,
  onSelectStylePack,
  onUploadReferenceFiles,
  onUpdateReferenceCategory,
  onRemoveReference,
  onExtractStyle,
  onBrainstormDirections,
  onRunAutoIterate,
  onApplyBrainstormProposal,
  onDeriveBrainstormProposal,
  onCancelJob,
  onJumpToStep,
  onJumpToRound,
}: StartStepProps) {
  const [startMode, setStartMode] = useState<'refs' | 'brainstorm'>(() =>
    references.length === 0 && (pack.brainstormProposals?.length ?? 0) > 0 ? 'brainstorm' : 'refs'
  )
  const [autoModeOpen, setAutoModeOpen] = useState<boolean>(() =>
    Boolean(autoIterateJob || pack.lastAutoLoop)
  )
  const [extractNote, setExtractNote] = useState('')
  const [selectedCharKey, setSelectedCharKey] = useState('')
  const [submittingExtract, setSubmittingExtract] = useState(false)
  const [brainstormPrompt, setBrainstormPrompt] = useState('')
  const [brainstormCategory, setBrainstormCategory] = useState<StyleAssetCategory>('character')
  const [submittingBrainstorm, setSubmittingBrainstorm] = useState(false)
  const [applyingProposalId, setApplyingProposalId] = useState<string | null>(null)
  const [derivingProposalId, setDerivingProposalId] = useState<string | null>(null)
  const [lightboxProposal, setLightboxProposal] = useState<StyleDirectionProposal | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const isDerived = Boolean(pack.parentStylePackId)
  const overrideCount = useMemo(() => countPackOverrides(pack.overrides), [pack.overrides])
  const lockedTagsCount = useMemo(() => pack.tags.filter((t) => t.locked).length, [pack.tags])

  const selectedChar = useMemo(() => {
    if (!selectedCharKey) return null
    return (
      characterOptions.find((c) => `${c.gameId}::${c.characterId}` === selectedCharKey) ?? null
    )
  }, [characterOptions, selectedCharKey])

  const categorySummary = useMemo(() => {
    const counts = new Map<StyleReferenceCategory, number>()
    for (const r of references) {
      counts.set(r.category, (counts.get(r.category) ?? 0) + 1)
    }
    return counts
  }, [references])

  const canExtract = references.length > 0 || Boolean(selectedChar)
  const canProceed = Boolean(pack.name.trim() && pack.tags.length > 0)

  const prevAutoJobIdRef = useRef<string | null>(autoIterateJob?.id ?? null)
  useEffect(() => {
    const curId = autoIterateJob?.id ?? null
    if (curId && curId !== prevAutoJobIdRef.current) {
      setStartMode('refs')
      setAutoModeOpen(true)
    }
    prevAutoJobIdRef.current = curId
  }, [autoIterateJob?.id])

  const handleSubmitExtract = async () => {
    if (!canExtract || apiKeyMissing) return
    setSubmittingExtract(true)
    try {
      await onExtractStyle({
        referenceIds: !selectedChar
          ? references.slice(0, MAX_STYLE_REFERENCES).map((r) => r.id)
          : undefined,
        characterRef: selectedChar
          ? { gameId: selectedChar.gameId, characterId: selectedChar.characterId }
          : undefined,
        note: extractNote.trim() || undefined,
        incremental: lockedTagsCount > 0,
        preferredArtRoute: pack.techSpecs.artRoute,
      })
    } finally {
      setSubmittingExtract(false)
    }
  }

  const handleSubmitBrainstorm = async () => {
    const clean = brainstormPrompt.trim()
    if (!clean || apiKeyMissing) return
    setSubmittingBrainstorm(true)
    try {
      await onBrainstormDirections({
        prompt: clean,
        previewCategory: brainstormCategory,
        artRoute: pack.techSpecs.artRoute,
      })
    } finally {
      setSubmittingBrainstorm(false)
    }
  }

  const handleApplyProposal = async (proposalId: string) => {
    setApplyingProposalId(proposalId)
    try {
      await onApplyBrainstormProposal(proposalId)
    } finally {
      setApplyingProposalId(null)
    }
  }

  const handleDeriveProposal = async (proposalId: string) => {
    setDerivingProposalId(proposalId)
    try {
      await onDeriveBrainstormProposal(proposalId)
    } finally {
      setDerivingProposalId(null)
    }
  }

  const { estimateImage, estimateText } = useStudioPricing()
  const brainstormProposals = pack.brainstormProposals ?? []
  const brainstormEstCostUsd =
    4 * estimateImage('1K', 'style_explore') +
    estimateText('style_brainstorm', { expectedOutputTokens: 2000 })
  const extractEstCostUsd = estimateText('style_extract', {
    imageCount: Math.max(1, Math.min(10, references.length)),
    expectedOutputTokens: 1600,
  })

  return (
    <div className="space-y-4 p-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            setSelectedCharKey('')
            void onUploadReferenceFiles(e.target.files)
          }
          e.target.value = ''
        }}
      />

      {/* Locked StylePack Read-Only Guard Banner */}
      {isStyleLocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/25 px-4 py-2.5 text-xs text-amber-100">
          <div className="flex min-w-0 items-center gap-2">
            <Lock className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              该风格包已锁定为正式基准，标签修改、参考图增删与反推/发散均已锁定防误改；如需调整请先解锁。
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

      {/* Top Pack Name & Quick Next-Step Actions */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div className="flex min-w-[220px] flex-1 flex-wrap items-center gap-2.5">
          <div className="min-w-[200px] flex-1">
            <label htmlFor="style-pack-name" className="sr-only">
              风格包名称
            </label>
            <input
              id="style-pack-name"
              type="text"
              disabled={isStyleLocked || isTagMutatingJobRunning}
              value={pack.name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder="输入本游戏风格包名称，如：东方水墨仙侠 v1"
              className="w-full max-w-md rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-sm font-semibold text-white outline-none transition-colors focus-visible:border-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
            />
          </div>
          {pack.sourceSummary && (
            <span className="text-[11px] text-slate-400">来源：{pack.sourceSummary}</span>
          )}
        </div>

        {canProceed && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onJumpToStep('iterate')}
              className="border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
            >
              <span>去 ② 打磨还原</span>
              <ArrowRight className="size-3" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onJumpToStep('benchmark')}
              className="border-slate-700 bg-[#0D111A] text-slate-200 hover:border-amber-400/50 hover:text-amber-200"
            >
              <span>直接去 ③ 试样</span>
              <ArrowRight className="size-3" aria-hidden="true" />
            </Button>
          </div>
        )}
      </section>

      {/* Derived Pack Inheritance Banner */}
      {isDerived && (
        <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-500/35 bg-violet-950/20 px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-violet-100">
            <GitBranch className="size-3.5 shrink-0 text-violet-300" aria-hidden="true" />
            <span>
              派生自
              {pack.parentStylePackId ? (
                <button
                  type="button"
                  onClick={() => onSelectStylePack(pack.parentStylePackId!)}
                  className="mx-1 cursor-pointer underline decoration-violet-400/70 underline-offset-2 hover:text-white"
                >
                  {pack.parentStylePackName || pack.parentStylePackId}
                </button>
              ) : (
                '父风格'
              )}
              · 仅保存差量覆写（当前 {overrideCount} 项），其余标签与样板图实时继承父风格。
            </span>
          </div>
        </section>
      )}

      {/* Step 1A: Mode Switcher (Upload References vs No-Ref 1-Sentence Brainstorm) */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-white">
                第 1 步 · 确定画风起点
              </h2>
              <div
                role="tablist"
                aria-label="画风起手方式"
                className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={startMode === 'refs'}
                  onClick={() => setStartMode('refs')}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1 rounded px-2.5 py-0.5 font-medium transition-colors',
                    startMode === 'refs'
                      ? 'bg-amber-500/20 text-amber-200'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  <ImagePlus className="size-3" aria-hidden="true" />
                  <span>有参考图 · 上传反推 ({references.length})</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={startMode === 'brainstorm'}
                  onClick={() => setStartMode('brainstorm')}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1 rounded px-2.5 py-0.5 font-medium transition-colors',
                    startMode === 'brainstorm'
                      ? 'bg-cyan-500/20 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  <Compass className="size-3" aria-hidden="true" />
                  <span>
                    没参考图 · 一句话起手
                    {brainstormProposals.length > 0 ? ` (${brainstormProposals.length})` : ''}
                  </span>
                </button>
              </div>
            </div>
            <p className="text-xs text-slate-400">
              {startMode === 'refs'
                ? '传 1 个品类（比如只传立绘或场景）就可以先开工，跑通并锁住全局标签后，随时再补传其他品类做增量反推。'
                : '手头没有目标参考图？用一句话描述你的游戏题材与氛围，AI 会一次发散 4 个视觉差异明显的风格方向并渲染预览图供你挑选或派生对比。'}
            </p>
          </div>

          {startMode === 'refs' && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-expanded={autoModeOpen}
                onClick={() => setAutoModeOpen((v) => !v)}
                className={cn(
                  autoModeOpen || autoIterateJob
                    ? 'border-emerald-400/65 bg-emerald-500/18 text-emerald-100'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                )}
              >
                <Bot className="size-3.5" aria-hidden="true" />
                <span>{autoIterateJob ? 'Auto 全流程运行中…' : '一键 Auto 全流程'}</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isStyleLocked || uploadingRef || isJobRunning || references.length >= MAX_STYLE_REFERENCES}
                onClick={() => fileInputRef.current?.click()}
                className="border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
              >
                {uploadingRef ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ImagePlus className="size-3.5" aria-hidden="true" />
                )}
                <span>
                  上传参考图 ({references.length}/{MAX_STYLE_REFERENCES})
                </span>
              </Button>
            </div>
          )}
        </div>

        {startMode === 'brainstorm' ? (
          <div className="space-y-3 rounded-xl border border-slate-800/80 bg-[#0D111A] p-3.5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="style-brainstorm-prompt"
                  className="text-xs font-medium text-slate-200"
                >
                  用一句话描述你的游戏题材、世界观与想要的感觉
                </label>
                <div className="flex flex-wrap items-center gap-1">
                  {BRAINSTORM_SAMPLE_PROMPTS.map((sample) => (
                    <button
                      key={sample.label}
                      type="button"
                      onClick={() => setBrainstormPrompt(sample.text)}
                      className="cursor-pointer rounded border border-slate-800 bg-[#111622] px-2 py-0.5 text-[10px] text-slate-300 transition-colors hover:border-cyan-400/50 hover:text-cyan-200"
                    >
                      {sample.label}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                id="style-brainstorm-prompt"
                rows={2}
                value={brainstormPrompt}
                onChange={(e) => setBrainstormPrompt(e.target.value)}
                placeholder="例如：中世纪炼金术士经营与地牢探索结合的 2D RPG，想要温暖绘本质感但保留神秘遗迹的深邃氛围…"
                className="w-full resize-none rounded-lg border border-slate-800 bg-[#111622] px-3 py-2 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
              />
            </div>

            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="style-brainstorm-category"
                  className="block text-[11px] font-medium text-slate-300"
                >
                  预览展示品类（4 个方向画同品类方便比对）
                </label>
                <select
                  id="style-brainstorm-category"
                  value={brainstormCategory}
                  onChange={(e) => setBrainstormCategory(e.target.value as StyleAssetCategory)}
                  className="cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                >
                  {STYLE_ASSET_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}（{c.desc}）
                    </option>
                  ))}
                </select>
              </div>

              <div className="w-full sm:w-auto sm:min-w-[230px]">
                <GenerateButton
                  label="AI 发散 4 个风格方向"
                  icon={<Compass className="size-3.5 shrink-0" aria-hidden="true" />}
                  estimatedCostUsd={brainstormEstCostUsd}
                  apiKeyMissing={apiKeyMissing}
                  submitting={submittingBrainstorm}
                  job={brainstormJob}
                  requestedLocks={[`style:${pack.id}`]}
                  activeJobs={activeJobs}
                  disabled={isStyleLocked || !brainstormPrompt.trim()}
                  disabledReason={
                    isStyleLocked
                      ? '该风格包已锁定，请先点击「解锁继续微调」'
                      : !brainstormPrompt.trim()
                        ? '请先输入一句话游戏描述'
                        : undefined
                  }
                  onClick={handleSubmitBrainstorm}
                  onCancel={brainstormJob ? () => onCancelJob(brainstormJob.id) : undefined}
                  variant="primary"
                  size="sm"
                  fullWidth
                />
              </div>
            </div>

            {brainstormProposals.length > 0 && (
              <div className="space-y-2.5 border-t border-slate-800/80 pt-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-cyan-200">
                    已生成 {brainstormProposals.length} 个备选风格方向（点击图片放大查看）
                  </span>
                  <span className="text-[11px] text-slate-400">
                    选定主方向点「采用」，还想留个方案做并排比稿点「派生对照」
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {brainstormProposals.map((prop, idx) => {
                    const isPixelPrev = isPixelCategoryRender(
                      { techSpecs: { ...pack.techSpecs, artRoute: prop.artRoute, portraitRoute: prop.portraitRoute } },
                      prop.previewCategory
                    )
                    return (
                      <article
                        key={prop.id}
                        className="flex flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#111622]"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                                方向 {idx + 1}
                              </span>
                              <h3 className="truncate text-xs font-semibold text-white">
                                {prop.title}
                              </h3>
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-slate-400">
                              {prop.tagline}
                            </p>
                          </div>
                          {prop.imageUrl && (
                            <button
                              type="button"
                              aria-label={`放大查看方向 ${idx + 1}：${prop.title}`}
                              onClick={() => setLightboxProposal(prop)}
                              className="shrink-0 cursor-pointer rounded border border-slate-700 bg-[#0D111A] p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white"
                            >
                              <Expand className="size-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>

                        <div className="relative aspect-[4/3] overflow-hidden pixel-checker-sm">
                          {prop.imageUrl ? (
                            <button
                              type="button"
                              aria-label={`查看 ${prop.title} 大图`}
                              onClick={() => setLightboxProposal(prop)}
                              className="flex size-full cursor-zoom-in items-center justify-center p-2"
                            >
                              <img
                                src={prop.imageUrl}
                                alt={`${prop.title} 风格预览`}
                                loading="lazy"
                                className={cn(
                                  'max-h-full max-w-full object-contain',
                                  isPixelPrev && 'pixel-crisp'
                                )}
                              />
                            </button>
                          ) : (
                            <div className="flex size-full items-center justify-center text-xs text-slate-500">
                              预览图未就绪
                            </div>
                          )}
                        </div>

                        <div className="flex flex-1 flex-col justify-between gap-2.5 border-t border-slate-800/80 p-3">
                          <div className="space-y-1.5">
                            <p className="text-[11px] leading-relaxed text-slate-300">
                              {prop.rationale}
                            </p>
                            <div className="flex flex-wrap gap-1">
                              {prop.tags.slice(0, 6).map((t) => (
                                <span
                                  key={t.id}
                                  className="rounded border border-slate-700/80 bg-[#0D111A] px-1.5 py-0.5 text-[10px] text-slate-300"
                                >
                                  <span className="text-slate-500">
                                    {STYLE_DIMENSION_BY_ID[t.dimension]?.label}:
                                  </span>{' '}
                                  {t.label}
                                </span>
                              ))}
                              {prop.tags.length > 6 && (
                                <span className="px-1 text-[10px] text-slate-500">
                                  +{prop.tags.length - 6} 标签
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="xs"
                              disabled={isStyleLocked || isJobRunning || applyingProposalId === prop.id}
                              aria-label={`采用方向 ${idx + 1}：${prop.title}`}
                              onClick={() => void handleApplyProposal(prop.id)}
                              className="min-w-[116px] flex-1 bg-amber-400 font-semibold text-slate-950 hover:bg-amber-300"
                            >
                              {applyingProposalId === prop.id ? (
                                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                              ) : (
                                <Check className="size-3" aria-hidden="true" />
                              )}
                              <span>采用这个方向</span>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={isJobRunning || derivingProposalId === prop.id}
                              aria-label={`将方向 ${idx + 1}（${prop.title}）派生为对照风格`}
                              onClick={() => void handleDeriveProposal(prop.id)}
                              className="min-w-[116px] flex-1 border-violet-500/40 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20"
                            >
                              {derivingProposalId === prop.id ? (
                                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                              ) : (
                                <GitBranch className="size-3" aria-hidden="true" />
                              )}
                              <span>派生为对照方向</span>
                            </Button>
                          </div>
                        </div>
                      </article>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <>

        {/* Reference Upload Dropzone & Cards */}
        <div
          onDragOver={(e) => {
            e.preventDefault()
            if (!uploadingRef && references.length < MAX_STYLE_REFERENCES) setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragOver(false)
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              setSelectedCharKey('')
              void onUploadReferenceFiles(e.dataTransfer.files)
            }
          }}
          className={cn(
            'rounded-xl border border-dashed p-3 transition-colors',
            dragOver
              ? 'border-amber-400 bg-amber-500/10'
              : 'border-slate-700/90 bg-[#0D111A]/80'
          )}
        >
          {references.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
              <Upload className="size-6 text-slate-500" aria-hidden="true" />
              <div className="text-xs font-medium text-slate-200">
                拖拽 1~10 张参考图到这里，或点上方按钮选择文件（支持 PNG / JPG / WebP）
              </div>
              <p className="max-w-lg text-[11px] text-slate-400">
                参考图可以是立绘、游戏内小人、场景截图、道具图标或 UI 界面。每张图可以手动标品类，也可留给 AI 自动识别。
              </p>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={isStyleLocked || uploadingRef || isJobRunning}
                onClick={() => fileInputRef.current?.click()}
                className="mt-1 border-slate-700 bg-[#111622] text-slate-200 hover:border-amber-400/50"
              >
                选择本地图片
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Category Distribution Pills */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-400">品类分布：</span>
                {STYLE_ASSET_CATEGORIES.map((cat) => {
                  const cnt = categorySummary.get(cat.id) ?? 0
                  if (cnt === 0) return null
                  return (
                    <span
                      key={cat.id}
                      className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200 tabular-nums"
                    >
                      {cat.label} {cnt}
                    </span>
                  )
                })}
                {(categorySummary.get('auto') ?? 0) > 0 && (
                  <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-300 tabular-nums">
                    待 AI 自动识别 {categorySummary.get('auto')}
                  </span>
                )}
              </div>

              <div className="@container">
                <div className="grid grid-cols-2 gap-2.5 @md:grid-cols-3 @2xl:grid-cols-4 @4xl:grid-cols-5">
                {references.map((ref) => (
                  <div
                    key={ref.id}
                    className="group flex flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#111622]"
                  >
                    <div className="relative aspect-square overflow-hidden pixel-checker-sm">
                      <img
                        src={ref.url}
                        alt={ref.label || '风格参考图'}
                        loading="lazy"
                        className="size-full object-contain p-1.5"
                      />
                      <button
                        type="button"
                        disabled={isStyleLocked || isJobRunning}
                        aria-label={`移除参考图 ${ref.label || ref.id}`}
                        onClick={() => void onRemoveReference(ref.id)}
                        className="absolute top-1.5 right-1.5 cursor-pointer rounded bg-slate-950/85 p-1 text-slate-300 opacity-85 transition-opacity hover:text-rose-300 focus-visible:opacity-100 group-hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-35"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="space-y-1 border-t border-slate-800/80 p-2">
                      <div
                        className="truncate text-[10px] text-slate-400"
                        title={ref.label || ref.id}
                      >
                        {ref.label || ref.id}
                      </div>
                      <label htmlFor={`ref-cat-${ref.id}`} className="sr-only">
                        参考图 {ref.label || ref.id} 所属品类
                      </label>
                      <select
                        id={`ref-cat-${ref.id}`}
                        disabled={isStyleLocked || isJobRunning}
                        value={ref.category}
                        onChange={(e) =>
                          void onUpdateReferenceCategory(
                            ref.id,
                            e.target.value as StyleReferenceCategory
                          )
                        }
                        className="w-full cursor-pointer rounded border border-slate-700/90 bg-[#0D111A] px-1.5 py-1 text-[11px] text-slate-200 outline-none focus-visible:border-amber-400 disabled:opacity-50"
                      >
                        <option value="auto">自动识别品类</option>
                        {STYLE_ASSET_CATEGORIES.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Optional Existing Character Picker + Note + Extract Trigger */}
        <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-12">
          <div className={cn('space-y-1', characterOptions.length > 0 ? 'lg:col-span-6' : 'lg:col-span-8')}>
            <label htmlFor="style-extract-note" className="text-[11px] font-medium text-slate-300">
              补充方向说明（选填）
            </label>
            <input
              id="style-extract-note"
              type="text"
              value={extractNote}
              onChange={(e) => setExtractNote(e.target.value)}
              placeholder="例：重点提取厚涂光影与冷紫阴影，稍微降低一点饱和度"
              className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
            />
          </div>

          {characterOptions.length > 0 && (
            <div className="space-y-1 lg:col-span-3">
              <label htmlFor="style-extract-char" className="text-[11px] font-medium text-slate-300">
                或复用已有角色定妆图
              </label>
              <select
                id="style-extract-char"
                value={selectedCharKey}
                onChange={(e) => setSelectedCharKey(e.target.value)}
                className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus-visible:border-amber-400"
              >
                <option value="">使用上方上传的参考图</option>
                {characterOptions.map((c) => (
                  <option
                    key={`${c.gameId}::${c.characterId}`}
                    value={`${c.gameId}::${c.characterId}`}
                  >
                    {c.characterName}（{c.gameName}）
                  </option>
                ))}
              </select>
            </div>
          )}

          <div
            className={cn(
              'flex items-end',
              characterOptions.length > 0 ? 'lg:col-span-3' : 'lg:col-span-4'
            )}
          >
            <GenerateButton
              label={
                lockedTagsCount > 0
                  ? `增量反推（保留 ${lockedTagsCount} 锁标签）`
                  : '反推风格标签'
              }
              icon={
                lockedTagsCount > 0 ? (
                  <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                )
              }
              estimatedCostUsd={extractEstCostUsd}
              apiKeyMissing={apiKeyMissing}
              submitting={submittingExtract}
              job={extractJob}
              requestedLocks={[`style:${pack.id}`]}
              activeJobs={activeJobs}
              disabled={isStyleLocked || !canExtract}
              disabledReason={
                isStyleLocked
                  ? '该风格包已锁定，请先点击「解锁继续微调」'
                  : !canExtract
                    ? '请先上传至少 1 张参考图'
                    : undefined
              }
              onClick={handleSubmitExtract}
              onCancel={extractJob ? () => onCancelJob(extractJob.id) : undefined}
              variant="primary"
              size="sm"
              fullWidth
            />
          </div>
        </div>

        {lockedTagsCount > 0 && (
          <p className="flex items-center gap-1.5 text-[11px] text-emerald-300/90">
            <Lock className="size-3 shrink-0" aria-hidden="true" />
            <span>
              当前已锁定 {lockedTagsCount} 条标签：再次点击反推时会自动进入<strong>增量模式</strong>，已锁标签原封不动，只补充新上传品类的专属标签与防抄黑名单。
            </span>
          </p>
        )}

        {/* End-to-End Auto Mode Panel (Extract -> Auto Iterate -> Optional Benchmark) */}
        {autoModeOpen && (
          <StyleAutoModePanel
            context="start"
            pack={pack}
            references={references}
            hasExtractSource={canExtract}
            hasCharacterRef={Boolean(selectedChar)}
            apiKeyMissing={apiKeyMissing}
            isStyleLocked={isStyleLocked}
            csdEnabled={csdEnabled}
            autoIterateJob={autoIterateJob}
            activeJobs={activeJobs}
            onRunAutoIterate={(payload) =>
              onRunAutoIterate({
                ...payload,
                referenceIds:
                  payload.config.autoExtractFirst && !selectedChar
                    ? references.slice(0, MAX_STYLE_REFERENCES).map((r) => r.id)
                    : undefined,
                sourceGameId:
                  payload.config.autoExtractFirst && selectedChar
                    ? selectedChar.gameId
                    : undefined,
                sourceCharacterId:
                  payload.config.autoExtractFirst && selectedChar
                    ? selectedChar.characterId
                    : undefined,
                extractNote:
                  payload.config.autoExtractFirst ? extractNote.trim() || undefined : undefined,
                preferredArtRoute: payload.config.autoExtractFirst
                  ? pack.techSpecs.artRoute
                  : undefined,
              })
            }
            onCancelJob={onCancelJob}
            onJumpToStep={(step) => {
              if (step === 'iterate' || step === 'benchmark') onJumpToStep(step)
            }}
            onJumpToRound={onJumpToRound}
          />
        )}
          </>
        )}
      </section>

      {/* Step 1B: Open Editable Style Tag Board */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <TagBoard
          pack={pack}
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
      </section>

      {/* Subtle Category Coverage Hint */}
      {references.length > 0 && (
        <p className="px-1 text-[11px] text-slate-400">
          已上传品类的参考图会在下一步「打磨」和「试样」中自动参与同品类 CSD 客观画风相似度打分；未上传参考图的品类也可以正常按标签生成。
          {STYLE_ASSET_CATEGORIES.some((c) => !categorySummary.get(c.id)) && (
            <>
              {' '}
              当前已有参考图品类：
              {STYLE_ASSET_CATEGORIES.filter((c) => (categorySummary.get(c.id) ?? 0) > 0)
                .map((c: { id: StyleAssetCategory }) => STYLE_CATEGORY_BY_ID[c.id].label)
                .join('、') || '待识别'}
              。
            </>
          )}
        </p>
      )}
      {/* Lightbox for Brainstorm Direction Preview */}
      <Dialog
        open={Boolean(lightboxProposal)}
        onOpenChange={(open) => {
          if (!open) setLightboxProposal(null)
        }}
      >
        <DialogContent className="max-w-3xl border-slate-800 bg-[#0D111A] text-slate-100">
          {lightboxProposal && (
            <>
              <DialogHeader>
                <DialogTitle className="text-sm font-semibold text-white">
                  {lightboxProposal.title} — {lightboxProposal.tagline}
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-400">
                  {lightboxProposal.rationale}
                </DialogDescription>
              </DialogHeader>
              {lightboxProposal.imageUrl && (
                <div className="flex max-h-[65vh] items-center justify-center overflow-hidden rounded-lg border border-slate-800 pixel-checker p-3">
                  <img
                    src={lightboxProposal.imageUrl}
                    alt={lightboxProposal.title}
                    className="max-h-[60vh] max-w-full object-contain"
                  />
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
