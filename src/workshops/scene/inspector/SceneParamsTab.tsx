import { Grid, Layers, Lock, Map as MapIcon, Palette, Sparkles } from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import type { SceneStepId } from '@shared/pipelines'
import {
  estimateImageUnitUsd,
  SCENE_BIOME_PRESETS,
  type GeminiImageSize,
  type SceneAspectRatio,
  type SceneAutoTileMode,
  type SceneRecord,
  type StylePack,
} from '@shared/types'
import { GenerateButton } from '@/components/GenerateButton'
import { ResolutionPicker } from '@/components/ResolutionPicker'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { cn } from '@/lib/utils'

export interface SceneParamsTabProps {
  scene: SceneRecord
  currentStep: SceneStepId
  activeStylePack: StylePack | null
  imageSize: GeminiImageSize
  onImageSizeChange: (size: GeminiImageSize) => void
  matchMasterForTile: boolean
  onMatchMasterForTileChange: (next: boolean) => void
  autoTileMode: SceneAutoTileMode
  onAutoTileModeChange: (mode: SceneAutoTileMode) => void
  autoTilePrompt: string
  onAutoTilePromptChange: (val: string) => void
  decomposeCount: number | 'auto'
  onDecomposeCountChange: (cnt: number | 'auto') => void
  apiKeyMissing: boolean
  masterJob: JobRecord | null
  tileJob: JobRecord | null
  autotileJob: JobRecord | null
  decomposeJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  submitting: boolean
  onPatchDraft: (patch: Partial<SceneRecord>) => void
  onGenerateMaster: () => Promise<void>
  onGenerateTile: () => Promise<void>
  onGenerateAutotile: () => Promise<void>
  onDecomposeLayers: (layerCount: number | 'auto') => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onOpenStyleLab?: () => void
  onSelectStep: (step: SceneStepId) => void
}

