import { useMemo } from 'react'
import { Loader2 } from 'lucide-react'
import type {
  ColorGradeConfig,
  StylePack,
  SyncExportConfig,
  SyncExportResult,
} from '@shared/types'
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'
import {
  buildColorGradeCubeLutText,
  buildGodot4ColorGradeShader,
  buildUnityUrpGradingJson,
} from '@/lib/colorGrading'

export interface BundleExportTabProps {
  activeStylePack: StylePack | null
  effectiveColorGrade: ColorGradeConfig
  totalAssetsCount: number
  exportBusy: boolean
  exportProgress: string
  demoMode: boolean
  subfolderSlug: string
  onDownloadZip: () => Promise<void>
  onSyncToDisk: (config: SyncExportConfig) => Promise<SyncExportResult | null | void>
  onGoToExportStep: () => void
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
 * Right Inspector Tab 4: 「导出」
 * Fast access to Full-Game ZIP, single-path `trpc.bundle.syncExport`, and standalone LUT/Shaders.
 */
export function BundleExportTab({
  activeStylePack,
  effectiveColorGrade,
  totalAssetsCount,
  exportBusy,
  exportProgress,
  demoMode,
  subfolderSlug,
  onDownloadZip,
  onSyncToDisk,
  onGoToExportStep,
}: BundleExportTabProps) {
  const primaryAction = useMemo<ExportActionItem>(
    () => ({
      id: 'inspector-bundle-zip',
      label: '打包下载整包工程 (.ZIP)',
      description: `包含当前项目 ${totalAssetsCount} 项全品类资产与引擎清单`,
      icon: 'zip',
      disabled: exportBusy || totalAssetsCount === 0,
      disabledReason: totalAssetsCount === 0 ? '当前项目尚无本地资产可导出' : undefined,
      onExport: onDownloadZip,
    }),
    [exportBusy, totalAssetsCount, onDownloadZip]
  )

  const actions = useMemo<ExportActionItem[]>(
    () => [
      {
        id: 'inspector-lut-cube',
        label: '.cube 3D LUT',
        description: '17³ 标准查找表',
        icon: 'shader',
        onExport: () =>
          downloadTextFile(
            buildColorGradeCubeLutText(
              effectiveColorGrade,
              17,
              activeStylePack?.name || 'PixelForge_LUT'
            ),
            `${subfolderSlug}_lut17.cube`
          ),
      },
      {
        id: 'inspector-godot-shader',
        label: 'Godot .gdshader',
        description: '全屏调色着色器',
        icon: 'godot',
        onExport: () =>
          downloadTextFile(
            buildGodot4ColorGradeShader(effectiveColorGrade),
            'godot_color_grade.gdshader'
          ),
      },
      {
        id: 'inspector-unity-urp',
        label: 'Unity URP JSON',
        description: '调色 Volume 配置',
        icon: 'json',
        onExport: () =>
          downloadTextFile(
            `${JSON.stringify(
              buildUnityUrpGradingJson(effectiveColorGrade, `${subfolderSlug}_lut17.cube`),
              null,
              2
            )}\n`,
            'unity_urp_grading.json',
            'application/json'
          ),
      },
    ],
    [effectiveColorGrade, activeStylePack?.name, subfolderSlug]
  )

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-semibold text-slate-200">整包交付快捷导出</span>
        <button
          type="button"
          onClick={onGoToExportStep}
          className="cursor-pointer text-cyan-300 underline-offset-2 hover:text-cyan-200 hover:underline"
        >
          展开细项勾选 →
        </button>
      </div>

      {exportProgress && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1.5 text-[11px] text-cyan-200"
        >
          <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
          <span className="min-w-0 break-words">{exportProgress}</span>
        </div>
      )}

      <ExportPanel
        primaryAction={primaryAction}
        actions={actions}
        actionsTitle="调色与着色器单项"
        hideSyncPresetSelector
        onSyncToDisk={onSyncToDisk}
        subfolderSlug={subfolderSlug}
        syncDisabled={demoMode || exportBusy || totalAssetsCount === 0}
        syncDisabledReason={
          demoMode
            ? '演示模式不可写入本地磁盘'
            : totalAssetsCount === 0
              ? '当前项目尚无本地资产可同步'
              : undefined
        }
      />
    </div>
  )
}
