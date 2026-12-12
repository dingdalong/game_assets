import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, PackageCheck } from 'lucide-react'
import { Navigate, useNavigate, useOutletContext, useParams } from 'react-router'
import { toast } from 'sonner'
import {
  BUNDLE_STEPS,
  isValidStepId,
  resolveSteps,
  type BundleStepId,
} from '@shared/pipelines'
import {
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  normalizeStyleCapabilities,
  type AssetKind,
  type AssetUpscaleTargetSize,
  type ColorGradeConfig,
  type ColorGradePresetId,
  type PropIconAsset,
  type SceneRecord,
  type SyncExportConfig,
  type SyncExportResult,
  type UiAsset,
} from '@shared/types'
import { usePrefsStore } from '@/app/prefsStore'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'
import {
  buildFullGameBundleFiles,
  exportFullGameBundleZipBlob,
  syncBundleFilesViaTrpc,
  type FullGameBundleSelection,
} from '@/lib/bundleExport'
import { getColorGradePresetConfig } from '@/lib/colorGrading'
import { formatErrorMessage } from '@/lib/format'
import type { AppShellContext } from '@/shell/AppShell'
import { AssetList, type AssetListItem } from '@/shell/AssetList'
import { InspectorTabs } from '@/shell/InspectorTabs'
import { WorkshopShell } from '@/shell/WorkshopShell'
import type { BlockedDeleteInfo } from './components/AssetUpscaleCard'
import { useAssetJobs } from '@/workshops/shared/useAssetJobs'
import { useDebouncedDraftAutosave } from '@/workshops/shared/useDebouncedDraftAutosave'
import { usePaperDollRigAutosave } from '@/workshops/shared/usePaperDollRigAutosave'
import { WorkshopNoKeyBanner } from '@/workshops/shared/WorkshopChrome'
import { BundleExportTab } from './inspector/BundleExportTab'
import { BundleGradeTab } from './inspector/BundleGradeTab'
import { BundleParamsTab } from './inspector/BundleParamsTab'
import { BundleVersionsActionsTab } from './inspector/BundleVersionsActionsTab'
import { AuditStep } from './steps/AuditStep'
import { ExportStep } from './steps/ExportStep'
import { GradeStep } from './steps/GradeStep'
import {
  BUNDLE_WORKSHOP_LABELS,
  buildBundleAssetDeepLink,
  computeBundleProgress,
  evaluateUpscaleTargetState,
  formatResolutionTier,
  mapManifestEntryToBundleAssetItem,
  slugifyBundleName,
  triggerBlobDownload,
  type BundleAssetCounts,
  type BundleAssetItem,
  type BundleWorkshopCategory,
  type BundleWorkshopFilter,
} from './bundleHelpers'

function mapPropSummaryToAsset(
  summary: Awaited<ReturnType<typeof trpcClient.prop.list.query>>[number]
): PropIconAsset {
  return {
    version: 1,
    id: summary.id,
    name: summary.name,
    category: summary.category,
    framing: summary.framing,
    rarityHint: summary.rarityHint,
    worldHeightRatio: summary.worldHeightRatio,
    sheetCols: summary.sheetCols,
    sheetRows: summary.sheetRows,
    frameCount: summary.frameCount,
    fps: summary.fps,
    prompt: summary.prompt,
    paletteNote: summary.paletteNote,
    stylePackId: summary.stylePackId,
    perspective: summary.perspective,
    isPixelStyle: summary.isPixelStyle,
    file: summary.file,
    imageUrl: summary.imageUrl,
    variants: summary.variants,
    lastAudit: summary.lastAudit ?? null,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  }
}

function mapUiSummaryToAsset(
  summary: Awaited<ReturnType<typeof trpcClient.ui.list.query>>[number]
): UiAsset {
  return {
    version: 1,
    id: summary.id,
    name: summary.name,
    category: summary.category,
    outputMode: summary.outputMode,
    aspectRatio: summary.aspectRatio,
    prompt: '',
    stylePackId: summary.stylePackId,
    isPixelStyle: summary.isPixelStyle,
    file: 'image.png',
    imageUrl: summary.imageUrl,
    svgUrl: summary.svgUrl,
    svgGroupCount: summary.svgGroupCount,
    sliceMargins: summary.sliceMargins,
    lastAudit: null,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
  }
}

const DEFAULT_EXPORT_SELECTION: FullGameBundleSelection = {
  includeCharacters: true,
  includeModularRig: true,
  includeScenes: true,
  includeProps: true,
  includeUi: true,
  includeColorGrading: true,
  bakeColorGradeIntoPngs: false,
  targetEngine: 'all',
}

/**
 * Unified 3-Step Global Bundle Workbench (① 体检 audit → ② 调色 grade → ③ 导出 export).
 * Built on `WorkshopShell` + `StepRail` + `AssetList` + 4-tab `InspectorTabs`,
 * backed by registry-driven `trpc.bundle.*`, SSE background jobs (`bundle.audit`, `bundle.upscale`),
 * L-024 8K source gating, L-013 Retina composite previews, and 2MB-safe chunked `bundle.syncExport`.
 */
