import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, FolderPlus, Palette, Sparkles, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_STYLE_FUSION,
  DEFAULT_STYLE_TECH_SPECS,
  buildStyleBibleFromFusion,
  normalizeStyleCapabilities,
  resolveWorldMetrics,
  type GameProject,
  type GeminiImageSize,
  type ModelSettings,
  type ModularBaseBody,
  type ModularBodyType,
  type ModularComposeMode,
  type ModularComposeResult,
  type ModularCompositeRecord,
  type ModularEquipmentPart,
  type ModularPartSlot,
  type PropIconAsset,
  type SavedProjectSummary,
  type SceneProjectSummary,
  type StudioQualityTier,
  type StudioStatusResponse,
  type StyleArtRoute,
  type StyleBenchmarkMode,
  type StyleBenchmarkSlot,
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
  apiCloneStylePack,
  apiComposeModularCharacter,
  apiCreateStylePack,
  apiDeleteModularBody,
  apiDeleteModularComposite,
  apiDeleteModularPart,
  apiDeleteStylePack,
  apiDeriveStylePack,
  apiDetachStylePack,
  apiExtractModularPart,
  apiExtractStyle,
  apiGenerateModularBody,
  apiGenerateModularPart,
  apiListModularBodies,
  apiListModularComposites,
  apiListModularParts,
  apiListProps,
  apiListScenes,
  apiListStylePacks,
  apiListUiAssets,
  apiLoadGame,
  apiLoadScene,
  apiLoadStylePack,
  apiPromoteStyleAnchorToBody,
  apiRefineStylePack,
  apiRunStyleBenchmark,
  apiUpdateModularBody,
  apiUpdateModularComposite,
  apiUpdateModularPart,
  apiUpdateStylePack,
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
import type { ModularComposeSeed } from '@/components/ModularWorkshopStage'
import { useBundleStudio } from '@/hooks/useBundleStudio'
import { useCharacterRuntime } from '@/hooks/useCharacterRuntime'
import { createDraftScene, useScenePropUiWorkshops } from '@/hooks/useScenePropUiWorkshops'

// On-demand route-level code splitting for unmigrated legacy workshop stages (Phase 2–5)
const StyleLabStage = lazy(() =>
  import('@/components/StyleLabStage').then((m) => ({ default: m.StyleLabStage }))
)
const ModularWorkshopStage = lazy(() =>
  import('@/components/ModularWorkshopStage').then((m) => ({ default: m.ModularWorkshopStage }))
)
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

function createDraftStylePack(name = '新建游戏风格包'): StylePack {
  const now = new Date().toISOString()
  return {
    version: 1,
    id: '',
    name,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    fusion: { ...DEFAULT_STYLE_FUSION },
    techSpecs: { ...DEFAULT_STYLE_TECH_SPECS },
    bible: buildStyleBibleFromFusion(DEFAULT_STYLE_FUSION, DEFAULT_STYLE_TECH_SPECS),
    capabilities: { ...DEFAULT_HD_STYLE_CAPABILITIES },
    benchmarks: {},
    lastAudit: null,
  }
}

export interface LegacyAppProps {
  routeGameId: string | null
  routeModule: StudioModule
  routeDemoMode: boolean
  routeAssetId?: string | null
  routeStep?: string | null
  routeNewStyle?: boolean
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
  durationMs?: number
  costUsd?: number
  shortcut?: 'open_settings'
  toast?: boolean
}

function mapRouteStepToSceneStep(step: string): SceneStep | null {
  if (step === 'master' || step === 'concept') return 'concept'
  if (step === 'layers' || step === 'decompose') return 'decompose'
  if (step === 'playtest') return 'playtest'
  return null
}

function mapRouteStepToStyleStep(step: string): StyleLabStep | null {
  if (step === 'configure' || step === 'benchmark' || step === 'lock') return step
  return null
}

