import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, RotateCcw, Ruler, Sparkles, X } from 'lucide-react'
import {
  DIRECTION_LABELS_ZH,
  type ChromaKeyColor,
  type Direction8,
  type PixelProcessConfig,
  type SpriteCalibrationAnchor,
} from '@shared/types'
import {
  hasNativeTransparentBorder,
  measureCoreAnchorX,
  measureCoreBodySpan,
  processSpriteBatch,
  removeChromaBackground,
  type PixelBuffer,
} from '@shared/pixelCore'
import { pixelBufferToCanvas } from '@/lib/pixelEngine'

interface SpriteRulerCalibratorModalProps {
  open: boolean
  title: string
  direction: Direction8
  rawBuffer: PixelBuffer | null
  chromaHex: ChromaKeyColor
  processConfig: PixelProcessConfig
  fixedTargetBodyPx: number
  standardBodyPx: number
  existingCalibration?: SpriteCalibrationAnchor | null
  demoMode: boolean
  aiBusy?: boolean
  onRunSingleAi?: () => Promise<SpriteCalibrationAnchor | null>
  onApply: (next: SpriteCalibrationAnchor) => void
  onResetToAuto: () => void
  onClose: () => void
}

type DragTarget = 'top' | 'bottom' | 'pivot' | null

const EDITOR_CSS_SIZE = 384
const PREVIEW_CSS_SIZE = 240

