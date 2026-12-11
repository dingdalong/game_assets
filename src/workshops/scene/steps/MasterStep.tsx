import { useRef, useState } from 'react'
import {
  Download,
  Grid,
  Image as ImageIcon,
  Layers,
  Paintbrush,
  Scissors,
  Sparkles,
  Upload,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  estimateImageUnitUsd,
  type GeminiImageSize,
  type SceneProject,
} from '@shared/types'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from '@/components/CanvasMarkupMaskOverlay'
import { GenerateButton } from '@/components/GenerateButton'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
import { cn } from '@/lib/utils'
import { AutoTilePreviewPanel } from '../components/AutoTilePreviewPanel'
import {
  ObjectExtractorPanel,
  type ExtractObjectsPayload,
  type SceneObjectItem,
} from '../components/ObjectExtractorPanel'
import { TilePreviewPanel, type TileSeamAxis } from '../components/TilePreviewPanel'
import { triggerUrlDownload } from '../sceneHelpers'

export type MasterStageTab = 'master' | 'tile' | 'auto_tile' | 'objects'

export interface MasterStepProps {
  scene: SceneProject
  extractedObjects?: readonly SceneObjectItem[]
  activeTab: MasterStageTab
  onTabChange: (tab: MasterStageTab) => void
  isPixelStyle: boolean
  imageSize: GeminiImageSize
  demoMode: boolean
  masterVersions: readonly VersionPanelEntry[]
  activeMasterVersionId: string | null
  tileVersions: readonly VersionPanelEntry[]
  activeTileVersionId: string | null
  autotileVersions: readonly VersionPanelEntry[]
  activeAutotileVersionId: string | null
  masterJob: JobRecord | null
  tileJob: JobRecord | null
  fixSeamJob: JobRecord | null
  autotileJob: JobRecord | null
  extractJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  submitting: boolean
  uploadingAsset: boolean
  promotedObjectIds: Readonly<Record<string, string>>
  onEditMasterWithMask: (params: {
    editPrompt: string
    maskDataUrl?: string | null
    markupDataUrl?: string | null
  }) => Promise<void>
  onUploadMaster: (file: File) => Promise<void>
  onUploadTile: (file: File) => Promise<void>
  onFixSeam: (axis: TileSeamAxis) => Promise<void>
  onExtractObjects: (payload: ExtractObjectsPayload) => Promise<void>
  onDeleteObject: (propId: string) => Promise<void>
  onPromoteObjectToProp: (propId: string) => Promise<void>
  onOpenPropWorkshop: (propId?: string) => void
  onActivateVersion: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion: (entry: VersionPanelEntry, starred: boolean) => Promise<void>
  onDeleteVersion: (entry: VersionPanelEntry) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
}

