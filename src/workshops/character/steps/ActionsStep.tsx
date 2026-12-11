import { useMemo, useRef, useState } from 'react'
import { ArrowRight, Gamepad2, Loader2, SlidersHorizontal, Square } from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  CANONICAL_5,
  DIRECTIONS_8,
  type ActionType,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
  type MotionClipMeta,
  type MotionRenderStyle,
  type PerspectiveMode,
} from '@shared/types'
import type { JobItemState } from '@shared/jobs'
import type { PixelBuffer } from '@shared/pixelCore'
import type { VersionPanelEntry } from '@/components/VersionPanel'
import { ActionTabs } from '../actions/ActionTabs'
import { DirectionPad } from '../actions/DirectionPad'
import { FrameMatrix } from '../actions/FrameMatrix'
import { MotionLibraryDialog, type UploadCustomMotionPayload } from '../actions/MotionLibraryDialog'
import { SpriteLoopPreview } from '../actions/SpriteLoopPreview'

export interface ActionsStepProps {
  characterSlug: string
  pinnedActions: readonly ActionType[]
  activeAction: ActionType
  onSelectAction: (action: ActionType) => void
  onPinAndSelectMotion: (motion: MotionClipMeta) => void
  onUnpinAction: (action: ActionType) => void
  motionCatalog: readonly MotionClipMeta[]
  actionReadyCounts: Record<string, number>
  directionMode: DirectionMode
  perspective: PerspectiveMode
  motionRenderStyle: MotionRenderStyle
  onMotionRenderStyleChange: (style: MotionRenderStyle) => void
  currentDir: Direction8
  onSelectDir: (dir: Direction8) => void
  framesByDir: Record<Direction8, PixelBuffer[]>
  animatedDirs: readonly Direction8[]
  frameCount: number
  frameSize: number
  fps: number
  onFpsChange: (fps: number) => void
  isHdSmooth: boolean
  footMarginPx: number
  offsets: Partial<Record<Direction8, FrameOffset[]>>
  dirJobStates: Partial<Record<Direction8, { state: JobItemState; error?: string }>>
  activeBatchJob?: {
    id: string
    label: string
    completed: number
    total: number
  } | null
  onCancelBatchJob?: () => void
  videoUrlByDir: Partial<Record<Direction8, string>>
  actionBatchVersions: readonly VersionPanelEntry[]
  activeActionBatchVersionId?: string | null
  versionsByDir: Partial<Record<Direction8, VersionPanelEntry[]>>
  activeVersionIdsByDir: Partial<Record<Direction8, string>>
  demoMode: boolean
  onGenerateDir: (dir: Direction8) => void | Promise<void>
  onImportVideoFile: (dir: Direction8, file: File) => void | Promise<void>
  onEditFrameInRefine: (dir: Direction8, frameIdx: number) => void
  onOpenTrimmerInRefine: (dir: Direction8) => void
  onActivateVersion: (versionId: string) => void | Promise<void>
  onToggleStarVersion: (versionId: string, starred: boolean) => void | Promise<void>
  onDeleteVersion: (versionId: string) => void | Promise<void>
  onUploadMotion?: (payload: UploadCustomMotionPayload) => Promise<MotionClipMeta>
  onDeleteMotion?: (motionId: string) => Promise<void>
  onGoRefine: () => void
  onGoPlaytest: () => void
  canPlaytest: boolean
}

/**
 * Step ③ — 动作生成（ActionsStep）.
 * Composes ActionTabs, SpriteLoopPreview, DirectionPad, FrameMatrix, and MotionLibraryDialog.
 * Strictly zero embedded Playtest rAF loops (Playtest lives exclusively in Step ⑤ PlaytestStep).
 */