export function SceneParamsTab({
  scene,
  currentStep,
  activeStylePack,
  imageSize,
  onImageSizeChange,
  matchMasterForTile,
  onMatchMasterForTileChange,
  autoTileMode,
  onAutoTileModeChange,
  autoTilePrompt,
  onAutoTilePromptChange,
  decomposeCount,
  onDecomposeCountChange,
  apiKeyMissing,
  masterJob,
  tileJob,
  autotileJob,
  decomposeJob,
  activeJobs,
  submitting,
  onPatchDraft,
  onGenerateMaster,
  onGenerateTile,
  onGenerateAutotile,
  onDecomposeLayers,
  onCancelJob,
  onOpenStyleLab,
  onSelectStep,
}: SceneParamsTabProps) {
  const { estimateImage, estimateText } = useStudioPricing()
  const unitCost = estimateImage(imageSize, 'scene_master')
  const decomposeUnitCost = estimateImage(imageSize, 'scene_decompose')
  const estimatedLayerCount = decomposeCount === 'auto' ? 4 : decomposeCount
  const decomposeCostUsd = Number(
    (
      decomposeUnitCost * estimatedLayerCount +
      estimateText('scene_plan', { imageCount: 1, expectedOutputTokens: 1200 }) +
      estimateText('scene_audit', { imageCount: estimatedLayerCount, expectedOutputTokens: 900 })
    ).toFixed(4)
  )

  const sceneLock = scene.id ? [`scene:${scene.id}`] : undefined
  const tileLock = scene.id ? [`scene:${scene.id}/tile`] : undefined
  const autotileLock = scene.id ? [`scene:${scene.id}/autotile`] : undefined
  const layersLock = scene.id ? [`scene:${scene.id}/layers`] : undefined

  const effectiveAutoTilePrompt =
    autoTilePrompt.trim() || scene.tilePrompt.trim() || scene.masterPrompt.trim()

  return (
    <div className="@container min-w-0 space-y-4">
      {/* Scene identity + locked style pack */}
      <section className="space-y-2.5">
        <div className="space-y-1">
          <label htmlFor="pf-scene-name" className="text-[11px] font-medium text-slate-300">
            场景名称
          </label>
          <input
            id="pf-scene-name"
            type="text"
            value={scene.name}
            onChange={(e) => onPatchDraft({ name: e.target.value })}
            placeholder="例：晨雾翡翠古林"
            className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-cyan-400"
          />
        </div>

        <div className="space-y-1">
          <span className="block text-[11px] font-medium text-slate-300">项目锁定画风包</span>
          <div className="flex items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-950/15 px-2.5 py-1.5 text-xs">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-amber-200">
              <Lock className="size-3 shrink-0 text-amber-300" aria-hidden="true" />
              <span className="truncate">
                {activeStylePack
                  ? `${activeStylePack.name} (${activeStylePack.techSpecs.artRoute === 'pixel' ? '像素' : '高清 2D'})`
                  : '内置默认画风'}
              </span>
            </span>
            {onOpenStyleLab && activeStylePack && (
              <button
                type="button"
                onClick={onOpenStyleLab}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[10px] font-medium text-amber-300 hover:text-amber-100"
              >
                <Palette className="size-2.5" aria-hidden="true" />
                <span>风格</span>
              </button>
            )}
          </div>
        </div>

        <ResolutionPicker
          value={imageSize}
          onChange={onImageSizeChange}
          label="出图分辨率"
          layout="segmented"
        />
      </section>

      {/* Step 1: Master / Tile / AutoTile generators */}
      {currentStep === 'master' && (
        <>
          {/* Quick Biome Presets */}
          <section className="space-y-1.5 border-t border-slate-800/80 pt-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
              <MapIcon className="size-3 text-emerald-300" aria-hidden="true" />
              <span>快捷主题模板（一键填入描述）</span>
            </div>
            <div className="grid grid-cols-1 gap-1.5 @[280px]:grid-cols-2">
              {SCENE_BIOME_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    onPatchDraft({
                      name: scene.name.startsWith('关卡场景') || scene.name === '新建场景包'
                        ? preset.label
                        : scene.name,
                      masterPrompt: preset.masterPrompt,
                      tilePrompt: preset.tilePrompt,
                    })
                  }
                  className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-left transition-colors hover:border-emerald-500/50 hover:bg-emerald-500/8"
                >
                  <div className="truncate text-[11px] font-semibold text-slate-200">
                    {preset.label}
                  </div>
                  <div className="truncate text-[10px] text-slate-500">{preset.desc}</div>
                </button>
              ))}
            </div>
          </section>

          {/* Part A: Master Scene */}
          <section className="space-y-2.5 rounded-lg border border-emerald-500/25 bg-[#0D111A] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-emerald-200">① 整张场景定调图</span>
              <div
                role="radiogroup"
                aria-label="场景画幅比例"
                className="flex items-center gap-1 text-[10px]"
              >
                {(['16:9', '1:1'] as SceneAspectRatio[]).map((ar) => (
                  <button
                    key={ar}
                    type="button"
                    role="radio"
                    aria-checked={scene.aspectRatio === ar}
                    onClick={() => onPatchDraft({ aspectRatio: ar })}
                    className={cn(
                      'cursor-pointer rounded border px-2 py-0.5 font-mono transition-colors',
                      scene.aspectRatio === ar
                        ? 'border-emerald-400/70 bg-emerald-500/18 text-emerald-100'
                        : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                    )}
                  >
                    {ar}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              aria-label="整张场景画面描述"
              rows={3}
              value={scene.masterPrompt}
              onChange={(e) => onPatchDraft({ masterPrompt: e.target.value })}
              placeholder="描述前景可通行地面、中景柱子/古树/建筑、远景层次（自动套用背景降饱和退让 25%、不含角色）"
              className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-emerald-400"
            />

            <GenerateButton
              label={scene.masterUrl ? '重新生成场景定调图' : '生成整张场景定调图'}
              icon={<Sparkles className="size-3.5" aria-hidden="true" />}
              estimatedCostUsd={unitCost}
              apiKeyMissing={apiKeyMissing}
              job={masterJob}
              activeJobs={activeJobs}
              requestedLocks={sceneLock}
              submitting={submitting}
              disabled={!scene.masterPrompt.trim()}
              disabledReason={!scene.masterPrompt.trim() ? '请先输入场景描述或点选上方模板' : null}
              onClick={onGenerateMaster}
              onCancel={masterJob ? () => onCancelJob(masterJob.id) : undefined}
              fullWidth
            />
          </section>

          {/* Part B: Seamless Ground Tile */}
          <section className="space-y-2.5 rounded-lg border border-cyan-500/25 bg-[#0D111A] p-3">
            <span className="block text-xs font-semibold text-cyan-200">
              ② 无缝拼接地砖（1:1 四边无缝）
            </span>
            <textarea
              aria-label="无缝地面材质描述"
              rows={2}
              value={scene.tilePrompt}
              onChange={(e) => onPatchDraft({ tilePrompt: e.target.value })}
              placeholder="例：风化青灰色古石板地面，石缝间点缀克制青苔与细土，低对比退让"
              className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-cyan-400"
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={matchMasterForTile}
                onChange={(e) => onMatchMasterForTileChange(e.target.checked)}
                className="cursor-pointer accent-cyan-400"
              />
              <span>自动对齐上方场景主色调</span>
            </label>
            <GenerateButton
              label={scene.tileUrl ? '重新生成无缝地砖' : '生成无缝地砖'}
              icon={<Grid className="size-3.5" aria-hidden="true" />}
              estimatedCostUsd={unitCost}
              apiKeyMissing={apiKeyMissing}
              job={tileJob}
              activeJobs={activeJobs}
              requestedLocks={tileLock}
              submitting={submitting}
              disabled={!scene.tilePrompt.trim()}
              disabledReason={!scene.tilePrompt.trim() ? '请先输入无缝地砖材质描述' : null}
              onClick={onGenerateTile}
              onCancel={tileJob ? () => onCancelJob(tileJob.id) : undefined}
              variant="secondary"
              fullWidth
            />
          </section>

          {/* Part C: Auto-Tile Kit */}
          <section className="space-y-2.5 rounded-lg border border-violet-500/25 bg-[#0D111A] p-3">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-xs font-semibold text-violet-200">③ 自动砖块套装</span>
              <div className="inline-flex items-center gap-0.5 rounded border border-slate-800 bg-[#111622] p-0.5 text-[10px]">
                <button
                  type="button"
                  aria-pressed={autoTileMode === 'island_3x3'}
                  onClick={() => onAutoTileModeChange('island_3x3')}
                  className={cn(
                    'cursor-pointer rounded px-2 py-0.5 font-medium',
                    autoTileMode === 'island_3x3'
                      ? 'bg-violet-500/25 text-violet-100'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  3×3 岛屿
                </button>
                <button
                  type="button"
                  aria-pressed={autoTileMode === 'platform_3tile'}
                  onClick={() => onAutoTileModeChange('platform_3tile')}
                  className={cn(
                    'cursor-pointer rounded px-2 py-0.5 font-medium',
                    autoTileMode === 'platform_3tile'
                      ? 'bg-violet-500/25 text-violet-100'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  3 格平台
                </button>
              </div>
            </div>

            <input
              type="text"
              aria-label="自动砖块或平台材质描述"
              value={autoTilePrompt}
              onChange={(e) => onAutoTilePromptChange(e.target.value)}
              placeholder={
                scene.tilePrompt.trim()
                  ? `留空沿用地砖描述（${scene.tilePrompt.trim().slice(0, 18)}…）`
                  : autoTileMode === 'platform_3tile'
                    ? '例：长满青苔的古遗迹石质浮空平台'
                    : '例：青绿草皮覆盖的崖岸石台岛屿'
              }
              className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-violet-400"
            />

            <GenerateButton
              label={
                autoTileMode === 'platform_3tile' ? '生成 3 格横版平台' : '生成 3×3 自动砖 (含 47 瓦片预览)'
              }
              icon={<Layers className="size-3.5" aria-hidden="true" />}
              estimatedCostUsd={unitCost}
              apiKeyMissing={apiKeyMissing}
              job={autotileJob}
              activeJobs={activeJobs}
              requestedLocks={autotileLock}
              submitting={submitting}
              disabled={!effectiveAutoTilePrompt}
              disabledReason={!effectiveAutoTilePrompt ? '请输入自动砖、地砖或场景描述' : null}
              onClick={onGenerateAutotile}
              onCancel={autotileJob ? () => onCancelJob(autotileJob.id) : undefined}
              variant="secondary"
              fullWidth
            />
          </section>
        </>
      )}

      {/* Step 2: Decompose Controls */}
      {currentStep === 'layers' && (
        <section className="space-y-3 border-t border-slate-800/80 pt-3">
          <div className="text-xs font-semibold text-emerald-200">多图层互斥拆解参数</div>
          <div className="grid grid-cols-2 gap-1.5">
            {(['auto', 3, 4, 5] as Array<number | 'auto'>).map((cnt) => (
              <button
                key={String(cnt)}
                type="button"
                aria-pressed={decomposeCount === cnt}
                onClick={() => onDecomposeCountChange(cnt)}
                className={cn(
                  'cursor-pointer rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors',
                  decomposeCount === cnt
                    ? 'border-emerald-400/60 bg-emerald-500/18 text-emerald-100'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                )}
              >
                {cnt === 'auto' ? '智能 (3–5 层)' : `固定拆 ${cnt} 层`}
              </button>
            ))}
          </div>

          <GenerateButton
            label={scene.layers.length > 0 ? '重新互斥拆解（保留旧批次）' : '一键互斥拆图层'}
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
            fullWidth
          />

          <p className="text-[11px] leading-relaxed text-slate-500">
            每次重新拆层前，系统都会自动把当前图层集合打包存为「拆层批次」版本，随时可在右侧「版本」页一键无损回退。
          </p>
        </section>
      )}

      {/* Step 3: Playtest quick context */}
      {currentStep === 'playtest' && (
        <section className="space-y-2.5 border-t border-slate-800/80 pt-3 text-xs">
          <div className="font-semibold text-slate-200">场景元数据摘要</div>
          <div className="space-y-1.5 rounded-lg border border-slate-800 bg-[#0D111A] p-2.5 text-[11px] text-slate-400">
            <div className="flex justify-between">
              <span>画幅比例</span>
              <span className="font-mono text-slate-200">{scene.aspectRatio}</span>
            </div>
            <div className="flex justify-between">
              <span>拆解图层</span>
              <span className="font-mono text-slate-200">{scene.layers.length} 层</span>
            </div>
            <div className="flex justify-between">
              <span>独立物件</span>
              <span className="font-mono text-slate-200">{scene.props.length} 件</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onSelectStep('master')}
              className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:border-slate-700 hover:text-white"
            >
              返回① 定调
            </button>
            <button
              type="button"
              onClick={() => onSelectStep('layers')}
              className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:border-slate-700 hover:text-white"
            >
              返回② 分层
            </button>
          </div>
        </section>
      )}
    </div>
  )
}
