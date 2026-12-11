import { useEffect, useMemo, useState } from 'react'
import { Archive, Code2 } from 'lucide-react'
import {
  UI_CATEGORY_META,
  type SyncExportConfig,
  type SyncExportResult,
  type UiAsset,
  type UiAssetCategory,
} from '@shared/types'
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'
import {
  buildGodot4StyleBoxTextureTres,
  buildUnityNineSliceManifest,
  resolvePixelNineSliceMargins,
} from '@/lib/uiExport'
import {
  buildUiKitCssVariables,
  buildUiKitExportFiles,
  buildUnitySpriteMeta,
  exportUiKitZipBlob,
  triggerBlobDownload,
} from '../uiHelpers'

export interface ExportStepProps {
  uiAssets: readonly UiAsset[]
  selectedAsset: UiAsset | null
  demoMode: boolean
  onSyncBatchExport: (params: {
    assets: UiAsset[]
    maxDim: 256 | 512 | 1024
    includeButtonStates: boolean
    includeUnityMeta: boolean
    includeCssVariables: boolean
    config: SyncExportConfig
  }) => Promise<SyncExportResult | null | void>
}

export function ExportStep({
  uiAssets,
  selectedAsset,
  demoMode,
  onSyncBatchExport,
}: ExportStepProps) {
  const readyAssets = useMemo(() => uiAssets.filter((a) => Boolean(a.imageUrl)), [uiAssets])
  const [categoryFilter, setCategoryFilter] = useState<UiAssetCategory | 'all'>('all')
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({})
  const [exportMaxDim, setExportMaxDim] = useState<256 | 512 | 1024>(512)
  const [includeButtonStates, setIncludeButtonStates] = useState(true)
  const [includeUnityMeta, setIncludeUnityMeta] = useState(true)
  const [includeCssVariables, setIncludeCssVariables] = useState(true)
  const [codeTab, setCodeTab] = useState<'godot' | 'unity' | 'css'>('godot')

  // Default select all ready UI assets when entering step or when new assets arrive
  useEffect(() => {
    setSelectedIds((prev) => {
      if (Object.keys(prev).length > 0) return prev
      const next: Record<string, boolean> = {}
      for (const a of readyAssets) next[a.id] = true
      return next
    })
  }, [readyAssets])

  const filteredAssets = useMemo(
    () =>
      categoryFilter === 'all'
        ? readyAssets
        : readyAssets.filter((a) => a.category === categoryFilter),
    [readyAssets, categoryFilter]
  )

  const selectedExportAssets = useMemo(
    () => readyAssets.filter((a) => selectedIds[a.id]),
    [readyAssets, selectedIds]
  )

  const sampleAsset = selectedExportAssets[0] ?? selectedAsset ?? readyAssets[0] ?? null

  const codePreview = useMemo(() => {
    if (!sampleAsset) return ''
    const refH =
      sampleAsset.aspectRatio === '4:1'
        ? Math.round(exportMaxDim * 0.25)
        : sampleAsset.aspectRatio === '16:9'
          ? Math.round(exportMaxDim * (9 / 16))
          : sampleAsset.aspectRatio === '4:3'
            ? Math.round(exportMaxDim * 0.75)
            : exportMaxDim
    const pm = resolvePixelNineSliceMargins(exportMaxDim, refH, sampleAsset.sliceMargins)

    if (codeTab === 'godot') {
      return buildGodot4StyleBoxTextureTres({
        textureFilename: `ui/${sampleAsset.id}.png`,
        pixelMargins: pm,
        contentPaddingPx: sampleAsset.category === 'panel' ? 16 : 8,
      })
    }
    if (codeTab === 'unity') {
      return buildUnitySpriteMeta({
        assetId: sampleAsset.id,
        pixelMargins: pm,
        isPixelStyle: sampleAsset.isPixelStyle,
      })
    }
    const list = selectedExportAssets.length > 0 ? selectedExportAssets : [sampleAsset]
    return buildUiKitCssVariables(
      list.map((a) => {
        const h =
          a.aspectRatio === '4:1'
            ? Math.round(exportMaxDim * 0.25)
            : a.aspectRatio === '16:9'
              ? Math.round(exportMaxDim * (9 / 16))
              : a.aspectRatio === '4:3'
                ? Math.round(exportMaxDim * 0.75)
                : exportMaxDim
        return {
          asset: a,
          textureFile: `ui/${a.id}.png`,
          pixelMargins: resolvePixelNineSliceMargins(exportMaxDim, h, a.sliceMargins),
        }
      })
    )
  }, [sampleAsset, selectedExportAssets, exportMaxDim, codeTab])

  const primaryAction = useMemo<ExportActionItem>(
    () => ({
      id: 'ui-kit-batch-zip',
      label: `打包下载整套 UI 套件 (.ZIP · ${selectedExportAssets.length} 项)`,
      description:
        '紧裁切 PNG + 按钮四态 + Godot .tres + Unity .meta & 清单 + SVG 源文件 + CSS 变量',
      icon: 'zip',
      disabled: selectedExportAssets.length === 0,
      disabledReason: selectedExportAssets.length === 0 ? '请先在左侧勾选至少 1 个 UI 组件' : undefined,
      onExport: async () => {
        const blob = await exportUiKitZipBlob({
          assets: selectedExportAssets,
          maxDim: exportMaxDim,
          includeButtonStates,
          includeUnityMeta,
          includeCssVariables,
        })
        triggerBlobDownload(blob, `pixelforge_ui_kit_${selectedExportAssets.length}items.zip`)
      },
    }),
    [
      selectedExportAssets,
      exportMaxDim,
      includeButtonStates,
      includeUnityMeta,
      includeCssVariables,
    ]
  )

  const standaloneActions = useMemo<ExportActionItem[]>(
    () => [
      {
        id: 'ui-kit-css-only',
        label: '整套 CSS 变量表',
        description: 'border-image + 切片像素变量',
        icon: 'file',
        badge: '.css',
        disabled: selectedExportAssets.length === 0,
        onExport: async () => {
          const files = await buildUiKitExportFiles({
            assets: selectedExportAssets,
            maxDim: exportMaxDim,
            includeButtonStates: false,
            includeUnityMeta: false,
            includeCssVariables: true,
          })
          const cssFile = files.find((f) => f.relativePath === 'ui_variables.css')
          const content = cssFile?.content ?? codePreview
          triggerBlobDownload(
            new Blob([content], { type: 'text/css;charset=utf-8' }),
            'pixelforge_ui_variables.css'
          )
        },
      },
      {
        id: 'ui-kit-manifest-json',
        label: 'Unity / Godot 清单',
        description: '9-Slice 边框坐标汇总 JSON',
        icon: 'json',
        badge: '.json',
        disabled: selectedExportAssets.length === 0,
        onExport: () => {
          const manifest = buildUnityNineSliceManifest(
            selectedExportAssets.map((a) => {
              const h =
                a.aspectRatio === '4:1'
                  ? Math.round(exportMaxDim * 0.25)
                  : a.aspectRatio === '16:9'
                    ? Math.round(exportMaxDim * (9 / 16))
                    : a.aspectRatio === '4:3'
                      ? Math.round(exportMaxDim * 0.75)
                      : exportMaxDim
              return {
                id: a.id,
                name: a.name,
                category: a.category,
                textureFile: `ui/${a.id}.png`,
                svgFile: a.svgUrl ? `ui/${a.id}.svg` : undefined,
                width: exportMaxDim,
                height: h,
                pixelMargins: resolvePixelNineSliceMargins(exportMaxDim, h, a.sliceMargins),
              }
            })
          )
          triggerBlobDownload(
            new Blob([`${JSON.stringify(manifest, null, 2)}\n`], {
              type: 'application/json;charset=utf-8',
            }),
            'ui_nine_slice_manifest.json'
          )
        },
      },
    ],
    [selectedExportAssets, exportMaxDim, codePreview]
  )

  return (
    <div className="@container min-w-0 p-4">
      <div className="grid grid-cols-1 gap-4 @[860px]:grid-cols-12">
        {/* Left: Multi-Select UI Kit Picker + Live Engine Code Preview */}
        <section className="@container min-w-0 space-y-3.5 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Archive className="size-4 text-sky-300" aria-hidden="true" />
            <h1 className="text-sm font-semibold text-white">
              批量勾选打包整套 UI 套件（已选 {selectedExportAssets.length}/{readyAssets.length}）
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                const next: Record<string, boolean> = {}
                for (const a of readyAssets) next[a.id] = true
                setSelectedIds(next)
              }}
              className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-slate-200 hover:border-sky-400/50"
            >
              全选
            </button>
            {selectedAsset?.imageUrl && (
              <button
                type="button"
                onClick={() => setSelectedIds({ [selectedAsset.id]: true })}
                className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-slate-200 hover:border-sky-400/50"
              >
                仅当前项
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedIds({})}
              className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-400 hover:text-slate-200"
            >
              清空
            </button>
          </div>
        </div>

        {/* Category Filter Pills */}
        <div className="flex flex-wrap gap-1 text-[11px]">
          {(
            [
              { id: 'all', label: '全部品类' },
              { id: 'panel', label: '面板' },
              { id: 'button', label: '按钮' },
              { id: 'bar_frame', label: '血条' },
              { id: 'slot_frame', label: '方槽' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={categoryFilter === f.id}
              onClick={() => setCategoryFilter(f.id)}
              className={`cursor-pointer rounded-md border px-2 py-0.5 font-medium transition-colors ${
                categoryFilter === f.id
                  ? 'border-sky-400/60 bg-sky-500/18 text-sky-100'
                  : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Asset Multi-Select Grid */}
        {filteredAssets.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-8 text-center text-xs text-slate-500">
            当前筛选下暂无已生成的 UI 组件。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 @[460px]:grid-cols-2">
            {filteredAssets.map((asset) => {
              const checked = Boolean(selectedIds[asset.id])
              return (
                <label
                  key={asset.id}
                  className={`flex min-w-0 cursor-pointer items-center gap-3 rounded-lg border p-2.5 transition-colors ${
                    checked
                      ? 'border-sky-400/70 bg-sky-500/12'
                      : 'border-slate-800 bg-[#0D111A] hover:border-slate-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setSelectedIds((prev) => ({
                        ...prev,
                        [asset.id]: e.target.checked,
                      }))
                    }
                    className="shrink-0 accent-sky-400"
                  />
                  <img
                    src={asset.imageUrl}
                    alt={asset.name}
                    loading="lazy"
                    className={`h-11 w-14 shrink-0 rounded border border-slate-800 object-contain pixel-checker-sm p-0.5 ${
                      asset.isPixelStyle ? 'pixel-crisp' : ''
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-slate-100">
                      {asset.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-slate-400">
                      <span className="shrink-0 whitespace-nowrap">
                        {UI_CATEGORY_META[asset.category].shortLabel}
                      </span>
                      <span className="shrink-0 whitespace-nowrap">
                        L/R {Math.round(asset.sliceMargins.left * 100)}%/
                        {Math.round(asset.sliceMargins.right * 100)}%
                      </span>
                      {asset.svgUrl && (
                        <span className="shrink-0 whitespace-nowrap text-indigo-300">+SVG</span>
                      )}
                    </div>
                  </div>
                </label>
              )
            })}
          </div>
        )}

        {/* Live Engine Config & CSS Preview */}
        {codePreview && (
          <div className="space-y-2 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <Code2 className="size-3.5 text-sky-300" aria-hidden="true" />
                <span>实时引擎代码预览</span>
              </div>
              <div className="inline-flex rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]">
                {(
                  [
                    { id: 'godot', label: 'Godot 4 .tres' },
                    { id: 'unity', label: 'Unity .meta' },
                    { id: 'css', label: 'CSS 变量' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={codeTab === t.id}
                    onClick={() => setCodeTab(t.id)}
                    className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
                      codeTab === t.id
                        ? 'bg-sky-500/20 text-sky-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
            <pre className="studio-scroll max-h-52 overflow-auto rounded-lg border border-slate-800 bg-[#090C12] p-3 font-mono text-[10px] leading-relaxed text-sky-200">
              {codePreview}
            </pre>
          </div>
        )}
      </section>

      {/* Right: Batch Kit Spec + Unified ExportPanel (ZIP + Single-Path syncExport) */}
      <section className="min-w-0 space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-5">
        <h2 className="text-sm font-semibold text-white">整套 UI Kit 导出规格（本地 $0）</h2>

        <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0D111A] p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="shrink-0 whitespace-nowrap font-medium text-slate-300">
              紧裁切最大边长
            </span>
            <div className="flex shrink-0 flex-wrap gap-1">
              {([256, 512, 1024] as const).map((dim) => (
                <button
                  key={dim}
                  type="button"
                  aria-pressed={exportMaxDim === dim}
                  onClick={() => setExportMaxDim(dim)}
                  className={`cursor-pointer rounded-md border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                    exportMaxDim === dim
                      ? 'border-sky-400/70 bg-sky-500/20 text-sky-100'
                      : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {dim}px
                </button>
              ))}
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={includeButtonStates}
              onChange={(e) => setIncludeButtonStates(e.target.checked)}
              className="accent-sky-400"
            />
            <span>自动派生按钮 Hover / Pressed / Disabled 四态 PNG 与 `.tres`</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={includeUnityMeta}
              onChange={(e) => setIncludeUnityMeta(e.target.checked)}
              className="accent-sky-400"
            />
            <span>生成 Unity `TextureImporter` `.png.meta`（预填 `spriteBorder`）</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={includeCssVariables}
              onChange={(e) => setIncludeCssVariables(e.target.checked)}
              className="accent-sky-400"
            />
            <span>包含 `ui_variables.css`（Web / Electron `border-image` 变量表）</span>
          </label>
        </div>

        <ExportPanel
          primaryAction={primaryAction}
          actions={standaloneActions}
          actionsTitle="仅导出配置与样式表"
          hideSyncPresetSelector
          onSyncToDisk={(config) =>
            onSyncBatchExport({
              assets: selectedExportAssets,
              maxDim: exportMaxDim,
              includeButtonStates,
              includeUnityMeta,
              includeCssVariables,
              config,
            })
          }
          subfolderSlug="ui_theme_pack"
          syncDisabled={demoMode || selectedExportAssets.length === 0}
          syncDisabledReason={
            demoMode
              ? '演示模式不可写入本地磁盘'
              : selectedExportAssets.length === 0
                ? '请先勾选至少 1 个 UI 组件'
                : undefined
          }
        />
        </section>
      </div>
    </div>
  )
}
