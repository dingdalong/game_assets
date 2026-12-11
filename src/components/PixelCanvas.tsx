import { memo, useEffect, useRef } from 'react'
import type { PixelBuffer } from '@shared/pixelCore'
import { pixelBufferToCanvas } from '@/lib/pixelEngine'

export interface PixelCanvasRulerOverlay {
  /** Character's locked head-to-foot body height in logical output pixels */
  targetBodyPx: number
  /** Standard 1.0H adult hero body height in logical output pixels */
  standardBodyPx: number
  /** Optional concise badge text, e.g. '1.00H · 160px' */
  label?: string
}

interface PixelCanvasProps {
  buffer: PixelBuffer | null
  displaySize?: number
  className?: string
  showGrid?: boolean
  showBaseline?: boolean
  footMarginPx?: number
  /** Enable smooth anti-aliased scaling for non-pixel HD 2D sprites */
  smooth?: boolean
  /** Optional 0.0H / 1.0H World Metric Ruler overlay rendered crisp at physical DPR */
  rulerOverlay?: PixelCanvasRulerOverlay | null
}

/**
 * Dual-mode sprite renderer that draws a PixelBuffer onto a scaled canvas:
 * - Pixel mode (`!smooth`): `imageSmoothingEnabled = false` + optional pixel grid
 * - Non-pixel HD 2D mode (`smooth`): high-quality anti-aliased rendering with continuous alpha
 */
