import { useCallback, useEffect, useRef, useState } from 'react'
import {
  CircleDot,
  Eraser,
  Hash,
  Paintbrush,
  Pencil,
  Square,
  Trash2,
  Undo2,
} from 'lucide-react'

export type OverlayEditMode = 'markup' | 'mask'

export interface CanvasOverlayExport {
  mode: OverlayEditMode
  hasDrawing: boolean
  /** Composited base image + bright red markups/circles/numbers (for markup mode) */
  markupDataUrl: string | null
  /** Binary white-on-black PNG mask (white = editable, black = 100% locked original; for mask mode) */
  maskDataUrl: string | null
  /** Count of numbered badges placed in markup mode */
  badgeCount: number
}

interface DrawStroke {
  kind: 'freehand' | 'box' | 'badge'
  mode: OverlayEditMode
  erase?: boolean
  sizeRatio: number
  points: Array<{ x: number; y: number }>
  badgeNum?: number
}

interface CanvasMarkupMaskOverlayProps {
  imageUrl: string
  allowedModes?: OverlayEditMode[]
  initialMode?: OverlayEditMode
  pixelCrisp?: boolean
  maxHeightClass?: string
  hintText?: string
  onChange: (payload: CanvasOverlayExport) => void
}

/**
 * Reusable interactive Retina-crisp Canvas overlay over any preview image:
 * - **涂鸦圈选 (markup)**: draw red circles, boxes, or numbered badges (`1, 2, 3...`) onto a
 *   clean visual guide exported alongside the original image.
 * - **硬遮罩 (mask)**: paint a crisp white-on-black binary mask confining edits strictly to the
 *   painted zone while locking every outside pixel 100% bit-identical via server-side diff-patch.
 */
