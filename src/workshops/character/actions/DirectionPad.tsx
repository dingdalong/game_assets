import { Compass, Loader2 } from 'lucide-react'
import { DIRECTION_LABELS_ZH, MIRROR_SOURCE, type Direction8, type DirectionMode } from '@shared/types'
import type { JobItemState } from '@shared/jobs'

const PAD_LAYOUT: (Direction8 | 'CENTER')[] = [
  'NW',
  'N',
  'NE',
  'W',
  'CENTER',
  'E',
  'SW',
  'S',
  'SE',
]

export interface DirectionPadProps {
  currentDir: Direction8
  onSelectDir: (dir: Direction8) => void
  directionMode: DirectionMode
  readyDirs: ReadonlySet<Direction8>
  dirJobStates?: Partial<Record<Direction8, JobItemState>>
  centerLabel?: string
  onCenterClick?: () => void
}

export function DirectionPad({
  currentDir,
  onSelectDir,
  directionMode,
  readyDirs,
  dirJobStates = {},
  centerLabel = '8向',
  onCenterClick,
}: DirectionPadProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-slate-800 bg-[#0D111A] p-2.5">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-slate-400">
        <Compass className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
        <span>选择预览方向</span>
      </div>
      <div className="grid grid-cols-3 gap-1">
        {PAD_LAYOUT.map((slot) => {
          if (slot === 'CENTER') {
            return (
              <button
                key="CENTER"
                type="button"
                onClick={onCenterClick}
                disabled={!onCenterClick}
                className="flex h-8 w-12 cursor-pointer items-center justify-center rounded-md border border-slate-700 bg-[#111622] text-[11px] font-medium text-slate-300 transition-colors hover:border-slate-600 hover:text-white disabled:cursor-default disabled:opacity-75"
              >
                {centerLabel}
              </button>
            )
          }

          const active = currentDir === slot
          const effectiveDir =
            directionMode === 'mirror_5' && MIRROR_SOURCE[slot] ? MIRROR_SOURCE[slot]! : slot
          const itemState = dirJobStates[effectiveDir]
          const isRunning = itemState === 'running' || itemState === 'queued'
          const isFailed = itemState === 'failed' || itemState === 'interrupted'
          const isReady = readyDirs.has(slot) || readyDirs.has(effectiveDir)

          return (
            <button
              key={slot}
              type="button"
              aria-label={`切换到 ${slot}（${DIRECTION_LABELS_ZH[slot].split(' ')[0]}）`}
              aria-pressed={active}
              onClick={() => onSelectDir(slot)}
              className={`relative flex h-8 w-12 cursor-pointer items-center justify-center rounded-md border font-mono text-xs font-semibold transition-colors ${
                active
                  ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100'
                  : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <span>{slot}</span>
              {isRunning ? (
                <Loader2
                  className="absolute top-0.5 right-0.5 h-2.5 w-2.5 animate-spin text-cyan-300"
                  aria-hidden="true"
                />
              ) : isFailed ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-rose-400"
                />
              ) : isReady ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-400"
                />
              ) : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}
