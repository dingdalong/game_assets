import { useEffect, useState } from 'react'
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Download,
  Link2,
  Loader2,
  MessageSquarePlus,
  Palette,
  RefreshCw,
  Ruler,
  Sparkles,
  Trash2,
  Users,
  Wand2,
} from 'lucide-react'
import {
  CHARACTER_EXPRESSION_PRESETS,
  CHARACTER_PALETTE_SWAP_PRESETS,
  estimateImageUnitUsd,
  formatUsdApprox,
  type CharacterVariantKind,
  type ChromaKeyColor,
  type GeminiImageSize,
  type MasterEntryAuditReport,
  type PixelProcessConfig,
  type StylePack,
} from '@shared/types'
import type {
  CharacterPortraitView,
  CharacterSummary,
  CharacterVariantView,
} from '@shared/character'
import type { JobRecord } from '@shared/jobs'
import { hasNativeTransparentBorder, type PixelBuffer } from '@shared/pixelCore'
import { PixelCanvas } from '@/components/PixelCanvas'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from '@/components/CanvasMarkupMaskOverlay'
import { adaptMasterEntryAudit, AuditBanner } from '@/components/AuditBanner'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'

export interface MasterStepProps {
  characterId: string | null
  characterName: string
  rawMasterUrl: string | null
  rawMasterBuf: PixelBuffer | null
  processedMaster: PixelBuffer | null
  processConfig: PixelProcessConfig
  chromaHex: ChromaKeyColor
  imageSize: GeminiImageSize
  heightScale: number
  canonicalBodyPx: number
  standardBodyPx: number
  isHdSmooth: boolean
  demoMode: boolean
  boundStylePack: StylePack | null
  peerCharacters: readonly CharacterSummary[]
  masterEntryAudit: MasterEntryAuditReport | null
  isAuditRunning: boolean
  onRunAudit: () => void | Promise<void>
  editJob: JobRecord | null
  masterJob: JobRecord | null
  variantJob: JobRecord | null
  onEditMaster: (
    instruction: string,
    overlay?: { maskDataUrl?: string | null; markupDataUrl?: string | null }
  ) => void | Promise<void>
  variants: readonly CharacterVariantView[]
  onGenerateVariant: (params: {
    kind: CharacterVariantKind
    label: string
    prompt: string
  }) => void | Promise<void>
  onDeleteVariant: (variantId: string) => void | Promise<void>
  onForkVariant: (variantId: string) => void | Promise<void>
  masterVersions: readonly VersionPanelEntry[]
  activeMasterVersionId?: string | null
  primaryPortrait?: CharacterPortraitView | null
  onActivateVersion: (versionId: string) => void | Promise<void>
  onToggleStarVersion: (versionId: string, starred: boolean) => void | Promise<void>
  onDeleteVersion: (versionId: string) => void | Promise<void>
  onGoToRefine: () => void
  onEnterMotionWorkshop?: () => void
}