export function SpriteRulerCalibratorModal({
  open,
  title,
  direction,
  rawBuffer,
  chromaHex,
  processConfig,
  fixedTargetBodyPx,
  standardBodyPx,
  existingCalibration,
  demoMode,
  aiBusy = false,
  onRunSingleAi,
  onApply,
  onResetToAuto,
  onClose,
}: SpriteRulerCalibratorModalProps) {
  const isHdSmooth = processConfig.outputMode === 'hd_smooth'

  // Compute matted transparent buffer once for crisp left-side inspection & heuristic initial lines
  const mattedBuffer = useMemo(() => {
    if (!rawBuffer) return null
    if (!processConfig.removeBackground || hasNativeTransparentBorder(rawBuffer)) return rawBuffer
    const effChroma = processConfig.chromaHex === 'auto' ? chromaHex : processConfig.chromaHex
    return removeChromaBackground(
      rawBuffer,
      effChroma,
      processConfig.chromaTolerance,
      processConfig.despillStrength,
      { softEdge: isHdSmooth }
    )
  }, [
    rawBuffer,
    processConfig.removeBackground,
    processConfig.chromaHex,
    processConfig.chromaTolerance,
    processConfig.despillStrength,
    chromaHex,
    isHdSmooth,
  ])

  const heuristicDefaults = useMemo(() => {
    if (!mattedBuffer) return { coreTopNorm: 0.16, coreBottomNorm: 0.88, pivotXNorm: 0.5 }
    const sp = measureCoreBodySpan(mattedBuffer)
    if (!sp) return { coreTopNorm: 0.16, coreBottomNorm: 0.88, pivotXNorm: 0.5 }
    const ax = measureCoreAnchorX(mattedBuffer, sp)
    return {
      coreTopNorm: Number((sp.coreMinY / mattedBuffer.height).toFixed(4)),
      coreBottomNorm: Number((sp.coreMaxY / mattedBuffer.height).toFixed(4)),
      pivotXNorm: Number((ax / mattedBuffer.width).toFixed(4)),
    }
  }, [mattedBuffer])

  const [coreTopNorm, setCoreTopNorm] = useState(0.16)
  const [coreBottomNorm, setCoreBottomNorm] = useState(0.88)
  const [pivotXNorm, setPivotXNorm] = useState(0.5)
  const [note, setNote] = useState<string | undefined>(undefined)
  const [sourceLabel, setSourceLabel] = useState<'manual' | 'ai' | 'heuristic'>('heuristic')
  const [dragging, setDragging] = useState<DragTarget>(null)
  const [hoverTarget, setHoverTarget] = useState<DragTarget>(null)

  useEffect(() => {
    if (!open) return
    if (existingCalibration) {
      setCoreTopNorm(existingCalibration.coreTopNorm)
      setCoreBottomNorm(existingCalibration.coreBottomNorm)
      setPivotXNorm(existingCalibration.pivotXNorm)
      setNote(existingCalibration.note)
      setSourceLabel(existingCalibration.source)
    } else {
      setCoreTopNorm(heuristicDefaults.coreTopNorm)
      setCoreBottomNorm(heuristicDefaults.coreBottomNorm)
      setPivotXNorm(heuristicDefaults.pivotXNorm)
      setNote(undefined)
      setSourceLabel('heuristic')
    }
  }, [open, existingCalibration, heuristicDefaults])

  const draftCal: SpriteCalibrationAnchor = useMemo(
    () => ({
      coreTopNorm,
      coreBottomNorm,
      pivotXNorm,
      source: 'manual',
      updatedAt: new Date().toISOString(),
      note,
    }),
    [coreTopNorm, coreBottomNorm, pivotXNorm, note]
  )

  const livePreviewBuf = useMemo(() => {
    if (!rawBuffer) return null
    const resolvedCfg: PixelProcessConfig = {
      ...processConfig,
      chromaHex: processConfig.chromaHex === 'auto' ? chromaHex : processConfig.chromaHex,
    }
    const { frames } = processSpriteBatch([rawBuffer], resolvedCfg, [direction], {
      fixedTargetBodyPx,
      calibrationsByGroup: { [direction]: draftCal },
    })
    return frames[0] ?? null
  }, [rawBuffer, processConfig, chromaHex, direction, fixedTargetBodyPx, draftCal])

  const editorCanvasRef = useRef<HTMLCanvasElement>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const dpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1

  // Draw Left Editor Canvas (raw matted sprite + interactive yellow top, cyan bottom, white pivot lines)
  useEffect(() => {
    const el = editorCanvasRef.current
    if (!el || !open) return
    const ctx = el.getContext('2d')
    if (!ctx) return
    const size = EDITOR_CSS_SIZE
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size, size)

    // Subtle dark checkerboard
    const cell = 12
    for (let y = 0; y < size; y += cell) {
      for (let x = 0; x < size; x += cell) {
        ctx.fillStyle = ((x / cell + y / cell) & 1) === 0 ? '#141B29' : '#1B2436'
        ctx.fillRect(x, y, cell, cell)
      }
    }

    if (mattedBuffer) {
      const spriteCanvas = pixelBufferToCanvas(mattedBuffer)
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(spriteCanvas, 0, 0, size, size)
    }

    const topY = Math.round(coreTopNorm * size)
    const botY = Math.round(coreBottomNorm * size)
    const pivX = Math.round(pivotXNorm * size)

    // Shaded core height band
    ctx.fillStyle = 'rgba(251, 191, 36, 0.06)'
    ctx.fillRect(0, topY, size, Math.max(1, botY - topY))

    // White vertical pivot line
    ctx.save()
    ctx.strokeStyle =
      dragging === 'pivot' || hoverTarget === 'pivot'
        ? 'rgba(255, 255, 255, 0.95)'
        : 'rgba(226, 232, 240, 0.65)'
    ctx.lineWidth = dragging === 'pivot' || hoverTarget === 'pivot' ? 2 : 1.25
    ctx.setLineDash([5, 4])
    ctx.beginPath()
    ctx.moveTo(pivX + 0.5, 0)
    ctx.lineTo(pivX + 0.5, size)
    ctx.stroke()
    ctx.restore()

    // Yellow horizontal coreTop line
    ctx.strokeStyle =
      dragging === 'top' || hoverTarget === 'top' ? '#FDE047' : 'rgba(251, 191, 36, 0.92)'
    ctx.lineWidth = dragging === 'top' || hoverTarget === 'top' ? 2.5 : 1.75
    ctx.beginPath()
    ctx.moveTo(0, topY + 0.5)
    ctx.lineTo(size, topY + 0.5)
    ctx.stroke()

    // Cyan horizontal coreBottom line
    ctx.strokeStyle =
      dragging === 'bottom' || hoverTarget === 'bottom' ? '#67E8F9' : 'rgba(34, 211, 238, 0.92)'
    ctx.lineWidth = dragging === 'bottom' || hoverTarget === 'bottom' ? 2.5 : 1.75
    ctx.beginPath()
    ctx.moveTo(0, botY + 0.5)
    ctx.lineTo(size, botY + 0.5)
    ctx.stroke()

    // Crisp pill labels
    ctx.font = '600 10px "JetBrains Mono", monospace'
    ctx.fillStyle = 'rgba(11, 14, 20, 0.88)'
    ctx.fillRect(6, Math.max(4, topY - 17), 78, 15)
    ctx.fillStyle = '#FCD34D'
    ctx.fillText(`头顶 ${(coreTopNorm * 100).toFixed(1)}%`, 10, Math.max(14, topY - 6))

    ctx.fillStyle = 'rgba(11, 14, 20, 0.88)'
    ctx.fillRect(6, Math.min(size - 19, botY + 3), 78, 15)
    ctx.fillStyle = '#67E8F9'
    ctx.fillText(`脚底 ${(coreBottomNorm * 100).toFixed(1)}%`, 10, Math.min(size - 8, botY + 14))

    ctx.fillStyle = 'rgba(11, 14, 20, 0.88)'
    const pivLabelX = Math.max(6, Math.min(size - 74, pivX - 34))
    ctx.fillRect(pivLabelX, size - 20, 68, 15)
    ctx.fillStyle = '#E2E8F0'
    ctx.fillText(`中轴 ${(pivotXNorm * 100).toFixed(0)}%`, pivLabelX + 4, size - 9)
  }, [open, mattedBuffer, coreTopNorm, coreBottomNorm, pivotXNorm, dragging, hoverTarget, dpr])

  // Draw Right WYSIWYG Preview Canvas (normalized sprite + 0.0H / 1.0H reference ruler)
  useEffect(() => {
    const el = previewCanvasRef.current
    if (!el || !open) return
    const ctx = el.getContext('2d')
    if (!ctx) return
    const size = PREVIEW_CSS_SIZE
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size, size)

    // Subtle meadow-like studio tile backdrop
    const tile = 16
    for (let y = 0; y < size; y += tile) {
      for (let x = 0; x < size; x += tile) {
        ctx.fillStyle = ((x / tile + y / tile) & 1) === 0 ? '#18222F' : '#1E2A3A'
        ctx.fillRect(x, y, tile, tile)
      }
    }

    if (livePreviewBuf) {
      const spriteCanvas = pixelBufferToCanvas(livePreviewBuf)
      ctx.imageSmoothingEnabled = isHdSmooth
      if (isHdSmooth) ctx.imageSmoothingQuality = 'high'
      const pad = 12
      const box = size - pad * 2
      const scaleRatio = box / Math.max(1, livePreviewBuf.width)
      const drawW = livePreviewBuf.width * scaleRatio
      const drawH = livePreviewBuf.height * scaleRatio
      const dx = (size - drawW) / 2
      const dy = (size - drawH) / 2
      ctx.drawImage(spriteCanvas, dx, dy, drawW, drawH)

      const footMargin = Math.max(0, Math.min(Math.floor(livePreviewBuf.height / 4), processConfig.footMarginPx))
      const footY = dy + (livePreviewBuf.height - footMargin) * scaleRatio
      const crownY = footY - fixedTargetBodyPx * scaleRatio
      const stdCrownY = footY - standardBodyPx * scaleRatio

      // 0.0H Ground baseline
      ctx.save()
      ctx.setLineDash([4, 3])
      ctx.lineWidth = 1.25
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.9)'
      ctx.beginPath()
      ctx.moveTo(10, footY)
      ctx.lineTo(size - 10, footY)
      ctx.stroke()

      // 1.0H Standard crown ruler
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.9)'
      ctx.beginPath()
      ctx.moveTo(10, stdCrownY)
      ctx.lineTo(size - 10, stdCrownY)
      ctx.stroke()

      if (Math.abs(fixedTargetBodyPx - standardBodyPx) >= 2) {
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.9)'
        ctx.beginPath()
        ctx.moveTo(10, crownY)
        ctx.lineTo(size - 10, crownY)
        ctx.stroke()
      }
      ctx.restore()

      ctx.font = '600 10px "JetBrains Mono", monospace'
      ctx.fillStyle = 'rgba(11, 14, 20, 0.86)'
      ctx.fillRect(size - 56, stdCrownY - 15, 48, 13)
      ctx.fillStyle = '#FCD34D'
      ctx.fillText('1.0H', size - 48, stdCrownY - 5)

      ctx.fillStyle = 'rgba(11, 14, 20, 0.86)'
      ctx.fillRect(10, footY - 15, 38, 13)
      ctx.fillStyle = '#67E8F9'
      ctx.fillText('0.0H', 14, footY - 5)
    }
  }, [open, livePreviewBuf, isHdSmooth, processConfig.footMarginPx, fixedTargetBodyPx, standardBodyPx, dpr])

  if (!open || !rawBuffer) return null

  const hitTest = (clientX: number, clientY: number): DragTarget => {
    const el = editorCanvasRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    const nx = (clientX - rect.left) / rect.width
    const ny = (clientY - rect.top) / rect.height
    const dTop = Math.abs(ny - coreTopNorm)
    const dBot = Math.abs(ny - coreBottomNorm)
    const dPiv = Math.abs(nx - pivotXNorm)
    const hitTol = 0.045
    const minY = Math.min(dTop, dBot)
    if (minY <= hitTol && minY <= dPiv) {
      return dTop <= dBot ? 'top' : 'bottom'
    }
    if (dPiv <= hitTol) return 'pivot'
    return null
  }

  const updateFromPointer = (target: DragTarget, clientX: number, clientY: number) => {
    const el = editorCanvasRef.current
    if (!el || !target) return
    const rect = el.getBoundingClientRect()
    const nx = Math.max(0.08, Math.min(0.92, (clientX - rect.left) / rect.width))
    const ny = Math.max(0.01, Math.min(0.99, (clientY - rect.top) / rect.height))
    if (target === 'top') {
      setCoreTopNorm(Number(Math.min(coreBottomNorm - 0.12, ny).toFixed(4)))
      setSourceLabel('manual')
    } else if (target === 'bottom') {
      setCoreBottomNorm(Number(Math.max(coreTopNorm + 0.12, ny).toFixed(4)))
      setSourceLabel('manual')
    } else if (target === 'pivot') {
      setPivotXNorm(Number(nx.toFixed(4)))
      setSourceLabel('manual')
    }
  }

  const cursorClass =
    dragging === 'pivot' || hoverTarget === 'pivot'
      ? 'cursor-ew-resize'
      : dragging === 'top' || dragging === 'bottom' || hoverTarget === 'top' || hoverTarget === 'bottom'
        ? 'cursor-ns-resize'
        : 'cursor-crosshair'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={`标尺微调 · ${title}`}
    >
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700/90 bg-[#0F1522] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Ruler className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
            <h2 className="truncate text-sm font-semibold text-white">
              标尺微调 · {title}（{direction} · {DIRECTION_LABELS_ZH[direction]}）
            </h2>
            <span
              className={`shrink-0 rounded px-2 py-0.5 font-mono text-[10px] font-medium ${
                sourceLabel === 'manual'
                  ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/35'
                  : sourceLabel === 'ai'
                    ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35'
                    : 'bg-slate-800 text-slate-300'
              }`}
            >
              {sourceLabel === 'manual'
                ? '手动锁定'
                : sourceLabel === 'ai'
                  ? 'AI 视觉定标'
                  : '启发式默认'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭标尺微调"
            className="cursor-pointer rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 gap-5 overflow-y-auto p-5 sm:grid-cols-[auto_1fr]">
          {/* Left Interactive Raw Canvas */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>在原图上直接拖动三条标尺线</span>
              <span className="font-mono text-slate-500 tabular-nums">
                {rawBuffer.width}×{rawBuffer.height}px
              </span>
            </div>
            <canvas
              ref={editorCanvasRef}
              width={Math.round(EDITOR_CSS_SIZE * dpr)}
              height={Math.round(EDITOR_CSS_SIZE * dpr)}
              style={{ width: EDITOR_CSS_SIZE, height: EDITOR_CSS_SIZE }}
              onPointerDown={(e) => {
                const hit = hitTest(e.clientX, e.clientY)
                if (!hit) return
                e.currentTarget.setPointerCapture(e.pointerId)
                setDragging(hit)
                updateFromPointer(hit, e.clientX, e.clientY)
              }}
              onPointerMove={(e) => {
                if (dragging) {
                  updateFromPointer(dragging, e.clientX, e.clientY)
                } else {
                  setHoverTarget(hitTest(e.clientX, e.clientY))
                }
              }}
              onPointerUp={(e) => {
                if (dragging) {
                  e.currentTarget.releasePointerCapture(e.pointerId)
                  setDragging(null)
                }
              }}
              className={`block touch-none rounded-xl border border-slate-700/80 ${cursorClass}`}
            />
            {note && (
              <p className="text-[11px] text-emerald-300/90">AI 判定备注：{note}</p>
            )}
          </div>

          {/* Right Live WYSIWYG Preview & Precision Controls */}
          <div className="flex flex-col justify-between gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>成品实时预览（$0）</span>
                <span className="font-mono text-amber-200 tabular-nums">
                  锁高 {fixedTargetBodyPx}px / {processConfig.targetSize}px 格
                </span>
              </div>
              <div className="flex justify-center rounded-xl border border-slate-800 bg-[#0B0F19] p-3">
                <canvas
                  ref={previewCanvasRef}
                  width={Math.round(PREVIEW_CSS_SIZE * dpr)}
                  height={Math.round(PREVIEW_CSS_SIZE * dpr)}
                  style={{ width: PREVIEW_CSS_SIZE, height: PREVIEW_CSS_SIZE }}
                  className={`block rounded-lg ${isHdSmooth ? '' : 'pixel-crisp'}`}
                />
              </div>
            </div>

            <div className="space-y-2.5 rounded-xl border border-slate-800/90 bg-[#0B101C] p-3 text-xs">
              <p className="text-[11px] leading-relaxed text-slate-400">
                <strong className="text-amber-200">黄线</strong>贴齐角色核心头顶（不含高举武器、护手、光环），
                <strong className="text-cyan-200">青线</strong>贴齐着地靴底，
                <strong className="text-slate-200">白虚线</strong>对齐站立重心。锁定后批量 AI 定标也不会覆盖你的手调结果。
              </p>
              <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
                <div className="rounded-md border border-amber-500/25 bg-amber-500/8 px-2 py-1 text-amber-200">
                  头顶 {(coreTopNorm * 100).toFixed(1)}%
                </div>
                <div className="rounded-md border border-cyan-500/25 bg-cyan-500/8 px-2 py-1 text-cyan-200">
                  脚底 {(coreBottomNorm * 100).toFixed(1)}%
                </div>
                <div className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200">
                  净高 {((coreBottomNorm - coreTopNorm) * 100).toFixed(1)}%
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-[#0B101C] px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {onRunSingleAi && (
              <button
                type="button"
                disabled={demoMode || aiBusy}
                onClick={async () => {
                  const res = await onRunSingleAi()
                  if (res) {
                    setCoreTopNorm(res.coreTopNorm)
                    setCoreBottomNorm(res.coreBottomNorm)
                    setPivotXNorm(res.pivotXNorm)
                    setNote(res.note)
                    setSourceLabel('ai')
                  }
                }}
                title={
                  demoMode
                    ? '当前为演示/离线模式，请先配置 API Key 或直接手拖标尺线 ($0)'
                    : '调用 Gemini 4 对当前方向单图重做 AI 视觉定标 (~$0.001)'
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-3 py-1.5 text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {aiBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>AI 重标本向 (~$0.001)</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onResetToAuto()
                onClose()
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 transition-colors hover:border-slate-600 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>恢复自动测高</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 transition-colors hover:text-white"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                onApply(draftCal)
                onClose()
              }}
              className="cursor-pointer rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400"
            >
              应用并锁定 ($0)
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
