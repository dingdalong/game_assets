import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  apiAuditCrossAssetBundle,
  apiFetchBundleInventory,
  apiManageAsset,
  apiUpscaleAsset,
  saveStudioWorkspaceConfig,
} from '@/lib/api'
import { createDefaultPaperDollRig } from '@/lib/paperDollRig'
import type { NotifyInput } from '@/lib/notifications'
import {
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_PAPER_DOLL_SOCKETS,
  type AssetManageAction,
  type AssetManageResult,
  type AssetUpscaleResult,
  type AssetUpscaleTargetSize,
  type BundleInventoryResponse,
  type ColorGradeConfig,
  type CrossAssetStyleAudit,
  type ModelSettings,
  type ModularBaseBody,
  type ModularEquipmentPart,
  type PaperDollRigConfig,
  type StylePackWorkspaceProfile,
  type SyncExportFilePayload,
  type UiHudThemeBinding,
  type UpscalableAssetKind,
} from '@shared/types'

export interface UseBundleStudioParams {
  activeModule: string
  globalStylePackId: string
  models: ModelSettings
  modularBodies: ModularBaseBody[]
  modularParts: ModularEquipmentPart[]
  setErrorBanner: (msg: string | null) => void
  setBusy: (busy: boolean) => void
  setBusyLabel: (label: string) => void
  addCost: (delta: {
    imageCalls?: number
    textCalls?: number
    videoCalls?: number
    estimatedUsd?: number
  }) => void
  notify: (input: NotifyInput) => void
  syncFilesToEngineDir: (params: {
    files: SyncExportFilePayload[]
    subfolderSlug: string
    busyLabel: string
    noun: string
    warningDetail: string
  }) => Promise<unknown>
  onAfterAssetMutationRefresh: (kind?: UpscalableAssetKind, id?: string) => Promise<void>
}

