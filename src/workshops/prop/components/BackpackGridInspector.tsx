import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Contrast, Swords } from 'lucide-react'
import {
  getRetinaPhysicalCssSize,
  ICON_RARITY_FRAMES,
  renderEquipmentIconDataUrl,
  type IconRarityFrame,
} from '@/lib/iconExport'
import { cn } from '@/lib/utils'
import {
  clampDevicePixelRatio,
  PROP_RARITY_LABELS_ZH,
  resolveRetinaSlotBitmapSize,
  type UnifiedIconEntry,
} from '../propHelpers'

export interface BackpackGridInspectorProps {
  unifiedIcons: readonly UnifiedIconEntry[]
  iconFillRatio?: number
  activePropId?: string | null
  onSelectPropId?: (propId: string) => void
}

type SourceFilter = 'all' | 'prop' | 'modular_part' | 'scene_prop'

/**
 * Step 2A: RPG Backpack Grid + 1-6 Combat Skill Hotbar + Pure-Black Silhouette Blind Test.
 * Strictly follows L-013 Retina rules:
 * - Every `32 / 48 / 64px` RPG slot bitmap is rendered at `resolveRetinaSlotBitmapSize(gridSlotPx, dpr)`
 *   (`slotCss * dpr`) via progressive halving downsampling (`renderEquipmentIconDataUrl`).
 * - Focused inspection card renders its `64px` CSS slot at `resolveRetinaSlotBitmapSize(64, dpr)` (128px @ 2×)
 *   plus exact 1:1 physical `128 / 64 / 32px` tiles via `getRetinaPhysicalCssSize(px, dpr)`.
 */
