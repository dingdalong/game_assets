import { useCallback, useMemo, useState } from 'react'
import {
  apiAuditPropIcon,
  apiAuditUiAsset,
  apiCreateScene,
  apiDecomposeSceneLayers,
  apiDeletePropIcon,
  apiDeletePropVariant,
  apiDeleteScene,
  apiDeleteSceneProp,
  apiDeleteUiAsset,
  apiExtractSceneProp,
  apiExtractScenePropsBatch,
  apiGeneratePropIcon,
  apiGeneratePropVariant,
  apiGenerateSceneMaster,
  apiGenerateSceneRelightMaps,
  apiGenerateSceneTile,
  apiGenerateSceneAutoTile,
  apiGenerateUiAsset,
  apiListProps,
  apiListScenes,
  apiListUiAssets,
  apiLoadScene,
  apiMendSceneTileSeam,
  apiPromoteScenePropToProp,
  apiRecomputeSceneAudit,
  apiRegenerateSceneLayer,
  apiSyncExportToDisk,
  apiUpdatePropIcon,
  apiUpdateScene,
  apiUpdateUiAsset,
} from '@/lib/api'
import type { NotifyInput } from '@/lib/notifications'
import type { PropStep, SceneStep, StudioModule, UiStep } from '@/components/HeaderBar'
import type {
  CharacterConfig,
  GeminiImageSize,
  ModelSettings,
  ModularEquipmentPart,
  NineSliceMargins,
  PropIconAsset,
  PropIconCategory,
  PropRarityTier,
  SceneAspectRatio,
  SceneAutoTileMode,
  SceneProject,
  SceneProjectSummary,
  SkillIconFraming,
  SyncExportConfig,
  SyncExportFilePayload,
  UiAsset,
  UiAssetCategory,
  UiOutputMode,
} from '@shared/types'

