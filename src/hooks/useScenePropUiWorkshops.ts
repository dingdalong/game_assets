import { useCallback, useMemo, useState } from 'react'
import {
  apiAuditPropIcon,
  apiAuditUiAsset,
  apiDeletePropIcon,
  apiDeletePropVariant,
  apiDeleteUiAsset,
  apiGeneratePropIcon,
  apiGeneratePropVariant,
  apiGenerateUiAsset,
  apiListProps,
  apiListUiAssets,
  apiSyncExportToDisk,
  apiUpdatePropIcon,
  apiUpdateUiAsset,
} from '@/lib/api'
import { toast } from 'sonner'
import type { PropStep, UiStep } from '@/components/HeaderBar'
import type {
  GeminiImageSize,
  ModelSettings,
  ModularEquipmentPart,
  NineSliceMargins,
  PropIconAsset,
  PropIconCategory,
  PropRarityTier,
  SkillIconFraming,
  SyncExportConfig,
  SyncExportFilePayload,
  UiAsset,
  UiAssetCategory,
  UiOutputMode,
} from '@shared/types'

function pushToast(input: {
  level: 'info' | 'success' | 'warning' | 'error'
  title: string
  detail?: string
}) {
  const opts = input.detail ? { description: input.detail } : undefined
  if (input.level === 'success') toast.success(input.title, opts)
  else if (input.level === 'warning') toast.warning(input.title, opts)
  else if (input.level === 'error') toast.error(input.title, opts)
  else toast.info(input.title, opts)
}

export interface UseScenePropUiWorkshopsParams {
  models: ModelSettings
  modularParts: ModularEquipmentPart[]
  syncExportConfig: SyncExportConfig
  setErrorBanner: (msg: string | null) => void
  setBusy: (busy: boolean) => void
  setBusyLabel: (label: string) => void
  setSettingsOpen: (open: boolean) => void
}

