import { useState } from 'react'
import {
  ArrowUpRight,
  Check,
  Download,
  Loader2,
  PackagePlus,
  Scissors,
  Trash2,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  estimateImageUnitUsd,
  type GeminiImageSize,
  type ScenePropCutout,
} from '@shared/types'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from '@/components/CanvasMarkupMaskOverlay'
import { GenerateButton } from '@/components/GenerateButton'
import { downloadEquipmentIconPng } from '@/lib/iconExport'
import { cn } from '@/lib/utils'

export interface ExtractSingleObjectPayload {
  mode: 'single'
  propName: string
  propHint?: string
  markupDataUrl?: string | null
  placementMode: 'centered' | 'placed'
  removeFromBackdrop: boolean
  updateSceneMaster: boolean
  imageSize: GeminiImageSize
}

export interface ExtractBatchObjectsPayload {
  mode: 'batch'
  propNames: string[]
  markupDataUrl?: string | null
  removeFromBackdrop: boolean
  updateSceneMaster: boolean
  imageSize: GeminiImageSize
}

export type ExtractObjectsPayload = ExtractSingleObjectPayload | ExtractBatchObjectsPayload

export interface SceneObjectItem extends ScenePropCutout {
  promotedPropId?: string | null
  promotedPropName?: string
}

export interface ObjectExtractorPanelProps {
  masterUrl?: string | null
  propsList: readonly SceneObjectItem[]
  isPixelStyle: boolean
  imageSize: GeminiImageSize
  apiKeyMissing: boolean
  extractJob?: JobRecord | null
  activeJobs?: readonly JobRecord[]
  requestedLocks?: readonly string[]
  submitting?: boolean
  promotedObjectIds?: Readonly<Record<string, string>>
  onExtractObjects: (payload: ExtractObjectsPayload) => Promise<void>
  onCancelJob?: (jobId: string) => Promise<void>
  onDeleteObject?: (propId: string) => Promise<void>
  onPromoteObjectToProp?: (propId: string) => Promise<void>
  onOpenPropWorkshop?: (propId?: string) => void
}

