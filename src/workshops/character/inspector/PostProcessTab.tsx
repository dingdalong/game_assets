import { Lock, Palette } from 'lucide-react'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  DIRECTION_LABELS_ZH,
  DIRECTIONS_8,
  OUTPUT_RENDER_LABELS_ZH,
  VERTICAL_ALIGN_LABELS_ZH,
  type ChromaKeyColor,
  type Direction8,
  type MotionClipMeta,
  type PixelProcessConfig,
  type SpriteSize,
  type StyleCapabilities,
  type VerticalAlignMode,
} from '@shared/types'

export interface PostProcessTabProps {
  processConfig: PixelProcessConfig
  onProcessConfigChange: (next: PixelProcessConfig) => void
  capabilities?: StyleCapabilities
  palette: string[]
  activeMotionMeta?: MotionClipMeta | null
  onOpenStyleLab?: () => void
}

/**
 * Single authoritative editor for `processConfig` across all 5 Character Workshop steps.
 * Strictly honors `StyleCapabilities` (hides/disables unsupported pixel/HD controls).
 */
export function PostProcessTab({
  processConfig,
  onProcessConfigChange,
  capabilities,
  palette,
  activeMotionMeta = null,
  onOpenStyleLab,
}: PostProcessTabProps) {
  const effectiveCapabilities =
    capabilities ??
    (processConfig.outputMode === 'hd_smooth'
      ? DEFAULT_HD_STYLE_CAPABILITIES
      : DEFAULT_PIXEL_STYLE_CAPABILITIES)
  const isHdSmooth = effectiveCapabilities.outputMode === 'hd_smooth'
  const sizeOptions: SpriteSize[] = effectiveCapabilities.allowedSpriteSizes

  return (
    <div className="space-y-4 text-xs">
      <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-3 py-2">
        <div className="font-semibold text-emerald-200">本地后期处理（$0 · 实时重算）</div>
        <p className="mt-0.5 leading-relaxed text-slate-300">
          仅对已生成的 AI 底片实时做抠图、缩放、锁色与脚底对齐，绝不修改原图也不消耗费用；全部步骤与导出同步生效。
        </p>
      </div>

      {/* Locked Output Pipeline Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
        <div className="inline-flex items-center gap-1.5">
          <Lock className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
          <span className="font-semibold text-slate-100">
            {OUTPUT_RENDER_LABELS_ZH[effectiveCapabilities.outputMode]}
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
            风格锁定
          </span>
        </div>
        {onOpenStyleLab && (
          <button
            type="button"
            onClick={onOpenStyleLab}
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-amber-300 hover:text-amber-200"
          >
            <Palette className="h-3 w-3" aria-hidden="true" />
            <span>风格实验室 →</span>
          </button>
        )}
      </div>

      {/* Section 1: Chroma Key & Per-Dir Anchor Luminance Calibration */}
      {(effectiveCapabilities.allowChromaKey ||
        effectiveCapabilities.allowAnchorLuminanceMatch) && (
        <div className="space-y-3 border-t border-slate-800/80 pt-3">
          {effectiveCapabilities.allowChromaKey && (
            <>
              <label className="flex cursor-pointer items-center justify-between font-semibold text-slate-100">
                <span>智能抠图去背</span>
                <input
                  type="checkbox"
                  checked={processConfig.removeBackground}
                  onChange={(e) =>
                    onProcessConfigChange({
                      ...processConfig,
                      removeBackground: e.target.checked,
                    })
                  }
                  className="h-4 w-4 cursor-pointer accent-cyan-400"
                />
              </label>

              {processConfig.removeBackground && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-400">背景色键</span>
                    <div className="flex flex-wrap gap-1">
                      {(
                        ['auto', '#FF00FF', '#00FF00', '#00FFFF'] as (ChromaKeyColor | 'auto')[]
                      ).map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          aria-pressed={processConfig.chromaHex === hex}
                          onClick={() =>
                            onProcessConfigChange({ ...processConfig, chromaHex: hex })
                          }
                          className={`cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                            processConfig.chromaHex === hex
                              ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                              : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {hex === 'auto' ? '自动' : hex}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between">
                      <label htmlFor="post-chroma-tol" className="text-slate-400">
                        抠图容差
                      </label>
                      <span className="font-mono text-cyan-300 tabular-nums">
                        {processConfig.chromaTolerance}
                      </span>
                    </div>
                    <input
                      id="post-chroma-tol"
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
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between">
                      <label htmlFor="post-despill" className="text-slate-400">
                        边缘去溢色
                      </label>
                      <span className="font-mono text-cyan-300 tabular-nums">
                        {processConfig.despillStrength}%
                      </span>
                    </div>
                    <input
                      id="post-despill"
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
                    />
                  </div>
                </div>
              )}
            </>
          )}

          {effectiveCapabilities.allowAnchorLuminanceMatch && (
            <div
              className={`space-y-2 ${
                effectiveCapabilities.allowChromaKey ? 'border-t border-slate-800/60 pt-2.5' : ''
              }`}
            >
              {(() => {
                const dirMap = processConfig.matchAnchorColorDirs || {}
                const enabledCount = DIRECTIONS_8.filter((d) => Boolean(dirMap[d])).length
                return (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-200">
                        锚点亮度微调
                        <span className="ml-1 font-mono text-[10px] text-slate-400 tabular-nums">
                          ({enabledCount}/8)
                        </span>
                      </span>
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            const allOn: Partial<Record<Direction8, boolean>> = {}
                            for (const d of DIRECTIONS_8) allOn[d] = true
                            onProcessConfigChange({
                              ...processConfig,
                              matchAnchorColor: false,
                              matchAnchorColorDirs: allOn,
                            })
                          }}
                          className="cursor-pointer rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-cyan-200"
                        >
                          全选
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onProcessConfigChange({
                              ...processConfig,
                              matchAnchorColor: false,
                              matchAnchorColorDirs: {},
                            })
                          }
                          className="cursor-pointer rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                        >
                          清空
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {DIRECTIONS_8.map((dir) => {
                        const active = Boolean(dirMap[dir])
                        return (
                          <button
                            key={dir}
                            type="button"
                            aria-pressed={active}
                            title={`${DIRECTION_LABELS_ZH[dir]}：${active ? '已开启等比明暗校准' : '保持原画色彩'}`}
                            onClick={() =>
                              onProcessConfigChange({
                                ...processConfig,
                                matchAnchorColor: false,
                                matchAnchorColorDirs: {
                                  ...dirMap,
                                  [dir]: !active,
                                },
                              })
                            }
                            className={`cursor-pointer rounded-md border py-1 font-mono text-[11px] font-medium transition-colors ${
                              active
                                ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                                : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {dir}
                          </button>
                        )
                      })}
                    </div>
                  </>
                )
              })()}
            </div>
          )}
        </div>
      )}

      {/* Section 2: Logical Output Size & Feet Baseline Alignment */}
      <div className="space-y-3 border-t border-slate-800/80 pt-3">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-100">
              {isHdSmooth ? '输出高清尺寸' : '输出像素分辨率'}
            </span>
            <span className="text-[11px] text-slate-500">
              {isHdSmooth ? '预乘 Alpha 平滑' : '像素实时重采样'}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {sizeOptions.map((sz) => (
              <button
                key={sz}
                type="button"
                aria-pressed={processConfig.targetSize === sz}
                onClick={() =>
                  onProcessConfigChange({
                    ...processConfig,
                    targetSize: sz,
                    footMarginPx: isHdSmooth && sz >= 256 ? 4 : 2,
                    maxColors:
                      sz >= 64
                        ? Math.max(processConfig.maxColors, 40)
                        : Math.min(processConfig.maxColors, 24),
                  })
                }
                className={`min-w-[56px] flex-1 cursor-pointer rounded-md border py-1.5 font-mono text-xs tabular-nums transition-colors ${
                  processConfig.targetSize === sz
                    ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                }`}
              >
                {sz}px
              </button>
            ))}
          </div>
        </div>

        {!isHdSmooth && effectiveCapabilities.allowPixelSampleMethod && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-400">缩放采样方式</span>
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
                  aria-pressed={processConfig.sampleMethod === m.id}
                  onClick={() => onProcessConfigChange({ ...processConfig, sampleMethod: m.id })}
                  className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] transition-colors ${
                    processConfig.sampleMethod === m.id
                      ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {effectiveCapabilities.allowFeetAlign && (
          <>
            <label className="flex cursor-pointer items-center justify-between pt-1 font-medium text-slate-200">
              <span>统一核心身高与脚底对齐</span>
              <input
                type="checkbox"
                checked={processConfig.alignFeetBaseline}
                onChange={(e) =>
                  onProcessConfigChange({
                    ...processConfig,
                    alignFeetBaseline: e.target.checked,
                  })
                }
                className="h-4 w-4 cursor-pointer accent-cyan-400"
              />
            </label>

            {processConfig.alignFeetBaseline && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="text-slate-400">垂直高度模式</span>
                    <span className="text-[11px] text-cyan-300">
                      {(processConfig.verticalAlignMode ?? 'auto') === 'auto'
                        ? activeMotionMeta?.preserveVerticalArc
                          ? '自动：保留离地高度'
                          : '自动：每帧锁脚底'
                        : VERTICAL_ALIGN_LABELS_ZH[processConfig.verticalAlignMode!]}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(['auto', 'preserve_arc', 'lock_feet'] as VerticalAlignMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={(processConfig.verticalAlignMode ?? 'auto') === mode}
                        onClick={() =>
                          onProcessConfigChange({
                            ...processConfig,
                            verticalAlignMode: mode,
                          })
                        }
                        className={`cursor-pointer rounded-md border py-1 text-[11px] font-medium transition-colors ${
                          (processConfig.verticalAlignMode ?? 'auto') === mode
                            ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                            : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {VERTICAL_ALIGN_LABELS_ZH[mode]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between">
                    <label htmlFor="post-foot-margin" className="text-slate-400">
                      脚底留边
                    </label>
                    <span className="font-mono text-cyan-300 tabular-nums">
                      {processConfig.footMarginPx}px
                    </span>
                  </div>
                  <input
                    id="post-foot-margin"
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
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Section 3: Global Palette Lock & 1px Auto Outline (Pixel mode only) */}
      {isHdSmooth ? (
        <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 text-[11px] leading-relaxed text-emerald-200/90">
          当前风格锁定「高清柔边 2D」管线：保留 24-bit 真彩与连续透明通道，已隐藏像素锁色与 1px 硬描边选项。
        </div>
      ) : (
        (effectiveCapabilities.allowGlobalPaletteLock ||
          effectiveCapabilities.allowAutoOutline) && (
          <div className="space-y-3 border-t border-slate-800/80 pt-3">
            {effectiveCapabilities.allowGlobalPaletteLock && (
              <>
                <label className="flex cursor-pointer items-center justify-between font-semibold text-slate-100">
                  <span>全 8 方向统一锁色</span>
                  <input
                    type="checkbox"
                    checked={processConfig.lockGlobalPalette}
                    onChange={(e) =>
                      onProcessConfigChange({
                        ...processConfig,
                        lockGlobalPalette: e.target.checked,
                      })
                    }
                    className="h-4 w-4 cursor-pointer accent-cyan-400"
                  />
                </label>

                {processConfig.lockGlobalPalette && (
                  <div className="space-y-1">
                    <div className="flex justify-between">
                      <label htmlFor="post-max-colors" className="text-slate-400">
                        最大颜色数（上限 {effectiveCapabilities.maxPaletteColorsCap}）
                      </label>
                      <span className="font-mono text-cyan-300 tabular-nums">
                        {Math.min(
                          processConfig.maxColors,
                          effectiveCapabilities.maxPaletteColorsCap
                        )}{' '}
                        色
                      </span>
                    </div>
                    <input
                      id="post-max-colors"
                      type="range"
                      min={8}
                      max={effectiveCapabilities.maxPaletteColorsCap}
                      step={2}
                      value={Math.min(
                        processConfig.maxColors,
                        effectiveCapabilities.maxPaletteColorsCap
                      )}
                      onChange={(e) =>
                        onProcessConfigChange({
                          ...processConfig,
                          maxColors: Number(e.target.value),
                        })
                      }
                    />
                  </div>
                )}
              </>
            )}

            {effectiveCapabilities.allowAutoOutline && (
              <label className="flex cursor-pointer items-center justify-between font-medium text-slate-200">
                <span>自动补齐 1px 硬轮廓描边</span>
                <input
                  type="checkbox"
                  checked={processConfig.addOutline}
                  onChange={(e) =>
                    onProcessConfigChange({
                      ...processConfig,
                      addOutline: e.target.checked,
                    })
                  }
                  className="h-4 w-4 cursor-pointer accent-cyan-400"
                />
              </label>
            )}

            {palette.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>当前生效调色板</span>
                  <span className="font-mono tabular-nums">{palette.length} 色</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {palette.slice(0, 48).map((hex) => (
                    <span
                      key={hex}
                      title={hex}
                      className="h-3.5 w-3.5 rounded-xs border border-white/15"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )
      )}
    </div>
  )
}
