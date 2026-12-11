import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Loader2, Map as MapIcon, Plus } from 'lucide-react'
import {
  Navigate,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from 'react-router'
import { toast } from 'sonner'
import {
  getFirstAccessibleStep,
  isValidStepId,
  resolveSteps,
  SCENE_STEPS,
  type SceneProgress,
  type SceneStepId,
} from '@shared/pipelines'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  normalizeStyleCapabilities,
  resolveWorldMetrics,
  type GeminiImageSize,
  type RelightMoodId,
  type SceneAutoTileMode,
  type SceneLayerAsset,
  type SceneProject,
  type SyncExportConfig,
  type SyncExportResult,
} from '@shared/types'
import { usePrefsStore } from '@/app/prefsStore'
import { syncExportFiles } from '@/app/syncExportClient'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'
import { sendKeepaliveJson } from '@/app/keepaliveClient'
import { uploadFile } from '@/app/uploadFile'
import { EmptyState } from '@/components/EmptyState'
import type { VersionPanelEntry } from '@/components/VersionPanel'
import { Button } from '@/components/ui/button'
import { formatErrorMessage } from '@/lib/format'
import { RELIGHT_MOOD_PRESETS } from '@/lib/relight2d'
import type { AppShellContext } from '@/shell/AppShell'
import { AssetList, type AssetListItem } from '@/shell/AssetList'
import { InspectorTabs, type InspectorTabId } from '@/shell/InspectorTabs'
import { WorkshopShell } from '@/shell/WorkshopShell'
import type { ExtractObjectsPayload } from './components/ObjectExtractorPanel'
import type { TileSeamAxis } from './components/TilePreviewPanel'
import { useSceneJobs } from './hooks/useSceneJobs'
import { SceneExportTab } from './inspector/SceneExportTab'
import { SceneParamsTab } from './inspector/SceneParamsTab'
import { ScenePostRelightTab } from './inspector/ScenePostRelightTab'
import { SceneVersionsTab } from './inspector/SceneVersionsTab'
import {
  buildSceneExportFiles,
  dataUrlToBlob,
} from './sceneHelpers'
import { LayersStep } from './steps/LayersStep'
import { MasterStep, type MasterStageTab } from './steps/MasterStep'
import { PlaytestStep } from './steps/PlaytestStep'

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'error'

interface SceneDraftRelightSettings {
  moodId?: RelightMoodId
  lanternOn?: boolean
  ambientIntensity?: number
  lightIntensity?: number
  parallaxStrength?: number
  walkableMinY?: number
  walkableMaxY?: number
}

type SceneDraftSnapshot = SceneProject & {
  relightMood?: RelightMoodId
  relightSettings?: SceneDraftRelightSettings
}

function buildSceneUpdatePayload(gameId: string, snapshot: SceneDraftSnapshot) {
  return {
    gameId,
    id: snapshot.id,
    name: snapshot.name.trim() || '未命名场景',
    aspectRatio: snapshot.aspectRatio,
    sceneHeightHeroes: snapshot.sceneHeightHeroes,
    tileSpanUnits: snapshot.tileSpanUnits,
    masterPrompt: snapshot.masterPrompt.slice(0, 2000),
    tilePrompt: snapshot.tilePrompt.slice(0, 2000),
    ...(snapshot.relightMood !== undefined ? { relightMood: snapshot.relightMood } : {}),
    ...(snapshot.relightSettings !== undefined
      ? { relightSettings: snapshot.relightSettings }
      : {}),
    layers: snapshot.layers.map((l) => ({
      id: l.id,
      index: l.index,
      label: l.label,
      role: l.role,
      isOpaque: l.isOpaque,
      transparentRatio: l.transparentRatio,
      parallaxSpeed: l.parallaxSpeed,
      visible: l.visible,
      inFrontOfCharacter: l.inFrontOfCharacter,
    })),
  }
}

