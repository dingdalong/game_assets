import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowRight,
  Check,
  Clapperboard,
  Gamepad2,
  KeyRound,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  UserPlus,
} from 'lucide-react'
import {
  Navigate,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router'
import { toast } from 'sonner'
import {
  ACTION_LABELS_ZH,
  CANONICAL_5,
  CORE_STUDIO_ACTION_FPS,
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  DIRECTIONS_8,
  normalizeStyleCapabilities,
  type ActionChoreographySpec,
  type ActionType,
  type CharacterPortraitKind,
  type CharacterVariantKind,
  type ChromaKeyColor,
  type Direction8,
  type FrameOffset,
  type GeminiImageSize,
  type MotionClipMeta,
  type SpriteCalibrationAnchor,
  type SyncExportConfig,
  type SyncExportResult,
} from '@shared/types'
import {
  actionBatchSlot,
  actionDirSlot,
  anchorsBatchSlot,
  anchorSlot,
  masterSlot,
  type CharacterView,
} from '@shared/character'
import {
  CHARACTER_STEPS,
  getFirstAccessibleStep,
  isValidStepId,
  MOTION_STEPS,
  resolveSteps,
  type CharacterStepId,
  type MotionStepId,
} from '@shared/pipelines'
import { composeSpriteSheet, type PixelBuffer } from '@shared/pixelCore'
import { usePrefsStore } from '@/app/prefsStore'
import { syncExportFiles } from '@/app/syncExportClient'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'
import { clearActionBuildCache } from '@/lib/pixelEngine'
import { invalidateCachedSkeletonClip } from '@/lib/skeletonClipCache'
import { uploadFile } from '@/app/uploadFile'
import { REAL_AI_DEMO_IDS } from '@/lib/demoAssetLoader'
import { formatErrorMessage } from '@/lib/format'
import { DEMO_PRESETS, type DemoPreset } from '@/lib/demoSprites'
import {
  buildSyncExportFiles,
  pixelBufferToPngBlob,
  type ExportActionPayload,
} from '@/lib/exporters'
import { decodeCandidateFilmstripFromVideo } from '@/lib/videoFrameExtractor'
import { EmptyState } from '@/components/EmptyState'
import type { VersionPanelEntry } from '@/components/VersionPanel'
import type { AppShellContext } from '@/shell/AppShell'
import { AssetList, type AssetListItem } from '@/shell/AssetList'
import { InspectorTabs, type InspectorTabId } from '@/shell/InspectorTabs'
import { WorkshopShell } from '@/shell/WorkshopShell'
import type { UploadCustomMotionPayload } from './actions/MotionLibraryDialog'
import {
  buildDemoCharacterBundle,
  loadDemoCharacterBundle,
  runLocalDemoMasterAudit,
  type DemoCharacterBundle,
} from './demo/demoSource'
import { useDemoStore } from './demo/demoStore'
import {
  selectDraftPatch,
  useCharacterEditorStore,
  type CharacterDraftSnapshot,
  type RefineTargetKind,
} from './editorStore'
import { useBakeWriteBack } from './hooks/useBakeWriteBack'
import { useAssetDeleteAction } from '@/workshops/shared/useAssetDeleteAction'
import { collectDirectionJobStates, useAssetJobs } from '@/workshops/shared/useAssetJobs'
import { useMaskUpload } from '@/workshops/shared/useMaskUpload'
import {
  toCharacterVersionPanelEntry,
  WorkshopVersionsTab,
} from '@/workshops/shared/WorkshopVersionsTab'
import { useDraftAutosave } from './hooks/useDraftAutosave'
import { useProcessedCharacter } from './hooks/useProcessedCharacter'
import {
  computeCharacterExpectedBakedHashes,
  useCharacterVersionBuffers,
} from './hooks/useVersionFrames'
import { ActionParamsTab } from './inspector/ActionParamsTab'
import { AnchorsParamsTab } from './inspector/AnchorsParamsTab'
import { CharacterExportTab } from './inspector/CharacterExportTab'
import { MasterParamsTab } from './inspector/MasterParamsTab'
import { PostProcessTab } from './inspector/PostProcessTab'
import { RefineParamsTab } from './inspector/RefineParamsTab'
import { ActionsStep } from './steps/ActionsStep'
import { AnchorsStep } from './steps/AnchorsStep'
import { DesignStep } from './steps/DesignStep'
import { MasterStep } from './steps/MasterStep'
import { PlaytestStep } from './steps/PlaytestStep'
import { PortraitStep } from './steps/PortraitStep'
import { RefineStep } from './steps/RefineStep'
import {
  MotionCharacterTree,
  type MotionTreeCharacterItem,
} from './components/MotionCharacterTree'

const EMPTY_MOTIONS: MotionClipMeta[] = []
const EMPTY_ANCHORS: Partial<Record<Direction8, PixelBuffer>> = {}
const EMPTY_ACTION_FRAMES: Partial<
  Record<ActionType, Partial<Record<Direction8, PixelBuffer[]>>>
> = {}

function viewToDraftSnapshot(view: CharacterView): CharacterDraftSnapshot {
  return {
    characterId: view.id,
    name: view.name,
    config: view.config,
    processConfig: view.processConfig,
    bible: view.bible,
    pinnedActions: view.pinnedActions,
    actionFps: view.actionFps,
    calibrations: view.calibrations,
    actionOffsets: view.actionOffsets,
  }
}

export interface CharacterWorkshopProps {
  /** Split mode: 'character' = 人物工坊 (设定/立绘/定妆), 'motion' = 动作工坊 (8向/动作/精修/试玩) */
  mode?: 'character' | 'motion'
  /** Explicitly force demo mode when mounted on `/demo/character/:step?` or `/demo/motion/:step?` */
  demoMode?: boolean
}

type CombinedStepId = CharacterStepId | MotionStepId

function formatCharacterVersionSlotLabel(slot: string): string {
  if (slot === 'master') return '正面定妆'
  if (slot === 'anchors') return '8 向锚点批次'
  if (slot.startsWith('anchor:')) return `锚点 · ${slot.slice('anchor:'.length)}`
  if (slot.startsWith('portrait:')) {
    const id = slot.slice('portrait:'.length)
    if (id === 'full_body') return '立绘 · 全身立绘'
    if (id === 'bust') return '立绘 · 半身立绘'
    return `立绘 · ${id}`
  }
  if (slot.startsWith('actions:')) {
    const act = slot.slice('actions:'.length)
    return `动作批次 · ${ACTION_LABELS_ZH[act] || act}`
  }
  if (slot.startsWith('action:')) {
    const rest = slot.slice('action:'.length)
    const idx = rest.lastIndexOf(':')
    if (idx > 0) {
      const act = rest.slice(0, idx)
      const dir = rest.slice(idx + 1)
      return `${(ACTION_LABELS_ZH[act] || act).split(' ')[0]} · ${dir}`
    }
  }
  if (slot.startsWith('variant:')) return `差分 · ${slot.slice('variant:'.length)}`
  return slot
}

/**
 * Shared Character & Motion Workshop engine sharing one CharacterRecord archive:
 * - `mode='character'` (人物工坊): ① 设定 → ② 立绘(可选) → ③ 定妆
 * - `mode='motion'`    (动作工坊): ① 8 向锚点 → ② 动作生成 → ③ 精修校准(可选) → ④ 试玩导出
 */
export function CharacterWorkshop({
  mode = 'character',
  demoMode: demoModeProp,
}: CharacterWorkshopProps = {}) {
  const isMotionMode = mode === 'motion'
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const params = useParams()
  const [searchParams] = useSearchParams()
  const { openSettings } = useOutletContext<AppShellContext>()

  const isDemo = Boolean(demoModeProp || location.pathname.startsWith('/demo'))
  const gameId = !isDemo ? (params.gameId ?? null) : null
  const isNewRoute = !isDemo && !isMotionMode && /\/character\/new\/?$/.test(location.pathname)
  const routeAssetId = !isDemo && !isNewRoute ? (params.assetId ?? null) : null
  const routeStepRaw = params.step ?? null
  const compositeParam = searchParams.get('composite')

  // ---------------- Queries (Real Mode) ----------------

  const statusQuery = useQuery(trpcApi.system.status.queryOptions())

  const gameQuery = useQuery({
    ...trpcApi.games.get.queryOptions({ id: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const stylePackId = gameQuery.data?.game.stylePackId ?? null
  const stylePackQuery = useQuery({
    ...trpcApi.styles.get.queryOptions({ id: stylePackId ?? '__none__' }),
    enabled: Boolean(stylePackId),
    staleTime: 30_000,
  })

  const charListQuery = useQuery({
    ...trpcApi.character.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 10_000,
  })

  const charGetQuery = useQuery({
    ...trpcApi.character.get.queryOptions({
      gameId: gameId ?? '__none__',
      id: routeAssetId ?? '__none__',
    }),
    enabled: Boolean(gameId && routeAssetId),
    staleTime: 5_000,
  })

  const motionsQuery = useQuery({
    ...trpcApi.motions.list.queryOptions(),
    staleTime: 60_000,
  })

  // ---------------- Demo Mode Bundle ----------------

  const demoPresetId = useDemoStore((s) => s.activePresetId)
  const selectDemoPreset = useDemoStore((s) => s.selectPreset)
  const demoEditsByPreset = useDemoStore((s) => s.editsByPreset)
  const patchDemoEdits = useDemoStore((s) => s.patchEdits)
  const setDemoFrameOverride = useDemoStore((s) => s.setFrameOverride)

  const demoBundleQuery = useQuery<DemoCharacterBundle>({
    queryKey: ['demo-character-bundle', demoPresetId],
    queryFn: () => loadDemoCharacterBundle(demoPresetId),
    enabled: isDemo,
    staleTime: Infinity,
    gcTime: 60_000,
    structuralSharing: false,
  })

  const demoFallbackBundle = useMemo<DemoCharacterBundle | null>(() => {
    if (!isDemo) return null
    if (demoBundleQuery.data) return demoBundleQuery.data
    // For real AI demo presets, wait for the pre-generated PNG bundle instead of synchronously
    // generating & processing throwaway procedural frames on frame 1 (L-020 / L-026)
    if (REAL_AI_DEMO_IDS.has(demoPresetId) && !demoBundleQuery.isError) {
      return null
    }
    const preset = DEMO_PRESETS.find((p) => p.id === demoPresetId) ?? DEMO_PRESETS[0]
    return buildDemoCharacterBundle({ preset })
  }, [isDemo, demoBundleQuery.data, demoBundleQuery.isError, demoPresetId])

  const activeView: CharacterView | null = isDemo
    ? (demoFallbackBundle?.view ?? null)
    : (charGetQuery.data ?? null)

  const activeCharacterId: string | null = activeView?.id ?? routeAssetId

  // ---------------- `/g/:gameId/character/new(?composite=<id>)` handler ----------------

  const creatingNewKeyRef = useRef<string | null>(null)
  const [creatingNewError, setCreatingNewError] = useState<string | null>(null)

  useEffect(() => {
    if (!isNewRoute || !gameId) return
    const key = `${gameId}::${compositeParam ?? '__blank__'}`
    if (creatingNewKeyRef.current === key) return
    creatingNewKeyRef.current = key
    setCreatingNewError(null)

    void (async () => {
      try {
        const created = await trpcClient.character.create.mutate({
          gameId,
          ...(compositeParam ? { compositeId: compositeParam } : {}),
        })
        await queryClient.invalidateQueries({
          queryKey: trpc.character.list.queryKey({ gameId }),
        })
        if (compositeParam) {
          toast.success(`已从体模融合图创建角色「${created.name}」`)
        }
        const targetStep = compositeParam ? 'master' : 'design'
        navigate(
          `/g/${encodeURIComponent(gameId)}/character/${encodeURIComponent(created.id)}/${targetStep}`,
          { replace: true }
        )
      } catch (err) {
        const msg = formatErrorMessage(err)
        setCreatingNewError(msg)
        toast.error('创建角色失败', { description: msg })
      }
    })()
  }, [isNewRoute, gameId, compositeParam, navigate, queryClient])

  // ---------------- Client Draft Store Hydration ----------------

  const hydrateFromSnapshot = useCharacterEditorStore((s) => s.hydrateFromSnapshot)
  const storeCharId = useCharacterEditorStore((s) => s.characterId)
  const draftName = useCharacterEditorStore((s) => s.name)
  const draftConfig = useCharacterEditorStore((s) => s.config)
  const draftProcessConfig = useCharacterEditorStore((s) => s.processConfig)
  const draftBible = useCharacterEditorStore((s) => s.bible)
  const draftPinnedActions = useCharacterEditorStore((s) => s.pinnedActions)
  const draftActionFps = useCharacterEditorStore((s) => s.actionFps)
  const draftCalibrations = useCharacterEditorStore((s) => s.calibrations)
  const draftActionOffsets = useCharacterEditorStore((s) => s.actionOffsets)
  const pendingFrameOverrides = useCharacterEditorStore((s) => s.pendingFrameOverrides)
  const activeAction = useCharacterEditorStore((s) => s.activeAction)
  const activeDirection = useCharacterEditorStore((s) => s.activeDirection)
  const activeFrameIndex = useCharacterEditorStore((s) => s.activeFrameIndex)
  const refineTool = useCharacterEditorStore((s) => s.refineTool)
  const refineTargetKind = useCharacterEditorStore((s) => s.refineTargetKind)

  const setDraftName = useCharacterEditorStore((s) => s.setName)
  const setDraftConfig = useCharacterEditorStore((s) => s.setConfig)
  const patchDraftConfig = useCharacterEditorStore((s) => s.patchConfig)
  const setDraftProcessConfig = useCharacterEditorStore((s) => s.setProcessConfig)
  const setDraftBible = useCharacterEditorStore((s) => s.setBible)
  const setDraftPinnedActions = useCharacterEditorStore((s) => s.setPinnedActions)
  const setDraftActionFps = useCharacterEditorStore((s) => s.setActionFps)
  const setMasterCalibration = useCharacterEditorStore((s) => s.setMasterCalibration)
  const setAnchorCalibration = useCharacterEditorStore((s) => s.setAnchorCalibration)
  const setActionCalibration = useCharacterEditorStore((s) => s.setActionCalibration)
  const setFrameOffset = useCharacterEditorStore((s) => s.setFrameOffset)
  const queueFrameOverride = useCharacterEditorStore((s) => s.queueFrameOverride)
  const setActiveAction = useCharacterEditorStore((s) => s.setActiveAction)
  const setActiveDirection = useCharacterEditorStore((s) => s.setActiveDirection)
  const setActiveFrameIndex = useCharacterEditorStore((s) => s.setActiveFrameIndex)
  const setRefineSelection = useCharacterEditorStore((s) => s.setRefineSelection)

  const pendingMotionActionRef = useRef<{ charId: string; actionType: ActionType } | null>(null)

  // Hydrate editorStore whenever activeView loads or changes
  useEffect(() => {
    if (!activeView) return
    const baseSnapshot = viewToDraftSnapshot(activeView)
    const pending = pendingMotionActionRef.current
    const matchedPreferredAction =
      pending &&
      (pending.charId === baseSnapshot.characterId ||
        (isDemo && `demo:${pending.charId}` === baseSnapshot.characterId))
        ? pending.actionType
        : null
    if (matchedPreferredAction) {
      pendingMotionActionRef.current = null
    }

    if (isDemo) {
      const demoEdits = demoEditsByPreset[demoPresetId]
      const merged: CharacterDraftSnapshot = {
        ...baseSnapshot,
        name: demoEdits?.name ?? baseSnapshot.name,
        config: demoEdits?.config ?? baseSnapshot.config,
        processConfig: demoEdits?.processConfig ?? baseSnapshot.processConfig,
        bible: demoEdits?.bible !== undefined ? demoEdits.bible : baseSnapshot.bible,
        actionFps: demoEdits?.actionFps ?? baseSnapshot.actionFps,
        calibrations: demoEdits?.calibrations ?? baseSnapshot.calibrations,
        actionOffsets: demoEdits?.actionOffsets ?? baseSnapshot.actionOffsets,
      }
      const switched = storeCharId !== merged.characterId
      hydrateFromSnapshot(merged, {
        force: switched,
        preferredAction: matchedPreferredAction,
      })
    } else {
      const switched = storeCharId !== baseSnapshot.characterId
      hydrateFromSnapshot(baseSnapshot, {
        force: switched,
        preferredAction: matchedPreferredAction,
      })
    }
  }, [activeView, isDemo, demoPresetId, demoEditsByPreset, storeCharId, hydrateFromSnapshot])

  // Autosave (real mode only)
  const { saveStatus, flushNow } = useDraftAutosave(gameId, routeAssetId, isDemo)

  // Sync draft edits back into in-memory demoStore when in demo mode (so switching demo presets remembers edits)
  const draftRevision = useCharacterEditorStore((s) => s.draftRevision)
  useEffect(() => {
    if (!isDemo || draftRevision === 0) return
    const s = useCharacterEditorStore.getState()
    if (s.characterId !== `demo:${demoPresetId}`) return
    patchDemoEdits(demoPresetId, (prev) => ({
      ...prev,
      name: s.name,
      config: s.config,
      processConfig: s.processConfig,
      bible: s.bible,
      actionFps: s.actionFps,
      calibrations: s.calibrations,
      actionOffsets: s.actionOffsets,
    }))
  }, [isDemo, demoPresetId, draftRevision, patchDemoEdits])

  // Local transient UI states (not saved to server)
  const [masterImageSize, setMasterImageSize] = useState<GeminiImageSize>('2K')
  const [batchImageSize, setBatchImageSize] = useState<GeminiImageSize>('1K')
  const imageSizesInitRef = useRef(false)
  useEffect(() => {
    if (imageSizesInitRef.current || !statusQuery.data?.models) return
    imageSizesInitRef.current = true
    setMasterImageSize(statusQuery.data.models.imageSize)
    setBatchImageSize(statusQuery.data.models.batchImageSize ?? '1K')
  }, [statusQuery.data?.models])

  const [referenceUploadId, setReferenceUploadId] = useState<string | null>(null)
  const [referencePreviewUrl, setReferencePreviewUrl] = useState<string | null>(null)
  const prevRefPreviewUrlRef = useRef<string | null>(null)
  useEffect(() => {
    const prev = prevRefPreviewUrlRef.current
    if (prev && prev !== referencePreviewUrl && prev.startsWith('blob:')) {
      URL.revokeObjectURL(prev)
    }
    prevRefPreviewUrlRef.current = referencePreviewUrl
  }, [referencePreviewUrl])
  useEffect(() => {
    return () => {
      if (prevRefPreviewUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(prevRefPreviewUrlRef.current)
        prevRefPreviewUrlRef.current = null
      }
    }
  }, [])
  useEffect(() => {
    setReferenceUploadId(null)
    setReferencePreviewUrl(null)
    clearActionBuildCache()
  }, [activeCharacterId])

  const persistedInspectorTab = usePrefsStore((s) => s.inspectorTab)
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId | undefined>(undefined)
  const effectiveInspectorTab =
    inspectorTab ??
    ((searchParams.get('tab') as InspectorTabId | null) || persistedInspectorTab || 'params')
  const isExportTabActive = effectiveInspectorTab === 'export'
  const [lastSyncResult, setLastSyncResult] = useState<SyncExportResult | null>(null)
  const [demoAuditRunning, setDemoAuditRunning] = useState(false)

  // ---------------- Jobs (SSE-backed via React Query) ----------------

  const rawJobs = useAssetJobs({
    scope: !isDemo && gameId ? { kind: 'game', gameId } : null,
    workshop: isMotionMode ? 'motion' : 'character',
    assetId: routeAssetId,
  })
  const jobsState = useMemo(() => {
    const actionJob = rawJobs.findActive('character.actions', (j) => {
      const input = j.input as { actionType?: string } | undefined
      return !input?.actionType || input.actionType === activeAction
    })
    return {
      activeJobs: rawJobs.activeJobs,
      runningJobsByCharId: rawJobs.runningJobsByAssetId,
      masterJob: rawJobs.findActive(['character.master', 'character.editMaster']),
      portraitJob: rawJobs.findActive('character.portrait'),
      bibleJob: rawJobs.findActive('character.bible'),
      auditJob: rawJobs.findActive('character.auditMaster'),
      anchorsJob: rawJobs.findActive(['character.anchors', 'character.editAnchor']),
      actionJob,
      calibrateJob: rawJobs.findActive('character.calibrate'),
      qaJob: rawJobs.findActive('character.qa'),
      variantJob: rawJobs.findActive('character.variant'),
      anchorDirJobStates: collectDirectionJobStates(
        rawJobs.assetActiveJobs.filter(
          (j) => j.kind === 'character.anchors' || j.kind === 'character.editAnchor'
        )
      ),
      actionDirJobStates: collectDirectionJobStates(actionJob ? [actionJob] : []),
      cancelJob: rawJobs.cancelJob,
    }
  }, [rawJobs, activeAction])

  // ---------------- Version Frame Buffers & Pixel Derivation (L-020 / L-026 / L-027) ----------------

  // Synchronously fall back to activeView's fields before useEffect hydrates editorStore so Frame 1
  // NEVER computes at stale default 64px before jumping to 96px/256px (L-020)!
  const storeSynced = Boolean(activeView && storeCharId === activeView.id)
  const activeDemoEdits = isDemo ? demoEditsByPreset[demoPresetId] : undefined
  const effectiveName = storeSynced
    ? draftName
    : (activeDemoEdits?.name ?? activeView?.name ?? draftName)
  const effectiveConfig = storeSynced
    ? draftConfig
    : (activeDemoEdits?.config ?? activeView?.config ?? draftConfig)
  const effectiveProcessConfig = storeSynced
    ? draftProcessConfig
    : (activeDemoEdits?.processConfig ?? activeView?.processConfig ?? draftProcessConfig)
  const effectiveBible = storeSynced
    ? draftBible
    : (activeDemoEdits?.bible !== undefined
        ? activeDemoEdits.bible
        : (activeView?.bible ?? draftBible))
  const effectivePinnedActions = storeSynced
    ? draftPinnedActions
    : (activeView?.pinnedActions ?? draftPinnedActions)
  const effectiveActionFps = storeSynced
    ? draftActionFps
    : (activeDemoEdits?.actionFps ?? activeView?.actionFps ?? draftActionFps)
  const effectiveCalibrations = storeSynced
    ? draftCalibrations
    : (activeDemoEdits?.calibrations ?? activeView?.calibrations ?? draftCalibrations)
  const effectiveActionOffsets = storeSynced
    ? draftActionOffsets
    : (activeDemoEdits?.actionOffsets ?? activeView?.actionOffsets ?? draftActionOffsets)

  const boundStylePack = !isDemo ? (stylePackQuery.data ?? null) : null
  const capabilities = useMemo(() => {
    if (boundStylePack) {
      return normalizeStyleCapabilities(
        boundStylePack.techSpecs.artRoute,
        boundStylePack.capabilities,
        boundStylePack.techSpecs.defaultSpriteSize
      )
    }
    return effectiveProcessConfig.outputMode === 'hd_smooth'
      ? DEFAULT_HD_STYLE_CAPABILITIES
      : DEFAULT_PIXEL_STYLE_CAPABILITIES
  }, [boundStylePack, effectiveProcessConfig.outputMode])

  const motionCatalog = motionsQuery.data ?? EMPTY_MOTIONS

  const currentStep: CombinedStepId = useMemo(() => {
    if (isMotionMode) {
      if (routeStepRaw && isValidStepId(MOTION_STEPS, routeStepRaw)) {
        return routeStepRaw
      }
      return 'anchors'
    }
    if (routeStepRaw && isValidStepId(CHARACTER_STEPS, routeStepRaw)) {
      return routeStepRaw
    }
    return isDemo || activeView?.progress.hasMaster ? 'master' : 'design'
  }, [isMotionMode, routeStepRaw, isDemo, activeView?.progress.hasMaster])

  const computeAnchorsForStep = isMotionMode || isExportTabActive
  const computeActionsForStep =
    currentStep === 'actions' ||
    currentStep === 'refine' ||
    currentStep === 'playtest' ||
    isExportTabActive

  const extraPlaytestActions = useMemo<ActionType[]>(() => {
    if (routeStepRaw === 'playtest') return ['walk', 'idle']
    return []
  }, [routeStepRaw])

  const expectedBakedHashes = useMemo(
    () =>
      computeCharacterExpectedBakedHashes({
        view: isDemo ? null : activeView,
        config: effectiveConfig,
        processConfig: effectiveProcessConfig,
        calibrations: effectiveCalibrations,
        actionOffsets: effectiveActionOffsets,
        pendingFrameOverrides: isDemo ? undefined : pendingFrameOverrides,
        stylePack: boundStylePack,
        motionCatalog,
      }),
    [
      isDemo,
      activeView,
      effectiveConfig,
      effectiveProcessConfig,
      effectiveCalibrations,
      effectiveActionOffsets,
      pendingFrameOverrides,
      boundStylePack,
      motionCatalog,
    ]
  )

  const serverBuffers = useCharacterVersionBuffers({
    view: isDemo ? null : activeView,
    activeAction,
    skipNetwork: isDemo,
    extraEnabledActions: extraPlaytestActions,
    preferRaw: currentStep === 'refine',
    expectedMasterBakedHash: expectedBakedHashes.expectedMasterBakedHash,
    getExpectedActionDirBakedHash: expectedBakedHashes.getExpectedActionDirBakedHash,
  })

  const demoManualOverrides = useMemo(() => {
    if (!isDemo) return {}
    const out: Partial<Record<ActionType, Partial<Record<Direction8, Record<number, PixelBuffer>>>>> = {}
    const edits = demoEditsByPreset[demoPresetId]
    if (!edits?.frameOverrides) return out
    for (const [key, buf] of Object.entries(edits.frameOverrides)) {
      const [act, dir, idxStr] = key.split(':')
      const idx = Number(idxStr)
      if (!act || !dir || !Number.isInteger(idx)) continue
      if (!out[act]) out[act] = {}
      const d = dir as Direction8
      if (!out[act]![d]) out[act]![d] = {}
      out[act]![d]![idx] = buf
    }
    return out
  }, [isDemo, demoEditsByPreset, demoPresetId])

  const rawMasterBuf = isDemo
    ? (demoFallbackBundle?.rawMasterBuf ?? null)
    : serverBuffers.rawMasterBuf
  const rawAnchors = isDemo
    ? (demoFallbackBundle?.rawAnchors ?? EMPTY_ANCHORS)
    : serverBuffers.rawAnchors
  const rawActionFrames = isDemo
    ? (demoFallbackBundle?.rawActionFrames ?? EMPTY_ACTION_FRAMES)
    : serverBuffers.rawActionFrames
  const actionManualOverrides = isDemo
    ? demoManualOverrides
    : serverBuffers.actionManualOverrides

  const processed = useProcessedCharacter({
    view: activeView,
    characterName: effectiveName || activeView?.name || '主角',
    config: effectiveConfig,
    processConfig: effectiveProcessConfig,
    calibrations: effectiveCalibrations,
    actionOffsets: effectiveActionOffsets,
    actionFps: effectiveActionFps,
    activeAction,
    stylePack: boundStylePack,
    motionCatalog,
    rawMasterBuf,
    rawAnchors,
    rawActionFrames,
    actionManualOverrides,
    pendingFrameOverrides: isDemo ? {} : pendingFrameOverrides,
    bakedMaster: isDemo ? null : serverBuffers.bakedMaster,
    bakedActions: isDemo ? {} : serverBuffers.bakedActions,
    computeAnchors: computeAnchorsForStep,
    computeActions: computeActionsForStep,
  })

  // Background bake write-back (real mode only)
  useBakeWriteBack({
    gameId,
    characterId: routeAssetId,
    demoMode: isDemo,
    view: activeView,
    directionMode: effectiveConfig.directionMode,
    activeAction,
    processedMaster: processed.processedMaster,
    expectedMasterBakedHash: processed.expectedMasterBakedHash,
    processedActiveActionFrames: processed.processedActiveAction.framesByDir,
    activeActionFrameSize: processed.activeActionFrameSize,
    computeActionDirBakedHash: processed.computeActionDirBakedHash,
    bakeActions: computeActionsForStep,
  })

  // ---------------- Step Gating & Redirects ----------------

  const resolvedSteps = useMemo(() => {
    const progress = activeView?.progress ?? {
      hasBible: false,
      hasPortrait: false,
      hasMaster: false,
      hasAnchors: false,
      hasActions: false,
    }
    return isMotionMode
      ? resolveSteps(MOTION_STEPS, progress)
      : resolveSteps(CHARACTER_STEPS, progress)
  }, [activeView?.progress, isMotionMode])

  const buildStepHref = useCallback(
    (stepId: CombinedStepId, targetAssetId?: string | null) => {
      const targetIsMotion = isValidStepId(MOTION_STEPS, stepId)
      const wsSegment = targetIsMotion ? 'motion' : 'character'
      if (isDemo) {
        return `/demo/${wsSegment}/${stepId}`
      }
      const gid = encodeURIComponent(gameId ?? '')
      const cid = encodeURIComponent(targetAssetId ?? routeAssetId ?? '')
      return `/g/${gid}/${wsSegment}/${cid}/${stepId}`
    },
    [isDemo, gameId, routeAssetId]
  )

  const handleSelectStep = useCallback(
    (stepId: CombinedStepId) => {
      navigate(buildStepHref(stepId))
    },
    [navigate, buildStepHref]
  )

  const handleEnterMotionWorkshop = useCallback(
    (stepId: MotionStepId = 'anchors') => {
      if (isDemo) {
        navigate(`/demo/motion/${stepId}`)
        return
      }
      if (!gameId || !routeAssetId) return
      void flushNow().finally(() => {
        navigate(
          `/g/${encodeURIComponent(gameId)}/motion/${encodeURIComponent(routeAssetId)}/${stepId}`
        )
      })
    },
    [isDemo, gameId, routeAssetId, flushNow, navigate]
  )

  // ---------------- Version Entries & Helpers ----------------

  const uploadMask = useMaskUpload(isDemo ? null : gameId)

  const allVersionEntries = useMemo<VersionPanelEntry[]>(
    () => (activeView?.versions ?? []).map(toCharacterVersionPanelEntry),
    [activeView?.versions]
  )

  const masterVersions = useMemo(
    () => allVersionEntries.filter((v) => v.slot === masterSlot()),
    [allVersionEntries]
  )

  const anchorsBatchVersions = useMemo(
    () => allVersionEntries.filter((v) => v.slot === anchorsBatchSlot()),
    [allVersionEntries]
  )

  const anchorVersionsByDir = useMemo(() => {
    const out: Partial<Record<Direction8, VersionPanelEntry[]>> = {}
    for (const dir of DIRECTIONS_8) {
      const slot = anchorSlot(dir)
      const list = allVersionEntries.filter((v) => v.slot === slot)
      if (list.length > 0) out[dir] = list
    }
    return out
  }, [allVersionEntries])

  const activeAnchorVersionIds = useMemo(() => {
    const out: Partial<Record<Direction8, string>> = {}
    if (!activeView) return out
    for (const dir of DIRECTIONS_8) {
      const id = activeView.anchors[dir]?.versionId
      if (id) out[dir] = id
    }
    return out
  }, [activeView])

  const actionBatchVersions = useMemo(() => {
    const slot = actionBatchSlot(activeAction)
    return allVersionEntries.filter((v) => v.slot === slot)
  }, [allVersionEntries, activeAction])

  const actionVersionsByDir = useMemo(() => {
    const out: Partial<Record<Direction8, VersionPanelEntry[]>> = {}
    for (const dir of DIRECTIONS_8) {
      const slot = actionDirSlot(activeAction, dir)
      const list = allVersionEntries.filter((v) => v.slot === slot)
      if (list.length > 0) out[dir] = list
    }
    return out
  }, [allVersionEntries, activeAction])

  const activeActionVersionIdsByDir = useMemo(() => {
    const out: Partial<Record<Direction8, string>> = {}
    const dirMap = activeView?.actions[activeAction]
    if (!dirMap) return out
    for (const dir of DIRECTIONS_8) {
      const id = dirMap[dir]?.versionId
      if (id) out[dir] = id
    }
    return out
  }, [activeView, activeAction])

  const refreshCharacterView = useCallback(
    (nextView: CharacterView) => {
      if (!gameId) return
      queryClient.setQueryData(
        trpc.character.get.queryKey({ gameId, id: nextView.id }),
        nextView
      )
      void queryClient.invalidateQueries({
        queryKey: trpc.character.list.queryKey({ gameId }),
      })
    },
    [gameId, queryClient]
  )

  // ---------------- CRUD & Mutation Handlers ----------------

  const handleCreateCharacter = useCallback(async () => {
    if (isDemo || !gameId) return
    try {
      await flushNow()
      const created = await trpcClient.character.create.mutate({ gameId })
      await queryClient.invalidateQueries({
        queryKey: trpc.character.list.queryKey({ gameId }),
      })
      navigate(
        `/g/${encodeURIComponent(gameId)}/character/${encodeURIComponent(created.id)}/design`
      )
    } catch (err) {
      toast.error('新建角色失败', { description: formatErrorMessage(err) })
    }
  }, [isDemo, gameId, flushNow, queryClient, navigate])

  const handleDeleteCharacter = useAssetDeleteAction({
    enabled: !isDemo && Boolean(gameId),
    items: charListQuery.data ?? [],
    activeId: routeAssetId ?? null,
    deleteAsset: (idToDelete) =>
      trpcClient.character.delete.mutate({ gameId: gameId!, id: idToDelete }),
    invalidate: () =>
      queryClient.invalidateQueries({ queryKey: trpc.character.list.queryKey({ gameId: gameId! }) }),
    buildFallbackPath: (next) =>
      next
        ? `/g/${encodeURIComponent(gameId!)}/character/${encodeURIComponent(next.id)}/master`
        : `/g/${encodeURIComponent(gameId!)}/character`,
    navigate,
    successToast: () => '已删除角色',
    errorTitle: '删除角色失败',
  })

  const handleSelectCharacter = useCallback(
    (nextId: string) => {
      if (isDemo) {
        selectDemoPreset(nextId)
        return
      }
      if (!gameId || nextId === routeAssetId) return
      const wsSegment = isMotionMode ? 'motion' : 'character'
      void flushNow().finally(() => {
        navigate(
          `/g/${encodeURIComponent(gameId)}/${wsSegment}/${encodeURIComponent(nextId)}/${currentStep}`
        )
      })
    },
    [isDemo, selectDemoPreset, gameId, routeAssetId, isMotionMode, flushNow, navigate, currentStep]
  )

  const handleSelectMotionAction = useCallback(
    (charId: string, actionType: ActionType) => {
      pendingMotionActionRef.current = { charId, actionType }
      setActiveAction(actionType)
      if (isDemo) {
        selectDemoPreset(charId)
        navigate('/demo/motion/actions')
        return
      }
      if (!gameId) return
      void flushNow().finally(() => {
        navigate(`/g/${encodeURIComponent(gameId)}/motion/${encodeURIComponent(charId)}/actions`)
      })
    },
    [setActiveAction, isDemo, selectDemoPreset, navigate, gameId, flushNow]
  )

  const handleGeneratePortrait = useCallback(
    async (payload: {
      portraitId?: string
      kind: CharacterPortraitKind
      label: string
      prompt: string
    }) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        await trpcClient.character.generatePortrait.mutate({
          gameId,
          characterId: routeAssetId,
          portraitId: payload.portraitId,
          kind: payload.kind,
          label: payload.label,
          prompt: payload.prompt,
          referenceUploadId,
          models: { imageSize: masterImageSize },
        })
        toast.info(`已提交角色立绘「${payload.label}」生成任务`)
      } catch (err) {
        toast.error('生成角色立绘失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, flushNow, referenceUploadId, masterImageSize]
  )

  const handleDeletePortrait = useCallback(
    async (portraitId: string) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        const updated = await trpcClient.character.deletePortrait.mutate({
          gameId,
          id: routeAssetId,
          portraitId,
        })
        refreshCharacterView(updated)
        toast.info('已删除角色立绘')
      } catch (err) {
        toast.error('删除立绘失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, refreshCharacterView]
  )

  // Version handlers
  const handleActivateVersion = useCallback(
    async (versionId: string) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        const updated = await trpcClient.character.activateVersion.mutate({
          gameId,
          id: routeAssetId,
          versionId,
        })
        refreshCharacterView(updated)
      } catch (err) {
        toast.error('切换版本失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, flushNow, refreshCharacterView]
  )

  const handleToggleStarVersion = useCallback(
    async (versionId: string, starred: boolean) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        const updated = await trpcClient.character.starVersion.mutate({
          gameId,
          id: routeAssetId,
          versionId,
          starred,
        })
        refreshCharacterView(updated)
      } catch (err) {
        toast.error('收藏版本失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, refreshCharacterView]
  )

  const handleDeleteVersion = useCallback(
    async (versionId: string) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        const updated = await trpcClient.character.deleteVersion.mutate({
          gameId,
          id: routeAssetId,
          versionId,
        })
        refreshCharacterView(updated)
      } catch (err) {
        toast.error('删除版本失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, refreshCharacterView]
  )

  // AI Job Triggers (always flush draft first!)
  const handleGenerateMaster = useCallback(async () => {
    if (isDemo || !gameId || !routeAssetId) return
    try {
      await flushNow()
      await trpcClient.character.generateMaster.mutate({
        gameId,
        characterId: routeAssetId,
        referenceUploadId,
        models: { imageSize: masterImageSize },
      })
    } catch (err) {
      toast.error('生成定妆图失败', { description: formatErrorMessage(err) })
    }
  }, [isDemo, gameId, routeAssetId, flushNow, referenceUploadId, masterImageSize])

  const handleRegenerateBible = useCallback(async () => {
    if (isDemo || !gameId || !routeAssetId) return
    try {
      await flushNow()
      await trpcClient.character.generateBible.mutate({
        gameId,
        characterId: routeAssetId,
        useActiveMaster: Boolean(activeView?.master),
        referenceUploadId,
      })
    } catch (err) {
      toast.error('生成角色设定失败', { description: formatErrorMessage(err) })
    }
  }, [isDemo, gameId, routeAssetId, flushNow, activeView?.master, referenceUploadId])

  const handleEditMaster = useCallback(
    async (
      instruction: string,
      overlay?: { maskDataUrl?: string | null; markupDataUrl?: string | null }
    ) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        const maskUploadId = await uploadMask(overlay?.maskDataUrl, 'master_mask.png')
        const markupUploadId = await uploadMask(overlay?.markupDataUrl, 'master_markup.png')
        await trpcClient.character.editMaster.mutate({
          gameId,
          characterId: routeAssetId,
          editInstruction: instruction,
          maskUploadId,
          markupUploadId,
          models: { imageSize: masterImageSize },
        })
      } catch (err) {
        toast.error('定妆局部修改失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, flushNow, masterImageSize, uploadMask]
  )

  const handleRunMasterAudit = useCallback(async () => {
    if (isDemo) {
      if (!rawMasterBuf) return
      setDemoAuditRunning(true)
      try {
        const report = runLocalDemoMasterAudit(rawMasterBuf)
        patchDemoEdits(demoPresetId, (prev) => ({ ...prev, masterEntryAudit: report }))
      } finally {
        setDemoAuditRunning(false)
      }
      return
    }
    if (!gameId || !routeAssetId) return
    try {
      await flushNow()
      await trpcClient.character.auditMaster.mutate({
        gameId,
        characterId: routeAssetId,
      })
    } catch (err) {
      toast.error('发起定妆体检失败', { description: formatErrorMessage(err) })
    }
  }, [isDemo, rawMasterBuf, patchDemoEdits, demoPresetId, gameId, routeAssetId, flushNow])

  const handleGenerateVariant = useCallback(
    async (paramsArg: { kind: CharacterVariantKind; label: string; prompt: string }) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        await trpcClient.character.generateVariant.mutate({
          gameId,
          characterId: routeAssetId,
          kind: paramsArg.kind,
          label: paramsArg.label,
          prompt: paramsArg.prompt,
          models: { imageSize: masterImageSize },
        })
      } catch (err) {
        toast.error('生成角色差分失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, flushNow, masterImageSize]
  )

  const handleDeleteVariant = useCallback(
    async (variantId: string) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        const updated = await trpcClient.character.deleteVariant.mutate({
          gameId,
          id: routeAssetId,
          variantId,
        })
        refreshCharacterView(updated)
      } catch (err) {
        toast.error('删除差分失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, refreshCharacterView]
  )

  const handleForkVariant = useCallback(
    async (variantId: string) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        const forked = await trpcClient.character.forkVariant.mutate({
          gameId,
          id: routeAssetId,
          variantId,
        })
        await queryClient.invalidateQueries({
          queryKey: trpc.character.list.queryKey({ gameId }),
        })
        toast.success(`已派生新角色「${forked.name}」`)
        navigate(
          `/g/${encodeURIComponent(gameId)}/character/${encodeURIComponent(forked.id)}/master`
        )
      } catch (err) {
        toast.error('派生角色失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, flushNow, queryClient, navigate]
  )

  const handleGenerateAnchors = useCallback(
    async (targetDirections?: Direction8[]) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        await trpcClient.character.generateAnchors.mutate({
          gameId,
          characterId: routeAssetId,
          directions: targetDirections,
          autoCalibrate: true,
          models: { batchImageSize },
        })
      } catch (err) {
        toast.error('生成 8 向锚点失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, flushNow, batchImageSize]
  )

  const handleRegenerateSingleAnchor = useCallback(
    async (dir: Direction8) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        await trpcClient.character.editAnchor.mutate({
          gameId,
          characterId: routeAssetId,
          direction: dir,
          mode: 'regenerate',
          models: { batchImageSize },
        })
      } catch (err) {
        toast.error(`重生成 ${dir} 锚点失败`, { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, flushNow, batchImageSize]
  )

  const handleEditSingleAnchor = useCallback(
    async (
      dir: Direction8,
      instruction: string,
      overlay?: { maskDataUrl?: string | null; markupDataUrl?: string | null }
    ) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        const maskUploadId = await uploadMask(overlay?.maskDataUrl, `anchor_${dir}_mask.png`)
        const markupUploadId = await uploadMask(overlay?.markupDataUrl, `anchor_${dir}_markup.png`)
        await trpcClient.character.editAnchor.mutate({
          gameId,
          characterId: routeAssetId,
          direction: dir,
          mode: 'edit',
          editInstruction: instruction,
          maskUploadId,
          markupUploadId,
          models: { batchImageSize },
        })
      } catch (err) {
        toast.error(`修改 ${dir} 锚点失败`, { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, flushNow, batchImageSize, uploadMask]
  )

  const handleGenerateActions = useCallback(
    async (dirs: Direction8[]) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        await trpcClient.character.generateActions.mutate({
          gameId,
          characterId: routeAssetId,
          actionType: activeAction,
          directions: dirs,
          autoCalibrate: true,
          models: { batchImageSize },
        })
      } catch (err) {
        toast.error('生成动作序列失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, activeAction, flushNow, batchImageSize]
  )

  const handleUpdateChoreography = useCallback(
    async (patch: Partial<ActionChoreographySpec>) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        const updated = await trpcClient.character.updateChoreography.mutate({
          gameId,
          id: routeAssetId,
          actionType: activeAction,
          ...(patch.vfxMode !== undefined ? { vfxMode: patch.vfxMode } : {}),
          ...(patch.vfxPrompt !== undefined ? { vfxPrompt: patch.vfxPrompt } : {}),
          ...(patch.heroDirection !== undefined
            ? { heroDirection: patch.heroDirection ?? null }
            : {}),
          ...(patch.heroPeakFrameIndex !== undefined
            ? { heroPeakFrameIndex: patch.heroPeakFrameIndex ?? null }
            : {}),
        })
        refreshCharacterView(updated)
      } catch (err) {
        toast.error('更新动作编排失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, activeAction, refreshCharacterView]
  )

  const handlePinAndSelectMotion = useCallback(
    async (motion: MotionClipMeta) => {
      if (!draftPinnedActions.includes(motion.id)) {
        const nextPinned = [...draftPinnedActions, motion.id]
        setDraftPinnedActions(nextPinned)
        if (!draftActionFps[motion.id]) {
          setDraftActionFps(motion.id, motion.recommendedFps)
        }
        if (!isDemo && gameId && routeAssetId) {
          try {
            const updated = await trpcClient.motions.bind.mutate({
              gameId,
              characterId: routeAssetId,
              motionId: motion.id,
              fps: motion.recommendedFps,
            })
            refreshCharacterView(updated)
          } catch (err) {
            toast.error('绑定动作失败', { description: formatErrorMessage(err) })
          }
        }
      }
      setActiveAction(motion.id)
    },
    [
      draftPinnedActions,
      draftActionFps,
      setDraftPinnedActions,
      setDraftActionFps,
      isDemo,
      gameId,
      routeAssetId,
      refreshCharacterView,
      setActiveAction,
    ]
  )

  const handleUnpinAction = useCallback(
    async (act: ActionType) => {
      const nextPinned = draftPinnedActions.filter((a) => a !== act)
      setDraftPinnedActions(nextPinned)
      if (activeAction === act && nextPinned[0]) {
        setActiveAction(nextPinned[0])
      }
      if (!isDemo && gameId && routeAssetId) {
        try {
          const updated = await trpcClient.motions.unbind.mutate({
            gameId,
            characterId: routeAssetId,
            motionId: act,
          })
          refreshCharacterView(updated)
        } catch (err) {
          toast.error('移除动作失败', { description: formatErrorMessage(err) })
        }
      }
    },
    [
      draftPinnedActions,
      activeAction,
      setDraftPinnedActions,
      setActiveAction,
      isDemo,
      gameId,
      routeAssetId,
      refreshCharacterView,
    ]
  )

  const handleUploadCustomMotion = useCallback(
    async (payload: UploadCustomMotionPayload): Promise<MotionClipMeta> => {
      if (!gameId) throw new Error('请先选择游戏项目后再上传动作文件。')
      const uploaded = await uploadFile(payload.file, gameId, {
        filename: payload.file.name,
        contentType: payload.file.type || 'application/octet-stream',
      })
      const { motion } = await trpcClient.motions.create.mutate({
        uploadId: uploaded.uploadId,
        scope: { kind: 'game', gameId },
        labelZh: payload.labelZh,
        filename: payload.file.name,
        clipName: payload.clipName,
        loopMode: payload.loopMode,
        recommendedFps: payload.recommendedFps,
        yawOffsetDeg: payload.yawOffsetDeg,
        preserveVerticalArc: payload.preserveVerticalArc,
        promptHint: payload.promptHint,
      })
      await queryClient.invalidateQueries({ queryKey: trpc.motions.list.queryKey() })
      toast.success(`已注册自定义动作「${motion.labelZh}」`)
      return motion
    },
    [gameId, queryClient]
  )

  const handleDeleteCustomMotion = useCallback(
    async (motionId: string) => {
      await trpcClient.motions.delete.mutate({ id: motionId })
      invalidateCachedSkeletonClip(motionId)
      await queryClient.invalidateQueries({ queryKey: trpc.motions.list.queryKey() })
      toast.success('已删除自定义动作')
    },
    [queryClient]
  )

  const handleImportVideoFile = useCallback(
    async (dir: Direction8, file: File) => {
      if (isDemo || !gameId || !routeAssetId) return
      const objectUrl = URL.createObjectURL(file)
      const toastId = toast.loading(`正在解析本地视频 ${dir} 方向帧序列…`)
      try {
        const chroma = activeView?.chromaHex ?? '#FF00FF'
        const decoded = await decodeCandidateFilmstripFromVideo(objectUrl, {
          count: 28,
          chromaHex: chroma,
          targetPickCount: draftConfig.actionFrameCount,
        })
        const chosen = decoded.recommendedIndices
          .map((idx) => decoded.frames[idx]?.buffer)
          .filter((b): b is PixelBuffer => Boolean(b))
        if (chosen.length < 2) {
          throw new Error('视频有效帧不足 2 帧，请检查文件是否完整。')
        }
        const strip = composeSpriteSheet([chosen])
        const blob = await pixelBufferToPngBlob(strip)
        const uploaded = await uploadFile(blob, gameId, {
          filename: `import_${activeAction}_${dir}.png`,
          contentType: 'image/png',
        })
        const res = await trpcClient.character.trimActionVideo.mutate({
          gameId,
          id: routeAssetId,
          actionType: activeAction,
          direction: dir,
          stripUploadId: uploaded.uploadId,
          cols: chosen.length,
          rows: 1,
          frameCount: chosen.length,
          startNorm: decoded.startNorm,
          periodNorm: decoded.periodNorm,
          label: `导入本地视频 · ${dir} (${chosen.length}帧)`,
        })
        refreshCharacterView(res.view)
        toast.success(`已导入 ${dir} 方向 ${chosen.length} 帧序列`, { id: toastId })
      } catch (err) {
        toast.error('导入本地视频失败', { id: toastId, description: formatErrorMessage(err) })
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
    },
    [isDemo, gameId, routeAssetId, activeView?.chromaHex, draftConfig.actionFrameCount, activeAction, refreshCharacterView]
  )

  const handleApplyVideoTrim = useCallback(
    async (
      dir: Direction8,
      rawFrames: PixelBuffer[],
      frameCount: number,
      meta: { startNorm: number; periodNorm: number }
    ) => {
      if (isDemo || !gameId || !routeAssetId || rawFrames.length < 2) return
      const toastId = toast.loading(`正在落盘 ${dir} 裁剪新版本…`)
      try {
        const strip = composeSpriteSheet([rawFrames])
        const blob = await pixelBufferToPngBlob(strip)
        const uploaded = await uploadFile(blob, gameId, {
          filename: `trim_${activeAction}_${dir}.png`,
          contentType: 'image/png',
        })
        const res = await trpcClient.character.trimActionVideo.mutate({
          gameId,
          id: routeAssetId,
          actionType: activeAction,
          direction: dir,
          stripUploadId: uploaded.uploadId,
          cols: rawFrames.length,
          rows: 1,
          frameCount,
          startNorm: meta.startNorm,
          periodNorm: meta.periodNorm,
        })
        refreshCharacterView(res.view)
        toast.success(`已应用 ${dir} 裁剪结果（${frameCount} 帧）`, { id: toastId })
      } catch (err) {
        toast.error('保存视频裁剪失败', { id: toastId, description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, activeAction, refreshCharacterView]
  )

  // Refine actions
  const handleApplyCalibration = useCallback(
    (kind: RefineTargetKind, dir: Direction8, cal: SpriteCalibrationAnchor | null) => {
      if (kind === 'master') {
        setMasterCalibration(cal)
      } else if (kind === 'anchor') {
        setAnchorCalibration(dir, cal)
      } else {
        setActionCalibration(activeAction, dir, cal)
      }
      toast.success(cal ? '已锁定标尺锚点' : '已恢复自动测量')
    },
    [setMasterCalibration, setAnchorCalibration, setActionCalibration, activeAction]
  )

  const handleRunAiCalibrate = useCallback(
    async (scope: 'master' | 'anchors' | 'action', directions?: Direction8[]) => {
      if (isDemo || !gameId || !routeAssetId) return
      try {
        await flushNow()
        await trpcClient.character.calibrate.mutate({
          gameId,
          characterId: routeAssetId,
          scope,
          actionType: scope === 'action' ? activeAction : undefined,
          directions,
          overrideManual: true,
        })
      } catch (err) {
        toast.error('触发 AI 视觉定标失败', { description: formatErrorMessage(err) })
      }
    },
    [isDemo, gameId, routeAssetId, activeAction, flushNow]
  )

  const handleRunSingleAiCalibration = useCallback(
    async (kind: RefineTargetKind, dir: Direction8): Promise<SpriteCalibrationAnchor | null> => {
      await handleRunAiCalibrate(
        kind === 'master' ? 'master' : kind === 'anchor' ? 'anchors' : 'action',
        kind === 'master' ? undefined : [dir]
      )
      return null
    },
    [handleRunAiCalibrate]
  )

  const handleRunQa = useCallback(async () => {
    if (isDemo || !gameId || !routeAssetId) return
    try {
      await flushNow()
      await trpcClient.character.runQa.mutate({
        gameId,
        characterId: routeAssetId,
        actionType: activeAction,
      })
    } catch (err) {
      toast.error('触发 AI 动作质检失败', { description: formatErrorMessage(err) })
    }
  }, [isDemo, gameId, routeAssetId, activeAction, flushNow])

  const handleApplyFrameEdit = useCallback(
    (dir: Direction8, frameIdx: number, updatedBuffer: PixelBuffer, updatedOffset: FrameOffset) => {
      setFrameOffset(activeAction, dir, frameIdx, updatedOffset)
      if (isDemo) {
        setDemoFrameOverride(demoPresetId, activeAction, dir, frameIdx, updatedBuffer)
      } else {
        queueFrameOverride({
          actionType: activeAction,
          direction: dir,
          frameIndex: frameIdx,
          buffer: updatedBuffer,
        })
      }
      toast.success(`已应用 ${dir} 第 #${frameIdx + 1} 帧修改`)
    },
    [activeAction, isDemo, demoPresetId, setFrameOffset, setDemoFrameOverride, queueFrameOverride]
  )

  const handleResetFrameEdit = useCallback(
    (dir: Direction8, frameIdx: number) => {
      setFrameOffset(activeAction, dir, frameIdx, { dx: 0, dy: 0 })
      if (isDemo) {
        setDemoFrameOverride(demoPresetId, activeAction, dir, frameIdx, null)
      } else {
        queueFrameOverride({
          actionType: activeAction,
          direction: dir,
          frameIndex: frameIdx,
          buffer: null,
        })
      }
      toast.info(`已重置 ${dir} 第 #${frameIdx + 1} 帧覆盖`)
    },
    [activeAction, isDemo, demoPresetId, setFrameOffset, setDemoFrameOverride, queueFrameOverride]
  )

  // Lazy export resolver (L-027)
  const handleResolveExtraExportActions = useCallback(async (): Promise<ExportActionPayload[]> => {
    const extras: ExportActionPayload[] = []
    if (!activeView) return extras
    const actionKeys = Object.keys(activeView.actions).filter((a) => a !== activeAction)
    if (actionKeys.length === 0) return extras
    const loadedMap = isDemo
      ? (demoFallbackBundle?.rawActionFrames ?? {})
      : await serverBuffers.loadAllActionsForExport()
    for (const act of actionKeys) {
      const built = processed.buildActionForExport(act, loadedMap[act])
      const hasAny = DIRECTIONS_8.some((d) => (built.framesByDir[d]?.length ?? 0) > 0)
      if (!hasAny) continue
      extras.push({
        actionType: act,
        masterSheet: composeSpriteSheet(DIRECTIONS_8.map((d) => built.framesByDir[d])),
        framesByDir: built.framesByDir,
        frameCount: built.frameCount,
        frameSize: built.frameSize,
        fps: built.fps,
        loop: built.loop,
      })
    }
    return extras
  }, [activeView, activeAction, isDemo, demoFallbackBundle, serverBuffers, processed])

  const handleSyncExportToDisk = useCallback(
    async (syncCfg: SyncExportConfig): Promise<SyncExportResult | null> => {
      if (isDemo || !gameId || !routeAssetId) return null
      const extraActions = await handleResolveExtraExportActions()
      const activeMeta = motionCatalog.find((m) => m.id === activeAction)
      const isActiveLooping =
        (activeMeta?.loopMode ?? (activeAction === 'attack' ? 'oneshot_return' : 'loop')) === 'loop'
      const activeFps =
        draftActionFps[activeAction] ??
        CORE_STUDIO_ACTION_FPS[activeAction as 'walk' | 'idle' | 'attack'] ??
        10
      const activeMasterSheet = composeSpriteSheet(
        DIRECTIONS_8.map((d) => processed.processedActiveAction.framesByDir[d])
      )
      const built = await buildSyncExportFiles({
        characterName: draftName || activeView?.name || 'character',
        bible: draftBible,
        masterSheet: activeMasterSheet,
        framesByDir: processed.processedActiveAction.framesByDir,
        frameCount: draftConfig.actionFrameCount,
        frameSize: processed.activeActionFrameSize,
        fps: activeFps,
        actionType: activeAction,
        loop: isActiveLooping,
        extraActions,
        preset: syncCfg.preset,
      })
      const result = await syncExportFiles({
        gameId,
        targetDir: syncCfg.targetDir,
        files: built.files,
        sendBatch: (batch) =>
          trpcClient.character.syncExport.mutate({
            gameId,
            id: routeAssetId,
            targetDir: syncCfg.targetDir,
            createSubfolder: syncCfg.createSubfolder,
            subfolderSlug: built.slug,
            files: batch,
          }),
      })
      setLastSyncResult(result)
      return result
    },
    [
      isDemo,
      gameId,
      routeAssetId,
      handleResolveExtraExportActions,
      motionCatalog,
      activeAction,
      draftActionFps,
      draftName,
      activeView?.name,
      draftBible,
      processed.processedActiveAction,
      processed.activeActionFrameSize,
      draftConfig.actionFrameCount,
    ]
  )

  const isHdSmooth = processed.effectiveProcessConfig.outputMode === 'hd_smooth'

  const primaryPortrait = useMemo(() => {
    const list = activeView?.portraits ?? []
    return (
      list.find((p) => p.kind === 'full_body') ??
      list.find((p) => p.kind === 'bust') ??
      list[0] ??
      null
    )
  }, [activeView?.portraits])

  const motionTreeItems: MotionTreeCharacterItem[] = useMemo(() => {
    if (isDemo) {
      return DEMO_PRESETS.map((preset) => ({
        id: preset.id,
        name: preset.title,
        hasMaster: true,
        directionMode: 'mirror_5' as const,
        actionCounts: { walk: 5, idle: 0, attack: 0 },
        progress: {
          hasBible: true,
          hasPortrait: false,
          hasMaster: true,
          hasAnchors: true,
          hasActions: true,
        },
        pixelated: !isHdSmooth,
      }))
    }
    return (charListQuery.data ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      thumbnailUrl: c.previewUrl || c.masterUrl || c.portraitUrl || null,
      hasMaster: c.progress.hasMaster,
      directionMode: c.directionMode,
      actionCounts: c.actionCounts,
      progress: c.progress,
      running: jobsState.runningJobsByCharId[c.id],
      pixelated: !isHdSmooth,
    }))
  }, [isDemo, isHdSmooth, charListQuery.data, jobsState.runningJobsByCharId])

  // ---------------- Route Guards & Empty / Loading Redirects ----------------

  // 0. Legacy deep-link redirect: `/character/:id/(anchors|actions|refine|playtest)` -> `/motion/...`
  if (!isMotionMode && routeStepRaw && isValidStepId(MOTION_STEPS, routeStepRaw)) {
    const target = isDemo
      ? `/demo/motion/${routeStepRaw}`
      : gameId && routeAssetId
        ? `/g/${encodeURIComponent(gameId)}/motion/${encodeURIComponent(routeAssetId)}/${routeStepRaw}`
        : null
    if (target && location.pathname !== target) {
      return <Navigate to={target} replace />
    }
  }

  // 1. `/g/:gameId/character/new` spinner
  if (isNewRoute) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        {creatingNewError ? (
          <EmptyState
            title="创建角色失败"
            description={creatingNewError}
            actionLabel="返回角色工坊"
            onAction={() =>
              navigate(gameId ? `/g/${encodeURIComponent(gameId)}/character` : '/', {
                replace: true,
              })
            }
          />
        ) : (
          <>
            <Loader2 className="h-7 w-7 animate-spin text-cyan-400" aria-hidden="true" />
            <p className="text-xs text-slate-300">
              {compositeParam ? '正在导入体模融合定妆图并创建角色…' : '正在创建新角色…'}
            </p>
          </>
        )}
      </div>
    )
  }

  // 2. `/g/:gameId/character` or `/g/:gameId/motion` (no assetId yet) → auto-open preferred character
  if (!isDemo && gameId && !routeAssetId) {
    if (charListQuery.isLoading || gameQuery.isLoading) {
      return (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin text-cyan-400" aria-hidden="true" />
          正在加载角色列表…
        </div>
      )
    }
    const list = charListQuery.data ?? []
    if (isMotionMode) {
      const readyList = list.filter((c) => c.progress.hasMaster)
      if (readyList.length > 0) {
        const preferred =
          (gameQuery.data?.game.lastOpenedCharacterId &&
            readyList.find((c) => c.id === gameQuery.data?.game.lastOpenedCharacterId)) ||
          readyList[0]
        return (
          <Navigate
            to={`/g/${encodeURIComponent(gameId)}/motion/${encodeURIComponent(preferred.id)}/anchors`}
            replace
          />
        )
      }
      return (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<Clapperboard className="h-6 w-6 text-indigo-300" aria-hidden="true" />}
            title="动作工坊还没有可制作动作的角色"
            description="请先在「人物工坊」为至少 1 名角色完成正面定妆（定妆完成后即可来这里制作 8 向锚点、动画序列帧与试玩导出）。"
            actionLabel="前往人物工坊"
            onAction={() => navigate(`/g/${encodeURIComponent(gameId)}/character`)}
          />
        </div>
      )
    }

    if (list.length > 0) {
      const preferred =
        (gameQuery.data?.game.lastOpenedCharacterId &&
          list.find((c) => c.id === gameQuery.data?.game.lastOpenedCharacterId)) ||
        list[0]
      const initialStep = preferred.progress.hasMaster ? 'master' : 'design'
      return (
        <Navigate
          to={`/g/${encodeURIComponent(gameId)}/character/${encodeURIComponent(preferred.id)}/${initialStep}`}
          replace
        />
      )
    }
    // Empty game with 0 characters
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<UserPlus className="h-6 w-6 text-cyan-300" aria-hidden="true" />}
          title="这个游戏项目还没有角色"
          description="创建第一个角色，按 ① 设定 → ② 立绘(可选) → ③ 定妆 三步完成角色定型，随后即可在动作工坊制作 8 向与动画。"
          actionLabel="新建第一个角色"
          onAction={() => void handleCreateCharacter()}
        />
      </div>
    )
  }

  // 3. Real mode character loading / not found
  if (!isDemo && gameId && routeAssetId) {
    if (charGetQuery.isLoading && !activeView) {
      return (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin text-cyan-400" aria-hidden="true" />
          正在加载角色资产…
        </div>
      )
    }
    if (charGetQuery.isError && !activeView) {
      return (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            title="未找到该角色"
            description={formatErrorMessage(charGetQuery.error)}
            actionLabel="返回角色列表"
            onAction={() =>
              navigate(`/g/${encodeURIComponent(gameId)}/character`, { replace: true })
            }
          />
        </div>
      )
    }
  }

  // 3b. Demo mode initial real-AI bundle loading state (avoids throwaway procedural pass on frame 1)
  if (isDemo && !activeView) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin text-cyan-400" aria-hidden="true" />
        正在加载演示角色套件…
      </div>
    )
  }

  // 4. StepRail gating guard: redirect locked / invalid / missing step URL to first accessible step
  const motionNeedsMaster = Boolean(isMotionMode && activeView && !activeView.progress.hasMaster)
  if (activeView && !motionNeedsMaster) {
    const valid = routeStepRaw
      ? isMotionMode
        ? isValidStepId(MOTION_STEPS, routeStepRaw)
        : isValidStepId(CHARACTER_STEPS, routeStepRaw)
      : false
    const matched = valid ? resolvedSteps.find((s) => s.id === routeStepRaw) : null
    if (!valid || !matched || matched.state === 'locked') {
      const fallback = (
        getFirstAccessibleStep(resolvedSteps)?.id ??
        (isMotionMode ? 'anchors' : activeView.progress.hasMaster ? 'master' : 'design')
      ) as CombinedStepId
      const targetHref = buildStepHref(fallback)
      if (location.pathname !== targetHref) {
        return <Navigate to={targetHref} replace />
      }
    }
  }

  // ---------------- Derived Props for Sub-Components ----------------

  const canonicalDirs: Direction8[] =
    draftConfig.directionMode === 'mirror_5' ? [...CANONICAL_5] : [...DIRECTIONS_8]

  const readyAnchorDirSet = new Set<Direction8>(
    DIRECTIONS_8.filter((d) => Boolean(rawAnchors[d] || activeView?.anchors[d]))
  )

  const actionReadyCounts: Record<string, number> = {}
  for (const act of draftPinnedActions) {
    const dirMap = activeView?.actions[act]
    actionReadyCounts[act] = dirMap
      ? canonicalDirs.filter((d) => Boolean(dirMap[d])).length
      : 0
  }

  const activeMotionMeta = motionCatalog.find((m) => m.id === activeAction) ?? null
  const activeActionLabel =
    activeMotionMeta?.labelZh ||
    ACTION_LABELS_ZH[activeAction as keyof typeof ACTION_LABELS_ZH] ||
    activeAction
  const activeFps =
    draftActionFps[activeAction] ??
    activeMotionMeta?.recommendedFps ??
    CORE_STUDIO_ACTION_FPS[activeAction as 'walk' | 'idle' | 'attack'] ??
    10
  const isActiveLooping =
    (activeMotionMeta?.loopMode ?? (activeAction === 'attack' ? 'oneshot_return' : 'loop')) ===
    'loop'

  const rawAnchorUrls: Partial<Record<Direction8, string>> = {}
  const anchorChromaByDir: Partial<Record<Direction8, ChromaKeyColor>> = {}
  if (activeView) {
    for (const dir of DIRECTIONS_8) {
      const a = activeView.anchors[dir]
      if (a?.imageUrl) rawAnchorUrls[dir] = a.imageUrl
      if (a?.chromaSource && a.chromaSource !== 'transparent') {
        anchorChromaByDir[dir] = a.chromaSource
      }
    }
  }

  const videoUrlByDir: Partial<Record<Direction8, string>> = {}
  const videoMetaByDir: Partial<Record<Direction8, { startNorm?: number; periodNorm?: number }>> =
    {}
  const actionChromaByDir: Partial<Record<Direction8, ChromaKeyColor>> = {}
  const activeActionMap = activeView?.actions[activeAction]
  if (activeActionMap) {
    for (const dir of DIRECTIONS_8) {
      const a = activeActionMap[dir]
      if (!a) continue
      if (a.videoUrl) {
        videoUrlByDir[dir] = a.videoUrl
        videoMetaByDir[dir] = { startNorm: a.startNorm, periodNorm: a.periodNorm }
      }
      if (a.chromaSource && a.chromaSource !== 'transparent') {
        actionChromaByDir[dir] = a.chromaSource
      }
    }
  }

  const activeChoreography: ActionChoreographySpec = activeView?.choreography[activeAction] ?? {
    vfxMode: 'unified_baked_vfx',
  }
  const readyCanonicalActionDirs = canonicalDirs.filter((d) =>
    Boolean(activeActionMap?.[d] || (rawActionFrames[activeAction]?.[d]?.length ?? 0) > 0)
  )
  const effectiveHeroDir: Direction8 | null =
    activeChoreography.heroDirection ||
    (readyCanonicalActionDirs.includes('E') ? 'E' : readyCanonicalActionDirs[0] ?? null)
  const heroDirFrames = effectiveHeroDir
    ? processed.processedActiveAction.framesByDir[effectiveHeroDir] ?? []
    : []
  const effectiveHeroPeakIdx = activeChoreography.heroPeakFrameIndex ?? Math.floor(heroDirFrames.length / 2)

  const effectiveMasterAudit = isDemo
    ? (demoEditsByPreset[demoPresetId]?.masterEntryAudit ?? activeView?.masterEntryAudit ?? null)
    : (activeView?.masterEntryAudit ?? null)

  const canGoRefine = isMotionMode
    ? resolvedSteps.find((s) => s.id === 'refine')?.state !== 'locked'
    : Boolean(activeView?.progress.hasMaster)
  const canGoPlaytest = isMotionMode
    ? resolvedSteps.find((s) => s.id === 'playtest')?.state !== 'locked'
    : false

  // Left AssetList items (for Character Workshop)
  const assetListItems: AssetListItem[] = isDemo
    ? DEMO_PRESETS.map((preset) => ({
        id: preset.id,
        name: preset.title,
        subtitle: preset.badge,
        badge: '演示',
        badgeVariant: 'secondary',
        deletable: false,
        steps: resolveSteps(CHARACTER_STEPS, {
          hasBible: true,
          hasPortrait: false,
          hasMaster: true,
          hasAnchors: true,
          hasActions: true,
          hasRefined: false,
        }),
      }))
    : (charListQuery.data ?? []).map((c) => {
        const running = jobsState.runningJobsByCharId[c.id]
        return {
          id: c.id,
          name: c.name,
          subtitle: c.tags.slice(0, 2).join(' · ') || undefined,
          thumbnailUrl: c.previewUrl || c.masterUrl || c.portraitUrl || null,
          pixelatedThumbnail: !isHdSmooth,
          tags: c.tags,
          steps: resolveSteps(CHARACTER_STEPS, c.progress),
          runningJobsCount: running?.count,
          runningJobLabel: running?.label,
          updatedAt: c.updatedAt,
          deletable: !running,
          deleteDisabledReason: running ? '该角色有任务运行中，请先取消后再删除' : undefined,
        }
      })

  const peerCharacters = isDemo
    ? []
    : (charListQuery.data ?? []).filter((c) => c.id !== routeAssetId)

  const hasDirtyDraft = !isDemo && Boolean(selectDraftPatch(useCharacterEditorStore.getState()))
  const inspectorFooter = isDemo ? (
    <div className="flex items-center justify-between gap-2 text-[11px] text-amber-200/90">
      <span className="inline-flex items-center gap-1.5">
        <Sparkles className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
        纯浏览器演示（改动不落盘）
      </span>
      <button
        type="button"
        onClick={openSettings}
        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-100 hover:bg-amber-500/25"
      >
        <KeyRound className="h-3 w-3" aria-hidden="true" />
        配置 Key
      </button>
    </div>
  ) : (
    <div className="flex items-center justify-between text-[11px] text-slate-400">
      <span className="inline-flex items-center gap-1.5">
        {saveStatus === 'saving' ? (
          <>
            <Loader2 className="h-3 w-3 animate-spin text-cyan-400" aria-hidden="true" />
            正在自动保存草稿…
          </>
        ) : saveStatus === 'error' ? (
          <span className="text-rose-300">草稿保存失败，点击重试</span>
        ) : hasDirtyDraft || saveStatus === 'dirty' ? (
          <span className="text-amber-300">有未保存改动（即将自动保存）</span>
        ) : (
          <>
            <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
            草稿已自动保存
          </>
        )}
      </span>
      {(hasDirtyDraft || saveStatus === 'error') && (
        <button
          type="button"
          onClick={() => void flushNow()}
          className="cursor-pointer rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200 hover:border-cyan-400 hover:text-cyan-200"
        >
          立即保存
        </button>
      )}
    </div>
  )

  // Right Inspector `参数` content switches per active step
  const paramsContent =
    currentStep === 'design' || currentStep === 'portrait' || currentStep === 'master' ? (
      <MasterParamsTab
        gameId={gameId}
        characterId={activeCharacterId}
        characterName={draftName}
        onCharacterNameChange={setDraftName}
        config={draftConfig}
        onConfigChange={setDraftConfig}
        bible={draftBible}
        onBibleChange={setDraftBible}
        hasMasterImage={Boolean(activeView?.progress.hasMaster)}
        imageSize={masterImageSize}
        onImageSizeChange={setMasterImageSize}
        boundStylePack={boundStylePack}
        capabilities={capabilities}
        canonicalBodyPx={processed.canonicalBodyPx}
        isHdSmooth={isHdSmooth}
        demoMode={isDemo}
        activeDemoPresetId={isDemo ? demoPresetId : undefined}
        onSelectDemoPreset={isDemo ? (p: DemoPreset) => selectDemoPreset(p.id) : undefined}
        onOpenStyleLab={
          !isDemo
            ? (sid) => navigate(sid ? `/styles/${encodeURIComponent(sid)}` : '/styles')
            : undefined
        }
        onOpenModularWorkshop={
          !isDemo && gameId
            ? () => navigate(`/g/${encodeURIComponent(gameId)}/modular`)
            : undefined
        }
        referenceUploadId={referenceUploadId}
        referencePreviewUrl={referencePreviewUrl}
        onReferenceUploaded={(uid, url) => {
          setReferenceUploadId(uid)
          setReferencePreviewUrl(url)
        }}
        onGenerateMaster={handleGenerateMaster}
        onRegenerateBible={handleRegenerateBible}
        masterJob={jobsState.masterJob}
        bibleJob={jobsState.bibleJob}
        activeJobs={jobsState.activeJobs}
        onCancelJob={jobsState.cancelJob}
      />
    ) : currentStep === 'anchors' ? (
      <AnchorsParamsTab
        characterId={activeCharacterId}
        directionMode={draftConfig.directionMode}
        onDirectionModeChange={(mode) => patchDraftConfig({ directionMode: mode })}
        imageSize={batchImageSize}
        onImageSizeChange={setBatchImageSize}
        isAsymmetrical={Boolean(draftBible?.isAsymmetrical)}
        readyAnchorDirs={readyAnchorDirSet}
        demoMode={isDemo}
        anchorsJob={jobsState.anchorsJob}
        activeJobs={jobsState.activeJobs}
        onGenerateAnchors={handleGenerateAnchors}
        onCancelJob={jobsState.cancelJob}
      />
    ) : currentStep === 'actions' ? (
      <ActionParamsTab
        characterId={activeCharacterId}
        activeAction={activeAction}
        actionLabel={activeActionLabel}
        activeMotionMeta={activeMotionMeta}
        config={draftConfig}
        onConfigChange={setDraftConfig}
        choreography={activeChoreography}
        onUpdateChoreography={(patch) => void handleUpdateChoreography(patch)}
        imageSize={batchImageSize}
        onImageSizeChange={setBatchImageSize}
        targetSize={processed.effectiveProcessConfig.targetSize}
        readyCanonicalDirs={readyCanonicalActionDirs}
        effectiveHeroDir={effectiveHeroDir}
        heroDirFrames={heroDirFrames}
        effectiveHeroPeakIdx={effectiveHeroPeakIdx}
        isHdSmooth={isHdSmooth}
        activeScaleClamped={processed.processedActiveAction.scaleClamped}
        demoMode={isDemo}
        actionJob={jobsState.actionJob}
        activeJobs={jobsState.activeJobs}
        onGenerateDirections={handleGenerateActions}
        onCancelJob={jobsState.cancelJob}
      />
    ) : currentStep === 'refine' ? (
      <RefineParamsTab
        characterId={activeCharacterId}
        hasAnchors={readyAnchorDirSet.size > 0}
        hasActiveActionFrames={readyCanonicalActionDirs.length > 0}
        activeAction={activeAction}
        actionLabel={activeActionLabel}
        calibratedAnchorCount={
          canonicalDirs.filter((d) => Boolean(draftCalibrations.anchors?.[d])).length
        }
        totalCanonicalAnchors={canonicalDirs.length}
        calibratedActionCount={
          readyCanonicalActionDirs.filter((d) =>
            Boolean(draftCalibrations.actions?.[activeAction]?.[d])
          ).length
        }
        totalReadyActionDirs={readyCanonicalActionDirs.length}
        demoMode={isDemo}
        calibrateJob={jobsState.calibrateJob}
        qaJob={jobsState.qaJob}
        activeJobs={jobsState.activeJobs}
        onCalibrateAnchors={() => void handleRunAiCalibrate('anchors')}
        onCalibrateAction={() => void handleRunAiCalibrate('action')}
        onRunQA={handleRunQa}
        onCancelJob={jobsState.cancelJob}
      />
    ) : (
      <div className="space-y-3 text-xs">
        <div className="rounded-lg border border-cyan-500/25 bg-cyan-500/8 p-3">
          <div className="flex items-center gap-1.5 font-semibold text-cyan-200">
            <Gamepad2 className="h-4 w-4" aria-hidden="true" />
            试玩验证与一键导出
          </div>
          <p className="mt-1 leading-relaxed text-slate-300">
            在左侧场地按 <kbd className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px]">WASD</kbd>{' '}
            移动、<kbd className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px]">J</kbd> 挥砍，检查 8 向脚步与比例；右侧切到「导出」页签即可下载总表、Godot 4 资源包或同步到本地工程目录。
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setInspectorTab('export')}
            className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-cyan-400 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-300"
          >
            打开导出面板
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => handleSelectStep('refine')}
            className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:text-white"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            返回③精修校准
          </button>
        </div>
      </div>
    )

  return (
    <WorkshopShell
      layoutId={isMotionMode ? 'pf-motion-workshop-v1' : 'pf-character-workshop-v1'}
      leftPanelLabel={isMotionMode ? '人物与动作列表' : '人物列表'}
      stepRailProps={{
        steps: resolvedSteps,
        currentStep,
        onSelectStep: (step) => handleSelectStep(step as CombinedStepId),
        rightExtra: (
          <div className="flex items-center gap-1.5">
            {isDemo && (
              <button
                type="button"
                onClick={openSettings}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25"
              >
                <KeyRound className="h-3 w-3" aria-hidden="true" />
                演示模式 · 配置 Key
              </button>
            )}
            {!isMotionMode && activeView?.progress.hasMaster && (
              <button
                type="button"
                onClick={() => handleEnterMotionWorkshop('anchors')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-indigo-400/45 bg-indigo-500/15 px-2 py-1 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
              >
                <Clapperboard className="h-3 w-3" aria-hidden="true" />
                进入动作工坊
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
            {isMotionMode && currentStep === 'anchors' && canGoRefine && (
              <button
                type="button"
                onClick={() => handleSelectStep('refine')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/12 px-2 py-1 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/20"
              >
                去精修
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
        ),
      }}
      assetList={
        isMotionMode ? (
          <MotionCharacterTree
            items={motionTreeItems}
            selectedCharId={isDemo ? demoPresetId : routeAssetId}
            activeAction={activeAction}
            currentStep={
              isValidStepId(MOTION_STEPS, currentStep) ? currentStep : 'anchors'
            }
            loading={!isDemo && charListQuery.isLoading}
            demoMode={isDemo}
            onSelectCharacter={handleSelectCharacter}
            onSelectCharacterAction={handleSelectMotionAction}
            onGoToCharacterMaster={(cid) => {
              if (!gameId) return
              navigate(`/g/${encodeURIComponent(gameId)}/character/${encodeURIComponent(cid)}/master`)
            }}
          />
        ) : (
          <AssetList
            title={isDemo ? '演示角色套件' : '人物列表'}
            items={assetListItems}
            selectedId={isDemo ? demoPresetId : routeAssetId}
            onSelect={handleSelectCharacter}
            onCreate={isDemo ? undefined : () => void handleCreateCharacter()}
            createLabel="新建人物"
            createDisabled={isDemo}
            createDisabledReason="演示模式请先配置 API Key"
            onDelete={isDemo ? undefined : handleDeleteCharacter}
            searchPlaceholder={isDemo ? '筛选演示预设…' : '搜索角色名或标签…'}
            loading={!isDemo && charListQuery.isLoading}
          />
        )
      }
      inspector={
        <InspectorTabs
          value={inspectorTab}
          onValueChange={setInspectorTab}
          paramsContent={paramsContent}
          postContent={
            <PostProcessTab
              processConfig={effectiveProcessConfig}
              onProcessConfigChange={setDraftProcessConfig}
              capabilities={capabilities}
              palette={
                processed.processedActiveAction.palette.length > 0
                  ? processed.processedActiveAction.palette
                  : (effectiveBible?.colorPalette ?? [])
              }
              activeMotionMeta={activeMotionMeta}
              onOpenStyleLab={
                !isDemo && stylePackId
                  ? () => navigate(`/styles/${encodeURIComponent(stylePackId)}`)
                  : undefined
              }
            />
          }
          versionsContent={
            <WorkshopVersionsTab
              entries={allVersionEntries}
              formatSlotLabel={formatCharacterVersionSlotLabel}
              disabled={isDemo}
              disabledReason={
                isDemo
                  ? '演示模式仅展示内置范例版本，配置 API Key 后支持版本切换与星标保护'
                  : undefined
              }
              emptyText="生成立绘、定妆、8 向锚点或动作后，每个槽位版本与批次都会自动保存于此。"
              onActivate={(entry) => handleActivateVersion(entry.id)}
              onToggleStar={(entry, starred) => handleToggleStarVersion(entry.id, starred)}
              onDelete={(entry) => handleDeleteVersion(entry.id)}
            />
          }
          exportContent={
            activeView?.master || processed.processedMaster ? (
              <CharacterExportTab
                characterName={draftName || activeView?.name || 'character'}
                bible={draftBible}
                activeAction={activeAction}
                isActiveLooping={isActiveLooping}
                framesByDir={processed.processedActiveAction.framesByDir}
                palette={processed.processedActiveAction.palette}
                frameCount={draftConfig.actionFrameCount}
                frameSize={processed.activeActionFrameSize}
                fps={activeFps}
                isHdSmooth={isHdSmooth}
                demoMode={isDemo}
                onResolveExtraExportActions={handleResolveExtraExportActions}
                onSyncExportToDisk={handleSyncExportToDisk}
                lastSyncResult={lastSyncResult}
              />
            ) : undefined
          }
          tabsMeta={{
            versions: {
              badge: allVersionEntries.length > 0 ? allVersionEntries.length : undefined,
            },
            export:
              activeView?.master || processed.processedMaster
                ? undefined
                : {
                    disabled: true,
                    disabledReason: '请先在人物工坊第 ③ 步生成正面定妆图后再导出',
                  },
          }}
          footer={inspectorFooter}
        />
      }
    >
      {motionNeedsMaster && activeView ? (
        <div className="flex min-h-[360px] items-center justify-center p-6">
          <EmptyState
            icon={<Clapperboard className="h-6 w-6 text-indigo-300" aria-hidden="true" />}
            title={`「${activeView.name}」尚未完成正面定妆`}
            description="动作工坊的 8 向锚点与序列帧动画需要以正面定妆图为基准。请先在人物工坊完成定妆，完成后即可直接返回这里制作动作。"
            actionLabel="去人物工坊完成定妆"
            onAction={() => {
              if (!gameId) return
              navigate(
                `/g/${encodeURIComponent(gameId)}/character/${encodeURIComponent(activeView.id)}/master`
              )
            }}
          />
        </div>
      ) : (
        <>
          {currentStep === 'design' && (
            <DesignStep
              key={activeCharacterId || 'design'}
              characterId={activeCharacterId}
              characterName={draftName}
              onCharacterNameChange={setDraftName}
              config={draftConfig}
              onConfigChange={setDraftConfig}
              bible={draftBible}
              onBibleChange={setDraftBible}
              boundStylePack={boundStylePack}
              hasPortrait={Boolean(activeView?.portraits?.length)}
              hasMaster={Boolean(activeView?.progress.hasMaster)}
              demoMode={isDemo}
              bibleJob={jobsState.bibleJob}
              activeJobs={jobsState.activeJobs}
              onRegenerateBible={handleRegenerateBible}
              onCancelJob={jobsState.cancelJob}
              onGoToPortrait={() => handleSelectStep('portrait')}
              onGoToMaster={() => handleSelectStep('master')}
            />
          )}

          {currentStep === 'portrait' && (
            <PortraitStep
              key={activeCharacterId || 'portrait'}
              characterId={activeCharacterId}
              characterName={draftName || activeView?.name || '新角色'}
              characterPrompt={draftConfig.prompt}
              hasMaster={Boolean(activeView?.progress.hasMaster)}
              portraits={activeView?.portraits ?? []}
              boundStylePack={boundStylePack}
              imageSize={masterImageSize}
              demoMode={isDemo}
              portraitJob={jobsState.portraitJob}
              activeJobs={jobsState.activeJobs}
              onGeneratePortrait={handleGeneratePortrait}
              onDeletePortrait={handleDeletePortrait}
              onCancelJob={jobsState.cancelJob}
              onGoToMaster={() => handleSelectStep('master')}
            />
          )}

          {currentStep === 'master' && (
            <MasterStep
              key={activeCharacterId || 'master'}
              characterId={activeCharacterId}
              characterName={draftName || activeView?.name || '新角色'}
              rawMasterUrl={activeView?.master?.imageUrl ?? null}
              rawMasterBuf={rawMasterBuf}
              processedMaster={processed.processedMaster}
              processConfig={processed.effectiveProcessConfig}
              chromaHex={activeView?.chromaHex ?? '#FF00FF'}
              imageSize={masterImageSize}
              heightScale={draftConfig.heightScale ?? 1.0}
              canonicalBodyPx={processed.canonicalBodyPx}
              standardBodyPx={processed.standardBodyPx}
              isHdSmooth={isHdSmooth}
              demoMode={isDemo}
              boundStylePack={boundStylePack}
              peerCharacters={peerCharacters}
              masterEntryAudit={effectiveMasterAudit}
              isAuditRunning={isDemo ? demoAuditRunning : Boolean(jobsState.auditJob)}
              onRunAudit={handleRunMasterAudit}
              editJob={jobsState.masterJob?.kind === 'character.editMaster' ? jobsState.masterJob : null}
              masterJob={jobsState.masterJob}
              variantJob={jobsState.variantJob}
              onEditMaster={handleEditMaster}
              variants={activeView?.variants ?? []}
              onGenerateVariant={handleGenerateVariant}
              onDeleteVariant={handleDeleteVariant}
              onForkVariant={handleForkVariant}
              masterVersions={masterVersions}
              activeMasterVersionId={activeView?.master?.versionId ?? null}
              primaryPortrait={primaryPortrait}
              onActivateVersion={handleActivateVersion}
              onToggleStarVersion={handleToggleStarVersion}
              onDeleteVersion={handleDeleteVersion}
              onGoToRefine={() => {
                setRefineSelection({ tool: 'ruler', targetKind: 'master', direction: 'S' })
                handleEnterMotionWorkshop('refine')
              }}
              onEnterMotionWorkshop={() => handleEnterMotionWorkshop('anchors')}
            />
          )}

      {currentStep === 'anchors' && (
        <AnchorsStep
          directionMode={draftConfig.directionMode}
          imageSize={batchImageSize}
          processedAnchors={processed.processedAnchors}
          rawAnchorUrls={rawAnchorUrls}
          anchorCalibrations={draftCalibrations.anchors ?? {}}
          targetSize={processed.effectiveProcessConfig.targetSize}
          footMarginPx={processed.effectiveProcessConfig.footMarginPx}
          isHdSmooth={isHdSmooth}
          demoMode={isDemo}
          dirJobStates={jobsState.anchorDirJobStates}
          anchorVersionsByDir={anchorVersionsByDir}
          activeAnchorVersionIds={activeAnchorVersionIds}
          anchorsBatchVersions={anchorsBatchVersions}
          activeAnchorsBatchVersionId={
            anchorsBatchVersions.find((v) => v.isActive)?.id ?? null
          }
          onRegenerateSingleDir={handleRegenerateSingleAnchor}
          onEditSingleDir={handleEditSingleAnchor}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onGoToRefineAnchor={(dir) => {
            setRefineSelection({ tool: 'ruler', targetKind: 'anchor', direction: dir })
            handleSelectStep('refine')
          }}
        />
      )}

      {currentStep === 'actions' && (
        <ActionsStep
          characterSlug={activeView?.id ?? 'character'}
          pinnedActions={draftPinnedActions}
          activeAction={activeAction}
          onSelectAction={setActiveAction}
          onPinAndSelectMotion={(m) => void handlePinAndSelectMotion(m)}
          onUnpinAction={(act) => void handleUnpinAction(act)}
          motionCatalog={motionCatalog}
          actionReadyCounts={actionReadyCounts}
          directionMode={draftConfig.directionMode}
          perspective={draftConfig.perspective}
          motionRenderStyle={draftConfig.motionRenderStyle ?? 'openpose'}
          onMotionRenderStyleChange={(st) => patchDraftConfig({ motionRenderStyle: st })}
          currentDir={activeDirection}
          onSelectDir={setActiveDirection}
          framesByDir={processed.processedActiveAction.framesByDir}
          animatedDirs={processed.activeActionAnimatedDirs}
          frameCount={draftConfig.actionFrameCount}
          frameSize={processed.activeActionFrameSize}
          fps={activeFps}
          onFpsChange={(fps) => setDraftActionFps(activeAction, fps)}
          isHdSmooth={isHdSmooth}
          footMarginPx={processed.effectiveProcessConfig.footMarginPx}
          offsets={draftActionOffsets[activeAction] ?? {}}
          dirJobStates={jobsState.actionDirJobStates}
          activeBatchJob={
            jobsState.actionJob
              ? {
                  id: jobsState.actionJob.id,
                  label: jobsState.actionJob.title,
                  completed: jobsState.actionJob.items.filter((i) => i.state === 'succeeded').length,
                  total: jobsState.actionJob.items.length,
                }
              : null
          }
          onCancelBatchJob={
            jobsState.actionJob
              ? () => void jobsState.cancelJob(jobsState.actionJob!.id)
              : undefined
          }
          videoUrlByDir={videoUrlByDir}
          actionBatchVersions={actionBatchVersions}
          activeActionBatchVersionId={
            actionBatchVersions.find((v) => v.isActive)?.id ?? null
          }
          versionsByDir={actionVersionsByDir}
          activeVersionIdsByDir={activeActionVersionIdsByDir}
          demoMode={isDemo}
          onGenerateDir={(dir) => handleGenerateActions([dir])}
          onImportVideoFile={handleImportVideoFile}
          onEditFrameInRefine={(dir, frameIdx) => {
            setRefineSelection({
              tool: 'pixel',
              targetKind: 'action',
              action: activeAction,
              direction: dir,
              frameIndex: frameIdx,
            })
            handleSelectStep('refine')
          }}
          onOpenTrimmerInRefine={(dir) => {
            setRefineSelection({
              tool: 'trimmer',
              targetKind: 'action',
              action: activeAction,
              direction: dir,
            })
            handleSelectStep('refine')
          }}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onUploadMotion={isDemo ? undefined : handleUploadCustomMotion}
          onDeleteMotion={isDemo ? undefined : handleDeleteCustomMotion}
          onGoRefine={() => {
            setRefineSelection({
              tool: 'ruler',
              targetKind: readyCanonicalActionDirs.length > 0 ? 'action' : 'anchor',
              action: activeAction,
              direction: activeDirection,
            })
            handleSelectStep('refine')
          }}
          onGoPlaytest={() => handleSelectStep('playtest')}
          canPlaytest={canGoPlaytest}
        />
      )}

      {currentStep === 'refine' && (
        <RefineStep
          activeTool={refineTool}
          onSelectTool={(tool) => setRefineSelection({ tool })}
          targetKind={refineTargetKind}
          onSelectTargetKind={(kind) => setRefineSelection({ targetKind: kind })}
          pinnedActions={draftPinnedActions}
          activeAction={activeAction}
          onSelectAction={setActiveAction}
          motionCatalog={motionCatalog}
          activeDirection={activeDirection}
          onSelectDirection={setActiveDirection}
          activeFrameIndex={activeFrameIndex}
          onSelectFrameIndex={setActiveFrameIndex}
          rawMasterBuf={rawMasterBuf}
          rawAnchors={rawAnchors}
          rawActionFrames={rawActionFrames[activeAction] ?? {}}
          processedActionFrames={processed.processedActiveAction.framesByDir}
          actionPalette={processed.processedActiveAction.palette}
          actionOffsets={draftActionOffsets[activeAction] ?? {}}
          masterChroma={activeView?.chromaHex ?? '#FF00FF'}
          anchorChromaByDir={anchorChromaByDir}
          actionChromaByDir={actionChromaByDir}
          processConfig={processed.effectiveProcessConfig}
          canonicalBodyPx={processed.canonicalBodyPx}
          standardBodyPx={processed.standardBodyPx}
          calibrations={draftCalibrations}
          videoUrlByDir={videoUrlByDir}
          videoMetaByDir={videoMetaByDir}
          actionFrameCount={draftConfig.actionFrameCount}
          actionFps={activeFps}
          qaReport={activeView?.lastQaReport ?? null}
          qaRunning={Boolean(jobsState.qaJob)}
          onRunQa={handleRunQa}
          demoMode={isDemo}
          isAiCalibrateRunning={Boolean(jobsState.calibrateJob)}
          onRunSingleAiCalibration={handleRunSingleAiCalibration}
          onApplyCalibration={handleApplyCalibration}
          onApplyFrameEdit={handleApplyFrameEdit}
          onResetFrameEdit={handleResetFrameEdit}
          onApplyVideoTrim={handleApplyVideoTrim}
          canGoPlaytest={canGoPlaytest}
          onGoPlaytest={() => handleSelectStep('playtest')}
        />
      )}

      {currentStep === 'playtest' && (
        <PlaytestStep
          runtime={processed.runtime}
          worldMetrics={processed.worldMetrics}
          onRequestAction={(act) => {
            if (!isDemo) serverBuffers.requestAction(act)
          }}
        />
      )}
        </>
      )}
    </WorkshopShell>
  )
}
