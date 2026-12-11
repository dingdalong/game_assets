import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Shirt } from 'lucide-react'
import {
  Navigate,
  useNavigate,
  useOutletContext,
  useParams,
} from 'react-router'
import { toast } from 'sonner'
import {
  defaultScaleClassForBodyType,
  getModularBodyTypeMeta,
  getModularPartSlotMeta,
  MODULAR_PART_SLOT_OPTIONS,
  MODULAR_PART_SLOTS,
  resolveWorldMetrics,
  type CharacterScaleClass,
  type GeminiImageSize,
  type ModularBodyType,
  type ModularPartSlot,
  type PaperDollRigConfig,
} from '@shared/types'
import {
  getFirstAccessibleStep,
  isValidStepId,
  MODULAR_STEPS,
  resolveSteps,
  type ModularProgress,
  type ModularStepId,
} from '@shared/pipelines'
import { trpc, trpcClient, useTRPC } from '@/app/trpc'
import { sendKeepaliveJson } from '@/app/keepaliveClient'
import { uploadFile } from '@/app/uploadFile'
import type { CanvasOverlayExport } from '@/components/CanvasMarkupMaskOverlay'
import { EmptyState } from '@/components/EmptyState'
import { VersionPanel, type VersionPanelEntry } from '@/components/VersionPanel'
import { formatErrorMessage } from '@/lib/format'
import type { IconRarityFrame } from '@/lib/iconExport'
import { createDefaultPaperDollRig } from '@/lib/paperDollRig'
import type { AppShellContext } from '@/shell/AppShell'
import { AssetList, type AssetListItem } from '@/shell/AssetList'
import { InspectorTabs, type InspectorTabId } from '@/shell/InspectorTabs'
import { WorkshopShell } from '@/shell/WorkshopShell'
import { useModularJobs } from './hooks/useModularJobs'
import { ModularConfigTab } from './inspector/ModularConfigTab'
import { ModularExportTab } from './inspector/ModularExportTab'
import {
  ModularParamsTab,
  type BodyFormState,
  type ComposeFormState,
  type PartFormState,
} from './inspector/ModularParamsTab'
import { BodiesStep } from './steps/BodiesStep'
import { ComposeStep } from './steps/ComposeStep'
import { PartsStep } from './steps/PartsStep'
import type {
  CharacterOptionSummary,
  ModularBodyItem,
  ModularCompositeItem,
  ModularPartItem,
} from './types'

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const resp = await fetch(dataUrl)
  return resp.blob()
}

function stripEmptyEquipped(
  raw: Partial<Record<ModularPartSlot, string>>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const slot of MODULAR_PART_SLOTS) {
    const val = raw[slot]?.trim()
    if (val) out[slot] = val
  }
  return out
}

const DEFAULT_BODY_FORM: BodyFormState = {
  name: '',
  bodyType: 'female_standard',
  scaleClass: 'standard',
  heightScale: 1.0,
  skinTone: '',
  hairStyle: '',
  prompt: '',
}

const DEFAULT_PART_FORM: PartFormState = {
  sourceMode: 'create',
  slot: 'outfit',
  name: '',
  prompt: '',
  paletteNote: '',
  extractCharacterId: '',
  extractSlots: ['weapon_main'],
  extractSourceUploadId: null,
  extractSourcePreviewUrl: null,
  extractHint: '',
}

const DEFAULT_COMPOSE_FORM: ComposeFormState = {
  mode: 'full_dress',
  baseBodyId: '',
  equippedPartIds: {},
  swapSlot: 'weapon_main',
  faceHairNote: '',
  dressingNote: '',
  hasSwapMask: false,
  swapMaskOpen: false,
}

/**
 * Full 3-Step Modular Character Workshop (① 素体 bodies → ② 装备件 parts → ③ 合成 compose).
 * Built on the unified 3-column workbench (`WorkshopShell` + `StepRail` + `AssetList` + `InspectorTabs`),
 * backed by `trpc.modular.*`, `versionStore`, SSE background jobs, L-013 Retina icon inspection,
 * and interactive `PaperDollRig` socket configuration.
 */
