import { useMemo, useState } from 'react'
import { ArrowRight, Layers } from 'lucide-react'
import type {
  PropIconAsset,
  SyncExportConfig,
  SyncExportFilePayload,
  SyncExportResult,
} from '@shared/types'
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'
import {
  downloadEquipmentIconPng,
  type IconExportSize,
} from '@/lib/iconExport'
import { cn } from '@/lib/utils'
import {
  buildGodot4AtlasIconTres,
  buildGodot4VfxSpriteFramesTres,
  buildSinglePropExportFiles,
  packFilesToZipBlob,
  PROP_EXPORT_SIZES,
  slugifyPropSegment,
  triggerBlobDownload,
  triggerUrlDownload,
} from '../propHelpers'

export interface PropExportTabProps {
  prop: PropIconAsset
  activeVariantId: string | null
  demoMode: boolean
  onSyncSingleFiles: (
    files: SyncExportFilePayload[],
    config: SyncExportConfig,
    subfolderSlug: string
  ) => Promise<SyncExportResult | null>
  onOpenBatchExportStep: () => void
  onMarkExported?: () => void
}

/**
 * Right Inspector Tab 4 (`导出`, strictly implements plan1.md L77):
 * Provides fast **single-asset** export (multi-size PNG / single-asset ZIP / Godot .tres / single-asset syncExport),
 * paired with a direct jump CTA to Step 3 (`图集与导出`) for cross-asset batch atlas packing.
 */
