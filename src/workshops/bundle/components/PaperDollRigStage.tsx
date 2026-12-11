import { useEffect, useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import {
  DEFAULT_PAPER_DOLL_SOCKETS,
  type ColorGradeConfig,
  type ModularBaseBody,
  type ModularEquipmentPart,
  type PaperDollRigConfig,
  type PaperDollSlotId,
} from '@shared/types'
import { buildCssFilterFromGrade } from '@/lib/colorGrading'
import {
  buildGodot4PaperDollTscn,
  buildSpineCompatibleRigJson,
  PAPER_DOLL_SLOT_META,
  PAPER_DOLL_SLOT_ORDER,
  type PaperDollExportPartRef,
} from '@/lib/paperDollRig'

export interface PaperDollRigStageProps {
  paperDollRig: PaperDollRigConfig
  onPaperDollRigChange: (next: PaperDollRigConfig) => void
  modularBodies: readonly ModularBaseBody[]
  modularParts: readonly ModularEquipmentPart[]
  effectiveColorGrade: ColorGradeConfig
  active: boolean
  onJumpToModular: () => void
}

function downloadTextFile(text: string, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime })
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
 * 2D Modular Paper-Doll / Socket Rig Runtime Dress-Up Stage (Step ② Sub-Mode):
 * Preserves live breathing preview, slot swapping, socket transform calibration,
 * and standalone Spine 4.x JSON / Godot 4 `.tscn` export with `@container` responsiveness.
 */
