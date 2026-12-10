import { useCallback, useEffect, useRef, useState } from 'react'
import {
  apiAuditCrossAssetBundle,
  apiFetchBundleInventory,
  apiUpscaleAsset,
  saveStudioWorkspaceConfig,
} from '@/lib/api'
import { createDefaultPaperDollRig } from '@/lib/paperDollRig'
import type { NotifyInput } from '@/lib/notifications'
import {
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_PAPER_DOLL_SOCKETS,
  type AssetUpscaleResult,
  type AssetUpscaleTargetSize,
  type BundleInventoryResponse,
  type ColorGradeConfig,
  type CrossAssetStyleAudit,
  type ModelSettings,
  type ModularBaseBody,
  type ModularEquipmentPart,
  type PaperDollRigConfig,
  type SyncExportFilePayload,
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
  addCost: (delta: { imageCalls?: number; textCalls?: number; videoCalls?: number; estimatedUsd?: number }) => void
  notify: (input: NotifyInput) => void
  syncFilesToEngineDir: (params: {
    files: SyncExportFilePayload[]
    subfolderSlug: string
    busyLabel: string
    noun: string
    warningDetail: string
  }) => Promise<unknown>
  onAfterUpscaleRefresh: (kind: UpscalableAssetKind, id: string) => Promise<void>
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
  onAfterUpscaleRefresh,
}: UseBundleStudioParams) {
  const [globalColorGrade, setGlobalColorGrade] = useState<ColorGradeConfig>({
    ...DEFAULT_COLOR_GRADE_CONFIG,
  })
  const [paperDollRig, setPaperDollRig] = useState<PaperDollRigConfig>({
    baseBodyId: null,
    equippedPartIds: {},
    sockets: { ...DEFAULT_PAPER_DOLL_SOCKETS },
  })
  const [bundleInventory, setBundleInventory] = useState<BundleInventoryResponse | null>(null)
  const [inventoryLoading, setInventoryLoading] = useState(false)
  const [bundleAudit, setBundleAudit] = useState<CrossAssetStyleAudit | null>(null)
  const [upscalingKey, setUpscalingKey] = useState<string | null>(null)

  const hydratedRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)

  const hydrateFromWorkspaceConfig = useCallback(
    (wsCfg: {
      globalColorGrade?: ColorGradeConfig
      paperDollRig?: PaperDollRigConfig
      lastBundleAudit?: CrossAssetStyleAudit | null
    }) => {
      if (wsCfg.globalColorGrade) {
        setGlobalColorGrade({ ...DEFAULT_COLOR_GRADE_CONFIG, ...wsCfg.globalColorGrade })
      }
      if (wsCfg.paperDollRig) {
        setPaperDollRig({
          baseBodyId: wsCfg.paperDollRig.baseBodyId ?? null,
          equippedPartIds: wsCfg.paperDollRig.equippedPartIds || {},
          sockets: { ...DEFAULT_PAPER_DOLL_SOCKETS, ...(wsCfg.paperDollRig.sockets || {}) },
        })
      }
      if (wsCfg.lastBundleAudit) {
        setBundleAudit(wsCfg.lastBundleAudit)
      }
      hydratedRef.current = true
    },
    []
  )

  // Auto-seed Paper-Doll rig from Phase 2 bodies/parts when empty
  useEffect(() => {
    if (modularBodies.length === 0 && modularParts.length === 0) return
    setPaperDollRig((prev) => {
      const validBody = prev.baseBodyId && modularBodies.some((b) => b.id === prev.baseBodyId)
      const hasEquipped = Object.values(prev.equippedPartIds || {}).some((pid) =>
        modularParts.some((p) => p.id === pid)
      )
      if (validBody && hasEquipped) return prev
      const seeded = createDefaultPaperDollRig(modularBodies, modularParts)
      return {
        baseBodyId: validBody ? prev.baseBodyId : seeded.baseBodyId,
        equippedPartIds: hasEquipped ? prev.equippedPartIds : seeded.equippedPartIds,
        sockets: prev.sockets || seeded.sockets,
      }
    })
  }, [modularBodies, modularParts])

  // Debounced workspace persistence for global LUT & Paper-Doll rig transforms
  const scheduleWorkspacePersist = useCallback(
    (patch: { globalColorGrade?: ColorGradeConfig; paperDollRig?: PaperDollRigConfig }) => {
      if (!hydratedRef.current) return
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = window.setTimeout(() => {
        void saveStudioWorkspaceConfig(patch).catch(() => {})
      }, 450)
    },
    []
  )

  const handleUpdateColorGrade = useCallback(
    (next: ColorGradeConfig) => {
      setGlobalColorGrade(next)
      scheduleWorkspacePersist({ globalColorGrade: next })
    },
    [scheduleWorkspacePersist]
  )

  const handleUpdatePaperDollRig = useCallback(
    (next: PaperDollRigConfig) => {
      setPaperDollRig(next)
      scheduleWorkspacePersist({ paperDollRig: next })
    },
    [scheduleWorkspacePersist]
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
      setBundleAudit(res.audit)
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
  }, [globalStylePackId, models, addCost, notify, setErrorBanner, setBusy, setBusyLabel])

  const handleUpscaleAsset = useCallback(
    async (params: {
      assetKind: UpscalableAssetKind
      assetId: string
      assetName: string
      targetSize: AssetUpscaleTargetSize
    }): Promise<AssetUpscaleResult | null> => {
      const key = `${params.assetKind}:${params.assetId}`
      setErrorBanner(null)
      setUpscalingKey(key)
      setBusy(true)
      setBusyLabel(
        `Nano Banana 3 正在无损超分「${params.assetName}」至 ${params.targetSize}（约 25–60 秒）…`
      )
      const started = Date.now()
      try {
        const res = await apiUpscaleAsset({
          assetKind: params.assetKind,
          assetId: params.assetId,
          targetSize: params.targetSize,
        })
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        await onAfterUpscaleRefresh(params.assetKind, params.assetId)
        await refreshBundleInventory(globalStylePackId || null)
        notify({
          level: 'success',
          title: `无损超分完成「${params.assetName}」`,
          detail: `${res.beforeWidth}×${res.beforeHeight} → ${res.afterWidth}×${res.afterHeight}（原生透明通道已保留）`,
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
      onAfterUpscaleRefresh,
      refreshBundleInventory,
      setBusy,
      setBusyLabel,
      setErrorBanner,
    ]
  )

  const handleSyncExportFullBundle = useCallback(
    async (files: SyncExportFilePayload[], subfolderSlug: string) => {
      await syncFilesToEngineDir({
        files,
        subfolderSlug,
        busyLabel: '正在同步全品类游戏资产整包（含 LUT / 骨架 / 场景 / 道具 / UI）到本地工程…',
        noun: '整包资产',
        warningDetail: '在设置弹窗中填入本地 Godot/Unity 工程绝对路径后，即可一键同步全品类整包。',
      })
    },
    [syncFilesToEngineDir]
  )

  return {
    globalColorGrade,
    handleUpdateColorGrade,
    paperDollRig,
    handleUpdatePaperDollRig,
    bundleInventory,
    inventoryLoading,
    refreshBundleInventory,
    bundleAudit,
    upscalingKey,
    hydrateFromWorkspaceConfig,
    handleRunBundleAudit,
    handleUpscaleAsset,
    handleSyncExportFullBundle,
  }
}
