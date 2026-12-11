import { useCallback, useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import type { SceneAspectRatio, SceneLayerAsset } from '@shared/types'
import { cn } from '@/lib/utils'

export type LayersStageViewMode = 'parallax' | 'recomposite' | 'heatmap' | 'partseg' | 'master'

export interface ParallaxLayersPreviewProps {
  sceneName: string
  aspectRatio: SceneAspectRatio
  masterUrl?: string | null
  diffHeatmapUrl?: string | null
  partSegUrl?: string | null
  layers: readonly SceneLayerAsset[]
  isPixelStyle: boolean
  soloLayerId: string | null
  onClearSoloLayer: () => void
  /** Active flag pausing 60fps rAF when step is hidden */
  active?: boolean
}

const VIEW_MODES: readonly { id: LayersStageViewMode; label: string }[] = [
  { id: 'parallax', label: '2.5D 视差' },
  { id: 'recomposite', label: '0偏移回叠' },
  { id: 'heatmap', label: '5×热力图' },
  { id: 'partseg', label: '语义分区' },
  { id: 'master', label: '定调原图' },
] as const

/**
 * Interactive 2.5D parallax composite / 0-offset recomposite / 5× diff heatmap /
 * Stage 0 part_seg / solo layer verification stage.
 * Camera pan mutates DOM transform directly via refs (0 React re-renders during 60fps cruise).
 */
export function ParallaxLayersPreview({
  sceneName,
  aspectRatio,
  masterUrl,
  diffHeatmapUrl,
  partSegUrl,
  layers,
  isPixelStyle,
  soloLayerId,
  onClearSoloLayer,
  active = true,
}: ParallaxLayersPreviewProps) {
  const [stageViewMode, setStageViewMode] = useState<LayersStageViewMode>('parallax')
  const [autoPan, setAutoPan] = useState(false)

  const parallaxCameraXRef = useRef<number>(0)
  const parallaxSliderRef = useRef<HTMLInputElement | null>(null)
  const parallaxStageRef = useRef<HTMLDivElement | null>(null)
  const parallaxLayerImgRefs = useRef<Record<string, HTMLImageElement | null>>({})
  const layersRef = useRef<readonly SceneLayerAsset[]>(layers)
  layersRef.current = layers

  useEffect(() => {
    if (
      (stageViewMode === 'heatmap' && !diffHeatmapUrl) ||
      (stageViewMode === 'partseg' && !partSegUrl)
    ) {
      setStageViewMode('parallax')
    }
  }, [stageViewMode, diffHeatmapUrl, partSegUrl])

  const computeLayerTransform = useCallback(
    (
      layer: SceneLayerAsset,
      camX: number,
      allLayers: readonly SceneLayerAsset[],
      dollyNorm = 0,
      camYPx = 0
    ): string => {
      const stageW = parallaxStageRef.current?.clientWidth || 640
      let maxSpeed = 1.2
      for (const l of allLayers) {
        if (l.visible && l.parallaxSpeed > maxSpeed) maxSpeed = l.parallaxSpeed
      }
      const normX = Math.max(-1, Math.min(1, camX / 100))
      const ampFrac = 0.038
      const baseScale = Math.max(1.12, 1 + 2 * ampFrac * maxSpeed + 0.03)
      const shiftX = (normX * stageW * ampFrac * layer.parallaxSpeed).toFixed(1)
      const shiftY = (camYPx * layer.parallaxSpeed).toFixed(1)
      const layerScale = (baseScale + dollyNorm * 0.022 * layer.parallaxSpeed).toFixed(4)
      return `translate3d(${shiftX}px, ${shiftY}px, 0) scale(${layerScale})`
    },
    []
  )

  const applyParallaxCamera = useCallback(
    (camX: number, syncSlider = true, dollyNorm = 0, camYPx = 0) => {
      parallaxCameraXRef.current = camX
      if (syncSlider && parallaxSliderRef.current) {
        parallaxSliderRef.current.value = String(Math.round(camX))
      }
      const curLayers = layersRef.current
      for (let i = 0; i < curLayers.length; i++) {
        const layer = curLayers[i]
        if (!layer.visible || !layer.imageUrl) continue
        const el = parallaxLayerImgRefs.current[layer.id]
        if (!el) continue
        el.style.transform = computeLayerTransform(layer, camX, curLayers, dollyNorm, camYPx)
      }
    },
    [computeLayerTransform]
  )

  useEffect(() => {
    if (!active || soloLayerId || stageViewMode !== 'parallax') return
    applyParallaxCamera(parallaxCameraXRef.current, true)
  }, [active, soloLayerId, stageViewMode, layers, applyParallaxCamera])

  // Smooth zero-React-re-render 2.5D cruise (auto-pauses off-screen or background tab)
  useEffect(() => {
    if (!autoPan || !active || soloLayerId || stageViewMode !== 'parallax') return
    let raf = 0
    let inViewport = true
    let pageVisible = typeof document === 'undefined' ? true : !document.hidden
    let elapsedSec = 0
    let lastTs = performance.now()

    const stop = () => {
      if (raf !== 0) {
        cancelAnimationFrame(raf)
        raf = 0
      }
    }

    const tick = (now: number) => {
      raf = 0
      if (!inViewport || !pageVisible) return
      elapsedSec += Math.min(0.05, Math.max(0, (now - lastTs) / 1000))
      lastTs = now
      const theta = elapsedSec * 0.8
      const camX = Math.sin(theta) * 78
      const dollyNorm = 0.5 * (1 - Math.cos(theta))
      const camYPx = Math.sin(theta * 2) * 3.5
      applyParallaxCamera(camX, true, dollyNorm, camYPx)
      raf = requestAnimationFrame(tick)
    }

    const start = () => {
      if (raf !== 0 || !inViewport || !pageVisible) return
      lastTs = performance.now()
      raf = requestAnimationFrame(tick)
    }

    const onVisibilityChange = () => {
      pageVisible = !document.hidden
      if (!pageVisible) stop()
      else start()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    let io: IntersectionObserver | null = null
    const stageEl = parallaxStageRef.current
    if (stageEl && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((e) => e.isIntersecting)
          inViewport = visible
          if (!visible) stop()
          else start()
        },
        { rootMargin: '120px' }
      )
      io.observe(stageEl)
    }

    start()
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      io?.disconnect()
    }
  }, [autoPan, active, soloLayerId, stageViewMode, applyParallaxCamera])

  const soloTarget = soloLayerId ? layers.find((l) => l.id === soloLayerId) ?? null : null

  return (
    <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-white">
            {soloTarget
              ? `单层透明体检：${soloTarget.label}`
              : stageViewMode === 'recomposite'
                ? '0 偏移原位回叠体检（检错位与漏拆）'
                : stageViewMode === 'heatmap'
                  ? '5× 差异热力图三联对比（左原图 · 中回叠 · 右 5× 差异）'
                  : stageViewMode === 'partseg'
                    ? 'Stage 0 语义分区图（硬锁每层像素归属边界）'
                    : stageViewMode === 'master'
                      ? '定调原图参照（快速 A/B 对比）'
                      : '实时 2.5D 视差叠层预览（防露边 · $0）'}
          </span>

          {soloTarget ? (
            <button
              type="button"
              onClick={onClearSoloLayer}
              className="cursor-pointer rounded bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/30"
            >
              返回全层合成
            </button>
          ) : (
            layers.length > 0 && (
              <div className="inline-flex items-center gap-0.5 rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
                {VIEW_MODES.map(({ id, label }) => {
                  const isDisabled =
                    (id === 'master' && !masterUrl) ||
                    (id === 'heatmap' && !diffHeatmapUrl) ||
                    (id === 'partseg' && !partSegUrl)
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={isDisabled}
                      aria-pressed={stageViewMode === id}
                      onClick={() => {
                        if (id !== 'parallax' && autoPan) setAutoPan(false)
                        setStageViewMode(id)
                      }}
                      className={cn(
                        'cursor-pointer rounded px-2 py-0.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                        stageViewMode === id
                          ? id === 'heatmap'
                            ? 'bg-amber-500/20 text-amber-100'
                            : id === 'partseg'
                              ? 'bg-indigo-500/25 text-indigo-100'
                              : 'bg-emerald-500/20 text-emerald-100'
                          : 'text-slate-400 hover:text-slate-200'
                      )}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            )
          )}
        </div>

        {layers.length > 0 && !soloTarget && stageViewMode === 'parallax' && (
          <div className="flex items-center gap-2.5 text-xs">
            <button
              type="button"
              aria-pressed={autoPan}
              onClick={() => setAutoPan((v) => !v)}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors',
                autoPan
                  ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-100'
                  : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:text-white'
              )}
            >
              {autoPan ? (
                <Pause className="size-3" aria-hidden="true" />
              ) : (
                <Play className="size-3" aria-hidden="true" />
              )}
              <span>{autoPan ? '暂停巡航' : '2.5D 微动巡航'}</span>
            </button>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span>镜头平移</span>
              <input
                ref={parallaxSliderRef}
                type="range"
                aria-label="视差镜头水平平移"
                min={-100}
                max={100}
                defaultValue={0}
                onChange={(e) => {
                  if (autoPan) setAutoPan(false)
                  applyParallaxCamera(Number(e.target.value), false)
                }}
                className="w-24 cursor-pointer accent-emerald-400"
              />
            </label>
          </div>
        )}
      </div>

      {/* Stage Viewport */}
      <div
        ref={parallaxStageRef}
        className={cn(
          'pf-contain-widget relative overflow-hidden rounded-lg border border-slate-800 pixel-checker-sm',
          aspectRatio === '1:1' ? 'mx-auto aspect-square max-h-[440px]' : 'aspect-video'
        )}
      >
        {layers.length > 0 ? (
          soloTarget ? (
            soloTarget.imageUrl ? (
              <img
                src={soloTarget.imageUrl}
                alt={soloTarget.label}
                decoding="async"
                className={cn('h-full w-full object-contain', isPixelStyle && 'pixel-crisp')}
              />
            ) : null
          ) : stageViewMode === 'heatmap' && diffHeatmapUrl ? (
            <div className="relative flex h-full w-full items-center justify-center bg-[#090C12] p-2">
              <img
                src={diffHeatmapUrl}
                alt="5× 差异热力图三联对比"
                decoding="async"
                className="max-h-full max-w-full object-contain"
              />
              <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex flex-wrap items-center justify-between gap-2 rounded bg-slate-950/85 px-2.5 py-1 text-[10px] text-slate-300">
                <span>左：定调原图 ｜ 中：0 偏移回叠 ｜ 右：5× 差异热力图</span>
                <span className="text-amber-300">黑 = 完美吻合 · 亮黄/白 = 错位或漏拆</span>
              </div>
            </div>
          ) : stageViewMode === 'partseg' && partSegUrl ? (
            <div className="relative flex h-full w-full items-center justify-center bg-[#090C12]">
              <img
                src={partSegUrl}
                alt="Stage 0 语义分区图"
                decoding="async"
                className="h-full w-full object-cover"
              />
              <div className="pointer-events-none absolute right-2 bottom-2 left-2 flex flex-wrap items-center gap-2 rounded bg-slate-950/85 px-2.5 py-1.5 text-[10px] text-slate-200">
                {layers.map((l) => (
                  <span key={l.id} className="inline-flex items-center gap-1">
                    <span
                      className="inline-block size-2.5 rounded-sm border border-white/25"
                      style={{ backgroundColor: l.semanticColorHex || '#64748B' }}
                    />
                    <span>{l.label}</span>
                  </span>
                ))}
              </div>
            </div>
          ) : stageViewMode === 'master' && masterUrl ? (
            <img
              src={masterUrl}
              alt={sceneName}
              decoding="async"
              className={cn('h-full w-full object-cover', isPixelStyle && 'pixel-crisp')}
            />
          ) : stageViewMode === 'recomposite' ? (
            layers.map((layer) => {
              if (!layer.visible || !layer.imageUrl) return null
              return (
                <img
                  key={layer.id}
                  src={layer.imageUrl}
                  alt={layer.label}
                  decoding="async"
                  className={cn(
                    'pointer-events-none absolute inset-0 h-full w-full object-cover',
                    isPixelStyle && 'pixel-crisp'
                  )}
                />
              )
            })
          ) : (
            layers.map((layer) => {
              if (!layer.visible || !layer.imageUrl) return null
              const initialTransform = computeLayerTransform(
                layer,
                parallaxCameraXRef.current,
                layers
              )
              return (
                <img
                  key={layer.id}
                  ref={(node) => {
                    if (node) parallaxLayerImgRefs.current[layer.id] = node
                    else delete parallaxLayerImgRefs.current[layer.id]
                  }}
                  src={layer.imageUrl}
                  alt={layer.label}
                  decoding="async"
                  style={{
                    transform: initialTransform,
                    willChange: autoPan ? 'transform' : undefined,
                  }}
                  className={cn(
                    'pointer-events-none absolute inset-0 h-full w-full object-cover',
                    isPixelStyle && 'pixel-crisp'
                  )}
                />
              )
            })
          )
        ) : masterUrl ? (
          <div className="relative h-full w-full">
            <img
              src={masterUrl}
              alt={sceneName}
              decoding="async"
              className="h-full w-full object-cover opacity-55"
            />
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/45 p-4 text-center">
              <span className="rounded-lg border border-emerald-500/40 bg-slate-950/90 px-4 py-2 text-xs text-emerald-100">
                点击「一键互斥拆图层」，先做景深规划，再逐层拆出像素对齐的透明多层（旧拆层自动保留为历史批次）
              </span>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-xs text-slate-400">
            请先在第 1 步「定调」生成或上传整张场景定调图。
          </div>
        )}
      </div>
    </section>
  )
}
