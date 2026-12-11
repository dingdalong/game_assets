import { useCallback, useEffect, useMemo, useState } from 'react'
import { Film, Layers } from 'lucide-react'
import type {
  PropIconAsset,
  SyncExportConfig,
  SyncExportFilePayload,
  SyncExportResult,
} from '@shared/types'
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'
import {
  computeIconAtlasLayout,
  ICON_RARITY_FRAMES,
  renderEquipmentIconCanvas,
  type IconExportSize,
  type IconPackExportItem,
  type IconRarityFrame,
} from '@/lib/iconExport'
import { cn } from '@/lib/utils'
import {
  buildGodot4IconAtlasTresFiles,
  buildPropBatchAtlasExportFiles,
  packFilesToZipBlob,
  PROP_EXPORT_SIZES,
  triggerBlobDownload,
  type UnifiedIconEntry,
} from '../propHelpers'

export interface ExportStepProps {
  unifiedIcons: readonly UnifiedIconEntry[]
  vfxSheets: readonly PropIconAsset[]
  demoMode: boolean
  onSyncBatchFiles: (
    files: SyncExportFilePayload[],
    config: SyncExportConfig,
    subfolderSlug: string
  ) => Promise<SyncExportResult | null>
  onMarkExported?: () => void
}

/**
 * Step 3 (`export` — 图集与导出，independent batch step per plan1.md L77):
 * - Batch-select across Prop Workshop items/variants, Modular Equipment Parts, Scene Extracted Objects,
 *   and VFX Sprite Sheets.
 * - Multi-size export (`32 / 64 / 128 / 256 / 1024px`), rarity frame strategy, unified Sprite Atlas
 *   (`icons_atlas_*.png` + TexturePacker/Godot/Unity JSON + Godot 4 `AtlasTexture` `.tres`),
 *   ZIP download, and unified single-path `syncExport` via shared `<ExportPanel>`.
 */