export function ActionsStep({
  characterSlug,
  pinnedActions,
  activeAction,
  onSelectAction,
  onPinAndSelectMotion,
  onUnpinAction,
  motionCatalog,
  actionReadyCounts,
  directionMode,
  perspective,
  motionRenderStyle,
  onMotionRenderStyleChange,
  currentDir,
  onSelectDir,
  framesByDir,
  animatedDirs,
  frameCount,
  frameSize,
  fps,
  onFpsChange,
  isHdSmooth,
  footMarginPx,
  offsets,
  dirJobStates,
  activeBatchJob,
  onCancelBatchJob,
  videoUrlByDir,
  actionBatchVersions,
  activeActionBatchVersionId,
  versionsByDir,
  activeVersionIdsByDir,
  demoMode,
  onGenerateDir,
  onImportVideoFile,
  onEditFrameInRefine,
  onOpenTrimmerInRefine,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onUploadMotion,
  onDeleteMotion,
  onGoRefine,
  onGoPlaytest,
  canPlaytest,
}: ActionsStepProps) {
  const [motionLibraryOpen, setMotionLibraryOpen] = useState(false)
  const importTargetDirRef = useRef<Direction8>('E')
  const videoInputRef = useRef<HTMLInputElement>(null)

  const activeMotionMeta = useMemo(
    () => motionCatalog.find((m) => m.id === activeAction) ?? null,
    [motionCatalog, activeAction]
  )
  const actionLabel =
    activeMotionMeta?.labelZh ||
    ACTION_LABELS_ZH[activeAction as keyof typeof ACTION_LABELS_ZH] ||
    activeAction

  const canonicalDirCount = directionMode === 'mirror_5' ? CANONICAL_5.length : DIRECTIONS_8.length

  const animatedSet = useMemo(() => new Set<Direction8>(animatedDirs), [animatedDirs])

  const padJobStateMap = useMemo(() => {
    const out: Partial<Record<Direction8, JobItemState>> = {}
    for (const dir of DIRECTIONS_8) {
      if (dirJobStates[dir]?.state) out[dir] = dirJobStates[dir]!.state
    }
    return out
  }, [dirJobStates])

  const handleTriggerImportVideo = (dir: Direction8) => {
    importTargetDirRef.current = dir
    videoInputRef.current?.click()
  }

  return (
    <div className="space-y-4">
      <input
        ref={videoInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          void onImportVideoFile(importTargetDirRef.current, file)
        }}
      />

      {/* Top Action Tabs + Batch Version Switcher */}
      <ActionTabs
        pinnedActions={pinnedActions}
        activeAction={activeAction}
        onSelectAction={onSelectAction}
        onUnpinAction={onUnpinAction}
        motionCatalog={motionCatalog}
        actionReadyCounts={actionReadyCounts}
        canonicalDirCount={canonicalDirCount}
        onOpenMotionLibrary={() => setMotionLibraryOpen(true)}
        demoMode={demoMode}
        actionBatchVersions={actionBatchVersions}
        activeActionBatchVersionId={activeActionBatchVersionId}
        onActivateVersion={onActivateVersion}
        onToggleStarVersion={onToggleStarVersion}
        onDeleteVersion={onDeleteVersion}
      />

      {/* Running Job Banner */}
      {activeBatchJob && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/35 bg-cyan-950/25 px-3.5 py-2 text-xs text-cyan-100">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" aria-hidden="true" />
            <span className="font-semibold">{activeBatchJob.label}</span>
            {activeBatchJob.total > 0 && (
              <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                {activeBatchJob.completed}/{activeBatchJob.total}
              </span>
            )}
          </div>
          {onCancelBatchJob && (
            <button
              type="button"
              onClick={onCancelBatchJob}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/25"
            >
              <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              取消任务
            </button>
          )}
        </div>
      )}

      {/* Main Split: Loop Preview + Direction Compass & Next-Step Bridge */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-8">
          <SpriteLoopPreview
            characterSlug={characterSlug}
            activeAction={activeAction}
            actionLabel={actionLabel}
            activeMotionMeta={activeMotionMeta}
            direction={currentDir}
            directionMode={directionMode}
            perspective={perspective}
            motionRenderStyle={motionRenderStyle}
            onMotionRenderStyleChange={onMotionRenderStyleChange}
            frames={framesByDir[currentDir] || []}
            isAnimatedDir={animatedSet.has(currentDir)}
            fps={fps}
            onFpsChange={onFpsChange}
            isHdSmooth={isHdSmooth}
            footMarginPx={footMarginPx}
            videoUrl={videoUrlByDir[currentDir] ?? null}
            onImportVideo={handleTriggerImportVideo}
            onOpenTrimmer={onOpenTrimmerInRefine}
          />
        </div>

        <div className="flex flex-col justify-between gap-3 xl:col-span-4">
          <DirectionPad
            currentDir={currentDir}
            onSelectDir={onSelectDir}
            directionMode={directionMode}
            readyDirs={animatedSet}
            dirJobStates={padJobStateMap}
            centerLabel={`${animatedDirs.length}/${canonicalDirCount}`}
          />

          <div className="space-y-2 rounded-xl border border-slate-800/90 bg-[#111622] p-3">
            <div className="text-[11px] font-semibold text-slate-300">下一步</div>
            <p className="text-[11px] leading-relaxed text-slate-400">
              点击下方任意帧可直接进入④精修校准修像素或裁视频；确认动作流畅后即可前往⑤试玩导出。
            </p>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={onGoRefine}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-400/40 bg-amber-500/12 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                去精修校准
                <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={!canPlaytest}
                onClick={onGoPlaytest}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-cyan-400/45 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Gamepad2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                去试玩导出
                <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 8-Dir × N-Frame Matrix */}
      <FrameMatrix
        actionLabel={actionLabel}
        directionMode={directionMode}
        frameCount={frameCount}
        frameSize={frameSize}
        fps={fps}
        isHdSmooth={isHdSmooth}
        framesByDir={framesByDir}
        animatedDirs={animatedDirs}
        offsets={offsets}
        currentDir={currentDir}
        onFocusDir={onSelectDir}
        dirJobStates={dirJobStates}
        videoUrlByDir={videoUrlByDir}
        versionsByDir={versionsByDir}
        activeVersionIdsByDir={activeVersionIdsByDir}
        demoMode={demoMode}
        onGenerateDir={onGenerateDir}
        onEditFrame={onEditFrameInRefine}
        onOpenTrimmer={onOpenTrimmerInRefine}
        onImportVideo={handleTriggerImportVideo}
        onActivateVersion={onActivateVersion}
        onToggleStarVersion={onToggleStarVersion}
        onDeleteVersion={onDeleteVersion}
      />

      {/* 3D Motion Library Dialog */}
      <MotionLibraryDialog
        open={motionLibraryOpen}
        onClose={() => setMotionLibraryOpen(false)}
        motions={motionCatalog}
        pinnedActions={pinnedActions}
        activeAction={activeAction}
        perspective={perspective}
        renderStyle={motionRenderStyle}
        onRenderStyleChange={onMotionRenderStyleChange}
        onSelectMotion={onPinAndSelectMotion}
        demoMode={demoMode}
        onUploadMotion={onUploadMotion}
        onDeleteMotion={onDeleteMotion}
      />
    </div>
  )
}
