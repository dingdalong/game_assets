import { useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  Frame,
  Loader2,
  Pencil,
  SlidersHorizontal,
  Upload,
} from 'lucide-react'
import {
  UI_ASSET_PRESETS,
  UI_CATEGORY_META,
  type GeminiImageSize,
  type NineSliceMargins,
  type UiAsset,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { AuditBanner, adaptUiReadabilityAudit } from '@/components/AuditBanner'
import { GenerateButton } from '@/components/GenerateButton'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
import {
  InteractiveNineSliceEditor,
  type UiCanvasBackdrop,
} from '../components/InteractiveNineSliceEditor'
import { getUiModeCostSummary } from '../uiHelpers'

export interface CreateStepProps {
  asset: UiAsset
  margins: NineSliceMargins
  marginsDirty: boolean
  savingMargins: boolean
  onMarginsChange: (next: NineSliceMargins) => void
  onSaveMargins: () => void | Promise<void>
  onImageDimensions: (dims: { width: number; height: number }) => void
  previewKind: 'png' | 'svg'
  onPreviewKindChange: (kind: 'png' | 'svg') => void
  backdrop: UiCanvasBackdrop
  onBackdropChange: (backdrop: UiCanvasBackdrop) => void
  showGuides: boolean
  onShowGuidesChange: (show: boolean) => void
  imageSize: GeminiImageSize
  allowUiSvgLayering: boolean
  apiKeyMissing: boolean
  baseVersions: readonly VersionPanelEntry[]
  activeBaseVersionId: string | null
  generateJob: JobRecord | null
  auditJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  submitting: boolean
  uploadingAsset: boolean
  onRename: (nextName: string) => void | Promise<void>
  onPatchDraft: (patch: Partial<UiAsset>) => void
  onGenerate: () => void | Promise<void>
  onAudit: () => void | Promise<void>
  onUploadCustomAsset: (file: File) => void | Promise<void>
  onActivateVersion: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion: (entry: VersionPanelEntry, nextStarred: boolean) => Promise<void>
  onDeleteVersion: (entry: VersionPanelEntry) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onOpenNineSliceTab: () => void
  onGoToPreview: () => void
}

export function CreateStep({
  asset,
  margins,
  marginsDirty,
  savingMargins,
  onMarginsChange,
  onSaveMargins,
  onImageDimensions,
  previewKind,
  onPreviewKindChange,
  backdrop,
  onBackdropChange,
  showGuides,
  onShowGuidesChange,
  imageSize,
  allowUiSvgLayering,
  apiKeyMissing,
  baseVersions,
  activeBaseVersionId,
  generateJob,
  auditJob,
  activeJobs,
  submitting,
  uploadingAsset,
  onRename,
  onPatchDraft,
  onGenerate,
  onAudit,
  onUploadCustomAsset,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onCancelJob,
  onOpenNineSliceTab,
  onGoToPreview,
}: CreateStepProps) {
  const [editingName, setEditingName] = useState(false)
  const [draftName, setDraftName] = useState(asset.name)
  const uploadInputRef = useRef<HTMLInputElement>(null)

  const catMeta = UI_CATEGORY_META[asset.category]
  const categoryPresets = useMemo(
    () => UI_ASSET_PRESETS.filter((p) => p.category === asset.category),
    [asset.category]
  )
  const effectiveOutputMode =
    !allowUiSvgLayering && asset.outputMode === 'svg_layering' ? 'png_rgba' : asset.outputMode
  const costSummary = useMemo(
    () => getUiModeCostSummary(effectiveOutputMode, imageSize),
    [effectiveOutputMode, imageSize]
  )
  const unifiedAudit = useMemo(
    () => (asset.lastAudit ? adaptUiReadabilityAudit(asset.lastAudit) : null),
    [asset.lastAudit]
  )

  const commitRename = () => {
    const trimmed = draftName.trim()
    setEditingName(false)
    if (trimmed && trimmed !== asset.name) {
      void onRename(trimmed)
    }
  }

  return (
    <div className="space-y-4 p-4">
      {/* Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Frame className="size-4 shrink-0 text-sky-300" aria-hidden="true" />

          {editingName ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename()
                  if (e.key === 'Escape') {
                    setDraftName(asset.name)
                    setEditingName(false)
                  }
                }}
                className="rounded border border-sky-400/70 bg-[#0D111A] px-2 py-0.5 text-sm font-semibold text-white outline-none"
              />
              <button
                type="button"
                aria-label="保存 UI 组件名称"
                onMouseDown={(e) => e.preventDefault()}
                onClick={commitRename}
                className="cursor-pointer rounded bg-sky-500 p-1 text-slate-950 hover:bg-sky-400"
              >
                <Check className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5">
              <h1 className="truncate text-sm font-semibold text-white">{asset.name}</h1>
              <button
                type="button"
                aria-label={`重命名 UI 组件 ${asset.name}`}
                title="重命名组件"
                onClick={() => {
                  setDraftName(asset.name)
                  setEditingName(true)
                }}
                className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <Pencil className="size-3" aria-hidden="true" />
              </button>
            </div>
          )}

          <span className="rounded border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
            {catMeta.shortLabel} · {asset.aspectRatio}
          </span>

          {asset.svgUrl && (
            <span className="rounded border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-200">
              SVG 分层{asset.svgGroupCount ? ` · ${asset.svgGroupCount} 组` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {baseVersions.length > 0 && (
            <VersionQuickPopover
              entries={baseVersions}
              activeVersionId={activeBaseVersionId}
              triggerLabel="版本"
              panelTitle="切换 UI 主图版本"
              showQuickCompare={baseVersions.length >= 2}
              disabled={Boolean(generateJob)}
              onActivate={onActivateVersion}
              onToggleStar={onToggleStarVersion}
              onDelete={onDeleteVersion}
            />
          )}

          {asset.imageUrl && (
            <>
              <button
                type="button"
                onClick={onOpenNineSliceTab}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-400/50 hover:text-white"
              >
                <SlidersHorizontal className="size-3 text-sky-300" aria-hidden="true" />
                <span>精调切线</span>
              </button>

              <button
                type="button"
                onClick={onGoToPreview}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-sky-400/55 bg-sky-500/18 px-2.5 py-1 text-[11px] font-semibold text-sky-100 hover:bg-sky-500/28"
              >
                <span>去拉伸与深色 HUD 预览</span>
                <ArrowRight className="size-3" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Running Generation Banner */}
      {generateJob && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-4 py-2.5 text-xs text-cyan-100">
          <div className="flex items-center gap-2">
            <Loader2 className="size-4 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
            <span>
              <strong>{generateJob.title}</strong>
              {generateJob.items[0]?.progressMessage
                ? ` · ${generateJob.items[0].progressMessage}`
                : ' · 正在后台运行，完成后自动刷新画布'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void onCancelJob(generateJob.id)}
            className="cursor-pointer rounded border border-rose-500/45 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-500/25"
          >
            取消任务
          </button>
        </div>
      )}

      {/* Main Stage: Interactive 9-Slice View OR Draft Creation Starter */}
      {asset.imageUrl ? (
        <InteractiveNineSliceEditor
          asset={asset}
          margins={margins}
          onMarginsChange={onMarginsChange}
          onSaveMargins={onSaveMargins}
          savingMargins={savingMargins}
          marginsDirty={marginsDirty}
          previewKind={previewKind}
          onPreviewKindChange={onPreviewKindChange}
          backdrop={backdrop}
          onBackdropChange={onBackdropChange}
          showGuides={showGuides}
          onShowGuidesChange={onShowGuidesChange}
          onImageDimensions={onImageDimensions}
        />
      ) : (
        <section className="space-y-4 rounded-xl border border-dashed border-slate-700/90 bg-[#111622] p-6">
          <div className="mx-auto max-w-xl space-y-2 text-center">
            <div className="mx-auto flex size-11 items-center justify-center rounded-xl border border-sky-500/35 bg-sky-500/12">
              <Frame className="size-5 text-sky-300" aria-hidden="true" />
            </div>
            <h2 className="text-sm font-semibold text-white">
              生成你的{catMeta.label}（{catMeta.aspectRatio}）
            </h2>
            <p className="text-xs leading-relaxed text-slate-400">{catMeta.desc}</p>
          </div>

          {/* Preset Quick Cards */}
          <div className="mx-auto grid max-w-2xl grid-cols-1 gap-2.5 sm:grid-cols-2">
            {categoryPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() =>
                  onPatchDraft({
                    name: preset.label,
                    prompt: preset.prompt,
                    paletteNote: preset.paletteNote,
                  })
                }
                className="flex cursor-pointer flex-col items-start gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-3 text-left transition-colors hover:border-sky-400/55 hover:bg-sky-950/20"
              >
                <span className="text-xs font-semibold text-sky-100">{preset.label}</span>
                <span className="text-[11px] leading-relaxed text-slate-400">{preset.desc}</span>
                <span className="mt-0.5 text-[10px] text-slate-500">点击填入右侧参数并准备生成</span>
              </button>
            ))}
          </div>

          {/* Quick Center Actions */}
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <GenerateButton
              label={`立即生成${catMeta.shortLabel}${effectiveOutputMode === 'svg_layering' ? ' (SVG)' : ''}`}
              estimatedCostUsd={costSummary.activeUsd}
              apiKeyMissing={apiKeyMissing}
              job={generateJob}
              requestedLocks={asset.id ? [`ui:${asset.id}`] : undefined}
              activeJobs={activeJobs}
              submitting={submitting}
              disabled={!asset.prompt.trim()}
              disabledReason={!asset.prompt.trim() ? '请先点击上方预设或填写右侧材质描述' : null}
              onClick={onGenerate}
              onCancel={generateJob ? () => onCancelJob(generateJob.id) : undefined}
            />

            <input
              ref={uploadInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.currentTarget.value = ''
                if (file) void onUploadCustomAsset(file)
              }}
            />
            <button
              type="button"
              disabled={uploadingAsset || !asset.id}
              onClick={() => uploadInputRef.current?.click()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-[#0D111A] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-400/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-45"
            >
              {uploadingAsset ? (
                <Loader2 className="size-3.5 animate-spin text-sky-300" aria-hidden="true" />
              ) : (
                <Upload className="size-3.5 text-sky-300" aria-hidden="true" />
              )}
              <span>导入本地 UI 原图 ($0)</span>
            </button>
          </div>
        </section>
      )}

      {/* Unified AuditBanner (`adaptUiReadabilityAudit`) */}
      {asset.imageUrl && (
        <AuditBanner
          report={unifiedAudit}
          title="UI 正视平面、承字对比与九宫格体检"
          emptyText="运行 Gemini 4 视觉体检，量化正视平面度、承字对比度、九宫格拉伸安全边与画风契合度。"
          onReaudit={onAudit}
          reauditLabel="执行 UI 体检"
          isReauditRunning={Boolean(auditJob) || submitting}
          reauditCostUsd={0.001}
          apiKeyMissing={apiKeyMissing}
        />
      )}
    </div>
  )
}
