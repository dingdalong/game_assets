import { memo, useEffect, useRef } from 'react'
import type { PixelBuffer } from '@/lib/pixelCore'

interface PixelCanvasProps {
  buffer: PixelBuffer | null
  displaySize?: number
  className?: string
  showGrid?: boolean
  showBaseline?: boolean
  footMarginPx?: number
}

/**
 * Razor-sharp pixel-art renderer that draws a PixelBuffer onto a scaled canvas
 * with `imageSmoothingEnabled = false` and optional pixel-grid + foot-baseline overlays.
 * Memoized and reuses a persistent offscreen canvas to avoid GC churn.
 */
export const PixelCanvas = memo(function PixelCanvas({
  buffer,
  displaySize = 128,
  className = '',
  showGrid = false,
  showBaseline = false,
  footMarginPx = 2,
}: PixelCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const offscreenRef = useRef<HTMLCanvasElement | null>(null)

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

    ctx.imageSmoothingEnabled = false
    const scale = Math.min(canvas.width / buffer.width, canvas.height / buffer.height)
    const drawW = Math.floor(buffer.width * scale)
    const drawH = Math.floor(buffer.height * scale)
    const ox = Math.floor((canvas.width - drawW) / 2)
    const oy = Math.floor((canvas.height - drawH) / 2)
    ctx.drawImage(off, ox, oy, drawW, drawH)

    if (showGrid && scale >= 4) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
      ctx.lineWidth = 1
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
      ctx.setLineDash([4, 3])
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(ox, py)
      ctx.lineTo(ox + drawW, py)
      ctx.stroke()
      ctx.setLineDash([])
    }
  }, [buffer, displaySize, showGrid, showBaseline, footMarginPx])

  return (
    <canvas
      ref={canvasRef}
      width={displaySize}
      height={displaySize}
      className={`pixel-crisp block ${className}`}
      style={{ width: displaySize, height: displaySize }}
    />
  )
})
