import { useEffect, useRef, type ReactNode } from 'react'
import type { NineSliceMargins } from '@shared/types'
import {
  drawNineSliceOnCanvas,
  getCroppedUiCanvas,
  renderButtonStateCanvas,
  type UiButtonState,
} from '@/lib/uiExport'

export interface NineSliceBoxProps {
  imageUrl?: string | null
  margins: NineSliceMargins
  width: number
  height: number
  pixelCrisp?: boolean
  buttonState?: UiButtonState
  cornerScale?: number
  className?: string
  children?: ReactNode
}

/**
 * Reusable live 9-Slice Retina Canvas box (L-013 compliant):
 * - Crops UI source at full native resolution (`maxOutputDim = 0`, never artificially capped at 512px)
 * - Allocates `<canvas>` backing pixels at `Math.round(logicalSize * dpr)` for crisp 2×/3× HiDPI rendering
 * - Draws 4 unstretched corners + 4 cleanly stretched edges + 1 center fill, optionally deriving button states
 */
export function NineSliceBox({
  imageUrl,
  margins,
  width,
  height,
  pixelCrisp = false,
  buttonState = 'normal',
  cornerScale = 0.45,
  className = '',
  children,
}: NineSliceBoxProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !imageUrl) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let cancelled = false
    // L-013: pass maxOutputDim = 0 so 1K/2K/4K UI textures keep full native pixels without 512px blur cap
    void getCroppedUiCanvas(imageUrl, 0, pixelCrisp)
      .then((cropped) => {
        if (cancelled) return
        const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1))
        const bw = Math.max(4, Math.round(width * dpr))
        const bh = Math.max(4, Math.round(height * dpr))
        if (canvas.width !== bw) canvas.width = bw
        if (canvas.height !== bh) canvas.height = bh
        ctx.clearRect(0, 0, bw, bh)

        const src =
          buttonState === 'normal'
            ? cropped.canvas
            : renderButtonStateCanvas(cropped.canvas, buttonState)

        // Normalize visual corner thickness across 1K vs 2K/4K full-res sources while keeping full Retina pixel sharpness
        const sourceNorm = Math.min(1, 1024 / Math.max(256, cropped.width, cropped.height))
        drawNineSliceOnCanvas(ctx, src, bw, bh, margins, {
          pixelCrisp,
          cornerScale: cornerScale * dpr * sourceNorm,
        })
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [
    imageUrl,
    margins.left,
    margins.right,
    margins.top,
    margins.bottom,
    width,
    height,
    pixelCrisp,
    buttonState,
    cornerScale,
  ])

  return (
    <div
      className={`relative select-none ${className}`}
      style={{ width, height }}
    >
      {imageUrl ? (
        <canvas
          ref={canvasRef}
          className={`${pixelCrisp ? 'pixel-crisp ' : ''}pointer-events-none absolute inset-0 h-full w-full`}
        />
      ) : (
        <div className="pointer-events-none absolute inset-0 rounded-lg border border-sky-400/35 bg-slate-950/80" />
      )}
      <div className="relative z-10 flex h-full w-full items-center justify-center">{children}</div>
    </div>
  )
}
