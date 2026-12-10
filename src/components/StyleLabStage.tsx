import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  ImagePlus,
  Layers,
  Loader2,
  Lock,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  UserPlus,
  Users,
  Wand2,
  X,
} from 'lucide-react'
import {
  buildStyleBibleFromFusion,
  computeCanonicalBodyPx,
  estimateImageUnitUsd,
  formatUsdApprox,
  getStyleMediumMeta,
  PERSPECTIVE_LABELS_ZH,
  resolveWorldMetrics,
  STYLE_ACCENT_OPTIONS,
  STYLE_GENRE_OPTIONS,
  STYLE_LIGHTING_OPTIONS,
  STYLE_MEDIUM_OPTIONS,
  STYLE_MOOD_OPTIONS,
  type PerspectiveMode,
  type SavedProjectSummary,
  type SpriteSize,
  type StyleArtRoute,
  type StyleBenchmarkMode,
  type StyleBenchmarkSlot,
  type StyleBible,
  type StyleFusionSpec,
  type StylePack,
  type StyleTechSpecs,
  type WorldMetricsSpec,
} from '@shared/types'
import type { StyleLabStep } from './HeaderBar'

interface StyleLabStageProps {
  pack: StylePack
  activeStep: StyleLabStep
  onStepChange: (step: StyleLabStep) => void
  onUpdatePackLocal: (updater: (prev: StylePack) => StylePack) => void
  onPersistPack: (pack: StylePack) => Promise<StylePack | null>
  onDeletePack: (id: string) => Promise<void>
  onExtractStyle: (params: {
    referenceImages?: string[]
    projectId?: string
    fusionNote?: string
    preferredArtRoute?: StyleArtRoute
  }) => Promise<void>
  onRefineStyle: (instruction: string) => Promise<void>
  onRunBenchmark: (params: {
    mode: StyleBenchmarkMode
    customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
    sourceRefDataUrl?: string | null
    reuseExistingNeutral?: boolean
  }) => Promise<void>
  onCreateCharacterWithPack: (pack: StylePack) => void
  savedProjects: SavedProjectSummary[]
  demoMode: boolean
  busy: boolean
  busyLabel: string
}

type LineupBgMode = 'darkgrid' | 'meadow' | 'dungeon' | 'neutral_gray' | 'style_tile'

const DEFAULT_SLOT_PLACEHOLDERS: Record<StyleBenchmarkSlot, string> = {
  neutral_char: '朴素中性灰褐旅人（短棕发、素布外衣与简朴皮靴，无华丽配色或标志装备）',
  contrast_char: '戴圆框铜眼镜的绿皮矮人炼金术士（补丁橄榄色马甲，手持琥珀药瓶）',
  scene_tile: '风化石板路与细碎青苔无缝地面贴图',
  prop_item: '铁箍木箱与密封玻璃药水瓶',
  ui_frame: '对称花纹空矩形九宫格状态窗边框（内部留空无文字）',
}

const PERSPECTIVE_OPTIONS: PerspectiveMode[] = ['topdown_34', 'isometric', 'rpg_classic']

function downscaleUploadedImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取参考图失败'))
    reader.onload = () => {
      const rawUrl = String(reader.result || '')
      const img = new Image()
      img.onerror = () => resolve(rawUrl)
      img.onload = () => {
        const maxSide = 1024
        if (img.naturalWidth <= maxSide && img.naturalHeight <= maxSide) {
          resolve(rawUrl)
          return
        }
        const scale = maxSide / Math.max(img.naturalWidth, img.naturalHeight)
        const c = document.createElement('canvas')
        c.width = Math.max(1, Math.round(img.naturalWidth * scale))
        c.height = Math.max(1, Math.round(img.naturalHeight * scale))
        const ctx = c.getContext('2d')
        if (!ctx) {
          resolve(rawUrl)
          return
        }
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, c.width, c.height)
        resolve(c.toDataURL('image/png'))
      }
      img.src = rawUrl
    }
    reader.readAsDataURL(file)
  })
}