export function createDraftScene(
  name = '新建场景包',
  stylePackId: string | null = null
): SceneProject {
  const now = new Date().toISOString()
  return {
    version: 1,
    id: '',
    name,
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

export interface UseScenePropUiWorkshopsParams {
  config: CharacterConfig
  models: ModelSettings
  activeStylePackId: string | null
  modularParts: ModularEquipmentPart[]
  syncExportConfig: SyncExportConfig
  setActiveModule: (mod: StudioModule) => void
  setActiveSceneStep: (step: SceneStep) => void
  setErrorBanner: (msg: string | null) => void
  setBusy: (busy: boolean) => void
  setBusyLabel: (label: string) => void
  setSettingsOpen: (open: boolean) => void
  addCost: (delta: { imageCalls?: number; textCalls?: number; videoCalls?: number; estimatedUsd?: number }) => void
  notify: (input: NotifyInput) => void
}

export function useScenePropUiWorkshops({
  config,
  models,
  activeStylePackId,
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
}: UseScenePropUiWorkshopsParams) {
  const [scenes, setScenes] = useState<SceneProjectSummary[]>([])
  const [activeScene, setActiveScene] = useState<SceneProject>(() => createDraftScene())
  const [propAssets, setPropAssets] = useState<PropIconAsset[]>([])
  const [uiAssets, setUiAssets] = useState<UiAsset[]>([])

  /** Shared local engine disk-sync helper reused across Scene, Prop, UI, and Full-Game Bundle exports. */
  const syncFilesToEngineDir = useCallback(
    async (params: {
      files: SyncExportFilePayload[]
      subfolderSlug: string
      busyLabel: string
      noun: string
      warningDetail: string
    }) => {
      if (!syncExportConfig.targetDir.trim()) {
        setSettingsOpen(true)
        notify({
          level: 'warning',
          title: '请先配置本地游戏工程导出目录',
          detail: params.warningDetail,
        })
        return null
      }
      setBusy(true)
      setBusyLabel(params.busyLabel)
      try {
        const res = await apiSyncExportToDisk({
          targetDir: syncExportConfig.targetDir,
          createSubfolder: syncExportConfig.createSubfolder,
          subfolderSlug: params.subfolderSlug,
          files: params.files,
        })
        notify({
          level: 'success',
          title: `已同步 ${res.writtenFiles.length} 个${params.noun}文件到工程目录`,
          detail: res.outputDir,
        })
        return res
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: `同步导出${params.noun}失败`, detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [syncExportConfig, setSettingsOpen, notify, setBusy, setBusyLabel, setErrorBanner]
  )

  // --- Phase 3: Scene Workshop ---
  const refreshScenes = useCallback(async () => {
    try {
      const list = await apiListScenes()
      setScenes(list)
      return list
    } catch {
      return [] as SceneProjectSummary[]
    }
  }, [])

  const handleSelectScene = useCallback(
    async (id: string) => {
      try {
        const loaded = await apiLoadScene(id)
        setActiveScene(loaded)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
      }
    },
    [setErrorBanner]
  )

  const handleCreateNewScene = useCallback(() => {
    setActiveScene(createDraftScene(`关卡场景 ${scenes.length + 1}`, activeStylePackId || null))
    setActiveSceneStep('concept')
    setActiveModule('scene')
  }, [scenes.length, activeStylePackId, setActiveSceneStep, setActiveModule])

  const ensurePersistedScene = useCallback(
    async (draft: SceneProject): Promise<SceneProject> => {
      if (draft.id) {
        const saved = await apiUpdateScene(draft.id, {
          name: draft.name,
          stylePackId: draft.stylePackId,
          perspective: draft.perspective,
          aspectRatio: draft.aspectRatio,
          masterPrompt: draft.masterPrompt,
          tilePrompt: draft.tilePrompt,
          layers: draft.layers,
        })
        setActiveScene(saved)
        void refreshScenes()
        return saved
      }
      const created = await apiCreateScene({
        name: draft.name.trim() || `关卡场景 ${scenes.length + 1}`,
        stylePackId: draft.stylePackId,
        perspective: draft.perspective,
        aspectRatio: draft.aspectRatio,
        masterPrompt: draft.masterPrompt,
        tilePrompt: draft.tilePrompt,
      })
      setActiveScene(created)
      void refreshScenes()
      return created
    },
    [scenes.length, refreshScenes]
  )

  const handlePersistScene = useCallback(
    async (sceneToSave: SceneProject): Promise<SceneProject | null> => {
      try {
        return await ensurePersistedScene(sceneToSave)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        return null
      }
    },
    [ensurePersistedScene, setErrorBanner]
  )

  const handleDeleteScene = useCallback(
    async (id: string) => {
      try {
        await apiDeleteScene(id)
        const list = await refreshScenes()
        if (list.length > 0) {
          const next = await apiLoadScene(list[0].id)
          setActiveScene(next)
        } else {
          setActiveScene(createDraftScene('新建场景包', activeStylePackId || null))
        }
        notify({ level: 'info', title: '已删除场景包' })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
      }
    },
    [refreshScenes, activeStylePackId, notify, setErrorBanner]
  )

  const handleGenerateSceneMaster = useCallback(
    async (params: {
      prompt: string
      aspectRatio: SceneAspectRatio
      stylePackId: string | null
      imageSize: GeminiImageSize
    }) => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Nano Banana 3 正在生成同画风场景定调图…')
      const started = Date.now()
      try {
        const persisted = await ensurePersistedScene({
          ...activeScene,
          masterPrompt: params.prompt,
          aspectRatio: params.aspectRatio,
          stylePackId: params.stylePackId,
        })
        const res = await apiGenerateSceneMaster(persisted.id, {
          ...params,
          fallbackStyle: config.style,
        })
        setActiveScene(res.scene)
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        void refreshScenes()
        notify({
          level: 'success',
          title: `已生成场景定调图「${res.scene.name}」`,
          detail: '满意后点击「下一步：一键多图层拆解」即可拆成多层透明视差图。',
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '生成场景定调图失败', detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [
      activeScene,
      config.style,
      ensurePersistedScene,
      addCost,
      refreshScenes,
      notify,
      setErrorBanner,
      setBusy,
      setBusyLabel,
    ]
  )

  const handleGenerateSceneTile = useCallback(
    async (params: {
      prompt: string
      stylePackId: string | null
      imageSize: GeminiImageSize
      matchMasterScene: boolean
    }) => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Nano Banana 3 正在生成无缝拼接地砖…')
      const started = Date.now()
      try {
        const persisted = await ensurePersistedScene({
          ...activeScene,
          tilePrompt: params.prompt,
          stylePackId: params.stylePackId,
        })
        const res = await apiGenerateSceneTile(persisted.id, {
          ...params,
          fallbackStyle: config.style,
        })
        setActiveScene(res.scene)
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        void refreshScenes()
        const seamInfo = res.scene.tileSeamMetrics
          ? `接缝比 ${res.scene.tileSeamMetrics.overallScore.toFixed(2)}（${
              res.scene.tileSeamMetrics.passed ? '无缝通过' : '建议点一键半格修缝'
            }）。`
          : ''
        notify({
          level: 'success',
          title: `已生成无缝地砖「${res.scene.name}」`,
          detail: `${seamInfo}可在右侧 3×3 验收拼缝。`,
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '生成无缝地砖失败', detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [
      activeScene,
      config.style,
      ensurePersistedScene,
      addCost,
      refreshScenes,
      notify,
      setErrorBanner,
      setBusy,
      setBusyLabel,
    ]
  )

  const handleMendSceneTileSeam = useCallback(
    async (params?: { axis?: 'both' | 'x' | 'y'; imageSize?: GeminiImageSize }) => {
      if (!activeScene.id) return
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('正在执行半格偏移 + 中心十字修缝（外缘像素 100% 锁定）…')
      const started = Date.now()
      try {
        const res = await apiMendSceneTileSeam(activeScene.id, {
          axis: params?.axis || 'both',
          imageSize: params?.imageSize || models.imageSize,
        })
        setActiveScene(res.scene)
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        void refreshScenes()
        notify({
          level: 'success',
          title: `半格修缝完成「${res.scene.name}」`,
          detail: `接缝比 ${res.beforeMetrics.overallScore.toFixed(2)} → ${res.afterMetrics.overallScore.toFixed(2)}（原版已自动留档可撤回）`,
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '半格修缝失败', detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [
      activeScene.id,
      models.imageSize,
      addCost,
      refreshScenes,
      notify,
      setErrorBanner,
      setBusy,
      setBusyLabel,
    ]
  )

  const handleGenerateSceneAutoTile = useCallback(
    async (params: {
      mode: SceneAutoTileMode
      prompt: string
      stylePackId: string | null
      imageSize: GeminiImageSize
      matchMasterScene: boolean
    }) => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel(
        params.mode === 'platform_3tile'
          ? 'Nano Banana 3 正在生成 3 格横版平台并自动连通域对齐…'
          : 'Nano Banana 3 正在生成 3×3 透明岛屿自动砖套装…'
      )
      const started = Date.now()
      try {
        const persisted = await ensurePersistedScene({
          ...activeScene,
          stylePackId: params.stylePackId,
        })
        const res = await apiGenerateSceneAutoTile(persisted.id, {
          ...params,
          fallbackStyle: config.style,
        })
        setActiveScene(res.scene)
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        void refreshScenes()
        notify({
          level: 'success',
          title:
            params.mode === 'platform_3tile'
              ? `已生成 3 格横版平台「${res.scene.name}」`
              : `已生成 3×3 岛屿自动砖「${res.scene.name}」`,
          detail: '可在右侧免费交互试拼地图并导出 Godot 4 TileSet 片段。',
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '生成自动砖块套装失败', detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [
      activeScene,
      config.style,
      ensurePersistedScene,
      addCost,
      refreshScenes,
      notify,
      setErrorBanner,
      setBusy,
      setBusyLabel,
    ]
  )

  const handleDecomposeSceneLayers = useCallback(
    async (params: { layerCount: number | 'auto'; imageSize: GeminiImageSize }) => {
      if (!activeScene.id) return
      setErrorBanner(null)
      setBusy(true)
      const countText = params.layerCount === 'auto' ? '智能 3–5' : `${params.layerCount}`
      setBusyLabel(`先做互斥景深规划，再分批（≤3路）专抽 ${countText} 层原生透明 PNG…`)
      const started = Date.now()
      try {
        const res = await apiDecomposeSceneLayers(activeScene.id, {
          layerCount: params.layerCount,
          imageSize: params.imageSize,
          models,
        })
        setActiveScene(res.scene)
        addCost({
          imageCalls: res.layerCount,
          textCalls: res.abortedByQuota ? 1 : 2,
          estimatedUsd: res.estimatedCostUsd,
        })
        void refreshScenes()
        const missingCount = (res.failedLayers?.length || 0) + (res.skippedLayers?.length || 0)
        if (res.abortedByQuota || missingCount > 0) {
          const missedNames = [
            ...(res.failedLayers || []).map((f) => f.label),
            ...(res.skippedLayers || []).map((s) => s.label),
          ].join('、')
          notify({
            level: 'warning',
            title: `已保本保存 ${res.layerCount}/${res.plannedLayerCount} 层（${res.abortedByQuota ? '触发配额熔断已停发' : '部分层失败'}）`,
            detail: `${missedNames ? `待补齐：${missedNames}。` : ''}可在右侧图层栈直接点「补抽/单层重拆」，无需重画已成功图层。`,
            durationMs: Date.now() - started,
            costUsd: res.estimatedCostUsd,
          })
        } else {
          notify({
            level: res.audit && !res.audit.passed ? 'warning' : 'success',
            title: `互斥多图层拆解完成（共 ${res.layerCount} 层）`,
            detail:
              res.audit?.summary ||
              '可切换「原图 / 0偏移回叠 / 2.5D视差」验重影，有问题可单层重拆。',
            durationMs: Date.now() - started,
            costUsd: res.estimatedCostUsd,
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '多图层拆解失败', detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [activeScene.id, models, addCost, refreshScenes, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleRegenerateSceneLayer = useCallback(
    async (params: { layerId: string; userInstruction?: string; imageSize: GeminiImageSize }) => {
      if (!activeScene.id) return
      setErrorBanner(null)
      setBusy(true)
      const label =
        activeScene.layers.find((l) => l.id === params.layerId)?.label ||
        activeScene.decompositionPlan?.layers.find((l) => l.id === params.layerId)?.label ||
        params.layerId
      setBusyLabel(`Nano Banana 3 正在单层重拆「${label}」并刷新像素重叠体检…`)
      const started = Date.now()
      try {
        const res = await apiRegenerateSceneLayer(activeScene.id, params.layerId, {
          userInstruction: params.userInstruction,
          imageSize: params.imageSize,
        })
        setActiveScene(res.scene)
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        void refreshScenes()
        notify({
          level: res.audit && !res.audit.passed ? 'warning' : 'success',
          title: `单层重拆完成「${label}」`,
          detail: res.audit?.summary || '旧版已自动留档，并已重新计算像素重叠与 0 偏移回叠图。',
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: `单层重拆「${label}」失败`, detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [
      activeScene.id,
      activeScene.layers,
      activeScene.decompositionPlan,
      addCost,
      refreshScenes,
      notify,
      setErrorBanner,
      setBusy,
      setBusyLabel,
    ]
  )

  const handleRecomputeSceneAudit = useCallback(
    async (options?: { applyOpticalAnchoring?: boolean; runVisionAudit?: boolean }) => {
      if (!activeScene.id) return
      const runOptical = Boolean(options?.applyOpticalAnchoring)
      const runVision = Boolean(options?.runVisionAudit)
      try {
        const res = await apiRecomputeSceneAudit(activeScene.id, options)
        setActiveScene(res.scene)
        if (runVision) {
          addCost({ textCalls: 1, estimatedUsd: 0.001 })
        }
        notify({
          level: res.audit && !(res.audit.strictPass ?? res.audit.passed) ? 'warning' : 'success',
          title: runOptical
            ? '光学锚定与 5× 差异热力图已刷新 ($0)'
            : runVision
              ? '5× 热力图 AI 视觉质检已完成'
              : '本地像素重叠体检与热力图已刷新 ($0)',
          detail: res.audit?.summary,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
      }
    },
    [activeScene.id, addCost, notify, setErrorBanner]
  )

  const handleGenerateSceneRelightMaps = useCallback(
    async (params?: { imageSize?: GeminiImageSize }) => {
      if (!activeScene.id) return
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Nano Banana 3 正在并行生成法线 / 深度 / 金属度三通道并打包 2 张 PBR 贴图…')
      const started = Date.now()
      try {
        const res = await apiGenerateSceneRelightMaps(activeScene.id, params)
        setActiveScene(res.scene)
        addCost({ imageCalls: 3, estimatedUsd: res.estimatedCostUsd })
        void refreshScenes()
        notify({
          level: 'success',
          title: 'HD-2D 重光照贴图（法线 + 深度/金属）已生成',
          detail: '现在可在下方直接切换「暮光 / 烛火 / 月夜 + 提灯」体验真实 3D 光影，也可一键导出 Godot 4 / Unity 着色器。',
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '生成 HD-2D 重光照贴图失败', detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [activeScene.id, addCost, refreshScenes, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleExtractSceneProp = useCallback(
    async (params: {
      propName?: string
      propHint?: string
      imageSize: GeminiImageSize
      markupDataUrl?: string | null
      placementMode?: 'centered' | 'placed'
      removeFromBackdrop?: boolean
      updateSceneMaster?: boolean
    }) => {
      if (!activeScene.id) return
      const label = params.propName?.trim() || '圈选物件'
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel(
        params.removeFromBackdrop
          ? `Nano Banana 3 正在双出拆取「${label}」并补全背后场景…`
          : `Nano Banana 3 正在提取透明物件「${label}」…`
      )
      const started = Date.now()
      try {
        const res = await apiExtractSceneProp(activeScene.id, params)
        setActiveScene(res.scene)
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        void refreshScenes()
        notify({
          level: 'success',
          title: `已提取透明物件「${label}」`,
          detail:
            params.updateSceneMaster && res.cleanedSceneDataUrl
              ? '已同步将移除物件后的干净底图更新为主场景（原图已自动留档可撤回）。'
              : params.placementMode === 'placed'
                ? '已按原场景坐标原位对齐输出，可直接叠回空场景。'
                : undefined,
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '提取场景物件失败', detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [activeScene.id, addCost, refreshScenes, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleExtractScenePropsBatch = useCallback(
    async (params: {
      propNames?: string[]
      markupDataUrl?: string | null
      removeFromBackdrop?: boolean
      updateSceneMaster?: boolean
      imageSize?: GeminiImageSize
    }) => {
      if (!activeScene.id) return
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Nano Banana 3 正在同板批量拆件并自动连通域切图入库…')
      const started = Date.now()
      try {
        const res = await apiExtractScenePropsBatch(activeScene.id, params)
        setActiveScene(res.scene)
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        void refreshScenes()
        notify({
          level: 'success',
          title: `批量同板拆件完成（共切出 ${res.extractedCount} 件）`,
          detail:
            params.updateSceneMaster && res.cleanedSceneDataUrl
              ? '已将全部物件入库，并同步更新清空后的干净场景底图。'
              : '已自动通过连通域切图并全部存入下方物件库。',
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '批量同板拆件失败', detail: msg })
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [activeScene.id, addCost, refreshScenes, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleDeleteSceneProp = useCallback(
    async (propId: string) => {
      if (!activeScene.id) return
      try {
        const updated = await apiDeleteSceneProp(activeScene.id, propId)
        setActiveScene(updated)
        void refreshScenes()
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
      }
    },
    [activeScene.id, refreshScenes, setErrorBanner]
  )

  const handlePromoteSceneProp = useCallback(
    async (propId: string): Promise<PropIconAsset | null> => {
      if (!activeScene.id) return null
      setErrorBanner(null)
      try {
        const created = await apiPromoteScenePropToProp(activeScene.id, propId)
        setPropAssets((prev) => [created, ...prev.filter((p) => p.id !== created.id)])
        notify({
          level: 'success',
          title: `已将「${created.name}」转入道具与图标库`,
          detail: '现可在「道具与图标」工坊中生成状态变体、剪影盲测或单独打包导出。',
        })
        return created
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '转入道具库失败', detail: msg })
        return null
      }
    },
    [activeScene.id, notify, setErrorBanner]
  )

  const handleSyncExportScene = useCallback(
    async (files: SyncExportFilePayload[], subfolderSlug: string) => {
      await syncFilesToEngineDir({
        files,
        subfolderSlug,
        busyLabel: '正在同步场景资源包到本地游戏工程…',
        noun: '场景',
        warningDetail: '在设置弹窗中填入本地游戏工程绝对路径后，即可一键同步场景资源包。',
      })
    },
    [syncFilesToEngineDir]
  )

  // --- Phase 4: Prop & Icon Workshop ---
  const refreshProps = useCallback(async () => {
    try {
      const list = await apiListProps()
      setPropAssets(list)
      return list
    } catch {
      return [] as PropIconAsset[]
    }
  }, [])

  const handleGeneratePropIcon = useCallback(
    async (params: {
      name?: string
      category: PropIconCategory
      framing?: SkillIconFraming
      rarityHint?: PropRarityTier
      worldHeightRatio?: number
      frameCount?: number
      prompt: string
      paletteNote?: string
      stylePackId?: string | null
      seriesRefPropId?: string | null
      seriesRefPartId?: string | null
      imageSize: GeminiImageSize
    }): Promise<PropIconAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Nano Banana 3 正在生成同画风游戏道具/图标…')
      const started = Date.now()
      try {
        const res = await apiGeneratePropIcon({
          ...params,
          fallbackStyle: config.style,
          fallbackPerspective: config.perspective,
        })
        setPropAssets((prev) => [res.prop, ...prev.filter((p) => p.id !== res.prop.id)])
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        notify({
          level: 'success',
          title: `已生成道具/图标「${res.prop.name}」`,
          detail: '可直接生成交互状态变体，或进入第 2 步做纯黑剪影盲测与实景比例尺检验。',
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
        return res.prop
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '生成道具/图标失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [config.style, config.perspective, addCost, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleGeneratePropVariant = useCallback(
    async (
      id: string,
      params: { label?: string; variantPrompt: string; imageSize: GeminiImageSize }
    ): Promise<PropIconAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Nano Banana 3 正在生成像素对齐状态变体…')
      const started = Date.now()
      try {
        const res = await apiGeneratePropVariant(id, params)
        setPropAssets((prev) => prev.map((p) => (p.id === res.prop.id ? res.prop : p)))
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        notify({
          level: 'success',
          title: `已生成状态变体「${res.prop.name}」`,
          detail: '可在预览区与第 2 步实景检验中一键切换默认态与变体态。',
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
        return res.prop
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '生成状态变体失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [addCost, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleAuditPropIcon = useCallback(
    async (id: string): Promise<PropIconAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Gemini 4 正在执行 64px 剪影与小图可读性体检…')
      const started = Date.now()
      try {
        const res = await apiAuditPropIcon(id, { models })
        setPropAssets((prev) => prev.map((p) => (p.id === res.prop.id ? res.prop : p)))
        addCost({ textCalls: 1, estimatedUsd: res.estimatedCostUsd })
        notify({
          level: res.audit.passed ? 'success' : 'warning',
          title: `图标可读性体检完成（小图 ${res.audit.smallSizeReadabilityScore} 分）`,
          detail: res.audit.summary,
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
        return res.prop
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '图标可读性体检失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [models, addCost, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleUpdatePropIcon = useCallback(
    async (
      id: string,
      patch: Partial<Pick<PropIconAsset, 'name' | 'rarityHint' | 'worldHeightRatio'>>
    ): Promise<PropIconAsset | null> => {
      try {
        const updated = await apiUpdatePropIcon(id, patch)
        setPropAssets((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
        if (patch.worldHeightRatio !== undefined) {
          notify({
            level: 'success',
            title: `已保存「${updated.name}」实景比例尺 (${updated.worldHeightRatio?.toFixed(2)}H)`,
            detail: '将自动写入全游戏整包导出清单，引擎加载时可直接按此比例还原。',
          })
        }
        return updated
      } catch {
        return null
      }
    },
    [notify]
  )

  const handleDeletePropIcon = useCallback(
    async (id: string) => {
      try {
        await apiDeletePropIcon(id)
        setPropAssets((prev) => prev.filter((p) => p.id !== id))
        void refreshProps()
        notify({ level: 'info', title: '已删除道具/图标资产' })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
      }
    },
    [refreshProps, notify, setErrorBanner]
  )

  const handleDeletePropVariant = useCallback(
    async (id: string, variantId: string): Promise<PropIconAsset | null> => {
      try {
        const updated = await apiDeletePropVariant(id, variantId)
        setPropAssets((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
        return updated
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        return null
      }
    },
    [setErrorBanner]
  )

  const handleSyncExportProps = useCallback(
    async (files: SyncExportFilePayload[], subfolderSlug: string) => {
      await syncFilesToEngineDir({
        files,
        subfolderSlug,
        busyLabel: '正在同步道具与图标图集到本地游戏工程…',
        noun: '道具与图标',
        warningDetail: '在设置弹窗中填入本地游戏工程绝对路径后，即可一键同步道具与图标图集。',
      })
    },
    [syncFilesToEngineDir]
  )

  // --- Phase 5: UI Workshop ---
  const refreshUiAssets = useCallback(async () => {
    try {
      const list = await apiListUiAssets()
      setUiAssets(list)
      return list
    } catch {
      return [] as UiAsset[]
    }
  }, [])

  const handleGenerateUiAsset = useCallback(
    async (params: {
      name?: string
      category: UiAssetCategory
      outputMode: UiOutputMode
      prompt: string
      paletteNote?: string
      stylePackId?: string | null
      suiteRefAssetId?: string | null
      imageSize: GeminiImageSize
    }): Promise<UiAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel(
        params.outputMode === 'svg_layering'
          ? 'Nano Banana 3 正在生成矢量分层 UI (svg_layering，约 30–60 秒)…'
          : 'Nano Banana 3 正在生成 9-Slice 游戏 UI 组件…'
      )
      const started = Date.now()
      try {
        const res = await apiGenerateUiAsset({
          ...params,
          fallbackStyle: config.style,
        })
        setUiAssets((prev) => [res.asset, ...prev.filter((a) => a.id !== res.asset.id)])
        addCost({ imageCalls: 1, estimatedUsd: res.estimatedCostUsd })
        notify({
          level: 'success',
          title: `已生成 UI 组件「${res.asset.name}」`,
          detail: res.asset.svgUrl
            ? '已同步产出可编辑矢量 .SVG 与预览图，可调整 9-Slice 切线后进入实景 HUD 验收。'
            : '可微调 9-Slice 切线并进入第 2 步叠进实景画面试玩验收。',
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
        return res.asset
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: '生成 UI 组件失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [config.style, addCost, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleAuditUiAsset = useCallback(
    async (id: string): Promise<UiAsset | null> => {
      setErrorBanner(null)
      setBusy(true)
      setBusyLabel('Gemini 4 正在执行 UI 正视平面、承字对比与九宫格体检…')
      const started = Date.now()
      try {
        const res = await apiAuditUiAsset(id, { models })
        setUiAssets((prev) => prev.map((a) => (a.id === res.asset.id ? res.asset : a)))
        addCost({ textCalls: 1, estimatedUsd: res.estimatedCostUsd })
        notify({
          level: res.audit.passed ? 'success' : 'warning',
          title: `UI 体检完成（九宫格 ${res.audit.nineSliceReadinessScore} 分 · 承字 ${res.audit.textContrastScore} 分）`,
          detail: res.audit.summary,
          durationMs: Date.now() - started,
          costUsd: res.estimatedCostUsd,
        })
        return res.asset
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        notify({ level: 'error', title: 'UI 体检失败', detail: msg })
        return null
      } finally {
        setBusy(false)
        setBusyLabel('')
      }
    },
    [models, addCost, notify, setErrorBanner, setBusy, setBusyLabel]
  )

  const handleUpdateUiAsset = useCallback(
    async (
      id: string,
      patch: Partial<Pick<UiAsset, 'name'>> & { sliceMargins?: Partial<NineSliceMargins> }
    ): Promise<UiAsset | null> => {
      try {
        const updated = await apiUpdateUiAsset(id, patch)
        setUiAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
        notify({ level: 'info', title: `已保存「${updated.name}」的 9-Slice 切线参数` })
        return updated
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
        return null
      }
    },
    [notify, setErrorBanner]
  )

  const handleDeleteUiAsset = useCallback(
    async (id: string) => {
      try {
        await apiDeleteUiAsset(id)
        setUiAssets((prev) => prev.filter((a) => a.id !== id))
        notify({ level: 'info', title: '已删除 UI 组件' })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setErrorBanner(msg)
      }
    },
    [notify, setErrorBanner]
  )

  const handleSyncExportUi = useCallback(
    async (files: SyncExportFilePayload[], subfolderSlug: string) => {
      await syncFilesToEngineDir({
        files,
        subfolderSlug,
        busyLabel: '正在同步 UI 九宫格主题包到本地游戏工程…',
        noun: 'UI 主题',
        warningDetail: '在设置弹窗中填入本地游戏工程绝对路径后，即可一键同步 Godot/Unity UI 主题包。',
      })
    },
    [syncFilesToEngineDir]
  )

  const completedUiSteps: Record<UiStep, boolean> = useMemo(
    () => ({
      create: uiAssets.length > 0,
      preview: uiAssets.length > 0,
      export: uiAssets.length > 0,
    }),
    [uiAssets.length]
  )

  const completedPropSteps: Record<PropStep, boolean> = useMemo(
    () => ({
      create: propAssets.length > 0,
      inspect: propAssets.length > 0 || modularParts.length > 0,
      export: propAssets.length > 0 || modularParts.length > 0,
    }),
    [propAssets.length, modularParts.length]
  )

  const completedSceneSteps: Record<SceneStep, boolean> = useMemo(
    () => ({
      concept: Boolean(activeScene.masterUrl || activeScene.tileUrl),
      decompose: activeScene.layers.length > 0 || activeScene.props.length > 0,
      playtest: Boolean(activeScene.layers.length > 0 || activeScene.tileUrl),
    }),
    [activeScene.masterUrl, activeScene.tileUrl, activeScene.layers.length, activeScene.props.length]
  )

  const customSceneTiles = useMemo(
    () =>
      scenes
        .filter((s) => Boolean(s.tileUrl))
        .map((s) => ({ id: s.id, name: s.name, tileUrl: s.tileUrl! })),
    [scenes]
  )

  return {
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
  }
}
