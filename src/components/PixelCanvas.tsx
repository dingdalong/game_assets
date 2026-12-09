import { memo, useEffect, useRef } from 'react'
import type { PixelBuffer } from '@/lib/pixelCore'

interface PixelCanvasProps {
  buffer: PixelBuffer | null
  displaySize?: number
  className?: string
  showGrid?: boolean
  showBaseline?: boolean
  footMarginPx?: number
  /** Enable smooth anti-aliased scaling for non-pixel HD 2D sprites */
  smooth?: boolean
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
}: PixelCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const offscreenRef = useRef<HTMLCanvasElement | null>(null)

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

    if (!offscreenRef.current) {
      offscreenRef.current = document.createElement('canvas')
    }
    const off = offscreenRef.current
    if (off.width !== buffer.width) off.width = buffer.width
    if (off.height !== buffer.height) off.height = buffer.height
    const octx = off.getContext('2d')!
    octx.putImageData(
      new ImageData(new Uint8ClampedArray(buffer.data), buffer.width, buffer.height),
      0,
      0
    )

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

    if (showBaseline) {
      const baseRow = buffer.height - footMarginPx
      const py = oy + Math.round(baseRow * scale) + 0.5
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.65)'
      ctx.setLineDash([4 * dpr, 3 * dpr])
      ctx.lineWidth = dpr
      ctx.beginPath()
      ctx.moveTo(ox, py)
      ctx.lineTo(ox + drawW, py)
      ctx.stroke()
      ctx.setLineDash([])
    }
  }, [buffer, backingSize, dpr, showGrid, showBaseline, footMarginPx, smooth])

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
