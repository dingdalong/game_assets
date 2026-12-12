import { useMemo } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  Lock,
  Palette,
  RefreshCw,
  Sparkles,
  SunMedium,
  XCircle,
} from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import {
  estimateImageUnitUsd,
  type GeminiImageSize,
  type RelightMoodId,
  type SceneRecord,
} from '@shared/types'
import { adaptRelightAudit, AuditBanner, type RelightAuditReport } from '@/components/AuditBanner'
import { GenerateButton } from '@/components/GenerateButton'
import { Button } from '@/components/ui/button'
import {
  buildGodot4Relight2DShader,
  buildUnityUrpRelight2DShader,
  RELIGHT_MOOD_ORDER,
  RELIGHT_MOOD_PRESETS,
} from '@/lib/relight2d'
import { cn } from '@/lib/utils'
import {
  buildSceneRelightAuditReport,
  triggerBlobDownload,
  triggerUrlDownload,
} from '../sceneHelpers'

export interface RelightStatusPanelProps {
  scene: SceneRecord
  allowSceneRelight: boolean
  relightMood: RelightMoodId
  onRelightMoodChange: (mood: RelightMoodId) => void
  lanternOn: boolean
  onLanternChange: (next: boolean) => void
  imageSize: GeminiImageSize
  apiKeyMissing: boolean
  relightJob?: JobRecord | null
  latestRelightJob?: JobRecord | null
  activeJobs?: readonly JobRecord[]
  requestedLocks?: readonly string[]
  persistedRelightAudit?: RelightAuditReport | null
  relightLayerUrls?: Readonly<Record<string, string>>
  relightLayerPreviews?: readonly {
    layerId: string
    label: string
    moodLabel?: string
    imageUrl?: string
    normalUrl?: string
  }[]
  onTriggerRelight: (params?: {
    mood?: RelightMoodId | 'pbr'
    imageSize?: GeminiImageSize
    layerIds?: string[]
    includeMaster?: boolean
  }) => Promise<void>
  onCancelJob?: (jobId: string) => Promise<void>
  onRetryRelightJob?: (jobId: string) => Promise<void>
  retrying?: boolean
  submitting?: boolean
  onOpenStyleLab?: () => void
}

