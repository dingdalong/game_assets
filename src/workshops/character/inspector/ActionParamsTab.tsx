import { Film, Play, Sparkles } from 'lucide-react'
import {
  CANONICAL_5,
  DIRECTIONS_8,
  estimateImageUnitUsd,
  estimateVideoUnitUsd,
  isCombatVfxAction,
  resolveActionCanvasScale,
  type ActionChoreographySpec,
  type ActionType,
  type CharacterConfig,
  type Direction8,
  type GeminiImageSize,
  type IdleMotionPreset,
  type MotionClipMeta,
  type MotionRenderStyle,
  type ActionFrameCount,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import type { PixelBuffer } from '@shared/pixelCore'
import { GenerateButton } from '@/components/GenerateButton'
import { ResolutionPicker, VIDEO_RESOLUTION_OPTIONS } from '@/components/ResolutionPicker'
import { ChoreographySection } from './ChoreographySection'

export interface ActionParamsTabProps {
  characterId: string | null
  activeAction: ActionType
  actionLabel: string
  activeMotionMeta: MotionClipMeta | null
  config: CharacterConfig
  onConfigChange: (next: CharacterConfig) => void
  choreography: ActionChoreographySpec
  onUpdateChoreography: (patch: Partial<ActionChoreographySpec>) => void
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  targetSize: number
  readyCanonicalDirs: Direction8[]
  effectiveHeroDir: Direction8 | null
  heroDirFrames: PixelBuffer[]
  effectiveHeroPeakIdx: number
  isHdSmooth: boolean
  activeScaleClamped: boolean
  apiKeyMissing: boolean
  actionJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onGenerateDirections: (dirs: Direction8[]) => void | Promise<void>
  onCancelJob: (jobId: string) => void | Promise<void>
}

export function ActionParamsTab({
  characterId,
  activeAction,
  actionLabel,
  activeMotionMeta,
  config,
  onConfigChange,
  choreography,
  onUpdateChoreography,
  imageSize,
  onImageSizeChange,
  targetSize,
  readyCanonicalDirs,
  effectiveHeroDir,
  heroDirFrames,
  effectiveHeroPeakIdx,
  isHdSmooth,
  activeScaleClamped,
  apiKeyMissing,
  actionJob,
  activeJobs,
  onGenerateDirections,
  onCancelJob,
}: ActionParamsTabProps) {
  const isNb3Mocap = config.actionEngine === 'nb3_mocap_strip'
  const isOmni =
    !isNb3Mocap &&
    (config.actionFrameCount === 8 || config.actionEngine === 'video_omni' || activeAction !== 'walk')
  const canonicalDirs: Direction8[] =
    config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
  const readySet = new Set(readyCanonicalDirs)
  const missingDirs = canonicalDirs.filter((d) => !readySet.has(d))
  const batchDirs = missingDirs.length > 0 ? missingDirs : canonicalDirs

  const useMultiView = config.useMultiViewVideoRef ?? true
  const useMotionTpl = config.useMotionTemplate ?? true
  const motionRenderStyle: MotionRenderStyle = config.motionRenderStyle || 'openpose'
  const isCombatCandidate = isCombatVfxAction(activeAction, activeMotionMeta)
  const isIdleMicro =
    activeMotionMeta?.amplitudeTier === 'micro' || activeAction === 'idle'
  const isWideCandidate =
    activeMotionMeta?.framingProfile === 'wide_attack' ||
    activeAction === 'attack' ||
    activeScaleClamped
  const activeCanvasScale = resolveActionCanvasScale(
    activeAction,
    config.actionCanvasScales,
    activeMotionMeta?.framingProfile
  )
  const activeIdlePreset: IdleMotionPreset = config.idleMotionPreset || 'micro_calm'

  const perDirCostUsd = isOmni
    ? estimateVideoUnitUsd(config.videoResolution || '720p', 3, {
        multiViewRef: useMultiView,
        motionTemplate: useMotionTpl,
        heroAttackRef: isCombatCandidate && choreography.vfxMode === 'unified_baked_vfx',
      })
    : isNb3Mocap
      ? estimateImageUnitUsd(imageSize === '4K' ? '4K' : '2K')
      : config.actionFrameCount === 4
        ? estimateImageUnitUsd(imageSize) * 2
        : estimateImageUnitUsd(imageSize)

  const isRunning = actionJob?.state === 'running'
  const requestedLocks = characterId
    ? [`character:${characterId}/actions/${activeAction}`]
    : undefined

  return (
    <div className="space-y-4 text-xs">
      {/* Engine & Frame Count */}
      <div className="space-y-2">
        <span className="block font-semibold text-slate-200">生成引擎与帧数</span>
        <div className="grid grid-cols-1 gap-1.5">
          {(
            [
              {
                key: 'omni_8',
                count: 8 as ActionFrameCount,
                engine: 'video_omni' as const,
                label: '8 帧 · AI 生视频 (Omni)',
                sub: '流畅自然，支持任意动作与视频重抽',
              },
              {
                key: 'mocap_6',
                count: 6 as ActionFrameCount,
                engine: 'nb3_mocap_strip' as const,
                label: '6 帧 · NB3 四色 3D 动捕条',
                sub: '原生透明底直出，省 4× 费用',
              },
              {
                key: 'mocap_8',
                count: 8 as ActionFrameCount,
                engine: 'nb3_mocap_strip' as const,
                label: '8 帧 · NB3 四色 3D 动捕条',
                sub: '原生透明底直出，适合大跨步动作',
              },
              {
                key: 'kf_4',
                count: 4 as ActionFrameCount,
                engine: 'keyframe_image' as const,
                label: '4 帧 · NB3 对比关键帧',
                sub: '经典复古像素 4 帧行走',
              },
            ] as const
          ).map((opt) => {
            const active =
              config.actionFrameCount === opt.count &&
              (opt.engine === 'video_omni'
                ? isOmni
                : opt.engine === 'nb3_mocap_strip'
                  ? isNb3Mocap
                  : !isOmni && !isNb3Mocap)
            return (
              <button
                key={opt.key}
                type="button"
                disabled={isRunning}
                aria-pressed={active}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    actionFrameCount: opt.count,
                    actionEngine: opt.engine,
                  })
                }
                className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-left transition-colors disabled:opacity-50 ${
                  active
                    ? opt.engine === 'nb3_mocap_strip'
                      ? 'border-emerald-400/65 bg-emerald-500/15 text-emerald-100'
                      : 'border-cyan-400/65 bg-cyan-500/15 text-cyan-100'
                    : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="font-medium">{opt.label}</div>
                <div className="text-[10px] text-slate-400">{opt.sub}</div>
              </button>
            )
          })}
        </div>
      </div>

      {/* Video or Image Resolution */}
      <div className="border-t border-slate-800/80 pt-3">
        {isOmni ? (
          <div className="space-y-3">
            <ResolutionPicker
              label="Omni 视频画质"
              options={VIDEO_RESOLUTION_OPTIONS}
              value={config.videoResolution || '720p'}
              onChange={(res) =>
                onConfigChange({ ...config, videoResolution: res, actionEngine: 'video_omni' })
              }
              disabled={isRunning}
            />

            <div className="space-y-2">
              <span className="block text-[11px] font-medium text-slate-400">视频引导约束</span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={isRunning}
                  aria-pressed={useMultiView}
                  onClick={() =>
                    onConfigChange({ ...config, useMultiViewVideoRef: !useMultiView })
                  }
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium ${
                    useMultiView
                      ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400'
                  }`}
                >
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  <span>多图锁人设 {useMultiView ? '开' : '关'}</span>
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  aria-pressed={useMotionTpl}
                  onClick={() =>
                    onConfigChange({ ...config, useMotionTemplate: !useMotionTpl })
                  }
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium ${
                    useMotionTpl
                      ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400'
                  }`}
                >
                  <Film className="h-3 w-3" aria-hidden="true" />
                  <span>动作模板 {useMotionTpl ? '开' : '关'}</span>
                </button>
              </div>
              {useMotionTpl && (
                <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                  {(
                    [
                      { id: 'openpose', label: 'OpenPose (推荐)' },
                      { id: 'clay_mannequin', label: '3D 素模' },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      disabled={isRunning}
                      aria-pressed={motionRenderStyle === st.id}
                      onClick={() => onConfigChange({ ...config, motionRenderStyle: st.id })}
                      className={`cursor-pointer rounded py-1 font-medium ${
                        motionRenderStyle === st.id
                          ? 'bg-cyan-500/20 text-cyan-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <ResolutionPicker
            label="NB3 出图分辨率"
            value={imageSize}
            onChange={onImageSizeChange}
            disabled={isRunning}
          />
        )}
      </div>

      {/* Idle Micro-Amplitude Preset */}
      {isIdleMicro && (
        <div className="space-y-1.5 border-t border-slate-800/80 pt-3">
          <span className="block font-medium text-emerald-300">待机振幅约束</span>
          <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
            {(
              [
                { id: 'micro_calm' as IdleMotionPreset, label: '极克制微呼吸' },
                { id: 'gentle_breeze' as IdleMotionPreset, label: '轻风微拂' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={isRunning}
                aria-pressed={activeIdlePreset === opt.id}
                onClick={() => onConfigChange({ ...config, idleMotionPreset: opt.id })}
                className={`cursor-pointer rounded py-1 font-medium ${
                  activeIdlePreset === opt.id
                    ? 'bg-emerald-500/20 text-emerald-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Wide Attack Canvas Multiplier */}
      {isWideCandidate && (
        <div className="space-y-1.5 border-t border-slate-800/80 pt-3">
          <span className="block font-medium text-amber-300">宽幅动作画布倍率 ($0)</span>
          <div className="grid grid-cols-3 gap-1 rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
            {([1, 1.5, 2] as const).map((mult) => (
              <button
                key={mult}
                type="button"
                aria-pressed={activeCanvasScale === mult}
                onClick={() =>
                  onConfigChange({
                    ...config,
                    actionCanvasScales: {
                      ...(config.actionCanvasScales || {}),
                      [activeAction]: mult,
                    },
                  })
                }
                className={`cursor-pointer rounded py-1 font-mono font-medium ${
                  activeCanvasScale === mult
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {mult}× ({Math.round(targetSize * mult)}px)
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Combat Choreography & VFX Section */}
      {isCombatCandidate && isOmni && (
        <div className="border-t border-slate-800/80 pt-3">
          <ChoreographySection
            choreography={choreography}
            onUpdate={onUpdateChoreography}
            completedCanonicalDirs={readyCanonicalDirs}
            effectiveHeroDir={effectiveHeroDir}
            heroDirFrames={heroDirFrames}
            effectiveHeroPeakIdx={effectiveHeroPeakIdx}
            isHdSmooth={isHdSmooth}
            disabled={isRunning}
          />
        </div>
      )}

      {/* Generation CTAs */}
      <div className="space-y-2 border-t border-slate-800/80 pt-3">
        <GenerateButton
          label={
            missingDirs.length > 0 && readyCanonicalDirs.length > 0
              ? `补齐「${actionLabel}」剩余 ${missingDirs.length} 向`
              : readyCanonicalDirs.length === canonicalDirs.length
                ? `重刷全部 ${canonicalDirs.length} 向「${actionLabel}」`
                : `生成「${actionLabel}」(${canonicalDirs.length} 主向)`
          }
          estimatedCostUsd={batchDirs.length * perDirCostUsd}
          apiKeyMissing={apiKeyMissing}
          job={actionJob}
          requestedLocks={requestedLocks}
          activeJobs={activeJobs}
          onClick={() => onGenerateDirections(batchDirs)}
          onCancel={actionJob ? () => onCancelJob(actionJob.id) : undefined}
          fullWidth
        />

        {!apiKeyMissing && (
          <GenerateButton
            variant="outline"
            icon={<Play className="h-3.5 w-3.5" aria-hidden="true" />}
            label={readySet.has('E') ? '单独重刷侧面 E' : '先低成本试跑侧面 E'}
            estimatedCostUsd={perDirCostUsd}
            apiKeyMissing={apiKeyMissing}
            requestedLocks={
              characterId ? [`character:${characterId}/actions/${activeAction}/E`] : undefined
            }
            activeJobs={activeJobs}
            onClick={() => onGenerateDirections(['E'])}
            fullWidth
          />
        )}
      </div>
    </div>
  )
}