export function BundleWorkshop() {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const params = useParams()
  const { openSettings } = useOutletContext<AppShellContext>()
  const setStoredInspectorTab = usePrefsStore((s) => s.setInspectorTab)

  const gameId = params.gameId ?? null
  const rawStep = params.step ?? null
  const hasInvalidStep = Boolean(rawStep && !isValidStepId(BUNDLE_STEPS, rawStep))
  const currentStep: BundleStepId =
    rawStep && isValidStepId(BUNDLE_STEPS, rawStep) ? rawStep : 'audit'

  // ---------------- Core Queries (ALL Hooks strictly before any early return!) ----------------

  const statusQuery = useQuery(trpcApi.system.status.queryOptions())

  const manifestQuery = useQuery({
    ...trpcApi.bundle.manifest.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 4_000,
  })

  const gameQuery = useQuery({
    ...trpcApi.games.get.queryOptions({ id: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const stylePackId =
    manifestQuery.data?.stylePackId ?? gameQuery.data?.game.stylePackId ?? null
  const stylePackQuery = useQuery({
    ...trpcApi.styles.get.queryOptions({ id: stylePackId ?? '__none__' }),
    enabled: Boolean(stylePackId),
    staleTime: 30_000,
  })

  const charactersQuery = useQuery({
    ...trpcApi.character.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const modularOverviewQuery = useQuery({
    ...trpcApi.modular.overview.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const scenesQuery = useQuery({
    ...trpcApi.scene.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const propListQuery = useQuery({
    ...trpcApi.prop.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const uiListQuery = useQuery({
    ...trpcApi.ui.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const sceneSummaries = scenesQuery.data ?? []
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null)
  const effectiveSceneId = useMemo(() => {
    if (selectedSceneId && sceneSummaries.some((s) => s.id === selectedSceneId)) {
      return selectedSceneId
    }
    const lastSceneId = gameQuery.data?.game.lastOpenedSceneId
    if (lastSceneId && sceneSummaries.some((s) => s.id === lastSceneId)) {
      return lastSceneId
    }
    return sceneSummaries[0]?.id ?? null
  }, [selectedSceneId, sceneSummaries, gameQuery.data?.game.lastOpenedSceneId])

  const activeSceneQuery = useQuery({
    ...trpcApi.scene.get.queryOptions({
      gameId: gameId ?? '__none__',
      id: effectiveSceneId ?? '__none__',
      recordLastOpened: false,
    }),
    enabled: Boolean(gameId && effectiveSceneId),
    staleTime: 15_000,
  })

  const apiKeyMissing = statusQuery.data !== undefined && !statusQuery.data.configured

  const activeStylePack = stylePackQuery.data ?? null
  const isPixelStyle =
    manifestQuery.data?.isPixelStyle ?? activeStylePack?.techSpecs.artRoute === 'pixel'
  const effectiveCapabilities = useMemo(() => {
    if (activeStylePack) {
      return normalizeStyleCapabilities(
        activeStylePack.techSpecs.artRoute,
        activeStylePack.capabilities,
        activeStylePack.techSpecs.defaultSpriteSize
      )
    }
    return isPixelStyle ? DEFAULT_PIXEL_STYLE_CAPABILITIES : DEFAULT_HD_STYLE_CAPABILITIES
  }, [activeStylePack, isPixelStyle])

  const allowGlobalLut = effectiveCapabilities.allowGlobalLut
  const isPixelUpscaleRoute =
    (manifestQuery.data?.upscaleMode ?? effectiveCapabilities.upscaleMode) === 'pixel_nearest'

  // ---------------- Background Jobs (`bundle.audit` & `bundle.upscale`) ----------------

  const rawJobs = useAssetJobs({
    scope: gameId ? { kind: 'game', gameId } : null,
    workshop: 'bundle',
  })
  const jobsState = useMemo(() => {
    const upscalingKeys = new Set(Object.keys(rawJobs.runningJobsByAssetId))
    return {
      activeJobs: rawJobs.activeJobs,
      auditJob: rawJobs.findActive('bundle.audit'),
      upscalingKeys,
      runningJobsByAssetKey: rawJobs.runningJobsByAssetId,
      cancelJob: rawJobs.cancelJob,
      retryJob: rawJobs.retryJob,
    }
  }, [rawJobs])

  // ---------------- Local UI & Autosave State ----------------

  const [workshopFilter, setWorkshopFilter] = useState<BundleWorkshopFilter>('all')
  const [selectedAssetKey, setSelectedAssetKey] = useState<string | null>(null)
  const [managingKey, setManagingKey] = useState<string | null>(null)
  const [cleaningOrphans, setCleaningOrphans] = useState(false)
  const [startingAudit, setStartingAudit] = useState(false)
  const [blockedDeleteMap, setBlockedDeleteMap] = useState<Record<string, BlockedDeleteInfo>>({})
  const [exportSelection, setExportSelection] =
    useState<FullGameBundleSelection>(DEFAULT_EXPORT_SELECTION)
  const [isExportRunning, setIsExportRunning] = useState(false)
  const [exportProgress, setExportProgress] = useState('')
  const [hasExportedLocal, setHasExportedLocal] = useState(false)

  // Debounced + flush-on-unmount ColorGrade persistence via shared `useDebouncedDraftAutosave`
  const serverColorGrade = manifestQuery.data?.colorGrade ?? gameQuery.data?.game.colorGrade
  const serverColorGradeEntry = useMemo(
    () =>
      gameId
        ? {
            id: gameId,
            grade: serverColorGrade
              ? { ...DEFAULT_COLOR_GRADE_CONFIG, ...serverColorGrade }
              : { ...DEFAULT_COLOR_GRADE_CONFIG },
          }
        : null,
    [gameId, serverColorGrade]
  )

  const {
    draft: colorGradeEntryDraft,
    saveStatus: gradeSaveStatus,
    updateDraft: updateColorGradeEntry,
  } = useDebouncedDraftAutosave<
    { id: string; grade: ColorGradeConfig },
    { id: string; grade: ColorGradeConfig },
    { gameId: string; colorGrade: ColorGradeConfig }
  >({
    serverView: serverColorGradeEntry,
    resolvedId: gameId,
    debounceMs: 420,
    disabled: !allowGlobalLut,
    keepaliveUrl: '/api/trpc/bundle.updateColorGrade',
    keepaliveLabel: (snap) => `bundle.updateColorGrade(${snap.id})`,
    buildPayload: (snap) => ({ gameId: snap.id, colorGrade: snap.grade }),
    persist: async (snap) => {
      await trpcClient.bundle.updateColorGrade.mutate({
        gameId: snap.id,
        colorGrade: snap.grade,
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.bundle.manifest.queryKey({ gameId: snap.id }),
      })
      void queryClient.invalidateQueries({
        queryKey: trpc.games.get.queryKey({ id: snap.id }),
      })
      return snap
    },
    mergeOnRefresh: (_server, dirty) => dirty,
  })

  const colorGrade =
    colorGradeEntryDraft?.id === gameId
      ? colorGradeEntryDraft.grade
      : (serverColorGradeEntry?.grade ?? DEFAULT_COLOR_GRADE_CONFIG)

  const updateColorGrade = useCallback(
    (next: ColorGradeConfig) => {
      updateColorGradeEntry((prev) => ({ id: prev.id, grade: next }))
    },
    [updateColorGradeEntry]
  )

  const effectiveColorGrade = useMemo<ColorGradeConfig>(
    () => (allowGlobalLut ? colorGrade : { ...colorGrade, enabled: false }),
    [allowGlobalLut, colorGrade]
  )

  // Paper-Doll Rig persistence (`trpc.bundle.updatePaperDollRig`)
  const modularBodies = modularOverviewQuery.data?.bodies ?? []
  const modularParts = modularOverviewQuery.data?.parts ?? []
  const modularComposites = modularOverviewQuery.data?.composites ?? []

  const { paperDollRig, handlePaperDollRigChange } = usePaperDollRigAutosave({
    gameId,
    serverRig: manifestQuery.data?.paperDollRig,
    bodies: modularBodies,
    parts: modularParts,
    debounceMs: 420,
    keepaliveUrl: '/api/trpc/bundle.updatePaperDollRig',
    keepaliveLabelPrefix: 'bundle.updatePaperDollRig',
    validateEquippedParts: true,
    persist: async (targetGameId, nextRig) => {
      await trpcClient.bundle.updatePaperDollRig.mutate({
        gameId: targetGameId,
        paperDollRig: nextRig,
      })
    },
  })

  // ---------------- Derived Manifest Items, Counts & Selection ----------------

  const manifestItems = useMemo<BundleAssetItem[]>(() => {
    const raw = manifestQuery.data?.items ?? []
    return raw.map((entry) => mapManifestEntryToBundleAssetItem(entry, isPixelStyle))
  }, [manifestQuery.data?.items, isPixelStyle])

  const counts = useMemo<BundleAssetCounts>(() => {
    if (manifestQuery.data?.counts) return manifestQuery.data.counts
    return { character: 0, modular: 0, scene: 0, prop: 0, ui: 0, total: 0 }
  }, [manifestQuery.data?.counts])

  const orphanCharacters = manifestQuery.data?.orphanCharacters ?? []
  const bundleAudit =
    manifestQuery.data?.lastBundleAudit ?? gameQuery.data?.game.lastBundleAudit ?? null

  // Keep a valid selectedAssetKey when manifest loads or updates
  useEffect(() => {
    if (manifestItems.length === 0) {
      if (selectedAssetKey !== null) setSelectedAssetKey(null)
      return
    }
    if (!selectedAssetKey || !manifestItems.some((item) => item.key === selectedAssetKey)) {
      setSelectedAssetKey(manifestItems[0].key)
    }
  }, [manifestItems, selectedAssetKey])

  const selectedAsset = useMemo(
    () => manifestItems.find((item) => item.key === selectedAssetKey) ?? null,
    [manifestItems, selectedAssetKey]
  )

  // Mapped cross-workshop arrays for GradeStep & ExportStep
  const characters = charactersQuery.data ?? []
  const propAssets = useMemo(
    () => (propListQuery.data ?? []).map(mapPropSummaryToAsset),
    [propListQuery.data]
  )
  const uiAssets = useMemo(
    () => (uiListQuery.data ?? []).map(mapUiSummaryToAsset),
    [uiListQuery.data]
  )
  const activeScene: SceneRecord | null = activeSceneQuery.data ?? null

  // Pipeline steps
  const bundleProgress = useMemo(
    () =>
      computeBundleProgress({
        lastAudit: bundleAudit,
        colorGrade: effectiveColorGrade,
        hasExported: hasExportedLocal,
        serverProgress: manifestQuery.data?.progress,
      }),
    [bundleAudit, effectiveColorGrade, hasExportedLocal, manifestQuery.data?.progress]
  )
  const resolvedSteps = useMemo(
    () => resolveSteps(BUNDLE_STEPS, bundleProgress),
    [bundleProgress]
  )

  // ---------------- Cache Invalidation & Navigation Helpers ----------------

  const invalidateAfterMutation = useCallback(
    async (kind?: AssetKind) => {
      if (!gameId) return
      const tasks: Promise<unknown>[] = [
        queryClient.invalidateQueries({ queryKey: trpc.bundle.manifest.queryKey({ gameId }) }),
        queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.games.get.queryKey({ id: gameId }) }),
      ]
      if (!kind || kind === 'character') {
        tasks.push(
          queryClient.invalidateQueries({ queryKey: trpc.character.list.queryKey({ gameId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.character.get.queryKey() })
        )
      }
      if (!kind || kind === 'modular') {
        tasks.push(
          queryClient.invalidateQueries({ queryKey: trpc.modular.overview.queryKey({ gameId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.modular.list.queryKey({ gameId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.modular.get.queryKey() })
        )
      }
      if (!kind || kind === 'scene') {
        tasks.push(
          queryClient.invalidateQueries({ queryKey: trpc.scene.list.queryKey({ gameId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.scene.get.queryKey() })
        )
      }
      if (!kind || kind === 'prop') {
        tasks.push(
          queryClient.invalidateQueries({ queryKey: trpc.prop.list.queryKey({ gameId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.prop.get.queryKey() })
        )
      }
      if (!kind || kind === 'ui') {
        tasks.push(
          queryClient.invalidateQueries({ queryKey: trpc.ui.list.queryKey({ gameId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.ui.get.queryKey() })
        )
      }
      await Promise.all(tasks)
    },
    [gameId, queryClient]
  )

  const navigateStep = useCallback(
    (stepId: BundleStepId) => {
      if (!gameId) return
      navigate(`/g/${encodeURIComponent(gameId)}/bundle/${stepId}`)
    },
    [gameId, navigate]
  )

  const handleJumpToWorkshop = useCallback(
    (
      workshop: BundleWorkshopCategory,
      assetId?: string | null,
      slot?: string | null,
      href?: string
    ) => {
      if (href) {
        navigate(href)
        return
      }
      if (!gameId) return
      navigate(buildBundleAssetDeepLink(gameId, workshop, assetId, slot))
    },
    [gameId, navigate]
  )

  const handleOpenStyleLab = useCallback(() => {
    if (stylePackId) {
      navigate(`/styles/${encodeURIComponent(stylePackId)}`)
    } else {
      navigate('/styles')
    }
  }, [navigate, stylePackId])

  // ---------------- Bundle Mutations & Job Triggers ----------------

  const handleRenameAsset = useCallback(
    async (item: BundleAssetItem, nextName: string) => {
      if (!gameId) return
      const trimmed = nextName.trim()
      if (!trimmed || trimmed === item.name) return
      setManagingKey(item.key)
      try {
        await trpcClient.bundle.renameAsset.mutate({
          gameId,
          ref: {
            kind: item.workshop,
            id: item.ref.id,
            slot: item.ref.slot,
          },
          name: trimmed,
        })
        await invalidateAfterMutation(item.workshop)
        toast.success('资产已重命名', { description: `${item.name} → ${trimmed}` })
      } catch (err) {
        toast.error('重命名失败', { description: formatErrorMessage(err) })
      } finally {
        setManagingKey(null)
      }
    },
    [gameId, invalidateAfterMutation]
  )

  const handleRestorePreviousVersion = useCallback(
    async (item: BundleAssetItem) => {
      if (!gameId) return
      setManagingKey(item.key)
      try {
        const res = await trpcClient.bundle.restorePreviousVersion.mutate({
          gameId,
          ref: {
            kind: item.workshop,
            id: item.ref.id,
            slot: item.ref.slot,
          },
        })
        await invalidateAfterMutation(item.workshop)
        toast.success(`已恢复「${item.name}」上一版`, {
          description: `当前生效：v${res.activeVersionNumber} · ${res.activeVersionLabel}（共 ${res.versionCount} 版）`,
        })
      } catch (err) {
        toast.error('恢复上一版失败', { description: formatErrorMessage(err) })
      } finally {
        setManagingKey(null)
      }
    },
    [gameId, invalidateAfterMutation]
  )

  const handleDeleteAsset = useCallback(
    async (item: BundleAssetItem, force = false) => {
      if (!gameId) return
      setManagingKey(item.key)
      try {
        const res = await trpcClient.bundle.deleteAsset.mutate({
          gameId,
          ref: {
            kind: item.workshop,
            id: item.ref.id,
            slot: item.ref.slot,
          },
          force,
        })
        if (!res.ok) {
          setBlockedDeleteMap((prev) => ({
            ...prev,
            [item.key]: {
              message: res.message,
              refs: res.blockedBy.map((b) => ({
                ref: b.ref,
                kind: b.ref.kind,
                id: b.ref.id,
                name: b.name,
                relation: b.label || b.relation,
              })),
            },
          }))
          toast.warning('已触发血缘删除保护', { description: res.message })
          return
        }
        setBlockedDeleteMap((prev) => {
          const next = { ...prev }
          delete next[item.key]
          return next
        })
        await invalidateAfterMutation(item.workshop)
        toast.success('资产已删除', { description: res.message })
      } catch (err) {
        toast.error('删除资产失败', { description: formatErrorMessage(err) })
      } finally {
        setManagingKey(null)
      }
    },
    [gameId, invalidateAfterMutation]
  )

  const handleCleanupOrphans = useCallback(async () => {
    if (!gameId) return
    setCleaningOrphans(true)
    try {
      const res = await trpcClient.bundle.cleanupOrphans.mutate({ gameId })
      await invalidateAfterMutation('character')
      toast.success('空壳角色草稿已清理', { description: res.message })
    } catch (err) {
      toast.error('清理空壳草稿失败', { description: formatErrorMessage(err) })
    } finally {
      setCleaningOrphans(false)
    }
  }, [gameId, invalidateAfterMutation])

  const handleStartUpscale = useCallback(
    async (item: BundleAssetItem, targetResolution: AssetUpscaleTargetSize) => {
      if (!gameId) return
      const evaluation = evaluateUpscaleTargetState(item.width, item.height, targetResolution, {
        apiKeyMissing,
        canUpscale: item.canUpscale,
      })
      if (evaluation.disabled) {
        toast.warning('无法启动超分', { description: evaluation.reason })
        return
      }
      try {
        await trpcClient.bundle.startUpscale.mutate({
          gameId,
          ref: {
            kind: item.workshop,
            id: item.ref.id,
            slot: item.ref.slot,
          },
          targetResolution,
        })
        toast.info(`已启动「${item.name}」超分任务`, {
          description: `目标档位：${targetResolution}，可在底部任务托盘查看进度或取消`,
        })
      } catch (err) {
        toast.error(`启动「${item.name}」超分失败`, { description: formatErrorMessage(err) })
      }
    },
    [gameId, apiKeyMissing]
  )

  const handleStartAudit = useCallback(async () => {
    if (!gameId || apiKeyMissing) return
    setStartingAudit(true)
    try {
      await trpcClient.bundle.startAudit.mutate({ gameId })
      toast.info('已启动跨资产画风体检任务', {
        description: '服务端正在拼合全品类样本并评估画风统一性…',
      })
    } catch (err) {
      toast.error('启动跨资产体检失败', { description: formatErrorMessage(err) })
    } finally {
      setStartingAudit(false)
    }
  }, [gameId, apiKeyMissing])

  const handleApplyRecommendedPreset = useCallback(
    (presetId: Exclude<ColorGradePresetId, 'custom'>) => {
      if (!allowGlobalLut) {
        toast.warning('当前项目风格未开放全局 LUT 调色能力')
        return
      }
      updateColorGrade(getColorGradePresetConfig(presetId))
      navigateStep('grade')
    },
    [allowGlobalLut, updateColorGrade, navigateStep]
  )

  // ---------------- Full-Game Bundle Export & 2MB-Safe Local Sync ----------------

  const subfolderSlug = useMemo(
    () => slugifyBundleName(activeStylePack?.name || manifestQuery.data?.gameName, 'pixelforge_game'),
    [activeStylePack?.name, manifestQuery.data?.gameName]
  )

  const prepareFullBundleFiles = useCallback(async () => {
    if (!gameId) {
      throw new Error('缺少游戏项目 ID，无法打包导出。')
    }
    setExportProgress('正在收集 5 大工坊完整资产与场景分层…')
    let scenesToExport: SceneRecord[] = []
    if (exportSelection.includeScenes && sceneSummaries.length > 0) {
      const loaded = await Promise.all(
        sceneSummaries.map((sc) =>
          trpcClient.scene.get
            .query({ gameId, id: sc.id, recordLastOpened: false })
            .catch(() => null)
        )
      )
      scenesToExport = loaded.filter((sc): sc is NonNullable<typeof sc> => sc !== null)
    }
    if (scenesToExport.length === 0 && activeScene?.id) {
      scenesToExport = [activeScene]
    }

    return buildFullGameBundleFiles({
      gameId,
      selection: exportSelection,
      stylePack: activeStylePack,
      colorGrade: effectiveColorGrade,
      characters,
      modularBodies,
      modularParts,
      modularComposites,
      paperDollRig,
      scenes: scenesToExport,
      props: propAssets,
      uiAssets,
      onProgress: setExportProgress,
    })
  }, [
    gameId,
    exportSelection,
    sceneSummaries,
    activeScene,
    activeStylePack,
    effectiveColorGrade,
    characters,
    modularBodies,
    modularParts,
    modularComposites,
    paperDollRig,
    propAssets,
    uiAssets,
  ])

  const handleDownloadFullBundleZip = useCallback(async () => {
    setIsExportRunning(true)
    setExportProgress('正在收集跨工坊全品类资产…')
    try {
      const { files } = await prepareFullBundleFiles()
      setExportProgress(`正在压缩 ${files.length} 个文件为完整工程 ZIP…`)
      const blob = await exportFullGameBundleZipBlob(files)
      triggerBlobDownload(blob, `${subfolderSlug}_full_game_bundle.zip`)
      setHasExportedLocal(true)
      toast.success('全品类游戏整包 ZIP 已生成', {
        description: `共打包 ${files.length} 个文件`,
      })
    } catch (err) {
      toast.error('打包整包 ZIP 失败', { description: formatErrorMessage(err) })
    } finally {
      setIsExportRunning(false)
      setExportProgress('')
    }
  }, [prepareFullBundleFiles, subfolderSlug])

  const handleSyncBundleToDisk = useCallback(
    async (config: SyncExportConfig): Promise<SyncExportResult | null> => {
      if (!gameId) return null
      setIsExportRunning(true)
      setExportProgress('正在准备全品类整包同步文件…')
      try {
        const { files } = await prepareFullBundleFiles()
        const result = await syncBundleFilesViaTrpc({
          gameId,
          targetDir: config.targetDir,
          createSubfolder: config.createSubfolder,
          subfolderSlug,
          files,
          onProgress: setExportProgress,
        })
        setHasExportedLocal(true)
        void queryClient.invalidateQueries({
          queryKey: trpc.bundle.manifest.queryKey({ gameId }),
        })
        toast.success(`已同步 ${result.writtenFiles.length} 个整包文件到本地工程`, {
          description: result.outputDir,
        })
        return result
      } catch (err) {
        toast.error('同步整包到本地目录失败', { description: formatErrorMessage(err) })
        throw err
      } finally {
        setIsExportRunning(false)
        setExportProgress('')
      }
    },
    [gameId, prepareFullBundleFiles, subfolderSlug, queryClient]
  )

  // ---------------- Left AssetList Items ----------------

  const filteredAssetListItems = useMemo<AssetListItem[]>(() => {
    const list =
      workshopFilter === 'all'
        ? manifestItems
        : manifestItems.filter((item) => item.workshop === workshopFilter)

    return list.map((item) => {
      const running = jobsState.runningJobsByAssetKey[item.key]
      const tier = formatResolutionTier(item.width, item.height)
      const refSuffix = item.downstreamRefs.length > 0 ? ` · ${item.downstreamRefs.length}引用` : ''
      return {
        id: item.key,
        name: item.name,
        subtitle: `${tier} · ${item.versionCount}版${refSuffix}`,
        thumbnailUrl: item.imageUrl,
        pixelatedThumbnail: isPixelStyle,
        badge: BUNDLE_WORKSHOP_LABELS[item.workshop],
        tags: [item.categoryLabel, item.ref.id, item.ref.slot ?? ''].filter(Boolean),
        runningJobsCount: running?.count ?? 0,
        runningJobLabel: running?.label,
        updatedAt: item.updatedAt,
      }
    })
  }, [manifestItems, workshopFilter, jobsState.runningJobsByAssetKey, isPixelStyle])

  // ---------------- Early Route Guards (strictly AFTER all hooks!) ----------------

  if (!gameId) {
    return <Navigate to="/" replace />
  }

  if (hasInvalidStep) {
    return <Navigate to={`/g/${encodeURIComponent(gameId)}/bundle/audit`} replace />
  }

  const assetListFilterPills = (
    <div className="flex flex-wrap gap-1">
      {(
        [
          { id: 'all', label: '全部' },
          { id: 'character', label: '角色' },
          { id: 'modular', label: '体模' },
          { id: 'scene', label: '场景' },
          { id: 'prop', label: '道具' },
          { id: 'ui', label: 'UI' },
        ] as const
      ).map((pill) => (
        <button
          key={pill.id}
          type="button"
          aria-pressed={workshopFilter === pill.id}
          onClick={() => setWorkshopFilter(pill.id)}
          className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
            workshopFilter === pill.id
              ? 'bg-teal-500/20 text-teal-200 ring-1 ring-teal-400/40'
              : 'bg-[#090C13] text-slate-400 hover:text-slate-200'
          }`}
        >
          {pill.label}
        </button>
      ))}
    </div>
  )

  const leftAssetList = (
    <AssetList
      title="全游戏资产"
      items={filteredAssetListItems}
      selectedId={selectedAssetKey}
      onSelect={(key) => {
        setSelectedAssetKey(key)
        if (currentStep === 'audit') {
          setStoredInspectorTab('versions')
        }
      }}
      searchPlaceholder="搜索资产名、分类或 ID…"
      loading={manifestQuery.isLoading}
      emptyText="当前游戏项目尚未生成资产，先在角色/场景/道具/UI 工坊创作后再来整包体检与交付。"
      emptySearchText="没有匹配的资产"
      headerExtra={assetListFilterPills}
    />
  )

  const rightInspector = (
    <InspectorTabs
      tabsMeta={{
        params: { label: '参数' },
        post: {
          label: '调色',
          badge: effectiveColorGrade.enabled ? '启' : undefined,
        },
        versions: {
          label: '版本',
          badge: selectedAsset ? selectedAsset.versionCount : undefined,
        },
        export: { label: '导出' },
      }}
      paramsContent={
        <BundleParamsTab
          selectedAsset={selectedAsset}
          activeStylePack={activeStylePack}
          capabilities={effectiveCapabilities}
          counts={counts}
          auditJob={jobsState.auditJob}
          activeJobs={jobsState.activeJobs}
          isStartingAudit={startingAudit}
          apiKeyMissing={apiKeyMissing}
          onStartAudit={handleStartAudit}
          onCancelJob={jobsState.cancelJob}
          onJumpToSelectedWorkshop={() => {
            if (!selectedAsset) return
            handleJumpToWorkshop(
              selectedAsset.workshop,
              selectedAsset.ref.id,
              selectedAsset.ref.slot,
              selectedAsset.href
            )
          }}
          onOpenStyleLab={handleOpenStyleLab}
        />
      }
      postContent={
        <BundleGradeTab
          colorGrade={colorGrade}
          onChange={updateColorGrade}
          allowGlobalLut={allowGlobalLut}
          stylePackName={activeStylePack?.name ?? manifestQuery.data?.stylePackName}
          saveStatus={gradeSaveStatus}
          onOpenStyleLab={handleOpenStyleLab}
        />
      }
      versionsContent={
        <BundleVersionsActionsTab
          selectedAsset={selectedAsset}
          isPixelUpscaleRoute={isPixelUpscaleRoute}
          activeJobs={jobsState.activeJobs}
          upscalingKeys={jobsState.upscalingKeys}
          managingKey={managingKey}
          blockedDelete={selectedAsset ? (blockedDeleteMap[selectedAsset.key] ?? null) : null}
          apiKeyMissing={apiKeyMissing}
          onClearBlockedDelete={() => {
            if (!selectedAsset) return
            setBlockedDeleteMap((prev) => {
              const next = { ...prev }
              delete next[selectedAsset.key]
              return next
            })
          }}
          onRename={(nextName) =>
            selectedAsset ? handleRenameAsset(selectedAsset, nextName) : Promise.resolve()
          }
          onRestorePrevious={() =>
            selectedAsset ? handleRestorePreviousVersion(selectedAsset) : Promise.resolve()
          }
          onDelete={(force) =>
            selectedAsset ? handleDeleteAsset(selectedAsset, force) : Promise.resolve()
          }
          onStartUpscale={(target) =>
            selectedAsset ? handleStartUpscale(selectedAsset, target) : Promise.resolve()
          }
          onJumpToWorkshop={() => {
            if (!selectedAsset) return
            handleJumpToWorkshop(
              selectedAsset.workshop,
              selectedAsset.ref.id,
              selectedAsset.ref.slot,
              selectedAsset.href
            )
          }}
        />
      }
      exportContent={
        <BundleExportTab
          activeStylePack={activeStylePack}
          effectiveColorGrade={effectiveColorGrade}
          totalAssetsCount={counts.total}
          isExportRunning={isExportRunning}
          exportProgress={exportProgress}
          subfolderSlug={subfolderSlug}
          onDownloadZip={handleDownloadFullBundleZip}
          onSyncToDisk={handleSyncBundleToDisk}
          onGoToExportStep={() => navigateStep('export')}
        />
      }
    />
  )

  return (
    <WorkshopShell
      layoutId="pf-bundle-workshop-v1"
      leftPanelLabel="全游戏资产"
      rightPanelLabel="整包检视器"
      assetList={leftAssetList}
      inspector={rightInspector}
      stepRailProps={{
        steps: resolvedSteps,
        currentStep,
        onSelectStep: navigateStep,
        leftSlot: (
          <div className="flex items-center gap-1.5 pr-1">
            <PackageCheck className="size-4 shrink-0 text-teal-300" aria-hidden="true" />
            <span className="hidden text-xs font-semibold text-slate-200 sm:inline">整包总控</span>
            {manifestQuery.isFetching && (
              <Loader2 className="size-3 animate-spin text-teal-300" aria-hidden="true" />
            )}
          </div>
        ),
      }}
    >
      {apiKeyMissing && (
        <WorkshopNoKeyBanner
          message="当前未配置 Gemini API Key：可本地免费调色、像素放大、管理资产与导出游戏整包（$0）；配置 Key 后解锁 AI 跨资产画风体检与 AI 2K/4K/8K 超分。"
          onOpenSettings={openSettings}
        />
      )}

      {currentStep === 'audit' && (
        <AuditStep
          activeStylePack={activeStylePack}
          items={manifestItems}
          orphanCharacters={orphanCharacters}
          counts={counts}
          workshopFilter={workshopFilter}
          onWorkshopFilterChange={setWorkshopFilter}
          selectedAssetKey={selectedAssetKey}
          onSelectAssetKey={setSelectedAssetKey}
          manifestLoading={manifestQuery.isFetching}
          onRefreshManifest={() => void manifestQuery.refetch()}
          onCleanupOrphans={handleCleanupOrphans}
          cleaningOrphans={cleaningOrphans}
          bundleAudit={bundleAudit}
          auditJob={jobsState.auditJob}
          activeJobs={jobsState.activeJobs}
          isStartingAudit={startingAudit}
          onStartAudit={handleStartAudit}
          onCancelJob={jobsState.cancelJob}
          onApplyRecommendedPreset={handleApplyRecommendedPreset}
          isPixelUpscaleRoute={isPixelUpscaleRoute}
          upscalingKeys={jobsState.upscalingKeys}
          managingKey={managingKey}
          blockedDeleteMap={blockedDeleteMap}
          onClearBlockedDelete={(key) =>
            setBlockedDeleteMap((prev) => {
              const next = { ...prev }
              delete next[key]
              return next
            })
          }
          onRenameAsset={handleRenameAsset}
          onRestorePreviousVersion={handleRestorePreviousVersion}
          onDeleteAsset={handleDeleteAsset}
          onStartUpscale={handleStartUpscale}
          onJumpToWorkshop={handleJumpToWorkshop}
          onGoToGrade={() => navigateStep('grade')}
          apiKeyMissing={apiKeyMissing}
        />
      )}

      {currentStep === 'grade' && (
        <GradeStep
          gameId={gameId}
          activeStylePack={activeStylePack}
          allowGlobalLut={allowGlobalLut}
          colorGrade={colorGrade}
          effectiveColorGrade={effectiveColorGrade}
          onColorGradeChange={updateColorGrade}
          paperDollRig={paperDollRig}
          onPaperDollRigChange={handlePaperDollRigChange}
          characters={characters}
          preferredCharacterId={gameQuery.data?.game.lastOpenedCharacterId ?? null}
          modularBodies={modularBodies}
          modularParts={modularParts}
          scenes={sceneSummaries}
          activeScene={activeScene}
          onSelectScene={(id) => setSelectedSceneId(id)}
          props={propAssets}
          uiAssets={uiAssets}
          active={currentStep === 'grade'}
          onOpenStyleLab={handleOpenStyleLab}
          onJumpToModular={() => handleJumpToWorkshop('modular')}
          onGoToExport={() => navigateStep('export')}
        />
      )}

      {currentStep === 'export' && (
        <ExportStep
          activeStylePack={activeStylePack}
          effectiveColorGrade={effectiveColorGrade}
          selection={exportSelection}
          onSelectionChange={setExportSelection}
          counts={{
            characters: characters.length,
            modularBodies: modularBodies.length,
            modularParts: modularParts.length,
            modularComposites: modularComposites.length,
            scenes: sceneSummaries.length,
            activeSceneName: activeScene?.name ?? null,
            activeSceneLayerCount: activeScene?.layers.length ?? 0,
            props: propAssets.length,
            uiAssets: uiAssets.length,
          }}
          exportProgress={exportProgress}
          isExportRunning={isExportRunning}
          onDownloadZip={handleDownloadFullBundleZip}
          onSyncToDisk={handleSyncBundleToDisk}
          subfolderSlug={subfolderSlug}
        />
      )}
    </WorkshopShell>
  )
}
