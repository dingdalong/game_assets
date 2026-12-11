import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, FolderPlus, Palette, Sparkles, X } from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  buildStyleBibleFromFusion,
  CANONICAL_5,
  clampProcessConfigToCapabilities,
  computeBakedProcessHash,
  computeCanonicalBodyPx,
  CORE_STUDIO_ACTION_FPS,
  CORE_STUDIO_ACTIONS,
  createEmptyCalibrationMap,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  DEFAULT_STUDIO_ACTIONS,
  DEFAULT_STYLE_FUSION,
  DEFAULT_STYLE_TECH_SPECS,
  DIRECTIONS_8,
  isCombatVfxAction,
  isCoreStudioAction,
  MIRROR_SOURCE,
  normalizeHexColor,
  normalizePinnedActions,
  normalizeStyleCapabilities,
  pickHydratedProjectView,
  resolveActionCanvasScale,
  resolveImmediateProcessConfig,
  resolveWorldMetrics,
  stylePackToLegacyCharacterStyle,
  type ActionType,
  type AssetChromaSource,
  type CharacterBible,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type CharacterVariantAsset,
  type CharacterVariantKind,
  type ChromaKeyColor,
  type CostMetrics,
  type Direction8,
  type FrameOffset,
  type GameProject,
  type GameProjectSummary,
  type GeminiImageSize,
  type MasterEntryAuditReport,
  type ModelSettings,
  type ModularBaseBody,
  type ModularBodyType,
  type ModularComposeMode,
  type ModularComposeResult,
  type ModularCompositeRecord,
  type ModularEquipmentPart,
  type ModularPartSlot,
  type MotionClipMeta,
  type PixelProcessConfig,
  type ProjectActiveVersions,
  type ProjectHistoryEntry,
  type ProjectManifest,
  type PropIconAsset,
  type QAFrameReport,
  type SavedProjectSummary,
  type SceneProjectSummary,
  type SpriteCalibrationAnchor,
  type StudioQualityTier,
  type StudioStatusResponse,
  type StyleArtRoute,
  type StyleBenchmarkMode,
  type StyleBenchmarkSlot,
  type StyleCapabilities,
  type StylePack,
  type StylePackSummary,
  type SyncExportConfig,
  type SyncExportResult,
  type UiAsset,
  type UpscalableAssetKind,
} from '@shared/types'
import {
  apiAuditMasterEntry,
  apiCalibrateSprites,
  apiCloneStylePack,
  apiComposeModularCharacter,
  apiCreateActionBatchSnapshot,
  apiCreateGame,
  apiCreateManualMasterSnapshot,
  apiCreateProject,
  apiCreateStylePack,
  apiCreateTurnaroundBatchSnapshot,
  apiDeleteCharacterVariant,
  apiDeleteGame,
  apiDeleteModularBody,
  apiDeleteModularComposite,
  apiDeleteModularPart,
  apiDeleteProject,
  apiDeleteProjectHistory,
  apiDeleteStylePack,
  apiDeriveStylePack,
  apiDetachStylePack,
  apiDuplicateProject,
  apiEditMaster,
  apiEditSingleAnchor,
  apiEvaluateQA,
  apiExtractModularPart,
  apiExtractStyle,
  apiForkCharacterVariant,
  apiGenerateCharacterVariant,
  apiGenerateMaster,
  apiGenerateModularBody,
  apiGenerateModularPart,
  apiGenerateSingleAnchor,
  apiGenerateTurnaround,
  apiGenerateWalkStrip,
  apiListGames,
  apiListModularBodies,
  apiListModularComposites,
  apiListModularParts,
  apiListProps,
  apiListScenes,
  apiListStylePacks,
  apiListUiAssets,
  apiLoadGame,
  apiLoadProject,
  apiLoadScene,
  apiLoadStylePack,
  apiPromoteStyleAnchorToBody,
  apiRefineStylePack,
  apiRegenerateBible,
  apiRestoreProjectHistory,
  apiRunStyleBenchmark,
  apiSaveProjectActionDir,
  apiSaveProjectAnchor,
  apiSaveProjectBaked,
  apiSaveProjectMaster,
  apiSaveProjectOverride,
  apiSaveProjectTurnaround,
  apiSyncExportToDisk,
  apiToggleProjectHistoryStar,
  apiUpdateGame,
  apiUpdateModularBody,
  apiUpdateModularComposite,
  apiUpdateModularPart,
  apiUpdateProjectMeta,
  apiUpdateStylePack,
  buildProjectAssetUrl,
  fetchMotionLibrary,
  fetchSavedProjects,
  fetchStudioStatus,
  fetchStudioWorkspaceConfig,
  saveStudioSettings,
  saveStudioWorkspaceConfig,
  setActiveApiGameId,
} from '@/lib/api'
import { buildSyncExportFiles, type ExportActionPayload } from '@/lib/exporters'
import { DEMO_PRESETS, generateDemoPack, type DemoPreset } from '@/lib/demoSprites'
import { loadRealAiDemoSuite, REAL_AI_DEMO_IDS } from '@/lib/demoAssetLoader'
import {
  composeSpriteSheet,
  createPixelBuffer,
  hasNativeTransparentBorder,
  mirrorHorizontal,
  pickActionPeakFrameIndexFromBuffers,
  pickCalibrationBaselineFrameIndex,
  processSpriteBatch,
  type PixelBuffer,
} from '@/lib/pixelCore'
import {
  buildProcessed8DirWalk,
  dataUrlToPixelBuffer,
  loadAndSliceUrlToBuffers,
  loadUrlToPixelBuffer,
  pixelBufferToCanvas,
  pixelBufferToDataUrl,
  sliceDataUrlToBuffers,
} from '@/lib/pixelEngine'
import {
  appendNotification,
  countUnreadNotifications,
  createNotificationRecord,
  createToastFromNotification,
  loadStoredNotifications,
  markAllNotificationsRead,
  MAX_VISIBLE_TOASTS,
  saveStoredNotifications,
  type ActivityNotification,
  type NotificationShortcut,
  type NotifyInput,
  type ToastItem,
} from '@/lib/notifications'
import {
  StudioSidebar,
  StudioTopBar,
  type BundleStep,
  type ModularStep,
  type PropStep,
  type SaveIndicatorState,
  type SceneStep,
  type StudioModule,
  type StudioStep,
  type StyleLabStep,
  type UiStep,
} from '@/components/HeaderBar'
import type { ModularComposeSeed } from '@/components/ModularWorkshopStage'
import {
  createDraftScene,
  useScenePropUiWorkshops,
} from '@/hooks/useScenePropUiWorkshops'
import { useBundleStudio } from '@/hooks/useBundleStudio'

// On-demand route-level code splitting for heavy secondary studio stages (keeps initial JS fast & lean)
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
import { NotificationCenterDrawer, ToastStack } from '@/components/NotificationCenter'
import { GameProjectModal } from '@/components/GameProjectModal'
import { SettingsModal } from '@/components/SettingsModal'
import { CharacterBibleModal } from '@/components/CharacterBibleModal'
import { CharacterLibraryDrawer } from '@/components/CharacterLibraryDrawer'
import { SpriteRulerCalibratorModal } from '@/components/SpriteRulerCalibratorModal'
import { ConceptStage } from '@/components/ConceptStage'
import { TurnaroundStage } from '@/components/TurnaroundStage'
import {
  AnimationStudioStage,
  type CachedDirVideo,
  type DirProgressInfo,
  type PreviewActionPool,
} from '@/components/AnimationStudioStage'
import { resolveAnimatedDirections, type PreviewActionState } from '@/lib/previewState'
import type { PlayableCharacterRuntime } from '@/lib/characterRuntime'

async function fetchUrlAsDataUrl(url: string): Promise<string> {
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`加载资产文件失败 (${resp.status})`)
  const blob = await resp.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取资产数据失败'))
    reader.readAsDataURL(blob)
  })
}

const DEFAULT_CONFIG: CharacterConfig = {
  prompt: DEMO_PRESETS[0].prompt,
  style: DEMO_PRESETS[0].style,
  perspective: 'topdown_34',
  spriteSize: DEMO_PRESETS[0].recommendedSize,
  directionMode: 'mirror_5',
  walkFrameCount: DEMO_PRESETS[0].recommendedFrames,
  walkEngine: DEMO_PRESETS[0].recommendedFrames === 8 ? 'video_omni' : 'keyframe_image',
  videoResolution: '720p',
  sourceRenderMode: 'native_pixel',
  useMultiViewVideoRef: true,
  useMotionTemplate: true,
  motionRenderStyle: 'openpose',
  referenceImageDataUrl: null,
}

const DEFAULT_PROCESS_CONFIG: PixelProcessConfig = {
  outputMode: 'pixel',
  removeBackground: true,
  chromaHex: 'auto',
  chromaTolerance: 72,
  despillStrength: 65,
  matchAnchorColor: false,
  matchAnchorColorDirs: {},
  quantizeToGrid: true,
  targetSize: DEMO_PRESETS[0].recommendedSize,
  sampleMethod: 'majority',
  lockGlobalPalette: true,
  maxColors: DEMO_PRESETS[0].recommendedMaxColors,
  alignFeetBaseline: true,
  verticalAlignMode: 'auto',
  footMarginPx: 2,
  addOutline: false,
  outlineColor: '#1A1528',
}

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

function buildDefaultsForStylePack(pack: StylePack | null): {
  config: CharacterConfig
  processConfig: PixelProcessConfig
} {
  if (!pack) {
    return {
      config: { ...DEFAULT_CONFIG, prompt: '', referenceImageDataUrl: null },
      processConfig: { ...DEFAULT_PROCESS_CONFIG },
    }
  }
  const caps = normalizeStyleCapabilities(
    pack.fusion.artRoute,
    pack.capabilities,
    pack.techSpecs.defaultSpriteSize
  )
  const isHd2d = pack.fusion.artRoute === 'hd_2d'
  const cfg: CharacterConfig = {
    ...DEFAULT_CONFIG,
    prompt: '',
    stylePackId: pack.id,
    style: stylePackToLegacyCharacterStyle(pack),
    perspective: pack.techSpecs.perspective,
    sourceRenderMode: pack.techSpecs.sourceRenderMode,
    spriteSize: pack.techSpecs.defaultSpriteSize,
    directionMode: 'full_8',
    videoResolution: isHd2d ? '720p' : DEFAULT_CONFIG.videoResolution,
    palettePreference: '',
    referenceImageDataUrl: null,
  }
  const proc = clampProcessConfigToCapabilities(
    {
      ...DEFAULT_PROCESS_CONFIG,
      outputMode: caps.outputMode,
      targetSize: pack.techSpecs.defaultSpriteSize,
      quantizeToGrid: !isHd2d,
      lockGlobalPalette: !isHd2d && caps.allowGlobalPaletteLock,
      addOutline: false,
      footMarginPx: isHd2d ? 4 : 2,
    },
    caps,
    pack.techSpecs.defaultSpriteSize
  )
  return { config: cfg, processConfig: proc }
}