export function PaperDollRigStage({
  paperDollRig,
  onPaperDollRigChange,
  modularBodies,
  modularParts,
  effectiveColorGrade,
  active,
  onJumpToModular,
}: PaperDollRigStageProps) {
  const [selectedSocket, setSelectedSocket] = useState<PaperDollSlotId>('weapon_main')
  const [breatheAnim, setBreatheAnim] = useState(true)
  const [breathePhase, setBreathePhase] = useState(0)

  useEffect(() => {
    if (!active || !breatheAnim) return
    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      setBreathePhase(((now - start) / 1000) * 2.6)
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [active, breatheAnim])

  const lutCssFilter = useMemo(
    () => buildCssFilterFromGrade(effectiveColorGrade),
    [effectiveColorGrade]
  )

  const activePaperBody = useMemo(
    () => modularBodies.find((b) => b.id === paperDollRig.baseBodyId) ?? modularBodies[0] ?? null,
    [modularBodies, paperDollRig.baseBodyId]
  )

  const paperDollLayers = useMemo(() => {
    const layers: Array<{
      slotId: PaperDollSlotId
      part: ModularEquipmentPart
      transform: PaperDollRigConfig['sockets'][PaperDollSlotId]
    }> = []
    for (const slotId of PAPER_DOLL_SLOT_ORDER) {
      const partId = paperDollRig.equippedPartIds[slotId]
      if (!partId) continue
      const part = modularParts.find((p) => p.id === partId)
      if (!part?.imageUrl) continue
      layers.push({
        slotId,
        part,
        transform: paperDollRig.sockets[slotId] ?? DEFAULT_PAPER_DOLL_SOCKETS[slotId],
      })
    }
    return layers.sort((a, b) => a.transform.zIndex - b.transform.zIndex)
  }, [paperDollRig, modularParts])

  const updateSocketTransform = (
    slotId: PaperDollSlotId,
    patch: Partial<PaperDollRigConfig['sockets'][PaperDollSlotId]>
  ) => {
    onPaperDollRigChange({
      ...paperDollRig,
      sockets: {
        ...paperDollRig.sockets,
        [slotId]: {
          ...(paperDollRig.sockets[slotId] ?? DEFAULT_PAPER_DOLL_SOCKETS[slotId]),
          ...patch,
        },
      },
    })
  }

  const handleEquipPaperPart = (slotId: PaperDollSlotId, partId: string | null) => {
    const nextEquipped = { ...paperDollRig.equippedPartIds }
    if (!partId) delete nextEquipped[slotId]
    else nextEquipped[slotId] = partId
    onPaperDollRigChange({
      ...paperDollRig,
      equippedPartIds: nextEquipped,
    })
  }

  const currentTransform =
    paperDollRig.sockets[selectedSocket] ?? DEFAULT_PAPER_DOLL_SOCKETS[selectedSocket]

  return (
    <div className="@container min-w-0">
      <div className="grid grid-cols-1 gap-4 @[860px]:grid-cols-12">
        {/* Left: Live Paper-Doll Socket Preview */}
        <div className="min-w-0 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">
                2D 换装挂点骨架实时试穿（$0 运行时换装）
              </h3>
              <p className="text-[11px] text-slate-400">
                复用素体与独立装备件，在引擎中直接替换 Sprite2D / Spine 挂点贴图。
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-violet-200">
              <input
                type="checkbox"
                checked={breatheAnim}
                onChange={(e) => setBreatheAnim(e.target.checked)}
                className="accent-violet-400"
              />
              <span>待机呼吸动画</span>
            </label>
          </div>

          {activePaperBody?.imageUrl ? (
            <div className="relative mx-auto flex aspect-square max-h-[420px] w-full items-center justify-center overflow-hidden rounded-xl border border-slate-800 bg-[radial-gradient(circle_at_50%_40%,#1d2538,#0b0f18_75%)]">
              <div className="pointer-events-none absolute bottom-10 h-6 w-40 rounded-full bg-black/45 blur-md" />
              <div
                className="relative h-[82%] w-[82%]"
                style={{
                  transform: breatheAnim
                    ? `translateY(${(Math.sin(breathePhase) * 3).toFixed(2)}px) scaleY(${(
                        1 -
                        Math.sin(breathePhase) * 0.012
                      ).toFixed(4)})`
                    : undefined,
                  filter: effectiveColorGrade.enabled ? lutCssFilter : undefined,
                }}
              >
                {paperDollLayers
                  .filter((l) => l.transform.zIndex < 0)
                  .map(({ slotId, part, transform }) => (
                    <img
                      key={slotId}
                      src={part.imageUrl}
                      alt={part.name}
                      className="pointer-events-none absolute top-1/2 left-1/2 h-full w-full -translate-x-1/2 -translate-y-1/2 object-contain"
                      style={{
                        transform: `translate(${(transform.x * 100).toFixed(1)}%, ${(
                          transform.y * 100
                        ).toFixed(1)}%) scale(${
                          transform.flipX ? -transform.scale : transform.scale
                        }, ${transform.scale}) rotate(${transform.rotationDeg}deg)`,
                      }}
                    />
                  ))}

                <img
                  src={activePaperBody.imageUrl}
                  alt={activePaperBody.name}
                  className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                />

                {paperDollLayers
                  .filter((l) => l.transform.zIndex >= 0)
                  .map(({ slotId, part, transform }) => (
                    <img
                      key={slotId}
                      src={part.imageUrl}
                      alt={part.name}
                      className={`pointer-events-none absolute top-1/2 left-1/2 h-full w-full -translate-x-1/2 -translate-y-1/2 object-contain ${
                        selectedSocket === slotId
                          ? 'drop-shadow-[0_0_8px_rgba(167,139,250,0.65)]'
                          : ''
                      }`}
                      style={{
                        transform: `translate(${(transform.x * 100).toFixed(1)}%, ${(
                          transform.y * 100
                        ).toFixed(1)}%) scale(${
                          transform.flipX ? -transform.scale : transform.scale
                        }, ${transform.scale}) rotate(${
                          transform.rotationDeg +
                          (breatheAnim && slotId === 'weapon_main'
                            ? Math.sin(breathePhase) * 2.2
                            : 0)
                        }deg)`,
                      }}
                    />
                  ))}
              </div>
            </div>
          ) : (
            <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 text-xs text-slate-400">
              <span>尚未在「体模与装扮」工坊创建标准体模。</span>
              <button
                type="button"
                onClick={onJumpToModular}
                className="cursor-pointer rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-violet-200 hover:bg-violet-500/25"
              >
                前往体模与装扮工坊 →
              </button>
            </div>
          )}

          {activePaperBody && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  const refs: PaperDollExportPartRef[] = paperDollLayers.map((l) => ({
                    slotId: l.slotId,
                    partId: l.part.id,
                    partName: l.part.name,
                    textureRelPath: `modular/parts/${l.part.slot}_${l.part.id}.png`,
                    transform: l.transform,
                  }))
                  const json = buildSpineCompatibleRigJson({
                    rigName: activePaperBody.name,
                    bodyTextureRelPath: `modular/bodies/${activePaperBody.id}.png`,
                    equippedParts: refs,
                  })
                  downloadTextFile(
                    `${JSON.stringify(json, null, 2)}\n`,
                    `${activePaperBody.id}_spine_rig.json`,
                    'application/json'
                  )
                }}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-500/25"
              >
                <Download className="size-3.5" aria-hidden="true" />
                <span>导出 Spine 4.x 骨架 JSON</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const refs: PaperDollExportPartRef[] = paperDollLayers.map((l) => ({
                    slotId: l.slotId,
                    partId: l.part.id,
                    partName: l.part.name,
                    textureRelPath: `modular/parts/${l.part.slot}_${l.part.id}.png`,
                    transform: l.transform,
                  }))
                  const tscn = buildGodot4PaperDollTscn({
                    nodeName: 'ModularHeroRig',
                    bodyResPath: `modular/bodies/${activePaperBody.id}.png`,
                    equippedParts: refs,
                  })
                  downloadTextFile(tscn, `${activePaperBody.id}_paper_doll.tscn`)
                }}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
              >
                <Download className="size-3.5" aria-hidden="true" />
                <span>导出 Godot 4 .tscn</span>
              </button>
            </div>
          )}
        </div>

        {/* Right: Body Picker, Socket Selector & Transform Sliders */}
        <div className="min-w-0 space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-6">
          <div>
            <div className="text-xs font-bold text-slate-200">1. 选择标准体模底图</div>
            <div className="mt-2 flex flex-wrap gap-2">
              {modularBodies.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onPaperDollRigChange({ ...paperDollRig, baseBodyId: b.id })}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                    activePaperBody?.id === b.id
                      ? 'border-violet-400 bg-violet-500/18 text-violet-100'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {b.imageUrl && (
                    <img src={b.imageUrl} alt="" className="size-6 rounded object-contain" />
                  )}
                  <span>{b.name}</span>
                </button>
              ))}
              {modularBodies.length === 0 && (
                <span className="text-[11px] text-slate-500">暂无体模底图</span>
              )}
            </div>
          </div>

          <div className="border-t border-slate-800/80 pt-3">
            <div className="text-xs font-bold text-slate-200">2. 选择挂点槽位并热切换装备件</div>
            <div className="mt-2 grid grid-cols-2 gap-1.5 @[460px]:grid-cols-3">
              {PAPER_DOLL_SLOT_ORDER.map((slotId) => {
                const meta = PAPER_DOLL_SLOT_META[slotId]
                const equippedId = paperDollRig.equippedPartIds[slotId]
                const isSel = selectedSocket === slotId
                return (
                  <button
                    key={slotId}
                    type="button"
                    onClick={() => setSelectedSocket(slotId)}
                    className={`min-w-0 cursor-pointer rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors ${
                      isSel
                        ? 'border-violet-400 bg-violet-500/20 text-violet-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="truncate font-semibold">{meta.label}</div>
                    <div className="mt-0.5 truncate text-[10px] text-slate-400">
                      {equippedId
                        ? (modularParts.find((p) => p.id === equippedId)?.name ?? '已穿戴')
                        : '未穿戴'}
                    </div>
                  </button>
                )
              })}
            </div>

            <div className="mt-2.5 flex flex-wrap gap-2 rounded-xl border border-slate-800 bg-[#0D111A] p-2.5">
              <button
                type="button"
                onClick={() => handleEquipPaperPart(selectedSocket, null)}
                className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] ${
                  !paperDollRig.equippedPartIds[selectedSocket]
                    ? 'border-amber-400 bg-amber-500/15 text-amber-200'
                    : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                卸下此槽位
              </button>
              {modularParts.map((part) => {
                const activePart = paperDollRig.equippedPartIds[selectedSocket] === part.id
                return (
                  <button
                    key={part.id}
                    type="button"
                    onClick={() => handleEquipPaperPart(selectedSocket, part.id)}
                    className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
                      activePart
                        ? 'border-violet-400 bg-violet-500/20 text-violet-100'
                        : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {part.imageUrl && (
                      <img src={part.imageUrl} alt="" className="size-5 rounded object-contain" />
                    )}
                    <span>{part.name}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Socket Transform Calibration */}
          <div className="space-y-2 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-200">
                3. 挂点校准（{PAPER_DOLL_SLOT_META[selectedSocket].label}）
              </span>
              <button
                type="button"
                onClick={() =>
                  updateSocketTransform(selectedSocket, DEFAULT_PAPER_DOLL_SOCKETS[selectedSocket])
                }
                className="cursor-pointer text-[11px] text-slate-400 hover:text-slate-200"
              >
                重置默认位置
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 text-[11px] @[360px]:grid-cols-2">
              <label className="space-y-0.5">
                <div className="flex justify-between text-slate-300">
                  <span>X 水平偏移</span>
                  <span className="font-mono text-violet-200 tabular-nums">
                    {Math.round(currentTransform.x * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={-60}
                  max={60}
                  value={Math.round(currentTransform.x * 100)}
                  onChange={(e) =>
                    updateSocketTransform(selectedSocket, { x: Number(e.target.value) / 100 })
                  }
                  className="w-full accent-violet-400"
                />
              </label>

              <label className="space-y-0.5">
                <div className="flex justify-between text-slate-300">
                  <span>Y 垂直偏移</span>
                  <span className="font-mono text-violet-200 tabular-nums">
                    {Math.round(currentTransform.y * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={-60}
                  max={60}
                  value={Math.round(currentTransform.y * 100)}
                  onChange={(e) =>
                    updateSocketTransform(selectedSocket, { y: Number(e.target.value) / 100 })
                  }
                  className="w-full accent-violet-400"
                />
              </label>

              <label className="space-y-0.5">
                <div className="flex justify-between text-slate-300">
                  <span>缩放比例</span>
                  <span className="font-mono text-violet-200 tabular-nums">
                    {Math.round(currentTransform.scale * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={140}
                  value={Math.round(currentTransform.scale * 100)}
                  onChange={(e) =>
                    updateSocketTransform(selectedSocket, { scale: Number(e.target.value) / 100 })
                  }
                  className="w-full accent-violet-400"
                />
              </label>

              <label className="space-y-0.5">
                <div className="flex justify-between text-slate-300">
                  <span>旋转角度</span>
                  <span className="font-mono text-violet-200 tabular-nums">
                    {currentTransform.rotationDeg}°
                  </span>
                </div>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  value={currentTransform.rotationDeg}
                  onChange={(e) =>
                    updateSocketTransform(selectedSocket, { rotationDeg: Number(e.target.value) })
                  }
                  className="w-full accent-violet-400"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(currentTransform.flipX)}
                  onChange={(e) =>
                    updateSocketTransform(selectedSocket, { flipX: e.target.checked })
                  }
                  className="accent-violet-400"
                />
                <span>水平镜像翻转</span>
              </label>
              <div className="flex items-center gap-2 text-slate-300">
                <span>Z-Index（素体=0）：</span>
                <input
                  type="number"
                  value={currentTransform.zIndex}
                  onChange={(e) =>
                    updateSocketTransform(selectedSocket, { zIndex: Number(e.target.value) || 0 })
                  }
                  className="w-16 rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 font-mono text-xs text-slate-100"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