export function ObjectExtractorPanel({
  masterUrl,
  propsList,
  isPixelStyle,
  imageSize,
  apiKeyMissing,
  extractJob = null,
  activeJobs = [],
  requestedLocks,
  submitting = false,
  promotedObjectIds = {},
  onExtractObjects,
  onCancelJob,
  onDeleteObject,
  onPromoteObjectToProp,
  onOpenPropWorkshop,
}: ObjectExtractorPanelProps) {
  const [extractMode, setExtractMode] = useState<'single' | 'batch'>('single')
  const [propName, setPropName] = useState('')
  const [propHint, setPropHint] = useState('')
  const [batchNamesText, setBatchNamesText] = useState('')
  const [placementMode, setPlacementMode] = useState<'centered' | 'placed'>('centered')
  const [removeFromBackdrop, setRemoveFromBackdrop] = useState(false)
  const [updateSceneMaster, setUpdateSceneMaster] = useState(false)
  const [circleOpen, setCircleOpen] = useState(false)
  const [circlePayload, setCirclePayload] = useState<CanvasOverlayExport | null>(null)
  const [promotingId, setPromotingId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const unitCost = estimateImageUnitUsd(imageSize)
  const singleCost = removeFromBackdrop ? unitCost * 1.5 : unitCost
  const batchCost = estimateImageUnitUsd('2K') * (removeFromBackdrop ? 1.5 : 1)

  const canExtractSingle = Boolean(
    masterUrl && (propName.trim() || circlePayload?.hasDrawing)
  )
  const canExtractBatch = Boolean(
    masterUrl && (batchNamesText.trim() || circlePayload?.hasDrawing)
  )

  const handleSubmitSingle = async () => {
    if (!canExtractSingle) return
    const markupDataUrl =
      circleOpen && circlePayload?.hasDrawing ? circlePayload.markupDataUrl : null
    await onExtractObjects({
      mode: 'single',
      propName: propName.trim() || '圈选物件',
      propHint: propHint.trim() || undefined,
      markupDataUrl,
      placementMode,
      removeFromBackdrop,
      updateSceneMaster: removeFromBackdrop && updateSceneMaster,
      imageSize,
    })
    setPropName('')
    setPropHint('')
    setCircleOpen(false)
    setCirclePayload(null)
  }

  const handleSubmitBatch = async () => {
    if (!canExtractBatch) return
    const names = batchNamesText
      .split(/[,，、;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const markupDataUrl =
      circleOpen && circlePayload?.hasDrawing ? circlePayload.markupDataUrl : null
    await onExtractObjects({
      mode: 'batch',
      propNames: names,
      markupDataUrl,
      removeFromBackdrop,
      updateSceneMaster: removeFromBackdrop && updateSceneMaster,
      imageSize: '2K',
    })
    setBatchNamesText('')
    setCircleOpen(false)
    setCirclePayload(null)
  }

  const handlePromote = async (propId: string) => {
    if (!onPromoteObjectToProp || promotingId) return
    setPromotingId(propId)
    try {
      await onPromoteObjectToProp(propId)
    } finally {
      setPromotingId(null)
    }
  }

  return (
    <div className="space-y-4">
      {!masterUrl ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
          <Scissors className="size-9 text-slate-600" aria-hidden="true" />
          <p className="mt-2 text-xs font-medium text-slate-200">
            请先生成或上传场景定调图，再提取透明场景物件
          </p>
          <p className="mt-1 max-w-md text-[11px] text-slate-500">
            支持红笔圈选单件双出（同步补全背景）或标号批量同板拆件，拆出的物件可一键「升格为道具」进入道具工坊。
          </p>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-slate-800/90 bg-[#0D111A] p-3.5">
          {/* Mode header */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
              <Scissors className="size-3.5" aria-hidden="true" />
              <span>圈选提取场景透明物件</span>
            </div>

            <div className="inline-flex rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[10px]">
              <button
                type="button"
                aria-pressed={extractMode === 'single'}
                onClick={() => setExtractMode('single')}
                className={cn(
                  'cursor-pointer rounded px-2.5 py-0.5 font-semibold transition-colors',
                  extractMode === 'single'
                    ? 'bg-cyan-500/20 text-cyan-100'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                单件精准 / 双出
              </button>
              <button
                type="button"
                aria-pressed={extractMode === 'batch'}
                onClick={() => setExtractMode('batch')}
                className={cn(
                  'cursor-pointer rounded px-2.5 py-0.5 font-semibold transition-colors',
                  extractMode === 'batch'
                    ? 'bg-emerald-500/20 text-emerald-100'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                标号批量同板拆 (省 8×)
              </button>
            </div>
          </div>

          {/* Red-pen circle / badge annotation toggle */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-slate-400">
                {extractMode === 'batch'
                  ? '在主场景图上点击「标号 1,2,3」或红笔圈出多件物品，1 次调用自动切图全入库'
                  : '可直接红笔圈选主场景中的目标物件，无需费力用文字描述位置'}
              </span>
              <button
                type="button"
                aria-pressed={circleOpen}
                onClick={() => setCircleOpen((v) => !v)}
                className={cn(
                  'cursor-pointer rounded border px-2.5 py-0.5 text-[10px] font-semibold transition-colors',
                  circleOpen
                    ? 'border-rose-400/60 bg-rose-500/18 text-rose-100'
                    : 'border-slate-700 bg-[#111622] text-slate-300 hover:border-rose-400/50'
                )}
              >
                {circleOpen
                  ? circlePayload?.hasDrawing
                    ? `已圈选标注${circlePayload.badgeCount ? ` (${circlePayload.badgeCount} 标号)` : ''} · 收起`
                    : '收起红笔圈选画板'
                  : '在主场景图上红笔圈选 / 标号'}
              </button>
            </div>

            {circleOpen && (
              <CanvasMarkupMaskOverlay
                imageUrl={masterUrl}
                allowedModes={['markup']}
                initialMode="markup"
                pixelCrisp={isPixelStyle}
                maxHeightClass="max-h-[300px]"
                hintText={
                  extractMode === 'batch'
                    ? '用「标号」依次点击 2–12 个物件，或用红笔画圈；AI 将在 1 张透明合图里按顺序全部拆出并自动切割。'
                    : '用红笔画圈或拉框圈住想提取的单个物件；勾选下方「同步移除背景」可 1 次调用同时拿干净底图+透明件。'
                }
                onChange={setCirclePayload}
              />
            )}
          </div>

          {/* Form inputs */}
          {extractMode === 'single' ? (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  aria-label="要提取的场景物件名称"
                  value={propName}
                  onChange={(e) => setPropName(e.target.value)}
                  placeholder={
                    circlePayload?.hasDrawing
                      ? '给圈选物件起个入库名（例：石灯笼）'
                      : '例：右侧古树 / 风化石柱'
                  }
                  className="rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-cyan-400"
                />
                <input
                  type="text"
                  aria-label="提取细节说明"
                  value={propHint}
                  onChange={(e) => setPropHint(e.target.value)}
                  placeholder="选填说明（例：补全被遮挡的树根与底座）"
                  className="rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-cyan-400"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={removeFromBackdrop}
                      onChange={(e) => {
                        setRemoveFromBackdrop(e.target.checked)
                        if (!e.target.checked) setUpdateSceneMaster(false)
                      }}
                      className="cursor-pointer accent-cyan-400"
                    />
                    <span>1 次双出：同步移除物件并补全背景</span>
                  </label>
                  {removeFromBackdrop && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-emerald-200">
                      <input
                        type="checkbox"
                        checked={updateSceneMaster}
                        onChange={(e) => setUpdateSceneMaster(e.target.checked)}
                        className="cursor-pointer accent-emerald-400"
                      />
                      <span>覆盖更新主场景（旧版自动存为版本）</span>
                    </label>
                  )}
                </div>

                <div className="inline-flex rounded border border-slate-800 bg-[#111622] p-0.5 text-[10px]">
                  <button
                    type="button"
                    aria-pressed={placementMode === 'centered'}
                    onClick={() => setPlacementMode('centered')}
                    className={cn(
                      'cursor-pointer rounded px-2 py-0.5',
                      placementMode === 'centered'
                        ? 'bg-cyan-500/20 text-cyan-100'
                        : 'text-slate-400'
                    )}
                  >
                    1:1 居中复用
                  </button>
                  <button
                    type="button"
                    aria-pressed={placementMode === 'placed'}
                    onClick={() => setPlacementMode('placed')}
                    title="按原场景精确像素坐标与比例原位输出透明图"
                    className={cn(
                      'cursor-pointer rounded px-2 py-0.5',
                      placementMode === 'placed'
                        ? 'bg-amber-500/20 text-amber-100'
                        : 'text-slate-400'
                    )}
                  >
                    原位坐标对齐
                  </button>
                </div>
              </div>

              <GenerateButton
                label={removeFromBackdrop ? '双出提取透明物件 + 补全背景' : '从场景提取透明物件'}
                icon={<Scissors className="size-3.5" aria-hidden="true" />}
                estimatedCostUsd={singleCost}
                apiKeyMissing={apiKeyMissing}
                job={extractJob}
                activeJobs={activeJobs}
                requestedLocks={requestedLocks}
                submitting={submitting}
                disabled={!canExtractSingle}
                disabledReason={!canExtractSingle ? '请填写物件名称或在场景图上红笔圈选目标' : null}
                onClick={handleSubmitSingle}
                onCancel={extractJob && onCancelJob ? () => onCancelJob(extractJob.id) : undefined}
                variant="secondary"
                fullWidth
              />
            </div>
          ) : (
            <div className="space-y-2.5">
              <input
                type="text"
                aria-label="批量拆件名称列表"
                value={batchNamesText}
                onChange={(e) => setBatchNamesText(e.target.value)}
                placeholder="按标号顺序列出物件名（逗号分隔，如：古树, 石灯笼, 宝箱, 木桶；已红笔标号时可留空）"
                className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-emerald-400"
              />
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={removeFromBackdrop}
                    onChange={(e) => {
                      setRemoveFromBackdrop(e.target.checked)
                      if (!e.target.checked) setUpdateSceneMaster(false)
                    }}
                    className="cursor-pointer accent-emerald-400"
                  />
                  <span>同时输出清空全部所选物件的干净场景底图</span>
                </label>
                {removeFromBackdrop && (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-emerald-200">
                    <input
                      type="checkbox"
                      checked={updateSceneMaster}
                      onChange={(e) => setUpdateSceneMaster(e.target.checked)}
                      className="cursor-pointer accent-emerald-400"
                    />
                    <span>覆盖更新主场景</span>
                  </label>
                )}
              </div>

              <GenerateButton
                label="同板批量拆件并自动连通域切图入库 (2K)"
                icon={<Scissors className="size-3.5" aria-hidden="true" />}
                estimatedCostUsd={batchCost}
                apiKeyMissing={apiKeyMissing}
                job={extractJob}
                activeJobs={activeJobs}
                requestedLocks={requestedLocks}
                submitting={submitting}
                disabled={!canExtractBatch}
                disabledReason={!canExtractBatch ? '请填写物件名列表或在场景图上红笔标号' : null}
                onClick={handleSubmitBatch}
                onCancel={extractJob && onCancelJob ? () => onCancelJob(extractJob.id) : undefined}
                variant="secondary"
                fullWidth
              />
            </div>
          )}
        </div>
      )}

      {/* Extracted objects gallery */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-200">
            已提取场景物件（{propsList.length} 件）
          </span>
          {propsList.length > 0 && onOpenPropWorkshop && (
            <button
              type="button"
              onClick={() => onOpenPropWorkshop()}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-emerald-300 hover:text-emerald-200"
            >
              <span>打开道具工坊</span>
              <ArrowUpRight className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>

        {propsList.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800/90 bg-[#0D111A]/60 py-6 text-center text-[11px] text-slate-500">
            暂未提取场景物件。提取后的透明 PNG 可一键「升格为道具」并写入跨工坊溯源关系。
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            {propsList.map((prop) => {
              const promotedPropId = prop.promotedPropId || promotedObjectIds[prop.id] || null
              const isPromoting = promotingId === prop.id

              return (
                <div
                  key={prop.id}
                  className="flex flex-col rounded-lg border border-slate-800 bg-[#0D111A] p-2 transition-colors hover:border-slate-700"
                >
                  <div className="relative aspect-square w-full overflow-hidden rounded-md border border-slate-800/80 pixel-checker-sm">
                    {prop.imageUrl && (
                      <img
                        src={prop.imageUrl}
                        alt={prop.name}
                        loading="lazy"
                        className={cn(
                          'size-full object-contain p-1.5',
                          isPixelStyle && 'pixel-crisp'
                        )}
                      />
                    )}
                    {promotedPropId && (
                      <span className="absolute top-1 right-1 inline-flex items-center gap-0.5 rounded bg-emerald-500/90 px-1.5 py-0.5 text-[9px] font-semibold text-slate-950">
                        <Check className="size-2.5 stroke-[2.75]" aria-hidden="true" />
                        已升格
                      </span>
                    )}
                  </div>

                  <div className="mt-1.5 truncate text-[11px] font-semibold text-slate-100">
                    {prop.name}
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-1 border-t border-slate-800/80 pt-1.5">
                    {promotedPropId && onOpenPropWorkshop ? (
                      <button
                        type="button"
                        onClick={() => onOpenPropWorkshop(promotedPropId)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/22"
                      >
                        <span>去道具工坊</span>
                        <ArrowUpRight className="size-2.5" aria-hidden="true" />
                      </button>
                    ) : onPromoteObjectToProp ? (
                      <button
                        type="button"
                        disabled={isPromoting}
                        onClick={() => void handlePromote(prop.id)}
                        title="一键升格为「道具与图标」独立资产并记录来源关系（$0）"
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/22 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {isPromoting ? (
                          <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <PackagePlus className="size-2.5" aria-hidden="true" />
                        )}
                        <span>升格为道具</span>
                      </button>
                    ) : (
                      <span />
                    )}

                    <div className="flex shrink-0 items-center gap-0.5">
                      {prop.imageUrl && (
                        <button
                          type="button"
                          aria-label={`下载物件 ${prop.name}`}
                          onClick={() =>
                            void downloadEquipmentIconPng({
                              imageUrl: prop.imageUrl!,
                              filename: `${prop.id}.png`,
                              size: 256,
                              rarity: 'none',
                              pixelCrisp: isPixelStyle,
                            })
                          }
                          className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-200"
                        >
                          <Download className="size-3" aria-hidden="true" />
                        </button>
                      )}

                      {onDeleteObject &&
                        (confirmDeleteId === prop.id ? (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null)
                              void onDeleteObject(prop.id)
                            }}
                            onBlur={() => setConfirmDeleteId(null)}
                            className="cursor-pointer rounded bg-rose-500 px-1.5 py-0.5 text-[9px] font-semibold text-white"
                          >
                            删?
                          </button>
                        ) : (
                          <button
                            type="button"
                            aria-label={`删除物件 ${prop.name}`}
                            onClick={() => setConfirmDeleteId(prop.id)}
                            className="cursor-pointer rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                          >
                            <Trash2 className="size-3" aria-hidden="true" />
                          </button>
                        ))}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
