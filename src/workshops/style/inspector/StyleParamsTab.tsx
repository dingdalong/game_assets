import { useMemo, useRef, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  GitBranch,
  ImagePlus,
  Loader2,
  Lock,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
  Unlink,
  Wand2,
  X,
} from 'lucide-react'
import {
  computeCanonicalBodyPx,
  normalizeStyleCapabilities,
  PERSPECTIVE_LABELS_ZH,
  resolveWorldMetrics,
  type PerspectiveMode,
  type SpriteSize,
  type StylePack,
  type StylePortraitRoute,
  type StyleTechSpecs,
  type WorldMetricsSpec,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import type { StyleStepId } from '@shared/pipelines'
import { GenerateButton } from '@/components/GenerateButton'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { formatUsd } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  isStyleChassisLocked,
  isStyleReferenced,
  PERSPECTIVE_OPTIONS,
  type OverrideRevertSection,
} from '../styleHelpers'
import { MAX_STYLE_REFERENCES, type StyleReferenceItem } from '../steps/StartStep'

export type { StyleReferenceItem }

export interface StyleParamsTabProps {
  pack: StylePack
  currentStep: StyleStepId
  references: readonly StyleReferenceItem[]
  apiKeyMissing: boolean
  saving: boolean
  hasUnsavedChanges: boolean
  mutatingAction: boolean
  uploadingReference: boolean
  refineJob: JobRecord | null
  extractJob: JobRecord | null
  iterateJob: JobRecord | null
  benchmarkJob: JobRecord | null
  hasRunningPackJob?: boolean
  activeJobs: readonly JobRecord[]
  onPatchTechSpecs: (patch: Partial<StyleTechSpecs>) => void
  onRevertOverrideSection?: (section: OverrideRevertSection) => Promise<void>
  onSavePack: () => Promise<void>
  onUnlockPack?: () => void | Promise<void>
  onDerivePack: () => Promise<void>
  onClonePack: () => Promise<void>
  onDetachPack: () => Promise<void>
  onDeletePack: () => Promise<void>
  onUploadReferenceFile: (file: File) => Promise<void>
  onRemoveReference: (refId: string) => Promise<void>
  onRefineStyle: (instruction: string) => Promise<boolean>
  onCancelJob: (jobId: string) => Promise<void>
}

