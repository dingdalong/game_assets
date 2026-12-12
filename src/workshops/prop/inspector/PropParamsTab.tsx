import { useMemo, useRef } from 'react'
import {
  Gem,
  ImagePlus,
  Lock,
  Palette,
  Ruler,
  Sparkles,
  X,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  estimateImageUnitUsd,
  PROP_ICON_CATEGORY_META,
  PROP_ICON_PRESETS,
  WORLD_PROP_HEIGHT_PRESETS,
  type GeminiImageSize,
  type ModularEquipmentPart,
  type PropIconAsset,
  type PropIconCategory,
  type PropRarityTier,
  type SkillIconFraming,
  type StylePack,
} from '@shared/types'
import { GenerateButton } from '@/components/GenerateButton'
import { ResolutionPicker } from '@/components/ResolutionPicker'
import { ICON_RARITY_FRAMES } from '@/lib/iconExport'
import { cn } from '@/lib/utils'
import { PROP_CATEGORY_ORDER } from '../propHelpers'

export interface ReferenceUploadDraft {
  uploadId: string
  filename: string
  previewUrl: string
}

export interface PropParamsTabProps {
  prop: PropIconAsset
  allProps: readonly PropIconAsset[]
  modularParts: readonly ModularEquipmentPart[]
  activeStylePack: StylePack | null
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  seriesRefKey: string
  onSeriesRefKeyChange: (key: string) => void
  referenceUpload: ReferenceUploadDraft | null
  persistedReferenceUrl?: string | null
  uploadingReference: boolean
  onUploadReference: (file: File) => Promise<void>
  onClearReference: () => void
  apiKeyMissing: boolean
  generateJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  submitting: boolean
  onPatchDraft: (patch: Partial<PropIconAsset>) => void
  onApplyPreset: (preset: (typeof PROP_ICON_PRESETS)[number]) => void
  onGenerateProp: () => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onOpenStyleLab?: () => void
}

/**
 * Right Inspector Tab 1 (`参数`):
 * Controls prop metadata, category, skill framing / VFX frame count / world height ratio,
 * rarity hint, commercial presets, prompt & palette, series co-reference, reference upload (`uploadFile`),
 * resolution picker, and `prop.generate` background job trigger.
 */
