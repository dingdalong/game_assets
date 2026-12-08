import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FlipHorizontal2,
  Footprints,
  Loader2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import {
  DIRECTIONS_8,
  DIRECTION_LABELS_ZH,
  MIRROR_SOURCE,
  type ChromaKeyColor,
  type Direction8,
  type DirectionMode,
  type FrameOffset,
  type PixelProcessConfig,
  type QAFrameReport,
  type SpriteSize,
} from '@shared/types'
import type { PixelBuffer } from '@/lib/pixelCore'
import { PixelCanvas } from './PixelCanvas'
import { PixelFrameEditorModal } from './PixelFrameEditorModal'

interface WalkCycleStageProps {
  directionMode: DirectionMode
  frameCount: number
  framesByDir: Record<Direction8, PixelBuffer[]>
  palette: string[]
  processConfig: PixelProcessConfig
  onProcessConfigChange: (next: PixelProcessConfig) => void
  offsets: Partial<Record<Direction8, FrameOffset[]>>
  fps: number
  onFpsChange: (fps: number) => void
  demoMode: boolean
  busy: boolean
  busyLabel: string
  regeneratingDir: Direction8 | null
  qaReport: QAFrameReport | null
  qaBusy: boolean
  onGenerateAllWalks: () => Promise<void>
  onRegenerateDirectionWalk: (dir: Direction8) => Promise<void>
  onRunQA: () => Promise<void>
  onApplyFrameEdit: (
    dir: Direction8,
    frameIdx: number,
    buf: PixelBuffer,
    offset: FrameOffset
  ) => void
  onResetFrameEdit: (dir: Direction8, frameIdx: number) => void
  onNextStage: () => void
}

