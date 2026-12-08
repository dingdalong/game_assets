import { useState, useRef } from 'react'
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Film,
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
import type {
  CharacterBible,
  CharacterConfig,
  ChromaKeyColor,
  DirectionMode,
  PerspectiveMode,
  PixelArtStyle,
  SpriteSize,
  WalkFrameCount,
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
  { id: 'snes_16bit', label: '16-bit SNES', desc: '经典黄金时代 RPG' },
  { id: 'gba_modern', label: '现代独立 GBA', desc: '明快色相偏移' },
  { id: 'hd_2d', label: 'HD-2D 奇幻', desc: '精致复古质感' },
  { id: 'dark_fantasy', label: '暗黑奇幻', desc: '高对比硬派轮廓' },
  { id: 'cyberpunk_neon', label: '赛博霓虹', desc: '机能荧光线条' },
  { id: 'chibi_cute', label: 'Q版萌系', desc: '2.5头身星露谷风' },
  { id: 'gameboy_retro', label: '复古掌机', desc: '极简限色像素' },
]

const PERSPECTIVE_OPTIONS: { id: PerspectiveMode; label: string }[] = [
  { id: 'topdown_34', label: '俯视 3/4 (ARPG)' },
  { id: 'isometric', label: '等距斜视角 (2:1)' },
  { id: 'rpg_classic', label: '经典 JRPG 俯视' },
]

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
  const fileRef = useRef<HTMLInputElement>(null)

  const hdPresets = DEMO_PRESETS.filter((p) => p.tier === 'hd')
  const retroPresets = DEMO_PRESETS.filter((p) => p.tier === 'retro')
  const isOmniMode = config.walkFrameCount === 8 || config.walkEngine === 'video_omni'
  const currentStyleLabel = STYLE_OPTIONS.find((s) => s.id === config.style)?.label || config.style
  const currentPerspLabel =
    PERSPECTIVE_OPTIONS.find((p) => p.id === config.perspective)?.label.split(' ')[0] || '俯视'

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
    if (!editPrompt.trim() || busy) return
    const cmd = editPrompt.trim()
    setEditPrompt('')
    await onEditMaster(cmd)
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left Column: Character Configurator */}
      <section className="space-y-5 rounded-2xl border border-slate-800/90 bg-[#111622] p-5 lg:col-span-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-white">1. 角色设定与规格</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {demoMode
                ? '演示模式：可切换下方预设角色直接体验全流程与像素引擎'
                : 'Gemini 4 Hydrogen 自动扩写锁定设定卡 → Nano Banana 2.1 生成正面定妆'}
            </p>
          </div>
        </div>

        {/* Two-Tier Showcase Presets: HD-2D 96px vs Classic Retro 32px */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wide text-slate-400 uppercase">
              两套对比展示预设（高清 HD-2D vs 经典复古）
            </span>
            <span className="text-[10px] text-slate-500">点击即切换规格</span>
          </div>

          {/* Tier B: HD-2D 96px */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold text-cyan-300">
              <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" />
              套系 A · 高清 HD-2D 精细像素（96×96 · 细腻光影）
            </div>
            <div className="grid grid-cols-2 gap-2">
              {hdPresets.map((preset) => {
                const active = activePresetId === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onSelectPreset(preset)}
                    className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                      active
                        ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100 ring-1 ring-cyan-400/25'
                        : 'border-slate-800 bg-[#0B0E14] text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        {preset.bible.colorPalette.slice(0, 4).map((hex) => (
                          <span
                            key={hex}
                            className="h-2.5 w-2.5 rounded-sm border border-white/15"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9px] ${
                          preset.hasRealAiAssets
                            ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/30'
                            : 'bg-cyan-500/15 text-cyan-300'
                        }`}
                      >
                        {preset.hasRealAiAssets
                          ? `AI实测 · ${preset.recommendedFrames}帧`
                          : preset.badge}
                      </span>
                    </div>
                    <div className="text-xs font-semibold">{preset.title}</div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Tier A: Classic Retro 32-48px */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold text-amber-300">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              套系 B · 经典复古 16-bit 像素（32/48px · 4 帧 · 怀旧色板）
            </div>
            <div className="grid grid-cols-2 gap-2">
              {retroPresets.map((preset) => {
                const active = activePresetId === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onSelectPreset(preset)}
                    className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                      active
                        ? 'border-amber-400/70 bg-amber-500/15 text-amber-100 ring-1 ring-amber-400/25'
                        : 'border-slate-800 bg-[#0B0E14] text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        {preset.bible.colorPalette.slice(0, 4).map((hex) => (
                          <span
                            key={hex}
                            className="h-2.5 w-2.5 rounded-sm border border-white/15"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9px] ${
                          preset.hasRealAiAssets
                            ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/30'
                            : 'bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {preset.hasRealAiAssets ? 'AI实测 · 48px' : preset.badge}
                      </span>
                    </div>
                    <div className="text-xs font-semibold">{preset.title}</div>
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Prompt Input */}
        <div className="space-y-2">
          <label htmlFor="char-prompt" className="text-xs font-semibold text-slate-200">
            角色描述（支持中文 / 英文）
          </label>
          <textarea
            id="char-prompt"
            rows={4}
            value={config.prompt}
            onChange={(e) => onConfigChange({ ...config, prompt: e.target.value })}
            placeholder="例如：身穿深蓝风衣与金色护肩的像素风炼金术士，银色短发，背着发蓝光的药水背包，穿着棕色皮靴..."
            className="w-full resize-none rounded-xl border border-slate-700/80 bg-[#0B0E14] px-3.5 py-2.5 text-xs leading-relaxed text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-500/20"
          />
        </div>

        {/* Optional Reference Image Upload */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">参考图（可选）</span>
            {config.referenceImageDataUrl && (
              <button
                type="button"
                onClick={() => onConfigChange({ ...config, referenceImageDataUrl: null })}
                className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-rose-300 hover:text-rose-200"
              >
                <Trash2 className="h-3 w-3" />
                移除
              </button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => handleUploadRef(e.target.files?.[0])}
          />
          {config.referenceImageDataUrl ? (
            <div className="flex items-center gap-3 rounded-xl border border-slate-700/80 bg-[#0B0E14] p-2.5">
              <img
                src={config.referenceImageDataUrl}
                alt="角色参考图"
                className="h-14 w-14 rounded-lg border border-slate-700 object-contain pixel-checker-sm"
              />
              <div className="flex-1 text-xs text-slate-300">
                <p className="font-medium text-white">已载入视觉参考图</p>
                <p className="text-[11px] text-slate-400">
                  Gemini 将保持此角色的外观、发型与配色风格进行像素化重绘
                </p>
              </div>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="cursor-pointer rounded-lg border border-slate-700 px-2.5 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                更换
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-[#0B0E14]/70 py-3 text-xs text-slate-400 transition hover:border-cyan-500/50 hover:text-cyan-200"
            >
              <ImagePlus className="h-4 w-4" />
              上传原画 / 角色草图作为参考（支持 PNG / JPG / WebP）
            </button>
          )}
        </div>

        {/* Simplified 2-Card Animation Quality Mode */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-200">动画生成档位</span>
            <span className="text-[10px] text-slate-500">一键配齐分辨率、帧数与引擎</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                onConfigChange({
                  ...config,
                  style: 'hd_2d',
                  spriteSize: 96,
                  walkFrameCount: 8,
                  walkEngine: 'video_omni',
                  videoResolution: config.videoResolution || '720p',
                })
              }
              className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                isOmniMode
                  ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100 ring-1 ring-cyan-400/25'
                  : 'border-slate-800 bg-[#0B0E14] text-slate-300 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 text-xs font-bold">
                  <Film className="h-3.5 w-3.5 text-cyan-400" />
                  HD-2D 丝滑
                </span>
                <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 font-mono text-[9px] text-cyan-300">
                  推荐
                </span>
              </div>
              <p className="mt-1 text-[10px] leading-snug text-slate-400">
                96px · 8 帧 Omni 视频，全身起伏与头发披风自然飘动
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                onConfigChange({
                  ...config,
                  style: config.style === 'hd_2d' ? 'snes_16bit' : config.style,
                  spriteSize: config.spriteSize >= 64 ? 48 : config.spriteSize,
                  walkFrameCount: 4,
                  walkEngine: 'keyframe_image',
                })
              }
              className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                !isOmniMode
                  ? 'border-amber-400/70 bg-amber-500/15 text-amber-100 ring-1 ring-amber-400/25'
                  : 'border-slate-800 bg-[#0B0E14] text-slate-300 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 text-xs font-bold">
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                  经典复古
                </span>
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
                  省额度
                </span>
              </div>
              <p className="mt-1 text-[10px] leading-snug text-slate-400">
                32/48px · 4 帧纯生图，快速低成本出复古块状像素
              </p>
            </button>
          </div>
        </div>

        {/* Collapsible Advanced Specs Accordion */}
        <div className="rounded-xl border border-slate-800/90 bg-[#0B0E14]">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-left text-xs transition hover:bg-slate-900/60"
          >
            <div className="flex items-center gap-2 min-w-0">
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="font-semibold text-slate-300">高级规格参数</span>
              <span className="truncate font-mono text-[10px] text-slate-500">
                {config.spriteSize}px · {config.walkFrameCount}帧
                {isOmniMode ? ` Omni ${config.videoResolution || '720p'}` : ''}
                {config.sourceRenderMode === 'hd_cel' ? ' · 平涂转像素' : ''} ·{' '}
                {config.directionMode === 'mirror_5' ? '5向镜像' : '8向独立'} · {currentStyleLabel} ·{' '}
                {currentPerspLabel}
              </span>
            </div>
            {advancedOpen ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
            )}
          </button>

          {advancedOpen && (
            <div className="space-y-4 border-t border-slate-800/80 p-3.5">
              {/* Style Pills */}
              <div className="space-y-2">
                <span className="text-[11px] font-semibold text-slate-300">像素美术风格</span>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                  {STYLE_OPTIONS.map((opt) => {
                    const active = config.style === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onConfigChange({ ...config, style: opt.id })}
                        className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-left transition ${
                          active
                            ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                            : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-[11px] font-semibold">{opt.label}</div>
                        <div className="text-[9px] text-slate-400">{opt.desc}</div>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Grid Size */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-300">逻辑像素分辨率</span>
                <div className="grid grid-cols-5 gap-1.5">
                  {([32, 48, 64, 96, 128] as SpriteSize[]).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => onConfigChange({ ...config, spriteSize: sz })}
                      className={`cursor-pointer rounded-lg border py-1.5 text-center transition ${
                        config.spriteSize === sz
                          ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                          : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <div className="font-mono text-xs font-semibold">{sz}px</div>
                      <div className="text-[9px] opacity-70">{sz >= 96 ? 'HD+' : sz === 64 ? 'HD' : '复古'}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Frame Count & Video Resolution */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <span className="text-[11px] font-semibold text-slate-300">行走步态帧数</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {([4, 6, 8] as WalkFrameCount[]).map((cnt) => (
                      <button
                        key={cnt}
                        type="button"
                        onClick={() =>
                          onConfigChange({
                            ...config,
                            walkFrameCount: cnt,
                            walkEngine: cnt === 8 ? 'video_omni' : 'keyframe_image',
                          })
                        }
                        className={`cursor-pointer rounded-lg border py-1.5 text-center transition ${
                          config.walkFrameCount === cnt
                            ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <div className="text-xs font-semibold">{cnt} 帧</div>
                        <div className="text-[9px] opacity-75">
                          {cnt === 8 ? 'Omni 视频' : cnt === 6 ? 'HD 流畅' : '复古'}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-[11px] font-semibold text-slate-300">Omni 视频画质</span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: '720p', label: '720p 高清', sub: '~$0.21/向' },
                        { id: '360p', label: '360p 省流', sub: '~$0.07/向' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          onConfigChange({
                            ...config,
                            videoResolution: opt.id,
                            walkEngine: 'video_omni',
                          })
                        }
                        className={`cursor-pointer rounded-lg border py-1.5 text-center transition ${
                          (config.videoResolution || '720p') === opt.id
                            ? 'border-indigo-400/60 bg-indigo-500/15 text-indigo-200'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <div className="font-mono text-[9px] opacity-75">{opt.sub}</div>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Perspective */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-300">游戏视角</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {PERSPECTIVE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onConfigChange({ ...config, perspective: opt.id })}
                      className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                        config.perspective === opt.id
                          ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                          : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Source Render Mode (Native Pixel vs HD-Cel -> Pixel) & Multi-View Video Ref */}
              <div className="space-y-2 rounded-xl border border-slate-800/90 bg-[#111622]/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-200">
                    视频源画风与人设锁定
                  </span>
                  {config.sourceRenderMode === 'hd_cel' && config.spriteSize < 64 && (
                    <span className="text-[10px] text-amber-300">建议搭配 96px/128px 使用</span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      {
                        id: 'native_pixel',
                        title: '原生像素直出（推荐）',
                        sub: 'AI 直接按像素格绘色块，缩小时五官最清晰',
                      },
                      {
                        id: 'hd_cel',
                        title: '高清平涂转像素（实验）',
                        sub: '先出粗描边赛璐璐动画再量化，适合 96px+ 大动作',
                      },
                    ] as const
                  ).map((opt) => {
                    const active = (config.sourceRenderMode || 'native_pixel') === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onConfigChange({ ...config, sourceRenderMode: opt.id })}
                        className={`cursor-pointer rounded-xl border p-2 text-left transition ${
                          active
                            ? opt.id === 'hd_cel'
                              ? 'border-fuchsia-400/60 bg-fuchsia-500/15 text-fuchsia-100'
                              : 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                            : 'border-slate-800 bg-[#0B0E14] text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-[11px] font-semibold">{opt.title}</div>
                        <div className="mt-0.5 text-[9px] text-slate-400">{opt.sub}</div>
                      </button>
                    )
                  })}
                </div>

                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#0B0E14] px-2.5 py-2 text-[11px] text-slate-300">
                  <div>
                    <div className="font-semibold text-slate-200">
                      Omni 多图人设参考（S/E/N 三视图锁人设）
                    </div>
                    <div className="text-[9px] text-slate-400">
                      生成动作视频时附加正面/侧面/背面定妆参考，减少细节漂移（$0 额外费用）
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={config.useMultiViewVideoRef ?? true}
                    onChange={(e) =>
                      onConfigChange({ ...config, useMultiViewVideoRef: e.target.checked })
                    }
                    className="h-4 w-4 accent-cyan-400"
                  />
                </label>
              </div>

              {/* Direction Strategy */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-300">8 方位生成策略</span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      {
                        id: 'mirror_5' as DirectionMode,
                        title: '5 方向 + 镜像（推荐）',
                        sub: '省 37% 视频与生图额度',
                      },
                      {
                        id: 'full_8' as DirectionMode,
                        title: '完整 8 方向独立生成',
                        sub: '适合非对称左右手持武器',
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onConfigChange({ ...config, directionMode: opt.id })}
                      className={`cursor-pointer rounded-xl border p-2 text-left transition ${
                        config.directionMode === opt.id
                          ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                          : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-[11px] font-semibold">{opt.title}</div>
                      <div className="mt-0.5 text-[9px] text-slate-400">{opt.sub}</div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Primary CTA */}
        <button
          type="button"
          disabled={busy || !config.prompt.trim()}
          onClick={() => void onGenerateMaster(demoMode ? activePresetId : undefined)}
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-500 py-3 text-sm font-bold text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.28)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{busyLabel || '正在生成正面定妆图...'}</span>
            </>
          ) : (
            <>
              <Wand2 className="h-4 w-4" />
              <span>
                {rawMasterDataUrl ? '重新生成正面定妆图 (南向 S)' : '生成正面定妆图 (南向 S)'}
              </span>
            </>
          )}
        </button>
      </section>

      {/* Right Column: Master Concept Stage & Character Bible */}
      <section className="flex flex-col gap-5 lg:col-span-7">
        {/* Preview Card */}
        <div className="rounded-2xl border border-slate-800/90 bg-[#111622] p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">
                正面定妆锚点（South Master）
              </h3>
              <p className="text-xs text-slate-400">
                后续所有 8 方位转向与行走动画均以此定妆图为核心视觉锚点
              </p>
            </div>
            <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0B0E14] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('pixel')}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                  viewMode === 'pixel'
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                真像素透明预览 ({config.spriteSize}px)
              </button>
              <button
                type="button"
                onClick={() => setViewMode('raw')}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                  viewMode === 'raw'
                    ? 'bg-cyan-500/20 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                AI 原始出图
              </button>
            </div>
          </div>

          <div className="relative flex min-h-[300px] items-center justify-center rounded-xl border border-slate-800 pixel-checker p-6">
            {processedMaster || rawMasterDataUrl ? (
              viewMode === 'pixel' && processedMaster ? (
                <div className="flex flex-col items-center gap-3">
                  <PixelCanvas
                    buffer={processedMaster}
                    displaySize={288}
                    showGrid={processedMaster.width <= 48}
                    showBaseline
                    footMarginPx={2}
                    className="rounded-lg border border-white/10 shadow-2xl"
                  />
                  <div className="flex flex-wrap items-center justify-center gap-2 font-mono text-[11px] text-slate-400">
                    <span>
                      透明 RGBA · {processedMaster.width}×{processedMaster.height}px
                    </span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      色度键:
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-sm border border-white/20"
                        style={{ backgroundColor: chromaHex }}
                      />
                      {chromaHex}
                    </span>
                    {demoMode && (
                      <>
                        <span>·</span>
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          Nano Banana 2.1 实测成品预览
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
                    className="max-h-[260px] rounded-lg border border-white/10 object-contain pixel-crisp shadow-xl"
                  />
                )
              )
            ) : (
              <div className="flex flex-col items-center gap-3 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-700 bg-slate-900/90">
                  <Sparkles className="h-6 w-6 text-cyan-400/70" />
                </div>
                <p className="text-sm font-medium text-slate-300">尚未生成正面定妆图</p>
                <p className="max-w-sm text-xs text-slate-500">
                  点击左侧「生成正面定妆图」或任选一个预设角色开始体验。
                </p>
              </div>
            )}
          </div>

          {/* Multi-turn conversational refinement (Nano Banana 2.1 previous_interaction_id) */}
          {rawMasterDataUrl && (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <MessageSquarePlus className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500" />
                <input
                  type="text"
                  value={editPrompt}
                  onChange={(e) => setEditPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSubmitEdit()
                  }}
                  placeholder={
                    demoMode
                      ? '切换到 Gemini 实时模式即可多轮对话局部修改（如“把头发改成银色、加红色围巾”）'
                      : '多轮对话局部微调（如：“把披风改成墨绿色”、“头盔加上金色羽饰”）...'
                  }
                  disabled={busy || demoMode}
                  className="w-full rounded-xl border border-slate-700/80 bg-[#0B0E14] py-2 pr-3 pl-9 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none disabled:opacity-60"
                />
              </div>
              <button
                type="button"
                disabled={busy || demoMode || !editPrompt.trim()}
                onClick={() => void handleSubmitEdit()}
                className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 px-4 py-2 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                局部微调
              </button>
            </div>
          )}
        </div>

        {/* Character Bible Card */}
        {bible && (
          <div className="rounded-2xl border border-slate-800/90 bg-[#111622] p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Palette className="h-4 w-4 text-amber-400" />
                <h3 className="text-sm font-semibold text-white">
                  Character Bible 锁定设定卡 · {bible.name}
                </h3>
              </div>
              <div className="flex items-center gap-1.5">
                {bible.colorPalette.map((hex) => (
                  <span
                    key={hex}
                    title={hex}
                    className="h-4 w-4 rounded border border-white/20 shadow-sm"
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-[#0B0E14] p-3">
                <div className="mb-1 text-[11px] font-semibold text-slate-400">
                  正/侧/背面服装一致性描述（可手动编辑）
                </div>
                <textarea
                  rows={3}
                  value={bible.outfitDetails}
                  onChange={(e) => onBibleChange({ ...bible, outfitDetails: e.target.value })}
                  className="w-full resize-none bg-transparent text-xs leading-relaxed text-slate-200 focus:outline-none"
                />
              </div>
              <div className="rounded-xl border border-slate-800 bg-[#0B0E14] p-3">
                <div className="mb-1 text-[11px] font-semibold text-slate-400">
                  装备与比例约束
                </div>
                <p className="leading-relaxed text-slate-300">
                  <strong className="text-slate-100">装备：</strong>
                  {bible.accessoriesAndWeapons}
                </p>
                <p className="mt-1.5 leading-relaxed text-slate-400">{bible.proportionsNote}</p>
                {bible.isAsymmetrical && config.directionMode === 'mirror_5' && (
                  <p className="mt-2 rounded bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300">
                    检测到角色含非对称装备，如需严格区分左右手，可切换为「完整 8 方向独立生成」。
                  </p>
                )}
              </div>
            </div>

            <div className="mt-4 flex items-center justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={onNextStage}
                className="flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-bold text-slate-950 shadow-[0_0_20px_rgba(16,185,129,0.25)] transition hover:bg-emerald-400 disabled:opacity-50"
              >
                <span>确认定妆，进入第 2 步：生成 8 方位转向锚点</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
