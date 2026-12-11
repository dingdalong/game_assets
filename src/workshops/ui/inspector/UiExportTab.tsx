import { useMemo, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import {
  UI_CATEGORY_META,
  type SyncExportConfig,
  type SyncExportResult,
  type UiAsset,
} from '@shared/types'
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'
import { getCroppedUiCanvas, resolvePixelNineSliceMargins } from '@/lib/uiExport'
import {
  buildSingleAssetGodotTres,
  buildSingleAssetUnityManifestJson,
  buildSingleUiCssSnippet,
  buildUiKitExportFiles,
  buildUnitySpriteMeta,
  exportSingleCroppedPngBlob,
  exportUiKitZipBlob,
  slugifyUiSegment,
  triggerBlobDownload,
  triggerUrlDownload,
} from '../uiHelpers'

export interface UiExportTabProps {
  asset: UiAsset
  demoMode: boolean
  onSyncSingleAsset: (
    asset: UiAsset,
    maxDim: 256 | 512 | 1024,
    config: SyncExportConfig
  ) => Promise<SyncExportResult | null | void>
  onOpenBatchExportStep: () => void
}

/**
 * Right-inspector 「导出」 tab: single-asset fast export (PNG / SVG / Godot .tres / CSS / Unity meta / single sync).
 * Batch multi-asset UI Kit packaging lives in Step ③ `ExportStep` (plan1.md L77).
 */
export function UiExportTab({
  asset,
  demoMode,
  onSyncSingleAsset,
  onOpenBatchExportStep,
}: UiExportTabProps) {
  const [maxDim, setMaxDim] = useState<256 | 512 | 1024>(512)
  const hasImage = Boolean(asset.imageUrl)
  const slug = slugifyUiSegment(asset.name || asset.id, asset.id || 'ui_asset')

  const primaryAction = useMemo<ExportActionItem>(
    () => ({
      id: 'ui-single-zip',
      label: '下载当前组件单件包 (.ZIP)',
      description:
        asset.category === 'button'
          ? '含紧裁切 PNG + 四态按钮 + Godot .tres + Unity .meta + CSS 变量'
          : '含紧裁切 PNG + Godot .tres + Unity .meta + CSS 变量' +
            (asset.svgUrl ? ' + .SVG' : ''),
      icon: 'zip',
      disabled: !hasImage,
      disabledReason: !hasImage ? '请先在第 ① 步生成或上传 UI 主图' : undefined,
      onExport: async () => {
        const blob = await exportUiKitZipBlob({
          assets: [asset],
          maxDim,
          includeButtonStates: true,
          includeUnityMeta: true,
          includeCssVariables: true,
        })
        triggerBlobDownload(blob, `${slug}_ui_single.zip`)
      },
    }),
    [asset, hasImage, maxDim, slug]
  )

  const actions = useMemo<ExportActionItem[]>(() => {
    const items: ExportActionItem[] = [
      {
        id: 'ui-cropped-png',
        label: '紧裁切 PNG',
        description: `自动去白边 · ≤${maxDim}px`,
        icon: 'png',
        badge: 'PNG',
        disabled: !hasImage,
        onExport: async () => {
          const { blob } = await exportSingleCroppedPngBlob(asset, maxDim)
          triggerBlobDownload(blob, `${slug}.png`)
        },
      },
      {
        id: 'ui-godot-tres',
        label: 'Godot 4 .tres',
        description: 'StyleBoxTexture 9-Slice',
        icon: 'godot',
        badge: '.tres',
        disabled: !hasImage,
        onExport: async () => {
          let content: string
          try {
            const cropped = await getCroppedUiCanvas(asset.imageUrl!, maxDim, asset.isPixelStyle)
            const files = await buildUiKitExportFiles({
              assets: [asset],
              maxDim,
              includeButtonStates: false,
              includeUnityMeta: false,
              includeCssVariables: false,
            })
            const tresFile = files.find((f) => f.relativePath.endsWith('_stylebox.tres'))
            content = tresFile?.content ?? buildSingleAssetGodotTres(asset, cropped.width as 512)
          } catch {
            content = buildSingleAssetGodotTres(asset, maxDim)
          }
          triggerBlobDownload(
            new Blob([content], { type: 'text/plain;charset=utf-8' }),
            `${slug}_stylebox.tres`
          )
        },
      },
      {
        id: 'ui-css-vars',
        label: 'CSS 变量规则',
        description: 'border-image + 切片像素',
        icon: 'file',
        badge: '.css',
        disabled: !hasImage,
        onExport: async () => {
          const cropped = await getCroppedUiCanvas(asset.imageUrl!, maxDim, asset.isPixelStyle)
          const pixelMargins = resolvePixelNineSliceMargins(
            cropped.width,
            cropped.height,
            asset.sliceMargins
          )
          const css = buildSingleUiCssSnippet({
            asset,
            textureFile: `${slug}.png`,
            pixelMargins,
          })
          triggerBlobDownload(
            new Blob([css], { type: 'text/css;charset=utf-8' }),
            `${slug}_9slice.css`
          )
        },
      },
      {
        id: 'ui-unity-meta',
        label: 'Unity .meta',
        description: 'SpriteBorder LBRT 配置',
        icon: 'json',
        badge: '.meta',
        disabled: !hasImage,
        onExport: async () => {
          const cropped = await getCroppedUiCanvas(asset.imageUrl!, maxDim, asset.isPixelStyle)
          const pixelMargins = resolvePixelNineSliceMargins(
            cropped.width,
            cropped.height,
            asset.sliceMargins
          )
          const meta = buildUnitySpriteMeta({
            assetId: asset.id,
            pixelMargins,
            isPixelStyle: asset.isPixelStyle,
          })
          triggerBlobDownload(
            new Blob([meta], { type: 'text/plain;charset=utf-8' }),
            `${slug}.png.meta`
          )
        },
      },
    ]

    if (asset.svgUrl) {
      items.splice(1, 0, {
        id: 'ui-vector-svg',
        label: '可编辑矢量 SVG',
        description: asset.svgGroupCount ? `${asset.svgGroupCount} 语义图层` : 'svg_layering 源文件',
        icon: 'svg',
        badge: 'SVG',
        onExport: () => triggerUrlDownload(asset.svgUrl!, `${slug}.svg`),
      })
    }

    items.push({
      id: 'ui-unity-json',
      label: '9-Slice 清单 JSON',
      description: '尺寸与像素边距元数据',
      icon: 'json',
      badge: 'JSON',
      disabled: !hasImage,
      onExport: async () => {
        const cropped = await getCroppedUiCanvas(asset.imageUrl!, maxDim, asset.isPixelStyle)
        const json = buildSingleAssetUnityManifestJson(asset, cropped.width, cropped.height)
        triggerBlobDownload(
          new Blob([json], { type: 'application/json;charset=utf-8' }),
          `${slug}_nine_slice.json`
        )
      },
    })

    return items
  }, [asset, hasImage, maxDim, slug])

  return (
    <div className="@container min-w-0 space-y-3">
      <ExportPanel
        previewSlot={
          <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-2.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-slate-200">
                单件快捷导出 · {UI_CATEGORY_META[asset.category].shortLabel}
              </span>
              {asset.svgUrl && (
                <span className="shrink-0 rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[9px] text-indigo-200">
                  含 SVG
                </span>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-slate-400">裁切最大边长</span>
              <div className="inline-flex rounded-md border border-slate-800 bg-[#111622] p-0.5 font-mono text-[10px]">
                {([256, 512, 1024] as const).map((dim) => (
                  <button
                    key={dim}
                    type="button"
                    aria-pressed={maxDim === dim}
                    onClick={() => setMaxDim(dim)}
                    className={`cursor-pointer rounded px-2 py-0.5 font-semibold ${
                      maxDim === dim
                        ? 'bg-sky-500/20 text-sky-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {dim}
                  </button>
                ))}
              </div>
            </div>
          </div>
        }
        primaryAction={primaryAction}
        actions={actions}
        actionsTitle="单件格式直出"
        hideSyncPresetSelector
        onSyncToDisk={(config) => onSyncSingleAsset(asset, maxDim, config)}
        subfolderSlug={`ui_${slug}`}
        syncDisabled={demoMode || !hasImage || !asset.id}
        syncDisabledReason={
          demoMode
            ? '演示模式不可写入本地磁盘'
            : !hasImage
              ? '请先生成或上传 UI 主图后再同步'
              : undefined
        }
      />

      <button
        type="button"
        onClick={onOpenBatchExportStep}
        className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 py-2 text-[11px] font-semibold text-sky-100 transition-colors hover:bg-sky-500/20"
      >
        <span>前往第 ③ 步：批量打包整套 UI Kit</span>
        <ArrowRight className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}
