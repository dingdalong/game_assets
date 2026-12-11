import { ChevronLeft, ChevronRight, Swords } from 'lucide-react'
import type {
  ActionChoreographySpec,
  ActionVfxMode,
  Direction8,
} from '@shared/types'
import type { PixelBuffer } from '@shared/pixelCore'
import { PixelCanvas } from '@/components/PixelCanvas'

export interface ChoreographySectionProps {
  choreography: ActionChoreographySpec
  onUpdate: (patch: Partial<ActionChoreographySpec>) => void
  completedCanonicalDirs: Direction8[]
  effectiveHeroDir: Direction8 | null
  heroDirFrames: PixelBuffer[]
  effectiveHeroPeakIdx: number
  isHdSmooth: boolean
  disabled?: boolean
}

/**
 * Combat VFX & hero-direction peak-frame lock controls for combat/wide actions.
 */
export function ChoreographySection({
  choreography,
  onUpdate,
  completedCanonicalDirs,
  effectiveHeroDir,
  heroDirFrames,
  effectiveHeroPeakIdx,
  isHdSmooth,
  disabled = false,
}: ChoreographySectionProps) {
  const activeVfxMode: ActionVfxMode = choreography.vfxMode || 'unified_baked_vfx'

  return (
    <div className="space-y-2.5 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3 text-xs">
      <div className="flex items-center gap-1.5 font-semibold text-cyan-200">
        <Swords className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>战斗编排与特效模式</span>
      </div>

      <div
        role="group"
        aria-label="战斗特效模式"
        className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]"
      >
        {(
          [
            {
              id: 'unified_baked_vfx' as ActionVfxMode,
              label: '统一烘焙特效',
              tip: '先定英雄方向招式与特效样板，再将峰值帧参考同步给其余方向',
            },
            {
              id: 'pure_no_vfx' as ActionVfxMode,
              label: '纯本体无特效',
              tip: '严格禁止生成光效粒子，适合引擎分层叠加独立 VFX',
            },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            disabled={disabled}
            aria-pressed={activeVfxMode === opt.id}
            title={opt.tip}
            onClick={() => onUpdate({ vfxMode: opt.id })}
            className={`cursor-pointer rounded px-2 py-1 font-medium transition-colors disabled:opacity-50 ${
              activeVfxMode === opt.id
                ? opt.id === 'unified_baked_vfx'
                  ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/35'
                  : 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {activeVfxMode === 'pure_no_vfx' ? (
        <p className="text-[11px] leading-relaxed text-emerald-300/90">
          已锁纯物理动作：严格禁光效/粒子，零绿幕光晕污染，方便引擎独立叠加特效层。
        </p>
      ) : (
        <>
          <div className="space-y-1">
            <label htmlFor="choreo-vfx-prompt" className="block text-[11px] text-slate-400">
              招式 / 特效描述（选填）
            </label>
            <input
              id="choreo-vfx-prompt"
              type="text"
              disabled={disabled}
              value={choreography.vfxPrompt || ''}
              onChange={(e) => onUpdate({ vfxPrompt: e.target.value })}
              placeholder="留空按武器自动推导，如：过顶挥枪 + 冰蓝月牙斩弧"
              className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-[11px] text-slate-100 placeholder-slate-500 focus:border-cyan-400/60 focus:outline-none disabled:opacity-50"
            />
          </div>

          {effectiveHeroDir && heroDirFrames[effectiveHeroPeakIdx] ? (
            <div className="flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/8 p-2">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded border border-cyan-400/35 bg-[#0A0E17]">
                <PixelCanvas
                  buffer={heroDirFrames[effectiveHeroPeakIdx]}
                  displaySize={40}
                  smooth={isHdSmooth}
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] font-semibold text-cyan-200">
                  样板：{effectiveHeroDir} 向 · F{effectiveHeroPeakIdx + 1}/{heroDirFrames.length}
                </div>
                <div className="mt-1 flex items-center gap-1">
                  {completedCanonicalDirs.length > 1 && (
                    <select
                      aria-label="切换样板来源方向"
                      value={effectiveHeroDir}
                      disabled={disabled}
                      onChange={(e) =>
                        onUpdate({
                          heroDirection: e.target.value as Direction8,
                          heroPeakFrameIndex: null,
                        })
                      }
                      className="cursor-pointer rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 text-[10px] text-slate-200"
                    >
                      {completedCanonicalDirs.map((d) => (
                        <option key={d} value={d}>
                          {d} 向
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    disabled={disabled || heroDirFrames.length <= 1}
                    aria-label="上一帧作为峰值样板"
                    onClick={() =>
                      onUpdate({
                        heroDirection: effectiveHeroDir,
                        heroPeakFrameIndex:
                          (effectiveHeroPeakIdx - 1 + heroDirFrames.length) % heroDirFrames.length,
                      })
                    }
                    className="cursor-pointer rounded border border-slate-700 bg-[#111622] p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3 w-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={disabled || heroDirFrames.length <= 1}
                    aria-label="下一帧作为峰值样板"
                    onClick={() =>
                      onUpdate({
                        heroDirection: effectiveHeroDir,
                        heroPeakFrameIndex: (effectiveHeroPeakIdx + 1) % heroDirFrames.length,
                      })
                    }
                    className="cursor-pointer rounded border border-slate-700 bg-[#111622] p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white disabled:opacity-40"
                  >
                    <ChevronRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="text-[11px] leading-relaxed text-amber-200/85">
              服务端将自动先跑英雄方向（默认 E）并自动锁定峰值帧参考，再推送其余方向保证 8 向特效统一。
            </p>
          )}
        </>
      )}
    </div>
  )
}
