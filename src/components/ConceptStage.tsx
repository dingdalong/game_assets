import { useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  Palette,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react'
import {
  PERSPECTIVE_LABELS_ZH,
  SOURCE_RENDER_LABELS_ZH,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type PerspectiveMode,
  type PixelArtStyle,
  type SpriteSize,
} from '@shared/types'
import type { PixelBuffer } from '@/lib/pixelCore'
import { DEMO_PRESETS, type DemoPreset } from '@/lib/demoSprites'
import { PixelCanvas } from './PixelCanvas'

interface ConceptStageProps {
  config: CharacterConfig
  onConfigChange: (next: CharacterConfig) => void
  onSelectPreset: (preset: DemoPreset) => void
  activePresetId: string
  bible: CharacterBible | null
  onBibleChange: (next: CharacterBible) => void
  rawMasterDataUrl: string | null
  processedMaster: PixelBuffer | null
  chromaHex: ChromaKeyColor
  demoMode: boolean
  busy: boolean
  busyLabel: string
  onGenerateMaster: (presetId?: string) => Promise<void>
  onEditMaster: (instruction: string) => Promise<void>
  onNextStage: () => void
}

const STYLE_OPTIONS: { id: PixelArtStyle; label: string; desc: string }[] = [
  { id: 'snes_16bit', label: '16-bit SNES', desc: '经典 RPG 质感' },
  { id: 'gba_modern', label: '现代 GBA', desc: '明快色相偏移' },
  { id: 'hd_2d', label: 'HD-2D 奇幻', desc: '精细光影层次' },
  { id: 'dark_fantasy', label: '暗黑奇幻', desc: '硬派高对比轮廓' },
  { id: 'cyberpunk_neon', label: '赛博霓虹', desc: '机能荧光线条' },
  { id: 'chibi_cute', label: 'Q版萌系', desc: '2.5头身星露谷风' },
  { id: 'gameboy_retro', label: '复古掌机', desc: '极简限色像素' },
]

const PERSPECTIVE_OPTIONS: PerspectiveMode[] = ['topdown_34', 'isometric', 'rpg_classic']

export function ConceptStage({
  config,
  onConfigChange,
  onSelectPreset,
  activePresetId,
  bible,
  onBibleChange,
  rawMasterDataUrl,
  processedMaster,
  chromaHex,
  demoMode,
  busy,
  busyLabel,
  onGenerateMaster,
  onEditMaster,
  onNextStage,
}: ConceptStageProps) {
  const [viewMode, setViewMode] = useState<'pixel' | 'raw'>('pixel')
  const [editPrompt, setEditPrompt] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [bibleOpen, setBibleOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const isHdTier = config.spriteSize >= 64
  const currentStyleLabel = STYLE_OPTIONS.find((s) => s.id === config.style)?.label || config.style
  const currentPerspLabel = PERSPECTIVE_LABELS_ZH[config.perspective].split(' ')[0]
  const currentRenderModeLabel =
    SOURCE_RENDER_LABELS_ZH[config.sourceRenderMode || 'native_pixel']
  const hasMaster = Boolean(processedMaster || rawMasterDataUrl)

  const handleUploadRef = (file: File | undefined) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onConfigChange({ ...config, referenceImageDataUrl: reader.result })
      }
    }
    reader.readAsDataURL(file)
  }

  const handleSubmitEdit = async () => {
    if (!editPrompt.trim() || busy || demoMode) return
    const cmd = editPrompt.trim()
    setEditPrompt('')
    await onEditMaster(cmd)
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left Column: Streamlined Character Setup (Primary CTA visible above the fold) */}
      <section className="flex flex-col gap-4 rounded-xl border border-slate-800/90 bg-[#111622] p-5 lg:col-span-5">
        <div>
          <h1 className="text-base font-semibold text-white">角色定妆</h1>
          <p className="mt-1 text-xs text-slate-400">
            {demoMode
              ? '点选下方范例直接预览完整流程，或切到顶部「AI 实时」创作新角色。'
              : '描述外观或上传参考图，先定好正面造型，后续 8 方位与动作都会严格对齐它。'}
          </p>
        </div>

        {/* Compact 2x2 Showcase Presets (replaces double nested tier blocks) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">快速范例</span>
            <span className="text-[11px] text-slate-500">高清 96px 与复古像素对比</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {DEMO_PRESETS.map((preset) => {
              const active = activePresetId === preset.id
              const isPresetHd = preset.tier === 'hd'
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectPreset(preset)}
                  className={`flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors duration-150 ${
                    active
                      ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold">{preset.title}</span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                        preset.hasRealAiAssets
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {preset.recommendedSize}px
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1" aria-hidden="true">
                      {preset.bible.colorPalette.slice(0, 4).map((hex) => (
                        <span
                          key={hex}
                          className="h-2 w-2 rounded-xs border border-white/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    <span className="truncate text-[10px] text-slate-400">
                      {isPresetHd ? '高清 HD-2D' : '经典复古'}
                      {preset.hasRealAiAssets ? ' · 实图' : ''}
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Prompt Input + Inline Compact Reference Image Attachment */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="char-prompt" className="text-xs font-medium text-slate-200">
              角色描述
            </label>
            <span className="text-[11px] text-slate-500">支持中英文</span>
          </div>
          <textarea
            id="char-prompt"
            name="characterPrompt"
            rows={4}
            autoComplete="off"
            value={config.prompt}
            onChange={(e) => onConfigChange({ ...config, prompt: e.target.value })}
            placeholder="例如：深蓝风衣配金色护肩的像素炼金术士，银色短发，背着发蓝光的药水背包…"
            className="w-full resize-none rounded-lg border border-slate-700/80 bg-[#0D111A] px-3 py-2.5 text-xs leading-relaxed text-slate-100 placeholder-slate-500 transition-colors duration-150 focus:border-cyan-400"
          />

          {/* Compact Reference Image Row (only expands when an image is attached) */}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => handleUploadRef(e.target.files?.[0])}
          />
          {config.referenceImageDataUrl ? (
            <div className="flex items-center gap-3 rounded-lg border border-slate-700/80 bg-[#0D111A] p-2">
              <img
                src={config.referenceImageDataUrl}
                alt="已上传的角色参考图"
                width={44}
                height={44}
                className="h-11 w-11 shrink-0 rounded border border-slate-700 object-contain pixel-checker-sm"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-slate-100">已载入视觉参考图</p>
                <p className="truncate text-[11px] text-slate-400">
                  生成时将参照此图的配色与外观
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="cursor-pointer rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 transition-colors duration-150 hover:bg-slate-800 hover:text-white"
                >
                  更换
                </button>
                <button
                  type="button"
                  onClick={() => onConfigChange({ ...config, referenceImageDataUrl: null })}
                  aria-label="移除参考图"
                  title="移除参考图"
                  className="cursor-pointer rounded-md p-1.5 text-slate-400 transition-colors duration-150 hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/60 px-3 py-2 text-xs text-slate-400 transition-colors duration-150 hover:border-slate-600 hover:text-slate-200"
            >
              <span className="inline-flex items-center gap-2">
                <ImagePlus className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                <span>附加参考原画或草图（可选）</span>
              </span>
              <span className="text-[11px] text-slate-500">PNG / JPG / WebP</span>
            </button>
          )}
        </div>

        {/* Concise Quality Tier Switch + Progressive Disclosure for Detailed Specs */}
        <div className="space-y-2.5 border-t border-slate-800/80 pt-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">像素画质</span>
            <div
              role="group"
              aria-label="像素画质档位"
              className="inline-flex rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
            >
              <button
                type="button"
                aria-pressed={isHdTier}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    style: 'hd_2d',
                    spriteSize: 96,
                  })
                }
                className={`cursor-pointer rounded-md px-3 py-1 font-medium transition-colors duration-150 ${
                  isHdTier
                    ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                高清精细 96px
              </button>
              <button
                type="button"
                aria-pressed={!isHdTier}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    style: config.style === 'hd_2d' ? 'snes_16bit' : config.style,
                    spriteSize: config.spriteSize >= 64 ? 48 : config.spriteSize,
                  })
                }
                className={`cursor-pointer rounded-md px-3 py-1 font-medium transition-colors duration-150 ${
                  !isHdTier
                    ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                经典复古 32/48px
              </button>
            </div>
          </div>

          {/* Progressive Disclosure: Fine Specs */}
          <div className="rounded-lg border border-slate-800/90 bg-[#0D111A]">
            <button
              type="button"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors duration-150 hover:bg-slate-900/60"
            >
              <div className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal
                  className="h-3.5 w-3.5 shrink-0 text-slate-400"
                  aria-hidden="true"
                />
                <span className="shrink-0 font-medium text-slate-300">详细规格</span>
                <span className="truncate font-mono text-[11px] text-slate-500 tabular-nums">
                  {config.spriteSize}px · {currentStyleLabel} · {currentPerspLabel} ·{' '}
                  {currentRenderModeLabel}
                </span>
              </div>
              {advancedOpen ? (
                <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
              )}
            </button>

            {advancedOpen && (
              <div className="space-y-4 border-t border-slate-800/80 p-3.5">
                {/* Art Style */}
                <div className="space-y-2">
                  <span className="text-[11px] font-medium text-slate-300">美术风格</span>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {STYLE_OPTIONS.map((opt) => {
                      const active = config.style === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onConfigChange({ ...config, style: opt.id })}
                          className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-left transition-colors duration-150 ${
                            active
                              ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                              : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <div className="truncate text-[11px] font-semibold">{opt.label}</div>
                          <div className="truncate text-[10px] text-slate-400">{opt.desc}</div>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Pixel Resolution */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-300">单帧分辨率</span>
                    <span className="text-[11px] text-slate-500">影响细节密度</span>
                  </div>
                  <div className="grid grid-cols-5 gap-1.5">
                    {([32, 48, 64, 96, 128] as SpriteSize[]).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => onConfigChange({ ...config, spriteSize: sz })}
                        className={`cursor-pointer rounded-lg border py-1.5 text-center transition-colors duration-150 ${
                          config.spriteSize === sz
                            ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <div className="font-mono text-xs font-semibold tabular-nums">{sz}px</div>
                        <div className="text-[10px] opacity-75">
                          {sz >= 96 ? '高清' : sz === 64 ? '标准' : '复古'}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Camera Perspective */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-300">镜头视角</span>
                    <span className="text-[11px] text-slate-500">需在定妆前确定</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {PERSPECTIVE_OPTIONS.map((persp) => (
                      <button
                        key={persp}
                        type="button"
                        onClick={() => onConfigChange({ ...config, perspective: persp })}
                        className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors duration-150 ${
                          config.perspective === persp
                            ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {PERSPECTIVE_LABELS_ZH[persp]}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Source Render Mode */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-300">源图画法</span>
                    {config.sourceRenderMode === 'hd_cel' && config.spriteSize < 64 && (
                      <span className="text-[11px] text-amber-300">建议搭配 96px 以上使用</span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        {
                          id: 'native_pixel',
                          title: `${SOURCE_RENDER_LABELS_ZH.native_pixel}（推荐）`,
                          sub: '直接按像素块绘制，缩小后五官最清晰',
                        },
                        {
                          id: 'hd_cel',
                          title: `${SOURCE_RENDER_LABELS_ZH.hd_cel}（实验）`,
                          sub: '先出高清描边立绘再缩像素，适合 96px+',
                        },
                      ] as const
                    ).map((opt) => {
                      const active = (config.sourceRenderMode || 'native_pixel') === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onConfigChange({ ...config, sourceRenderMode: opt.id })}
                          className={`cursor-pointer rounded-lg border p-2.5 text-left transition-colors duration-150 ${
                            active
                              ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                              : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <div className="text-[11px] font-semibold">{opt.title}</div>
                          <div className="mt-0.5 text-[10px] leading-snug text-slate-400">
                            {opt.sub}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Primary Generation CTA — always above the fold */}
        <button
          type="button"
          disabled={busy || !config.prompt.trim()}
          onClick={() => void onGenerateMaster(demoMode ? activePresetId : undefined)}
          className="mt-auto flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-cyan-400 py-2.5 text-sm font-semibold text-slate-950 transition-colors duration-150 hover:bg-cyan-300 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>{busyLabel || '正在生成正面定妆图…'}</span>
            </>
          ) : (
            <>
              <Wand2 className="h-4 w-4" aria-hidden="true" />
              <span>
                {demoMode
                  ? '刷新当前范例定妆'
                  : rawMasterDataUrl
                    ? '重新生成正面定妆 (南向 S)'
                    : '生成正面定妆 (南向 S)'}
              </span>
            </>
          )}
        </button>
      </section>

      {/* Right Column: Master Concept Stage + Collapsible Character Sheet */}
      <section className="flex flex-col gap-4 lg:col-span-7">
        {/* Preview Stage Card */}
        <div className="flex flex-col rounded-xl border border-slate-800/90 bg-[#111622] p-5">
          {/* Header with View Toggle AND Direct Next-Step CTA */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2
                  title={bible?.name ? `正面定妆预览 · ${bible.name}` : '正面定妆预览'}
                  className="truncate text-sm font-semibold text-white"
                >
                  正面定妆预览{bible?.name ? ` · ${bible.name}` : ''}
                </h2>
                <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                  {config.spriteSize}×{config.spriteSize}px
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                所有 8 方位转向与动画都将以此正面形象为准
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="tablist"
                aria-label="预览模式"
                className="flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'pixel'}
                  onClick={() => setViewMode('pixel')}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors duration-150 ${
                    viewMode === 'pixel'
                      ? 'bg-cyan-500/18 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  像素成品
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'raw'}
                  onClick={() => setViewMode('raw')}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors duration-150 ${
                    viewMode === 'raw'
                      ? 'bg-cyan-500/18 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  AI 原图
                </button>
              </div>

              <button
                type="button"
                disabled={!hasMaster || busy}
                onClick={onNextStage}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-emerald-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <span>下一步：8向锚点</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Canvas Preview Stage */}
          <div className="relative flex min-h-[320px] items-center justify-center rounded-lg border border-slate-800 pixel-checker p-6">
            {hasMaster ? (
              viewMode === 'pixel' && processedMaster ? (
                <div className="flex flex-col items-center gap-3">
                  <PixelCanvas
                    buffer={processedMaster}
                    displaySize={288}
                    showGrid={processedMaster.width <= 48}
                    showBaseline
                    footMarginPx={2}
                    className="rounded-lg border border-white/10 shadow-xl"
                  />
                  <div className="flex flex-wrap items-center justify-center gap-2.5 font-mono text-[11px] text-slate-400 tabular-nums">
                    <span>
                      透明 RGBA · {processedMaster.width}×{processedMaster.height}px
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5">
                      抠图底色
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-xs border border-white/25"
                        style={{ backgroundColor: chromaHex }}
                        aria-hidden="true"
                      />
                      {chromaHex}
                    </span>
                    {demoMode && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-sans text-[11px] text-emerald-300">
                          实图范例预览
                        </span>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                rawMasterDataUrl && (
                  <img
                    src={rawMasterDataUrl}
                    alt="AI 原始定妆图"
                    width={288}
                    height={288}
                    className="max-h-[288px] w-auto rounded-lg border border-white/10 object-contain pixel-crisp shadow-xl"
                  />
                )
              )
            ) : (
              <div className="flex flex-col items-center gap-2.5 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-[#0D111A]">
                  <Sparkles className="h-5 w-5 text-cyan-400/75" aria-hidden="true" />
                </div>
                <p className="text-sm font-medium text-slate-200">尚未生成正面定妆图</p>
                <p className="max-w-xs text-xs text-slate-400">
                  在左侧选一个范例，或填好角色描述后点击「生成正面定妆」。
                </p>
              </div>
            )}
          </div>

          {/* Conversational Local Refinement (clean inline bar) */}
          {rawMasterDataUrl && (
            <div className="mt-3.5">
              {demoMode ? (
                <p className="text-xs text-slate-400">
                  提示：切到顶部「AI 实时」模式后，可直接在这里输入指令微调发型、配饰或颜色（例如“把披风改成墨绿色”）。
                </p>
              ) : (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <MessageSquarePlus
                      className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      name="masterEditPrompt"
                      autoComplete="off"
                      aria-label="局部微调指令"
                      value={editPrompt}
                      onChange={(e) => setEditPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return
                          void handleSubmitEdit()
                        }
                      }}
                      placeholder="不满意细节？输入局部微调指令，如“把披风改成墨绿色、加金色头饰”…"
                      disabled={busy}
                      className="w-full rounded-lg border border-slate-700/80 bg-[#0D111A] py-2 pr-3 pl-9 text-xs text-slate-100 placeholder-slate-500 transition-colors duration-150 focus:border-cyan-400 disabled:opacity-60"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy || !editPrompt.trim()}
                    onClick={() => void handleSubmitEdit()}
                    className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-4 py-2 text-xs font-semibold text-cyan-200 transition-colors duration-150 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>局部微调</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Progressive-Disclosure Character Consistency Sheet (collapsed summary by default) */}
        {bible && (
          <div className="rounded-xl border border-slate-800/90 bg-[#111622]">
            <button
              type="button"
              aria-expanded={bibleOpen}
              onClick={() => setBibleOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-slate-900/50"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <Palette className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span
                      title={`角色外观设定卡 · ${bible.name}`}
                      className="max-w-full truncate text-xs font-semibold text-white"
                    >
                      角色外观设定卡 · {bible.name}
                    </span>
                    {bible.isAsymmetrical && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        <AlertTriangle className="h-2.5 w-2.5" aria-hidden="true" />
                        含非对称装备
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-slate-400">
                    锁定配色与服装细节，避免转向和动画走样（点此展开查看或修改）
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <div className="hidden items-center gap-1 sm:flex" aria-hidden="true">
                  {bible.colorPalette.slice(0, 6).map((hex) => (
                    <span
                      key={hex}
                      title={hex}
                      className="h-3.5 w-3.5 rounded-xs border border-white/15"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
                {bibleOpen ? (
                  <ChevronUp className="h-4 w-4 text-slate-400" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400" aria-hidden="true" />
                )}
              </div>
            </button>

            {bibleOpen && (
              <div className="space-y-3 border-t border-slate-800/80 px-4 py-3.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[11px] text-slate-400">锁定色板</span>
                  {bible.colorPalette.map((hex) => (
                    <span
                      key={hex}
                      title={hex}
                      className="h-4 w-4 rounded-xs border border-white/20"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="bible-outfit-details"
                      className="block text-[11px] font-medium text-slate-300"
                    >
                      服装一致性描述（可手动微调）
                    </label>
                    <textarea
                      id="bible-outfit-details"
                      rows={4}
                      value={bible.outfitDetails}
                      onChange={(e) => onBibleChange({ ...bible, outfitDetails: e.target.value })}
                      className="w-full resize-none rounded-lg border border-slate-800 bg-[#0D111A] p-2.5 text-xs leading-relaxed text-slate-200 transition-colors duration-150 focus:border-cyan-400"
                    />
                  </div>
                  <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
                    <div>
                      <div className="text-[11px] font-medium text-slate-400">装备与武器</div>
                      <p className="mt-0.5 leading-relaxed text-slate-200 [overflow-wrap:anywhere]">
                        {bible.accessoriesAndWeapons}
                      </p>
                    </div>
                    <div>
                      <div className="text-[11px] font-medium text-slate-400">比例约束</div>
                      <p className="mt-0.5 leading-relaxed text-slate-300 [overflow-wrap:anywhere]">
                        {bible.proportionsNote}
                      </p>
                    </div>
                    {bible.isAsymmetrical && (
                      <p className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                        角色含左右非对称装备：进入第 2 步后可切换「独立 8 方向」保留左右手持区别。
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