export function ModularWorkshop() {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const params = useParams()
  const { openSettings } = useOutletContext<AppShellContext>()

  const gameId = params.gameId ?? null

  // Support `/g/:gameId/modular`, `/g/:gameId/modular/:step`, `/g/:gameId/modular/:assetId/:step?`
  const segment1 = params.segment1 ?? params.assetId ?? null
  const explicitStep = params.step ?? null
  const segment1IsStep = Boolean(segment1 && isValidStepId(MODULAR_STEPS, segment1))
  const routeAssetId = explicitStep ? (params.assetId ?? null) : segment1IsStep ? null : segment1

  // ---------------- Queries ----------------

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

  const overviewQuery = useQuery({
    ...trpcApi.modular.overview.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 5_000,
  })

  const charactersQuery = useQuery({
    ...trpcApi.character.list.queryOptions({ gameId: gameId ?? '__none__' }),
    enabled: Boolean(gameId),
    staleTime: 15_000,
  })

  const activeStylePack = stylePackQuery.data ?? null
  const isPixelStyle = activeStylePack?.fusion.artRoute === 'pixel'
  const worldMetrics = useMemo(
    () => resolveWorldMetrics(activeStylePack, isPixelStyle),
    [activeStylePack, isPixelStyle]
  )

  const downstreamRefs = overviewQuery.data?.downstreamReferences ?? {}

  const bodies = useMemo<ModularBodyItem[]>(
    () =>
      (overviewQuery.data?.bodies ?? []).map((b) => ({
        ...b,
        referencedBy: downstreamRefs[b.id]?.map((r) => r.name),
      })),
    [overviewQuery.data?.bodies, downstreamRefs]
  )

  const parts = useMemo<ModularPartItem[]>(
    () =>
      (overviewQuery.data?.parts ?? []).map((p) => ({
        ...p,
        referencedBy: downstreamRefs[p.id]?.map((r) => r.name),
      })),
    [overviewQuery.data?.parts, downstreamRefs]
  )

  const composites = useMemo<ModularCompositeItem[]>(
    () =>
      (overviewQuery.data?.composites ?? []).map((c) => ({
        ...c,
        referencedBy: downstreamRefs[c.id]?.map((r) => r.name),
      })),
    [overviewQuery.data?.composites, downstreamRefs]
  )

  const characters = useMemo<CharacterOptionSummary[]>(
    () =>
      (charactersQuery.data ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        masterUrl: c.masterUrl,
        previewUrl: c.previewUrl,
      })),
    [charactersQuery.data]
  )

  const progress = useMemo<ModularProgress>(
    () =>
      overviewQuery.data?.progress ?? {
        hasBodies: bodies.length > 0,
        hasParts: parts.length > 0,
        hasComposites: composites.length > 0,
      },
    [overviewQuery.data?.progress, bodies.length, parts.length, composites.length]
  )

  const resolvedSteps = useMemo(
    () => resolveSteps(MODULAR_STEPS, progress),
    [progress]
  )

  // Determine current step from URL (inferring from routeAssetId when step segment is omitted)
  const currentStep = useMemo<ModularStepId>(() => {
    if (explicitStep && isValidStepId(MODULAR_STEPS, explicitStep)) return explicitStep
    if (segment1IsStep && segment1 && isValidStepId(MODULAR_STEPS, segment1)) return segment1
    if (routeAssetId) {
      if (composites.some((c) => c.id === routeAssetId)) return 'compose'
      if (parts.some((p) => p.id === routeAssetId)) return 'parts'
      if (bodies.some((b) => b.id === routeAssetId)) return 'bodies'
    }
    return 'bodies'
  }, [explicitStep, segment1IsStep, segment1, routeAssetId, bodies, parts, composites])

  // ---------------- Local UI & Form States ----------------

  const [selectedBodyId, setSelectedBodyId] = useState<string | null>(null)
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null)
  const [selectedCompositeId, setSelectedCompositeId] = useState<string | null>(null)

  const [slotFilter, setSlotFilter] = useState<ModularPartSlot | 'all'>('all')
  const [iconRarity, setIconRarity] = useState<IconRarityFrame>('rare')
  const [silhouetteMode, setSilhouetteMode] = useState(false)
  const [composeStageView, setComposeStageView] = useState<'fusion' | 'paper_doll'>('fusion')
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId | undefined>(undefined)

  const [imageSize, setImageSize] = useState<GeminiImageSize>('1K')
  const imageSizeInitRef = useRef(false)
  useEffect(() => {
    if (imageSizeInitRef.current || !statusQuery.data?.models) return
    imageSizeInitRef.current = true
    setImageSize(statusQuery.data.models.imageSize)
  }, [statusQuery.data?.models])

  const [bodyForm, setBodyForm] = useState<BodyFormState>(DEFAULT_BODY_FORM)
  const [partForm, setPartForm] = useState<PartFormState>(DEFAULT_PART_FORM)
  const prevExtractPreviewUrlRef = useRef<string | null>(null)
  useEffect(() => {
    const nextUrl = partForm.extractSourcePreviewUrl || null
    const prevUrl = prevExtractPreviewUrlRef.current
    if (prevUrl && prevUrl !== nextUrl && prevUrl.startsWith('blob:')) {
      URL.revokeObjectURL(prevUrl)
    }
    prevExtractPreviewUrlRef.current = nextUrl
  }, [partForm.extractSourcePreviewUrl])
  useEffect(() => {
    return () => {
      if (prevExtractPreviewUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(prevExtractPreviewUrlRef.current)
        prevExtractPreviewUrlRef.current = null
      }
    }
  }, [])
  const [composeForm, setComposeForm] = useState<ComposeFormState>(DEFAULT_COMPOSE_FORM)
  const swapMaskPayloadRef = useRef<CanvasOverlayExport | null>(null)

  const [uploadingBody, setUploadingBody] = useState(false)
  const [uploadingPart, setUploadingPart] = useState(false)
  const [uploadingExtractSource, setUploadingExtractSource] = useState(false)
  const [submittingJob, setSubmittingJob] = useState(false)
  const [retryingExtract, setRetryingExtract] = useState(false)

  // PaperDollRig state (hydrated from server + debounced persistence)
  const [paperDollDraft, setPaperDollDraft] = useState<PaperDollRigConfig | null>(null)
  const [savingPaperDoll, setSavingPaperDoll] = useState(false)
  const paperDollSaveTimerRef = useRef<number | null>(null)
  const pendingPaperDollRef = useRef<PaperDollRigConfig | null>(null)

  useEffect(() => {
    if (overviewQuery.data?.paperDollRig) {
      setPaperDollDraft(overviewQuery.data.paperDollRig)
    } else if (!overviewQuery.isLoading) {
      setPaperDollDraft(null)
    }
  }, [gameId, overviewQuery.data?.paperDollRig, overviewQuery.isLoading])

  const effectivePaperDollRig = useMemo<PaperDollRigConfig>(() => {
    const seeded = createDefaultPaperDollRig(bodies, parts)
    if (!paperDollDraft) return seeded
    const validBody =
      paperDollDraft.baseBodyId && bodies.some((b) => b.id === paperDollDraft.baseBodyId)
    return {
      baseBodyId: validBody ? paperDollDraft.baseBodyId : seeded.baseBodyId,
      equippedPartIds: paperDollDraft.equippedPartIds ?? seeded.equippedPartIds,
      sockets: { ...seeded.sockets, ...(paperDollDraft.sockets ?? {}) },
    }
  }, [paperDollDraft, bodies, parts])

  const persistPaperDollRig = useCallback(
    async (rig: PaperDollRigConfig) => {
      if (!gameId) return
      setSavingPaperDoll(true)
      try {
        await trpcClient.modular.updatePaperDollRig.mutate({ gameId, paperDollRig: rig })
        pendingPaperDollRef.current = null
        void queryClient.invalidateQueries({
          queryKey: trpc.modular.overview.queryKey({ gameId }),
        })
      } catch (err) {
        toast.error('保存纸娃娃配置失败', { description: formatErrorMessage(err) })
      } finally {
        setSavingPaperDoll(false)
      }
    },
    [gameId, queryClient]
  )

  const handlePaperDollRigChange = useCallback(
    (next: PaperDollRigConfig) => {
      setPaperDollDraft(next)
      pendingPaperDollRef.current = next
      if (paperDollSaveTimerRef.current !== null) {
        window.clearTimeout(paperDollSaveTimerRef.current)
      }
      paperDollSaveTimerRef.current = window.setTimeout(() => {
        paperDollSaveTimerRef.current = null
        void persistPaperDollRig(next)
      }, 450)
    },
    [persistPaperDollRig]
  )

  // Flush pending PaperDollRig save on browser `pagehide` (keepalive) and unmount / route leave
  useEffect(() => {
    const flushOnPageHide = () => {
      if (!pendingPaperDollRef.current || !gameId) return
      if (paperDollSaveTimerRef.current !== null) {
        window.clearTimeout(paperDollSaveTimerRef.current)
        paperDollSaveTimerRef.current = null
      }
      sendKeepaliveJson(
        '/api/trpc/modular.updatePaperDollRig',
        { gameId, paperDollRig: pendingPaperDollRef.current },
        { label: `modular.updatePaperDollRig(${gameId})` }
      )
    }

    window.addEventListener('pagehide', flushOnPageHide)
    return () => {
      window.removeEventListener('pagehide', flushOnPageHide)
      if (paperDollSaveTimerRef.current !== null) {
        window.clearTimeout(paperDollSaveTimerRef.current)
        paperDollSaveTimerRef.current = null
      }
      if (pendingPaperDollRef.current && gameId) {
        const pending = pendingPaperDollRef.current
        pendingPaperDollRef.current = null
        void trpcClient.modular.updatePaperDollRig
          .mutate({ gameId, paperDollRig: pending })
          .catch((err) => {
            console.warn('[ModularWorkshop] Failed to flush paperDollRig on unmount:', err)
          })
      }
    }
  }, [gameId])

  // ---------------- Sync Selection with URL & Collections ----------------

  useEffect(() => {
    if (!routeAssetId) return
    if (bodies.some((b) => b.id === routeAssetId)) {
      setSelectedBodyId(routeAssetId)
      setComposeForm((prev) => ({ ...prev, baseBodyId: routeAssetId }))
    } else if (parts.some((p) => p.id === routeAssetId)) {
      setSelectedPartId(routeAssetId)
    } else if (composites.some((c) => c.id === routeAssetId)) {
      setSelectedCompositeId(routeAssetId)
    }
  }, [routeAssetId, bodies, parts, composites])

  useEffect(() => {
    if (selectedBodyId && bodies.some((b) => b.id === selectedBodyId)) return
    setSelectedBodyId(bodies[0]?.id ?? null)
  }, [bodies, selectedBodyId])

  useEffect(() => {
    if (composeForm.baseBodyId && bodies.some((b) => b.id === composeForm.baseBodyId)) return
    if (bodies[0]) {
      setComposeForm((prev) => ({ ...prev, baseBodyId: bodies[0].id }))
    }
  }, [bodies, composeForm.baseBodyId])

  useEffect(() => {
    if (selectedPartId && parts.some((p) => p.id === selectedPartId)) return
    setSelectedPartId(parts[0]?.id ?? null)
  }, [parts, selectedPartId])

  useEffect(() => {
    if (selectedCompositeId && composites.some((c) => c.id === selectedCompositeId)) return
    setSelectedCompositeId(composites[0]?.id ?? null)
  }, [composites, selectedCompositeId])

  useEffect(() => {
    if (partForm.extractCharacterId) return
    const firstWithMaster = characters.find((c) => Boolean(c.masterUrl || c.previewUrl))
    if (firstWithMaster) {
      setPartForm((prev) => ({ ...prev, extractCharacterId: firstWithMaster.id }))
    }
  }, [characters, partForm.extractCharacterId])

  // ---------------- SSE Background Jobs ----------------

  const jobsState = useModularJobs(gameId, false)

  // Auto-select newly created items when background jobs succeed (bounded seen-ID cache)
  const seenFinishedJobIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    for (const job of jobsState.modularJobs) {
      if (job.state !== 'succeeded' && job.state !== 'partial') continue
      if (seenFinishedJobIdsRef.current.has(job.id)) continue
      seenFinishedJobIdsRef.current.add(job.id)
      if (seenFinishedJobIdsRef.current.size > 200) {
        const oldest = seenFinishedJobIdsRef.current.values().next().value
        if (oldest !== undefined) seenFinishedJobIdsRef.current.delete(oldest)
      }
      const targetId = job.target?.assetId
      if (!targetId) continue
      if (job.kind === 'modular.body') {
        setSelectedBodyId(targetId)
        setComposeForm((prev) => ({ ...prev, baseBodyId: targetId }))
      } else if (job.kind === 'modular.part') {
        setSelectedPartId(targetId)
      } else if (job.kind === 'modular.compose') {
        setSelectedCompositeId(targetId)
      }
    }
  }, [jobsState.modularJobs])

  const selectedBody = useMemo(
    () => bodies.find((b) => b.id === selectedBodyId) ?? null,
    [bodies, selectedBodyId]
  )
  const selectedPart = useMemo(
    () => parts.find((p) => p.id === selectedPartId) ?? null,
    [parts, selectedPartId]
  )
  const activeComposite = useMemo(
    () => composites.find((c) => c.id === selectedCompositeId) ?? null,
    [composites, selectedCompositeId]
  )
  const composeSelectedBody = useMemo(
    () => bodies.find((b) => b.id === composeForm.baseBodyId) ?? selectedBody,
    [bodies, composeForm.baseBodyId, selectedBody]
  )

  const invalidateOverview = useCallback(async () => {
    if (!gameId) return
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.modular.overview.queryKey({ gameId }) }),
      queryClient.invalidateQueries({ queryKey: trpc.modular.list.queryKey({ gameId }) }),
      queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() }),
    ])
  }, [gameId, queryClient])

  // ---------------- Navigation Helpers ----------------

  const handleSelectStep = useCallback(
    (step: ModularStepId) => {
      if (!gameId) return
      navigate(`/g/${encodeURIComponent(gameId)}/modular/${step}`)
    },
    [gameId, navigate]
  )

  // ---------------- CRUD & Upload Handlers ----------------

  const handlePromoteStyleAnchor = useCallback(
    async (input: { name: string; bodyType: ModularBodyType }) => {
      if (!gameId) return
      try {
        const created = await trpcClient.modular.promoteStyleAnchor.mutate({
          gameId,
          name: input.name,
          bodyType: input.bodyType,
        })
        await invalidateOverview()
        setSelectedBodyId(created.id)
        setComposeForm((prev) => ({ ...prev, baseBodyId: created.id }))
        toast.success(`已将风格标杆入库为素体「${created.name}」`)
      } catch (err) {
        toast.error('复用风格标杆失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, invalidateOverview]
  )

  const handleUploadBodyImage = useCallback(
    async (file: File, targetBodyId: string | null = null) => {
      if (!gameId) return
      setUploadingBody(true)
      try {
        const uploaded = await uploadFile(file, gameId, { filename: file.name })
        const res = await trpcClient.modular.uploadAsset.mutate({
          gameId,
          uploadId: uploaded.uploadId,
          purpose: 'image',
          subKind: 'body',
          ...(targetBodyId
            ? { id: targetBodyId, label: `本地上传 · ${file.name}` }
            : {
                name:
                  bodyForm.name.trim() ||
                  file.name.replace(/\.[^.]+$/, '') ||
                  getModularBodyTypeMeta(bodyForm.bodyType).label,
                bodyType: bodyForm.bodyType,
                scaleClass: bodyForm.scaleClass,
                heightScale: bodyForm.heightScale,
                prompt: bodyForm.prompt.trim() || undefined,
              }),
        })
        await invalidateOverview()
        setSelectedBodyId(res.asset.id)
        setComposeForm((prev) => ({ ...prev, baseBodyId: res.asset.id }))
        if (!targetBodyId) setBodyForm((prev) => ({ ...prev, name: '' }))
        toast.success(
          targetBodyId
            ? `已为素体上传新版本图「${res.asset.name}」`
            : `已上传自绘素体「${res.asset.name}」`
        )
      } catch (err) {
        toast.error('上传素体失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingBody(false)
      }
    },
    [gameId, bodyForm, invalidateOverview]
  )

  const handleUploadPartImage = useCallback(
    async (file: File, targetPartId: string | null = null) => {
      if (!gameId) return
      setUploadingPart(true)
      try {
        const uploaded = await uploadFile(file, gameId, { filename: file.name })
        const res = await trpcClient.modular.uploadAsset.mutate({
          gameId,
          uploadId: uploaded.uploadId,
          purpose: 'image',
          subKind: 'part',
          ...(targetPartId
            ? { id: targetPartId, label: `本地上传 · ${file.name}` }
            : {
                name:
                  partForm.name.trim() ||
                  file.name.replace(/\.[^.]+$/, '') ||
                  getModularPartSlotMeta(partForm.slot).shortLabel,
                slot: partForm.slot,
                prompt: partForm.prompt.trim() || undefined,
                paletteNote: partForm.paletteNote.trim() || undefined,
              }),
        })
        await invalidateOverview()
        setSelectedPartId(res.asset.id)
        if (!targetPartId) setPartForm((prev) => ({ ...prev, name: '' }))
        toast.success(
          targetPartId
            ? `已为装备上传新版本图「${res.asset.name}」`
            : `已上传自绘装备件「${res.asset.name}」`
        )
      } catch (err) {
        toast.error('上传装备图失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingPart(false)
      }
    },
    [gameId, partForm, invalidateOverview]
  )

  const handleUploadExtractSource = useCallback(
    async (file: File) => {
      if (!gameId) return
      setUploadingExtractSource(true)
      try {
        const uploaded = await uploadFile(file, gameId, { filename: file.name })
        const previewUrl = URL.createObjectURL(file)
        setPartForm((prev) => {
          if (prev.extractSourcePreviewUrl?.startsWith('blob:')) {
            URL.revokeObjectURL(prev.extractSourcePreviewUrl)
          }
          return {
            ...prev,
            extractSourceUploadId: uploaded.uploadId,
            extractSourcePreviewUrl: previewUrl,
          }
        })
        toast.success('已上传拆件来源角色图')
      } catch (err) {
        toast.error('上传来源图失败', { description: formatErrorMessage(err) })
      } finally {
        setUploadingExtractSource(false)
      }
    },
    [gameId]
  )

  const handleRenameBody = useCallback(
    async (id: string, name: string) => {
      if (!gameId) return
      try {
        await trpcClient.modular.updateBody.mutate({ gameId, id, name })
        await invalidateOverview()
        toast.success(`素体已重命名为「${name}」`)
      } catch (err) {
        toast.error('重命名素体失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, invalidateOverview]
  )

  const handleUpdateBodyMeta = useCallback(
    async (
      id: string,
      patch: { bodyType?: ModularBodyType; scaleClass?: CharacterScaleClass; heightScale?: number }
    ) => {
      if (!gameId) return
      try {
        await trpcClient.modular.updateBody.mutate({ gameId, id, ...patch })
        await invalidateOverview()
      } catch (err) {
        toast.error('更新素体配置失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, invalidateOverview]
  )

  const handleDeleteBody = useCallback(
    async (id: string) => {
      if (!gameId) return
      try {
        await trpcClient.modular.deleteBody.mutate({ gameId, id })
        await invalidateOverview()
        toast.info('已删除标准素体')
      } catch (err) {
        toast.error('无法删除素体', { description: formatErrorMessage(err) })
        throw err
      }
    },
    [gameId, invalidateOverview]
  )

  const handleRenamePart = useCallback(
    async (id: string, name: string) => {
      if (!gameId) return
      try {
        await trpcClient.modular.updatePart.mutate({ gameId, id, name })
        await invalidateOverview()
        toast.success(`装备件已重命名为「${name}」`)
      } catch (err) {
        toast.error('重命名装备件失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, invalidateOverview]
  )

  const handleDeletePart = useCallback(
    async (id: string) => {
      if (!gameId) return
      try {
        await trpcClient.modular.deletePart.mutate({ gameId, id })
        await invalidateOverview()
        toast.info('已删除装备部件')
      } catch (err) {
        toast.error('无法删除装备件', { description: formatErrorMessage(err) })
        throw err
      }
    },
    [gameId, invalidateOverview]
  )

  const handleRenameComposite = useCallback(
    async (id: string, name: string) => {
      if (!gameId) return
      try {
        await trpcClient.modular.updateComposite.mutate({ gameId, id, name })
        await invalidateOverview()
        toast.success(`融合定妆已重命名为「${name}」`)
      } catch (err) {
        toast.error('重命名融合定妆失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, invalidateOverview]
  )

  const handleDeleteComposite = useCallback(
    async (id: string) => {
      if (!gameId) return
      try {
        await trpcClient.modular.deleteComposite.mutate({ gameId, id })
        await invalidateOverview()
        toast.info('已删除融合定妆记录')
      } catch (err) {
        toast.error('无法删除融合定妆', { description: formatErrorMessage(err) })
        throw err
      }
    },
    [gameId, invalidateOverview]
  )

  // ---------------- Version Operations ----------------

  const handleActivateVersion = useCallback(
    async (subKind: 'body' | 'part' | 'composite', id: string, versionId: string) => {
      if (!gameId) return
      try {
        await trpcClient.modular.activateVersion.mutate({ gameId, id, versionId, subKind })
        await invalidateOverview()
      } catch (err) {
        toast.error('切换版本失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, invalidateOverview]
  )

  const handleToggleStarVersion = useCallback(
    async (
      subKind: 'body' | 'part' | 'composite',
      id: string,
      versionId: string,
      starred: boolean
    ) => {
      if (!gameId) return
      try {
        await trpcClient.modular.starVersion.mutate({ gameId, id, versionId, starred, subKind })
        await invalidateOverview()
      } catch (err) {
        toast.error('星标保护操作失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, invalidateOverview]
  )

  const handleDeleteVersion = useCallback(
    async (subKind: 'body' | 'part' | 'composite', id: string, versionId: string) => {
      if (!gameId) return
      try {
        await trpcClient.modular.deleteVersion.mutate({ gameId, id, versionId, subKind })
        await invalidateOverview()
      } catch (err) {
        toast.error('删除版本失败', { description: formatErrorMessage(err) })
      }
    },
    [gameId, invalidateOverview]
  )

  // ---------------- Background AI Job Triggers ----------------

  const handleGenerateBody = useCallback(async () => {
    if (!gameId) return
    setSubmittingJob(true)
    try {
      const meta = getModularBodyTypeMeta(bodyForm.bodyType)
      await trpcClient.modular.generateBody.mutate({
        gameId,
        name: bodyForm.name.trim() || meta.label,
        bodyType: bodyForm.bodyType,
        scaleClass: bodyForm.scaleClass,
        heightScale: bodyForm.heightScale,
        prompt: bodyForm.prompt.trim() || undefined,
        skinTone: bodyForm.skinTone.trim() || undefined,
        hairStyle: bodyForm.hairStyle.trim() || undefined,
        imageSize,
      })
      setBodyForm((prev) => ({ ...prev, name: '' }))
    } catch (err) {
      toast.error('启动生成素体任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, bodyForm, imageSize])

  const handleGeneratePart = useCallback(async () => {
    if (!gameId || !partForm.prompt.trim()) return
    setSubmittingJob(true)
    try {
      await trpcClient.modular.generatePart.mutate({
        gameId,
        name: partForm.name.trim() || partForm.prompt.trim().slice(0, 16),
        slot: partForm.slot,
        prompt: partForm.prompt.trim(),
        paletteNote: partForm.paletteNote.trim() || undefined,
        imageSize,
      })
      setPartForm((prev) => ({ ...prev, name: '' }))
    } catch (err) {
      toast.error('启动生成装备任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, partForm, imageSize])

  const handleExtractParts = useCallback(async () => {
    if (!gameId) return
    if (!partForm.extractCharacterId && !partForm.extractSourceUploadId) return
    setSubmittingJob(true)
    try {
      const prefix = partForm.name.trim()
      const slots = partForm.extractSlots.map((slot) => ({
        slot,
        ...(prefix ? { name: `${prefix}·${getModularPartSlotMeta(slot).shortLabel}` } : {}),
        ...(partForm.extractHint.trim() ? { extraHint: partForm.extractHint.trim() } : {}),
      }))
      await trpcClient.modular.extractParts.mutate({
        gameId,
        ...(partForm.extractSourceUploadId
          ? { sourceUploadId: partForm.extractSourceUploadId }
          : { characterId: partForm.extractCharacterId }),
        slots,
        extraHint: partForm.extractHint.trim() || undefined,
        imageSize,
      })
    } catch (err) {
      toast.error('启动提取装备任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, partForm, imageSize])

  const handleRetryExtractJob = useCallback(
    async (jobId: string) => {
      setRetryingExtract(true)
      try {
        await jobsState.retryJob(jobId)
        toast.info('已重新提交失败的装备提取槽位')
      } catch (err) {
        toast.error('重试失败槽位出错', { description: formatErrorMessage(err) })
      } finally {
        setRetryingExtract(false)
      }
    },
    [jobsState]
  )

  const handleCompose = useCallback(async () => {
    if (!gameId || !composeForm.baseBodyId) return
    const equippedMap = stripEmptyEquipped(composeForm.equippedPartIds)
    if (Object.keys(equippedMap).length === 0) return

    setSubmittingJob(true)
    try {
      const effectiveMode =
        composeForm.mode === 'swap_slot' && activeComposite?.imageUrl ? 'swap_slot' : 'full_dress'
      let maskUploadId: string | null = null
      if (
        effectiveMode === 'swap_slot' &&
        composeForm.swapMaskOpen &&
        swapMaskPayloadRef.current?.hasDrawing &&
        swapMaskPayloadRef.current.maskDataUrl
      ) {
        const blob = await dataUrlToBlob(swapMaskPayloadRef.current.maskDataUrl)
        const uploaded = await uploadFile(blob, gameId, {
          filename: 'swap_mask.png',
          contentType: 'image/png',
        })
        maskUploadId = uploaded.uploadId
      }

      await trpcClient.modular.compose.mutate({
        gameId,
        mode: effectiveMode,
        baseBodyId: composeForm.baseBodyId,
        equippedPartIds: equippedMap,
        ...(effectiveMode === 'swap_slot'
          ? {
              swapSlot: composeForm.swapSlot,
              sourceCompositeId: activeComposite?.id ?? undefined,
              maskUploadId,
            }
          : {}),
        faceHairNote: composeForm.faceHairNote.trim() || undefined,
        dressingNote: composeForm.dressingNote.trim() || undefined,
        imageSize,
      })
      setComposeStageView('fusion')
    } catch (err) {
      toast.error('启动融合定妆任务失败', { description: formatErrorMessage(err) })
    } finally {
      setSubmittingJob(false)
    }
  }, [gameId, composeForm, activeComposite, imageSize])

  // ---------------- Left Column: Context-Aware AssetList ----------------

  const assetListConfig = useMemo<{
    title: string
    createLabel: string
    selectedId: string | null
    items: AssetListItem[]
    onSelect: (id: string) => void
    onCreate: () => void
    onDelete: (id: string) => Promise<void>
    emptyText: string
  }>(() => {
    if (currentStep === 'bodies') {
      return {
        title: '标准素体',
        createLabel: '新建素体',
        selectedId: selectedBody?.id ?? null,
        items: bodies.map((b) => {
          const hs =
            typeof b.heightScale === 'number' && Number.isFinite(b.heightScale)
              ? b.heightScale
              : defaultScaleClassForBodyType(b.bodyType).heightScale
          const running = jobsState.runningJobsByAssetId[b.id]
          const refs = b.referencedBy ?? []
          return {
            id: b.id,
            name: b.name,
            subtitle: `${getModularBodyTypeMeta(b.bodyType).label} · ${hs.toFixed(2)}H`,
            thumbnailUrl: b.imageUrl ?? null,
            pixelatedThumbnail: isPixelStyle,
            badge: b.versions && b.versions.length > 1 ? `v${b.versions.length}` : undefined,
            updatedAt: b.updatedAt,
            runningJobsCount: running?.count,
            runningJobLabel: running?.label,
            deletable: refs.length === 0,
            deleteDisabledReason:
              refs.length > 0 ? `已被 ${refs.slice(0, 2).join('、')} 引用，受删除保护` : undefined,
          }
        }),
        onSelect: (id) => {
          setSelectedBodyId(id)
          setComposeForm((prev) => ({ ...prev, baseBodyId: id }))
        },
        onCreate: () => {
          setBodyForm(DEFAULT_BODY_FORM)
          setInspectorTab('params')
        },
        onDelete: handleDeleteBody,
        emptyText: '暂无标准素体，请在右侧生成或上传自绘素体。',
      }
    }

    if (currentStep === 'parts') {
      const visible =
        slotFilter === 'all' ? parts : parts.filter((p) => p.slot === slotFilter)
      return {
        title: '装备部件',
        createLabel: '新建装备',
        selectedId: selectedPart?.id ?? null,
        items: visible.map((p) => {
          const running = jobsState.runningJobsByAssetId[p.id]
          const refs = p.referencedBy ?? []
          const equipped = composeForm.equippedPartIds[p.slot] === p.id
          return {
            id: p.id,
            name: p.name,
            subtitle: getModularPartSlotMeta(p.slot).label,
            thumbnailUrl: p.imageUrl ?? null,
            pixelatedThumbnail: isPixelStyle,
            badge: equipped ? '试穿中' : getModularPartSlotMeta(p.slot).shortLabel,
            badgeVariant: equipped ? 'success' : 'secondary',
            updatedAt: p.updatedAt,
            runningJobsCount: running?.count,
            runningJobLabel: running?.label,
            deletable: refs.length === 0,
            deleteDisabledReason:
              refs.length > 0 ? `已被 ${refs.slice(0, 2).join('、')} 引用，受删除保护` : undefined,
          }
        }),
        onSelect: (id) => setSelectedPartId(id),
        onCreate: () => {
          setPartForm((prev) => ({ ...prev, name: '', prompt: '', sourceMode: 'create' }))
          setInspectorTab('params')
        },
        onDelete: handleDeletePart,
        emptyText: '暂无装备部件，请在右侧原创生成或从已有角色提取。',
      }
    }

    // Step 3: Compose Lookbook list
    return {
      title: '融合定妆',
      createLabel: '新组合',
      selectedId: activeComposite?.id ?? null,
      items: composites.map((c) => {
        const running = jobsState.runningJobsByAssetId[c.id]
        const refs = c.referencedBy ?? []
        return {
          id: c.id,
          name: c.name,
          subtitle: c.audit
            ? `融合 ${c.audit.fusionNaturalnessScore}分 · 还原 ${c.audit.partFidelityScore}分`
            : c.mode === 'swap_slot'
              ? '局部换件'
              : '全身融合',
          thumbnailUrl: c.imageUrl ?? null,
          pixelatedThumbnail: isPixelStyle,
          badge: c.linkedProjectId ? '已入角色' : c.audit?.passed ? '通过' : undefined,
          badgeVariant: c.linkedProjectId ? 'default' : c.audit?.passed ? 'success' : 'secondary',
          updatedAt: c.updatedAt,
          runningJobsCount: running?.count,
          runningJobLabel: running?.label,
          deletable: refs.length === 0,
          deleteDisabledReason:
            refs.length > 0 ? `已被 ${refs.slice(0, 2).join('、')} 引用，受删除保护` : undefined,
        }
      }),
      onSelect: (id) => {
        const found = composites.find((c) => c.id === id)
        if (!found) return
        setSelectedCompositeId(found.id)
        setComposeStageView('fusion')
        setComposeForm((prev) => ({
          ...prev,
          baseBodyId: found.recipe.baseBodyId || prev.baseBodyId,
          equippedPartIds: { ...(found.recipe.equippedPartIds || {}) },
          faceHairNote: found.recipe.faceHairNote ?? '',
          dressingNote: found.recipe.dressingNote ?? '',
        }))
      },
      onCreate: () => {
        setComposeStageView('fusion')
        setComposeForm((prev) => ({
          ...prev,
          mode: 'full_dress',
          swapMaskOpen: false,
          hasSwapMask: false,
        }))
        setInspectorTab('params')
      },
      onDelete: handleDeleteComposite,
      emptyText: '暂无融合定妆记录，请在右侧选择素体与装备后点击融合。',
    }
  }, [
    currentStep,
    bodies,
    parts,
    composites,
    slotFilter,
    selectedBody,
    selectedPart,
    activeComposite,
    composeForm.equippedPartIds,
    isPixelStyle,
    jobsState.runningJobsByAssetId,
    handleDeleteBody,
    handleDeletePart,
    handleDeleteComposite,
  ])

  // Active asset versions for InspectorTabs "版本" tab
  const activeVersionContext = useMemo<{
    subKind: 'body' | 'part' | 'composite'
    id: string | null
    entries: readonly VersionPanelEntry[]
    activeVersionId: string | null
  }>(() => {
    if (currentStep === 'bodies') {
      return {
        subKind: 'body',
        id: selectedBody?.id ?? null,
        entries: selectedBody?.versions ?? [],
        activeVersionId: selectedBody?.activeVersionId ?? null,
      }
    }
    if (currentStep === 'parts') {
      return {
        subKind: 'part',
        id: selectedPart?.id ?? null,
        entries: selectedPart?.versions ?? [],
        activeVersionId: selectedPart?.activeVersionId ?? null,
      }
    }
    return {
      subKind: 'composite',
      id: activeComposite?.id ?? null,
      entries: activeComposite?.versions ?? [],
      activeVersionId: activeComposite?.activeVersionId ?? null,
    }
  }, [currentStep, selectedBody, selectedPart, activeComposite])

  // ---------------- Step Gating Guard (strictly after all hooks) ----------------

  const currentResolved = resolvedSteps.find((s) => s.id === currentStep)
  if (
    gameId &&
    !overviewQuery.isLoading &&
    currentResolved?.state === 'locked'
  ) {
    const fallback = getFirstAccessibleStep(resolvedSteps)
    if (fallback && fallback.id !== currentStep) {
      return (
        <Navigate
          to={`/g/${encodeURIComponent(gameId)}/modular/${fallback.id}`}
          replace
        />
      )
    }
  }

  if (!gameId) {
    return (
      <main
        id="studio-main"
        className="mx-auto flex w-full max-w-[1560px] flex-1 items-center justify-center p-6"
      >
        <EmptyState
          title="请先选择或创建游戏项目"
          description="体模与装备资产按游戏项目物理隔离存放，并自动绑定项目风格包。"
          actionLabel="返回首页"
          onAction={() => navigate('/')}
        />
      </main>
    )
  }

  const apiUnconfigured = statusQuery.data !== undefined && !statusQuery.data.configured
  const isAnyModularJobRunning =
    Boolean(jobsState.bodyJob || jobsState.partJob || jobsState.extractJob || jobsState.composeJob)

  return (
    <WorkshopShell
      layoutId="pf-modular-workshop-v1"
      stepRailProps={{
        steps: resolvedSteps,
        currentStep,
        onSelectStep: handleSelectStep,
        leftSlot: (
          <span className="hidden items-center gap-1.5 rounded-md border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[11px] font-semibold text-violet-200 sm:inline-flex">
            <Shirt className="size-3" aria-hidden="true" />
            <span>体模与装扮</span>
          </span>
        ),
      }}
      assetList={
        <AssetList
          title={assetListConfig.title}
          items={assetListConfig.items}
          selectedId={assetListConfig.selectedId}
          onSelect={assetListConfig.onSelect}
          onCreate={assetListConfig.onCreate}
          createLabel={assetListConfig.createLabel}
          onDelete={assetListConfig.onDelete}
          loading={overviewQuery.isLoading}
          emptyText={assetListConfig.emptyText}
          headerExtra={
            currentStep === 'parts' ? (
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setSlotFilter('all')}
                  className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    slotFilter === 'all'
                      ? 'bg-violet-500/20 text-violet-100'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  全部
                </button>
                {MODULAR_PART_SLOT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSlotFilter(opt.id)}
                    className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      slotFilter === opt.id
                        ? 'bg-violet-500/20 text-violet-100'
                        : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                ))}
              </div>
            ) : undefined
          }
        />
      }
      inspector={
        <InspectorTabs
          value={inspectorTab}
          onValueChange={setInspectorTab}
          tabsMeta={{
            post: {
              label:
                currentStep === 'compose'
                  ? '纸娃娃'
                  : currentStep === 'parts'
                    ? '图标'
                    : '体型尺',
            },
            versions: {
              badge:
                activeVersionContext.entries.length > 0
                  ? activeVersionContext.entries.length
                  : undefined,
            },
          }}
          paramsContent={
            <ModularParamsTab
              currentStep={currentStep}
              imageSize={imageSize}
              onImageSizeChange={setImageSize}
              demoMode={apiUnconfigured}
              isPixelStyle={isPixelStyle}
              bodies={bodies}
              parts={parts}
              characters={characters}
              activeComposite={activeComposite}
              bodyForm={bodyForm}
              onBodyFormChange={(patch) => setBodyForm((prev) => ({ ...prev, ...patch }))}
              partForm={partForm}
              onPartFormChange={(patch) => setPartForm((prev) => ({ ...prev, ...patch }))}
              composeForm={composeForm}
              onComposeFormChange={(patch) => setComposeForm((prev) => ({ ...prev, ...patch }))}
              uploadingBody={uploadingBody}
              uploadingPart={uploadingPart}
              uploadingExtractSource={uploadingExtractSource}
              onUploadBody={(f) => handleUploadBodyImage(f, null)}
              onUploadPart={(f) => handleUploadPartImage(f, null)}
              onUploadExtractSource={handleUploadExtractSource}
              submittingJob={submittingJob}
              bodyJob={jobsState.bodyJob}
              partJob={jobsState.partJob}
              extractJob={jobsState.extractJob}
              composeJob={jobsState.composeJob}
              activeJobs={jobsState.activeJobs}
              onGenerateBody={handleGenerateBody}
              onGeneratePart={handleGeneratePart}
              onExtractParts={handleExtractParts}
              onCompose={handleCompose}
              onCancelJob={jobsState.cancelJob}
              onSelectStep={handleSelectStep}
            />
          }
          postContent={
            <ModularConfigTab
              currentStep={currentStep}
              selectedBody={selectedBody}
              bodies={bodies}
              parts={parts}
              isPixelStyle={isPixelStyle}
              iconRarity={iconRarity}
              onIconRarityChange={setIconRarity}
              silhouetteMode={silhouetteMode}
              onSilhouetteModeChange={setSilhouetteMode}
              paperDollRig={effectivePaperDollRig}
              savingPaperDoll={savingPaperDoll}
              onPaperDollRigChange={handlePaperDollRigChange}
              onOpenFullPaperDoll={() => {
                if (currentStep !== 'compose') handleSelectStep('compose')
                setComposeStageView('paper_doll')
              }}
              onUpdateBodyMeta={handleUpdateBodyMeta}
            />
          }
          versionsContent={
            <VersionPanel
              entries={activeVersionContext.entries}
              activeBySlot={
                activeVersionContext.activeVersionId
                  ? { image: activeVersionContext.activeVersionId }
                  : undefined
              }
              disabled={isAnyModularJobRunning || !activeVersionContext.id}
              onActivate={(entry) =>
                activeVersionContext.id
                  ? handleActivateVersion(activeVersionContext.subKind, activeVersionContext.id, entry.id)
                  : undefined
              }
              onToggleStar={(entry, starred) =>
                activeVersionContext.id
                  ? handleToggleStarVersion(
                      activeVersionContext.subKind,
                      activeVersionContext.id,
                      entry.id,
                      starred
                    )
                  : undefined
              }
              onDelete={(entry) =>
                activeVersionContext.id
                  ? handleDeleteVersion(activeVersionContext.subKind, activeVersionContext.id, entry.id)
                  : undefined
              }
              emptyText="选中一个素体、装备件或融合定妆后，它的全部历史版本、底色与星标保护状态都会显示在这里。"
            />
          }
          exportContent={
            <ModularExportTab
              currentStep={currentStep}
              selectedBody={selectedBody}
              selectedPart={selectedPart}
              activeComposite={activeComposite}
              bodies={bodies}
              parts={parts}
              paperDollRig={effectivePaperDollRig}
              iconRarity={iconRarity}
              isPixelStyle={isPixelStyle}
            />
          }
        />
      }
    >
      {apiUnconfigured && (
        <div className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          <span>
            尚未配置 Gemini API Key：您仍可浏览已有资产、检验 RPG 背包图标、上传自绘素体/装备并配置 PaperDoll 挂点；配置 Key 后可调用 AI 生成与融合。
          </span>
          <button
            type="button"
            onClick={openSettings}
            className="cursor-pointer rounded bg-amber-400 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-300"
          >
            配置 API Key
          </button>
        </div>
      )}

      {overviewQuery.isLoading ? (
        <div className="flex flex-1 items-center justify-center gap-2 py-20 text-xs text-slate-400">
          <Loader2 className="size-4 animate-spin text-violet-400" aria-hidden="true" />
          <span>正在加载体模与装备库…</span>
        </div>
      ) : currentStep === 'bodies' ? (
        <BodiesStep
          bodies={bodies}
          selectedBody={selectedBody}
          activeStylePack={activeStylePack}
          isPixelStyle={isPixelStyle}
          busy={isAnyModularJobRunning}
          uploading={uploadingBody}
          onSelectBody={(id) => {
            setSelectedBodyId(id)
            setComposeForm((prev) => ({ ...prev, baseBodyId: id }))
          }}
          onRenameBody={handleRenameBody}
          onDeleteBody={handleDeleteBody}
          onUploadBodyImage={handleUploadBodyImage}
          onPromoteStyleAnchor={
            overviewQuery.data?.styleAnchorAvailable ? handlePromoteStyleAnchor : undefined
          }
          onActivateVersion={(bodyId, versionId) =>
            handleActivateVersion('body', bodyId, versionId)
          }
          onToggleStarVersion={(bodyId, versionId, starred) =>
            handleToggleStarVersion('body', bodyId, versionId, starred)
          }
          onDeleteVersion={(bodyId, versionId) => handleDeleteVersion('body', bodyId, versionId)}
          onGoToCompose={(bodyId) => {
            setSelectedBodyId(bodyId)
            setComposeForm((prev) => ({ ...prev, baseBodyId: bodyId }))
            handleSelectStep('compose')
          }}
          onFocusCreateForm={() => setInspectorTab('params')}
        />
      ) : currentStep === 'parts' ? (
        <PartsStep
          parts={parts}
          selectedPart={selectedPart}
          slotFilter={slotFilter}
          onSlotFilterChange={setSlotFilter}
          equippedPartIds={composeForm.equippedPartIds}
          onToggleEquipPart={(part) => {
            setComposeForm((prev) => ({
              ...prev,
              equippedPartIds: {
                ...prev.equippedPartIds,
                [part.slot]: prev.equippedPartIds[part.slot] === part.id ? undefined : part.id,
              },
            }))
          }}
          isPixelStyle={isPixelStyle}
          iconFillRatio={worldMetrics.iconFillRatio}
          iconRarity={iconRarity}
          onIconRarityChange={setIconRarity}
          silhouetteMode={silhouetteMode}
          onSilhouetteModeChange={setSilhouetteMode}
          extractJob={jobsState.latestExtractJob}
          retryingExtract={retryingExtract}
          onRetryExtractJob={handleRetryExtractJob}
          onCancelJob={jobsState.cancelJob}
          busy={isAnyModularJobRunning}
          uploading={uploadingPart}
          onSelectPart={setSelectedPartId}
          onRenamePart={handleRenamePart}
          onDeletePart={handleDeletePart}
          onUploadPartImage={handleUploadPartImage}
          onActivateVersion={(partId, versionId) =>
            handleActivateVersion('part', partId, versionId)
          }
          onToggleStarVersion={(partId, versionId, starred) =>
            handleToggleStarVersion('part', partId, versionId, starred)
          }
          onDeleteVersion={(partId, versionId) => handleDeleteVersion('part', partId, versionId)}
          onGoToCompose={() => handleSelectStep('compose')}
          onFocusCreateForm={() => setInspectorTab('params')}
        />
      ) : (
        <ComposeStep
          bodies={bodies}
          parts={parts}
          composites={composites}
          characters={characters}
          selectedBody={composeSelectedBody}
          equippedPartIds={composeForm.equippedPartIds}
          activeComposite={activeComposite}
          composeMode={composeForm.mode}
          swapMaskOpen={composeForm.swapMaskOpen}
          onSwapMaskChange={(payload) => {
            swapMaskPayloadRef.current = payload
            setComposeForm((prev) => ({ ...prev, hasSwapMask: payload.hasDrawing }))
          }}
          onCloseSwapMask={() => setComposeForm((prev) => ({ ...prev, swapMaskOpen: false }))}
          stageView={composeStageView}
          onStageViewChange={setComposeStageView}
          paperDollRig={effectivePaperDollRig}
          savingPaperDoll={savingPaperDoll}
          onPaperDollRigChange={handlePaperDollRigChange}
          isPixelStyle={isPixelStyle}
          busy={isAnyModularJobRunning}
          onSelectComposite={(comp, opts) => {
            setSelectedCompositeId(comp.id)
            if (opts?.loadRecipe !== false) {
              setComposeForm((prev) => ({
                ...prev,
                baseBodyId: comp.recipe.baseBodyId || prev.baseBodyId,
                equippedPartIds: { ...(comp.recipe.equippedPartIds || {}) },
                faceHairNote: comp.recipe.faceHairNote ?? '',
                dressingNote: comp.recipe.dressingNote ?? '',
                ...(opts?.swapMode ? { mode: 'swap_slot' } : {}),
              }))
            }
          }}
          onRenameComposite={handleRenameComposite}
          onDeleteComposite={handleDeleteComposite}
          onActivateVersion={(compId, versionId) =>
            handleActivateVersion('composite', compId, versionId)
          }
          onToggleStarVersion={(compId, versionId, starred) =>
            handleToggleStarVersion('composite', compId, versionId, starred)
          }
          onDeleteVersion={(compId, versionId) =>
            handleDeleteVersion('composite', compId, versionId)
          }
          onSendToCharacterWorkshop={(comp) => {
            navigate(
              `/g/${encodeURIComponent(gameId)}/character/new?composite=${encodeURIComponent(comp.id)}`
            )
          }}
          onOpenLinkedCharacter={(charId) => {
            navigate(
              `/g/${encodeURIComponent(gameId)}/character/${encodeURIComponent(charId)}/master`
            )
          }}
        />
      )}
    </WorkshopShell>
  )
}
