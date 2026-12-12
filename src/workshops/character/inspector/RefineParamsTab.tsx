import { ShieldCheck, Sparkles } from 'lucide-react'
import type { ActionType } from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { useStudioPricing } from '@/hooks/useStudioPricing'

export interface RefineParamsTabProps {
  characterId: string | null
  hasAnchors: boolean
  hasActiveActionFrames: boolean
  activeAction: ActionType
  actionLabel: string
  calibratedAnchorCount: number
  totalCanonicalAnchors: number
  calibratedActionCount: number
  totalReadyActionDirs: number
  apiKeyMissing: boolean
  calibrateJob: JobRecord | null
  qaJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onCalibrateAnchors: () => void | Promise<void>
  onCalibrateAction: () => void | Promise<void>
  onRunQA: () => void | Promise<void>
  onCancelJob: (jobId: string) => void | Promise<void>
}

export function RefineParamsTab({
  characterId,
  hasAnchors,
  hasActiveActionFrames,
  activeAction,
  actionLabel,
  calibratedAnchorCount,
  totalCanonicalAnchors,
  calibratedActionCount,
  totalReadyActionDirs,
  apiKeyMissing,
  calibrateJob,
  qaJob,
  activeJobs,
  onCalibrateAnchors,
  onCalibrateAction,
  onRunQA,
  onCancelJob,
}: RefineParamsTabProps) {
  const { estimateText } = useStudioPricing()
  const calibrateEstUsd = estimateText('sprite_calibrate', {
    imageCount: 1,
    expectedOutputTokens: 900,
  })
  const qaEstUsd = estimateText('single_audit', { imageCount: 1, expectedOutputTokens: 900 })
  const calLocks = characterId ? [`character:${characterId}/calibrate`] : undefined
  const qaLocks = characterId ? [`character:${characterId}/qa`] : undefined

  return (
    <div className="space-y-4 text-xs">
      <div className="rounded-lg border border-amber-500/25 bg-amber-500/8 p-3 text-[11px] leading-relaxed text-amber-100/90">
        左侧三个精修工具（标尺定标、单帧像素修补、视频裁剪）均为 <strong>本地 $0</strong> 操作；以下按钮可一键触发服务端 AI 批量视觉定标与动作质检。
      </div>

      {/* AI Batch Calibration */}
      <div className="space-y-2.5 border-t border-slate-800/80 pt-3">
        <div className="font-semibold text-slate-200">AI 批量视觉定标</div>
        <p className="text-[11px] text-slate-400">
          自动排除高举长枪/武器/光环干扰，一次性拟合核心头顶、靴底与重心线，并保留已手动锁定的方向。
        </p>

        <GenerateButton
          label={
            calibratedAnchorCount > 0
              ? `重跑 8 向锚点 AI 定标 (${calibratedAnchorCount}/${totalCanonicalAnchors})`
              : '批量 AI 定标 8 向锚点'
          }
          icon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          estimatedCostUsd={calibrateEstUsd}
          apiKeyMissing={apiKeyMissing}
          disabled={!hasAnchors}
          disabledReason={!hasAnchors ? '请先完成 ① 8 向锚点生成' : undefined}
          job={calibrateJob}
          requestedLocks={calLocks}
          activeJobs={activeJobs}
          onClick={onCalibrateAnchors}
          onCancel={calibrateJob ? () => onCancelJob(calibrateJob.id) : undefined}
          fullWidth
        />

        <GenerateButton
          variant="outline"
          label={
            calibratedActionCount > 0
              ? `重跑「${actionLabel}」AI 定标 (${calibratedActionCount}/${totalReadyActionDirs})`
              : `批量 AI 定标「${actionLabel}」动作`
          }
          icon={<Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
          estimatedCostUsd={calibrateEstUsd}
          apiKeyMissing={apiKeyMissing}
          disabled={!hasActiveActionFrames}
          disabledReason={!hasActiveActionFrames ? `动作「${activeAction}」尚未生成帧序列` : undefined}
          requestedLocks={calLocks}
          activeJobs={activeJobs}
          onClick={onCalibrateAction}
          fullWidth
        />
      </div>

      {/* AI Vision QA */}
      <div className="space-y-2.5 border-t border-slate-800/80 pt-3">
        <div className="font-semibold text-slate-200">AI 动作视觉质检 (QA)</div>
        <p className="text-[11px] text-slate-400">
          检查「{actionLabel}」全 8 向精灵总表的服装一致性、轮廓清晰度与帧间跳变，结果直接呈现在中间区体检横幅中。
        </p>
        <GenerateButton
          variant="secondary"
          label={`运行「${actionLabel}」视觉 QA`}
          icon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}
          estimatedCostUsd={qaEstUsd}
          apiKeyMissing={apiKeyMissing}
          disabled={!hasActiveActionFrames}
          disabledReason={!hasActiveActionFrames ? `动作「${actionLabel}」尚未生成` : undefined}
          job={qaJob}
          requestedLocks={qaLocks}
          activeJobs={activeJobs}
          onClick={onRunQA}
          onCancel={qaJob ? () => onCancelJob(qaJob.id) : undefined}
          fullWidth
        />
      </div>
    </div>
  )
}
