import { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Download,
  Eye,
  EyeOff,
  History,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  estimateImageUnitUsd,
  SCENE_LAYER_ROLE_LABELS_ZH,
  type GeminiImageSize,
  type RelightMoodId,
  type SceneAuditAutoAction,
  type SceneLayerAsset,
  type SceneRecord,
} from '@shared/types'
import { adaptSceneLayersAudit, AuditBanner, type RelightAuditReport } from '@/components/AuditBanner'
import { GenerateButton } from '@/components/GenerateButton'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
import { Button } from '@/components/ui/button'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { cn } from '@/lib/utils'
import { DecomposeProgressBar } from '../components/DecomposeProgressBar'
import { ParallaxLayersPreview } from '../components/ParallaxLayersPreview'
import { RelightStatusPanel } from '../components/RelightStatusPanel'
import { triggerUrlDownload } from '../sceneHelpers'

export interface LayersStepProps {
  scene: SceneRecord
  isPixelStyle: boolean
  imageSize: GeminiImageSize
  apiKeyMissing: boolean
  allowSceneRelight: boolean
  relightMood: RelightMoodId
  onRelightMoodChange: (mood: RelightMoodId) => void
  lanternOn: boolean
  onLanternChange: (next: boolean) => void
  decomposeCount: number | 'auto'
  onDecomposeCountChange: (count: number | 'auto') => void
  decomposeJob: JobRecord | null
  latestDecomposeJob: JobRecord | null
  resplitJobByLayerId: Readonly<Record<string, JobRecord>>
  relightJob: JobRecord | null
  latestRelightJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  layerVersionsById: Readonly<Record<string, readonly VersionPanelEntry[]>>
  activeLayerVersionIdById: Readonly<Record<string, string | undefined>>
  layersBatchCount: number
  persistedRelightAudit?: RelightAuditReport | null
  relightLayerUrls?: Readonly<Record<string, string>>
  relightLayerPreviews?: readonly {
    layerId: string
    label: string
    moodLabel?: string
    imageUrl?: string
    normalUrl?: string
  }[]
  submitting: boolean
  recomputingAudit: boolean
  retryingJobId: string | null
  active: boolean
  onDecomposeLayers: (layerCount: number | 'auto') => Promise<void>
  onResplitLayer: (layerId: string, userInstruction?: string) => Promise<void>
  onRecomputeAudit: (options: { applyOpticalAnchoring?: boolean; runVisionAudit?: boolean }) => Promise<void>
  onTriggerRelight: (params?: {
    mood?: RelightMoodId | 'pbr'
    imageSize?: GeminiImageSize
    layerIds?: string[]
    includeMaster?: boolean
  }) => Promise<void>
  onUpdateLayer: (layerId: string, patch: Partial<SceneLayerAsset>) => void
  onMoveLayerOrder: (layerId: string, delta: -1 | 1) => void
  onActivateVersion: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion: (entry: VersionPanelEntry, starred: boolean) => Promise<void>
  onDeleteVersion: (entry: VersionPanelEntry) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onRetryJob: (jobId: string) => Promise<void>
  onOpenVersionsTab: () => void
  onOpenStyleLab?: () => void
}

