import { useEffect, useMemo, useState } from 'react'
import { Download, FlipHorizontal2, Pause, Play, RotateCcw, Sliders } from 'lucide-react'
import {
  DEFAULT_PAPER_DOLL_SOCKETS,
  type ModularBaseBody,
  type ModularEquipmentPart,
  type PaperDollRigConfig,
  type PaperDollSlotId,
  type PaperDollSocketTransform,
} from '@shared/types'
import {
  buildGodot4PaperDollTscn,
  buildSpineCompatibleRigJson,
  PAPER_DOLL_SLOT_META,
  PAPER_DOLL_SLOT_ORDER,
  type PaperDollExportPartRef,
} from '@/lib/paperDollRig'
import { cn } from '@/lib/utils'

export interface PaperDollRigEditorProps {
  rig: PaperDollRigConfig
  bodies: readonly ModularBaseBody[]
  parts: readonly ModularEquipmentPart[]
  isPixelStyle: boolean
  saving?: boolean
  compact?: boolean
  onChange: (next: PaperDollRigConfig) => void
}

function triggerTextDownload(content: string, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Interactive 2D Paper-Doll / Socket Rig editor (`$0` runtime Z-ordered equipment attachment rig).
 * Persists changes to `game.paperDollRig` and exports drop-in Spine 4.x JSON & Godot 4 `.tscn`.
 */
export function PaperDollRigEditor({
  rig,
  bodies,
  parts,
  isPixelStyle,
  saving = false,
  compact = false,
  onChange,
}: PaperDollRigEditorProps) {
  const [selectedSocket, setSelectedSocket] = useState<PaperDollSlotId>('weapon_main')
  const [breatheAnim, setBreatheAnim] = useState(true)
  const [breathePhase, setBreathePhase] = useState(0)

  useEffect(() => {
    if (!breatheAnim || compact) return
    let rafId = 0
    let start = performance.now()
    const tick = (now: number) => {
      const elapsed = (now - start) / 1000
      setBreathePhase(elapsed * ((Math.PI * 2) / 1.5))
      rafId = window.requestAnimationFrame(tick)
    }
    rafId = window.requestAnimationFrame(tick)
    return () => {
      start = 0
      window.cancelAnimationFrame(rafId)
    }
  }, [breatheAnim, compact])

  const activeBody = useMemo(
    () => bodies.find((b) => b.id === rig.baseBodyId) ?? bodies[0] ?? null,
    [bodies, rig.baseBodyId]
  )

  const layers = useMemo(() => {
    const out: Array<{
      slotId: PaperDollSlotId
      part: ModularEquipmentPart
      transform: PaperDollSocketTransform
    }> = []
    for (const slotId of PAPER_DOLL_SLOT_ORDER) {
      const partId = rig.equippedPartIds[slotId]
      if (!partId) continue
      const part = parts.find((p) => p.id === partId)
      if (!part || !part.imageUrl) continue
      out.push({
        slotId,
        part,
        transform: rig.sockets[slotId] ?? DEFAULT_PAPER_DOLL_SOCKETS[slotId],
      })
    }
    return out.sort((a, b) => a.transform.zIndex - b.transform.zIndex)
  }, [rig, parts])

  const updateSocket = (slotId: PaperDollSlotId, patch: Partial<PaperDollSocketTransform>) => {
    onChange({
      ...rig,
      sockets: {
        ...DEFAULT_PAPER_DOLL_SOCKETS,
        ...rig.sockets,
        [slotId]: {
          ...(rig.sockets[slotId] ?? DEFAULT_PAPER_DOLL_SOCKETS[slotId]),
          ...patch,
        },
      },
    })
  }

  const equipPart = (slotId: PaperDollSlotId, partId: string | null) => {
    const nextEquipped = { ...rig.equippedPartIds }
    if (partId) nextEquipped[slotId] = partId
    else delete nextEquipped[slotId]
    onChange({
      ...rig,
      equippedPartIds: nextEquipped,
    })
  }

  const handleExportSpine = () => {
    if (!activeBody) return
    const refs: PaperDollExportPartRef[] = layers.map((l) => ({
      slotId: l.slotId,
      partId: l.part.id,
      partName: l.part.name,
      textureRelPath: `modular/parts/${l.part.slot}_${l.part.id}.png`,
      transform: l.transform,
    }))
    const json = buildSpineCompatibleRigJson({
      rigName: activeBody.name,
      bodyTextureRelPath: `modular/bodies/${activeBody.id}.png`,
      equippedParts: refs,
    })
    triggerTextDownload(
      `${JSON.stringify(json, null, 2)}\n`,
      `${activeBody.id}_spine_rig.json`,
      'application/json'
    )
  }

  const handleExportGodot = () => {
    if (!activeBody) return
    const refs: PaperDollExportPartRef[] = layers.map((l) => ({
      slotId: l.slotId,
      partId: l.part.id,
      partName: l.part.name,
      textureRelPath: `modular/parts/${l.part.slot}_${l.part.id}.png`,
      transform: l.transform,
    }))
    const tscn = buildGodot4PaperDollTscn({
      nodeName: 'ModularHeroRig',
      bodyResPath: `modular/bodies/${activeBody.id}.png`,
      equippedParts: refs,
    })
    triggerTextDownload(tscn, `${activeBody.id}_paper_doll.tscn`)
  }

  const tr = rig.sockets[selectedSocket] ?? DEFAULT_PAPER_DOLL_SOCKETS[selectedSocket]
  const breatheDy = breatheAnim && !compact ? Math.sin(breathePhase) * 3 : 0
  const breatheScaleY = breatheAnim && !compact ? 1 - Math.sin(breathePhase) * 0.012 : 1

  return (
    <div className={cn('space-y-4', !compact && 'grid grid-cols-1 gap-4 xl:grid-cols-12 xl:space-y-0')}>
      {/* Preview Canvas Stage (shown in full mode or compact mini preview) */}
      <section
        className={cn(
          'space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4',
          !compact && 'xl:col-span-6'
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sliders className="size-4 text-violet-300" aria-hidden="true" />
            <h3 className="text-xs font-semibold text-white">
              2D 纸娃娃挂点预览（PaperDollRig · $0）
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            {saving && <span className="text-[10px] text-cyan-300">保存中…</span>}
            {!compact && (
              <button
                type="button"
                aria-pressed={breatheAnim}
                onClick={() => setBreatheAnim((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-[10px] text-slate-300 hover:border-violet-400/50 hover:text-white"
              >
                {breatheAnim ? (
                  <>
                    <Pause className="size-2.5" aria-hidden="true" />
                    <span>暂停呼吸</span>
                  </>
                ) : (
                  <>
                    <Play className="size-2.5" aria-hidden="true" />
                    <span>待机呼吸</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {activeBody?.imageUrl ? (
          <div
            className={cn(
              'relative flex items-center justify-center overflow-hidden rounded-lg border border-slate-800 pixel-checker-sm',
              compact ? 'h-52' : 'h-80'
            )}
          >
            <div
              className="relative flex size-60 items-center justify-center"
              style={{
                transform: `translateY(${breatheDy.toFixed(2)}px) scaleY(${breatheScaleY.toFixed(4)})`,
              }}
            >
              {/* Behind-body layers (zIndex < 0) */}
              {layers
                .filter((l) => l.transform.zIndex < 0)
                .map(({ slotId, part, transform }) => (
                  <img
                    key={slotId}
                    src={part.imageUrl}
                    alt={part.name}
                    className={cn(
                      'pointer-events-none absolute inset-0 size-full object-contain',
                      isPixelStyle && 'pixel-crisp'
                    )}
                    style={{
                      zIndex: transform.zIndex,
                      transform: `translate(${transform.x * 100}%, ${transform.y * 100}%) scale(${
                        transform.flipX ? -transform.scale : transform.scale
                      }, ${transform.scale}) rotate(${transform.rotationDeg}deg)`,
                    }}
                  />
                ))}

              {/* Base Body (zIndex = 0) */}
              <img
                src={activeBody.imageUrl}
                alt={activeBody.name}
                className={cn(
                  'pointer-events-none relative size-full object-contain',
                  isPixelStyle && 'pixel-crisp'
                )}
                style={{ zIndex: 0 }}
              />

              {/* Front-of-body layers (zIndex >= 0) */}
              {layers
                .filter((l) => l.transform.zIndex >= 0)
                .map(({ slotId, part, transform }) => (
                  <img
                    key={slotId}
                    src={part.imageUrl}
                    alt={part.name}
                    className={cn(
                      'pointer-events-none absolute inset-0 size-full object-contain',
                      isPixelStyle && 'pixel-crisp'
                    )}
                    style={{
                      zIndex: transform.zIndex,
                      transform: `translate(${transform.x * 100}%, ${transform.y * 100}%) scale(${
                        transform.flipX ? -transform.scale : transform.scale
                      }, ${transform.scale}) rotate(${
                        transform.rotationDeg +
                        (breatheAnim && !compact && slotId === 'weapon_main'
                          ? Math.sin(breathePhase) * 2.2
                          : 0)
                      }deg)`,
                    }}
                  />
                ))}
            </div>
          </div>
        ) : (
          <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0D111A] px-4 text-center text-xs text-slate-500">
            请先在第 1 步「素体」生成或上传至少 1 个标准体模，即可预览并配置纸娃娃挂点骨架。
          </div>
        )}

        {activeBody && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleExportSpine}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-violet-200 transition-colors hover:bg-violet-500/25"
            >
              <Download className="size-3.5" aria-hidden="true" />
              <span>导出 Spine 4.x JSON</span>
            </button>
            <button
              type="button"
              onClick={handleExportGodot}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/25"
            >
              <Download className="size-3.5" aria-hidden="true" />
              <span>导出 Godot 4 .tscn</span>
            </button>
          </div>
        )}
      </section>

      {/* Controls: Body + 6 Socket Slots + Transform Sliders */}
      <section
        className={cn(
          'space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4',
          !compact && 'xl:col-span-6'
        )}
      >
        {/* 1. Base Body Picker */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-200">1. 选择纸娃娃底模</div>
          {bodies.length === 0 ? (
            <p className="text-[11px] text-slate-500">暂无可用素体</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {bodies.map((b) => {
                const selected = activeBody?.id === b.id
                return (
                  <button
                    key={b.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onChange({ ...rig, baseBodyId: b.id })}
                    className={cn(
                      'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors',
                      selected
                        ? 'border-violet-400 bg-violet-500/20 text-violet-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                    )}
                  >
                    {b.imageUrl && (
                      <img
                        src={b.imageUrl}
                        alt=""
                        className="size-5 rounded object-contain pixel-checker-sm"
                      />
                    )}
                    <span className="max-w-[100px] truncate">{b.name}</span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* 2. Socket Slot Selector */}
        <div className="space-y-1.5 border-t border-slate-800/80 pt-3">
          <div className="text-[11px] font-semibold text-slate-200">2. 选择挂点槽位 & 绑定装备</div>
          <div className={cn('grid gap-1.5', compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3')}>
            {PAPER_DOLL_SLOT_ORDER.map((slotId) => {
              const meta = PAPER_DOLL_SLOT_META[slotId]
              const equippedId = rig.equippedPartIds[slotId]
              const equippedName = equippedId
                ? parts.find((p) => p.id === equippedId)?.name ?? '已挂载'
                : '空'
              const active = selectedSocket === slotId
              return (
                <button
                  key={slotId}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedSocket(slotId)}
                  className={cn(
                    'cursor-pointer rounded-md border px-2 py-1.5 text-left text-[10px] transition-colors',
                    active
                      ? 'border-violet-400 bg-violet-500/20 text-violet-100'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  )}
                >
                  <div className="truncate font-semibold">{meta.label}</div>
                  <div className="mt-0.5 truncate text-[9px] text-slate-400">{equippedName}</div>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-800 bg-[#0D111A] p-2">
            <button
              type="button"
              onClick={() => equipPart(selectedSocket, null)}
              className={cn(
                'cursor-pointer rounded border px-2 py-1 text-[10px]',
                !rig.equippedPartIds[selectedSocket]
                  ? 'border-amber-400/70 bg-amber-500/15 text-amber-200'
                  : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
              )}
            >
              卸下此挂点
            </button>
            {parts.map((part) => {
              const active = rig.equippedPartIds[selectedSocket] === part.id
              return (
                <button
                  key={part.id}
                  type="button"
                  onClick={() => equipPart(selectedSocket, part.id)}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-[10px]',
                    active
                      ? 'border-violet-400 bg-violet-500/20 text-violet-100'
                      : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                  )}
                >
                  {part.imageUrl && (
                    <img src={part.imageUrl} alt="" className="size-4 rounded object-contain" />
                  )}
                  <span className="max-w-[96px] truncate">{part.name}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* 3. Socket Transform Sliders */}
        <div className="space-y-2 border-t border-slate-800/80 pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-200">
              3. 挂点校准（{PAPER_DOLL_SLOT_META[selectedSocket].label}）
            </span>
            <button
              type="button"
              onClick={() => updateSocket(selectedSocket, DEFAULT_PAPER_DOLL_SOCKETS[selectedSocket])}
              className="inline-flex cursor-pointer items-center gap-1 text-[10px] text-slate-400 hover:text-slate-200"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              <span>重置默认</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-[10px]">
            <label className="space-y-0.5">
              <div className="flex justify-between text-slate-300">
                <span>X 水平偏移</span>
                <span className="font-mono text-violet-200 tabular-nums">
                  {Math.round(tr.x * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={-60}
                max={60}
                value={Math.round(tr.x * 100)}
                onChange={(e) => updateSocket(selectedSocket, { x: Number(e.target.value) / 100 })}
                className="w-full cursor-pointer accent-violet-400"
              />
            </label>

            <label className="space-y-0.5">
              <div className="flex justify-between text-slate-300">
                <span>Y 垂直偏移</span>
                <span className="font-mono text-violet-200 tabular-nums">
                  {Math.round(tr.y * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={-60}
                max={60}
                value={Math.round(tr.y * 100)}
                onChange={(e) => updateSocket(selectedSocket, { y: Number(e.target.value) / 100 })}
                className="w-full cursor-pointer accent-violet-400"
              />
            </label>

            <label className="space-y-0.5">
              <div className="flex justify-between text-slate-300">
                <span>缩放比例</span>
                <span className="font-mono text-violet-200 tabular-nums">
                  {Math.round(tr.scale * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={20}
                max={150}
                value={Math.round(tr.scale * 100)}
                onChange={(e) =>
                  updateSocket(selectedSocket, { scale: Number(e.target.value) / 100 })
                }
                className="w-full cursor-pointer accent-violet-400"
              />
            </label>

            <label className="space-y-0.5">
              <div className="flex justify-between text-slate-300">
                <span>旋转角度</span>
                <span className="font-mono text-violet-200 tabular-nums">{tr.rotationDeg}°</span>
              </div>
              <input
                type="range"
                min={-180}
                max={180}
                value={Math.round(tr.rotationDeg)}
                onChange={(e) =>
                  updateSocket(selectedSocket, { rotationDeg: Number(e.target.value) })
                }
                className="w-full cursor-pointer accent-violet-400"
              />
            </label>

            <label className="space-y-0.5">
              <div className="flex justify-between text-slate-300">
                <span>Z 层级（&lt;0 在体后）</span>
                <span className="font-mono text-violet-200 tabular-nums">{tr.zIndex}</span>
              </div>
              <input
                type="range"
                min={-30}
                max={60}
                step={5}
                value={tr.zIndex}
                onChange={(e) => updateSocket(selectedSocket, { zIndex: Number(e.target.value) })}
                className="w-full cursor-pointer accent-violet-400"
              />
            </label>

            <div className="flex items-end">
              <button
                type="button"
                aria-pressed={Boolean(tr.flipX)}
                onClick={() => updateSocket(selectedSocket, { flipX: !tr.flipX })}
                className={cn(
                  'inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded border py-1 text-[10px] font-medium transition-colors',
                  tr.flipX
                    ? 'border-violet-400/70 bg-violet-500/20 text-violet-100'
                    : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                )}
              >
                <FlipHorizontal2 className="size-3" aria-hidden="true" />
                <span>{tr.flipX ? '已水平镜像' : '水平镜像翻转'}</span>
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
