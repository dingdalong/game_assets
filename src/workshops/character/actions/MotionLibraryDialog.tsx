import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Compass,
  Film,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import {
  DIRECTIONS_8,
  MOTION_LOOP_LABELS_ZH,
  MOTION_RENDER_STYLE_LABELS_ZH,
  PERSPECTIVE_LABELS_ZH,
  type ActionType,
  type Direction8,
  type MotionCategory,
  type MotionClipMeta,
  type MotionLoopMode,
  type MotionRenderStyle,
  type PerspectiveMode,
} from '@shared/types'
import { parseSkeletonFile, type SkeletonClip } from '@shared/skeletonCore'
import {
  loadCachedSkeletonClip,
  primeCachedSkeletonClip,
} from '@/lib/skeletonClipCache'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

const Puppet3DCanvas = lazy(() =>
  import('@/components/Puppet3DCanvas').then((m) => ({ default: m.Puppet3DCanvas }))
)

export interface UploadCustomMotionPayload {
  file: File
  labelZh: string
  clipName: string
  loopMode: MotionLoopMode
  recommendedFps: number
  yawOffsetDeg: number
  preserveVerticalArc: boolean
  promptHint?: string
}

export interface MotionLibraryDialogProps {
  open: boolean
  onClose: () => void
  motions: readonly MotionClipMeta[]
  pinnedActions: readonly ActionType[]
  activeAction: ActionType
  perspective: PerspectiveMode
  renderStyle?: MotionRenderStyle
  onRenderStyleChange?: (style: MotionRenderStyle) => void
  onSelectMotion: (motion: MotionClipMeta) => void
  demoMode?: boolean
  onUploadMotion?: (payload: UploadCustomMotionPayload) => Promise<MotionClipMeta>
  onDeleteMotion?: (motionId: string) => Promise<void>
}

type ModalTab = 'library' | 'upload'
type CategoryFilter = 'all' | MotionCategory
type LoopFilter = 'all' | 'loop' | 'oneshot'

const CATEGORY_ORDER: CategoryFilter[] = [
  'all',
  'locomotion',
  'combat',
  'reaction',
  'emote',
  'custom',
]

const CATEGORY_LABELS: Record<CategoryFilter, string> = {
  all: '全部动作',
  locomotion: '移动与闪避',
  combat: '战斗与施法',
  reaction: '受击与倒地',
  emote: '交互与日常',
  custom: '本地自传',
}

function matchesMotionQuery(motion: MotionClipMeta, query: string): boolean {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return true
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  const haystack = [
    motion.labelZh,
    motion.id,
    motion.clipName || '',
    motion.description || '',
    motion.upstream || '',
    ...(motion.tags || []),
    CATEGORY_LABELS[motion.category] || '',
    MOTION_LOOP_LABELS_ZH[motion.loopMode] || '',
  ]
    .join(' ')
    .toLowerCase()
  return tokens.every((tok) => haystack.includes(tok))
}