export function MasterStep({
  scene,
  extractedObjects,
  activeTab,
  onTabChange,
  isPixelStyle,
  imageSize,
  demoMode,
  masterVersions,
  activeMasterVersionId,
  tileVersions,
  activeTileVersionId,
  autotileVersions,
  activeAutotileVersionId,
  masterJob,
  tileJob,
  fixSeamJob,
  autotileJob,
  extractJob,
  activeJobs,
  submitting,
  uploadingAsset,
  promotedObjectIds,
  onEditMasterWithMask,
  onUploadMaster,
  onUploadTile,
  onFixSeam,
  onExtractObjects,
  onDeleteObject,
  onPromoteObjectToProp,
  onOpenPropWorkshop,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onCancelJob,
}: MasterStepProps) {
  const [maskEditOpen, setMaskEditOpen] = useState(false)
  const [maskOverlay, setMaskOverlay] = useState<CanvasOverlayExport | null>(null)
  const [maskPrompt, setMaskPrompt] = useState('')
  const masterFileInputRef = useRef<HTMLInputElement | null>(null)

  const unitCost = estimateImageUnitUsd(imageSize)
  const sceneLock = scene.id ? [`scene:${scene.id}`] : undefined
  const tileLock = scene.id ? [`scene:${scene.id}/tile`] : undefined
  const objectsLock = scene.id ? [`scene:${scene.id}/objects`] : undefined

  const canSubmitMaskEdit = Boolean(
    scene.masterUrl && maskPrompt.trim() && (maskOverlay?.hasDrawing || maskPrompt.trim().length > 0)
  )

  const handleSubmitMaskEdit = async () => {
    if (!canSubmitMaskEdit) return
    await onEditMasterWithMask({
      editPrompt: maskPrompt.trim(),
      maskDataUrl:
        maskOverlay?.hasDrawing && maskOverlay.mode === 'mask' ? maskOverlay.maskDataUrl : null,
      markupDataUrl:
        maskOverlay?.hasDrawing && maskOverlay.mode === 'markup' ? maskOverlay.markupDataUrl : null,
    })
    setMaskPrompt('')
    setMaskEditOpen(false)
    setMaskOverlay(null)
  }

  return (
    <div className="space-y-4 p-4">
      {/* Sub-tab header bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-3.5 py-2.5">
        <div
          role="tablist"
          aria-label="定调步骤预览切换"
          className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'master'}
            onClick={() => onTabChange('master')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors',
              activeTab === 'master'
                ? 'bg-emerald-500/20 text-emerald-100'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <ImageIcon className="size-3.5" aria-hidden="true" />
            <span>定调原图 {scene.masterUrl ? '✓' : ''}</span>
            {masterJob?.state === 'running' && (
              <span className="size-1.5 animate-pulse rounded-full bg-cyan-400" />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'tile'}
            onClick={() => onTabChange('tile')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors',
              activeTab === 'tile'
                ? 'bg-cyan-500/20 text-cyan-100'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Grid className="size-3.5" aria-hidden="true" />
            <span>无缝地砖 2×2/3×3 {scene.tileUrl ? '✓' : ''}</span>
            {(tileJob?.state === 'running' || fixSeamJob?.state === 'running') && (
              <span className="size-1.5 animate-pulse rounded-full bg-cyan-400" />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'auto_tile'}
            onClick={() => onTabChange('auto_tile')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors',
              activeTab === 'auto_tile'
                ? 'bg-violet-500/20 text-violet-100'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Layers className="size-3.5" aria-hidden="true" />
            <span>自动砖 & 47瓦片 {scene.autoTile?.imageUrl ? '✓' : ''}</span>
            {autotileJob?.state === 'running' && (
              <span className="size-1.5 animate-pulse rounded-full bg-violet-400" />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'objects'}
            onClick={() => onTabChange('objects')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors',
              activeTab === 'objects'
                ? 'bg-amber-500/20 text-amber-100'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Scissors className="size-3.5" aria-hidden="true" />
            <span>物件提取 ({scene.props.length})</span>
            {extractJob?.state === 'running' && (
              <span className="size-1.5 animate-pulse rounded-full bg-amber-400" />
            )}
          </button>
        </div>

        {/* Hidden file input for master upload */}
        <input
          ref={masterFileInputRef}
          type="file"
          accept="image/png,image/webp,image/jpeg"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void onUploadMaster(file)
          }}
        />

        {activeTab === 'master' && (
          <div className="flex flex-wrap items-center gap-1.5">
            {masterVersions.length > 0 && (
              <VersionQuickPopover
                entries={masterVersions}
                activeVersionId={activeMasterVersionId}
                triggerLabel="定调版本"
                panelTitle="场景定调图版本"
                showQuickCompare
                onActivate={onActivateVersion}
                onToggleStar={onToggleStarVersion}
                onDelete={onDeleteVersion}
              />
            )}

            {scene.masterUrl && !demoMode && (
              <button
                type="button"
                aria-pressed={maskEditOpen}
                onClick={() => setMaskEditOpen((v) => !v)}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                  maskEditOpen
                    ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-100'
                    : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:border-cyan-400/50 hover:text-white'
                )}
              >
                <Paintbrush className="size-3" aria-hidden="true" />
                <span>{maskEditOpen ? '收起局部修改' : 'Mask 局部修改'}</span>
              </button>
            )}

            {!demoMode && (
              <button
                type="button"
                disabled={uploadingAsset}
                onClick={() => masterFileInputRef.current?.click()}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-300 hover:border-emerald-400/50 hover:text-white disabled:opacity-50"
              >
                <Upload className="size-3" aria-hidden="true" />
                <span>{uploadingAsset ? '上传中…' : '上传定调图'}</span>
              </button>
            )}

            {scene.masterUrl && (
              <button
                type="button"
                onClick={() =>
                  triggerUrlDownload(scene.masterUrl!, `${scene.id || 'scene'}_master.png`)
                }
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] text-slate-200 hover:border-emerald-400/50"
              >
                <Download className="size-3" aria-hidden="true" />
                <span>下载原图</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Main workspace card */}
      <div className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        {activeTab === 'master' &&
          (scene.masterUrl ? (
            <div className="space-y-3">
              {maskEditOpen ? (
                <div className="space-y-3">
                  <CanvasMarkupMaskOverlay
                    imageUrl={scene.masterUrl}
                    allowedModes={['mask', 'markup']}
                    initialMode="mask"
                    pixelCrisp={isPixelStyle}
                    maxHeightClass="max-h-[460px]"
                    hintText="在需要修改的区域涂抹硬遮罩（或用红笔圈选），并在下方输入修改说明；非遮罩区域将保持像素级锁定。"
                    onChange={setMaskOverlay}
                  />

                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-cyan-500/30 bg-[#0D111A] p-2.5">
                    <input
                      type="text"
                      aria-label="场景定调图局部修改说明"
                      value={maskPrompt}
                      onChange={(e) => setMaskPrompt(e.target.value)}
                      placeholder="描述局部修改内容（例：把左侧石柱换成发光的古代传送石门，保持其余地形不变）"
                      className="min-w-[200px] flex-1 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-cyan-400"
                    />
                    <GenerateButton
                      label="执行 Mask 局部修改"
                      icon={<Sparkles className="size-3.5" aria-hidden="true" />}
                      estimatedCostUsd={unitCost}
                      demoMode={demoMode}
                      job={masterJob}
                      activeJobs={activeJobs}
                      requestedLocks={sceneLock}
                      submitting={submitting}
                      disabled={!canSubmitMaskEdit}
                      disabledReason={!maskPrompt.trim() ? '请先输入修改指令' : null}
                      onClick={handleSubmitMaskEdit}
                      onCancel={masterJob ? () => onCancelJob(masterJob.id) : undefined}
                      size="sm"
                    />
                  </div>
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#090C12]">
                  <img
                    src={scene.masterUrl}
                    alt={scene.name}
                    decoding="async"
                    className={cn(
                      'mx-auto max-h-[520px] w-full object-contain',
                      isPixelStyle && 'pixel-crisp'
                    )}
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                <span>
                  确认整体光影、构图和前景可通行地面满意后，可点右上角「下一步：分层」执行 6 阶段互斥多图层拆解，或切至上方页签制作地砖 / 提取物件。
                </span>
                <span className="font-mono text-[10px] text-slate-500">
                  画幅 {scene.aspectRatio}
                </span>
              </div>
            </div>
          ) : (
            <div className="flex min-h-[400px] flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center">
              <ImageIcon className="size-11 text-slate-600" aria-hidden="true" />
              <p className="mt-3 text-sm font-semibold text-slate-200">
                先生成或上传一张「场景定调图」
              </p>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                在右侧「参数」面板一键套用快捷主题模板（晨雾古林 / 仙侠庭院 / 古墓石厅 / 赛博街区）或输入自定义场景描述即可生成；也可直接上传已有背景原画进行拆层与入景试跑。
              </p>
              {!demoMode && (
                <button
                  type="button"
                  disabled={uploadingAsset}
                  onClick={() => masterFileInputRef.current?.click()}
                  className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-3.5 py-2 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <Upload className="size-3.5" aria-hidden="true" />
                  <span>{uploadingAsset ? '上传中…' : '上传自定义场景定调图 PNG'}</span>
                </button>
              )}
            </div>
          ))}

        {activeTab === 'tile' && (
          <TilePreviewPanel
            sceneId={scene.id}
            sceneName={scene.name}
            tileUrl={scene.tileUrl}
            tileSeamMetrics={scene.tileSeamMetrics}
            isPixelStyle={isPixelStyle}
            imageSize={imageSize}
            demoMode={demoMode}
            tileVersions={tileVersions}
            activeTileVersionId={activeTileVersionId}
            onActivateVersion={onActivateVersion}
            onToggleStarVersion={onToggleStarVersion}
            onDeleteVersion={onDeleteVersion}
            onFixSeam={onFixSeam}
            onUploadTile={onUploadTile}
            uploadingTile={uploadingAsset}
            fixSeamJob={fixSeamJob}
            activeJobs={activeJobs}
            requestedLocks={tileLock}
            onCancelJob={onCancelJob}
            submitting={submitting}
          />
        )}

        {activeTab === 'auto_tile' && (
          <AutoTilePreviewPanel
            sceneId={scene.id}
            sceneName={scene.name}
            autoTile={scene.autoTile}
            isPixelStyle={isPixelStyle}
            autotileVersions={autotileVersions}
            activeAutotileVersionId={activeAutotileVersionId}
            onActivateVersion={onActivateVersion}
            onToggleStarVersion={onToggleStarVersion}
            onDeleteVersion={onDeleteVersion}
          />
        )}

        {activeTab === 'objects' && (
          <ObjectExtractorPanel
            masterUrl={scene.masterUrl}
            propsList={extractedObjects ?? scene.props}
            isPixelStyle={isPixelStyle}
            imageSize={imageSize}
            demoMode={demoMode}
            extractJob={extractJob}
            activeJobs={activeJobs}
            requestedLocks={objectsLock}
            submitting={submitting}
            promotedObjectIds={promotedObjectIds}
            onExtractObjects={onExtractObjects}
            onCancelJob={onCancelJob}
            onDeleteObject={onDeleteObject}
            onPromoteObjectToProp={onPromoteObjectToProp}
            onOpenPropWorkshop={onOpenPropWorkshop}
          />
        )}
      </div>
    </div>
  )
}
