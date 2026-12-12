import { Download, Lock, Palette, RefreshCw, RotateCcw, Ruler, Sparkles, SunMedium } from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  estimateImageUnitUsd,
  type GeminiImageSize,
  type RelightMoodId,
  type SceneRecord,
  type WorldMetricsSpec,
} from '@shared/types'
import { GenerateButton } from '@/components/GenerateButton'
import { Switch } from '@/components/ui/switch'
import {
  buildGodot4Relight2DShader,
  buildUnityUrpRelight2DShader,
  RELIGHT_MOOD_ORDER,
  RELIGHT_MOOD_PRESETS,
} from '@/lib/relight2d'
import { cn } from '@/lib/utils'
import { triggerBlobDownload, triggerUrlDownload } from '../sceneHelpers'

export interface ScenePostRelightTabProps {
  scene: SceneRecord
  worldMetrics: WorldMetricsSpec
  allowSceneRelight: boolean
  relightMood: RelightMoodId
  onRelightMoodChange: (mood: RelightMoodId) => void
  lanternOn: boolean
  onLanternChange: (next: boolean) => void
  showRulerOverlay: boolean
  onShowRulerOverlayChange: (next: boolean) => void
  showHitbox: boolean
  onShowHitboxChange: (next: boolean) => void
  showShadow: boolean
  onShowShadowChange: (next: boolean) => void
  charScale: number
  onCharScaleChange: (next: number) => void
  imageSize: GeminiImageSize
  apiKeyMissing: boolean
  relightJob: JobRecord | null
  latestRelightJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  submitting: boolean
  retrying: boolean
  onPatchDraft: (patch: Partial<SceneRecord>) => void
  onTriggerRelight: (params?: {
    mood?: RelightMoodId | 'pbr'
    imageSize?: GeminiImageSize
    layerIds?: string[]
    includeMaster?: boolean
  }) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onRetryJob: (jobId: string) => Promise<void>
  onOpenStyleLab?: () => void
}