export function MasterStep({
  characterId,
  characterName,
  rawMasterUrl,
  rawMasterBuf,
  processedMaster,
  processConfig,
  chromaHex,
  imageSize,
  heightScale,
  canonicalBodyPx,
  standardBodyPx,
  isHdSmooth,
  demoMode,
  boundStylePack,
  peerCharacters,
  masterEntryAudit,
  isAuditRunning,
  onRunAudit,
  editJob,
  masterJob,
  variantJob,
  onEditMaster,
  variants,
  onGenerateVariant,
  onDeleteVariant,
  onForkVariant,
  masterVersions,
  activeMasterVersionId,
  primaryPortrait,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onGoToRefine,
  onEnterMotionWorkshop,
}: MasterStepProps) {
  const [viewMode, setViewMode] = useState<'post' | 'raw'>('post')
  const [layoutMode, setLayoutMode] = useState<'single' | 'lineup'>('single')
  const [previewZoom, setPreviewZoom] = useState<'actual' | 'fit'>(() =>
    isHdSmooth ? 'actual' : 'fit'
  )
  const [showRuler, setShowRuler] = useState(true)
  const [editPrompt, setEditPrompt] = useState('')
  const [overlayOpen, setOverlayOpen] = useState(false)
  const [overlayPayload, setOverlayPayload] = useState<CanvasOverlayExport | null>(null)
  const [variantsOpen, setVariantsOpen] = useState(false)
  const [variantTab, setVariantTab] = useState<CharacterVariantKind>('expression')
  const [variantLabelInput, setVariantLabelInput] = useState('')
  const [variantPromptInput, setVariantPromptInput] = useState('')

  useEffect(() => {
    setPreviewZoom(isHdSmooth ? 'actual' : 'fit')
  }, [isHdSmooth])

  const hasMaster = Boolean(processedMaster || rawMasterUrl)
  const isMasterJobRunning =
    masterJob?.state === 'running' ||
    editJob?.state === 'running' ||
    variantJob?.state === 'running'
  const singleCostLabel = formatUsdApprox(estimateImageUnitUsd(imageSize))
  const rawHasAlpha = Boolean(rawMasterBuf && hasNativeTransparentBorder(rawMasterBuf))
  const deviceDpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const renderedSize = processedMaster?.width || processConfig.targetSize
  const previewDisplaySize =
    previewZoom === 'actual' ? Math.max(24, Math.min(360, renderedSize / deviceDpr)) : 288

  const lineupPeers: { id: string; name: string; imageUrl: string }[] = []
  if (boundStylePack?.benchmarks.neutral_char?.imageUrl) {
    lineupPeers.push({
      id: '__style_neutral__',
      name: '风格中立标杆',
      imageUrl: boundStylePack.benchmarks.neutral_char.imageUrl,
    })
  }
  for (const p of peerCharacters) {
    if (p.id === characterId) continue
    const url = p.masterUrl || p.previewUrl
    if (url) {
      lineupPeers.push({ id: p.id, name: p.name, imageUrl: url })
      if (lineupPeers.length >= 4) break
    }
  }

  const handleSubmitEdit = async () => {
    if (!editPrompt.trim() || isMasterJobRunning || demoMode) return
    const cmd = editPrompt.trim()
    const payload = overlayOpen && overlayPayload?.hasDrawing ? overlayPayload : null
    setEditPrompt('')
    setOverlayOpen(false)
    setOverlayPayload(null)
    await onEditMaster(
      cmd,
      payload ? { maskDataUrl: payload.maskDataUrl, markupDataUrl: payload.markupDataUrl } : undefined
    )
  }

  return (
    <div className="space-y-4">
      {/* Main Master Stage Card */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-white">
                正面定妆预览{characterName ? ` · ${characterName}` : ''}
              </h2>
              <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
                {viewMode === 'raw'
                  ? `AI 原图${rawMasterBuf ? ` ${rawMasterBuf.width}×${rawMasterBuf.height}` : ''}`
                  : `后期 ${processConfig.targetSize}px`}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              所有 8 向锚点与动作都以此正面形象为基准，后期设置请从右侧「后期」页调整
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {hasMaster && lineupPeers.length > 0 && (
              <div className="inline-flex rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                <button
                  type="button"
                  aria-pressed={layoutMode === 'single'}
                  onClick={() => setLayoutMode('single')}
                  className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                    layoutMode === 'single'
                      ? 'bg-cyan-500/18 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  单人
                </button>
                <button
                  type="button"
                  aria-pressed={layoutMode === 'lineup'}
                  onClick={() => setLayoutMode('lineup')}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-medium ${
                    layoutMode === 'lineup'
                      ? 'bg-amber-500/20 text-amber-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Users className="h-3 w-3" aria-hidden="true" />
                  <span>合影 ({lineupPeers.length + 1})</span>
                </button>
              </div>
            )}

            {!demoMode && masterVersions.length > 0 && (
              <VersionQuickPopover
                entries={masterVersions}
                activeVersionId={activeMasterVersionId}
                triggerLabel="定妆版本"
                panelTitle="正面定妆版本"
                showQuickCompare
                quickCompareLabel="切上一版"
                disabled={isMasterJobRunning}
                onActivate={(e) => onActivateVersion(e.id)}
                onToggleStar={(e, s) => onToggleStarVersion(e.id, s)}
                onDelete={(e) => onDeleteVersion(e.id)}
              />
            )}

            {hasMaster && (
              <button
                type="button"
                onClick={onGoToRefine}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-400/45 bg-amber-500/12 px-2.5 py-1 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/22"
              >
                <Ruler className="h-3.5 w-3.5" aria-hidden="true" />
                <span>去精修</span>
              </button>
            )}

            {hasMaster && onEnterMotionWorkshop && (
              <button
                type="button"
                onClick={onEnterMotionWorkshop}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-indigo-400 px-2.5 py-1 text-xs font-semibold text-slate-950 transition-colors hover:bg-indigo-300"
              >
                <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
                <span>进入动作工坊</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {!hasMaster && primaryPortrait && (
          <div className="mb-3 flex items-center gap-2.5 rounded-lg border border-emerald-500/35 bg-emerald-950/20 px-3 py-2 text-xs text-emerald-100">
            <img
              src={primaryPortrait.imageUrl}
              alt={primaryPortrait.label}
              className="size-9 shrink-0 rounded border border-emerald-500/40 object-contain pixel-checker-sm"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1 font-semibold text-emerald-200">
                <Link2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span>双向身份锚点就绪：将自动参考立绘「{primaryPortrait.label}」</span>
              </div>
              <p className="text-[11px] text-emerald-200/80">
                点击右侧「生成正面定妆图」时会自动把立绘喂给 AI，保证定妆小人与立绘是同一个角色！
              </p>
            </div>
          </div>
        )}

        {/* Canvas Viewport */}
        <div className="relative flex min-h-[320px] items-center justify-center rounded-lg border border-slate-800 pixel-checker p-5">
          {isMasterJobRunning && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-lg bg-slate-950/75 backdrop-blur-[1px]">
              <Loader2 className="h-6 w-6 animate-spin text-cyan-400" aria-hidden="true" />
              <span className="text-xs font-medium text-cyan-200">
                {masterJob?.state === 'running'
                  ? '正在生成正面定妆图…'
                  : editJob?.state === 'running'
                    ? '正在局部修改定妆图…'
                    : '正在生成表情 / 换色差分…'}
              </span>
            </div>
          )}

          {hasMaster && layoutMode === 'lineup' && lineupPeers.length > 0 ? (
            <div className="flex w-full flex-col items-center gap-3">
              <div className="relative flex w-full items-end justify-center gap-5 overflow-x-auto px-4 pt-6 pb-6">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-6 border-b border-dashed border-cyan-400/50"
                />
                <div className="flex shrink-0 flex-col items-center">
                  {rawMasterUrl && (
                    <img
                      src={rawMasterUrl}
                      alt={characterName || '当前角色'}
                      className={`h-44 w-44 object-contain ${!isHdSmooth ? 'pixel-crisp' : ''}`}
                    />
                  )}
                  <span className="mt-1.5 rounded border border-cyan-400/50 bg-cyan-950/85 px-2 py-0.5 text-[11px] font-semibold text-cyan-200">
                    {characterName || '当前角色'}
                  </span>
                </div>
                {lineupPeers.map((peer) => (
                  <div key={peer.id} className="flex shrink-0 flex-col items-center">
                    <img
                      src={peer.imageUrl}
                      alt={peer.name}
                      className={`h-44 w-44 object-contain ${!isHdSmooth ? 'pixel-crisp' : ''}`}
                    />
                    <span className="mt-1.5 max-w-[120px] truncate rounded border border-slate-700 bg-slate-950/85 px-2 py-0.5 text-[11px] text-slate-300">
                      {peer.name}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-400">
                同屏排队合影（$0）：核对头身比例、描边粗细与画风一致性
              </p>
            </div>
          ) : hasMaster ? (
            <div className="flex flex-col items-center gap-3">
              {viewMode === 'post' && processedMaster ? (
                <PixelCanvas
                  buffer={processedMaster}
                  displaySize={previewDisplaySize}
                  showGrid={!isHdSmooth && processedMaster.width <= 48}
                  showBaseline
                  footMarginPx={processConfig.footMarginPx}
                  smooth={isHdSmooth}
                  rulerOverlay={
                    showRuler
                      ? {
                          targetBodyPx: canonicalBodyPx,
                          standardBodyPx,
                          label: `${heightScale.toFixed(2)}H`,
                        }
                      : null
                  }
                  className="rounded-lg border border-white/10 shadow-xl"
                />
              ) : (
                rawMasterUrl && (
                  <img
                    src={rawMasterUrl}
                    alt="AI 原始定妆图"
                    className={`max-h-[288px] w-auto rounded-lg border border-white/10 object-contain shadow-xl ${
                      isHdSmooth ? '' : 'pixel-crisp'
                    }`}
                  />
                )
              )}

              {/* View Controls Strip (no processConfig editing here — lives solely in Post tab!) */}
              <div className="flex flex-wrap items-center justify-center gap-2 rounded-lg border border-slate-800 bg-[#0D111A]/90 px-3 py-1.5 text-[11px]">
                <div className="inline-flex rounded border border-slate-800 bg-[#111622] p-0.5">
                  <button
                    type="button"
                    aria-pressed={viewMode === 'post'}
                    onClick={() => setViewMode('post')}
                    className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                      viewMode === 'post'
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    后期图 ({processConfig.targetSize}px)
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === 'raw'}
                    onClick={() => setViewMode('raw')}
                    className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                      viewMode === 'raw'
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    AI 原图
                  </button>
                </div>

                {viewMode === 'post' && (
                  <>
                    <div className="inline-flex rounded border border-slate-800 bg-[#111622] p-0.5 text-[10px]">
                      <button
                        type="button"
                        aria-pressed={previewZoom === 'actual'}
                        onClick={() => setPreviewZoom('actual')}
                        className={`cursor-pointer rounded px-1.5 py-0.5 ${
                          previewZoom === 'actual'
                            ? 'bg-emerald-500/20 text-emerald-200'
                            : 'text-slate-400'
                        }`}
                      >
                        1:1 实寸
                      </button>
                      <button
                        type="button"
                        aria-pressed={previewZoom === 'fit'}
                        onClick={() => setPreviewZoom('fit')}
                        className={`cursor-pointer rounded px-1.5 py-0.5 ${
                          previewZoom === 'fit'
                            ? 'bg-emerald-500/20 text-emerald-200'
                            : 'text-slate-400'
                        }`}
                      >
                        {isHdSmooth ? '适应框' : '整数放大'}
                      </button>
                    </div>

                    <button
                      type="button"
                      aria-pressed={showRuler}
                      onClick={() => setShowRuler((v) => !v)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium ${
                        showRuler
                          ? 'border-amber-400/60 bg-amber-500/18 text-amber-200'
                          : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Ruler className="h-3 w-3" aria-hidden="true" />
                      <span>身高标尺</span>
                    </button>
                  </>
                )}

                <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                  {rawHasAlpha ? '原生透明底' : `纯色幕 ${chromaHex}`} · 净高 {canonicalBodyPx}px
                </span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-[#0D111A]">
                <Sparkles className="h-5 w-5 text-cyan-400/75" aria-hidden="true" />
              </div>
              <p className="text-sm font-medium text-slate-200">尚未生成正面定妆图</p>
              <p className="max-w-xs text-xs text-slate-400">
                在右侧「参数」页填写角色描述与设定后点击「生成正面定妆 (S)」。
              </p>
            </div>
          )}
        </div>

        {/* Master Entry Audit Banner (shared `AuditBanner`) */}
        {hasMaster && (
          <div className="mt-3">
            <AuditBanner
              report={masterEntryAudit ? adaptMasterEntryAudit(masterEntryAudit) : null}
              title="定妆入口体检"
              emptyText={
                demoMode
                  ? '免费检查边缘裁切与脚底留白 ($0)'
                  : '暗底检查透明边缘白边、构图与下游 8 向可行性'
              }
              onReaudit={onRunAudit}
              reauditLabel={masterEntryAudit ? '重新体检' : '入口体检'}
              isReauditRunning={isAuditRunning}
              reauditCostUsd={demoMode ? 0 : 0.001}
              demoMode={demoMode}
              onApplySuggestedPrompt={
                !demoMode ? (prompt) => setEditPrompt(prompt) : undefined
              }
              applySuggestedPromptLabel="填入下方修改框"
            />
          </div>
        )}

        {/* Inline Mask / Markup Edit Bar */}
        {rawMasterUrl && (
          <div className="mt-3 space-y-2.5 border-t border-slate-800/80 pt-3">
            {demoMode ? (
              <p className="text-[11px] text-slate-400">
                演示模式：配置 API Key 后可在此直接输入修改指令或涂抹硬遮罩局部改图。
              </p>
            ) : (
              <>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <MessageSquarePlus
                      className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      aria-label="定妆局部修改指令"
                      value={editPrompt}
                      disabled={isMasterJobRunning}
                      onChange={(e) => setEditPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          void handleSubmitEdit()
                        }
                      }}
                      placeholder="输入修改指令，如“把披风改成墨绿色、增加金色头冠”…"
                      className="w-full rounded-lg border border-slate-700/80 bg-[#0D111A] py-2 pr-3 pl-9 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none disabled:opacity-60"
                    />
                  </div>
                  <button
                    type="button"
                    aria-pressed={overlayOpen}
                    onClick={() => setOverlayOpen((v) => !v)}
                    className={`inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                      overlayOpen
                        ? 'border-rose-400/60 bg-rose-500/18 text-rose-100'
                        : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:border-cyan-400/50'
                    }`}
                  >
                    <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {overlayOpen
                        ? overlayPayload?.hasDrawing
                          ? overlayPayload.mode === 'mask'
                            ? '已涂硬遮罩'
                            : '已红笔圈选'
                          : '收起画板'
                        : '涂鸦/硬遮罩'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isMasterJobRunning || !editPrompt.trim()}
                    onClick={() => void handleSubmitEdit()}
                    className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-3.5 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="tabular-nums">局部微调 ({singleCostLabel})</span>
                  </button>
                </div>

                {overlayOpen && (
                  <CanvasMarkupMaskOverlay
                    imageUrl={rawMasterUrl}
                    allowedModes={['mask', 'markup']}
                    initialMode="mask"
                    pixelCrisp={!isHdSmooth}
                    maxHeightClass="max-h-[280px]"
                    onChange={setOverlayPayload}
                  />
                )}
              </>
            )}
          </div>
        )}

        {/* Collapsible Facial Expressions & Faction Palette Swaps */}
        {rawMasterUrl && (
          <div className="mt-3 rounded-lg border border-slate-800/90 bg-[#0D111A]">
            <button
              type="button"
              aria-expanded={variantsOpen}
              onClick={() => setVariantsOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-900/70"
            >
              <span className="inline-flex items-center gap-2">
                <Palette className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                <span>立绘表情差分 & 阵营换色换皮</span>
                {variants.length > 0 && (
                  <span className="rounded bg-amber-500/18 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                    {variants.length}
                  </span>
                )}
              </span>
              {variantsOpen ? (
                <ChevronUp className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              )}
            </button>

            {variantsOpen && (
              <div className="space-y-3 border-t border-slate-800/80 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]">
                    <button
                      type="button"
                      aria-pressed={variantTab === 'expression'}
                      onClick={() => setVariantTab('expression')}
                      className={`cursor-pointer rounded px-2.5 py-1 font-medium ${
                        variantTab === 'expression'
                          ? 'bg-amber-500/20 text-amber-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      表情差分（锁身体）
                    </button>
                    <button
                      type="button"
                      aria-pressed={variantTab === 'palette_swap'}
                      onClick={() => setVariantTab('palette_swap')}
                      className={`cursor-pointer rounded px-2.5 py-1 font-medium ${
                        variantTab === 'palette_swap'
                          ? 'bg-violet-500/20 text-violet-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      阵营换色换皮
                    </button>
                  </div>
                  {demoMode && (
                    <span className="text-[10px] text-amber-300/85">
                      演示模式：配置 API Key 后可生成差分
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(variantTab === 'expression'
                    ? CHARACTER_EXPRESSION_PRESETS
                    : CHARACTER_PALETTE_SWAP_PRESETS
                  ).map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={isMasterJobRunning || demoMode}
                      onClick={() => {
                        setVariantLabelInput(preset.label)
                        setVariantPromptInput(preset.prompt)
                        void onGenerateVariant({
                          kind: preset.kind,
                          label: preset.label,
                          prompt: preset.prompt,
                        })
                      }}
                      className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
                        variantTab === 'expression'
                          ? 'border-amber-500/35 bg-amber-500/10 text-amber-100 hover:bg-amber-500/22'
                          : 'border-violet-500/35 bg-violet-500/10 text-violet-100 hover:bg-violet-500/22'
                      }`}
                    >
                      + {preset.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    aria-label="自定义差分名称"
                    value={variantLabelInput}
                    onChange={(e) => setVariantLabelInput(e.target.value)}
                    placeholder={variantTab === 'expression' ? '名称（如：冷笑）' : '名称（如：沙漠金）'}
                    disabled={isMasterJobRunning || demoMode}
                    className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 focus:border-amber-400 focus:outline-none sm:w-28"
                  />
                  <input
                    type="text"
                    aria-label="自定义差分描述"
                    value={variantPromptInput}
                    onChange={(e) => setVariantPromptInput(e.target.value)}
                    placeholder="输入自定义表情或阵营配色描述…"
                    disabled={isMasterJobRunning || demoMode}
                    className="flex-1 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={isMasterJobRunning || demoMode || !variantPromptInput.trim()}
                    onClick={() =>
                      void onGenerateVariant({
                        kind: variantTab,
                        label:
                          variantLabelInput.trim() ||
                          (variantTab === 'expression' ? '自定义表情' : '自定义换皮'),
                        prompt: variantPromptInput.trim(),
                      })
                    }
                    className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>生成 ({singleCostLabel})</span>
                  </button>
                </div>

                {variants.length > 0 && (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                    {variants.map((v) => (
                      <div
                        key={v.id}
                        className="flex flex-col gap-1.5 rounded-lg border border-slate-800 bg-[#111622] p-2"
                      >
                        <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded border border-slate-800/80 pixel-checker p-1">
                          <img
                            src={v.imageUrl}
                            alt={v.label}
                            className={`max-h-full max-w-full object-contain ${
                              !isHdSmooth ? 'pixel-crisp' : ''
                            }`}
                          />
                          <span
                            className={`absolute top-1 left-1 rounded px-1 py-0.5 text-[9px] font-semibold ${
                              v.kind === 'palette_swap'
                                ? 'bg-violet-500/85 text-white'
                                : 'bg-amber-500/85 text-slate-950'
                            }`}
                          >
                            {v.kind === 'palette_swap' ? '换皮' : '表情'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-[11px] font-medium text-slate-200">
                            {v.label}
                          </span>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <a
                              href={v.imageUrl}
                              download={`${characterId || 'char'}_${v.id}.png`}
                              title="下载差分 PNG"
                              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-200"
                            >
                              <Download className="h-3 w-3" aria-hidden="true" />
                            </a>
                            {!demoMode && (
                              <button
                                type="button"
                                aria-label={`删除差分 ${v.label}`}
                                onClick={() => void onDeleteVariant(v.id)}
                                className="cursor-pointer rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                        {v.kind === 'palette_swap' && !demoMode && (
                          <button
                            type="button"
                            disabled={isMasterJobRunning}
                            onClick={() => void onForkVariant(v.id)}
                            className="w-full cursor-pointer rounded border border-violet-500/40 bg-violet-500/12 px-2 py-1 text-[10px] font-medium text-violet-100 hover:bg-violet-500/25 disabled:opacity-45"
                          >
                            派生为独立新角色 →
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
