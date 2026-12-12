import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Gem,
  Image as ImageIcon,
  Link2,
  Paintbrush,
  Pencil,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  estimateImageUnitUsd,
  PROP_ICON_CATEGORY_META,
  PROP_ICON_PRESETS,
  type GeminiImageSize,
  type PropIconAsset,
  type PropRarityTier,
} from '@shared/types'
import { adaptPropSilhouetteAudit, AuditBanner } from '@/components/AuditBanner'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from '@/components/CanvasMarkupMaskOverlay'
import { GenerateButton } from '@/components/GenerateButton'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
import { cn } from '@/lib/utils'
import { RetinaIconReadout } from '../components/RetinaIconReadout'
import { VfxLoopPlayer } from '../components/VfxLoopPlayer'
import { PROP_QUICK_VARIANT_RECOLORS } from '../propHelpers'

export interface CreateStepProps {
  prop: PropIconAsset
  activeVariantId: string | null
  onSelectVariantId: (variantId: string | null) => void
  iconFillRatio?: number
  imageSize: GeminiImageSize
  apiKeyMissing: boolean
  activeSlotVersions: readonly VersionPanelEntry[]
  activeSlotVersionId: string | null
  generateJob: JobRecord | null
  variantJob: JobRecord | null
  auditJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  submitting: boolean
  uploadingAsset: boolean
  /** Optional scene lineage summary when promoted from Scene Workshop */
  sourceSceneLabel?: string | null
  onOpenSourceScene?: () => void
  /** Optional scene backdrop URL for VFX preview */
  sceneBackdropUrl?: string | null
  onRenameProp: (nextName: string) => Promise<void>
  onPatchDraft: (patch: Partial<PropIconAsset>) => void
  onApplyPreset: (preset: (typeof PROP_ICON_PRESETS)[number]) => void
  onUploadAsset: (target: 'base' | 'variant', file: File, variantLabel?: string) => Promise<void>
  onEditWithMask: (params: {
    editPrompt: string
    maskDataUrl?: string | null
  }) => Promise<void>
  onGenerateVariant: (params: { label: string; variantPrompt: string }) => Promise<void>
  onDeleteVariant: (variantId: string) => Promise<void>
  onTriggerAudit: () => Promise<void>
  onActivateVersion: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion: (entry: VersionPanelEntry, starred: boolean) => Promise<void>
  onDeleteVersion: (entry: VersionPanelEntry) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
}

/**
 * Step 1 (`create` — 创作与变体):
 * - Hero preview stage with backdrop toggle, inline rename, `VersionQuickPopover`, direct upload,
 *   and interactive `CanvasMarkupMaskOverlay` local mask / markup editing.
 * - Live L-013 Retina 128/64/32px & Silhouette quick-check OR Retina VFX animated loop player.
 * - Shared `AuditBanner` (`adaptPropSilhouetteAudit`) + `prop.audit` trigger.
 * - Variant gallery (base + state/rarity/recolor variants) with instant switch, upload, delete & `prop.variant` generator.
 */
