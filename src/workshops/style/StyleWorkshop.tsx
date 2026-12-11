import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  Copy,
  GitBranch,
  KeyRound,
  Loader2,
  Palette,
  Unlink,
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
  PERSPECTIVE_LABELS_ZH,
  type StyleArtRoute,
  type StyleBenchmarkMode,
  type StyleBenchmarkSlot,
  type StyleBible,
  type StyleCapabilities,
  type StyleFusionSpec,
  type StylePack,
  type StyleTechSpecs,
} from '@shared/types'
import {
  getFirstAccessibleStep,
  isValidStepId,
  resolveSteps,
  STYLE_STEPS,
  type StyleStepId,
} from '@shared/pipelines'
import { usePrefsStore } from '@/app/prefsStore'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'
import { sendKeepaliveJson } from '@/app/keepaliveClient'
import { uploadFile } from '@/app/uploadFile'
import { EmptyState } from '@/components/EmptyState'
import type { VersionPanelEntry } from '@/components/VersionPanel'
import { Button } from '@/components/ui/button'
import type { AppShellContext } from '@/shell/AppShell'
import { AssetList, type AssetListItem } from '@/shell/AssetList'
import { InspectorTabs } from '@/shell/InspectorTabs'
import { WorkshopShell } from '@/shell/WorkshopShell'
import { formatErrorMessage } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useStyleJobs } from './hooks/useStyleJobs'
import { StyleBindingTab } from './inspector/StyleBindingTab'
import { StyleCapabilitiesTab } from './inspector/StyleCapabilitiesTab'
import { StyleParamsTab, type StyleReferenceItem } from './inspector/StyleParamsTab'
import { StyleVersionsTab } from './inspector/StyleVersionsTab'
import { BenchmarkStep } from './steps/BenchmarkStep'
import { ConfigureStep, type ExtractCharacterOption } from './steps/ConfigureStep'
import { LockStep, type LineupCharacterOption } from './steps/LockStep'
import {
  applyBibleFieldPatch,
  applyBlacklistTagAdd,
  applyBlacklistTagRemove,
  applyCapabilitiesPatch,
  applyFusionAndTechPatch,
  buildRevertedOverrides,
  countPackOverrides,
  downscaleImageFileToPngBlob,
  getEditableRouteDefaultCapabilities,
  orderStylePacksAsTree,
  type OverrideRevertSection,
} from './styleHelpers'

const STYLES_SCOPE = { kind: 'styles' } as const

type RouteFilter = 'all' | StyleArtRoute
type SaveStatus = 'idle' | 'dirty' | 'saving' | 'error'

export interface StyleWorkshopProps {
  /** Explicitly force read-only demo guidance mode (e.g. when mounted under `/demo/style`) */
  demoMode?: boolean
}

/**
 * Full 3-Step Style Lab Workbench (① 设定 → ② 试样 → ③ 锁定).
 * Handles `/styles`, `/styles/new`, and `/styles/:styleId/:step?` with unified three-column
 * `WorkshopShell`, `StepRail` gating, hierarchical `AssetList`, `InspectorTabs`,
 * `styles/_jobs/` SSE task tracking, and `versionStore`-backed benchmark versions.
 */
