import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Download, Eye, EyeOff, RotateCcw, Save } from 'lucide-react'
import {
  UI_CATEGORY_META,
  type NineSliceMargins,
  type UiAsset,
} from '@shared/types'
import { resolvePixelNineSliceMargins } from '@/lib/uiExport'
import { computeNineSliceDragMargin } from '../uiHelpers'

export type UiCanvasBackdrop = 'checker' | 'dark_hud' | 'light'

export interface InteractiveNineSliceEditorProps {
  asset: UiAsset
  margins: NineSliceMargins
  onMarginsChange: (next: NineSliceMargins) => void
  onSaveMargins?: () => void | Promise<void>
  savingMargins?: boolean
  marginsDirty?: boolean
  previewKind: 'png' | 'svg'
  onPreviewKindChange: (kind: 'png' | 'svg') => void
  backdrop: UiCanvasBackdrop
  onBackdropChange: (backdrop: UiCanvasBackdrop) => void
  showGuides: boolean
  onShowGuidesChange: (show: boolean) => void
  onImageDimensions?: (dims: { width: number; height: number }) => void
  compact?: boolean
}

const BACKDROP_OPTIONS: readonly { id: UiCanvasBackdrop; label: string; title: string }[] = [
  { id: 'checker', label: '透明棋盘', title: '显示标准棋盘格以核对 Alpha 透明边界' },
  { id: 'dark_hud', label: '深色 HUD 底', title: '模拟深色游戏 HUD 背景，直观核验 L-015 零白框残留' },
  { id: 'light', label: '浅灰底', title: '核对暗色外描边与阴影层次' },
] as const