export function StyleParamsTab({
  pack,
  currentStep,
  references,
  apiKeyMissing,
  saving,
  hasUnsavedChanges,
  mutatingAction,
  uploadingReference,
  refineJob,
  extractJob,
  iterateJob,
  benchmarkJob,
  hasRunningPackJob: hasRunningPackJobProp,
  activeJobs,
  onPatchTechSpecs,
  onRevertOverrideSection,
  onSavePack,
  onUnlockPack,
  onDerivePack,
  onClonePack,
  onDetachPack,
  onDeletePack,
  onUploadReferenceFile,
  onRemoveReference,
  onRefineStyle,
  onCancelJob,
}: StyleParamsTabProps) {
  const [refineInput, setRefineInput] = useState('')
  const { estimateImage, estimateText } = useStudioPricing()
  const refineEstUsd = estimateText('style_refine', { expectedOutputTokens: 1200 })
  const iterateRoundEstUsd =
    estimateImage('1K', 'style_iterate') * 2 +
    estimateText('style_evaluate', { imageCount: 4, expectedOutputTokens: 1600 })
  const benchmarkUnitEstUsd = estimateImage('1K', 'style_benchmark')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [submittingRefine, setSubmittingRefine] = useState(false)
  const [metricsExpanded, setMetricsExpanded] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const isStyleLocked = pack.status === 'locked'
  const isDerived = Boolean(pack.parentStylePackId)
  const isChassisLocked = isStyleChassisLocked(pack)
  const isReferenced = isStyleReferenced(pack)
  const referencedGames = pack.referencedGames ?? []
  const childStylePacks = pack.childStylePacks ?? []
  const hasRunningPackJob = Boolean(
    hasRunningPackJobProp || refineJob || extractJob || iterateJob || benchmarkJob
  )
  const styleLockPath = `style:${pack.id}`
  const isPixel = pack.techSpecs.artRoute === 'pixel'

  const resolvedCaps = useMemo(
    () =>
      normalizeStyleCapabilities(
        pack.techSpecs.artRoute,
        pack.capabilities,
        pack.techSpecs.defaultSpriteSize
      ),
    [pack.techSpecs.artRoute, pack.capabilities, pack.techSpecs.defaultSpriteSize]
  )
  const tileUnitOptions = isPixel ? [16, 32, 48, 64] : [32, 64, 128]
  const wm = resolveWorldMetrics(pack, isPixel)
  const stdBodyPx = computeCanonicalBodyPx(pack.techSpecs.defaultSpriteSize, wm, 1.0)
  const hasTechOverride =
    isDerived && Boolean(pack.overrides?.techSpecs && Object.keys(pack.overrides.techSpecs).length > 0)

  const patchWm = (partial: Partial<WorldMetricsSpec>) => {
    const nextWm: WorldMetricsSpec = { ...wm, ...partial }
    onPatchTechSpecs({ tileUnitPx: nextWm.tileUnitPx, worldMetrics: nextWm })
  }

  const deleteReason = hasRunningPackJob
    ? '当前风格包有后台任务运行中，请先取消后再删除'
    : isReferenced
      ? `正被 ${referencedGames.length} 个游戏项目 / ${childStylePacks.length} 个子风格引用，不可删除`
      : null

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

  return (
    <div className="@container min-w-0 space-y-4">
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void onUploadReferenceFile(file)
          e.target.value = ''
        }}
      />

      {isStyleLocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-100">
          <div className="flex min-w-0 items-center gap-1.5">
            <Lock className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>已锁定防误改：需先解锁才能改标签/参数/参考图</span>
          </div>
          {onUnlockPack && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={mutatingAction || hasRunningPackJob}
              onClick={() => void onUnlockPack()}
              className="shrink-0 border-amber-400/50 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25"
            >
              解锁微调
            </Button>
          )}
        </div>
      )}

      {/* Technical Settings (Art Route, Portrait Route, Perspective, Sprite/Tile Sizes) */}
      <section className="space-y-3 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <fieldset disabled={isStyleLocked || hasRunningPackJob} className="space-y-3 disabled:opacity-65">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <Sliders className="size-3.5 text-cyan-300" aria-hidden="true" />
            <span>技术底盘与规格</span>
          </div>
          {hasTechOverride && onRevertOverrideSection && (
            <button
              type="button"
              disabled={mutatingAction || hasRunningPackJob}
              onClick={() => void onRevertOverrideSection('techSpecs')}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/22"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              <span>恢复继承</span>
            </button>
          )}
        </div>

        {/* Art Route */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>美术渲染路线</span>
            {isChassisLocked && (
              <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-300">
                <Lock className="size-2.5" aria-hidden="true" />
                <span>底盘锁定</span>
              </span>
            )}
          </div>
          <div
            role="group"
            aria-label="美术渲染路线"
            className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]"
          >
            {(
              [
                { id: 'hd_2d', label: '高清 2D' },
                { id: 'pixel', label: '像素艺术' },
              ] as const
            ).map((opt) => {
              const active = pack.techSpecs.artRoute === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  disabled={isChassisLocked || mutatingAction}
                  onClick={() => onPatchTechSpecs({ artRoute: opt.id })}
                  className={cn(
                    'rounded py-1 font-medium transition-colors',
                    active
                      ? opt.id === 'pixel'
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'bg-amber-500/20 text-amber-200'
                      : 'text-slate-400 hover:text-slate-200',
                    isChassisLocked ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
                  )}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
        </div>

        {/* Dual-route Portrait Route (only meaningful for pixel route) */}
        {isPixel && (
          <div className="space-y-1">
            <label htmlFor="style-portrait-route" className="text-[11px] text-slate-400">
              立绘与对话插画路线
            </label>
            <select
              id="style-portrait-route"
              disabled={mutatingAction}
              value={pack.techSpecs.portraitRoute}
              onChange={(e) =>
                onPatchTechSpecs({ portraitRoute: e.target.value as StylePortraitRoute })
              }
              className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1.5 text-xs text-slate-200 outline-none focus-visible:border-cyan-400"
            >
              <option value="match_game">跟随像素路线（全像素风格）</option>
              <option value="hd_illustration">像素小人 + 高清手绘立绘（经典 JRPG）</option>
            </select>
          </div>
        )}

        {/* Perspective */}
        <div className="space-y-1">
          <label htmlFor="style-perspective" className="text-[11px] text-slate-400">
            标准镜头视角
          </label>
          <select
            id="style-perspective"
            disabled={isChassisLocked || mutatingAction}
            value={pack.techSpecs.perspective}
            onChange={(e) =>
              onPatchTechSpecs({ perspective: e.target.value as PerspectiveMode })
            }
            className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1.5 text-xs text-slate-200 outline-none focus-visible:border-amber-400 disabled:cursor-not-allowed disabled:opacity-65"
          >
            {PERSPECTIVE_OPTIONS.map((p) => (
              <option key={p} value={p}>
                {PERSPECTIVE_LABELS_ZH[p]}
              </option>
            ))}
          </select>
        </div>

        {/* Default Sprite Size & Tile Unit */}
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label htmlFor="style-default-size" className="text-[11px] text-slate-400">
              默认角色尺寸
            </label>
            <select
              id="style-default-size"
              disabled={mutatingAction}
              value={pack.techSpecs.defaultSpriteSize}
              onChange={(e) =>
                onPatchTechSpecs({ defaultSpriteSize: Number(e.target.value) as SpriteSize })
              }
              className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-xs text-slate-200 outline-none focus-visible:border-amber-400"
            >
              {resolvedCaps.allowedSpriteSizes.map((sz) => (
                <option key={sz} value={sz}>
                  {sz}×{sz}px
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="style-tile-unit" className="text-[11px] text-slate-400">
              地砖基准 PPU
            </label>
            <select
              id="style-tile-unit"
              disabled={mutatingAction}
              value={pack.techSpecs.tileUnitPx}
              onChange={(e) => patchWm({ tileUnitPx: Number(e.target.value) })}
              className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-xs text-slate-200 outline-none focus-visible:border-amber-400"
            >
              {tileUnitOptions.map((u) => (
                <option key={u} value={u}>
                  {u}px
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Collapsible World Metrics Ruler */}
        <div className="border-t border-slate-800/80 pt-2">
          <button
            type="button"
            aria-expanded={metricsExpanded}
            onClick={() => setMetricsExpanded((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between text-[11px] text-slate-400 hover:text-slate-200"
          >
            <span>世界比例尺（标准人高 ≈ {stdBodyPx}px）</span>
            {metricsExpanded ? (
              <ChevronUp className="size-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden="true" />
            )}
          </button>

          {metricsExpanded && (
            <div className="mt-2 space-y-2 text-[11px]">
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-0.5">
                  <label htmlFor="wm-hero-tiles" className="text-[10px] text-slate-400">
                    主角身高（格）
                  </label>
                  <input
                    id="wm-hero-tiles"
                    type="number"
                    min={1}
                    max={4}
                    step={0.1}
                    value={wm.heroHeightTiles}
                    onChange={(e) =>
                      patchWm({ heroHeightTiles: Math.max(1, Math.min(4, Number(e.target.value) || 2)) })
                    }
                    className="w-full rounded border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </div>
                <div className="space-y-0.5">
                  <label htmlFor="wm-scene-heroes" className="text-[10px] text-slate-400">
                    场景屏高（人高）
                  </label>
                  <input
                    id="wm-scene-heroes"
                    type="number"
                    min={2.5}
                    max={9}
                    step={0.5}
                    value={wm.sceneHeightHeroes}
                    onChange={(e) =>
                      patchWm({
                        sceneHeightHeroes: Math.max(2.5, Math.min(9, Number(e.target.value) || 4.5)),
                      })
                    }
                    className="w-full rounded border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span>UI 基准分辨率</span>
                <span className="font-mono text-slate-300 tabular-nums">
                  {wm.uiRefWidth}×{wm.uiRefHeight}
                </span>
              </div>
            </div>
          )}
        </div>
        </fieldset>
      </section>

      {/* Quick Save & Style Lineage Actions */}
      <section className="space-y-2.5 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-100">风格包操作</span>
          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
            本地 · $0
          </span>
        </div>

        <Button
          type="button"
          size="xs"
          variant={hasUnsavedChanges ? 'default' : 'outline'}
          disabled={saving || mutatingAction || isStyleLocked || hasRunningPackJob}
          onClick={() => void onSavePack()}
          className={
            hasUnsavedChanges
              ? 'w-full justify-center bg-amber-400 font-semibold text-slate-950 hover:bg-amber-300'
              : 'w-full justify-center border-slate-700 bg-[#111622] text-slate-200 hover:border-amber-400/50 hover:text-amber-200'
          }
        >
          {saving ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="size-3.5 text-emerald-400" aria-hidden="true" />
          )}
          <span>{saving ? '保存中…' : hasUnsavedChanges ? '立即保存改动 ($0)' : '保存风格包 ($0)'}</span>
        </Button>

        <div className="grid grid-cols-1 gap-1.5 @[240px]:grid-cols-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={mutatingAction || hasRunningPackJob}
            onClick={() => void onDerivePack()}
            title="基于当前风格派生子风格（实时继承，仅存标签与规格差量）"
            className="w-full justify-center border-violet-500/40 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20"
          >
            <GitBranch className="size-3 shrink-0" aria-hidden="true" />
            <span>派生子风格</span>
          </Button>

          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={mutatingAction || hasRunningPackJob}
            onClick={() => void onClonePack()}
            title="创建完全独立副本（切断继承，可自由切换路线与视角）"
            className="w-full justify-center border-slate-700 bg-[#111622] text-slate-200 hover:border-cyan-400/50 hover:text-cyan-200"
          >
            <Copy className="size-3 shrink-0" aria-hidden="true" />
            <span>独立复制</span>
          </Button>
        </div>

        {isDerived && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={mutatingAction || hasRunningPackJob}
            onClick={() => void onDetachPack()}
            title="拍平当前继承后的完整标签与样板为独立风格，不再随父风格联动"
            className="w-full justify-center border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
          >
            <Unlink className="size-3 shrink-0" aria-hidden="true" />
            <span>脱离继承（固化为独立风格）</span>
          </Button>
        )}

        {/* Delete with protection */}
        {deleteReason ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="inline-flex w-full cursor-not-allowed">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled
                  className="pointer-events-none w-full justify-center border-slate-800 bg-[#111622] text-slate-500"
                >
                  <Lock className="size-3 shrink-0" aria-hidden="true" />
                  <span>删除已锁定保护</span>
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="left">{deleteReason}</TooltipContent>
          </Tooltip>
        ) : confirmDelete ? (
          <div className="space-y-1.5 rounded-md border border-rose-500/40 bg-rose-950/25 p-2 text-[11px]">
            <p className="text-rose-200">确认永久删除「{pack.name}」及其全部试样与打磨记录？</p>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={mutatingAction}
                onClick={() => {
                  setConfirmDelete(false)
                  void onDeletePack()
                }}
                className="flex-1"
              >
                确认删除
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setConfirmDelete(false)}
                className="flex-1"
              >
                取消
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={mutatingAction}
            onClick={() => setConfirmDelete(true)}
            className="w-full justify-center border-slate-800 bg-[#111622] text-slate-400 hover:border-rose-500/45 hover:text-rose-300"
          >
            <Trash2 className="size-3 shrink-0" aria-hidden="true" />
            <span>删除此风格包</span>
          </Button>
        )}
      </section>

      {/* AI Natural-Language Style Tag Refinement */}
      <section className="space-y-2 rounded-lg border border-amber-500/25 bg-[#0D111A] p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
          <Wand2 className="size-3.5 shrink-0" aria-hidden="true" />
          <span>AI 自然语言微调标签</span>
        </div>
        <p className="text-[11px] leading-relaxed text-slate-400">
          一句话调整笔触、描边、饱和度或光影标签；已锁定标签 🔒 和防抄黑名单会自动保留。
        </p>
        <textarea
          rows={3}
          disabled={isStyleLocked || hasRunningPackJob}
          value={refineInput}
          onChange={(e) => setRefineInput(e.target.value)}
          placeholder="例：外轮廓墨线再细 30%，暗部改用青灰冷阴影，降低高饱和荧光感"
          aria-label="风格标签精修指令"
          className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
        />
        <GenerateButton
          label="AI 微调风格标签"
          icon={<Sparkles className="size-3.5 shrink-0" aria-hidden="true" />}
          estimatedCostUsd={refineEstUsd}
          apiKeyMissing={apiKeyMissing}
          submitting={submittingRefine}
          job={refineJob}
          requestedLocks={[styleLockPath]}
          activeJobs={activeJobs}
          disabled={isStyleLocked || !refineInput.trim()}
          disabledReason={
            isStyleLocked
              ? '该风格包已锁定，请先解锁再微调'
              : !refineInput.trim()
                ? '请先输入微调指令'
                : undefined
          }
          onClick={handleSubmitRefine}
          onCancel={refineJob ? () => onCancelJob(refineJob.id) : undefined}
          variant="secondary"
          size="xs"
          fullWidth
        />
      </section>

      {/* Persisted Reference Images Compact Library */}
      <section className="space-y-2 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-100">
            参考图库 ({references.length}/{MAX_STYLE_REFERENCES})
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={
              isStyleLocked ||
              hasRunningPackJob ||
              uploadingReference ||
              mutatingAction ||
              references.length >= MAX_STYLE_REFERENCES
            }
            onClick={() => fileRef.current?.click()}
            className="border-slate-700 bg-[#111622] text-[11px] text-slate-200 hover:border-amber-400/50 hover:text-amber-200"
          >
            {uploadingReference ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <ImagePlus className="size-3" aria-hidden="true" />
            )}
            <span>上传</span>
          </Button>
        </div>

        {references.length === 0 ? (
          <p className="text-[11px] leading-relaxed text-slate-500">
            尚未上传参考图。建议在第 1 步「起点」批量上传并标品类，用于反推和 CSD 相似度打分。
          </p>
        ) : (
          <div className="grid grid-cols-3 gap-1.5">
            {references.map((ref) => (
              <div
                key={ref.id}
                className="group relative aspect-square overflow-hidden rounded-md border border-slate-800 bg-[#111622]"
              >
                <img
                  src={ref.url}
                  alt={ref.label || '风格参考图'}
                  loading="lazy"
                  className="size-full object-contain"
                />
                <button
                  type="button"
                  disabled={mutatingAction || isStyleLocked || hasRunningPackJob}
                  onClick={() => void onRemoveReference(ref.id)}
                  aria-label={`删除参考图 ${ref.label || ref.id}`}
                  className="absolute top-1 right-1 cursor-pointer rounded bg-slate-950/85 p-0.5 text-slate-300 opacity-0 transition-opacity hover:text-rose-300 focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Step Quick Context Hint */}
      <section className="rounded-lg border border-slate-800/80 bg-[#0D111A]/80 p-3 text-[11px] leading-relaxed text-slate-400">
        {currentStep === 'start' && (
          <p>
            提示：先传 1 个品类的参考图反推出标签，也可以直接点标签板预设手工拼装；锁定标签 🔒 后再补传新品类会自动增量反推。
          </p>
        )}
        {currentStep === 'iterate' && (
          <p>
            提示：打磨阶段只发文字标签不发参考图，单品类专注每轮画 2 张固定测试题（约{' '}
            {formatUsd(iterateRoundEstUsd)}，含思考与打分），便于对照改进。
          </p>
        )}
        {currentStep === 'benchmark' && (
          <p>
            提示：单张 1K 样板约 {formatUsd(benchmarkUnitEstUsd)}（含思考），每个样板槽激活的版本直接供下游工坊复用；可在「版本」页切换或星标保护。
          </p>
        )}
        {currentStep === 'lock' && (
          <p>
            提示：确认多角色排队合影无串味与比例漂移后，点击锁定正式基准，即可一键基于此风格新建游戏项目。
          </p>
        )}
        {currentStep === 'pitch' && (
          <p>
            提示：立项样张可在锁定后随时使用：本地剪影盲测与 Markdown 风格规范完全 $0，16:9 游戏效果图与主视觉 KV 自动复刻本风格锚点与已选角色。
          </p>
        )}
      </section>
    </div>
  )
}
