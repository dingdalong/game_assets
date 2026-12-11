import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Gem, KeyRound, Loader2, Plus } from 'lucide-react'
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
  PROP_STEPS,
  resolveSteps,
  type PropProgress,
  type PropStepId,
} from '@shared/pipelines'
import {
  PROP_ICON_CATEGORY_META,
  PROP_ICON_PRESETS,
  resolveWorldMetrics,
  type GeminiImageSize,
  type PropIconAsset,
  type PropIconCategory,
  type SyncExportConfig,
  type SyncExportFilePayload,
  type SyncExportResult,
} from '@shared/types'
import { syncExportFiles } from '@/app/syncExportClient'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'
import { sendKeepaliveJson } from '@/app/keepaliveClient'
import { uploadFile } from '@/app/uploadFile'
import { EmptyState } from '@/components/EmptyState'
import type { VersionPanelEntry } from '@/components/VersionPanel'
import { Button } from '@/components/ui/button'
import { formatErrorMessage } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { AppShellContext } from '@/shell/AppShell'
import { AssetList, type AssetListItem } from '@/shell/AssetList'
import { InspectorTabs, type InspectorTabId } from '@/shell/InspectorTabs'
import { WorkshopShell } from '@/shell/WorkshopShell'
import type { ScaleBackdropChoice } from './components/WorldScaleChecker'
import { usePropJobs } from './hooks/usePropJobs'
import { PropExportTab } from './inspector/PropExportTab'
import { PropIconSizesTab } from './inspector/PropIconSizesTab'
import {
  PropParamsTab,
  type ReferenceUploadDraft,
} from './inspector/PropParamsTab'
import { PropVersionsTab } from './inspector/PropVersionsTab'
import {
  buildUnifiedIconEntries,
  dataUrlToBlob,
  PROP_CATEGORY_ORDER,
  type ScenePropSourceEntry,
} from './propHelpers'
import { CreateStep } from './steps/CreateStep'
import { ExportStep } from './steps/ExportStep'
import { InspectStep } from './steps/InspectStep'

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'error'

function createFallbackProp(stylePackId: string | null = null, isPixelStyle = false): PropIconAsset {
  const now = new Date().toISOString()
  return {
    version: 1,
    id: '',
    name: '新建道具',
    category: 'inventory_icon',
    framing: 'transparent_emblem',
    rarityHint: 'rare',
    prompt: '',
    stylePackId,
    perspective: 'topdown_34',
    isPixelStyle,
    file: '',
    variants: [],
    lastAudit: null,
    createdAt: now,
    updatedAt: now,
  }
}

function buildPropUpdatePayload(gameId: string, snapshot: PropIconAsset) {
  return {
    gameId,
    id: snapshot.id,
    name: snapshot.name.trim() || '未命名道具',
    category: snapshot.category,
    framing: snapshot.category === 'skill_icon' ? snapshot.framing : ('transparent_emblem' as const),
    rarityHint: snapshot.rarityHint,
    ...(typeof snapshot.worldHeightRatio === 'number'
      ? { worldHeightRatio: snapshot.worldHeightRatio }
      : {}),
    ...(snapshot.category === 'vfx_sheet'
      ? {
          sheetCols: snapshot.sheetCols ?? snapshot.frameCount ?? 6,
          sheetRows: snapshot.sheetRows ?? 1,
          frameCount: snapshot.frameCount ?? snapshot.sheetCols ?? 6,
          fps: snapshot.fps ?? 10,
        }
      : {}),
    prompt: snapshot.prompt.slice(0, 2000),
    paletteNote: snapshot.paletteNote ? snapshot.paletteNote.slice(0, 500) : null,
  }
}

/**
 * Unified 3-Step Prop & Icon Workshop (`create` 创作与变体 → `inspect` 剪影与实景 → `export` 图集与导出).
 * Built on `WorkshopShell` + `StepRail` + `AssetList` + `InspectorTabs`, backed by `trpc.prop.*`,
 * `versionStore` (`base` / `variant:<id>` / `reference`), game-scoped SSE jobs, L-013 Retina previews,
 * `useCharacterRuntime` scale comparison, and dual single-asset / batch-atlas exports (plan1.md L77).
 */