export function ExportStep({
  unifiedIcons,
  vfxSheets,
  demoMode,
  onSyncBatchFiles,
  onMarkExported,
}: ExportStepProps) {
  const [selectedIconUids, setSelectedIconUids] = useState<Record<string, boolean>>({})
  const [selectedVfxIds, setSelectedVfxIds] = useState<Record<string, boolean>>({})
  const [sourceFilter, setSourceFilter] = useState<'all' | 'prop' | 'modular_part' | 'scene_prop'>('all')
  const [exportSizes, setExportSizes] = useState<IconExportSize[]>([32, 64, 128])
  const [rarityMode, setRarityMode] = useState<IconRarityFrame | 'per_item'>('per_item')
  const [includeAtlas, setIncludeAtlas] = useState(true)
  const [includeGodotTres, setIncludeGodotTres] = useState(true)

  // Default select all icons & VFX sheets on first visit
  useEffect(() => {
    setSelectedIconUids((prev) => {
      if (Object.keys(prev).length > 0 || unifiedIcons.length === 0) return prev
      const next: Record<string, boolean> = {}
      for (const item of unifiedIcons) next[item.uid] = true
      return next
    })
  }, [unifiedIcons])

  useEffect(() => {
    setSelectedVfxIds((prev) => {
      if (Object.keys(prev).length > 0 || vfxSheets.length === 0) return prev
      const next: Record<string, boolean> = {}
      for (const v of vfxSheets) next[v.id] = true
      return next
    })
  }, [vfxSheets])

  const visibleIcons = useMemo(() => {
    if (sourceFilter === 'all') return unifiedIcons
    if (sourceFilter === 'prop') {
      return unifiedIcons.filter(
        (i) => i.source === 'prop_workshop' || i.source === 'prop_variant'
      )
    }
    return unifiedIcons.filter((i) => i.source === sourceFilter)
  }, [unifiedIcons, sourceFilter])

  const selectedExportItems: IconPackExportItem[] = useMemo(
    () =>
      unifiedIcons
        .filter((item) => selectedIconUids[item.uid])
        .map((item) => ({
          id: item.exportId,
          name: item.name,
          category: item.category,
          imageUrl: item.imageUrl,
          rarity: item.rarity,
          fullBleed: item.fullBleed,
          pixelCrisp: item.pixelCrisp,
        })),
    [unifiedIcons, selectedIconUids]
  )

  const selectedVfxList = useMemo(
    () => vfxSheets.filter((v) => v.imageUrl && selectedVfxIds[v.id]),
    [vfxSheets, selectedVfxIds]
  )

  const totalSelectedCount = selectedExportItems.length + selectedVfxList.length

  const primaryAtlasSize: IconExportSize = useMemo(() => {
    if (exportSizes.includes(64)) return 64
    const packable = exportSizes.filter((s) => s <= 256)
    return packable[packable.length - 1] ?? 64
  }, [exportSizes])

  const previewAtlasLayout = useMemo(
    () =>
      computeIconAtlasLayout(
        selectedExportItems.map((i) => i.id),
        Math.min(256, primaryAtlasSize),
        2
      ),
    [selectedExportItems, primaryAtlasSize]
  )

  const toggleExportSize = (sz: IconExportSize) => {
    setExportSizes((prev) =>
      prev.includes(sz)
        ? prev.length > 1
          ? prev.filter((s) => s !== sz)
          : prev
        : [...prev, sz].sort((a, b) => a - b)
    )
  }

  const buildCurrentBatchFiles = useCallback(async (): Promise<SyncExportFilePayload[]> => {
    return buildPropBatchAtlasExportFiles({
      items: selectedExportItems,
      vfxSheets: selectedVfxList,
      sizes: exportSizes,
      overrideRarity: rarityMode,
      includeAtlas,
      includeGodotTres,
    })
  }, [selectedExportItems, selectedVfxList, exportSizes, rarityMode, includeAtlas, includeGodotTres])

  const primaryAction = useMemo<ExportActionItem>(
    () => ({
      id: 'prop-batch-zip',
      label: `下载统一图集与图标包 (.ZIP · ${totalSelectedCount} 项)`,
      description: `含 ${exportSizes.join('/')}px PNG${includeAtlas ? ' + 合并图集 PNG/JSON' : ''}${includeGodotTres ? ' + Godot 4 .tres' : ''}${selectedVfxList.length > 0 ? ` + ${selectedVfxList.length} 套 VFX` : ''}`,
      icon: 'zip',
      disabled: totalSelectedCount === 0,
      disabledReason: totalSelectedCount === 0 ? '请先在左侧勾选至少 1 件要导出的资产' : undefined,
      onExport: async () => {
        const files = await buildCurrentBatchFiles()
        if (files.length === 0) return
        const blob = await packFilesToZipBlob(files)
        triggerBlobDownload(blob, `pixelforge_props_atlas_${totalSelectedCount}items.zip`)
        onMarkExported?.()
      },
    }),
    [
      totalSelectedCount,
      exportSizes,
      includeAtlas,
      includeGodotTres,
      selectedVfxList.length,
      buildCurrentBatchFiles,
      onMarkExported,
    ]
  )

  const secondaryActions = useMemo<ExportActionItem[]>(() => {
    const disabledIcons = selectedExportItems.length === 0
    return [
      {
        id: 'atlas-png-only',
        label: `合并图集 PNG`,
        description: `${primaryAtlasSize}px · ${previewAtlasLayout.cols}×${previewAtlasLayout.rows} 格`,
        icon: 'png',
        badge: `${primaryAtlasSize}px`,
        disabled: disabledIcons,
        disabledReason: disabledIcons ? '请至少勾选 1 件图标资产' : undefined,
        onExport: async () => {
          const layout = computeIconAtlasLayout(
            selectedExportItems.map((i) => i.id),
            primaryAtlasSize,
            2
          )
          const atlasCanvas = document.createElement('canvas')
          atlasCanvas.width = layout.sheetWidth
          atlasCanvas.height = layout.sheetHeight
          const ctx = atlasCanvas.getContext('2d')!
          ctx.imageSmoothingEnabled = false
          for (const item of selectedExportItems) {
            const r: IconRarityFrame =
              rarityMode === 'per_item' ? item.rarity || 'none' : rarityMode
            const c = await renderEquipmentIconCanvas({
              imageUrl: item.imageUrl,
              size: primaryAtlasSize,
              rarity: r,
              pixelCrisp: item.pixelCrisp,
              fullBleed: item.fullBleed,
            })
            const rect = layout.frames[item.id].frame
            ctx.drawImage(c, rect.x, rect.y, rect.w, rect.h)
          }
          const blob = await new Promise<Blob | null>((resolve) =>
            atlasCanvas.toBlob((b) => resolve(b), 'image/png')
          )
          if (blob) {
            triggerBlobDownload(blob, `icons_atlas_${primaryAtlasSize}px.png`)
            onMarkExported?.()
          }
        },
      },
      {
        id: 'atlas-json-only',
        label: '图集坐标清单',
        description: 'TexturePacker / Godot / Unity',
        icon: 'json',
        badge: 'JSON',
        disabled: disabledIcons,
        disabledReason: disabledIcons ? '请至少勾选 1 件图标资产' : undefined,
        onExport: () => {
          const json = {
            frames: previewAtlasLayout.frames,
            meta: {
              app: 'PixelForge Studio',
              image: `icons_atlas_${primaryAtlasSize}px.png`,
              format: 'RGBA8888',
              size: { w: previewAtlasLayout.sheetWidth, h: previewAtlasLayout.sheetHeight },
              scale: '1',
            },
          }
          triggerBlobDownload(
            new Blob([`${JSON.stringify(json, null, 2)}\n`], { type: 'application/json;charset=utf-8' }),
            `icons_atlas_${primaryAtlasSize}px.json`
          )
          onMarkExported?.()
        },
      },
      {
        id: 'godot-tres-pack',
        label: 'Godot 4 AtlasTexture',
        description: `${selectedExportItems.length} 份切片 .tres 资源包`,
        icon: 'godot',
        badge: '.tres',
        disabled: disabledIcons,
        disabledReason: disabledIcons ? '请至少勾选 1 件图标资产' : undefined,
        onExport: async () => {
          const tresFiles = buildGodot4IconAtlasTresFiles(
            `icons_atlas_${primaryAtlasSize}px.png`,
            previewAtlasLayout,
            primaryAtlasSize
          )
          const blob = await packFilesToZipBlob(tresFiles)
          triggerBlobDownload(blob, `icons_atlas_${primaryAtlasSize}px_godot_tres.zip`)
          onMarkExported?.()
        },
      },
    ]
  }, [selectedExportItems, primaryAtlasSize, previewAtlasLayout, rarityMode, onMarkExported])

  return (
    <div className="@container p-4">
      <div className="grid grid-cols-1 gap-4 @[860px]:grid-cols-12">
        {/* Left 7 cols: Batch Asset Selection Matrix */}
        <section className="@container min-w-0 space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="size-4 text-rose-300" aria-hidden="true" />
            <h1 className="text-sm font-semibold text-white">
              批量勾选打包资产（图标 {selectedExportItems.length}/{unifiedIcons.length}
              {vfxSheets.length > 0 ? ` · VFX ${selectedVfxList.length}/${vfxSheets.length}` : ''}）
            </h1>
          </div>

          <div className="flex flex-wrap gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => {
                const nextIcons: Record<string, boolean> = {}
                for (const item of unifiedIcons) nextIcons[item.uid] = true
                const nextVfx: Record<string, boolean> = {}
                for (const v of vfxSheets) nextVfx[v.id] = true
                setSelectedIconUids(nextIcons)
                setSelectedVfxIds(nextVfx)
              }}
              className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-slate-200 hover:border-rose-400/50"
            >
              全选
            </button>
            <button
              type="button"
              onClick={() => {
                const next: Record<string, boolean> = {}
                for (const item of unifiedIcons) {
                  next[item.uid] =
                    item.source === 'prop_workshop' || item.source === 'prop_variant'
                }
                setSelectedIconUids(next)
              }}
              className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-slate-300 hover:border-rose-400/50"
            >
              仅道具工坊
            </button>
            <button
              type="button"
              onClick={() => {
                const next: Record<string, boolean> = {}
                for (const item of unifiedIcons) {
                  next[item.uid] = item.source !== 'prop_variant'
                }
                setSelectedIconUids(next)
              }}
              className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-slate-300 hover:border-rose-400/50"
            >
              仅主图
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedIconUids({})
                setSelectedVfxIds({})
              }}
              className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-0.5 text-slate-400 hover:text-slate-200"
            >
              清空
            </button>
          </div>
        </div>

        {/* Source Filter */}
        <div className="flex flex-wrap gap-1 text-[10px]">
          {(
            [
              { id: 'all', label: `全部图标 (${unifiedIcons.length})` },
              {
                id: 'prop',
                label: `道具与变体 (${unifiedIcons.filter((i) => i.source === 'prop_workshop' || i.source === 'prop_variant').length})`,
              },
              {
                id: 'modular_part',
                label: `装备拆件 (${unifiedIcons.filter((i) => i.source === 'modular_part').length})`,
              },
              {
                id: 'scene_prop',
                label: `场景物件 (${unifiedIcons.filter((i) => i.source === 'scene_prop').length})`,
              },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={sourceFilter === f.id}
              onClick={() => setSourceFilter(f.id)}
              className={cn(
                'cursor-pointer rounded border px-2 py-0.5 transition-colors',
                sourceFilter === f.id
                  ? 'border-rose-400/60 bg-rose-500/18 text-rose-100'
                  : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Icon Selection Grid */}
        {visibleIcons.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-8 text-center text-xs text-slate-500">
            当前筛选下暂无图标资产。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 @[420px]:grid-cols-2 @[640px]:grid-cols-3">
            {visibleIcons.map((item) => {
              const checked = Boolean(selectedIconUids[item.uid])
              return (
                <label
                  key={item.uid}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-lg border p-2 transition-colors',
                    checked
                      ? 'border-rose-400/70 bg-rose-500/12'
                      : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setSelectedIconUids((prev) => ({
                        ...prev,
                        [item.uid]: e.target.checked,
                      }))
                    }
                    className="shrink-0 accent-rose-400"
                  />
                  <img
                    src={item.imageUrl}
                    alt={item.name}
                    loading="lazy"
                    className={cn(
                      'size-9 shrink-0 rounded border border-slate-800 object-contain pixel-checker-sm',
                      item.pixelCrisp && 'pixel-crisp'
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[11px] font-semibold text-slate-100">
                      {item.name}
                    </div>
                    <div className="truncate text-[9px] text-slate-400">{item.sourceLabel}</div>
                  </div>
                </label>
              )
            })}
          </div>
        )}

        {/* Optional VFX Sprite Sheets Batch Inclusion */}
        {vfxSheets.length > 0 && (
          <div className="space-y-2 border-t border-slate-800/80 pt-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
              <Film className="size-3.5" aria-hidden="true" />
              <span>同时打包 VFX 特效序列帧（PNG + Godot SpriteFrames .tres）</span>
            </div>
            <div className="grid grid-cols-1 gap-2 @[520px]:grid-cols-2">
              {vfxSheets.map((vfx) => {
                const checked = Boolean(selectedVfxIds[vfx.id])
                return (
                  <label
                    key={vfx.id}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-lg border p-2 transition-colors',
                      checked
                        ? 'border-cyan-400/65 bg-cyan-500/12'
                        : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setSelectedVfxIds((prev) => ({
                          ...prev,
                          [vfx.id]: e.target.checked,
                        }))
                      }
                      className="shrink-0 accent-cyan-400"
                    />
                    {vfx.imageUrl && (
                      <img
                        src={vfx.imageUrl}
                        alt={vfx.name}
                        className="h-8 w-16 shrink-0 rounded border border-slate-800 object-contain pixel-checker-sm"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] font-semibold text-slate-100">
                        {vfx.name}
                      </div>
                      <div className="font-mono text-[9px] text-slate-400 tabular-nums">
                        {vfx.frameCount || 6} 帧 · {vfx.fps || 10} FPS
                      </div>
                    </div>
                  </label>
                )
              })}
            </div>
          </div>
        )}
      </section>

      {/* Right 5 cols: Batch Atlas Specs & Unified ExportPanel */}
      <section className="min-w-0 space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-5">
        <div className="space-y-3">
          <h2 className="text-sm font-semibold text-white">统一图集打包规格（本地 $0）</h2>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-slate-300">输出分辨率（可多选分目录打包）</div>
            <div className="flex flex-wrap gap-1.5">
              {PROP_EXPORT_SIZES.map((sz) => {
                const active = exportSizes.includes(sz)
                return (
                  <button
                    key={sz}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleExportSize(sz)}
                    className={cn(
                      'cursor-pointer rounded-md border px-2.5 py-1 font-mono text-xs font-semibold transition-colors',
                      active
                        ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    )}
                  >
                    {sz}px
                  </button>
                )
              })}
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="pf-batch-rarity" className="text-xs font-medium text-slate-300">
              导出稀有度框策略
            </label>
            <select
              id="pf-batch-rarity"
              value={rarityMode}
              onChange={(e) => setRarityMode(e.target.value as IconRarityFrame | 'per_item')}
              className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="per_item">按各图标默认稀有度框（1024px 始终保留透明原图）</option>
              <option value="none">全部纯透明底（供引擎运行时叠框 · 推荐）</option>
              {ICON_RARITY_FRAMES.filter((f) => f.id !== 'none').map((rf) => (
                <option key={rf.id} value={rf.id}>
                  统一烘焙：{rf.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5 text-xs text-slate-300">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={includeAtlas}
                onChange={(e) => setIncludeAtlas(e.target.checked)}
                className="accent-rose-400"
              />
              <span>合并统一精灵图集（Atlas PNG + TexturePacker/Unity JSON）</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={includeGodotTres}
                onChange={(e) => setIncludeGodotTres(e.target.checked)}
                className="accent-cyan-400"
              />
              <span>生成 Godot 4 切片资源（AtlasTexture / SpriteFrames `.tres`）</span>
            </label>
          </div>

          {includeAtlas && selectedExportItems.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 font-mono text-[11px] text-slate-300 tabular-nums">
              图集排布预估（{primaryAtlasSize}px）：{previewAtlasLayout.cols}×
              {previewAtlasLayout.rows} 格 · {previewAtlasLayout.sheetWidth}×
              {previewAtlasLayout.sheetHeight}px（2px 防渗色间距）
            </div>
          )}
        </div>

        <div className="border-t border-slate-800/80 pt-3">
          <ExportPanel
            primaryAction={primaryAction}
            actions={secondaryActions}
            actionsTitle="单项图集与引擎文件"
            hideSyncPresetSelector
            subfolderSlug="props_icons_atlas"
            syncDisabled={demoMode || totalSelectedCount === 0}
            syncDisabledReason={
              demoMode
                ? '演示模式不可写入本地磁盘'
                : totalSelectedCount === 0
                  ? '请先勾选至少 1 件资产'
                  : undefined
            }
            onSyncToDisk={async (config) => {
              const files = await buildCurrentBatchFiles()
              if (files.length === 0) return null
              const res = await onSyncBatchFiles(files, config, 'props_icons_atlas')
              onMarkExported?.()
              return res
            }}
          />
        </div>
      </section>
      </div>
    </div>
  )
}