export function BackpackGridInspector({
  unifiedIcons,
  iconFillRatio,
  activePropId = null,
  onSelectPropId,
}: BackpackGridInspectorProps) {
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [gridSlotPx, setGridSlotPx] = useState<32 | 48 | 64>(64)
  const [silhouetteTest, setSilhouetteTest] = useState(false)
  const [gridRarityMode, setGridRarityMode] = useState<IconRarityFrame | 'per_item'>('per_item')
  const [simulateCooldown, setSimulateCooldown] = useState(false)
  const [selectedInspectUid, setSelectedInspectUid] = useState<string | null>(null)
  const [dpr, setDpr] = useState<number>(() =>
    typeof window !== 'undefined' ? clampDevicePixelRatio(window.devicePixelRatio || 1) : 1
  )

  const [renderedGridUrls, setRenderedGridUrls] = useState<Record<string, string>>({})
  const [focusedPreviews, setFocusedPreviews] = useState<{
    slot64Hd: string | null
    s128: string | null
    s64: string | null
    s32: string | null
  }>({ slot64Hd: null, s128: null, s64: null, s32: null })

  useEffect(() => {
    const onResize = () =>
      setDpr(typeof window !== 'undefined' ? clampDevicePixelRatio(window.devicePixelRatio || 1) : 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const filteredIcons = useMemo(() => {
    if (sourceFilter === 'all') return unifiedIcons
    if (sourceFilter === 'prop') {
      return unifiedIcons.filter(
        (i) => i.source === 'prop_workshop' || i.source === 'prop_variant'
      )
    }
    return unifiedIcons.filter((i) => i.source === sourceFilter)
  }, [unifiedIcons, sourceFilter])

  // Prefer active prop on initial entry
  useEffect(() => {
    if (selectedInspectUid && filteredIcons.some((i) => i.uid === selectedInspectUid)) return
    if (activePropId) {
      const matched = filteredIcons.find((i) => i.propId === activePropId)
      if (matched) {
        setSelectedInspectUid(matched.uid)
        return
      }
    }
    setSelectedInspectUid(filteredIcons[0]?.uid ?? null)
  }, [filteredIcons, selectedInspectUid, activePropId])

  const inspectedItem = useMemo(
    () => filteredIcons.find((i) => i.uid === selectedInspectUid) ?? filteredIcons[0] ?? null,
    [filteredIcons, selectedInspectUid]
  )

  const slotBitmapSize = resolveRetinaSlotBitmapSize(gridSlotPx, dpr)
  const focusSlotBitmapSize = resolveRetinaSlotBitmapSize(64, dpr)

  // Render crisp Retina-calibrated grid thumbnails (slotCss * dpr via progressive halving)
  useEffect(() => {
    if (filteredIcons.length === 0) {
      setRenderedGridUrls({})
      return
    }
    let cancelled = false
    void Promise.all(
      filteredIcons.slice(0, 36).map(async (item) => {
        try {
          const rarity: IconRarityFrame =
            gridRarityMode === 'per_item' ? item.rarity : gridRarityMode
          const url = await renderEquipmentIconDataUrl({
            imageUrl: item.imageUrl,
            size: slotBitmapSize,
            rarity,
            pixelCrisp: item.pixelCrisp,
            fillRatio: iconFillRatio,
            fullBleed: item.fullBleed,
            silhouetteMode: silhouetteTest,
          })
          return [item.uid, url] as const
        } catch {
          return null
        }
      })
    ).then((pairs) => {
      if (cancelled) return
      const next: Record<string, string> = {}
      for (const pair of pairs) {
        if (pair) next[pair[0]] = pair[1]
      }
      setRenderedGridUrls(next)
    })
    return () => {
      cancelled = true
    }
  }, [filteredIcons, slotBitmapSize, gridRarityMode, silhouetteTest, iconFillRatio])

  // Render crisp Retina focused card previews (64px simulated slot @ slotCss*dpr + 1:1 128/64/32px)
  useEffect(() => {
    if (!inspectedItem?.imageUrl) {
      setFocusedPreviews({ slot64Hd: null, s128: null, s64: null, s32: null })
      return
    }
    let cancelled = false
    const rarity: IconRarityFrame =
      gridRarityMode === 'per_item' ? inspectedItem.rarity : gridRarityMode
    const base = {
      imageUrl: inspectedItem.imageUrl,
      rarity,
      pixelCrisp: inspectedItem.pixelCrisp,
      fillRatio: iconFillRatio,
      fullBleed: inspectedItem.fullBleed,
      silhouetteMode: silhouetteTest,
    }
    void Promise.all([
      renderEquipmentIconDataUrl({ ...base, size: focusSlotBitmapSize }),
      renderEquipmentIconDataUrl({ ...base, size: 128 }),
      renderEquipmentIconDataUrl({ ...base, size: 64 }),
      renderEquipmentIconDataUrl({ ...base, size: 32 }),
    ])
      .then(([slot64Hd, s128, s64, s32]) => {
        if (!cancelled) setFocusedPreviews({ slot64Hd, s128, s64, s32 })
      })
      .catch(() => {
        if (!cancelled) setFocusedPreviews({ slot64Hd: null, s128: null, s64: null, s32: null })
      })
    return () => {
      cancelled = true
    }
  }, [inspectedItem, focusSlotBitmapSize, gridRarityMode, silhouetteTest, iconFillRatio])

  const skillHotbarEntries = useMemo(() => {
    const skills = filteredIcons.filter((i) => i.category === 'skill_icon')
    const consumables = filteredIcons.filter((i) => i.category === 'inventory_icon')
    const rest = filteredIcons.filter(
      (i) => i.category !== 'skill_icon' && i.category !== 'inventory_icon'
    )
    return [...skills, ...consumables, ...rest].slice(0, 6)
  }, [filteredIcons])

  const css128 = getRetinaPhysicalCssSize(128, dpr)
  const css64 = getRetinaPhysicalCssSize(64, dpr)
  const css32 = getRetinaPhysicalCssSize(32, dpr)

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-4 @[860px]:grid-cols-12">
        {/* Left 8 cols: RPG Inventory Grid + 1-6 Skill Hotbar */}
        <section className="min-w-0 space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-8">
        {/* QA Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800/80 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={silhouetteTest}
              onClick={() => setSilhouetteTest((v) => !v)}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors',
                silhouetteTest
                  ? 'border-amber-400 bg-amber-400 text-slate-950'
                  : 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-amber-400/60'
              )}
            >
              <Contrast className="size-3.5" aria-hidden="true" />
              <span>{silhouetteTest ? '纯黑剪影盲测：开启中' : '开启纯黑剪影盲测'}</span>
            </button>

            <div className="inline-flex items-center gap-0.5 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 font-mono text-[11px]">
              {([32, 48, 64] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  aria-pressed={gridSlotPx === sz}
                  onClick={() => setGridSlotPx(sz)}
                  className={cn(
                    'cursor-pointer rounded px-2 py-1 transition-colors',
                    gridSlotPx === sz
                      ? 'bg-rose-500/20 text-rose-100'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  {sz}px
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
              {(
                [
                  { id: 'all', label: '全部来源' },
                  { id: 'prop', label: '道具工坊' },
                  { id: 'modular_part', label: '装备件' },
                  { id: 'scene_prop', label: '场景物件' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={sourceFilter === f.id}
                  onClick={() => setSourceFilter(f.id)}
                  className={cn(
                    'cursor-pointer rounded px-1.5 py-0.5 transition-colors',
                    sourceFilter === f.id
                      ? 'bg-rose-500/20 text-rose-100'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <select
              aria-label="统一稀有度边框测试"
              value={gridRarityMode}
              onChange={(e) => setGridRarityMode(e.target.value as IconRarityFrame | 'per_item')}
              className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200"
            >
              <option value="per_item">按各自稀有度框</option>
              {ICON_RARITY_FRAMES.map((rf) => (
                <option key={rf.id} value={rf.id}>
                  统一：{rf.label}
                </option>
              ))}
            </select>

            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={simulateCooldown}
                onChange={(e) => setSimulateCooldown(e.target.checked)}
                className="accent-rose-400"
              />
              <span>冷却暗罩</span>
            </label>
          </div>
        </div>

        {/* RPG Backpack Grid */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-white">
              RPG 背包格实寸模拟（共 {filteredIcons.length} 件 · 位图 {slotBitmapSize}px@{dpr}×）
            </span>
            <span className="text-[11px] text-slate-400">
              {silhouetteTest
                ? '标准：遮住颜色后仍能 1 秒叫出物品名且无剪影撞型'
                : '点击任意格子在右侧聚焦查看 Retina 1:1 实寸'}
            </span>
          </div>

          <div className="pf-contain-widget rounded-xl border border-slate-800 bg-[#090C12] p-4">
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: Math.max(15, Math.min(36, filteredIcons.length)) }).map(
                (_, idx) => {
                  const item = filteredIcons[idx] || null
                  const rendered = item ? renderedGridUrls[item.uid] : null
                  const selected = Boolean(item && inspectedItem?.uid === item.uid)
                  return (
                    <button
                      key={item ? item.uid : `empty-${idx}`}
                      type="button"
                      disabled={!item}
                      onClick={() => item && setSelectedInspectUid(item.uid)}
                      title={item ? `${item.name}（${item.sourceLabel}）` : '空背包格'}
                      style={{ width: gridSlotPx + 10, height: gridSlotPx + 10 }}
                      className={cn(
                        'relative flex shrink-0 items-center justify-center rounded-lg border transition-colors',
                        item
                          ? selected
                            ? 'cursor-pointer border-rose-400 bg-slate-900 ring-1 ring-rose-400/45'
                            : 'cursor-pointer border-slate-800 bg-[#111622] hover:border-slate-600'
                          : 'cursor-default border-slate-800/60 bg-[#0D111A]/60'
                      )}
                    >
                      {item && (
                        <img
                          src={rendered || item.imageUrl}
                          alt={item.name}
                          width={gridSlotPx}
                          height={gridSlotPx}
                          style={{ width: gridSlotPx, height: gridSlotPx }}
                          className={item.pixelCrisp ? 'pixel-crisp' : ''}
                        />
                      )}
                      {item && item.category === 'inventory_icon' && !silhouetteTest && (
                        <span className="pointer-events-none absolute right-1 bottom-0.5 rounded bg-slate-950/80 px-1 font-mono text-[9px] font-bold text-slate-100 tabular-nums">
                          {idx === 0 ? 'x12' : idx === 1 ? 'x3' : '1'}
                        </span>
                      )}
                    </button>
                  )
                }
              )}
            </div>
          </div>
        </div>

        {/* Combat Skill & Quick-Item Action Bar (1-6) */}
        <div className="space-y-2 border-t border-slate-800/80 pt-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <Swords className="size-3.5 text-amber-300" aria-hidden="true" />
            <span>战斗技能栏 1–6 实战辨识模拟</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-[#090C12] p-3">
            {Array.from({ length: 6 }).map((_, slotIdx) => {
              const entry = skillHotbarEntries[slotIdx] || null
              const rendered = entry ? renderedGridUrls[entry.uid] : null
              const isOnCd = simulateCooldown && slotIdx % 2 === 1 && Boolean(entry)
              return (
                <div
                  key={slotIdx}
                  style={{ width: gridSlotPx + 12, height: gridSlotPx + 12 }}
                  className="relative flex items-center justify-center overflow-hidden rounded-lg border border-slate-700/80 bg-[#111622]"
                >
                  {entry && (
                    <img
                      src={rendered || entry.imageUrl}
                      alt={entry.name}
                      width={gridSlotPx}
                      height={gridSlotPx}
                      style={{ width: gridSlotPx, height: gridSlotPx }}
                      className={cn(
                        entry.pixelCrisp && 'pixel-crisp',
                        isOnCd && 'brightness-45 saturate-50'
                      )}
                    />
                  )}
                  <span className="pointer-events-none absolute top-0.5 left-1 font-mono text-[9px] font-bold text-slate-200 drop-shadow">
                    {slotIdx + 1}
                  </span>
                  {isOnCd && (
                    <span className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-xs font-bold text-white drop-shadow">
                      3.2
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* Right 4 cols: Focused Retina Card & AAA Readability Checklist */}
      <section className="min-w-0 space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-white">当前聚焦图标体检</h2>
          {inspectedItem?.propId && onSelectPropId && inspectedItem.propId !== activePropId && (
            <button
              type="button"
              onClick={() => onSelectPropId(inspectedItem.propId!)}
              className="inline-flex cursor-pointer items-center gap-0.5 text-[10px] font-medium text-cyan-300 hover:text-cyan-100"
            >
              <span>切到该道具</span>
              <ArrowUpRight className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>

        {inspectedItem ? (
          <div className="space-y-3">
            {/* Simulated 64px RPG focus slot (backed by slotCss * dpr HD bitmap, L-013) */}
            <div className="flex items-center gap-3 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
              <div
                className="flex shrink-0 items-center justify-center rounded border border-slate-700 p-0.5 pixel-checker-sm"
                title={`聚焦 64×64 CSS 槽位 · 实际位图 ${focusSlotBitmapSize}×${focusSlotBitmapSize}px`}
              >
                <img
                  src={focusedPreviews.slot64Hd || inspectedItem.imageUrl}
                  alt={inspectedItem.name}
                  width={64}
                  height={64}
                  style={{ width: 64, height: 64 }}
                  className={inspectedItem.pixelCrisp ? 'pixel-crisp' : ''}
                />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="truncate text-xs font-semibold text-white">
                  {inspectedItem.name}
                </div>
                <div className="flex flex-wrap gap-1 text-[10px]">
                  <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-200">
                    {inspectedItem.sourceLabel}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                    {PROP_RARITY_LABELS_ZH[inspectedItem.rarity]}
                  </span>
                </div>
              </div>
            </div>

            {/* 1:1 Physical Pixel Strip (128 / 64 / 32px) */}
            <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
              <div className="text-[10px] font-medium text-slate-300">
                1:1 真实物理实寸检视（{dpr}× 高分屏校准）
              </div>
              <div className="flex flex-wrap items-end gap-3.5">
                {(
                  [
                    { key: 's128', label: '128px', css: css128 },
                    { key: 's64', label: '64px', css: css64 },
                    { key: 's32', label: '32px', css: css32 },
                  ] as const
                ).map((tile) => (
                  <div key={tile.key} className="flex flex-col items-center gap-1">
                    {focusedPreviews[tile.key] && (
                      <img
                        src={focusedPreviews[tile.key]!}
                        alt={`${inspectedItem.name} ${tile.label}`}
                        width={tile.css}
                        height={tile.css}
                        style={{ width: tile.css, height: tile.css }}
                        className={cn(
                          'rounded border border-slate-800',
                          inspectedItem.pixelCrisp && 'pixel-crisp'
                        )}
                      />
                    )}
                    <span className="font-mono text-[9px] text-slate-400 tabular-nums">
                      {tile.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 rounded-lg border border-slate-800 bg-[#0D111A] p-3 text-[11px] leading-relaxed text-slate-300">
              <div className="font-semibold text-slate-100">AAA 小图验收 3 条铁律：</div>
              <p>1. 切到「纯黑剪影盲测 + 32px」，依然能凭外形一眼叫出名字且不与其他格子撞型。</p>
              <p>2. 开启「冷却暗罩」后，核心亮部图形仍保持清晰明暗层次。</p>
              <p>3. 体模装备图标与道具/技能图标同屏摆放时，左上主光与轮廓粗细统一。</p>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-4 text-xs text-slate-500">
            暂无可检验的图标资产。
          </div>
        )}
      </section>
      </div>
    </div>
  )
}
