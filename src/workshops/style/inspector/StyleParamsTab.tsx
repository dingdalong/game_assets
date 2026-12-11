import { useRef, useState } from 'react'
import {
  CheckCircle2,
  Copy,
  GitBranch,
  ImagePlus,
  Loader2,
  Lock,
  Sparkles,
  Trash2,
  Unlink,
  Wand2,
  X,
} from 'lucide-react'
import { estimateImageUnitUsd, type StylePack } from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import type { StyleStepId } from '@shared/pipelines'
import { GenerateButton } from '@/components/GenerateButton'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isStyleReferenced } from '../styleHelpers'

export interface StyleReferenceItem {
  id: string
  url: string
  label?: string
}

export interface StyleParamsTabProps {
  pack: StylePack
  currentStep: StyleStepId
  references: readonly StyleReferenceItem[]
  demoMode: boolean
  saving: boolean
  hasUnsavedChanges: boolean
  mutatingAction: boolean
  uploadingReference: boolean
  refineJob: JobRecord | null
  extractJob: JobRecord | null
  benchmarkJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onSavePack: () => Promise<void>
  onDerivePack: () => Promise<void>
  onClonePack: () => Promise<void>
  onDetachPack: () => Promise<void>
  onDeletePack: () => Promise<void>
  onUploadReferenceFile: (file: File) => Promise<void>
  onRemoveReference: (refId: string) => Promise<void>
  onRefineStyle: (instruction: string) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
}

export function StyleParamsTab({
  pack,
  currentStep,
  references,
  demoMode,
  saving,
  hasUnsavedChanges,
  mutatingAction,
  uploadingReference,
  refineJob,
  extractJob,
  benchmarkJob,
  activeJobs,
  onSavePack,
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
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [submittingRefine, setSubmittingRefine] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const isDerived = Boolean(pack.parentStylePackId)
  const isReferenced = isStyleReferenced(pack)
  const referencedGames = pack.referencedGames ?? []
  const childStylePacks = pack.childStylePacks ?? []
  const hasRunningPackJob = Boolean(refineJob || extractJob || benchmarkJob)
  const styleLockPath = `style:${pack.id}`

  const deleteReason = hasRunningPackJob
    ? '当前风格包有后台任务运行中，请先取消后再删除'
    : isReferenced
      ? `正被 ${referencedGames.length} 个游戏项目 / ${childStylePacks.length} 个子风格引用，不可删除`
      : null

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
          disabled={saving || mutatingAction}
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
            title="基于当前风格派生子风格（实时继承，仅存差异）"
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
            title="拍平当前继承后的完整参数为独立风格，不再随父风格联动"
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
            <p className="text-rose-200">确认永久删除「{pack.name}」及其全部试样版本？</p>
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

      {/* AI Natural-Language Style Bible Refinement */}
      <section className="space-y-2 rounded-lg border border-amber-500/25 bg-[#0D111A] p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
          <Wand2 className="size-3.5 shrink-0" aria-hidden="true" />
          <span>AI 自然语言精修圣经</span>
        </div>
        <p className="text-[11px] leading-relaxed text-slate-400">
          一句话调整笔触、描边、饱和度或光影语法，系统会自动保留防抄黑名单。
        </p>
        <textarea
          rows={3}
          value={refineInput}
          onChange={(e) => setRefineInput(e.target.value)}
          placeholder="例：外轮廓墨线再细 30%，暗部改用青灰冷阴影，降低高饱和荧光感"
          aria-label="风格精修指令"
          className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-amber-400"
        />
        <GenerateButton
          label="AI 精修风格圣经"
          icon={<Sparkles className="size-3.5 shrink-0" aria-hidden="true" />}
          estimatedCostUsd={0.001}
          demoMode={demoMode}
          submitting={submittingRefine}
          job={refineJob}
          requestedLocks={[styleLockPath]}
          activeJobs={activeJobs}
          disabled={!refineInput.trim()}
          disabledReason={!refineInput.trim() ? '请先输入精修指令' : undefined}
          onClick={handleSubmitRefine}
          onCancel={refineJob ? () => onCancelJob(refineJob.id) : undefined}
          variant="secondary"
          size="xs"
          fullWidth
        />
      </section>

      {/* Persisted Reference Images Library */}
      <section className="space-y-2 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-100">风格参考图 ({references.length})</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={uploadingReference || mutatingAction}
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
            尚未上传持久化参考图。上传后可用于 AI 风格反推（第 1 步）或留作画风归档参考。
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
                  disabled={mutatingAction}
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
        {currentStep === 'configure' && (
          <p>
            提示：先在中间工作区配置三层画风或上传参考图反推；右侧「能力」页可精细控制绑定项目的尺寸与后期开关。
          </p>
        )}
        {currentStep === 'benchmark' && (
          <p>
            提示：单张 1K 试样约 ${estimateImageUnitUsd('1K').toFixed(3)}，每完成一槽立刻落盘版本库；可在「版本」页对比或星标保护。
          </p>
        )}
        {currentStep === 'lock' && (
          <p>
            提示：确认多角色排队合影无串味与比例漂移后，点击锁定正式基准，即可一键基于此风格新建游戏项目。
          </p>
        )}
      </section>
    </div>
  )
}