export function PropExportTab({
  prop,
  activeVariantId,
  demoMode,
  onSyncSingleFiles,
  onOpenBatchExportStep,
  onMarkExported,
}: PropExportTabProps) {
  const [sizes, setSizes] = useState<IconExportSize[]>([32, 64, 128, 256])
  const [includeVariants, setIncludeVariants] = useState(true)

  const activeVariant = activeVariantId
    ? prop.variants.find((v) => v.id === activeVariantId) ?? null
    : null
  const activeImageUrl = activeVariant?.imageUrl ?? prop.imageUrl ?? null
  const hasImage = Boolean(prop.imageUrl)
  const isVfx = prop.category === 'vfx_sheet'
  const fullBleed = prop.category === 'skill_icon' && prop.framing === 'full_bleed'
  const slug = slugifyPropSegment(prop.id || prop.name, 'prop')

  const toggleSize = (sz: IconExportSize) => {
    setSizes((prev) =>
      prev.includes(sz)
        ? prev.length > 1
          ? prev.filter((s) => s !== sz)
          : prev
        : [...prev, sz].sort((a, b) => a - b)
    )
  }

  const primaryAction = useMemo<ExportActionItem>(
    () => ({
      id: 'single-prop-zip',
      label: isVfx ? '下载当前 VFX 序列包 (.ZIP)' : '下载当前资产多尺寸包 (.ZIP)',
      description: isVfx
        ? `含序列帧 PNG${includeVariants && prop.variants.length > 0 ? ` + ${prop.variants.length} 变体` : ''} + Godot .tres`
        : `含 ${sizes.join('/')}px PNG${includeVariants && prop.variants.length > 0 ? `（含 ${prop.variants.length} 变体）` : ''} + Godot .tres`,
      icon: 'zip',
      disabled: !hasImage,
      disabledReason: !hasImage ? '请先生成或上传主图' : undefined,
      onExport: async () => {
        const files = await buildSinglePropExportFiles({
          prop,
          sizes,
          rarity: prop.rarityHint,
          includeVariants,
          includeGodotTres: true,
        })
        if (files.length === 0) return
        const blob = await packFilesToZipBlob(files)
        triggerBlobDownload(blob, `${slug}_prop_pack.zip`)
        onMarkExported?.()
      },
    }),
    [prop, sizes, includeVariants, hasImage, isVfx, slug, onMarkExported]
  )

  const actions = useMemo<ExportActionItem[]>(() => {
    if (!activeImageUrl) return []

    if (isVfx) {
      const cols = Math.max(2, prop.sheetCols || prop.frameCount || 6)
      const rows = Math.max(1, prop.sheetRows || 1)
      const frameCount = Math.max(2, prop.frameCount || cols * rows)
      const fps = prop.fps || 10
      const pngName = `${slug}_vfx_${frameCount}f.png`
      return [
        {
          id: 'vfx-png',
          label: '序列帧原图',
          description: `${frameCount} 帧软透明`,
          icon: 'png',
          badge: 'PNG',
          onExport: () => {
            triggerUrlDownload(activeImageUrl, pngName)
            onMarkExported?.()
          },
        },
        {
          id: 'vfx-tres',
          label: 'Godot 动画资源',
          description: `SpriteFrames · ${fps} FPS`,
          icon: 'godot',
          badge: '.tres',
          onExport: () => {
            const tres = buildGodot4VfxSpriteFramesTres({
              pngFilename: pngName,
              cols,
              rows,
              frameCount,
              fps,
            })
            triggerBlobDownload(
              new Blob([tres], { type: 'text/plain;charset=utf-8' }),
              `${slug}_vfx.tres`
            )
            onMarkExported?.()
          },
        },
      ]
    }

    const filePrefix = activeVariant ? `${slug}_${slugifyPropSegment(activeVariant.id, 'var')}` : slug
    const pngItems: ExportActionItem[] = ([32, 64, 128, 256, 1024] as IconExportSize[]).map(
      (sz) => ({
        id: `png-${sz}`,
        label: sz === 1024 ? '高清原图 PNG' : `${sz}×${sz} 图标`,
        description: sz === 1024 ? '纯透明母版' : '渐进折半降采样',
        icon: 'png',
        badge: `${sz}px`,
        onExport: async () => {
          await downloadEquipmentIconPng({
            imageUrl: activeImageUrl,
            filename: `${filePrefix}_${sz}px.png`,
            size: sz,
            rarity: sz === 1024 ? 'none' : prop.rarityHint,
            pixelCrisp: prop.isPixelStyle,
            fullBleed,
          })
          onMarkExported?.()
        },
      })
    )

    pngItems.push({
      id: 'godot-icon-tres',
      label: 'Godot AtlasTexture',
      description: '单件 128px 贴图引用',
      icon: 'godot',
      badge: '.tres',
      onExport: () => {
        const tres = buildGodot4AtlasIconTres({
          atlasPngFilename: `${filePrefix}_128px.png`,
          x: 0,
          y: 0,
          w: 128,
          h: 128,
        })
        triggerBlobDownload(
          new Blob([tres], { type: 'text/plain;charset=utf-8' }),
          `${filePrefix}.tres`
        )
        onMarkExported?.()
      },
    })

    return pngItems
  }, [activeImageUrl, activeVariant, prop, isVfx, fullBleed, slug, onMarkExported])

  return (
    <div className="@container min-w-0 space-y-3.5">
      {/* Compact Single-Asset Export Options */}
      {!isVfx && (
        <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-2.5">
          <div className="text-[11px] font-medium text-slate-300">单件 ZIP / 同步包含尺寸</div>
          <div className="flex flex-wrap gap-1">
            {PROP_EXPORT_SIZES.map((sz) => {
              const active = sizes.includes(sz)
              return (
                <button
                  key={sz}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleSize(sz)}
                  className={cn(
                    'cursor-pointer rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium',
                    active
                      ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                      : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                  )}
                >
                  {sz}px
                </button>
              )
            })}
          </div>
        </div>
      )}

      {prop.variants.length > 0 && (
        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-2 text-[11px] text-slate-300">
          <span>打包/同步时同时包含 {prop.variants.length} 个变体</span>
          <input
            type="checkbox"
            checked={includeVariants}
            onChange={(e) => setIncludeVariants(e.target.checked)}
            className="accent-rose-400"
          />
        </label>
      )}

      <ExportPanel
        primaryAction={primaryAction}
        actions={actions}
        actionsTitle={isVfx ? '单项 VFX 文件下载' : '单尺寸 PNG 与引擎资源'}
        hideSyncPresetSelector
        subfolderSlug={`prop_${slug}`}
        syncDisabled={demoMode || !hasImage || !prop.id}
        syncDisabledReason={
          demoMode
            ? '演示模式不可写入本地磁盘'
            : !hasImage
              ? '请先生成或上传道具图片后再同步'
              : undefined
        }
        onSyncToDisk={async (config) => {
          const files = await buildSinglePropExportFiles({
            prop,
            sizes,
            rarity: prop.rarityHint,
            includeVariants,
            includeGodotTres: true,
          })
          if (files.length === 0) return null
          const res = await onSyncSingleFiles(files, config, `prop_${slug}`)
          onMarkExported?.()
          return res
        }}
      />

      {/* Bridge to Step 3 Batch Atlas */}
      <div className="border-t border-slate-800/80 pt-3">
        <button
          type="button"
          onClick={onOpenBatchExportStep}
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-left text-[11px] font-medium text-rose-100 transition-colors hover:bg-rose-500/20"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Layers className="size-3.5 shrink-0 text-rose-300" aria-hidden="true" />
            <span className="truncate">批量多资产合并图集 → 步骤 ③</span>
          </span>
          <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
