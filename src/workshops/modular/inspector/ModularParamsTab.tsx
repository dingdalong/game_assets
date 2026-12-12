import { useRef } from 'react'
import {
  Check,
  ImagePlus,
  Layers,
  Loader2,
  Paintbrush,
  Scissors,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react'
import {
  CHARACTER_SCALE_CLASS_OPTIONS,
  defaultScaleClassForBodyType,
  estimateImageUnitUsd,
  getModularBodyTypeMeta,
  getModularPartSlotMeta,
  MODULAR_BODY_TYPE_OPTIONS,
  MODULAR_PART_SLOT_OPTIONS,
  MODULAR_PART_SLOTS,
  type CharacterScaleClass,
  type GeminiImageSize,
  type ModularBodyType,
  type ModularComposeMode,
  type ModularPartSlot,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import type { ModularStepId } from '@shared/pipelines'
import { GenerateButton } from '@/components/GenerateButton'
import { ResolutionPicker } from '@/components/ResolutionPicker'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type {
  CharacterOptionSummary,
  ModularBodyItem,
  ModularCompositeItem,
  ModularPartItem,
} from '../types'

export interface BodyFormState {
  name: string
  bodyType: ModularBodyType
  scaleClass: CharacterScaleClass
  heightScale: number
  skinTone: string
  hairStyle: string
  prompt: string
}

export interface PartFormState {
  sourceMode: 'create' | 'extract'
  slot: ModularPartSlot
  name: string
  prompt: string
  paletteNote: string
  extractCharacterId: string
  extractSlots: ModularPartSlot[]
  extractSourceUploadId: string | null
  extractSourcePreviewUrl: string | null
  extractHint: string
}

export interface ComposeFormState {
  mode: ModularComposeMode
  baseBodyId: string
  equippedPartIds: Partial<Record<ModularPartSlot, string>>
  swapSlot: ModularPartSlot
  faceHairNote: string
  dressingNote: string
  hasSwapMask: boolean
  swapMaskOpen: boolean
}

export interface ModularParamsTabProps {
  currentStep: ModularStepId
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  apiKeyMissing?: boolean
  isPixelStyle: boolean
  // Collections
  bodies: readonly ModularBodyItem[]
  parts: readonly ModularPartItem[]
  characters: readonly CharacterOptionSummary[]
  activeComposite: ModularCompositeItem | null
  // Forms
  bodyForm: BodyFormState
  onBodyFormChange: (patch: Partial<BodyFormState>) => void
  partForm: PartFormState
  onPartFormChange: (patch: Partial<PartFormState>) => void
  composeForm: ComposeFormState
  onComposeFormChange: (patch: Partial<ComposeFormState>) => void
  // Uploads
  uploadingBody?: boolean
  uploadingPart?: boolean
  uploadingExtractSource?: boolean
  onUploadBody: (file: File) => void | Promise<void>
  onUploadPart: (file: File) => void | Promise<void>
  onUploadExtractSource: (file: File) => void | Promise<void>
  // AI Jobs
  submittingJob?: boolean
  bodyJob: JobRecord | null
  partJob: JobRecord | null
  extractJob: JobRecord | null
  composeJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onGenerateBody: () => void | Promise<void>
  onGeneratePart: () => void | Promise<void>
  onExtractParts: () => void | Promise<void>
  onCompose: () => void | Promise<void>
  onCancelJob: (jobId: string) => void | Promise<void>
  // Navigation shortcuts
  onSelectStep: (step: ModularStepId) => void
}

export function ModularParamsTab({
  currentStep,
  imageSize,
  onImageSizeChange,
  apiKeyMissing = false,
  isPixelStyle,
  bodies,
  parts,
  characters,
  activeComposite,
  bodyForm,
  onBodyFormChange,
  partForm,
  onPartFormChange,
  composeForm,
  onComposeFormChange,
  uploadingBody = false,
  uploadingPart = false,
  uploadingExtractSource = false,
  onUploadBody,
  onUploadPart,
  onUploadExtractSource,
  submittingJob = false,
  bodyJob,
  partJob,
  extractJob,
  composeJob,
  activeJobs,
  onGenerateBody,
  onGeneratePart,
  onExtractParts,
  onCompose,
  onCancelJob,
  onSelectStep,
}: ModularParamsTabProps) {
  const bodyUploadRef = useRef<HTMLInputElement>(null)
  const partUploadRef = useRef<HTMLInputElement>(null)
  const extractUploadRef = useRef<HTMLInputElement>(null)

  const unitCost = estimateImageUnitUsd(imageSize)

  if (currentStep === 'bodies') {
    return (
      <div className="space-y-4 text-xs">
        <div className="space-y-1">
          <h3 className="font-semibold text-slate-100">AI 生成标准素体（Base Body）</h3>
          <p className="text-[11px] leading-relaxed text-slate-400">
            自动贴合游戏锁定的风格包画风，生成空手正面站姿素色打底素体，供后续反复换装合成。
          </p>
        </div>

        {/* Body Type Cards */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-300">选择基础体型</div>
          <div className="grid grid-cols-2 gap-1.5">
            {MODULAR_BODY_TYPE_OPTIONS.map((opt) => {
              const selected = bodyForm.bodyType === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    const def = defaultScaleClassForBodyType(opt.id)
                    onBodyFormChange({
                      bodyType: opt.id,
                      scaleClass: def.scaleClass,
                      heightScale: def.heightScale,
                    })
                  }}
                  className={cn(
                    'cursor-pointer rounded-lg border p-2 text-left transition-colors',
                    selected
                      ? 'border-violet-400/70 bg-violet-500/15 text-white'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  )}
                >
                  <div className="text-[11px] font-semibold">{opt.label}</div>
                  <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-slate-400">
                    {opt.desc}
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Scale Class 5-Tier */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-slate-300">素体身高档位（相对 1.0H 成人）</span>
            <span className="font-mono text-amber-300 tabular-nums">
              {bodyForm.heightScale.toFixed(2)}H
            </span>
          </div>
          <div className="grid grid-cols-5 gap-1">
            {CHARACTER_SCALE_CLASS_OPTIONS.map((cls) => (
              <button
                key={cls.id}
                type="button"
                aria-pressed={bodyForm.scaleClass === cls.id}
                onClick={() =>
                  onBodyFormChange({
                    scaleClass: cls.id,
                    heightScale: cls.heightScale,
                  })
                }
                className={cn(
                  'cursor-pointer rounded border px-1 py-1 text-center text-[10px] font-medium transition-colors',
                  bodyForm.scaleClass === cls.id
                    ? 'border-amber-400/70 bg-amber-500/18 text-amber-200'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                )}
              >
                <div>{cls.label.split(' ')[0]}</div>
                <div className="font-mono text-[9px] opacity-80 tabular-nums">
                  {cls.heightScale.toFixed(2)}×
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="space-y-1">
            <label htmlFor="mod-body-name" className="text-[11px] font-medium text-slate-300">
              素体名称（选填）
            </label>
            <input
              id="mod-body-name"
              type="text"
              value={bodyForm.name}
              onChange={(e) => onBodyFormChange({ name: e.target.value })}
              placeholder={`例：${getModularBodyTypeMeta(bodyForm.bodyType).label}`}
              className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="mod-body-skin" className="text-[11px] font-medium text-slate-300">
              肤色 / 气质（选填）
            </label>
            <input
              id="mod-body-skin"
              type="text"
              value={bodyForm.skinTone}
              onChange={(e) => onBodyFormChange({ skinTone: e.target.value })}
              placeholder="例：白皙自然肤色 / 健康小麦肤色"
              className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="mod-body-hair" className="text-[11px] font-medium text-slate-300">
              基础发型与五官（选填）
            </label>
            <input
              id="mod-body-hair"
              type="text"
              value={bodyForm.hairStyle}
              onChange={(e) => onBodyFormChange({ hairStyle: e.target.value })}
              placeholder="例：齐肩浅栗直发、沉稳眼神（留空生成百搭短发）"
              className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="mod-body-prompt" className="text-[11px] font-medium text-slate-300">
              额外素体特征（选填）
            </label>
            <textarea
              id="mod-body-prompt"
              rows={2}
              value={bodyForm.prompt}
              onChange={(e) => onBodyFormChange({ prompt: e.target.value })}
              placeholder="例：精灵尖耳、修长身姿（自动保持正面站姿与素色打底衣）"
              className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
            />
          </div>
        </div>

        <ResolutionPicker
          value={imageSize}
          onChange={onImageSizeChange}
          label="出图精度"
        />

        <GenerateButton
          label="AI 生成标准素体"
          estimatedCostUsd={unitCost}
          apiKeyMissing={apiKeyMissing}
          submitting={submittingJob}
          job={bodyJob}
          activeJobs={activeJobs}
          onClick={onGenerateBody}
          onCancel={bodyJob ? () => onCancelJob(bodyJob.id) : undefined}
          fullWidth
        />

        {/* Upload Self-Drawn Base Body */}
        <div className="space-y-2 border-t border-slate-800/80 pt-3">
          <div className="text-[11px] font-semibold text-slate-200">或上传自绘透明素体 ($0)</div>
          <p className="text-[10px] leading-relaxed text-slate-400">
            已有自绘立绘素体？直接上传 PNG 即可作为标准素体入库，无需花费 AI 费用。
          </p>
          <input
            ref={bodyUploadRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void onUploadBody(f)
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploadingBody}
            onClick={() => bodyUploadRef.current?.click()}
            className="w-full border-slate-700 bg-[#0D111A] text-slate-200 hover:border-violet-400/50 hover:text-white"
          >
            {uploadingBody ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <ImagePlus className="size-3.5" aria-hidden="true" />
            )}
            <span>{uploadingBody ? '上传入库中…' : '选择本地素体图片上传'}</span>
          </Button>
        </div>
      </div>
    )
  }

  if (currentStep === 'parts') {
    const charactersWithMaster = characters.filter((c) => Boolean(c.masterUrl || c.previewUrl))

    const toggleExtractSlot = (slot: ModularPartSlot) => {
      const has = partForm.extractSlots.includes(slot)
      const next = has
        ? partForm.extractSlots.filter((s) => s !== slot)
        : [...partForm.extractSlots, slot]
      if (next.length === 0) return
      onPartFormChange({ extractSlots: next })
    }

    const extractCount = Math.max(1, partForm.extractSlots.length)

    return (
      <div className="space-y-4 text-xs">
        {/* Dual Mode Switch */}
        <div
          role="group"
          aria-label="装备件创建方式"
          className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1"
        >
          <button
            type="button"
            aria-pressed={partForm.sourceMode === 'create'}
            onClick={() => onPartFormChange({ sourceMode: 'create' })}
            className={cn(
              'inline-flex cursor-pointer items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-semibold transition-colors',
              partForm.sourceMode === 'create'
                ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/45'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Sparkles className="size-3" aria-hidden="true" />
            <span>AI 原创生成</span>
          </button>
          <button
            type="button"
            aria-pressed={partForm.sourceMode === 'extract'}
            onClick={() => onPartFormChange({ sourceMode: 'extract' })}
            className={cn(
              'inline-flex cursor-pointer items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-semibold transition-colors',
              partForm.sourceMode === 'extract'
                ? 'bg-cyan-500/20 text-cyan-100 ring-1 ring-cyan-400/45'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Scissors className="size-3" aria-hidden="true" />
            <span>从角色提取装备</span>
          </button>
        </div>

        {partForm.sourceMode === 'create' ? (
          <>
            {/* Single Slot Selector */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-slate-300">选择装备槽位</div>
              <div className="grid grid-cols-2 gap-1.5">
                {MODULAR_PART_SLOT_OPTIONS.map((opt) => {
                  const selected = partForm.slot === opt.id
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onPartFormChange({ slot: opt.id })}
                      className={cn(
                        'cursor-pointer rounded-lg border p-2 text-left transition-colors',
                        selected
                          ? 'border-violet-400/70 bg-violet-500/15 text-white'
                          : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                      )}
                    >
                      <div className="text-[11px] font-semibold">{opt.label}</div>
                      <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-slate-400">
                        {opt.desc}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1">
                <label htmlFor="mod-part-name" className="text-[11px] font-medium text-slate-300">
                  装备名称（选填）
                </label>
                <input
                  id="mod-part-name"
                  type="text"
                  value={partForm.name}
                  onChange={(e) => onPartFormChange({ name: e.target.value })}
                  placeholder="例：翡翠符文游侠轻甲 / 星耀长剑"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="mod-part-prompt" className="text-[11px] font-medium text-slate-300">
                  外观与材质描述 *
                </label>
                <textarea
                  id="mod-part-prompt"
                  rows={3}
                  value={partForm.prompt}
                  onChange={(e) => onPartFormChange({ prompt: e.target.value })}
                  placeholder={getModularPartSlotMeta(partForm.slot).placeholder}
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-violet-400"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="mod-part-palette" className="text-[11px] font-medium text-slate-300">
                  配色倾向（选填 · 60-30-10）
                </label>
                <input
                  id="mod-part-palette"
                  type="text"
                  value={partForm.paletteNote}
                  onChange={(e) => onPartFormChange({ paletteNote: e.target.value })}
                  placeholder="例：60% 森林墨绿皮革，30% 深棕护带，10% 古铜搭扣"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
                />
              </div>
            </div>

            <ResolutionPicker value={imageSize} onChange={onImageSizeChange} label="出图精度" />

            <GenerateButton
              label="AI 生成独立装备件"
              estimatedCostUsd={unitCost}
              apiKeyMissing={apiKeyMissing}
              submitting={submittingJob}
              job={partJob}
              activeJobs={activeJobs}
              disabled={!partForm.prompt.trim()}
              disabledReason={!partForm.prompt.trim() ? '请先填写外观与材质描述' : undefined}
              onClick={onGeneratePart}
              onCancel={partJob ? () => onCancelJob(partJob.id) : undefined}
              fullWidth
            />

            {/* Upload self-drawn equipment PNG */}
            <div className="space-y-2 border-t border-slate-800/80 pt-3">
              <div className="text-[11px] font-semibold text-slate-200">或上传自绘装备图 ($0)</div>
              <input
                ref={partUploadRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void onUploadPart(f)
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploadingPart}
                onClick={() => partUploadRef.current?.click()}
                className="w-full border-slate-700 bg-[#0D111A] text-slate-200 hover:border-cyan-400/50 hover:text-white"
              >
                {uploadingPart ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ImagePlus className="size-3.5" aria-hidden="true" />
                )}
                <span>
                  {uploadingPart
                    ? '上传中…'
                    : `上传为「${getModularPartSlotMeta(partForm.slot).shortLabel}」件`}
                </span>
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="rounded-lg border border-cyan-500/25 bg-cyan-500/6 p-2.5 text-[11px] leading-relaxed text-cyan-100/90">
              勾选 1 个或多个目标槽位，直接从已有角色定妆图批量抠出并补全被遮挡部位。若某槽位失败，已成功提取的装备件会自动入库，并支持单独重试失败项。
            </p>

            {/* Source Character Selector */}
            <div className="space-y-1.5">
              <label htmlFor="mod-extract-char" className="text-[11px] font-medium text-slate-300">
                ① 选择来源角色定妆图
              </label>
              <select
                id="mod-extract-char"
                value={partForm.extractCharacterId}
                onChange={(e) =>
                  onPartFormChange({
                    extractCharacterId: e.target.value,
                    extractSourceUploadId: null,
                    extractSourcePreviewUrl: null,
                  })
                }
                className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
              >
                {charactersWithMaster.length === 0 ? (
                  <option value="">（暂无含定妆图的角色，可下方上传本地图片）</option>
                ) : (
                  charactersWithMaster.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))
                )}
              </select>

              <div className="flex items-center gap-2">
                <input
                  ref={extractUploadRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void onUploadExtractSource(f)
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={uploadingExtractSource}
                  onClick={() => extractUploadRef.current?.click()}
                  className="border-slate-700 bg-[#0D111A] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-100"
                >
                  {uploadingExtractSource ? (
                    <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <ImagePlus className="size-3" aria-hidden="true" />
                  )}
                  <span>
                    {partForm.extractSourceUploadId ? '已上传自定义图（更换）' : '或上传本地角色图'}
                  </span>
                </Button>
                {partForm.extractSourceUploadId && (
                  <button
                    type="button"
                    onClick={() =>
                      onPartFormChange({
                        extractSourceUploadId: null,
                        extractSourcePreviewUrl: null,
                      })
                    }
                    className="cursor-pointer text-[11px] text-slate-400 hover:text-rose-300"
                  >
                    清除
                  </button>
                )}
              </div>

              {partForm.extractSourcePreviewUrl && (
                <div className="flex justify-center rounded-md border border-slate-800 p-1.5 pixel-checker-sm">
                  <img
                    src={partForm.extractSourcePreviewUrl}
                    alt="待拆件来源图"
                    className="max-h-28 object-contain"
                  />
                </div>
              )}
            </div>

            {/* Multi-Slot Selection for Batch Extraction */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-300">
                  ② 勾选要提取的槽位（支持批量 · 已选 {partForm.extractSlots.length}）
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onPartFormChange({
                      extractSlots:
                        partForm.extractSlots.length === MODULAR_PART_SLOTS.length
                          ? ['weapon_main']
                          : [...MODULAR_PART_SLOTS],
                    })
                  }
                  className="cursor-pointer text-[10px] text-cyan-300 hover:underline"
                >
                  {partForm.extractSlots.length === MODULAR_PART_SLOTS.length ? '仅选主手' : '全选 4 槽'}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {MODULAR_PART_SLOT_OPTIONS.map((opt) => {
                  const checked = partForm.extractSlots.includes(opt.id)
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={checked}
                      onClick={() => toggleExtractSlot(opt.id)}
                      className={cn(
                        'flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-[11px] transition-colors',
                        checked
                          ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      )}
                    >
                      <span
                        className={cn(
                          'flex size-3.5 shrink-0 items-center justify-center rounded border',
                          checked
                            ? 'border-cyan-400 bg-cyan-400 text-slate-950'
                            : 'border-slate-600 bg-transparent'
                        )}
                      >
                        {checked && <Check className="size-2.5 stroke-[3]" aria-hidden="true" />}
                      </span>
                      <span className="truncate font-medium">{opt.shortLabel}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="space-y-1">
                <label htmlFor="mod-extract-name" className="text-[11px] font-medium text-slate-300">
                  名称前缀（选填）
                </label>
                <input
                  id="mod-extract-name"
                  type="text"
                  value={partForm.name}
                  onChange={(e) => onPartFormChange({ name: e.target.value })}
                  placeholder="例：圣殿骑士"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="mod-extract-hint" className="text-[11px] font-medium text-slate-300">
                  定向提取提示（选填）
                </label>
                <input
                  id="mod-extract-hint"
                  type="text"
                  value={partForm.extractHint}
                  onChange={(e) => onPartFormChange({ extractHint: e.target.value })}
                  placeholder="例：仅提取右手蓝晶长枪，去掉手部"
                  className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
                />
              </div>
            </div>

            <ResolutionPicker
              value={imageSize}
              onChange={onImageSizeChange}
              label="出图精度"
              costMultiplier={extractCount}
            />

            <GenerateButton
              label={
                extractCount > 1
                  ? `批量提取 ${extractCount} 个槽位装备`
                  : `提取「${getModularPartSlotMeta(partForm.extractSlots[0] ?? 'weapon_main').shortLabel}」`
              }
              icon={<Scissors className="size-3.5 shrink-0" aria-hidden="true" />}
              estimatedCostUsd={unitCost * extractCount}
              apiKeyMissing={apiKeyMissing}
              submitting={submittingJob}
              job={extractJob}
              activeJobs={activeJobs}
              disabled={!partForm.extractCharacterId && !partForm.extractSourceUploadId}
              disabledReason={
                !partForm.extractCharacterId && !partForm.extractSourceUploadId
                  ? '请先选择已有角色或上传一张角色图片'
                  : undefined
              }
              onClick={onExtractParts}
              onCancel={extractJob ? () => onCancelJob(extractJob.id) : undefined}
              fullWidth
            />
          </>
        )}
      </div>
    )
  }

  // ==================== Step 3: Compose Params ====================
  const canSwapSlot = Boolean(activeComposite?.imageUrl)
  const equippedCount = MODULAR_PART_SLOTS.filter((s) => Boolean(composeForm.equippedPartIds[s])).length
  const effectiveMode: ModularComposeMode =
    composeForm.mode === 'swap_slot' && canSwapSlot ? 'swap_slot' : 'full_dress'
  const missingSwapTarget =
    effectiveMode === 'swap_slot' && !composeForm.equippedPartIds[composeForm.swapSlot]

  const composeDisabledReason = !composeForm.baseBodyId
    ? '请先选择一个标准素体'
    : equippedCount === 0
      ? '请至少勾选 1 件装备部件'
      : missingSwapTarget
        ? `请为待替换槽位「${getModularPartSlotMeta(composeForm.swapSlot).shortLabel}」选择新装备`
        : undefined

  return (
    <div className="space-y-4 text-xs">
      {/* Compose Mode Switch */}
      <div
        role="group"
        aria-label="融合模式"
        className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1"
      >
        <button
          type="button"
          aria-pressed={effectiveMode === 'full_dress'}
          onClick={() => onComposeFormChange({ mode: 'full_dress', swapMaskOpen: false })}
          className={cn(
            'cursor-pointer rounded-md py-1.5 text-[11px] font-semibold transition-colors',
            effectiveMode === 'full_dress'
              ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/45'
              : 'text-slate-400 hover:text-slate-200'
          )}
        >
          全身穿戴融合
        </button>
        <button
          type="button"
          disabled={!canSwapSlot}
          aria-pressed={effectiveMode === 'swap_slot'}
          onClick={() => onComposeFormChange({ mode: 'swap_slot' })}
          title={
            canSwapSlot
              ? '锁定当前融合图的脸型/身形与其他装备，仅替换 1 个目标槽位'
              : '先完成一次全身融合后即可开启局部换件'
          }
          className={cn(
            'cursor-pointer rounded-md py-1.5 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45',
            effectiveMode === 'swap_slot'
              ? 'bg-cyan-500/20 text-cyan-100 ring-1 ring-cyan-400/45'
              : 'text-slate-400 hover:text-slate-200'
          )}
        >
          局部单件替换
        </button>
      </div>

      {/* 1. Pick Base Body */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-medium text-slate-300">① 选择标准素体 *</span>
          <button
            type="button"
            onClick={() => onSelectStep('bodies')}
            className="cursor-pointer text-[10px] text-violet-300 hover:underline"
          >
            + 管理素体
          </button>
        </div>

        {bodies.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-3 text-center text-[11px] text-slate-400">
            暂无素体，请先在第 1 步创建或上传素体。
          </div>
        ) : (
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {bodies.map((b) => {
              const active = composeForm.baseBodyId === b.id
              return (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onComposeFormChange({ baseBodyId: b.id })}
                  className={cn(
                    'flex w-20 shrink-0 cursor-pointer flex-col items-center rounded-lg border p-1 transition-colors',
                    active
                      ? 'border-violet-400 bg-violet-500/18 text-white'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:border-slate-700'
                  )}
                >
                  {b.imageUrl && (
                    <img
                      src={b.imageUrl}
                      alt={b.name}
                      className={cn(
                        'size-14 rounded object-contain pixel-checker-sm',
                        isPixelStyle && 'pixel-crisp'
                      )}
                    />
                  )}
                  <span className="mt-1 w-full truncate text-center text-[10px] font-medium">
                    {b.name}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* 2. Pick 4 Equipment Slots */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-medium text-slate-300">
            {effectiveMode === 'swap_slot'
              ? '② 选定待替换槽位及新装备'
              : '② 勾选要穿戴的装备件（≥1）'}
          </span>
          <button
            type="button"
            onClick={() => onSelectStep('parts')}
            className="cursor-pointer text-[10px] text-violet-300 hover:underline"
          >
            + 补充装备
          </button>
        </div>

        <div className="space-y-1.5">
          {MODULAR_PART_SLOT_OPTIONS.map((slotMeta) => {
            const slotParts = parts.filter((p) => p.slot === slotMeta.id)
            const chosenId = composeForm.equippedPartIds[slotMeta.id] ?? ''
            const chosenPart = slotParts.find((p) => p.id === chosenId) ?? null
            const isSwapTarget = effectiveMode === 'swap_slot' && composeForm.swapSlot === slotMeta.id
            return (
              <div
                key={slotMeta.id}
                className={cn(
                  'flex items-center gap-2 rounded-lg border p-2 transition-colors',
                  isSwapTarget
                    ? 'border-cyan-400/70 bg-cyan-500/10'
                    : chosenPart
                      ? 'border-violet-500/35 bg-[#0D111A]'
                      : 'border-slate-800/80 bg-[#0D111A]'
                )}
              >
                {effectiveMode === 'swap_slot' && (
                  <input
                    type="radio"
                    name="mod-swap-slot"
                    aria-label={`替换 ${slotMeta.label}`}
                    checked={composeForm.swapSlot === slotMeta.id}
                    onChange={() => onComposeFormChange({ swapSlot: slotMeta.id })}
                    className="cursor-pointer accent-cyan-400"
                  />
                )}

                <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded border border-slate-800 pixel-checker-sm">
                  {chosenPart?.imageUrl ? (
                    <img
                      src={chosenPart.imageUrl}
                      alt={chosenPart.name}
                      className={cn('size-full object-contain p-0.5', isPixelStyle && 'pixel-crisp')}
                    />
                  ) : (
                    <span className="text-[9px] text-slate-600">空</span>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <label
                      htmlFor={`mod-slot-${slotMeta.id}`}
                      className="text-[10px] font-semibold text-slate-200"
                    >
                      {slotMeta.label}
                    </label>
                    {chosenId && (
                      <button
                        type="button"
                        aria-label={`清空 ${slotMeta.label}`}
                        onClick={() => {
                          const next = { ...composeForm.equippedPartIds }
                          delete next[slotMeta.id]
                          onComposeFormChange({ equippedPartIds: next })
                        }}
                        className="cursor-pointer text-slate-500 hover:text-rose-300"
                      >
                        <X className="size-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <select
                    id={`mod-slot-${slotMeta.id}`}
                    value={chosenId}
                    onChange={(e) => {
                      const val = e.target.value
                      const next = { ...composeForm.equippedPartIds }
                      if (val) next[slotMeta.id] = val
                      else delete next[slotMeta.id]
                      onComposeFormChange({
                        equippedPartIds: next,
                        ...(effectiveMode === 'swap_slot' && val ? { swapSlot: slotMeta.id } : {}),
                      })
                    }}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-2 py-1 text-[11px] text-slate-200 outline-none focus-visible:border-violet-400"
                  >
                    <option value="">不穿戴（留空）</option>
                    {slotParts.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* 3. Notes */}
      <div className="space-y-2">
        <div className="space-y-1">
          <label htmlFor="mod-face-note" className="text-[11px] font-medium text-slate-300">
            发型 / 表情微调（选填）
          </label>
          <input
            id="mod-face-note"
            type="text"
            value={composeForm.faceHairNote}
            onChange={(e) => onComposeFormChange({ faceHairNote: e.target.value })}
            placeholder="例：银白短发、沉着眼神"
            className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="mod-dress-note" className="text-[11px] font-medium text-slate-300">
            穿戴融合细节（选填）
          </label>
          <input
            id="mod-dress-note"
            type="text"
            value={composeForm.dressingNote}
            onChange={(e) => onComposeFormChange({ dressingNote: e.target.value })}
            placeholder="例：披风扣在肩甲下方，长袍不过踝"
            className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
          />
        </div>
      </div>

      {/* Optional Hard Mask Trigger in swap_slot mode */}
      {effectiveMode === 'swap_slot' && activeComposite?.imageUrl && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => onComposeFormChange({ swapMaskOpen: !composeForm.swapMaskOpen })}
          className={cn(
            'w-full',
            composeForm.hasSwapMask
              ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
              : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:border-cyan-400/50 hover:text-white'
          )}
        >
          <Paintbrush className="size-3" aria-hidden="true" />
          <span>
            {composeForm.swapMaskOpen
              ? '收起中间硬遮罩画板'
              : composeForm.hasSwapMask
                ? '已绘制硬遮罩（点击调整）'
                : '在画布绘制局部替换硬遮罩（可选）'}
          </span>
        </Button>
      )}

      <ResolutionPicker value={imageSize} onChange={onImageSizeChange} label="出图精度" />

      <GenerateButton
        label={
          effectiveMode === 'swap_slot'
            ? `局部替换「${getModularPartSlotMeta(composeForm.swapSlot).shortLabel}」`
            : 'AI 二次融合定妆'
        }
        icon={
          effectiveMode === 'swap_slot' ? (
            <Wand2 className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Layers className="size-3.5 shrink-0" aria-hidden="true" />
          )
        }
        estimatedCostUsd={unitCost}
        apiKeyMissing={apiKeyMissing}
        submitting={submittingJob}
        job={composeJob}
        activeJobs={activeJobs}
        disabled={Boolean(composeDisabledReason)}
        disabledReason={composeDisabledReason}
        onClick={onCompose}
        onCancel={composeJob ? () => onCancelJob(composeJob.id) : undefined}
        fullWidth
      />
    </div>
  )
}