export function useScenePropUiWorkshops({
  models,
  modularParts,
  syncExportConfig,
  setErrorBanner,
  setBusy,
  setBusyLabel,
  setSettingsOpen,
}: UseScenePropUiWorkshopsParams) {
  const [propAssets, setPropAssets] = useState<PropIconAsset[]>([])
  const [uiAssets, setUiAssets] = useState<UiAsset[]>([])

  /** Shared local engine disk-sync helper reused across Prop, UI, and Full-Game Bundle exports. */
  const syncFilesToEngineDir = useCallback(
    async (params: {
      files: SyncExportFilePayload[]
      subfolderSlug: string
      busyLabel: string
      noun: string
      warningDetail: string
    }) => {
      if (!syncExportConfig.targetDir.trim()) {
        setSettingsOpen(true)
        pushToast({
          level: 'warning',
          title: '请先配置本地游戏工程导出目录',
          detail: params.warningDetail,
        })
        return null
      }
      setBusy(true)
      setBusyLabel(params.busyLabel)
      try {
        const res = await apiSyncExportToDisk({
          targetDir: syncExportConfig.targetDir,
          createSubfolder: syncExportConfig.createSubfolder,
          subfolderSlug: params.subfolderSlug,
          files: params.files,
        })
        pushToast({
          level: 'success',
          title: `已同步 ${res.writtenFiles.length} 个${params.noun}文件到工程目录`,
          detail: res.outputDir,
        })
        return res
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        pushToast({ level: 'error', title: `同步导出${params.noun}失败`, detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [syncExportConfig, setSettingsOpen, setBusy, setBusyLabel, setErrorBanner]
  )

  // --- Phase 4: Prop & Icon Workshop ---
  const refreshProps = useCallback(async () => {
    try {
      const list = await apiListProps()
      setPropAssets(list)
      return list
    } catch {
      return [] as PropIconAsset[]
    }
  }, [])

  const handleGeneratePropIcon = useCallback(
    async (params: {
      name?: string
      category: PropIconCategory
      framing?: SkillIconFraming
      rarityHint?: PropRarityTier
      worldHeightRatio?: number
      frameCount?: number
      prompt: string
      paletteNote?: string
      stylePackId?: string | null
      seriesRefPropId?: string | null
      seriesRefPartId?: string | null
      imageSize: GeminiImageSize
    }): Promise<PropIconAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Nano Banana 3 正在生成同画风游戏道具/图标…')
      try {
        const res = await apiGeneratePropIcon(params)
        setPropAssets((prev) => [res.prop, ...prev.filter((p) => p.id !== res.prop.id)])
        pushToast({
          level: 'success',
          title: `已生成道具/图标「${res.prop.name}」`,
          detail: '可直接生成交互状态变体，或进入第 2 步做纯黑剪影盲测与实景比例尺检验。',
        })
        return res.prop
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        pushToast({ level: 'error', title: '生成道具/图标失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [setErrorBanner, setBusy, setBusyLabel]
  )

  const handleGeneratePropVariant = useCallback(
    async (
      id: string,
      params: { label?: string; variantPrompt: string; imageSize: GeminiImageSize }
    ): Promise<PropIconAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Nano Banana 3 正在生成像素对齐状态变体…')
      try {
        const res = await apiGeneratePropVariant(id, params)
        setPropAssets((prev) => prev.map((p) => (p.id === res.prop.id ? res.prop : p)))
        pushToast({
          level: 'success',
          title: `已生成状态变体「${res.prop.name}」`,
          detail: '可在预览区与第 2 步实景检验中一键切换默认态与变体态。',
        })
        return res.prop
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        pushToast({ level: 'error', title: '生成状态变体失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [setErrorBanner, setBusy, setBusyLabel]
  )

  const handleAuditPropIcon = useCallback(
    async (id: string): Promise<PropIconAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Gemini 4 正在执行 64px 剪影与小图可读性体检…')
      try {
        const res = await apiAuditPropIcon(id, { models })
        setPropAssets((prev) => prev.map((p) => (p.id === res.prop.id ? res.prop : p)))
        pushToast({
          level: res.audit.passed ? 'success' : 'warning',
          title: `图标可读性体检完成（小图 ${res.audit.smallSizeReadabilityScore} 分）`,
          detail: res.audit.summary,
        })
        return res.prop
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        pushToast({ level: 'error', title: '图标可读性体检失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [models, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleUpdatePropIcon = useCallback(
    async (
      id: string,
      patch: Partial<Pick<PropIconAsset, 'name' | 'rarityHint' | 'worldHeightRatio'>>
    ): Promise<PropIconAsset | null> => {
      try {
        const updated = await apiUpdatePropIcon(id, patch)
        setPropAssets((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
        if (patch.worldHeightRatio !== undefined) {
          pushToast({
            level: 'success',
            title: `已保存「${updated.name}」实景比例尺 (${updated.worldHeightRatio?.toFixed(2)}H)`,
            detail: '将自动写入全游戏整包导出清单，引擎加载时可直接按此比例还原。',
          })
        }
        return updated
      } catch {
        return null
      }
    },
    []
  )

  const handleDeletePropIcon = useCallback(
    async (id: string) => {
      try {
        await apiDeletePropIcon(id)
        setPropAssets((prev) => prev.filter((p) => p.id !== id))
        void refreshProps()
        pushToast({ level: 'info', title: '已删除道具/图标资产' })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
      }
    },
    [refreshProps, setErrorBanner]
  )

  const handleDeletePropVariant = useCallback(
    async (id: string, variantId: string): Promise<PropIconAsset | null> => {
      try {
        const updated = await apiDeletePropVariant(id, variantId)
        setPropAssets((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
        return updated
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        return null
      }
    },
    [setErrorBanner]
  )

  const handleSyncExportProps = useCallback(
    async (files: SyncExportFilePayload[], subfolderSlug: string) => {
      await syncFilesToEngineDir({
        files,
        subfolderSlug,
        busyLabel: '正在同步道具与图标图集到本地游戏工程…',
        noun: '道具与图标',
        warningDetail: '在设置弹窗中填入本地游戏工程绝对路径后，即可一键同步道具与图标图集。',
      })
    },
    [syncFilesToEngineDir]
  )

  // --- Phase 5: UI Workshop ---
  const refreshUiAssets = useCallback(async () => {
    try {
      const list = await apiListUiAssets()
      setUiAssets(list)
      return list
    } catch {
      return [] as UiAsset[]
    }
  }, [])

  const handleGenerateUiAsset = useCallback(
    async (params: {
      name?: string
      category: UiAssetCategory
      outputMode: UiOutputMode
      prompt: string
      paletteNote?: string
      stylePackId?: string | null
      suiteRefAssetId?: string | null
      imageSize: GeminiImageSize
    }): Promise<UiAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel(
        params.outputMode === 'svg_layering'
          ? 'Nano Banana 3 正在生成矢量分层 UI (svg_layering，约 30–60 秒)…'
          : 'Nano Banana 3 正在生成 9-Slice 游戏 UI 组件…'
      )
      try {
        const res = await apiGenerateUiAsset(params)
        setUiAssets((prev) => [res.asset, ...prev.filter((a) => a.id !== res.asset.id)])
        pushToast({
          level: 'success',
          title: `已生成 UI 组件「${res.asset.name}」`,
          detail: res.asset.svgUrl
            ? '已同步产出可编辑矢量 .SVG 与预览图，可调整 9-Slice 切线后进入实景 HUD 验收。'
            : '可微调 9-Slice 切线并进入第 2 步叠进实景画面试玩验收。',
        })
        return res.asset
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        pushToast({ level: 'error', title: '生成 UI 组件失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [setErrorBanner, setBusy, setBusyLabel]
  )

  const handleAuditUiAsset = useCallback(
    async (id: string): Promise<UiAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Gemini 4 正在执行 UI 正视平面、承字对比与九宫格体检…')
      try {
        const res = await apiAuditUiAsset(id, { models })
        setUiAssets((prev) => prev.map((a) => (a.id === res.asset.id ? res.asset : a)))
        pushToast({
          level: res.audit.passed ? 'success' : 'warning',
          title: `UI 体检完成（九宫格 ${res.audit.nineSliceReadinessScore} 分 · 承字 ${res.audit.textContrastScore} 分）`,
          detail: res.audit.summary,
        })
        return res.asset
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        pushToast({ level: 'error', title: 'UI 体检失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [models, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleUpdateUiAsset = useCallback(
    async (
      id: string,
      patch: Partial<Pick<UiAsset, 'name'>> & { sliceMargins?: Partial<NineSliceMargins> }
    ): Promise<UiAsset | null> => {
      try {
        const updated = await apiUpdateUiAsset(id, patch)
        setUiAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
        pushToast({ level: 'info', title: `已保存「${updated.name}」的 9-Slice 切线参数` })
        return updated
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        return null
      }
    },
    [setErrorBanner]
  )

  const handleDeleteUiAsset = useCallback(
    async (id: string) => {
      try {
        await apiDeleteUiAsset(id)
        setUiAssets((prev) => prev.filter((a) => a.id !== id))
        pushToast({ level: 'info', title: '已删除 UI 组件' })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
      }
    },
    [setErrorBanner]
  )

  const handleSyncExportUi = useCallback(
    async (files: SyncExportFilePayload[], subfolderSlug: string) => {
      await syncFilesToEngineDir({
        files,
        subfolderSlug,
        busyLabel: '正在同步 UI 九宫格主题包到本地游戏工程…',
        noun: 'UI 主题',
        warningDetail: '在设置弹窗中填入本地游戏工程绝对路径后，即可一键同步 Godot/Unity UI 主题包。',
      })
    },
    [syncFilesToEngineDir]
  )

  const completedUiSteps: Record<UiStep, boolean> = useMemo(
    () => ({
      create: uiAssets.length > 0,
      preview: uiAssets.length > 0,
      export: uiAssets.length > 0,
    }),
    [uiAssets.length]
  )

  const completedPropSteps: Record<PropStep, boolean> = useMemo(
    () => ({
      create: propAssets.length > 0,
      inspect: propAssets.length > 0 || modularParts.length > 0,
      export: propAssets.length > 0 || modularParts.length > 0,
    }),
    [propAssets.length, modularParts.length]
  )

  return {
    propAssets,
    setPropAssets,
    uiAssets,
    setUiAssets,
    syncFilesToEngineDir,
    refreshProps,
    refreshUiAssets,
    handleGeneratePropIcon,
    handleGeneratePropVariant,
    handleAuditPropIcon,
    handleUpdatePropIcon,
    handleDeletePropIcon,
    handleDeletePropVariant,
    handleSyncExportProps,
    handleGenerateUiAsset,
    handleAuditUiAsset,
    handleUpdateUiAsset,
    handleDeleteUiAsset,
    handleSyncExportUi,
    completedPropSteps,
    completedUiSteps,
  }
}