export function useBundleStudio({
  activeModule,
  globalStylePackId,
  models,
  modularBodies,
  modularParts,
  setErrorBanner,
  setBusy,
  setBusyLabel,
  addCost,
  notify,
  syncFilesToEngineDir,
  onAfterAssetMutationRefresh,
}: UseBundleStudioParams) {
  const scopeKey = globalStylePackId || '__all__'

  const [styleProfiles, setStyleProfiles] = useState<Record<string, StylePackWorkspaceProfile>>({})
  const [legacyFallback, setLegacyFallback] = useState<StylePackWorkspaceProfile>({})
  const [bundleInventory, setBundleInventory] = useState<BundleInventoryResponse | null>(null)
  const [inventoryLoading, setInventoryLoading] = useState(false)
  const [upscalingKey, setUpscalingKey] = useState<string | null>(null)

  const hydratedRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)

  const activeProfile = styleProfiles[scopeKey]

  const globalColorGrade: ColorGradeConfig = useMemo(() => {
    const src = activeProfile?.colorGrade ?? legacyFallback.colorGrade
    return src ? { ...DEFAULT_COLOR_GRADE_CONFIG, ...src } : { ...DEFAULT_COLOR_GRADE_CONFIG }
  }, [activeProfile?.colorGrade, legacyFallback.colorGrade])

  const paperDollRig: PaperDollRigConfig = useMemo(() => {
    const src = activeProfile?.paperDollRig ?? legacyFallback.paperDollRig
    const scopedBodies = globalStylePackId
      ? modularBodies.filter((b) => b.stylePackId === globalStylePackId || !b.stylePackId)
      : modularBodies
    const scopedParts = globalStylePackId
      ? modularParts.filter((p) => p.stylePackId === globalStylePackId || !p.stylePackId)
      : modularParts
    const seeded = createDefaultPaperDollRig(
      scopedBodies.length > 0 ? scopedBodies : modularBodies,
      scopedParts.length > 0 ? scopedParts : modularParts
    )
    if (!src) return seeded
    const validBody = src.baseBodyId && modularBodies.some((b) => b.id === src.baseBodyId)
    const hasEquipped = Object.values(src.equippedPartIds || {}).some((pid) =>
      modularParts.some((p) => p.id === pid)
    )
    return {
      baseBodyId: validBody ? src.baseBodyId : seeded.baseBodyId,
      equippedPartIds: hasEquipped ? src.equippedPartIds : seeded.equippedPartIds,
      sockets: { ...DEFAULT_PAPER_DOLL_SOCKETS, ...(src.sockets || {}) },
    }
  }, [
    activeProfile?.paperDollRig,
    legacyFallback.paperDollRig,
    globalStylePackId,
    modularBodies,
    modularParts,
  ])

  const uiHudBinding: UiHudThemeBinding = useMemo(
    () =>
      activeProfile?.uiHudBinding ??
      legacyFallback.uiHudBinding ?? {
        panelId: null,
        buttonId: null,
        barFrameId: null,
        slotFrameId: null,
      },
    [activeProfile?.uiHudBinding, legacyFallback.uiHudBinding]
  )

  const bundleAudit: CrossAssetStyleAudit | null = useMemo(() => {
    if (activeProfile?.lastBundleAudit !== undefined) {
      return activeProfile.lastBundleAudit ?? null
    }
    if (
      legacyFallback.lastBundleAudit &&
      (legacyFallback.lastBundleAudit.stylePackId || '__all__') === scopeKey
    ) {
      return legacyFallback.lastBundleAudit
    }
    return null
  }, [activeProfile?.lastBundleAudit, legacyFallback.lastBundleAudit, scopeKey])

  const hydrateFromWorkspaceConfig = useCallback(
    (wsCfg: {
      globalColorGrade?: ColorGradeConfig
      paperDollRig?: PaperDollRigConfig
      uiHudBinding?: UiHudThemeBinding
      lastBundleAudit?: CrossAssetStyleAudit | null
      styleProfiles?: Record<string, StylePackWorkspaceProfile>
    }) => {
      setLegacyFallback({
        colorGrade: wsCfg.globalColorGrade,
        paperDollRig: wsCfg.paperDollRig,
        uiHudBinding: wsCfg.uiHudBinding,
        lastBundleAudit: wsCfg.lastBundleAudit ?? null,
      })
      setStyleProfiles(wsCfg.styleProfiles || {})
      hydratedRef.current = true
    },
    []
  )

  const persistProfilePatch = useCallback(
    (targetScope: string, profilePatch: Partial<StylePackWorkspaceProfile>) => {
      setStyleProfiles((prev) => ({
        ...prev,
        [targetScope]: {
          ...(prev[targetScope] || {}),
          ...profilePatch,
        },
      }))
      if (!hydratedRef.current) return
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = window.setTimeout(() => {
        void saveStudioWorkspaceConfig({
          styleProfiles: { [targetScope]: profilePatch },
          ...(profilePatch.colorGrade ? { globalColorGrade: profilePatch.colorGrade } : {}),
          ...(profilePatch.paperDollRig ? { paperDollRig: profilePatch.paperDollRig } : {}),
          ...(profilePatch.uiHudBinding ? { uiHudBinding: profilePatch.uiHudBinding } : {}),
        }).catch(() => {})
      }, 380)
    },
    []
  )

  const handleUpdateColorGrade = useCallback(
    (next: ColorGradeConfig) => {
      persistProfilePatch(scopeKey, { colorGrade: next })
    },
    [persistProfilePatch, scopeKey]
  )

  const handleUpdatePaperDollRig = useCallback(
    (next: PaperDollRigConfig) => {
      persistProfilePatch(scopeKey, { paperDollRig: next })
    },
    [persistProfilePatch, scopeKey]
  )

  const handleUpdateUiHudBinding = useCallback(
    (next: UiHudThemeBinding) => {
      persistProfilePatch(scopeKey, { uiHudBinding: next })
    },
    [persistProfilePatch, scopeKey]
  )

  const refreshBundleInventory = useCallback(
    async (overrideStylePackId?: string | null) => {
      const targetStyle =
        overrideStylePackId !== undefined ? overrideStylePackId : globalStylePackId || null
      setInventoryLoading(true)
      try {
        const inv = await apiFetchBundleInventory(targetStyle)
        setBundleInventory(inv)
        return inv
      } catch {
        return null
      } finally {
        setInventoryLoading(false)
      }
    },
    [globalStylePackId]
  )

  // Keep inventory fresh whenever user opens Global Bundle Hub or switches Global StylePack
  useEffect(() => {
    if (activeModule === 'bundle') {
      void refreshBundleInventory(globalStylePackId || null)
    }
  }, [activeModule, globalStylePackId, refreshBundleInventory])

  const handleRunBundleAudit = useCallback(async (): Promise<CrossAssetStyleAudit | null> => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('Gemini 4 正在拼合全品类巡检样板并执行跨资产画风与对比度体检…')
    const started = Date.now()
    try {
      const res = await apiAuditCrossAssetBundle({
        stylePackId: globalStylePackId || null,
        models,
      })
      setStyleProfiles((prev) => ({
        ...prev,
        [scopeKey]: {
          ...(prev[scopeKey] || {}),
          lastBundleAudit: res.audit,
        },
      }))
      addCost({ textCalls: 1, estimatedUsd: res.estimatedCostUsd })
      notify({
        level:
          res.audit.verdict === 'pass'
            ? 'success'
            : res.audit.verdict === 'warn'
              ? 'warning'
              : 'error',
        title: `全品类画风巡检完成（综合 ${res.audit.overallScore} 分）`,
        detail: res.audit.summary,
        durationMs: Date.now() - started,
        costUsd: res.estimatedCostUsd,
      })
      return res.audit
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '全品类画风巡检失败', detail: msg })
      return null
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }, [
    globalStylePackId,
    scopeKey,
    models,
    addCost,
    notify,
    setErrorBanner,
    setBusy,
    setBusyLabel,
  ])

  const handleUpscaleAsset = useCallback(
    async (params: {
      assetKind: UpscalableAssetKind
      assetId: string
      parentId?: string
      assetName: string
      targetSize: AssetUpscaleTargetSize
    }): Promise<AssetUpscaleResult | null> => {
      const key = params.parentId
        ? `${params.assetKind}:${params.parentId}:${params.assetId}`
        : `${params.assetKind}:${params.assetId}`
      const isPixelNearest =
        params.targetSize === 'pixel_2x' || params.targetSize === 'pixel_4x'
      setErrorBanner(null)
      setUpscalingKey(key)
      setBusy(true)
      setBusyLabel(
        isPixelNearest
          ? `正在本地无损整数倍放大「${params.assetName}」(${params.targetSize === 'pixel_4x' ? '4×' : '2×'})…`
          : `Nano Banana 3 正在无损超分「${params.assetName}」至 ${params.targetSize}（约 ${params.targetSize === '8K' ? '30–90' : '25–60'} 秒）…`
      )
      const started = Date.now()
      try {
        const res = await apiUpscaleAsset({
          assetKind: params.assetKind,
          assetId: params.assetId,
          parentId: params.parentId,
          targetSize: params.targetSize,
        })
        if (res.estimatedCostUsd > 0) {
          addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        }
        await onAfterAssetMutationRefresh(params.assetKind, params.parentId || params.assetId)
        await refreshBundleInventory(globalStylePackId || null)
        notify({
          level: 'success',
          title:
            res.mode === 'pixel_nearest'
              ? `像素整数倍无损放大完成「${params.assetName}」`
              : `无损超分完成「${params.assetName}」`,
          detail: `${res.beforeWidth}×${res.beforeHeight} → ${res.afterWidth}×${res.afterHeight}（原版已自动留档可撤回）`,
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
        return res
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: `超分「${params.assetName}」失败`, detail: msg })
        return null
      } finally {
        setUpscalingKey(null)
        setBusy(false)
        setBusyLabel('')
      }
    },
    [
      addCost,
      globalStylePackId,
      notify,
      onAfterAssetMutationRefresh,
      refreshBundleInventory,
      setBusy,
      setBusyLabel,
      setErrorBanner,
    ]
  )

  const handleManageAsset = useCallback(
    async (params: {
      action: AssetManageAction
      assetKind?: UpscalableAssetKind
      assetId?: string
      parentId?: string
      name?: string
      stylePackId?: string | null
      force?: boolean
    }): Promise<AssetManageResult | null> => {
      setErrorBanner(null)
      try {
        const res = await apiManageAsset(params)
        if (!res.ok) {
          notify({
            level: 'warning',
            title: '已触发跨模块引用安全拦截',
            detail: res.message,
          })
          return res
        }
        await onAfterAssetMutationRefresh(params.assetKind, params.parentId || params.assetId)
        await refreshBundleInventory(globalStylePackId || null)
        notify({
          level: 'success',
          title:
            params.action === 'rename'
              ? '资产已重命名'
              : params.action === 'rebind_style'
                ? '已更新画风包归属'
                : params.action === 'restore_latest_snapshot'
                  ? '已撤回到上一版快照'
                  : params.action === 'cleanup_orphans'
                    ? '空壳草稿已清理'
                    : '资产已删除',
          detail: res.message,
        })
        return res
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '资产管理操作失败', detail: msg })
        return null
      }
    },
    [globalStylePackId, notify, onAfterAssetMutationRefresh, refreshBundleInventory, setErrorBanner]
  )

  const handleSyncExportFullBundle = useCallback(
    async (files: SyncExportFilePayload[], subfolderSlug: string) => {
      await syncFilesToEngineDir({
        files,
        subfolderSlug,
        busyLabel: '正在同步全品类游戏资产整包（含完整角色动画 / LUT / 骨架 / 场景 / 道具 / UI）到本地工程…',
        noun: '整包资产',
        warningDetail: '在设置弹窗中填入本地 Godot/Unity 工程绝对路径后，即可一键同步全品类整包。',
      })
    },
    [syncFilesToEngineDir]
  )

  return {
    scopeKey,
    globalColorGrade,
    handleUpdateColorGrade,
    paperDollRig,
    handleUpdatePaperDollRig,
    uiHudBinding,
    handleUpdateUiHudBinding,
    bundleInventory,
    inventoryLoading,
    refreshBundleInventory,
    bundleAudit,
    upscalingKey,
    hydrateFromWorkspaceConfig,
    handleRunBundleAudit,
    handleUpscaleAsset,
    handleManageAsset,
    handleSyncExportFullBundle,
  }
}
