import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, FolderPlus, Palette, Sparkles, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  normalizeStyleCapabilities,
  resolveWorldMetrics,
  type GameProject,
  type GeminiImageSize,
  type ModelSettings,
  type ModularBaseBody,
  type ModularCompositeRecord,
  type ModularEquipmentPart,
  type PropIconAsset,
  type SavedProjectSummary,
  type SceneProjectSummary,
  type StudioQualityTier,
  type StudioStatusResponse,
  type StyleCapabilities,
  type StylePack,
  type StylePackSummary,
  type SyncExportConfig,
  type UiAsset,
  type UpscalableAssetKind,
} from '@shared/types'
import { queryClient } from '@/app/queryClient'
import { trpc, trpcClient } from '@/app/trpc'
import {
  apiListProps,
  apiListScenes,
  apiListUiAssets,
  apiLoadGame,
  apiLoadScene,
  fetchStudioStatus,
  fetchStudioWorkspaceConfig,
  saveStudioSettings,
  saveStudioWorkspaceConfig,
  setActiveApiGameId,
} from '@/lib/api'
import {
  StudioTopBar,
  type BundleStep,
  type ModularStep,
  type PropStep,
  type SceneStep,
  type StudioModule,
  type StudioStep,
  type StyleLabStep,
  type UiStep,
} from '@/components/HeaderBar'
import { useBundleStudio } from '@/hooks/useBundleStudio'
import { useCharacterRuntime } from '@/hooks/useCharacterRuntime'
import { createDraftScene, useScenePropUiWorkshops } from '@/hooks/useScenePropUiWorkshops'

// On-demand route-level code splitting for remaining legacy workshop stages (Phase 3–5)
const SceneWorkshopStage = lazy(() =>
  import('@/components/SceneWorkshopStage').then((m) => ({ default: m.SceneWorkshopStage }))
)
const PropIconWorkshopStage = lazy(() =>
  import('@/components/PropIconWorkshopStage').then((m) => ({ default: m.PropIconWorkshopStage }))
)
const UiWorkshopStage = lazy(() =>
  import('@/components/UiWorkshopStage').then((m) => ({ default: m.UiWorkshopStage }))
)
const BundleHubStage = lazy(() =>
  import('@/components/BundleHubStage').then((m) => ({ default: m.BundleHubStage }))
)

export interface LegacyAppProps {
  routeGameId: string | null
  routeModule: StudioModule
  routeDemoMode: boolean
  routeAssetId?: string | null
  routeStep?: string | null
  settingsRevision?: number
  onNavigateModule: (
    mod: StudioModule,
    opts?: { assetId?: string | null; step?: string | null }
  ) => void
  onNavigateGame: (gameId: string, mod?: StudioModule) => void
  onNavigateDemo: (step?: string) => void
  onInvalidGame: () => void
  onOpenSettings: () => void
  onOpenGameDialog: (tab?: 'create' | 'manage', preselectStyleId?: string | null) => void
}

interface LegacyToastInput {
  level: 'info' | 'success' | 'warning' | 'error'
  title: string
  detail?: string
  shortcut?: 'open_settings'
  toast?: boolean
}

function mapRouteStepToSceneStep(step: string): SceneStep | null {
  if (step === 'master' || step === 'concept') return 'concept'
  if (step === 'layers' || step === 'decompose') return 'decompose'
  if (step === 'playtest') return 'playtest'
  return null
}

function mapRouteStepToPropStep(step: string): PropStep | null {
  if (step === 'create' || step === 'inspect' || step === 'export') return step
  return null
}

function mapRouteStepToUiStep(step: string): UiStep | null {
  if (step === 'create' || step === 'preview' || step === 'export') return step
  return null
}

function mapRouteStepToBundleStep(step: string): BundleStep | null {
  if (step === 'audit' || step === 'grade' || step === 'export') return step
  return null
}

const EMPTY_CHARACTER_STEPS: Record<StudioStep, boolean> = {
  concept: false,
  turnaround: false,
  studio: false,
}

const EMPTY_STYLE_STEPS: Record<StyleLabStep, boolean> = {
  configure: false,
  benchmark: false,
  lock: false,
}

