import { useRef } from 'react'
import { AlertTriangle, Compass, RefreshCw, Upload } from 'lucide-react'
import {
  CANONICAL_5,
  DIRECTION_MODE_LABELS_ZH,
  DIRECTIONS_8,
  estimateImageUnitUsd,
  type Direction8,
  type DirectionMode,
  type GeminiImageSize,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { ResolutionPicker } from '@/components/ResolutionPicker'

export interface AnchorsParamsTabProps {
  characterId: string | null
  directionMode: DirectionMode
  onDirectionModeChange: (mode: DirectionMode) => void
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  isAsymmetrical?: boolean
  readyAnchorDirs: ReadonlySet<Direction8>
  demoMode: boolean
  anchorsJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onGenerateAnchors: (targetDirections?: Direction8[]) => void | Promise<void>
  onImportExternalTurnaround?: (file: File, cols: 4 | 8) => void | Promise<void>
  onCancelJob: (jobId: string) => void | Promise<void>
}

export function AnchorsParamsTab({
  characterId,
  directionMode,
  onDirectionModeChange,
  imageSize,
  onImageSizeChange,
  isAsymmetrical = false,
  readyAnchorDirs,
  demoMode,
  anchorsJob,
  activeJobs,
  onGenerateAnchors,
  onImportExternalTurnaround,
  onCancelJob,
}: AnchorsParamsTabProps) {
  const importRef = useRef<HTMLInputElement>(null)
  const unitCost = estimateImageUnitUsd(imageSize)
  const canonicalDirs: Direction8[] =
    directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
  const nonSouth = canonicalDirs.filter((d) => d !== 'S')
  const missingDirs = nonSouth.filter((d) => !readyAnchorDirs.has(d))
  const missingAxis = (['N', 'E'] as Direction8[]).filter((d) => !readyAnchorDirs.has(d))
  const hasBack = readyAnchorDirs.has('N')
  const nonBack = nonSouth.filter((d) => d !== 'N')
  const isRunning = anchorsJob?.state === 'running'
  const requestedLocks = characterId ? [`character:${characterId}/anchors`] : undefined

  return (
    <div className="space-y-4 text-xs">
      {/* Direction Strategy */}
      <div className="space-y-2">
        <span className="block font-semibold text-slate-200">方向模式</span>
        <div
          role="group"
          aria-label="8 向锚点方向模式"
          className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-800 bg-[#0D111A] p-1"
        >
          <button
            type="button"
            disabled={isRunning}
            aria-pressed={directionMode === 'mirror_5'}
            onClick={() => onDirectionModeChange('mirror_5')}
            className={`cursor-pointer rounded-md px-2 py-1.5 text-center font-medium transition-colors ${
              directionMode === 'mirror_5'
                ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <div>{DIRECTION_MODE_LABELS_ZH.mirror_5}</div>
            <div className="font-mono text-[10px] opacity-75">4 张 + 免费镜像 3 向</div>
          </button>
          <button
            type="button"
            disabled={isRunning}
            aria-pressed={directionMode === 'full_8'}
            onClick={() => onDirectionModeChange('full_8')}
            className={`cursor-pointer rounded-md px-2 py-1.5 text-center font-medium transition-colors ${
              directionMode === 'full_8'
                ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <div>{DIRECTION_MODE_LABELS_ZH.full_8}</div>
            <div className="font-mono text-[10px] opacity-75">独立 7 张（保左右差）</div>
          </button>
        </div>

        {isAsymmetrical && directionMode === 'mirror_5' && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
            <div className="space-y-1.5">
              <p>角色设定标记了左右非对称特征（如单手武器/肩甲），建议使用「完整 8 向」。</p>
              <button
                type="button"
                onClick={() => onDirectionModeChange('full_8')}
                className="cursor-pointer rounded border border-amber-400/45 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-100 hover:bg-amber-500/30"
              >
                切为完整 8 向
              </button>
            </div>
          </div>
        )}
      </div>

      {/* AI Image Resolution */}
      <div className="border-t border-slate-800/80 pt-3">
        <ResolutionPicker
          label="锚点 AI 出图分辨率"
          value={imageSize}
          onChange={onImageSizeChange}
          costMultiplier={missingDirs.length > 0 ? missingDirs.length : nonSouth.length}
          disabled={isRunning}
        />
      </div>

      {/* Pipeline Explanation */}
      <div className="rounded-lg border border-slate-800/80 bg-[#0D111A] p-2.5 text-[11px] leading-relaxed text-slate-400">
        两波三视图：正面 S 免费复用 → 先生成正背 N 并自动回写背面设定 → 以 S + N 双图参考并行生成其余各向，每完成一个方向立刻落盘新版本。
      </div>

      {/* Generation Actions */}
      <div className="space-y-2 border-t border-slate-800/80 pt-3">
        <GenerateButton
          label={
            hasBack && missingDirs.length > 0
              ? `按 S+N 补齐其余 ${missingDirs.length} 向`
              : `两波生成其余 ${nonSouth.length} 向锚点`
          }
          estimatedCostUsd={(hasBack && missingDirs.length > 0 ? missingDirs.length : nonSouth.length) * unitCost}
          demoMode={demoMode}
          job={anchorsJob}
          requestedLocks={requestedLocks}
          activeJobs={activeJobs}
          onClick={() =>
            onGenerateAnchors(hasBack && missingDirs.length > 0 ? missingDirs : undefined)
          }
          onCancel={anchorsJob ? () => onCancelJob(anchorsJob.id) : undefined}
          fullWidth
        />

        {!demoMode && missingAxis.length > 0 && (
          <GenerateButton
            variant="outline"
            icon={<Compass className="h-3.5 w-3.5" aria-hidden="true" />}
            label={`先出主轴 ${missingAxis.join(' + ')}`}
            estimatedCostUsd={missingAxis.length * unitCost}
            demoMode={demoMode}
            requestedLocks={requestedLocks}
            activeJobs={activeJobs}
            onClick={() => onGenerateAnchors(missingAxis)}
            fullWidth
          />
        )}

        {!demoMode && hasBack && missingDirs.length === 0 && (
          <GenerateButton
            variant="outline"
            icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            label={`保留 S+N 重刷其余 ${nonBack.length} 向`}
            estimatedCostUsd={nonBack.length * unitCost}
            demoMode={demoMode}
            requestedLocks={requestedLocks}
            activeJobs={activeJobs}
            onClick={() => onGenerateAnchors(nonBack)}
            fullWidth
          />
        )}
      </div>

      {/* Optional External Strip Import */}
      {onImportExternalTurnaround && !demoMode && (
        <div className="border-t border-slate-800/80 pt-3">
          <input
            ref={importRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void onImportExternalTurnaround(f, directionMode === 'mirror_5' ? 4 : 8)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            disabled={isRunning}
            onClick={() => importRef.current?.click()}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-[11px] font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white disabled:opacity-45"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导入外部横排转向图 ($0)</span>
          </button>
        </div>
      )}
    </div>
  )
}
