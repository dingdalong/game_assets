import { useEffect, useRef, useState } from 'react'
import { Download, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  buildGodot4VfxSpriteFramesTres,
  clampDevicePixelRatio,
  slugifyPropSegment,
  triggerBlobDownload,
  triggerUrlDownload,
} from '../propHelpers'

export type VfxBackdropMode = 'dark' | 'checker' | 'scene'

export interface VfxLoopPlayerProps {
  propId: string
  propName: string
  imageUrl: string
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  fps: number
  onFpsChange: (nextFps: number) => void
  isPixelStyle: boolean
  /** Optional scene backdrop URL when `backdrop === 'scene'` */
  sceneBackdropUrl?: string | null
  /** Logical CSS stage size in px (default: 192) */
  displaySize?: number
  /** Show strip frame-slice overview below player */
  showStripOverview?: boolean
  compact?: boolean
  className?: string
}

/**
 * Retina-DPR animated VFX Sprite Sheet loop player (`$0`).
 * Strictly scales underlying `<canvas>` resolution by `dpr` (L-013), caches decoded `HTMLImageElement`
 * across playback ticks, and slices uniform horizontal/grid frames smoothly.
 */
export function VfxLoopPlayer({
  propId,
  propName,
  imageUrl,
  sheetCols,
  sheetRows,
  frameCount,
  fps,
  onFpsChange,
  isPixelStyle,
  sceneBackdropUrl = null,
  displaySize = 192,
  showStripOverview = false,
  compact = false,
  className,
}: VfxLoopPlayerProps) {
  const [playing, setPlaying] = useState(true)
  const [backdrop, setBackdrop] = useState<VfxBackdropMode>('dark')
  const [currentFrame, setCurrentFrame] = useState(0)
  const [stripImg, setStripImg] = useState<HTMLImageElement | null>(null)
  const [bgImg, setBgImg] = useState<HTMLImageElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const cols = Math.max(2, sheetCols || frameCount || 6)
  const rows = Math.max(1, sheetRows || 1)
  const totalFrames = Math.max(2, Math.min(cols * rows, frameCount || cols * rows))

  // Reset frame index when source changes
  useEffect(() => {
    setCurrentFrame(0)
  }, [imageUrl, totalFrames])

  // Load VFX sprite sheet image once per `imageUrl`
  useEffect(() => {
    if (!imageUrl) {
      setStripImg(null)
      return
    }
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (!cancelled) setStripImg(img)
    }
    img.onerror = () => {
      if (!cancelled) setStripImg(null)
    }
    img.src = imageUrl
    return () => {
      cancelled = true
    }
  }, [imageUrl])

  // Load optional scene backdrop image once when scene mode is selected
  useEffect(() => {
    if (backdrop !== 'scene' || !sceneBackdropUrl) {
      setBgImg(null)
      return
    }
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (!cancelled) setBgImg(img)
    }
    img.onerror = () => {
      if (!cancelled) setBgImg(null)
    }
    img.src = sceneBackdropUrl
    return () => {
      cancelled = true
    }
  }, [backdrop, sceneBackdropUrl])

  // Advance playback frame via requestAnimationFrame without reloading images
  useEffect(() => {
    if (!playing || !stripImg) return
    let rafId = 0
    let lastStep = performance.now()
    const stepMs = 1000 / Math.max(4, Math.min(24, fps))

    const loop = (now: number) => {
      if (now - lastStep >= stepMs) {
        lastStep = now
        setCurrentFrame((prev) => (prev + 1) % totalFrames)
      }
      rafId = window.requestAnimationFrame(loop)
    }
    rafId = window.requestAnimationFrame(loop)
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [playing, fps, totalFrames, stripImg])

  // Paint active frame onto Retina-DPR canvas
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !stripImg) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = clampDevicePixelRatio(typeof window !== 'undefined' ? window.devicePixelRatio : 1)
    const size = Math.max(96, Math.round(displaySize))
    const phys = Math.round(size * dpr)
    if (canvas.width !== phys) canvas.width = phys
    if (canvas.height !== phys) canvas.height = phys

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size, size)

    if (backdrop === 'scene' && bgImg) {
      ctx.imageSmoothingEnabled = !isPixelStyle
      if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'
      const bgScale = Math.max(
        size / Math.max(1, bgImg.naturalWidth),
        size / Math.max(1, bgImg.naturalHeight)
      )
      const bw = bgImg.naturalWidth * bgScale
      const bh = bgImg.naturalHeight * bgScale
      ctx.drawImage(bgImg, (size - bw) / 2, (size - bh) / 2, bw, bh)
      ctx.fillStyle = 'rgba(7, 10, 16, 0.22)'
      ctx.fillRect(0, 0, size, size)
    }

    const fw = stripImg.naturalWidth / cols
    const fh = stripImg.naturalHeight / rows
    const safeIdx = ((currentFrame % totalFrames) + totalFrames) % totalFrames
    const c = safeIdx % cols
    const r = Math.floor(safeIdx / cols)
    const scale = Math.min((size - 16) / Math.max(1, fw), (size - 16) / Math.max(1, fh))
    const dw = fw * scale
    const dh = fh * scale

    ctx.imageSmoothingEnabled = !isPixelStyle
    if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(
      stripImg,
      c * fw,
      r * fh,
      fw,
      fh,
      (size - dw) / 2,
      (size - dh) / 2,
      dw,
      dh
    )
  }, [stripImg, bgImg, cols, rows, totalFrames, currentFrame, displaySize, isPixelStyle, backdrop])

  const handleStep = (delta: -1 | 1) => {
    setPlaying(false)
    setCurrentFrame((prev) => ((prev + delta) % totalFrames + totalFrames) % totalFrames)
  }

  const slug = slugifyPropSegment(propId || propName, 'vfx')
  const pngFilename = `${slug}_vfx_${totalFrames}f.png`
  const naturalDim = stripImg
    ? { w: stripImg.naturalWidth, h: stripImg.naturalHeight }
    : null

  const handleDownloadGodotTres = () => {
    const fw = naturalDim ? Math.max(16, Math.round(naturalDim.w / cols)) : 256
    const fh = naturalDim ? Math.max(16, Math.round(naturalDim.h / rows)) : 256
    const tres = buildGodot4VfxSpriteFramesTres({
      pngFilename,
      cols,
      rows,
      frameCount: totalFrames,
      fps,
      frameWidth: fw,
      frameHeight: fh,
    })
    triggerBlobDownload(new Blob([tres], { type: 'text/plain;charset=utf-8' }), `${slug}_vfx.tres`)
  }

  return (
    <div className={cn('space-y-3 rounded-xl border border-cyan-500/30 bg-[#0D111A] p-3.5', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-cyan-200">
            软透明特效序列帧循环预览
          </span>
          <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200 tabular-nums">
            帧 {currentFrame + 1}/{totalFrames} · {fps} FPS
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1 text-[10px]">
          <button
            type="button"
            onClick={() => setPlaying((v) => !v)}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-500/45 bg-cyan-500/15 px-2 py-0.5 font-medium text-cyan-100 hover:bg-cyan-500/25"
          >
            {playing ? <Pause className="size-3" aria-hidden="true" /> : <Play className="size-3" aria-hidden="true" />}
            <span>{playing ? '暂停' : '播放'}</span>
          </button>
          <button
            type="button"
            onClick={() => handleStep(-1)}
            aria-label="上一帧"
            title="上一帧"
            className="inline-flex cursor-pointer items-center rounded border border-slate-700 bg-[#111622] p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white"
          >
            <SkipBack className="size-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => handleStep(1)}
            aria-label="下一帧"
            title="下一帧"
            className="inline-flex cursor-pointer items-center rounded border border-slate-700 bg-[#111622] p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white"
          >
            <SkipForward className="size-3" aria-hidden="true" />
          </button>

          <div className="inline-flex rounded border border-slate-800 bg-[#111622] p-0.5">
            {(
              [
                { id: 'dark', label: '暗底辉光' },
                { id: 'checker', label: '棋盘透明' },
                ...(sceneBackdropUrl ? [{ id: 'scene' as const, label: '叠加场景' }] : []),
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={backdrop === opt.id}
                onClick={() => setBackdrop(opt.id)}
                className={cn(
                  'cursor-pointer rounded px-1.5 py-0.5 transition-colors',
                  backdrop === opt.id
                    ? 'bg-cyan-500/20 text-cyan-100'
                    : 'text-slate-400 hover:text-slate-200'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className={cn('flex flex-wrap items-center gap-4', compact && 'gap-3')}>
        <div
          style={{ width: displaySize, height: displaySize }}
          className={cn(
            'flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-800',
            backdrop === 'checker' ? 'pixel-checker' : 'bg-[#070A10]'
          )}
        >
          <canvas
            ref={canvasRef}
            style={{ width: displaySize, height: displaySize }}
            className={isPixelStyle ? 'pixel-crisp' : ''}
          />
        </div>

        <div className="min-w-[176px] flex-1 space-y-2.5">
          <label className="block space-y-1 text-[11px] text-slate-300">
            <div className="flex justify-between">
              <span>播放速率 (FPS)</span>
              <span className="font-mono text-cyan-300 tabular-nums">{fps} FPS</span>
            </div>
            <input
              type="range"
              min={4}
              max={24}
              value={fps}
              onChange={(e) => onFpsChange(Number(e.target.value))}
              className="w-full cursor-pointer accent-cyan-400"
            />
          </label>

          <label className="block space-y-1 text-[11px] text-slate-300">
            <div className="flex justify-between">
              <span>手动帧定位</span>
              <span className="font-mono text-slate-300 tabular-nums">
                #{currentFrame + 1} / {totalFrames}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={totalFrames - 1}
              value={currentFrame}
              onChange={(e) => {
                setPlaying(false)
                setCurrentFrame(Number(e.target.value))
              }}
              className="w-full cursor-pointer accent-cyan-400"
            />
          </label>

          {naturalDim && (
            <div className="font-mono text-[10px] text-slate-400 tabular-nums">
              序列原图：{naturalDim.w}×{naturalDim.h}px · 单格约 {Math.round(naturalDim.w / cols)}×
              {Math.round(naturalDim.h / rows)}px（{cols}×{rows}）
            </div>
          )}

          <div className="flex flex-wrap gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => triggerUrlDownload(imageUrl, pngFilename)}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50 hover:text-white"
            >
              <Download className="size-3" aria-hidden="true" />
              <span>下载序列帧 PNG</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadGodotTres}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/12 px-2.5 py-1 text-[11px] text-cyan-100 hover:bg-cyan-500/22"
            >
              <Download className="size-3" aria-hidden="true" />
              <span>Godot SpriteFrames (.tres)</span>
            </button>
          </div>
        </div>
      </div>

      {showStripOverview && (
        <div className="space-y-1.5 border-t border-slate-800/80 pt-2.5">
          <div className="text-[10px] font-medium text-slate-400">
            完整序列条带（点击高亮任意帧格）
          </div>
          <div className="relative overflow-hidden rounded-md border border-slate-800 pixel-checker-sm p-1">
            <img
              src={imageUrl}
              alt={`${propName} 序列条带`}
              className={cn('block h-auto w-full object-contain', isPixelStyle && 'pixel-crisp')}
            />
            <div
              className="absolute inset-1 grid"
              style={{
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
              }}
            >
              {Array.from({ length: totalFrames }).map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  aria-label={`跳至第 ${idx + 1} 帧`}
                  onClick={() => {
                    setPlaying(false)
                    setCurrentFrame(idx)
                  }}
                  className={cn(
                    'cursor-pointer border transition-colors',
                    idx === currentFrame
                      ? 'border-cyan-400 bg-cyan-400/15'
                      : 'border-slate-500/25 hover:border-cyan-300/60'
                  )}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