export function MotionLibraryDialog({
  open,
  onClose,
  motions,
  pinnedActions,
  activeAction,
  perspective,
  renderStyle: externalRenderStyle,
  onRenderStyleChange,
  onSelectMotion,
  demoMode = false,
  onUploadMotion,
  onDeleteMotion,
}: MotionLibraryDialogProps) {
  const [tab, setTab] = useState<ModalTab>('library')
  const [filter, setFilter] = useState<CategoryFilter>('all')
  const [loopFilter, setLoopFilter] = useState<LoopFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [selectedId, setSelectedId] = useState<string>(activeAction || 'walk')
  const [previewDir, setPreviewDir] = useState<Direction8>('E')
  const [localRenderStyle, setLocalRenderStyle] = useState<MotionRenderStyle>(
    externalRenderStyle || 'openpose'
  )
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [autoTurntable, setAutoTurntable] = useState(false)

  const activeRenderStyle: MotionRenderStyle = externalRenderStyle || localRenderStyle
  const handleChangeRenderStyle = (st: MotionRenderStyle) => {
    setLocalRenderStyle(st)
    onRenderStyleChange?.(st)
  }

  // Loaded 3D clip for library preview
  const [loadedClip, setLoadedClip] = useState<SkeletonClip | null>(null)
  const [loadingClip, setLoadingClip] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  // Upload tab state
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const [uploadFileObj, setUploadFileObj] = useState<File | null>(null)
  const [uploadClips, setUploadClips] = useState<SkeletonClip[]>([])
  const [uploadClipIdx, setUploadClipIdx] = useState(0)
  const [uploadLabel, setUploadLabel] = useState('')
  const [uploadLoopMode, setUploadLoopMode] = useState<MotionLoopMode>('loop')
  const [uploadFps, setUploadFps] = useState(10)
  const [uploadYaw, setUploadYaw] = useState(0)
  const [uploadPreserveArc, setUploadPreserveArc] = useState(false)
  const [uploadPromptHint, setUploadPromptHint] = useState('')
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)

  useEffect(() => {
    if (!open) return
    setTab('library')
    setSearchQuery('')
    setFilter('all')
    setLoopFilter('all')
    if (motions.some((m) => m.id === activeAction)) {
      setSelectedId(activeAction)
    } else if (motions[0]) {
      setSelectedId(motions[0].id)
    }
  }, [open, activeAction, motions])

  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = {
      all: motions.length,
      locomotion: 0,
      combat: 0,
      reaction: 0,
      emote: 0,
      custom: 0,
    }
    for (const m of motions) {
      counts[m.category] = (counts[m.category] || 0) + 1
    }
    return counts
  }, [motions])

  const filteredMotions = useMemo(() => {
    return motions.filter((m) => {
      if (filter !== 'all' && m.category !== filter) return false
      if (loopFilter === 'loop' && m.loopMode !== 'loop') return false
      if (loopFilter === 'oneshot' && m.loopMode === 'loop') return false
      return matchesMotionQuery(m, searchQuery)
    })
  }, [motions, filter, loopFilter, searchQuery])

  useEffect(() => {
    if (!open || tab !== 'library') return
    if (filteredMotions.length > 0 && !filteredMotions.some((m) => m.id === selectedId)) {
      setSelectedId(filteredMotions[0].id)
    }
  }, [open, tab, filteredMotions, selectedId])

  const selectedMotion = useMemo(
    () =>
      filteredMotions.find((m) => m.id === selectedId) ||
      motions.find((m) => m.id === selectedId) ||
      filteredMotions[0] ||
      motions[0] ||
      null,
    [filteredMotions, motions, selectedId]
  )

  useEffect(() => {
    if (!open || tab !== 'library' || !selectedMotion) return
    let cancelled = false
    setLoadingClip(true)
    setLoadError(null)

    void (async () => {
      try {
        const clip = await loadCachedSkeletonClip(selectedMotion)
        if (!cancelled) setLoadedClip(clip)
      } catch (err) {
        if (!cancelled) {
          setLoadedClip(null)
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!cancelled) setLoadingClip(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [open, tab, selectedMotion])

  const handlePickUploadFile = async (file: File | undefined) => {
    if (!file) return
    setUploadError(null)
    try {
      const buf = await file.arrayBuffer()
      const parsed = parseSkeletonFile(new Uint8Array(buf), file.name)
      setUploadFileObj(file)
      setUploadClips(parsed.clips)
      setUploadClipIdx(0)
      const defaultName = (parsed.clips[0]?.name || file.name.replace(/\.[^.]+$/, '')).slice(0, 18)
      setUploadLabel(defaultName)
      setUploadYaw(0)
      setUploadPreserveArc(/jump|leap|hop|fly|hover|flip/i.test(defaultName))
      if (/death|die|fall/i.test(defaultName)) {
        setUploadLoopMode('oneshot_hold')
      } else if (/attack|slash|hit|cast|roll|jump|kick|punch|shoot/i.test(defaultName)) {
        setUploadLoopMode('oneshot_return')
      } else {
        setUploadLoopMode('loop')
      }
    } catch (err) {
      setUploadClips([])
      setUploadFileObj(null)
      setUploadError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleSubmitUpload = async () => {
    const activeClip = uploadClips[uploadClipIdx]
    if (!activeClip || !uploadFileObj || !uploadLabel.trim() || !onUploadMotion) return
    setUploading(true)
    setUploadError(null)
    try {
      const created = await onUploadMotion({
        file: uploadFileObj,
        labelZh: uploadLabel.trim(),
        clipName: activeClip.name,
        loopMode: uploadLoopMode,
        recommendedFps: uploadFps,
        yawOffsetDeg: uploadYaw,
        preserveVerticalArc: uploadPreserveArc,
        promptHint: uploadPromptHint.trim() || undefined,
      })
      primeCachedSkeletonClip(created, activeClip)
      onSelectMotion(created)
      onClose()
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err))
    } finally {
      setUploading(false)
    }
  }

  const handleDeleteCustom = async (motion: MotionClipMeta) => {
    if (!onDeleteMotion || demoMode) return
    setDeletingId(motion.id)
    try {
      await onDeleteMotion(motion.id)
      if (selectedId === motion.id) setSelectedId('walk')
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeletingId(null)
    }
  }

  const activeUploadClip = uploadClips[uploadClipIdx] ?? null

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="flex max-h-[92vh] w-full max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-2xl border-slate-700/80 bg-[#111622] p-0 sm:max-w-5xl"
        showCloseButton={false}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <DialogHeader className="flex-row items-center gap-2.5 space-y-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-400/30 bg-cyan-500/15">
              <Film className="h-4 w-4 text-cyan-300" aria-hidden="true" />
            </div>
            <div>
              <DialogTitle className="text-sm font-bold text-white">
                3D 骨骼动作参考库（CC0 公有领域 + 自传 .glb / .bvh）
              </DialogTitle>
              <DialogDescription className="text-[11px] text-slate-400">
                实时预览 8 方位 3D 胶囊木偶参考（当前视角：{PERSPECTIVE_LABELS_ZH[perspective]}），生成动作视频时 $0 额外费用
              </DialogDescription>
            </div>
          </DialogHeader>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-800 bg-[#0B0E14] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTab('library')}
                className={`cursor-pointer rounded-lg px-3 py-1.5 font-semibold transition ${
                  tab === 'library'
                    ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                内置 CC0 动作库 ({motions.length})
              </button>
              <button
                type="button"
                disabled={demoMode || !onUploadMotion}
                title={demoMode ? '演示模式不支持上传自定义动作' : '上传本地 .glb / .bvh'}
                onClick={() => setTab('upload')}
                className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-3 py-1.5 font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
                  tab === 'upload'
                    ? 'bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                上传 .glb / .bvh
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭动作库"
              className="cursor-pointer rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        {tab === 'library' ? (
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 lg:grid-cols-12">
            {/* Left List */}
            <div className="flex flex-col gap-3 lg:col-span-6">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="搜索 3D 动作预设"
                  placeholder="搜索动作（中/英文或标签，如：挥砍、冲刺、jump、潜行、跳舞）"
                  className="w-full rounded-xl border border-slate-700/90 bg-[#0B0E14] py-2 pr-8 pl-9 text-xs text-white placeholder-slate-500 transition focus:border-cyan-400/70 focus:outline-none focus:ring-1 focus:ring-cyan-400/30"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('')
                      searchInputRef.current?.focus()
                    }}
                    aria-label="清空搜索词"
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {CATEGORY_ORDER.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFilter(cat)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                      filter === cat
                        ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-slate-800 bg-[#0B0E14] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span>{CATEGORY_LABELS[cat]}</span>
                    <span className="font-mono text-[10px] opacity-70">{categoryCounts[cat]}</span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-400">
                  显示 <strong className="font-mono text-cyan-300">{filteredMotions.length}</strong> /{' '}
                  <span className="font-mono">{motions.length}</span> 个预设 · 单击预览，双击选用
                </span>
                <div className="inline-flex items-center rounded-lg border border-slate-800 bg-[#0B0E14] p-0.5 text-[10px]">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'loop', label: '循环' },
                      { id: 'oneshot', label: '单次' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLoopFilter(opt.id)}
                      className={`cursor-pointer rounded px-2 py-0.5 font-medium transition ${
                        loopFilter === opt.id
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid max-h-[370px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                {filteredMotions.map((m) => {
                  const isSelected = selectedMotion?.id === m.id
                  const isPinned = pinnedActions.includes(m.id)
                  return (
                    <div
                      key={m.id}
                      onClick={() => setSelectedId(m.id)}
                      onDoubleClick={() => {
                        onSelectMotion(m)
                        onClose()
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') setSelectedId(m.id)
                      }}
                      className={`cursor-pointer rounded-xl border p-3 text-left transition ${
                        isSelected
                          ? 'border-cyan-400/70 bg-cyan-500/12 ring-1 ring-cyan-400/25'
                          : 'border-slate-800 bg-[#0B0E14] hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-white">{m.labelZh}</span>
                          <span className="font-mono text-[10px] text-slate-500">{m.id}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          {isPinned && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                              <Check className="h-2.5 w-2.5" />
                              工作台
                            </span>
                          )}
                          {m.source === 'user_upload' && !demoMode && onDeleteMotion && (
                            <button
                              type="button"
                              disabled={deletingId === m.id}
                              onClick={(e) => {
                                e.stopPropagation()
                                void handleDeleteCustom(m)
                              }}
                              title="删除此自定义动作"
                              className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-slate-400">
                        {m.description}
                      </p>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[9px]">
                        <span
                          className={`rounded px-1.5 py-0.5 ${
                            m.source === 'builtin_cc0'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-indigo-500/15 text-indigo-300'
                          }`}
                        >
                          {m.source === 'builtin_cc0' ? 'CC0 1.0' : `自传 ${m.format.toUpperCase()}`}
                        </span>
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                          {MOTION_LOOP_LABELS_ZH[m.loopMode]}
                        </span>
                        {m.preserveVerticalArc && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                            含离地腾空
                          </span>
                        )}
                        <span className="text-slate-500">
                          {m.durationSec.toFixed(2)}s · {m.recommendedFps}fps
                        </span>
                      </div>
                    </div>
                  )
                })}

                {filteredMotions.length === 0 && (
                  <div className="col-span-2 space-y-2 rounded-xl border border-dashed border-slate-800 bg-[#0B0E14]/60 p-6 text-center text-xs text-slate-400">
                    <p>
                      {searchQuery
                        ? `没有找到包含「${searchQuery}」的 3D 动作预设`
                        : '该分类暂无动作；可点击右上角「上传 .glb / .bvh」导入自己的 3D 骨骼动作。'}
                    </p>
                    {(searchQuery || filter !== 'all' || loopFilter !== 'all') && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery('')
                          setFilter('all')
                          setLoopFilter('all')
                        }}
                        className="cursor-pointer rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25"
                      >
                        重置搜索与筛选
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Right 3D Live Preview */}
            <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800 bg-[#0B0E14] p-4 lg:col-span-6">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Compass className="h-4 w-4 text-cyan-400" />
                    <span className="text-xs font-bold text-white">
                      {selectedMotion
                        ? `${selectedMotion.labelZh} · ${MOTION_RENDER_STYLE_LABELS_ZH[activeRenderStyle]}`
                        : '3D 预览'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="inline-flex rounded-lg border border-slate-800 bg-[#111622] p-0.5 text-[10px]">
                      {(
                        [
                          { id: 'openpose', label: 'OpenPose（推荐）' },
                          { id: 'clay_mannequin', label: '3D 素模' },
                        ] as const
                      ).map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => handleChangeRenderStyle(st.id)}
                          className={`cursor-pointer rounded px-2 py-0.5 font-semibold transition ${
                            activeRenderStyle === st.id
                              ? st.id === 'openpose'
                                ? 'bg-fuchsia-500/25 text-fuchsia-200'
                                : 'bg-cyan-500/20 text-cyan-200'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setPlaying((p) => !p)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                    >
                      {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                      {playing ? '暂停' : '播放'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAutoTurntable((v) => !v)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                        autoTurntable
                          ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                          : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
                      }`}
                    >
                      <RotateCw className="h-3 w-3" />
                      自动转 8 向
                    </button>
                  </div>
                </div>

                {loadError ? (
                  <div className="flex h-[240px] items-center justify-center rounded-xl border border-rose-500/30 bg-rose-950/20 p-4 text-center text-xs text-rose-200">
                    {loadError}
                  </div>
                ) : (
                  <div className="relative">
                    <Suspense
                      fallback={
                        <div className="flex h-[240px] items-center justify-center rounded-xl border border-slate-800 bg-slate-950/60 text-xs text-slate-400">
                          <Loader2 className="mr-2 h-4 w-4 animate-spin text-cyan-400" />
                          正在加载 3D 木偶渲染器…
                        </div>
                      }
                    >
                      <Puppet3DCanvas
                        clip={loadedClip}
                        direction={previewDir}
                        perspective={perspective}
                        renderStyle={activeRenderStyle}
                        yawOffsetDeg={selectedMotion?.yawOffsetDeg ?? 0}
                        loopMode={selectedMotion?.loopMode ?? 'loop'}
                        playing={playing}
                        speed={speed}
                        autoTurntable={autoTurntable}
                      />
                    </Suspense>
                    {loadingClip && (
                      <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-slate-950/50">
                        <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">查看方位角度</span>
                    <div className="flex flex-wrap gap-1">
                      {DIRECTIONS_8.map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => {
                            setAutoTurntable(false)
                            setPreviewDir(d)
                          }}
                          className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] font-bold transition ${
                            !autoTurntable && previewDir === d
                              ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                              : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
                          }`}
                        >
                          {d}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-[11px] text-slate-400">预览速度</span>
                    <input
                      type="range"
                      min={0.4}
                      max={1.6}
                      step={0.1}
                      value={speed}
                      onChange={(e) => setSpeed(Number(e.target.value))}
                      className="flex-1 accent-cyan-400"
                    />
                    <span className="w-9 text-right font-mono text-[11px] text-cyan-300">
                      {speed.toFixed(1)}x
                    </span>
                  </div>
                </div>

                {selectedMotion && (
                  <div className="space-y-2 rounded-lg border border-slate-800 bg-[#111622] px-3 py-2.5 text-[11px] text-slate-400">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-slate-200">
                      <div className="flex items-center gap-1.5">
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        <span className="font-semibold">
                          {selectedMotion.license}
                          {selectedMotion.upstream ? ` · ${selectedMotion.upstream}` : ''}
                        </span>
                      </div>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        {MOTION_LOOP_LABELS_ZH[selectedMotion.loopMode]} · {selectedMotion.recommendedFps}fps
                      </span>
                    </div>
                    {selectedMotion.tags && selectedMotion.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {selectedMotion.tags.slice(0, 8).map((tag) => (
                          <span
                            key={tag}
                            className="rounded border border-slate-800 bg-[#0B0E14] px-1.5 py-0.5 text-[10px] text-slate-400"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="text-[10px] leading-relaxed text-slate-400">
                      {activeRenderStyle === 'openpose'
                        ? '行业标准 OpenPose COCO-18 彩色骨架（纯黑底 18 关节配色），适合对接 ComfyUI / ControlNet / Wan2.1，也支持在工作台直接下载参考 MP4。'
                        : '行业标准 3D 素模灰人（带立体定向光照、胸廓/骨盆朝向与动态地面接触阴影），最适合驱动 Gemini Omni 迁移姿态且不串染外观。'}
                    </p>
                  </div>
                )}
              </div>

              {selectedMotion && (
                <button
                  type="button"
                  onClick={() => {
                    onSelectMotion(selectedMotion)
                    onClose()
                  }}
                  className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-500 py-2.5 text-xs font-bold text-slate-950 shadow-[0_0_20px_rgba(34,211,238,0.22)] transition hover:brightness-110"
                >
                  <Plus className="h-4 w-4" />
                  <span>
                    {pinnedActions.includes(selectedMotion.id)
                      ? `切换到工作台「${selectedMotion.labelZh}」动作`
                      : `将「${selectedMotion.labelZh}」加入工作台动作栏`}
                  </span>
                </button>
              )}
            </div>
          </div>
        ) : (
          /* Tab 2: Upload Custom .glb / .bvh */
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-6">
              <input
                ref={uploadInputRef}
                type="file"
                accept=".glb,.gltf,.bvh"
                className="hidden"
                onChange={(e) => {
                  void handlePickUploadFile(e.target.files?.[0])
                  e.target.value = ''
                }}
              />

              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                className="flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-indigo-400/50 bg-[#0B0E14] px-4 py-6 text-center transition hover:border-indigo-400 hover:bg-indigo-950/20"
              >
                <Upload className="h-6 w-6 text-indigo-300" />
                <div className="text-xs font-semibold text-white">
                  {uploadFileObj
                    ? `已选文件：${uploadFileObj.name}`
                    : '选择本地 .glb / .bvh 3D 骨骼动作文件'}
                </div>
                <p className="text-[11px] text-slate-400">
                  支持 Quaternius、KayKit、Blender 导出无压缩 .glb，以及 Mixamo / 动捕标准 .bvh（≤25MB）
                </p>
              </button>

              {uploadError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200">
                  {uploadError}
                </div>
              )}

              {uploadClips.length > 0 && (
                <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0B0E14] p-4">
                  {uploadClips.length > 1 && (
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-300">
                        选择文件内的动画片段（共 {uploadClips.length} 个）
                      </label>
                      <select
                        value={uploadClipIdx}
                        onChange={(e) => {
                          const idx = Number(e.target.value)
                          setUploadClipIdx(idx)
                          if (uploadClips[idx]) setUploadLabel(uploadClips[idx].name.slice(0, 18))
                        }}
                        className="w-full rounded-lg border border-slate-700 bg-[#111622] px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                      >
                        {uploadClips.map((c, idx) => (
                          <option key={`${c.name}_${idx}`} value={idx}>
                            {c.name} ({c.durationSec.toFixed(2)}s)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="custom-motion-label" className="text-[11px] font-semibold text-slate-300">
                        工作台显示名称
                      </label>
                      <input
                        id="custom-motion-label"
                        type="text"
                        value={uploadLabel}
                        onChange={(e) => setUploadLabel(e.target.value)}
                        placeholder="如：跳劈 / 射箭 / 庆祝"
                        className="w-full rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="custom-motion-fps" className="text-[11px] font-semibold text-slate-300">
                        推荐播放帧率 (FPS)
                      </label>
                      <input
                        id="custom-motion-fps"
                        type="number"
                        min={4}
                        max={24}
                        value={uploadFps}
                        onChange={(e) => setUploadFps(Number(e.target.value) || 10)}
                        className="w-full rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 font-mono text-xs text-white focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="text-[11px] font-semibold text-slate-300">动作播放模式</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'loop', title: '无缝循环', sub: '走/跑/待机' },
                          { id: 'oneshot_return', title: '单次归位', sub: '攻击/施法/翻滚' },
                          { id: 'oneshot_hold', title: '单次定格', sub: '战败倒地' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setUploadLoopMode(opt.id)}
                          className={`cursor-pointer rounded-lg border p-2 text-left transition ${
                            uploadLoopMode === opt.id
                              ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                              : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <div className="text-[11px] font-semibold">{opt.title}</div>
                          <div className="text-[9px] text-slate-400">{opt.sub}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-300">起始朝向校准</span>
                      <span className="text-[10px] text-slate-500">右侧选 E 时木偶应面向右侧</span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {[0, 90, 180, -90].map((deg) => (
                        <button
                          key={deg}
                          type="button"
                          onClick={() => setUploadYaw(deg)}
                          className={`cursor-pointer rounded-lg border py-1 font-mono text-xs transition ${
                            uploadYaw === deg
                              ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                              : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-white'
                          }`}
                        >
                          {deg > 0 ? `+${deg}°` : `${deg}°`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-800 bg-[#111622] px-3 py-2 text-[11px] text-slate-200">
                    <span>保留离地腾空高度（跳跃 / 浮空动作勾选）</span>
                    <input
                      type="checkbox"
                      checked={uploadPreserveArc}
                      onChange={(e) => setUploadPreserveArc(e.target.checked)}
                      className="h-3.5 w-3.5 accent-cyan-400"
                    />
                  </label>

                  <div className="space-y-1">
                    <label htmlFor="custom-motion-hint" className="text-[11px] font-semibold text-slate-300">
                      动作意图补充（可选，中/英文）
                    </label>
                    <input
                      id="custom-motion-hint"
                      type="text"
                      value={uploadPromptHint}
                      onChange={(e) => setUploadPromptHint(e.target.value)}
                      placeholder="例如：overhead greatsword slam with heavy wind-up"
                      className="w-full rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <p className="rounded-xl border border-slate-800 bg-[#0B0E14] px-3 py-2 text-[10px] leading-relaxed text-slate-400">
                合规提示：您自行上传的商业或第三方 `.glb / .bvh` 仅保存在本地 `library/motions/` 持久目录供本机生成，不会被打包进开源分发包。
              </p>
            </div>

            <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800 bg-[#0B0E14] p-4 lg:col-span-6">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">上传前 3D 木偶实时检视</span>
                  <div className="flex gap-1">
                    {(['S', 'SE', 'E', 'NE', 'N'] as Direction8[]).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setPreviewDir(d)}
                        className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${
                          previewDir === d
                            ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                            : 'border-slate-800 bg-slate-900 text-slate-400'
                        }`}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>

                {activeUploadClip ? (
                  <Suspense
                    fallback={
                      <div className="flex h-[240px] items-center justify-center rounded-xl border border-slate-800 bg-slate-950/60 text-xs text-slate-400">
                        <Loader2 className="mr-2 h-4 w-4 animate-spin text-cyan-400" />
                        正在加载 3D 预览…
                      </div>
                    }
                  >
                    <Puppet3DCanvas
                      clip={activeUploadClip}
                      direction={previewDir}
                      perspective={perspective}
                      renderStyle={activeRenderStyle}
                      yawOffsetDeg={uploadYaw}
                      loopMode={uploadLoopMode}
                      playing={true}
                      speed={1}
                      autoTurntable={false}
                    />
                  </Suspense>
                ) : (
                  <div className="flex h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 text-center text-xs text-slate-500">
                    <Film className="mb-2 h-8 w-8 text-slate-600" />
                    <p>先在左侧选择一个 `.glb` 或 `.bvh` 文件</p>
                    <p className="mt-1 text-[11px] text-slate-600">
                      浏览器本地即时解析，无需等待上传即可先看 3D 木偶效果
                    </p>
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={!activeUploadClip || !uploadLabel.trim() || uploading || demoMode}
                onClick={() => void handleSubmitUpload()}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-400 to-cyan-400 py-2.5 text-xs font-bold text-slate-950 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {uploading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>正在保存并注册到动作库...</span>
                  </>
                ) : (
                  <>
                    <Plus className="h-4 w-4" />
                    <span>导入此动作并加入工作台</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