export const PixelCanvas = memo(function PixelCanvas({
  buffer,
  displaySize = 128,
  className = '',
  showGrid = false,
  showBaseline = false,
  footMarginPx = 2,
  smooth = false,
  rulerOverlay = null,
}: PixelCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  // L-013: Always back canvas with physical device pixels on HiDPI/Retina displays
  // so HD 2D avoids 2x stretch blur and Pixel Art snaps cleanly to integer physical multiples (zero mixels).
  const dpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const backingSize = Math.max(1, Math.round(displaySize * dpr))

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (!buffer || buffer.width === 0 || buffer.height === 0) return

    // Reuse WeakMap-cached offscreen canvas (eliminates per-cell Uint8ClampedArray copies & putImageData)
    const off = pixelBufferToCanvas(buffer)

    ctx.imageSmoothingEnabled = smooth
    if (smooth) {
      ctx.imageSmoothingQuality = 'high'
    }
    const rawScale = Math.min(canvas.width / buffer.width, canvas.height / buffer.height)
    // Snap pixel-art upscaling to exact integer physical pixel multiples so every logical pixel is uniform
    const scale = !smooth && rawScale >= 1 ? Math.floor(rawScale) : rawScale
    const drawW = Math.max(1, Math.round(buffer.width * scale))
    const drawH = Math.max(1, Math.round(buffer.height * scale))
    const ox = Math.floor((canvas.width - drawW) / 2)
    const oy = Math.floor((canvas.height - drawH) / 2)
    ctx.drawImage(off, ox, oy, drawW, drawH)

    if (showGrid && !smooth && scale >= 4 * dpr) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
      ctx.lineWidth = Math.max(1, Math.round(dpr * 0.5))
      for (let x = 0; x <= buffer.width; x++) {
        const px = ox + Math.round(x * scale) + 0.5
        ctx.beginPath()
        ctx.moveTo(px, oy)
        ctx.lineTo(px, oy + drawH)
        ctx.stroke()
      }
      for (let y = 0; y <= buffer.height; y++) {
        const py = oy + Math.round(y * scale) + 0.5
        ctx.beginPath()
        ctx.moveTo(ox, py)
        ctx.lineTo(ox + drawW, py)
        ctx.stroke()
      }
    }

    const baseRow = buffer.height - footMarginPx
    if (showBaseline || rulerOverlay) {
      const py = oy + Math.round(baseRow * scale) + 0.5
      ctx.strokeStyle = rulerOverlay ? 'rgba(34, 211, 238, 0.9)' : 'rgba(34, 211, 238, 0.65)'
      ctx.setLineDash([4 * dpr, 3 * dpr])
      ctx.lineWidth = dpr
      ctx.beginPath()
      ctx.moveTo(ox, py)
      ctx.lineTo(ox + drawW, py)
      ctx.stroke()
      ctx.setLineDash([])
    }

    if (rulerOverlay && rulerOverlay.standardBodyPx > 0) {
      const stdRow = Math.max(1, baseRow - rulerOverlay.standardBodyPx)
      const stdY = oy + Math.round(stdRow * scale) + 0.5
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)'
      ctx.setLineDash([5 * dpr, 3 * dpr])
      ctx.lineWidth = dpr
      ctx.beginPath()
      ctx.moveTo(ox, stdY)
      ctx.lineTo(ox + drawW, stdY)
      ctx.stroke()
      ctx.setLineDash([])

      // Crisp 1.0H tag on top-right of standard crown line
      const fontSize = Math.max(9, Math.round(9 * dpr))
      ctx.font = `600 ${fontSize}px "JetBrains Mono", monospace`
      const tag1 = '1.0H'
      const tw1 = ctx.measureText(tag1).width + 6 * dpr
      const th = fontSize + 4 * dpr
      ctx.fillStyle = 'rgba(11, 14, 20, 0.82)'
      ctx.fillRect(ox + drawW - tw1 - 2 * dpr, Math.max(oy + 1, stdY - th - 1), tw1, th)
      ctx.fillStyle = '#FCD34D'
      ctx.fillText(tag1, ox + drawW - tw1 + 1 * dpr, Math.max(oy + fontSize, stdY - 3 * dpr))

      // If character heightScale differs from 1.0H, draw exact character target crown line in emerald
      if (Math.abs(rulerOverlay.targetBodyPx - rulerOverlay.standardBodyPx) >= 2) {
        const tgtRow = Math.max(1, baseRow - rulerOverlay.targetBodyPx)
        const tgtY = oy + Math.round(tgtRow * scale) + 0.5
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.9)'
        ctx.lineWidth = dpr
        ctx.beginPath()
        ctx.moveTo(ox, tgtY)
        ctx.lineTo(ox + drawW, tgtY)
        ctx.stroke()

        const tag2 = rulerOverlay.label || `${Math.round(rulerOverlay.targetBodyPx)}px`
        const tw2 = ctx.measureText(tag2).width + 6 * dpr
        ctx.fillStyle = 'rgba(11, 14, 20, 0.82)'
        ctx.fillRect(ox + 2 * dpr, Math.max(oy + 1, tgtY - th - 1), tw2, th)
        ctx.fillStyle = '#6EE7B7'
        ctx.fillText(tag2, ox + 5 * dpr, Math.max(oy + fontSize, tgtY - 3 * dpr))
      }

      // 0.0H ground tag on bottom-left
      const py0 = oy + Math.round(baseRow * scale) + 0.5
      const tag0 = '0.0H'
      const tw0 = ctx.measureText(tag0).width + 6 * dpr
      ctx.fillStyle = 'rgba(11, 14, 20, 0.82)'
      ctx.fillRect(ox + 2 * dpr, Math.max(oy + 1, py0 - th - 1), tw0, th)
      ctx.fillStyle = '#67E8F9'
      ctx.fillText(tag0, ox + 5 * dpr, Math.max(oy + fontSize, py0 - 3 * dpr))
    }
  }, [buffer, backingSize, dpr, showGrid, showBaseline, footMarginPx, smooth, rulerOverlay])

  return (
    <canvas
      ref={canvasRef}
      width={backingSize}
      height={backingSize}
      className={`${smooth ? '' : 'pixel-crisp '}block ${className}`}
      style={{ width: displaySize, height: displaySize }}
    />
  )
})