export function RelightStatusPanel({
  scene,
  allowSceneRelight,
  relightMood,
  onRelightMoodChange,
  lanternOn,
  onLanternChange,
  imageSize,
  apiKeyMissing,
  relightJob = null,
  latestRelightJob = null,
  activeJobs = [],
  requestedLocks,
  persistedRelightAudit = null,
  relightLayerUrls,
  relightLayerPreviews = [],
  onTriggerRelight,
  onCancelJob,
  onRetryRelightJob,
  retrying = false,
  submitting = false,
  onOpenStyleLab,
}: RelightStatusPanelProps) {
  const relightAudit = useMemo(() => {
    const raw = buildSceneRelightAuditReport({
      scene,
      persistedRelightAudit,
      latestRelightJob,
      relightLayerUrls,
    })
    return raw ? adaptRelightAudit(raw) : null
  }, [scene, persistedRelightAudit, latestRelightJob, relightLayerUrls])

  const trackedJob = relightJob ?? latestRelightJob
  const isPartialOrFailed = Boolean(
    trackedJob &&
      (trackedJob.state === 'partial' ||
        trackedJob.state === 'failed' ||
        trackedJob.state === 'interrupted')
  )
  const succeededItems = useMemo(
    () => (trackedJob?.items ?? []).filter((i) => i.state === 'succeeded'),
    [trackedJob]
  )
  const failedItems = useMemo(
    () =>
      (trackedJob?.items ?? []).filter(
        (i) => i.state === 'failed' || i.state === 'interrupted' || i.state === 'skipped'
      ),
    [trackedJob]
  )

  const estimatedRelightCost = useMemo(() => {
    const unit = estimateImageUnitUsd('1K')
    const targetCount = scene.layers.length > 0 ? scene.layers.length + 1 : 1
    return Number((unit * 3 * targetCount).toFixed(4))
  }, [scene.layers.length])
  void imageSize

  if (!allowSceneRelight) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#111622] px-3.5 py-2.5 text-xs text-slate-400">
        <span className="inline-flex items-center gap-1.5">
          <Lock className="size-3.5 text-slate-500" aria-hidden="true" />
          <span>当前锁定风格包未开放「场景 2.5D 法线与多氛围重光照」能力。</span>
        </span>
        {onOpenStyleLab && (
          <button
            type="button"
            onClick={onOpenStyleLab}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-amber-300 hover:text-amber-200"
          >
            <Palette className="size-3.5" aria-hidden="true" />
            <span>去风格实验室开启 →</span>
          </button>
        )}
      </div>
    )
  }

  return (
    <section className="space-y-3 rounded-xl border border-amber-500/25 bg-[#111622] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <SunMedium className="size-4 text-amber-300" aria-hidden="true" />
          <h2 className="text-xs font-semibold text-white">多氛围重光照 & HD-2D PBR 贴图</h2>
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
            {scene.relightMaps?.normalUrl && scene.relightMaps?.depthMetalUrl
              ? 'PBR 已就绪'
              : '支持 $0 浮雕预览'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <GenerateButton
            label={
              scene.relightMaps?.normalUrl
                ? '重新生成重光照与 PBR 贴图'
                : '生成多氛围重光照 / PBR 贴图'
            }
            icon={<Sparkles className="size-3.5" aria-hidden="true" />}
            estimatedCostUsd={estimatedRelightCost}
            apiKeyMissing={apiKeyMissing}
            job={relightJob}
            activeJobs={activeJobs}
            requestedLocks={requestedLocks}
            submitting={submitting}
            disabled={!scene.masterUrl}
            disabledReason={!scene.masterUrl ? '请先完成第 1 步场景定调图' : null}
            onClick={() =>
              onTriggerRelight({
                mood: relightMood === 'off' ? 'golden' : relightMood,
                imageSize: '1K',
              })
            }
            onCancel={relightJob && onCancelJob ? () => onCancelJob(relightJob.id) : undefined}
            variant="secondary"
            size="xs"
          />
        </div>
      </div>

      {/* Mood preset pills + lantern toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/90 bg-[#0D111A] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-slate-400">目标氛围</span>
          <div
            role="group"
            aria-label="重光照氛围预设"
            className="inline-flex items-center gap-0.5 rounded-full border border-slate-700/80 bg-[#111622] p-0.5 text-[11px]"
          >
            {RELIGHT_MOOD_ORDER.map((mId) => {
              const preset = RELIGHT_MOOD_PRESETS[mId]
              const active = relightMood === mId
              return (
                <button
                  key={mId}
                  type="button"
                  aria-pressed={active}
                  title={preset.shortDesc}
                  onClick={() => onRelightMoodChange(mId)}
                  className={cn(
                    'cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors',
                    active
                      ? 'bg-amber-500/25 text-amber-100 ring-1 ring-amber-400/60'
                      : 'text-slate-400 hover:text-slate-100'
                  )}
                >
                  {preset.labelZh}
                </button>
              )
            })}
            <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-slate-700" />
            <button
              type="button"
              aria-pressed={lanternOn}
              title="在试跑页开启跟随鼠标的暖色提灯点光源"
              onClick={() => {
                const next = !lanternOn
                onLanternChange(next)
                if (next && relightMood === 'off') onRelightMoodChange('candle')
              }}
              className={cn(
                'cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors',
                lanternOn
                  ? 'bg-orange-500/25 text-orange-100 ring-1 ring-orange-400/65'
                  : 'text-slate-300 hover:text-white'
              )}
            >
              🏮 提灯
            </button>
          </div>
        </div>

        {/* PBR map & shader quick downloads */}
        <div className="flex flex-wrap items-center gap-1.5">
          {scene.relightMaps?.normalUrl && (
            <button
              type="button"
              onClick={() =>
                triggerUrlDownload(scene.relightMaps!.normalUrl!, `${scene.id}_normals.png`)
              }
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
            >
              <Download className="size-2.5" aria-hidden="true" />
              <span>法线图</span>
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
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
            >
              <Download className="size-2.5" aria-hidden="true" />
              <span>深度/金属</span>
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
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[10px] text-slate-300 hover:border-emerald-400/50 hover:text-emerald-200"
          >
            <Download className="size-2.5" aria-hidden="true" />
            <span>Godot 着色器</span>
          </button>
          <button
            type="button"
            onClick={() =>
              triggerBlobDownload(
                new Blob([buildUnityUrpRelight2DShader()], { type: 'text/plain;charset=utf-8' }),
                'PixelForgeRelight2D.shader'
              )
            }
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[10px] text-slate-300 hover:border-violet-400/50 hover:text-violet-200"
          >
            <Download className="size-2.5" aria-hidden="true" />
            <span>Unity 着色器</span>
          </button>
        </div>
      </div>

      {/* Per-layer partial failure preservation & 1-click retry failed layers */}
      {trackedJob && trackedJob.items.length > 0 && (relightJob || isPartialOrFailed) && (
        <div
          className={cn(
            'space-y-2 rounded-lg border p-2.5 text-xs',
            relightJob
              ? 'border-cyan-500/35 bg-cyan-500/8'
              : isPartialOrFailed
                ? 'border-amber-500/45 bg-amber-500/10'
                : 'border-emerald-500/30 bg-emerald-500/8'
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-slate-100">
              {relightJob ? (
                <Loader2 className="size-3.5 animate-spin text-cyan-300" aria-hidden="true" />
              ) : isPartialOrFailed ? (
                <AlertTriangle className="size-3.5 text-amber-300" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="size-3.5 text-emerald-300" aria-hidden="true" />
              )}
              <span>
                {relightJob
                  ? `重光照进行中（已成功 ${succeededItems.length}/${trackedJob.items.length}）`
                  : succeededItems.length > 0 && failedItems.length > 0
                    ? `部分层失败：已保留 ${succeededItems.length} 个成功层，可一键仅重试 ${failedItems.length} 个失败层`
                    : trackedJob.error || '重光照任务未全部完成'}
              </span>
            </div>

            {isPartialOrFailed && onRetryRelightJob && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={retrying || apiKeyMissing}
                title={apiKeyMissing ? '配置 Gemini API Key 后可用' : undefined}
                onClick={() => void onRetryRelightJob(trackedJob.id)}
                className="border-amber-400/50 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25"
              >
                {retrying ? (
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="size-3" aria-hidden="true" />
                )}
                <span>仅重试失败层 ({failedItems.length})</span>
              </Button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {trackedJob.items.map((item) => {
              const ok = item.state === 'succeeded'
              const run = item.state === 'running'
              const fail = item.state === 'failed' || item.state === 'interrupted'
              return (
                <span
                  key={item.key}
                  title={item.error || item.progressMessage || item.label}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium',
                    ok
                      ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'
                      : run
                        ? 'border-cyan-400/45 bg-cyan-500/15 text-cyan-100'
                        : fail
                          ? 'border-rose-500/45 bg-rose-500/15 text-rose-200'
                          : 'border-slate-700 bg-slate-900/70 text-slate-400'
                  )}
                >
                  {ok ? (
                    <CheckCircle2 className="size-2.5" aria-hidden="true" />
                  ) : run ? (
                    <Loader2 className="size-2.5 animate-spin" aria-hidden="true" />
                  ) : fail ? (
                    <XCircle className="size-2.5" aria-hidden="true" />
                  ) : null}
                  <span>{item.label}</span>
                </span>
              )
            })}
          </div>
        </div>
      )}

      {/* Preserved per-layer relight thumbnails (stays visible even on partial failure!) */}
      {relightLayerPreviews.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-300">
            已落盘保留的重光照图层（{relightLayerPreviews.length} 项）
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {relightLayerPreviews.map((item) => {
              const thumb = item.imageUrl || item.normalUrl
              return (
                <div
                  key={item.layerId}
                  className="overflow-hidden rounded-lg border border-slate-800 bg-[#0D111A] p-1.5"
                >
                  <div className="aspect-video w-full overflow-hidden rounded pixel-checker-sm">
                    {thumb && (
                      <img
                        src={thumb}
                        alt={item.label}
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    )}
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-1 text-[10px]">
                    <span className="truncate font-medium text-slate-200">{item.label}</span>
                    {item.moodLabel && (
                      <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[9px] text-amber-200">
                        {item.moodLabel}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Unified AuditBanner via adaptRelightAudit */}
      {relightAudit && (
        <AuditBanner
          report={relightAudit}
          title="重光照与 PBR 贴图体检"
          defaultExpanded={isPartialOrFailed}
        />
      )}
    </section>
  )
}
