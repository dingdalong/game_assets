import { useRef, useState } from 'react'
import {
  Download,
  GitBranch,
  ImagePlus,
  Layers,
  Loader2,
  Lock,
  Palette,
  Ruler,
  Shirt,
  Trash2,
} from 'lucide-react'
import {
  CHARACTER_SCALE_CLASS_OPTIONS,
  estimateImageUnitUsd,
  extractStyleMediumLabels,
  getCharacterScaleClassMeta,
  getModularPartSlotMeta,
  MODULAR_PART_SLOTS,
  PERSPECTIVE_LABELS_ZH,
  type CharacterBible,
  type CharacterConfig,
  type CharacterScaleClass,
  type GeminiImageSize,
  type StyleCapabilities,
  type StylePack,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { DEMO_PRESETS, type DemoPreset } from '@/lib/demoSprites'
import { downloadEquipmentIconPng } from '@/lib/iconExport'
import { uploadFile } from '@/app/uploadFile'
import { GenerateButton } from '@/components/GenerateButton'
import { ResolutionPicker } from '@/components/ResolutionPicker'
import { BibleInlineEditor } from './BibleInlineEditor'

export interface MasterParamsTabProps {
  gameId: string | null
  characterId: string | null
  characterName: string
  onCharacterNameChange: (name: string) => void
  config: CharacterConfig
  onConfigChange: (next: CharacterConfig) => void
  bible: CharacterBible | null
  onBibleChange: (next: CharacterBible) => void
  hasMasterImage: boolean
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  boundStylePack: StylePack | null
  capabilities?: StyleCapabilities
  canonicalBodyPx: number
  isHdSmooth: boolean
  demoMode: boolean
  activeDemoPresetId?: string
  onSelectDemoPreset?: (preset: DemoPreset) => void
  onOpenStyleLab?: (stylePackId?: string | null) => void
  onOpenModularWorkshop?: () => void
  /** Uploaded reference image uploadId (or preview URL) */
  referenceUploadId: string | null
  referencePreviewUrl: string | null
  onReferenceUploaded: (uploadId: string | null, previewUrl: string | null) => void
  onGenerateMaster: () => void | Promise<void>
  onRegenerateBible: () => void | Promise<void>
  masterJob: JobRecord | null
  bibleJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onCancelJob: (jobId: string) => void | Promise<void>
}

export function MasterParamsTab({
  gameId,
  characterId,
  characterName,
  onCharacterNameChange,
  config,
  onConfigChange,
  bible,
  onBibleChange,
  hasMasterImage,
  imageSize,
  onImageSizeChange,
  boundStylePack,
  capabilities,
  canonicalBodyPx,
  isHdSmooth,
  demoMode,
  activeDemoPresetId,
  onSelectDemoPreset,
  onOpenStyleLab,
  onOpenModularWorkshop,
  referencePreviewUrl,
  onReferenceUploaded,
  onGenerateMaster,
  onRegenerateBible,
  masterJob,
  bibleJob,
  activeJobs,
  onCancelJob,
}: MasterParamsTabProps) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploadingRef, setUploadingRef] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)

  const activeHeightScale =
    typeof config.heightScale === 'number' && Number.isFinite(config.heightScale)
      ? Math.max(0.35, Math.min(2.0, config.heightScale))
      : 1.0
  const activeScaleClass: CharacterScaleClass = config.scaleClass || 'standard'
  const activeScaleMeta = getCharacterScaleClassMeta(activeScaleClass)

  const handleUploadReference = async (file: File | undefined) => {
    if (!file) return
    setUploadError(null)
    if (demoMode || !gameId) {
      const url = URL.createObjectURL(file)
      onReferenceUploaded(null, url)
      return
    }
    setUploadingRef(true)
    try {
      const res = await uploadFile(file, gameId, { filename: file.name })
      const previewUrl = URL.createObjectURL(file)
      onReferenceUploaded(res.uploadId, previewUrl)
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err))
    } finally {
      setUploadingRef(false)
    }
  }

  const effectiveRefPreview = referencePreviewUrl || config.referenceImageDataUrl || null
  const requestedLocks = characterId ? [`character:${characterId}`] : undefined

  return (
    <div className="space-y-4 text-xs">
      {/* Demo Showcase Presets */}
      {demoMode && onSelectDemoPreset && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-200">演示角色预设</span>
            <span className="text-[10px] text-slate-500">纯浏览器离线</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {DEMO_PRESETS.map((preset) => {
              const active = activeDemoPresetId === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectDemoPreset(preset)}
                  className={`flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                    active
                      ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-semibold">{preset.title}</span>
                    <span className="shrink-0 rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-emerald-300">
                      {preset.recommendedSize}px
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {preset.bible.colorPalette.slice(0, 4).map((hex) => (
                      <span
                        key={hex}
                        className="h-2 w-2 rounded-xs border border-white/15"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                    <span className="ml-auto truncate text-[9px] text-slate-400">
                      {preset.hasRealAiAssets ? '实图' : '程序'}
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Locked Style Pack Card */}
      {boundStylePack && (
        <div className="space-y-1.5 rounded-lg border border-amber-500/35 bg-amber-950/15 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 font-semibold text-amber-200">
              <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
              <span className="truncate">{boundStylePack.name}</span>
              {boundStylePack.parentStylePackName && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-violet-500/18 px-1 py-0.5 text-[9px] text-violet-200">
                  <GitBranch className="h-2.5 w-2.5" aria-hidden="true" />
                  {boundStylePack.parentStylePackName}
                </span>
              )}
            </div>
            {onOpenStyleLab && (
              <button
                type="button"
                onClick={() => onOpenStyleLab(boundStylePack.id)}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[10px] font-medium text-amber-300 hover:text-amber-200"
              >
                <Palette className="h-3 w-3" aria-hidden="true" />
                <span>调整</span>
              </button>
            )}
          </div>
          <p className="font-mono text-[10px] text-slate-300">
            {boundStylePack.techSpecs.artRoute === 'pixel' ? '像素艺术' : '高清 2D'}
            {extractStyleMediumLabels(boundStylePack.tags, 2).length > 0
              ? ` · ${extractStyleMediumLabels(boundStylePack.tags, 2).join(' / ')}`
              : ''}{' '}
            · {PERSPECTIVE_LABELS_ZH[boundStylePack.techSpecs.perspective].split(' ')[0]}
            {capabilities ? ` · ${capabilities.allowedSpriteSizes.join('/')}px` : ''}
          </p>
        </div>
      )}

      {/* Modular Recipe Card */}
      {config.modularRecipe?.baseBodyId && (
        <div className="space-y-2 rounded-lg border border-violet-500/35 bg-violet-950/20 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 font-semibold text-violet-200">
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>模块化穿戴配方</span>
            </span>
            <div className="flex items-center gap-1">
              {Object.values(config.modularRecipe.equippedPartSummaries || {}).some((s) =>
                Boolean(s?.imageUrl)
              ) && (
                <button
                  type="button"
                  onClick={() => {
                    const summaries = config.modularRecipe?.equippedPartSummaries || {}
                    for (const slot of MODULAR_PART_SLOTS) {
                      const s = summaries[slot]
                      if (s?.imageUrl) {
                        void downloadEquipmentIconPng({
                          imageUrl: s.imageUrl,
                          filename: `${s.id}_icon_128px.png`,
                          size: 128,
                          rarity: 'none',
                          pixelCrisp: !isHdSmooth,
                        })
                      }
                    }
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-cyan-200"
                >
                  <Download className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>图标</span>
                </button>
              )}
              {onOpenModularWorkshop && (
                <button
                  type="button"
                  onClick={onOpenModularWorkshop}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-violet-400/50 bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-100"
                >
                  <Shirt className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>换装</span>
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-1 text-[10px]">
            <span className="rounded border border-violet-500/30 bg-[#0D111A] px-1.5 py-0.5 text-violet-100">
              体模：{config.modularRecipe.baseBodyName || config.modularRecipe.baseBodyId}
            </span>
            {MODULAR_PART_SLOTS.map((slot) => {
              const s = config.modularRecipe?.equippedPartSummaries?.[slot]
              if (!s) return null
              return (
                <span
                  key={slot}
                  className="rounded border border-slate-700 bg-[#0D111A] px-1.5 py-0.5 text-slate-200"
                >
                  {getModularPartSlotMeta(slot).shortLabel}：{s.name}
                </span>
              )
            })}
          </div>
        </div>
      )}

      {/* Character Name + Prompt */}
      <div className="space-y-2">
        <div className="space-y-1">
          <label htmlFor="char-name-input" className="block font-medium text-slate-300">
            角色名称
          </label>
          <input
            id="char-name-input"
            type="text"
            value={characterName}
            onChange={(e) => onCharacterNameChange(e.target.value)}
            placeholder="例如：圣焰女武神"
            className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label htmlFor="char-prompt-input" className="font-medium text-slate-200">
              角色描述（提示词）
            </label>
            <span className="text-[10px] text-slate-500">支持中英文</span>
          </div>
          <textarea
            id="char-prompt-input"
            rows={4}
            value={config.prompt}
            onChange={(e) => onConfigChange({ ...config, prompt: e.target.value })}
            placeholder="例如：银白轻甲配鎏金肩甲的女武神，绯红披风，手持发光金晶长枪…"
            className="w-full resize-none rounded-lg border border-slate-700/80 bg-[#0D111A] px-2.5 py-2 text-xs leading-relaxed text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        {boundStylePack && (
          <div className="space-y-1">
            <label htmlFor="char-palette-pref-input" className="block text-[11px] text-amber-200/90">
              专属配色倾向（选填）
            </label>
            <input
              id="char-palette-pref-input"
              type="text"
              value={config.palettePreference || ''}
              onChange={(e) => onConfigChange({ ...config, palettePreference: e.target.value })}
              placeholder="例：墨黑长袍为主、深靛蓝护肩、亮翠绿法杖点缀"
              className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
            />
          </div>
        )}

        {/* Binary Reference Image Upload (`uploadFile`) */}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            void handleUploadReference(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        {effectiveRefPreview ? (
          <div className="flex items-center gap-2.5 rounded-lg border border-slate-700/80 bg-[#0D111A] p-2">
            <img
              src={effectiveRefPreview}
              alt="视觉参考图"
              className="h-10 w-10 shrink-0 rounded border border-slate-700 object-contain pixel-checker-sm"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-slate-200">已载入视觉参考图</div>
              <div className="truncate text-[10px] text-slate-400">生成时参照此图配色与轮廓</div>
            </div>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="cursor-pointer rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
            >
              更换
            </button>
            <button
              type="button"
              aria-label="移除参考图"
              onClick={() => {
                onReferenceUploaded(null, null)
                onConfigChange({ ...config, referenceImageDataUrl: null })
              }}
              className="cursor-pointer rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={uploadingRef}
            onClick={() => fileRef.current?.click()}
            className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/60 px-2.5 py-2 text-[11px] text-slate-400 hover:border-slate-600 hover:text-slate-200 disabled:opacity-50"
          >
            <span className="inline-flex items-center gap-1.5">
              {uploadingRef ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" aria-hidden="true" />
              ) : (
                <ImagePlus className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              )}
              <span>{uploadingRef ? '正在上传参考图…' : '附加参考原画/草图（可选）'}</span>
            </span>
            <span className="text-[10px] text-slate-500">PNG/JPG/WebP</span>
          </button>
        )}
        {uploadError && <p className="text-[11px] text-rose-300">{uploadError}</p>}
      </div>

      {/* Resolution Picker */}
      <div className="border-t border-slate-800/80 pt-3">
        <ResolutionPicker
          label="定妆 AI 出图分辨率"
          value={imageSize}
          onChange={onImageSizeChange}
          disabled={Boolean(masterJob && masterJob.state === 'running')}
        />
      </div>

      {/* Height Scale Class */}
      <div className="space-y-2 border-t border-slate-800/80 pt-3">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1 font-medium text-slate-300">
            <Ruler className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
            <span>体型身高等级 ($0)</span>
          </span>
          <span className="font-mono text-[11px] text-emerald-300 tabular-nums">
            {activeHeightScale.toFixed(2)}H · {canonicalBodyPx}px
          </span>
        </div>
        <div className="grid grid-cols-5 gap-1">
          {CHARACTER_SCALE_CLASS_OPTIONS.map((cls) => {
            const active = activeScaleClass === cls.id
            return (
              <button
                key={cls.id}
                type="button"
                aria-pressed={active}
                title={`${cls.label}：${cls.desc}`}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    scaleClass: cls.id,
                    heightScale: cls.heightScale,
                  })
                }
                className={`cursor-pointer rounded border px-1 py-1 text-center text-[10px] font-medium transition-colors ${
                  active
                    ? 'border-amber-400/70 bg-amber-500/18 text-amber-200'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                }`}
              >
                <div>{cls.label.split(' ')[0]}</div>
                <div className="font-mono text-[9px] opacity-80">{cls.heightScale.toFixed(2)}×</div>
              </button>
            )
          })}
        </div>
        <div className="flex items-center gap-2">
          <input
            type="range"
            aria-label="精细调节角色身高倍率"
            min={0.35}
            max={1.8}
            step={0.05}
            value={activeHeightScale}
            onChange={(e) => {
              const v = Number(e.target.value)
              const nearest = CHARACTER_SCALE_CLASS_OPTIONS.reduce((best, cur) =>
                Math.abs(cur.heightScale - v) < Math.abs(best.heightScale - v) ? cur : best
              )
              onConfigChange({ ...config, scaleClass: nearest.id, heightScale: v })
            }}
            className="flex-1"
          />
          <span className="shrink-0 text-[10px] text-slate-400">
            {activeScaleMeta.desc.split('（')[0]}
          </span>
        </div>
      </div>

      {/* Inline Editable Character Bible (editable BEFORE master generation!) */}
      <div className="border-t border-slate-800/80 pt-3">
        <BibleInlineEditor
          bible={bible}
          characterName={characterName}
          onBibleChange={onBibleChange}
          onRegenerateBible={() => void onRegenerateBible()}
          hasMasterImage={hasMasterImage}
          demoMode={demoMode}
          isJobRunning={Boolean(bibleJob && bibleJob.state === 'running')}
          disabled={!config.prompt.trim() && !hasMasterImage}
        />
      </div>

      {/* Primary Generate CTA */}
      <div className="border-t border-slate-800/80 pt-3">
        <GenerateButton
          label={hasMasterImage ? '重新生成正面定妆 (S)' : '生成正面定妆 (S)'}
          estimatedCostUsd={estimateImageUnitUsd(imageSize)}
          demoMode={demoMode}
          job={masterJob}
          requestedLocks={requestedLocks}
          activeJobs={activeJobs}
          disabled={!config.prompt.trim()}
          disabledReason={!config.prompt.trim() ? '请先填写角色描述提示词' : undefined}
          onClick={onGenerateMaster}
          onCancel={masterJob ? () => onCancelJob(masterJob.id) : undefined}
          fullWidth
        />
      </div>
    </div>
  )
}
