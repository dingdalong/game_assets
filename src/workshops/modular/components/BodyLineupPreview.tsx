import {
  defaultScaleClassForBodyType,
  getModularBodyTypeMeta,
  type ModularBaseBody,
} from '@shared/types'
import { cn } from '@/lib/utils'

export interface BodyLineupPreviewProps {
  bodies: readonly ModularBaseBody[]
  selectedBodyId: string | null
  isPixelStyle: boolean
  onSelectBody: (id: string) => void
}

/**
 * Zero-cost ($0) side-by-side height scale comparison lineup aligned on the shared 0.0H ground baseline
 * against the 1.0H standard adult reference line.
 */
export function BodyLineupPreview({
  bodies,
  selectedBodyId,
  isPixelStyle,
  onSelectBody,
}: BodyLineupPreviewProps) {
  return (
    <div className="relative flex min-h-[340px] items-end justify-center gap-6 overflow-x-auto rounded-xl border border-slate-800 bg-[#1B2130] px-6 pt-12 pb-6">
      {/* 0.0H Ground baseline */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 border-b border-dashed border-cyan-400/70"
        style={{ bottom: '68px' }}
      >
        <span className="ml-2 inline-block -translate-y-4 rounded bg-slate-950/85 px-1.5 py-0.5 font-mono text-[9px] text-cyan-300">
          0.0H 地面基线
        </span>
      </div>

      {/* 1.0H Standard Adult Reference Line (192px) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 border-b border-dashed border-amber-400/65"
        style={{ bottom: `${68 + 192}px` }}
      >
        <span className="ml-2 inline-block -translate-y-4 rounded bg-slate-950/85 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
          1.0H 标准成人身高
        </span>
      </div>

      {bodies.map((b) => {
        const hs =
          typeof b.heightScale === 'number' && Number.isFinite(b.heightScale)
            ? Math.max(0.35, Math.min(2.0, b.heightScale))
            : defaultScaleClassForBodyType(b.bodyType).heightScale
        const pxH = Math.max(72, Math.min(280, Math.round(192 * hs)))
        const selected = selectedBodyId === b.id

        return (
          <button
            key={b.id}
            type="button"
            onClick={() => onSelectBody(b.id)}
            className={cn(
              'relative flex shrink-0 cursor-pointer flex-col items-center rounded-lg p-1 transition-colors',
              selected && 'ring-1 ring-violet-400/70'
            )}
          >
            {b.imageUrl ? (
              <img
                src={b.imageUrl}
                alt={b.name}
                style={{ height: `${pxH}px`, width: `${pxH}px` }}
                className={cn(
                  'object-contain object-bottom drop-shadow-[0_6px_8px_rgba(0,0,0,0.45)]',
                  isPixelStyle && 'pixel-crisp'
                )}
              />
            ) : (
              <div
                style={{ height: `${pxH}px`, width: `${Math.round(pxH * 0.6)}px` }}
                className="rounded border border-dashed border-slate-700 bg-slate-900/40"
              />
            )}
            <div className="mt-2 flex h-11 flex-col items-center justify-center rounded-md border border-slate-800 bg-slate-950/85 px-2.5 text-center">
              <span className="max-w-[130px] truncate text-[11px] font-semibold text-white">
                {b.name}
              </span>
              <span className="font-mono text-[10px] text-amber-300 tabular-nums">
                {getModularBodyTypeMeta(b.bodyType).label} · {hs.toFixed(2)}H
              </span>
            </div>
          </button>
        )
      })}
    </div>
  )
}