export function CreateStep({
  prop,
  activeVariantId,
  onSelectVariantId,
  iconFillRatio,
  imageSize,
  apiKeyMissing,
  activeSlotVersions,
  activeSlotVersionId,
  generateJob,
  variantJob,
  auditJob,
  activeJobs,
  submitting,
  uploadingAsset,
  sourceSceneLabel = null,
  onOpenSourceScene,
  sceneBackdropUrl = null,
  onRenameProp,
  onPatchDraft,
  onApplyPreset,
  onUploadAsset,
  onEditWithMask,
  onGenerateVariant,
  onDeleteVariant,
  onTriggerAudit,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onCancelJob,
}: CreateStepProps) {
  const [editingName, setEditingName] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [stageBackdrop, setStageBackdrop] = useState<'checker' | 'dark' | 'light'>('checker')
  const [maskEditOpen, setMaskEditOpen] = useState(false)
  const [maskOverlay, setMaskOverlay] = useState<CanvasOverlayExport | null>(null)
  const [maskPrompt, setMaskPrompt] = useState('')
  const [variantLabel, setVariantLabel] = useState('')
  const [variantPrompt, setVariantPrompt] = useState('')
  const [confirmDeleteVariantId, setConfirmDeleteVariantId] = useState<string | null>(null)

  const baseUploadRef = useRef<HTMLInputElement | null>(null)
  const variantUploadRef = useRef<HTMLInputElement | null>(null)

  // Reset transient editing controls whenever user switches to another prop
  useEffect(() => {
    setEditingName(false)
    setMaskEditOpen(false)
    setMaskOverlay(null)
    setMaskPrompt('')
    setConfirmDeleteVariantId(null)
  }, [prop.id])

  const vfxFps = prop.fps ?? 10

  const activeVariant = useMemo(
    () => (activeVariantId ? prop.variants.find((v) => v.id === activeVariantId) ?? null : null),
    [prop.variants, activeVariantId]
  )

  const activeImageUrl = activeVariant?.imageUrl ?? prop.imageUrl ?? null
  const isVfx = prop.category === 'vfx_sheet'
  const fullBleed = prop.category === 'skill_icon' && prop.framing === 'full_bleed'
  const unitCost = estimateImageUnitUsd(imageSize)

  const propLock = prop.id ? [`prop:${prop.id}`] : undefined
  const variantLock = prop.id ? [`prop:${prop.id}/variants`] : undefined

  const auditReport = useMemo(
    () => (prop.lastAudit ? adaptPropSilhouetteAudit(prop.lastAudit) : null),
    [prop.lastAudit]
  )

  const categoryPresets = useMemo(
    () => PROP_ICON_PRESETS.filter((p) => p.category === prop.category),
    [prop.category]
  )

  const handleSaveName = async () => {
    const trimmed = draftName.trim()
    setEditingName(false)
    if (!trimmed || trimmed === prop.name) return
    await onRenameProp(trimmed)
  }

  const handleSubmitMaskEdit = async () => {
    if (!maskPrompt.trim() || !activeImageUrl) return
    await onEditWithMask({
      editPrompt: maskPrompt.trim(),
      maskDataUrl:
        maskOverlay?.hasDrawing && maskOverlay.mode === 'mask' ? maskOverlay.maskDataUrl : null,
    })
    setMaskPrompt('')
    setMaskEditOpen(false)
    setMaskOverlay(null)
  }

  const handleSubmitVariant = async () => {
    if (!variantPrompt.trim()) return
    await onGenerateVariant({
      label: variantLabel.trim() || '状态变体',
      variantPrompt: variantPrompt.trim(),
    })
    setVariantLabel('')
  }

  return (
    <div className="space-y-4 p-4">
      {/* Hidden file inputs */}
      <input
        ref={baseUploadRef}
        type="file"
        accept="image/png,image/webp,image/jpeg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void onUploadAsset('base', file)
        }}
      />
      <input
        ref={variantUploadRef}
        type="file"
        accept="image/png,image/webp,image/jpeg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) {
            const label = variantLabel.trim() || file.name.replace(/\.[^.]+$/, '').slice(0, 14) || '上传变体'
            void onUploadAsset('variant', file, label)
          }
        }}
      />

      {/* Top Asset Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {editingName ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                autoFocus
                aria-label="编辑道具名称"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSaveName()
                  if (e.key === 'Escape') setEditingName(false)
                }}
                className="rounded border border-rose-400/70 bg-[#0D111A] px-2 py-0.5 text-sm text-white outline-none"
              />
              <button
                type="button"
                aria-label="保存名称"
                onClick={() => void handleSaveName()}
                className="cursor-pointer rounded bg-rose-500 p-1 text-white hover:bg-rose-400"
              >
                <Check className="size-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="取消重命名"
                onClick={() => setEditingName(false)}
                className="cursor-pointer rounded bg-slate-800 p-1 text-slate-300 hover:text-white"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5">
              <Gem className="size-4 shrink-0 text-rose-300" aria-hidden="true" />
              <h1 className="truncate text-sm font-semibold text-white">{prop.name}</h1>
              <button
                type="button"
                aria-label={`重命名 ${prop.name}`}
                title="重命名"
                onClick={() => {
                  setDraftName(prop.name)
                  setEditingName(true)
                }}
                className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <Pencil className="size-3" aria-hidden="true" />
              </button>
            </div>
          )}

          <span className="rounded border border-rose-500/35 bg-rose-500/12 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
            {PROP_ICON_CATEGORY_META[prop.category].shortLabel}
          </span>
          <span className="rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-[10px] text-slate-300">
            {isVfx
              ? `21:9 软透明 · ${prop.frameCount || 6} 帧`
              : fullBleed
                ? '满绘方框'
                : '透明底 RGBA'}
          </span>
          {sourceSceneLabel && (
            <button
              type="button"
              onClick={onOpenSourceScene}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/20"
            >
              <Link2 className="size-2.5" aria-hidden="true" />
              <span>源自场景：{sourceSceneLabel}</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {activeSlotVersions.length > 0 && (
            <VersionQuickPopover
              entries={activeSlotVersions}
              activeVersionId={activeSlotVersionId}
              triggerLabel={activeVariant ? `变体版本` : '主图版本'}
              panelTitle={activeVariant ? `变体「${activeVariant.label}」版本` : '主图版本'}
              showQuickCompare
              disabled={Boolean(generateJob || variantJob)}
              onActivate={onActivateVersion}
              onToggleStar={onToggleStarVersion}
              onDelete={onDeleteVersion}
            />
          )}

          {activeImageUrl && !activeVariantId && !apiKeyMissing && (
            <button
              type="button"
              aria-pressed={maskEditOpen}
              onClick={() => setMaskEditOpen((v) => !v)}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                maskEditOpen
                  ? 'border-cyan-400/60 bg-cyan-500/18 text-cyan-100'
                  : 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-cyan-400/50'
              )}
            >
              <Paintbrush className="size-3" aria-hidden="true" />
              <span>{maskEditOpen ? '关闭遮罩修改' : '局部遮罩修改'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={uploadingAsset || Boolean(generateJob)}
            onClick={() => baseUploadRef.current?.click()}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-slate-600 hover:text-white disabled:opacity-45"
          >
            <Upload className="size-3" aria-hidden="true" />
            <span>{uploadingAsset ? '上传中…' : '上传底图'}</span>
          </button>
        </div>
      </div>

      {/* Vision Audit Banner (`adaptPropSilhouetteAudit` + `prop.audit`) */}
      {prop.imageUrl && (
        <AuditBanner
          report={auditReport}
          title="道具剪影与可读性 AI 体检"
          emptyText="生成道具主图后可一键执行 32px 剪影辨识度与风格一致性体检。"
          onReaudit={onTriggerAudit}
          reauditLabel={auditReport ? '重新体检' : 'AI 可读性体检'}
          isReauditRunning={Boolean(auditJob)}
          reauditCostUsd={0.001}
          reauditDisabled={Boolean(generateJob)}
          apiKeyMissing={apiKeyMissing}
        />
      )}

      {/* Main Preview Stage */}
      <section className="@container space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        {activeImageUrl ? (
          maskEditOpen && !activeVariantId ? (
            <div className="space-y-3">
              <CanvasMarkupMaskOverlay
                imageUrl={activeImageUrl}
                allowedModes={['mask']}
                initialMode="mask"
                pixelCrisp={prop.isPixelStyle}
                maxHeightClass="max-h-[380px]"
                onChange={setMaskOverlay}
              />
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  aria-label="局部修改指令"
                  value={maskPrompt}
                  onChange={(e) => setMaskPrompt(e.target.value)}
                  placeholder="描述要修改的局部细节（例如：把瓶口软木塞改为镀金雕花盖，其余位置锁死不变）"
                  className="min-w-[220px] flex-1 rounded-lg border border-slate-700 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-400"
                />
                <GenerateButton
                  label="执行局部修改"
                  icon={<Paintbrush className="size-3.5" aria-hidden="true" />}
                  onClick={handleSubmitMaskEdit}
                  estimatedCostUsd={unitCost}
                  apiKeyMissing={apiKeyMissing}
                  job={generateJob}
                  requestedLocks={propLock}
                  activeJobs={activeJobs}
                  submitting={submitting}
                  disabled={!maskPrompt.trim()}
                  disabledReason={!maskPrompt.trim() ? '请先输入局部修改描述' : null}
                  onCancel={generateJob ? () => onCancelJob(generateJob.id) : undefined}
                />
              </div>
            </div>
          ) : isVfx ? (
            <VfxLoopPlayer
              propId={prop.id}
              propName={prop.name}
              imageUrl={activeImageUrl}
              sheetCols={prop.sheetCols}
              sheetRows={prop.sheetRows}
              frameCount={prop.frameCount}
              fps={vfxFps}
              onFpsChange={(next) => onPatchDraft({ fps: next })}
              isPixelStyle={prop.isPixelStyle}
              sceneBackdropUrl={sceneBackdropUrl}
              displaySize={204}
              showStripOverview
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 @[680px]:grid-cols-12">
              {/* Hero Preview Card */}
              <div className="min-w-0 space-y-2 @[680px]:col-span-5">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    {activeVariant ? `当前查看变体：${activeVariant.label}` : '当前查看：主图（默认态）'}
                  </span>
                  <div className="inline-flex rounded border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
                    {(
                      [
                        { id: 'checker', label: '棋盘' },
                        { id: 'dark', label: '暗底' },
                        { id: 'light', label: '浅灰' },
                      ] as const
                    ).map((bg) => (
                      <button
                        key={bg.id}
                        type="button"
                        aria-pressed={stageBackdrop === bg.id}
                        onClick={() => setStageBackdrop(bg.id)}
                        className={cn(
                          'cursor-pointer rounded px-1.5 py-0.5',
                          stageBackdrop === bg.id
                            ? 'bg-slate-700 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        )}
                      >
                        {bg.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div
                  className={cn(
                    'relative flex aspect-square items-center justify-center overflow-hidden rounded-xl border border-slate-800 p-4',
                    stageBackdrop === 'checker' && 'pixel-checker',
                    stageBackdrop === 'dark' && 'bg-[#070A10]',
                    stageBackdrop === 'light' && 'bg-slate-200'
                  )}
                >
                  <img
                    src={activeImageUrl}
                    alt={activeVariant ? `${prop.name} · ${activeVariant.label}` : prop.name}
                    className={cn(
                      'max-h-full max-w-full object-contain',
                      prop.isPixelStyle && 'pixel-crisp'
                    )}
                  />
                  {activeVariant && (
                    <span className="absolute top-2.5 left-2.5 rounded bg-rose-500/90 px-2 py-0.5 text-[10px] font-semibold text-white">
                      变体：{activeVariant.label}
                    </span>
                  )}
                </div>
              </div>

              {/* Retina Multi-Size & Silhouette Quick Readout (L-013) */}
              <div className="flex min-w-0 flex-col justify-between space-y-3 @[680px]:col-span-7">
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-200">
                    Retina 1:1 实寸 & 背包格速检（本地 $0）
                  </div>
                  <RetinaIconReadout
                    imageUrl={activeImageUrl}
                    assetId={activeVariant ? `${prop.id}_${activeVariant.id}` : prop.id}
                    assetName={activeVariant ? `${prop.name}_${activeVariant.label}` : prop.name}
                    rarity={prop.rarityHint}
                    onRarityChange={(next: PropRarityTier) => onPatchDraft({ rarityHint: next })}
                    isPixelStyle={prop.isPixelStyle}
                    fullBleed={fullBleed}
                    iconFillRatio={iconFillRatio}
                    showSimulatedSlot64
                    showZoomToggle
                    showSilhouetteTile
                    showQuickDownloads
                  />
                </div>
              </div>
            </div>
          )
        ) : (
          /* Empty canvas before first generation */
          <div className="flex min-h-[260px] flex-col items-center justify-center space-y-3 rounded-xl border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
            <div className="flex size-11 items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/10">
              <ImageIcon className="size-5 text-rose-300" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-100">尚未生成「{prop.name}」主图</h2>
              <p className="max-w-md text-xs leading-relaxed text-slate-400">
                在右侧「参数」面板填写描述并点击生成，或点击下方商用模板一键填入提示词；也可以直接上传本地透明 PNG 底图。
              </p>
            </div>
            {categoryPresets.length > 0 && (
              <div className="flex max-w-xl flex-wrap justify-center gap-1.5 pt-1">
                {categoryPresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.desc}
                    onClick={() => onApplyPreset(preset)}
                    className="cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-rose-400/55 hover:text-rose-100"
                  >
                    填入模板：{preset.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* State / Rarity / Recolor Variant Gallery & Generator */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <Wand2 className="size-3.5 text-rose-300" aria-hidden="true" />
            <span>状态 / 稀有度 / 换色变体画廊</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
              {prop.variants.length + (prop.imageUrl ? 1 : 0)} 态
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-slate-400">同视角锁底座，像素对齐零跳变</span>
            {prop.imageUrl && (
              <button
                type="button"
                disabled={uploadingAsset}
                onClick={() => variantUploadRef.current?.click()}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-[10px] text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-45"
              >
                <Upload className="size-2.5" aria-hidden="true" />
                <span>上传变体图</span>
              </button>
            )}
          </div>
        </div>

        {/* Variant Thumbnail Switch Strip */}
        {prop.imageUrl && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              aria-pressed={activeVariantId === null}
              onClick={() => onSelectVariantId(null)}
              className={cn(
                'flex w-24 cursor-pointer flex-col items-center gap-1.5 rounded-lg border p-2 text-center transition-colors',
                activeVariantId === null
                  ? 'border-rose-400/75 bg-rose-500/15 text-rose-100 ring-1 ring-rose-400/20'
                  : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
              )}
            >
              <div className="flex size-14 items-center justify-center overflow-hidden rounded border border-slate-800 pixel-checker-sm">
                <img
                  src={prop.imageUrl}
                  alt="默认态"
                  className={cn(
                    'size-full object-contain',
                    prop.isPixelStyle && 'pixel-crisp'
                  )}
                />
              </div>
              <span className="w-full truncate text-[11px] font-semibold">默认态</span>
            </button>

            {prop.variants.map((v) => {
              const selected = activeVariantId === v.id
              const confirming = confirmDeleteVariantId === v.id
              return (
                <div
                  key={v.id}
                  className={cn(
                    'group relative flex w-24 flex-col items-center gap-1.5 rounded-lg border p-2 text-center transition-colors',
                    selected
                      ? 'border-rose-400/75 bg-rose-500/15 text-rose-100 ring-1 ring-rose-400/20'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  )}
                >
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onSelectVariantId(v.id)}
                    className="flex w-full cursor-pointer flex-col items-center gap-1.5"
                  >
                    <div className="flex size-14 items-center justify-center overflow-hidden rounded border border-slate-800 pixel-checker-sm">
                      {v.imageUrl ? (
                        <img
                          src={v.imageUrl}
                          alt={v.label}
                          className={cn(
                            'size-full object-contain',
                            prop.isPixelStyle && 'pixel-crisp'
                          )}
                        />
                      ) : (
                        <ImageIcon className="size-4 text-slate-600" aria-hidden="true" />
                      )}
                    </div>
                    <span className="w-full truncate text-[11px] font-semibold">{v.label}</span>
                  </button>

                  {confirming ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteVariantId(null)
                          void onDeleteVariant(v.id)
                        }}
                        className="cursor-pointer rounded bg-rose-500 px-1.5 py-0.5 text-[9px] font-semibold text-white"
                      >
                        删
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteVariantId(null)}
                        className="cursor-pointer rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-300"
                      >
                        否
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-label={`删除变体 ${v.label}`}
                      onClick={() => setConfirmDeleteVariantId(v.id)}
                      className="absolute top-1 right-1 cursor-pointer rounded p-0.5 text-slate-500 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-slate-800 hover:text-rose-300 focus-visible:opacity-100"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Quick Example & Recolor Chips + Variant Generation Form */}
        <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
          <div className="flex flex-wrap gap-1">
            {PROP_ICON_CATEGORY_META[prop.category].variantExamples.map((ex, idx) => (
              <button
                key={`cat-${idx}`}
                type="button"
                onClick={() => {
                  setVariantPrompt(ex)
                  setVariantLabel(ex.slice(0, 6))
                }}
                className="cursor-pointer rounded border border-slate-800 bg-[#111622] px-2 py-0.5 text-[10px] text-slate-300 hover:border-rose-400/50 hover:text-rose-100"
              >
                {ex.slice(0, 12)}…
              </button>
            ))}
            {PROP_QUICK_VARIANT_RECOLORS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => {
                  setVariantLabel(chip.label)
                  setVariantPrompt(chip.prompt)
                }}
                className="cursor-pointer rounded border border-amber-500/25 bg-amber-500/8 px-2 py-0.5 text-[10px] text-amber-200 hover:border-amber-400/55"
              >
                {chip.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              aria-label="变体名称"
              value={variantLabel}
              onChange={(e) => setVariantLabel(e.target.value)}
              placeholder="变体名（如：打开态 / 传说金）"
              className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400 sm:w-40"
            />
            <input
              type="text"
              aria-label="变体效果描述"
              value={variantPrompt}
              onChange={(e) => setVariantPrompt(e.target.value)}
              placeholder={PROP_ICON_CATEGORY_META[prop.category].defaultVariantHint}
              className="min-w-[180px] flex-1 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-rose-400"
            />
            <GenerateButton
              label="生成变体"
              icon={<Sparkles className="size-3.5" aria-hidden="true" />}
              onClick={handleSubmitVariant}
              estimatedCostUsd={unitCost}
              apiKeyMissing={apiKeyMissing}
              job={variantJob}
              requestedLocks={variantLock}
              activeJobs={activeJobs}
              submitting={submitting}
              disabled={!prop.imageUrl || !variantPrompt.trim()}
              disabledReason={
                !prop.imageUrl
                  ? '请先生成或上传主图后再生成变体'
                  : !variantPrompt.trim()
                    ? '请输入变体效果描述'
                    : null
              }
              onCancel={variantJob ? () => onCancelJob(variantJob.id) : undefined}
            />
          </div>
        </div>
      </section>
    </div>
  )
}
