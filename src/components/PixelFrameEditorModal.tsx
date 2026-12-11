import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Eraser,
  Pencil,
  Pipette,
  RotateCcw,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react'
import { DIRECTION_LABELS_ZH, type Direction8, type FrameOffset } from '@shared/types'
import {
  clonePixelBuffer,
  hexToRgb,
  inpaintTelea,
  rgbToHex,
  type PixelBuffer,
} from '@shared/pixelCore'

interface PixelFrameEditorModalProps {
  open: boolean
  direction: Direction8
  frameIndex: number
  buffer: PixelBuffer | null
  offset: FrameOffset
  palette: string[]
  onApply: (updatedBuffer: PixelBuffer, updatedOffset: FrameOffset) => void
  onReset: () => void
  onClose: () => void
}

type Tool = 'pencil' | 'eraser' | 'eyedropper' | 'inpaint'

export function PixelFrameEditorModal({
  open,
  direction,
  frameIndex,
  buffer,
  offset,
  palette,
  onApply,
  onReset,
  onClose,
}: PixelFrameEditorModalProps) {
  const [draft, setDraft] = useState<PixelBuffer | null>(null)
  const [history, setHistory] = useState<PixelBuffer[]>([])
  const [tool, setTool] = useState<Tool>('pencil')
  const [color, setColor] = useState<string>(palette[0] || '#14182E')
  const [localOffset, setLocalOffset] = useState<FrameOffset>(offset)
  const [painting, setPainting] = useState(false)
  const [inpaintMask, setInpaintMask] = useState<Uint8Array | null>(null)
  const inpaintMaskRef = useRef<Uint8Array | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (open && buffer) {
      setDraft(clonePixelBuffer(buffer))
      setHistory([])
      setLocalOffset(offset)
      if (palette.length > 0) setColor(palette[0])
    }
  }, [open, buffer, offset, palette])

  const editorDpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const canvasPx = Math.max(Math.round(360 * editorDpr), draft?.width || 384)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !draft) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.clearRect(0, 0, canvasPx, canvasPx)
    const off = document.createElement('canvas')
    off.width = draft.width
    off.height = draft.height
    off.getContext('2d')!.putImageData(
      new ImageData(new Uint8ClampedArray(draft.data), draft.width, draft.height),
      0,
      0
    )

    ctx.imageSmoothingEnabled = false
    ctx.drawImage(off, 0, 0, canvasPx, canvasPx)

    // Render live pink preview overlay for Telea inpaint repair brush strokes
    if (inpaintMask && inpaintMask.length === draft.width * draft.height) {
      const cell = canvasPx / draft.width
      ctx.fillStyle = 'rgba(244, 63, 94, 0.52)'
      for (let y = 0; y < draft.height; y++) {
        const rowOff = y * draft.width
        for (let x = 0; x < draft.width; x++) {
          if (inpaintMask[rowOff + x]) {
            ctx.fillRect(x * cell, y * cell, Math.ceil(cell), Math.ceil(cell))
          }
        }
      }
    }

    // Draw crisp pixel grid only when cells are large enough (>= 6 CSS px per logical pixel)
    const cell = canvasPx / draft.width
    if (cell >= 6 * editorDpr) {
      ctx.strokeStyle = 'rgba(255,255,255,0.09)'
      ctx.lineWidth = Math.max(1, Math.round(editorDpr * 0.5))
      for (let i = 0; i <= draft.width; i++) {
        const p = Math.round(i * cell) + 0.5
        ctx.beginPath()
        ctx.moveTo(p, 0)
        ctx.lineTo(p, canvasPx)
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(0, p)
        ctx.lineTo(canvasPx, p)
        ctx.stroke()
      }
    }
  }, [draft, canvasPx, editorDpr, inpaintMask])

  if (!open || !draft) return null

  const applyAtEvent = (e: React.PointerEvent<HTMLCanvasElement>, pushUndo: boolean) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const px = Math.floor(((e.clientX - rect.left) / rect.width) * draft.width)
    const py = Math.floor(((e.clientY - rect.top) / rect.height) * draft.height)
    if (px < 0 || py < 0 || px >= draft.width || py >= draft.height) return

    const idx = (py * draft.width + px) * 4

    if (tool === 'eyedropper') {
      if (draft.data[idx + 3] >= 128) {
        setColor(rgbToHex(draft.data[idx], draft.data[idx + 1], draft.data[idx + 2]))
        setTool('pencil')
      }
      return
    }

    if (tool === 'inpaint') {
      const nextMask =
        inpaintMaskRef.current && inpaintMaskRef.current.length === draft.width * draft.height
          ? new Uint8Array(inpaintMaskRef.current)
          : new Uint8Array(draft.width * draft.height)
      const brushRad = draft.width >= 128 ? 2 : 1
      for (let dy = -brushRad; dy <= brushRad; dy++) {
        const yy = py + dy
        if (yy < 0 || yy >= draft.height) continue
        for (let dx = -brushRad; dx <= brushRad; dx++) {
          const xx = px + dx
          if (xx < 0 || xx >= draft.width) continue
          if (dx * dx + dy * dy <= brushRad * brushRad + 1) {
            nextMask[yy * draft.width + xx] = 1
          }
        }
      }
      inpaintMaskRef.current = nextMask
      setInpaintMask(nextMask)
      return
    }

    if (pushUndo) {
      setHistory((h) => [...h.slice(-19), clonePixelBuffer(draft)])
    }

    const next = clonePixelBuffer(draft)
    if (tool === 'eraser') {
      next.data[idx] = 0
      next.data[idx + 1] = 0
      next.data[idx + 2] = 0
      next.data[idx + 3] = 0
    } else {
      const { r, g, b } = hexToRgb(color)
      next.data[idx] = r
      next.data[idx + 1] = g
      next.data[idx + 2] = b
      next.data[idx + 3] = 255
    }
    setDraft(next)
  }

  const handleUndo = () => {
    if (history.length === 0) return
    const prev = history[history.length - 1]
    setHistory((h) => h.slice(0, -1))
    setDraft(prev)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="单帧像素精修器"
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-700 bg-[#111622] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-white">
              单帧像素精修 · {DIRECTION_LABELS_ZH[direction]} · 第 {frameIndex + 1} 帧
            </h3>
            <p className="text-[11px] text-slate-400">
              逐像素修补杂点、擦除残留边、或按 1px 微调单帧对齐位置
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-5 p-5 md:grid-cols-12">
          {/* Canvas */}
          <div className="flex items-center justify-center rounded-xl border border-slate-800 pixel-checker p-3 md:col-span-7">
            <canvas
              ref={canvasRef}
              width={canvasPx}
              height={canvasPx}
              onPointerDown={(e) => {
                setPainting(true)
                e.currentTarget.setPointerCapture(e.pointerId)
                applyAtEvent(e, true)
              }}
              onPointerMove={(e) => {
                if (painting && tool !== 'eyedropper') applyAtEvent(e, false)
              }}
              onPointerUp={() => {
                setPainting(false)
                if (tool === 'inpaint' && inpaintMaskRef.current) {
                  const mask = inpaintMaskRef.current
                  inpaintMaskRef.current = null
                  setInpaintMask(null)
                  setHistory((h) => [...h.slice(-19), clonePixelBuffer(draft)])
                  setDraft(inpaintTelea(draft, mask, draft.width >= 128 ? 5 : 3))
                }
              }}
              className="pixel-crisp h-[320px] w-[320px] cursor-crosshair rounded border border-white/10 sm:h-[360px] sm:w-[360px]"
            />
          </div>

          {/* Tools */}
          <div className="flex flex-col justify-between gap-4 md:col-span-5">
            <div className="space-y-4">
              {/* Tool Buttons */}
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-400 uppercase">绘制工具</span>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {(
                    [
                      { id: 'pencil', label: '画笔', icon: Pencil },
                      { id: 'eraser', label: '橡皮', icon: Eraser },
                      { id: 'inpaint', label: '修复笔', icon: Sparkles },
                      { id: 'eyedropper', label: '吸管', icon: Pipette },
                    ] as const
                  ).map((t) => {
                    const Icon = t.icon
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTool(t.id)}
                        className={`flex cursor-pointer items-center justify-center gap-1 rounded-lg border py-2 text-xs font-medium transition ${
                          tool === t.id
                            ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                            : 'border-slate-800 bg-[#0B0E14] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {t.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Palette */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase">
                    角色锁定色板
                  </span>
                  <input
                    type="color"
                    value={color}
                    onChange={(e) => {
                      setColor(e.target.value)
                      setTool('pencil')
                    }}
                    className="h-6 w-8 cursor-pointer rounded border border-slate-700 bg-transparent"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-2.5">
                  {palette.slice(0, 24).map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      title={hex}
                      onClick={() => {
                        setColor(hex)
                        setTool('pencil')
                      }}
                      className={`h-6 w-6 cursor-pointer rounded border transition ${
                        color.toUpperCase() === hex.toUpperCase()
                          ? 'scale-110 border-white ring-2 ring-cyan-400'
                          : 'border-white/15 hover:scale-105'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>

              {/* 1px Nudge Offset */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase">
                    帧位置微调 (px)
                  </span>
                  <span className="font-mono text-[11px] text-cyan-300">
                    dx: {localOffset.dx}, dy: {localOffset.dy}
                  </span>
                </div>
                <div className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-2">
                  <button
                    type="button"
                    onClick={() => setLocalOffset((o) => ({ ...o, dx: o.dx - 1 }))}
                    className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800"
                    aria-label="左移 1 像素"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocalOffset((o) => ({ ...o, dy: o.dy - 1 }))}
                    className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800"
                    aria-label="上移 1 像素"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocalOffset((o) => ({ ...o, dy: o.dy + 1 }))}
                    className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800"
                    aria-label="下移 1 像素"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocalOffset((o) => ({ ...o, dx: o.dx + 1 }))}
                    className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800"
                    aria-label="右移 1 像素"
                  >
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocalOffset({ dx: 0, dy: 0 })}
                    className="ml-2 cursor-pointer rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-400 hover:text-white"
                  >
                    归零
                  </button>
                </div>
              </div>
            </div>

            {/* Bottom Actions */}
            <div className="space-y-2">
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={history.length === 0}
                  onClick={handleUndo}
                  className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-700 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  撤销 ({history.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onReset()
                    onClose()
                  }}
                  className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 py-1.5 text-xs text-rose-200 hover:bg-rose-500/20"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重置原帧
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  onApply(draft, localOffset)
                  onClose()
                }}
                className="w-full cursor-pointer rounded-xl bg-cyan-500 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-cyan-400"
              >
                应用修补到当前帧
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