export function ScenePostRelightTab({
  scene,
  worldMetrics,
  allowSceneRelight,
  relightMood,
  onRelightMoodChange,
  lanternOn,
  onLanternChange,
  showRulerOverlay,
  onShowRulerOverlayChange,
  showHitbox,
  onShowHitboxChange,
  showShadow,
  onShowShadowChange,
  charScale,
  onCharScaleChange,
  imageSize,
  apiKeyMissing,
  relightJob,
  latestRelightJob,
  activeJobs,
  submitting,
  retrying,
  onPatchDraft,
  onTriggerRelight,
  onCancelJob,
  onRetryJob,
  onOpenStyleLab,
}: ScenePostRelightTabProps) {
  const effectiveSceneHeroes = scene.sceneHeightHeroes ?? worldMetrics.sceneHeightHeroes
  const effectiveTileSpan = scene.tileSpanUnits ?? worldMetrics.tileSpanUnits
  const layersLock = scene.id ? [`scene:${scene.id}/layers`] : undefined

  const relightTargetCount = scene.layers.length > 0 ? scene.layers.length + 1 : 1
  const relightCostUsd = Number(
    (estimateImageUnitUsd('1K') * 3 * relightTargetCount).toFixed(4)
  )
  void imageSize

  const canRetryLatest = Boolean(
    !relightJob &&
      latestRelightJob &&
      (latestRelightJob.state === 'partial' ||
        latestRelightJob.state === 'failed' ||
        latestRelightJob.state === 'interrupted')
  )

  return (
    <div className="@container min-w-0 space-y-4 text-xs">
      {/* 1. HD-2D Real-Time Lighting & PBR Relight */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-amber-200">
            <SunMedium className="size-3.5" aria-hidden="true" />
            <span>HD-2D 实时光照 & 重光照</span>
          </div>
          {allowSceneRelight && (
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
              {scene.relightMaps?.normalUrl ? 'PBR 贴图' : '程序浮雕'}
            </span>
          )}
        </div>

        {!allowSceneRelight ? (
          <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-3 text-[11px] text-slate-400">
            <div className="flex items-start gap-1.5">
              <Lock className="mt-0.5 size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
              <span>当前项目风格包未开启「场景 2.5D 法线与实时打光」能力。</span>
            </div>
            {onOpenStyleLab && (
              <button
                type="button"
                onClick={onOpenStyleLab}
                className="inline-flex cursor-pointer items-center gap-1 font-medium text-amber-300 hover:text-amber-200"
              >
                <Palette className="size-3" aria-hidden="true" />
                <span>去风格实验室开启此能力 →</span>
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-3 rounded-lg border border-amber-500/25 bg-[#0D111A] p-3">
            <div className="grid grid-cols-2 gap-1.5">
              {RELIGHT_MOOD_ORDER.map((mId) => {
                const m = RELIGHT_MOOD_PRESETS[mId]
                const active = relightMood === mId
                return (
                  <button
                    key={mId}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onRelightMoodChange(mId)}
                    className={cn(
                      'cursor-pointer rounded-md border px-2 py-1.5 text-left transition-colors',
                      active
                        ? 'border-amber-400/60 bg-amber-500/18 text-amber-100'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                    )}
                  >
                    <div className="text-[11px] font-semibold">
                      {mId === 'off' ? '昼 / 原画' : m.labelZh}
                    </div>
                    <div className="truncate text-[10px] text-slate-400">{m.shortDesc}</div>
                  </button>
                )
              })}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2">
              <label htmlFor="pf-scene-lantern" className="cursor-pointer text-[11px] text-slate-300">
                🏮 提灯跟随点光源
              </label>
              <Switch
                id="pf-scene-lantern"
                checked={lanternOn}
                onCheckedChange={(checked) => {
                  onLanternChange(checked)
                  if (checked && relightMood === 'off') onRelightMoodChange('candle')
                }}
              />
            </div>

            <GenerateButton
              label={
                scene.relightMaps?.normalUrl
                  ? '重生成重光照 / PBR 贴图'
                  : '生成多氛围重光照 / PBR 贴图'
              }
              icon={<Sparkles className="size-3.5" aria-hidden="true" />}
              estimatedCostUsd={relightCostUsd}
              apiKeyMissing={apiKeyMissing}
              job={relightJob}
              activeJobs={activeJobs}
              requestedLocks={layersLock}
              submitting={submitting}
              disabled={!scene.masterUrl}
              disabledReason={!scene.masterUrl ? '请先完成场景定调图' : null}
              onClick={() =>
                onTriggerRelight({
                  mood: relightMood === 'off' ? 'golden' : relightMood,
                  imageSize: '1K',
                })
              }
              onCancel={relightJob ? () => onCancelJob(relightJob.id) : undefined}
              variant="secondary"
              fullWidth
            />

            {canRetryLatest && latestRelightJob && (
              <button
                type="button"
                disabled={retrying || apiKeyMissing}
                title={apiKeyMissing ? '配置 Gemini API Key 后可用' : undefined}
                onClick={() => void onRetryJob(latestRelightJob.id)}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-amber-400/50 bg-amber-500/15 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className={cn('size-3', retrying && 'animate-spin')} aria-hidden="true" />
                <span>仅重试上次失败的重光照层</span>
              </button>
            )}

            <div className="flex flex-wrap gap-1.5 border-t border-slate-800/80 pt-2">
              {scene.relightMaps?.normalUrl && (
                <button
                  type="button"
                  onClick={() =>
                    triggerUrlDownload(scene.relightMaps!.normalUrl!, `${scene.id}_normals.png`)
                  }
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-cyan-400/50"
                >
                  <Download className="size-2.5" aria-hidden="true" />
                  <span>法线 PNG</span>
                </button>
              )}
              {scene.relightMaps?.depthMetalUrl && (
                <button
                  type="button"
                  onClick={() =>
                    triggerUrlDownload(
                      scene.relightMaps!.depthMetalUrl!,
                      `${scene.id}_depth_metal.png`
                    )
                  }
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-cyan-400/50"
                >
                  <Download className="size-2.5" aria-hidden="true" />
                  <span>深度/金属 PNG</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  triggerBlobDownload(
                    new Blob([buildGodot4Relight2DShader()], { type: 'text/plain;charset=utf-8' }),
                    'pixelforge_relight2d.gdshader'
                  )
                }
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-emerald-400/50"
              >
                <Download className="size-2.5" aria-hidden="true" />
                <span>Godot .gdshader</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  triggerBlobDownload(
                    new Blob([buildUnityUrpRelight2DShader()], { type: 'text/plain;charset=utf-8' }),
                    'PixelForgeRelight2D.shader'
                  )
                }
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-violet-400/50"
              >
                <Download className="size-2.5" aria-hidden="true" />
                <span>Unity .shader</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 2. World Scale & Camera Ruler Overrides */}
      <section className="space-y-2.5 border-t border-slate-800/80 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-slate-200">
            <Ruler className="size-3.5 text-cyan-300" aria-hidden="true" />
            <span>场景世界标尺覆盖</span>
          </div>
          {(scene.sceneHeightHeroes !== undefined || scene.tileSpanUnits !== undefined) && (
            <button
              type="button"
              onClick={() =>
                onPatchDraft({
                  sceneHeightHeroes: undefined,
                  tileSpanUnits: undefined,
                })
              }
              className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-slate-400 hover:text-cyan-200"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              <span>恢复风格默认</span>
            </button>
          )}
        </div>

        <div className="space-y-3 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
          <label className="block space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-300">一屏垂直容纳身高</span>
              <span className="font-mono text-cyan-300 tabular-nums">
                {effectiveSceneHeroes.toFixed(1)}H
              </span>
            </div>
            <input
              type="range"
              min={2.5}
              max={8.0}
              step={0.5}
              value={effectiveSceneHeroes}
              onChange={(e) => onPatchDraft({ sceneHeightHeroes: Number(e.target.value) })}
              className="w-full cursor-pointer accent-cyan-400"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-300">单张地砖覆盖世界格数</span>
              <span className="font-mono text-cyan-300 tabular-nums">
                {effectiveTileSpan} 格
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={8}
              step={1}
              value={effectiveTileSpan}
              onChange={(e) => onPatchDraft({ tileSpanUnits: Number(e.target.value) })}
              className="w-full cursor-pointer accent-cyan-400"
            />
          </label>
        </div>
      </section>

      {/* 3. Playtest Display Preferences */}
      <section className="space-y-2.5 border-t border-slate-800/80 pt-3">
        <div className="font-semibold text-slate-200">试跑画布调试叠加</div>
        <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
          <label className="block space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-300">试跑角色倍率</span>
              <span className="font-mono text-cyan-300 tabular-nums">{charScale.toFixed(1)}x</span>
            </div>
            <input
              type="range"
              min={0.6}
              max={1.6}
              step={0.1}
              value={charScale}
              onChange={(e) => onCharScaleChange(Number(e.target.value))}
              className="w-full cursor-pointer accent-cyan-400"
            />
          </label>

          <div className="flex items-center justify-between gap-2">
            <label htmlFor="pf-scene-hitbox" className="cursor-pointer text-[11px] text-slate-300">
              碰撞边界 / 脚底锚点框
            </label>
            <Switch
              id="pf-scene-hitbox"
              checked={showHitbox}
              onCheckedChange={onShowHitboxChange}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <label htmlFor="pf-scene-ruler" className="cursor-pointer text-[11px] text-slate-300">
              1.0H 标尺与 PPU 网格
            </label>
            <Switch
              id="pf-scene-ruler"
              checked={showRulerOverlay}
              onCheckedChange={onShowRulerOverlayChange}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <label htmlFor="pf-scene-shadow" className="cursor-pointer text-[11px] text-slate-300">
              角色脚底接触阴影
            </label>
            <Switch
              id="pf-scene-shadow"
              checked={showShadow}
              onCheckedChange={onShowShadowChange}
            />
          </div>
        </div>
      </section>
    </div>
  )
}