export function WalkCycleStage({
  directionMode,
  frameCount,
  framesByDir,
  palette,
  processConfig,
  onProcessConfigChange,
  offsets,
  fps,
  onFpsChange,
  demoMode,
  busy,
  busyLabel,
  regeneratingDir,
  qaReport,
  qaBusy,
  onGenerateAllWalks,
  onRegenerateDirectionWalk,
  onRunQA,
  onApplyFrameEdit,
  onResetFrameEdit,
  onNextStage,
}: WalkCycleStageProps) {
  const [playing, setPlaying] = useState(true)
  const [tickFrame, setTickFrame] = useState(0)
  const [editingTarget, setEditingTarget] = useState<{
    dir: Direction8
    frameIdx: number
  } | null>(null)

  useEffect(() => {
    if (!playing) return
    const ms = Math.max(40, Math.round(1000 / Math.max(1, fps)))
    const id = window.setInterval(() => {
      setTickFrame((f) => (f + 1) % frameCount)
    }, ms)
    return () => window.clearInterval(id)
  }, [playing, fps, frameCount])

  const activeBuffer =
    editingTarget && framesByDir[editingTarget.dir]
      ? framesByDir[editingTarget.dir][editingTarget.frameIdx] ?? null
      : null

  const activeOffset: FrameOffset =
    editingTarget && offsets[editingTarget.dir]?.[editingTarget.frameIdx]
      ? offsets[editingTarget.dir]![editingTarget.frameIdx]!
      : { dx: 0, dy: 0 }

  return (
    <div className="space-y-5">
      {/* Top Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800/90 bg-[#111622] p-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Footprints className="h-5 w-5 text-cyan-400" />
            <h2 className="text-sm font-semibold text-white">
              3. 8 方位行走序列帧矩阵 & 真像素后处理台
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            每个方向以「正面定妆 + 方位锚点 + 步态骨架蓝图」三图联控并行生成 {frameCount === 4 ? '4:1' : '3:2'} 序列条带；点击任意单帧可进入逐像素精修。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Play / Pause + FPS */}
          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0B0E14] px-3 py-1.5">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              aria-label={playing ? '暂停预览' : '播放预览'}
              className="cursor-pointer rounded-md bg-slate-800 p-1 text-cyan-300 hover:bg-slate-700"
            >
              {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <span className="font-mono text-[11px] text-slate-400">FPS</span>
            <input
              type="range"
              min={3}
              max={16}
              value={fps}
              onChange={(e) => onFpsChange(Number(e.target.value))}
              className="w-20 accent-cyan-400"
            />
            <span className="w-6 font-mono text-xs text-cyan-200">{fps}</span>
          </div>

          {/* Gemini 4 Vision QA Button */}
          <button
            type="button"
            disabled={qaBusy || busy || demoMode}
            onClick={() => void onRunQA()}
            title={
              demoMode
                ? '切换到 Gemini 实时模式可调用 Gemini 4 Hydrogen 自动视觉质检'
                : '让 Gemini 4 视觉检查 8 方位一致性与边缘干净度'
            }
            className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {qaBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            AI 视觉质检
          </button>

          {/* Generate All Walk Strips */}
          <button
            type="button"
            disabled={busy}
            onClick={() => void onGenerateAllWalks()}
            className="flex cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-500 px-4 py-2 text-xs font-bold text-slate-950 shadow-[0_0_20px_rgba(34,211,238,0.22)] transition hover:brightness-110 disabled:opacity-50"
          >
            {busy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{busyLabel || '并行生成 8 方位行走帧...'}</span>
              </>
            ) : (
              <>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>
                  {directionMode === 'mirror_5'
                    ? '并行生成全部 5 主方向行走条带'
                    : '并行生成全部 8 方向行走条带'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Optional Gemini 4 QA Report Banner */}
      {qaReport && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-950/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
              <CheckCircle2 className="h-4 w-4 text-amber-400" />
              <span>Gemini 4 视觉质检报告</span>
            </div>
            <div className="flex items-center gap-4 font-mono text-xs">
              <span className="text-slate-300">
                综合评分 <strong className="text-cyan-300">{qaReport.overallScore}/100</strong>
              </span>
              <span className="text-slate-300">
                一致性 <strong className="text-emerald-300">{qaReport.consistencyScore}</strong>
              </span>
              <span className="text-slate-300">
                清晰度 <strong className="text-amber-300">{qaReport.silhouetteScore}</strong>
              </span>
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-300">{qaReport.suggestion}</p>
          {qaReport.issues.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {qaReport.issues.map((item, i) => (
                <span
                  key={i}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/25 bg-[#0B0E14] px-2.5 py-1 text-[11px] text-amber-200"
                >
                  <AlertTriangle className="h-3 w-3 text-amber-400" />
                  <strong className="font-mono">{item.direction}</strong>: {item.message}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Split: Left 8-Dir Animated Matrix + Right Real-Time Pixel Engine */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* 8xN Matrix */}
        <div className="space-y-2.5 rounded-2xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-8">
          <div className="flex items-center justify-between px-1 pb-1">
            <span className="text-xs font-semibold text-slate-300">
              8 方向 × {frameCount} 帧动画总览（点击单帧精修像素或 1px 微调对齐）
            </span>
            <span className="font-mono text-[11px] text-slate-500">
              当前播放帧: #{tickFrame + 1}/{frameCount}
            </span>
          </div>

          <div className="space-y-2 overflow-x-auto">
            {DIRECTIONS_8.map((dir) => {
              const rowFrames = framesByDir[dir] || []
              const mirroredFrom = directionMode === 'mirror_5' ? MIRROR_SOURCE[dir] : undefined
              const isRegen = regeneratingDir === dir
              const currentAnimFrame = rowFrames[tickFrame % Math.max(1, rowFrames.length)] ?? null

              return (
                <div
                  key={dir}
                  className="flex min-w-[540px] items-center gap-3 rounded-xl border border-slate-800/80 bg-[#0B0E14] p-2.5 transition hover:border-slate-700"
                >
                  {/* Animated Preview Tile */}
                  <div className="flex w-36 shrink-0 items-center gap-2.5">
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 pixel-checker-sm">
                      <PixelCanvas buffer={currentAnimFrame} displaySize={60} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-bold text-cyan-300">
                          {dir}
                        </span>
                        <span className="truncate text-[11px] font-medium text-slate-200">
                          {DIRECTION_LABELS_ZH[dir].split(' ')[0]}
                        </span>
                      </div>
                      {mirroredFrom ? (
                        <span className="mt-1 inline-flex items-center gap-1 text-[10px] text-indigo-300">
                          <FlipHorizontal2 className="h-2.5 w-2.5" />
                          镜像 {mirroredFrom}
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busy || isRegen || demoMode}
                          onClick={() => void onRegenerateDirectionWalk(dir)}
                          className="mt-1 inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {isRegen ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-2.5 w-2.5" />
                          )}
                          重刷本行
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Individual Frames */}
                  <div
                    className="grid flex-1 gap-1.5"
                    style={{
                      gridTemplateColumns: `repeat(${frameCount}, minmax(${frameCount >= 8 ? 54 : 64}px, 1fr))`,
                    }}
                  >
                    {Array.from({ length: frameCount }).map((_, fIdx) => {
                      const frameBuf = rowFrames[fIdx] ?? null
                      const isCurrent = playing && tickFrame === fIdx
                      const off = offsets[dir]?.[fIdx]
                      const hasOffset = Boolean(off && (off.dx !== 0 || off.dy !== 0))

                      return (
                        <button
                          key={fIdx}
                          type="button"
                          onClick={() => setEditingTarget({ dir, frameIdx: fIdx })}
                          className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-lg border p-1.5 transition pixel-checker-sm ${
                            isCurrent
                              ? 'border-cyan-400/70 ring-1 ring-cyan-400/30'
                              : 'border-slate-800 hover:border-cyan-400/50'
                          }`}
                        >
                          <PixelCanvas
                            buffer={frameBuf}
                            displaySize={60}
                            showBaseline
                            footMarginPx={processConfig.footMarginPx}
                          />
                          <span className="absolute top-1 left-1 rounded bg-black/60 px-1 font-mono text-[9px] text-slate-400">
                            F{fIdx + 1}
                          </span>
                          {hasOffset && (
                            <span className="absolute top-1 right-1 rounded bg-amber-500/20 px-1 font-mono text-[9px] text-amber-300">
                              {off!.dx},{off!.dy}
                            </span>
                          )}
                          <span className="pointer-events-none absolute right-1 bottom-1 rounded bg-slate-900/90 p-1 text-cyan-300 opacity-0 transition group-hover:opacity-100">
                            <Pencil className="h-2.5 w-2.5" />
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Right Panel: Real-Time True-Pixel Engine Controls */}
        <aside className="flex flex-col justify-between gap-5 rounded-2xl border border-slate-800/90 bg-[#111622] p-5 xl:col-span-4">
          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
              <SlidersHorizontal className="h-4 w-4 text-cyan-400" />
              <div>
                <h3 className="text-sm font-semibold text-white">真像素后处理引擎（实时生效）</h3>
                <p className="text-[11px] text-slate-400">
                  无需重新调 API，拖动参数即毫秒级重算全 8 方向
                </p>
              </div>
            </div>

            {/* Chroma Background Removal */}
            <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
              <label className="flex cursor-pointer items-center justify-between text-xs font-semibold text-slate-200">
                <span>自动外围 Flood-Fill 去背</span>
                <input
                  type="checkbox"
                  checked={processConfig.removeBackground}
                  onChange={(e) =>
                    onProcessConfigChange({
                      ...processConfig,
                      removeBackground: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-cyan-400"
                />
              </label>

              {processConfig.removeBackground && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">色度键基色</span>
                    <div className="flex items-center gap-1">
                      {(['auto', '#FF00FF', '#00FF00', '#00FFFF'] as (ChromaKeyColor | 'auto')[]).map(
                        (hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() =>
                              onProcessConfigChange({ ...processConfig, chromaHex: hex })
                            }
                            className={`cursor-pointer rounded border px-2 py-0.5 font-mono text-[10px] transition ${
                              processConfig.chromaHex === hex
                                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                                : 'border-slate-700 bg-slate-900 text-slate-400'
                            }`}
                          >
                            {hex === 'auto' ? 'Auto' : hex}
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-400">色度容差</span>
                      <span className="font-mono text-cyan-300">{processConfig.chromaTolerance}</span>
                    </div>
                    <input
                      type="range"
                      min={15}
                      max={150}
                      value={processConfig.chromaTolerance}
                      onChange={(e) =>
                        onProcessConfigChange({
                          ...processConfig,
                          chromaTolerance: Number(e.target.value),
                        })
                      }
                      className="w-full accent-cyan-400"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-400">边缘溢色净化 (Despill)</span>
                      <span className="font-mono text-cyan-300">
                        {processConfig.despillStrength}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={processConfig.despillStrength}
                      onChange={(e) =>
                        onProcessConfigChange({
                          ...processConfig,
                          despillStrength: Number(e.target.value),
                        })
                      }
                      className="w-full accent-cyan-400"
                    />
                  </div>
                </>
              )}
            </div>

            {/* Logical Grid Quantization & Foot Lock */}
            <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-slate-200">逻辑像素网格尺寸</span>
                <div className="grid grid-cols-5 gap-1">
                  {([32, 48, 64, 96, 128] as SpriteSize[]).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() =>
                        onProcessConfigChange({ ...processConfig, targetSize: sz })
                      }
                      className={`cursor-pointer rounded border py-1 font-mono text-[11px] ${
                        processConfig.targetSize === sz
                          ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                          : 'border-slate-700 bg-slate-900 text-slate-400'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-400">网格采样算法</span>
                <div className="flex gap-1">
                  {(
                    [
                      { id: 'majority', label: '多数投票' },
                      { id: 'median', label: '中值' },
                      { id: 'center', label: '中心' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        onProcessConfigChange({ ...processConfig, sampleMethod: m.id })
                      }
                      className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] ${
                        processConfig.sampleMethod === m.id
                          ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                          : 'border-slate-700 bg-slate-900 text-slate-400'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between pt-1 text-xs font-medium text-slate-200">
                <span>自动脚底中点基线对齐</span>
                <input
                  type="checkbox"
                  checked={processConfig.alignFeetBaseline}
                  onChange={(e) =>
                    onProcessConfigChange({
                      ...processConfig,
                      alignFeetBaseline: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-cyan-400"
                />
              </label>

              {processConfig.alignFeetBaseline && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-400">脚底留边 (px)</span>
                    <span className="font-mono text-cyan-300">{processConfig.footMarginPx}px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={8}
                    value={processConfig.footMarginPx}
                    onChange={(e) =>
                      onProcessConfigChange({
                        ...processConfig,
                        footMarginPx: Number(e.target.value),
                      })
                    }
                    className="w-full accent-cyan-400"
                  />
                </div>
              )}
            </div>

            {/* Global Palette Lock + Outline */}
            <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5">
              <label className="flex cursor-pointer items-center justify-between text-xs font-semibold text-slate-200">
                <span>全 8 方向统一调色板锁定</span>
                <input
                  type="checkbox"
                  checked={processConfig.lockGlobalPalette}
                  onChange={(e) =>
                    onProcessConfigChange({
                      ...processConfig,
                      lockGlobalPalette: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-cyan-400"
                />
              </label>

              {processConfig.lockGlobalPalette && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-400">限制总颜色数</span>
                    <span className="font-mono text-cyan-300">{processConfig.maxColors} 色</span>
                  </div>
                  <input
                    type="range"
                    min={8}
                    max={64}
                    step={2}
                    value={processConfig.maxColors}
                    onChange={(e) =>
                      onProcessConfigChange({
                        ...processConfig,
                        maxColors: Number(e.target.value),
                      })
                    }
                    className="w-full accent-cyan-400"
                  />
                </div>
              )}

              {palette.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1">
                  {palette.slice(0, 24).map((hex) => (
                    <span
                      key={hex}
                      title={hex}
                      className="h-3.5 w-3.5 rounded-sm border border-white/15"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-slate-800 pt-2.5">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={processConfig.addOutline}
                    onChange={(e) =>
                      onProcessConfigChange({
                        ...processConfig,
                        addOutline: e.target.checked,
                      })
                    }
                    className="h-4 w-4 accent-cyan-400"
                  />
                  <span>1px 像素描边增强</span>
                </label>
                <input
                  type="color"
                  value={processConfig.outlineColor}
                  onChange={(e) =>
                    onProcessConfigChange({
                      ...processConfig,
                      outlineColor: e.target.value,
                    })
                  }
                  className="h-6 w-8 cursor-pointer rounded border border-slate-700 bg-transparent"
                />
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onNextStage}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-500 py-3 text-xs font-bold text-slate-950 shadow-[0_0_20px_rgba(16,185,129,0.25)] transition hover:bg-emerald-400"
          >
            <span>进入第 4 步：8 方位 WASD 试玩沙盒 & 引擎导出</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </aside>
      </div>

      {/* Single-Frame Pixel Touch-Up Modal */}
      {editingTarget && (
        <PixelFrameEditorModal
          open={Boolean(editingTarget)}
          direction={editingTarget.dir}
          frameIndex={editingTarget.frameIdx}
          buffer={activeBuffer}
          offset={activeOffset}
          palette={palette}
          onApply={(updatedBuf, updatedOffset) =>
            onApplyFrameEdit(editingTarget.dir, editingTarget.frameIdx, updatedBuf, updatedOffset)
          }
          onReset={() => onResetFrameEdit(editingTarget.dir, editingTarget.frameIdx)}
          onClose={() => setEditingTarget(null)}
        />
      )}
    </div>
  )
}