export function PropWorkshop() {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const params = useParams()
  const { openSettings } = useOutletContext<AppShellContext>()

  const gameId = params.gameId ?? null
  const isNewRoute = /\/prop\/new\/?$/.test(location.pathname)
  const rawAssetOrStep = !isNewRoute ? (params.assetId ?? params.segment1 ?? null) : null
  const rawExplicitStep = !isNewRoute ? (params.step ?? null) : null

  const segmentIsStepOnly = Boolean(
    rawAssetOrStep && !rawExplicitStep && isValidStepId(PROP_STEPS, rawAssetOrStep)
  )
  const routePropId = segmentIsStepOnly ? null : rawAssetOrStep
  const requestedStep: PropStepId =
    rawExplicitStep && isValidStepId(PROP_STEPS, rawExplicitStep)
      ? rawExplicitStep
      : segmentIsStepOnly && rawAssetOrStep && isValidStepId(PROP_STEPS, rawAssetOrStep)
        ? rawAssetOrStep
        : 'create'

  // ---------------- Core Queries (ALL Hooks STRICTLY before any early return!) ----------------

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

  const propListQuery = useQuery({
    ...trpcApi.prop.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 6_000,
  })

  const modularOverviewQuery = useQuery({
    ...trpcApi.modular.overview.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const sceneListQuery = useQuery({
    ...trpcApi.scene.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const charactersQuery = useQuery({
    ...trpcApi.character.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const propSummaries = propListQuery.data ?? []
  const sceneSummaries = sceneListQuery.data ?? []
  const modularParts = modularOverviewQuery.data?.parts ?? []
  const characters = charactersQuery.data ?? []

  // Fetch primary scene detail to surface scene-extracted props in unified icon pool & scale checker
  const primarySceneId = useMemo(() => {
    const lastSceneId = gameQuery.data?.game.lastOpenedSceneId
    if (lastSceneId && sceneSummaries.some((s) => s.id === lastSceneId)) return lastSceneId
    const withObjects = sceneSummaries.find((s) => s.extractedObjectCount > 0)
    if (withObjects) return withObjects.id
    return sceneSummaries[0]?.id ?? null
  }, [gameQuery.data?.game.lastOpenedSceneId, sceneSummaries])

  const primarySceneQuery = useQuery({
    ...trpcApi.scene.get.queryOptions({
      gameId: gameId ?? '__none__',
      id: primarySceneId ?? '__none__',
      recordLastOpened: false,
    }),
    enabled: Boolean(gameId && primarySceneId),
    staleTime: 15_000,
  })

  const resolvedPropId = useMemo(() => {
    if (isNewRoute) return null
    if (routePropId) return routePropId
    return propSummaries[0]?.id ?? null
  }, [isNewRoute, routePropId, propSummaries])

  const propGetQuery = useQuery({
    ...trpcApi.prop.get.queryOptions({
      gameId: gameId ?? '__none__',
      id: resolvedPropId ?? '__none__',
    }),
    enabled: Boolean(gameId && resolvedPropId),
    staleTime: 4_000,
  })

  const isApiConfigured = Boolean(statusQuery.data?.configured)
  const demoMode = !isApiConfigured

  const activeStylePack = stylePackQuery.data ?? null
  const isPixelStyle = activeStylePack?.fusion.artRoute === 'pixel'
  const worldMetrics = useMemo(
    () => resolveWorldMetrics(activeStylePack, isPixelStyle),
    [activeStylePack, isPixelStyle]
  )

  // ---------------- Background Jobs (`games/<gameId>/_jobs/`) ----------------

  const jobsState = usePropJobs(gameId, resolvedPropId, demoMode)

  // ---------------- Local UI & Draft States ----------------

  const serverView = propGetQuery.data ?? null

  const [categoryFilter, setCategoryFilter] = useState<PropIconCategory | 'all'>('all')
  const [draftProp, setDraftProp] = useState<PropIconAsset | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId | undefined>(undefined)
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null)

  const [imageSize, setImageSize] = useState<GeminiImageSize>('1K')
  const [seriesRefKey, setSeriesRefKey] = useState<string>('')
  const [referenceUpload, setReferenceUpload] = useState<ReferenceUploadDraft | null>(null)
  const [uploadingReference, setUploadingReference] = useState(false)
  const [uploadingAsset, setUploadingAsset] = useState(false)
  const [submittingJob, setSubmittingJob] = useState(false)
  const [savingRatio, setSavingRatio] = useState(false)
  const [creatingNewError, setCreatingNewError] = useState<string | null>(null)

  // Revoke object URL when reference upload changes or unmounts
  const prevRefPreviewRef = useRef<string | null>(null)
  useEffect(() => {
    const prev = prevRefPreviewRef.current
    if (prev && prev !== referenceUpload?.previewUrl && prev.startsWith('blob:')) {
      URL.revokeObjectURL(prev)
    }
    prevRefPreviewRef.current = referenceUpload?.previewUrl ?? null
  }, [referenceUpload?.previewUrl])

  useEffect(() => {
    return () => {
      if (prevRefPreviewRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(prevRefPreviewRef.current)
      }
    }
  }, [])

  // Sync default imageSize once from server model settings
  const initializedImageSizeRef = useRef(false)
  useEffect(() => {
    if (initializedImageSizeRef.current) return
    const srvSize = statusQuery.data?.models?.imageSize
    if (srvSize === '1K' || srvSize === '2K' || srvSize === '4K') {
      initializedImageSizeRef.current = true
      setImageSize(srvSize)
    }
  }, [statusQuery.data?.models?.imageSize])

  // ---------------- `/g/:gameId/prop/new` Auto-Create Handler ----------------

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
        const defaultCat: PropIconCategory =
          categoryFilter === 'all' ? 'inventory_icon' : categoryFilter
        const created = await trpcClient.prop.create.mutate({
          gameId,
          name: `新道具 ${propSummaries.length + 1}`,
          category: defaultCat,
        })
        await queryClient.invalidateQueries({
          queryKey: trpc.prop.list.queryKey({ gameId }),
        })
        toast.success(`已新建道具「${created.name}」`)
        navigate(
          `/g/${encodeURIComponent(gameId)}/prop/${encodeURIComponent(created.id)}/create`,
          { replace: true }
        )
      } catch (err) {
        const msg = formatErrorMessage(err)
        setCreatingNewError(msg)
        toast.error('新建道具失败', { description: msg })
      }
    })()
  }, [isNewRoute, gameId, categoryFilter, navigate, queryClient, propSummaries.length])

  // ---------------- Draft Editing & Debounced Auto-Save ----------------

  const draftRef = useRef<PropIconAsset | null>(null)
  const isDirtyRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)
  const inFlightSaveRef = useRef<Promise<void> | null>(null)

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
  }, [])

  const invalidatePropCaches = useCallback(
    async (propId?: string | null) => {
      if (!gameId) return
      await queryClient.invalidateQueries({
        queryKey: trpc.prop.list.queryKey({ gameId }),
      })
      if (propId) {
        await queryClient.invalidateQueries({
          queryKey: trpc.prop.get.queryKey({ gameId, id: propId }),
        })
      } else {
        await queryClient.invalidateQueries({
          queryKey: trpc.prop.get.queryKey(),
        })
      }
    },
    [gameId, queryClient]
  )

  const persistPropSnapshot = useCallback(
    async (snapshot: PropIconAsset) => {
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
          const updated = await trpcClient.prop.update.mutate(
            buildPropUpdatePayload(gameId, snapshot)
          )
          queryClient.setQueryData(
            trpc.prop.get.queryKey({ gameId, id: updated.id }),
            (prev: typeof serverView | undefined) =>
              prev
                ? { ...updated, downstreamReferences: prev.downstreamReferences }
                : { ...updated, downstreamReferences: [] }
          )
          void queryClient.invalidateQueries({
            queryKey: trpc.prop.list.queryKey({ gameId }),
          })
          if (draftRef.current?.id === updated.id) {
            if (!isDirtyRef.current) {
              draftRef.current = updated
              setDraftProp(updated)
            }
            setSaveStatus(isDirtyRef.current ? 'dirty' : 'idle')
          }
        } catch (err) {
          if (draftRef.current?.id === snapshot.id) {
            setSaveStatus('error')
          }
          toast.error('保存道具草稿失败', { description: formatErrorMessage(err) })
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
      await persistPropSnapshot(snap)
    } else if (inFlightSaveRef.current) {
      await inFlightSaveRef.current
    }
  }, [clearSaveTimer, persistPropSnapshot])

  // Hydrate draft whenever serverView changes (flush outgoing prop before resetting dirty flag)
  useEffect(() => {
    if (!serverView) {
      if (!resolvedPropId) {
        if (isDirtyRef.current && draftRef.current?.id) {
          const outgoing = draftRef.current
          clearSaveTimer()
          isDirtyRef.current = false
          void persistPropSnapshot(outgoing)
        } else {
          isDirtyRef.current = false
        }
        draftRef.current = null
        setDraftProp(null)
        setSaveStatus('idle')
        setActiveVariantId(null)
      }
      return
    }

    const switchedProp = draftRef.current?.id !== serverView.id
    if (switchedProp) {
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id) {
        const outgoing = draftRef.current
        isDirtyRef.current = false
        void persistPropSnapshot(outgoing)
      } else {
        isDirtyRef.current = false
      }
      draftRef.current = serverView
      setDraftProp(serverView)
      setSaveStatus('idle')
      setActiveVariantId(null)
      setReferenceUpload(null)
      return
    }

    // Keep activeVariantId valid if a variant was deleted
    setActiveVariantId((cur) =>
      cur && serverView.variants.some((v) => v.id === cur) ? cur : null
    )

    if (!isDirtyRef.current) {
      draftRef.current = serverView
      setDraftProp(serverView)
    } else if (draftRef.current) {
      const merged: PropIconAsset = {
        ...serverView,
        name: draftRef.current.name,
        category: draftRef.current.category,
        framing: draftRef.current.framing,
        rarityHint: draftRef.current.rarityHint,
        worldHeightRatio: draftRef.current.worldHeightRatio,
        frameCount: draftRef.current.frameCount,
        sheetCols: draftRef.current.sheetCols,
        sheetRows: draftRef.current.sheetRows,
        fps: draftRef.current.fps,
        prompt: draftRef.current.prompt,
        paletteNote: draftRef.current.paletteNote,
      }
      draftRef.current = merged
      setDraftProp(merged)
    }
  }, [serverView, resolvedPropId, clearSaveTimer, persistPropSnapshot])

  // Flush dirty edits on unmount and browser `pagehide`
  useEffect(() => {
    const flushOnPageHide = () => {
      if (!isDirtyRef.current || !draftRef.current?.id || !gameId) return
      const payload = buildPropUpdatePayload(gameId, draftRef.current)
      clearSaveTimer()
      sendKeepaliveJson('/api/trpc/prop.update', payload, {
        label: `prop.update(${draftRef.current.id})`,
      })
    }

    window.addEventListener('pagehide', flushOnPageHide)
    return () => {
      window.removeEventListener('pagehide', flushOnPageHide)
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id && gameId) {
        const snap = draftRef.current
        isDirtyRef.current = false
        void trpcClient.prop.update.mutate(buildPropUpdatePayload(gameId, snap)).catch((err) => {
          console.warn('[PropWorkshop] Failed to flush prop draft on unmount:', err)
        })
      }
    }
  }, [clearSaveTimer, gameId])

  const activeProp: PropIconAsset = useMemo(
    () => draftProp ?? serverView ?? createFallbackProp(stylePackId, isPixelStyle),
    [draftProp, serverView, stylePackId, isPixelStyle]
  )

  const handlePatchDraft = useCallback(
    (patch: Partial<PropIconAsset>) => {
      const base: PropIconAsset | null = draftRef.current ?? serverView
      if (!base) return
      const next: PropIconAsset = { ...base, ...patch }
      draftRef.current = next
      setDraftProp(next)
      isDirtyRef.current = true
      setSaveStatus('dirty')
      clearSaveTimer()
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        if (!isDirtyRef.current || !draftRef.current?.id) return
        const snap = draftRef.current
        isDirtyRef.current = false
        void persistPropSnapshot(snap)
      }, 600)
    },
    [serverView, clearSaveTimer, persistPropSnapshot]
  )

  const handleApplyPreset = useCallback(
    (preset: (typeof PROP_ICON_PRESETS)[number]) => {
      const base = draftRef.current ?? serverView
      const shouldReplaceName =
        !base ||
        base.name.startsWith('新道具') ||
        base.name === '新建道具' ||
        base.name === '未命名道具'
      handlePatchDraft({
        ...(shouldReplaceName ? { name: preset.label } : {}),
        category: preset.category,
        prompt: preset.prompt,
        paletteNote: preset.paletteNote,
        rarityHint: preset.rarityHint,
        ...(preset.framing ? { framing: preset.framing } : {}),
      })
    },
    [serverView, handlePatchDraft]
  )

  // ---------------- Progress & Step Resolution ----------------

  const summaryForResolvedProp = useMemo(
    () => (resolvedPropId ? propSummaries.find((p) => p.id === resolvedPropId) ?? null : null),
    [propSummaries, resolvedPropId]
  )

  const propProgress = useMemo<PropProgress>(() => {
    if (serverView?.progress) return serverView.progress
    if (summaryForResolvedProp?.progress) return summaryForResolvedProp.progress
    return {
      hasProps: Boolean(activeProp.imageUrl),
      hasInspected: Boolean(serverView?.hasInspected || activeProp.lastAudit),
      hasExported: Boolean(serverView?.hasExported || serverView?.lastSyncedAt),
    }
  }, [
    serverView?.progress,
    summaryForResolvedProp?.progress,
    serverView?.hasInspected,
    serverView?.hasExported,
    serverView?.lastSyncedAt,
    activeProp.imageUrl,
    activeProp.lastAudit,
  ])

  const resolvedSteps = useMemo(
    () => resolveSteps(PROP_STEPS, propProgress),
    [propProgress]
  )

  const requestedStepState = useMemo(
    () => resolvedSteps.find((s) => s.id === requestedStep),
    [resolvedSteps, requestedStep]
  )

  const effectiveStep: PropStepId =
    requestedStepState?.state === 'locked'
      ? ((getFirstAccessibleStep(resolvedSteps)?.id as PropStepId | undefined) ?? 'create')
      : requestedStep

  // Auto-mark `hasInspected` when visiting Step 2 (`inspect`) on a ready prop
  const markedInspectPropIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      requestedStep !== 'inspect' ||
      !gameId ||
      !serverView?.id ||
      serverView.hasInspected ||
      !propProgress.hasProps ||
      markedInspectPropIdRef.current === serverView.id
    ) {
      return
    }
    markedInspectPropIdRef.current = serverView.id
    void trpcClient.prop.update
      .mutate({
        gameId,
        id: serverView.id,
        hasInspected: true,
      })
      .then(() => invalidatePropCaches(serverView.id))
      .catch(() => {})
  }, [requestedStep, gameId, serverView?.id, serverView?.hasInspected, propProgress.hasProps, invalidatePropCaches])

  const handleMarkExported = useCallback(() => {
    if (!gameId || !serverView?.id || serverView.hasExported) return
    void trpcClient.prop.update
      .mutate({
        gameId,
        id: serverView.id,
        hasExported: true,
      })
      .then(() => invalidatePropCaches(serverView.id))
      .catch(() => {})
  }, [gameId, serverView?.id, serverView?.hasExported, invalidatePropCaches])

  // ---------------- Cross-Workshop Aggregations (Icons, Scenes, VFX) ----------------

  const sceneProps = useMemo<ScenePropSourceEntry[]>(() => {
    const sc = primarySceneQuery.data
    if (!sc || !Array.isArray(sc.props)) return []
    return sc.props
      .filter((p) => Boolean(p.imageUrl))
      .map((prop) => ({
        sceneId: sc.id,
        sceneName: sc.name,
        stylePackId: sc.stylePackId,
        prop,
      }))
  }, [primarySceneQuery.data])

  const backdropChoices = useMemo<ScaleBackdropChoice[]>(() => {
    const out: ScaleBackdropChoice[] = []
    for (const sc of sceneSummaries) {
      if (sc.masterUrl) {
        out.push({
          id: `${sc.id}:master`,
          label: `${sc.name} · 整图`,
          url: sc.masterUrl,
          kind: 'master',
        })
      }
      if (sc.tileUrl) {
        out.push({
          id: `${sc.id}:tile`,
          label: `${sc.name} · 地砖`,
          url: sc.tileUrl,
          kind: 'tile',
        })
      }
    }
    return out
  }, [sceneSummaries])

  const unifiedIcons = useMemo(
    () =>
      buildUnifiedIconEntries({
        propsList: propSummaries,
        modularParts,
        sceneProps,
        isPixelStyle,
      }),
    [propSummaries, modularParts, sceneProps, isPixelStyle]
  )

  const vfxSheets = useMemo(
    () => propSummaries.filter((p) => p.category === 'vfx_sheet' && Boolean(p.imageUrl)),
    [propSummaries]
  )

  // ---------------- Version Entries & Slot Lookups ----------------

  const allVersions = useMemo<VersionPanelEntry[]>(
    () => (serverView?.versions ?? []) as VersionPanelEntry[],
    [serverView?.versions]
  )

  const activeBySlot = useMemo<Record<string, string | undefined>>(() => {
    const map: Record<string, string | undefined> = {}
    const av = serverView?.activeVersions
    if (!av) return map
    if (av.base) map.base = av.base
    if (av.reference) map.reference = av.reference
    for (const [vid, verId] of Object.entries(av.variants ?? {})) {
      if (verId) map[`variant:${vid}`] = verId
    }
    return map
  }, [serverView?.activeVersions])

  const activeSlotKey = activeVariantId ? `variant:${activeVariantId}` : 'base'
  const activeSlotVersions = useMemo(
    () => allVersions.filter((v) => v.slot === activeSlotKey),
    [allVersions, activeSlotKey]
  )
  const activeSlotVersionId = activeBySlot[activeSlotKey] ?? null

  const promotedFromLineage = useMemo(
    () =>
      (serverView?.lineage ?? []).find(
        (l) => l.relation === 'promoted_from' && l.ref.kind === 'scene'
      ) ?? null,
    [serverView?.lineage]
  )

  // ---------------- Navigation Helpers ----------------

  const navigateToProp = useCallback(
    (propId: string, step: PropStepId = requestedStep) => {
      if (!gameId) return
      void flushPendingDraft()
      navigate(`/g/${encodeURIComponent(gameId)}/prop/${encodeURIComponent(propId)}/${step}`)
    },
    [gameId, requestedStep, flushPendingDraft, navigate]
  )

  const handleSelectStep = useCallback(
    (step: PropStepId) => {
      if (!gameId || !resolvedPropId) return
      void flushPendingDraft()
      navigate(
        `/g/${encodeURIComponent(gameId)}/prop/${encodeURIComponent(resolvedPropId)}/${step}`
      )
    },
    [gameId, resolvedPropId, flushPendingDraft, navigate]
  )

  const handleOpenStyleLab = useCallback(() => {
    if (activeStylePack?.id) {
      navigate(`/styles/${encodeURIComponent(activeStylePack.id)}`)
    } else {
      navigate('/styles')
    }
  }, [activeStylePack?.id, navigate])

  // ---------------- CRUD & $0 Actions ----------------

  const handleCreateProp = useCallback(async () => {
    if (!gameId) return
    await flushPendingDraft()
    try {
      const defaultCat: PropIconCategory =
        categoryFilter === 'all' ? 'inventory_icon' : categoryFilter
      const created = await trpcClient.prop.create.mutate({
        gameId,
        name: `新道具 ${propSummaries.length + 1}`,
        category: defaultCat,
      })
      await invalidatePropCaches(created.id)
      toast.success(`已新建道具「${created.name}」`)
      navigate(
        `/g/${encodeURIComponent(gameId)}/prop/${encodeURIComponent(created.id)}/create`
      )
    } catch (err) {
      toast.error('新建道具失败', { description: formatErrorMessage(err) })
    }
  }, [gameId, categoryFilter, propSummaries.length, flushPendingDraft, invalidatePropCaches, navigate])

  const handleRenameProp = useCallback(
    async (nextName: string) => {
      if (!gameId || !activeProp.id) return
      try {
        clearSaveTimer()
        isDirtyRef.current = false
        await trpcClient.prop.rename.mutate({
          gameId,
          id: activeProp.id,
          name: nextName,
        })
        await invalidatePropCaches(activeProp.id)
        toast.success(`已重命名为「${nextName}」`)
      } catch (err) {
        toast.error('重命名失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeProp.id, clearSaveTimer, invalidatePropCaches]
  )

  const handleDeleteProp = useCallback(
    async (id: string) => {
      if (!gameId) return
      try {
        await trpcClient.prop.delete.mutate({ gameId, id })
        await queryClient.invalidateQueries({
          queryKey: trpc.prop.list.queryKey({ gameId }),
        })
        toast.info('已删除道具资产')
        if (id === resolvedPropId) {
          const remaining = propSummaries.filter((p) => p.id !== id)
          if (remaining.length > 0) {
            navigate(
              `/g/${encodeURIComponent(gameId)}/prop/${encodeURIComponent(remaining[0].id)}/create`,
              { replace: true }
            )
          } else {
            navigate(`/g/${encodeURIComponent(gameId)}/prop`, { replace: true })
          }
        }
      } catch (err) {
        toast.error('无法删除道具', { description: formatErrorMessage(err) })
        throw err
      }
    },
    [gameId, resolvedPropId, propSummaries, queryClient, navigate]
  )

  const handleSaveHeightRatio = useCallback(
    async (propId: string, ratio: number) => {
      if (!gameId) return
      setSavingRatio(true)
      try {
        await trpcClient.prop.update.mutate({
          gameId,
          id: propId,
          worldHeightRatio: ratio,
        })
        if (draftRef.current?.id === propId) {
          draftRef.current = { ...draftRef.current, worldHeightRatio: ratio }
          setDraftProp(draftRef.current)
        }
        await invalidatePropCaches(propId)
        toast.success(`已保存标准比例 ${ratio.toFixed(2)}H`)
      } catch (err) {
        toast.error('保存世界高度比失败', { description: formatErrorMessage(err) })
      } finally {
        setSavingRatio(false)
      }
    },
    [gameId, invalidatePropCaches]
  )

  const handleUpdateVfxFps = useCallback(
    (propId: string, fps: number) => {
      if (propId === activeProp.id) {
        handlePatchDraft({ fps })
        return
      }
      if (!gameId) return
      void trpcClient.prop.update
        .mutate({ gameId, id: propId, fps })
        .then(() => invalidatePropCaches(propId))
        .catch((err) => {
          toast.error('更新特效帧率失败', { description: formatErrorMessage(err) })
        })
    },
    [activeProp.id, gameId, handlePatchDraft, invalidatePropCaches]
  )

  const handleUploadReference = useCallback(
    async (file: File) => {
      if (!gameId) return
      setUploadingReference(true)
      try {
        const uploaded = await uploadFile(file, gameId, {
          filename: file.name,
          contentType: file.type || 'image/png',
        })
        const previewUrl = URL.createObjectURL(file)
        setReferenceUpload({
          uploadId: uploaded.uploadId,
          filename: file.name,
          previewUrl,
        })
        toast.success('参考图已上传，生成主图时将自动引用')
      } catch (err) {
        toast.error('上传参考图失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingReference(false)
      }
    },
    [gameId]
  )

  const handleUploadAsset = useCallback(
    async (target: 'base' | 'variant', file: File, variantLabel?: string) => {
      if (!gameId || !activeProp.id) return
      setUploadingAsset(true)
      try {
        await flushPendingDraft()
        const uploaded = await uploadFile(file, gameId, {
          filename: file.name,
          contentType: file.type || 'image/png',
        })
        const res = await trpcClient.prop.uploadAsset.mutate({
          gameId,
          id: activeProp.id,
          uploadId: uploaded.uploadId,
          target,
          variantLabel,
        })
        await invalidatePropCaches(activeProp.id)
        if (target === 'variant' && res.variantId) {
          setActiveVariantId(res.variantId)
          toast.success(`已上传变体「${variantLabel || '上传变体'}」`)
        } else {
          setActiveVariantId(null)
          toast.success('已上传并保存为主图新版本')
        }
      } catch (err) {
        toast.error('上传图片失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingAsset(false)
      }
    },
    [gameId, activeProp.id, flushPendingDraft, invalidatePropCaches]
  )

  const handleDeleteVariant = useCallback(
    async (variantId: string) => {
      if (!gameId || !activeProp.id) return
      try {
        await trpcClient.prop.deleteVariant.mutate({
          gameId,
          id: activeProp.id,
          variantId,
        })
        if (activeVariantId === variantId) {
          setActiveVariantId(null)
        }
        await invalidatePropCaches(activeProp.id)
        toast.info('已删除状态变体')
      } catch (err) {
        toast.error('删除变体失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeProp.id, activeVariantId, invalidatePropCaches]
  )

  const handleActivateVersion = useCallback(
    async (entry: VersionPanelEntry) => {
      if (!gameId || !activeProp.id) return
      try {
        await flushPendingDraft()
        await trpcClient.prop.activateVersion.mutate({
          gameId,
          id: activeProp.id,
          versionId: entry.id,
        })
        await invalidatePropCaches(activeProp.id)
        toast.success(`已切换生效版本「${entry.label}」`)
      } catch (err) {
        toast.error('切换版本失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeProp.id, flushPendingDraft, invalidatePropCaches]
  )

  const handleToggleStarVersion = useCallback(
    async (entry: VersionPanelEntry, starred: boolean) => {
      if (!gameId || !activeProp.id) return
      try {
        await trpcClient.prop.starVersion.mutate({
          gameId,
          id: activeProp.id,
          versionId: entry.id,
          starred,
        })
        await invalidatePropCaches(activeProp.id)
      } catch (err) {
        toast.error('星标保护操作失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeProp.id, invalidatePropCaches]
  )

  const handleDeleteVersion = useCallback(
    async (entry: VersionPanelEntry) => {
      if (!gameId || !activeProp.id) return
      try {
        await trpcClient.prop.deleteVersion.mutate({
          gameId,
          id: activeProp.id,
          versionId: entry.id,
        })
        await invalidatePropCaches(activeProp.id)
      } catch (err) {
        toast.error('删除版本失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeProp.id, invalidatePropCaches]
  )

  const handleSyncSingleFiles = useCallback(
    async (
      files: SyncExportFilePayload[],
      config: SyncExportConfig,
      subfolderSlug: string
    ): Promise<SyncExportResult | null> => {
      if (!gameId || !activeProp.id) return null
      await flushPendingDraft()
      const res = await syncExportFiles({
        gameId,
        targetDir: config.targetDir,
        files,
        sendBatch: (batch) =>
          trpcClient.prop.syncExport.mutate({
            gameId,
            id: activeProp.id,
            targetDir: config.targetDir,
            createSubfolder: config.createSubfolder,
            subfolderSlug,
            files: batch,
          }),
      })
      await invalidatePropCaches(activeProp.id)
      toast.success(`已同步 ${res.writtenFiles.length} 个文件到本地引擎目录`, {
        description: res.outputDir,
      })
      return res
    },
    [gameId, activeProp.id, flushPendingDraft, invalidatePropCaches]
  )

  const handleSyncBatchFiles = useCallback(
    async (
      files: SyncExportFilePayload[],
      config: SyncExportConfig,
      subfolderSlug: string
    ): Promise<SyncExportResult | null> => {
      if (!gameId) return null
      await flushPendingDraft()
      const propIds = propSummaries.map((p) => p.id)
      const res = await syncExportFiles({
        gameId,
        targetDir: config.targetDir,
        files,
        sendBatch: (batch) =>
          trpcClient.prop.syncExport.mutate({
            gameId,
            propIds: propIds.length > 0 ? propIds : undefined,
            targetDir: config.targetDir,
            createSubfolder: config.createSubfolder,
            subfolderSlug,
            files: batch,
          }),
      })
      await invalidatePropCaches(activeProp.id || null)
      toast.success(`已批量同步 ${res.writtenFiles.length} 个图集文件到本地引擎目录`, {
        description: res.outputDir,
      })
      return res
    },
    [gameId, propSummaries, activeProp.id, flushPendingDraft, invalidatePropCaches]
  )

  // ---------------- 3 Background AI Job Triggers ----------------

  const handleGenerateProp = useCallback(async () => {
    if (!gameId || !activeProp.id || !activeProp.prompt.trim()) return
    setSubmittingJob(true)
    try {
      await flushPendingDraft()
      const seriesRefPropId = seriesRefKey.startsWith('prop:') ? seriesRefKey.slice(5) : null
      const seriesRefPartId = seriesRefKey.startsWith('part:') ? seriesRefKey.slice(5) : null
      await trpcClient.prop.generate.mutate({
        gameId,
        propId: activeProp.id,
        mode: 'generate',
        name: activeProp.name.trim() || activeProp.prompt.trim().slice(0, 14),
        category: activeProp.category,
        framing:
          activeProp.category === 'skill_icon' ? activeProp.framing : 'transparent_emblem',
        rarityHint: activeProp.rarityHint,
        worldHeightRatio:
          activeProp.category === 'world_prop' ? activeProp.worldHeightRatio : undefined,
        frameCount: activeProp.category === 'vfx_sheet' ? activeProp.frameCount : undefined,
        fps: activeProp.category === 'vfx_sheet' ? activeProp.fps : undefined,
        prompt: activeProp.prompt.trim(),
        paletteNote: activeProp.paletteNote?.trim() || undefined,
        seriesRefPropId,
        seriesRefPartId,
        referenceUploadId: referenceUpload?.uploadId ?? null,
        imageSize,
      })
      setActiveVariantId(null)
    } catch (err) {
      toast.error('启动生成道具任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, activeProp, seriesRefKey, referenceUpload?.uploadId, imageSize, flushPendingDraft])

  const handleEditWithMask = useCallback(
    async (opts: { editPrompt: string; maskDataUrl?: string | null }) => {
      if (!gameId || !activeProp.id) return
      setSubmittingJob(true)
      try {
        await flushPendingDraft()
        let maskUploadId: string | undefined
        if (opts.maskDataUrl) {
          const blob = await dataUrlToBlob(opts.maskDataUrl)
          const uploaded = await uploadFile(blob, gameId, {
            filename: 'prop_mask.png',
            contentType: 'image/png',
          })
          maskUploadId = uploaded.uploadId
        }
        await trpcClient.prop.generate.mutate({
          gameId,
          propId: activeProp.id,
          mode: 'edit',
          editInstruction: opts.editPrompt,
          maskUploadId,
          referenceUploadId: referenceUpload?.uploadId ?? null,
          baseVersionId: serverView?.activeBaseVersionId ?? undefined,
          imageSize,
        })
      } catch (err) {
        toast.error('启动局部遮罩修改任务失败', { description: formatErrorMessage(err) })
      } finally {
        setSubmittingJob(false)
      }
    },
    [gameId, activeProp.id, referenceUpload?.uploadId, serverView?.activeBaseVersionId, imageSize, flushPendingDraft]
  )

  const handleGenerateVariant = useCallback(
    async (opts: { label: string; variantPrompt: string }) => {
      if (!gameId || !activeProp.id || !opts.variantPrompt.trim()) return
      setSubmittingJob(true)
      try {
        await flushPendingDraft()
        await trpcClient.prop.generateVariant.mutate({
          gameId,
          propId: activeProp.id,
          label: opts.label.trim() || '状态变体',
          variantPrompt: opts.variantPrompt.trim(),
          baseVersionId: serverView?.activeBaseVersionId ?? undefined,
          imageSize,
        })
      } catch (err) {
        toast.error('启动生成变体任务失败', { description: formatErrorMessage(err) })
      } finally {
        setSubmittingJob(false)
      }
    },
    [gameId, activeProp.id, serverView?.activeBaseVersionId, imageSize, flushPendingDraft]
  )

  const handleTriggerAudit = useCallback(async () => {
    if (!gameId || !activeProp.id) return
    setSubmittingJob(true)
    try {
      await flushPendingDraft()
      await trpcClient.prop.audit.mutate({
        gameId,
        propId: activeProp.id,
        baseVersionId: activeVariantId ? undefined : (serverView?.activeBaseVersionId ?? undefined),
        variantId: activeVariantId ?? undefined,
      })
    } catch (err) {
      toast.error('启动 AI 可读性体检任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, activeProp.id, serverView?.activeBaseVersionId, activeVariantId, flushPendingDraft])

  // ---------------- Left Column: AssetList Items (STRICTLY before any early return!) ----------------

  const downstreamRefsForActive = serverView?.downstreamReferences ?? []

  const filteredSummaries = useMemo(
    () =>
      categoryFilter === 'all'
        ? propSummaries
        : propSummaries.filter((p) => p.category === categoryFilter),
    [propSummaries, categoryFilter]
  )

  const assetListItems = useMemo<AssetListItem[]>(() => {
    return filteredSummaries.map((p) => {
      const running = jobsState.runningJobsByPropId[p.id]
      const steps = resolveSteps(PROP_STEPS, p.progress)
      const isSelected = p.id === resolvedPropId
      const protectedRefs = isSelected ? downstreamRefsForActive.map((r) => r.name) : []
      const hasProtection = protectedRefs.length > 0

      return {
        id: p.id,
        name: p.name,
        subtitle: [
          PROP_ICON_CATEGORY_META[p.category].shortLabel,
          p.category === 'world_prop' && typeof p.worldHeightRatio === 'number'
            ? `${p.worldHeightRatio.toFixed(2)}H`
            : null,
          p.category === 'vfx_sheet' ? `${p.frameCount || 6}帧` : null,
          p.variantCount > 0 ? `+${p.variantCount}变体` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        thumbnailUrl: p.previewUrl || p.imageUrl || null,
        pixelatedThumbnail: p.isPixelStyle,
        tags: [PROP_ICON_CATEGORY_META[p.category].shortLabel, p.category, p.rarityHint],
        steps,
        runningJobsCount: running?.count,
        runningJobLabel: running?.label,
        updatedAt: p.updatedAt,
        badge: p.variantCount > 0 ? `+${p.variantCount}态` : undefined,
        deletable: !hasProtection,
        deleteDisabledReason: hasProtection
          ? `存在下游引用（${protectedRefs.slice(0, 2).join('、')}），受删除保护`
          : undefined,
      }
    })
  }, [filteredSummaries, jobsState.runningJobsByPropId, resolvedPropId, downstreamRefsForActive])

  const categoryCounts = useMemo(() => {
    const counts: Record<PropIconCategory | 'all', number> = {
      all: propSummaries.length,
      world_prop: 0,
      inventory_icon: 0,
      skill_icon: 0,
      vfx_sheet: 0,
    }
    for (const p of propSummaries) {
      counts[p.category] += 1
    }
    return counts
  }, [propSummaries])

  // ---------------- Route Guards & Early Returns (STRICTLY AFTER ALL HOOKS!) ----------------

  if (!gameId) {
    return <Navigate to="/" replace />
  }

  // Redirect bare `/g/:gameId/prop` or step-only `/g/:gameId/prop/:step` to resolved prop
  if (!isNewRoute && !routePropId && resolvedPropId && !propListQuery.isLoading) {
    return (
      <Navigate
        to={`/g/${encodeURIComponent(gameId)}/prop/${encodeURIComponent(resolvedPropId)}/${requestedStep}`}
        replace
      />
    )
  }

  // Empty game with zero props: redirect deep-linked locked steps (`/inspect`, `/export`) to `/create`
  if (
    !isNewRoute &&
    !routePropId &&
    !resolvedPropId &&
    !propListQuery.isLoading &&
    requestedStep !== 'create'
  ) {
    return <Navigate to={`/g/${encodeURIComponent(gameId)}/prop/create`} replace />
  }

  // Redirect locked steps (e.g. deep-linking `/inspect` or `/export` before prop has image)
  if (
    !isNewRoute &&
    resolvedPropId &&
    serverView &&
    requestedStepState?.state === 'locked'
  ) {
    const firstAccessible = getFirstAccessibleStep(resolvedSteps)
    if (firstAccessible && firstAccessible.id !== requestedStep) {
      return (
        <Navigate
          to={`/g/${encodeURIComponent(gameId)}/prop/${encodeURIComponent(resolvedPropId)}/${firstAccessible.id}`}
          replace
        />
      )
    }
  }

  // `/g/:gameId/prop/new` spinner / error
  if (isNewRoute) {
    return (
      <main
        id="studio-main"
        className="flex flex-1 items-center justify-center bg-[#0B0E14] p-8 text-xs text-slate-400"
      >
        {creatingNewError ? (
          <div className="space-y-3 text-center">
            <p className="text-rose-300">新建道具失败：{creatingNewError}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate(`/g/${encodeURIComponent(gameId)}/prop`, { replace: true })}
            >
              返回道具工坊
            </Button>
          </div>
        ) : (
          <div className="inline-flex items-center gap-2">
            <Loader2 className="size-4 animate-spin text-rose-400" aria-hidden="true" />
            <span>正在新建道具资产…</span>
          </div>
        )}
      </main>
    )
  }

  const leftAssetList = (
    <AssetList
      title="道具与图标"
      items={assetListItems}
      selectedId={resolvedPropId}
      onSelect={(id) => navigateToProp(id, requestedStep)}
      onCreate={() => void handleCreateProp()}
      createLabel="新建"
      onDelete={handleDeleteProp}
      loading={propListQuery.isLoading}
      emptyText="当前分类暂无道具资产，点击上方「+ 新建」开始创作。"
      searchPlaceholder="搜索道具、技能或特效…"
      headerExtra={
        <div className="flex flex-wrap gap-1" role="group" aria-label="按分类筛选道具">
          {(
            [
              { id: 'all', label: '全部' },
              ...PROP_CATEGORY_ORDER.map((cat) => ({
                id: cat,
                label: PROP_ICON_CATEGORY_META[cat].shortLabel,
              })),
            ] as const
          ).map((f) => {
            const active = categoryFilter === f.id
            const cnt = categoryCounts[f.id]
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={active}
                onClick={() => setCategoryFilter(f.id)}
                className={cn(
                  'cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors tabular-nums',
                  active
                    ? 'border-rose-400/60 bg-rose-500/18 text-rose-100'
                    : 'border-slate-800 bg-[#090C13] text-slate-400 hover:text-slate-200'
                )}
              >
                {f.label}
                {cnt > 0 ? ` ${cnt}` : ''}
              </button>
            )
          })}
        </div>
      }
    />
  )

  const rightInspector = resolvedPropId ? (
    <InspectorTabs
      value={inspectorTab}
      onValueChange={setInspectorTab}
      tabsMeta={{
        post: { label: '图标尺寸' },
        versions: {
          badge: allVersions.length > 0 ? allVersions.length : undefined,
        },
      }}
      paramsContent={
        <PropParamsTab
          prop={activeProp}
          allProps={propSummaries}
          modularParts={modularParts}
          activeStylePack={activeStylePack}
          imageSize={imageSize}
          onImageSizeChange={setImageSize}
          seriesRefKey={seriesRefKey}
          onSeriesRefKeyChange={setSeriesRefKey}
          referenceUpload={referenceUpload}
          persistedReferenceUrl={serverView?.referenceImageUrl ?? null}
          uploadingReference={uploadingReference}
          onUploadReference={handleUploadReference}
          onClearReference={() => setReferenceUpload(null)}
          demoMode={demoMode}
          generateJob={jobsState.generateJob}
          activeJobs={jobsState.activeJobs}
          submitting={submittingJob}
          onPatchDraft={handlePatchDraft}
          onApplyPreset={handleApplyPreset}
          onGenerateProp={handleGenerateProp}
          onCancelJob={jobsState.cancelJob}
          onOpenStyleLab={handleOpenStyleLab}
        />
      }
      postContent={
        <PropIconSizesTab
          prop={activeProp}
          activeVariantId={activeVariantId}
          worldMetrics={worldMetrics}
          onPatchDraft={handlePatchDraft}
        />
      }
      versionsContent={
        <PropVersionsTab
          prop={activeProp}
          entries={allVersions}
          activeBySlot={activeBySlot}
          disabled={Boolean(jobsState.generateJob || jobsState.variantJob)}
          disabledReason="任务运行中，完成后可切换版本"
          onActivate={handleActivateVersion}
          onToggleStar={handleToggleStarVersion}
          onDelete={handleDeleteVersion}
        />
      }
      exportContent={
        <PropExportTab
          prop={activeProp}
          activeVariantId={activeVariantId}
          demoMode={demoMode}
          onSyncSingleFiles={handleSyncSingleFiles}
          onOpenBatchExportStep={() => handleSelectStep('export')}
          onMarkExported={handleMarkExported}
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
      layoutId="pf-prop-workshop-v1"
      stepRailProps={{
        steps: resolvedSteps,
        currentStep: effectiveStep,
        onSelectStep: handleSelectStep,
        leftSlot: (
          <div className="flex items-center gap-1.5 pr-1 text-xs font-semibold text-slate-100">
            <Gem className="size-3.5 text-rose-300" aria-hidden="true" />
            <span className="hidden sm:inline">道具与图标</span>
          </div>
        ),
      }}
      assetList={leftAssetList}
      leftPanelLabel="道具列表"
      inspector={rightInspector}
      rightPanelLabel="检视器"
    >
      {/* No API Key Banner */}
      {demoMode && (
        <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <KeyRound className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              当前未配置 Gemini API Key：可免费使用剪影盲测、RPG 背包格模拟、实景身高比对、VFX 播放与图集导出；配置 Key 后可调用 AI 生成与体检。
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
      {!resolvedPropId ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6">
          {propListQuery.isLoading ? (
            <div className="inline-flex items-center gap-2 text-xs text-slate-400">
              <Loader2 className="size-4 animate-spin text-rose-400" aria-hidden="true" />
              <span>正在加载道具与图标列表…</span>
            </div>
          ) : (
            <EmptyState
              icon={<Gem className="size-5 text-rose-300" aria-hidden="true" />}
              title="还没有道具或图标资产"
              description="新建第一个道具、背包图标、技能图标或 2D 软透明特效序列帧，按「① 创作与变体 → ② 剪影与实景 → ③ 图集与导出」完成商用级出图与打包。"
              actionLabel="新建第一个道具"
              actionIcon={<Plus className="size-3.5" aria-hidden="true" />}
              onAction={() => void handleCreateProp()}
            />
          )}
        </div>
      ) : propGetQuery.isLoading && !serverView ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6 text-xs text-slate-400">
          <Loader2 className="mr-2 size-4 animate-spin text-rose-400" aria-hidden="true" />
          <span>正在加载道具资产与版本历史…</span>
        </div>
      ) : propGetQuery.isError && !serverView ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6">
          <EmptyState
            icon={<Gem className="size-5 text-rose-300" aria-hidden="true" />}
            title="未找到该道具资产"
            description="该资产可能已被删除或 ID 无效，可从左侧重新选择或新建道具。"
            actionLabel="新建道具"
            actionIcon={<Plus className="size-3.5" aria-hidden="true" />}
            onAction={() => void handleCreateProp()}
          />
        </div>
      ) : effectiveStep === 'create' ? (
        <CreateStep
          prop={activeProp}
          activeVariantId={activeVariantId}
          onSelectVariantId={setActiveVariantId}
          iconFillRatio={worldMetrics.iconFillRatio}
          imageSize={imageSize}
          demoMode={demoMode}
          activeSlotVersions={activeSlotVersions}
          activeSlotVersionId={activeSlotVersionId}
          generateJob={jobsState.generateJob}
          variantJob={jobsState.variantJob}
          auditJob={jobsState.auditJob}
          activeJobs={jobsState.activeJobs}
          submitting={submittingJob}
          uploadingAsset={uploadingAsset}
          sourceSceneLabel={promotedFromLineage?.label ?? promotedFromLineage?.ref.id ?? null}
          onOpenSourceScene={
            promotedFromLineage
              ? () =>
                  navigate(
                    `/g/${encodeURIComponent(gameId)}/scene/${encodeURIComponent(promotedFromLineage.ref.id)}/master`
                  )
              : undefined
          }
          sceneBackdropUrl={backdropChoices[0]?.url ?? null}
          onRenameProp={handleRenameProp}
          onPatchDraft={handlePatchDraft}
          onApplyPreset={handleApplyPreset}
          onUploadAsset={handleUploadAsset}
          onEditWithMask={handleEditWithMask}
          onGenerateVariant={handleGenerateVariant}
          onDeleteVariant={handleDeleteVariant}
          onTriggerAudit={handleTriggerAudit}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onCancelJob={jobsState.cancelJob}
        />
      ) : effectiveStep === 'inspect' ? (
        <InspectStep
          gameId={gameId}
          activeProp={activeProp}
          propsList={propSummaries}
          unifiedIcons={unifiedIcons}
          sceneProps={sceneProps}
          backdropChoices={backdropChoices}
          characters={characters}
          preferredCharacterId={gameQuery.data?.game.lastOpenedCharacterId ?? null}
          activeStylePack={activeStylePack}
          worldMetrics={worldMetrics}
          isPixelStyle={isPixelStyle}
          demoMode={demoMode}
          auditJob={jobsState.auditJob}
          generateJob={jobsState.generateJob}
          savingRatio={savingRatio}
          onSelectPropId={(pid) => navigateToProp(pid, 'inspect')}
          onSaveHeightRatio={handleSaveHeightRatio}
          onUpdateVfxFps={handleUpdateVfxFps}
          onTriggerAudit={handleTriggerAudit}
        />
      ) : (
        <ExportStep
          unifiedIcons={unifiedIcons}
          vfxSheets={vfxSheets}
          demoMode={demoMode}
          onSyncBatchFiles={handleSyncBatchFiles}
          onMarkExported={handleMarkExported}
        />
      )}
    </WorkshopShell>
  )
}