const EMPTY_MODULAR_STEPS: Record<ModularStep, boolean> = {
  bodies: false,
  parts: false,
  compose: false,
}

const EMPTY_STYLE_PACKS: StylePackSummary[] = []
const NOOP = () => {}

/**
 * Transitional host for remaining unmigrated legacy workshops (Scene, Prop, UI, Bundle).
 * Character, Style Lab, and Modular workshops now run on dedicated modern routes;
 * Scene / Prop / UI / Bundle consume read-only character/style/modular data via tRPC.
 */
export default function App({
  routeGameId,
  routeModule,
  routeDemoMode,
  routeAssetId = null,
  routeStep = null,
  settingsRevision = 0,
  onNavigateModule,
  onNavigateDemo,
  onInvalidGame,
  onOpenSettings,
  onOpenGameDialog,
}: LegacyAppProps) {
  const [activeModule, setActiveModuleState] = useState<StudioModule>(routeModule)
  const [activeSceneStep, setActiveSceneStep] = useState<SceneStep>(() =>
    routeStep ? (mapRouteStepToSceneStep(routeStep) ?? 'concept') : 'concept'
  )
  const [activePropStep, setActivePropStep] = useState<PropStep>(() =>
    routeStep ? (mapRouteStepToPropStep(routeStep) ?? 'create') : 'create'
  )
  const [activeUiStep, setActiveUiStep] = useState<UiStep>(() =>
    routeStep ? (mapRouteStepToUiStep(routeStep) ?? 'create') : 'create'
  )
  const [activeBundleStep, setActiveBundleStep] = useState<BundleStep>(() =>
    routeStep ? (mapRouteStepToBundleStep(routeStep) ?? 'audit') : 'audit'
  )

  const [activeGame, setActiveGame] = useState<GameProject | null>(null)
  const [activeGameStylePack, setActiveGameStylePack] = useState<StylePack | null>(null)
  const [modularBodies, setModularBodies] = useState<ModularBaseBody[]>([])
  const [modularParts, setModularParts] = useState<ModularEquipmentPart[]>([])
  const [modularComposites, setModularComposites] = useState<ModularCompositeRecord[]>([])
  const [savedProjects, setSavedProjects] = useState<SavedProjectSummary[]>([])
  const [demoMode, setDemoMode] = useState(routeDemoMode)
  const [_status, setStatus] = useState<StudioStatusResponse | null>(null)
  void _status
  const [models, setModels] = useState<ModelSettings>({
    imageModel: 'gemini-nano-banana-3',
    textModel: 'gemini-4-hydrogen',
    videoModel: 'gemini-omni-1.2-flash',
    imageSize: '1K',
    batchImageSize: '1K',
  })
  const [qualityTier, setQualityTier] = useState<StudioQualityTier>('preview_1k')
  const [syncExportConfig, setSyncExportConfig] = useState<SyncExportConfig>({
    targetDir: '',
    preset: 'godot4',
    createSubfolder: true,
  })
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [busyLabel, setBusyLabel] = useState('')

  const loadedWorkspaceKeyRef = useRef<string | null>(null)

  const setSettingsOpen = useCallback(
    (open: boolean) => {
      if (open) onOpenSettings()
    },
    [onOpenSettings]
  )

  const setActiveModule = useCallback(
    (nextMod: StudioModule) => {
      setActiveModuleState(nextMod)
      onNavigateModule(nextMod)
    },
    [onNavigateModule]
  )

  const notify = useCallback(
    (input: LegacyToastInput) => {
      if (input.toast === false) return
      const action =
        input.shortcut === 'open_settings'
          ? {
              label: '打开设置',
              onClick: () => onOpenSettings(),
            }
          : undefined

      const opts = {
        ...(input.detail ? { description: input.detail } : {}),
        ...(action ? { action } : {}),
      }
      if (input.level === 'success') toast.success(input.title, opts)
      else if (input.level === 'warning') toast.warning(input.title, opts)
      else if (input.level === 'error') toast.error(input.title, opts)
      else toast.info(input.title, opts)
    },
    [onOpenSettings]
  )

  const activeGameStylePackId = activeGameStylePack?.id || activeGame?.stylePackId || null

  const {
    scenes,
    setScenes,
    activeScene,
    setActiveScene,
    propAssets,
    setPropAssets,
    uiAssets,
    setUiAssets,
    syncFilesToEngineDir,
    refreshScenes,
    refreshProps,
    refreshUiAssets,
    handleSelectScene,
    handleCreateNewScene,
    handlePersistScene,
    handleDeleteScene,
    handleGenerateSceneMaster,
    handleGenerateSceneTile,
    handleMendSceneTileSeam,
    handleGenerateSceneAutoTile,
    handleDecomposeSceneLayers,
    handleRegenerateSceneLayer,
    handleRecomputeSceneAudit,
    handleGenerateSceneRelightMaps,
    handleExtractSceneProp,
    handleExtractScenePropsBatch,
    handleDeleteSceneProp,
    handlePromoteSceneProp,
    handleSyncExportScene,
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
    completedSceneSteps,
    completedPropSteps,
    completedUiSteps,
  } = useScenePropUiWorkshops({
    models,
    activeStylePackId: activeGameStylePackId,
    modularParts,
    syncExportConfig,
    setActiveModule,
    setActiveSceneStep,
    setErrorBanner,
    setBusy,
    setBusyLabel,
    setSettingsOpen,
  })

  const afterAssetMutationRefreshRef = useRef<
    (kind?: UpscalableAssetKind, id?: string) => Promise<void>
  >(async () => {})

  const {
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
    handleRunBundleAudit,
    handleUpscaleAsset,
    handleManageAsset,
    handleSyncExportFullBundle,
  } = useBundleStudio({
    activeModule,
    activeGame,
    models,
    modularBodies,
    modularParts,
    setErrorBanner,
    setBusy,
    setBusyLabel,
    syncFilesToEngineDir,
    onAfterAssetMutationRefresh: (kind, id) => afterAssetMutationRefreshRef.current(kind, id),
  })

  // Bridge: supply live compiled runtime of the active/first character from Character Workshop
  const preferredCharacterId = useMemo(() => {
    if (savedProjects.length === 0) return null
    if (
      activeGame?.lastOpenedCharacterId &&
      savedProjects.some((p) => p.id === activeGame.lastOpenedCharacterId)
    ) {
      return activeGame.lastOpenedCharacterId
    }
    return savedProjects[0].id
  }, [activeGame?.lastOpenedCharacterId, savedProjects])

  const {
    runtime: activeCharacterRuntime,
    previewUrl: activeCharacterPreviewUrl,
  } = useCharacterRuntime(
    !demoMode ? (activeGame?.id ?? routeGameId) : null,
    preferredCharacterId,
    activeGameStylePack
  )

  const handleModuleChange = useCallback(
    (nextMod: StudioModule) => {
      setActiveModule(nextMod)
    },
    [setActiveModule]
  )

  const openGameModal = useCallback(
    (tab: 'create' | 'manage' = 'create', preselectStyleId?: string | null) => {
      onOpenGameDialog(tab, preselectStyleId ?? null)
    },
    [onOpenGameDialog]
  )

  const refreshSavedProjects = useCallback(
    async (targetGameId?: string | null) => {
      const gid = targetGameId ?? activeGame?.id ?? routeGameId
      if (!gid) {
        setSavedProjects([])
        return [] as SavedProjectSummary[]
      }
      try {
        const list = await trpcClient.character.list.query({ gameId: gid })
        setSavedProjects(list)
        return list as SavedProjectSummary[]
      } catch {
        return [] as SavedProjectSummary[]
      }
    },
    [activeGame?.id, routeGameId]
  )

  const refreshModularReadOnly = useCallback(
    async (targetGameId?: string | null) => {
      const gid = targetGameId ?? activeGame?.id ?? routeGameId
      if (!gid) {
        setModularBodies([])
        setModularParts([])
        setModularComposites([])
        return
      }
      try {
        const overview = await trpcClient.modular.overview.query({ gameId: gid })
        setModularBodies(overview.bodies)
        setModularParts(overview.parts)
        setModularComposites(overview.composites)
      } catch {
        // Keep existing snapshot
      }
    },
    [activeGame?.id, routeGameId]
  )

  const loadGameWorkspace = async (
    gameId: string,
    opts?: {
      isCancelled?: () => boolean
      initialSceneId?: string | null
    }
  ) => {
    const isCancelled = opts?.isCancelled ?? (() => false)
    setActiveApiGameId(gameId)
    const loadedGame = await apiLoadGame(gameId)
    if (isCancelled()) return
    const loadedStyle = await trpcClient.styles.get
      .query({ id: loadedGame.stylePackId })
      .catch(() => null)
    if (isCancelled()) return
    setActiveGame(loadedGame)
    setActiveGameStylePack(loadedStyle)
    setDemoMode(false)

    const [, modularOverview, sceneList, propsList, uiList] = await Promise.all([
      refreshSavedProjects(gameId),
      trpcClient.modular.overview.query({ gameId }).catch(() => null),
      apiListScenes().catch(() => [] as SceneProjectSummary[]),
      apiListProps().catch(() => [] as PropIconAsset[]),
      apiListUiAssets().catch(() => [] as UiAsset[]),
    ])
    if (isCancelled()) return

    setModularBodies(modularOverview?.bodies ?? [])
    setModularParts(modularOverview?.parts ?? [])
    setModularComposites(modularOverview?.composites ?? [])
    setScenes(sceneList)
    setPropAssets(propsList)
    setUiAssets(uiList)

    if (sceneList.length > 0) {
      const targetSceneId =
        (opts?.initialSceneId && sceneList.some((sc) => sc.id === opts.initialSceneId)
          ? opts.initialSceneId
          : null) ||
        (loadedGame.lastOpenedSceneId &&
        sceneList.some((sc) => sc.id === loadedGame.lastOpenedSceneId)
          ? loadedGame.lastOpenedSceneId
          : sceneList[0].id)
      void apiLoadScene(targetSceneId)
        .then((sc) => {
          if (!isCancelled()) setActiveScene(sc)
        })
        .catch(() => {})
    } else {
      const draftScene = createDraftScene('新建场景包', loadedStyle?.id || loadedGame.stylePackId)
      if (loadedStyle) draftScene.perspective = loadedStyle.techSpecs.perspective
      setActiveScene(draftScene)
    }

    if (isCancelled()) return
    loadedWorkspaceKeyRef.current = `game:${loadedGame.id}`
    void saveStudioWorkspaceConfig({ lastOpenedGameId: loadedGame.id }).catch(() => {})
  }

  // Bootstrap global status, models, and workspace preferences
  useEffect(() => {
    let cancelled = false

    const retryStartup = async <T,>(
      fn: () => Promise<T>,
      maxAttempts = 4,
      delayMs = 500
    ): Promise<T> => {
      let lastErr: unknown
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (cancelled) throw new Error('cancelled')
        try {
          return await fn()
        } catch (err) {
          lastErr = err
          if (attempt < maxAttempts) {
            await new Promise((r) => window.setTimeout(r, delayMs))
          }
        }
      }
      throw lastErr
    }

    void (async () => {
      try {
        const s = await retryStartup(() => fetchStudioStatus())
        if (cancelled) return
        setStatus(s)
        setModels({ batchImageSize: '1K', ...s.models })
      } catch {
        // Offline / server not ready yet
      }

      try {
        const wsCfg = await retryStartup(() => fetchStudioWorkspaceConfig())
        if (cancelled) return
        if (wsCfg.qualityTier === 'production_2k' || wsCfg.qualityTier === 'preview_1k') {
          setQualityTier(wsCfg.qualityTier)
        }
        setSyncExportConfig(wsCfg.defaultSyncExport)
      } catch {
        // Offline fallback
      }
    })()

    return () => {
      cancelled = true
    }
  }, [settingsRevision])

  // URL-driven workspace loader
  useEffect(() => {
    let cancelled = false

    if (routeGameId) {
      setDemoMode(false)
      if (loadedWorkspaceKeyRef.current === `game:${routeGameId}`) {
        void Promise.all([refreshSavedProjects(routeGameId), refreshModularReadOnly(routeGameId)])
        return
      }
      loadedWorkspaceKeyRef.current = null
      void loadGameWorkspace(routeGameId, {
        isCancelled: () => cancelled,
        initialSceneId: routeModule === 'scene' ? routeAssetId : null,
      }).catch(() => {
        if (!cancelled) {
          onInvalidGame()
        }
      })
      return () => {
        cancelled = true
      }
    }

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeGameId, routeDemoMode])

  // Sync URL module, step, and assetId into stage state
  useEffect(() => {
    setActiveModuleState(routeModule)

    if (routeStep) {
      if (routeModule === 'scene') {
        const mapped = mapRouteStepToSceneStep(routeStep)
        if (mapped) setActiveSceneStep(mapped)
      } else if (routeModule === 'prop') {
        const mapped = mapRouteStepToPropStep(routeStep)
        if (mapped) setActivePropStep(mapped)
      } else if (routeModule === 'ui') {
        const mapped = mapRouteStepToUiStep(routeStep)
        if (mapped) setActiveUiStep(mapped)
      } else if (routeModule === 'bundle') {
        const mapped = mapRouteStepToBundleStep(routeStep)
        if (mapped) setActiveBundleStep(mapped)
      }
    }

    if (
      routeModule === 'scene' &&
      routeGameId &&
      routeAssetId &&
      loadedWorkspaceKeyRef.current === `game:${routeGameId}` &&
      routeAssetId !== activeScene.id
    ) {
      void handleSelectScene(routeAssetId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeModule, routeStep, routeAssetId])

  const activeCapabilities: StyleCapabilities = useMemo(() => {
    if (activeGameStylePack) {
      return normalizeStyleCapabilities(
        activeGameStylePack.fusion.artRoute,
        activeGameStylePack.capabilities,
        activeGameStylePack.techSpecs.defaultSpriteSize
      )
    }
    return DEFAULT_HD_STYLE_CAPABILITIES
  }, [activeGameStylePack])

  const activeWorldMetrics = useMemo(
    () => resolveWorldMetrics(activeGameStylePack, activeCapabilities.outputMode !== 'hd_smooth'),
    [activeGameStylePack, activeCapabilities.outputMode]
  )

  const handleImageSizeChange = (nextSize: GeminiImageSize) => {
    setModels((prev) => ({ ...prev, imageSize: nextSize }))
    void saveStudioSettings({ models: { imageSize: nextSize } }).catch(() => {})
  }

  const handleQualityTierChange = (tier: StudioQualityTier) => {
    setQualityTier(tier)
    const nextImgSize: GeminiImageSize = tier === 'production_2k' ? '2K' : '1K'
    setModels((prev) => ({ ...prev, imageSize: nextImgSize, batchImageSize: nextImgSize }))
    void saveStudioSettings({
      models: { imageSize: nextImgSize, batchImageSize: nextImgSize },
    }).catch(() => {})
    void saveStudioWorkspaceConfig({ qualityTier: tier }).catch(() => {})
    notify({
      level: 'info',
      title: tier === 'production_2k' ? '已切换至「2K 精出」模式' : '已切换至「1K 打样」模式',
      detail:
        tier === 'production_2k'
          ? '默认 2K 生图，武器细节与宽幅动作清晰度更高。'
          : '默认 1K 生图，快速低成本打样试错。',
    })
  }

  const openActiveGameStyleInLab = useCallback(() => {
    if (activeGameStylePack?.id) {
      onNavigateModule('style', { assetId: activeGameStylePack.id })
    } else {
      onNavigateModule('style')
    }
  }, [activeGameStylePack?.id, onNavigateModule])

  // Cross-workshop refresh after BundleHub mutations
  afterAssetMutationRefreshRef.current = async (kind, id) => {
    const gid = activeGame?.id ?? routeGameId
    if (!kind) {
      await Promise.all([
        refreshSavedProjects(),
        refreshModularReadOnly(),
        refreshScenes(),
        refreshProps(),
        refreshUiAssets(),
      ])
      return
    }
    if (kind === 'character_master') {
      await refreshSavedProjects()
      void queryClient.invalidateQueries({ queryKey: trpc.character.get.queryKey() })
    } else if (kind === 'modular_body' || kind === 'modular_part' || kind === 'modular_composite') {
      await refreshModularReadOnly()
      if (gid) {
        void queryClient.invalidateQueries({
          queryKey: trpc.modular.overview.queryKey({ gameId: gid }),
        })
      }
    } else if (kind === 'scene_master' || kind === 'scene_tile' || kind === 'scene_prop') {
      await refreshScenes()
      if (id && activeScene.id === id) {
        await handleSelectScene(id)
      }
    } else if (kind === 'prop' || kind === 'prop_variant') {
      await refreshProps()
    } else if (kind === 'ui') {
      await refreshUiAssets()
    }
  }

  const handleJumpToAsset = (module: StudioModule, assetId?: string) => {
    setActiveModuleState(module)
    onNavigateModule(module, assetId ? { assetId } : undefined)
    if (!assetId) return
    if (module === 'scene' && scenes.some((s) => s.id === assetId)) {
      void handleSelectScene(assetId)
      setActiveSceneStep('concept')
    } else if (module === 'prop') {
      setActivePropStep('create')
    } else if (module === 'ui') {
      setActiveUiStep('create')
    }
  }

  const totalStudioAssetsCount =
    savedProjects.length +
    modularBodies.length +
    modularParts.length +
    modularComposites.length +
    scenes.length +
    propAssets.length +
    uiAssets.length

  const completedBundleSteps: Record<BundleStep, boolean> = useMemo(
    () => ({
      audit: Boolean(bundleAudit),
      grade: globalColorGrade.enabled || Boolean(paperDollRig.baseBodyId),
      export: totalStudioAssetsCount > 0,
    }),
    [bundleAudit, globalColorGrade.enabled, paperDollRig.baseBodyId, totalStudioAssetsCount]
  )

  const needsGameOnboarding = !demoMode && !activeGame

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#0B0E14] text-slate-100">
      <div className="flex min-w-0 flex-1 flex-col">
        <StudioTopBar
          activeModule={activeModule}
          onModuleChange={handleModuleChange}
          activeGame={activeGame}
          activeGameStylePack={activeGameStylePack}
          activeStep="concept"
          onStepChange={() => handleModuleChange('character')}
          completedSteps={EMPTY_CHARACTER_STEPS}
          activeProjectName={
            savedProjects.find((p) => p.id === preferredCharacterId)?.name || '角色工坊'
          }
          activeProjectPreviewUrl={activeCharacterPreviewUrl}
          historyCount={0}
          saveState="saved"
          lastSavedAt={null}
          onOpenLibrary={() => handleModuleChange('character')}
          activeStyleStep="configure"
          onStyleStepChange={() => handleModuleChange('style')}
          completedStyleSteps={EMPTY_STYLE_STEPS}
          stylePacks={EMPTY_STYLE_PACKS}
          activeStylePackId={activeGameStylePack?.id ?? null}
          activeStylePackStatus={activeGameStylePack?.status ?? null}
          onSelectStylePack={(id) => onNavigateModule('style', { assetId: id })}
          onCreateNewStylePack={NOOP}
          activeModularStep="bodies"
          onModularStepChange={(s) => onNavigateModule('modular', { step: s })}
          completedModularSteps={EMPTY_MODULAR_STEPS}
          modularBodyCount={modularBodies.length}
          modularPartCount={modularParts.length}
          activeSceneStep={activeSceneStep}
          onSceneStepChange={(s) => {
            handleModuleChange('scene')
            setActiveSceneStep(s)
          }}
          completedSceneSteps={completedSceneSteps}
          scenes={scenes}
          activeSceneId={activeScene.id || null}
          onSelectScene={(id) => void handleSelectScene(id)}
          onCreateNewScene={handleCreateNewScene}
          activePropStep={activePropStep}
          onPropStepChange={(s) => {
            handleModuleChange('prop')
            setActivePropStep(s)
          }}
          completedPropSteps={completedPropSteps}
          propCount={propAssets.length}
          activeUiStep={activeUiStep}
          onUiStepChange={(s) => {
            handleModuleChange('ui')
            setActiveUiStep(s)
          }}
          completedUiSteps={completedUiSteps}
          uiAssetCount={uiAssets.length}
          activeBundleStep={activeBundleStep}
          onBundleStepChange={(s) => {
            handleModuleChange('bundle')
            setActiveBundleStep(s)
          }}
          completedBundleSteps={completedBundleSteps}
          bundleTotalAssets={bundleInventory?.counts.total ?? totalStudioAssetsCount}
          colorGradeEnabled={globalColorGrade.enabled}
          qualityTier={qualityTier}
          onQualityTierChange={handleQualityTierChange}
        />

        {errorBanner && (
          <div
            role="alert"
            aria-live="assertive"
            className="mx-auto w-full max-w-[1560px] px-4 pt-3 lg:px-6"
          >
            <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/45 px-4 py-3 text-xs text-rose-100">
              <div className="flex min-w-0 items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                <span className="min-w-0 leading-relaxed [overflow-wrap:anywhere]">{errorBanner}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                aria-label="关闭错误提示"
                className="shrink-0 cursor-pointer rounded-md p-1 text-rose-300 transition-colors duration-150 hover:bg-rose-900/60 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        <main id="studio-main" className="mx-auto w-full max-w-[1560px] flex-1 px-4 py-5 lg:px-6">
          <Suspense
            fallback={
              <div className="flex h-64 items-center justify-center rounded-2xl border border-slate-800/80 bg-[#0F141F] text-xs text-slate-400">
                正在按需加载工坊模块…
              </div>
            }
          >
            {needsGameOnboarding && (
              <section className="mx-auto my-8 max-w-2xl rounded-2xl border border-slate-800/90 bg-[#111622] p-8 text-center shadow-xl">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-cyan-500/35 bg-cyan-500/12">
                  <Sparkles className="h-6 w-6 text-cyan-300" aria-hidden="true" />
                </div>
                <h1 className="mt-4 text-lg font-semibold text-white">
                  先创建一个游戏项目，并锁定它的画风基准
                </h1>
                <p className="mx-auto mt-2 max-w-lg text-xs leading-relaxed text-slate-400">
                  PixelForge 采用「全局风格实验室 + 独立游戏项目」双层架构：创建项目时选定一套风格包，后续角色、体模、场景、道具、UI 与后期能力都会自动保持 100% 统一；需要微调时随时去左下角风格实验室调整或派生子风格。
                </p>
                <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => openGameModal('create')}
                    className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-cyan-400 px-5 py-2.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-300"
                  >
                    <FolderPlus className="h-4 w-4" aria-hidden="true" />
                    <span>新建游戏项目</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModule('style')}
                    className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/12 px-4 py-2.5 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/20"
                  >
                    <Palette className="h-4 w-4" aria-hidden="true" />
                    <span>先去风格实验室自定义 / 派生画风</span>
                  </button>
                </div>
                <div className="mt-5">
                  <button
                    type="button"
                    onClick={() => onNavigateDemo('master')}
                    className="cursor-pointer text-[11px] text-slate-500 underline-offset-4 hover:text-slate-300 hover:underline"
                  >
                    或先进入无 Key 演示模式体验功能
                  </button>
                </div>
              </section>
            )}

            {!needsGameOnboarding && activeModule === 'scene' && (
              <SceneWorkshopStage
                scene={activeScene}
                activeStep={activeSceneStep}
                onStepChange={setActiveSceneStep}
                onUpdateSceneLocal={setActiveScene}
                onPersistScene={handlePersistScene}
                onDeleteScene={handleDeleteScene}
                onGenerateMaster={handleGenerateSceneMaster}
                onGenerateTile={handleGenerateSceneTile}
                onMendTileSeam={handleMendSceneTileSeam}
                onGenerateAutoTile={handleGenerateSceneAutoTile}
                onDecomposeLayers={handleDecomposeSceneLayers}
                onRegenerateLayer={handleRegenerateSceneLayer}
                onRecomputeAudit={handleRecomputeSceneAudit}
                onGenerateRelightMaps={handleGenerateSceneRelightMaps}
                onExtractProp={handleExtractSceneProp}
                onExtractPropsBatch={handleExtractScenePropsBatch}
                onDeleteProp={handleDeleteSceneProp}
                onPromotePropToLibrary={handlePromoteSceneProp}
                onSyncExportScene={handleSyncExportScene}
                activeStylePack={activeGameStylePack}
                capabilities={activeCapabilities}
                onOpenStyleLab={openActiveGameStyleInLab}
                savedProjects={savedProjects}
                activeCharacterRuntime={activeCharacterRuntime}
                worldMetrics={activeWorldMetrics}
                imageSize={models.imageSize}
                onImageSizeChange={handleImageSizeChange}
                demoMode={demoMode}
                busy={busy}
                busyLabel={busyLabel}
              />
            )}

            {!needsGameOnboarding && activeModule === 'prop' && (
              <PropIconWorkshopStage
                activeStep={activePropStep}
                onStepChange={setActivePropStep}
                activeStylePack={activeGameStylePack}
                propsList={propAssets}
                modularParts={modularParts}
                scenes={scenes}
                activeScene={activeScene}
                activeCharacterRuntime={activeCharacterRuntime}
                worldMetrics={activeWorldMetrics}
                imageSize={models.imageSize}
                onImageSizeChange={handleImageSizeChange}
                demoMode={demoMode}
                busy={busy}
                busyLabel={busyLabel}
                onGenerateProp={handleGeneratePropIcon}
                onGenerateVariant={handleGeneratePropVariant}
                onAuditProp={handleAuditPropIcon}
                onUpdateProp={handleUpdatePropIcon}
                onDeleteProp={handleDeletePropIcon}
                onDeleteVariant={handleDeletePropVariant}
                onSyncExportProps={handleSyncExportProps}
              />
            )}

            {!needsGameOnboarding && activeModule === 'ui' && (
              <UiWorkshopStage
                activeStep={activeUiStep}
                onStepChange={setActiveUiStep}
                activeStylePack={activeGameStylePack}
                capabilities={activeCapabilities}
                onOpenStyleLab={openActiveGameStyleInLab}
                uiAssets={uiAssets}
                propAssets={propAssets}
                modularParts={modularParts}
                activeScene={activeScene}
                activeCharacterRuntime={activeCharacterRuntime}
                activeCharacterPreviewUrl={activeCharacterPreviewUrl}
                worldMetrics={activeWorldMetrics}
                imageSize={models.imageSize}
                onImageSizeChange={handleImageSizeChange}
                demoMode={demoMode}
                busy={busy}
                busyLabel={busyLabel}
                onGenerateUi={handleGenerateUiAsset}
                onAuditUi={handleAuditUiAsset}
                onUpdateUi={handleUpdateUiAsset}
                onDeleteUi={handleDeleteUiAsset}
                onSyncExportUi={handleSyncExportUi}
                hudBinding={uiHudBinding}
                onHudBindingChange={handleUpdateUiHudBinding}
              />
            )}

            {!needsGameOnboarding && activeModule === 'bundle' && (
              <BundleHubStage
                activeStep={activeBundleStep}
                onStepChange={setActiveBundleStep}
                activeStylePack={activeGameStylePack}
                capabilities={activeCapabilities}
                onOpenStyleLab={openActiveGameStyleInLab}
                inventory={bundleInventory}
                inventoryLoading={inventoryLoading}
                onRefreshInventory={() => refreshBundleInventory()}
                bundleAudit={bundleAudit}
                onRunBundleAudit={handleRunBundleAudit}
                upscalingKey={upscalingKey}
                onUpscaleAsset={handleUpscaleAsset}
                onManageAsset={handleManageAsset}
                colorGrade={globalColorGrade}
                onColorGradeChange={handleUpdateColorGrade}
                paperDollRig={paperDollRig}
                onPaperDollRigChange={handleUpdatePaperDollRig}
                savedProjects={savedProjects}
                modularBodies={modularBodies}
                modularParts={modularParts}
                modularComposites={modularComposites}
                scenes={scenes}
                activeScene={activeScene}
                onSelectScene={(id) => void handleSelectScene(id)}
                propAssets={propAssets}
                uiAssets={uiAssets}
                activeCharacterRuntime={activeCharacterRuntime}
                activeCharacterPreviewUrl={activeCharacterPreviewUrl}
                syncExportConfig={syncExportConfig}
                onSyncExportFullBundle={handleSyncExportFullBundle}
                onJumpToAsset={handleJumpToAsset}
                demoMode={demoMode}
                busy={busy}
                busyLabel={busyLabel}
              />
            )}
          </Suspense>
        </main>
      </div>
    </div>
  )
}
