import { useEffect, useMemo, useState } from 'react'
import { Gamepad2, Ruler } from 'lucide-react'
import type { WorldMetricsSpec } from '@shared/types'
import type { PlayableCharacterRuntime } from '@/lib/characterRuntime'
import {
  PlayableCharacterCanvas,
  type PlayableSceneBackdrop,
} from '@/components/PlayableCharacterCanvas'
import { getArenaThemeTileUrl, type PlaytestArenaTheme } from '../constants'

export interface PlaytestStepProps {
  runtime: PlayableCharacterRuntime
  worldMetrics: WorldMetricsSpec
  customSceneTiles?: { id: string; name: string; tileUrl: string }[]
  /** Trigger lazy hydration of secondary actions when user presses J for attack */
  onRequestAction?: (action: 'walk' | 'idle' | 'attack') => void
}

/**
 * ⑤ 试玩导出 center stage: strictly reuses `PlayableCharacterCanvas` for 8-direction
 * WASD + J attack playtest (zero duplicate rAF loops).
 */
export function PlaytestStep({
  runtime,
  worldMetrics,
  customSceneTiles = [],
  onRequestAction,
}: PlaytestStepProps) {
  const [theme, setTheme] = useState<PlaytestArenaTheme>('meadow')
  const [customTileUrl, setCustomTileUrl] = useState<string | null>(null)
  const [charScale, setCharScale] = useState(1.0)
  const [showShadow, setShowShadow] = useState(true)
  const [showHitbox, setShowHitbox] = useState(false)
  const [showRulerOverlay, setShowRulerOverlay] = useState(false)

  // Lazy-load `attack` frames on first J / Space press if not hydrated yet (L-026)
  useEffect(() => {
    if (!onRequestAction) return
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const key = e.key.toLowerCase()
      if (key === 'j' || key === ' ') {
        onRequestAction('attack')
      } else if (key === 'w' || key === 'a' || key === 's' || key === 'd') {
        onRequestAction('walk')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onRequestAction])

  const backdrop = useMemo<PlayableSceneBackdrop>(() => {
    const tileUrl = customTileUrl || getArenaThemeTileUrl(theme)
    return {
      kind: 'tile',
      tileUrl,
      isPixelStyle: !runtime.isHdSmooth,
    }
  }, [customTileUrl, theme, runtime.isHdSmooth])

  const animatedSummary = useMemo(() => {
    const parts: string[] = []
    if (runtime.pools.walk.animatedDirs.length > 0) {
      parts.push(`行走 ${runtime.pools.walk.animatedDirs.length}/8`)
    }
    if (runtime.pools.idle.animatedDirs.length > 0) {
      parts.push(`待机 ${runtime.pools.idle.animatedDirs.length}/8`)
    }
    if (runtime.pools.attack.animatedDirs.length > 0) {
      parts.push(`攻击 ${runtime.pools.attack.animatedDirs.length}/8`)
    }
    return parts.length > 0 ? parts.join(' · ') : '静态 8 向锚点兜底试玩'
  }, [runtime.pools])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div className="flex items-center gap-2">
          <Gamepad2 className="h-4 w-4 text-cyan-300" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-white">8 向实时试玩舞台</h2>
          <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-emerald-300 tabular-nums">
            {animatedSummary}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-[11px] text-slate-400">场地背景</span>
          {(
            [
              { id: 'meadow', label: '草地' },
              { id: 'dungeon', label: '石砖' },
              { id: 'checker', label: '棋盘' },
              { id: 'darkgrid', label: '网格' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={!customTileUrl && theme === t.id}
              onClick={() => {
                setCustomTileUrl(null)
                setTheme(t.id)
              }}
              className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                !customTileUrl && theme === t.id
                  ? 'border-cyan-400/65 bg-cyan-500/18 text-cyan-200'
                  : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
          {customSceneTiles.map((st) => (
            <button
              key={st.id}
              type="button"
              aria-pressed={customTileUrl === st.tileUrl}
              onClick={() => setCustomTileUrl(st.tileUrl)}
              className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                customTileUrl === st.tileUrl
                  ? 'border-emerald-400/70 bg-emerald-500/18 text-emerald-100'
                  : 'border-emerald-800/50 bg-[#0D111A] text-emerald-300/80 hover:border-emerald-500/60'
              }`}
            >
              实景·{st.name.slice(0, 6)}
            </button>
          ))}
        </div>
      </div>

      {/* Unified PlayableCharacterCanvas */}
      <div className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <PlayableCharacterCanvas
          runtime={runtime}
          backdrop={backdrop}
          charScale={charScale}
          worldMetrics={worldMetrics}
          showShadow={showShadow}
          showHitbox={showHitbox}
          showRulerOverlay={showRulerOverlay}
          active
        />

        {/* Compact Playtest Overlay Controls */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0D111A] px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-4 text-slate-300">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={showShadow}
                onChange={(e) => setShowShadow(e.target.checked)}
                className="cursor-pointer accent-cyan-400"
              />
              <span>脚底阴影</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={showHitbox}
                onChange={(e) => setShowHitbox(e.target.checked)}
                className="cursor-pointer accent-cyan-400"
              />
              <span>碰撞框与锚点</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-amber-200">
              <input
                type="checkbox"
                checked={showRulerOverlay}
                onChange={(e) => setShowRulerOverlay(e.target.checked)}
                className="cursor-pointer accent-amber-400"
              />
              <Ruler className="h-3 w-3" aria-hidden="true" />
              <span>身高标尺 (0.0H/1.0H)</span>
            </label>
          </div>

          <div className="flex items-center gap-2.5">
            <label htmlFor="playtest-scale" className="text-[11px] text-slate-400">
              角色显示缩放
            </label>
            <input
              id="playtest-scale"
              type="range"
              min={0.5}
              max={2.0}
              step={0.1}
              value={charScale}
              onChange={(e) => setCharScale(Number(e.target.value))}
              className="w-28"
            />
            <span className="w-10 text-right font-mono text-[11px] text-cyan-300 tabular-nums">
              {charScale.toFixed(1)}×
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