export function StyleLabStage({
  pack,
  activeStep,
  onStepChange,
  onUpdatePackLocal,
  onPersistPack,
  onDeletePack,
  onExtractStyle,
  onRefineStyle,
  onRunBenchmark,
  onCreateCharacterWithPack,
  savedProjects,
  demoMode,
  busy,
  busyLabel,
}: StyleLabStageProps) {
  const [sourceMode, setSourceMode] = useState<'fusion' | 'extract'>('fusion')
  const [uploadedRefs, setUploadedRefs] = useState<string[]>([])
  const [selectedRefProjectId, setSelectedRefProjectId] = useState<string>('')
  const [newBlacklistTag, setNewBlacklistTag] = useState('')
  const [benchmarkMode, setBenchmarkMode] = useState<StyleBenchmarkMode>('character_pair')
  const [customPromptOpen, setCustomPromptOpen] = useState(false)
  const [customPrompts, setCustomPrompts] = useState<Partial<Record<StyleBenchmarkSlot, string>>>({})
  const [refineInput, setRefineInput] = useState('')
  const [lineupBg, setLineupBg] = useState<LineupBgMode>('darkgrid')
  const [lineupZoom, setLineupZoom] = useState<number>(1)
  const [showBaselineGuides, setShowBaselineGuides] = useState(true)
  const [extraCompareIds, setExtraCompareIds] = useState<string[]>([])
  const [bibleExpanded, setBibleExpanded] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const hasNeutralAnchor = Boolean(pack.benchmarks.neutral_char?.imageUrl)
  const hasSceneTile = Boolean(pack.benchmarks.scene_tile?.imageUrl)

  useEffect(() => {
    if (hasSceneTile && lineupBg === 'darkgrid') {
      setLineupBg('style_tile')
    }
  }, [hasSceneTile])

  const routeMediums = useMemo(
    () => STYLE_MEDIUM_OPTIONS.filter((m) => m.route === pack.fusion.artRoute),
    [pack.fusion.artRoute]
  )
  const sizeOptions: SpriteSize[] =
    pack.fusion.artRoute === 'pixel' ? [48, 64, 96, 128] : [128, 256, 512]
  const tileUnitOptions = pack.fusion.artRoute === 'pixel' ? [16, 32, 48, 64] : [32, 64, 128]

  const unit1k = estimateImageUnitUsd('1K')
  const canReuseNeutralFor4Panel = benchmarkMode === 'full_4_panel' && hasNeutralAnchor
  const benchmarkImageCount =
    benchmarkMode === 'character_pair' ? 2 : canReuseNeutralFor4Panel ? 3 : 4
  const benchmarkCostLabel = formatUsdApprox(benchmarkImageCount * unit1k + 0.001)

  const boundProjects = useMemo(
    () => savedProjects.filter((p) => p.stylePackId === pack.id),
    [savedProjects, pack.id]
  )
  const otherProjects = useMemo(
    () => savedProjects.filter((p) => p.stylePackId !== pack.id && Boolean(p.masterUrl || p.previewUrl)),
    [savedProjects, pack.id]
  )

  const lineupMembers = useMemo(() => {
    const items: { id: string; name: string; tag: string; imageUrl: string; isAnchor?: boolean }[] = []
    if (pack.benchmarks.neutral_char?.imageUrl) {
      items.push({
        id: '__neutral__',
        name: '中立标杆角色',
        tag: '画风基准',
        imageUrl: pack.benchmarks.neutral_char.imageUrl,
        isAnchor: true,
      })
    }
    if (pack.benchmarks.contrast_char?.imageUrl) {
      items.push({
        id: '__contrast__',
        name: '反差检验样本',
        tag: '防抄样本',
        imageUrl: pack.benchmarks.contrast_char.imageUrl,
      })
    }
    for (const p of boundProjects) {
      const url = p.masterUrl || p.previewUrl
      if (!url) continue
      items.push({
        id: p.id,
        name: p.name,
        tag: '本风格角色',
        imageUrl: url,
      })
    }
    for (const extraId of extraCompareIds) {
      const p = otherProjects.find((x) => x.id === extraId)
      const url = p?.masterUrl || p?.previewUrl
      if (!p || !url) continue
      items.push({
        id: p.id,
        name: p.name,
        tag: '对照角色',
        imageUrl: url,
      })
    }
    return items
  }, [pack.benchmarks, boundProjects, extraCompareIds, otherProjects])

  const patchFusionAndCompile = (
    fusionPatch: Partial<StyleFusionSpec>,
    techPatch?: Partial<StyleTechSpecs>
  ) => {
    onUpdatePackLocal((prev) => {
      const nextFusion: StyleFusionSpec = { ...prev.fusion, ...fusionPatch }
      if (fusionPatch.artRoute && getStyleMediumMeta(nextFusion.primaryMedium).route !== fusionPatch.artRoute) {
        nextFusion.primaryMedium = fusionPatch.artRoute === 'pixel' ? 'pixel_hd2d' : 'anime_cel'
      }
      const nextTech: StyleTechSpecs = {
        ...prev.techSpecs,
        ...(fusionPatch.artRoute
          ? {
              sourceRenderMode: fusionPatch.artRoute === 'pixel' ? 'native_pixel' : 'hd_2d_art',
              defaultSpriteSize: fusionPatch.artRoute === 'pixel' ? 96 : 256,
              tileUnitPx: fusionPatch.artRoute === 'pixel' ? 32 : 64,
            }
          : {}),
        ...(techPatch || {}),
      }
      return {
        ...prev,
        fusion: nextFusion,
        techSpecs: nextTech,
        bible: buildStyleBibleFromFusion(nextFusion, nextTech, prev.bible.excludedContentTags),
      }
    })
  }

  const patchBibleField = <K extends keyof StyleBible>(key: K, value: StyleBible[K]) => {
    onUpdatePackLocal((prev) => ({
      ...prev,
      bible: {
        ...prev.bible,
        [key]: value,
      },
    }))
  }

  const addBlacklistTag = (raw: string) => {
    const tag = raw.trim()
    if (!tag) return
    onUpdatePackLocal((prev) => {
      if (prev.bible.excludedContentTags.includes(tag)) return prev
      return {
        ...prev,
        bible: {
          ...prev.bible,
          excludedContentTags: [...prev.bible.excludedContentTags, tag],
        },
      }
    })
    setNewBlacklistTag('')
  }

  const removeBlacklistTag = (tag: string) => {
    onUpdatePackLocal((prev) => ({
      ...prev,
      bible: {
        ...prev.bible,
        excludedContentTags: prev.bible.excludedContentTags.filter((t) => t !== tag),
      },
    }))
  }

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const next: string[] = [...uploadedRefs]
    for (const f of Array.from(files).slice(0, Math.max(0, 3 - next.length))) {
      try {
        const dataUrl = await downscaleUploadedImage(f)
        next.push(dataUrl)
      } catch {
        // skip unreadable image
      }
    }
    setUploadedRefs(next.slice(0, 3))
    setSelectedRefProjectId('')
  }

  const handleNextToBenchmark = async () => {
    await onPersistPack(pack)
    onStepChange('benchmark')
  }

  const handleToggleLock = async () => {
    const nextStatus = pack.status === 'locked' ? 'draft' : 'locked'
    const nextPack: StylePack = { ...pack, status: nextStatus }
    onUpdatePackLocal(() => nextPack)
    await onPersistPack(nextPack)
  }

  const toggleExtraCompare = (id: string) => {
    setExtraCompareIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  }

  const lineupBgStyle: React.CSSProperties =
    lineupBg === 'style_tile' && pack.benchmarks.scene_tile?.imageUrl
      ? {
          backgroundImage: `url(${pack.benchmarks.scene_tile.imageUrl})`,
          backgroundSize: `${Math.max(48, Math.round(pack.techSpecs.tileUnitPx * 2 * lineupZoom))}px`,
          backgroundRepeat: 'repeat',
        }
      : lineupBg === 'meadow'
        ? {
            backgroundColor: '#2d4c2b',
            backgroundImage:
              'linear-gradient(45deg, rgba(255,255,255,0.03) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.03) 75%)',
            backgroundSize: '32px 32px',
          }
        : lineupBg === 'dungeon'
          ? {
              backgroundColor: '#1b1d29',
              backgroundImage:
                'linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)',
              backgroundSize: '32px 32px',
            }
          : lineupBg === 'neutral_gray'
            ? { backgroundColor: '#272c38' }
            : {
                backgroundColor: '#0b0f17',
                backgroundImage:
                  'linear-gradient(rgba(34,211,238,0.08) 1px, transparent 1px), linear-gradient(90deg, rgba(34,211,238,0.08) 1px, transparent 1px)',
                backgroundSize: '32px 32px',
              }

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleUploadFiles(e.target.files)
          e.target.value = ''
        }}
      />

      {/* Top Style Pack Name & Action Strip */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div className="flex min-w-[240px] flex-1 flex-wrap items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-amber-500/35 bg-amber-500/12">
            <Palette className="h-4 w-4 text-amber-300" aria-hidden="true" />
          </div>
          <div className="min-w-[180px] flex-1">
            <label htmlFor="style-pack-name" className="sr-only">
              风格包名称
            </label>
            <input
              id="style-pack-name"
              type="text"
              value={pack.name}
              onChange={(e) => onUpdatePackLocal((prev) => ({ ...prev, name: e.target.value }))}
              placeholder="输入本游戏风格包名称，如：东方水墨仙侠 v1"
              className="w-full max-w-sm rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-sm font-semibold text-white outline-none transition-colors focus-visible:border-amber-400"
            />
          </div>
          <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
            本地编辑 · $0
          </span>
          {pack.sourceSummary && (
            <span className="hidden text-[11px] text-slate-400 lg:inline">
              来源：{pack.sourceSummary}
            </span>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onPersistPack(pack)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0D111A] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors duration-150 hover:border-amber-400/50 hover:text-amber-200 disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span>保存风格包 ($0)</span>
          </button>

          {pack.id && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDeletePack(pack.id)}
              title="删除此风格包（不会删除已生成的角色资产）"
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-400 transition-colors duration-150 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-45"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">删除</span>
            </button>
          )}
        </div>
      </section>

      {/* STEP 1: Configure, Extract & 3-Layer Orthogonal Fusion */}
      {activeStep === 'configure' && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* LEFT: Origin & 3-Layer Fusion */}
          <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h1 className="text-sm font-semibold text-white">第 1 步 · 风格设定与三层融合</h1>
              <div
                role="group"
                aria-label="风格设定方式"
                className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
              >
                <button
                  type="button"
                  aria-pressed={sourceMode === 'fusion'}
                  onClick={() => setSourceMode('fusion')}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                    sourceMode === 'fusion'
                      ? 'bg-amber-500/20 text-amber-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  三层自由融合
                </button>
                <button
                  type="button"
                  aria-pressed={sourceMode === 'extract'}
                  onClick={() => setSourceMode('extract')}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                    sourceMode === 'extract'
                      ? 'bg-amber-500/20 text-amber-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  参考图反推（防抄）
                </button>
              </div>
            </div>

            {/* Optional Reference Extraction Card */}
            {sourceMode === 'extract' && (
              <div className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-950/15 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-amber-200">
                      上传 1~3 张风格参考图，或直接选一个已有标杆角色
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      AI 只提取笔触、描边、打光与比例尺，并自动把原图的服装/发型/武器列进右侧「防抄黑名单」。
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || uploadedRefs.length >= 3}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0D111A] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-400/50 hover:text-amber-200 disabled:opacity-45"
                  >
                    <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>上传参考图 ({uploadedRefs.length}/3)</span>
                  </button>

                  {savedProjects.length > 0 && (
                    <select
                      aria-label="从已有角色定妆图提取风格"
                      value={selectedRefProjectId}
                      onChange={(e) => {
                        setSelectedRefProjectId(e.target.value)
                        if (e.target.value) setUploadedRefs([])
                      }}
                      className="max-w-[220px] cursor-pointer rounded-lg border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus-visible:border-amber-400"
                    >
                      <option value="">或从已有角色选定妆图…</option>
                      {savedProjects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {uploadedRefs.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {uploadedRefs.map((url, idx) => (
                      <div
                        key={idx}
                        className="relative h-16 w-16 overflow-hidden rounded-lg border border-slate-700 bg-[#0D111A]"
                      >
                        <img src={url} alt={`参考图 ${idx + 1}`} className="h-full w-full object-contain" />
                        <button
                          type="button"
                          aria-label={`移除参考图 ${idx + 1}`}
                          onClick={() => setUploadedRefs((prev) => prev.filter((_, i) => i !== idx))}
                          className="absolute top-0.5 right-0.5 cursor-pointer rounded bg-slate-950/85 p-0.5 text-slate-300 hover:text-rose-300"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-1">
                  <label htmlFor="extract-fusion-note" className="text-[11px] font-medium text-slate-300">
                    融合 / 强调方向（选填）
                  </label>
                  <input
                    id="extract-fusion-note"
                    type="text"
                    value={pack.fusion.fusionNote || ''}
                    onChange={(e) =>
                      onUpdatePackLocal((prev) => ({
                        ...prev,
                        fusion: { ...prev.fusion, fusionNote: e.target.value },
                      }))
                    }
                    placeholder="例：保留图 1 干净赛璐璐描边，但融入东方仙侠青绿矿石质感与克制饱和度"
                    className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
                  />
                </div>

                <button
                  type="button"
                  disabled={
                    busy ||
                    demoMode ||
                    (uploadedRefs.length === 0 && !selectedRefProjectId)
                  }
                  onClick={() =>
                    void onExtractStyle({
                      referenceImages: uploadedRefs.length > 0 ? uploadedRefs : undefined,
                      projectId: selectedRefProjectId || undefined,
                      fusionNote: pack.fusion.fusionNote,
                      preferredArtRoute: pack.fusion.artRoute,
                    })
                  }
                  title={
                    demoMode
                      ? '请先切到顶部「AI 实时」模式再调用视觉反推'
                      : '调用 Gemini 4 视觉分析纯画法语法并剥离原图内容（约 <$0.01）'
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>{busyLabel || '正在反推纯画风…'}</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>反推纯画风并剥离内容 (&lt;$0.01)</span>
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Layer 1: Rendering Medium */}
            <div className="space-y-2.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-cyan-200">
                  ① 表现画法（Medium · 全游戏锁死工艺）
                </span>
                <div className="inline-flex rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]">
                  {(
                    [
                      { id: 'hd_2d', label: '高清 2D' },
                      { id: 'pixel', label: '像素艺术' },
                    ] as const
                  ).map((rt) => (
                    <button
                      key={rt.id}
                      type="button"
                      aria-pressed={pack.fusion.artRoute === rt.id}
                      onClick={() => patchFusionAndCompile({ artRoute: rt.id })}
                      className={`cursor-pointer rounded px-2.5 py-0.5 font-medium transition-colors ${
                        pack.fusion.artRoute === rt.id
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {rt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {routeMediums.map((m) => {
                  const active = pack.fusion.primaryMedium === m.id
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => patchFusionAndCompile({ primaryMedium: m.id })}
                      className={`cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        active
                          ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                          : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold">{m.label}</div>
                      <div className="mt-0.5 text-[10px] text-slate-400">{m.desc}</div>
                    </button>
                  )
                })}
              </div>

              <div className="space-y-1.5 border-t border-slate-800/70 pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-400">叠加辅风味（可选 · 防同层打架）</span>
                  {pack.fusion.secondaryAccent !== 'none' && (
                    <span className="font-mono text-cyan-300 tabular-nums">
                      主 {pack.fusion.mediumPrimaryWeight}% / 辅{' '}
                      {100 - pack.fusion.mediumPrimaryWeight}%
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {STYLE_ACCENT_OPTIONS.map((a) => {
                    const active = pack.fusion.secondaryAccent === a.id
                    return (
                      <button
                        key={a.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => patchFusionAndCompile({ secondaryAccent: a.id })}
                        title={a.desc}
                        className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                          active
                            ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                            : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {a.label}
                      </button>
                    )
                  })}
                </div>
                {pack.fusion.secondaryAccent !== 'none' && (
                  <input
                    type="range"
                    aria-label="主画法与辅风味融合权重"
                    min={60}
                    max={90}
                    step={5}
                    value={pack.fusion.mediumPrimaryWeight}
                    onChange={(e) =>
                      patchFusionAndCompile({ mediumPrimaryWeight: Number(e.target.value) })
                    }
                    className="w-full"
                  />
                )}
              </div>
            </div>

            {/* Layer 2: Worldbuilding Genre Fusion */}
            <div className="space-y-2.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-amber-200">
                  ② 世界观题材（Genre · 支持双题材跨界融合）
                </span>
                {pack.fusion.secondaryGenre !== 'none' && (
                  <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                    主 {pack.fusion.genrePrimaryWeight}% / 混搭{' '}
                    {100 - pack.fusion.genrePrimaryWeight}%
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {STYLE_GENRE_OPTIONS.map((g) => {
                  const active = pack.fusion.primaryGenre === g.id
                  return (
                    <button
                      key={g.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        patchFusionAndCompile({
                          primaryGenre: g.id,
                          secondaryGenre:
                            pack.fusion.secondaryGenre === g.id ? 'none' : pack.fusion.secondaryGenre,
                        })
                      }
                      title={g.desc}
                      className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'border-amber-400/60 bg-amber-500/18 text-amber-100'
                          : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {g.label}
                    </button>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-2">
                <label htmlFor="secondary-genre-select" className="text-[11px] text-slate-400">
                  混搭第二题材（如仙侠+赛博）
                </label>
                <select
                  id="secondary-genre-select"
                  value={pack.fusion.secondaryGenre}
                  onChange={(e) =>
                    patchFusionAndCompile({
                      secondaryGenre: e.target.value as StyleFusionSpec['secondaryGenre'],
                    })
                  }
                  className="cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-xs text-slate-200 outline-none focus-visible:border-amber-400"
                >
                  <option value="none">不混搭（单一纯正题材）</option>
                  {STYLE_GENRE_OPTIONS.filter((g) => g.id !== pack.fusion.primaryGenre).map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}（{g.desc}）
                    </option>
                  ))}
                </select>
              </div>
              {pack.fusion.secondaryGenre !== 'none' && (
                <input
                  type="range"
                  aria-label="主题材与混搭题材权重"
                  min={55}
                  max={85}
                  step={5}
                  value={pack.fusion.genrePrimaryWeight}
                  onChange={(e) =>
                    patchFusionAndCompile({ genrePrimaryWeight: Number(e.target.value) })
                  }
                  className="w-full"
                />
              )}
            </div>

            {/* Layer 3: Mood & Lighting + Shared Tech Specs */}
            <div className="space-y-3 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
              <span className="block text-xs font-semibold text-emerald-200">
                ③ 光影基调与全游戏比例尺（Mood & Scale）
              </span>

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400">全游戏统一主光方向</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {STYLE_LIGHTING_OPTIONS.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      aria-pressed={pack.fusion.lightingAngle === l.id}
                      onClick={() => patchFusionAndCompile({ lightingAngle: l.id })}
                      title={l.desc}
                      className={`cursor-pointer rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                        pack.fusion.lightingAngle === l.id
                          ? 'border-emerald-400/55 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {l.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-slate-400">色彩与阴影色温基调</span>
                <div className="flex flex-wrap gap-1.5">
                  {STYLE_MOOD_OPTIONS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={pack.fusion.mood === m.id}
                      onClick={() => patchFusionAndCompile({ mood: m.id })}
                      title={m.desc}
                      className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        pack.fusion.mood === m.id
                          ? 'border-emerald-400/55 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 border-t border-slate-800/70 pt-2.5 sm:grid-cols-3">
                <div className="space-y-1">
                  <label htmlFor="style-persp" className="text-[11px] text-slate-400">
                    全游戏标准视角
                  </label>
                  <select
                    id="style-persp"
                    value={pack.techSpecs.perspective}
                    onChange={(e) =>
                      patchFusionAndCompile({}, { perspective: e.target.value as PerspectiveMode })
                    }
                    className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-xs text-slate-200 outline-none focus-visible:border-cyan-400"
                  >
                    {PERSPECTIVE_OPTIONS.map((p) => (
                      <option key={p} value={p}>
                        {PERSPECTIVE_LABELS_ZH[p]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="style-char-size" className="text-[11px] text-slate-400">
                    标准角色输出尺寸
                  </label>
                  <select
                    id="style-char-size"
                    value={pack.techSpecs.defaultSpriteSize}
                    onChange={(e) =>
                      patchFusionAndCompile(
                        {},
                        { defaultSpriteSize: Number(e.target.value) as SpriteSize }
                      )
                    }
                    className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-xs text-slate-200 outline-none focus-visible:border-cyan-400"
                  >
                    {sizeOptions.map((sz) => (
                      <option key={sz} value={sz}>
                        {sz}×{sz}px
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="style-tile-unit" className="text-[11px] text-slate-400">
                    场景地砖比例尺 (PPU)
                  </label>
                  <select
                    id="style-tile-unit"
                    value={pack.techSpecs.tileUnitPx}
                    onChange={(e) => {
                      const nextTile = Number(e.target.value)
                      const curWm = resolveWorldMetrics(pack, pack.fusion.artRoute === 'pixel')
                      patchFusionAndCompile(
                        {},
                        {
                          tileUnitPx: nextTile,
                          worldMetrics: { ...curWm, tileUnitPx: nextTile },
                        }
                      )
                    }}
                    className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-xs text-slate-200 outline-none focus-visible:border-cyan-400"
                  >
                    {tileUnitOptions.map((u) => (
                      <option key={u} value={u}>
                        {u}×{u}px / 格
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Unified 3-Layer World & UI Metric Ruler (Single Source of Truth across ALL Workshops) */}
              {(() => {
                const isPix = pack.fusion.artRoute === 'pixel'
                const wm = resolveWorldMetrics(pack, isPix)
                const stdBodyPx = computeCanonicalBodyPx(pack.techSpecs.defaultSpriteSize, wm, 1.0)
                const patchWm = (partial: Partial<WorldMetricsSpec>) => {
                  const nextWm: WorldMetricsSpec = { ...wm, ...partial }
                  patchFusionAndCompile(
                    {},
                    {
                      tileUnitPx: nextWm.tileUnitPx,
                      worldMetrics: nextWm,
                    }
                  )
                }
                return (
                  <div className="space-y-2.5 rounded-lg border border-amber-500/25 bg-amber-950/12 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-amber-200">
                        统一世界标尺（三层联动：角色 / 场景道具 / UI 屏幕独立）
                      </span>
                      <span className="font-mono text-[10px] text-emerald-300 tabular-nums">
                        1.0H 成人净高 = {stdBodyPx}px（占 {pack.techSpecs.defaultSpriteSize}px 格{' '}
                        {Math.round(wm.heroBodyFillRatio * 100)}%）
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div className="space-y-1">
                        <label htmlFor="wm-fill-ratio" className="text-[10px] text-slate-400">
                          单帧人物净高占比
                        </label>
                        <select
                          id="wm-fill-ratio"
                          value={String(wm.heroBodyFillRatio)}
                          onChange={(e) => patchWm({ heroBodyFillRatio: Number(e.target.value) })}
                          className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                        >
                          <option value="0.55">55%（留足大武器余量）</option>
                          <option value="0.625">62.5%（高清推荐）</option>
                          <option value="0.667">66.7%（像素推荐）</option>
                          <option value="0.72">72%（紧凑满格）</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="wm-scene-heroes" className="text-[10px] text-slate-400">
                          场景纵深（标准人高）
                        </label>
                        <select
                          id="wm-scene-heroes"
                          value={String(wm.sceneHeightHeroes)}
                          onChange={(e) => patchWm({ sceneHeightHeroes: Number(e.target.value) })}
                          className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                        >
                          <option value="3.5">3.5×H（近景特写）</option>
                          <option value="4.5">4.5×H（标准 RPG）</option>
                          <option value="6">6.0×H（大地图俯视）</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="wm-tile-span" className="text-[10px] text-slate-400">
                          单块地砖跨格数
                        </label>
                        <select
                          id="wm-tile-span"
                          value={String(wm.tileSpanUnits)}
                          onChange={(e) => patchWm({ tileSpanUnits: Number(e.target.value) })}
                          className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                        >
                          <option value="2">2×2 地砖</option>
                          <option value="4">4×4 地砖（推荐）</option>
                          <option value="6">6×6 大地砖</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label htmlFor="wm-icon-fill" className="text-[10px] text-slate-400">
                          图标安全区占比 (L3)
                        </label>
                        <select
                          id="wm-icon-fill"
                          value={String(wm.iconFillRatio)}
                          onChange={(e) => patchWm({ iconFillRatio: Number(e.target.value) })}
                          className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                        >
                          <option value="0.72">72%（宽松边距）</option>
                          <option value="0.78">78%（RPG 推荐）</option>
                          <option value="0.84">84%（饱满紧凑）</option>
                        </select>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                      <span>
                        L1 角色：锁死跨动作净高 {stdBodyPx}px（1格={wm.tileUnitPx}px，成人≈
                        {wm.heroHeightTiles}格）
                      </span>
                      <span>
                        L3 UI 屏幕空间：{wm.uiRefWidth}×{wm.uiRefHeight}（与世界 PPU 独立解耦）
                      </span>
                    </div>
                  </div>
                )
              })()}
            </div>
          </section>

          {/* RIGHT: Transparent Style DNA (Visual Grammar vs Anti-Copy Content Blacklist) */}
          <section className="flex flex-col justify-between space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-6">
            <div className="space-y-4">
              {/* Green/Cyan Visual Grammar Zone */}
              <div className="space-y-2.5 rounded-lg border border-cyan-500/25 bg-[#0D111A] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                    <h2 className="text-xs font-semibold text-cyan-200">
                      保留的「视觉语法」（全游戏统一 · 只管怎么画）
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => patchFusionAndCompile({})}
                    title="按左侧三层参数重新编译右侧标准画风文案（保留防抄黑名单）"
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[11px] text-slate-300 transition-colors hover:border-cyan-400/50 hover:text-cyan-200"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>按左侧重生成文案 ($0)</span>
                  </button>
                </div>

                <div className="space-y-2.5">
                  <div className="space-y-1">
                    <label htmlFor="sb-craft" className="text-[11px] font-medium text-slate-300">
                      渲染媒介与笔触工艺
                    </label>
                    <textarea
                      id="sb-craft"
                      rows={2}
                      value={pack.bible.renderingCraft}
                      onChange={(e) => patchBibleField('renderingCraft', e.target.value)}
                      className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="sb-linework" className="text-[11px] font-medium text-slate-300">
                        描边与轮廓规则
                      </label>
                      <textarea
                        id="sb-linework"
                        rows={2}
                        value={pack.bible.lineworkRules}
                        onChange={(e) => patchBibleField('lineworkRules', e.target.value)}
                        className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="sb-lighting" className="text-[11px] font-medium text-slate-300">
                        打光角度与阴影色温
                      </label>
                      <textarea
                        id="sb-lighting"
                        rows={2}
                        value={pack.bible.lightingAndShading}
                        onChange={(e) => patchBibleField('lightingAndShading', e.target.value)}
                        className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="sb-motifs" className="text-[11px] font-medium text-slate-300">
                      世界观装饰母题（不含单一角色服饰）
                    </label>
                    <textarea
                      id="sb-motifs"
                      rows={2}
                      value={pack.bible.worldMotifs}
                      onChange={(e) => patchBibleField('worldMotifs', e.target.value)}
                      className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                    />
                  </div>

                  <button
                    type="button"
                    aria-expanded={bibleExpanded}
                    onClick={() => setBibleExpanded((v) => !v)}
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-cyan-200"
                  >
                    {bibleExpanded ? (
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{bibleExpanded ? '收起进阶视觉规范' : '展开进阶视觉规范（比例/材质/明度分层/禁用项）'}</span>
                  </button>

                  {bibleExpanded && (
                    <div className="space-y-2 border-t border-slate-800/80 pt-2">
                      {(
                        [
                          { id: 'proportionAndScale', label: '头身比例与颗粒尺度' },
                          { id: 'materialLanguage', label: '材质高光画法' },
                          { id: 'valueHierarchy', label: '角色 vs 场景 vs UI 明度分层' },
                          { id: 'colorDiscipline', label: '色彩饱和度与阴影色温纪律' },
                          { id: 'negativeStyleRules', label: '画风禁止项' },
                        ] as const
                      ).map((field) => (
                        <div key={field.id} className="space-y-1">
                          <label
                            htmlFor={`sb-${field.id}`}
                            className="text-[11px] font-medium text-slate-400"
                          >
                            {field.label}
                          </label>
                          <textarea
                            id={`sb-${field.id}`}
                            rows={2}
                            value={pack.bible[field.id]}
                            onChange={(e) => patchBibleField(field.id, e.target.value)}
                            className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Rose Anti-Copy Firewall Zone */}
              <div className="space-y-2.5 rounded-lg border border-rose-500/30 bg-rose-950/12 p-3.5">
                <div className="flex items-center gap-1.5">
                  <ShieldAlert className="h-4 w-4 text-rose-300" aria-hidden="true" />
                  <h2 className="text-xs font-semibold text-rose-200">
                    防抄内容黑名单（自动剥离原图主体 · 严禁继承到新角色）
                  </h2>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-400">
                  从参考图反推时，原图的具体发型、披风、武器、配色会被自动隔离在这里；生成新角色或场景时系统会自动屏蔽这些元素，确保「只学画法，绝不抄内容」。
                </p>

                <div className="flex flex-wrap gap-1.5">
                  {pack.bible.excludedContentTags.length === 0 ? (
                    <span className="text-[11px] text-slate-500">
                      暂无隔离词（纯三层融合无需隔离；上传参考图反推后会自动填入，也可手动补充）
                    </span>
                  ) : (
                    pack.bible.excludedContentTags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-200"
                      >
                        <span>{tag}</span>
                        <button
                          type="button"
                          aria-label={`移除防抄词 ${tag}`}
                          onClick={() => removeBlacklistTag(tag)}
                          className="cursor-pointer rounded p-0.5 text-rose-300/80 hover:bg-rose-500/20 hover:text-white"
                        >
                          <X className="h-2.5 w-2.5" aria-hidden="true" />
                        </button>
                      </span>
                    ))
                  )}
                </div>

                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault()
                    addBlacklistTag(newBlacklistTag)
                  }}
                >
                  <input
                    type="text"
                    value={newBlacklistTag}
                    onChange={(e) => setNewBlacklistTag(e.target.value)}
                    placeholder="手动补充严禁抄袭的内容词，回车添加（例：红色披风）"
                    className="flex-1 rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-rose-400"
                  />
                  <button
                    type="submit"
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    <span>加入黑名单</span>
                  </button>
                </form>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
              <span className="text-[11px] text-slate-400">
                调好参数后进入第 2 步生成试样板，确认「像同一款游戏且不串味」再锁定。
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleNextToBenchmark()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
              >
                <span>下一步：试样体检</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </section>
        </div>
      )}

      {/* STEP 2: Benchmark Stress Test & Anti-Bleed Vision Audit */}
      {activeStep === 'benchmark' && (
        <div className="space-y-4">
          <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-sm font-semibold text-white">
                  第 2 步 · 试样体检与中立风格锚点生成
                </h1>
                <p className="mt-0.5 text-xs text-slate-400">
                  第 1 波先生成「中立标杆角色」，第 2 波仅参考这张中立锚点生成高反差检验样本（彻底隔断原图串模），并自动做防抄体检。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="试样验证模式"
                  className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
                >
                  <button
                    type="button"
                    aria-pressed={benchmarkMode === 'character_pair'}
                    onClick={() => setBenchmarkMode('character_pair')}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                      benchmarkMode === 'character_pair'
                        ? 'bg-amber-500/20 text-amber-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    快速双角色反差测试 (2张 · {formatUsdApprox(2 * unit1k + 0.001)})
                  </button>
                  <button
                    type="button"
                    aria-pressed={benchmarkMode === 'full_4_panel'}
                    onClick={() => setBenchmarkMode('full_4_panel')}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                      benchmarkMode === 'full_4_panel'
                        ? 'bg-amber-500/20 text-amber-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    完整 4 品类切片 (
                    {hasNeutralAnchor
                      ? `补3张 · ${formatUsdApprox(3 * unit1k + 0.001)}`
                      : `4张 · ${formatUsdApprox(4 * unit1k + 0.001)}`}
                    )
                  </button>
                </div>

                <button
                  type="button"
                  disabled={busy || demoMode}
                  onClick={() =>
                    void onRunBenchmark({
                      mode: benchmarkMode,
                      customPrompts,
                      sourceRefDataUrl: uploadedRefs[0] || null,
                      reuseExistingNeutral: canReuseNeutralFor4Panel,
                    })
                  }
                  title={
                    demoMode
                      ? '请先切到顶部「AI 实时」模式再生成试样板'
                      : `调用 Nano Banana 3（高深度风格解耦）生成 ${benchmarkImageCount} 张 1K 试样图并做防抄质检`
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>{busyLabel || '正在生成试样板…'}</span>
                    </>
                  ) : (
                    <>
                      <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="tabular-nums">
                        {hasNeutralAnchor
                          ? `重新生成试样 (${benchmarkCostLabel})`
                          : `生成试样并体检 (${benchmarkCostLabel})`}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <button
              type="button"
              aria-expanded={customPromptOpen}
              onClick={() => setCustomPromptOpen((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-200"
            >
              {customPromptOpen ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>自定义测试样本内容（选填 · 默认已内置高反差检验主体）</span>
            </button>

            {customPromptOpen && (
              <div className="grid grid-cols-1 gap-2.5 border-t border-slate-800/80 pt-3 md:grid-cols-2">
                {(
                  (benchmarkMode === 'character_pair'
                    ? ['neutral_char', 'contrast_char']
                    : ['neutral_char', 'scene_tile', 'prop_item', 'ui_frame']) as StyleBenchmarkSlot[]
                ).map((slot) => (
                  <div key={slot} className="space-y-1">
                    <label htmlFor={`bench-prompt-${slot}`} className="text-[11px] text-slate-300">
                      {slot === 'neutral_char'
                        ? '中立标杆角色（建议保持素朴无特色）'
                        : slot === 'contrast_char'
                          ? '反差防抄测试角色（越不像原图越能测出是否串味）'
                          : slot === 'scene_tile'
                            ? '无缝地面切片描述'
                            : slot === 'prop_item'
                              ? '道具 / 拾取物描述'
                              : 'UI 弹窗边框描述'}
                    </label>
                    <input
                      id={`bench-prompt-${slot}`}
                      type="text"
                      value={customPrompts[slot] || ''}
                      onChange={(e) =>
                        setCustomPrompts((prev) => ({ ...prev, [slot]: e.target.value }))
                      }
                      placeholder={DEFAULT_SLOT_PLACEHOLDERS[slot]}
                      className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
                    />
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Automated Gemini 4 Vision Style & Anti-Bleed Audit Result */}
          {pack.lastAudit && (
            <section
              aria-live="polite"
              className={`rounded-xl border p-4 ${
                pack.lastAudit.passed
                  ? 'border-emerald-500/35 bg-emerald-950/15'
                  : 'border-amber-500/35 bg-amber-950/15'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  {pack.lastAudit.passed ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-amber-400" aria-hidden="true" />
                  )}
                  <span className={pack.lastAudit.passed ? 'text-emerald-200' : 'text-amber-200'}>
                    AI 风格一致性与防抄自动体检：{pack.lastAudit.passed ? '通过' : '建议微调后复测'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-4 font-mono text-xs tabular-nums">
                  <span className="text-slate-300">
                    画风统一{' '}
                    <strong className="text-cyan-300">{pack.lastAudit.styleConsistencyScore}/100</strong>
                  </span>
                  <span className="text-slate-300">
                    防抄纯净{' '}
                    <strong className="text-emerald-300">{pack.lastAudit.antiBleedScore}/100</strong>
                  </span>
                </div>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-200">{pack.lastAudit.summary}</p>
              {pack.lastAudit.leakedElements.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-rose-300">疑似残留元素：</span>
                  {pack.lastAudit.leakedElements.map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => addBlacklistTag(item)}
                      title="点击一键加入防抄内容黑名单"
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] text-rose-200 hover:bg-rose-500/25"
                    >
                      <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                      <span>拉黑「{item}」</span>
                    </button>
                  ))}
                </div>
              )}
              {pack.lastAudit.suggestions.length > 0 && (
                <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                  {pack.lastAudit.suggestions.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* Benchmark Visual Gallery */}
          <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-white">试样板同框验收</h2>
              <span className="text-xs text-slate-400">
                重点观察：描边粗细、光影方向、头身比是否像同一款游戏，以及反差样本是否被原图污染
              </span>
            </div>

            {Object.keys(pack.benchmarks || {}).length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-slate-800 bg-[#0D111A] px-6 py-12 text-center">
                <FlaskConical className="h-8 w-8 text-amber-400/70" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-slate-200">尚未生成风格试样板</p>
                  <p className="max-w-md text-xs text-slate-400">
                    点击上方「生成试样并体检」，只需约 {benchmarkCostLabel}{' '}
                    即可用中立角色与高反差样本压力测试这套画风是否稳定、无串味。
                  </p>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {(
                  [
                    { slot: 'neutral_char', badge: '角色画风锚点', badgeCls: 'border-cyan-500/35 bg-cyan-500/12 text-cyan-200' },
                    { slot: 'contrast_char', badge: '防抄反差测试', badgeCls: 'border-amber-500/35 bg-amber-500/12 text-amber-200' },
                    { slot: 'scene_tile', badge: '场景降对比地砖', badgeCls: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200' },
                    { slot: 'prop_item', badge: '道具材质样本', badgeCls: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-200' },
                    { slot: 'ui_frame', badge: 'UI 平视九宫格', badgeCls: 'border-violet-500/35 bg-violet-500/12 text-violet-200' },
                  ] as const
                )
                  .filter((entry) => Boolean(pack.benchmarks[entry.slot]?.imageUrl))
                  .map((entry) => {
                    const sample = pack.benchmarks[entry.slot]!
                    return (
                      <div
                        key={entry.slot}
                        className="flex flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#0D111A]"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
                          <span className="text-xs font-semibold text-slate-100">
                            {sample.labelZh}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${entry.badgeCls}`}
                          >
                            {entry.badge}
                          </span>
                        </div>
                        <div className="flex aspect-square items-center justify-center p-3 pixel-checker">
                          <img
                            src={sample.imageUrl}
                            alt={sample.labelZh}
                            className={`max-h-full max-w-full object-contain ${
                              pack.fusion.artRoute === 'pixel' ? 'pixel-crisp' : ''
                            }`}
                          />
                        </div>
                        {entry.slot === 'scene_tile' && sample.imageUrl && (
                          <div className="border-t border-slate-800/80 px-3 py-1.5 text-[10px] text-slate-400">
                            2×2 无缝平铺预览：
                            <div
                              className="mt-1 h-14 w-full rounded border border-slate-800"
                              style={{
                                backgroundImage: `url(${sample.imageUrl})`,
                                backgroundSize: '50% 100%',
                                backgroundRepeat: 'repeat',
                              }}
                            />
                          </div>
                        )}
                      </div>
                    )
                  })}
              </div>
            )}

            {/* Quick Natural-Language Style Refinement Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3">
              <form
                className="flex min-w-[260px] flex-1 items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!refineInput.trim() || busy || demoMode) return
                  void onRefineStyle(refineInput).then(() => setRefineInput(''))
                }}
              >
                <input
                  type="text"
                  value={refineInput}
                  onChange={(e) => setRefineInput(e.target.value)}
                  placeholder="觉得描边太粗、太亮或偏写实？输入一句话微调风格圣经（改完再重跑试样）"
                  className="flex-1 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
                />
                <button
                  type="submit"
                  disabled={busy || demoMode || !refineInput.trim()}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/25 disabled:opacity-45"
                >
                  <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>微调风格 (&lt;$0.01)</span>
                </button>
              </form>

              <button
                type="button"
                disabled={busy}
                onClick={() => onStepChange('lock')}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50"
              >
                <span>进入第 3 步：锁定与排队合影</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </section>
        </div>
      )}

      {/* STEP 3: Lock Style Pack & Multi-Character Lineup Check */}
      {activeStep === 'lock' && (
        <div className="space-y-4">
          <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex items-center gap-3">
              {pack.benchmarks.neutral_char?.imageUrl ? (
                <img
                  src={pack.benchmarks.neutral_char.imageUrl}
                  alt="中立画风锚点"
                  className="h-14 w-14 shrink-0 rounded-lg border border-slate-700 object-contain pixel-checker-sm"
                />
              ) : (
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#0D111A]">
                  <Layers className="h-6 w-6 text-slate-500" aria-hidden="true" />
                </div>
              )}
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-sm font-semibold text-white">{pack.name}</h1>
                  <span
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold ${
                      pack.status === 'locked'
                        ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                        : 'border border-amber-500/35 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    {pack.status === 'locked' ? (
                      <>
                        <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>已锁定 · 正式基准</span>
                      </>
                    ) : (
                      <>
                        <Unlock className="h-2.5 w-2.5" aria-hidden="true" />
                        <span>草稿状态</span>
                      </>
                    )}
                  </span>
                </div>
                <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {getStyleMediumMeta(pack.fusion.primaryMedium).label} ·{' '}
                  {PERSPECTIVE_LABELS_ZH[pack.techSpecs.perspective].split(' ')[0]} · 标准人高{' '}
                  {pack.techSpecs.defaultSpriteSize}px · 地砖 {pack.techSpecs.tileUnitPx}px · 已绑定{' '}
                  {boundProjects.length} 个角色
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleToggleLock()}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  pack.status === 'locked'
                    ? 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-amber-400/50 hover:text-amber-200'
                    : 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                }`}
              >
                {pack.status === 'locked' ? (
                  <>
                    <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>解锁继续微调</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>锁定为正式风格包</span>
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => onCreateCharacterWithPack(pack)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-400 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-300 disabled:opacity-50"
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>用此风格新建角色 →</span>
              </button>
            </div>
          </section>

          {/* Multi-Character Lineup Check Stage ($0 Local Compositor) */}
          <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-white">
                  多角色同屏排队合影（Lineup Check · 本地 $0）
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                  {(
                    [
                      ...(hasSceneTile ? [{ id: 'style_tile' as LineupBgMode, label: '本风格实景地砖' }] : []),
                      { id: 'darkgrid' as LineupBgMode, label: '暗网格' },
                      { id: 'meadow' as LineupBgMode, label: '草地' },
                      { id: 'dungeon' as LineupBgMode, label: '石砖' },
                      { id: 'neutral_gray' as LineupBgMode, label: '中性灰' },
                    ] as const
                  ).map((bg) => (
                    <button
                      key={bg.id}
                      type="button"
                      aria-pressed={lineupBg === bg.id}
                      onClick={() => setLineupBg(bg.id)}
                      className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors ${
                        lineupBg === bg.id
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {bg.label}
                    </button>
                  ))}
                </div>

                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={showBaselineGuides}
                    onChange={(e) => setShowBaselineGuides(e.target.checked)}
                    className="cursor-pointer accent-cyan-400"
                  />
                  <span>身高/脚底基线</span>
                </label>

                <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <span>缩放</span>
                  <input
                    type="range"
                    aria-label="排队合影缩放比例"
                    min={0.6}
                    max={1.4}
                    step={0.1}
                    value={lineupZoom}
                    onChange={(e) => setLineupZoom(Number(e.target.value))}
                    className="w-20"
                  />
                  <span className="font-mono text-cyan-300 tabular-nums">
                    {lineupZoom.toFixed(1)}x
                  </span>
                </div>
              </div>
            </div>

            {/* Lineup Viewport */}
            <div
              className="relative flex min-h-[280px] items-end justify-center gap-6 overflow-x-auto rounded-lg border border-slate-800 px-8 pt-10 pb-8"
              style={lineupBgStyle}
            >
              {showBaselineGuides && lineupMembers.length > 0 && (() => {
                const pxH = Math.round(184 * lineupZoom)
                const imgBottomOffset = 84 // pb-8 (32px) + label card h-11 (44px) + mt-2 (8px)
                return (
                  <>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 border-b border-dashed border-cyan-400/55"
                      style={{ bottom: `${imgBottomOffset + Math.round(pxH * 0.11)}px` }}
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-x-0 border-b border-dashed border-amber-400/40"
                      style={{ bottom: `${imgBottomOffset + Math.round(pxH * 0.81)}px` }}
                    />
                  </>
                )
              })()}

              {lineupMembers.length === 0 ? (
                <div className="my-auto text-center text-xs text-slate-400">
                  先在第 2 步生成试样样本，或用本风格包新建角色，它们就会按统一脚底基线排成一排供你肉眼验收。
                </div>
              ) : (
                lineupMembers.map((member) => {
                  const pxH = Math.round(184 * lineupZoom)
                  return (
                    <div key={member.id} className="relative flex shrink-0 flex-col items-center">
                      <img
                        src={member.imageUrl}
                        alt={member.name}
                        style={{ height: pxH, width: pxH }}
                        className={`object-contain drop-shadow-[0_6px_8px_rgba(0,0,0,0.45)] ${
                          pack.fusion.artRoute === 'pixel' ? 'pixel-crisp' : ''
                        }`}
                      />
                      <div className="mt-2 flex h-11 flex-col items-center justify-center rounded-md border border-slate-800/90 bg-slate-950/85 px-2.5 text-center backdrop-blur-xs">
                        <span className="max-w-[130px] truncate text-[11px] font-semibold text-slate-100">
                          {member.name}
                        </span>
                        <span className="text-[10px] text-slate-400">{member.tag}</span>
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            {/* Optional Compare with Existing Characters */}
            {otherProjects.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-2.5 text-xs">
                <span className="text-[11px] text-slate-400">拉入已有角色并排对比（$0）：</span>
                {otherProjects.map((p) => {
                  const selected = extraCompareIds.includes(p.id)
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleExtraCompare(p.id)}
                      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                        selected
                          ? 'border-cyan-400/60 bg-cyan-500/18 text-cyan-100'
                          : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <RefreshCw className="h-2.5 w-2.5 opacity-65" aria-hidden="true" />
                      <span>{p.name}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
