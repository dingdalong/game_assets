import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  Copy,
  GitBranch,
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
} from 'react-router'
import { toast } from 'sonner'
import {
  PERSPECTIVE_LABELS_ZH,
  type StyleArtRoute,
  type StyleAssetCategory,
  type StyleAutoLoopConfig,
  type StyleBenchmarkMode,
  type StyleBenchmarkSlot,
  type StyleExploreVote,
  type StylePack,
  type StylePitchSlot,
  type StyleReferenceCategory,
} from '@shared/types'
import {
  getFirstAccessibleStep,
  isValidStepId,
  resolveSteps,
  STYLE_STEPS,
  type StyleStepId,
} from '@shared/pipelines'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'
import { useApiKeyMissing } from '@/app/useApiKeyMissing'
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
import { useAssetDeleteAction } from '@/workshops/shared/useAssetDeleteAction'
import { useAssetJobs } from '@/workshops/shared/useAssetJobs'
import { useAssetVersionMutations } from '@/workshops/shared/useAssetVersionMutations'
import { useDebouncedDraftAutosave } from '@/workshops/shared/useDebouncedDraftAutosave'
import { useNewAssetAutoCreate } from '@/workshops/shared/useWorkshopRouteGuards'
import { WorkshopNoKeyBanner } from '@/workshops/shared/WorkshopChrome'
import { WorkshopVersionsTab } from '@/workshops/shared/WorkshopVersionsTab'
import { StyleBindingTab } from './inspector/StyleBindingTab'
import { StyleCapabilitiesTab } from './inspector/StyleCapabilitiesTab'
import { StyleParamsTab } from './inspector/StyleParamsTab'
import { BenchmarkStep, type BenchmarkSlotJobStatus } from './steps/BenchmarkStep'
import { IterateStep } from './steps/IterateStep'
import { LockStep, type LineupCharacterOption } from './steps/LockStep'
import { PitchStep } from './steps/PitchStep'
import {
  MAX_STYLE_REFERENCES,
  StartStep,
  type ExtractCharacterOption,
  type StyleReferenceItem,
} from './steps/StartStep'
import {
  applyBlacklistTagAdd,
  applyBlacklistTagRemove,
  applyCapabilitiesPatch,
  applySetAllTagsLocked,
  applyTagAdd,
  applyTagRemove,
  applyTagToggleLock,
  applyTagUpdate,
  applyTechSpecsPatch,
  BENCHMARK_SLOT_BY_ID,
  buildRevertedOverrides,
  countPackOverrides,
  downscaleImageFileToPngBlob,
  formatStyleVersionSlotLabel,
  getEditableRouteDefaultCapabilities,
  orderStylePacksAsTree,
  type OverrideRevertSection,
} from './styleHelpers'

const STYLES_SCOPE = { kind: 'styles' } as const

type RouteFilter = 'all' | StyleArtRoute

function buildStyleUpdatePayload(snapshot: StylePack) {
  const base = {
    id: snapshot.id,
    name: snapshot.name.trim() || '未命名风格包',
    techSpecs: snapshot.techSpecs,
    tags: snapshot.tags,
    excludedContentTags: snapshot.excludedContentTags,
    ...(snapshot.categoryRuleOverrides
      ? { categoryRuleOverrides: snapshot.categoryRuleOverrides }
      : {}),
    sourceSummary: snapshot.sourceSummary,
  }

  if (snapshot.parentStylePackId) {
    const capOverrides = snapshot.overrides?.capabilities
    return {
      ...base,
      ...(capOverrides && Object.keys(capOverrides).length > 0
        ? { capabilities: capOverrides }
        : {}),
    }
  }

  return {
    ...base,
    capabilities: snapshot.capabilities,
  }
}

