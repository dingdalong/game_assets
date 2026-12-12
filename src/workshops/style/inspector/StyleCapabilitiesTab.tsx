import { Lock, RotateCcw, SlidersHorizontal } from 'lucide-react'
import {
  HD_ALLOWED_SPRITE_SIZES,
  normalizeStyleCapabilities,
  PIXEL_ALLOWED_SPRITE_SIZES,
  type SpriteSize,
  type StyleCapabilities,
  type StylePack,
} from '@shared/types'
import { cn } from '@/lib/utils'

export interface StyleCapabilitiesTabProps {
  pack: StylePack
  disabled?: boolean
  onPatchCapabilities: (
    patch: Partial<Omit<StyleCapabilities, 'outputMode' | 'upscaleMode'>>
  ) => void
  onResetRouteDefault: () => void
  onRevertOverride?: () => void | Promise<void>
  className?: string
}

const PALETTE_COLOR_CAPS = [8, 12, 16, 24, 32, 48, 64] as const

export function StyleCapabilitiesTab({
  pack,
  disabled = false,
  onPatchCapabilities,
  onResetRouteDefault,
  onRevertOverride,
  className,
}: StyleCapabilitiesTabProps) {
  const isDerived = Boolean(pack.parentStylePackId)
  const isPixel = pack.techSpecs.artRoute === 'pixel'
  const caps = normalizeStyleCapabilities(
    pack.techSpecs.artRoute,
    pack.capabilities,
    pack.techSpecs.defaultSpriteSize
  )
  const routeAllowedSizes: readonly SpriteSize[] = isPixel
    ? PIXEL_ALLOWED_SPRITE_SIZES
    : HD_ALLOWED_SPRITE_SIZES
  const hasCapOverride =
    isDerived && Boolean(pack.overrides?.capabilities && Object.keys(pack.overrides.capabilities).length > 0)

  return (
    <div className={cn('@container min-w-0 space-y-3.5', className)}>
      {/* Header & Inheritance / Reset Controls */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <SlidersHorizontal className="size-3.5 shrink-0 text-indigo-300" aria-hidden="true" />
            <h3 className="truncate text-xs font-semibold text-indigo-100">后期与输出能力契约</h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {isDerived &&
              (hasCapOverride && onRevertOverride ? (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void onRevertOverride()}
                  className="cursor-pointer rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-200 transition-colors hover:bg-amber-500/22 disabled:opacity-45"
                >
                  已覆写 · 恢复继承
                </button>
              ) : (
                <span className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-400">
                  继承父风格
                </span>
              ))}
            <button
              type="button"
              disabled={disabled}
              onClick={onResetRouteDefault}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-[10px] text-slate-300 transition-colors hover:border-indigo-400/50 hover:text-indigo-200 disabled:opacity-45"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              <span>路线默认</span>
            </button>
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-slate-400">
          硬控绑定此风格的所有游戏项目与下游工坊。原图无损保留，仅收缩或开放后期控件。
        </p>
      </div>

      {/* Route-bound fixed modes */}
      <div className="space-y-1.5 rounded-lg border border-cyan-500/25 bg-cyan-950/12 p-2.5 text-[11px]">
        <div className="flex items-center gap-1.5 font-medium text-cyan-200">
          <Lock className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">
            角色后期输出：{caps.outputMode === 'pixel' ? '硬边像素网格' : '高清柔边真彩 2D'}
          </span>
        </div>
        <div className="flex items-center gap-1.5 font-medium text-cyan-200">
          <Lock className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">
            整包放大能力：
            {caps.upscaleMode === 'pixel_nearest'
              ? '本地无损 2× / 4× 像素放大 ($0)'
              : 'AI 2K / 4K / 8K 无损超分'}
          </span>
        </div>
      </div>

      {/* Allowed Sprite Sizes */}
      <div className="space-y-1.5 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="text-[11px] font-medium text-slate-200">
          允许的角色输出尺寸（下游工坊只能从中选择）
        </div>
        <div className="flex flex-wrap gap-1.5">
          {routeAllowedSizes.map((sz) => {
            const active = caps.allowedSpriteSizes.includes(sz)
            const isOnlyOne = active && caps.allowedSpriteSizes.length === 1
            return (
              <button
                key={sz}
                type="button"
                aria-pressed={active}
                disabled={disabled || isOnlyOne}
                onClick={() => {
                  const nextSizes = active
                    ? caps.allowedSpriteSizes.filter((x) => x !== sz)
                    : [...caps.allowedSpriteSizes, sz].sort((a, b) => a - b)
                  if (nextSizes.length > 0) {
                    onPatchCapabilities({ allowedSpriteSizes: nextSizes })
                  }
                }}
                className={cn(
                  'rounded-md border px-2 py-1 font-mono text-[11px] font-medium tabular-nums transition-colors',
                  active
                    ? 'border-indigo-400/65 bg-indigo-500/20 text-indigo-100'
                    : 'border-slate-800 bg-[#111622] text-slate-400 hover:border-slate-700 hover:text-slate-200',
                  disabled || isOnlyOne ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
                )}
              >
                {sz}×{sz}px
              </button>
            )
          })}
        </div>
      </div>

      {/* Character Post-Processing Toggles */}
      <div className="space-y-2 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="text-[11px] font-medium text-slate-200">角色后期处理开关</div>
        <div className="grid grid-cols-1 gap-1.5 @[340px]:grid-cols-2">
          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-slate-700">
            <input
              type="checkbox"
              disabled={disabled}
              checked={caps.allowChromaKey}
              onChange={(e) => onPatchCapabilities({ allowChromaKey: e.target.checked })}
              className="cursor-pointer accent-indigo-400"
            />
            <span className="min-w-0 truncate">纯色抠图与溢色清洗</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-slate-700">
            <input
              type="checkbox"
              disabled={disabled}
              checked={caps.allowAnchorLuminanceMatch}
              onChange={(e) =>
                onPatchCapabilities({ allowAnchorLuminanceMatch: e.target.checked })
              }
              className="cursor-pointer accent-indigo-400"
            />
            <span className="min-w-0 truncate">8 向各自明暗对齐</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-slate-700">
            <input
              type="checkbox"
              disabled={disabled}
              checked={caps.allowFeetAlign}
              onChange={(e) => onPatchCapabilities({ allowFeetAlign: e.target.checked })}
              className="cursor-pointer accent-indigo-400"
            />
            <span className="min-w-0 truncate">脚底基线与水平居中对齐</span>
          </label>

          {isPixel && (
            <>
              <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-slate-700">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={caps.allowPixelSampleMethod}
                  onChange={(e) =>
                    onPatchCapabilities({ allowPixelSampleMethod: e.target.checked })
                  }
                  className="cursor-pointer accent-indigo-400"
                />
                <span className="min-w-0 truncate">像素采样算法切换</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-slate-700">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={caps.allowGlobalPaletteLock}
                  onChange={(e) =>
                    onPatchCapabilities({ allowGlobalPaletteLock: e.target.checked })
                  }
                  className="cursor-pointer accent-indigo-400"
                />
                <span className="min-w-0 truncate">全局锁色板量化</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-slate-700">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={caps.allowAutoOutline}
                  onChange={(e) => onPatchCapabilities({ allowAutoOutline: e.target.checked })}
                  className="cursor-pointer accent-indigo-400"
                />
                <span className="min-w-0 truncate">1px 像素外描边</span>
              </label>
            </>
          )}
        </div>

        {isPixel && caps.allowGlobalPaletteLock && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px]">
            <label htmlFor="cap-inspector-max-colors" className="text-slate-300">
              色板色数上限
            </label>
            <select
              id="cap-inspector-max-colors"
              disabled={disabled}
              value={caps.maxPaletteColorsCap}
              onChange={(e) =>
                onPatchCapabilities({ maxPaletteColorsCap: Number(e.target.value) })
              }
              className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 font-mono text-[11px] text-indigo-200"
            >
              {PALETTE_COLOR_CAPS.map((n) => (
                <option key={n} value={n}>
                  最多 {n} 色
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Cross-Workshop Capabilities */}
      <div className="space-y-2 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="text-[11px] font-medium text-slate-200">
          跨工坊高阶能力开关（UI / 场景 / 整包）
        </div>
        <div className="grid grid-cols-1 gap-1.5 @[340px]:grid-cols-2">
          <label
            className={cn(
              'flex items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px]',
              isPixel
                ? 'cursor-not-allowed text-slate-500 opacity-65'
                : 'cursor-pointer text-slate-200 hover:border-slate-700'
            )}
            title={isPixel ? '像素艺术路线默认关闭 UI 矢量 SVG 分层' : undefined}
          >
            <input
              type="checkbox"
              disabled={disabled || isPixel}
              checked={caps.allowUiSvgLayering}
              onChange={(e) => onPatchCapabilities({ allowUiSvgLayering: e.target.checked })}
              className="cursor-pointer accent-indigo-400"
            />
            <span className="min-w-0 truncate">UI 矢量 SVG 分层</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-slate-700">
            <input
              type="checkbox"
              disabled={disabled}
              checked={caps.allowSceneRelight}
              onChange={(e) => onPatchCapabilities({ allowSceneRelight: e.target.checked })}
              className="cursor-pointer accent-indigo-400"
            />
            <span className="min-w-0 truncate">场景 2.5D 实时打光</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-slate-700">
            <input
              type="checkbox"
              disabled={disabled}
              checked={caps.allowGlobalLut}
              onChange={(e) => onPatchCapabilities({ allowGlobalLut: e.target.checked })}
              className="cursor-pointer accent-indigo-400"
            />
            <span className="min-w-0 truncate">整包全局 LUT 调色</span>
          </label>
        </div>
      </div>

      <p className="text-[10px] leading-relaxed text-slate-500">
        保存后自动同步至全部使用本风格（及未覆写子风格）的游戏项目；已生成的资产原图永不损坏。
      </p>
    </div>
  )
}