export function StyleWorkshop({ demoMode: demoModeProp = false }: StyleWorkshopProps = {}) {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const params = useParams()
  const [, setSearchParams] = useSearchParams()
  const { openSettings } = useOutletContext<AppShellContext>()
  const setStoredInspectorTab = usePrefsStore((s) => s.setInspectorTab)

  const isDemoRoute = Boolean(demoModeProp || location.pathname.startsWith('/demo'))
  const isNewRoute = !isDemoRoute && /^\/styles\/new\/?$/.test(location.pathname)
  const routeStyleId = !isDemoRoute && !isNewRoute ? (params.styleId ?? null) : null
  const routeStepRaw = params.step ?? null

  // ---------------- Core Queries ----------------

  const statusQuery = useQuery(trpcApi.system.status.queryOptions())
  const studioConfigQuery = useQuery(trpcApi.system.getStudioConfig.queryOptions())
  const stylesListQuery = useQuery({
    ...trpcApi.styles.list.queryOptions(),
    enabled: !isDemoRoute,
    staleTime: 10_000,
  })
  const styleGetQuery = useQuery({
    ...trpcApi.styles.get.queryOptions({
      id: routeStyleId ?? '__none__',
      recordLastOpened: true,
    }),
    enabled: !isDemoRoute && Boolean(routeStyleId),
    staleTime: 5_000,
  })
  const gamesQuery = useQuery({
    ...trpcApi.games.list.queryOptions(),
    enabled: !isDemoRoute,
    staleTime: 30_000,
  })

  const gamesList = gamesQuery.data ?? []
  const characterQueries = useQueries({
    queries: gamesList.map((g) => ({
      ...trpcApi.character.list.queryOptions({ gameId: g.id }),
      enabled: !isDemoRoute && Boolean(g.id),
      staleTime: 30_000,
    })),
  })

  const isApiConfigured = Boolean(statusQuery.data?.configured)
  const aiDisabled = isDemoRoute || !isApiConfigured

  // ---------------- Background Jobs (`{ kind: 'styles' }`) ----------------

  const jobsState = useStyleJobs(routeStyleId, !isDemoRoute)

  // ---------------- `/styles/new` Auto-Create Handler ----------------

  const creatingNewRef = useRef(false)
  const [creatingNewError, setCreatingNewError] = useState<string | null>(null)

  useEffect(() => {
    if (!isNewRoute) {
      creatingNewRef.current = false
      return
    }
    if (creatingNewRef.current) return
    creatingNewRef.current = true
    setCreatingNewError(null)

    void (async () => {
      try {
        const existingCount = stylesListQuery.data?.length ?? 0
        const created = await trpcClient.styles.create.mutate({
          name: `游戏风格包 ${existingCount + 1}`,
        })
        await queryClient.invalidateQueries({ queryKey: trpc.styles.list.queryKey() })
        queryClient.setQueryData(
          trpc.styles.get.queryKey({ id: created.id, recordLastOpened: true }),
          created
        )
        toast.success(`已新建风格包「${created.name}」`)
        navigate(`/styles/${encodeURIComponent(created.id)}/configure`, { replace: true })
      } catch (err) {
        const msg = formatErrorMessage(err)
        setCreatingNewError(msg)
        toast.error('新建风格包失败', { description: msg })
      }
    })()
  }, [isNewRoute, navigate, queryClient, stylesListQuery.data?.length])

  // ---------------- Draft Editing & Debounced Auto-Save ----------------

  const serverView = styleGetQuery.data ?? null
  const [draftPack, setDraftPack] = useState<StylePack | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [routeFilter, setRouteFilter] = useState<RouteFilter>('all')
  const [mutatingAction, setMutatingAction] = useState(false)
  const [uploadingRef, setUploadingRef] = useState(false)

  const draftRef = useRef<StylePack | null>(null)
  const isDirtyRef = useRef(false)
  const saveTimerRef = useRef<number | null>(null)
  const inFlightSaveRef = useRef<Promise<StylePack | null> | null>(null)
  const prevAiJobActiveRef = useRef(false)

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
  }, [])

  const syncServerViewToCaches = useCallback(
    (updated: NonNullable<typeof serverView>) => {
      queryClient.setQueryData(
        trpc.styles.get.queryKey({ id: updated.id, recordLastOpened: true }),
        updated
      )
      queryClient.setQueryData(trpc.styles.get.queryKey({ id: updated.id }), updated)
      void queryClient.invalidateQueries({ queryKey: trpc.styles.list.queryKey() })
      if ((updated.referencedGames?.length ?? 0) > 0) {
        void queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() })
      }
    },
    [queryClient]
  )

  const persistPackSnapshot = useCallback(
    async (snapshot: StylePack, opts: { silent?: boolean } = {}): Promise<StylePack | null> => {
      if (!snapshot.id) return null
      setSaveStatus('saving')
      const promise = (async () => {
        try {
          const updated = snapshot.parentStylePackId
            ? await trpcClient.styles.update.mutate({
                id: snapshot.id,
                name: snapshot.name.trim() || '未命名风格包',
                sourceSummary: snapshot.sourceSummary,
                overrides: snapshot.overrides || {},
              })
            : await trpcClient.styles.update.mutate({
                id: snapshot.id,
                name: snapshot.name.trim() || '未命名风格包',
                fusion: snapshot.fusion,
                techSpecs: snapshot.techSpecs,
                bible: snapshot.bible,
                capabilities: snapshot.capabilities,
                sourceSummary: snapshot.sourceSummary,
              })

          syncServerViewToCaches(updated)
          // Only clear dirty flag if no newer edits happened while saving
          if (draftRef.current?.id === updated.id && !isDirtyRef.current) {
            draftRef.current = updated
            setDraftPack(updated)
          }
          setSaveStatus(isDirtyRef.current ? 'dirty' : 'idle')
          if (!opts.silent) {
            toast.success(`风格包「${updated.name}」已保存`, {
              description:
                (updated.referencedGames?.length ?? 0) > 0 ||
                (updated.childStylePacks?.length ?? 0) > 0
                  ? '已自动同步到关联游戏项目与未覆写的派生子风格（$0）。'
                  : '本地保存完成（$0）。',
            })
          }
          return updated
        } catch (err) {
          setSaveStatus('error')
          toast.error('保存风格包失败', { description: formatErrorMessage(err) })
          return null
        } finally {
          inFlightSaveRef.current = null
        }
      })()
      inFlightSaveRef.current = promise
      return promise
    },
    [syncServerViewToCaches]
  )

  const flushDraftNow = useCallback(
    async (opts: { silent?: boolean } = {}): Promise<StylePack | null> => {
      clearSaveTimer()
      if (inFlightSaveRef.current) {
        await inFlightSaveRef.current
      }
      if (!isDirtyRef.current || !draftRef.current) {
        return draftRef.current
      }
      const snapshot = draftRef.current
      isDirtyRef.current = false
      return persistPackSnapshot(snapshot, opts)
    },
    [clearSaveTimer, persistPackSnapshot]
  )

  // Hydrate draft from serverView whenever style switches or server refreshes cleanly
  useEffect(() => {
    if (!serverView) return
    const prevDraft = draftRef.current
    if (!prevDraft || prevDraft.id !== serverView.id) {
      if (prevDraft && isDirtyRef.current) {
        const prevSnapshot = prevDraft
        isDirtyRef.current = false
        clearSaveTimer()
        void persistPackSnapshot(prevSnapshot, { silent: true })
      }
      draftRef.current = serverView
      isDirtyRef.current = false
      setDraftPack(serverView)
      setSaveStatus('idle')
      return
    }

    if (!isDirtyRef.current) {
      draftRef.current = serverView
      setDraftPack(serverView)
    } else {
      // Preserve local unsaved edits while merging server-side benchmark/audit/binding updates
      const merged: StylePack = {
        ...prevDraft,
        status: serverView.status,
        benchmarks: serverView.benchmarks,
        lastAudit: serverView.lastAudit,
        referencedGames: serverView.referencedGames,
        childStylePacks: serverView.childStylePacks,
        ancestorChain: serverView.ancestorChain,
        inheritedBenchmarkSlots: serverView.inheritedBenchmarkSlots,
        updatedAt: serverView.updatedAt,
      }
      draftRef.current = merged
      setDraftPack(merged)
    }
  }, [serverView, clearSaveTimer, persistPackSnapshot])

  // When an extract or refine job finishes, accept fresh server Bible/Fusion immediately
  const hasActiveTextMutatingJob = Boolean(jobsState.extractJob || jobsState.refineJob)
  useEffect(() => {
    if (prevAiJobActiveRef.current && !hasActiveTextMutatingJob) {
      isDirtyRef.current = false
      clearSaveTimer()
      if (serverView) {
        draftRef.current = serverView
        setDraftPack(serverView)
        setSaveStatus('idle')
      }
    }
    prevAiJobActiveRef.current = hasActiveTextMutatingJob
  }, [hasActiveTextMutatingJob, serverView, clearSaveTimer])

  // Flush dirty draft on `pagehide` (keepalive with 60KB cap) and SPA unmount
  useEffect(() => {
    const flushOnPageHide = () => {
      if (!isDirtyRef.current || !draftRef.current?.id) return
      const snapshot = draftRef.current
      clearSaveTimer()
      const payload = snapshot.parentStylePackId
        ? {
            id: snapshot.id,
            name: snapshot.name.trim() || '未命名风格包',
            sourceSummary: snapshot.sourceSummary,
            overrides: snapshot.overrides || {},
          }
        : {
            id: snapshot.id,
            name: snapshot.name.trim() || '未命名风格包',
            fusion: snapshot.fusion,
            techSpecs: snapshot.techSpecs,
            bible: snapshot.bible,
            capabilities: snapshot.capabilities,
            sourceSummary: snapshot.sourceSummary,
          }
      const fallbackPayload = {
        id: snapshot.id,
        name: snapshot.name.trim() || '未命名风格包',
        ...(snapshot.parentStylePackId ? {} : { fusion: snapshot.fusion, techSpecs: snapshot.techSpecs }),
      }
      sendKeepaliveJson('/api/trpc/styles.update', payload, {
        fallbackPayload,
        label: `styles.update(${snapshot.id})`,
      })
    }

    window.addEventListener('pagehide', flushOnPageHide)
    return () => {
      window.removeEventListener('pagehide', flushOnPageHide)
      clearSaveTimer()
      if (isDirtyRef.current && draftRef.current) {
        const snapshot = draftRef.current
        isDirtyRef.current = false
        void persistPackSnapshot(snapshot, { silent: true })
      }
    }
  }, [clearSaveTimer, persistPackSnapshot])

  const updateDraftLocal = useCallback(
    (updater: (prev: StylePack) => StylePack) => {
      setDraftPack((prev) => {
        const base = prev ?? serverView
        if (!base) return prev
        const next = updater(base)
        draftRef.current = next
        isDirtyRef.current = true
        setSaveStatus('dirty')
        clearSaveTimer()
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null
          void flushDraftNow({ silent: true })
        }, 650)
        return next
      })
    },
    [serverView, clearSaveTimer, flushDraftNow]
  )

  const activePack: StylePack | null =
    draftPack && (!serverView || draftPack.id === serverView.id) ? draftPack : serverView

  // ---------------- Resolved Pipeline Steps & URL Step Guard ----------------

  const styleProgress = useMemo(
    () =>
      serverView?.progress ?? {
        hasConfig: Boolean(activePack?.name.trim() && activePack?.bible.renderingCraft.trim()),
        hasBenchmark: Boolean(
          activePack &&
            Object.values(activePack.benchmarks || {}).some((s) => Boolean(s?.imageUrl))
        ),
        isLocked: activePack?.status === 'locked',
      },
    [serverView?.progress, activePack]
  )

  const resolvedSteps = useMemo(
    () => resolveSteps(STYLE_STEPS, styleProgress),
    [styleProgress]
  )

  const currentStep: StyleStepId = useMemo(() => {
    if (routeStepRaw && isValidStepId(STYLE_STEPS, routeStepRaw)) {
      const matched = resolvedSteps.find((s) => s.id === routeStepRaw)
      if (matched && matched.state !== 'locked') {
        return matched.id
      }
    }
    return getFirstAccessibleStep(resolvedSteps)?.id ?? 'configure'
  }, [routeStepRaw, resolvedSteps])

  const buildStepHref = useCallback(
    (styleId: string, step: StyleStepId) =>
      `/styles/${encodeURIComponent(styleId)}/${step}`,
    []
  )

  const handleSelectStep = useCallback(
    async (step: StyleStepId) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      navigate(buildStepHref(activePack.id, step))
    },
    [activePack, flushDraftNow, navigate, buildStepHref]
  )

  const handleSelectStylePack = useCallback(
    async (nextStyleId: string) => {
      if (nextStyleId === routeStyleId) return
      await flushDraftNow({ silent: true })
      const summary = stylesListQuery.data?.find((s) => s.id === nextStyleId)
      let targetStep: StyleStepId = 'configure'
      if (summary) {
        const targetResolved = resolveSteps(STYLE_STEPS, summary.progress)
        const keepSame = targetResolved.find((s) => s.id === currentStep && s.state !== 'locked')
        if (keepSame) {
          targetStep = keepSame.id
        } else {
          targetStep = getFirstAccessibleStep(targetResolved)?.id ?? 'configure'
        }
      }
      navigate(buildStepHref(nextStyleId, targetStep))
    },
    [routeStyleId, flushDraftNow, stylesListQuery.data, currentStep, navigate, buildStepHref]
  )

  // ---------------- CRUD, Inheritance & Version Handlers ----------------

  const handleCreateStylePack = useCallback(async () => {
    await flushDraftNow({ silent: true })
    setMutatingAction(true)
    try {
      const count = stylesListQuery.data?.length ?? 0
      const created = await trpcClient.styles.create.mutate({
        name: `游戏风格包 ${count + 1}`,
      })
      syncServerViewToCaches(created)
      toast.success(`已新建风格包「${created.name}」`)
      navigate(buildStepHref(created.id, 'configure'))
    } catch (err) {
      toast.error('新建风格包失败', { description: formatErrorMessage(err) })
    } finally {
      setMutatingAction(false)
    }
  }, [flushDraftNow, stylesListQuery.data?.length, syncServerViewToCaches, navigate, buildStepHref])

  const handleSaveManual = useCallback(async () => {
    clearSaveTimer()
    if (!draftRef.current) return
    isDirtyRef.current = false
    await persistPackSnapshot(draftRef.current, { silent: false })
  }, [clearSaveTimer, persistPackSnapshot])

  const handleDerivePack = useCallback(async () => {
    if (!activePack) return
    await flushDraftNow({ silent: true })
    setMutatingAction(true)
    try {
      const derived = await trpcClient.styles.derive.mutate({ parentId: activePack.id })
      syncServerViewToCaches(derived)
      toast.success(`已派生子风格「${derived.name}」`, {
        description: '当前 100% 实时继承父风格与标杆图，只修改差异项即可。',
      })
      navigate(buildStepHref(derived.id, 'configure'))
    } catch (err) {
      toast.error('派生子风格失败', { description: formatErrorMessage(err) })
    } finally {
      setMutatingAction(false)
    }
  }, [activePack, flushDraftNow, syncServerViewToCaches, navigate, buildStepHref])

  const handleClonePack = useCallback(async () => {
    if (!activePack) return
    await flushDraftNow({ silent: true })
    setMutatingAction(true)
    try {
      const cloned = await trpcClient.styles.clone.mutate({ sourceId: activePack.id })
      syncServerViewToCaches(cloned)
      toast.success(`已独立复制「${cloned.name}」`, {
        description: '已切断继承关系，可自由切换高清 2D / 像素路线与视角。',
      })
      navigate(buildStepHref(cloned.id, 'configure'))
    } catch (err) {
      toast.error('独立复制失败', { description: formatErrorMessage(err) })
    } finally {
      setMutatingAction(false)
    }
  }, [activePack, flushDraftNow, syncServerViewToCaches, navigate, buildStepHref])

  const handleDetachPack = useCallback(async () => {
    if (!activePack) return
    await flushDraftNow({ silent: true })
    setMutatingAction(true)
    try {
      const detached = await trpcClient.styles.detach.mutate({ id: activePack.id })
      draftRef.current = detached
      isDirtyRef.current = false
      setDraftPack(detached)
      setSaveStatus('idle')
      syncServerViewToCaches(detached)
      toast.success(`「${detached.name}」已脱离继承`, {
        description: '完整参数与继承标杆图已固化为独立风格。',
      })
    } catch (err) {
      toast.error('脱离继承失败', { description: formatErrorMessage(err) })
    } finally {
      setMutatingAction(false)
    }
  }, [activePack, flushDraftNow, syncServerViewToCaches])

  const handleDeletePackById = useCallback(
    async (idToDelete: string) => {
      setMutatingAction(true)
      try {
        if (draftRef.current?.id === idToDelete) {
          clearSaveTimer()
          isDirtyRef.current = false
        }
        await trpcClient.styles.delete.mutate({ id: idToDelete })
        await queryClient.invalidateQueries({ queryKey: trpc.styles.list.queryKey() })
        toast.info('已删除风格包')
        if (idToDelete === routeStyleId) {
          const remaining = (stylesListQuery.data ?? []).filter((s) => s.id !== idToDelete)
          if (remaining.length > 0) {
            navigate(buildStepHref(remaining[0].id, 'configure'), { replace: true })
          } else {
            navigate('/styles', { replace: true })
          }
        }
      } catch (err) {
        toast.error('删除风格包失败', { description: formatErrorMessage(err) })
        throw err
      } finally {
        setMutatingAction(false)
      }
    },
    [clearSaveTimer, queryClient, routeStyleId, stylesListQuery.data, navigate, buildStepHref]
  )

  const handleRevertOverrideSection = useCallback(
    async (section: OverrideRevertSection) => {
      if (!activePack || !activePack.parentStylePackId) return
      clearSaveTimer()
      isDirtyRef.current = false
      const nextOverrides = buildRevertedOverrides(activePack, section)
      setMutatingAction(true)
      try {
        const updated = await trpcClient.styles.update.mutate({
          id: activePack.id,
          name: activePack.name.trim() || '未命名风格包',
          overrides: nextOverrides,
        })
        draftRef.current = updated
        setDraftPack(updated)
        setSaveStatus('idle')
        syncServerViewToCaches(updated)
        toast.success('已恢复继承父风格参数')
      } catch (err) {
        toast.error('恢复继承失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, clearSaveTimer, syncServerViewToCaches]
  )

  const handleToggleLock = useCallback(async () => {
    if (!activePack) return
    await flushDraftNow({ silent: true })
    const nextLocked = activePack.status !== 'locked'
    setMutatingAction(true)
    try {
      const updated = await trpcClient.styles.lock.mutate({
        id: activePack.id,
        locked: nextLocked,
      })
      draftRef.current = updated
      isDirtyRef.current = false
      setDraftPack(updated)
      setSaveStatus('idle')
      syncServerViewToCaches(updated)
      toast.success(nextLocked ? '已锁定为正式风格基准' : '已解锁回到草稿状态')
    } catch (err) {
      toast.error(nextLocked ? '锁定风格包失败' : '解锁风格包失败', {
        description: formatErrorMessage(err),
      })
    } finally {
      setMutatingAction(false)
    }
  }, [activePack, flushDraftNow, syncServerViewToCaches])

  // ---------------- Reference Upload / Remove ----------------

  const handleUploadSingleReference = useCallback(
    async (file: File) => {
      if (!activePack) return
      setUploadingRef(true)
      try {
        const { blob, filename } = await downscaleImageFileToPngBlob(file, 1024)
        const uploaded = await uploadFile(blob, STYLES_SCOPE, {
          filename,
          contentType: 'image/png',
        })
        const res = await trpcClient.styles.uploadReference.mutate({
          id: activePack.id,
          uploadId: uploaded.uploadId,
          label: filename,
        })
        syncServerViewToCaches(res.view)
        toast.success(`已上传参考图「${res.reference.label}」`)
      } catch (err) {
        toast.error('上传参考图失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingRef(false)
      }
    },
    [activePack, syncServerViewToCaches]
  )

  const handleUploadReferenceFiles = useCallback(
    async (files: FileList) => {
      if (!activePack) return
      const existingCount = serverView?.references.length ?? 0
      const allowed = Math.max(0, 3 - existingCount)
      const list = Array.from(files).slice(0, allowed)
      if (list.length === 0) {
        toast.info('每个风格包最多保留 3 张参考图用于反推，请先移除旧图后再上传。')
        return
      }
      for (const file of list) {
        await handleUploadSingleReference(file)
      }
    },
    [activePack, serverView?.references.length, handleUploadSingleReference]
  )

  const handleRemoveReference = useCallback(
    async (refId: string) => {
      if (!activePack) return
      setMutatingAction(true)
      try {
        const updated = await trpcClient.styles.removeReference.mutate({
          id: activePack.id,
          refId,
        })
        syncServerViewToCaches(updated)
        toast.info('已移除参考图')
      } catch (err) {
        toast.error('移除参考图失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, syncServerViewToCaches]
  )

  // ---------------- AI Background Job Triggers ----------------

  const handleExtractStyle = useCallback(
    async (payload: {
      referenceIds?: string[]
      characterRef?: { gameId: string; characterId: string }
      fusionNote?: string
      preferredArtRoute?: StyleArtRoute
    }) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      try {
        await trpcClient.styles.extract.mutate({
          stylePackId: activePack.id,
          referenceIds: payload.referenceIds,
          sourceGameId: payload.characterRef?.gameId,
          sourceCharacterId: payload.characterRef?.characterId,
          fusionNote: payload.fusionNote,
          preferredArtRoute: payload.preferredArtRoute,
        })
        toast.info('已提交 AI 纯画风反推任务', {
          description: '可在底部任务托盘实时查看进度或取消。',
        })
      } catch (err) {
        toast.error('启动风格反推失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  const handleRefineStyle = useCallback(
    async (instruction: string) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      try {
        await trpcClient.styles.refine.mutate({
          stylePackId: activePack.id,
          instruction,
        })
        toast.info('已提交 AI 风格精修任务')
      } catch (err) {
        toast.error('启动风格精修失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  const handleRunBenchmark = useCallback(
    async (payload: {
      mode?: StyleBenchmarkMode
      slots?: StyleBenchmarkSlot[]
      customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
      reuseExistingNeutral?: boolean
    }) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      const firstRefId = serverView?.references[0]?.refId
      try {
        await trpcClient.styles.runBenchmark.mutate({
          stylePackId: activePack.id,
          mode: payload.mode,
          slots: payload.slots,
          customPrompts: payload.customPrompts,
          sourceReferenceId: firstRefId,
          reuseExistingNeutral: payload.reuseExistingNeutral,
          imageSize: '1K',
        })
        toast.info(
          payload.slots?.length === 1
            ? '已提交单槽试样重跑任务'
            : '已提交风格试样与防抄体检任务'
        )
      } catch (err) {
        toast.error('启动试样生成失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow, serverView?.references]
  )

  // ---------------- Version Store Operations ----------------

  const handleActivateVersion = useCallback(
    async (entry: VersionPanelEntry) => {
      if (!activePack) return
      try {
        const updated = await trpcClient.styles.activateVersion.mutate({
          id: activePack.id,
          versionId: entry.id,
        })
        syncServerViewToCaches(updated)
        toast.success(`已切换生效版本：${entry.label}`)
      } catch (err) {
        toast.error('切换版本失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, syncServerViewToCaches]
  )

  const handleToggleStarVersion = useCallback(
    async (entry: VersionPanelEntry, nextStarred: boolean) => {
      if (!activePack) return
      try {
        const updated = await trpcClient.styles.starVersion.mutate({
          id: activePack.id,
          versionId: entry.id,
          starred: nextStarred,
        })
        syncServerViewToCaches(updated)
      } catch (err) {
        toast.error('更新星标失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, syncServerViewToCaches]
  )

  const handleDeleteVersion = useCallback(
    async (entry: VersionPanelEntry) => {
      if (!activePack) return
      try {
        const updated = await trpcClient.styles.deleteVersion.mutate({
          id: activePack.id,
          versionId: entry.id,
        })
        syncServerViewToCaches(updated)
        toast.info('已删除历史版本')
      } catch (err) {
        toast.error('删除版本失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, syncServerViewToCaches]
  )

  // ---------------- Derived View Data ----------------

  const references: StyleReferenceItem[] = useMemo(
    () =>
      (serverView?.references ?? []).map((ref) => ({
        id: ref.refId,
        url: ref.imageUrl,
        label: ref.label,
      })),
    [serverView?.references]
  )

  const versionsBySlot = useMemo(() => {
    const map: Record<string, VersionPanelEntry[]> = {}
    for (const v of serverView?.versions ?? []) {
      const list = map[v.slot]
      if (list) {
        list.push(v)
      } else {
        map[v.slot] = [v]
      }
    }
    return map
  }, [serverView?.versions])

  const { extractCharOptions, lineupCharacters } = useMemo(() => {
    const extractList: ExtractCharacterOption[] = []
    const lineupList: LineupCharacterOption[] = []
    gamesList.forEach((game, idx) => {
      const chars = characterQueries[idx]?.data ?? []
      for (const ch of chars) {
        const imgUrl = ch.masterUrl || ch.previewUrl
        if (!imgUrl) continue
        extractList.push({
          gameId: game.id,
          gameName: game.name,
          characterId: ch.id,
          characterName: ch.name,
        })
        lineupList.push({
          id: ch.id,
          gameId: game.id,
          gameName: game.name,
          name: ch.name,
          imageUrl: imgUrl,
          belongsToStyle: Boolean(activePack && game.stylePackId === activePack.id),
        })
      }
    })
    return { extractCharOptions: extractList, lineupCharacters: lineupList }
  }, [gamesList, characterQueries, activePack])

  const assetListItems: AssetListItem[] = useMemo(() => {
    const all = stylesListQuery.data ?? []
    const filtered =
      routeFilter === 'all' ? all : all.filter((s) => s.artRoute === routeFilter)
    const treeOrdered = orderStylePacksAsTree(filtered)

    return treeOrdered.map(({ pack: s, depth }) => {
      const running = jobsState.runningJobsByStyleId[s.id]
      const refGames = s.referencedGameCount ?? 0
      const childCount = s.childStyleCount ?? 0
      const isRefLocked = refGames > 0 || childCount > 0
      const routeLabel = s.artRoute === 'pixel' ? '像素' : '高清2D'
      const perspShort = PERSPECTIVE_LABELS_ZH[s.perspective].split(' ')[0]

      const subtitleParts: string[] = [routeLabel, perspShort]
      if (s.parentStylePackName) {
        subtitleParts.push(`继承 ${s.parentStylePackName}`)
      }
      if (refGames > 0) {
        subtitleParts.push(`${refGames}项目绑定`)
      } else if (childCount > 0) {
        subtitleParts.push(`${childCount}子风格`)
      }

      const indentPrefix = depth > 0 ? `${'· '.repeat(Math.min(depth - 1, 2))}↳ ` : ''
      const badge =
        s.status === 'locked'
          ? isRefLocked
            ? '锁定·在用'
            : '已锁定'
          : s.parentStylePackId
            ? '派生'
            : '草稿'
      const badgeVariant =
        s.status === 'locked'
          ? 'success'
          : s.parentStylePackId
            ? 'secondary'
            : 'outline'

      const deleteDisabledReason = running
        ? '该风格包有任务运行中，请先取消后再删除'
        : isRefLocked
          ? `正被 ${refGames} 个游戏项目 / ${childCount} 个子风格引用，受底盘保护不可删除`
          : undefined

      return {
        id: s.id,
        name: `${indentPrefix}${s.name}`,
        subtitle: subtitleParts.join(' · '),
        thumbnailUrl: s.previewUrl ?? null,
        pixelatedThumbnail: s.artRoute === 'pixel',
        tags: [
          routeLabel,
          s.artRoute,
          s.primaryMedium,
          s.primaryGenre,
          s.parentStylePackName ?? '',
        ].filter(Boolean),
        steps: resolveSteps(STYLE_STEPS, s.progress),
        runningJobsCount: running?.count,
        runningJobLabel: running?.label,
        updatedAt: s.updatedAt,
        badge,
        badgeVariant,
        deletable: !running && !isRefLocked,
        deleteDisabledReason,
      }
    })
  }, [stylesListQuery.data, routeFilter, jobsState.runningJobsByStyleId])

  const openCapabilitiesInspector = useCallback(() => {
    setStoredInspectorTab('post')
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.set('tab', 'post')
        return next
      },
      { replace: true }
    )
  }, [setStoredInspectorTab, setSearchParams])

  // ---------------- Route Guards & Empty / Loading States ----------------

  // 0. Explicit Demo Mode Route (`/demo/style`)
  if (isDemoRoute) {
    return (
      <main
        id="studio-main"
        className="mx-auto flex w-full max-w-[1560px] flex-1 items-center justify-center px-4 py-10 lg:px-6"
      >
        <EmptyState
          variant="demo-key-guide"
          title="配置 Gemini API Key 后解锁风格实验室 AI 能力"
          description="当前处于免 Key 演示模式，仅角色工坊支持完整离线精灵演示；配置本地 API Key 后即可在风格实验室进行参考图反推、多品类试样与防抄体检，也可前往 /styles 本地编辑与管理风格包。"
          onAction={openSettings}
          secondaryActionLabel="返回角色工坊演示"
          onSecondaryAction={() => navigate('/demo/character/master')}
        />
      </main>
    )
  }

  // 1. `/styles/new` creating spinner
  if (isNewRoute) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        {creatingNewError ? (
          <EmptyState
            title="新建风格包失败"
            description={creatingNewError}
            actionLabel="返回风格实验室"
            onAction={() => navigate('/styles', { replace: true })}
          />
        ) : (
          <>
            <Loader2 className="size-7 animate-spin text-amber-400" aria-hidden="true" />
            <p className="text-xs text-slate-300">正在初始化新风格包…</p>
          </>
        )}
      </div>
    )
  }

  // 2. `/styles` index → auto-open lastOpenedStylePackId or first style pack
  if (!routeStyleId) {
    if (stylesListQuery.isLoading || studioConfigQuery.isLoading) {
      return (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="size-5 animate-spin text-amber-400" aria-hidden="true" />
          正在加载风格实验室…
        </div>
      )
    }
    const list = stylesListQuery.data ?? []
    if (list.length > 0) {
      const savedLast = studioConfigQuery.data?.lastOpenedStylePackId
      const preferred =
        (savedLast && list.find((s) => s.id === savedLast)) || list[0]
      return <Navigate to={buildStepHref(preferred.id, 'configure')} replace />
    }
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Palette className="size-6 text-amber-300" aria-hidden="true" />}
          title="风格实验室还没有风格包"
          description="创建第一套全局画风基准：按 ① 设定 → ② 试样 → ③ 锁定 三步沉淀统一美术规范与后期能力契约。"
          actionLabel="新建第一个风格包"
          onAction={() => void handleCreateStylePack()}
        />
      </div>
    )
  }

  // 3. `/styles/:styleId` loading / not found
  if (styleGetQuery.isLoading && !activePack) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
        <Loader2 className="size-5 animate-spin text-amber-400" aria-hidden="true" />
        正在加载风格包…
      </div>
    )
  }
  if (styleGetQuery.isError && !activePack) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          title="未找到该风格包"
          description={formatErrorMessage(styleGetQuery.error)}
          actionLabel="返回风格实验室"
          onAction={() => navigate('/styles', { replace: true })}
        />
      </div>
    )
  }

  if (!activePack) return null

  // 4. StepRail gating guard: redirect locked / invalid / missing step URL to first accessible step
  if (serverView) {
    const valid = routeStepRaw ? isValidStepId(STYLE_STEPS, routeStepRaw) : false
    const matched = valid ? resolvedSteps.find((s) => s.id === routeStepRaw) : null
    if (!valid || !matched || matched.state === 'locked') {
      const fallback = getFirstAccessibleStep(resolvedSteps)?.id ?? 'configure'
      const targetHref = buildStepHref(activePack.id, fallback)
      if (location.pathname !== targetHref) {
        return <Navigate to={targetHref} replace />
      }
    }
  }

  // ---------------- Shell Slots ----------------

  const totalOverrideCount = countPackOverrides(activePack.overrides)
  const capOverrideCount = Object.keys(activePack.overrides?.capabilities ?? {}).length
  const totalVersionsCount = serverView?.versions.length ?? 0
  const boundGamesCount = activePack.referencedGames?.length ?? 0
  const hasRunningPackJob = Boolean(
    jobsState.extractJob || jobsState.refineJob || jobsState.benchmarkJob
  )

  const assetListNode = (
    <AssetList
      title="风格包列表"
      items={assetListItems}
      selectedId={activePack.id}
      onSelect={(id) => void handleSelectStylePack(id)}
      onCreate={() => void handleCreateStylePack()}
      createLabel="新建"
      createDisabled={mutatingAction}
      onDelete={handleDeletePackById}
      deleteConfirmDescription={(item) =>
        `确认删除风格包「${item.name.replace(/^·?\s*↳\s*/, '')}」？其全部试样历史版本与参考图将被永久移除，此操作无法撤销。`
      }
      searchPlaceholder="搜索风格名、路线、题材…"
      loading={stylesListQuery.isLoading}
      emptyText="暂无风格包，点击上方「+ 新建」创建"
      headerExtra={
        <div
          role="group"
          aria-label="按美术路线筛选"
          className="grid grid-cols-3 gap-0.5 rounded-md border border-slate-800 bg-[#090C13] p-0.5 text-[10px]"
        >
          {(
            [
              { id: 'all', label: '全部' },
              { id: 'hd_2d', label: '高清 2D' },
              { id: 'pixel', label: '像素' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={routeFilter === f.id}
              onClick={() => setRouteFilter(f.id)}
              className={cn(
                'cursor-pointer rounded py-0.5 font-medium transition-colors',
                routeFilter === f.id
                  ? 'bg-amber-500/20 text-amber-200'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      }
      footer={
        <div className="space-y-1.5">
          <div className="text-[10px] font-medium text-slate-500">基于当前风格快捷操作</div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={mutatingAction || hasRunningPackJob}
              onClick={() => void handleDerivePack()}
              title="派生子风格（保持实时继承）"
              className="w-full justify-center border-violet-500/35 bg-violet-500/10 text-[10px] text-violet-200 hover:bg-violet-500/20"
            >
              <GitBranch className="size-3 shrink-0" aria-hidden="true" />
              <span>派生</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={mutatingAction || hasRunningPackJob}
              onClick={() => void handleClonePack()}
              title="独立复制（切断继承，可改路线/视角）"
              className="w-full justify-center border-slate-700 bg-[#111622] text-[10px] text-slate-200 hover:border-cyan-400/50 hover:text-cyan-200"
            >
              <Copy className="size-3 shrink-0" aria-hidden="true" />
              <span>克隆</span>
            </Button>
          </div>
          {activePack.parentStylePackId && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={mutatingAction || hasRunningPackJob}
              onClick={() => void handleDetachPack()}
              title="脱离继承，拍平固化为独立风格"
              className="w-full justify-center border-amber-500/35 bg-amber-500/10 text-[10px] text-amber-200 hover:bg-amber-500/20"
            >
              <Unlink className="size-3 shrink-0" aria-hidden="true" />
              <span>脱离继承</span>
            </Button>
          )}
        </div>
      }
    />
  )

  const inspectorFooter = (
    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {saveStatus === 'saving' ? (
          <>
            <Loader2 className="size-3 shrink-0 animate-spin text-amber-400" aria-hidden="true" />
            <span className="truncate">正在保存风格包…</span>
          </>
        ) : saveStatus === 'error' ? (
          <span className="truncate text-rose-300">保存失败，点击重试</span>
        ) : saveStatus === 'dirty' ? (
          <span className="truncate text-amber-300">有未保存改动（即将自动保存）</span>
        ) : (
          <>
            <Check className="size-3 shrink-0 text-emerald-400" aria-hidden="true" />
            <span className="truncate">
              已同步保存{totalOverrideCount > 0 ? ` · ${totalOverrideCount} 项覆写` : ''}
            </span>
          </>
        )}
      </span>
      {(saveStatus === 'dirty' || saveStatus === 'error') && (
        <button
          type="button"
          onClick={() => void handleSaveManual()}
          className="shrink-0 cursor-pointer rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200 hover:border-amber-400 hover:text-amber-200"
        >
          立即保存
        </button>
      )}
    </div>
  )

  const inspectorNode = (
    <InspectorTabs
      tabsMeta={{
        params: { label: '参数' },
        post: {
          label: '能力',
          badge: capOverrideCount > 0 ? '覆' : undefined,
        },
        versions: {
          label: '版本',
          badge: totalVersionsCount > 0 ? totalVersionsCount : undefined,
        },
        export: {
          label: '绑定',
          badge: boundGamesCount > 0 ? boundGamesCount : undefined,
        },
      }}
      paramsContent={
        <StyleParamsTab
          pack={activePack}
          currentStep={currentStep}
          references={references}
          demoMode={aiDisabled}
          saving={saveStatus === 'saving'}
          hasUnsavedChanges={saveStatus === 'dirty'}
          mutatingAction={mutatingAction}
          uploadingReference={uploadingRef}
          refineJob={jobsState.refineJob}
          extractJob={jobsState.extractJob}
          benchmarkJob={jobsState.benchmarkJob}
          activeJobs={jobsState.activeJobs}
          onSavePack={handleSaveManual}
          onDerivePack={handleDerivePack}
          onClonePack={handleClonePack}
          onDetachPack={handleDetachPack}
          onDeletePack={() => handleDeletePackById(activePack.id)}
          onUploadReferenceFile={handleUploadSingleReference}
          onRemoveReference={handleRemoveReference}
          onRefineStyle={handleRefineStyle}
          onCancelJob={jobsState.cancelJob}
        />
      }
      postContent={
        <StyleCapabilitiesTab
          pack={activePack}
          disabled={mutatingAction}
          onPatchCapabilities={(patch) =>
            updateDraftLocal((prev) => applyCapabilitiesPatch(prev, patch))
          }
          onResetRouteDefault={() =>
            updateDraftLocal((prev) =>
              applyCapabilitiesPatch(prev, getEditableRouteDefaultCapabilities(prev.fusion.artRoute))
            )
          }
          onRevertOverride={
            activePack.parentStylePackId
              ? () => handleRevertOverrideSection('capabilities')
              : undefined
          }
        />
      }
      versionsContent={
        <StyleVersionsTab
          entries={serverView?.versions ?? []}
          activeBySlot={serverView?.activeVersions}
          disabled={hasRunningPackJob || mutatingAction}
          disabledReason={hasRunningPackJob ? '风格生成任务运行中' : undefined}
          onActivate={handleActivateVersion}
          onToggleStar={handleToggleStarVersion}
          onDelete={handleDeleteVersion}
        />
      }
      exportContent={
        <StyleBindingTab
          pack={activePack}
          canLock={resolvedSteps.find((s) => s.id === 'lock')?.state !== 'locked'}
          lockBlockedReason={resolvedSteps.find((s) => s.id === 'lock')?.lockedReason}
          busy={mutatingAction || hasRunningPackJob}
          onToggleLock={handleToggleLock}
          onCreateGameWithStyle={() =>
            navigate(`/games/new?stylePackId=${encodeURIComponent(activePack.id)}`)
          }
          onSelectStylePack={(sid) => void handleSelectStylePack(sid)}
          onOpenGame={(gid) => navigate(`/g/${encodeURIComponent(gid)}/character`)}
        />
      }
      footer={inspectorFooter}
    />
  )

  const noKeyBanner =
    !statusQuery.isLoading && !isApiConfigured ? (
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-amber-200">
          <KeyRound className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          <span className="truncate">
            当前未配置 Gemini API Key：可本地免费编辑、派生、克隆风格与配置能力契约（$0）；配置 Key 后解锁 AI 反推、精修与多槽试样。
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            onClick={openSettings}
            className="bg-amber-400 font-semibold text-slate-950 hover:bg-amber-300"
          >
            <KeyRound className="size-3" aria-hidden="true" />
            <span>配置 API Key</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => navigate('/demo/character/master')}
            className="border-slate-700 bg-[#111622] text-slate-200 hover:border-cyan-400/50"
          >
            体验角色演示
          </Button>
        </div>
      </div>
    ) : undefined

  return (
    <WorkshopShell
      layoutId="pf-style-workshop-v1"
      leftPanelLabel="风格包列表"
      rightPanelLabel="风格检视器"
      stepRailProps={{
        steps: resolvedSteps,
        currentStep,
        onSelectStep: (step) => void handleSelectStep(step),
        leftSlot: (
          <div className="mr-1 flex items-center gap-1.5 border-r border-slate-800/90 pr-2.5">
            <Palette className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span className="hidden max-w-[140px] truncate text-xs font-semibold text-slate-100 md:inline">
              {activePack.name}
            </span>
          </div>
        ),
      }}
      assetList={assetListNode}
      inspector={inspectorNode}
      stageToolbar={noKeyBanner}
    >
      {currentStep === 'configure' && (
        <ConfigureStep
          pack={activePack}
          references={references}
          characterOptions={extractCharOptions}
          demoMode={aiDisabled}
          busy={mutatingAction || hasRunningPackJob}
          uploadingRef={uploadingRef}
          extractJob={jobsState.extractJob}
          activeJobs={jobsState.activeJobs}
          onNameChange={(name) => updateDraftLocal((prev) => ({ ...prev, name }))}
          onFusionNoteChange={(fusionNote) =>
            updateDraftLocal((prev) => ({
              ...prev,
              fusion: { ...prev.fusion, fusionNote },
            }))
          }
          onPatchFusionAndTech={(fusionPatch, techPatch, forceRecompile) =>
            updateDraftLocal((prev) =>
              applyFusionAndTechPatch(prev, fusionPatch, techPatch, forceRecompile)
            )
          }
          onPatchBibleField={(key, value) =>
            updateDraftLocal((prev) => applyBibleFieldPatch(prev, key, value))
          }
          onAddBlacklistTag={(tag) =>
            updateDraftLocal((prev) => applyBlacklistTagAdd(prev, tag))
          }
          onRemoveBlacklistTag={(tag) =>
            updateDraftLocal((prev) => applyBlacklistTagRemove(prev, tag))
          }
          onPatchCapabilities={(patch) =>
            updateDraftLocal((prev) => applyCapabilitiesPatch(prev, patch))
          }
          onResetCapabilitiesDefault={() =>
            updateDraftLocal((prev) =>
              applyCapabilitiesPatch(
                prev,
                getEditableRouteDefaultCapabilities(prev.fusion.artRoute)
              )
            )
          }
          onRevertOverrideSection={handleRevertOverrideSection}
          onSelectStylePack={(sid) => void handleSelectStylePack(sid)}
          onUploadReferenceFiles={handleUploadReferenceFiles}
          onRemoveReference={handleRemoveReference}
          onExtractStyle={handleExtractStyle}
          onCancelJob={jobsState.cancelJob}
          onOpenCapabilitiesInspector={openCapabilitiesInspector}
        />
      )}

      {currentStep === 'benchmark' && (
        <BenchmarkStep
          pack={activePack}
          versionsBySlot={versionsBySlot}
          activeVersionIdBySlot={serverView?.activeVersions ?? {}}
          slotJobStates={jobsState.slotJobStates}
          demoMode={aiDisabled}
          benchmarkJob={jobsState.benchmarkJob}
          refineJob={jobsState.refineJob}
          activeJobs={jobsState.activeJobs}
          onRunBenchmark={handleRunBenchmark}
          onRefineStyle={handleRefineStyle}
          onAddBlacklistTag={(tag) => {
            updateDraftLocal((prev) => applyBlacklistTagAdd(prev, tag))
            toast.success(`已将「${tag}」加入防抄内容黑名单`)
          }}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onCancelJob={jobsState.cancelJob}
        />
      )}

      {currentStep === 'lock' && (
        <LockStep
          pack={activePack}
          characters={lineupCharacters}
          busy={mutatingAction || hasRunningPackJob}
          onToggleLock={handleToggleLock}
          onCreateGameWithStyle={() =>
            navigate(`/games/new?stylePackId=${encodeURIComponent(activePack.id)}`)
          }
          onOpenGame={(gid) => navigate(`/g/${encodeURIComponent(gid)}/character`)}
          onSelectStylePack={(sid) => void handleSelectStylePack(sid)}
          onJumpToStep={(step) => void handleSelectStep(step)}
        />
      )}
    </WorkshopShell>
  )
}
