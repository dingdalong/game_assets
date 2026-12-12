import { useEffect, useMemo } from 'react'
import { ArrowRight, Film, Gamepad2, Paintbrush, Ruler } from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  DIRECTION_LABELS_ZH,
  DIRECTIONS_8,
  type ActionType,
  type CharacterCalibrationMap,
  type ChromaKeyColor,
  type Direction8,
  type FrameOffset,
  type MotionAmplitudeTier,
  type MotionClipMeta,
  type PixelProcessConfig,
  type QAFrameReport,
  type SpriteCalibrationAnchor,
  type ActionFrameCount,
} from '@shared/types'
import type { PixelBuffer } from '@shared/pixelCore'
import { AuditBanner, adaptActionQaAudit } from '@/components/AuditBanner'
import type { RefineTargetKind, RefineToolId } from '../editorStore'
import { PixelFrameEditorTool } from '../tools/PixelFrameEditorTool'
import { RulerCalibratorTool } from '../tools/RulerCalibratorTool'
import { VideoCycleTrimmerTool } from '../tools/VideoCycleTrimmerTool'

export interface RefineStepProps {
  activeTool: RefineToolId
  onSelectTool: (tool: RefineToolId) => void
  targetKind: RefineTargetKind
  onSelectTargetKind: (kind: RefineTargetKind) => void
  pinnedActions: readonly ActionType[]
  activeAction: ActionType
  onSelectAction: (action: ActionType) => void
  motionCatalog: readonly MotionClipMeta[]
  activeDirection: Direction8
  onSelectDirection: (dir: Direction8) => void
  activeFrameIndex: number
  onSelectFrameIndex: (idx: number) => void
  // Raw buffers for ruler calibration
  rawMasterBuf: PixelBuffer | null
  rawAnchors: Partial<Record<Direction8, PixelBuffer>>
  rawActionFrames: Partial<Record<Direction8, PixelBuffer[]>>
  // Processed frames & palette for pixel frame editor
  processedActionFrames: Record<Direction8, PixelBuffer[]>
  actionPalette: string[]
  actionOffsets: Partial<Record<Direction8, FrameOffset[]>>
  // Chroma / processing / metrics
  masterChroma: ChromaKeyColor
  anchorChromaByDir: Partial<Record<Direction8, ChromaKeyColor>>
  actionChromaByDir: Partial<Record<Direction8, ChromaKeyColor>>
  processConfig: PixelProcessConfig
  canonicalBodyPx: number
  standardBodyPx: number
  calibrations: CharacterCalibrationMap
  // Video trimming
  videoUrlByDir: Partial<Record<Direction8, string>>
  videoMetaByDir: Partial<
    Record<Direction8, { startNorm?: number; periodNorm?: number; amplitudeTier?: MotionAmplitudeTier }>
  >
  actionFrameCount: ActionFrameCount
  actionFps: number
  // QA Banner
  qaReport: QAFrameReport | null
  qaRunning?: boolean
  onRunQa?: () => void | Promise<void>
  // Mutations
  apiKeyMissing: boolean
  isAiCalibrateRunning?: boolean
  onRunSingleAiCalibration?: (
    targetKind: RefineTargetKind,
    dir: Direction8
  ) => Promise<SpriteCalibrationAnchor | null>
  onApplyCalibration: (
    targetKind: RefineTargetKind,
    dir: Direction8,
    cal: SpriteCalibrationAnchor | null
  ) => void
  onApplyFrameEdit: (
    dir: Direction8,
    frameIdx: number,
    updatedBuffer: PixelBuffer,
    updatedOffset: FrameOffset
  ) => void
  onResetFrameEdit: (dir: Direction8, frameIdx: number) => void
  onApplyVideoTrim: (
    dir: Direction8,
    rawFrames: PixelBuffer[],
    frameCount: number,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => void | Promise<void>
  // Navigation
  canGoPlaytest: boolean
  onGoPlaytest: () => void
}

/**
 * Step ④ — 精修校准（RefineStep）.
 * Unlocked as soon as a master portrait exists (`hasMaster`).
 * Hosts all three former modal tools inline in the center canvas:
 *   1. 身高标尺定标 (RulerCalibratorTool) — Master / Anchors / Action dir first frame
 *   2. 单帧像素精修 (PixelFrameEditorTool) — Action frames + 1px offset + Telea inpaint
 *   3. 视频周期裁剪 (VideoCycleTrimmerTool) — Action video 28-frame SSM filmstrip
 * Dynamically adapts its asset selector to whatever assets currently exist on the character.
 */
export function RefineStep({
  activeTool,
  onSelectTool,
  targetKind,
  onSelectTargetKind,
  pinnedActions,
  activeAction,
  onSelectAction,
  motionCatalog,
  activeDirection,
  onSelectDirection,
  activeFrameIndex,
  onSelectFrameIndex,
  rawMasterBuf,
  rawAnchors,
  rawActionFrames,
  processedActionFrames,
  actionPalette,
  actionOffsets,
  masterChroma,
  anchorChromaByDir,
  actionChromaByDir,
  processConfig,
  canonicalBodyPx,
  standardBodyPx,
  calibrations,
  videoUrlByDir,
  videoMetaByDir,
  actionFrameCount,
  actionFps,
  qaReport,
  qaRunning = false,
  onRunQa,
  apiKeyMissing,
  isAiCalibrateRunning = false,
  onRunSingleAiCalibration,
  onApplyCalibration,
  onApplyFrameEdit,
  onResetFrameEdit,
  onApplyVideoTrim,
  canGoPlaytest,
  onGoPlaytest,
}: RefineStepProps) {
  const availableAnchorDirs = useMemo(
    () => DIRECTIONS_8.filter((d) => Boolean(rawAnchors[d])),
    [rawAnchors]
  )

  const availableActionDirs = useMemo(
    () => DIRECTIONS_8.filter((d) => (rawActionFrames[d]?.length ?? 0) > 0),
    [rawActionFrames]
  )

  const availableProcessedActionDirs = useMemo(
    () => DIRECTIONS_8.filter((d) => (processedActionFrames[d]?.length ?? 0) > 0),
    [processedActionFrames]
  )

  const availableVideoDirs = useMemo(
    () => DIRECTIONS_8.filter((d) => Boolean(videoUrlByDir[d])),
    [videoUrlByDir]
  )

  const hasAnchors = availableAnchorDirs.length > 0
  const hasActionFrames = availableProcessedActionDirs.length > 0
  const hasVideos = availableVideoDirs.length > 0

  // Keep targetKind valid for currently available assets when on ruler tool
  useEffect(() => {
    if (activeTool !== 'ruler') return
    if (targetKind === 'anchor' && !hasAnchors) {
      onSelectTargetKind('master')
    } else if (targetKind === 'action' && availableActionDirs.length === 0) {
      onSelectTargetKind(hasAnchors ? 'anchor' : 'master')
    }
  }, [activeTool, targetKind, hasAnchors, availableActionDirs.length, onSelectTargetKind])

  // Keep activeDirection valid for the selected target/tool
  useEffect(() => {
    if (activeTool === 'ruler') {
      if (targetKind === 'anchor' && hasAnchors && !rawAnchors[activeDirection]) {
        onSelectDirection(availableAnchorDirs[0])
      } else if (
        targetKind === 'action' &&
        availableActionDirs.length > 0 &&
        !(rawActionFrames[activeDirection]?.length ?? 0)
      ) {
        onSelectDirection(availableActionDirs[0])
      }
    } else if (activeTool === 'pixel') {
      if (
        hasActionFrames &&
        !(processedActionFrames[activeDirection]?.length ?? 0)
      ) {
        onSelectDirection(availableProcessedActionDirs[0])
      }
    } else if (activeTool === 'trimmer') {
      if (hasVideos && !videoUrlByDir[activeDirection]) {
        onSelectDirection(availableVideoDirs[0])
      }
    }
  }, [
    activeTool,
    targetKind,
    activeDirection,
    hasAnchors,
    hasActionFrames,
    hasVideos,
    rawAnchors,
    rawActionFrames,
    processedActionFrames,
    videoUrlByDir,
    availableAnchorDirs,
    availableActionDirs,
    availableProcessedActionDirs,
    availableVideoDirs,
    onSelectDirection,
  ])

  const actionLabel = useMemo(() => {
    const meta = motionCatalog.find((m) => m.id === activeAction)
    return (
      meta?.labelZh ||
      ACTION_LABELS_ZH[activeAction as keyof typeof ACTION_LABELS_ZH] ||
      activeAction
    )
  }, [motionCatalog, activeAction])

  // Compute current ruler target inputs
  const rulerTarget = useMemo(() => {
    if (targetKind === 'master') {
      return {
        title: '定妆图（基准身高与中轴）',
        direction: 'S' as Direction8,
        rawBuffer: rawMasterBuf,
        chromaHex: masterChroma,
        existingCalibration: calibrations.master ?? null,
      }
    }
    if (targetKind === 'anchor') {
      return {
        title: `8 向锚点 · ${activeDirection}（${DIRECTION_LABELS_ZH[activeDirection]}）`,
        direction: activeDirection,
        rawBuffer: rawAnchors[activeDirection] ?? null,
        chromaHex: anchorChromaByDir[activeDirection] ?? masterChroma,
        existingCalibration: calibrations.anchors?.[activeDirection] ?? null,
      }
    }
    const frames = rawActionFrames[activeDirection] ?? []
    return {
      title: `动作「${actionLabel}」· ${activeDirection}（首帧定标）`,
      direction: activeDirection,
      rawBuffer: frames[0] ?? null,
      chromaHex: actionChromaByDir[activeDirection] ?? masterChroma,
      existingCalibration: calibrations.actions?.[activeAction]?.[activeDirection] ?? null,
    }
  }, [
    targetKind,
    rawMasterBuf,
    masterChroma,
    calibrations,
    activeDirection,
    rawAnchors,
    anchorChromaByDir,
    rawActionFrames,
    actionLabel,
    actionChromaByDir,
    activeAction,
  ])

  // Compute current pixel frame target
  const currentDirFrames = processedActionFrames[activeDirection] ?? []
  const clampedFrameIdx =
    currentDirFrames.length > 0
      ? Math.max(0, Math.min(currentDirFrames.length - 1, activeFrameIndex))
      : 0
  const currentFrameBuf = currentDirFrames[clampedFrameIdx] ?? null
  const currentFrameOffset: FrameOffset = actionOffsets[activeDirection]?.[clampedFrameIdx] ?? {
    dx: 0,
    dy: 0,
  }

  const qaBannerData = useMemo(() => (qaReport ? adaptActionQaAudit(qaReport) : null), [qaReport])

  return (
    <div className="space-y-4">
      {/* QA Audit Banner (if any) */}
      {qaBannerData && (
        <AuditBanner
          report={qaBannerData}
          isReauditRunning={qaRunning}
          apiKeyMissing={apiKeyMissing}
          onReaudit={!onRunQa ? undefined : () => void onRunQa()}
        />
      )}

      {/* Top Tool Switcher & Asset Selector */}
      <div className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="精修工具">
            <button
              type="button"
              role="tab"
              aria-selected={activeTool === 'ruler'}
              onClick={() => onSelectTool('ruler')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                activeTool === 'ruler'
                  ? 'border-cyan-400/60 bg-cyan-500/18 text-cyan-100'
                  : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <Ruler className="h-3.5 w-3.5" aria-hidden="true" />
              身高标尺定标
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTool === 'pixel'}
              onClick={() => onSelectTool('pixel')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                activeTool === 'pixel'
                  ? 'border-cyan-400/60 bg-cyan-500/18 text-cyan-100'
                  : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <Paintbrush className="h-3.5 w-3.5" aria-hidden="true" />
              单帧像素精修
              {!hasActionFrames && (
                <span className="rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-500">
                  需动作
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTool === 'trimmer'}
              onClick={() => onSelectTool('trimmer')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                activeTool === 'trimmer'
                  ? 'border-amber-400/60 bg-amber-500/18 text-amber-100'
                  : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <Film className="h-3.5 w-3.5" aria-hidden="true" />
              视频周期裁剪
              {hasVideos ? (
                <span className="rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[9px] text-amber-300">
                  {availableVideoDirs.length}
                </span>
              ) : (
                <span className="rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-500">
                  无视频
                </span>
              )}
            </button>
          </div>

          {canGoPlaytest && (
            <button
              type="button"
              onClick={onGoPlaytest}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
            >
              <Gamepad2 className="h-3.5 w-3.5" aria-hidden="true" />
              去试玩导出
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Dynamic Target Picker */}
        {activeTool === 'ruler' && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2.5 text-[11px]">
            <span className="text-slate-400">校准对象：</span>
            <button
              type="button"
              onClick={() => onSelectTargetKind('master')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition ${
                targetKind === 'master'
                  ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                  : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
              }`}
            >
              <span>定妆图</span>
              {calibrations.master && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="已手动/AI 定标" />
              )}
            </button>

            {hasAnchors && (
              <button
                type="button"
                onClick={() => onSelectTargetKind('anchor')}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition ${
                  targetKind === 'anchor'
                    ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                }`}
              >
                <span>8 向锚点 ({availableAnchorDirs.length})</span>
              </button>
            )}

            {availableActionDirs.length > 0 && (
              <button
                type="button"
                onClick={() => onSelectTargetKind('action')}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition ${
                  targetKind === 'action'
                    ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                }`}
              >
                <span>动作序列 ({availableActionDirs.length})</span>
              </button>
            )}

            {targetKind === 'action' && pinnedActions.length > 1 && (
              <select
                aria-label="选择校准动作"
                value={activeAction}
                onChange={(e) => onSelectAction(e.target.value)}
                className="rounded-md border border-slate-700 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200 focus:border-cyan-400 focus:outline-none"
              >
                {pinnedActions.map((act) => {
                  const label =
                    motionCatalog.find((m) => m.id === act)?.labelZh ||
                    ACTION_LABELS_ZH[act as keyof typeof ACTION_LABELS_ZH] ||
                    act
                  return (
                    <option key={act} value={act}>
                      {label}
                    </option>
                  )
                })}
              </select>
            )}

            {targetKind !== 'master' && (
              <div className="flex flex-wrap items-center gap-1">
                {(targetKind === 'anchor' ? availableAnchorDirs : availableActionDirs).map((dir) => {
                  const hasCal =
                    targetKind === 'anchor'
                      ? Boolean(calibrations.anchors?.[dir])
                      : Boolean(calibrations.actions?.[activeAction]?.[dir])
                  return (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => onSelectDirection(dir)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-bold transition ${
                        activeDirection === dir
                          ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-white'
                      }`}
                    >
                      <span>{dir}</span>
                      {hasCal && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {activeTool === 'pixel' && hasActionFrames && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2.5 text-[11px]">
            <span className="text-slate-400">动作：</span>
            <select
              aria-label="选择精修动作"
              value={activeAction}
              onChange={(e) => onSelectAction(e.target.value)}
              className="rounded-md border border-slate-700 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200 focus:border-cyan-400 focus:outline-none"
            >
              {pinnedActions.map((act) => {
                const label =
                  motionCatalog.find((m) => m.id === act)?.labelZh ||
                  ACTION_LABELS_ZH[act as keyof typeof ACTION_LABELS_ZH] ||
                  act
                return (
                  <option key={act} value={act}>
                    {label}
                  </option>
                )
              })}
            </select>

            <span className="text-slate-400">方向：</span>
            <div className="flex flex-wrap gap-1">
              {availableProcessedActionDirs.map((dir) => (
                <button
                  key={dir}
                  type="button"
                  onClick={() => onSelectDirection(dir)}
                  className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] font-bold transition ${
                    activeDirection === dir
                      ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-white'
                  }`}
                >
                  {dir}
                </button>
              ))}
            </div>

            {currentDirFrames.length > 0 && (
              <>
                <span className="text-slate-400">帧号：</span>
                <div className="flex flex-wrap gap-1">
                  {currentDirFrames.map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => onSelectFrameIndex(idx)}
                      className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] transition ${
                        clampedFrameIdx === idx
                          ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-white'
                      }`}
                    >
                      #{idx + 1}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {activeTool === 'trimmer' && hasVideos && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-2.5 text-[11px]">
            <span className="text-slate-400">选择含原视频的动作与方向：</span>
            <select
              aria-label="选择裁剪动作"
              value={activeAction}
              onChange={(e) => onSelectAction(e.target.value)}
              className="rounded-md border border-slate-700 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200 focus:border-cyan-400 focus:outline-none"
            >
              {pinnedActions.map((act) => {
                const label =
                  motionCatalog.find((m) => m.id === act)?.labelZh ||
                  ACTION_LABELS_ZH[act as keyof typeof ACTION_LABELS_ZH] ||
                  act
                return (
                  <option key={act} value={act}>
                    {label}
                  </option>
                )
              })}
            </select>
            <div className="flex flex-wrap gap-1">
              {availableVideoDirs.map((dir) => (
                <button
                  key={dir}
                  type="button"
                  onClick={() => onSelectDirection(dir)}
                  className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] font-bold transition ${
                    activeDirection === dir
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-white'
                  }`}
                >
                  {dir}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Inline Center Tool Surface */}
      {activeTool === 'ruler' && (
        <RulerCalibratorTool
          title={rulerTarget.title}
          direction={rulerTarget.direction}
          rawBuffer={rulerTarget.rawBuffer}
          chromaHex={rulerTarget.chromaHex}
          processConfig={processConfig}
          fixedTargetBodyPx={canonicalBodyPx}
          standardBodyPx={standardBodyPx}
          existingCalibration={rulerTarget.existingCalibration}
          apiKeyMissing={apiKeyMissing}
          isAiJobRunning={isAiCalibrateRunning}
          onRunSingleAi={
            onRunSingleAiCalibration
              ? () => onRunSingleAiCalibration(targetKind, rulerTarget.direction)
              : undefined
          }
          onApply={(cal) => onApplyCalibration(targetKind, rulerTarget.direction, cal)}
          onResetToAuto={() => onApplyCalibration(targetKind, rulerTarget.direction, null)}
        />
      )}

      {activeTool === 'pixel' &&
        (hasActionFrames ? (
          <PixelFrameEditorTool
            direction={activeDirection}
            frameIndex={clampedFrameIdx}
            buffer={currentFrameBuf}
            offset={currentFrameOffset}
            palette={actionPalette}
            onApply={(buf, off) => onApplyFrameEdit(activeDirection, clampedFrameIdx, buf, off)}
            onReset={() => onResetFrameEdit(activeDirection, clampedFrameIdx)}
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 bg-[#111622] px-6 py-14 text-center">
            <Paintbrush className="h-7 w-7 text-slate-600" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-200">暂无可逐帧精修的动作序列</p>
            <p className="max-w-md text-xs text-slate-400">
              当前角色仅有定妆图或锚点。您可以先使用左侧「身高标尺定标」校准定妆图与 8 向锚点，或在③动作生成生成动作序列后回来逐帧修图。
            </p>
          </div>
        ))}

      {activeTool === 'trimmer' &&
        (hasVideos && videoUrlByDir[activeDirection] ? (
          <VideoCycleTrimmerTool
            direction={activeDirection}
            actionLabel={actionLabel}
            amplitudeTier={videoMetaByDir[activeDirection]?.amplitudeTier}
            fixedTargetBodyPx={canonicalBodyPx}
            videoUrl={videoUrlByDir[activeDirection] ?? null}
            initialFrameCount={actionFrameCount}
            initialStartNorm={videoMetaByDir[activeDirection]?.startNorm}
            initialPeriodNorm={videoMetaByDir[activeDirection]?.periodNorm}
            chromaHex={actionChromaByDir[activeDirection] ?? masterChroma}
            processConfig={processConfig}
            fps={actionFps}
            onApply={(dir, rawFrames, frameCount, meta) =>
              void onApplyVideoTrim(dir, rawFrames, frameCount, meta)
            }
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 bg-[#111622] px-6 py-14 text-center">
            <Film className="h-7 w-7 text-slate-600" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-200">当前动作暂无关联视频可裁剪</p>
            <p className="max-w-md text-xs text-slate-400">
              使用视频引擎生成动作，或在③动作生成中为某方向导入本地 MP4 后，即可在此处展开 28 帧 SSM 胶片条精挑循环周期。
            </p>
          </div>
        ))}
    </div>
  )
}