export function LayersStep({
  scene,
  isPixelStyle,
  imageSize,
  apiKeyMissing,
  allowSceneRelight,
  relightMood,
  onRelightMoodChange,
  lanternOn,
  onLanternChange,
  decomposeCount,
  onDecomposeCountChange,
  decomposeJob,
  latestDecomposeJob,
  resplitJobByLayerId,
  relightJob,
  latestRelightJob,
  activeJobs,
  layerVersionsById,
  activeLayerVersionIdById,
  layersBatchCount,
  persistedRelightAudit = null,
  relightLayerUrls,
  relightLayerPreviews = [],
  submitting,
  recomputingAudit,
  retryingJobId,
  active,
  onDecomposeLayers,
  onResplitLayer,
  onRecomputeAudit,
  onTriggerRelight,
  onUpdateLayer,
  onMoveLayerOrder,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onCancelJob,
  onRetryJob,
  onOpenVersionsTab,
  onOpenStyleLab,
}: LayersStepProps) {
  const [soloLayerId, setSoloLayerId] = useState<string | null>(null)
  const [regenLayerId, setRegenLayerId] = useState<string | null>(null)
  const [regenInstruction, setRegenInstruction] = useState('')

  const { estimateImage, estimateText } = useStudioPricing()
  const unitCost = estimateImage(imageSize, 'scene_decompose')
  const estimatedLayerCount = decomposeCount === 'auto' ? 4 : decomposeCount
  const decomposeCostUsd = Number(
    (
      unitCost * estimatedLayerCount +
      estimateText('scene_plan', { imageCount: 1, expectedOutputTokens: 1200 }) +
      estimateText('scene_audit', { imageCount: estimatedLayerCount, expectedOutputTokens: 900 })
    ).toFixed(4)
  )

  const layersLock = scene.id ? [`scene:${scene.id}/layers`] : undefined

  const layerOverlapWarningMap = useMemo(() => {
    const map: Record<string, { ratio: number; peerLabel: string }> = {}
    const pairs = scene.lastAudit?.pixelMetrics?.overlapPairs || []
    for (const p of pairs) {
      const prevA = map[p.layerAId]
      if (!prevA || p.overlapRatio > prevA.ratio) {
        map[p.layerAId] = { ratio: p.overlapRatio, peerLabel: p.layerBLabel }
      }
      const prevB = map[p.layerBId]
      if (!prevB || p.overlapRatio > prevB.ratio) {
        map[p.layerBId] = { ratio: p.overlapRatio, peerLabel: p.layerALabel }
      }
    }
    return map
  }, [scene.lastAudit?.pixelMetrics?.overlapPairs])

  const nonTransparentSet = useMemo(
    () => new Set(scene.lastAudit?.pixelMetrics?.nonTransparentLayerIds || []),
    [scene.lastAudit?.pixelMetrics?.nonTransparentLayerIds]
  )

  const missingPlannedLayers = useMemo(() => {
    const planned = scene.decompositionPlan?.layers || []
    if (planned.length === 0) return []
    const existingIds = new Set(scene.layers.map((l) => l.id))
    return planned.filter((p) => !existingIds.has(p.id))
  }, [scene.decompositionPlan, scene.layers])

  const unifiedLayersAudit = useMemo(() => {
    if (!scene.lastAudit) return null
    return adaptSceneLayersAudit(
      scene.lastAudit,
      apiKeyMissing
        ? undefined
        : (act: SceneAuditAutoAction) => {
            void onResplitLayer(act.layerId, act.instruction)
          }
    )
  }, [scene.lastAudit, apiKeyMissing, onResplitLayer])

  const trackedDecomposeJob = decomposeJob ?? latestDecomposeJob

  return (
    <div className="space-y-4 p-4">
      {/* Top Decomposition Command Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Layers className="size-4 text-emerald-300" aria-hidden="true" />
            <h1 className="text-sm font-semibold text-white">
              2.5D 互斥多图层拆解 & 重光照
            </h1>
            {layersBatchCount > 1 && (
              <button
                type="button"
                onClick={onOpenVersionsTab}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-indigo-400/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-200 hover:bg-indigo-500/25"
              >
                <History className="size-2.5" aria-hidden="true" />
                <span>{layersBatchCount} 个拆层批次可无损回退</span>
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-400">
            6 阶段流水线（规划 → 部件分割 → 各图层 → 语义门控 → 光学对位 → 审计）；重新拆层前自动把当前旧图层保存为历史批次。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="目标拆解层数"
            className="inline-flex items-center gap-0.5 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
          >
            {(['auto', 3, 4, 5] as Array<number | 'auto'>).map((cnt) => (
              <button
                key={String(cnt)}
                type="button"
                aria-pressed={decomposeCount === cnt}
                onClick={() => onDecomposeCountChange(cnt)}
                className={cn(
                  'cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors',
                  decomposeCount === cnt
                    ? 'bg-emerald-500/20 text-emerald-100'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                {cnt === 'auto' ? '智能 (3–5层)' : `${cnt} 层`}
              </button>
            ))}
          </div>

          <GenerateButton
            label={scene.layers.length > 0 ? '重新互斥拆图层' : '一键互斥拆图层'}
            icon={<Layers className="size-3.5" aria-hidden="true" />}
            estimatedCostUsd={decomposeCostUsd}
            apiKeyMissing={apiKeyMissing}
            job={decomposeJob}
            activeJobs={activeJobs}
            requestedLocks={layersLock}
            submitting={submitting}
            disabled={!scene.masterUrl}
            disabledReason={!scene.masterUrl ? '请先完成第 1 步场景定调图' : null}
            onClick={() => onDecomposeLayers(decomposeCount)}
            onCancel={decomposeJob ? () => onCancelJob(decomposeJob.id) : undefined}
            size="sm"
          />
        </div>
      </div>

      {/* 6-Stage Real-Time Decomposition Progress Bar */}
      {trackedDecomposeJob && (
        <DecomposeProgressBar
          job={trackedDecomposeJob}
          apiKeyMissing={apiKeyMissing}
          onCancel={onCancelJob}
          onRetry={onRetryJob}
          retrying={retryingJobId === trackedDecomposeJob.id}
        />
      )}

      {/* Unified AuditBanner (`adaptSceneLayersAudit`) + $0 Local Recompute & Optical Anchoring */}
      {(unifiedLayersAudit || scene.layers.length > 0) && (
        <AuditBanner
          report={unifiedLayersAudit}
          title="场景拆层像素重叠与回叠审计"
          emptyText="拆层后可免费计算层间重叠率、0 偏移回叠图与 5× 差异热力图。"
          onReaudit={
            scene.layers.length > 0
              ? () => onRecomputeAudit({ applyOpticalAnchoring: false })
              : undefined
          }
          reauditLabel="本地重算审计"
          reauditCostUsd={0}
          isReauditRunning={recomputingAudit}
          apiKeyMissing={apiKeyMissing}
          extraActions={
            scene.layers.length > 0 && scene.masterUrl ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={recomputingAudit}
                title="本地平滑光照/色偏场贴回定调原图，不把缺失前景印到底图上 ($0)"
                onClick={() => void onRecomputeAudit({ applyOpticalAnchoring: true })}
                className="border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
              >
                {recomputingAudit ? (
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="size-3" aria-hidden="true" />
                )}
                <span>光学锚定 ($0)</span>
              </Button>
            ) : null
          }
        />
      )}

      {/* Interactive 2.5D Parallax / Recomposite / Heatmap / PartSeg Stage */}
      <ParallaxLayersPreview
        sceneName={scene.name}
        aspectRatio={scene.aspectRatio}
        masterUrl={scene.masterUrl}
        diffHeatmapUrl={scene.diffHeatmapUrl}
        partSegUrl={scene.partSegUrl}
        layers={scene.layers}
        isPixelStyle={isPixelStyle}
        soloLayerId={soloLayerId}
        onClearSoloLayer={() => setSoloLayerId(null)}
        active={active}
      />

      {/* Layer Stack Controls */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-semibold text-white">
              拆解图层栈（{scene.layers.length} 层 · 点击缩略图单层体检）
            </h2>
            {scene.recompositedUrl && (
              <button
                type="button"
                onClick={() =>
                  triggerUrlDownload(scene.recompositedUrl!, `${scene.id}_recomposited.png`)
                }
                className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-slate-400 hover:text-cyan-200"
              >
                <Download className="size-3" aria-hidden="true" />
                <span>下载回叠图</span>
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onOpenVersionsTab}
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-indigo-300 hover:text-indigo-200"
          >
            <History className="size-3" aria-hidden="true" />
            <span>查看历史拆层批次</span>
          </button>
        </div>

        {scene.decompositionPlan?.rationale && (
          <p className="rounded-md border border-slate-800/80 bg-[#0D111A] px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-400">
            <span className="font-medium text-emerald-300">分层策略：</span>
            {scene.decompositionPlan.rationale}
          </p>
        )}

        {scene.layers.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] py-8 text-center text-xs text-slate-500">
            尚未拆解图层。点击上方「一键互斥拆图层」启动 6 阶段后台拆解任务。
          </div>
        ) : (
          <div className="space-y-2">
            {scene.layers.map((layer, layerPos) => {
              const isSolo = soloLayerId === layer.id
              const overlapWarn = layerOverlapWarningMap[layer.id]
              const isBadAlpha = nonTransparentSet.has(layer.id)
              const isRegenOpen = regenLayerId === layer.id
              const canMoveUp = !layer.isOpaque && layerPos > 1
              const canMoveDown = !layer.isOpaque && layerPos < scene.layers.length - 1
              const layerJob = resplitJobByLayerId[layer.id] ?? null
              const layerVersions = layerVersionsById[layer.id] ?? []
              const activeLayerVersionId = activeLayerVersionIdById[layer.id] ?? null
              const layerLock = scene.id ? [`scene:${scene.id}/layers/${layer.id}`] : undefined

              return (
                <div
                  key={layer.id}
                  className={cn(
                    'space-y-2 rounded-lg border p-2.5 transition-colors',
                    isSolo
                      ? 'border-cyan-400/70 bg-cyan-500/10'
                      : isBadAlpha || (overlapWarn && overlapWarn.ratio > 0.14)
                        ? 'border-amber-500/50 bg-amber-500/6'
                        : 'border-slate-800 bg-[#0D111A]'
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    {/* Solo-view Thumbnail */}
                    <button
                      type="button"
                      aria-label={`单层查看 ${layer.label}`}
                      onClick={() => setSoloLayerId(isSolo ? null : layer.id)}
                      className="relative h-12 w-16 shrink-0 cursor-pointer overflow-hidden rounded border border-slate-700 pixel-checker-sm"
                    >
                      {layer.imageUrl && (
                        <img
                          src={layer.imageUrl}
                          alt={layer.label}
                          loading="lazy"
                          className={cn('size-full object-cover', isPixelStyle && 'pixel-crisp')}
                        />
                      )}
                      {layerJob?.state === 'running' && (
                        <span className="absolute inset-0 flex items-center justify-center bg-slate-950/65">
                          <Loader2 className="size-4 animate-spin text-cyan-300" aria-hidden="true" />
                        </span>
                      )}
                    </button>

                    {/* Metadata + Parallax speed */}
                    <div className="min-w-[180px] flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                          L{layer.index}
                        </span>
                        <span className="truncate text-xs font-semibold text-slate-100">
                          {layer.label}
                        </span>
                        {layer.semanticColorHex && (
                          <span
                            title={`语义分区色 ${layer.semanticColorHex}`}
                            className="inline-block size-2.5 rounded-xs border border-white/25"
                            style={{ backgroundColor: layer.semanticColorHex }}
                          />
                        )}
                        {isBadAlpha && (
                          <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-rose-200">
                            非透明异常
                          </span>
                        )}
                        {overlapWarn && (
                          <span
                            title={`与「${overlapWarn.peerLabel}」存在 ${Math.round(overlapWarn.ratio * 100)}% 非透明像素重叠`}
                            className={cn(
                              'rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold',
                              overlapWarn.ratio > 0.14
                                ? 'bg-rose-500/20 text-rose-200'
                                : 'bg-amber-500/20 text-amber-200'
                            )}
                          >
                            重叠 {Math.round(overlapWarn.ratio * 100)}%
                          </span>
                        )}
                      </div>

                      {layer.keepObjects && layer.keepObjects.length > 0 && (
                        <div
                          title={layer.keepObjects.join(' · ')}
                          className="truncate text-[10px] text-slate-500"
                        >
                          归属：{layer.keepObjects.join('、')}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2.5 text-[10px] text-slate-400">
                        <span>{SCENE_LAYER_ROLE_LABELS_ZH[layer.role]}</span>
                        <span>
                          {layer.isOpaque
                            ? '不透明底图'
                            : `透明 ${Math.round(layer.transparentRatio * 100)}%`}
                        </span>
                        <label className="flex items-center gap-1.5">
                          <span>视差深度</span>
                          <input
                            type="range"
                            aria-label={`${layer.label} 视差速度`}
                            min={0.2}
                            max={1.6}
                            step={0.05}
                            value={layer.parallaxSpeed}
                            onChange={(e) =>
                              onUpdateLayer(layer.id, { parallaxSpeed: Number(e.target.value) })
                            }
                            className="w-16 cursor-pointer accent-emerald-400"
                          />
                          <span className="font-mono text-emerald-300 tabular-nums">
                            {layer.parallaxSpeed.toFixed(2)}x
                          </span>
                        </label>
                      </div>
                    </div>

                    {/* Row actions: Order + Occlusion + VersionQuickPopover + Resplit + Visibility + Download */}
                    <div className="flex flex-wrap items-center gap-1">
                      {!layer.isOpaque && (
                        <>
                          <button
                            type="button"
                            disabled={!canMoveUp}
                            aria-label={`将 ${layer.label} 向后移一层`}
                            title="向后一层（放更后面）"
                            onClick={() => onMoveLayerOrder(layer.id, -1)}
                            className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-25"
                          >
                            <ArrowUp className="size-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={!canMoveDown}
                            aria-label={`将 ${layer.label} 向前移一层`}
                            title="向前一层（放更前面）"
                            onClick={() => onMoveLayerOrder(layer.id, 1)}
                            className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-25"
                          >
                            <ArrowDown className="size-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-pressed={layer.inFrontOfCharacter}
                            title="开启后在角色入景试跑时盖在角色身前"
                            onClick={() =>
                              onUpdateLayer(layer.id, {
                                inFrontOfCharacter: !layer.inFrontOfCharacter,
                              })
                            }
                            className={cn(
                              'cursor-pointer rounded border px-1.5 py-0.5 text-[10px] transition-colors',
                              layer.inFrontOfCharacter
                                ? 'border-amber-400/60 bg-amber-500/18 text-amber-200'
                                : 'border-slate-700 bg-[#111622] text-slate-400 hover:text-slate-200'
                            )}
                          >
                            前景遮挡
                          </button>
                        </>
                      )}

                      {layerVersions.length > 0 && (
                        <VersionQuickPopover
                          entries={layerVersions}
                          activeVersionId={activeLayerVersionId}
                          triggerLabel="版本"
                          panelTitle={`${layer.label} 版本`}
                          compact
                          onActivate={onActivateVersion}
                          onToggleStar={onToggleStarVersion}
                          onDelete={onDeleteVersion}
                        />
                      )}

                      {!apiKeyMissing && scene.masterUrl && (
                        <button
                          type="button"
                          aria-label={`单层重拆 ${layer.label}`}
                          title="仅重拆此图层（可附微调指令，支持与其它层并行）"
                          onClick={() => {
                            setRegenLayerId(isRegenOpen ? null : layer.id)
                            setRegenInstruction('')
                          }}
                          className={cn(
                            'cursor-pointer rounded p-1 transition-colors',
                            isRegenOpen
                              ? 'bg-emerald-500/20 text-emerald-200'
                              : 'text-slate-300 hover:bg-slate-800 hover:text-emerald-200'
                          )}
                        >
                          <RefreshCw className="size-3.5" aria-hidden="true" />
                        </button>
                      )}

                      <button
                        type="button"
                        aria-label={layer.visible ? `隐藏 ${layer.label}` : `显示 ${layer.label}`}
                        onClick={() => onUpdateLayer(layer.id, { visible: !layer.visible })}
                        className="cursor-pointer rounded p-1 text-slate-300 hover:bg-slate-800"
                      >
                        {layer.visible ? (
                          <Eye className="size-3.5" aria-hidden="true" />
                        ) : (
                          <EyeOff className="size-3.5 text-slate-600" aria-hidden="true" />
                        )}
                      </button>

                      {layer.imageUrl && (
                        <button
                          type="button"
                          aria-label={`下载 ${layer.label}`}
                          onClick={() =>
                            triggerUrlDownload(layer.imageUrl!, `${scene.id}_${layer.id}.png`)
                          }
                          className="cursor-pointer rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-cyan-200"
                        >
                          <Download className="size-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Single-layer Resplit Inline Bar */}
                  {(isRegenOpen || layerJob?.state === 'running') && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2">
                      <input
                        type="text"
                        aria-label={`单层重拆 ${layer.label} 额外说明`}
                        value={regenInstruction}
                        onChange={(e) => setRegenInstruction(e.target.value)}
                        placeholder="选填微调（例：删掉重复台阶，只保留完整大树和石柱）"
                        className="min-w-[160px] flex-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[11px] text-white outline-none focus-visible:border-emerald-400"
                      />
                      <GenerateButton
                        label="单层重拆"
                        icon={<RefreshCw className="size-3" aria-hidden="true" />}
                        estimatedCostUsd={unitCost}
                        apiKeyMissing={apiKeyMissing}
                        job={layerJob}
                        activeJobs={activeJobs}
                        requestedLocks={layerLock}
                        submitting={submitting}
                        onClick={async () => {
                          const instruction = regenInstruction.trim() || undefined
                          setRegenLayerId(null)
                          setRegenInstruction('')
                          await onResplitLayer(layer.id, instruction)
                        }}
                        onCancel={layerJob ? () => onCancelJob(layerJob.id) : undefined}
                        variant="secondary"
                        size="xs"
                      />
                    </div>
                  )}
                </div>
              )
            })}

            {/* Missing planned layers from partial/quota-aborted runs */}
            {missingPlannedLayers.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/8 p-2.5">
                <div className="text-[11px] font-semibold text-amber-200">
                  待补齐的规划图层（已保本保留上方成功层，可逐张补抽）：
                </div>
                {missingPlannedLayers.map((mp) => {
                  const mpJob = resplitJobByLayerId[mp.id] ?? null
                  const mpLock = scene.id ? [`scene:${scene.id}/layers/${mp.id}`] : undefined
                  return (
                    <div
                      key={mp.id}
                      className="flex items-center justify-between gap-2 rounded border border-amber-500/25 bg-[#0D111A] px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="mr-1.5 font-mono text-[10px] text-amber-300">
                          L{mp.index}
                        </span>
                        <span className="font-medium text-slate-100">{mp.label}</span>
                      </div>
                      <GenerateButton
                        label="补抽该层"
                        icon={<RefreshCw className="size-3" aria-hidden="true" />}
                        estimatedCostUsd={unitCost}
                        apiKeyMissing={apiKeyMissing}
                        job={mpJob}
                        activeJobs={activeJobs}
                        requestedLocks={mpLock}
                        submitting={submitting}
                        onClick={() => onResplitLayer(mp.id)}
                        onCancel={mpJob ? () => onCancelJob(mpJob.id) : undefined}
                        variant="secondary"
                        size="xs"
                      />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Multi-Mood PBR Relighting & Partial Retry Panel */}
      <RelightStatusPanel
        scene={scene}
        allowSceneRelight={allowSceneRelight}
        relightMood={relightMood}
        onRelightMoodChange={onRelightMoodChange}
        lanternOn={lanternOn}
        onLanternChange={onLanternChange}
        imageSize={imageSize}
        apiKeyMissing={apiKeyMissing}
        relightJob={relightJob}
        latestRelightJob={latestRelightJob}
        activeJobs={activeJobs}
        requestedLocks={layersLock}
        persistedRelightAudit={persistedRelightAudit}
        relightLayerUrls={relightLayerUrls}
        relightLayerPreviews={relightLayerPreviews}
        onTriggerRelight={onTriggerRelight}
        onCancelJob={onCancelJob}
        onRetryRelightJob={onRetryJob}
        retrying={Boolean(latestRelightJob && retryingJobId === latestRelightJob.id)}
        submitting={submitting}
        onOpenStyleLab={onOpenStyleLab}
      />
    </div>
  )
}
