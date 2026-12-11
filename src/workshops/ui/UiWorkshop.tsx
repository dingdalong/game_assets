import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Frame, KeyRound, Loader2, Plus } from 'lucide-react'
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
  UI_STEPS,
  type UiProgress,
  type UiStepId,
} from '@shared/pipelines'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  normalizeStyleCapabilities,
  resolveWorldMetrics,
  UI_CATEGORY_META,
  type GeminiImageSize,
  type NineSliceMargins,
  type SyncExportConfig,
  type SyncExportResult,
  type UiAsset,
  type UiAssetCategory,
  type UiHudThemeBinding,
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
import type { AppShellContext } from '@/shell/AppShell'
import { AssetList, type AssetListItem } from '@/shell/AssetList'
import { InspectorTabs, type InspectorTabId } from '@/shell/InspectorTabs'
import { WorkshopShell } from '@/shell/WorkshopShell'
import type { UiCanvasBackdrop } from './components/InteractiveNineSliceEditor'
import type { HudHotbarIconItem } from './components/NineSliceStretchCanvas'
import { useUiJobs } from './hooks/useUiJobs'
import { UiExportTab } from './inspector/UiExportTab'
import { UiNineSliceTab } from './inspector/UiNineSliceTab'
import { UiParamsTab, type UploadedRefPreview } from './inspector/UiParamsTab'
import { UiVersionsTab } from './inspector/UiVersionsTab'
import { CreateStep } from './steps/CreateStep'
import { ExportStep } from './steps/ExportStep'
import { PreviewStep } from './steps/PreviewStep'
import {
  buildUiKitExportFiles,
  resolveUiAssetProgress,
  slugifyUiSegment,
} from './uiHelpers'

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'error'

type UiDraftSnapshot = UiAsset & {
  suiteRefAssetId?: string | null
  referenceImageUrl?: string
  activeReferenceVersionId?: string | null
}

function createFallbackUiAsset(stylePackId: string | null = null, isPixelStyle = false): UiDraftSnapshot {
  const now = new Date().toISOString()
  return {
    version: 1,
    id: '',
    name: '新建 UI 组件',
    category: 'panel',
    outputMode: 'png_rgba',
    aspectRatio: UI_CATEGORY_META.panel.aspectRatio,
    prompt: '',
    paletteNote: '',
    stylePackId,
    isPixelStyle,
    file: 'image.png',
    sliceMargins: UI_CATEGORY_META.panel.defaultMargins,
    lastAudit: null,
    createdAt: now,
    updatedAt: now,
  }
}

function buildUiUpdatePayload(gameId: string, snapshot: UiDraftSnapshot) {
  return {
    gameId,
    id: snapshot.id,
    name: snapshot.name.trim() || '未命名 UI 组件',
    category: snapshot.category,
    outputMode: snapshot.outputMode,
    aspectRatio: snapshot.aspectRatio,
    prompt: snapshot.prompt.slice(0, 2000),
    paletteNote: (snapshot.paletteNote ?? '').slice(0, 500),
    suiteRefAssetId: snapshot.suiteRefAssetId || null,
    sliceMargins: snapshot.sliceMargins,
  }
}

/**
 * Unified 3-Step UI Workshop (① 生成 create → ② 预览 preview → ③ 导出 export).
 * Built on `WorkshopShell` + `StepRail` + `AssetList` + `InspectorTabs`,
 * backed by `trpc.ui.*`, `versionStore` (`base` & `reference` slots with immutable URLs),
 * L-013 Retina 9-Slice canvases, L-015 dark HUD transparency verification,
 * and batch UI Kit export (Step ③) + single-asset fast export (Inspector 「导出」 tab).
 */