export function InteractiveNineSliceEditor({
  asset,
  margins,
  onMarginsChange,
  onSaveMargins,
  savingMargins = false,
  marginsDirty = false,
  previewKind,
  onPreviewKindChange,
  backdrop,
  onBackdropChange,
  showGuides,
  onShowGuidesChange,
  onImageDimensions,
  compact = false,
}: InteractiveNineSliceEditorProps) {
  const frameRef = useRef<HTMLDivElement>(null)
  const [draggingEdge, setDraggingEdge] = useState<keyof NineSliceMargins | null>(null)
  const [naturalDims, setNaturalDims] = useState<{ width: number; height: number } | null>(null)

  const activeImageUrl =
    previewKind === 'svg' && asset.svgUrl ? asset.svgUrl : asset.imageUrl

  const handleDragPointerDown = useCallback(
    (edge: keyof NineSliceMargins) => (e: ReactPointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      setDraggingEdge(edge)

      const frame = frameRef.current
      if (!frame) return
      const rect = frame.getBoundingClientRect()
      const isVertical = edge === 'left' || edge === 'right'
      const next = computeNineSliceDragMargin({
        edge,
        pointerClientCoord: isVertical ? e.clientX : e.clientY,
        rectStart: isVertical ? rect.left : rect.top,
        rectSize: isVertical ? rect.width : rect.height,
        current: margins,
      })
      onMarginsChange(next)
    },
    [margins, onMarginsChange]
  )

  const handleDragPointerMove = useCallback(
    (edge: keyof NineSliceMargins) => (e: ReactPointerEvent<HTMLDivElement>) => {
      if (draggingEdge !== edge) return
      const frame = frameRef.current
      if (!frame) return
      const rect = frame.getBoundingClientRect()
      const isVertical = edge === 'left' || edge === 'right'
      const next = computeNineSliceDragMargin({
        edge,
        pointerClientCoord: isVertical ? e.clientX : e.clientY,
        rectStart: isVertical ? rect.left : rect.top,
        rectSize: isVertical ? rect.width : rect.height,
        current: margins,
      })
      onMarginsChange(next)
    },
    [draggingEdge, margins, onMarginsChange]
  )

  const handleDragPointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setDraggingEdge(null)
  }, [])

  const nudgeEdge = useCallback(
    (edge: keyof NineSliceMargins, delta: number) => {
      const oppositeKey: keyof NineSliceMargins =
        edge === 'left'
          ? 'right'
          : edge === 'right'
            ? 'left'
            : edge === 'top'
              ? 'bottom'
              : 'top'
      const maxAllowed = Math.min(0.44, Math.max(0.04, 0.92 - margins[oppositeKey]))
      const nextVal = Number(Math.max(0.04, Math.min(maxAllowed, margins[edge] + delta)).toFixed(3))
      onMarginsChange({ ...margins, [edge]: nextVal })
    },
    [margins, onMarginsChange]
  )

  const pixelMargins = naturalDims
    ? resolvePixelNineSliceMargins(naturalDims.width, naturalDims.height, margins)
    : null

  const backdropClass =
    backdrop === 'dark_hud'
      ? 'bg-[#070A10]'
      : backdrop === 'light'
        ? 'bg-slate-200'
        : 'pixel-checker'

  return (
    <div className="space-y-2.5 rounded-xl border border-slate-800/90 bg-[#111622] p-3.5">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onShowGuidesChange(!showGuides)}
            aria-pressed={showGuides}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 font-medium transition-colors ${
              showGuides
                ? 'border-cyan-400/55 bg-cyan-500/15 text-cyan-100'
                : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
            }`}
          >
            {showGuides ? (
              <Eye className="size-3" aria-hidden="true" />
            ) : (
              <EyeOff className="size-3" aria-hidden="true" />
            )}
            <span>9-Slice 拖动标线</span>
          </button>

          <div
            role="radiogroup"
            aria-label="预览底图切换"
            className="inline-flex rounded-md border border-slate-800 bg-[#0D111A] p-0.5"
          >
            {BACKDROP_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={backdrop === opt.id}
                title={opt.title}
                onClick={() => onBackdropChange(opt.id)}
                className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors ${
                  backdrop === opt.id
                    ? 'bg-sky-500/20 text-sky-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {asset.svgUrl && (
            <div className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#0D111A] p-0.5">
              <button
                type="button"
                aria-pressed={previewKind === 'png'}
                onClick={() => onPreviewKindChange('png')}
                className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                  previewKind === 'png'
                    ? 'bg-sky-500/20 text-sky-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                PNG 预览
              </button>
              <button
                type="button"
                aria-pressed={previewKind === 'svg'}
                onClick={() => onPreviewKindChange('svg')}
                className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                  previewKind === 'svg'
                    ? 'bg-indigo-500/25 text-indigo-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                SVG 矢量
              </button>
              <a
                href={asset.svgUrl}
                download={`${asset.id}.svg`}
                title="下载可编辑矢量 .SVG"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-indigo-200 hover:bg-indigo-500/20"
              >
                <Download className="size-3" aria-hidden="true" />
                <span>.SVG</span>
              </a>
            </div>
          )}

          <button
            type="button"
            onClick={() => onMarginsChange(UI_CATEGORY_META[asset.category].defaultMargins)}
            title="重置为当前品类的默认 9-Slice 比例"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-300 hover:border-slate-700 hover:text-white"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            <span>重置</span>
          </button>

          {onSaveMargins && (
            <button
              type="button"
              disabled={savingMargins}
              onClick={() => void onSaveMargins()}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2.5 py-1 font-semibold transition-colors disabled:opacity-50 ${
                marginsDirty
                  ? 'border-sky-400/70 bg-sky-500/22 text-sky-100 hover:bg-sky-500/32'
                  : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:border-sky-400/50 hover:text-white'
              }`}
            >
              <Save className="size-3" aria-hidden="true" />
              <span>{savingMargins ? '保存中…' : marginsDirty ? '保存切线' : '已保存'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Interactive Stage */}
      <div
        className={`relative flex items-center justify-center overflow-hidden rounded-lg border border-slate-800 p-5 ${backdropClass} ${
          compact ? 'min-h-[240px]' : 'min-h-[300px]'
        }`}
      >
        {activeImageUrl ? (
          <div
            ref={frameRef}
            className="relative inline-flex max-h-full max-w-full items-center justify-center select-none"
          >
            <img
              src={activeImageUrl}
              alt={asset.name}
              draggable={false}
              onLoad={(e) => {
                const img = e.currentTarget
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  const dims = { width: img.naturalWidth, height: img.naturalHeight }
                  setNaturalDims(dims)
                  onImageDimensions?.(dims)
                }
              }}
              className={`block max-w-full object-contain ${
                compact ? 'max-h-[260px]' : 'max-h-[340px]'
              } ${asset.isPixelStyle && previewKind === 'png' ? 'pixel-crisp' : ''}`}
            />

            {showGuides && (
              <div className="absolute inset-0">
                {/* Left Vertical Guide Handle */}
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label="左切线边距 (Left)"
                  aria-valuemin={4}
                  aria-valuemax={44}
                  aria-valuenow={Math.round(margins.left * 100)}
                  onPointerDown={handleDragPointerDown('left')}
                  onPointerMove={handleDragPointerMove('left')}
                  onPointerUp={handleDragPointerUp}
                  onPointerCancel={handleDragPointerUp}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight') {
                      e.preventDefault()
                      nudgeEdge('left', 0.01)
                    } else if (e.key === 'ArrowLeft') {
                      e.preventDefault()
                      nudgeEdge('left', -0.01)
                    }
                  }}
                  style={{ left: `${margins.left * 100}%` }}
                  className="group absolute inset-y-0 z-10 -ml-2 w-4 cursor-ew-resize touch-none focus:outline-none"
                >
                  <div
                    className={`mx-auto h-full w-0 border-l-2 border-dashed transition-colors ${
                      draggingEdge === 'left'
                        ? 'border-cyan-300'
                        : 'border-cyan-400/90 group-hover:border-cyan-200'
                    }`}
                  />
                  <span className="pointer-events-none absolute top-1 left-2 rounded bg-slate-950/90 px-1 py-0.5 font-mono text-[9px] font-bold text-cyan-200 shadow">
                    L {Math.round(margins.left * 100)}%
                  </span>
                </div>

                {/* Right Vertical Guide Handle */}
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label="右切线边距 (Right)"
                  aria-valuemin={4}
                  aria-valuemax={44}
                  aria-valuenow={Math.round(margins.right * 100)}
                  onPointerDown={handleDragPointerDown('right')}
                  onPointerMove={handleDragPointerMove('right')}
                  onPointerUp={handleDragPointerUp}
                  onPointerCancel={handleDragPointerUp}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft') {
                      e.preventDefault()
                      nudgeEdge('right', 0.01)
                    } else if (e.key === 'ArrowRight') {
                      e.preventDefault()
                      nudgeEdge('right', -0.01)
                    }
                  }}
                  style={{ right: `${margins.right * 100}%` }}
                  className="group absolute inset-y-0 z-10 -mr-2 w-4 cursor-ew-resize touch-none focus:outline-none"
                >
                  <div
                    className={`mx-auto h-full w-0 border-l-2 border-dashed transition-colors ${
                      draggingEdge === 'right'
                        ? 'border-cyan-300'
                        : 'border-cyan-400/90 group-hover:border-cyan-200'
                    }`}
                  />
                  <span className="pointer-events-none absolute top-1 right-2 rounded bg-slate-950/90 px-1 py-0.5 font-mono text-[9px] font-bold text-cyan-200 shadow">
                    R {Math.round(margins.right * 100)}%
                  </span>
                </div>

                {/* Top Horizontal Guide Handle */}
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label="上切线边距 (Top)"
                  aria-valuemin={4}
                  aria-valuemax={44}
                  aria-valuenow={Math.round(margins.top * 100)}
                  onPointerDown={handleDragPointerDown('top')}
                  onPointerMove={handleDragPointerMove('top')}
                  onPointerUp={handleDragPointerUp}
                  onPointerCancel={handleDragPointerUp}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      nudgeEdge('top', 0.01)
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      nudgeEdge('top', -0.01)
                    }
                  }}
                  style={{ top: `${margins.top * 100}%` }}
                  className="group absolute inset-x-0 z-10 -mt-2 h-4 cursor-ns-resize touch-none focus:outline-none"
                >
                  <div
                    className={`my-auto mt-2 h-0 w-full border-t-2 border-dashed transition-colors ${
                      draggingEdge === 'top'
                        ? 'border-amber-300'
                        : 'border-amber-400/90 group-hover:border-amber-200'
                    }`}
                  />
                  <span className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-slate-950/90 px-1 py-0.5 font-mono text-[9px] font-bold text-amber-200 shadow">
                    T {Math.round(margins.top * 100)}%
                  </span>
                </div>

                {/* Bottom Horizontal Guide Handle */}
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label="下切线边距 (Bottom)"
                  aria-valuemin={4}
                  aria-valuemax={44}
                  aria-valuenow={Math.round(margins.bottom * 100)}
                  onPointerDown={handleDragPointerDown('bottom')}
                  onPointerMove={handleDragPointerMove('bottom')}
                  onPointerUp={handleDragPointerUp}
                  onPointerCancel={handleDragPointerUp}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      nudgeEdge('bottom', 0.01)
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      nudgeEdge('bottom', -0.01)
                    }
                  }}
                  style={{ bottom: `${margins.bottom * 100}%` }}
                  className="group absolute inset-x-0 z-10 -mb-2 h-4 cursor-ns-resize touch-none focus:outline-none"
                >
                  <div
                    className={`my-auto mt-2 h-0 w-full border-t-2 border-dashed transition-colors ${
                      draggingEdge === 'bottom'
                        ? 'border-amber-300'
                        : 'border-amber-400/90 group-hover:border-amber-200'
                    }`}
                  />
                  <span className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded bg-slate-950/90 px-1 py-0.5 font-mono text-[9px] font-bold text-amber-200 shadow">
                    B {Math.round(margins.bottom * 100)}%
                  </span>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="py-12 text-center text-xs text-slate-500">暂无 UI 主图</div>
        )}
      </div>

      {/* Live Pixel & Ratio Readout Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
        <span>拖动图中青色（左右）与琥珀色（上下）虚线标线，精准避开四角雕花与圆角。</span>
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
          {naturalDims && (
            <span className="rounded bg-slate-900 px-1.5 py-0.5 text-slate-300">
              原图 {naturalDims.width}×{naturalDims.height}px
            </span>
          )}
          <span className="rounded bg-slate-900 px-1.5 py-0.5 text-cyan-200">
            L:{Math.round(margins.left * 100)}%
            {pixelMargins ? `(${pixelMargins.left}px)` : ''} · R:{Math.round(margins.right * 100)}%
            {pixelMargins ? `(${pixelMargins.right}px)` : ''}
          </span>
          <span className="rounded bg-slate-900 px-1.5 py-0.5 text-amber-200">
            T:{Math.round(margins.top * 100)}%
            {pixelMargins ? `(${pixelMargins.top}px)` : ''} · B:{Math.round(margins.bottom * 100)}%
            {pixelMargins ? `(${pixelMargins.bottom}px)` : ''}
          </span>
        </div>
      </div>
    </div>
  )
}