export function StyleWorkshop() {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const params = useParams()
  const { openSettings } = useOutletContext<AppShellContext>()

  const isNewRoute = /^\/styles\/new\/?$/.test(location.pathname)
  const routeStyleId = !isNewRoute ? (params.styleId ?? null) : null
  const routeStepRaw = params.step ?? null

  // ---------------- Core Queries ----------------

  const apiKeyMissing = useApiKeyMissing()
  const studioConfigQuery = useQuery(trpcApi.system.getStudioConfig.queryOptions())
  const stylesListQuery = useQuery({
    ...trpcApi.styles.list.queryOptions(),
    staleTime: 10_000,
  })
  const styleGetQuery = useQuery({
    ...trpcApi.styles.get.queryOptions({
      id: routeStyleId ?? '__none__',
      recordLastOpened: true,
    }),
    enabled: Boolean(routeStyleId),
    staleTime: 5_000,
  })
  const gamesQuery = useQuery({
    ...trpcApi.games.list.queryOptions(),
    staleTime: 30_000,
  })

  const gamesList = gamesQuery.data ?? []
  const characterQueries = useQueries({
    queries: gamesList.map((g) => ({
      ...trpcApi.character.list.queryOptions({ gameId: g.id }),
      enabled: Boolean(g.id),
      staleTime: 30_000,
    })),
  })

  const csdEnabled = studioConfigQuery.data?.csdScoringEnabled !== false

  // ---------------- Background Jobs (`{ kind: 'styles' }`) ----------------

  const rawJobs = useAssetJobs({
    scope: { kind: 'styles' },
    workshop: 'style',
    assetId: routeStyleId,
  })
  const jobsState = useMemo(() => {
    const activeBenchmarkJobs = rawJobs.assetActiveJobs.filter(
      (j) => j.kind === 'style.benchmark'
    )
    const benchmarkJob = activeBenchmarkJobs[0] ?? null
    const latestBenchmark =
      benchmarkJob ?? rawJobs.assetJobs.find((j) => j.kind === 'style.benchmark') ?? null
    const slotJobStates: Partial<Record<StyleBenchmarkSlot, BenchmarkSlotJobStatus>> = {}
    // 1) Seed failed status from latest finished benchmark if no active job owns that slot
    if (latestBenchmark && latestBenchmark.state !== 'running') {
      for (const item of latestBenchmark.items) {
        if (!(item.key in BENCHMARK_SLOT_BY_ID)) continue
        if (item.state === 'failed') {
          slotJobStates[item.key as StyleBenchmarkSlot] = {
            state: item.state,
            error: item.error,
            progressMessage: item.progressMessage,
            jobId: latestBenchmark.id,
          }
        }
      }
    }
    // 2) Overlay ALL concurrently running benchmark jobs so parallel single-slot runs track & cancel independently
    for (const activeJob of activeBenchmarkJobs) {
      for (const item of activeJob.items) {
        if (!(item.key in BENCHMARK_SLOT_BY_ID)) continue
        if (activeJob.state === 'running' || item.state === 'failed') {
          slotJobStates[item.key as StyleBenchmarkSlot] = {
            state: item.state,
            error: item.error,
            progressMessage: item.progressMessage,
            jobId: activeJob.id,
          }
        }
      }
    }
    const pitchJobs = rawJobs.activeJobs.filter(
      (j) => j.kind === 'style.pitch' && j.target?.assetId === routeStyleId
    )
    const mockupJob = pitchJobs.find((j) => j.target?.slot === 'mockup_16_9') ?? null
    const kvJob = pitchJobs.find((j) => j.target?.slot === 'key_visual') ?? null

    return {
      activeJobs: rawJobs.activeJobs,
      runningJobsByStyleId: rawJobs.runningJobsByAssetId,
      extractJob: rawJobs.findActive('style.extract'),
      brainstormJob: rawJobs.findActive('style.brainstorm'),
      refineJob: rawJobs.findActive('style.refine'),
      iterateJob: rawJobs.findActive('style.iterate'),
      exploreJob: rawJobs.findActive('style.explore'),
      autoIterateJob: rawJobs.findActive('style.autoIterate'),
      benchmarkJob,
      mockupJob,
      kvJob,
      slotJobStates,
      cancelJob: rawJobs.cancelJob,
    }
  }, [rawJobs, routeStyleId])

  // ---------------- `/styles/new` Auto-Create Handler ----------------

  const { creatingNewError } = useNewAssetAutoCreate({
    active: isNewRoute,
    errorTitle: '新建风格包失败',
    create: async () => {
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
      navigate(`/styles/${encodeURIComponent(created.id)}/start`, { replace: true })
    },
  })

  // ---------------- Draft Editing & Debounced Auto-Save ----------------

  const serverView = styleGetQuery.data ?? null
  const [routeFilter, setRouteFilter] = useState<RouteFilter>('all')
  const [mutatingAction, setMutatingAction] = useState(false)
  const [uploadingRef, setUploadingRef] = useState(false)
  const [focusedRoundId, setFocusedRoundId] = useState<string | null>(null)
  const prevAiJobActiveRef = useRef(false)

  useEffect(() => {
    setFocusedRoundId(null)
  }, [routeStyleId])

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
    async (
      snapshot: StylePack,
      opts: { silent?: boolean } = {}
    ): Promise<NonNullable<typeof serverView> | null> => {
      if (!snapshot.id) return null
      const updated = await trpcClient.styles.update.mutate(buildStyleUpdatePayload(snapshot))
      syncServerViewToCaches(updated)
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
    },
    [syncServerViewToCaches]
  )

  const {
    draft: draftPack,
    draftRef,
    saveStatus,
    updateDraft: updateDraftLocal,
    flushPendingDraft: flushDraftNow,
    clearPendingDirty,
    resetFromServer,
  } = useDebouncedDraftAutosave<
    StylePack,
    NonNullable<typeof serverView>,
    ReturnType<typeof buildStyleUpdatePayload>
  >({
    serverView,
    resolvedId: routeStyleId,
    debounceMs: 650,
    keepaliveUrl: '/api/trpc/styles.update',
    keepaliveLabel: (snap) => `styles.update(${snap.id})`,
    buildPayload: buildStyleUpdatePayload,
    buildKeepaliveFallback: (snap) => ({
      id: snap.id,
      name: snap.name.trim() || '未命名风格包',
      tags: snap.tags,
      excludedContentTags: snap.excludedContentTags,
      techSpecs: snap.techSpecs,
    }),
    persist: persistPackSnapshot,
    onPersistError: (err) => {
      toast.error('保存风格包失败', { description: formatErrorMessage(err) })
    },
    mergeOnRefresh: (server, dirty) => ({
      ...dirty,
      status: server.status,
      iterations: server.iterations,
      brainstormProposals: server.brainstormProposals,
      exploreRounds: server.exploreRounds,
      lastAutoLoop: server.lastAutoLoop,
      pitchAssets: server.pitchAssets,
      benchmarks: server.benchmarks,
      lastAudit: server.lastAudit,
      referencedGames: server.referencedGames,
      childStylePacks: server.childStylePacks,
      ancestorChain: server.ancestorChain,
      inheritedBenchmarkSlots: server.inheritedBenchmarkSlots,
      updatedAt: server.updatedAt,
    }),
  })

  // When a non-pitch style job (including benchmark) is running, lock edits in sync with server
  // `assertNoConflictingStyleJob` and accept fresh server state cleanly once it finishes.
  const hasActiveTagMutatingJob = Boolean(
    jobsState.extractJob ||
      jobsState.brainstormJob ||
      jobsState.refineJob ||
      jobsState.iterateJob ||
      jobsState.exploreJob ||
      jobsState.autoIterateJob ||
      jobsState.benchmarkJob
  )
  useEffect(() => {
    if (prevAiJobActiveRef.current && !hasActiveTagMutatingJob) {
      clearPendingDirty()
      if (serverView) {
        resetFromServer(serverView)
      }
    }
    prevAiJobActiveRef.current = hasActiveTagMutatingJob
  }, [hasActiveTagMutatingJob, serverView, resetFromServer, clearPendingDirty])

  const activePack: StylePack | null =
    draftPack && (!serverView || draftPack.id === serverView.id) ? draftPack : serverView

  // ---------------- Resolved Pipeline Steps & URL Step Guard ----------------

  const styleProgress = useMemo(
    () =>
      serverView?.progress ?? {
        hasStart: Boolean(activePack?.name.trim() && (activePack?.tags?.length ?? 0) > 0),
        hasIterated:
          (activePack?.iterations?.length ?? 0) > 0 || (activePack?.exploreRounds?.length ?? 0) > 0,
        hasBenchmark: Boolean(
          activePack &&
            Object.values(activePack.benchmarks || {}).some((s) => Boolean(s?.imageUrl))
        ),
        isLocked: activePack?.status === 'locked',
        hasPitch: Boolean(
          activePack &&
            Object.values(activePack.pitchAssets || {}).some((s) => Boolean(s?.imageUrl))
        ),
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
    return getFirstAccessibleStep(resolvedSteps)?.id ?? 'start'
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
      let targetStep: StyleStepId = 'start'
      if (summary) {
        const targetResolved = resolveSteps(STYLE_STEPS, summary.progress)
        const keepSame = targetResolved.find((s) => s.id === currentStep && s.state !== 'locked')
        if (keepSame) {
          targetStep = keepSame.id
        } else {
          targetStep = getFirstAccessibleStep(targetResolved)?.id ?? 'start'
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
      navigate(buildStepHref(created.id, 'start'))
    } catch (err) {
      toast.error('新建风格包失败', { description: formatErrorMessage(err) })
    } finally {
      setMutatingAction(false)
    }
  }, [flushDraftNow, stylesListQuery.data?.length, syncServerViewToCaches, navigate, buildStepHref])

  const handleSaveManual = useCallback(async () => {
    if (!draftRef.current) return
    clearPendingDirty()
    try {
      const updated = await persistPackSnapshot(draftRef.current, { silent: false })
      if (updated) resetFromServer(updated)
    } catch (err) {
      toast.error('保存风格包失败', { description: formatErrorMessage(err) })
    }
  }, [clearPendingDirty, draftRef, persistPackSnapshot, resetFromServer])

  const handleDerivePack = useCallback(async () => {
    if (!activePack) return
    await flushDraftNow({ silent: true })
    setMutatingAction(true)
    try {
      const derived = await trpcClient.styles.derive.mutate({ parentId: activePack.id })
      syncServerViewToCaches(derived)
      toast.success(`已派生子风格「${derived.name}」`, {
        description: '当前 100% 实时继承父风格标签与样板图，只修改差异项即可。',
      })
      navigate(buildStepHref(derived.id, 'start'))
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
      navigate(buildStepHref(cloned.id, 'start'))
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
      resetFromServer(detached)
      syncServerViewToCaches(detached)
      toast.success(`「${detached.name}」已脱离继承`, {
        description: '完整标签与继承样板图已固化为独立风格。',
      })
    } catch (err) {
      toast.error('脱离继承失败', { description: formatErrorMessage(err) })
    } finally {
      setMutatingAction(false)
    }
  }, [activePack, flushDraftNow, resetFromServer, syncServerViewToCaches])

  const handleDeletePackById = useAssetDeleteAction({
    enabled: true,
    items: stylesListQuery.data ?? [],
    activeId: routeStyleId,
    deleteAsset: async (idToDelete) => {
      setMutatingAction(true)
      try {
        if (draftRef.current?.id === idToDelete) {
          clearPendingDirty()
        }
        await trpcClient.styles.delete.mutate({ id: idToDelete })
      } finally {
        setMutatingAction(false)
      }
    },
    invalidate: () => queryClient.invalidateQueries({ queryKey: trpc.styles.list.queryKey() }),
    buildFallbackPath: (next) => (next ? buildStepHref(next.id, 'start') : '/styles'),
    navigate,
    successToast: () => '已删除风格包',
    successToastKind: 'info',
    errorTitle: '删除风格包失败',
    rethrowOnError: true,
  })

  const handleRevertOverrideSection = useCallback(
    async (section: OverrideRevertSection) => {
      if (!activePack || !activePack.parentStylePackId) return
      clearPendingDirty()
      const nextOverrides = buildRevertedOverrides(activePack, section)
      setMutatingAction(true)
      try {
        const updated = await trpcClient.styles.update.mutate({
          id: activePack.id,
          name: activePack.name.trim() || '未命名风格包',
          overrides: nextOverrides,
        })
        resetFromServer(updated)
        syncServerViewToCaches(updated)
        toast.success('已恢复继承父风格参数')
      } catch (err) {
        toast.error('恢复继承失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, clearPendingDirty, resetFromServer, syncServerViewToCaches]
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
      resetFromServer(updated)
      syncServerViewToCaches(updated)
      toast.success(nextLocked ? '已锁定为正式风格基准' : '已解锁回到草稿状态')
    } catch (err) {
      toast.error(nextLocked ? '锁定风格包失败' : '解锁风格包失败', {
        description: formatErrorMessage(err),
      })
    } finally {
      setMutatingAction(false)
    }
  }, [activePack, flushDraftNow, resetFromServer, syncServerViewToCaches])

  // ---------------- Reference Upload / Category / Remove ----------------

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
          category: 'auto',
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
      const allowed = Math.max(0, MAX_STYLE_REFERENCES - existingCount)
      const list = Array.from(files).slice(0, allowed)
      if (list.length === 0) {
        toast.info(
          `每个风格包最多保留 ${MAX_STYLE_REFERENCES} 张参考图，请先移除旧图后再上传。`
        )
        return
      }
      for (const file of list) {
        await handleUploadSingleReference(file)
      }
    },
    [activePack, serverView?.references.length, handleUploadSingleReference]
  )

  const handleUpdateReferenceCategory = useCallback(
    async (refId: string, category: StyleReferenceCategory) => {
      if (!activePack) return
      setMutatingAction(true)
      try {
        const updated = await trpcClient.styles.updateReferenceCategory.mutate({
          id: activePack.id,
          refId,
          category,
        })
        syncServerViewToCaches(updated)
      } catch (err) {
        toast.error('更新参考图品类失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, syncServerViewToCaches]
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

  // ---------------- AI Background Job Triggers & Suggestions ----------------

  const handleExtractStyle = useCallback(
    async (payload: {
      referenceIds?: string[]
      characterRef?: { gameId: string; characterId: string }
      note?: string
      incremental?: boolean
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
          note: payload.note,
          incremental: payload.incremental,
          preferredArtRoute: payload.preferredArtRoute,
        })
        toast.info(
          payload.incremental ? '已提交增量反推任务（保留锁定标签）' : '已提交 AI 风格标签反推任务',
          {
            description: '可在底部任务托盘实时查看进度或取消。',
          }
        )
      } catch (err) {
        toast.error('启动风格反推失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  const handleRefineStyle = useCallback(
    async (instruction: string): Promise<boolean> => {
      if (!activePack) return false
      await flushDraftNow({ silent: true })
      try {
        await trpcClient.styles.refine.mutate({
          stylePackId: activePack.id,
          instruction,
        })
        toast.info('已提交 AI 标签微调任务（自动保留锁定标签）')
        return true
      } catch (err) {
        toast.error('启动风格微调失败', { description: formatErrorMessage(err) })
        return false
      }
    },
    [activePack, flushDraftNow]
  )

  const handleRunIterate = useCallback(
    async (payload: {
      categories: StyleAssetCategory[]
      customSubjects?: Record<string, string>
    }) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      try {
        await trpcClient.styles.iterate.mutate({
          stylePackId: activePack.id,
          categories: payload.categories,
          customSubjects: payload.customSubjects,
          imageSize: '1K',
        })
        toast.info('已提交本轮还原打磨任务', {
          description: '先仅用文字标签出图，完成后自动执行 8 维度打分与 CSD 相似度评估。',
        })
      } catch (err) {
        toast.error('启动还原打磨失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  const handleDecideSuggestion = useCallback(
    async (roundId: string, suggestionId: string, decision: 'accepted' | 'rejected') => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      setMutatingAction(true)
      try {
        const updated = await trpcClient.styles.decideSuggestion.mutate({
          id: activePack.id,
          roundId,
          suggestionId,
          decision,
        })
        resetFromServer(updated)
        syncServerViewToCaches(updated)
        toast.success(decision === 'accepted' ? '已采纳建议并更新风格标签' : '已忽略该建议')
      } catch (err) {
        toast.error('处理标签建议失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, flushDraftNow, resetFromServer, syncServerViewToCaches]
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
      try {
        await trpcClient.styles.runBenchmark.mutate({
          stylePackId: activePack.id,
          mode: payload.mode,
          slots: payload.slots,
          customPrompts: payload.customPrompts,
          reuseExistingNeutral: payload.reuseExistingNeutral,
          imageSize: '1K',
        })
        toast.info(
          payload.slots?.length === 1
            ? '已提交单槽样板重跑任务'
            : '已提交 7 槽风格样板与防抄体检任务'
        )
      } catch (err) {
        toast.error('启动试样生成失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  const handleBrainstormDirections = useCallback(
    async (payload: {
      prompt: string
      previewCategory: StyleAssetCategory
      artRoute?: StyleArtRoute
    }) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      try {
        await trpcClient.styles.brainstorm.mutate({
          stylePackId: activePack.id,
          prompt: payload.prompt,
          previewCategory: payload.previewCategory,
          artRoute: payload.artRoute,
          portraitRoute: activePack.techSpecs.portraitRoute,
          imageSize: '1K',
        })
        toast.info('已提交无图起手发散任务', {
          description: 'AI 将构思 4 个差异风格方向并渲染预览图。',
        })
      } catch (err) {
        toast.error('启动无图风格发散失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  const handleApplyBrainstormProposal = useCallback(
    async (proposalId: string) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      setMutatingAction(true)
      try {
        const updated = await trpcClient.styles.applyBrainstormProposal.mutate({
          id: activePack.id,
          proposalId,
        })
        resetFromServer(updated)
        syncServerViewToCaches(updated)
        toast.success('已采用该风格方向并写入标签板（已保留锁定标签）')
      } catch (err) {
        toast.error('采用风格方向失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, flushDraftNow, resetFromServer, syncServerViewToCaches]
  )

  const handleDeriveBrainstormProposal = useCallback(
    async (proposalId: string) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      setMutatingAction(true)
      try {
        const derived = await trpcClient.styles.deriveFromBrainstormProposal.mutate({
          id: activePack.id,
          proposalId,
        })
        syncServerViewToCaches(derived)
        toast.success(`已派生对照风格「${derived.name}」`, {
          description: '可在列表或第 5 步立项样张中与主方向并排比稿。',
        })
      } catch (err) {
        toast.error('派生对照方向失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, flushDraftNow, syncServerViewToCaches]
  )

  const handleRunExplore = useCallback(
    async (payload: {
      category: StyleAssetCategory
      subjectPrompt?: string
      instruction?: string
      count: number
    }) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      try {
        await trpcClient.styles.explore.mutate({
          stylePackId: activePack.id,
          category: payload.category,
          subjectPrompt: payload.subjectPrompt,
          instruction: payload.instruction,
          count: payload.count,
          imageSize: '1K',
        })
        toast.info(`已提交微变体探索任务（${payload.count} 组对照）`)
      } catch (err) {
        toast.error('启动微变体探索失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  const handleVoteExploreVariant = useCallback(
    async (roundId: string, variantId: string, vote: StyleExploreVote) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      setMutatingAction(true)
      try {
        const updated = await trpcClient.styles.voteExploreVariant.mutate({
          id: activePack.id,
          roundId,
          variantId,
          vote,
        })
        resetFromServer(updated)
        syncServerViewToCaches(updated)
        if (vote === 'liked') {
          toast.success('已将喜欢的变体差异合并到标签板（已保护锁定标签）')
        } else if (vote === 'disliked') {
          toast.info('已标记不喜欢，下一轮微变体探索会自动避开此方向')
        }
      } catch (err) {
        toast.error('记录探索偏好失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, flushDraftNow, resetFromServer, syncServerViewToCaches]
  )

  const handleRunAutoIterate = useCallback(
    async (payload: {
      config: StyleAutoLoopConfig
      referenceIds?: string[]
      sourceGameId?: string
      sourceCharacterId?: string
      extractNote?: string
      preferredArtRoute?: StyleArtRoute
      customSubjects?: Record<string, string>
    }) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      try {
        await trpcClient.styles.autoIterate.mutate({
          stylePackId: activePack.id,
          config: payload.config,
          referenceIds: payload.referenceIds,
          sourceGameId: payload.sourceGameId,
          sourceCharacterId: payload.sourceCharacterId,
          extractNote: payload.extractNote,
          preferredArtRoute:
            payload.preferredArtRoute ??
            (payload.config.autoExtractFirst ? activePack.techSpecs.artRoute : undefined),
          customSubjects: payload.customSubjects,
          imageSize: '1K',
        })
        const scoreHint =
          payload.config.targetOverallScore != null
            ? `目标 ≥${payload.config.targetOverallScore} 分`
            : payload.config.targetCsdScore != null
              ? `CSD ≥${payload.config.targetCsdScore} 分`
              : '目标分不设上限'
        const flowLabel =
          payload.config.autoExtractFirst || payload.config.autoRunBenchmark
            ? '全流程 Auto 模式'
            : 'Auto 自动打磨'
        toast.info(`已启动${flowLabel}（${scoreHint}）`, {
          description: '每阶段与每轮均自动落盘，可在进度栏或底部任务托盘随时取消。',
        })
      } catch (err) {
        toast.error('启动 Auto 模式失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  const handleRestoreIterationRound = useCallback(
    async (roundId: string) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      setMutatingAction(true)
      try {
        const updated = await trpcClient.styles.restoreIterationRound.mutate({
          id: activePack.id,
          roundId,
        })
        resetFromServer(updated)
        syncServerViewToCaches(updated)
        const matched = updated.iterations?.find((r) => r.id === roundId)
        toast.success(
          matched
            ? `已恢复第 ${matched.roundNumber} 轮的风格标签快照`
            : '已恢复历史打磨轮次的风格标签快照'
        )
      } catch (err) {
        toast.error('恢复历史轮次标签失败', { description: formatErrorMessage(err) })
      } finally {
        setMutatingAction(false)
      }
    },
    [activePack, flushDraftNow, resetFromServer, syncServerViewToCaches]
  )

  const handleJumpToRound = useCallback(
    async (roundId: string) => {
      if (!activePack) return
      setFocusedRoundId(roundId)
      await handleSelectStep('iterate')
    },
    [activePack, handleSelectStep]
  )

  const handleGeneratePitch = useCallback(
    async (payload: {
      slot: StylePitchSlot
      gameId?: string | null
      characterIds?: string[]
      customPrompt?: string
    }) => {
      if (!activePack) return
      await flushDraftNow({ silent: true })
      try {
        await trpcClient.styles.generatePitch.mutate({
          stylePackId: activePack.id,
          slot: payload.slot,
          gameId: payload.gameId ?? null,
          characterIds: payload.characterIds,
          customPrompt: payload.customPrompt,
          imageSize: '2K',
        })
        toast.info(
          payload.slot === 'mockup_16_9'
            ? '已提交 16:9 游戏效果图生成任务'
            : '已提交 16:9 主视觉 KV 生成任务'
        )
      } catch (err) {
        toast.error('启动立项样张生成失败', { description: formatErrorMessage(err) })
      }
    },
    [activePack, flushDraftNow]
  )

  // ---------------- Version Store Operations ----------------

  const { handleActivateVersion, handleToggleStarVersion, handleDeleteVersion } =
    useAssetVersionMutations({
      enabled: Boolean(activePack),
      activate: (entry) =>
        trpcClient.styles.activateVersion.mutate({
          id: activePack!.id,
          versionId: entry.id,
        }),
      star: (entry, starred) =>
        trpcClient.styles.starVersion.mutate({
          id: activePack!.id,
          versionId: entry.id,
          starred,
        }),
      remove: (entry) =>
        trpcClient.styles.deleteVersion.mutate({
          id: activePack!.id,
          versionId: entry.id,
        }),
      onAfterMutate: (_action, updated) => {
        if (updated) syncServerViewToCaches(updated as NonNullable<typeof serverView>)
      },
      activateSuccessMessage: (entry) => `已切换生效样板版本：${entry.label}`,
      deleteSuccessMessage: () => '已删除版本',
    })

  // ---------------- Derived View Data ----------------

  const references: StyleReferenceItem[] = useMemo(
    () =>
      (serverView?.references ?? []).map((ref) => ({
        id: ref.refId,
        url: ref.imageUrl,
        label: ref.label,
        category: ref.category,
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

      const subtitleParts: string[] = [routeLabel, perspShort, `${s.tagCount}标签`]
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
          ...s.mediumLabels,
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

  // ---------------- Route Guards & Empty / Loading States ----------------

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
      return <Navigate to={buildStepHref(preferred.id, 'start')} replace />
    }
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Palette className="size-6 text-amber-300" aria-hidden="true" />}
          title="风格实验室还没有风格包"
          description="创建第一套全局画风基准：按 ① 起点 → ② 打磨 → ③ 试样 → ④ 锁定 → ⑤ 立项样张 五步沉淀开放标签、全品类样板图与立项展示素材。"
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
      const fallback = getFirstAccessibleStep(resolvedSteps)?.id ?? 'start'
      const targetHref = buildStepHref(activePack.id, fallback)
      if (location.pathname !== targetHref) {
        return <Navigate to={targetHref} replace />
      }
    }
  }

  // ---------------- Shell Slots ----------------

  const isStyleLocked = activePack.status === 'locked'
  const totalOverrideCount = countPackOverrides(activePack.overrides)
  const capOverrideCount = Object.keys(activePack.overrides?.capabilities ?? {}).length
  const totalVersionsCount = serverView?.versions.length ?? 0
  const boundGamesCount = activePack.referencedGames?.length ?? 0
  const hasRunningPackJob = Boolean(
    jobsState.extractJob ||
      jobsState.brainstormJob ||
      jobsState.refineJob ||
      jobsState.iterateJob ||
      jobsState.exploreJob ||
      jobsState.autoIterateJob ||
      jobsState.benchmarkJob ||
      jobsState.mockupJob ||
      jobsState.kvJob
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
        `确认删除风格包「${item.name.replace(/^·?\s*↳\s*/, '')}」？其全部样板版本、打磨记录与参考图将被永久移除，此操作无法撤销。`
      }
      searchPlaceholder="搜索风格名、路线、媒介标签…"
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
          key={activePack.id}
          pack={activePack}
          currentStep={currentStep}
          references={references}
          apiKeyMissing={apiKeyMissing}
          saving={saveStatus === 'saving'}
          hasUnsavedChanges={saveStatus === 'dirty'}
          mutatingAction={mutatingAction}
          uploadingReference={uploadingRef}
          refineJob={jobsState.refineJob}
          extractJob={jobsState.extractJob}
          iterateJob={jobsState.iterateJob}
          benchmarkJob={jobsState.benchmarkJob}
          hasRunningPackJob={hasRunningPackJob}
          activeJobs={jobsState.activeJobs}
          onPatchTechSpecs={(patch) => {
            if (isStyleLocked || hasRunningPackJob) return
            updateDraftLocal((prev) => applyTechSpecsPatch(prev, patch))
          }}
          onRevertOverrideSection={
            activePack.parentStylePackId && !isStyleLocked
              ? handleRevertOverrideSection
              : undefined
          }
          onSavePack={handleSaveManual}
          onUnlockPack={handleToggleLock}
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
          disabled={mutatingAction || isStyleLocked || hasRunningPackJob}
          onPatchCapabilities={(patch) => {
            if (isStyleLocked || hasRunningPackJob) return
            updateDraftLocal((prev) => applyCapabilitiesPatch(prev, patch))
          }}
          onResetRouteDefault={() => {
            if (isStyleLocked || hasRunningPackJob) return
            updateDraftLocal((prev) =>
              applyCapabilitiesPatch(
                prev,
                getEditableRouteDefaultCapabilities(prev.techSpecs.artRoute)
              )
            )
          }}
          onRevertOverride={
            activePack.parentStylePackId && !isStyleLocked
              ? () => handleRevertOverrideSection('capabilities')
              : undefined
          }
        />
      }
      versionsContent={
        <WorkshopVersionsTab
          entries={serverView?.versions ?? []}
          activeBySlot={serverView?.activeVersions}
          formatSlotLabel={formatStyleVersionSlotLabel}
          disabled={hasRunningPackJob || mutatingAction}
          disabledReason={hasRunningPackJob ? '风格生成任务运行中' : undefined}
          emptyText="暂无样板、打磨样本或参考图版本记录。在第 3 步生成 7 槽样板后，切换激活版本会立即成为下游工坊样板图。"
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
          isJobRunning={mutatingAction || hasRunningPackJob}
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

  const tagHandlers = {
    onAddTag: (tag: StylePack['tags'][number]) => {
      if (isStyleLocked || hasActiveTagMutatingJob) return
      updateDraftLocal((prev) => applyTagAdd(prev, tag))
    },
    onUpdateTag: (tagId: string, patch: Partial<Omit<StylePack['tags'][number], 'id'>>) => {
      if (isStyleLocked || hasActiveTagMutatingJob) return
      updateDraftLocal((prev) => applyTagUpdate(prev, tagId, patch))
    },
    onRemoveTag: (tagId: string) => {
      if (isStyleLocked || hasActiveTagMutatingJob) return
      updateDraftLocal((prev) => applyTagRemove(prev, tagId))
    },
    onToggleTagLock: (tagId: string) => {
      if (isStyleLocked || hasActiveTagMutatingJob) return
      updateDraftLocal((prev) => applyTagToggleLock(prev, tagId))
    },
    onSetAllTagsLocked: (locked: boolean) => {
      if (isStyleLocked || hasActiveTagMutatingJob) return
      updateDraftLocal((prev) => applySetAllTagsLocked(prev, locked))
    },
    onAddBlacklistTag: (tag: string) => {
      if (isStyleLocked || hasActiveTagMutatingJob) return
      updateDraftLocal((prev) => applyBlacklistTagAdd(prev, tag))
    },
    onRemoveBlacklistTag: (tag: string) => {
      if (isStyleLocked || hasActiveTagMutatingJob) return
      updateDraftLocal((prev) => applyBlacklistTagRemove(prev, tag))
    },
  }

  return (
    <WorkshopShell
      layoutId="pf-style-workshop-v2"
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
    >
      {apiKeyMissing && (
        <WorkshopNoKeyBanner
          message="当前未配置 Gemini API Key：可本地免费编辑标签、派生、克隆风格与配置能力契约（$0）；配置 Key 后解锁 AI 反推、分品类打磨与 7 槽样板。"
          onOpenSettings={openSettings}
        />
      )}

      {currentStep === 'start' && (
        <StartStep
          key={activePack.id}
          pack={activePack}
          references={references}
          characterOptions={extractCharOptions}
          apiKeyMissing={apiKeyMissing}
          isStyleLocked={isStyleLocked}
          isJobRunning={mutatingAction || hasRunningPackJob}
          isTagMutatingJobRunning={hasActiveTagMutatingJob}
          uploadingRef={uploadingRef}
          extractJob={jobsState.extractJob}
          brainstormJob={jobsState.brainstormJob}
          autoIterateJob={jobsState.autoIterateJob}
          activeJobs={jobsState.activeJobs}
          csdEnabled={csdEnabled}
          onNameChange={(name) => {
            if (isStyleLocked || hasActiveTagMutatingJob) return
            updateDraftLocal((prev) => ({ ...prev, name }))
          }}
          {...tagHandlers}
          onUnlockPack={handleToggleLock}
          onRevertOverrideSection={handleRevertOverrideSection}
          onSelectStylePack={(sid) => void handleSelectStylePack(sid)}
          onUploadReferenceFiles={handleUploadReferenceFiles}
          onUpdateReferenceCategory={handleUpdateReferenceCategory}
          onRemoveReference={handleRemoveReference}
          onExtractStyle={handleExtractStyle}
          onBrainstormDirections={handleBrainstormDirections}
          onRunAutoIterate={handleRunAutoIterate}
          onApplyBrainstormProposal={handleApplyBrainstormProposal}
          onDeriveBrainstormProposal={handleDeriveBrainstormProposal}
          onCancelJob={jobsState.cancelJob}
          onJumpToStep={(step) => void handleSelectStep(step)}
          onJumpToRound={(roundId) => void handleJumpToRound(roundId)}
        />
      )}

      {currentStep === 'iterate' && (
        <IterateStep
          key={activePack.id}
          pack={activePack}
          references={references}
          apiKeyMissing={apiKeyMissing}
          isStyleLocked={isStyleLocked}
          isJobRunning={mutatingAction || hasRunningPackJob}
          isTagMutatingJobRunning={hasActiveTagMutatingJob}
          iterateJob={jobsState.iterateJob}
          exploreJob={jobsState.exploreJob}
          autoIterateJob={jobsState.autoIterateJob}
          activeJobs={jobsState.activeJobs}
          csdEnabled={csdEnabled}
          initialRoundId={focusedRoundId}
          onConsumeInitialRoundId={() => setFocusedRoundId(null)}
          onRunIterate={handleRunIterate}
          onRunAutoIterate={handleRunAutoIterate}
          onRunExplore={handleRunExplore}
          onVoteExploreVariant={handleVoteExploreVariant}
          onDecideSuggestion={handleDecideSuggestion}
          onRestoreIterationRound={handleRestoreIterationRound}
          {...tagHandlers}
          onUnlockPack={handleToggleLock}
          onRevertOverrideSection={handleRevertOverrideSection}
          onCancelJob={jobsState.cancelJob}
          onOpenSettings={openSettings}
          onJumpToStep={(step) => void handleSelectStep(step)}
        />
      )}

      {currentStep === 'benchmark' && (
        <BenchmarkStep
          key={activePack.id}
          pack={activePack}
          versionsBySlot={versionsBySlot}
          activeVersionIdBySlot={serverView?.activeVersions ?? {}}
          slotJobStates={jobsState.slotJobStates}
          apiKeyMissing={apiKeyMissing}
          isStyleLocked={isStyleLocked}
          csdEnabled={csdEnabled}
          benchmarkJob={jobsState.benchmarkJob}
          refineJob={jobsState.refineJob}
          activeJobs={jobsState.activeJobs}
          onRunBenchmark={handleRunBenchmark}
          onRefineStyle={handleRefineStyle}
          onUnlockPack={handleToggleLock}
          onAddBlacklistTag={(tag) => {
            if (isStyleLocked || hasActiveTagMutatingJob) return
            updateDraftLocal((prev) => applyBlacklistTagAdd(prev, tag))
            toast.success(`已将「${tag}」加入内容防抄黑名单`)
          }}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onCancelJob={jobsState.cancelJob}
          onOpenSettings={openSettings}
        />
      )}

      {currentStep === 'lock' && (
        <LockStep
          key={activePack.id}
          pack={activePack}
          characters={lineupCharacters}
          isJobRunning={mutatingAction || hasRunningPackJob}
          onToggleLock={handleToggleLock}
          onCreateGameWithStyle={() =>
            navigate(`/games/new?stylePackId=${encodeURIComponent(activePack.id)}`)
          }
          onOpenGame={(gid) => navigate(`/g/${encodeURIComponent(gid)}/character`)}
          onSelectStylePack={(sid) => void handleSelectStylePack(sid)}
          onJumpToStep={(step) => void handleSelectStep(step)}
        />
      )}

      {currentStep === 'pitch' && (
        <PitchStep
          key={activePack.id}
          pack={activePack}
          allStylePacks={stylesListQuery.data ?? []}
          characters={lineupCharacters}
          versionsBySlot={versionsBySlot}
          activeVersionIdBySlot={serverView?.activeVersions ?? {}}
          apiKeyMissing={apiKeyMissing}
          isJobRunning={mutatingAction || hasRunningPackJob}
          mockupJob={jobsState.mockupJob}
          kvJob={jobsState.kvJob}
          activeJobs={jobsState.activeJobs}
          onGeneratePitch={handleGeneratePitch}
          onDerivePack={handleDerivePack}
          onSelectStylePack={(sid) => void handleSelectStylePack(sid)}
          onActivateVersion={handleActivateVersion}
          onToggleStarVersion={handleToggleStarVersion}
          onDeleteVersion={handleDeleteVersion}
          onCancelJob={jobsState.cancelJob}
        />
      )}
    </WorkshopShell>
  )
}