function createFallbackScene(stylePackId: string | null = null): SceneProject {
  const now = new Date().toISOString()
  return {
    version: 1,
    id: '',
    name: '新建场景包',
    stylePackId,
    perspective: 'topdown_34',
    aspectRatio: '16:9',
    masterPrompt: '',
    tilePrompt: '',
    layers: [],
    props: [],
    lastAudit: null,
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * Unified 3-Step Scene Workshop (① 定调 master → ② 分层 layers → ③ 试跑 playtest).
 * Built on `WorkshopShell` + `StepRail` + `AssetList` + `InspectorTabs`,
 * backed by `trpc.scene.*`, `versionStore` (with atomic `layers` batch rollback),
 * game-scoped SSE background jobs (6-stage decompose progress & partial relight retry),
 * L-013 Retina tile / 47-tile blob / WebGL2 playtest canvases, and `useCharacterRuntime`.
 */
export function SceneWorkshop() {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const params = useParams()
  const { openSettings } = useOutletContext<AppShellContext>()
  const setStoredInspectorTab = usePrefsStore((s) => s.setInspectorTab)

  const gameId = params.gameId ?? null
  const isNewRoute = /\/scene\/new\/?$/.test(location.pathname)
  const rawAssetOrStep = !isNewRoute ? (params.assetId ?? params.segment1 ?? null) : null
  const rawExplicitStep = !isNewRoute ? (params.step ?? null) : null

  const segmentIsStepOnly = Boolean(
    rawAssetOrStep && !rawExplicitStep && isValidStepId(SCENE_STEPS, rawAssetOrStep)
  )
  const routeSceneId = segmentIsStepOnly ? null : rawAssetOrStep
  const requestedStep: SceneStepId =
    rawExplicitStep && isValidStepId(SCENE_STEPS, rawExplicitStep)
      ? rawExplicitStep
      : segmentIsStepOnly && rawAssetOrStep && isValidStepId(SCENE_STEPS, rawAssetOrStep)
        ? rawAssetOrStep
        : 'master'

  // ---------------- Core Queries (ALL Hooks strictly before any early return!) ----------------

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

  const sceneListQuery = useQuery({
    ...trpcApi.scene.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 8_000,
  })

  const charactersQuery = useQuery({
    ...trpcApi.character.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const sceneSummaries = sceneListQuery.data ?? []
  const lastOpenedSceneId = gameQuery.data?.game.lastOpenedSceneId ?? null

  const resolvedSceneId = useMemo(() => {
    if (isNewRoute) return null
    if (routeSceneId) return routeSceneId
    if (lastOpenedSceneId && sceneSummaries.some((s) => s.id === lastOpenedSceneId)) {
      return lastOpenedSceneId
    }
    return sceneSummaries[0]?.id ?? null
  }, [isNewRoute, routeSceneId, lastOpenedSceneId, sceneSummaries])

  const sceneGetQuery = useQuery({
    ...trpcApi.scene.get.queryOptions({
      gameId: gameId ?? '__none__',
      id: resolvedSceneId ?? '__none__',
      recordLastOpened: true,
    }),
    enabled: Boolean(gameId && resolvedSceneId),
    staleTime: 4_000,
  })

  const isApiConfigured = Boolean(statusQuery.data?.configured)
  const demoMode = !isApiConfigured

  const activeStylePack = stylePackQuery.data ?? null
  const isPixelStyle = activeStylePack?.fusion.artRoute === 'pixel'
  const effectiveCapabilities = useMemo(() => {
    if (activeStylePack) {
      return normalizeStyleCapabilities(
        activeStylePack.fusion.artRoute,
        activeStylePack.capabilities,
        activeStylePack.techSpecs.defaultSpriteSize
      )
    }
    return isPixelStyle ? DEFAULT_PIXEL_STYLE_CAPABILITIES : DEFAULT_HD_STYLE_CAPABILITIES
  }, [activeStylePack, isPixelStyle])

  const worldMetrics = useMemo(
    () => resolveWorldMetrics(activeStylePack, isPixelStyle),
    [activeStylePack, isPixelStyle]
  )

  const allowSceneRelight = effectiveCapabilities.allowSceneRelight

  // ---------------- Background Jobs (`games/<gameId>/_jobs/`) ----------------

  const jobsState = useSceneJobs(gameId, resolvedSceneId, demoMode)

  // ---------------- Local UI & Draft States ----------------

  const serverView = sceneGetQuery.data ?? null

  const [draftScene, setDraftScene] = useState<SceneDraftSnapshot | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId | undefined>(undefined)
  const [masterStageTab, setMasterStageTab] = useState<MasterStageTab>('master')

  const [imageSize, setImageSize] = useState<GeminiImageSize>('1K')
  const [matchMasterForTile, setMatchMasterForTile] = useState(true)
  const [autoTileMode, setAutoTileMode] = useState<SceneAutoTileMode>('island_3x3')
  const [autoTilePrompt, setAutoTilePrompt] = useState('')
  const [decomposeCount, setDecomposeCount] = useState<number | 'auto'>('auto')

  const [relightMood, setRelightMood] = useState<RelightMoodId>('off')
  const [lanternOn, setLanternOn] = useState(false)
  const [showRulerOverlay, setShowRulerOverlay] = useState(false)
  const [showHitbox, setShowHitbox] = useState(false)
  const [showShadow, setShowShadow] = useState(true)
  const [charScale, setCharScale] = useState(1.0)

  const [submittingJob, setSubmittingJob] = useState(false)
  const [uploadingAsset, setUploadingAsset] = useState(false)
  const [recomputingAudit, setRecomputingAudit] = useState(false)
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null)
  const [promotedObjectIds, setPromotedObjectIds] = useState<Record<string, string>>({})
  const [creatingNewError, setCreatingNewError] = useState<string | null>(null)

  // Sync default imageSize from server model settings once
  const initializedImageSizeRef = useRef(false)
  useEffect(() => {
    if (initializedImageSizeRef.current) return
    const srvSize = statusQuery.data?.models?.imageSize
    if (srvSize === '1K' || srvSize === '2K' || srvSize === '4K') {
      initializedImageSizeRef.current = true
      setImageSize(srvSize)
    }
  }, [statusQuery.data?.models?.imageSize])

  // ---------------- `/g/:gameId/scene/new` Auto-Create Handler ----------------

  const creatingNewRef = useRef(false)
  useEffect(() => {
    if (!isNewRoute || !gameId) {
      creatingNewRef.current = false
      return
    }
    if (creatingNewRef.current) return
    creatingNewRef.current = true
    setCreatingNewError(null)

    void (async () => {
      try {
        const created = await trpcClient.scene.create.mutate({
          gameId,
          name: `关卡场景 ${sceneSummaries.length + 1}`,
          aspectRatio: '16:9',
        })
        await queryClient.invalidateQueries({
          queryKey: trpc.scene.list.queryKey({ gameId }),
        })
        toast.success(`已新建场景「${created.name}」`)
        navigate(
          `/g/${encodeURIComponent(gameId)}/scene/${encodeURIComponent(created.id)}/master`,
          { replace: true }
        )
      } catch (err) {
        const msg = formatErrorMessage(err)
        setCreatingNewError(msg)
        toast.error('新建场景失败', { description: msg })
      }
    })()
  }, [isNewRoute, gameId, navigate, queryClient, sceneSummaries.length])

  // ---------------- Draft Editing & Debounced Auto-Save ----------------

  const draftRef = useRef<SceneDraftSnapshot | null>(null)
  const isDirtyRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)
  const inFlightSaveRef = useRef<Promise<void> | null>(null)

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
  }, [])

  const invalidateSceneCaches = useCallback(
    async (sceneId?: string | null) => {
      if (!gameId) return
      await queryClient.invalidateQueries({
        queryKey: trpc.scene.list.queryKey({ gameId }),
      })
      if (sceneId) {
        await queryClient.invalidateQueries({
          queryKey: trpc.scene.get.queryKey({ gameId, id: sceneId }),
        })
      } else {
        await queryClient.invalidateQueries({
          queryKey: trpc.scene.get.queryKey(),
        })
      }
    },
    [gameId, queryClient]
  )

  const persistSceneSnapshot = useCallback(
    async (snapshot: SceneDraftSnapshot) => {
      if (!gameId || !snapshot.id) return
      const previous = inFlightSaveRef.current
      const promise = (async () => {
        if (previous) {
          await previous.catch(() => {})
        }
        if (draftRef.current?.id === snapshot.id) {
          setSaveStatus('saving')
        }
        try {
          const updated = await trpcClient.scene.update.mutate(
            buildSceneUpdatePayload(gameId, snapshot)
          )
          queryClient.setQueryData(
            trpc.scene.get.queryKey({ gameId, id: updated.id, recordLastOpened: true }),
            (prev: typeof serverView | undefined) =>
              prev
                ? { ...updated, downstreamReferences: prev.downstreamReferences }
                : { ...updated, downstreamReferences: [] }
          )
          void queryClient.invalidateQueries({
            queryKey: trpc.scene.list.queryKey({ gameId }),
          })
          if (draftRef.current?.id === updated.id) {
            if (!isDirtyRef.current) {
              draftRef.current = updated
              setDraftScene(updated)
            }
            setSaveStatus(isDirtyRef.current ? 'dirty' : 'idle')
          }
        } catch (err) {
          if (draftRef.current?.id === snapshot.id) {
            setSaveStatus('error')
          }
          toast.error('保存场景草稿失败', { description: formatErrorMessage(err) })
        }
      })()
      inFlightSaveRef.current = promise
      await promise
      if (inFlightSaveRef.current === promise) {
        inFlightSaveRef.current = null
      }
    },
    [gameId, queryClient]
  )

  const flushPendingDraft = useCallback(async () => {
    clearSaveTimer()
    if (isDirtyRef.current && draftRef.current?.id) {
      const snap = draftRef.current
      isDirtyRef.current = false
      await persistSceneSnapshot(snap)
    } else if (inFlightSaveRef.current) {
      await inFlightSaveRef.current
    }
  }, [clearSaveTimer, persistSceneSnapshot])

  // Hydrate draft whenever serverView changes (flush outgoing scene before resetting dirty flag)
  useEffect(() => {
    if (!serverView) {
      if (!resolvedSceneId) {
        if (isDirtyRef.current && draftRef.current?.id) {
          const outgoing = draftRef.current
          clearSaveTimer()
          isDirtyRef.current = false
          void persistSceneSnapshot(outgoing)
        } else {
          isDirtyRef.current = false
        }
        draftRef.current = null
        setDraftScene(null)
        setSaveStatus('idle')
      }
      return
    }
    const switchedScene = draftRef.current?.id !== serverView.id
    if (switchedScene) {
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id) {
        const outgoing = draftRef.current
        isDirtyRef.current = false
        void persistSceneSnapshot(outgoing)
      } else {
        isDirtyRef.current = false
      }
      draftRef.current = serverView
      setDraftScene(serverView)
      setSaveStatus('idle')
      setRelightMood(serverView.relightMood ?? 'off')
      setLanternOn(Boolean(serverView.relightSettings?.lanternOn))
      if (serverView.autoTile?.mode) {
        setAutoTileMode(serverView.autoTile.mode)
      }
      return
    }
    // Same scene refreshed from server (e.g. after job finished): merge server-generated fields without clobbering active typing
    if (!isDirtyRef.current) {
      draftRef.current = serverView
      setDraftScene(serverView)
    } else if (draftRef.current) {
      const merged: SceneDraftSnapshot = {
        ...serverView,
        name: draftRef.current.name,
        aspectRatio: draftRef.current.aspectRatio,
        masterPrompt: draftRef.current.masterPrompt,
        tilePrompt: draftRef.current.tilePrompt,
        sceneHeightHeroes: draftRef.current.sceneHeightHeroes,
        tileSpanUnits: draftRef.current.tileSpanUnits,
        relightMood: draftRef.current.relightMood,
        relightSettings: draftRef.current.relightSettings,
      }
      draftRef.current = merged
      setDraftScene(merged)
    }
  }, [serverView, resolvedSceneId, clearSaveTimer, persistSceneSnapshot])

  // Flush dirty edits on `pagehide` (keepalive) and SPA unmount (includes layers & relight settings)
  useEffect(() => {
    const flushOnPageHide = () => {
      if (!isDirtyRef.current || !draftRef.current?.id || !gameId) return
      const snap = draftRef.current
      const payload = buildSceneUpdatePayload(gameId, snap)
      const fallbackPayload = {
        gameId,
        id: snap.id,
        name: payload.name,
        aspectRatio: payload.aspectRatio,
        sceneHeightHeroes: payload.sceneHeightHeroes,
        tileSpanUnits: payload.tileSpanUnits,
        masterPrompt: payload.masterPrompt,
        tilePrompt: payload.tilePrompt,
      }
      clearSaveTimer()
      sendKeepaliveJson('/api/trpc/scene.update', payload, {
        fallbackPayload,
        label: `scene.update(${snap.id})`,
      })
    }

    window.addEventListener('pagehide', flushOnPageHide)
    return () => {
      window.removeEventListener('pagehide', flushOnPageHide)
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id && gameId) {
        const snap = draftRef.current
        isDirtyRef.current = false
        void trpcClient.scene.update.mutate(buildSceneUpdatePayload(gameId, snap)).catch((err) => {
          console.warn('[SceneWorkshop] Failed to flush scene draft on unmount:', err)
        })
      }
    }
  }, [clearSaveTimer, gameId])

  const activeScene: SceneProject = useMemo(
    () => draftScene ?? serverView ?? createFallbackScene(stylePackId),
    [draftScene, serverView, stylePackId]
  )

  const handlePatchDraft = useCallback(
    (patch: Partial<SceneDraftSnapshot>) => {
      const base: SceneDraftSnapshot | null = draftRef.current ?? serverView
      if (!base) return
      const next: SceneDraftSnapshot = { ...base, ...patch }
      draftRef.current = next
      setDraftScene(next)
      isDirtyRef.current = true
      setSaveStatus('dirty')
      clearSaveTimer()
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        if (!isDirtyRef.current || !draftRef.current?.id) return
        const snap = draftRef.current
        isDirtyRef.current = false
        void persistSceneSnapshot(snap)
      }, 600)
    },
    [serverView, clearSaveTimer, persistSceneSnapshot]
  )

  const handleRelightMoodChange = useCallback(
    (mood: RelightMoodId) => {
      setRelightMood(mood)
      const base: SceneDraftSnapshot | null = draftRef.current ?? serverView
      if (!base?.id) return
      const currentLantern = base.relightSettings?.lanternOn ?? lanternOn
      handlePatchDraft({
        relightMood: mood,
        relightSettings: {
          ...(base.relightSettings ?? {}),
          moodId: mood,
          lanternOn: currentLantern,
        },
      })
    },
    [serverView, lanternOn, handlePatchDraft]
  )

  const handleLanternChange = useCallback(
    (next: boolean) => {
      setLanternOn(next)
      const base: SceneDraftSnapshot | null = draftRef.current ?? serverView
      if (!base?.id) return
      const currentMood = base.relightMood ?? relightMood
      handlePatchDraft({
        relightSettings: {
          ...(base.relightSettings ?? {}),
          moodId: currentMood,
          lanternOn: next,
        },
      })
    },
    [serverView, relightMood, handlePatchDraft]
  )

  const handleUpdateLayer = useCallback(
    (layerId: string, patch: Partial<SceneLayerAsset>) => {
      const base = draftRef.current ?? serverView
      if (!base) return
      const nextLayers = base.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l))
      handlePatchDraft({ layers: nextLayers })
    },
    [serverView, handlePatchDraft]
  )

  const handleMoveLayerOrder = useCallback(
    (layerId: string, delta: -1 | 1) => {
      const base = draftRef.current ?? serverView
      if (!base) return
      const idx = base.layers.findIndex((l) => l.id === layerId)
      if (idx < 0) return
      const targetIdx = idx + delta
      if (targetIdx < 0 || targetIdx >= base.layers.length) return
      if (base.layers[idx].isOpaque || base.layers[targetIdx].isOpaque) return
      const next = [...base.layers]
      const [moved] = next.splice(idx, 1)
      next.splice(targetIdx, 0, moved)
      const reindexed = next.map((l, i) => ({ ...l, index: i }))
      handlePatchDraft({ layers: reindexed })
    },
    [serverView, handlePatchDraft]
  )

  // ---------------- Progress & Step Resolution ----------------

  const sceneProgress = useMemo<SceneProgress>(() => {
    if (serverView?.progress) return serverView.progress
    return {
      hasMaster: Boolean(activeScene.masterUrl || activeScene.tileUrl),
      hasLayers: activeScene.layers.length > 0,
      hasPlaytested: Boolean(serverView?.hasPlaytested),
    }
  }, [serverView?.progress, serverView?.hasPlaytested, activeScene.masterUrl, activeScene.tileUrl, activeScene.layers.length])

  const resolvedSteps = useMemo(
    () => resolveSteps(SCENE_STEPS, sceneProgress),
    [sceneProgress]
  )

  const requestedStepState = useMemo(
    () => resolvedSteps.find((s) => s.id === requestedStep),
    [resolvedSteps, requestedStep]
  )

  const effectiveStep: SceneStepId =
    !resolvedSceneId && requestedStepState?.state === 'locked'
      ? ((getFirstAccessibleStep(resolvedSteps)?.id as SceneStepId | undefined) ?? 'master')
      : requestedStep

  // Mark `hasPlaytested` once user visits playtest step on a ready scene
  const markedPlaytestSceneIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      requestedStep !== 'playtest' ||
      !gameId ||
      !serverView?.id ||
      serverView.hasPlaytested ||
      !sceneProgress.hasMaster ||
      markedPlaytestSceneIdRef.current === serverView.id
    ) {
      return
    }
    markedPlaytestSceneIdRef.current = serverView.id
    void trpcClient.scene.update
      .mutate({
        gameId,
        id: serverView.id,
        hasPlaytested: true,
      })
      .then(() => invalidateSceneCaches(serverView.id))
      .catch(() => {})
  }, [requestedStep, gameId, serverView?.id, serverView?.hasPlaytested, sceneProgress.hasMaster, invalidateSceneCaches])

  // ---------------- Version Entries & Slot Lookups ----------------

  const allVersions = useMemo<VersionPanelEntry[]>(
    () => (serverView?.versions ?? []) as VersionPanelEntry[],
    [serverView?.versions]
  )

  const activeBySlot = useMemo<Record<string, string | undefined>>(() => {
    const map: Record<string, string | undefined> = {}
    const av = serverView?.activeVersions
    if (!av) return map
    if (av.master) map.master = av.master
    if (av.tile) map.tile = av.tile
    if (av.layersBatch) map.layers = av.layersBatch
    for (const [mode, vid] of Object.entries(av.autoTiles ?? {})) {
      if (vid) map[`autotile:${mode}`] = vid
    }
    for (const [lid, vid] of Object.entries(av.layers ?? {})) {
      if (vid) map[`layer:${lid}`] = vid
    }
    for (const [lid, vid] of Object.entries(av.relight ?? {})) {
      if (vid) map[`relight:${lid}`] = vid
    }
    for (const [oid, vid] of Object.entries(av.objects ?? {})) {
      if (vid) map[`object:${oid}`] = vid
    }
    return map
  }, [serverView?.activeVersions])

  const masterVersions = useMemo(
    () => allVersions.filter((v) => v.slot === 'master'),
    [allVersions]
  )
  const tileVersions = useMemo(
    () => allVersions.filter((v) => v.slot === 'tile'),
    [allVersions]
  )
  const currentAutotileSlot = `autotile:${activeScene.autoTile?.mode ?? autoTileMode}`
  const autotileVersions = useMemo(
    () => allVersions.filter((v) => v.slot === currentAutotileSlot),
    [allVersions, currentAutotileSlot]
  )
  const layerVersionsById = useMemo(() => {
    const map: Record<string, VersionPanelEntry[]> = {}
    for (const v of allVersions) {
      if (!v.slot.startsWith('layer:')) continue
      const lid = v.slot.slice('layer:'.length)
      if (!map[lid]) map[lid] = []
      map[lid].push(v)
    }
    return map
  }, [allVersions])

  const layersBatchCount = useMemo(
    () => allVersions.filter((v) => v.slot === 'layers').length,
    [allVersions]
  )

  const relightLayerUrls = useMemo(() => {
    const map: Record<string, string> = {}
    for (const [lid, info] of Object.entries(serverView?.relightLayers ?? {})) {
      const url = info.imageUrl || info.normalUrl
      if (url) map[lid] = url
    }
    return map
  }, [serverView?.relightLayers])

  const relightLayerPreviews = useMemo(() => {
    const layerLabels: Record<string, string> = { master: '整图 PBR' }
    for (const l of activeScene.layers) layerLabels[l.id] = l.label
    return Object.entries(serverView?.relightLayers ?? {})
      .filter(([, info]) => Boolean(info.imageUrl || info.normalUrl))
      .map(([lid, info]) => {
        const mId = info.moodId as RelightMoodId | undefined
        return {
          layerId: lid,
          label: layerLabels[lid] || info.label || lid,
          moodLabel: mId && RELIGHT_MOOD_PRESETS[mId] ? RELIGHT_MOOD_PRESETS[mId].labelZh : info.moodId,
          imageUrl: info.imageUrl,
          normalUrl: info.normalUrl,
        }
      })
  }, [serverView?.relightLayers, activeScene.layers])

  // ---------------- Navigation Helpers ----------------

  const navigateToScene = useCallback(
    (sceneId: string, step: SceneStepId = requestedStep) => {
      if (!gameId) return
      void flushPendingDraft()
      navigate(`/g/${encodeURIComponent(gameId)}/scene/${encodeURIComponent(sceneId)}/${step}`)
    },
    [gameId, requestedStep, flushPendingDraft, navigate]
  )

  const handleSelectStep = useCallback(
    (step: SceneStepId) => {
      if (!gameId || !resolvedSceneId) return
      void flushPendingDraft()
      navigate(
        `/g/${encodeURIComponent(gameId)}/scene/${encodeURIComponent(resolvedSceneId)}/${step}`
      )
    },
    [gameId, resolvedSceneId, flushPendingDraft, navigate]
  )

  const handleOpenStyleLab = useCallback(() => {
    if (activeStylePack?.id) {
      navigate(`/styles/${encodeURIComponent(activeStylePack.id)}`)
    } else {
      navigate('/styles')
    }
  }, [activeStylePack?.id, navigate])

  const handleOpenPropWorkshop = useCallback(
    (propId?: string) => {
      if (!gameId) return
      if (propId) {
        navigate(`/g/${encodeURIComponent(gameId)}/prop/${encodeURIComponent(propId)}/create`)
      } else {
        navigate(`/g/${encodeURIComponent(gameId)}/prop`)
      }
    },
    [gameId, navigate]
  )

  const openInspectorTab = useCallback(
    (tab: InspectorTabId) => {
      setStoredInspectorTab(tab)
      setInspectorTab(tab)
    },
    [setStoredInspectorTab]
  )

  // ---------------- CRUD & $0 Actions ----------------

  const handleCreateScene = useCallback(async () => {
    if (!gameId) return
    await flushPendingDraft()
    try {
      const created = await trpcClient.scene.create.mutate({
        gameId,
        name: `关卡场景 ${sceneSummaries.length + 1}`,
        aspectRatio: '16:9',
      })
      await invalidateSceneCaches(created.id)
      toast.success(`已新建场景「${created.name}」`)
      navigate(
        `/g/${encodeURIComponent(gameId)}/scene/${encodeURIComponent(created.id)}/master`
      )
    } catch (err) {
      toast.error('新建场景失败', { description: formatErrorMessage(err) })
    }
  }, [gameId, sceneSummaries.length, flushPendingDraft, invalidateSceneCaches, navigate])

  const handleDeleteScene = useCallback(
    async (id: string) => {
      if (!gameId) return
      try {
        await trpcClient.scene.delete.mutate({ gameId, id })
        await queryClient.invalidateQueries({
          queryKey: trpc.scene.list.queryKey({ gameId }),
        })
        toast.info('已删除场景')
        if (id === resolvedSceneId) {
          const remaining = sceneSummaries.filter((s) => s.id !== id)
          if (remaining.length > 0) {
            navigate(
              `/g/${encodeURIComponent(gameId)}/scene/${encodeURIComponent(remaining[0].id)}/master`,
              { replace: true }
            )
          } else {
            navigate(`/g/${encodeURIComponent(gameId)}/scene`, { replace: true })
          }
        }
      } catch (err) {
        toast.error('无法删除场景', { description: formatErrorMessage(err) })
        throw err
      }
    },
    [gameId, resolvedSceneId, sceneSummaries, queryClient, navigate]
  )

  const handleUploadAsset = useCallback(
    async (target: 'master' | 'tile', file: File) => {
      if (!gameId || !activeScene.id) return
      setUploadingAsset(true)
      try {
        await flushPendingDraft()
        const uploaded = await uploadFile(file, gameId, {
          filename: file.name,
          contentType: file.type || 'image/png',
        })
        await trpcClient.scene.uploadAsset.mutate({
          gameId,
          id: activeScene.id,
          uploadId: uploaded.uploadId,
          target,
          aspectRatio: target === 'master' ? activeScene.aspectRatio : undefined,
        })
        await invalidateSceneCaches(activeScene.id)
        toast.success(target === 'master' ? '已上传并保存为定调图新版本' : '已上传并保存为无缝地砖新版本')
      } catch (err) {
        toast.error('上传图片失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingAsset(false)
      }
    },
    [gameId, activeScene.id, activeScene.aspectRatio, flushPendingDraft, invalidateSceneCaches]
  )

  const handleRecomputeAudit = useCallback(
    async (options: { applyOpticalAnchoring?: boolean; runVisionAudit?: boolean }) => {
      if (!gameId || !activeScene.id) return
      setRecomputingAudit(true)
      try {
        await flushPendingDraft()
        const res = await trpcClient.scene.recomputeAudit.mutate({
          gameId,
          id: activeScene.id,
          applyOpticalAnchoring: options.applyOpticalAnchoring,
          runVisionAudit: options.runVisionAudit,
        })
        await invalidateSceneCaches(activeScene.id)
        toast.success(
          options.applyOpticalAnchoring
            ? '光学锚定与 5× 热力图已刷新 ($0)'
            : '本地像素重叠体检与回叠热力图已刷新 ($0)',
          { description: res.audit?.summary }
        )
      } catch (err) {
        toast.error('本地重算审计失败', { description: formatErrorMessage(err) })
      } finally {
        setRecomputingAudit(false)
      }
    },
    [gameId, activeScene.id, flushPendingDraft, invalidateSceneCaches]
  )

  const handleDeleteObject = useCallback(
    async (objectId: string) => {
      if (!gameId || !activeScene.id) return
      try {
        await trpcClient.scene.deleteObject.mutate({
          gameId,
          id: activeScene.id,
          objectId,
        })
        await invalidateSceneCaches(activeScene.id)
        toast.info('已删除提取物件')
      } catch (err) {
        toast.error('删除物件失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeScene.id, invalidateSceneCaches]
  )

  const handlePromoteObjectToProp = useCallback(
    async (objectId: string) => {
      if (!gameId || !activeScene.id) return
      try {
        const res = await trpcClient.scene.promoteObjectToProp.mutate({
          gameId,
          id: activeScene.id,
          objectId,
          category: 'world_prop',
        })
        setPromotedObjectIds((prev) => ({ ...prev, [objectId]: res.prop.id }))
        await invalidateSceneCaches(activeScene.id)
        toast.success(`已将「${res.prop.name}」升格为道具资产`, {
          description: '已写入跨工坊溯源关系，可在道具工坊制作状态变体、剪影体检与图集导出。',
          action: {
            label: '前往道具工坊 →',
            onClick: () => handleOpenPropWorkshop(res.prop.id),
          },
        })
      } catch (err) {
        toast.error('升格为道具失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeScene.id, invalidateSceneCaches, handleOpenPropWorkshop]
  )

  const handleActivateVersion = useCallback(
    async (entry: VersionPanelEntry) => {
      if (!gameId || !activeScene.id) return
      try {
        await flushPendingDraft()
        await trpcClient.scene.activateVersion.mutate({
          gameId,
          id: activeScene.id,
          versionId: entry.id,
        })
        await invalidateSceneCaches(activeScene.id)
        toast.success(
          entry.slot === 'layers'
            ? `已无损回退至拆层批次「${entry.label}」`
            : `已切换生效版本「${entry.label}」`
        )
      } catch (err) {
        toast.error('切换版本失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeScene.id, flushPendingDraft, invalidateSceneCaches]
  )

  const handleToggleStarVersion = useCallback(
    async (entry: VersionPanelEntry, starred: boolean) => {
      if (!gameId || !activeScene.id) return
      try {
        await trpcClient.scene.starVersion.mutate({
          gameId,
          id: activeScene.id,
          versionId: entry.id,
          starred,
        })
        await invalidateSceneCaches(activeScene.id)
      } catch (err) {
        toast.error('星标保护操作失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeScene.id, invalidateSceneCaches]
  )

  const handleDeleteVersion = useCallback(
    async (entry: VersionPanelEntry) => {
      if (!gameId || !activeScene.id) return
      try {
        await trpcClient.scene.deleteVersion.mutate({
          gameId,
          id: activeScene.id,
          versionId: entry.id,
        })
        await invalidateSceneCaches(activeScene.id)
      } catch (err) {
        toast.error('删除版本失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeScene.id, invalidateSceneCaches]
  )

  const handleSyncExport = useCallback(
    async (config: SyncExportConfig): Promise<SyncExportResult | null> => {
      if (!gameId || !activeScene.id) return null
      await flushPendingDraft()
      const files = await buildSceneExportFiles(activeScene, {
        targetEngine: config.preset,
      })
      const slug = `scene_${activeScene.id}`
      const res = await syncExportFiles({
        gameId,
        targetDir: config.targetDir,
        files,
        sendBatch: (batch) =>
          trpcClient.scene.syncExport.mutate({
            gameId,
            id: activeScene.id,
            targetDir: config.targetDir,
            createSubfolder: config.createSubfolder,
            subfolderSlug: slug,
            files: batch,
          }),
      })
      await invalidateSceneCaches(activeScene.id)
      toast.success(`已同步 ${res.writtenFiles.length} 个场景文件到本地引擎目录`, {
        description: res.outputDir,
      })
      return res
    },
    [gameId, activeScene, flushPendingDraft, invalidateSceneCaches]
  )

  // ---------------- 8 Background AI Job Triggers ----------------

  const handleGenerateMaster = useCallback(async () => {
    if (!gameId || !activeScene.id || !activeScene.masterPrompt.trim()) return
    setSubmittingJob(true)
    try {
      await flushPendingDraft()
      await trpcClient.scene.generateMaster.mutate({
        gameId,
        sceneId: activeScene.id,
        mode: 'generate',
        prompt: activeScene.masterPrompt.trim(),
        aspectRatio: activeScene.aspectRatio,
        sceneHeightHeroes: activeScene.sceneHeightHeroes,
        imageSize,
      })
      setMasterStageTab('master')
    } catch (err) {
      toast.error('启动生成场景定调图任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, activeScene, imageSize, flushPendingDraft])

  const handleEditMasterWithMask = useCallback(
    async (opts: {
      editPrompt: string
      maskDataUrl?: string | null
      markupDataUrl?: string | null
    }) => {
      if (!gameId || !activeScene.id) return
      setSubmittingJob(true)
      try {
        await flushPendingDraft()
        let maskUploadId: string | undefined
        let markupUploadId: string | undefined

        if (opts.maskDataUrl) {
          const blob = await dataUrlToBlob(opts.maskDataUrl)
          const uploaded = await uploadFile(blob, gameId, {
            filename: 'scene_master_mask.png',
            contentType: 'image/png',
          })
          maskUploadId = uploaded.uploadId
        }
        if (opts.markupDataUrl) {
          const blob = await dataUrlToBlob(opts.markupDataUrl)
          const uploaded = await uploadFile(blob, gameId, {
            filename: 'scene_master_markup.png',
            contentType: 'image/png',
          })
          markupUploadId = uploaded.uploadId
        }

        await trpcClient.scene.generateMaster.mutate({
          gameId,
          sceneId: activeScene.id,
          mode: 'edit',
          editInstruction: opts.editPrompt,
          aspectRatio: activeScene.aspectRatio,
          maskUploadId,
          markupUploadId,
          baseVersionId: serverView?.activeMasterVersionId ?? undefined,
          imageSize,
        })
      } catch (err) {
        toast.error('启动场景局部修改任务失败', { description: formatErrorMessage(err) })
      } finally {
        setSubmittingJob(false)
      }
    },
    [gameId, activeScene.id, activeScene.aspectRatio, serverView?.activeMasterVersionId, imageSize, flushPendingDraft]
  )

  const handleGenerateTile = useCallback(async () => {
    if (!gameId || !activeScene.id || !activeScene.tilePrompt.trim()) return
    setSubmittingJob(true)
    try {
      await flushPendingDraft()
      await trpcClient.scene.generateTile.mutate({
        gameId,
        sceneId: activeScene.id,
        prompt: activeScene.tilePrompt.trim(),
        matchMasterScene: matchMasterForTile,
        masterVersionId: serverView?.activeMasterVersionId ?? undefined,
        imageSize,
      })
      setMasterStageTab('tile')
    } catch (err) {
      toast.error('启动无缝地砖任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, activeScene.id, activeScene.tilePrompt, matchMasterForTile, serverView?.activeMasterVersionId, imageSize, flushPendingDraft])

  const handleFixSeam = useCallback(
    async (axis: TileSeamAxis) => {
      if (!gameId || !activeScene.id) return
      setSubmittingJob(true)
      try {
        await flushPendingDraft()
        await trpcClient.scene.fixSeam.mutate({
          gameId,
          sceneId: activeScene.id,
          axis,
          tileVersionId: serverView?.activeTileVersionId ?? undefined,
          imageSize,
        })
      } catch (err) {
        toast.error('启动地砖修缝任务失败', { description: formatErrorMessage(err) })
      } finally {
        setSubmittingJob(false)
      }
    },
    [gameId, activeScene.id, serverView?.activeTileVersionId, imageSize, flushPendingDraft]
  )

  const handleGenerateAutotile = useCallback(async () => {
    if (!gameId || !activeScene.id) return
    const prompt =
      autoTilePrompt.trim() || activeScene.tilePrompt.trim() || activeScene.masterPrompt.trim()
    if (!prompt) return
    setSubmittingJob(true)
    try {
      await flushPendingDraft()
      await trpcClient.scene.generateAutotile.mutate({
        gameId,
        sceneId: activeScene.id,
        mode: autoTileMode,
        prompt,
        matchMasterScene: matchMasterForTile,
        masterVersionId: serverView?.activeMasterVersionId ?? undefined,
        imageSize,
      })
      setMasterStageTab('auto_tile')
    } catch (err) {
      toast.error('启动自动砖任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [
    gameId,
    activeScene.id,
    activeScene.tilePrompt,
    activeScene.masterPrompt,
    autoTileMode,
    autoTilePrompt,
    matchMasterForTile,
    serverView?.activeMasterVersionId,
    imageSize,
    flushPendingDraft,
  ])

  const handleDecomposeLayers = useCallback(
    async (layerCount: number | 'auto') => {
      if (!gameId || !activeScene.id) return
      setSubmittingJob(true)
      try {
        await flushPendingDraft()
        const safeCount: 'auto' | 3 | 4 | 5 =
          layerCount === 3 || layerCount === 4 || layerCount === 5 ? layerCount : 'auto'
        await trpcClient.scene.decomposeLayers.mutate({
          gameId,
          sceneId: activeScene.id,
          layerCount: safeCount,
          masterVersionId: serverView?.activeMasterVersionId ?? undefined,
          imageSize,
        })
      } catch (err) {
        toast.error('启动场景拆层任务失败', { description: formatErrorMessage(err) })
      } finally {
        setSubmittingJob(false)
      }
    },
    [gameId, activeScene.id, serverView?.activeMasterVersionId, imageSize, flushPendingDraft]
  )

  const handleResplitLayer = useCallback(
    async (layerId: string, userInstruction?: string) => {
      if (!gameId || !activeScene.id) return
      setSubmittingJob(true)
      try {
        await flushPendingDraft()
        await trpcClient.scene.resplitLayer.mutate({
          gameId,
          sceneId: activeScene.id,
          layerId,
          userInstruction,
          applyOpticalAnchoring: true,
          masterVersionId: serverView?.activeMasterVersionId ?? undefined,
          imageSize,
        })
      } catch (err) {
        toast.error('启动单层重拆任务失败', { description: formatErrorMessage(err) })
      } finally {
        setSubmittingJob(false)
      }
    },
    [gameId, activeScene.id, serverView?.activeMasterVersionId, imageSize, flushPendingDraft]
  )

  const handleTriggerRelight = useCallback(
    async (opts?: {
      mood?: RelightMoodId | 'pbr'
      imageSize?: GeminiImageSize
      layerIds?: string[]
      includeMaster?: boolean
    }) => {
      if (!gameId || !activeScene.id) return
      setSubmittingJob(true)
      try {
        await flushPendingDraft()
        const hasExplicitLayerIds = opts?.layerIds !== undefined
        const targetLayerIds = hasExplicitLayerIds
          ? opts.layerIds
          : activeScene.layers.length > 0
            ? activeScene.layers.map((l) => l.id)
            : undefined
        const includeMaster =
          opts?.includeMaster !== undefined ? opts.includeMaster : !hasExplicitLayerIds
        await trpcClient.scene.relight.mutate({
          gameId,
          sceneId: activeScene.id,
          layerIds: targetLayerIds,
          moodId: opts?.mood ?? (relightMood === 'off' ? 'pbr' : relightMood),
          includeMaster,
          imageSize: opts?.imageSize ?? '1K',
        })
      } catch (err) {
        toast.error('启动重光照任务失败', { description: formatErrorMessage(err) })
      } finally {
        setSubmittingJob(false)
      }
    },
    [gameId, activeScene.id, activeScene.layers, relightMood, flushPendingDraft]
  )

  const handleExtractObjects = useCallback(
    async (payload: ExtractObjectsPayload) => {
      if (!gameId || !activeScene.id) return
      setSubmittingJob(true)
      try {
        await flushPendingDraft()
        let markupUploadId: string | undefined
        if (payload.markupDataUrl) {
          const blob = await dataUrlToBlob(payload.markupDataUrl)
          const uploaded = await uploadFile(blob, gameId, {
            filename: 'scene_extract_markup.png',
            contentType: 'image/png',
          })
          markupUploadId = uploaded.uploadId
        }

        if (payload.mode === 'single') {
          await trpcClient.scene.extractObjects.mutate({
            gameId,
            sceneId: activeScene.id,
            mode: 'single',
            objectName: payload.propName,
            objectHint: payload.propHint,
            markupUploadId,
            placementMode: payload.placementMode,
            removeFromBackdrop: payload.removeFromBackdrop,
            updateSceneMaster: payload.updateSceneMaster,
            masterVersionId: serverView?.activeMasterVersionId ?? undefined,
            imageSize: payload.imageSize,
          })
        } else {
          await trpcClient.scene.extractObjects.mutate({
            gameId,
            sceneId: activeScene.id,
            mode: 'batch',
            objectNames: payload.propNames,
            markupUploadId,
            removeFromBackdrop: payload.removeFromBackdrop,
            updateSceneMaster: payload.updateSceneMaster,
            masterVersionId: serverView?.activeMasterVersionId ?? undefined,
            imageSize: payload.imageSize,
          })
        }
      } catch (err) {
        toast.error('启动场景物件提取任务失败', { description: formatErrorMessage(err) })
      } finally {
        setSubmittingJob(false)
      }
    },
    [gameId, activeScene.id, serverView?.activeMasterVersionId, flushPendingDraft]
  )

  const handleRetryJob = useCallback(
    async (jobId: string) => {
      setRetryingJobId(jobId)
      try {
        await jobsState.retryJob(jobId)
        toast.info('已重新提交失败子项')
      } catch (err) {
        toast.error('重试失败子项出错', { description: formatErrorMessage(err) })
      } finally {
        setRetryingJobId(null)
      }
    },
    [jobsState]
  )

  // ---------------- Left Column: AssetList Items (hook BEFORE any early return!) ----------------

  const downstreamRefsForActive = serverView?.downstreamReferences ?? []

  const assetListItems = useMemo<AssetListItem[]>(() => {
    return sceneSummaries.map((sc) => {
      const running = jobsState.runningJobsBySceneId[sc.id]
      const steps = resolveSteps(SCENE_STEPS, sc.progress)
      const isSelected = sc.id === resolvedSceneId
      const promotedLinks = (sc.lineage ?? []).filter((l) => l.relation === 'promoted_to_prop')
      const protectedRefs = isSelected
        ? downstreamRefsForActive.map((r) => r.name)
        : promotedLinks.map((l) => l.label || l.ref.id)
      const hasProtection = protectedRefs.length > 0

      return {
        id: sc.id,
        name: sc.name,
        subtitle: [
          sc.aspectRatio,
          sc.layerCount > 0 ? `${sc.layerCount} 层` : null,
          sc.hasTile ? '含地砖' : null,
        ]
          .filter(Boolean)
          .join(' · '),
        thumbnailUrl: sc.previewUrl || sc.masterUrl || sc.tileUrl || null,
        pixelatedThumbnail: isPixelStyle,
        steps,
        runningJobsCount: running?.count,
        runningJobLabel: running?.label,
        updatedAt: sc.updatedAt,
        badge: sc.layerCount > 0 ? `${sc.layerCount}层` : undefined,
        deletable: !hasProtection,
        deleteDisabledReason: hasProtection
          ? `存在下游引用（${protectedRefs.slice(0, 2).join('、')}），受删除保护`
          : undefined,
      }
    })
  }, [sceneSummaries, jobsState.runningJobsBySceneId, resolvedSceneId, downstreamRefsForActive, isPixelStyle])

  // ---------------- Route Guards & Early Returns (STRICTLY AFTER ALL HOOKS!) ----------------

  if (!gameId) {
    return <Navigate to="/" replace />
  }

  // Redirect bare `/g/:gameId/scene` or step-only `/g/:gameId/scene/:step` to resolved scene
  if (!isNewRoute && !routeSceneId && resolvedSceneId && !sceneListQuery.isLoading) {
    return (
      <Navigate
        to={`/g/${encodeURIComponent(gameId)}/scene/${encodeURIComponent(resolvedSceneId)}/${requestedStep}`}
        replace
      />
    )
  }

  // Empty game with zero scenes: redirect deep-linked locked steps (`/layers`, `/playtest`) to `/master`
  if (
    !isNewRoute &&
    !routeSceneId &&
    !resolvedSceneId &&
    !sceneListQuery.isLoading &&
    requestedStep !== 'master'
  ) {
    return (
      <Navigate
        to={`/g/${encodeURIComponent(gameId)}/scene/master`}
        replace
      />
    )
  }

  // Redirect locked steps (e.g. deep-linking `/layers` or `/playtest` before master exists)
  if (
    !isNewRoute &&
    resolvedSceneId &&
    serverView &&
    requestedStepState?.state === 'locked'
  ) {
    const firstAccessible = getFirstAccessibleStep(resolvedSteps)
    if (firstAccessible && firstAccessible.id !== requestedStep) {
      return (
        <Navigate
          to={`/g/${encodeURIComponent(gameId)}/scene/${encodeURIComponent(resolvedSceneId)}/${firstAccessible.id}`}
          replace
        />
      )
    }
  }

  // `/g/:gameId/scene/new` spinner / error
  if (isNewRoute) {
    return (
      <main
        id="studio-main"
        className="flex flex-1 items-center justify-center bg-[#0B0E14] p-8 text-xs text-slate-400"
      >
        {creatingNewError ? (
          <div className="space-y-3 text-center">
            <p className="text-rose-300">新建场景失败：{creatingNewError}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate(`/g/${encodeURIComponent(gameId)}/scene`, { replace: true })}
            >
              返回场景工坊
            </Button>
          </div>
        ) : (
          <div className="inline-flex items-center gap-2">
            <Loader2 className="size-4 animate-spin text-cyan-400" aria-hidden="true" />
            <span>正在新建关卡场景…</span>
          </div>
        )}
      </main>
    )
  }

  const leftAssetList = (
    <AssetList
      title="场景列表"
      items={assetListItems}
      selectedId={resolvedSceneId}
      onSelect={(id) => navigateToScene(id, requestedStep)}
      onCreate={() => void handleCreateScene()}
      createLabel="新建场景"
      onDelete={handleDeleteScene}
      loading={sceneListQuery.isLoading}
      emptyText="当前游戏还没有关卡场景，点击上方「+ 新建场景」开始定调与拆层。"
      searchPlaceholder="搜索场景名称…"
    />
  )

  const rightInspector = resolvedSceneId ? (
    <InspectorTabs
      value={inspectorTab}
      onValueChange={setInspectorTab}
      tabsMeta={{
        post: { label: '后期光照' },
        versions: {
          badge: allVersions.length > 0 ? allVersions.length : undefined,
        },
      }}
      paramsContent={
        <SceneParamsTab
          scene={activeScene}
          currentStep={requestedStep}
          activeStylePack={activeStylePack}
          imageSize={imageSize}
          onImageSizeChange={setImageSize}
          matchMasterForTile={matchMasterForTile}
          onMatchMasterForTileChange={setMatchMasterForTile}
          autoTileMode={autoTileMode}
          onAutoTileModeChange={setAutoTileMode}
          autoTilePrompt={autoTilePrompt}
          onAutoTilePromptChange={setAutoTilePrompt}
          decomposeCount={decomposeCount}
          onDecomposeCountChange={setDecomposeCount}
          demoMode={demoMode}
          masterJob={jobsState.masterJob}
          tileJob={jobsState.tileJob}
          autotileJob={jobsState.autotileJob}
          decomposeJob={jobsState.decomposeJob}
          activeJobs={jobsState.activeJobs}
          submitting={submittingJob}
          onPatchDraft={handlePatchDraft}
          onGenerateMaster={handleGenerateMaster}
          onGenerateTile={handleGenerateTile}
          onGenerateAutotile={handleGenerateAutotile}
          onDecomposeLayers={handleDecomposeLayers}
          onCancelJob={jobsState.cancelJob}
          onOpenStyleLab={handleOpenStyleLab}
          onSelectStep={handleSelectStep}
        />
      }
      postContent={
        <ScenePostRelightTab
          scene={activeScene}
          worldMetrics={worldMetrics}
          allowSceneRelight={allowSceneRelight}
          relightMood={relightMood}
          onRelightMoodChange={handleRelightMoodChange}
          lanternOn={lanternOn}
          onLanternChange={handleLanternChange}
          showRulerOverlay={showRulerOverlay}
          onShowRulerOverlayChange={setShowRulerOverlay}
          showHitbox={showHitbox}
          onShowHitboxChange={setShowHitbox}
          showShadow={showShadow}
          onShowShadowChange={setShowShadow}
          charScale={charScale}
          onCharScaleChange={setCharScale}
          imageSize={imageSize}
          demoMode={demoMode}
          relightJob={jobsState.relightJob}
          latestRelightJob={jobsState.latestRelightJob}
          activeJobs={jobsState.activeJobs}
          submitting={submittingJob}
          retrying={Boolean(
            jobsState.latestRelightJob && retryingJobId === jobsState.latestRelightJob.id
          )}
          onPatchDraft={handlePatchDraft}
          onTriggerRelight={handleTriggerRelight}
          onCancelJob={jobsState.cancelJob}
          onRetryJob={handleRetryJob}
          onOpenStyleLab={handleOpenStyleLab}
        />
      }
      versionsContent={
        <SceneVersionsTab
          scene={activeScene}
          entries={allVersions}
          activeBySlot={activeBySlot}
          disabled={Boolean(
            jobsState.decomposeJob || jobsState.masterJob || jobsState.relightJob
          )}
          disabledReason="任务运行中，完成后可切换版本"
          onActivate={handleActivateVersion}
          onToggleStar={handleToggleStarVersion}
          onDelete={handleDeleteVersion}
        />
      }
      exportContent={
        <SceneExportTab
          scene={activeScene}
          demoMode={demoMode}
          onSyncExport={handleSyncExport}
        />
      }
      footer={
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="truncate text-slate-400">
            {saveStatus === 'saving'
              ? '正在自动保存草稿…'
              : saveStatus === 'dirty'
                ? '草稿有未同步改动…'
                : saveStatus === 'error'
                  ? '草稿保存异常'
                  : '草稿已同步本地'}
          </span>
          {serverView?.lastSyncedAt && (
            <span className="shrink-0 font-mono text-emerald-300/85">已同步引擎</span>
          )}
        </div>
      }
    />
  ) : undefined

  return (
    <WorkshopShell
      layoutId="pf-scene-workshop-v1"
      stepRailProps={{
        steps: resolvedSteps,
        currentStep: effectiveStep,
        onSelectStep: handleSelectStep,
        leftSlot: (
          <div className="flex items-center gap-1.5 pr-1 text-xs font-semibold text-slate-100">
            <MapIcon className="size-3.5 text-emerald-300" aria-hidden="true" />
            <span className="hidden sm:inline">场景工坊</span>
          </div>
        ),
      }}
      assetList={leftAssetList}
      leftPanelLabel="场景列表"
      inspector={rightInspector}
      rightPanelLabel="检视器"
    >
      {/* No API Key Banner */}
      {demoMode && (
        <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <KeyRound className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              当前未配置 Gemini API Key：可浏览已有场景、验收地砖与 47 瓦片、在试跑页用 WASD+J 测试角色；配置 Key 后可调用 AI 生成与拆层。
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={openSettings}
            className="border-amber-400/50 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25"
          >
            配置 API Key
          </Button>
        </div>
      )}

      {/* Center Content: Empty State vs Loading vs Active Step */}
      {!resolvedSceneId ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6">
          {sceneListQuery.isLoading ? (
            <div className="inline-flex items-center gap-2 text-xs text-slate-400">
              <Loader2 className="size-4 animate-spin text-cyan-400" aria-hidden="true" />
              <span>正在加载游戏场景列表…</span>
            </div>
          ) : (
            <EmptyState
              icon={<MapIcon className="size-5 text-emerald-300" aria-hidden="true" />}
              title="还没有关卡场景"
              description="先新建一个关卡场景，按「① 定调（整图/地砖/自动砖/物件）→ ② 分层（6 阶段互斥拆层与重光照）→ ③ 试跑（WebGL2 光照与角色入景）」走完完整场景生产流水线。"
              actionLabel="新建第一个场景"
              actionIcon={<Plus className="size-3.5" aria-hidden="true" />}
              onAction={() => void handleCreateScene()}
            />
          )}
        </div>
      ) : sceneGetQuery.isLoading && !serverView ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6 text-xs text-slate-400">
          <Loader2 className="mr-2 size-4 animate-spin text-cyan-400" aria-hidden="true" />
          <span>正在加载场景资产与版本历史…</span>
        </div>
      ) : sceneGetQuery.isError && !serverView ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6">
          <EmptyState
            icon={<MapIcon className="size-5 text-emerald-300" aria-hidden="true" />}
            title="未找到该场景"
            description="该场景可能已被删除或 ID 无效，可从左侧重新选择或新建场景。"
            actionLabel="新建场景"
            actionIcon={<Plus className="size-3.5" aria-hidden="true" />}
            onAction={() => void handleCreateScene()}
          />
        </div>
      ) : requestedStep === 'master' ? (
        <MasterStep
          scene={activeScene}
          extractedObjects={serverView?.extractedObjects}
          activeTab={masterStageTab}
          onTabChange={setMasterStageTab}
          isPixelStyle={isPixelStyle}
          imageSize={imageSize}
          demoMode={demoMode}
          masterVersions={masterVersions}
          activeMasterVersionId={serverView?.activeMasterVersionId ?? null}
          tileVersions={tileVersions}
          activeTileVersionId={serverView?.activeTileVersionId ?? null}
          autotileVersions={autotileVersions}
          activeAutotileVersionId={activeBySlot[currentAutotileSlot] ?? null}
          masterJob={jobsState.masterJob}
          tileJob={jobsState.tileJob}
          fixSeamJob={jobsState.fixSeamJob}
          autotileJob={jobsState.autotileJob}
          extractJob={jobsState.extractJob}
          activeJobs={jobsState.activeJobs}
          submitting={submittingJob}
          uploadingAsset={uploadingAsset}
          promotedObjectIds={promotedObjectIds}
          onEditMasterWithMask={handleEditMasterWithMask}
          onUploadMaster={(file) => handleUploadAsset('master', file)}
          onUploadTile={(file) => handleUploadAsset('tile', file)}
          onFixSeam={handleFixSeam}
          onExtractObjects={handleExtractObjects}
          onDeleteObject={handleDeleteObject}
          onPromoteObjectToProp={handlePromoteObjectToProp}
          onOpenPropWorkshop={handleOpenPropWorkshop}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onCancelJob={jobsState.cancelJob}
        />
      ) : requestedStep === 'layers' ? (
        <LayersStep
          scene={activeScene}
          isPixelStyle={isPixelStyle}
          imageSize={imageSize}
          demoMode={demoMode}
          allowSceneRelight={allowSceneRelight}
          relightMood={relightMood}
          onRelightMoodChange={handleRelightMoodChange}
          lanternOn={lanternOn}
          onLanternChange={handleLanternChange}
          decomposeCount={decomposeCount}
          onDecomposeCountChange={setDecomposeCount}
          decomposeJob={jobsState.decomposeJob}
          latestDecomposeJob={jobsState.latestDecomposeJob}
          resplitJobByLayerId={jobsState.resplitJobByLayerId}
          relightJob={jobsState.relightJob}
          latestRelightJob={jobsState.latestRelightJob}
          activeJobs={jobsState.activeJobs}
          layerVersionsById={layerVersionsById}
          activeLayerVersionIdById={serverView?.activeVersions?.layers ?? {}}
          layersBatchCount={layersBatchCount}
          persistedRelightAudit={serverView?.relightAudit ?? null}
          relightLayerUrls={relightLayerUrls}
          relightLayerPreviews={relightLayerPreviews}
          submitting={submittingJob}
          recomputingAudit={recomputingAudit}
          retryingJobId={retryingJobId}
          active={requestedStep === 'layers'}
          onDecomposeLayers={handleDecomposeLayers}
          onResplitLayer={handleResplitLayer}
          onRecomputeAudit={handleRecomputeAudit}
          onTriggerRelight={handleTriggerRelight}
          onUpdateLayer={handleUpdateLayer}
          onMoveLayerOrder={handleMoveLayerOrder}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onCancelJob={jobsState.cancelJob}
          onRetryJob={handleRetryJob}
          onOpenVersionsTab={() => openInspectorTab('versions')}
          onOpenStyleLab={handleOpenStyleLab}
        />
      ) : (
        <PlaytestStep
          gameId={gameId}
          scene={activeScene}
          activeStylePack={activeStylePack}
          worldMetrics={worldMetrics}
          characters={charactersQuery.data ?? []}
          preferredCharacterId={gameQuery.data?.game.lastOpenedCharacterId ?? null}
          allowSceneRelight={allowSceneRelight}
          relightMood={relightMood}
          onRelightMoodChange={handleRelightMoodChange}
          lanternOn={lanternOn}
          onLanternChange={handleLanternChange}
          showRulerOverlay={showRulerOverlay}
          onShowRulerOverlayChange={setShowRulerOverlay}
          showHitbox={showHitbox}
          onShowHitboxChange={setShowHitbox}
          showShadow={showShadow}
          onShowShadowChange={setShowShadow}
          charScale={charScale}
          onCharScaleChange={setCharScale}
          active={requestedStep === 'playtest'}
          demoMode={demoMode}
          onOpenStyleLab={handleOpenStyleLab}
          onOpenExportTab={() => openInspectorTab('export')}
          onTriggerRelightMaps={() =>
            void handleTriggerRelight({
              mood: 'pbr',
              imageSize: '1K',
              layerIds: ['master'],
              includeMaster: false,
            })
          }
        />
      )}
    </WorkshopShell>
  )
}