function mapRouteStepToModularStep(step: string): ModularStep | null {
  if (step === 'bodies' || step === 'parts' || step === 'compose') return step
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

/**
 * Legacy host for not-yet-migrated workshops (Style Lab, Modular, Scene, Prop, UI, Bundle).
 * Character Workshop now runs directly on `src/workshops/character/CharacterWorkshop.tsx`;
 * Scene / Prop / UI / Bundle receive the live character runtime via `useCharacterRuntime`.
 */
export default function App({
  routeGameId,
  routeModule,
  routeDemoMode,
  routeAssetId = null,
  routeStep = null,
  routeNewStyle = false,
  settingsRevision = 0,
  onNavigateModule,
  onNavigateDemo,
  onInvalidGame,
  onOpenSettings,
  onOpenGameDialog,
}: LegacyAppProps) {
  const [activeModule, setActiveModuleState] = useState<StudioModule>(routeModule)
  const [lastProjectModule, setLastProjectModule] = useState<StudioModule>(
    routeModule === 'style' ? 'character' : routeModule
  )
  const [activeStyleStep, setActiveStyleStep] = useState<StyleLabStep>(() =>
    routeStep ? (mapRouteStepToStyleStep(routeStep) ?? 'configure') : 'configure'
  )
  const [activeModularStep, setActiveModularStep] = useState<ModularStep>(() =>
    routeStep ? (mapRouteStepToModularStep(routeStep) ?? 'bodies') : 'bodies'
  )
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
  const [stylePacks, setStylePacks] = useState<StylePackSummary[]>([])
  const [activeStylePack, setActiveStylePack] = useState<StylePack>(() => createDraftStylePack())
  const [modularBodies, setModularBodies] = useState<ModularBaseBody[]>([])
  const [modularParts, setModularParts] = useState<ModularEquipmentPart[]>([])
  const [modularComposites, setModularComposites] = useState<ModularCompositeRecord[]>([])
  const [modularComposeSeed, setModularComposeSeed] = useState<ModularComposeSeed | null>(null)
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
      if (nextMod !== 'style') {
        setLastProjectModule(nextMod)
      }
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

  // Bridge: supply live compiled runtime of the active/first character from the new Character Workshop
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

  const refreshSavedProjects = useCallback(async (targetGameId?: string | null) => {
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
  }, [activeGame?.id, routeGameId])

  const refreshGames = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() })
  }, [])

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
    const loadedStyle = await apiLoadStylePack(loadedGame.stylePackId).catch(() => null)
    if (isCancelled()) return
    setActiveGame(loadedGame)
    setActiveGameStylePack(loadedStyle)
    setDemoMode(false)

    const [, bodies, parts, composites, sceneList, propsList, uiList] = await Promise.all([
      refreshSavedProjects(gameId),
      apiListModularBodies().catch(() => [] as ModularBaseBody[]),
      apiListModularParts().catch(() => [] as ModularEquipmentPart[]),
      apiListModularComposites().catch(() => [] as ModularCompositeRecord[]),
      apiListScenes().catch(() => [] as SceneProjectSummary[]),
      apiListProps().catch(() => [] as PropIconAsset[]),
      apiListUiAssets().catch(() => [] as UiAsset[]),
    ])
    if (isCancelled()) return

    setModularBodies(bodies)
    setModularParts(parts)
    setModularComposites(composites)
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

  // Bootstrap global status, models, workspace preferences, and StylePacks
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
        const [wsCfg, packs] = await Promise.all([
          retryStartup(() => fetchStudioWorkspaceConfig()),
          apiListStylePacks().catch(() => [] as StylePackSummary[]),
        ])
        if (cancelled) return
        setStylePacks(packs)

        if (wsCfg.qualityTier === 'production_2k' || wsCfg.qualityTier === 'preview_1k') {
          setQualityTier(wsCfg.qualityTier)
        }
        setSyncExportConfig(wsCfg.defaultSyncExport)

        if (packs.length > 0 && !activeStylePack.id && !routeNewStyle) {
          const targetStyleId =
            (routeModule === 'style' && routeAssetId && packs.some((s) => s.id === routeAssetId)
              ? routeAssetId
              : null) ||
            (wsCfg.lastOpenedStylePackId && packs.some((s) => s.id === wsCfg.lastOpenedStylePackId)
              ? wsCfg.lastOpenedStylePackId
              : packs[0].id)
          void apiLoadStylePack(targetStyleId)
            .then((loadedPack) => {
              if (!cancelled) setActiveStylePack(loadedPack)
            })
            .catch(() => {})
        }
      } catch {
        // Offline fallback
      }
    })()

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsRevision])

  // URL-driven workspace loader
  useEffect(() => {
    let cancelled = false

    if (routeGameId) {
      setDemoMode(false)
      if (loadedWorkspaceKeyRef.current === `game:${routeGameId}`) {
        void refreshSavedProjects(routeGameId)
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

    if (routeModule === 'style') {
      setDemoMode(false)
    }

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeGameId, routeDemoMode])

  // Sync URL module, step, and assetId into stage state
  useEffect(() => {
    setActiveModuleState(routeModule)
    if (routeModule !== 'style') {
      setLastProjectModule(routeModule)
    }

    if (routeStep) {
      if (routeModule === 'style') {
        const mapped = mapRouteStepToStyleStep(routeStep)
        if (mapped) setActiveStyleStep(mapped)
      } else if (routeModule === 'modular') {
        const mapped = mapRouteStepToModularStep(routeStep)
        if (mapped) setActiveModularStep(mapped)
      } else if (routeModule === 'scene') {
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

    if (routeModule === 'style') {
      if (routeNewStyle) {
        setActiveStylePack(createDraftStylePack(`游戏风格包 ${stylePacks.length + 1}`))
        setActiveStyleStep('configure')
      } else if (routeAssetId && routeAssetId !== activeStylePack.id) {
        void handleSelectStylePack(routeAssetId)
      }
    } else if (
      routeModule === 'scene' &&
      routeGameId &&
      routeAssetId &&
      loadedWorkspaceKeyRef.current === `game:${routeGameId}` &&
      routeAssetId !== activeScene.id
    ) {
      void handleSelectScene(routeAssetId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeModule, routeStep, routeAssetId, routeNewStyle])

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
    () =>
      resolveWorldMetrics(
        activeGameStylePack || (activeStylePack.id ? activeStylePack : null),
        activeCapabilities.outputMode !== 'hd_smooth'
      ),
    [activeGameStylePack, activeStylePack, activeCapabilities.outputMode]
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

  // --- Style Lab Handlers ---
  const refreshStylePacks = async (): Promise<StylePackSummary[]> => {
    try {
      const list = await apiListStylePacks()
      setStylePacks(list)
      void queryClient.invalidateQueries({ queryKey: trpc.stylePacks.list.queryKey() })
      return list
    } catch {
      return []
    }
  }

  const syncStylePackChangeToActiveGame = async (mutatedPackId: string) => {
    if (!activeGame) return
    const affected =
      activeGame.stylePackId === mutatedPackId ||
      Boolean(activeGameStylePack?.ancestorChain?.some((a) => a.id === mutatedPackId))
    if (!affected) return
    const reloaded = await apiLoadStylePack(activeGame.stylePackId).catch(() => null)
    if (!reloaded) return
    setActiveGameStylePack(reloaded)
    void queryClient.invalidateQueries({
      queryKey: trpc.stylePacks.get.queryKey({ id: activeGame.stylePackId }),
    })
  }

  const handleSelectStylePack = async (id: string) => {
    try {
      const loaded = await apiLoadStylePack(id)
      setActiveStylePack(loaded)
      if (loaded.benchmarks.neutral_char) {
        setActiveStyleStep(loaded.status === 'locked' ? 'lock' : 'benchmark')
      } else {
        setActiveStyleStep('configure')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      notify({ level: 'error', title: '加载风格包失败', detail: msg })
    }
  }

  const handleCreateNewStylePack = () => {
    setActiveStylePack(createDraftStylePack(`游戏风格包 ${stylePacks.length + 1}`))
    setActiveStyleStep('configure')
    setActiveModule('style')
  }

  const handlePersistStylePack = async (packToSave: StylePack): Promise<StylePack | null> => {
    try {
      const saved = packToSave.id
        ? packToSave.parentStylePackId
          ? await apiUpdateStylePack(packToSave.id, {
              name: packToSave.name,
              status: packToSave.status,
              sourceSummary: packToSave.sourceSummary,
              overrides: packToSave.overrides || {},
            })
          : await apiUpdateStylePack(packToSave.id, {
              name: packToSave.name,
              status: packToSave.status,
              fusion: packToSave.fusion,
              techSpecs: packToSave.techSpecs,
              bible: packToSave.bible,
              capabilities: packToSave.capabilities,
              sourceSummary: packToSave.sourceSummary,
            })
        : await apiCreateStylePack({
            name: packToSave.name || `游戏风格包 ${stylePacks.length + 1}`,
            status: packToSave.status,
            fusion: packToSave.fusion,
            techSpecs: packToSave.techSpecs,
            bible: packToSave.bible,
            capabilities: packToSave.capabilities,
            sourceSummary: packToSave.sourceSummary,
          })
      setActiveStylePack(saved)
      await Promise.all([
        refreshStylePacks(),
        refreshGames(),
        syncStylePackChangeToActiveGame(saved.id),
      ])
      notify({
        level: 'success',
        title: `风格包「${saved.name}」已保存`,
        detail:
          (saved.referencedGames?.length || 0) > 0 || (saved.childStylePacks?.length || 0) > 0
            ? '已自动同步到关联项目与未覆写的派生子风格（$0）。'
            : '本地保存完成（$0）。',
      })
      return saved
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '保存风格包失败', detail: msg })
      return null
    }
  }

  const handleDeriveStylePack = async (parentId: string) => {
    setErrorBanner(null)
    try {
      const derived = await apiDeriveStylePack(parentId)
      setActiveStylePack(derived)
      setActiveStyleStep('configure')
      await refreshStylePacks()
      notify({
        level: 'success',
        title: `已派生子风格「${derived.name}」`,
        detail: '当前 100% 继承父风格与中立标杆图；只修改差异项即可，不会影响父风格及已有项目。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '派生子风格失败', detail: msg })
    }
  }

  const handleCloneStylePack = async (sourceId: string) => {
    setErrorBanner(null)
    try {
      const cloned = await apiCloneStylePack(sourceId)
      setActiveStylePack(cloned)
      setActiveStyleStep('configure')
      await refreshStylePacks()
      notify({
        level: 'success',
        title: `已独立复制「${cloned.name}」`,
        detail: '已切断继承关系，可自由切换高清 2D / 像素路线与镜头视角。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '独立复制风格包失败', detail: msg })
    }
  }

  const handleDetachStylePack = async (id: string) => {
    setErrorBanner(null)
    try {
      const detached = await apiDetachStylePack(id)
      setActiveStylePack(detached)
      await Promise.all([refreshStylePacks(), syncStylePackChangeToActiveGame(detached.id)])
      notify({
        level: 'success',
        title: `「${detached.name}」已脱离继承`,
        detail: '已将完整参数与继承标杆图固化到本风格包，后续不再随父风格变动。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '脱离继承失败', detail: msg })
    }
  }

  const handleDeleteStylePack = async (id: string) => {
    try {
      await apiDeleteStylePack(id)
      const nextList = await refreshStylePacks()
      if (nextList.length > 0) {
        const loaded = await apiLoadStylePack(nextList[0].id)
        setActiveStylePack(loaded)
      } else {
        setActiveStylePack(createDraftStylePack())
      }
      setActiveStyleStep('configure')
      notify({ level: 'info', title: '已删除风格包' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '删除风格包失败', detail: msg })
    }
  }

  const handleExtractStyle = async (params: {
    referenceImages?: string[]
    projectId?: string
    fusionNote?: string
    preferredArtRoute?: StyleArtRoute
    basePackOverride?: StylePack
  }) => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('Gemini 4 正在反推纯画法并剥离原图内容…')
    const startedAt = Date.now()
    const basePack = params.basePackOverride ?? activeStylePack
    try {
      const res = await apiExtractStyle({
        referenceImages: params.referenceImages,
        projectId: params.projectId,
        fusionNote: params.fusionNote,
        preferredArtRoute: params.preferredArtRoute,
        models,
      })
      const nextPack: StylePack = {
        ...basePack,
        name: basePack.id ? basePack.name : res.suggestedName,
        fusion: res.fusion,
        techSpecs: res.techSpecs,
        bible: res.bible,
        sourceSummary: params.projectId
          ? `反推自角色「${savedProjects.find((p) => p.id === params.projectId)?.name || params.projectId}」`
          : `反推自 ${params.referenceImages?.length || 1} 张参考图`,
      }
      const saved = await handlePersistStylePack(nextPack)
      if (saved) setActiveStylePack(saved)
      notify({
        level: 'success',
        title: `纯画风反推完成（已隔离 ${res.bible.excludedContentTags.length} 个防抄词）`,
        detail: '右侧已拆分「视觉语法」与「防抄内容黑名单」，核对后可进入第 2 步生成试样体检。',
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: '参考图风格反推失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const handleRefineStyle = async (instruction: string) => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('正在按微调指令更新风格圣经…')
    const startedAt = Date.now()
    try {
      let targetPack = activeStylePack
      if (!targetPack.id) {
        const created = await handlePersistStylePack(targetPack)
        if (!created) return
        targetPack = created
      }
      const res = await apiRefineStylePack(targetPack.id, { instruction, models })
      setActiveStylePack(res.pack)
      await Promise.all([refreshStylePacks(), syncStylePackChangeToActiveGame(res.pack.id)])
      notify({
        level: 'success',
        title: '风格圣经已微调',
        detail: '可直接重新生成试样板验收微调后的画风变化。',
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: '风格微调失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const handleRunStyleBenchmark = async (params: {
    mode: StyleBenchmarkMode
    customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
    sourceRefDataUrl?: string | null
    reuseExistingNeutral?: boolean
  }) => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel(
      params.mode === 'full_4_panel'
        ? 'Nano Banana 3 正在生成 4 品类风格切片并自动体检…'
        : 'Nano Banana 3 正在生成中立标杆与反差检验角色并自动体检…'
    )
    const startedAt = Date.now()
    try {
      let targetPack = activeStylePack
      if (!targetPack.id) {
        const created = await handlePersistStylePack(targetPack)
        if (!created) return
        targetPack = created
      } else {
        const saved = targetPack.parentStylePackId
          ? await apiUpdateStylePack(targetPack.id, {
              name: targetPack.name,
              overrides: targetPack.overrides || {},
            })
          : await apiUpdateStylePack(targetPack.id, {
              name: targetPack.name,
              fusion: targetPack.fusion,
              techSpecs: targetPack.techSpecs,
              bible: targetPack.bible,
              capabilities: targetPack.capabilities,
            })
        targetPack = saved
      }
      const res = await apiRunStyleBenchmark(targetPack.id, { ...params, models })
      setActiveStylePack(res.pack)
      await Promise.all([refreshStylePacks(), syncStylePackChangeToActiveGame(res.pack.id)])
      const failedSlots = res.failedSlots || []
      const skippedSlots = res.skippedSlots || []
      const hasPartialBenchmark =
        Boolean(res.abortedByQuota) || failedSlots.length > 0 || skippedSlots.length > 0
      if (hasPartialBenchmark) {
        const missed = [...failedSlots.map((f) => f.labelZh), ...skippedSlots].join('、')
        notify({
          level: 'warning',
          title: `已保本保存 ${res.generatedSlots.length} 张风格试样（${res.abortedByQuota ? '触发配额熔断已停发' : '部分槽位失败'}）`,
          detail: `${missed ? `待补齐：${missed}。` : ''}已生成的试样均已落盘保存，稍后重试不会重复浪费额度。`,
          durationMs: Date.now() - startedAt,
          costUsd: res.estimatedCostUsd,
        })
      } else {
        notify({
          level: res.audit && !res.audit.passed ? 'warning' : 'success',
          title: `试样体检完成（生成 ${res.generatedSlots.length} 张样本）`,
          detail: res.audit
            ? `画风统一 ${res.audit.styleConsistencyScore}/100 · 防抄纯净 ${res.audit.antiBleedScore}/100 — ${res.audit.summary}`
            : '已生成中立标杆锚点与验证样本，满意后可进入第 3 步锁定风格包。',
          durationMs: Date.now() - startedAt,
          costUsd: res.estimatedCostUsd,
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: '风格试样生成失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const openActiveGameStyleInLab = useCallback(() => {
    if (activeGameStylePack?.id) {
      void handleSelectStylePack(activeGameStylePack.id)
      onNavigateModule('style', { assetId: activeGameStylePack.id })
    } else {
      onNavigateModule('style')
    }
  }, [activeGameStylePack?.id, onNavigateModule])

  const handleCreateGameWithStylePack = async (pack: StylePack) => {
    setErrorBanner(null)
    let persisted = pack
    if (!persisted.id) {
      const saved = await handlePersistStylePack(persisted)
      if (!saved) return
      persisted = saved
    }
    openGameModal('create', persisted.id)
  }

  // --- Modular Workshop Handlers ---
  const refreshModularAssets = async () => {
    try {
      const [b, p, c] = await Promise.all([
        apiListModularBodies(),
        apiListModularParts(),
        apiListModularComposites(),
      ])
      setModularBodies(b)
      setModularParts(p)
      setModularComposites(c)
    } catch {
      // Keep existing state
    }
  }

  const handleGenerateModularBody = async (params: {
    name?: string
    bodyType: ModularBodyType
    scaleClass?: ModularBaseBody['scaleClass']
    heightScale?: number
    prompt?: string
    skinTone?: string
    hairStyle?: string
    stylePackId?: string | null
    imageSize: GeminiImageSize
  }): Promise<ModularBaseBody | null> => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('Nano Banana 3 正在生成标准可复用体模…')
    const started = Date.now()
    try {
      const res = await apiGenerateModularBody(params)
      await refreshModularAssets()
      notify({
        level: 'success',
        title: `已生成标准体模「${res.body.name}」`,
        detail: '已保存至本地体模库，可反复套用服饰与武器。',
        durationMs: Date.now() - started,
        costUsd: res.estimatedCostUsd,
      })
      return res.body
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '生成标准体模失败', detail: msg })
      return null
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const handlePromoteStyleAnchorToBody = async (params: {
    stylePackId: string
    name?: string
    bodyType: ModularBodyType
  }): Promise<ModularBaseBody | null> => {
    setErrorBanner(null)
    try {
      const res = await apiPromoteStyleAnchorToBody(params)
      await refreshModularAssets()
      notify({
        level: 'success',
        title: `已将风格中立标杆入库为体模「${res.body.name}」`,
        detail: '本地零成本复用（$0），现在可以直接搭配服饰与武器。',
      })
      return res.body
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '复用风格标杆失败', detail: msg })
      return null
    }
  }

  const handleDeleteModularBody = async (id: string) => {
    try {
      await apiDeleteModularBody(id)
      await refreshModularAssets()
      notify({ level: 'info', title: '已删除标准体模' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
    }
  }

  const handleRenameModularBody = async (id: string, name: string) => {
    try {
      await apiUpdateModularBody(id, { name })
      await refreshModularAssets()
      notify({ level: 'success', title: `体模已重命名为「${name}」` })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
    }
  }

  const handleGenerateModularPart = async (params: {
    name?: string
    slot: ModularPartSlot
    prompt: string
    paletteNote?: string
    stylePackId?: string | null
    imageSize: GeminiImageSize
  }): Promise<ModularEquipmentPart | null> => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('Nano Banana 3 正在生成原生透明装备件与图标…')
    const started = Date.now()
    try {
      const res = await apiGenerateModularPart(params)
      await refreshModularAssets()
      notify({
        level: 'success',
        title: `已生成独立装备「${res.part.name}」`,
        detail: '已同步解锁 32/64/128px 背包图标预览与下载，可直接用于二次试穿。',
        durationMs: Date.now() - started,
        costUsd: res.estimatedCostUsd,
      })
      return res.part
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '生成装备部件失败', detail: msg })
      return null
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const handleExtractModularPart = async (params: {
    name?: string
    slot: ModularPartSlot
    projectId?: string
    sourceImageDataUrl?: string
    extraHint?: string
    stylePackId?: string | null
    imageSize: GeminiImageSize
  }): Promise<ModularEquipmentPart | null> => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('Nano Banana 3 正在从已有角色提取独立装备件…')
    const started = Date.now()
    try {
      const res = await apiExtractModularPart(params)
      await refreshModularAssets()
      notify({
        level: 'success',
        title: `已拆件入库「${res.part.name}」`,
        detail: '已去除遮挡部位并居中成独立透明装备与背包图标。',
        durationMs: Date.now() - started,
        costUsd: res.estimatedCostUsd,
      })
      return res.part
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '从角色拆件提取失败', detail: msg })
      return null
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const handleDeleteModularPart = async (id: string) => {
    try {
      await apiDeleteModularPart(id)
      await refreshModularAssets()
      notify({ level: 'info', title: '已删除装备部件' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
    }
  }

  const handleRenameModularPart = async (id: string, name: string) => {
    try {
      await apiUpdateModularPart(id, { name })
      await refreshModularAssets()
      notify({ level: 'success', title: `装备件已重命名为「${name}」` })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
    }
  }

  const handleRenameModularComposite = async (id: string, name: string) => {
    try {
      await apiUpdateModularComposite(id, { name })
      await refreshModularAssets()
      notify({ level: 'success', title: `融合定妆已重命名为「${name}」` })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
    }
  }

  const handleDeleteModularComposite = async (id: string) => {
    try {
      await apiDeleteModularComposite(id)
      await refreshModularAssets()
      notify({ level: 'info', title: '已删除融合定妆留档' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
    }
  }

  const handleComposeModular = async (params: {
    mode: ModularComposeMode
    baseBodyId: string
    equippedPartIds: Partial<Record<ModularPartSlot, string>>
    currentMasterDataUrl?: string | null
    currentProjectId?: string | null
    swapSlot?: ModularPartSlot | null
    maskDataUrl?: string | null
    faceHairNote?: string
    dressingNote?: string
    stylePackId?: string | null
    imageSize: GeminiImageSize
  }): Promise<ModularComposeResult | null> => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel(
      params.mode === 'swap_slot'
        ? 'Nano Banana 3 正在锁体局部换件融合 + 自动体检…'
        : 'Nano Banana 3 正在将所选服饰/武器无缝融合到体模 + 自动体检…'
    )
    const started = Date.now()
    try {
      const res = await apiComposeModularCharacter({
        mode: params.mode,
        baseBodyId: params.baseBodyId,
        equippedPartIds: params.equippedPartIds,
        currentMasterDataUrl: params.currentMasterDataUrl,
        currentProjectId: params.currentProjectId,
        swapSlot: params.swapSlot,
        maskDataUrl: params.maskDataUrl,
        faceHairNote: params.faceHairNote,
        dressingNote: params.dressingNote,
        stylePackId: params.stylePackId,
        models: { ...models, imageSize: params.imageSize },
      })
      if (res.composite) {
        setModularComposites((prev) => [
          res.composite!,
          ...prev.filter((c) => c.id !== res.composite!.id),
        ])
      }
      notify({
        level: res.audit && !res.audit.passed ? 'warning' : 'success',
        title:
          params.mode === 'swap_slot'
            ? '局部换件融合完成（已自动落盘留档）'
            : 'AI 二次穿戴融合定妆完成（已自动落盘留档）',
        detail: res.audit
          ? `比例 ${res.audit.proportionLockScore} · 融合 ${res.audit.fusionNaturalnessScore} · 还原 ${res.audit.partFidelityScore}｜已存入下方融合留档画廊，切页或刷新都不会丢失。`
          : '已自动存入下方融合留档画廊，随时可回看、下载或送入角色工坊。',
        durationMs: Date.now() - started,
        costUsd: res.estimatedCostUsd,
      })
      return res
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: 'AI 二次融合定妆失败', detail: msg })
      return null
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const completedModularSteps: Record<ModularStep, boolean> = useMemo(
    () => ({
      bodies: modularBodies.length > 0,
      parts: modularParts.length > 0,
      compose: modularComposites.length > 0 || savedProjects.some((p) => p.hasModularRecipe),
    }),
    [modularBodies.length, modularParts.length, modularComposites.length, savedProjects]
  )

  // Cross-workshop refresh after BundleHub mutations
  afterAssetMutationRefreshRef.current = async (kind, id) => {
    if (!kind) {
      await Promise.all([
        refreshSavedProjects(),
        refreshModularAssets(),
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
      await refreshModularAssets()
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
    if (module !== 'style') {
      setLastProjectModule(module)
    }
    onNavigateModule(module, assetId ? { assetId } : undefined)
    if (!assetId) return
    if (module === 'scene' && scenes.some((s) => s.id === assetId)) {
      void handleSelectScene(assetId)
      setActiveSceneStep('concept')
    } else if (module === 'style' && stylePacks.some((s) => s.id === assetId)) {
      void handleSelectStylePack(assetId)
    } else if (module === 'modular') {
      if (modularComposites.some((c) => c.id === assetId)) {
        setActiveModularStep('compose')
      } else if (modularBodies.some((b) => b.id === assetId)) {
        setActiveModularStep('bodies')
      } else {
        setActiveModularStep('parts')
      }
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

  const completedStyleSteps: Record<StyleLabStep, boolean> = useMemo(
    () => ({
      configure: Boolean(activeStylePack.id || activeStylePack.bible.renderingCraft),
      benchmark: Boolean(activeStylePack.benchmarks.neutral_char),
      lock: activeStylePack.status === 'locked',
    }),
    [
      activeStylePack.id,
      activeStylePack.bible.renderingCraft,
      activeStylePack.benchmarks.neutral_char,
      activeStylePack.status,
    ]
  )

  const needsGameOnboarding = !demoMode && !activeGame && activeModule !== 'style'

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#0B0E14] text-slate-100">
      <div className="flex min-w-0 flex-1 flex-col">
        <StudioTopBar
          activeModule={activeModule}
          onModuleChange={handleModuleChange}
          activeGame={activeGame}
          activeGameStylePack={activeGameStylePack}
          onReturnToProject={() =>
            handleModuleChange(lastProjectModule === 'style' ? 'character' : lastProjectModule)
          }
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
          activeStyleStep={activeStyleStep}
          onStyleStepChange={(s) => {
            setActiveModule('style')
            setActiveStyleStep(s)
          }}
          completedStyleSteps={completedStyleSteps}
          stylePacks={stylePacks}
          activeStylePackId={activeStylePack.id || null}
          activeStylePackStatus={activeStylePack.id ? activeStylePack.status : null}
          onSelectStylePack={(id) => void handleSelectStylePack(id)}
          onCreateNewStylePack={handleCreateNewStylePack}
          activeModularStep={activeModularStep}
          onModularStepChange={(s) => {
            handleModuleChange('modular')
            setActiveModularStep(s)
          }}
          completedModularSteps={completedModularSteps}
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
            {activeModule === 'style' && (
              <StyleLabStage
                pack={activeStylePack}
                activeStep={activeStyleStep}
                onStepChange={setActiveStyleStep}
                onUpdatePackLocal={setActiveStylePack}
                onPersistPack={handlePersistStylePack}
                onDeletePack={handleDeleteStylePack}
                onDerivePack={handleDeriveStylePack}
                onClonePack={handleCloneStylePack}
                onDetachPack={handleDetachStylePack}
                onSelectStylePack={(id) => void handleSelectStylePack(id)}
                onExtractStyle={handleExtractStyle}
                onRefineStyle={handleRefineStyle}
                onRunBenchmark={handleRunStyleBenchmark}
                onCreateGameWithPack={(p) => void handleCreateGameWithStylePack(p)}
                savedProjects={savedProjects}
                demoMode={demoMode}
                busy={busy}
                busyLabel={busyLabel}
              />
            )}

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
                    <span>新建游戏项目（内置 {stylePacks.length} 套风格可选）</span>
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

            {!needsGameOnboarding && activeModule === 'modular' && (
              <ModularWorkshopStage
                activeStep={activeModularStep}
                onStepChange={setActiveModularStep}
                activeStylePack={activeGameStylePack}
                bodies={modularBodies}
                parts={modularParts}
                composites={modularComposites}
                savedProjects={savedProjects}
                imageSize={models.imageSize}
                onImageSizeChange={handleImageSizeChange}
                demoMode={demoMode}
                isBusy={busy}
                busyLabel={busyLabel}
                composeSeed={modularComposeSeed}
                onConsumeComposeSeed={() => setModularComposeSeed(null)}
                onGenerateBody={handleGenerateModularBody}
                worldMetrics={activeWorldMetrics}
                onPromoteStyleAnchorToBody={handlePromoteStyleAnchorToBody}
                onRenameBody={handleRenameModularBody}
                onDeleteBody={handleDeleteModularBody}
                onGeneratePart={handleGenerateModularPart}
                onExtractPart={handleExtractModularPart}
                onRenamePart={handleRenameModularPart}
                onDeletePart={handleDeleteModularPart}
                onRenameComposite={handleRenameModularComposite}
                onDeleteComposite={handleDeleteModularComposite}
                onCompose={handleComposeModular}
              />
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