export function CanvasMarkupMaskOverlay({
  imageUrl,
  allowedModes = ['markup', 'mask'],
  initialMode,
  pixelCrisp = false,
  maxHeightClass = 'max-h-[340px]',
  hintText,
  onChange,
}: CanvasMarkupMaskOverlayProps) {
  const defaultMode: OverlayEditMode =
    initialMode && allowedModes.includes(initialMode) ? initialMode : allowedModes[0] || 'markup'

  const [mode, setMode] = useState<OverlayEditMode>(defaultMode)
  const [markupTool, setMarkupTool] = useState<'freehand' | 'box' | 'badge'>('freehand')
  const [maskTool, setMaskTool] = useState<'brush' | 'eraser'>('brush')
  const [brushPct, setBrushPct] = useState<number>(4)
  const [strokes, setStrokes] = useState<DrawStroke[]>([])
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 512, h: 512 })

  const imgRef = useRef<HTMLImageElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const activeStrokeRef = useRef<DrawStroke | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  // Reset drawings when source image changes
  useEffect(() => {
    setStrokes([])
    activeStrokeRef.current = null
    onChangeRef.current({
      mode,
      hasDrawing: false,
      markupDataUrl: null,
      maskDataUrl: null,
      badgeCount: 0,
    })
  }, [imageUrl])

  const drawStrokesOnCtx = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      w: number,
      h: number,
      list: DrawStroke[],
      target: 'preview' | 'export_markup' | 'export_mask',
      renderMode: OverlayEditMode
    ) => {
      const minDim = Math.max(16, Math.min(w, h))
      if (target === 'export_mask') {
        ctx.fillStyle = '#000000'
        ctx.fillRect(0, 0, w, h)
      }

      for (const s of list) {
        if (s.mode !== renderMode) continue
        const pxWidth = Math.max(2, Math.round(minDim * (s.sizeRatio / 100)))

        if (renderMode === 'mask') {
          ctx.save()
          ctx.lineCap = 'round'
          ctx.lineJoin = 'round'
          ctx.lineWidth = pxWidth * 2.2
          if (target === 'export_mask') {
            ctx.strokeStyle = s.erase ? '#000000' : '#FFFFFF'
            ctx.fillStyle = s.erase ? '#000000' : '#FFFFFF'
          } else {
            ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over'
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.58)'
            ctx.fillStyle = 'rgba(56, 189, 248, 0.58)'
          }
          if (s.points.length === 1) {
            ctx.beginPath()
            ctx.arc(s.points[0].x * w, s.points[0].y * h, pxWidth * 1.1, 0, Math.PI * 2)
            ctx.fill()
          } else if (s.points.length > 1) {
            ctx.beginPath()
            ctx.moveTo(s.points[0].x * w, s.points[0].y * h)
            for (let i = 1; i < s.points.length; i++) {
              ctx.lineTo(s.points[i].x * w, s.points[i].y * h)
            }
            ctx.stroke()
          }
          ctx.restore()
          continue
        }

        // Markup mode: bold bright red circles/boxes/numbered badges
        ctx.save()
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        const strokeW = Math.max(3, Math.round(minDim * Math.max(0.009, s.sizeRatio / 240)))
        ctx.strokeStyle = '#FF1E2D'
        ctx.lineWidth = strokeW

        if (s.kind === 'freehand' && s.points.length > 0) {
          ctx.beginPath()
          ctx.moveTo(s.points[0].x * w, s.points[0].y * h)
          for (let i = 1; i < s.points.length; i++) {
            ctx.lineTo(s.points[i].x * w, s.points[i].y * h)
          }
          ctx.stroke()
        } else if (s.kind === 'box' && s.points.length >= 2) {
          const p0 = s.points[0]
          const p1 = s.points[s.points.length - 1]
          const rx = Math.min(p0.x, p1.x) * w
          const ry = Math.min(p0.y, p1.y) * h
          const rw = Math.abs(p1.x - p0.x) * w
          const rh = Math.abs(p1.y - p0.y) * h
          ctx.strokeRect(rx, ry, rw, rh)
        } else if (s.kind === 'badge' && s.points.length > 0) {
          const p = s.points[0]
          const r = Math.max(12, Math.round(minDim * 0.036))
          const cx = p.x * w
          const cy = p.y * h
          ctx.beginPath()
          ctx.arc(cx, cy, r, 0, Math.PI * 2)
          ctx.fillStyle = '#FF1E2D'
          ctx.fill()
          ctx.lineWidth = Math.max(2, Math.round(r * 0.14))
          ctx.strokeStyle = '#FFFFFF'
          ctx.stroke()
          ctx.fillStyle = '#FFFFFF'
          ctx.font = `700 ${Math.round(r * 1.15)}px ui-sans-serif, system-ui, sans-serif`
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(String(s.badgeNum ?? 1), cx, cy + 0.5)
        }
        ctx.restore()
      }
    },
    []
  )

  const redrawPreview = useCallback(
    (overrideList?: DrawStroke[]) => {
      const canvas = canvasRef.current
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) return
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
      const bw = Math.round(rect.width * dpr)
      const bh = Math.round(rect.height * dpr)
      if (canvas.width !== bw) canvas.width = bw
      if (canvas.height !== bh) canvas.height = bh
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, bw, bh)
      const list = overrideList ?? strokes
      drawStrokesOnCtx(ctx, bw, bh, list, 'preview', mode)
    },
    [strokes, mode, drawStrokesOnCtx]
  )

  const emitExport = useCallback(
    (nextStrokes: DrawStroke[], nextMode: OverlayEditMode) => {
      const active = nextStrokes.filter((s) => s.mode === nextMode)
      const badgeCount = active.filter((s) => s.kind === 'badge').length
      if (active.length === 0) {
        onChangeRef.current({
          mode: nextMode,
          hasDrawing: false,
          markupDataUrl: null,
          maskDataUrl: null,
          badgeCount: 0,
        })
        return
      }

      const maxDim = 1024
      const scale = Math.min(1, maxDim / Math.max(naturalSize.w, naturalSize.h, 1))
      const outW = Math.max(64, Math.round(naturalSize.w * scale))
      const outH = Math.max(64, Math.round(naturalSize.h * scale))
      const off = document.createElement('canvas')
      off.width = outW
      off.height = outH
      const ctx = off.getContext('2d')
      if (!ctx) return

      if (nextMode === 'mask') {
        drawStrokesOnCtx(ctx, outW, outH, active, 'export_mask', 'mask')
        onChangeRef.current({
          mode: 'mask',
          hasDrawing: true,
          markupDataUrl: null,
          maskDataUrl: off.toDataURL('image/png'),
          badgeCount: 0,
        })
      } else {
        const img = imgRef.current
        if (img && img.complete && img.naturalWidth > 0) {
          ctx.drawImage(img, 0, 0, outW, outH)
        }
        drawStrokesOnCtx(ctx, outW, outH, active, 'export_markup', 'markup')
        onChangeRef.current({
          mode: 'markup',
          hasDrawing: true,
          markupDataUrl: off.toDataURL('image/png'),
          maskDataUrl: null,
          badgeCount,
        })
      }
    },
    [naturalSize, drawStrokesOnCtx]
  )

  useEffect(() => {
    redrawPreview()
  }, [strokes, mode, redrawPreview])

  useEffect(() => {
    const onResize = () => redrawPreview()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [redrawPreview])

  const getNormPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)))
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
    return { x, y }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = getNormPoint(e)

    if (mode === 'markup' && markupTool === 'badge') {
      const nextNum = strokes.filter((s) => s.mode === 'markup' && s.kind === 'badge').length + 1
      const next = [
        ...strokes,
        {
          kind: 'badge' as const,
          mode: 'markup' as const,
          sizeRatio: brushPct,
          points: [pt],
          badgeNum: nextNum,
        },
      ]
      setStrokes(next)
      emitExport(next, mode)
      return
    }

    const stroke: DrawStroke = {
      kind: mode === 'markup' && markupTool === 'box' ? 'box' : 'freehand',
      mode,
      erase: mode === 'mask' && maskTool === 'eraser',
      sizeRatio: brushPct,
      points: [pt],
    }
    activeStrokeRef.current = stroke
    redrawPreview([...strokes, stroke])
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cur = activeStrokeRef.current
    if (!cur) return
    const pt = getNormPoint(e)
    if (cur.kind === 'box') {
      cur.points = [cur.points[0], pt]
    } else {
      cur.points.push(pt)
    }
    redrawPreview([...strokes, cur])
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const cur = activeStrokeRef.current
    if (!cur) return
    activeStrokeRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const next = [...strokes, cur]
    setStrokes(next)
    emitExport(next, mode)
  }

  const handleUndo = () => {
    const idx = [...strokes].reverse().findIndex((s) => s.mode === mode)
    if (idx < 0) return
    const removeAt = strokes.length - 1 - idx
    const next = strokes.filter((_, i) => i !== removeAt)
    setStrokes(next)
    emitExport(next, mode)
  }

  const handleClear = () => {
    const next = strokes.filter((s) => s.mode !== mode)
    setStrokes(next)
    emitExport(next, mode)
  }

  const handleModeSwitch = (nextMode: OverlayEditMode) => {
    setMode(nextMode)
    emitExport(strokes, nextMode)
  }

  const activeCount = strokes.filter((s) => s.mode === mode).length
  const badgeCount = strokes.filter((s) => s.mode === 'markup' && s.kind === 'badge').length

  return (
    <div className="space-y-2 rounded-lg border border-slate-700/80 bg-[#0A0E16] p-2.5">
      {/* Compact Mode & Tool Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {allowedModes.length > 1 && (
            <div className="inline-flex rounded-md border border-slate-800 bg-[#111622] p-0.5">
              {allowedModes.includes('markup') && (
                <button
                  type="button"
                  aria-pressed={mode === 'markup'}
                  onClick={() => handleModeSwitch('markup')}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                    mode === 'markup'
                      ? 'bg-rose-500/25 text-rose-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Pencil className="h-3 w-3" aria-hidden="true" />
                  <span>红笔涂鸦圈选</span>
                </button>
              )}
              {allowedModes.includes('mask') && (
                <button
                  type="button"
                  aria-pressed={mode === 'mask'}
                  onClick={() => handleModeSwitch('mask')}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-semibold ${
                    mode === 'mask'
                      ? 'bg-cyan-500/25 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Paintbrush className="h-3 w-3" aria-hidden="true" />
                  <span>硬遮罩锁原图</span>
                </button>
              )}
            </div>
          )}

          {mode === 'markup' ? (
            <div className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5">
              <button
                type="button"
                aria-pressed={markupTool === 'freehand'}
                onClick={() => setMarkupTool('freehand')}
                title="红笔自由圈选或画箭头"
                className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 ${
                  markupTool === 'freehand'
                    ? 'bg-rose-500/20 text-rose-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <CircleDot className="h-3 w-3" aria-hidden="true" />
                <span>画圈</span>
              </button>
              <button
                type="button"
                aria-pressed={markupTool === 'box'}
                onClick={() => setMarkupTool('box')}
                title="拖拽矩形红框"
                className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 ${
                  markupTool === 'box'
                    ? 'bg-rose-500/20 text-rose-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Square className="h-3 w-3" aria-hidden="true" />
                <span>方框</span>
              </button>
              <button
                type="button"
                aria-pressed={markupTool === 'badge'}
                onClick={() => setMarkupTool('badge')}
                title="点击画面依次打上 1, 2, 3 序号标（适合批量拆件）"
                className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 ${
                  markupTool === 'badge'
                    ? 'bg-rose-500/20 text-rose-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Hash className="h-3 w-3" aria-hidden="true" />
                <span>标号{badgeCount > 0 ? ` (${badgeCount})` : ''}</span>
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5">
              <button
                type="button"
                aria-pressed={maskTool === 'brush'}
                onClick={() => setMaskTool('brush')}
                title="涂蓝区域=允许 AI 修改；未涂区域=100% 锁定原图像素"
                className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 ${
                  maskTool === 'brush'
                    ? 'bg-cyan-500/20 text-cyan-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Paintbrush className="h-3 w-3" aria-hidden="true" />
                <span>涂可改区</span>
              </button>
              <button
                type="button"
                aria-pressed={maskTool === 'eraser'}
                onClick={() => setMaskTool('eraser')}
                title="擦除遮罩以锁定原图像素"
                className={`inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 ${
                  maskTool === 'eraser'
                    ? 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Eraser className="h-3 w-3" aria-hidden="true" />
                <span>橡皮</span>
              </button>
            </div>
          )}

          <label className="inline-flex items-center gap-1 text-[10px] text-slate-400">
            <span>粗细</span>
            <input
              type="range"
              min={2}
              max={12}
              value={brushPct}
              onChange={(e) => setBrushPct(Number(e.target.value))}
              className="w-14 cursor-pointer accent-cyan-400"
            />
          </label>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={activeCount === 0}
            onClick={handleUndo}
            title="撤销上一笔"
            className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-white disabled:opacity-40"
          >
            <Undo2 className="h-3 w-3" aria-hidden="true" />
            <span>撤销</span>
          </button>
          <button
            type="button"
            disabled={activeCount === 0}
            onClick={handleClear}
            title="清空当前标注"
            className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-rose-200 disabled:opacity-40"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            <span>清空</span>
          </button>
        </div>
      </div>

      {/* Interactive Image + Retina Canvas Stack */}
      <div className="flex justify-center overflow-hidden rounded-md border border-slate-800 bg-[repeating-conic-gradient(#161b26_0%_25%,#0f131c_0%_50%)] bg-[length:14px_14px] p-1">
        <div className="relative inline-block leading-none select-none">
          <img
            ref={imgRef}
            src={imageUrl}
            alt="可交互标注画布"
            crossOrigin="anonymous"
            onLoad={(e) => {
              const el = e.currentTarget
              if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight })
              }
              window.requestAnimationFrame(() => redrawPreview())
            }}
            className={`block ${maxHeightClass} w-auto max-w-full object-contain ${
              pixelCrisp ? 'pixel-crisp' : ''
            }`}
            draggable={false}
          />
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
          />
        </div>
      </div>

      <p className="text-[10px] text-slate-400">
        {hintText ||
          (mode === 'mask'
            ? '硬遮罩模式：仅蓝色涂抹区允许 AI 修改，未涂区域在服务端 100% 锁定原图像素（零变暗、零串味）。'
            : '涂鸦圈选模式：直接用红笔圈出目标部位或点击打上 1/2/3 序号，AI 将严格按圈选执行且不留红线。')}
      </p>
    </div>
  )
}