export default function App() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('pixelforge_sidebar_collapsed') === '1'
    } catch {
      return false
    }
  })
  const [activeModule, setActiveModule] = useState<StudioModule>('character')
  const [lastProjectModule, setLastProjectModule] = useState<StudioModule>('character')
  const [activeStep, setActiveStep] = useState<StudioStep>('concept')
  const [activeStyleStep, setActiveStyleStep] = useState<StyleLabStep>('configure')
  const [activeModularStep, setActiveModularStep] = useState<ModularStep>('bodies')
  const [activeSceneStep, setActiveSceneStep] = useState<SceneStep>('concept')
  const [activePropStep, setActivePropStep] = useState<PropStep>('create')
  const [activeUiStep, setActiveUiStep] = useState<UiStep>('create')
  const [activeBundleStep, setActiveBundleStep] = useState<BundleStep>('audit')
  const [games, setGames] = useState<GameProjectSummary[]>([])
  const [activeGame, setActiveGame] = useState<GameProject | null>(null)
  const [activeGameStylePack, setActiveGameStylePack] = useState<StylePack | null>(null)
  const [gameModalOpen, setGameModalOpen] = useState(false)
  const [gameModalTab, setGameModalTab] = useState<'create' | 'manage'>('create')
  const [gameModalPreselectStyleId, setGameModalPreselectStyleId] = useState<string | null>(null)
  const [stylePacks, setStylePacks] = useState<StylePackSummary[]>([])
  const [activeStylePack, setActiveStylePack] = useState<StylePack>(() => createDraftStylePack())
  const [boundStylePack, setBoundStylePack] = useState<StylePack | null>(null)
  const [modularBodies, setModularBodies] = useState<ModularBaseBody[]>([])
  const [modularParts, setModularParts] = useState<ModularEquipmentPart[]>([])
  const [modularComposites, setModularComposites] = useState<ModularCompositeRecord[]>([])
  const [modularComposeSeed, setModularComposeSeed] = useState<ModularComposeSeed | null>(null)
  const [demoMode, setDemoMode] = useState(true)
  const [status, setStatus] = useState<StudioStatusResponse | null>(null)
  const [models, setModels] = useState<ModelSettings>({
    imageModel: 'gemini-nano-banana-3',
    textModel: 'gemini-4-hydrogen',
    videoModel: 'gemini-omni-1.2-flash',
    imageSize: '1K',
    batchImageSize: '1K',
  })
  const [qualityTier, setQualityTier] = useState<StudioQualityTier>('preview_1k')

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [bibleModalOpen, setBibleModalOpen] = useState(false)
  const [bibleRegenBusy, setBibleRegenBusy] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [libraryInitialTab, setLibraryInitialTab] = useState<'library' | 'history'>('library')
  const [savedProjects, setSavedProjects] = useState<SavedProjectSummary[]>([])
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [activeProjectName, setActiveProjectName] = useState<string>(DEMO_PRESETS[0].bible.name)
  const [activeHistory, setActiveHistory] = useState<ProjectHistoryEntry[]>([])
  const [activeVersions, setActiveVersions] = useState<ProjectActiveVersions>({})
  const [activeVariants, setActiveVariants] = useState<CharacterVariantAsset[]>([])
  const [saveState, setSaveState] = useState<SaveIndicatorState>('demo')
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null)
  const [syncExportConfig, setSyncExportConfig] = useState<SyncExportConfig>({
    targetDir: '',
    preset: 'godot4',
    createSubfolder: true,
  })
  const [lastSyncResult, setLastSyncResult] = useState<SyncExportResult | null>(null)
  const activeModuleRef = useRef<StudioModule>(activeModule)
  activeModuleRef.current = activeModule
  const activeStepRef = useRef<StudioStep>(activeStep)
  activeStepRef.current = activeStep
  const activeSceneStepRef = useRef<SceneStep>(activeSceneStep)
  activeSceneStepRef.current = activeSceneStep

  const hydratingRef = useRef(false)
  const hydrateSeqRef = useRef(0)
  const activeManifestRef = useRef<ProjectManifest | null>(null)
  const actionHydratePromisesRef = useRef<Map<string, Promise<void>>>(new Map())
  const [persistedActionDirMap, setPersistedActionDirMap] = useState<
    Record<string, Direction8[]>
  >({})
  const savingBinaryRef = useRef(false)
  const activeProjectIdRef = useRef<string | null>(null)
  activeProjectIdRef.current = activeProjectId
  const creatingProjectPromiseRef = useRef<Promise<string | null> | null>(null)

  const [notifications, setNotifications] = useState<ActivityNotification[]>(() =>
    loadStoredNotifications()
  )
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [notificationCenterOpen, setNotificationCenterOpen] = useState(false)
  const notificationBellRef = useRef<HTMLButtonElement>(null)
  const [activeTaskStartedAt, setActiveTaskStartedAt] = useState<number | null>(null)

  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [busyLabel, setBusyLabel] = useState('')
  const [regeneratingDir, setRegeneratingDir] = useState<Direction8 | null>(null)
  const [motionCatalog, setMotionCatalog] = useState<MotionClipMeta[]>([])
  const [pinnedActions, setPinnedActions] = useState<ActionType[]>([...CORE_STUDIO_ACTIONS])
  const [activeAction, setActiveAction] = useState<ActionType>('walk')
  const [actionDirProgress, setActionDirProgress] = useState<
    Record<ActionType, Partial<Record<Direction8, DirProgressInfo>>>
  >({ walk: {}, idle: {}, attack: {} })
  const [actionCachedVideos, setActionCachedVideos] = useState<
    Record<ActionType, Partial<Record<Direction8, CachedDirVideo>>>
  >({ walk: {}, idle: {}, attack: {} })
  const [actionCycleDrift, setActionCycleDrift] = useState<
    Partial<Record<ActionType, Partial<Record<Direction8, number>>>>
  >({})
  const [actionCustomFrameCounts, setActionCustomFrameCounts] = useState<
    Partial<Record<ActionType, number>>
  >({})
  const [qaBusy, setQaBusy] = useState(false)
  const [qaReport, setQaReport] = useState<QAFrameReport | null>(null)
  const [masterAuditBusy, setMasterAuditBusy] = useState(false)
  const [masterEntryAudit, setMasterEntryAudit] = useState<MasterEntryAuditReport | null>(null)
  const [calibrations, setCalibrations] = useState<CharacterCalibrationMap>(() =>
    createEmptyCalibrationMap()
  )
  const calibrationsRef = useRef<CharacterCalibrationMap>(calibrations)
  calibrationsRef.current = calibrations
  const [calibratingScope, setCalibratingScope] = useState<'master' | 'anchors' | 'action' | null>(
    null
  )
  const [autoCalibrateOnGenerate, setAutoCalibrateOnGenerate] = useState<boolean>(true)
  const autoCalibrateRef = useRef<boolean>(autoCalibrateOnGenerate)
  autoCalibrateRef.current = autoCalibrateOnGenerate
  const [calibratorTarget, setCalibratorTarget] = useState<{
    scope: 'master' | 'anchors' | 'action'
    direction: Direction8
    actionType?: ActionType
  } | null>(null)

  const [config, setConfig] = useState<CharacterConfig>(DEFAULT_CONFIG)
  const [activePresetId, setActivePresetId] = useState<string>(DEMO_PRESETS[0].id)
  const [bible, setBible] = useState<CharacterBible | null>(null)
  const [chromaHex, setChromaHex] = useState<ChromaKeyColor>('#00FF00')
  const [masterInteractionId, setMasterInteractionId] = useState<string | undefined>(undefined)

  // Raw assets (kept untouched so real-time pixel post-processor sliders can re-run losslessly!)
  const [rawMasterBuf, setRawMasterBuf] = useState<PixelBuffer | null>(null)
  const [rawMasterDataUrl, setRawMasterDataUrl] = useState<string | null>(null)
  const [rawTurnaroundSheetUrl, setRawTurnaroundSheetUrl] = useState<string | null>(null)
  const [rawAnchors, setRawAnchors] = useState<Partial<Record<Direction8, PixelBuffer>>>({})
  const [rawAnchorsDataUrl, setRawAnchorsDataUrl] = useState<Partial<Record<Direction8, string>>>({})
  const [anchorChromaMap, setAnchorChromaMap] = useState<
    Partial<Record<Direction8, AssetChromaSource>>
  >({})
  const [actionChromaMap, setActionChromaMap] = useState<
    Record<ActionType, Partial<Record<Direction8, AssetChromaSource>>>
  >({ walk: {}, idle: {}, attack: {} })
  const [bakedMasterCache, setBakedMasterCache] = useState<{
    hash: string
    buf: PixelBuffer
  } | null>(null)
  const [bakedAnchorsCache, setBakedAnchorsCache] = useState<
    Partial<Record<Direction8, { hash: string; buf: PixelBuffer }>>
  >({})
  const [bakedActionsCache, setBakedActionsCache] = useState<
    Record<ActionType, Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>>
  >({ walk: {}, idle: {}, attack: {} })
  const bakedActionsCacheRef = useRef(bakedActionsCache)
  bakedActionsCacheRef.current = bakedActionsCache
  const [persistedOverrideKeysMap, setPersistedOverrideKeysMap] = useState<
    Record<ActionType, Partial<Record<Direction8, number[]>>>
  >({ walk: {}, idle: {}, attack: {} })
  const bakedWrittenHashRef = useRef<Map<string, string>>(new Map())
  const [rawActionFrames, setRawActionFrames] = useState<
    Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>
  >({ walk: {}, idle: {}, attack: {} })
  const rawActionFramesRef = useRef(rawActionFrames)
  rawActionFramesRef.current = rawActionFrames

  // Real-time Pixel Post-Processing State
  const [processConfig, setProcessConfig] = useState<PixelProcessConfig>(DEFAULT_PROCESS_CONFIG)
  const [actionFps, setActionFps] = useState<Record<ActionType, number>>({
    ...CORE_STUDIO_ACTION_FPS,
    walk: DEMO_PRESETS[0].recommendedFrames >= 8 ? 10 : 8,
  })
  const [actionOffsets, setActionOffsets] = useState<
    Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
  >({ walk: {}, idle: {}, attack: {} })
  const [actionManualOverrides, setActionManualOverrides] = useState<
    Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>
  >({ walk: {}, idle: {}, attack: {} })

  const [cost, setCost] = useState<CostMetrics>({
    imageCalls: 0,
    textCalls: 0,
    videoCalls: 0,
    estimatedUsd: 0,
  })

  useEffect(() => {
    saveStoredNotifications(notifications)
  }, [notifications])

  const unreadCounts = useMemo(() => countUnreadNotifications(notifications), [notifications])

  const activeTaskLabel = busy
    ? busyLabel || '正在执行 AI 生成任务…'
    : regeneratingDir
      ? `正在处理 ${regeneratingDir} 方向锚点…`
      : bibleRegenBusy
        ? 'Gemini 4 正在看图重写一致性描述…'
        : qaBusy
          ? 'Gemini 4 正在执行 8 方向视觉质检…'
          : masterAuditBusy
            ? '正在执行正面定妆入口体检…'
            : calibratingScope
              ? 'Gemini 4 正在执行 AI 视觉定标…'
              : null

  useEffect(() => {
    if (activeTaskLabel) {
      setActiveTaskStartedAt((prev) => prev ?? Date.now())
    } else {
      setActiveTaskStartedAt(null)
    }
  }, [activeTaskLabel])

  const notify = useCallback((input: NotifyInput) => {
    const record = createNotificationRecord(input)
    setNotifications((prev) => appendNotification(prev, record))
    if (input.toast !== false) {
      const toast = createToastFromNotification(record, input.persistent)
      setToasts((prev) => [toast, ...prev].slice(0, MAX_VISIBLE_TOASTS))
    }
  }, [])

  const addCost = useCallback((delta: Partial<CostMetrics>) => {
    setCost((prev) => ({
      imageCalls: prev.imageCalls + (delta.imageCalls || 0),
      textCalls: prev.textCalls + (delta.textCalls || 0),
      videoCalls: prev.videoCalls + (delta.videoCalls || 0),
      estimatedUsd: Number((prev.estimatedUsd + (delta.estimatedUsd || 0)).toFixed(5)),
    }))
  }, [])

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
    customSceneTiles,
  } = useScenePropUiWorkshops({
    config,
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
    addCost,
    notify,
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
    addCost,
    notify,
    syncFilesToEngineDir,
    onAfterAssetMutationRefresh: (kind, id) => afterAssetMutationRefreshRef.current(kind, id),
  })

  const handleModuleChange = useCallback((nextMod: StudioModule) => {
    setActiveModule(nextMod)
    if (nextMod !== 'style') {
      setLastProjectModule(nextMod)
    }
  }, [])

  const openGameModal = useCallback(
    (tab: 'create' | 'manage' = 'create', preselectStyleId?: string | null) => {
      setGameModalTab(tab)
      setGameModalPreselectStyleId(preselectStyleId ?? null)
      setGameModalOpen(true)
    },
    []
  )

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }

  const handleOpenNotifications = () => {
    setNotificationCenterOpen(true)
    setNotifications((prev) => markAllNotificationsRead(prev))
  }

  const handleNotificationShortcut = (shortcut: NotificationShortcut) => {
    if (shortcut === 'open_history') {
      setLibraryInitialTab('history')
      setLibraryOpen(true)
    } else if (shortcut === 'open_settings') {
      setSettingsOpen(true)
    } else if (shortcut === 'open_bible') {
      setBibleModalOpen(true)
    }
  }

  const refreshMotionLibrary = async () => {
    try {
      const list = await fetchMotionLibrary()
      setMotionCatalog(list)
      const validIds = new Set(list.map((m) => m.id))
      setPinnedActions((prev) => {
        const next = prev.filter((id) => id === 'walk' || id === 'run' || validIds.has(id))
        return next.length > 0 ? next : ['walk', 'run']
      })
      setActiveAction((prev) =>
        prev === 'walk' || prev === 'run' || validIds.has(prev) ? prev : 'walk'
      )
    } catch {
      // Offline / API server not started yet
    }
  }

  const refreshSavedProjects = async () => {
    try {
      const list = await fetchSavedProjects()
      setSavedProjects(list)
      return list
    } catch {
      return [] as SavedProjectSummary[]
    }
  }

  const computeManifestCanonicalBodyPx = (
    manifest: ProjectManifest,
    pack: StylePack | null
  ): number => {
    const metrics = resolveWorldMetrics(pack, manifest.processConfig.outputMode !== 'hd_smooth')
    const hs =
      typeof manifest.config.heightScale === 'number' && Number.isFinite(manifest.config.heightScale)
        ? Math.max(0.35, Math.min(2.0, manifest.config.heightScale))
        : 1.0
    return computeCanonicalBodyPx(manifest.processConfig.targetSize, metrics, hs)
  }

  const hydrateSingleActionFromManifest = async (
    manifest: ProjectManifest,
    act: ActionType,
    seq: number,
    options?: { forceRaw?: boolean; canonicalBodyPxHint?: number }
  ): Promise<void> => {
    const forceRaw = Boolean(options?.forceRaw)
    const promiseKey = `${seq}:${act}:${forceRaw ? 'raw' : 'auto'}`
    const existing = actionHydratePromisesRef.current.get(promiseKey)
    if (existing) return existing

    const task = (async () => {
      if (hydrateSeqRef.current !== seq) return
      const dirMap = manifest.assets.actions?.[act]
      if (!dirMap) return
      const entries = Object.entries(dirMap) as [
        Direction8,
        NonNullable<typeof dirMap>[Direction8],
      ][]
      if (entries.length === 0) return

      const assetUrl = (rel: string) => buildProjectAssetUrl(manifest.id, rel, manifest.updatedAt)
      const bodyPx =
        options?.canonicalBodyPxHint ??
        computeManifestCanonicalBodyPx(
          manifest,
          activeGameStylePack || (boundStylePack?.id === manifest.config.stylePackId ? boundStylePack : null)
        )
      const actMeta = motionCatalog.find((m) => m.id === act)
      const actScale = resolveActionCanvasScale(
        act,
        manifest.config.actionCanvasScales,
        actMeta?.framingProfile
      )
      const actTargetSize = Math.round(manifest.processConfig.targetSize * actScale)

      const dirFrames: Partial<Record<Direction8, PixelBuffer[]>> = {}
      const dirBaked: Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>> = {}
      const dirOverrides: Partial<Record<Direction8, Record<number, PixelBuffer>>> = {}
      const tasks: Promise<void>[] = []

      for (const [dir, ref] of entries) {
        if (!ref) continue
        const expectedHash = computeBakedProcessHash({
          processConfig: manifest.processConfig,
          canonicalBodyPx: bodyPx,
          targetSize: actTargetSize,
          calibration: manifest.calibrations?.actions?.[act]?.[dir] ?? null,
          offsets: manifest.actionOffsets?.[act]?.[dir],
          overrideKeys: Object.keys(manifest.assets.overrides?.[act]?.[dir] || {}).map(Number),
          matchAnchorColorDir: Boolean(manifest.processConfig.matchAnchorColorDirs?.[dir]),
          preserveVerticalArc: Boolean(actMeta?.preserveVerticalArc),
        })
        if (!forceRaw && ref.bakedFile && ref.bakedProcessHash === expectedHash) {
          tasks.push(
            loadAndSliceUrlToBuffers(assetUrl(ref.bakedFile), ref.cols, ref.rows)
              .then((tiles) => {
                const sliced = tiles.slice(0, ref.frameCount)
                if (sliced.length > 0) {
                  dirBaked[dir] = { hash: expectedHash, frames: sliced }
                  bakedWrittenHashRef.current.set(`action:${act}:${dir}`, expectedHash)
                }
              })
              .catch(async () => {
                const rawTiles = await loadAndSliceUrlToBuffers(
                  assetUrl(ref.file),
                  ref.cols,
                  ref.rows
                ).catch(() => [])
                if (rawTiles.length > 0) dirFrames[dir] = rawTiles.slice(0, ref.frameCount)
              })
          )
        } else {
          tasks.push(
            loadAndSliceUrlToBuffers(assetUrl(ref.file), ref.cols, ref.rows)
              .then((tiles) => {
                dirFrames[dir] = tiles.slice(0, ref.frameCount)
              })
              .catch(() => {})
          )
        }
      }

      const ovMap = manifest.assets.overrides?.[act]
      if (ovMap && (forceRaw || Object.keys(dirBaked).length < entries.length)) {
        for (const [dir, frameMap] of Object.entries(ovMap) as [
          Direction8,
          Record<number, string>,
        ][]) {
          dirOverrides[dir] = {}
          for (const [idxStr, rel] of Object.entries(frameMap || {})) {
            const fIdx = Number(idxStr)
            tasks.push(
              loadUrlToPixelBuffer(assetUrl(rel))
                .then((buf) => {
                  dirOverrides[dir]![fIdx] = buf
                })
                .catch(() => {})
            )
          }
        }
      }

      await Promise.all(tasks)
      if (hydrateSeqRef.current !== seq) return

      if (Object.keys(dirBaked).length > 0) {
        setBakedActionsCache((prev) => ({
          ...prev,
          [act]: { ...(prev[act] || {}), ...dirBaked },
        }))
      }
      if (Object.keys(dirFrames).length > 0) {
        rawActionFramesRef.current = {
          ...rawActionFramesRef.current,
          [act]: { ...(rawActionFramesRef.current[act] || {}), ...dirFrames },
        }
        setRawActionFrames((prev) => ({
          ...prev,
          [act]: { ...(prev[act] || {}), ...dirFrames },
        }))
      }
      if (Object.keys(dirOverrides).length > 0) {
        setActionManualOverrides((prev) => ({ ...prev, [act]: dirOverrides }))
      }
    })()

    actionHydratePromisesRef.current.set(promiseKey, task)
    return task
  }

  const ensureManifestActionLoaded = async (
    act: ActionType,
    opts?: { forceRaw?: boolean }
  ): Promise<void> => {
    const manifest = activeManifestRef.current
    if (!manifest) return
    await hydrateSingleActionFromManifest(manifest, act, hydrateSeqRef.current, opts)
  }

  const ensureAllManifestActionsLoaded = async (opts?: { forceRaw?: boolean }): Promise<void> => {
    const manifest = activeManifestRef.current
    if (!manifest) return
    const seq = hydrateSeqRef.current
    const acts = Object.keys(manifest.assets.actions || {})
    for (const act of acts) {
      if (hydrateSeqRef.current !== seq) return
      await hydrateSingleActionFromManifest(manifest, act, seq, opts)
    }
  }

  const hydrateProjectFromManifest = async (
    manifest: ProjectManifest,
    opts?: { autoSelectStep?: boolean; preferredAction?: ActionType }
  ) => {
    const seq = ++hydrateSeqRef.current
    activeManifestRef.current = manifest
    actionHydratePromisesRef.current.clear()
    hydratingRef.current = true
    try {
      const assetUrl = (rel: string) => buildProjectAssetUrl(manifest.id, rel, manifest.updatedAt)
      const hydratedView = pickHydratedProjectView(manifest)
      const preferredAct = opts?.preferredAction
      const primaryAction =
        preferredAct &&
        (hydratedView.pinnedActions.includes(preferredAct) ||
          Boolean(manifest.assets.actions?.[preferredAct]))
          ? preferredAct
          : hydratedView.action

      // Load bound StylePack + Master + Turnaround + Anchors + ONLY Primary Action in ONE parallel pass!
      // Secondary actions (e.g. idle / heavy 512px attack) trickle-load in the background after first paint
      // so cold refresh paints in <1s instead of freezing the browser for 7+ seconds!
      const boundPackPromise: Promise<StylePack | null> = activeGameStylePack
        ? Promise.resolve(activeGameStylePack)
        : manifest.config.stylePackId
          ? activeStylePack.id === manifest.config.stylePackId
            ? Promise.resolve(activeStylePack)
            : apiLoadStylePack(manifest.config.stylePackId).catch(() => null)
          : Promise.resolve(null)

      const loadedBoundPack = await boundPackPromise
      if (hydrateSeqRef.current !== seq) return
      const expectedBodyPx = computeManifestCanonicalBodyPx(manifest, loadedBoundPack)
      bakedWrittenHashRef.current.clear()

      let masterUrl: string | null = null
      let masterBuf: PixelBuffer | null = null
      let loadedBakedMaster: { hash: string; buf: PixelBuffer } | null = null
      let turnaroundUrl: string | null = null
      const loadedAnchors: Partial<Record<Direction8, PixelBuffer>> = {}
      const loadedAnchorUrls: Partial<Record<Direction8, string>> = {}
      const loadedBakedAnchors: Partial<Record<Direction8, { hash: string; buf: PixelBuffer }>> = {}
      const loadedFrames: Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>> = {
        walk: {},
        idle: {},
        attack: {},
      }
      const loadedBakedActions: Record<
        ActionType,
        Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>
      > = {
        walk: {},
        idle: {},
        attack: {},
      }
      const loadedVideos: Record<ActionType, Partial<Record<Direction8, CachedDirVideo>>> = {
        walk: {},
        idle: {},
        attack: {},
      }
      const loadedActionChroma: Record<
        ActionType,
        Partial<Record<Direction8, AssetChromaSource>>
      > = {
        walk: {},
        idle: {},
        attack: {},
      }
      const loadedOverrides: Record<
        ActionType,
        Partial<Record<Direction8, Record<number, PixelBuffer>>>
      > = {
        walk: {},
        idle: {},
        attack: {},
      }
      const loadedOverrideKeys: Record<ActionType, Partial<Record<Direction8, number[]>>> = {
        walk: {},
        idle: {},
        attack: {},
      }
      for (const [act, ovDirMap] of Object.entries(manifest.assets.overrides || {})) {
        loadedOverrideKeys[act] = {}
        for (const [dir, fMap] of Object.entries(ovDirMap || {}) as [
          Direction8,
          Record<number, string>,
        ][]) {
          const keys = Object.keys(fMap || {})
            .map(Number)
            .filter((n) => Number.isFinite(n))
          if (keys.length > 0) loadedOverrideKeys[act][dir] = keys
        }
      }
      const persistedDirs: Record<string, Direction8[]> = {}

      // Seed video URLs, recorded per-asset chromaHex & persisted dir counts synchronously from manifest JSON (0 bytes!)
      for (const [act, dirMap] of Object.entries(manifest.assets.actions || {})) {
        if (!loadedFrames[act]) loadedFrames[act] = {}
        if (!loadedBakedActions[act]) loadedBakedActions[act] = {}
        if (!loadedVideos[act]) loadedVideos[act] = {}
        if (!loadedActionChroma[act]) loadedActionChroma[act] = {}
        if (!loadedOverrides[act]) loadedOverrides[act] = {}
        const dirs: Direction8[] = []
        for (const [dir, ref] of Object.entries(dirMap || {}) as [
          Direction8,
          NonNullable<typeof dirMap>[Direction8],
        ][]) {
          if (!ref) continue
          dirs.push(dir)
          if (ref.chromaHex) loadedActionChroma[act][dir] = ref.chromaHex
          if (ref.bakedProcessHash) {
            bakedWrittenHashRef.current.set(`action:${act}:${dir}`, ref.bakedProcessHash)
          }
          if (ref.videoFile) {
            loadedVideos[act][dir] = {
              videoUrl: assetUrl(ref.videoFile),
              startNorm: ref.startNorm,
              periodNorm: ref.periodNorm,
            }
          }
        }
        if (dirs.length > 0) persistedDirs[act] = dirs
      }

      const phase1Tasks: Promise<void>[] = []

      if (manifest.assets.hasMaster) {
        const expectedMasterHash = computeBakedProcessHash({
          processConfig: manifest.processConfig,
          canonicalBodyPx: expectedBodyPx,
          targetSize: manifest.processConfig.targetSize,
          calibration: manifest.calibrations?.master || manifest.calibrations?.anchors?.S || null,
        })
        if (
          manifest.assets.bakedMaster?.file &&
          manifest.assets.bakedMaster.processHash === expectedMasterHash
        ) {
          bakedWrittenHashRef.current.set('master', expectedMasterHash)
          phase1Tasks.push(
            loadUrlToPixelBuffer(assetUrl(manifest.assets.bakedMaster.file))
              .then((buf) => {
                loadedBakedMaster = { hash: expectedMasterHash, buf }
              })
              .catch(() => {})
          )
        }
        phase1Tasks.push(
          (async () => {
            const url = await fetchUrlAsDataUrl(assetUrl('master.png'))
            const buf = await dataUrlToPixelBuffer(url)
            masterUrl = url
            masterBuf = buf
            if (!loadedAnchors.S) loadedAnchors.S = buf
            if (!loadedAnchorUrls.S) loadedAnchorUrls.S = url
          })().catch(() => {})
        )
      }

      if (manifest.assets.hasTurnaround) {
        phase1Tasks.push(
          fetchUrlAsDataUrl(assetUrl('turnaround.png'))
            .then((url) => {
              turnaroundUrl = url
            })
            .catch(() => {})
        )
      }

      for (const [dir, rel] of Object.entries(manifest.assets.anchors || {}) as [
        Direction8,
        string,
      ][]) {
        if (!rel) continue
        const expectedAnchorHash = computeBakedProcessHash({
          processConfig: manifest.processConfig,
          canonicalBodyPx: expectedBodyPx,
          targetSize: manifest.processConfig.targetSize,
          calibration: manifest.calibrations?.anchors?.[dir] ?? null,
        })
        const bakedAnchorRef = manifest.assets.bakedAnchors?.[dir]
        if (bakedAnchorRef?.file && bakedAnchorRef.processHash === expectedAnchorHash) {
          bakedWrittenHashRef.current.set(`anchor:${dir}`, expectedAnchorHash)
          phase1Tasks.push(
            loadUrlToPixelBuffer(assetUrl(bakedAnchorRef.file))
              .then((buf) => {
                loadedBakedAnchors[dir] = { hash: expectedAnchorHash, buf }
              })
              .catch(() => {})
          )
        }
        // `anchors/S.png` is identical to `master.png` — reuse master buffer instead of downloading 1.5MB twice!
        if (dir === 'S' && manifest.assets.hasMaster) continue
        phase1Tasks.push(
          (async () => {
            try {
              const url = await fetchUrlAsDataUrl(assetUrl(rel))
              loadedAnchorUrls[dir] = url
              loadedAnchors[dir] = await dataUrlToPixelBuffer(url)
            } catch {
              // Skip missing file gracefully
            }
          })()
        )
      }

      // Phase 1 action: hit persisted `baked` transparent strip (0ms CPU!) when `processHash` matches,
      // falling back cleanly to lossless raw strip decoding only on cache miss!
      const primaryDirMap = manifest.assets.actions?.[primaryAction]
      let primaryUsedRaw = false
      if (primaryDirMap) {
        const primaryMeta = motionCatalog.find((m) => m.id === primaryAction)
        const primaryScale = resolveActionCanvasScale(
          primaryAction,
          manifest.config.actionCanvasScales,
          primaryMeta?.framingProfile
        )
        const primaryTargetSize = Math.round(manifest.processConfig.targetSize * primaryScale)
        for (const [dir, ref] of Object.entries(primaryDirMap) as [
          Direction8,
          NonNullable<typeof primaryDirMap>[Direction8],
        ][]) {
          if (!ref) continue
          const expectedHash = computeBakedProcessHash({
            processConfig: manifest.processConfig,
            canonicalBodyPx: expectedBodyPx,
            targetSize: primaryTargetSize,
            calibration: manifest.calibrations?.actions?.[primaryAction]?.[dir] ?? null,
            offsets: manifest.actionOffsets?.[primaryAction]?.[dir],
            overrideKeys: Object.keys(manifest.assets.overrides?.[primaryAction]?.[dir] || {}).map(
              Number
            ),
            matchAnchorColorDir: Boolean(manifest.processConfig.matchAnchorColorDirs?.[dir]),
            preserveVerticalArc: Boolean(primaryMeta?.preserveVerticalArc),
          })
          if (ref.bakedFile && ref.bakedProcessHash === expectedHash) {
            phase1Tasks.push(
              loadAndSliceUrlToBuffers(assetUrl(ref.bakedFile), ref.cols, ref.rows)
                .then((tiles) => {
                  const sliced = tiles.slice(0, ref.frameCount)
                  if (sliced.length > 0) {
                    loadedBakedActions[primaryAction][dir] = { hash: expectedHash, frames: sliced }
                  }
                })
                .catch(async () => {
                  const rawTiles = await loadAndSliceUrlToBuffers(
                    assetUrl(ref.file),
                    ref.cols,
                    ref.rows
                  ).catch(() => [])
                  if (rawTiles.length > 0) {
                    loadedFrames[primaryAction][dir] = rawTiles.slice(0, ref.frameCount)
                  }
                })
            )
          } else {
            primaryUsedRaw = true
            phase1Tasks.push(
              loadAndSliceUrlToBuffers(assetUrl(ref.file), ref.cols, ref.rows)
                .then((tiles) => {
                  loadedFrames[primaryAction][dir] = tiles.slice(0, ref.frameCount)
                })
                .catch(() => {})
            )
          }
        }
        // Mark primary action auto-hydration fulfilled
        actionHydratePromisesRef.current.set(`${seq}:${primaryAction}:auto`, Promise.resolve())
        if (primaryUsedRaw) {
          actionHydratePromisesRef.current.set(`${seq}:${primaryAction}:raw`, Promise.resolve())
        }
      }

      const primaryOvMap = manifest.assets.overrides?.[primaryAction]
      if (primaryOvMap && primaryUsedRaw) {
        for (const [dir, frameMap] of Object.entries(primaryOvMap) as [
          Direction8,
          Record<number, string>,
        ][]) {
          loadedOverrides[primaryAction][dir] = {}
          for (const [idxStr, rel] of Object.entries(frameMap || {})) {
            const fIdx = Number(idxStr)
            phase1Tasks.push(
              loadUrlToPixelBuffer(assetUrl(rel))
                .then((buf) => {
                  loadedOverrides[primaryAction][dir]![fIdx] = buf
                })
                .catch(() => {})
            )
          }
        }
      }

      await Promise.all(phase1Tasks)
      if (hydrateSeqRef.current !== seq) return

      const normalizedBible = manifest.bible
        ? {
            ...manifest.bible,
            colorPalette: (manifest.bible.colorPalette || []).map(normalizeHexColor),
          }
        : null

      activeProjectIdRef.current = manifest.id
      setActiveProjectId(manifest.id)
      setActiveProjectName(manifest.name)
      setActiveHistory(manifest.history || [])
      setActiveVersions(manifest.activeVersions || {})
      setActiveVariants(manifest.variants || [])
      setLastSavedAt(manifest.updatedAt)
      setSaveState('saved')
      setLastSyncResult(null)
      setActivePresetId('')
      setPersistedActionDirMap(persistedDirs)
      setPersistedOverrideKeysMap(loadedOverrideKeys)
      setAnchorChromaMap(manifest.assets.anchorChroma || {})
      setActionChromaMap(loadedActionChroma)
      setBakedMasterCache(loadedBakedMaster)
      setBakedAnchorsCache(loadedBakedAnchors)
      bakedActionsCacheRef.current = loadedBakedActions
      setBakedActionsCache(loadedBakedActions)
      const effectivePackForClamp = activeGameStylePack || loadedBoundPack
      const effectiveCapsForClamp = effectivePackForClamp
        ? normalizeStyleCapabilities(
            effectivePackForClamp.fusion.artRoute,
            effectivePackForClamp.capabilities,
            effectivePackForClamp.techSpecs.defaultSpriteSize
          )
        : null
      const clampedManifestProcess = effectiveCapsForClamp
        ? clampProcessConfigToCapabilities(
            manifest.processConfig,
            effectiveCapsForClamp,
            effectivePackForClamp?.techSpecs.defaultSpriteSize
          )
        : manifest.processConfig
      setBoundStylePack(effectivePackForClamp)
      setConfig(manifest.config)
      setBible(normalizedBible)
      setChromaHex(manifest.chromaHex)
      setMasterInteractionId(manifest.masterInteractionId)
      setProcessConfig(clampedManifestProcess)
      setPinnedActions(hydratedView.pinnedActions)
      setActiveAction(primaryAction)
      if (opts?.autoSelectStep) {
        setActiveStep(hydratedView.step)
      }
      setActionFps({ ...CORE_STUDIO_ACTION_FPS, ...(manifest.actionFps || {}) })
      setActionOffsets({ walk: {}, idle: {}, attack: {}, ...(manifest.actionOffsets || {}) })
      setCalibrations(
        manifest.calibrations
          ? {
              master: manifest.calibrations.master,
              anchors: manifest.calibrations.anchors || {},
              actions: manifest.calibrations.actions || {},
            }
          : createEmptyCalibrationMap()
      )
      setRawMasterBuf(masterBuf)
      setRawMasterDataUrl(masterUrl)
      setRawTurnaroundSheetUrl(turnaroundUrl)
      setRawAnchors(loadedAnchors)
      setRawAnchorsDataUrl(loadedAnchorUrls)
      rawActionFramesRef.current = loadedFrames
      setRawActionFrames(loadedFrames)
      setActionCachedVideos(loadedVideos)
      setActionManualOverrides(loadedOverrides)
      setActionDirProgress({ walk: {}, idle: {}, attack: {} })
      setQaReport(manifest.lastQaReport ?? null)

      // Phase 2: after Phase 1 paints, lazily warm ONLY lightweight `idle` (used as resting sandbox stance)
      // when user stays in Character Studio / Scene Playtest. Heavy `attack` (512px/768px) and custom actions
      // load strictly on-demand when clicked, triggered with `J`, or exported — keeping cold RAM & CPU super lean!
      const idlePending = primaryAction !== 'idle' && Boolean(persistedDirs.idle?.length)
      if (idlePending) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            window.setTimeout(() => {
              if (hydrateSeqRef.current !== seq) return
              const needsIdleNow =
                (activeModuleRef.current === 'character' && activeStepRef.current === 'studio') ||
                (activeModuleRef.current === 'scene' && activeSceneStepRef.current === 'playtest')
              if (!needsIdleNow) return
              void hydrateSingleActionFromManifest(manifest, 'idle', seq, {
                canonicalBodyPxHint: expectedBodyPx,
              })
            }, 900)
          })
        })
      }
    } finally {
      // Allow React state commit to settle before re-enabling debounced metadata auto-save
      window.setTimeout(() => {
        if (hydrateSeqRef.current === seq) {
          hydratingRef.current = false
        }
      }, 150)
    }
  }

  const resetCharacterWorkspaceForStylePack = (pack: StylePack | null) => {
    hydrateSeqRef.current++
    activeManifestRef.current = null
    actionHydratePromisesRef.current.clear()
    bakedWrittenHashRef.current.clear()
    activeProjectIdRef.current = null
    setActiveProjectId(null)
    setActiveProjectName(pack ? `${pack.name} · 新角色` : '未命名角色')
    setActiveHistory([])
    setActiveVersions({})
    setActiveVariants([])
    setLastSavedAt(null)
    setSaveState('saved')
    setLastSyncResult(null)
    setActivePresetId('')
    setPersistedActionDirMap({})
    setPersistedOverrideKeysMap({})
    setAnchorChromaMap({})
    setActionChromaMap({ walk: {}, idle: {}, attack: {} })
    setBakedMasterCache(null)
    setBakedAnchorsCache({})
    bakedActionsCacheRef.current = { walk: {}, idle: {}, attack: {} }
    setBakedActionsCache({ walk: {}, idle: {}, attack: {} })
    setBible(null)
    setChromaHex('#00FF00')
    setMasterInteractionId(undefined)
    setRawMasterDataUrl(null)
    setRawMasterBuf(null)
    setRawTurnaroundSheetUrl(null)
    setRawAnchors({})
    setRawAnchorsDataUrl({})
    rawActionFramesRef.current = { walk: {}, idle: {}, attack: {} }
    setRawActionFrames({ walk: {}, idle: {}, attack: {} })
    setActionCachedVideos({ walk: {}, idle: {}, attack: {} })
    setActionManualOverrides({ walk: {}, idle: {}, attack: {} })
    setActionOffsets({ walk: {}, idle: {}, attack: {} })
    setCalibrations(createEmptyCalibrationMap())
    setQaReport(null)
    setMasterEntryAudit(null)
    const defaults = buildDefaultsForStylePack(pack)
    setConfig(defaults.config)
    setProcessConfig(defaults.processConfig)
    setBoundStylePack(pack)
    setActiveStep('concept')
  }

  const refreshGames = async (): Promise<GameProjectSummary[]> => {
    try {
      const list = await apiListGames()
      setGames(list)
      return list
    } catch {
      return []
    }
  }

  const loadGameWorkspace = async (gameId: string, opts?: { switchToProjectModule?: boolean }) => {
    setActiveApiGameId(gameId)
    const loadedGame = await apiLoadGame(gameId)
    const loadedStyle = await apiLoadStylePack(loadedGame.stylePackId).catch(() => null)
    setActiveGame(loadedGame)
    setActiveGameStylePack(loadedStyle)
    setBoundStylePack(loadedStyle)
    setDemoMode(false)

    const [projects, bodies, parts, composites, sceneList, propsList, uiList] = await Promise.all([
      refreshSavedProjects(),
      apiListModularBodies().catch(() => [] as ModularBaseBody[]),
      apiListModularParts().catch(() => [] as ModularEquipmentPart[]),
      apiListModularComposites().catch(() => [] as ModularCompositeRecord[]),
      apiListScenes().catch(() => [] as SceneProjectSummary[]),
      apiListProps().catch(() => [] as PropIconAsset[]),
      apiListUiAssets().catch(() => [] as UiAsset[]),
    ])

    setModularBodies(bodies)
    setModularParts(parts)
    setModularComposites(composites)
    setScenes(sceneList)
    setPropAssets(propsList)
    setUiAssets(uiList)

    if (sceneList.length > 0) {
      const targetSceneId =
        loadedGame.lastOpenedSceneId && sceneList.some((sc) => sc.id === loadedGame.lastOpenedSceneId)
          ? loadedGame.lastOpenedSceneId
          : sceneList[0].id
      void apiLoadScene(targetSceneId)
        .then((sc) => setActiveScene(sc))
        .catch(() => {})
    } else {
      const draftScene = createDraftScene('新建场景包', loadedStyle?.id || loadedGame.stylePackId)
      if (loadedStyle) draftScene.perspective = loadedStyle.techSpecs.perspective
      setActiveScene(draftScene)
    }

    if (projects.length > 0) {
      const targetProjId =
        loadedGame.lastOpenedCharacterId &&
        projects.some((p) => p.id === loadedGame.lastOpenedCharacterId)
          ? loadedGame.lastOpenedCharacterId
          : projects[0].id
      const manifest = await apiLoadProject(targetProjId)
      await hydrateProjectFromManifest(manifest, { autoSelectStep: true })
    } else {
      resetCharacterWorkspaceForStylePack(loadedStyle)
    }

    if (opts?.switchToProjectModule && activeModuleRef.current === 'style') {
      setActiveModule(lastProjectModule === 'style' ? 'character' : lastProjectModule)
    }
    void saveStudioWorkspaceConfig({ lastOpenedGameId: loadedGame.id }).catch(() => {})
  }

  const handleCreateGame = async (params: {
    name: string
    description?: string
    stylePackId: string
  }) => {
    setErrorBanner(null)
    const created = await apiCreateGame(params)
    await Promise.all([refreshGames(), refreshStylePacks()])
    await loadGameWorkspace(created.id, { switchToProjectModule: true })
    setActiveModule('character')
    setLastProjectModule('character')
    notify({
      level: 'success',
      title: `已创建游戏项目「${created.name}」`,
      detail: '已锁定所选风格包并初始化独立资产目录，可直接开始创作。',
    })
  }

  const handleSelectGame = async (id: string) => {
    setErrorBanner(null)
    await loadGameWorkspace(id, { switchToProjectModule: true })
    const g = games.find((x) => x.id === id)
    notify({
      level: 'info',
      title: `已切换到项目「${g?.name || id}」`,
    })
  }

  const handleRenameGame = async (id: string, name: string) => {
    const updated = await apiUpdateGame(id, { name })
    if (activeGame?.id === id) setActiveGame(updated)
    await Promise.all([refreshGames(), refreshStylePacks()])
    notify({ level: 'success', title: `项目已重命名为「${updated.name}」` })
  }

  const handleDeleteGame = async (id: string) => {
    await apiDeleteGame(id)
    const remaining = await refreshGames()
    await refreshStylePacks()
    if (activeGame?.id === id) {
      if (remaining.length > 0) {
        await loadGameWorkspace(remaining[0].id)
      } else {
        setActiveApiGameId(null)
        setActiveGame(null)
        setActiveGameStylePack(null)
        setBoundStylePack(null)
        setSavedProjects([])
        setModularBodies([])
        setModularParts([])
        setModularComposites([])
        setScenes([])
        setPropAssets([])
        setUiAssets([])
        resetCharacterWorkspaceForStylePack(null)
      }
    }
    notify({ level: 'info', title: '已删除游戏项目', detail: '对应风格包仍完好保留在风格实验室中。' })
  }

  // Load initial backend status, 3D motion catalog, global StylePacks & Game Projects
  useEffect(() => {
    let cancelled = false

    const retryStartup = async <T,>(fn: () => Promise<T>, maxAttempts = 5, delayMs = 600): Promise<T> => {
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

    void retryStartup(() => refreshMotionLibrary(), 3, 600).catch(() => {})

    void (async () => {
      let apiConfigured = false
      try {
        const s = await retryStartup(() => fetchStudioStatus())
        if (cancelled) return
        setStatus(s)
        setModels({ batchImageSize: '1K', ...s.models })
        apiConfigured = Boolean(s.configured)
        if (apiConfigured) {
          setDemoMode(false)
        }
      } catch {
        // Keep demo mode smoothly if API server hasn't booted yet
      }

      try {
        const [wsCfg, packs, gameList] = await Promise.all([
          retryStartup(() => fetchStudioWorkspaceConfig()),
          apiListStylePacks().catch(() => [] as StylePackSummary[]),
          apiListGames().catch(() => [] as GameProjectSummary[]),
        ])
        if (cancelled) return
        setStylePacks(packs)
        setGames(gameList)

        if (wsCfg.qualityTier === 'production_2k' || wsCfg.qualityTier === 'preview_1k') {
          setQualityTier(wsCfg.qualityTier)
        }
        setAutoCalibrateOnGenerate(wsCfg.autoCalibrateOnGenerate !== false)
        setSyncExportConfig(wsCfg.defaultSyncExport)

        if (packs.length > 0) {
          const targetStyleId =
            wsCfg.lastOpenedStylePackId && packs.some((s) => s.id === wsCfg.lastOpenedStylePackId)
              ? wsCfg.lastOpenedStylePackId
              : packs[0].id
          void apiLoadStylePack(targetStyleId)
            .then((loadedPack) => {
              if (!cancelled) setActiveStylePack(loadedPack)
            })
            .catch(() => {})
        }

        if (gameList.length > 0) {
          const targetGameId =
            wsCfg.lastOpenedGameId && gameList.some((g) => g.id === wsCfg.lastOpenedGameId)
              ? wsCfg.lastOpenedGameId
              : gameList[0].id
          await loadGameWorkspace(targetGameId)
          return
        }

        // No games created yet: if API key is configured, show clean onboarding screen instead of legacy demo fallback
        if (apiConfigured) {
          return
        }
      } catch {
        // Fall back seamlessly to Demo showcase if API is offline
      }

      if (cancelled) return
      await loadDemoCharacter(
        DEMO_PRESETS[0].id,
        DEFAULT_CONFIG.walkFrameCount,
        DEFAULT_CONFIG.spriteSize
      )
    })()

    return () => {
      cancelled = true
      hydrateSeqRef.current++
    }
  }, [])

  // Lazily warm `idle` when user enters Scene Workshop Step 3 Playtest
  useEffect(() => {
    if (activeModule === 'scene' && activeSceneStep === 'playtest') {
      void ensureManifestActionLoaded('idle')
    }
  }, [activeModule, activeSceneStep])

  // Keep boundStylePack synced with the active Game Project's StylePack
  useEffect(() => {
    if (activeGameStylePack) {
      setBoundStylePack(activeGameStylePack)
    } else if (demoMode) {
      setBoundStylePack(null)
    }
  }, [activeGameStylePack, demoMode])

  // Debounced lightweight metadata auto-save (600ms) whenever editing a saved character folder.
  // Paused during active AI generation or binary asset writes so PATCH never races with history snapshots.
  useEffect(() => {
    if (!activeProjectId || hydratingRef.current || busy || regeneratingDir || savingBinaryRef.current) {
      return
    }
    const projId = activeProjectId
    setSaveState('saving')
    const timer = window.setTimeout(() => {
      if (savingBinaryRef.current) return
      void (async () => {
        try {
          const updated = await apiUpdateProjectMeta(projId, {
            name: activeProjectName,
            config,
            bible,
            chromaHex,
            masterInteractionId,
            processConfig,
            pinnedActions,
            actionFps,
            actionOffsets,
            calibrations,
          })
          setLastSavedAt(updated.updatedAt)
          setSaveState('saved')
          void refreshSavedProjects()
        } catch {
          setSaveState('error')
        }
      })()
    }, 600)
    return () => window.clearTimeout(timer)
  }, [
    activeProjectId,
    activeProjectName,
    busy,
    regeneratingDir,
    config,
    bible,
    chromaHex,
    masterInteractionId,
    processConfig,
    pinnedActions,
    actionFps,
    actionOffsets,
    calibrations,
  ])

  // Decouple AI generation config (`config`) from real-time post-processing (`processConfig`):
  // Only align default post-processing pipeline when switching top-level tier (HD 2D <-> Pixel);
  // changing AI pixel composition density (`config.spriteSize`) never overwrites the user's post-processing size.
  const handleConfigChange = (next: CharacterConfig) => {
    const prevIsHd2d = config.sourceRenderMode === 'hd_2d_art'
    const nextIsHd2d = next.sourceRenderMode === 'hd_2d_art'
    const normalizedNext: CharacterConfig =
      nextIsHd2d && !prevIsHd2d ? { ...next, videoResolution: '720p' } : next
    setConfig(normalizedNext)

    if (nextIsHd2d !== prevIsHd2d) {
      setProcessConfig((p) =>
        nextIsHd2d
          ? {
              ...p,
              outputMode: 'hd_smooth',
              quantizeToGrid: false,
              lockGlobalPalette: false,
              addOutline: false,
              targetSize: p.targetSize >= 128 ? p.targetSize : 256,
              footMarginPx: 4,
            }
          : {
              ...p,
              outputMode: 'pixel',
              quantizeToGrid: true,
              lockGlobalPalette: true,
              targetSize: p.targetSize <= 128 ? p.targetSize : 96,
              footMarginPx: 2,
            }
      )
    }
    if (normalizedNext.walkFrameCount !== config.walkFrameCount) {
      setActionFps((prev) => ({ ...prev, walk: normalizedNext.walkFrameCount >= 8 ? 10 : 8 }))
      // Procedural demos regenerate exact frame counts; real AI demo suites subsample evenly in-place
      if (demoMode && !REAL_AI_DEMO_IDS.has(activePresetId)) {
        void loadDemoCharacter(
          activePresetId,
          normalizedNext.walkFrameCount,
          normalizedNext.spriteSize
        )
      }
    }
  }

  const handleSelectPreset = (preset: DemoPreset) => {
    hydrateSeqRef.current++
    activeManifestRef.current = null
    actionHydratePromisesRef.current.clear()
    setPersistedActionDirMap({})
    setPersistedOverrideKeysMap({ walk: {}, idle: {}, attack: {} })
    setAnchorChromaMap({})
    setActionChromaMap({ walk: {}, idle: {}, attack: {} })
    setBakedMasterCache(null)
    setBakedAnchorsCache({})
    bakedActionsCacheRef.current = { walk: {}, idle: {}, attack: {} }
    setBakedActionsCache({ walk: {}, idle: {}, attack: {} })
    bakedWrittenHashRef.current.clear()
    setActiveProjectId(null)
    setActiveProjectName(preset.bible.name)
    setActiveHistory([])
    setActiveVersions({})
    setActiveVariants([])
    setSaveState('demo')
    setLastSavedAt(null)
    setLastSyncResult(null)
    void saveStudioWorkspaceConfig({ lastOpenedProjectId: null }).catch(() => {})
    setActivePresetId(preset.id)
    setPinnedActions([...CORE_STUDIO_ACTIONS])
    setActiveAction('walk')
    setActionDirProgress({ walk: {}, idle: {}, attack: {} })
    setActionCachedVideos({ walk: {}, idle: {}, attack: {} })
    // Always load showcase assets on click (0 API cost) in one atomic state commit so we never
    // waste a synchronous intermediate render re-processing the OLD character at the new resolution!
    if (demoMode || preset.hasRealAiAssets) {
      void loadDemoCharacter(preset.id, preset.recommendedFrames, preset.recommendedSize)
      return
    }
    setConfig((prev) => ({
      ...prev,
      prompt: preset.prompt,
      style: preset.style,
      spriteSize: preset.recommendedSize,
      walkFrameCount: preset.recommendedFrames,
      walkEngine: preset.recommendedFrames === 8 ? 'video_omni' : 'keyframe_image',
    }))
    setProcessConfig((prev) => ({
      ...prev,
      targetSize: preset.recommendedSize,
      maxColors: preset.recommendedMaxColors,
    }))
    setActionFps((prev) => ({ ...prev, walk: preset.recommendedFrames >= 8 ? 10 : 8 }))
  }

  const loadDemoCharacter = async (
    presetId: string,
    frameCount = config.walkFrameCount,
    spriteSize = config.spriteSize
  ) => {
    setPersistedOverrideKeysMap({ walk: {}, idle: {}, attack: {} })
    setAnchorChromaMap({})
    setActionChromaMap({ walk: {}, idle: {}, attack: {} })
    setBakedMasterCache(null)
    setBakedAnchorsCache({})
    bakedActionsCacheRef.current = { walk: {}, idle: {}, attack: {} }
    setBakedActionsCache({ walk: {}, idle: {}, attack: {} })
    bakedWrittenHashRef.current.clear()
    // 1. Prefer real pre-generated Gemini Nano Banana 2.1 assets under /demo/<id>/
    try {
      const realSuite = await loadRealAiDemoSuite(presetId)
      if (realSuite) {
        const m = realSuite.manifest
        setActiveProjectName(m.bible.name)
        setBible(m.bible)
        setChromaHex(m.chromaHex)
        setMasterInteractionId(m.masterInteractionId)
        setRawMasterBuf(realSuite.rawMasterBuf)
        setRawMasterDataUrl(realSuite.rawMasterDataUrl)
        setRawTurnaroundSheetUrl(realSuite.rawTurnaroundSheetUrl)
        setRawAnchors(realSuite.rawAnchors)
        setRawAnchorsDataUrl(realSuite.rawAnchorsDataUrl)
        setRawActionFrames({ walk: realSuite.rawWalkFrames, idle: {}, attack: {} })
        setConfig((prev) => ({
          ...prev,
          prompt: m.config.prompt,
          style: m.config.style,
          perspective: m.config.perspective,
          spriteSize: m.config.spriteSize,
          sourceRenderMode: 'native_pixel',
          directionMode: m.config.directionMode,
          walkFrameCount: m.config.walkFrameCount,
          walkEngine: m.config.walkFrameCount === 8 ? 'video_omni' : m.config.walkEngine,
        }))
        setProcessConfig((prev) => ({
          ...prev,
          outputMode: 'pixel',
          quantizeToGrid: true,
          lockGlobalPalette: true,
          targetSize: m.config.spriteSize,
          maxColors: m.recommendedMaxColors,
        }))
        setActionFps((prev) => ({
          ...CORE_STUDIO_ACTION_FPS,
          ...prev,
          walk: m.config.walkFrameCount >= 8 ? 10 : 8,
        }))
        setActionOffsets({ walk: {}, idle: {}, attack: {} })
        setActionManualOverrides({ walk: {}, idle: {}, attack: {} })
        setQaReport(null)
        return
      }
    } catch {
      // Fall back to procedural sprite generator if static demo files unavailable
    }

    // 2. Fallback to procedural demo sprite pack
    const pack = generateDemoPack(presetId, frameCount, spriteSize)
    setActiveProjectName(pack.preset.bible.name)
    setBible(pack.preset.bible)
    setChromaHex(pack.preset.bible.recommendedChromaHex)
    setRawMasterBuf(pack.rawMaster)
    setRawMasterDataUrl(pixelBufferToDataUrl(pack.rawMaster))
    setRawTurnaroundSheetUrl(null)
    setRawAnchors(pack.rawAnchors)
    const anchorUrls: Partial<Record<Direction8, string>> = {}
    for (const d of DIRECTIONS_8) {
      anchorUrls[d] = pixelBufferToDataUrl(pack.rawAnchors[d])
    }
    setRawAnchorsDataUrl(anchorUrls)
    setRawActionFrames({ walk: pack.rawWalkFrames, idle: {}, attack: {} })
    setConfig((prev) => ({
      ...prev,
      prompt: pack.preset.prompt,
      style: pack.preset.style,
      spriteSize: pack.preset.recommendedSize,
      sourceRenderMode: 'native_pixel',
      walkFrameCount: pack.preset.recommendedFrames,
      walkEngine: pack.preset.recommendedFrames === 8 ? 'video_omni' : 'keyframe_image',
    }))
    setProcessConfig((prev) => ({
      ...prev,
      outputMode: 'pixel',
      quantizeToGrid: true,
      lockGlobalPalette: true,
      targetSize: pack.preset.recommendedSize,
      maxColors: pack.preset.recommendedMaxColors,
    }))
    setActionFps((prev) => ({
      ...CORE_STUDIO_ACTION_FPS,
      ...prev,
      walk: pack.preset.recommendedFrames >= 8 ? 10 : 8,
    }))
    setActionOffsets({ walk: {}, idle: {}, attack: {} })
    setActionManualOverrides({ walk: {}, idle: {}, attack: {} })
    setCalibrations(createEmptyCalibrationMap())
    setQaReport(null)
  }

  // Defer ONLY continuous slider drags (chromaTolerance/despillStrength/footMarginPx/maxColors) for 60fps UI;
  // project hydration, outputMode switches, targetSize buttons & checkboxes apply synchronously on Render #1
  // so opening「动画与导出」NEVER wastes CPU computing a stale 96px sprite or flashes miniature before jumping to 256px!
  const deferredProcessConfig = useDeferredValue(processConfig)
  const effectiveProcessConfig = useMemo(
    () => resolveImmediateProcessConfig(processConfig, deferredProcessConfig),
    [processConfig, deferredProcessConfig]
  )

  // Keep `chromaHex: 'auto'` intact so each asset uses its own true recorded chromaHex
  // (or real border-pixel auto-detection) instead of letting a newer magenta master override
  // an older green-screen Take!
  const resolvedProcessConfig = effectiveProcessConfig

  // Active StyleCapabilities driving every downstream workshop (or route defaults in keyless Demo Mode)
  const activeCapabilities: StyleCapabilities = useMemo(() => {
    if (activeGameStylePack) {
      return normalizeStyleCapabilities(
        activeGameStylePack.fusion.artRoute,
        activeGameStylePack.capabilities,
        activeGameStylePack.techSpecs.defaultSpriteSize
      )
    }
    return config.sourceRenderMode === 'hd_2d_art'
      ? DEFAULT_HD_STYLE_CAPABILITIES
      : DEFAULT_PIXEL_STYLE_CAPABILITIES
  }, [activeGameStylePack, config.sourceRenderMode])

  // Unified World Metric Ruler (Single Source of Truth across Master, 8-Dir Anchors, Walk, Idle, Attack, Scene & Bundle)
  const activeWorldMetrics = useMemo(
    () =>
      resolveWorldMetrics(
        activeGameStylePack || boundStylePack || (activeStylePack.id ? activeStylePack : null),
        resolvedProcessConfig.outputMode !== 'hd_smooth'
      ),
    [activeGameStylePack, boundStylePack, activeStylePack, resolvedProcessConfig.outputMode]
  )
  const standardBodyPx = useMemo(
    () => computeCanonicalBodyPx(resolvedProcessConfig.targetSize, activeWorldMetrics, 1.0),
    [resolvedProcessConfig.targetSize, activeWorldMetrics]
  )
  const canonicalBodyPx = useMemo(
    () =>
      computeCanonicalBodyPx(
        resolvedProcessConfig.targetSize,
        activeWorldMetrics,
        config.heightScale ?? 1.0
      ),
    [resolvedProcessConfig.targetSize, activeWorldMetrics, config.heightScale]
  )

  const walkCanvasScale = resolveActionCanvasScale('walk', config.actionCanvasScales, 'standard')
  const idleCanvasScale = resolveActionCanvasScale('idle', config.actionCanvasScales, 'standard')
  const attackCanvasScale = resolveActionCanvasScale('attack', config.actionCanvasScales, 'wide_attack')

  const walkProcessConfig = useMemo(
    () =>
      walkCanvasScale === 1
        ? resolvedProcessConfig
        : {
            ...resolvedProcessConfig,
            targetSize: Math.round(resolvedProcessConfig.targetSize * walkCanvasScale),
          },
    [resolvedProcessConfig, walkCanvasScale]
  )
  const idleProcessConfig = useMemo(
    () =>
      idleCanvasScale === 1
        ? resolvedProcessConfig
        : {
            ...resolvedProcessConfig,
            targetSize: Math.round(resolvedProcessConfig.targetSize * idleCanvasScale),
          },
    [resolvedProcessConfig, idleCanvasScale]
  )
  const attackProcessConfig = useMemo(
    () =>
      attackCanvasScale === 1
        ? resolvedProcessConfig
        : {
            ...resolvedProcessConfig,
            targetSize: Math.round(resolvedProcessConfig.targetSize * attackCanvasScale),
          },
    [resolvedProcessConfig, attackCanvasScale]
  )

  const resolveActionProcessConfig = useCallback(
    (action: ActionType): PixelProcessConfig => {
      if (action === 'walk') return walkProcessConfig
      if (action === 'idle') return idleProcessConfig
      if (action === 'attack') return attackProcessConfig
      const meta = motionCatalog.find((m) => m.id === action)
      const mult = resolveActionCanvasScale(action, config.actionCanvasScales, meta?.framingProfile)
      if (mult === 1) return resolvedProcessConfig
      return {
        ...resolvedProcessConfig,
        targetSize: Math.round(resolvedProcessConfig.targetSize * mult),
      }
    },
    [
      walkProcessConfig,
      idleProcessConfig,
      attackProcessConfig,
      config.actionCanvasScales,
      motionCatalog,
      resolvedProcessConfig,
    ]
  )

  const resolveActionFrameCount = useCallback(
    (action: ActionType): number => {
      const custom = actionCustomFrameCounts[action]
      if (custom && custom >= 2 && custom <= 16) return custom
      return config.walkFrameCount
    },
    [actionCustomFrameCounts, config.walkFrameCount]
  )

  // Real-time processed South Master preview locked to canonicalBodyPx (~0ms on baked cache hit!)
  const masterCalibration = calibrations.master || calibrations.anchors.S || null
  const expectedMasterBakedHash = useMemo(
    () =>
      computeBakedProcessHash({
        processConfig: resolvedProcessConfig,
        canonicalBodyPx,
        targetSize: resolvedProcessConfig.targetSize,
        calibration: masterCalibration,
      }),
    [resolvedProcessConfig, canonicalBodyPx, masterCalibration]
  )
  const processedMaster = useMemo(() => {
    if (bakedMasterCache && bakedMasterCache.hash === expectedMasterBakedHash) {
      return bakedMasterCache.buf
    }
    if (!rawMasterBuf) return bakedMasterCache?.buf ?? null
    const { frames } = processSpriteBatch([rawMasterBuf], resolvedProcessConfig, ['S'], {
      fixedTargetBodyPx: canonicalBodyPx,
      calibrationsByGroup: masterCalibration ? { S: masterCalibration } : undefined,
      chromaHexByGroup: anchorChromaMap.S ? { S: anchorChromaMap.S } : undefined,
    })
    return frames[0] ?? null
  }, [
    bakedMasterCache,
    expectedMasterBakedHash,
    rawMasterBuf,
    resolvedProcessConfig,
    canonicalBodyPx,
    masterCalibration,
    anchorChromaMap.S,
  ])

  // Defer heavy Step 2/3 batch computation while sitting on Step 1 so preset clicks paint in < 15ms!
  // Compare object identity (`settledWalkRef === rawActionFrames`) so Render #1 immediately skips heavy
  // Step 2/3 work on the click frame, then pre-warms ONCE 80ms after paint (debounced across rapid clicks).
  const [settledWalkRef, setSettledWalkRef] = useState(rawActionFrames)
  useEffect(() => {
    if (activeStep !== 'concept') {
      setSettledWalkRef(rawActionFrames)
      return
    }
    if (settledWalkRef === rawActionFrames) return
    const id = window.setTimeout(() => setSettledWalkRef(rawActionFrames), 80)
    return () => window.clearTimeout(id)
  }, [activeStep, rawActionFrames, settledWalkRef])

  const shouldComputeDownstream =
    activeModule === 'scene' ||
    activeModule === 'prop' ||
    activeModule === 'ui' ||
    activeModule === 'bundle' ||
    activeStep !== 'concept' ||
    settledWalkRef === rawActionFrames

  const getCombinedActionDirMap = useCallback(
    (action: ActionType): Partial<Record<Direction8, PixelBuffer[]>> => {
      const rawMap = rawActionFrames[action] || {}
      const bakedMap = bakedActionsCache[action] || {}
      const merged: Partial<Record<Direction8, PixelBuffer[]>> = {}
      for (const dir of DIRECTIONS_8) {
        if ((rawMap[dir]?.length || 0) > 0) {
          merged[dir] = rawMap[dir]
        } else if ((bakedMap[dir]?.frames?.length || 0) > 0) {
          merged[dir] = bakedMap[dir]!.frames
        }
      }
      return merged
    },
    [rawActionFrames, bakedActionsCache]
  )

  const hasActionFrames = useCallback(
    (action: ActionType): boolean =>
      Object.values(rawActionFrames[action] || {}).some((arr) => arr && arr.length > 0) ||
      Object.values(bakedActionsCache[action] || {}).some(
        (entry) => entry && entry.frames.length > 0
      ),
    [rawActionFrames, bakedActionsCache]
  )

  const hasWalkFrames = useMemo(() => hasActionFrames('walk'), [hasActionFrames])
  const hasIdleFrames = useMemo(() => hasActionFrames('idle'), [hasActionFrames])
  const hasAttackFrames = useMemo(() => hasActionFrames('attack'), [hasActionFrames])
  const activeActionHasFrames = useMemo(
    () => hasActionFrames(activeAction),
    [hasActionFrames, activeAction]
  )

  // Effective direction mode for static anchors: mirror SW/W/NW when independent raw/baked anchors don't exist yet.
  const anchorsEffectiveMode: 'mirror_5' | 'full_8' =
    config.directionMode === 'full_8' &&
    Boolean(
      rawAnchors.SW ||
        rawAnchors.W ||
        rawAnchors.NW ||
        bakedAnchorsCache.SW ||
        bakedAnchorsCache.W ||
        bakedAnchorsCache.NW
    )
      ? 'full_8'
      : 'mirror_5'

  const expectedAnchorBakedHashes = useMemo(() => {
    const out: Partial<Record<Direction8, string>> = {}
    for (const dir of DIRECTIONS_8) {
      out[dir] = computeBakedProcessHash({
        processConfig: resolvedProcessConfig,
        canonicalBodyPx,
        targetSize: resolvedProcessConfig.targetSize,
        calibration: calibrations.anchors[dir] ?? null,
      })
    }
    return out
  }, [resolvedProcessConfig, canonicalBodyPx, calibrations.anchors])

  const processedAnchors = useMemo(() => {
    if (!shouldComputeDownstream) return {} as Partial<Record<Direction8, PixelBuffer>>
    const canonicalDirs: Direction8[] =
      anchorsEffectiveMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
    const out: Partial<Record<Direction8, PixelBuffer>> = {}
    const missRawList: PixelBuffer[] = []
    const missDirList: Direction8[] = []
    let hitCount = 0

    for (const dir of canonicalDirs) {
      const cached = bakedAnchorsCache[dir]
      if (cached && cached.hash === expectedAnchorBakedHashes[dir]) {
        out[dir] = cached.buf
        hitCount++
      } else if (rawAnchors[dir]) {
        missRawList.push(rawAnchors[dir]!)
        missDirList.push(dir)
      } else if (cached) {
        out[dir] = cached.buf
      }
    }

    if (missRawList.length > 0) {
      // In global-palette pixel mode, recompute all available raw anchors together when any misses
      // so the shared palette stays 100% locked across all 8 directions.
      const recomputeAll =
        resolvedProcessConfig.lockGlobalPalette &&
        hitCount > 0 &&
        canonicalDirs.every((d) => !out[d] || Boolean(rawAnchors[d]))
      const batchRaw: PixelBuffer[] = recomputeAll ? [] : missRawList
      const batchDirs: Direction8[] = recomputeAll ? [] : missDirList
      if (recomputeAll) {
        for (const d of canonicalDirs) {
          if (rawAnchors[d]) {
            batchRaw.push(rawAnchors[d]!)
            batchDirs.push(d)
          }
        }
      }
      if (batchRaw.length > 0) {
        const { frames } = processSpriteBatch(batchRaw, resolvedProcessConfig, batchDirs, {
          fixedTargetBodyPx: canonicalBodyPx,
          calibrationsByGroup: calibrations.anchors,
          chromaHexByGroup: anchorChromaMap,
        })
        batchDirs.forEach((d, idx) => {
          out[d] = frames[idx]
        })
      }
    }

    if (Object.keys(out).length === 0) return out
    for (const [targetDir, srcDir] of Object.entries(MIRROR_SOURCE) as [
      Direction8,
      Direction8,
    ][]) {
      if ((anchorsEffectiveMode === 'mirror_5' || !out[targetDir]) && out[srcDir]) {
        out[targetDir] = mirrorHorizontal(out[srcDir]!)
      }
    }
    return out
  }, [
    shouldComputeDownstream,
    rawAnchors,
    bakedAnchorsCache,
    expectedAnchorBakedHashes,
    anchorsEffectiveMode,
    resolvedProcessConfig,
    canonicalBodyPx,
    calibrations.anchors,
    anchorChromaMap,
  ])

  // Guaranteed non-blank static 8-direction fallback map (falls back to South master if Step 2 not generated yet)
  const staticAnchors8Dir = useMemo(() => {
    const out: Partial<Record<Direction8, PixelBuffer>> = {}
    const masterFallback = processedAnchors.S || processedMaster || undefined
    for (const dir of DIRECTIONS_8) {
      const buf = processedAnchors[dir] || masterFallback
      if (buf) out[dir] = buf
    }
    return out
  }, [processedAnchors, processedMaster])

  const computeActionDirBakedHash = useCallback(
    (action: ActionType, dir: Direction8): string => {
      const actCfg = resolveActionProcessConfig(action)
      const actMeta = motionCatalog.find((m) => m.id === action)
      const localOv = actionManualOverrides[action]?.[dir]
      const overrideKeys = localOv
        ? Object.keys(localOv)
            .map(Number)
            .filter((n) => Number.isFinite(n))
        : (persistedOverrideKeysMap[action]?.[dir] ?? [])
      return computeBakedProcessHash({
        processConfig: actCfg,
        canonicalBodyPx,
        targetSize: actCfg.targetSize,
        calibration: calibrations.actions[action]?.[dir] ?? null,
        offsets: actionOffsets[action]?.[dir],
        overrideKeys,
        matchAnchorColorDir: Boolean(actCfg.matchAnchorColorDirs?.[dir]),
        preserveVerticalArc: Boolean(actMeta?.preserveVerticalArc),
      })
    },
    [
      resolveActionProcessConfig,
      motionCatalog,
      canonicalBodyPx,
      calibrations.actions,
      actionOffsets,
      actionManualOverrides,
      persistedOverrideKeysMap,
    ]
  )

  const buildStaticActionFallback = useCallback(
    (paletteHint: string[] = [], frameCountOverride?: number, targetSizeOverride?: number) => {
      const fc = frameCountOverride ?? config.walkFrameCount
      const targetSz = targetSizeOverride ?? resolvedProcessConfig.targetSize
      const framesByDir = {} as Record<Direction8, PixelBuffer[]>
      const blank = createPixelBuffer(targetSz, targetSz)
      for (const d of DIRECTIONS_8) {
        const anchor = staticAnchors8Dir[d] || blank
        framesByDir[d] = Array.from({ length: fc }, () => anchor)
      }
      return { framesByDir, palette: paletteHint, scaleClamped: false }
    },
    [config.walkFrameCount, resolvedProcessConfig.targetSize, staticAnchors8Dir]
  )

  const buildActionWithBakedCache = useCallback(
    (
      action: ActionType,
      actRawMap: Partial<Record<Direction8, PixelBuffer[]>>,
      actBakedMap: Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>,
      actProcessConfig: PixelProcessConfig,
      fc: number,
      paletteFallback: string[] = [],
      preserveVerticalArc = false
    ): {
      framesByDir: Record<Direction8, PixelBuffer[]>
      palette: string[]
      scaleClamped: boolean
    } => {
      const canonicalDirs: Direction8[] =
        config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
      const hitMap: Partial<Record<Direction8, PixelBuffer[]>> = {}
      const staleMap: Partial<Record<Direction8, PixelBuffer[]>> = {}
      const missRawMap: Partial<Record<Direction8, PixelBuffer[]>> = {}

      const resampleFrames = (frames: PixelBuffer[], count: number): PixelBuffer[] =>
        Array.from({ length: count }, (_, i) =>
          frames.length >= count
            ? frames[Math.floor((i * frames.length) / count)]
            : frames[i % frames.length]
        )

      for (const dir of canonicalDirs) {
        const expectedHash = computeActionDirBakedHash(action, dir)
        const cached = actBakedMap[dir]
        if (cached && cached.hash === expectedHash && cached.frames.length === fc) {
          hitMap[dir] = cached.frames
        } else if (actRawMap[dir] && actRawMap[dir]!.length > 0) {
          missRawMap[dir] = actRawMap[dir]
        } else if (cached && cached.frames.length > 0) {
          // Stale-while-revalidate placeholder while raw PNGs load from disk (zero visual flash!)
          const resampled = resampleFrames(cached.frames, fc)
          const localOv = actionManualOverrides[action]?.[dir]
          staleMap[dir] = localOv
            ? resampled.map((f, idx) => localOv[idx] ?? f)
            : resampled
        }
      }

      const missDirs = Object.keys(missRawMap) as Direction8[]
      const padAnchor = (candidate: PixelBuffer, targetSize: number): PixelBuffer => {
        if (candidate.width === targetSize && candidate.height === targetSize) return candidate
        if (candidate.width > targetSize || candidate.height > targetSize) return candidate
        const out = createPixelBuffer(targetSize, targetSize)
        const ox = Math.floor((targetSize - candidate.width) / 2)
        const oy = targetSize - candidate.height
        for (let y = 0; y < candidate.height; y++) {
          const dstRow = ((oy + y) * targetSize + ox) * 4
          const srcRow = y * candidate.width * 4
          out.data.set(candidate.data.subarray(srcRow, srcRow + candidate.width * 4), dstRow)
        }
        return out
      }

      // Fast path: 100% baked cache hit -> 0ms CPU (zero chroma BFS, zero Lanczos3!)
      if (missDirs.length === 0) {
        const framesByDir = {} as Record<Direction8, PixelBuffer[]>
        const blank = createPixelBuffer(actProcessConfig.targetSize, actProcessConfig.targetSize)
        const hasBakedDir = new Set<Direction8>()
        for (const dir of DIRECTIONS_8) {
          const hit = hitMap[dir] || staleMap[dir]
          if (hit) {
            framesByDir[dir] = hit
            hasBakedDir.add(dir)
          } else {
            const candidate = staticAnchors8Dir[dir] || staticAnchors8Dir.S
            const fallback = candidate ? padAnchor(candidate, actProcessConfig.targetSize) : blank
            framesByDir[dir] = Array.from({ length: fc }, () => fallback)
          }
        }
        for (const [targetDir, srcDir] of Object.entries(MIRROR_SOURCE) as [
          Direction8,
          Direction8,
        ][]) {
          if (!hasBakedDir.has(srcDir)) continue
          const hasIndependent = hasBakedDir.has(targetDir)
          const hasStaticAnchor = Boolean(
            staticAnchors8Dir[targetDir] &&
              staticAnchors8Dir[targetDir]!.width <= actProcessConfig.targetSize &&
              staticAnchors8Dir[targetDir]!.height <= actProcessConfig.targetSize
          )
          if (config.directionMode === 'mirror_5' || (!hasIndependent && !hasStaticAnchor)) {
            framesByDir[targetDir] = framesByDir[srcDir].map((f) => mirrorHorizontal(f))
          }
        }
        return { framesByDir, palette: paletteFallback, scaleClamped: false }
      }

      // Partial or full cache miss: compute missing dirs from lossless raw using each dir's true chromaHex
      const useFullRawForGlobalPalette =
        actProcessConfig.lockGlobalPalette &&
        Object.keys(hitMap).length > 0 &&
        canonicalDirs.every((d) => !hitMap[d] || Boolean(actRawMap[d]?.length))
      const computed = buildProcessed8DirWalk({
        rawFramesByDir: useFullRawForGlobalPalette ? actRawMap : missRawMap,
        directionMode: config.directionMode,
        frameCount: fc,
        processConfig: actProcessConfig,
        actionPreserveVerticalArc: preserveVerticalArc,
        fixedTargetBodyPx: canonicalBodyPx,
        fallbackAnchors: staticAnchors8Dir,
        calibrationsByDir: calibrations.actions[action],
        chromaHexByDir: actionChromaMap[action],
        skipMasterSheet: true,
        offsets: actionOffsets[action],
        manualOverrides: actionManualOverrides[action],
      })

      if (useFullRawForGlobalPalette || (Object.keys(hitMap).length === 0 && Object.keys(staleMap).length === 0)) {
        return computed
      }

      const mergedFramesByDir: Record<Direction8, PixelBuffer[]> = { ...computed.framesByDir }
      for (const dir of canonicalDirs) {
        const preserved = hitMap[dir] || staleMap[dir]
        if (preserved) mergedFramesByDir[dir] = preserved
      }
      for (const [targetDir, srcDir] of Object.entries(MIRROR_SOURCE) as [
        Direction8,
        Direction8,
      ][]) {
        const srcPreserved = hitMap[srcDir] || staleMap[srcDir]
        if (!srcPreserved) continue
        const targetHasOwn = Boolean(missRawMap[targetDir] || hitMap[targetDir] || staleMap[targetDir])
        if (config.directionMode === 'mirror_5' || !targetHasOwn) {
          mergedFramesByDir[targetDir] = srcPreserved.map((f) => mirrorHorizontal(f))
        }
      }
      return {
        framesByDir: mergedFramesByDir,
        palette: computed.palette.length > 0 ? computed.palette : paletteFallback,
        scaleClamped: computed.scaleClamped,
      }
    },
    [
      config.directionMode,
      computeActionDirBakedHash,
      actionManualOverrides,
      staticAnchors8Dir,
      canonicalBodyPx,
      calibrations.actions,
      actionChromaMap,
      actionOffsets,
    ]
  )

  // Real-time processed 8-Direction Matrices for the 3 fixed core actions (`walk`, `idle`, `attack`)
  // All locked to `fixedTargetBodyPx: canonicalBodyPx` -> guaranteed 0px height jump across Walk / Idle / Attack!
  const processedWalk = useMemo(() => {
    const fc = resolveActionFrameCount('walk')
    if (!hasWalkFrames || !shouldComputeDownstream) {
      return buildStaticActionFallback([], fc, walkProcessConfig.targetSize)
    }
    return buildActionWithBakedCache(
      'walk',
      rawActionFrames.walk || {},
      bakedActionsCache.walk || {},
      walkProcessConfig,
      fc,
      []
    )
  }, [
    hasWalkFrames,
    shouldComputeDownstream,
    buildStaticActionFallback,
    buildActionWithBakedCache,
    rawActionFrames.walk,
    bakedActionsCache.walk,
    resolveActionFrameCount,
    walkProcessConfig,
  ])

  const processedIdle = useMemo(() => {
    const fc = resolveActionFrameCount('idle')
    if (!hasIdleFrames || !shouldComputeDownstream) {
      return buildStaticActionFallback(processedWalk.palette, fc, idleProcessConfig.targetSize)
    }
    return buildActionWithBakedCache(
      'idle',
      rawActionFrames.idle || {},
      bakedActionsCache.idle || {},
      idleProcessConfig,
      fc,
      processedWalk.palette
    )
  }, [
    hasIdleFrames,
    shouldComputeDownstream,
    buildStaticActionFallback,
    buildActionWithBakedCache,
    processedWalk.palette,
    rawActionFrames.idle,
    bakedActionsCache.idle,
    resolveActionFrameCount,
    idleProcessConfig,
  ])

  const processedAttack = useMemo(() => {
    const fc = resolveActionFrameCount('attack')
    if (!hasAttackFrames || !shouldComputeDownstream) {
      return buildStaticActionFallback(processedWalk.palette, fc, attackProcessConfig.targetSize)
    }
    return buildActionWithBakedCache(
      'attack',
      rawActionFrames.attack || {},
      bakedActionsCache.attack || {},
      attackProcessConfig,
      fc,
      processedWalk.palette
    )
  }, [
    hasAttackFrames,
    shouldComputeDownstream,
    buildStaticActionFallback,
    buildActionWithBakedCache,
    processedWalk.palette,
    rawActionFrames.attack,
    bakedActionsCache.attack,
    resolveActionFrameCount,
    attackProcessConfig,
  ])

  // Compute any extra selected action from the 3D motion library on-demand
  const processedActiveCustom = useMemo(() => {
    if (activeAction === 'walk') return processedWalk
    if (activeAction === 'idle') return processedIdle
    if (activeAction === 'attack') return processedAttack
    const fc = resolveActionFrameCount(activeAction)
    const actCfg = resolveActionProcessConfig(activeAction)
    if (!hasActionFrames(activeAction) || !shouldComputeDownstream) {
      return buildStaticActionFallback(processedWalk.palette, fc, actCfg.targetSize)
    }
    const activeMeta = motionCatalog.find((m) => m.id === activeAction)
    return buildActionWithBakedCache(
      activeAction,
      rawActionFrames[activeAction] || {},
      bakedActionsCache[activeAction] || {},
      actCfg,
      fc,
      processedWalk.palette,
      Boolean(activeMeta?.preserveVerticalArc)
    )
  }, [
    activeAction,
    motionCatalog,
    processedWalk,
    processedIdle,
    processedAttack,
    hasActionFrames,
    shouldComputeDownstream,
    buildStaticActionFallback,
    buildActionWithBakedCache,
    rawActionFrames,
    bakedActionsCache,
    resolveActionFrameCount,
    resolveActionProcessConfig,
  ])

  // Lazy-raw hydration: if user modifies post-processing sliders/calibrations/overrides on a baked-only action,
  // automatically fetch its lossless raw strips + manual overrides in the background so recomputation succeeds.
  useEffect(() => {
    if (!activeProjectId || hydratingRef.current || !activeManifestRef.current) return
    const actionsToCheck = Array.from(new Set<ActionType>([activeAction, 'walk', 'idle', 'attack']))
    const canonicalDirs: Direction8[] =
      config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
    for (const act of actionsToCheck) {
      const bakedMap = bakedActionsCache[act]
      if (!bakedMap) continue
      const fc = resolveActionFrameCount(act)
      const needsRaw = canonicalDirs.some((dir) => {
        const cached = bakedMap[dir]
        if (!cached) return false
        const expectedHash = computeActionDirBakedHash(act, dir)
        const mismatch = cached.hash !== expectedHash || cached.frames.length !== fc
        return mismatch && !(rawActionFrames[act]?.[dir]?.length)
      })
      if (needsRaw) {
        void ensureManifestActionLoaded(act, { forceRaw: true })
      }
    }
  }, [
    activeProjectId,
    activeAction,
    config.directionMode,
    bakedActionsCache,
    rawActionFrames,
    resolveActionFrameCount,
    computeActionDirBakedHash,
  ])

  // Also ensure lossless raw frames are loaded when opening the ruler calibrator on a baked-only action
  useEffect(() => {
    if (calibratorTarget?.scope !== 'action' || !calibratorTarget.actionType) return
    const act = calibratorTarget.actionType
    if (!rawActionFrames[act]?.[calibratorTarget.direction]?.length) {
      void ensureManifestActionLoaded(act, { forceRaw: true })
    }
  }, [calibratorTarget, rawActionFrames])

  // Silent debounced background bake persistence: writes newly computed transparent PNGs to `baked/`
  // 1 file per tick (40ms yield) so subsequent refreshes, Take switches & Scene Playtests hit 0ms CPU cache!
  useEffect(() => {
    if (
      demoMode ||
      !activeProjectId ||
      busy ||
      regeneratingDir ||
      hydratingRef.current ||
      savingBinaryRef.current ||
      !shouldComputeDownstream
    ) {
      return
    }
    const projId = activeProjectId
    let cancelled = false

    const timer = window.setTimeout(() => {
      if (cancelled || activeProjectIdRef.current !== projId || savingBinaryRef.current) return

      type BakeTask = {
        key: string
        hash: string
        run: () => Promise<ProjectManifest>
      }
      const queue: BakeTask[] = []

      if (
        rawMasterBuf &&
        processedMaster &&
        bakedWrittenHashRef.current.get('master') !== expectedMasterBakedHash
      ) {
        const masterSnap = processedMaster
        const hash = expectedMasterBakedHash
        queue.push({
          key: 'master',
          hash,
          run: () =>
            apiSaveProjectBaked(projId, {
              kind: 'master',
              imageDataUrl: pixelBufferToDataUrl(masterSnap),
              processHash: hash,
              frameSize: masterSnap.width,
            }),
        })
      }

      const anchorDirs: Direction8[] =
        anchorsEffectiveMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
      for (const dir of anchorDirs) {
        const expected = expectedAnchorBakedHashes[dir]
        const processed = processedAnchors[dir]
        if (
          rawAnchors[dir] &&
          processed &&
          expected &&
          bakedWrittenHashRef.current.get(`anchor:${dir}`) !== expected
        ) {
          queue.push({
            key: `anchor:${dir}`,
            hash: expected,
            run: () =>
              apiSaveProjectBaked(projId, {
                kind: 'anchor',
                direction: dir,
                imageDataUrl: pixelBufferToDataUrl(processed),
                processHash: expected,
                frameSize: processed.width,
              }),
          })
        }
      }

      const actionDirs: Direction8[] =
        config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
      const computedByAction: Partial<Record<ActionType, Record<Direction8, PixelBuffer[]>>> = {
        walk: processedWalk.framesByDir,
        idle: processedIdle.framesByDir,
        attack: processedAttack.framesByDir,
        [activeAction]: processedActiveCustom.framesByDir,
      }
      const actionsToPersist = Array.from(
        new Set<ActionType>([activeAction, 'walk', 'idle', 'attack'])
      )
      for (const act of actionsToPersist) {
        const rawDirMap = rawActionFrames[act]
        const builtDirMap = computedByAction[act]
        if (!rawDirMap || !builtDirMap) continue
        for (const dir of actionDirs) {
          if (!(rawDirMap[dir]?.length)) continue
          const frames = builtDirMap[dir]
          if (!frames || frames.length === 0) continue
          const expected = computeActionDirBakedHash(act, dir)
          if (bakedWrittenHashRef.current.get(`action:${act}:${dir}`) === expected) continue
          const framesSnap = frames
          queue.push({
            key: `action:${act}:${dir}`,
            hash: expected,
            run: () =>
              apiSaveProjectBaked(projId, {
                kind: 'action_dir',
                actionType: act,
                direction: dir,
                imageDataUrl: pixelBufferToDataUrl(composeSpriteSheet([framesSnap])),
                processHash: expected,
                frameSize: framesSnap[0]?.width || resolvedProcessConfig.targetSize,
                cols: framesSnap.length,
                rows: 1,
                frameCount: framesSnap.length,
              }),
          })
        }
      }

      if (queue.length === 0) return

      void (async () => {
        for (const item of queue) {
          if (
            cancelled ||
            activeProjectIdRef.current !== projId ||
            hydratingRef.current ||
            savingBinaryRef.current
          ) {
            return
          }
          try {
            const updated = await item.run()
            if (cancelled || activeProjectIdRef.current !== projId) return
            bakedWrittenHashRef.current.set(item.key, item.hash)
            activeManifestRef.current = updated
          } catch {
            // Non-blocking background cache write; will retry cleanly on next idle cycle
          }
          await new Promise((r) => window.setTimeout(r, 40))
        }
      })()
    }, 900)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    demoMode,
    activeProjectId,
    busy,
    regeneratingDir,
    shouldComputeDownstream,
    rawMasterBuf,
    processedMaster,
    expectedMasterBakedHash,
    anchorsEffectiveMode,
    rawAnchors,
    processedAnchors,
    expectedAnchorBakedHashes,
    config.directionMode,
    activeAction,
    rawActionFrames,
    processedWalk.framesByDir,
    processedIdle.framesByDir,
    processedAttack.framesByDir,
    processedActiveCustom.framesByDir,
    computeActionDirBakedHash,
  ])

  const isStudioStepMounted = activeModule === 'character' && activeStep === 'studio'

  // Never allocate a 16MB 2048x2048 composed sheet during React render/mount!
  // Export PNG/ZIP, Sync Export, and AI QA compose `masterSheet` on demand when clicked.
  const emptyMasterSheet = useMemo(() => createPixelBuffer(0, 0), [])

  const activeProcessed = useMemo(
    () => ({
      framesByDir: processedActiveCustom.framesByDir,
      masterSheet: emptyMasterSheet,
      palette: processedActiveCustom.palette,
    }),
    [processedActiveCustom.framesByDir, processedActiveCustom.palette, emptyMasterSheet]
  )
  const previewPools: Record<PreviewActionState, PreviewActionPool> = useMemo(
    () => ({
      walk: {
        framesByDir: processedWalk.framesByDir,
        animatedDirs: resolveAnimatedDirections(getCombinedActionDirMap('walk'), config.directionMode),
        fps: actionFps.walk ?? CORE_STUDIO_ACTION_FPS.walk,
      },
      idle: {
        framesByDir: processedIdle.framesByDir,
        animatedDirs: resolveAnimatedDirections(getCombinedActionDirMap('idle'), config.directionMode),
        fps: actionFps.idle ?? CORE_STUDIO_ACTION_FPS.idle,
      },
      attack: {
        framesByDir: processedAttack.framesByDir,
        animatedDirs: resolveAnimatedDirections(
          getCombinedActionDirMap('attack'),
          config.directionMode
        ),
        fps: actionFps.attack ?? CORE_STUDIO_ACTION_FPS.attack,
      },
    }),
    [
      processedWalk.framesByDir,
      processedIdle.framesByDir,
      processedAttack.framesByDir,
      getCombinedActionDirMap,
      config.directionMode,
      actionFps.walk,
      actionFps.idle,
      actionFps.attack,
    ]
  )
  const activeAnimatedDirs = useMemo(
    () => resolveAnimatedDirections(getCombinedActionDirMap(activeAction), config.directionMode),
    [getCombinedActionDirMap, activeAction, config.directionMode]
  )

  // Unified playable runtime shared directly with SceneWorkshopStage & PropIconWorkshopStage (zero duplication!)
  const activeCharacterRuntime: PlayableCharacterRuntime = useMemo(() => {
    return {
      projectId: activeProjectId,
      name: activeProjectName || bible?.name || '当前角色',
      frameSize: resolvedProcessConfig.targetSize,
      frameCount: config.walkFrameCount,
      isHdSmooth: resolvedProcessConfig.outputMode === 'hd_smooth',
      footMarginPx: resolvedProcessConfig.footMarginPx,
      heightScale: config.heightScale ?? 1.0,
      canonicalBodyPx,
      worldMetrics: activeWorldMetrics,
      actionFrameSizes: {
        walk: resolveActionProcessConfig('walk').targetSize,
        idle: resolveActionProcessConfig('idle').targetSize,
        attack: resolveActionProcessConfig('attack').targetSize,
      },
      pools: previewPools,
    }
  }, [
    activeProjectId,
    activeProjectName,
    bible?.name,
    previewPools,
    resolvedProcessConfig.targetSize,
    resolvedProcessConfig.outputMode,
    resolvedProcessConfig.footMarginPx,
    config.walkFrameCount,
    config.heightScale,
    canonicalBodyPx,
    activeWorldMetrics,
    resolveActionProcessConfig,
  ])

  const canonicalDirsForCount = config.directionMode === 'mirror_5' ? CANONICAL_5 : DIRECTIONS_8
  const actionReadyCounts: Record<string, number> = useMemo(() => {
    const counts: Record<string, number> = {}
    const allIds = new Set<string>([
      ...pinnedActions,
      ...Object.keys(rawActionFrames),
      ...Object.keys(bakedActionsCache),
      ...Object.keys(persistedActionDirMap),
    ])
    for (const act of allIds) {
      const rawMap = rawActionFrames[act] || {}
      const bakedMap = bakedActionsCache[act] || {}
      const loadedCnt = canonicalDirsForCount.filter(
        (d) => (rawMap[d]?.length || 0) > 0 || (bakedMap[d]?.frames?.length || 0) > 0
      ).length
      const persistedDirs = persistedActionDirMap[act] || []
      const persistedCnt = canonicalDirsForCount.filter((d) => persistedDirs.includes(d)).length
      counts[act] = Math.max(loadedCnt, persistedCnt)
    }
    return counts
  }, [pinnedActions, rawActionFrames, bakedActionsCache, persistedActionDirMap, canonicalDirsForCount])

  // Helper to build extra export actions (shared by Step 3 UI & on-demand sync/ZIP export)
  const buildExtraExportActionsList = (
    sourceActionFrames: Record<
      ActionType,
      Partial<Record<Direction8, PixelBuffer[]>>
    > = rawActionFrames,
    sourceBakedActions: Record<
      ActionType,
      Partial<Record<Direction8, { hash: string; frames: PixelBuffer[] }>>
    > = bakedActionsCache
  ): ExportActionPayload[] => {
    const extras: ExportActionPayload[] = []
    const allActs = new Set<ActionType>([
      ...Object.keys(sourceActionFrames),
      ...Object.keys(sourceBakedActions),
    ])
    for (const act of allActs) {
      if (act === activeAction) continue
      const rawMap = sourceActionFrames[act] || {}
      const bakedMap = sourceBakedActions[act] || {}
      const hasRaw = Object.values(rawMap).some((arr) => arr && arr.length > 0)
      const hasBaked = Object.values(bakedMap).some((e) => e && e.frames.length > 0)
      if (!hasRaw && !hasBaked) continue
      const meta = motionCatalog.find((m) => m.id === act)
      const loop = (meta?.loopMode ?? (act === 'death' ? 'oneshot_hold' : 'loop')) === 'loop'
      const useCachedBuilt =
        sourceActionFrames === rawActionFrames && sourceBakedActions === bakedActionsCache
      const actCfg = resolveActionProcessConfig(act)
      const actFc = resolveActionFrameCount(act)
      const built =
        useCachedBuilt && act === 'walk'
          ? processedWalk
          : useCachedBuilt && act === 'idle'
            ? processedIdle
            : useCachedBuilt && act === 'attack'
              ? processedAttack
              : buildActionWithBakedCache(
                  act,
                  rawMap,
                  bakedMap,
                  actCfg,
                  actFc,
                  processedWalk.palette,
                  Boolean(meta?.preserveVerticalArc)
                )
      extras.push({
        actionType: act,
        // Never allocate 16MB–67MB composed sprite sheets during React render/tab switches!
        // `exportFullAssetBundleZip` and `buildSyncExportFiles` lazily compose `masterSheet` on click.
        masterSheet: emptyMasterSheet,
        framesByDir: built.framesByDir,
        frameSize: actCfg.targetSize,
        frameCount: actFc,
        fps: actionFps[act] ?? meta?.recommendedFps ?? 10,
        loop,
      })
    }
    return extras
  }

  const handleResolveExtraExportActions = async (): Promise<ExportActionPayload[]> => {
    await ensureAllManifestActionsLoaded()
    return buildExtraExportActionsList(rawActionFramesRef.current, bakedActionsCacheRef.current)
  }

  // Build extra export actions ONLY when Step 3 (`动画与导出`) is mounted
  const extraExportActions: ExportActionPayload[] = useMemo(() => {
    if (!shouldComputeDownstream || !isStudioStepMounted) return []
    return buildExtraExportActionsList()
  }, [
    shouldComputeDownstream,
    isStudioStepMounted,
    rawActionFrames,
    bakedActionsCache,
    activeAction,
    motionCatalog,
    processedWalk,
    processedIdle,
    processedAttack,
    buildActionWithBakedCache,
    resolveActionProcessConfig,
    resolveActionFrameCount,
    actionFps,
  ])

  const handlePinMotion = (motion: MotionClipMeta) => {
    setPinnedActions((prev) => normalizePinnedActions([...prev, motion.id]))
    setActionFps((prev) =>
      prev[motion.id] ? prev : { ...prev, [motion.id]: motion.recommendedFps }
    )
    setActiveAction(motion.id)
  }

  const handleUnpinAction = (action: ActionType) => {
    if (isCoreStudioAction(action)) return
    setPinnedActions((prev) => normalizePinnedActions(prev.filter((a) => a !== action)))
    if (activeAction === action) setActiveAction('walk')
  }

  // Ensure a real `projects/<id>/` folder exists before persisting paid AI generations or edits.
  // Deduplicates concurrent Step 3 workers AND seeds existing canvas master/anchors/walk so
  // generating straight from a demo preset never leaves Step 1/2 empty when reopening later.
  const ensurePersistentProject = async (opts?: {
    suggestedName?: string
    nextBible?: CharacterBible | null
    nextChroma?: ChromaKeyColor
    nextInteractionId?: string
    seedExistingAssets?: boolean
  }): Promise<string | null> => {
    if (activeProjectIdRef.current) return activeProjectIdRef.current
    if (creatingProjectPromiseRef.current) return creatingProjectPromiseRef.current

    const task = (async (): Promise<string | null> => {
      try {
        const name = opts?.suggestedName || opts?.nextBible?.name || activeProjectName || '未命名角色'
        const created = await apiCreateProject({
          name,
          config,
          bible: opts?.nextBible !== undefined ? opts.nextBible : bible,
          chromaHex: opts?.nextChroma || chromaHex,
          masterInteractionId: opts?.nextInteractionId ?? masterInteractionId,
          processConfig,
          pinnedActions,
          actionFps,
        })
        let latest = created
        if (opts?.seedExistingAssets !== false) {
          if (rawMasterDataUrl) {
            const previewDataUrl = processedMaster ? pixelBufferToDataUrl(processedMaster) : undefined
            latest = await apiSaveProjectMaster(created.id, {
              imageDataUrl: rawMasterDataUrl,
              previewDataUrl,
              skipHistory: true,
            })
          }
          if (rawTurnaroundSheetUrl) {
            latest = await apiSaveProjectTurnaround(created.id, rawTurnaroundSheetUrl)
          }
          for (const dir of DIRECTIONS_8) {
            const url = rawAnchorsDataUrl[dir]
            if (url) {
              latest = await apiSaveProjectAnchor(created.id, {
                direction: dir,
                imageDataUrl: url,
                skipHistory: true,
              })
            }
          }
          for (const [act, dirMap] of Object.entries(rawActionFrames)) {
            for (const [dir, frames] of Object.entries(dirMap || {}) as [
              Direction8,
              PixelBuffer[],
            ][]) {
              if (!frames || frames.length === 0) continue
              const stripUrl = pixelBufferToDataUrl(composeSpriteSheet([frames]))
              const cachedVid = actionCachedVideos[act]?.[dir]
              const videoDataUrl = cachedVid?.videoUrl?.startsWith('data:')
                ? cachedVid.videoUrl
                : undefined
              latest = await apiSaveProjectActionDir(created.id, {
                actionType: act,
                direction: dir,
                stripDataUrl: stripUrl,
                cols: frames.length,
                rows: 1,
                frameCount: frames.length,
                videoDataUrl,
                startNorm: cachedVid?.startNorm,
                periodNorm: cachedVid?.periodNorm,
                skipHistory: true,
              })
            }
          }
        }
        activeProjectIdRef.current = latest.id
        setActiveProjectId(latest.id)
        setActiveProjectName(latest.name)
        setActiveHistory(latest.history)
        setActiveVariants(latest.variants || [])
        setLastSavedAt(latest.updatedAt)
        setSaveState('saved')
        setActivePresetId('')
        void refreshSavedProjects()
        return latest.id
      } catch {
        setSaveState('error')
        return null
      } finally {
        creatingProjectPromiseRef.current = null
      }
    })()

    creatingProjectPromiseRef.current = task
    return task
  }

  const applySavedManifestMeta = (manifest: ProjectManifest) => {
    setActiveHistory(manifest.history || [])
    setActiveVersions(manifest.activeVersions || {})
    if (manifest.variants) setActiveVariants(manifest.variants)
    setLastSavedAt(manifest.updatedAt)
    setSaveState('saved')
    void refreshSavedProjects()
  }

  // --- Character Library Actions ---
  const handleCreateBlankProject = async () => {
    if (!activeGame) {
      openGameModal('create')
      return
    }
    setErrorBanner(null)
    try {
      const defaults = buildDefaultsForStylePack(activeGameStylePack)
      const created = await apiCreateProject({
        name: `新角色 ${savedProjects.length + 1}`,
        config: defaults.config,
        bible: null,
        chromaHex: '#00FF00',
        processConfig: defaults.processConfig,
        pinnedActions: [...DEFAULT_STUDIO_ACTIONS],
        actionFps: { ...CORE_STUDIO_ACTION_FPS },
      })
      await hydrateProjectFromManifest(created)
      setActiveStep('concept')
      void refreshSavedProjects()
      void refreshGames()
      notify({
        level: 'success',
        title: `已新建角色「${created.name}」`,
        detail: `已锁定项目画风「${activeGameStylePack?.name || activeGame.stylePackId}」，直接填写外貌描述即可生成定妆。`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '新建角色失败', detail: msg })
    }
  }

  const handleSaveCurrentAsProject = async () => {
    setErrorBanner(null)
    setSaveState('saving')
    try {
      const baseName = bible?.name || activeProjectName || '未命名角色'
      const created = await apiCreateProject({
        name: activeProjectId ? `${baseName} 副本` : baseName,
        config,
        bible,
        chromaHex,
        masterInteractionId,
        processConfig,
        pinnedActions,
        actionFps,
      })
      let latest = created
      if (rawMasterDataUrl) {
        const previewDataUrl = processedMaster ? pixelBufferToDataUrl(processedMaster) : undefined
        latest = await apiSaveProjectMaster(created.id, {
          imageDataUrl: rawMasterDataUrl,
          previewDataUrl,
          skipHistory: true,
        })
      }
      if (rawTurnaroundSheetUrl) {
        latest = await apiSaveProjectTurnaround(created.id, rawTurnaroundSheetUrl)
      }
      for (const dir of DIRECTIONS_8) {
        const url = rawAnchorsDataUrl[dir]
        if (url) {
          latest = await apiSaveProjectAnchor(created.id, {
            direction: dir,
            imageDataUrl: url,
            skipHistory: true,
          })
        }
      }
      for (const [act, dirMap] of Object.entries(rawActionFrames)) {
        for (const [dir, frames] of Object.entries(dirMap || {}) as [Direction8, PixelBuffer[]][]) {
          if (!frames || frames.length === 0) continue
          const stripUrl = pixelBufferToDataUrl(composeSpriteSheet([frames]))
          const cachedVid = actionCachedVideos[act]?.[dir]
          const videoDataUrl =
            cachedVid?.videoUrl?.startsWith('data:') ? cachedVid.videoUrl : undefined
          latest = await apiSaveProjectActionDir(created.id, {
            actionType: act,
            direction: dir,
            stripDataUrl: stripUrl,
            cols: frames.length,
            rows: 1,
            frameCount: frames.length,
            videoDataUrl,
            startNorm: cachedVid?.startNorm,
            periodNorm: cachedVid?.periodNorm,
            skipHistory: true,
          })
        }
      }
      for (const [act, dirMap] of Object.entries(actionManualOverrides)) {
        for (const [dir, frameMap] of Object.entries(dirMap || {}) as [
          Direction8,
          Record<number, PixelBuffer>,
        ][]) {
          for (const [idxStr, buf] of Object.entries(frameMap || {})) {
            latest = await apiSaveProjectOverride(created.id, {
              actionType: act,
              direction: dir,
              frameIdx: Number(idxStr),
              imageDataUrl: pixelBufferToDataUrl(buf),
            })
          }
        }
      }
      activeProjectIdRef.current = latest.id
      setActiveProjectId(latest.id)
      setActiveProjectName(latest.name)
      setActiveHistory(latest.history)
      setLastSavedAt(latest.updatedAt)
      setSaveState('saved')
      setActivePresetId('')
      await refreshSavedProjects()
      notify({
        level: 'success',
        title: `已保存为本地角色「${latest.name}」`,
        detail: '后续重新生成、微调或重刷锚点时都会自动保留历史留档。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setSaveState('error')
      setErrorBanner(msg)
      notify({ level: 'error', title: '保存角色到本地资产失败', detail: msg })
    }
  }

  const handleSelectSavedProject = async (id: string) => {
    setErrorBanner(null)
    try {
      const manifest = await apiLoadProject(id)
      await hydrateProjectFromManifest(manifest, { autoSelectStep: true })
      notify({
        level: 'info',
        title: `已切换角色「${manifest.name}」`,
        detail: `留档 ${manifest.history.length} 条 · 本地资产已载入。`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '加载角色资产失败', detail: msg })
    }
  }

  const handleRenameProject = async (id: string, nextName: string) => {
    try {
      const updated = await apiUpdateProjectMeta(id, { name: nextName })
      if (id === activeProjectId) {
        setActiveProjectName(updated.name)
        setLastSavedAt(updated.updatedAt)
      }
      await refreshSavedProjects()
      notify({ level: 'success', title: `已重命名为「${updated.name}」` })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '重命名角色失败', detail: msg })
    }
  }

  const handleDuplicateProject = async (id: string) => {
    try {
      const cloned = await apiDuplicateProject(id)
      await refreshSavedProjects()
      notify({
        level: 'success',
        title: `已克隆角色副本「${cloned.name}」`,
        detail: '可在角色库中随时切换编辑。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '克隆角色失败', detail: msg })
    }
  }

  const handleDeleteProject = async (id: string) => {
    try {
      const targetName = savedProjects.find((p) => p.id === id)?.name || id
      await apiDeleteProject(id)
      const remaining = await refreshSavedProjects()
      if (id === activeProjectId) {
        if (remaining[0]) {
          const next = await apiLoadProject(remaining[0].id)
          await hydrateProjectFromManifest(next, { autoSelectStep: true })
        } else {
          setActiveProjectId(null)
          setActiveHistory([])
          setActiveVersions({})
          setActiveVariants([])
          setSaveState('demo')
          await loadDemoCharacter(
            DEMO_PRESETS[0].id,
            DEFAULT_CONFIG.walkFrameCount,
            DEFAULT_CONFIG.spriteSize
          )
        }
      }
      notify({ level: 'info', title: `已删除角色「${targetName}」` })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '删除角色失败', detail: msg })
    }
  }

  const handleCreateManualSnapshot = async () => {
    if (!activeProjectId) return
    setErrorBanner(null)
    try {
      const updated = await apiCreateManualMasterSnapshot(activeProjectId, '手动快照 · 正面定妆')
      activeManifestRef.current = updated
      applySavedManifestMeta(updated)
      notify({
        level: 'success',
        title: '已将当前正面定妆存为新版本',
        detail: `可在顶部「定妆版本」下拉随时切换对比（版本总数 ${updated.history.filter((h) => h.kind === 'master').length}）。`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '存为新版本失败', detail: msg })
    }
  }

  const handleCreateManualActionBatchSnapshot = async () => {
    if (!activeProjectId) return
    setErrorBanner(null)
    try {
      const actMeta = motionCatalog.find((m) => m.id === activeAction)
      const actLabel = actMeta?.labelZh || (ACTION_LABELS_ZH[activeAction] || activeAction).split(' ')[0]
      const updated = await apiCreateActionBatchSnapshot(
        activeProjectId,
        activeAction,
        `手动快照 · ${actLabel}`
      )
      activeManifestRef.current = updated
      applySavedManifestMeta(updated)
      notify({
        level: 'success',
        title: `已将当前「${actLabel}」存为新批次版本`,
        detail: '已包含所有方向的原图、视频、手动像素修补与烘焙缓存。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '存为新批次版本失败', detail: msg })
    }
  }

  const handleRestoreHistory = async (snapshotId: string) => {
    if (!activeProjectId) return
    setErrorBanner(null)
    const snap = activeHistory.find((h) => h.id === snapshotId)
    try {
      const restored = await apiRestoreProjectHistory(activeProjectId, snapshotId)
      await hydrateProjectFromManifest(restored, {
        preferredAction: snap?.actionType || activeAction,
      })
      await refreshSavedProjects()
      notify({
        level: 'success',
        title: `已切换到${snap?.versionNumber ? ` v${snap.versionNumber}` : ''}${snap ? ` · ${snap.label}` : '所选版本'}`,
        detail: '当前版本列表不会新增冗余副本，随时可自由切换回任意版本。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '切换历史版本失败', detail: msg })
    }
  }

  const handleToggleHistoryStar = async (snapshotId: string) => {
    if (!activeProjectId) return
    const target = activeHistory.find((h) => h.id === snapshotId)
    if (!target) return
    try {
      const updated = await apiToggleProjectHistoryStar(
        activeProjectId,
        snapshotId,
        !target.starred
      )
      setActiveHistory(updated.history)
      activeManifestRef.current = updated
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '更新收藏状态失败', detail: msg })
    }
  }

  const handleRestoreActionHistoryBatch = async (snapshotIds: string[]) => {
    if (!activeProjectId || snapshotIds.length === 0) return
    setErrorBanner(null)
    try {
      let latest: ProjectManifest | null = null
      for (const snapId of snapshotIds) {
        latest = await apiRestoreProjectHistory(activeProjectId, snapId)
      }
      if (latest) {
        await hydrateProjectFromManifest(latest)
        await refreshSavedProjects()
        notify({
          level: 'success',
          title: `已一键还原 ${snapshotIds.length} 个方向的上一版留档`,
          detail: '切换前的当前版本也已自动备份进「留档」，再点一次即可来回切回对比。',
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '批量还原历史留档失败', detail: msg })
    }
  }

  const handleDeleteHistory = async (snapshotId: string) => {
    if (!activeProjectId) return
    try {
      const updated = await apiDeleteProjectHistory(activeProjectId, snapshotId)
      setActiveHistory(updated.history)
      await refreshSavedProjects()
      notify({ level: 'info', title: '已删除该条历史留档' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '删除历史留档失败', detail: msg })
    }
  }

  const handleSaveSyncExportConfig = async (next: SyncExportConfig) => {
    const saved = await saveStudioWorkspaceConfig({ defaultSyncExport: next })
    setSyncExportConfig(saved.defaultSyncExport)
  }

  const handleSyncExportToDisk = async (
    override?: SyncExportConfig
  ): Promise<SyncExportResult | null> => {
    setErrorBanner(null)
    const cfg = override || syncExportConfig
    if (!cfg.targetDir.trim()) {
      setSettingsOpen(true)
      return null
    }
    await ensureAllManifestActionsLoaded()
    const activeMeta = motionCatalog.find((m) => m.id === activeAction)
    const isActiveLoop =
      (activeMeta?.loopMode ?? (activeAction === 'death' ? 'oneshot_hold' : 'loop')) === 'loop'
    const syncMasterSheet =
      activeProcessed.masterSheet.width > 0
        ? activeProcessed.masterSheet
        : composeSpriteSheet(DIRECTIONS_8.map((d) => activeProcessed.framesByDir[d]))
    const syncExtras = buildExtraExportActionsList(
      rawActionFramesRef.current,
      bakedActionsCacheRef.current
    )
    const { slug, files } = await buildSyncExportFiles({
      characterName: activeProjectName || bible?.name || 'pixel_hero',
      bible,
      masterSheet: syncMasterSheet,
      framesByDir: activeProcessed.framesByDir,
      frameSize: resolveActionProcessConfig(activeAction).targetSize,
      frameCount: config.walkFrameCount,
      fps: actionFps[activeAction] ?? 10,
      actionType: activeAction,
      loop: isActiveLoop,
      extraActions: syncExtras,
      preset: cfg.preset,
    })
    const startedAt = Date.now()
    try {
      const result = await apiSyncExportToDisk({
        projectId: activeProjectId,
        targetDir: cfg.targetDir,
        createSubfolder: cfg.createSubfolder,
        subfolderSlug: slug,
        files,
      })
      setLastSyncResult(result)
      void refreshSavedProjects()
      notify({
        level: 'success',
        title: `已同步导出 ${result.writtenFiles.length} 个文件到工程目录`,
        detail: result.outputDir,
        durationMs: Date.now() - startedAt,
      })
      return result
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: '一键同步导出失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
        shortcut: 'open_settings',
      })
      throw err
    }
  }

  const pixelBufferToCalibrationDataUrl = (buf: PixelBuffer, maxSide = 384): string => {
    const src = pixelBufferToCanvas(buf)
    if (buf.width <= maxSide && buf.height <= maxSide) {
      return src.toDataURL('image/png')
    }
    const scale = maxSide / Math.max(buf.width, buf.height)
    const w = Math.max(1, Math.round(buf.width * scale))
    const h = Math.max(1, Math.round(buf.height * scale))
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(src, 0, 0, w, h)
    return c.toDataURL('image/png')
  }

  const commitCalibrations = async (nextMap: CharacterCalibrationMap) => {
    calibrationsRef.current = nextMap
    setCalibrations(nextMap)
    const projId = activeProjectIdRef.current
    if (projId) {
      try {
        const updated = await apiUpdateProjectMeta(projId, { calibrations: nextMap })
        applySavedManifestMeta(updated)
      } catch {
        // Debounced autosave will retry metadata persistence
      }
    }
  }

  const runAiCalibration = async (params: {
    scope: 'master' | 'anchors' | 'action'
    actionType?: ActionType
    itemsByDir: Partial<Record<Direction8, PixelBuffer>>
    overrideManual?: boolean
    silentIfSkipped?: boolean
    isAuto?: boolean
  }): Promise<Partial<Record<Direction8, SpriteCalibrationAnchor>>> => {
    if (demoMode) return {}
    const {
      scope,
      actionType,
      itemsByDir,
      overrideManual = false,
      silentIfSkipped = false,
      isAuto = false,
    } = params
    const cur = calibrationsRef.current
    const existingMap =
      scope === 'master'
        ? cur.master
          ? { S: cur.master }
          : {}
        : scope === 'anchors'
          ? cur.anchors || {}
          : (actionType ? cur.actions?.[actionType] : {}) || {}

    const reqItems: { direction: Direction8; imageDataUrl: string }[] = []
    let skippedManual = 0
    for (const dir of DIRECTIONS_8) {
      const buf = itemsByDir[dir]
      if (!buf) continue
      if (!overrideManual && existingMap[dir]?.source === 'manual') {
        skippedManual++
        continue
      }
      reqItems.push({ direction: dir, imageDataUrl: pixelBufferToCalibrationDataUrl(buf, 384) })
    }

    if (reqItems.length === 0) {
      if (!silentIfSkipped && skippedManual > 0) {
        notify({
          level: 'info',
          title: '全部方向均为手动锁定标尺',
          detail: '批量 AI 定标默认保留你的手调结果；如需重标单向请打开标尺弹窗点击「AI 重标本向」。',
        })
      }
      return {}
    }

    setCalibratingScope(scope)
    const startedAt = Date.now()
    try {
      const res = await apiCalibrateSprites({
        scope,
        actionType,
        characterName: activeProjectName || bible?.name,
        silhouetteHint: bible?.silhouetteSummary,
        chromaHex,
        items: reqItems,
        models,
      })
      const latest = calibrationsRef.current
      const next: CharacterCalibrationMap = {
        master: latest.master,
        anchors: { ...(latest.anchors || {}) },
        actions: { ...(latest.actions || {}) },
      }
      if (scope === 'master' && res.calibrations.S) {
        next.master = res.calibrations.S
        if (overrideManual || next.anchors.S?.source !== 'manual') {
          next.anchors.S = res.calibrations.S
        }
      } else if (scope === 'anchors') {
        for (const [d, cal] of Object.entries(res.calibrations) as [
          Direction8,
          SpriteCalibrationAnchor,
        ][]) {
          next.anchors[d] = cal
          if (d === 'S' && (overrideManual || next.master?.source !== 'manual')) {
            next.master = cal
          }
        }
      } else if (scope === 'action' && actionType) {
        next.actions[actionType] = {
          ...(next.actions[actionType] || {}),
          ...res.calibrations,
        }
      }

      await commitCalibrations(next)
      addCost({ textCalls: 1, estimatedUsd: res.estimatedCostUsd })
      const okCount = Object.keys(res.calibrations).length
      const scopeLabel =
        scope === 'master'
          ? '正面定妆'
          : scope === 'anchors'
            ? '8 向锚点'
            : `「${ACTION_LABELS_ZH[actionType || 'walk']?.split(' ')[0] || actionType}」`
      notify({
        level: res.fallbackDirs.length > 0 ? 'warning' : 'success',
        title: `${isAuto ? '自动 ' : ''}AI 视觉定标完成 · ${scopeLabel}（${okCount}/${reqItems.length} 向）`,
        detail:
          res.fallbackDirs.length > 0
            ? `已写入存档；${res.fallbackDirs.join('/')} 方向自动沿用本地启发式兜底，可随时手拖标尺微调。`
            : skippedManual > 0
              ? `已自动排除武器/特效干扰并写入存档（保留了 ${skippedManual} 个手动锁定方向）。`
              : '已自动排除高举武器/护手/特效干扰并永久写入存档（后续调尺寸与导出均为 $0）。',
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
      })
      return res.calibrations
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      notify({
        level: 'warning',
        title: `${isAuto ? '自动 ' : ''}AI 视觉定标未完成（已自动回退本地测高）`,
        detail: `${msg}；画面与导出不受影响，也可随时手拖标尺微调 ($0)。`,
        durationMs: Date.now() - startedAt,
      })
      return {}
    } finally {
      setCalibratingScope(null)
    }
  }

  const handleCalibrateAllAnchors = async () => {
    const canonicalDirs: Direction8[] =
      config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
    const items: Partial<Record<Direction8, PixelBuffer>> = {}
    for (const d of canonicalDirs) {
      const buf = rawAnchors[d] || (d === 'S' ? rawMasterBuf : undefined)
      if (buf) items[d] = buf
    }
    await runAiCalibration({ scope: 'anchors', itemsByDir: items })
  }

  const handleCalibrateActiveAction = async () => {
    await ensureManifestActionLoaded(activeAction, { forceRaw: true })
    const rawMap = rawActionFramesRef.current[activeAction] || {}
    const canonicalDirs: Direction8[] =
      config.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]
    const items: Partial<Record<Direction8, PixelBuffer>> = {}
    for (const d of canonicalDirs) {
      const frames = rawMap[d]
      if (!frames || frames.length === 0) continue
      const baseIdx = pickCalibrationBaselineFrameIndex(frames)
      if (frames[baseIdx]) items[d] = frames[baseIdx]
    }
    await runAiCalibration({ scope: 'action', actionType: activeAction, itemsByDir: items })
  }

  const handleApplyManualCalibration = (
    target: { scope: 'master' | 'anchors' | 'action'; direction: Direction8; actionType?: ActionType },
    nextCal: SpriteCalibrationAnchor
  ) => {
    const latest = calibrationsRef.current
    const next: CharacterCalibrationMap = {
      master: latest.master,
      anchors: { ...(latest.anchors || {}) },
      actions: { ...(latest.actions || {}) },
    }
    if (target.scope === 'master') {
      next.master = nextCal
      next.anchors.S = nextCal
    } else if (target.scope === 'anchors') {
      next.anchors[target.direction] = nextCal
      if (target.direction === 'S') next.master = nextCal
    } else if (target.scope === 'action' && target.actionType) {
      next.actions[target.actionType] = {
        ...(next.actions[target.actionType] || {}),
        [target.direction]: nextCal,
      }
    }
    void commitCalibrations(next)
    notify({
      level: 'success',
      title: `已手动锁定 ${target.direction} 方向标尺 ($0)`,
      detail: '新头顶/脚底/重心线已实时生效并落盘，批量 AI 定标也不会覆盖。',
    })
  }

  const handleResetCalibration = (target: {
    scope: 'master' | 'anchors' | 'action'
    direction: Direction8
    actionType?: ActionType
  }) => {
    const latest = calibrationsRef.current
    const next: CharacterCalibrationMap = {
      master: latest.master,
      anchors: { ...(latest.anchors || {}) },
      actions: { ...(latest.actions || {}) },
    }
    if (target.scope === 'master') {
      delete next.master
      delete next.anchors.S
    } else if (target.scope === 'anchors') {
      delete next.anchors[target.direction]
      if (target.direction === 'S') delete next.master
    } else if (target.scope === 'action' && target.actionType) {
      const actCopy = { ...(next.actions[target.actionType] || {}) }
      delete actCopy[target.direction]
      next.actions[target.actionType] = actCopy
    }
    void commitCalibrations(next)
    notify({
      level: 'info',
      title: `已恢复 ${target.direction} 方向为自动测高`,
    })
  }

  // --- Step 1: Generate South Master ---
  const handleGenerateMaster = async (presetId?: string) => {
    setErrorBanner(null)
    if (demoMode) {
      await loadDemoCharacter(presetId || DEMO_PRESETS[0].id, config.walkFrameCount, config.spriteSize)
      notify({
        level: 'info',
        title: '已刷新当前演示范例',
        detail: '当前处于免 Key 演示模式；切到顶部「AI 实时」即可真实调用 Gemini 重新生成。',
      })
      return
    }
    if (!status?.configured) {
      setSettingsOpen(true)
      const msg = '请先在设置中配置你的 GEMINI_API_KEY（可使用 Google AI Ultra 月度赠送额度）。'
      setErrorBanner(msg)
      notify({
        level: 'warning',
        title: '尚未配置 Gemini API Key',
        detail: msg,
        shortcut: 'open_settings',
      })
      return
    }

    const hadExistingMaster = Boolean(rawMasterDataUrl)
    const startedAt = Date.now()
    setBusy(true)
    setBusyLabel('Gemini 4 编排一致性描述 → Nano Banana 3 生成 0° 标准透明底定妆 → 看图锁定左右侧...')
    try {
      const res = await apiGenerateMaster({ config, models })
      const buf = await dataUrlToPixelBuffer(res.imageDataUrl)
      const nextProjectName = activeProjectIdRef.current ? activeProjectName : res.bible.name
      setBible(res.bible)
      if (!activeProjectIdRef.current) {
        setActiveProjectName(res.bible.name)
      }
      setChromaHex(res.chromaHex)
      setMasterInteractionId(res.interactionId)
      setRawMasterBuf(buf)
      setRawMasterDataUrl(res.imageDataUrl)
      setRawAnchors({ S: buf })
      setRawAnchorsDataUrl({ S: res.imageDataUrl })
      setAnchorChromaMap({ S: res.chromaHex })
      setActionChromaMap({ walk: {}, idle: {}, attack: {} })
      setBakedMasterCache(null)
      setBakedAnchorsCache({})
      bakedActionsCacheRef.current = { walk: {}, idle: {}, attack: {} }
      setBakedActionsCache({ walk: {}, idle: {}, attack: {} })
      setPersistedOverrideKeysMap({ walk: {}, idle: {}, attack: {} })
      bakedWrittenHashRef.current.clear()
      hydrateSeqRef.current++
      activeManifestRef.current = null
      actionHydratePromisesRef.current.clear()
      setPersistedActionDirMap({})
      rawActionFramesRef.current = { walk: {}, idle: {}, attack: {} }
      setRawActionFrames({ walk: {}, idle: {}, attack: {} })
      setActionOffsets({ walk: {}, idle: {}, attack: {} })
      setActionManualOverrides({ walk: {}, idle: {}, attack: {} })
      setActionDirProgress({ walk: {}, idle: {}, attack: {} })
      setActionCachedVideos({ walk: {}, idle: {}, attack: {} })
      setQaReport(null)
      addCost({ textCalls: 1, imageCalls: 1, estimatedUsd: res.estimatedCostUsd })

      // Auto-persist master image & metadata deterministically (auto-snapshots previous master into history/)
      let archivedPrevious = false
      savingBinaryRef.current = true
      try {
        const projId = await ensurePersistentProject({
          suggestedName: res.bible.name,
          nextBible: res.bible,
          nextChroma: res.chromaHex,
          nextInteractionId: res.interactionId,
          seedExistingAssets: false,
        })
        if (projId) {
          const prevHistoryCount = activeHistory.length
          const previewPx = processSpriteBatch([buf], {
            ...processConfig,
            chromaHex: processConfig.chromaHex === 'auto' ? res.chromaHex : processConfig.chromaHex,
          }).frames[0]
          const afterMaster = await apiSaveProjectMaster(projId, {
            imageDataUrl: res.imageDataUrl,
            previewDataUrl: previewPx ? pixelBufferToDataUrl(previewPx) : undefined,
            label: res.bible.name ? `正面定妆 · ${res.bible.name}` : '正面定妆',
          })
          archivedPrevious =
            hadExistingMaster &&
            (afterMaster.history.length > prevHistoryCount ||
              afterMaster.history.some((h) => h.kind === 'master'))
          await apiSaveProjectAnchor(projId, {
            direction: 'S',
            imageDataUrl: res.imageDataUrl,
            skipHistory: true,
          })
          const finalManifest = await apiUpdateProjectMeta(projId, {
            name: nextProjectName,
            config,
            bible: res.bible,
            chromaHex: res.chromaHex,
            masterInteractionId: res.interactionId,
            processConfig,
            pinnedActions,
            actionFps,
            actionOffsets: { walk: {}, idle: {}, attack: {} },
          })
          applySavedManifestMeta(finalManifest)
        }
      } finally {
        savingBinaryRef.current = false
      }

      notify({
        level: 'success',
        title: hadExistingMaster ? '正面定妆已重新生成' : '正面定妆生成成功',
        detail: archivedPrevious
          ? `已输出 ${buf.width}×${buf.height}px 透明底定妆并同步锁定一致性描述；旧版定妆已自动留档，可在「留档」随时回滚。`
          : `已输出 ${buf.width}×${buf.height}px 透明底定妆并自动保存到本地角色资产。`,
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
        shortcut: archivedPrevious ? 'open_history' : 'open_bible',
      })

      setCalibrations((prev) => {
        const nextAnchors = { ...(prev.anchors || {}) }
        delete nextAnchors.S
        const cleared = { ...prev, master: undefined, anchors: nextAnchors }
        calibrationsRef.current = cleared
        return cleared
      })
      if (autoCalibrateRef.current) {
        void runAiCalibration({
          scope: 'master',
          itemsByDir: { S: buf },
          overrideManual: true,
          silentIfSkipped: true,
          isAuto: true,
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: hadExistingMaster ? '重新生成正面定妆失败（当前定妆未改动）' : '生成正面定妆失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
        shortcut: 'open_settings',
      })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const handleImageSizeChange = (nextSize: GeminiImageSize) => {
    setModels((prev) => ({ ...prev, imageSize: nextSize }))
    void saveStudioSettings({ models: { imageSize: nextSize } }).catch(() => {})
  }

  const handleBatchImageSizeChange = (nextSize: GeminiImageSize) => {
    setModels((prev) => ({ ...prev, batchImageSize: nextSize }))
    void saveStudioSettings({ models: { batchImageSize: nextSize } }).catch(() => {})
  }

  const handleQualityTierChange = (tier: StudioQualityTier) => {
    setQualityTier(tier)
    const nextImgSize: GeminiImageSize = tier === 'production_2k' ? '2K' : '1K'
    const nextVidRes = tier === 'production_2k' ? '1080p' : '720p'
    setModels((prev) => ({ ...prev, imageSize: nextImgSize, batchImageSize: nextImgSize }))
    setConfig((prev) => ({ ...prev, videoResolution: nextVidRes }))
    void saveStudioSettings({
      models: { imageSize: nextImgSize, batchImageSize: nextImgSize },
    }).catch(() => {})
    void saveStudioWorkspaceConfig({ qualityTier: tier }).catch(() => {})
    notify({
      level: 'info',
      title: tier === 'production_2k' ? '已切换至「2K 精出」模式' : '已切换至「1K 打样」模式',
      detail:
        tier === 'production_2k'
          ? '默认 2K 生图 + 1080p 视频，武器细节与宽幅动作清晰度更高。'
          : '默认 1K 生图 + 720p 视频，快速低成本打样试错。',
    })
  }

  const handleRegenerateBible = async () => {
    if (demoMode || busy || bibleRegenBusy) return
    setErrorBanner(null)
    setBibleRegenBusy(true)
    const startedAt = Date.now()
    try {
      const res = await apiRegenerateBible({
        config,
        masterImageDataUrl: rawMasterDataUrl,
        models,
      })
      const normalized: CharacterBible = {
        ...res.bible,
        colorPalette: (res.bible.colorPalette || []).map((c) => normalizeHexColor(c)),
      }
      setBible(normalized)
      setChromaHex(normalized.recommendedChromaHex)
      addCost({ textCalls: 1, estimatedUsd: res.estimatedCostUsd })
      notify({
        level: 'success',
        title: '一致性描述已更新',
        detail: rawMasterDataUrl
          ? '已根据当前正面定妆图重新锁定左右手装备、外观与色板。'
          : '已根据角色提示词重新生成一致性描述。',
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: '重写一致性描述失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setBibleRegenBusy(false)
    }
  }

  // --- Step 1B: Multi-turn Conversational Edit on South Master ---
  const handleEditMaster = async (
    instruction: string,
    overlay?: { maskDataUrl?: string | null; markupDataUrl?: string | null }
  ) => {
    if (!rawMasterDataUrl || !bible) return
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel(
      overlay?.maskDataUrl
        ? 'Nano Banana 3 正在按硬遮罩精准局部修改（遮罩外像素 100% 锁定）...'
        : overlay?.markupDataUrl
          ? 'Nano Banana 3 正在按红笔涂鸦圈选局部修改...'
          : 'Nano Banana 3 正在局部微调定妆图...'
    )
    const startedAt = Date.now()
    try {
      const res = await apiEditMaster({
        previousInteractionId: masterInteractionId,
        currentMasterDataUrl: rawMasterDataUrl,
        editInstruction: instruction,
        bible,
        chromaHex,
        models,
        maskDataUrl: overlay?.maskDataUrl,
        markupDataUrl: overlay?.markupDataUrl,
      })
      const buf = await dataUrlToPixelBuffer(res.imageDataUrl)
      const nextChromaHex = res.chromaHex || chromaHex
      setMasterInteractionId(res.interactionId)
      if (res.bible) {
        setBible(res.bible)
      }
      if (res.chromaHex) {
        setChromaHex(res.chromaHex)
      }
      setRawMasterBuf(buf)
      setRawMasterDataUrl(res.imageDataUrl)
      setRawAnchors((prev) => ({ ...prev, S: buf }))
      setRawAnchorsDataUrl((prev) => ({ ...prev, S: res.imageDataUrl }))
      setAnchorChromaMap((prev) => ({ ...prev, S: nextChromaHex }))
      setBakedMasterCache(null)
      setBakedAnchorsCache((prev) => {
        const next = { ...prev }
        delete next.S
        return next
      })
      bakedWrittenHashRef.current.delete('master')
      bakedWrittenHashRef.current.delete('anchor:S')
      addCost({ imageCalls: 1, textCalls: res.bible ? 1 : 0, estimatedUsd: res.estimatedCostUsd })

      savingBinaryRef.current = true
      try {
        const projId = await ensurePersistentProject({
          nextInteractionId: res.interactionId,
          nextBible: res.bible ?? bible,
          nextChroma: nextChromaHex,
        })
        if (projId) {
          const previewPx = processSpriteBatch([buf], resolvedProcessConfig).frames[0]
          await apiSaveProjectMaster(projId, {
            imageDataUrl: res.imageDataUrl,
            previewDataUrl: previewPx ? pixelBufferToDataUrl(previewPx) : undefined,
            label: `微调定妆「${instruction.slice(0, 14)}」`,
          })
          await apiSaveProjectAnchor(projId, {
            direction: 'S',
            imageDataUrl: res.imageDataUrl,
            skipHistory: true,
          })
          const finalManifest = await apiUpdateProjectMeta(projId, {
            bible: res.bible ?? bible,
            chromaHex: nextChromaHex,
            masterInteractionId: res.interactionId,
          })
          applySavedManifestMeta(finalManifest)
        }
      } finally {
        savingBinaryRef.current = false
      }

      notify({
        level: 'success',
        title: `正面定妆微调完成`,
        detail: `指令「${instruction.slice(0, 24)}」已生效；旧版已自动留档，可随时回滚。`,
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
        shortcut: 'open_history',
      })

      setCalibrations((prev) => {
        const nextAnchors = { ...(prev.anchors || {}) }
        delete nextAnchors.S
        const cleared = { ...prev, master: undefined, anchors: nextAnchors }
        calibrationsRef.current = cleared
        return cleared
      })
      if (autoCalibrateRef.current) {
        void runAiCalibration({
          scope: 'master',
          itemsByDir: { S: buf },
          overrideManual: true,
          silentIfSkipped: true,
          isAuto: true,
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: '局部微调正面定妆失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 1C: VN Facial Expressions (head-locked 0-drift) & Faction Palette Swaps ---
  const handleGenerateCharacterVariant = async (params: {
    kind: CharacterVariantKind
    label: string
    prompt: string
  }) => {
    if (!rawMasterDataUrl) return
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel(
      params.kind === 'palette_swap'
        ? `Nano Banana 3 正在生成阵营换皮「${params.label}」...`
        : `Nano Banana 3 正在生成表情差分「${params.label}」（锁定身体 0 漂移）...`
    )
    const startedAt = Date.now()
    try {
      const projId = await ensurePersistentProject()
      if (!projId) {
        throw new Error('请先保存当前角色项目再生成表情或阵营换皮。')
      }
      const res = await apiGenerateCharacterVariant(projId, {
        kind: params.kind,
        label: params.label,
        prompt: params.prompt,
        masterDataUrl: rawMasterDataUrl,
        models,
      })
      setActiveVariants(res.project.variants || [])
      setLastSavedAt(res.project.updatedAt)
      addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
      void refreshSavedProjects()
      notify({
        level: 'success',
        title:
          params.kind === 'palette_swap'
            ? `已生成阵营换皮「${res.variant.label}」`
            : `已生成表情差分「${res.variant.label}」`,
        detail:
          params.kind === 'palette_swap'
            ? '可直接下载或点「一键派生为独立新角色」单独生成 8 向动画。'
            : '上半部头脸已按硬遮罩精准替换，身体与武器像素 100% 锁定不变暗。',
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '生成角色变体失败', detail: msg })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const handleDeleteCharacterVariant = async (variantId: string) => {
    const projId = activeProjectIdRef.current
    if (!projId) return
    try {
      const updated = await apiDeleteCharacterVariant(projId, variantId)
      setActiveVariants(updated.variants || [])
      setLastSavedAt(updated.updatedAt)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
    }
  }

  const handleForkCharacterVariant = async (variantId: string, newName?: string) => {
    const projId = activeProjectIdRef.current
    if (!projId) return
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('正在从换皮变体派生独立新角色项目...')
    try {
      const forked = await apiForkCharacterVariant(projId, variantId, newName)
      await hydrateProjectFromManifest(forked)
      void refreshSavedProjects()
      notify({
        level: 'success',
        title: `已派生新角色「${forked.name}」`,
        detail: '已切换至新角色定妆页，可直接生成专属 8 向锚点与动作序列。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '派生新角色失败', detail: msg })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 2: Generate Turnaround Anchors (2-Wave Hierarchical S -> N -> Multi-View Rest) ---
  const handleGenerateTurnaround = async (opts?: {
    targetDirections?: Direction8[]
    modeLabel?: string
  }) => {
    setErrorBanner(null)
    if (demoMode) {
      const currentPreset = DEMO_PRESETS.find((p) => p.bible.name === bible?.name) || DEMO_PRESETS[0]
      await loadDemoCharacter(currentPreset.id, config.walkFrameCount, config.spriteSize)
      notify({ level: 'info', title: '已刷新演示范例转向锚点' })
      return
    }
    if (!rawMasterDataUrl || !bible) {
      const msg = '请先完成第 1 步正面定妆图生成。'
      setErrorBanner(msg)
      notify({ level: 'warning', title: '无法生成转向锚点', detail: msg })
      return
    }
    const targetDirs = opts?.targetDirections
    const generatedCount =
      targetDirs && targetDirs.length > 0
        ? targetDirs.length
        : config.directionMode === 'mirror_5'
          ? 4
          : 7
    const includesBack = !targetDirs || targetDirs.includes('N')
    const startedAt = Date.now()
    setBusy(true)
    setBusyLabel(
      includesBack
        ? `两波三视图生成（先锁正背 N → 再以 S+N 双图并行生成其余 ${Math.max(0, generatedCount - 1)} 向）…`
        : `正在以正面 S + 当前背面 N 双图并行生成 ${generatedCount} 张方向锚点…`
    )
    try {
      const res = await apiGenerateTurnaround({
        masterDataUrl: rawMasterDataUrl,
        config,
        bible,
        chromaHex,
        models,
        targetDirections: targetDirs,
        existingAnchors: rawAnchorsDataUrl,
      })
      setRawTurnaroundSheetUrl(res.sheetDataUrl)
      if (res.bible) {
        setBible(res.bible)
      }

      const nextAnchors: Partial<Record<Direction8, PixelBuffer>> = {
        ...rawAnchors,
        ...(rawMasterBuf ? { S: rawMasterBuf } : {}),
      }
      const nextAnchorUrls: Partial<Record<Direction8, string>> = {
        ...rawAnchorsDataUrl,
        ...(rawMasterDataUrl ? { S: rawMasterDataUrl } : {}),
      }

      const freshDirs = res.generatedDirections?.length
        ? res.generatedDirections
        : res.sheetDirections.filter((d) => d !== 'S')

      if (res.anchorsByDir && Object.keys(res.anchorsByDir).length > 0) {
        await Promise.all(
          freshDirs.map(async (dir) => {
            const fullUrl = res.anchorsByDir?.[dir]
            if (fullUrl) {
              nextAnchorUrls[dir] = fullUrl
              nextAnchors[dir] = await dataUrlToPixelBuffer(fullUrl)
            }
          })
        )
      } else {
        const tiles = await sliceDataUrlToBuffers(res.sheetDataUrl, res.columns, 1)
        res.sheetDirections.forEach((dir, idx) => {
          if (tiles[idx] && freshDirs.includes(dir)) {
            nextAnchors[dir] = tiles[idx]
            nextAnchorUrls[dir] = pixelBufferToDataUrl(tiles[idx])
          }
        })
      }

      const existingAnchorCount = DIRECTIONS_8.filter(
        (d) => Boolean(rawAnchors[d] || bakedAnchorsCache[d])
      ).length
      const willOverwriteExistingAnchors = freshDirs.some((d) =>
        Boolean(rawAnchors[d] || bakedAnchorsCache[d])
      )
      setRawAnchors(nextAnchors)
      setRawAnchorsDataUrl(nextAnchorUrls)
      setBakedAnchorsCache((prev) => {
        const next = { ...prev }
        for (const d of freshDirs) delete next[d]
        return next
      })
      for (const d of freshDirs) bakedWrittenHashRef.current.delete(`anchor:${d}`)
      addCost({
        imageCalls: freshDirs.length,
        textCalls: includesBack ? 1 : 0,
        estimatedUsd: res.estimatedCostUsd,
      })

      savingBinaryRef.current = true
      try {
        const projId = await ensurePersistentProject()
        if (projId) {
          let latest: ProjectManifest | null = null
          // Only pre-archive if the previous turnaround set wasn't indexed yet in activeVersions
          if (
            existingAnchorCount >= 2 &&
            willOverwriteExistingAnchors &&
            freshDirs.length > 1 &&
            !activeManifestRef.current?.activeVersions?.turnaroundBatch
          ) {
            latest = await apiCreateTurnaroundBatchSnapshot(projId, '8 方位转向批次（旧版）')
          }
          await apiSaveProjectTurnaround(projId, res.sheetDataUrl)
          for (const dir of freshDirs) {
            const url = nextAnchorUrls[dir]
            if (url) {
              latest = await apiSaveProjectAnchor(projId, {
                direction: dir,
                imageDataUrl: url,
                label: `${opts?.modeLabel || '批量转向'} · ${dir}`,
              })
            }
          }
          if (res.bible) {
            latest = await apiUpdateProjectMeta(projId, { bible: res.bible })
          }
          // Register the newly generated turnaround batch as a fixed version (`vN`) and point activeVersions to it!
          if (freshDirs.length > 1) {
            latest = await apiCreateTurnaroundBatchSnapshot(
              projId,
              opts?.modeLabel || `8 方位转向 (${Object.keys(nextAnchorUrls).length}向)`
            )
          }
          if (latest) {
            setAnchorChromaMap(latest.assets.anchorChroma || {})
            activeManifestRef.current = latest
            applySavedManifestMeta(latest)
          }
        }
      } finally {
        savingBinaryRef.current = false
      }

      const partialFailedDirs = res.failedDirections || []
      const partialSkippedDirs = res.skippedDirections || []
      const hasPartialMiss =
        Boolean(res.abortedByQuota) || partialFailedDirs.length > 0 || partialSkippedDirs.length > 0

      if (hasPartialMiss) {
        const missingList = [
          ...partialFailedDirs.map((f) => f.direction),
          ...partialSkippedDirs,
        ].join('/')
        notify({
          level: 'warning',
          title: `已保本保存 ${freshDirs.length} 向锚点（${res.abortedByQuota ? '触发配额熔断已停发' : '部分方向失败'}）`,
          detail: `${missingList ? `未完成方向：${missingList}。` : ''}已完成方向均已自动落盘，稍后点击缺失方向单向重刷即可补齐。`,
          durationMs: Date.now() - startedAt,
          costUsd: res.estimatedCostUsd,
          shortcut: 'open_history',
        })
      } else {
        notify({
          level: 'success',
          title: opts?.modeLabel
            ? `${opts.modeLabel}已生成`
            : `两波生成完成（共 ${freshDirs.length} 向）`,
          detail: includesBack
            ? `已先锁定正背 N 外观，再以正面 S + 背面 N 双图生成 ${freshDirs.join('/')}；旧锚点已自动留档。`
            : `已复用当前正面 S 与背面 N 双图更新 ${freshDirs.join('/')}；旧锚点已自动留档。`,
          durationMs: Date.now() - startedAt,
          costUsd: res.estimatedCostUsd,
          shortcut: 'open_history',
        })
      }

      setCalibrations((prev) => {
        const nextAnchors = { ...(prev.anchors || {}) }
        for (const d of freshDirs) delete nextAnchors[d]
        const cleared = { ...prev, anchors: nextAnchors }
        calibrationsRef.current = cleared
        return cleared
      })
      if (autoCalibrateRef.current && freshDirs.length > 0) {
        const calItems: Partial<Record<Direction8, PixelBuffer>> = {}
        for (const d of freshDirs) {
          if (nextAnchors[d]) calItems[d] = nextAnchors[d]
        }
        if (!calibrationsRef.current.anchors.S && (nextAnchors.S || rawMasterBuf)) {
          calItems.S = nextAnchors.S || rawMasterBuf!
        }
        void runAiCalibration({
          scope: 'anchors',
          itemsByDir: calItems,
          overrideManual: true,
          silentIfSkipped: true,
          isAuto: true,
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: `批量生成 ${generatedCount} 向锚点失败`,
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 2B: Regenerate Single Direction Anchor (1:1, auto-attaches approved Back N!) ---
  const handleRegenerateSingleDir = async (dir: Direction8) => {
    if (!rawMasterDataUrl || !bible) return
    setErrorBanner(null)
    setRegeneratingDir(dir)
    const startedAt = Date.now()
    const backRefUrl = dir !== 'S' && dir !== 'N' ? rawAnchorsDataUrl.N : undefined
    try {
      const res = await apiGenerateSingleAnchor({
        masterDataUrl: rawMasterDataUrl,
        backAnchorDataUrl: backRefUrl,
        direction: dir,
        config,
        bible,
        chromaHex,
        models,
      })
      const buf = await dataUrlToPixelBuffer(res.imageDataUrl)
      setRawAnchors((prev) => ({ ...prev, [dir]: buf }))
      setRawAnchorsDataUrl((prev) => ({ ...prev, [dir]: res.imageDataUrl }))
      setBakedAnchorsCache((prev) => {
        const next = { ...prev }
        delete next[dir]
        return next
      })
      bakedWrittenHashRef.current.delete(`anchor:${dir}`)
      if (dir === 'S') {
        setRawMasterBuf(buf)
        setRawMasterDataUrl(res.imageDataUrl)
        setBakedMasterCache(null)
        bakedWrittenHashRef.current.delete('master')
      }
      if (res.bible) {
        setBible(res.bible)
      }
      addCost({
        imageCalls: 1,
        textCalls: res.bible ? 1 : 0,
        estimatedUsd: res.estimatedCostUsd,
      })

      savingBinaryRef.current = true
      try {
        const projId = await ensurePersistentProject()
        if (projId) {
          let latest = await apiSaveProjectAnchor(projId, {
            direction: dir,
            imageDataUrl: res.imageDataUrl,
            label: `单向重刷 · ${dir}`,
          })
          if (dir === 'S') {
            latest = await apiSaveProjectMaster(projId, {
              imageDataUrl: res.imageDataUrl,
              label: '单向重刷南向 S',
            })
          }
          if (res.bible) {
            latest = await apiUpdateProjectMeta(projId, { bible: res.bible })
          }
          setAnchorChromaMap(latest.assets.anchorChroma || {})
          activeManifestRef.current = latest
          applySavedManifestMeta(latest)
        }
      } finally {
        savingBinaryRef.current = false
      }

      notify({
        level: 'success',
        title: `已重刷 ${dir} 方向锚点`,
        detail:
          dir === 'N'
            ? '已同步看图锁定背面外观；现在点击「按当前 S+N 重刷其余各向」或单独重刷 NW/NE 即可全向统一。'
            : backRefUrl
              ? '已结合正面 S + 当前背面 N 双图参考生成，旧版锚点已自动留档。'
              : '旧版锚点已自动留档，可在「留档」随时回滚。',
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
        shortcut: 'open_history',
      })

      setCalibrations((prev) => {
        const nextAnchors = { ...(prev.anchors || {}) }
        delete nextAnchors[dir]
        const cleared = {
          ...prev,
          master: dir === 'S' ? undefined : prev.master,
          anchors: nextAnchors,
        }
        calibrationsRef.current = cleared
        return cleared
      })
      if (autoCalibrateRef.current) {
        void runAiCalibration({
          scope: 'anchors',
          itemsByDir: { [dir]: buf },
          overrideManual: true,
          silentIfSkipped: true,
          isAuto: true,
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: `单向重刷 ${dir} 锚点失败`,
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setRegeneratingDir(null)
    }
  }

  // --- Step 2B-2: Surgical Conversational Edit on a Single Direction Anchor ---
  const handleEditSingleDir = async (
    dir: Direction8,
    instruction: string,
    overlay?: { maskDataUrl?: string | null; markupDataUrl?: string | null }
  ) => {
    const currentUrl = rawAnchorsDataUrl[dir] || (dir === 'S' ? rawMasterDataUrl : undefined)
    if (!currentUrl || !rawMasterDataUrl || !bible || !instruction.trim()) return
    setErrorBanner(null)
    setRegeneratingDir(dir)
    const startedAt = Date.now()
    const backRefUrl = dir !== 'S' && dir !== 'N' ? rawAnchorsDataUrl.N : undefined
    try {
      const res = await apiEditSingleAnchor({
        currentAnchorDataUrl: currentUrl,
        masterDataUrl: rawMasterDataUrl,
        backAnchorDataUrl: backRefUrl,
        direction: dir,
        editInstruction: instruction.trim(),
        config,
        bible,
        chromaHex,
        models,
        maskDataUrl: overlay?.maskDataUrl,
        markupDataUrl: overlay?.markupDataUrl,
      })
      const buf = await dataUrlToPixelBuffer(res.imageDataUrl)
      setRawAnchors((prev) => ({ ...prev, [dir]: buf }))
      setRawAnchorsDataUrl((prev) => ({ ...prev, [dir]: res.imageDataUrl }))
      setBakedAnchorsCache((prev) => {
        const next = { ...prev }
        delete next[dir]
        return next
      })
      bakedWrittenHashRef.current.delete(`anchor:${dir}`)
      if (dir === 'S') {
        setRawMasterBuf(buf)
        setRawMasterDataUrl(res.imageDataUrl)
        setBakedMasterCache(null)
        bakedWrittenHashRef.current.delete('master')
      }
      if (res.bible) {
        setBible(res.bible)
      }
      addCost({
        imageCalls: 1,
        textCalls: res.bible ? 1 : 0,
        estimatedUsd: res.estimatedCostUsd,
      })

      savingBinaryRef.current = true
      try {
        const projId = await ensurePersistentProject()
        if (projId) {
          let latest = await apiSaveProjectAnchor(projId, {
            direction: dir,
            imageDataUrl: res.imageDataUrl,
            label: `局部微调 ${dir}「${instruction.trim().slice(0, 12)}」`,
          })
          if (dir === 'S') {
            latest = await apiSaveProjectMaster(projId, {
              imageDataUrl: res.imageDataUrl,
              label: `微调南向 S「${instruction.trim().slice(0, 12)}」`,
            })
          }
          if (res.bible) {
            latest = await apiUpdateProjectMeta(projId, { bible: res.bible })
          }
          setAnchorChromaMap(latest.assets.anchorChroma || {})
          activeManifestRef.current = latest
          applySavedManifestMeta(latest)
        }
      } finally {
        savingBinaryRef.current = false
      }

      notify({
        level: 'success',
        title: `${dir} 方向锚点微调完成`,
        detail:
          dir === 'N'
            ? `指令「${instruction.trim().slice(0, 22)}」已生效并锁定背面外观；现在重刷 NW/NE 将自动沿用此背面。`
            : `指令「${instruction.trim().slice(0, 22)}」已生效，旧版已自动留档。`,
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd,
        shortcut: 'open_history',
      })

      setCalibrations((prev) => {
        const nextAnchors = { ...(prev.anchors || {}) }
        delete nextAnchors[dir]
        const cleared = {
          ...prev,
          master: dir === 'S' ? undefined : prev.master,
          anchors: nextAnchors,
        }
        calibrationsRef.current = cleared
        return cleared
      })
      if (autoCalibrateRef.current) {
        void runAiCalibration({
          scope: 'anchors',
          itemsByDir: { [dir]: buf },
          overrideManual: true,
          silentIfSkipped: true,
          isAuto: true,
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: `单向微调 ${dir} 锚点失败`,
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setRegeneratingDir(null)
    }
  }

  // --- Step 2C: Import External Turnaround Sheet (Google Flow / Gemini App) ---
  const handleImportExternalTurnaround = async (file: File, cols: 4 | 8) => {
    setErrorBanner(null)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('读取图片失败'))
        reader.readAsDataURL(file)
      })
      setRawTurnaroundSheetUrl(dataUrl)
      const tiles = await sliceDataUrlToBuffers(dataUrl, cols, 1)
      const dirs: Direction8[] =
        cols === 4 ? ['SE', 'E', 'NE', 'N'] : ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW']
      const nextAnchors: Partial<Record<Direction8, PixelBuffer>> = { ...rawAnchors }
      const nextUrls: Partial<Record<Direction8, string>> = { ...rawAnchorsDataUrl }
      dirs.forEach((d, i) => {
        if (tiles[i]) {
          nextAnchors[d] = tiles[i]
          nextUrls[d] = pixelBufferToDataUrl(tiles[i])
        }
      })
      const prevAnchorCount = DIRECTIONS_8.filter(
        (d) => Boolean(rawAnchors[d] || bakedAnchorsCache[d])
      ).length
      setRawAnchors(nextAnchors)
      setRawAnchorsDataUrl(nextUrls)
      setBakedAnchorsCache((prev) => {
        const next = { ...prev }
        for (const d of dirs) delete next[d]
        return next
      })
      for (const d of dirs) bakedWrittenHashRef.current.delete(`anchor:${d}`)
      if (activeProjectIdRef.current) {
        const projId = activeProjectIdRef.current
        let latest: ProjectManifest | null = null
        if (prevAnchorCount >= 2 && !activeManifestRef.current?.activeVersions?.turnaroundBatch) {
          latest = await apiCreateTurnaroundBatchSnapshot(projId, '8 方位转向批次（旧版）')
        }
        await apiSaveProjectTurnaround(projId, dataUrl)
        for (const d of dirs) {
          if (nextUrls[d]) {
            latest = await apiSaveProjectAnchor(projId, {
              direction: d,
              imageDataUrl: nextUrls[d]!,
              label: `外部导入转向 · ${d}`,
            })
          }
        }
        latest = await apiCreateTurnaroundBatchSnapshot(projId, `导入外部 ${cols} 向转向图`)
        if (latest) {
          setAnchorChromaMap(latest.assets.anchorChroma || {})
          activeManifestRef.current = latest
          applySavedManifestMeta(latest)
        }
      }
      notify({
        level: 'success',
        title: `已导入外部 ${cols} 向转向图`,
        detail: `文件「${file.name}」已切片写入对应方位锚点。`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '导入外部转向图失败', detail: msg })
    }
  }

  // --- Step 3: Per-Direction Streaming Parallel Action Generator (All CC0 & Custom Actions) ---
  const handleGenerateDirections = async (targetDirs: Direction8[]) => {
    setErrorBanner(null)
    if (demoMode) {
      if (activeAction !== 'walk') {
        const meta = motionCatalog.find((m) => m.id === activeAction)
        setErrorBanner(
          `当前处于演示模式：切换到右上角「Gemini 实时」模式即可用 3D 骨骼模板生成「${meta?.labelZh || activeAction}」动作。`
        )
        return
      }
      const currentPreset = DEMO_PRESETS.find((p) => p.bible.name === bible?.name) || DEMO_PRESETS[0]
      await loadDemoCharacter(currentPreset.id, config.walkFrameCount, config.spriteSize)
      return
    }
    if (!rawMasterDataUrl || !bible) {
      setErrorBanner('请先完成第 1~2 步的角色定妆与 8 方位锚点。')
      return
    }
    if (targetDirs.length === 0) return

    const action = activeAction
    const activeMeta = motionCatalog.find((m) => m.id === action)
    const actionNameZh =
      activeMeta?.labelZh || (ACTION_LABELS_ZH[action] || action).split(' ')[0]
    const isOmni =
      config.walkEngine !== 'nb3_mocap_strip' &&
      (config.walkFrameCount === 8 || config.walkEngine === 'video_omni' || action !== 'walk')
    const currentRunEngine: CharacterConfig['walkEngine'] = isOmni
      ? 'video_omni'
      : config.walkEngine
    const startedAt = Date.now()
    setBusy(true)
    setBusyLabel(`正在生成「${actionNameZh}」(${targetDirs.join(' / ')})…`)
    setActionDirProgress((prev) => {
      const nextAct = { ...(prev[action] || {}) }
      for (const d of targetDirs) {
        nextAct[d] = { status: 'queued' }
      }
      return { ...prev, [action]: nextAct }
    })

    // Ensure any pre-existing un-indexed batch is registered ONCE before overwriting multiple dirs / switching engine;
    // then AFTER this generation finishes, register the newly generated batch as fixed version `vN`!
    const manifestActionMapBefore = activeManifestRef.current?.assets.actions?.[action] || {}
    const existingActionDirsBefore = DIRECTIONS_8.filter(
      (d) =>
        Boolean(rawActionFrames[action]?.[d]?.length) ||
        Boolean(bakedActionsCache[action]?.[d]?.frames?.length) ||
        Boolean(manifestActionMapBefore[d])
    )
    const willOverwriteExisting = targetDirs.some((d) => existingActionDirsBefore.includes(d))
    const engineSwitched = targetDirs.some((d) => {
      const prevEngine = manifestActionMapBefore[d]?.walkEngine
      return Boolean(prevEngine && prevEngine !== currentRunEngine)
    })
    if (
      activeProjectIdRef.current &&
      existingActionDirsBefore.length >= 2 &&
      willOverwriteExisting &&
      (targetDirs.length > 1 || engineSwitched) &&
      !activeManifestRef.current?.activeVersions?.actionBatches?.[action]
    ) {
      try {
        const prevEngines = new Set(
          existingActionDirsBefore
            .map((d) => manifestActionMapBefore[d]?.walkEngine)
            .filter(Boolean)
        )
        const prevEngineTag =
          prevEngines.size === 1
            ? prevEngines.has('nb3_mocap_strip')
              ? 'NB3 动捕'
              : prevEngines.has('keyframe_image')
                ? 'AI 静图'
                : 'AI 视频'
            : '混合引擎'
        const batchSnapManifest = await apiCreateActionBatchSnapshot(
          activeProjectIdRef.current,
          action,
          `${actionNameZh} · ${prevEngineTag} (${existingActionDirsBefore.length}向)`
        )
        activeManifestRef.current = batchSnapManifest
        applySavedManifestMeta(batchSnapManifest)
      } catch {
        // Non-fatal
      }
    }

    const succeededDirs: Direction8[] = []
    const succeededFramesByDir: Partial<Record<Direction8, PixelBuffer[]>> = {}
    const guardRetriedDirs: Direction8[] = []
    let batchCostUsd = 0
    const errors: { dir: Direction8; msg: string }[] = []
    let fallbackNotice: string | null = null

    const isCombatUnified =
      isOmni &&
      isCombatVfxAction(action, activeMeta) &&
      (config.actionChoreographies?.[action]?.vfxMode || 'unified_baked_vfx') === 'unified_baked_vfx'
    const currentChoreo = config.actionChoreographies?.[action]
    const existingActionFrames = rawActionFrames[action] || {}

    // Determine the single approved Hero Direction & Peak Frame used to lock cross-direction VFX & choreography
    let resolvedHeroDir: Direction8 | null = null
    let resolvedHeroPeakDataUrl: string | null = null
    let stage1HeroDir: Direction8 | null = null

    if (isCombatUnified) {
      const preferredHero: Direction8 =
        currentChoreo?.heroDirection &&
        (existingActionFrames[currentChoreo.heroDirection]?.length ||
          targetDirs.includes(currentChoreo.heroDirection))
          ? currentChoreo.heroDirection
          : existingActionFrames.E?.length || targetDirs.includes('E')
            ? 'E'
            : (DIRECTIONS_8.find((d) => (existingActionFrames[d]?.length ?? 0) > 0) ??
              targetDirs[0])

      const heroBeingRegenerated = targetDirs.includes(preferredHero)
      const existingHeroFrames = existingActionFrames[preferredHero]

      if (!heroBeingRegenerated && existingHeroFrames && existingHeroFrames.length > 0) {
        resolvedHeroDir = preferredHero
        const manualIdx = currentChoreo?.heroPeakFrameIndex
        const peakIdx =
          typeof manualIdx === 'number' && manualIdx >= 0 && manualIdx < existingHeroFrames.length
            ? manualIdx
            : pickActionPeakFrameIndexFromBuffers(existingHeroFrames, chromaHex)
        resolvedHeroPeakDataUrl = pixelBufferToDataUrl(existingHeroFrames[peakIdx])
      } else if (heroBeingRegenerated && targetDirs.length > 1) {
        // Two-stage automatic orchestration: generate hero direction FIRST to establish the unified peak VFX template,
        // then fan out all remaining directions concurrently using that exact single peak frame!
        stage1HeroDir = preferredHero
      }
    }

    const runDirectionTask = async (
      dir: Direction8,
      heroFrameUrl: string | null,
      heroDir: Direction8 | null
    ) => {
      setActionDirProgress((prev) => ({
        ...prev,
        [action]: {
          ...(prev[action] || {}),
          [dir]: {
            status: 'running',
            label: isOmni
              ? heroFrameUrl && heroDir && heroDir !== dir
                ? `Omni 按 ${heroDir} 样板生成${activeMeta?.labelZh || action}...`
                : `Omni 生成${activeMeta?.labelZh || action}视频...`
              : '生成行走帧...',
          },
        },
      }))

      try {
        const referenceAnchors: Partial<Record<Direction8, string>> = {}
        if (rawAnchorsDataUrl.S || rawMasterDataUrl) {
          referenceAnchors.S = rawAnchorsDataUrl.S || rawMasterDataUrl
        }
        if (rawAnchorsDataUrl.E) referenceAnchors.E = rawAnchorsDataUrl.E
        if (rawAnchorsDataUrl.N) referenceAnchors.N = rawAnchorsDataUrl.N

        const res = await apiGenerateWalkStrip({
          masterDataUrl: rawMasterDataUrl,
          anchorDataUrl: rawAnchorsDataUrl[dir] || rawMasterDataUrl,
          referenceAnchors,
          heroAttackFrameDataUrl: heroFrameUrl && heroDir !== dir ? heroFrameUrl : null,
          heroAttackDirection: heroFrameUrl && heroDir !== dir ? heroDir : null,
          direction: dir,
          actionType: action,
          config,
          bible,
          chromaHex,
          models,
        })

        if (res.motionTemplateFallbackNote) {
          fallbackNotice = res.motionTemplateFallbackNote
        }
        if (res.firstFrameGuardRetried) {
          guardRetriedDirs.push(dir)
        }

        const tiles = await sliceDataUrlToBuffers(res.stripDataUrl, res.cols, res.rows)
        const slicedFrames = tiles.slice(0, res.frameCount)
        succeededFramesByDir[dir] = slicedFrames
        setRawActionFrames((prev) => ({
          ...prev,
          [action]: { ...(prev[action] || {}), [dir]: slicedFrames },
        }))
        setBakedActionsCache((prev) => {
          const nextAct = { ...(prev[action] || {}) }
          delete nextAct[dir]
          const next = { ...prev, [action]: nextAct }
          bakedActionsCacheRef.current = next
          return next
        })
        bakedWrittenHashRef.current.delete(`action:${action}:${dir}`)
        setPersistedOverrideKeysMap((prev) => {
          const nextAct = { ...(prev[action] || {}) }
          delete nextAct[dir]
          return { ...prev, [action]: nextAct }
        })
        setActionManualOverrides((prev) => {
          const nextAct = { ...(prev[action] || {}) }
          delete nextAct[dir]
          return { ...prev, [action]: nextAct }
        })

        if (res.videoDataUrl) {
          const cm = res.cycleMeta
          setActionCachedVideos((prev) => ({
            ...prev,
            [action]: {
              ...(prev[action] || {}),
              [dir]: {
                videoUrl: res.videoDataUrl!,
                startNorm: cm && cm.decodedFrames > 0 ? cm.startIdx / cm.decodedFrames : 0.12,
                periodNorm: cm && cm.decodedFrames > 0 ? cm.period / cm.decodedFrames : 0.48,
              },
            },
          }))
          if (typeof cm?.maxSilhouetteDrift === 'number') {
            setActionCycleDrift((prev) => ({
              ...prev,
              [action]: { ...(prev[action] || {}), [dir]: cm.maxSilhouetteDrift },
            }))
          }
        }

        succeededDirs.push(dir)
        batchCostUsd += res.estimatedCostUsd
        setActionDirProgress((prev) => ({
          ...prev,
          [action]: { ...(prev[action] || {}), [dir]: { status: 'done' } },
        }))
        addCost(
          isOmni
            ? { videoCalls: 1, estimatedUsd: res.estimatedCostUsd }
            : { imageCalls: 1, estimatedUsd: res.estimatedCostUsd }
        )

        // Auto-save generated action strip + raw Omni MP4 into projects/<id>/actions/ (with rollback history!)
        const projId = await ensurePersistentProject()
        if (projId) {
          const cm = res.cycleMeta
          const updated = await apiSaveProjectActionDir(projId, {
            actionType: action,
            direction: dir,
            stripDataUrl: res.stripDataUrl,
            cols: res.cols,
            rows: res.rows,
            frameCount: res.frameCount,
            videoDataUrl: res.videoDataUrl,
            startNorm: cm && cm.decodedFrames > 0 ? cm.startIdx / cm.decodedFrames : 0.12,
            periodNorm: cm && cm.decodedFrames > 0 ? cm.period / cm.decodedFrames : 0.48,
            walkEngine: currentRunEngine,
            videoResolution: isOmni ? config.videoResolution || '720p' : undefined,
            label: `${activeMeta?.labelZh || action} · ${dir} (${currentRunEngine === 'nb3_mocap_strip' ? 'NB3 动捕' : currentRunEngine === 'keyframe_image' ? 'AI 静图' : 'AI 视频'})`,
          })
          const detectedChroma = updated.assets.actions?.[action]?.[dir]?.chromaHex
          if (detectedChroma) {
            setActionChromaMap((prev) => ({
              ...prev,
              [action]: { ...(prev[action] || {}), [dir]: detectedChroma },
            }))
          }
          activeManifestRef.current = updated
          applySavedManifestMeta(updated)
        }
        return slicedFrames
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        errors.push({ dir, msg })
        setActionDirProgress((prev) => ({
          ...prev,
          [action]: { ...(prev[action] || {}), [dir]: { status: 'error', error: msg } },
        }))
        return null
      }
    }

    try {
      let remainingQueue = [...targetDirs]

      // Stage 1 (when generating multi-dir unified combat action including its hero dir):
      // run the hero direction first so all remaining directions inherit its exact single peak frame!
      if (stage1HeroDir) {
        setBusyLabel(`第 1/2 步：先生成「${actionNameZh}」主方向样板 (${stage1HeroDir})…`)
        const heroFrames = await runDirectionTask(stage1HeroDir, null, null)
        remainingQueue = targetDirs.filter((d) => d !== stage1HeroDir)
        if (heroFrames && heroFrames.length > 0) {
          const peakIdx = pickActionPeakFrameIndexFromBuffers(heroFrames, chromaHex)
          resolvedHeroDir = stage1HeroDir
          resolvedHeroPeakDataUrl = pixelBufferToDataUrl(heroFrames[peakIdx])
          setConfig((prev) => ({
            ...prev,
            actionChoreographies: {
              ...(prev.actionChoreographies || {}),
              [action]: {
                vfxMode: prev.actionChoreographies?.[action]?.vfxMode || 'unified_baked_vfx',
                vfxPrompt: prev.actionChoreographies?.[action]?.vfxPrompt,
                heroDirection: stage1HeroDir,
                heroPeakFrameIndex: peakIdx,
              },
            },
          }))
        }
        if (remainingQueue.length > 0) {
          setBusyLabel(
            `第 2/2 步：按 ${resolvedHeroDir || stage1HeroDir} 样板并行生成其余 ${remainingQueue.length} 向 (${remainingQueue.join(' / ')})…`
          )
        }
      }

      // Stage 2 (or direct single-stage batch when hero already locked / non-combat action)
      const queue = [...remainingQueue]
      const concurrency = Math.min(3, queue.length)
      const workers = Array.from({ length: concurrency }, async () => {
        while (queue.length > 0) {
          const dir = queue.shift()
          if (!dir) break
          await runDirectionTask(dir, resolvedHeroPeakDataUrl, resolvedHeroDir)
        }
      })

      await Promise.all(workers)

      // Register the newly generated multi-dir batch (or engine-switched Take) as a fixed version `vN` and point activeVersions to it!
      if (
        activeProjectIdRef.current &&
        succeededDirs.length > 0 &&
        (succeededDirs.length >= 2 || engineSwitched)
      ) {
        try {
          const newEngineTag =
            currentRunEngine === 'nb3_mocap_strip'
              ? 'NB3 动捕'
              : currentRunEngine === 'keyframe_image'
                ? 'AI 静图'
                : 'AI 视频'
          const totalAfterDirs = DIRECTIONS_8.filter(
            (d) =>
              succeededDirs.includes(d) ||
              Boolean(activeManifestRef.current?.assets.actions?.[action]?.[d])
          ).length
          const newBatchManifest = await apiCreateActionBatchSnapshot(
            activeProjectIdRef.current,
            action,
            `${actionNameZh} · ${newEngineTag} (${totalAfterDirs}向)`
          )
          activeManifestRef.current = newBatchManifest
          applySavedManifestMeta(newBatchManifest)
        } catch {
          // Non-fatal
        }
      }

      // If user ran single-direction trial on the hero dir (e.g. 'E'), auto-lock its fresh peak frame for next 7 dirs
      if (
        isCombatUnified &&
        !stage1HeroDir &&
        targetDirs.length === 1 &&
        succeededFramesByDir[targetDirs[0]]?.length
      ) {
        const trialDir = targetDirs[0]
        const trialFrames = succeededFramesByDir[trialDir]!
        const isCurrentHero =
          !currentChoreo?.heroDirection ||
          currentChoreo.heroDirection === trialDir ||
          !(existingActionFrames[currentChoreo.heroDirection]?.length)
        if (isCurrentHero) {
          const peakIdx = pickActionPeakFrameIndexFromBuffers(trialFrames, chromaHex)
          setConfig((prev) => ({
            ...prev,
            actionChoreographies: {
              ...(prev.actionChoreographies || {}),
              [action]: {
                vfxMode: prev.actionChoreographies?.[action]?.vfxMode || 'unified_baked_vfx',
                vfxPrompt: prev.actionChoreographies?.[action]?.vfxPrompt,
                heroDirection: trialDir,
                heroPeakFrameIndex: peakIdx,
              },
            },
          }))
        }
      }

      const durationMs = Date.now() - startedAt
      const guardSuffix =
        guardRetriedDirs.length > 0
          ? `（首帧防跑偏自检已自动纠偏 ${guardRetriedDirs.join('/')}）`
          : ''
      if (errors.length > 0 && succeededDirs.length === 0) {
        const detail = errors.map((e) => `${e.dir}: ${e.msg}`).join('；')
        setErrorBanner(`「${actionNameZh}」生成失败：${detail}`)
        notify({
          level: 'error',
          title: `「${actionNameZh}」生成失败（${errors.length} 向）`,
          detail,
          durationMs,
        })
      } else if (errors.length > 0) {
        const detail = `已成功 ${succeededDirs.join('/')}${guardSuffix}；失败：${errors.map((e) => `${e.dir}(${e.msg})`).join('；')}，可在顶部进度条或对应行一键重试。`
        setErrorBanner(detail)
        notify({
          level: 'warning',
          title: `「${actionNameZh}」部分完成（${succeededDirs.length}/${targetDirs.length}）`,
          detail,
          durationMs,
          costUsd: batchCostUsd,
          shortcut: 'open_history',
        })
      } else {
        if (fallbackNotice) {
          setErrorBanner(fallbackNotice)
        }
        notify({
          level: fallbackNotice ? 'warning' : 'success',
          title: `「${actionNameZh}」已生成 ${succeededDirs.length} 个方向`,
          detail: fallbackNotice
            ? `方向 ${succeededDirs.join(' / ')} 已保存${guardSuffix}。降级提示：${fallbackNotice}`
            : `方向 ${succeededDirs.join(' / ')} 已自动保存${guardSuffix}，被替换的旧序列已留档。`,
          durationMs,
          costUsd: batchCostUsd,
          shortcut: 'open_history',
        })
      }

      if (succeededDirs.length > 0) {
        setCalibrations((prev) => {
          const actCopy = { ...(prev.actions[action] || {}) }
          for (const d of succeededDirs) delete actCopy[d]
          const cleared = { ...prev, actions: { ...prev.actions, [action]: actCopy } }
          calibrationsRef.current = cleared
          return cleared
        })
        if (autoCalibrateRef.current) {
          const calItems: Partial<Record<Direction8, PixelBuffer>> = {}
          for (const d of succeededDirs) {
            const frames = succeededFramesByDir[d]
            if (!frames || frames.length === 0) continue
            const baseIdx = pickCalibrationBaselineFrameIndex(frames)
            if (frames[baseIdx]) calItems[d] = frames[baseIdx]
          }
          void runAiCalibration({
            scope: 'action',
            actionType: action,
            itemsByDir: calItems,
            overrideManual: true,
            silentIfSkipped: true,
            isAuto: true,
          })
        }
      }
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  // --- Step 1B: Master Concept Entry Gate Audit (Single-Source Rules + Dark-Slate Halo Check) ---
  useEffect(() => {
    setMasterEntryAudit(null)
  }, [rawMasterDataUrl])

  const handleAuditMasterEntry = useCallback(async () => {
    if (!rawMasterDataUrl) return
    setMasterAuditBusy(true)
    setErrorBanner(null)
    const startedAt = Date.now()
    try {
      const res = await apiAuditMasterEntry({
        masterImageDataUrl: rawMasterDataUrl,
        bible,
        models,
        skipVisionAudit: demoMode,
      })
      setMasterEntryAudit(res.report)
      if (res.estimatedCostUsd > 0) {
        addCost({ textCalls: 1, estimatedUsd: res.estimatedCostUsd })
      }
      notify({
        level: res.report.strictPass ? 'success' : 'warning',
        title: res.report.strictPass
          ? `正面定妆入口体检通过（画质 ${res.report.artQualityScore} 分）`
          : `正面定妆入口体检发现 ${res.report.issues.length} 项待修`,
        detail: res.report.summary,
        durationMs: Date.now() - startedAt,
        costUsd: res.estimatedCostUsd || undefined,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: '正面定妆入口体检失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setMasterAuditBusy(false)
    }
  }, [rawMasterDataUrl, bible, models, demoMode, addCost, notify])

  // --- Step 3C: Run Gemini 4 Vision QA on Active 8-Dir Sheet ---
  const handleRunQA = async () => {
    if (!bible) return
    setQaBusy(true)
    setErrorBanner(null)
    const startedAt = Date.now()
    try {
      const qaMasterSheet = composeSpriteSheet(
        DIRECTIONS_8.map((d) => activeProcessed.framesByDir[d])
      )
      const sheetDataUrl = pixelBufferToDataUrl(qaMasterSheet)
      const report = await apiEvaluateQA({ sheetDataUrl, bible, models })
      setQaReport(report)
      if (activeProjectIdRef.current) {
        void apiUpdateProjectMeta(activeProjectIdRef.current, { lastQaReport: report }).catch(
          () => {}
        )
      }
      addCost({ textCalls: 1, estimatedUsd: 0.002 })
      notify({
        level: 'success',
        title: `AI 视觉质检完成（综合 ${report.overallScore} 分）`,
        detail: report.suggestion || '已在右侧面板展示各维度评分与建议。',
        durationMs: Date.now() - startedAt,
        costUsd: 0.002,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({
        level: 'error',
        title: 'AI 视觉质检失败',
        detail: msg,
        durationMs: Date.now() - startedAt,
      })
    } finally {
      setQaBusy(false)
    }
  }

  // --- Frame Touch-Up Handlers ---
  const handleApplyFrameEdit = (
    dir: Direction8,
    frameIdx: number,
    buf: PixelBuffer,
    offset: FrameOffset
  ) => {
    bakedWrittenHashRef.current.delete(`action:${activeAction}:${dir}`)
    setPersistedOverrideKeysMap((prev) => {
      const nextAct = { ...(prev[activeAction] || {}) }
      delete nextAct[dir]
      return { ...prev, [activeAction]: nextAct }
    })
    setActionManualOverrides((prev) => ({
      ...prev,
      [activeAction]: {
        ...(prev[activeAction] || {}),
        [dir]: { ...((prev[activeAction] || {})[dir] || {}), [frameIdx]: buf },
      },
    }))
    setActionOffsets((prev) => {
      const actPrev = prev[activeAction] || {}
      const existing = actPrev[dir]
        ? [...actPrev[dir]!]
        : Array.from({ length: config.walkFrameCount }, () => ({ dx: 0, dy: 0 }))
      existing[frameIdx] = offset
      return { ...prev, [activeAction]: { ...actPrev, [dir]: existing } }
    })
    if (activeProjectIdRef.current) {
      void apiSaveProjectOverride(activeProjectIdRef.current, {
        actionType: activeAction,
        direction: dir,
        frameIdx,
        imageDataUrl: pixelBufferToDataUrl(buf),
      })
        .then(applySavedManifestMeta)
        .catch(() => setSaveState('error'))
    }
  }

  const handleResetFrameEdit = (dir: Direction8, frameIdx: number) => {
    bakedWrittenHashRef.current.delete(`action:${activeAction}:${dir}`)
    setPersistedOverrideKeysMap((prev) => {
      const nextAct = { ...(prev[activeAction] || {}) }
      delete nextAct[dir]
      return { ...prev, [activeAction]: nextAct }
    })
    setActionManualOverrides((prev) => {
      const actPrev = prev[activeAction] || {}
      const copy = { ...(actPrev[dir] || {}) }
      delete copy[frameIdx]
      return { ...prev, [activeAction]: { ...actPrev, [dir]: copy } }
    })
    setActionOffsets((prev) => {
      const actPrev = prev[activeAction] || {}
      if (!actPrev[dir]) return prev
      const arr = [...actPrev[dir]!]
      arr[frameIdx] = { dx: 0, dy: 0 }
      return { ...prev, [activeAction]: { ...actPrev, [dir]: arr } }
    })
    if (activeProjectIdRef.current) {
      void apiSaveProjectOverride(activeProjectIdRef.current, {
        actionType: activeAction,
        direction: dir,
        frameIdx,
        imageDataUrl: null,
      })
        .then(applySavedManifestMeta)
        .catch(() => setSaveState('error'))
    }
  }

  // --- Import Local MP4 (Veo / Kling / Seedance / Flow) & Zero-Cost Video Trimmer ---
  const handleImportVideoForDirection = (dir: Direction8, file: File) => {
    setErrorBanner(null)
    const objUrl = URL.createObjectURL(file)
    setActionCachedVideos((prev) => ({
      ...prev,
      [activeAction]: {
        ...(prev[activeAction] || {}),
        [dir]: { videoUrl: objUrl, startNorm: 0.1, periodNorm: 0.5 },
      },
    }))
    notify({
      level: 'info',
      title: `已载入 ${dir} 方向本地视频`,
      detail: `文件「${file.name}」已就绪，点击该方向行的剪刀按钮即可零费用重新抽帧。`,
    })
  }

  const handleApplyVideoTrim = (
    dir: Direction8,
    rawFrames: PixelBuffer[],
    frameCount: number,
    windowMeta: { startNorm: number; periodNorm: number }
  ) => {
    const safeCount = Math.max(2, Math.min(16, Math.round(frameCount || rawFrames.length)))
    setRawActionFrames((prev) => ({
      ...prev,
      [activeAction]: { ...(prev[activeAction] || {}), [dir]: rawFrames },
    }))
    setBakedActionsCache((prev) => {
      const nextAct = { ...(prev[activeAction] || {}) }
      delete nextAct[dir]
      const next = { ...prev, [activeAction]: nextAct }
      bakedActionsCacheRef.current = next
      return next
    })
    bakedWrittenHashRef.current.delete(`action:${activeAction}:${dir}`)
    setPersistedOverrideKeysMap((prev) => {
      const nextAct = { ...(prev[activeAction] || {}) }
      delete nextAct[dir]
      return { ...prev, [activeAction]: nextAct }
    })
    setActionManualOverrides((prev) => {
      const nextAct = { ...(prev[activeAction] || {}) }
      delete nextAct[dir]
      return { ...prev, [activeAction]: nextAct }
    })
    setCalibrations((prev) => {
      const actCopy = { ...(prev.actions[activeAction] || {}) }
      delete actCopy[dir]
      const cleared = { ...prev, actions: { ...prev.actions, [activeAction]: actCopy } }
      calibrationsRef.current = cleared
      return cleared
    })
    setActionCachedVideos((prev) => {
      const actPrev = prev[activeAction] || {}
      const existing = actPrev[dir]
      if (!existing) return prev
      return {
        ...prev,
        [activeAction]: {
          ...actPrev,
          [dir]: {
            ...existing,
            startNorm: windowMeta.startNorm,
            periodNorm: windowMeta.periodNorm,
          },
        },
      }
    })
    if (safeCount === 4 || safeCount === 6 || safeCount === 8) {
      setActionCustomFrameCounts((prev) => {
        const next = { ...prev }
        delete next[activeAction]
        return next
      })
      if (safeCount !== config.walkFrameCount) {
        setConfig((c) => ({ ...c, walkFrameCount: safeCount }))
        setActionFps((prev) => ({
          ...prev,
          [activeAction]: activeAction === 'run' ? 14 : safeCount >= 8 ? 10 : 8,
        }))
      }
    } else {
      setActionCustomFrameCounts((prev) => ({ ...prev, [activeAction]: safeCount }))
    }
    setActionDirProgress((prev) => ({
      ...prev,
      [activeAction]: { ...(prev[activeAction] || {}), [dir]: { status: 'done' } },
    }))
    if (activeProjectIdRef.current && rawFrames.length > 0) {
      const stripDataUrl = pixelBufferToDataUrl(composeSpriteSheet([rawFrames]))
      void apiSaveProjectActionDir(activeProjectIdRef.current, {
        actionType: activeAction,
        direction: dir,
        stripDataUrl,
        cols: rawFrames.length,
        rows: 1,
        frameCount: rawFrames.length,
        startNorm: windowMeta.startNorm,
        periodNorm: windowMeta.periodNorm,
        label: `视频重抽帧 · ${dir} (${rawFrames.length}帧)`,
      })
        .then((updated) => {
          const detectedChroma = updated.assets.actions?.[activeAction]?.[dir]?.chromaHex
          if (detectedChroma) {
            setActionChromaMap((prev) => ({
              ...prev,
              [activeAction]: { ...(prev[activeAction] || {}), [dir]: detectedChroma },
            }))
          }
          activeManifestRef.current = updated
          applySavedManifestMeta(updated)
          notify({
            level: 'success',
            title: `已应用 ${dir} 方向视频重剪（${rawFrames.length} 帧）`,
            detail: '新序列已保存，旧版已自动留档。',
            shortcut: 'open_history',
          })
        })
        .catch(() => {
          setSaveState('error')
          notify({ level: 'error', title: `保存 ${dir} 方向视频重剪结果失败` })
        })
    } else {
      notify({
        level: 'success',
        title: `已应用 ${dir} 方向视频重剪（${rawFrames.length} 帧）`,
      })
    }
  }

  // --- Style Lab Handlers (Global Independent Style Lab with Inheritance & Live Sync) ---
  const refreshStylePacks = async (): Promise<StylePackSummary[]> => {
    try {
      const list = await apiListStylePacks()
      setStylePacks(list)
      return list
    } catch {
      return []
    }
  }

  /**
   * Whenever ANY StylePack is updated/refined/detached in Style Lab, check if the active
   * Game Project's StylePack (or one of its ancestors!) was affected. If so, reload the
   * resolved effective StylePack and re-clamp `processConfig` immediately (preserving raw assets).
   */
  const syncStylePackChangeToActiveGame = async (mutatedPackId: string) => {
    if (!activeGame) return
    const affected =
      activeGame.stylePackId === mutatedPackId ||
      Boolean(activeGameStylePack?.ancestorChain?.some((a) => a.id === mutatedPackId))
    if (!affected) return
    const reloaded = await apiLoadStylePack(activeGame.stylePackId).catch(() => null)
    if (!reloaded) return
    setActiveGameStylePack(reloaded)
    setBoundStylePack(reloaded)
    const nextCaps = normalizeStyleCapabilities(
      reloaded.fusion.artRoute,
      reloaded.capabilities,
      reloaded.techSpecs.defaultSpriteSize
    )
    setConfig((prev) => ({
      ...prev,
      stylePackId: reloaded.id,
      style: stylePackToLegacyCharacterStyle(reloaded),
      perspective: reloaded.techSpecs.perspective,
      sourceRenderMode: reloaded.techSpecs.sourceRenderMode,
      spriteSize: nextCaps.allowedSpriteSizes.includes(prev.spriteSize)
        ? prev.spriteSize
        : reloaded.techSpecs.defaultSpriteSize,
    }))
    setProcessConfig((prev) =>
      clampProcessConfigToCapabilities(prev, nextCaps, reloaded.techSpecs.defaultSpriteSize)
    )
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
      addCost({ textCalls: 1, estimatedUsd: res.estimatedCostUsd })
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
      addCost({ textCalls: 1, estimatedUsd: res.estimatedCostUsd })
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
      addCost({
        imageCalls: res.generatedSlots.length,
        textCalls: res.audit ? 1 : 0,
        estimatedUsd: res.estimatedCostUsd,
      })
      const failedSlots = res.failedSlots || []
      const skippedSlots = res.skippedSlots || []
      const hasPartialBenchmark =
        Boolean(res.abortedByQuota) || failedSlots.length > 0 || skippedSlots.length > 0
      if (hasPartialBenchmark) {
        const missed = [
          ...failedSlots.map((f) => f.labelZh),
          ...skippedSlots,
        ].join('、')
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

  const applyStylePackToCharacterState = (pack: StylePack) => {
    const isHd2d = pack.techSpecs.sourceRenderMode === 'hd_2d_art'
    setConfig((prev) => ({
      ...prev,
      stylePackId: pack.id,
      style: stylePackToLegacyCharacterStyle(pack),
      perspective: pack.techSpecs.perspective,
      sourceRenderMode: pack.techSpecs.sourceRenderMode,
      spriteSize: pack.techSpecs.defaultSpriteSize,
      videoResolution: isHd2d ? '720p' : prev.videoResolution,
    }))
    setProcessConfig((p) =>
      isHd2d
        ? {
            ...p,
            outputMode: 'hd_smooth',
            quantizeToGrid: false,
            lockGlobalPalette: false,
            addOutline: false,
            targetSize: pack.techSpecs.defaultSpriteSize,
            footMarginPx: 4,
          }
        : {
            ...p,
            outputMode: 'pixel',
            quantizeToGrid: true,
            lockGlobalPalette: true,
            targetSize: pack.techSpecs.defaultSpriteSize,
            footMarginPx: 2,
          }
    )
    setBoundStylePack(pack)
  }

  const handleBindStylePackToCharacter = async (stylePackId: string | null) => {
    if (!stylePackId) {
      setConfig((prev) => ({ ...prev, stylePackId: null }))
      setBoundStylePack(null)
      return
    }
    try {
      const loaded = activeStylePack.id === stylePackId ? activeStylePack : await apiLoadStylePack(stylePackId)
      applyStylePackToCharacterState(loaded)
      notify({
        level: 'info',
        title: `已挂载游戏风格包「${loaded.name}」`,
        detail: '画法、视角与比例尺已自动统一，填写本角色描述与配色倾向即可生成。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      notify({ level: 'error', title: '挂载风格包失败', detail: msg })
    }
  }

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

  const handleExtractStyleFromCurrentMaster = () => {
    if (!rawMasterDataUrl) return
    const draft = createDraftStylePack(`${activeProjectName || '游戏'}画风基准`)
    setActiveStylePack(draft)
    setActiveStyleStep('configure')
    setActiveModule('style')
    void handleExtractStyle({
      projectId: activeProjectId || undefined,
      referenceImages: activeProjectId ? undefined : [rawMasterDataUrl],
      preferredArtRoute: config.sourceRenderMode === 'hd_2d_art' ? 'hd_2d' : 'pixel',
      basePackOverride: draft,
    })
  }

  // --- Phase 2: Modular Character Workshop Handlers ---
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
      // keep existing state cleanly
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
      const res = await apiGenerateModularBody({
        ...params,
        fallbackStyle: config.style,
        fallbackPerspective: config.perspective,
      })
      addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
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
      const res = await apiGenerateModularPart({
        ...params,
        fallbackStyle: config.style,
        fallbackPerspective: config.perspective,
      })
      addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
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
      addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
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
        fallbackStyle: config.style,
        fallbackPerspective: config.perspective,
        models: { ...models, imageSize: params.imageSize },
      })
      addCost({ imageCalls: 1, textCalls: 2, estimatedUsd: res.estimatedCostUsd })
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

  const handleSendComposedToCharacter = async (params: {
    mode: 'new' | 'update_existing'
    targetProjectId?: string | null
    characterName: string
    stylePackId: string | null
    result: ModularComposeResult
  }) => {
    setErrorBanner(null)
    setBusy(true)
    setBusyLabel('正在将融合定妆图与穿戴配方写入角色工坊…')
    try {
      const pack = params.stylePackId
        ? await apiLoadStylePack(params.stylePackId).catch(() => null)
        : null

      if (params.mode === 'update_existing' && params.targetProjectId) {
        const existing = await apiLoadProject(params.targetProjectId)
        const nextCfg: CharacterConfig = {
          ...existing.config,
          stylePackId: pack ? pack.id : existing.config.stylePackId,
          modularRecipe: params.result.recipe,
        }
        await apiUpdateProjectMeta(existing.id, {
          name: params.characterName || existing.name,
          config: nextCfg,
          bible: params.result.bible,
          chromaHex: params.result.chromaHex,
          masterInteractionId: params.result.interactionId,
        })
        const updated = await apiSaveProjectMaster(existing.id, {
          imageDataUrl: params.result.imageDataUrl,
          label: '模块化二次融合更新前留档',
        })
        if (params.result.composite?.id) {
          void apiUpdateModularComposite(params.result.composite.id, {
            linkedProjectId: existing.id,
          })
            .then(() => refreshModularAssets())
            .catch(() => {})
        }
        await hydrateProjectFromManifest(updated)
        void refreshSavedProjects()
        setActiveModule('character')
        setActiveStep('concept')
        notify({
          level: 'success',
          title: `已更新角色「${updated.name}」的融合定妆图`,
          detail: '旧版定妆已自动留档，现在可直接刷新 8 向锚点与动画。',
          shortcut: 'open_history',
        })
        return
      }

      const isPixel = pack ? pack.fusion.artRoute === 'pixel' : config.sourceRenderMode !== 'hd_2d_art'
      const nextSpriteSize = pack ? pack.techSpecs.defaultSpriteSize : 256
      const sourceBody = modularBodies.find((b) => b.id === params.result.recipe.baseBodyId)
      const nextConfig: CharacterConfig = {
        ...DEFAULT_CONFIG,
        prompt: params.result.bible.silhouetteSummary || params.characterName,
        style: pack ? stylePackToLegacyCharacterStyle(pack) : 'anime_cel',
        perspective: pack ? pack.techSpecs.perspective : 'topdown_34',
        spriteSize: nextSpriteSize,
        directionMode: 'full_8',
        sourceRenderMode: pack ? pack.techSpecs.sourceRenderMode : 'hd_2d_art',
        stylePackId: pack?.id ?? null,
        modularRecipe: params.result.recipe,
        scaleClass: sourceBody?.scaleClass || 'standard',
        heightScale: sourceBody?.heightScale ?? 1.0,
      }
      const nextProcess: PixelProcessConfig = {
        ...DEFAULT_PROCESS_CONFIG,
        outputMode: isPixel ? 'pixel' : 'hd_smooth',
        quantizeToGrid: isPixel,
        lockGlobalPalette: isPixel,
        targetSize: nextSpriteSize,
        alignFeetBaseline: true,
        footMarginPx: isPixel ? 2 : 0,
        addOutline: false,
      }
      const created = await apiCreateProject({
        name: params.characterName || params.result.bible.name || '模块化组合角色',
        config: nextConfig,
        bible: params.result.bible,
        chromaHex: params.result.chromaHex,
        masterInteractionId: params.result.interactionId,
        processConfig: nextProcess,
        pinnedActions: [...CORE_STUDIO_ACTIONS],
        actionFps: { ...CORE_STUDIO_ACTION_FPS },
      })
      const withMaster = await apiSaveProjectMaster(created.id, {
        imageDataUrl: params.result.imageDataUrl,
        skipHistory: true,
      })
      if (params.result.composite?.id) {
        void apiUpdateModularComposite(params.result.composite.id, {
          linkedProjectId: created.id,
        })
          .then(() => refreshModularAssets())
          .catch(() => {})
      }
      await hydrateProjectFromManifest(withMaster)
      void refreshSavedProjects()
      setActiveModule('character')
      setActiveStep('concept')
      notify({
        level: 'success',
        title: `已创建模块化角色「${withMaster.name}」`,
        detail: '正面定妆与视觉设定已就绪，点「下一步：生成 8 向锚点」即可继续制作全套动画。',
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setErrorBanner(msg)
      notify({ level: 'error', title: '写入角色工坊失败', detail: msg })
    } finally {
      setBusy(false)
      setBusyLabel('')
    }
  }

  const handleOpenModularFromCharacter = (preferSwap = false) => {
    if (preferSwap && config.modularRecipe?.baseBodyId) {
      setModularComposeSeed({
        recipe: config.modularRecipe,
        sourceProjectId: activeProjectId,
        sourceProjectName: activeProjectName,
        sourceMasterUrl: rawMasterDataUrl,
        preferSwapMode: true,
      })
      setActiveModularStep('compose')
    } else {
      setActiveModularStep(
        modularBodies.length === 0 ? 'bodies' : modularParts.length === 0 ? 'parts' : 'compose'
      )
    }
    setActiveModule('modular')
  }

  const completedModularSteps: Record<ModularStep, boolean> = useMemo(
    () => ({
      bodies: modularBodies.length > 0,
      parts: modularParts.length > 0,
      compose: modularComposites.length > 0 || savedProjects.some((p) => p.hasModularRecipe),
    }),
    [modularBodies.length, modularParts.length, modularComposites.length, savedProjects]
  )

  // --- Phase 6: Cross-Workshop Mutation Refresh & Direct Asset Jump ---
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
      if (id && activeProjectIdRef.current === id) {
        const reloaded = await apiLoadProject(id).catch(() => null)
        if (reloaded) await hydrateProjectFromManifest(reloaded)
      }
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
    setActiveModule(module)
    if (!assetId) return
    if (module === 'character' && savedProjects.some((p) => p.id === assetId)) {
      void handleSelectSavedProject(assetId)
      setActiveStep('concept')
    } else if (module === 'scene' && scenes.some((s) => s.id === assetId)) {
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

  const handleToggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem('pixelforge_sidebar_collapsed', next ? '1' : '0')
      } catch {
        // ignore storage errors
      }
      return next
    })
  }

  const completedSteps: Record<StudioStep, boolean> = useMemo(
    () => ({
      concept: Boolean((rawMasterBuf || bakedMasterCache) && bible),
      turnaround: Boolean(
        (rawAnchors.S || bakedAnchorsCache.S) &&
          (rawAnchors.N || bakedAnchorsCache.N) &&
          (rawAnchors.E || bakedAnchorsCache.E)
      ),
      studio:
        Object.values(rawActionFrames).some((actMap) =>
          Object.values(actMap || {}).some((frames) => frames && frames.length > 0)
        ) ||
        Object.values(bakedActionsCache).some((actMap) =>
          Object.values(actMap || {}).some((entry) => entry && entry.frames.length > 0)
        ) ||
        Object.values(persistedActionDirMap).some((dirs) => dirs && dirs.length > 0),
    }),
    [
      rawMasterBuf,
      bakedMasterCache,
      bible,
      rawAnchors.S,
      rawAnchors.N,
      rawAnchors.E,
      bakedAnchorsCache.S,
      bakedAnchorsCache.N,
      bakedAnchorsCache.E,
      rawActionFrames,
      bakedActionsCache,
      persistedActionDirMap,
    ]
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

  const readyActionDirs = useMemo(
    () =>
      DIRECTIONS_8.filter(
        (d) =>
          (rawActionFrames[activeAction]?.[d]?.length || 0) > 0 ||
          (bakedActionsCache[activeAction]?.[d]?.frames?.length || 0) > 0
      ),
    [rawActionFrames, bakedActionsCache, activeAction]
  )

  const rawActionFrameSize = useMemo(() => {
    const dirMap = rawActionFrames[activeAction] || {}
    const firstArr = Object.values(dirMap).find((arr) => arr && arr.length > 0)
    const first = firstArr?.[0]
    if (first) return { width: first.width, height: first.height }
    const bakedMap = bakedActionsCache[activeAction] || {}
    const firstBaked = Object.values(bakedMap).find((e) => e && e.frames.length > 0)?.frames[0]
    return firstBaked ? { width: firstBaked.width, height: firstBaked.height } : null
  }, [rawActionFrames, bakedActionsCache, activeAction])

  const activeActionOffsets = useMemo(
    () => actionOffsets[activeAction] || {},
    [actionOffsets, activeAction]
  )
  const activeActionDirProgress = useMemo(
    () => actionDirProgress[activeAction] || {},
    [actionDirProgress, activeAction]
  )
  const activeActionCachedVideos = useMemo(
    () => actionCachedVideos[activeAction] || {},
    [actionCachedVideos, activeAction]
  )
  const masterHistory = useMemo(
    () => activeHistory.filter((h) => h.kind === 'master'),
    [activeHistory]
  )
  const turnaroundBatchHistory = useMemo(
    () => activeHistory.filter((h) => h.kind === 'turnaround_batch'),
    [activeHistory]
  )
  const anchorHistoryByDir = useMemo(() => {
    const grouped: Partial<Record<Direction8, ProjectHistoryEntry[]>> = {}
    for (const h of activeHistory) {
      if (h.kind !== 'anchor' || !h.direction) continue
      if (!grouped[h.direction]) grouped[h.direction] = []
      grouped[h.direction]!.push(h)
    }
    return grouped
  }, [activeHistory])
  const activeActionBatchHistory = useMemo(
    () => activeHistory.filter((h) => h.kind === 'action_batch' && h.actionType === activeAction),
    [activeHistory, activeAction]
  )
  const activeActionDirHistoryByDir = useMemo(() => {
    const grouped: Partial<Record<Direction8, ProjectHistoryEntry[]>> = {}
    for (const h of activeHistory) {
      if (h.kind !== 'action_dir' || h.actionType !== activeAction || !h.direction) continue
      if (!grouped[h.direction]) grouped[h.direction] = []
      grouped[h.direction]!.push(h)
    }
    return grouped
  }, [activeHistory, activeAction])
  const activeActionHistorySnapshots = useMemo(() => {
    const seen = new Set<Direction8>()
    const picked: ProjectHistoryEntry[] = []
    for (const entry of activeHistory) {
      if (entry.kind !== 'action_dir' || entry.actionType !== activeAction || !entry.direction) {
        continue
      }
      if (seen.has(entry.direction)) continue
      seen.add(entry.direction)
      picked.push(entry)
    }
    return picked.sort(
      (a, b) => DIRECTIONS_8.indexOf(a.direction!) - DIRECTIONS_8.indexOf(b.direction!)
    )
  }, [activeHistory, activeAction])

  const handleProcessConfigChange = useCallback(
    (next: PixelProcessConfig) => {
      if (activeGameStylePack) {
        setProcessConfig(
          clampProcessConfigToCapabilities(
            next,
            activeCapabilities,
            activeGameStylePack.techSpecs.defaultSpriteSize
          )
        )
      } else {
        setProcessConfig(next)
      }
    },
    [activeGameStylePack, activeCapabilities]
  )

  const needsGameOnboarding = !demoMode && !activeGame && activeModule !== 'style'

  return (
    <div className="flex min-h-dvh bg-[#0B0E14] text-slate-100">
      <a
        href="#studio-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-cyan-400 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-slate-950"
      >
        跳到主工作区
      </a>

      {/* Left Collapsible Studio Sidebar Rail (Layout 2.A: Top Game Switcher + Middle 6 Workshops + Bottom Independent Style Lab) */}
      <StudioSidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={handleToggleSidebar}
        activeModule={activeModule}
        onModuleChange={handleModuleChange}
        activeGame={activeGame}
        activeGameStylePack={activeGameStylePack}
        gameCount={games.length}
        onOpenGameModal={(tab) => openGameModal(tab)}
        stylePackCount={stylePacks.length}
        modularAssetCount={modularBodies.length + modularParts.length}
        savedProjectCount={savedProjects.length}
        sceneCount={scenes.length}
        propCount={propAssets.length}
        uiAssetCount={uiAssets.length}
        totalBundleAssetCount={totalStudioAssetsCount}
        colorGradeEnabled={globalColorGrade.enabled}
        demoMode={demoMode}
        onToggleDemoMode={(isDemo) => {
          setDemoMode(isDemo)
          if (isDemo && !activeProjectId && !rawMasterDataUrl) {
            void loadDemoCharacter(
              DEMO_PRESETS[0].id,
              DEFAULT_CONFIG.walkFrameCount,
              DEFAULT_CONFIG.spriteSize
            )
          } else if (!isDemo && !status?.configured) {
            setSettingsOpen(true)
          }
        }}
        status={status}
        cost={cost}
        unreadNotificationCount={unreadCounts.total}
        unreadErrorCount={unreadCounts.errors}
        isTaskRunning={Boolean(activeTaskLabel)}
        onOpenNotifications={handleOpenNotifications}
        onOpenSettings={() => setSettingsOpen(true)}
        notificationButtonRef={notificationBellRef}
      />

      {/* Right Main Workspace Column: Slim Context Top Bar + Active Stage */}
      <div className="flex min-w-0 flex-1 flex-col">
        <StudioTopBar
          activeModule={activeModule}
          onModuleChange={handleModuleChange}
          activeGame={activeGame}
          activeGameStylePack={activeGameStylePack}
          onReturnToProject={() =>
            handleModuleChange(lastProjectModule === 'style' ? 'character' : lastProjectModule)
          }
          activeStep={activeStep}
          onStepChange={(s) => {
            handleModuleChange('character')
            setActiveStep(s)
          }}
          completedSteps={completedSteps}
          activeProjectName={activeProjectName || bible?.name || '未命名角色'}
          activeProjectPreviewUrl={
            activeProjectId
              ? savedProjects.find((p) => p.id === activeProjectId)?.previewUrl || rawMasterDataUrl
              : rawMasterDataUrl
          }
          historyCount={activeHistory.length}
          saveState={saveState}
          lastSavedAt={lastSavedAt}
          onOpenLibrary={(tab = 'library') => {
            setLibraryInitialTab(tab)
            setLibraryOpen(true)
          }}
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

        {/* Global Error Alert */}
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

        {/* Main Studio Stage */}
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
                  onClick={() => {
                    setDemoMode(true)
                    void loadDemoCharacter(
                      DEMO_PRESETS[0].id,
                      DEFAULT_CONFIG.walkFrameCount,
                      DEFAULT_CONFIG.spriteSize
                    )
                  }}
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
              stylePacks={stylePacks}
              filterStylePackId={activeGameStylePackId || ''}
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
              onSendComposedToCharacter={handleSendComposedToCharacter}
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
              stylePacks={stylePacks}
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
              stylePacks={stylePacks}
              filterStylePackId={activeGameStylePackId || ''}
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
              stylePacks={stylePacks}
              filterStylePackId={activeGameStylePackId || ''}
              uiAssets={uiAssets}
              propAssets={propAssets}
              modularParts={modularParts}
              activeScene={activeScene}
              activeCharacterRuntime={activeCharacterRuntime}
              activeCharacterPreviewUrl={
                activeProjectId
                  ? savedProjects.find((p) => p.id === activeProjectId)?.previewUrl || rawMasterDataUrl
                  : rawMasterDataUrl
              }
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
              stylePacks={stylePacks}
              activeStylePack={activeGameStylePack}
              globalStylePackId={activeGameStylePackId || ''}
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
              activeCharacterPreviewUrl={
                activeProjectId
                  ? savedProjects.find((p) => p.id === activeProjectId)?.previewUrl ||
                    rawMasterDataUrl
                  : rawMasterDataUrl
              }
              syncExportConfig={syncExportConfig}
              onSyncExportFullBundle={handleSyncExportFullBundle}
              onJumpToAsset={handleJumpToAsset}
              demoMode={demoMode}
              busy={busy}
              busyLabel={busyLabel}
            />
          )}

        {!needsGameOnboarding && activeModule === 'character' && activeStep === 'concept' && (
          <ConceptStage
            config={config}
            onConfigChange={handleConfigChange}
            onSelectPreset={handleSelectPreset}
            activePresetId={activePresetId}
            bible={bible}
            onOpenBibleModal={() => setBibleModalOpen(true)}
            rawMasterDataUrl={rawMasterDataUrl}
            rawMasterSize={
              rawMasterBuf ? { width: rawMasterBuf.width, height: rawMasterBuf.height } : null
            }
            rawMasterHasAlpha={Boolean(rawMasterBuf && hasNativeTransparentBorder(rawMasterBuf))}
            processedMaster={processedMaster}
            processConfig={processConfig}
            onProcessConfigChange={handleProcessConfigChange}
            stylePacks={stylePacks}
            boundStylePack={boundStylePack}
            onBindStylePack={(id) => void handleBindStylePackToCharacter(id)}
            onExtractStyleFromCurrentMaster={handleExtractStyleFromCurrentMaster}
            onOpenStyleLab={(id) => {
              if (id) void handleSelectStylePack(id)
              setActiveModule('style')
            }}
            onOpenModularWorkshop={handleOpenModularFromCharacter}
            savedProjects={savedProjects}
            activeProjectId={activeProjectId}
            worldMetrics={activeWorldMetrics}
            canonicalBodyPx={canonicalBodyPx}
            standardBodyPx={standardBodyPx}
            masterCalibration={masterCalibration}
            onOpenMasterCalibrator={() => setCalibratorTarget({ scope: 'master', direction: 'S' })}
            masterEntryAudit={masterEntryAudit}
            masterAuditBusy={masterAuditBusy}
            onAuditMasterEntry={handleAuditMasterEntry}
            characterVariants={activeVariants}
            onGenerateCharacterVariant={handleGenerateCharacterVariant}
            onDeleteCharacterVariant={handleDeleteCharacterVariant}
            onForkCharacterVariant={handleForkCharacterVariant}
            chromaHex={chromaHex}
            imageSize={models.imageSize}
            onImageSizeChange={handleImageSizeChange}
            smooth={processConfig.outputMode === 'hd_smooth'}
            demoMode={demoMode}
            busy={busy}
            busyLabel={busyLabel}
            onGenerateMaster={handleGenerateMaster}
            onEditMaster={handleEditMaster}
            masterHistory={masterHistory}
            activeMasterVersionId={activeVersions.master}
            onCreateManualMasterSnapshot={handleCreateManualSnapshot}
            onRestoreHistoryVersion={handleRestoreHistory}
            onToggleHistoryStar={handleToggleHistoryStar}
            onDeleteHistoryVersion={handleDeleteHistory}
            onNextStage={() => setActiveStep('turnaround')}
          />
        )}

        {!needsGameOnboarding && activeModule === 'character' && activeStep === 'turnaround' && (
          <TurnaroundStage
            directionMode={config.directionMode}
            onDirectionModeChange={(mode) => setConfig((c) => ({ ...c, directionMode: mode }))}
            perspective={config.perspective}
            sourceRenderMode={config.sourceRenderMode || 'native_pixel'}
            imageSize={models.batchImageSize || '1K'}
            onImageSizeChange={handleBatchImageSizeChange}
            onOpenBibleModal={() => setBibleModalOpen(true)}
            isAsymmetrical={Boolean(bible?.isAsymmetrical)}
            rawTurnaroundSheetUrl={rawTurnaroundSheetUrl}
            rawAnchorsDataUrl={rawAnchorsDataUrl}
            rawAnchorSize={(() => {
              const sample =
                rawAnchors.S ||
                rawAnchors.E ||
                rawAnchors.N ||
                Object.values(rawAnchors).find(Boolean)
              return sample ? { width: sample.width, height: sample.height } : null
            })()}
            processedAnchors={processedAnchors}
            processConfig={processConfig}
            onProcessConfigChange={handleProcessConfigChange}
            smooth={processConfig.outputMode === 'hd_smooth'}
            demoMode={demoMode}
            busy={busy}
            busyLabel={busyLabel}
            regeneratingDir={regeneratingDir}
            onGenerateTurnaround={handleGenerateTurnaround}
            onRegenerateSingleDir={handleRegenerateSingleDir}
            onEditSingleDir={handleEditSingleDir}
            onImportExternalTurnaround={handleImportExternalTurnaround}
            anchorCalibrations={calibrations.anchors}
            calibratingAnchors={calibratingScope === 'anchors'}
            onCalibrateAllAnchors={handleCalibrateAllAnchors}
            onOpenAnchorCalibrator={(dir) => setCalibratorTarget({ scope: 'anchors', direction: dir })}
            turnaroundBatchHistory={turnaroundBatchHistory}
            activeTurnaroundVersionId={activeVersions.turnaroundBatch}
            anchorHistoryByDir={anchorHistoryByDir}
            activeAnchorVersionIds={activeVersions.anchors}
            onRestoreHistoryVersion={handleRestoreHistory}
            onToggleHistoryStar={handleToggleHistoryStar}
            onDeleteHistoryVersion={handleDeleteHistory}
            onPrevStage={() => setActiveStep('concept')}
            onNextStage={() => setActiveStep('studio')}
          />
        )}

        {!needsGameOnboarding && activeModule === 'character' && activeStep === 'studio' && (
          <AnimationStudioStage
            config={config}
            onConfigChange={handleConfigChange}
            imageSize={models.batchImageSize || '1K'}
            onImageSizeChange={handleBatchImageSizeChange}
            onOpenBibleModal={() => setBibleModalOpen(true)}
            onJumpToTurnaround={() => setActiveStep('turnaround')}
            motionCatalog={motionCatalog}
            pinnedActions={pinnedActions}
            onPinMotion={handlePinMotion}
            onUnpinAction={handleUnpinAction}
            onMotionsChanged={refreshMotionLibrary}
            activeAction={activeAction}
            activeActionHasFrames={activeActionHasFrames}
            readyActionDirs={readyActionDirs}
            onActionChange={(nextAct) => {
              setActiveAction(nextAct)
              void ensureManifestActionLoaded(nextAct)
            }}
            onRequestAction={(act) => void ensureManifestActionLoaded(act)}
            actionReadyCounts={actionReadyCounts}
            previewPools={previewPools}
            activeAnimatedDirs={activeAnimatedDirs}
            extraExportActions={extraExportActions}
            onResolveExtraExportActions={handleResolveExtraExportActions}
            characterName={activeProjectName || bible?.name || 'pixel_hero'}
            bible={bible}
            chromaHex={chromaHex}
            framesByDir={activeProcessed.framesByDir}
            rawActionFrameSize={rawActionFrameSize}
            masterSheet={activeProcessed.masterSheet}
            palette={activeProcessed.palette}
            processConfig={processConfig}
            onProcessConfigChange={handleProcessConfigChange}
            offsets={activeActionOffsets}
            fps={actionFps[activeAction] ?? 10}
            onFpsChange={(nextFps) =>
              setActionFps((prev) => ({ ...prev, [activeAction]: nextFps }))
            }
            demoMode={demoMode}
            busy={busy}
            dirProgress={activeActionDirProgress}
            cachedVideos={activeActionCachedVideos}
            qaReport={qaReport}
            qaBusy={qaBusy}
            onGenerateDirections={handleGenerateDirections}
            actionHistorySnapshots={activeActionHistorySnapshots}
            actionBatchHistory={activeActionBatchHistory}
            activeActionBatchVersionId={activeVersions.actionBatches?.[activeAction]}
            actionDirHistoryByDir={activeActionDirHistoryByDir}
            activeActionDirVersionIds={activeVersions.actionDirs?.[activeAction]}
            onCreateManualActionBatchSnapshot={handleCreateManualActionBatchSnapshot}
            onRestoreActionHistoryBatch={handleRestoreActionHistoryBatch}
            onRestoreHistoryVersion={handleRestoreHistory}
            onToggleHistoryStar={handleToggleHistoryStar}
            onDeleteHistoryVersion={handleDeleteHistory}
            onRunQA={handleRunQA}
            onApplyFrameEdit={handleApplyFrameEdit}
            onResetFrameEdit={handleResetFrameEdit}
            onImportVideoForDirection={handleImportVideoForDirection}
            onApplyVideoTrim={handleApplyVideoTrim}
            canonicalBodyPx={canonicalBodyPx}
            standardBodyPx={standardBodyPx}
            activeScaleClamped={Boolean(processedActiveCustom.scaleClamped)}
            activeDriftMap={actionCycleDrift[activeAction] || {}}
            activeActionCalibrations={calibrations.actions[activeAction] || {}}
            anchorCalibrations={calibrations.anchors}
            calibratingAction={calibratingScope === 'action'}
            onCalibrateActiveAction={handleCalibrateActiveAction}
            onOpenDirCalibrator={(dir, scope) =>
              setCalibratorTarget(
                scope === 'action'
                  ? { scope: 'action', direction: dir, actionType: activeAction }
                  : { scope: 'anchors', direction: dir }
              )
            }
            syncExportConfig={syncExportConfig}
            onSaveSyncExportConfig={handleSaveSyncExportConfig}
            onSyncExportToDisk={handleSyncExportToDisk}
            lastSyncResult={lastSyncResult}
            customSceneTiles={customSceneTiles}
          />
        )}
          </Suspense>
      </main>
      </div>

      {/* Scheme A Slide-Over Character Asset Library & Version History Drawer */}
      <CharacterLibraryDrawer
        open={libraryOpen}
        initialTab={libraryInitialTab}
        onClose={() => setLibraryOpen(false)}
        projects={savedProjects}
        activeProjectId={activeProjectId}
        activeProjectName={activeProjectName || bible?.name || '未命名角色'}
        activeMasterPreviewUrl={rawMasterDataUrl}
        lastSavedAt={lastSavedAt}
        activeHistory={activeHistory}
        activeVersions={activeVersions}
        syncTargetDir={syncExportConfig.targetDir}
        busy={busy}
        onSelectProject={handleSelectSavedProject}
        onCreateBlankProject={handleCreateBlankProject}
        onSaveCurrentAsProject={handleSaveCurrentAsProject}
        onRenameProject={handleRenameProject}
        onDuplicateProject={handleDuplicateProject}
        onDeleteProject={handleDeleteProject}
        onCreateManualSnapshot={handleCreateManualSnapshot}
        onRestoreHistory={handleRestoreHistory}
        onToggleHistoryStar={handleToggleHistoryStar}
        onDeleteHistory={handleDeleteHistory}
        onSyncExportCurrent={async () => {
          await handleSyncExportToDisk()
        }}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Character Consistency Bible Modal (accessible from Steps 1/2/3) */}
      <CharacterBibleModal
        open={bibleModalOpen}
        onClose={() => setBibleModalOpen(false)}
        bible={bible}
        onBibleChange={(next) => {
          setBible(next)
          if (next.recommendedChromaHex !== chromaHex) {
            setChromaHex(next.recommendedChromaHex)
          }
        }}
        onRegenerateBible={handleRegenerateBible}
        hasMasterImage={Boolean(rawMasterDataUrl)}
        demoMode={demoMode}
        busy={busy}
        regenerating={bibleRegenBusy}
      />

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        status={status}
        models={models}
        onStatusUpdated={(next) => {
          setStatus(next)
          setModels({ batchImageSize: '1K', ...next.models })
          if (next.configured) setDemoMode(false)
        }}
        onModelsChange={setModels}
        syncExportConfig={syncExportConfig}
        autoCalibrateOnGenerate={autoCalibrateOnGenerate}
        onAutoCalibrateChange={setAutoCalibrateOnGenerate}
        onSyncExportConfigSaved={(next) => {
          setSyncExportConfig(next)
          notify({
            level: 'success',
            title: '设置已保存',
            detail: '模型偏好与同步导出目录已写入本地配置。',
          })
        }}
      />

      {/* Universal Interactive Ruler Calibration Modal (shared across Step 1 Master, Step 2 Anchors & Step 3 Actions) */}
      {calibratorTarget && (() => {
        const tgt = calibratorTarget
        let rawBuf: PixelBuffer | null = null
        let existingCal: SpriteCalibrationAnchor | null = null
        let modalTitle = '正面定妆'
        let modalProcessCfg: PixelProcessConfig = resolvedProcessConfig
        if (tgt.scope === 'master') {
          rawBuf = rawMasterBuf || rawAnchors.S || null
          existingCal = calibrations.master || calibrations.anchors.S || null
          modalTitle = '正面定妆'
        } else if (tgt.scope === 'anchors') {
          const effDir =
            rawAnchors[tgt.direction]
              ? tgt.direction
              : tgt.direction === 'S'
                ? 'S'
                : (MIRROR_SOURCE[tgt.direction] ?? tgt.direction)
          rawBuf = rawAnchors[effDir] || (effDir === 'S' ? rawMasterBuf : null) || null
          existingCal = calibrations.anchors[tgt.direction] || null
          modalTitle = '8 方位锚点'
        } else if (tgt.scope === 'action' && tgt.actionType) {
          const actMap = rawActionFrames[tgt.actionType] || {}
          const effDir =
            (actMap[tgt.direction]?.length || 0) > 0
              ? tgt.direction
              : (MIRROR_SOURCE[tgt.direction] ?? tgt.direction)
          const frames = actMap[effDir] || []
          const baseIdx = pickCalibrationBaselineFrameIndex(frames)
          rawBuf = frames[baseIdx] || null
          existingCal = calibrations.actions[tgt.actionType]?.[effDir] || null
          modalTitle = `动作·${ACTION_LABELS_ZH[tgt.actionType]?.split(' ')[0] || tgt.actionType}${effDir !== tgt.direction ? ` (源向 ${effDir})` : ''}`
          modalProcessCfg = resolveActionProcessConfig(tgt.actionType)
        }
        return (
          <SpriteRulerCalibratorModal
            open={Boolean(calibratorTarget)}
            title={modalTitle}
            direction={tgt.direction}
            rawBuffer={rawBuf}
            chromaHex={chromaHex}
            processConfig={modalProcessCfg}
            fixedTargetBodyPx={canonicalBodyPx}
            standardBodyPx={standardBodyPx}
            existingCalibration={existingCal}
            demoMode={demoMode}
            aiBusy={calibratingScope !== null}
            onRunSingleAi={
              rawBuf
                ? async () => {
                    const res = await runAiCalibration({
                      scope: tgt.scope,
                      actionType: tgt.actionType,
                      itemsByDir: { [tgt.direction]: rawBuf! },
                      overrideManual: true,
                    })
                    return res[tgt.direction] || null
                  }
                : undefined
            }
            onApply={(nextCal) => handleApplyManualCalibration(tgt, nextCal)}
            onResetToAuto={() => handleResetCalibration(tgt)}
            onClose={() => setCalibratorTarget(null)}
          />
        )
      })()}

      {/* Game Project Container Create / Switch Modal (Native Modal <dialog>) */}
      <GameProjectModal
        open={gameModalOpen}
        initialTab={gameModalTab}
        games={games}
        activeGameId={activeGame?.id ?? null}
        stylePacks={stylePacks}
        preselectedStylePackId={gameModalPreselectStyleId}
        busy={busy}
        onClose={() => setGameModalOpen(false)}
        onCreateGame={handleCreateGame}
        onSelectGame={handleSelectGame}
        onRenameGame={handleRenameGame}
        onDeleteGame={handleDeleteGame}
        onOpenStyleLab={(styleId) => {
          if (styleId) void handleSelectStylePack(styleId)
          setActiveModule('style')
        }}
      />

      {/* Floating Toast Tips (Top-Layer popover="manual") */}
      <ToastStack
        toasts={toasts}
        suppressed={notificationCenterOpen}
        onDismiss={dismissToast}
        onTriggerShortcut={handleNotificationShortcut}
        onOpenCenter={handleOpenNotifications}
        fallbackFocusRef={notificationBellRef}
      />

      {/* Notification Center Slide-Over Drawer (Native Modal <dialog>) */}
      <NotificationCenterDrawer
        open={notificationCenterOpen}
        onClose={() => setNotificationCenterOpen(false)}
        notifications={notifications}
        activeTaskLabel={activeTaskLabel}
        activeTaskStartedAt={activeTaskStartedAt}
        onMarkAllRead={() => setNotifications((prev) => markAllNotificationsRead(prev))}
        onClearAll={() => {
          setNotifications([])
          setToasts([])
        }}
        onTriggerShortcut={handleNotificationShortcut}
      />
    </div>
  )
}