export function UiWorkshop() {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const params = useParams()
  const { openSettings } = useOutletContext<AppShellContext>()
  const setStoredInspectorTab = usePrefsStore((s) => s.setInspectorTab)

  const gameId = params.gameId ?? null
  const isNewRoute = /\/ui\/new\/?$/.test(location.pathname)
  const rawAssetOrStep = !isNewRoute ? (params.assetId ?? params.segment1 ?? null) : null
  const rawExplicitStep = !isNewRoute ? (params.step ?? null) : null

  const segmentIsStepOnly = Boolean(
    rawAssetOrStep && !rawExplicitStep && isValidStepId(UI_STEPS, rawAssetOrStep)
  )
  const routeAssetId = segmentIsStepOnly ? null : rawAssetOrStep
  const requestedStep: UiStepId =
    rawExplicitStep && isValidStepId(UI_STEPS, rawExplicitStep)
      ? rawExplicitStep
      : segmentIsStepOnly && rawAssetOrStep && isValidStepId(UI_STEPS, rawAssetOrStep)
        ? rawAssetOrStep
        : 'create'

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

  const uiListQuery = useQuery({
    ...trpcApi.ui.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 8_000,
  })

  const charactersQuery = useQuery({
    ...trpcApi.character.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const scenesQuery = useQuery({
    ...trpcApi.scene.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const modularOverviewQuery = useQuery({
    ...trpcApi.modular.overview.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const propListQuery = useQuery({
    ...trpcApi.prop.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const uiSummaries = uiListQuery.data ?? []

  const resolvedAssetId = useMemo(() => {
    if (isNewRoute) return null
    if (routeAssetId) return routeAssetId
    return uiSummaries[0]?.id ?? null
  }, [isNewRoute, routeAssetId, uiSummaries])

  const uiGetQuery = useQuery({
    ...trpcApi.ui.get.queryOptions({
      gameId: gameId ?? '__none__',
      id: resolvedAssetId ?? '__none__',
    }),
    enabled: Boolean(gameId && resolvedAssetId),
    staleTime: 4_000,
  })

  // Optional active scene detail for Step ② Live HUD playtest backdrop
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
    enabled: Boolean(gameId && effectiveSceneId && requestedStep === 'preview'),
    staleTime: 20_000,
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

  const allowUiSvgLayering = effectiveCapabilities.allowUiSvgLayering

  // ---------------- Background Jobs (`games/<gameId>/_jobs/`) ----------------

  const jobsState = useUiJobs(gameId, resolvedAssetId, demoMode)

  // ---------------- Local UI & Draft States ----------------

  const serverView = uiGetQuery.data ?? null

  const [draftAsset, setDraftAsset] = useState<UiDraftSnapshot | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId | undefined>(undefined)
  const [categoryFilter, setCategoryFilter] = useState<UiAssetCategory | 'all'>('all')
  const [imageSize, setImageSize] = useState<GeminiImageSize>('1K')
  const [previewKind, setPreviewKind] = useState<'png' | 'svg'>('png')
  const [backdrop, setBackdrop] = useState<UiCanvasBackdrop>('dark_hud')
  const [showGuides, setShowGuides] = useState(true)
  const [naturalDims, setNaturalDims] = useState<{ width: number; height: number } | null>(null)
  const [stretchW, setStretchW] = useState(460)
  const [stretchH, setStretchH] = useState(168)

  const [referenceUpload, setReferenceUpload] = useState<UploadedRefPreview | null>(null)
  const prevUiRefPreviewUrlRef = useRef<string | null>(null)
  useEffect(() => {
    const nextUrl = referenceUpload?.previewUrl ?? null
    const prevUrl = prevUiRefPreviewUrlRef.current
    if (prevUrl && prevUrl !== nextUrl && prevUrl.startsWith('blob:')) {
      URL.revokeObjectURL(prevUrl)
    }
    prevUiRefPreviewUrlRef.current = nextUrl
  }, [referenceUpload?.previewUrl])
  useEffect(() => {
    return () => {
      if (prevUiRefPreviewUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(prevUiRefPreviewUrlRef.current)
        prevUiRefPreviewUrlRef.current = null
      }
    }
  }, [])
  const [uploadingRef, setUploadingRef] = useState(false)
  const [uploadingAsset, setUploadingAsset] = useState(false)
  const [submittingJob, setSubmittingJob] = useState(false)
  const [savingMargins, setSavingMargins] = useState(false)
  const [creatingNewError, setCreatingNewError] = useState<string | null>(null)

  // Sync default imageSize from server model settings once
  const initializedImageSizeRef = useRef(false)
  useEffect(() => {
    if (initializedImageSizeRef.current) return
    const srvSize = statusQuery.data?.models?.imageSize
    if (srvSize === '1K' || srvSize === '2K' || srvSize === '4K') {
      initializedImageSizeRef.current = true
      setImageSize(srvSize === '4K' ? '2K' : srvSize)
    }
  }, [statusQuery.data?.models?.imageSize])

  // ---------------- `/g/:gameId/ui/new` Auto-Create Handler ----------------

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
        const created = await trpcClient.ui.create.mutate({
          gameId,
          name: `UI 组件 ${uiSummaries.length + 1}`,
          category: 'panel',
          outputMode: 'png_rgba',
        })
        await queryClient.invalidateQueries({
          queryKey: trpc.ui.list.queryKey({ gameId }),
        })
        toast.success(`已新建 UI 组件「${created.name}」`)
        navigate(
          `/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(created.id)}/create`,
          { replace: true }
        )
      } catch (err) {
        const msg = formatErrorMessage(err)
        setCreatingNewError(msg)
        toast.error('新建 UI 组件失败', { description: msg })
      }
    })()
  }, [isNewRoute, gameId, navigate, queryClient, uiSummaries.length])

  // ---------------- Draft Editing & Debounced Auto-Save ----------------

  const draftRef = useRef<UiDraftSnapshot | null>(null)
  const isDirtyRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)
  const inFlightSaveRef = useRef<Promise<void> | null>(null)

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
  }, [])

  const invalidateUiCaches = useCallback(
    async (assetId?: string | null) => {
      if (!gameId) return
      await queryClient.invalidateQueries({
        queryKey: trpc.ui.list.queryKey({ gameId }),
      })
      if (assetId) {
        await queryClient.invalidateQueries({
          queryKey: trpc.ui.get.queryKey({ gameId, id: assetId }),
        })
      } else {
        await queryClient.invalidateQueries({
          queryKey: trpc.ui.get.queryKey(),
        })
      }
    },
    [gameId, queryClient]
  )

  const persistDraftSnapshot = useCallback(
    async (snapshot: UiDraftSnapshot) => {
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
          const updated = await trpcClient.ui.update.mutate(
            buildUiUpdatePayload(gameId, snapshot)
          )
          queryClient.setQueryData(
            trpc.ui.get.queryKey({ gameId, id: updated.id }),
            (prev: typeof serverView | undefined) =>
              prev
                ? { ...updated, downstreamReferences: prev.downstreamReferences }
                : { ...updated, downstreamReferences: [] }
          )
          void queryClient.invalidateQueries({
            queryKey: trpc.ui.list.queryKey({ gameId }),
          })
          if (draftRef.current?.id === updated.id) {
            if (!isDirtyRef.current) {
              draftRef.current = updated
              setDraftAsset(updated)
            }
            setSaveStatus(isDirtyRef.current ? 'dirty' : 'idle')
          }
        } catch (err) {
          if (draftRef.current?.id === snapshot.id) {
            setSaveStatus('error')
          }
          toast.error('保存 UI 草稿失败', { description: formatErrorMessage(err) })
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
      await persistDraftSnapshot(snap)
    } else if (inFlightSaveRef.current) {
      await inFlightSaveRef.current
    }
  }, [clearSaveTimer, persistDraftSnapshot])

  // Hydrate draft when switching assets or receiving refreshed server data (flush outgoing asset first)
  useEffect(() => {
    if (!serverView) {
      if (!resolvedAssetId) {
        if (isDirtyRef.current && draftRef.current?.id) {
          const outgoing = draftRef.current
          clearSaveTimer()
          isDirtyRef.current = false
          void persistDraftSnapshot(outgoing)
        } else {
          isDirtyRef.current = false
        }
        draftRef.current = null
        setDraftAsset(null)
        setSaveStatus('idle')
      }
      return
    }
    const switched = draftRef.current?.id !== serverView.id
    if (switched) {
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id) {
        const outgoing = draftRef.current
        isDirtyRef.current = false
        void persistDraftSnapshot(outgoing)
      } else {
        isDirtyRef.current = false
      }
      draftRef.current = serverView
      setDraftAsset(serverView)
      setSaveStatus('idle')
      setPreviewKind(serverView.svgUrl ? 'svg' : 'png')
      setNaturalDims(null)
      setReferenceUpload(
        serverView.referenceImageUrl
          ? {
              uploadId: '',
              versionId: serverView.activeReferenceVersionId ?? null,
              filename: '已保存参考图',
              previewUrl: serverView.referenceImageUrl,
            }
          : null
      )
      if (serverView.hudLayout?.showSliceGuides !== undefined) {
        setShowGuides(serverView.hudLayout.showSliceGuides)
      }
      if (serverView.hudLayout?.width && serverView.hudLayout?.height) {
        setStretchW(Math.max(64, Math.min(640, serverView.hudLayout.width)))
        setStretchH(Math.max(32, Math.min(300, serverView.hudLayout.height)))
      } else if (serverView.category === 'panel') {
        setStretchW(460)
        setStretchH(168)
      } else if (serverView.category === 'button') {
        setStretchW(240)
        setStretchH(64)
      } else if (serverView.category === 'bar_frame') {
        setStretchW(320)
        setStretchH(44)
      } else {
        setStretchW(84)
        setStretchH(84)
      }
      return
    }

    if (!isDirtyRef.current) {
      draftRef.current = serverView
      setDraftAsset(serverView)
    } else if (draftRef.current) {
      const merged: UiDraftSnapshot = {
        ...serverView,
        name: draftRef.current.name,
        category: draftRef.current.category,
        outputMode: draftRef.current.outputMode,
        aspectRatio: draftRef.current.aspectRatio,
        prompt: draftRef.current.prompt,
        paletteNote: draftRef.current.paletteNote,
        suiteRefAssetId: draftRef.current.suiteRefAssetId,
        sliceMargins: draftRef.current.sliceMargins,
      }
      draftRef.current = merged
      setDraftAsset(merged)
    }
  }, [serverView, resolvedAssetId, clearSaveTimer, persistDraftSnapshot])

  // Flush dirty draft on `pagehide` (keepalive) and SPA unmount
  useEffect(() => {
    const flushOnPageHide = () => {
      if (!isDirtyRef.current || !draftRef.current?.id || !gameId) return
      const payload = buildUiUpdatePayload(gameId, draftRef.current)
      clearSaveTimer()
      sendKeepaliveJson('/api/trpc/ui.update', payload, {
        label: `ui.update(${draftRef.current.id})`,
      })
    }
    window.addEventListener('pagehide', flushOnPageHide)
    return () => {
      window.removeEventListener('pagehide', flushOnPageHide)
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current?.id && gameId) {
        const snap = draftRef.current
        isDirtyRef.current = false
        void trpcClient.ui.update.mutate(buildUiUpdatePayload(gameId, snap)).catch((err) => {
          console.warn('[UiWorkshop] Failed to flush UI draft on unmount:', err)
        })
      }
    }
  }, [clearSaveTimer, gameId])

  const activeAsset: UiDraftSnapshot = useMemo(
    () => draftAsset ?? serverView ?? createFallbackUiAsset(stylePackId, isPixelStyle),
    [draftAsset, serverView, stylePackId, isPixelStyle]
  )

  const handlePatchDraft = useCallback(
    (patch: Partial<UiDraftSnapshot>) => {
      const base: UiDraftSnapshot | null = draftRef.current ?? serverView
      if (!base) return
      const next: UiDraftSnapshot = { ...base, ...patch }
      draftRef.current = next
      setDraftAsset(next)
      isDirtyRef.current = true
      setSaveStatus('dirty')
      clearSaveTimer()
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        if (!isDirtyRef.current || !draftRef.current?.id) return
        const snap = draftRef.current
        isDirtyRef.current = false
        void persistDraftSnapshot(snap)
      }, 600)
    },
    [serverView, clearSaveTimer, persistDraftSnapshot]
  )

  const marginsDirty = useMemo(() => {
    if (!serverView) return false
    const a = activeAsset.sliceMargins
    const b = serverView.sliceMargins
    return (
      Math.abs(a.left - b.left) > 0.001 ||
      Math.abs(a.right - b.right) > 0.001 ||
      Math.abs(a.top - b.top) > 0.001 ||
      Math.abs(a.bottom - b.bottom) > 0.001
    )
  }, [activeAsset.sliceMargins, serverView])

  const handleSaveMarginsNow = useCallback(async () => {
    if (!gameId || !activeAsset.id) return
    setSavingMargins(true)
    try {
      clearSaveTimer()
      const snap = draftRef.current ?? activeAsset
      isDirtyRef.current = false
      await persistDraftSnapshot(snap)
      toast.success(`已保存「${snap.name}」的 9-Slice 切线`)
    } finally {
      setSavingMargins(false)
    }
  }, [gameId, activeAsset, clearSaveTimer, persistDraftSnapshot])

  // ---------------- Progress & Step Resolution ----------------

  const uiProgress = useMemo<UiProgress>(() => {
    if (serverView?.progress) return serverView.progress
    const matchedSummary = resolvedAssetId
      ? uiSummaries.find((s) => s.id === resolvedAssetId)
      : undefined
    if (matchedSummary?.progress) return matchedSummary.progress
    return resolveUiAssetProgress(activeAsset)
  }, [serverView?.progress, resolvedAssetId, uiSummaries, activeAsset])

  const resolvedSteps = useMemo(() => resolveSteps(UI_STEPS, uiProgress), [uiProgress])

  const requestedStepState = useMemo(
    () => resolvedSteps.find((s) => s.id === requestedStep),
    [resolvedSteps, requestedStep]
  )

  const effectiveStep: UiStepId =
    requestedStepState?.state === 'locked'
      ? ((getFirstAccessibleStep(resolvedSteps)?.id as UiStepId | undefined) ?? 'create')
      : requestedStep

  // Mark `hasPreviewed` when visiting Step ② preview on a ready UI asset
  const markedPreviewIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (
      requestedStep !== 'preview' ||
      !gameId ||
      !serverView?.id ||
      serverView.hasPreviewed ||
      !uiProgress.hasAssets ||
      markedPreviewIdRef.current === serverView.id
    ) {
      return
    }
    markedPreviewIdRef.current = serverView.id
    void trpcClient.ui.update
      .mutate({ gameId, id: serverView.id, hasPreviewed: true })
      .then(() => invalidateUiCaches(serverView.id))
      .catch(() => {})
  }, [
    requestedStep,
    gameId,
    serverView?.id,
    serverView?.hasPreviewed,
    uiProgress.hasAssets,
    invalidateUiCaches,
  ])

  // ---------------- Derived Lists (All UI Assets, Hotbar Icons, Versions) ----------------

  const allUiAssetsForKit = useMemo<UiAsset[]>(() => {
    return uiSummaries.map((s) => {
      if (serverView && s.id === serverView.id) {
        return activeAsset
      }
      return {
        version: 1,
        id: s.id,
        name: s.name,
        category: s.category,
        outputMode: s.outputMode,
        aspectRatio: s.aspectRatio,
        prompt: '',
        stylePackId: s.stylePackId,
        isPixelStyle: s.isPixelStyle,
        file: 'image.png',
        imageUrl: s.imageUrl,
        svgUrl: s.svgUrl,
        svgGroupCount: s.svgGroupCount,
        sliceMargins: s.sliceMargins,
        lastAudit: null,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      }
    })
  }, [uiSummaries, serverView, activeAsset])

  const hotbarIcons = useMemo<HudHotbarIconItem[]>(() => {
    const out: HudHotbarIconItem[] = []
    const propList = propListQuery.data ?? []
    for (const p of propList) {
      if (p.category === 'skill_icon' && p.imageUrl) {
        out.push({
          id: p.id,
          name: p.name,
          imageUrl: p.imageUrl,
          fullBleed: p.framing === 'full_bleed',
        })
      }
    }
    for (const p of propList) {
      if (p.category === 'inventory_icon' && p.imageUrl) {
        out.push({
          id: p.id,
          name: p.name,
          imageUrl: p.imageUrl,
          fullBleed: false,
        })
      }
    }
    for (const part of modularOverviewQuery.data?.parts ?? []) {
      if (part.imageUrl) {
        out.push({ id: part.id, name: part.name, imageUrl: part.imageUrl, fullBleed: false })
      }
    }
    return out.slice(0, 6)
  }, [propListQuery.data, modularOverviewQuery.data?.parts])

  const allVersions = useMemo<VersionPanelEntry[]>(
    () => (serverView?.versions ?? []) as VersionPanelEntry[],
    [serverView?.versions]
  )

  const baseVersions = useMemo(
    () => allVersions.filter((v) => v.slot === 'base'),
    [allVersions]
  )

  const activeBySlot = useMemo<Record<string, string | undefined>>(() => {
    const map: Record<string, string | undefined> = {}
    if (serverView?.activeVersionId) map.base = serverView.activeVersionId
    if (serverView?.activeReferenceVersionId) map.reference = serverView.activeReferenceVersionId
    return map
  }, [serverView?.activeVersionId, serverView?.activeReferenceVersionId])

  // ---------------- Navigation & CRUD Handlers ----------------

  const navigateToAsset = useCallback(
    (assetId: string, step: UiStepId = requestedStep) => {
      if (!gameId) return
      void flushPendingDraft()
      navigate(`/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(assetId)}/${step}`)
    },
    [gameId, requestedStep, flushPendingDraft, navigate]
  )

  const handleSelectStep = useCallback(
    (step: UiStepId) => {
      if (!gameId || !resolvedAssetId) return
      void flushPendingDraft()
      navigate(
        `/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(resolvedAssetId)}/${step}`
      )
    },
    [gameId, resolvedAssetId, flushPendingDraft, navigate]
  )

  const handleOpenStyleLab = useCallback(() => {
    if (activeStylePack?.id) {
      navigate(`/styles/${encodeURIComponent(activeStylePack.id)}`)
    } else {
      navigate('/styles')
    }
  }, [activeStylePack?.id, navigate])

  const openInspectorTab = useCallback(
    (tab: InspectorTabId) => {
      setStoredInspectorTab(tab)
      setInspectorTab(tab)
    },
    [setStoredInspectorTab]
  )

  const handleCreateAsset = useCallback(
    async (initialCategory?: UiAssetCategory) => {
      if (!gameId) return
      await flushPendingDraft()
      const cat = initialCategory ?? (categoryFilter !== 'all' ? categoryFilter : 'panel')
      try {
        const created = await trpcClient.ui.create.mutate({
          gameId,
          name: `${UI_CATEGORY_META[cat].shortLabel} ${uiSummaries.length + 1}`,
          category: cat,
          outputMode: 'png_rgba',
        })
        await invalidateUiCaches(created.id)
        toast.success(`已新建 UI 组件「${created.name}」`)
        navigate(
          `/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(created.id)}/create`
        )
      } catch (err) {
        toast.error('新建 UI 组件失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, categoryFilter, uiSummaries.length, flushPendingDraft, invalidateUiCaches, navigate]
  )

  const handleRenameAsset = useCallback(
    async (nextName: string) => {
      if (!gameId || !activeAsset.id) return
      try {
        await trpcClient.ui.rename.mutate({
          gameId,
          id: activeAsset.id,
          name: nextName,
        })
        handlePatchDraft({ name: nextName })
        await invalidateUiCaches(activeAsset.id)
        toast.success(`已重命名为「${nextName}」`)
      } catch (err) {
        toast.error('重命名失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeAsset.id, handlePatchDraft, invalidateUiCaches]
  )

  const handleDeleteAsset = useCallback(
    async (id: string) => {
      if (!gameId) return
      try {
        await trpcClient.ui.delete.mutate({ gameId, id })
        await queryClient.invalidateQueries({
          queryKey: trpc.ui.list.queryKey({ gameId }),
        })
        toast.info('已删除 UI 组件')
        if (id === resolvedAssetId) {
          const remaining = uiSummaries.filter((a) => a.id !== id)
          if (remaining.length > 0) {
            navigate(
              `/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(remaining[0].id)}/create`,
              { replace: true }
            )
          } else {
            navigate(`/g/${encodeURIComponent(gameId)}/ui`, { replace: true })
          }
        }
      } catch (err) {
        toast.error('无法删除 UI 组件', { description: formatErrorMessage(err) })
        throw err
      }
    },
    [gameId, resolvedAssetId, uiSummaries, queryClient, navigate]
  )

  const handleUploadReference = useCallback(
    async (file: File) => {
      if (!gameId || !activeAsset.id) return
      setUploadingRef(true)
      try {
        await flushPendingDraft()
        const uploaded = await uploadFile(file, gameId, {
          filename: file.name,
          contentType: file.type || 'image/png',
        })
        const res = await trpcClient.ui.uploadAsset.mutate({
          gameId,
          id: activeAsset.id,
          uploadId: uploaded.uploadId,
          target: 'reference',
          label: `参考图：${file.name}`,
        })
        setReferenceUpload({
          uploadId: uploaded.uploadId,
          versionId: res.versionId ?? res.asset.activeReferenceVersionId ?? null,
          filename: file.name,
          previewUrl: res.asset.referenceImageUrl || URL.createObjectURL(file),
        })
        await invalidateUiCaches(activeAsset.id)
        toast.success('已上传并保存 UI 参考图')
      } catch (err) {
        toast.error('上传参考图失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingRef(false)
      }
    },
    [gameId, activeAsset.id, flushPendingDraft, invalidateUiCaches]
  )

  const handleClearReference = useCallback(() => {
    setReferenceUpload(null)
  }, [])

  const handleUploadCustomAsset = useCallback(
    async (file: File) => {
      if (!gameId || !activeAsset.id) return
      setUploadingAsset(true)
      try {
        await flushPendingDraft()
        const uploaded = await uploadFile(file, gameId, {
          filename: file.name,
          contentType: file.type || 'image/png',
        })
        await trpcClient.ui.uploadAsset.mutate({
          gameId,
          id: activeAsset.id,
          uploadId: uploaded.uploadId,
          target: 'base',
          applySuggestedMargins: !activeAsset.imageUrl,
          label: `本地上传：${file.name}`,
        })
        await invalidateUiCaches(activeAsset.id)
        toast.success('已上传本地 UI 图并存为新版本')
      } catch (err) {
        toast.error('上传 UI 图像失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingAsset(false)
      }
    },
    [gameId, activeAsset.id, activeAsset.imageUrl, flushPendingDraft, invalidateUiCaches]
  )

  const handleGenerate = useCallback(async () => {
    if (!gameId || !activeAsset.id || !activeAsset.prompt.trim()) return
    setSubmittingJob(true)
    try {
      await flushPendingDraft()
      const effectiveMode =
        !allowUiSvgLayering && activeAsset.outputMode === 'svg_layering'
          ? 'png_rgba'
          : activeAsset.outputMode
      await trpcClient.ui.generate.mutate({
        gameId,
        uiId: activeAsset.id,
        name: activeAsset.name.trim() || undefined,
        category: activeAsset.category,
        outputMode: effectiveMode,
        aspectRatio: activeAsset.aspectRatio,
        prompt: activeAsset.prompt.trim(),
        paletteNote: activeAsset.paletteNote?.trim() || undefined,
        suiteRefAssetId: activeAsset.suiteRefAssetId || undefined,
        referenceVersionId:
          referenceUpload
            ? (referenceUpload.versionId ?? serverView?.activeReferenceVersionId ?? undefined)
            : undefined,
        applySuggestedMargins: !activeAsset.imageUrl,
        imageSize,
      })
    } catch (err) {
      toast.error('启动 UI 生成任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [
    gameId,
    activeAsset,
    allowUiSvgLayering,
    referenceUpload,
    serverView?.activeReferenceVersionId,
    imageSize,
    flushPendingDraft,
  ])

  const handleAudit = useCallback(async () => {
    if (!gameId || !activeAsset.id) return
    setSubmittingJob(true)
    try {
      await flushPendingDraft()
      await trpcClient.ui.audit.mutate({
        gameId,
        uiId: activeAsset.id,
        baseVersionId: serverView?.activeVersionId ?? undefined,
      })
    } catch (err) {
      toast.error('启动 UI 可读性体检失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, activeAsset.id, serverView?.activeVersionId, flushPendingDraft])

  const handleActivateVersion = useCallback(
    async (entry: VersionPanelEntry) => {
      if (!gameId || !activeAsset.id) return
      try {
        await flushPendingDraft()
        await trpcClient.ui.activateVersion.mutate({
          gameId,
          id: activeAsset.id,
          versionId: entry.id,
        })
        await invalidateUiCaches(activeAsset.id)
        toast.success(`已切换生效版本「${entry.label}」`)
      } catch (err) {
        toast.error('切换版本失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeAsset.id, flushPendingDraft, invalidateUiCaches]
  )

  const handleToggleStarVersion = useCallback(
    async (entry: VersionPanelEntry, starred: boolean) => {
      if (!gameId || !activeAsset.id) return
      try {
        await trpcClient.ui.starVersion.mutate({
          gameId,
          id: activeAsset.id,
          versionId: entry.id,
          starred,
        })
        await invalidateUiCaches(activeAsset.id)
      } catch (err) {
        toast.error('星标保护失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeAsset.id, invalidateUiCaches]
  )

  const handleDeleteVersion = useCallback(
    async (entry: VersionPanelEntry) => {
      if (!gameId || !activeAsset.id) return
      try {
        await trpcClient.ui.deleteVersion.mutate({
          gameId,
          id: activeAsset.id,
          versionId: entry.id,
        })
        await invalidateUiCaches(activeAsset.id)
      } catch (err) {
        toast.error('删除版本失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, activeAsset.id, invalidateUiCaches]
  )

  const handleHudBindingChange = useCallback(
    (next: UiHudThemeBinding) => {
      if (!gameId) return
      void trpcClient.ui.updateHudBinding
        .mutate({ gameId, uiHudBinding: next })
        .then(() => {
          void queryClient.invalidateQueries({
            queryKey: trpc.games.get.queryKey({ id: gameId }),
          })
        })
        .catch((err) => {
          toast.error('保存 HUD 套件绑定失败', { description: formatErrorMessage(err) })
        })
    },
    [gameId, queryClient]
  )

  const handleSyncSingleAsset = useCallback(
    async (
      asset: UiAsset,
      maxDim: 256 | 512 | 1024,
      config: SyncExportConfig
    ): Promise<SyncExportResult | null> => {
      if (!gameId || !asset.id) return null
      await flushPendingDraft()
      const files = await buildUiKitExportFiles({
        assets: [asset],
        maxDim,
        includeButtonStates: true,
        includeUnityMeta: true,
        includeCssVariables: true,
      })
      const slug = `ui_${slugifyUiSegment(asset.name || asset.id, asset.id)}`
      const res = await syncExportFiles({
        gameId,
        targetDir: config.targetDir,
        files,
        sendBatch: (batch) =>
          trpcClient.ui.syncExport.mutate({
            gameId,
            id: asset.id,
            targetDir: config.targetDir,
            createSubfolder: config.createSubfolder,
            subfolderSlug: slug,
            files: batch,
          }),
      })
      await invalidateUiCaches(asset.id)
      toast.success(`已同步 ${res.writtenFiles.length} 个 UI 文件至工程目录`, {
        description: res.outputDir,
      })
      return res
    },
    [gameId, flushPendingDraft, invalidateUiCaches]
  )

  const handleSyncBatchExport = useCallback(
    async (opts: {
      assets: UiAsset[]
      maxDim: 256 | 512 | 1024
      includeButtonStates: boolean
      includeUnityMeta: boolean
      includeCssVariables: boolean
      config: SyncExportConfig
    }): Promise<SyncExportResult | null> => {
      if (!gameId || opts.assets.length === 0) return null
      await flushPendingDraft()
      const files = await buildUiKitExportFiles({
        assets: opts.assets,
        maxDim: opts.maxDim,
        includeButtonStates: opts.includeButtonStates,
        includeUnityMeta: opts.includeUnityMeta,
        includeCssVariables: opts.includeCssVariables,
      })
      const res = await syncExportFiles({
        gameId,
        targetDir: opts.config.targetDir,
        files,
        sendBatch: (batch) =>
          trpcClient.ui.syncExport.mutate({
            gameId,
            assetIds: opts.assets.map((a) => a.id),
            targetDir: opts.config.targetDir,
            createSubfolder: opts.config.createSubfolder,
            subfolderSlug: 'ui_theme_pack',
            files: batch,
          }),
      })
      await invalidateUiCaches(resolvedAssetId)
      toast.success(`已同步整套 UI Kit（${res.writtenFiles.length} 个文件）到本地工程`, {
        description: res.outputDir,
      })
      return res
    },
    [gameId, resolvedAssetId, flushPendingDraft, invalidateUiCaches]
  )

  // ---------------- Left Column: AssetList Items (STRICTLY BEFORE ANY EARLY RETURN!) ----------------

  const downstreamRefsForActive = serverView?.downstreamReferences ?? []

  const assetListItems = useMemo<AssetListItem[]>(() => {
    const filtered =
      categoryFilter === 'all'
        ? uiSummaries
        : uiSummaries.filter((a) => a.category === categoryFilter)

    return filtered.map((a) => {
      const running = jobsState.runningJobsByUiId[a.id]
      const steps = resolveSteps(UI_STEPS, a.progress)
      const isSelected = a.id === resolvedAssetId
      const hasProtection = isSelected && downstreamRefsForActive.length > 0

      return {
        id: a.id,
        name: a.name,
        subtitle: `${UI_CATEGORY_META[a.category].shortLabel} · ${a.aspectRatio}`,
        thumbnailUrl: a.previewUrl || a.imageUrl || null,
        pixelatedThumbnail: a.isPixelStyle,
        tags: [a.category, UI_CATEGORY_META[a.category].shortLabel, a.hasSvg ? 'SVG' : 'PNG'],
        steps,
        runningJobsCount: running?.count,
        runningJobLabel: running?.label,
        updatedAt: a.updatedAt,
        badge: a.hasSvg ? 'SVG' : a.auditPassed ? '已检' : undefined,
        badgeVariant: a.hasSvg ? 'default' : a.auditPassed ? 'success' : 'secondary',
        deletable: !hasProtection,
        deleteDisabledReason: hasProtection
          ? `被 ${downstreamRefsForActive.map((r) => r.name).slice(0, 2).join('、')} 引用，受删除保护`
          : undefined,
      }
    })
  }, [
    uiSummaries,
    categoryFilter,
    jobsState.runningJobsByUiId,
    resolvedAssetId,
    downstreamRefsForActive,
  ])

  // ---------------- Route Guards & Early Returns (STRICTLY AFTER ALL HOOKS!) ----------------

  if (!gameId) {
    return <Navigate to="/" replace />
  }

  // Redirect bare `/g/:gameId/ui` or step-only `/g/:gameId/ui/:step` to first UI asset
  if (!isNewRoute && !routeAssetId && resolvedAssetId && !uiListQuery.isLoading) {
    return (
      <Navigate
        to={`/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(resolvedAssetId)}/${requestedStep}`}
        replace
      />
    )
  }

  // Empty game with zero UI assets: redirect deep-linked locked steps (`/preview`, `/export`) to `/create`
  if (
    !isNewRoute &&
    !routeAssetId &&
    !resolvedAssetId &&
    !uiListQuery.isLoading &&
    requestedStep !== 'create'
  ) {
    return <Navigate to={`/g/${encodeURIComponent(gameId)}/ui/create`} replace />
  }

  // Redirect locked steps when current asset has no generated/uploaded image yet
  if (
    !isNewRoute &&
    resolvedAssetId &&
    serverView &&
    requestedStepState?.state === 'locked'
  ) {
    const firstAccessible = getFirstAccessibleStep(resolvedSteps)
    if (firstAccessible && firstAccessible.id !== requestedStep) {
      return (
        <Navigate
          to={`/g/${encodeURIComponent(gameId)}/ui/${encodeURIComponent(resolvedAssetId)}/${firstAccessible.id}`}
          replace
        />
      )
    }
  }

  // `/g/:gameId/ui/new` spinner / error
  if (isNewRoute) {
    return (
      <main
        id="studio-main"
        className="flex flex-1 items-center justify-center bg-[#0B0E14] p-8 text-xs text-slate-400"
      >
        {creatingNewError ? (
          <div className="space-y-3 text-center">
            <p className="text-rose-300">新建 UI 组件失败：{creatingNewError}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate(`/g/${encodeURIComponent(gameId)}/ui`, { replace: true })}
            >
              返回 UI 工坊
            </Button>
          </div>
        ) : (
          <div className="inline-flex items-center gap-2">
            <Loader2 className="size-4 animate-spin text-sky-400" aria-hidden="true" />
            <span>正在新建 UI 组件…</span>
          </div>
        )}
      </main>
    )
  }

  const leftAssetList = (
    <AssetList
      title="UI 组件列表"
      items={assetListItems}
      selectedId={resolvedAssetId}
      onSelect={(id) => navigateToAsset(id, effectiveStep)}
      onCreate={() => void handleCreateAsset()}
      createLabel="新建组件"
      onDelete={handleDeleteAsset}
      loading={uiListQuery.isLoading}
      emptyText="还没有 UI 组件，点击上方「+ 新建组件」开始制作九宫格面板、按钮、血条或技能槽。"
      searchPlaceholder="搜索 UI 组件…"
      headerExtra={
        <div className="flex flex-wrap gap-1 text-[10px]">
          {(
            [
              { id: 'all', label: '全部' },
              { id: 'panel', label: '面板' },
              { id: 'button', label: '按钮' },
              { id: 'bar_frame', label: '血条' },
              { id: 'slot_frame', label: '方槽' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={categoryFilter === f.id}
              onClick={() => setCategoryFilter(f.id)}
              className={`cursor-pointer rounded border px-1.5 py-0.5 font-medium transition-colors ${
                categoryFilter === f.id
                  ? 'border-sky-400/60 bg-sky-500/18 text-sky-100'
                  : 'border-slate-800 bg-[#090C13] text-slate-400 hover:text-slate-200'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      }
    />
  )

  const rightInspector = resolvedAssetId ? (
    <InspectorTabs
      value={inspectorTab}
      onValueChange={setInspectorTab}
      tabsMeta={{
        post: { label: '9-Slice' },
        versions: {
          badge: allVersions.length > 0 ? allVersions.length : undefined,
        },
      }}
      paramsContent={
        <UiParamsTab
          asset={activeAsset}
          allAssets={allUiAssetsForKit}
          activeStylePack={activeStylePack}
          worldMetrics={worldMetrics}
          allowUiSvgLayering={allowUiSvgLayering}
          imageSize={imageSize}
          onImageSizeChange={setImageSize}
          suiteRefAssetId={activeAsset.suiteRefAssetId ?? ''}
          onSuiteRefAssetIdChange={(id) => handlePatchDraft({ suiteRefAssetId: id || null })}
          referenceUpload={referenceUpload}
          uploadingRef={uploadingRef}
          onUploadReference={handleUploadReference}
          onClearReference={handleClearReference}
          uploadingAsset={uploadingAsset}
          onUploadCustomAsset={handleUploadCustomAsset}
          demoMode={demoMode}
          generateJob={jobsState.generateJob}
          activeJobs={jobsState.activeJobs}
          submitting={submittingJob}
          onPatchDraft={handlePatchDraft}
          onGenerate={handleGenerate}
          onCancelJob={jobsState.cancelJob}
          onOpenStyleLab={handleOpenStyleLab}
        />
      }
      postContent={
        <UiNineSliceTab
          asset={activeAsset}
          margins={activeAsset.sliceMargins}
          suggestedMargins={serverView?.suggestedSliceMargins}
          naturalDims={naturalDims}
          marginsDirty={marginsDirty}
          savingMargins={savingMargins}
          onMarginsChange={(next: NineSliceMargins) => handlePatchDraft({ sliceMargins: next })}
          onSaveMargins={handleSaveMarginsNow}
          onOpenPreviewStep={() => handleSelectStep('preview')}
        />
      }
      versionsContent={
        <UiVersionsTab
          entries={allVersions}
          activeBySlot={activeBySlot}
          disabled={Boolean(jobsState.generateJob)}
          disabledReason="UI 生成任务运行中，完成后可切换版本"
          onActivate={handleActivateVersion}
          onToggleStar={handleToggleStarVersion}
          onDelete={handleDeleteVersion}
        />
      }
      exportContent={
        <UiExportTab
          asset={activeAsset}
          demoMode={demoMode}
          onSyncSingleAsset={handleSyncSingleAsset}
          onOpenBatchExportStep={() => handleSelectStep('export')}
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
      layoutId="pf-ui-workshop-v1"
      stepRailProps={{
        steps: resolvedSteps,
        currentStep: effectiveStep,
        onSelectStep: handleSelectStep,
        leftSlot: (
          <div className="flex items-center gap-1.5 pr-1 text-xs font-semibold text-slate-100">
            <Frame className="size-3.5 text-sky-300" aria-hidden="true" />
            <span className="hidden sm:inline">UI 工坊</span>
          </div>
        ),
      }}
      assetList={leftAssetList}
      leftPanelLabel="UI 组件列表"
      inspector={rightInspector}
      rightPanelLabel="检视器"
    >
      {/* No API Key Banner */}
      {demoMode && (
        <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <KeyRound className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              当前未配置 Gemini API Key：可免费测试九宫格切线、多尺寸 Retina 拉伸、深色 HUD
              叠层与 Godot/Unity/CSS 导出；配置 Key 后可生成新 UI 组件。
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
      {!resolvedAssetId ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6">
          {uiListQuery.isLoading ? (
            <div className="inline-flex items-center gap-2 text-xs text-slate-400">
              <Loader2 className="size-4 animate-spin text-sky-400" aria-hidden="true" />
              <span>正在加载 UI 组件列表…</span>
            </div>
          ) : (
            <EmptyState
              icon={<Frame className="size-5 text-sky-300" aria-hidden="true" />}
              title="还没有游戏 UI 组件"
              description="新建你的九宫格面板、游戏按钮、血条外框或技能方槽，支持透明光栅 PNG 与矢量分层 SVG，并在 Retina 画布与深色 HUD 实景中一键验收与导出 Godot / Unity / CSS。"
              actionLabel="新建第一个 UI 组件"
              actionIcon={<Plus className="size-3.5" aria-hidden="true" />}
              onAction={() => void handleCreateAsset('panel')}
            />
          )}
        </div>
      ) : uiGetQuery.isLoading && !serverView ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6 text-xs text-slate-400">
          <Loader2 className="mr-2 size-4 animate-spin text-sky-400" aria-hidden="true" />
          <span>正在加载 UI 组件与版本历史…</span>
        </div>
      ) : uiGetQuery.isError && !serverView ? (
        <div className="flex h-full min-h-[420px] items-center justify-center p-6">
          <EmptyState
            icon={<Frame className="size-5 text-sky-300" aria-hidden="true" />}
            title="未找到该 UI 组件"
            description="该 UI 组件可能已被删除或 ID 无效，可从左侧重新选择或新建组件。"
            actionLabel="新建 UI 组件"
            actionIcon={<Plus className="size-3.5" aria-hidden="true" />}
            onAction={() => void handleCreateAsset('panel')}
          />
        </div>
      ) : effectiveStep === 'create' ? (
        <CreateStep
          asset={activeAsset}
          margins={activeAsset.sliceMargins}
          marginsDirty={marginsDirty}
          savingMargins={savingMargins}
          onMarginsChange={(next) => handlePatchDraft({ sliceMargins: next })}
          onSaveMargins={handleSaveMarginsNow}
          onImageDimensions={setNaturalDims}
          previewKind={previewKind}
          onPreviewKindChange={setPreviewKind}
          backdrop={backdrop}
          onBackdropChange={setBackdrop}
          showGuides={showGuides}
          onShowGuidesChange={setShowGuides}
          imageSize={imageSize}
          allowUiSvgLayering={allowUiSvgLayering}
          demoMode={demoMode}
          baseVersions={baseVersions}
          activeBaseVersionId={serverView?.activeVersionId ?? null}
          generateJob={jobsState.generateJob}
          auditJob={jobsState.auditJob}
          activeJobs={jobsState.activeJobs}
          submitting={submittingJob}
          uploadingAsset={uploadingAsset}
          onRename={handleRenameAsset}
          onPatchDraft={handlePatchDraft}
          onGenerate={handleGenerate}
          onAudit={handleAudit}
          onUploadCustomAsset={handleUploadCustomAsset}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onCancelJob={jobsState.cancelJob}
          onOpenNineSliceTab={() => openInspectorTab('post')}
          onGoToPreview={() => handleSelectStep('preview')}
        />
      ) : effectiveStep === 'preview' ? (
        <PreviewStep
          gameId={gameId}
          activeStylePack={activeStylePack}
          asset={activeAsset}
          allUiAssets={allUiAssetsForKit}
          margins={activeAsset.sliceMargins}
          marginsDirty={marginsDirty}
          savingMargins={savingMargins}
          onMarginsChange={(next) => handlePatchDraft({ sliceMargins: next })}
          onSaveMargins={handleSaveMarginsNow}
          onImageDimensions={setNaturalDims}
          previewKind={previewKind}
          onPreviewKindChange={setPreviewKind}
          backdrop={backdrop}
          onBackdropChange={setBackdrop}
          showGuides={showGuides}
          onShowGuidesChange={setShowGuides}
          stretchW={stretchW}
          stretchH={stretchH}
          onStretchWChange={setStretchW}
          onStretchHChange={setStretchH}
          hotbarIcons={hotbarIcons}
          characters={charactersQuery.data ?? []}
          preferredCharacterId={gameQuery.data?.game.lastOpenedCharacterId}
          scenes={sceneSummaries}
          activeScene={activeSceneQuery.data ?? null}
          selectedSceneId={effectiveSceneId}
          onSelectSceneId={setSelectedSceneId}
          hudBinding={gameQuery.data?.game.uiHudBinding}
          onHudBindingChange={handleHudBindingChange}
          auditJob={jobsState.auditJob}
          submitting={submittingJob}
          demoMode={demoMode}
          onAudit={handleAudit}
          onGoToExport={() => handleSelectStep('export')}
        />
      ) : (
        <ExportStep
          uiAssets={allUiAssetsForKit}
          selectedAsset={activeAsset}
          demoMode={demoMode}
          onSyncBatchExport={handleSyncBatchExport}
        />
      )}
    </WorkshopShell>
  )
}