export function PropParamsTab({
  prop,
  allProps,
  modularParts,
  activeStylePack,
  imageSize,
  onImageSizeChange,
  seriesRefKey,
  onSeriesRefKeyChange,
  referenceUpload,
  persistedReferenceUrl = null,
  uploadingReference,
  onUploadReference,
  onClearReference,
  apiKeyMissing,
  generateJob,
  activeJobs,
  submitting,
  onPatchDraft,
  onApplyPreset,
  onGenerateProp,
  onCancelJob,
  onOpenStyleLab,
}: PropParamsTabProps) {
  const refInputRef = useRef<HTMLInputElement | null>(null)

  const unitCost = estimateImageUnitUsd(imageSize)
  const propLock = prop.id ? [`prop:${prop.id}`] : undefined

  const categoryPresets = useMemo(
    () => PROP_ICON_PRESETS.filter((p) => p.category === prop.category),
    [prop.category]
  )

  const otherProps = useMemo(
    () => allProps.filter((p) => p.id !== prop.id && Boolean(p.imageUrl)),
    [allProps, prop.id]
  )

  const handleCategoryChange = (cat: PropIconCategory) => {
    const patch: Partial<PropIconAsset> = { category: cat }
    if (cat === 'skill_icon' && !prop.framing) {
      patch.framing = 'full_bleed'
    } else if (cat !== 'skill_icon') {
      patch.framing = 'transparent_emblem'
    }
    if (cat === 'world_prop' && typeof prop.worldHeightRatio !== 'number') {
      patch.worldHeightRatio = 0.55
    }
    if (cat === 'vfx_sheet') {
      patch.frameCount = prop.frameCount ?? 6
      patch.sheetCols = prop.sheetCols ?? 6
      patch.sheetRows = prop.sheetRows ?? 1
      patch.fps = prop.fps ?? 10
      patch.rarityHint = 'none'
    }
    onPatchDraft(patch)
  }

  return (
    <div className="@container min-w-0 space-y-4">
      <input
        ref={refInputRef}
        type="file"
        accept="image/png,image/webp,image/jpeg"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void onUploadReference(file)
        }}
      />

      {/* Identity & Style Pack Lock */}
      <section className="space-y-2.5">
        <div className="space-y-1">
          <label htmlFor="pf-prop-name" className="text-[11px] font-medium text-slate-300">
            资产名称
          </label>
          <input
            id="pf-prop-name"
            type="text"
            value={prop.name}
            onChange={(e) => onPatchDraft({ name: e.target.value })}
            placeholder="例如：绯红生命药剂"
            className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-rose-400"
          />
        </div>

        <div className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-300">项目锁定画风包</span>
          <div className="flex items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-950/15 px-2.5 py-1.5 text-xs">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-amber-200">
              <Lock className="size-3 shrink-0 text-amber-300" aria-hidden="true" />
              <span className="truncate">
                {activeStylePack
                  ? `${activeStylePack.name} (${activeStylePack.techSpecs.artRoute === 'pixel' ? '像素' : '高清 2D'})`
                  : '内置默认画风'}
              </span>
            </span>
            {onOpenStyleLab && activeStylePack && (
              <button
                type="button"
                onClick={onOpenStyleLab}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[10px] font-medium text-amber-300 hover:text-amber-100"
              >
                <Palette className="size-2.5" aria-hidden="true" />
                <span>风格</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Category & Mode Controls */}
      <section className="space-y-2.5 border-t border-slate-800/80 pt-3">
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
            <Gem className="size-3 text-rose-300" aria-hidden="true" />
            <span>道具与图标分类</span>
          </div>
          <div
            role="radiogroup"
            aria-label="道具与图标分类"
            className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1"
          >
            {PROP_CATEGORY_ORDER.map((cat) => {
              const active = prop.category === cat
              return (
                <button
                  key={cat}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => handleCategoryChange(cat)}
                  className={cn(
                    'cursor-pointer rounded-md px-2 py-1 text-[11px] font-semibold transition-colors',
                    active
                      ? 'bg-rose-500/20 text-rose-100 ring-1 ring-rose-400/45'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  {PROP_ICON_CATEGORY_META[cat].shortLabel}
                </button>
              )
            })}
          </div>
          <p className="rounded-md border border-slate-800/80 bg-[#0D111A] px-2.5 py-1.5 text-[10px] leading-relaxed text-slate-400">
            {PROP_ICON_CATEGORY_META[prop.category].desc}
          </p>
        </div>

        {/* Skill Framing */}
        {prop.category === 'skill_icon' && (
          <div className="space-y-1">
            <span className="text-[11px] font-medium text-slate-300">技能构图模式</span>
            <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
              {(
                [
                  { id: 'full_bleed', label: '方框满绘技能图' },
                  { id: 'transparent_emblem', label: '透明纹章/Buff' },
                ] as { id: SkillIconFraming; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={prop.framing === opt.id}
                  onClick={() => onPatchDraft({ framing: opt.id })}
                  className={cn(
                    'cursor-pointer rounded px-2 py-1 font-medium transition-colors',
                    prop.framing === opt.id
                      ? 'bg-rose-500/20 text-rose-100'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* VFX Sheet Frame Count */}
        {prop.category === 'vfx_sheet' && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-cyan-500/25 bg-[#0D111A] px-2.5 py-1.5 text-[11px]">
            <span className="text-slate-300">序列帧数（21:9）</span>
            <div className="inline-flex gap-1 rounded border border-slate-800 bg-[#111622] p-0.5">
              {([6, 8] as const).map((cnt) => {
                const active = (prop.frameCount ?? 6) === cnt
                return (
                  <button
                    key={cnt}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      onPatchDraft({ frameCount: cnt, sheetCols: cnt, sheetRows: 1 })
                    }
                    className={cn(
                      'cursor-pointer rounded px-2 py-0.5 font-mono text-[10px] font-medium',
                      active
                        ? 'bg-cyan-500/20 text-cyan-100'
                        : 'text-slate-400 hover:text-slate-200'
                    )}
                  >
                    {cnt} 帧
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* World Prop Target Physical Height Ratio */}
        {prop.category === 'world_prop' && (
          <div className="space-y-1.5 rounded-lg border border-amber-500/25 bg-amber-950/12 p-2.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="inline-flex items-center gap-1 font-medium text-amber-200">
                <Ruler className="size-3" aria-hidden="true" />
                <span>世界高度比 (相对 1.0H 角色)</span>
              </span>
              <span className="font-mono text-emerald-300 tabular-nums">
                {(prop.worldHeightRatio ?? 0.55).toFixed(2)}H
              </span>
            </div>
            <input
              type="range"
              aria-label="世界高度比"
              min={0.15}
              max={3.0}
              step={0.05}
              value={prop.worldHeightRatio ?? 0.55}
              onChange={(e) => onPatchDraft({ worldHeightRatio: Number(e.target.value) })}
              className="w-full cursor-pointer accent-amber-400"
            />
            <div className="grid grid-cols-2 gap-1">
              {WORLD_PROP_HEIGHT_PRESETS.map((preset) => {
                const active = Math.abs((prop.worldHeightRatio ?? 0.55) - preset.ratio) < 0.03
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onPatchDraft({ worldHeightRatio: preset.ratio })}
                    className={cn(
                      'cursor-pointer rounded border px-2 py-1 text-left text-[10px] transition-colors',
                      active
                        ? 'border-amber-400/70 bg-amber-500/18 text-amber-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    )}
                  >
                    <div className="truncate font-semibold">{preset.label.split(' ')[0]}</div>
                    <div className="font-mono text-[9px] opacity-80 tabular-nums">
                      {preset.ratio.toFixed(2)}H
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Default Rarity Hint */}
        {prop.category !== 'vfx_sheet' && (
          <div className="space-y-1">
            <label htmlFor="pf-prop-rarity" className="text-[11px] font-medium text-slate-300">
              默认稀有度边框（本地 $0 随时可改）
            </label>
            <select
              id="pf-prop-rarity"
              value={prop.rarityHint}
              onChange={(e) => onPatchDraft({ rarityHint: e.target.value as PropRarityTier })}
              className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-rose-400"
            >
              {ICON_RARITY_FRAMES.map((rf) => (
                <option key={rf.id} value={rf.id}>
                  {rf.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {/* Commercial Quick Presets */}
      {categoryPresets.length > 0 && (
        <section className="space-y-1.5 border-t border-slate-800/80 pt-3">
          <div className="text-[11px] font-semibold text-slate-300">商用预设模板（点击填入）</div>
          <div className="flex flex-wrap gap-1">
            {categoryPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                title={preset.desc}
                onClick={() => onApplyPreset(preset)}
                className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-[10px] font-medium text-slate-200 transition-colors hover:border-rose-400/55 hover:text-rose-100"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Prompt, Palette, Reference Image & Series Co-Ref */}
      <section className="space-y-2.5 border-t border-slate-800/80 pt-3">
        <div className="space-y-1">
          <label htmlFor="pf-prop-prompt" className="text-[11px] font-medium text-slate-300">
            造型与单焦点特征提示词
          </label>
          <textarea
            id="pf-prop-prompt"
            rows={4}
            value={prop.prompt}
            onChange={(e) => onPatchDraft({ prompt: e.target.value })}
            placeholder="强调最醒目的轮廓与核心特征（避免琐碎小花纹，确保 32px 也清晰可辨）"
            className="w-full resize-y rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-2 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-rose-400"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="pf-prop-palette" className="text-[11px] font-medium text-slate-300">
            主色调备注（可选 · 60-30-10）
          </label>
          <input
            id="pf-prop-palette"
            type="text"
            value={prop.paletteNote ?? ''}
            onChange={(e) => onPatchDraft({ paletteNote: e.target.value })}
            placeholder="例如：宝石红主色、暖金点缀"
            className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-rose-400"
          />
        </div>

        {/* Series Co-Reference */}
        <div className="space-y-1">
          <label htmlFor="pf-prop-series-ref" className="text-[11px] font-medium text-slate-300">
            同系列参考资产（锁套图笔触手感）
          </label>
          <select
            id="pf-prop-series-ref"
            value={seriesRefKey}
            onChange={(e) => onSeriesRefKeyChange(e.target.value)}
            className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-rose-400"
          >
            <option value="">不叠加（仅跟随项目画风包）</option>
            {otherProps.map((p) => (
              <option key={p.id} value={`prop:${p.id}`}>
                [道具] {p.name}
              </option>
            ))}
            {modularParts.map((part) => (
              <option key={part.id} value={`part:${part.id}`}>
                [装备] {part.name}
              </option>
            ))}
          </select>
        </div>

        {/* Custom Reference Image Upload (`uploadFile`) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-slate-300">自定义参考图（可选）</span>
            {referenceUpload && (
              <button
                type="button"
                onClick={onClearReference}
                className="inline-flex cursor-pointer items-center gap-0.5 text-[10px] text-rose-300 hover:text-rose-200"
              >
                <X className="size-2.5" aria-hidden="true" />
                <span>移除</span>
              </button>
            )}
          </div>

          {referenceUpload ? (
            <div className="flex items-center gap-2 rounded-md border border-cyan-500/35 bg-cyan-500/8 p-2">
              <img
                src={referenceUpload.previewUrl}
                alt={referenceUpload.filename}
                className="size-10 shrink-0 rounded border border-slate-700 object-contain pixel-checker-sm"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] font-medium text-cyan-100">
                  {referenceUpload.filename}
                </div>
                <div className="text-[9px] text-cyan-300/80">已上传，生成主图时将作为造型参考</div>
              </div>
            </div>
          ) : persistedReferenceUrl ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 rounded-md border border-slate-700/90 bg-[#0D111A] p-2">
                <img
                  src={persistedReferenceUrl}
                  alt="已保存设计参考图"
                  className="size-10 shrink-0 rounded border border-slate-700 object-contain pixel-checker-sm"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11px] font-medium text-slate-200">
                    已存档设计参考图
                  </div>
                  <div className="text-[9px] text-slate-400">
                    重新生成时自动沿用，或在「版本」面板切换
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={uploadingReference}
                onClick={() => refInputRef.current?.click()}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-700 bg-[#0D111A] px-3 py-1.5 text-[11px] text-slate-300 transition-colors hover:border-cyan-400/55 hover:text-cyan-100 disabled:opacity-50"
              >
                <ImagePlus className="size-3.5" aria-hidden="true" />
                <span>{uploadingReference ? '正在上传参考图…' : '替换为新参考图'}</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={uploadingReference}
              onClick={() => refInputRef.current?.click()}
              className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-700 bg-[#0D111A] px-3 py-2 text-[11px] text-slate-300 transition-colors hover:border-cyan-400/55 hover:text-cyan-100 disabled:opacity-50"
            >
              <ImagePlus className="size-3.5" aria-hidden="true" />
              <span>{uploadingReference ? '正在上传参考图…' : '上传草图或参考图（PNG/JPG/WebP）'}</span>
            </button>
          )}
        </div>
      </section>

      {/* Resolution & Generate Trigger */}
      <section className="space-y-2.5 border-t border-slate-800/80 pt-3">
        <ResolutionPicker
          value={imageSize}
          onChange={onImageSizeChange}
          label="出图分辨率"
          layout="segmented"
          recommendedValue={prop.category === 'vfx_sheet' ? '2K' : '1K'}
        />

        <GenerateButton
          label={prop.imageUrl ? '重新生成主图' : `生成${PROP_ICON_CATEGORY_META[prop.category].shortLabel}`}
          icon={<Sparkles className="size-3.5" aria-hidden="true" />}
          onClick={onGenerateProp}
          estimatedCostUsd={unitCost}
          apiKeyMissing={apiKeyMissing}
          job={generateJob}
          requestedLocks={propLock}
          activeJobs={activeJobs}
          submitting={submitting}
          disabled={!prop.prompt.trim()}
          disabledReason={!prop.prompt.trim() ? '请先填写造型与特征提示词' : null}
          onCancel={generateJob ? () => onCancelJob(generateJob.id) : undefined}
          fullWidth
        />
      </section>
    </div>
  )
}
