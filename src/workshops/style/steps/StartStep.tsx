import { useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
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
} from '@shared/styleTagPresets'
import type {
  StyleArtRoute,
  StyleAssetCategory,
  StylePack,
  StyleReferenceCategory,
  StyleTag,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { TagBoard } from '../components/TagBoard'
import { countPackOverrides, type OverrideRevertSection } from '../styleHelpers'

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
  demoMode: boolean
  isJobRunning: boolean
  isTagMutatingJobRunning: boolean
  uploadingRef: boolean
  extractJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onNameChange: (name: string) => void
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
  onCancelJob: (jobId: string) => Promise<void>
  onJumpToStep: (step: 'iterate' | 'benchmark') => void
}

export function StartStep({
  pack,
  references,
  characterOptions,
  demoMode,
  isJobRunning,
  isTagMutatingJobRunning,
  uploadingRef,
  extractJob,
  activeJobs,
  onNameChange,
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
  onCancelJob,
  onJumpToStep,
}: StartStepProps) {
  const [extractNote, setExtractNote] = useState('')
  const [selectedCharKey, setSelectedCharKey] = useState('')
  const [submittingExtract, setSubmittingExtract] = useState(false)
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

  const handleSubmitExtract = async () => {
    if (!canExtract || demoMode) return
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
              value={pack.name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder="输入本游戏风格包名称，如：东方水墨仙侠 v1"
              className="w-full max-w-md rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-sm font-semibold text-white outline-none transition-colors focus-visible:border-amber-400"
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

      {/* Step 1A: Reference Wall (1-10 Images) & AI Tag Extraction */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">
              第 1 步 · 上传参考图并反推风格标签（最多 {MAX_STYLE_REFERENCES} 张）
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              传 1 个品类（比如只传立绘或场景）就可以先开工，跑通并锁住全局标签后，随时再补传其他品类做增量反推。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={uploadingRef || isJobRunning || references.length >= MAX_STYLE_REFERENCES}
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
        </div>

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
                disabled={uploadingRef || isJobRunning}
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

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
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
                        disabled={isJobRunning}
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
                        disabled={isJobRunning}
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
              estimatedCostUsd={0.002}
              demoMode={demoMode}
              submitting={submittingExtract}
              job={extractJob}
              requestedLocks={[`style:${pack.id}`]}
              activeJobs={activeJobs}
              disabled={!canExtract}
              disabledReason={!canExtract ? '请先上传至少 1 张参考图' : undefined}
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
      </section>

      {/* Step 1B: Open Editable Style Tag Board */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <TagBoard
          pack={pack}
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
    </div>
  )
}
