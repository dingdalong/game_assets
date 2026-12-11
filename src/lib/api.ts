import { trpcClient } from '@/app/trpc'
import type {
  AssetManageAction,
  AssetManageResult,
  AssetUpscaleResult,
  AssetUpscaleTargetSize,
  BundleInventoryResponse,
  CrossAssetStyleAudit,
  GameProject,
  GameProjectSummary,
  GeminiImageSize,
  ModelSettings,
  ModularBaseBody,
  ModularBodyType,
  ModularComposeMode,
  ModularComposeResult,
  ModularCompositeRecord,
  ModularEquipmentPart,
  ModularPartSlot,
  NineSliceMargins,
  PerspectiveMode,
  PropIconAsset,
  PropIconCategory,
  PropIconReadabilityAudit,
  PropRarityTier,
  SceneAspectRatio,
  SceneAutoTileMode,
  SceneDecomposeResult,
  SceneLayerAsset,
  SceneProject,
  SceneProjectSummary,
  SceneReadabilityAudit,
  SeamlessTileSeamMetrics,
  SkillIconFraming,
  StudioStatusResponse,
  StudioWorkspaceConfig,
  StyleArtRoute,
  StyleBenchmarkMode,
  StyleBenchmarkResult,
  StyleBenchmarkSlot,
  StyleBible,
  StyleCapabilities,
  StyleExtractResult,
  StyleFusionSpec,
  StylePack,
  StylePackOverrides,
  StylePackStatus,
  StylePackSummary,
  StyleTechSpecs,
  SyncExportFilePayload,
  SyncExportResult,
  UiAsset,
  UiAssetCategory,
  UiAssetReadabilityAudit,
  UiOutputMode,
  UpscalableAssetKind,
} from '@shared/types'

let activeApiGameId: string | null = null

export function setActiveApiGameId(gameId: string | null): void {
  activeApiGameId = gameId && gameId.trim() ? gameId.trim() : null
}

export function getActiveApiGameId(): string | null {
  return activeApiGameId
}

async function requestJson<T>(url: string, method: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {}
  if (activeApiGameId) {
    headers['X-Game-Id'] = activeApiGameId
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const resp = await fetch(url, {
    method,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = (await resp.json().catch(() => ({}))) as { error?: string } & T
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`)
  }
  return data
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>(url, 'POST', body)
}

export async function fetchStudioStatus(): Promise<StudioStatusResponse> {
  return trpcClient.system.status.query()
}

export async function saveStudioSettings(params: {
  apiKey?: string
  proxyUrl?: string
  models?: Partial<ModelSettings>
}): Promise<StudioStatusResponse> {
  return trpcClient.system.saveSettings.mutate(params)
}


// --- Studio Workspace Config & Folder-Based Character Asset Persistence ---

export async function fetchStudioWorkspaceConfig(): Promise<StudioWorkspaceConfig> {
  return trpcClient.system.getStudioConfig.query()
}

export async function saveStudioWorkspaceConfig(
  patch: Partial<StudioWorkspaceConfig>
): Promise<StudioWorkspaceConfig> {
  return trpcClient.system.updateStudioConfig.mutate(patch)
}


export async function apiSyncExportToDisk(params: {
  projectId?: string | null
  targetDir: string
  createSubfolder: boolean
  subfolderSlug: string
  files: SyncExportFilePayload[]
}): Promise<SyncExportResult> {
  return postJson<SyncExportResult>('/api/sync-export', params)
}

// --- Top-Level Game Project Container APIs (`games/<gameId>/`) ---

export async function apiListGames(): Promise<GameProjectSummary[]> {
  return trpcClient.games.list.query()
}

export async function apiLoadGame(id: string): Promise<GameProject> {
  const data = await trpcClient.games.get.query({ id })
  return data.game
}

export async function apiUpdateGame(
  id: string,
  patch: Partial<
    Pick<
      GameProject,
      | 'name'
      | 'description'
      | 'lastOpenedCharacterId'
      | 'lastOpenedSceneId'
      | 'colorGrade'
      | 'paperDollRig'
      | 'uiHudBinding'
      | 'lastBundleAudit'
    >
  >
): Promise<GameProject> {
  const data = await trpcClient.games.update.mutate({ id, ...patch })
  return data.game
}

// --- Game-Wide Art Style Pack APIs ---
export async function apiListStylePacks(): Promise<StylePackSummary[]> {
  return trpcClient.stylePacks.list.query()
}

export async function apiLoadStylePack(id: string): Promise<StylePack> {
  return trpcClient.stylePacks.get.query({ id })
}

export async function apiCreateStylePack(params: {
  id?: string
  name: string
  status?: StylePackStatus
  fusion?: StyleFusionSpec
  techSpecs?: StyleTechSpecs
  bible?: StyleBible
  capabilities?: Partial<StyleCapabilities>
  sourceSummary?: string
}): Promise<StylePack> {
  const data = await postJson<{ pack: StylePack }>('/api/style-packs', params)
  return data.pack
}

export async function apiUpdateStylePack(
  id: string,
  patch: Partial<{
    name: string
    status: StylePackStatus
    fusion: StyleFusionSpec
    techSpecs: StyleTechSpecs
    bible: StyleBible
    capabilities: Partial<StyleCapabilities>
    overrides: StylePackOverrides
    sourceSummary: string
  }>
): Promise<StylePack> {
  const data = await requestJson<{ pack: StylePack }>(
    `/api/style-packs/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.pack
}

export async function apiDeriveStylePack(
  parentId: string,
  params?: { name?: string; overrides?: StylePackOverrides }
): Promise<StylePack> {
  const data = await postJson<{ pack: StylePack }>(
    `/api/style-packs/${encodeURIComponent(parentId)}/derive`,
    params || {}
  )
  return data.pack
}

export async function apiCloneStylePack(
  sourceId: string,
  params?: { name?: string }
): Promise<StylePack> {
  const data = await postJson<{ pack: StylePack }>(
    `/api/style-packs/${encodeURIComponent(sourceId)}/clone`,
    params || {}
  )
  return data.pack
}

export async function apiDetachStylePack(id: string): Promise<StylePack> {
  const data = await postJson<{ pack: StylePack }>(
    `/api/style-packs/${encodeURIComponent(id)}/detach`,
    {}
  )
  return data.pack
}

export async function apiDeleteStylePack(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/style-packs/${encodeURIComponent(id)}`, 'DELETE')
}

export async function apiExtractStyle(params: {
  referenceImages?: string[]
  projectId?: string
  fusionNote?: string
  preferredArtRoute?: StyleArtRoute
  models?: Partial<ModelSettings>
}): Promise<StyleExtractResult> {
  return postJson<StyleExtractResult>('/api/style/extract', params)
}

export async function apiRefineStylePack(
  id: string,
  params: { instruction: string; models?: Partial<ModelSettings> }
): Promise<{ pack: StylePack; estimatedCostUsd: number }> {
  return postJson<{ pack: StylePack; estimatedCostUsd: number }>(
    `/api/style-packs/${encodeURIComponent(id)}/refine`,
    params
  )
}

export async function apiRunStyleBenchmark(
  id: string,
  params: {
    mode: StyleBenchmarkMode
    customPrompts?: Partial<Record<StyleBenchmarkSlot, string>>
    sourceRefDataUrl?: string | null
    reuseExistingNeutral?: boolean
    models?: Partial<ModelSettings>
  }
): Promise<StyleBenchmarkResult> {
  return postJson<StyleBenchmarkResult>(
    `/api/style-packs/${encodeURIComponent(id)}/benchmark`,
    params
  )
}

// --- Phase 2: Modular Character Workshop APIs (Base Bodies, Equipment Parts & Icons, AI Fusion) ---

export async function apiListModularBodies(stylePackId?: string): Promise<ModularBaseBody[]> {
  const qs = stylePackId ? `?stylePackId=${encodeURIComponent(stylePackId)}` : ''
  const data = await requestJson<{ bodies: ModularBaseBody[] }>(`/api/modular/bodies${qs}`, 'GET')
  return data.bodies
}

export async function apiGenerateModularBody(params: {
  name?: string
  bodyType: ModularBodyType
  scaleClass?: ModularBaseBody['scaleClass']
  heightScale?: number
  prompt?: string
  skinTone?: string
  hairStyle?: string
  stylePackId?: string | null
  imageSize?: GeminiImageSize
}): Promise<{ body: ModularBaseBody; estimatedCostUsd: number }> {
  return postJson<{ body: ModularBaseBody; estimatedCostUsd: number }>(
    '/api/modular/bodies/generate',
    params
  )
}

export async function apiPromoteStyleAnchorToBody(params: {
  stylePackId: string
  name?: string
  bodyType?: ModularBodyType
}): Promise<{ body: ModularBaseBody; estimatedCostUsd: number }> {
  return postJson<{ body: ModularBaseBody; estimatedCostUsd: number }>(
    '/api/modular/bodies/from-style-anchor',
    params
  )
}

export async function apiUpdateModularBody(
  id: string,
  patch: Partial<
    Pick<
      ModularBaseBody,
      'name' | 'stylePackId' | 'bodyType' | 'scaleClass' | 'heightScale' | 'prompt' | 'skinTone' | 'hairStyle'
    >
  >
): Promise<ModularBaseBody> {
  const data = await requestJson<{ body: ModularBaseBody }>(
    `/api/modular/bodies/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.body
}

export async function apiDeleteModularBody(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/modular/bodies/${encodeURIComponent(id)}`, 'DELETE')
}

export async function apiListModularParts(filter?: {
  stylePackId?: string
  slot?: ModularPartSlot
}): Promise<ModularEquipmentPart[]> {
  const sp = new URLSearchParams()
  if (filter?.stylePackId) sp.set('stylePackId', filter.stylePackId)
  if (filter?.slot) sp.set('slot', filter.slot)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  const data = await requestJson<{ parts: ModularEquipmentPart[] }>(`/api/modular/parts${qs}`, 'GET')
  return data.parts
}

export async function apiGenerateModularPart(params: {
  name?: string
  slot: ModularPartSlot
  prompt: string
  paletteNote?: string
  stylePackId?: string | null
  imageSize?: GeminiImageSize
}): Promise<{ part: ModularEquipmentPart; estimatedCostUsd: number }> {
  return postJson<{ part: ModularEquipmentPart; estimatedCostUsd: number }>(
    '/api/modular/parts/generate',
    params
  )
}

export async function apiExtractModularPart(params: {
  name?: string
  slot: ModularPartSlot
  projectId?: string
  sourceImageDataUrl?: string
  extraHint?: string
  stylePackId?: string | null
  imageSize?: GeminiImageSize
}): Promise<{ part: ModularEquipmentPart; estimatedCostUsd: number }> {
  return postJson<{ part: ModularEquipmentPart; estimatedCostUsd: number }>(
    '/api/modular/parts/extract',
    params
  )
}

export async function apiUpdateModularPart(
  id: string,
  patch: Partial<Pick<ModularEquipmentPart, 'name' | 'slot' | 'stylePackId' | 'prompt' | 'paletteNote'>>
): Promise<ModularEquipmentPart> {
  const data = await requestJson<{ part: ModularEquipmentPart }>(
    `/api/modular/parts/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.part
}

export async function apiDeleteModularPart(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/modular/parts/${encodeURIComponent(id)}`, 'DELETE')
}

export async function apiComposeModularCharacter(params: {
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
  models?: Partial<ModelSettings>
}): Promise<ModularComposeResult> {
  return postJson<ModularComposeResult>('/api/modular/compose', params)
}

export async function apiListModularComposites(
  stylePackId?: string
): Promise<ModularCompositeRecord[]> {
  const qs = stylePackId ? `?stylePackId=${encodeURIComponent(stylePackId)}` : ''
  const data = await requestJson<{ composites: ModularCompositeRecord[] }>(
    `/api/modular/composites${qs}`,
    'GET'
  )
  return data.composites
}

export async function apiUpdateModularComposite(
  id: string,
  patch: Partial<Pick<ModularCompositeRecord, 'name' | 'stylePackId' | 'linkedProjectId'>>
): Promise<ModularCompositeRecord> {
  const data = await requestJson<{ composite: ModularCompositeRecord }>(
    `/api/modular/composites/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.composite
}

export async function apiDeleteModularComposite(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/modular/composites/${encodeURIComponent(id)}`, 'DELETE')
}

// --- Phase 3: Scene Workshop APIs (Master Scene -> Native Layer Decomposition + Seamless Tiles + Props) ---

export async function apiListScenes(): Promise<SceneProjectSummary[]> {
  const data = await requestJson<{ scenes: SceneProjectSummary[] }>('/api/scenes', 'GET')
  return data.scenes
}

export async function apiLoadScene(id: string): Promise<SceneProject> {
  const data = await requestJson<{ scene: SceneProject }>(
    `/api/scenes/${encodeURIComponent(id)}`,
    'GET'
  )
  return data.scene
}

export async function apiCreateScene(params: {
  id?: string
  name: string
  stylePackId?: string | null
  perspective?: PerspectiveMode
  aspectRatio?: SceneAspectRatio
  masterPrompt?: string
  tilePrompt?: string
}): Promise<SceneProject> {
  const data = await postJson<{ scene: SceneProject }>('/api/scenes', params)
  return data.scene
}

export async function apiUpdateScene(
  id: string,
  patch: Partial<{
    name: string
    stylePackId: string | null
    perspective: PerspectiveMode
    aspectRatio: SceneAspectRatio
    masterPrompt: string
    tilePrompt: string
    layers: SceneLayerAsset[]
  }>
): Promise<SceneProject> {
  const data = await requestJson<{ scene: SceneProject }>(
    `/api/scenes/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.scene
}

export async function apiDeleteScene(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/scenes/${encodeURIComponent(id)}`, 'DELETE')
}

export async function apiGenerateSceneMaster(
  id: string,
  params: {
    prompt?: string
    aspectRatio?: SceneAspectRatio
    stylePackId?: string | null
    imageSize?: GeminiImageSize
  }
): Promise<{ scene: SceneProject; estimatedCostUsd: number }> {
  return postJson<{ scene: SceneProject; estimatedCostUsd: number }>(
    `/api/scenes/${encodeURIComponent(id)}/generate-master`,
    params
  )
}

export async function apiGenerateSceneTile(
  id: string,
  params: {
    prompt?: string
    stylePackId?: string | null
    imageSize?: GeminiImageSize
    matchMasterScene?: boolean
  }
): Promise<{
  scene: SceneProject
  tileSeamMetrics?: SeamlessTileSeamMetrics
  estimatedCostUsd: number
}> {
  return postJson<{
    scene: SceneProject
    tileSeamMetrics?: SeamlessTileSeamMetrics
    estimatedCostUsd: number
  }>(`/api/scenes/${encodeURIComponent(id)}/generate-tile`, params)
}

export async function apiMendSceneTileSeam(
  id: string,
  params?: {
    axis?: 'both' | 'x' | 'y'
    imageSize?: GeminiImageSize
  }
): Promise<{
  scene: SceneProject
  beforeMetrics: SeamlessTileSeamMetrics
  afterMetrics: SeamlessTileSeamMetrics
  estimatedCostUsd: number
}> {
  return postJson<{
    scene: SceneProject
    beforeMetrics: SeamlessTileSeamMetrics
    afterMetrics: SeamlessTileSeamMetrics
    estimatedCostUsd: number
  }>(`/api/scenes/${encodeURIComponent(id)}/mend-tile-seam`, params || {})
}

export async function apiGenerateSceneAutoTile(
  id: string,
  params: {
    mode: SceneAutoTileMode
    prompt?: string
    stylePackId?: string | null
    imageSize?: GeminiImageSize
    matchMasterScene?: boolean
  }
): Promise<{
  scene: SceneProject
  aligned?: boolean
  estimatedCostUsd: number
}> {
  return postJson<{
    scene: SceneProject
    aligned?: boolean
    estimatedCostUsd: number
  }>(`/api/scenes/${encodeURIComponent(id)}/generate-auto-tile`, params)
}

export async function apiDecomposeSceneLayers(
  id: string,
  params: {
    layerCount?: number | 'auto'
    imageSize?: GeminiImageSize
    models?: Partial<ModelSettings>
  }
): Promise<SceneDecomposeResult> {
  return postJson<SceneDecomposeResult>(
    `/api/scenes/${encodeURIComponent(id)}/decompose`,
    params
  )
}

export async function apiRegenerateSceneLayer(
  id: string,
  layerId: string,
  params: {
    userInstruction?: string
    imageSize?: GeminiImageSize
  }
): Promise<{
  scene: SceneProject
  layerId: string
  audit: SceneReadabilityAudit | null
  estimatedCostUsd: number
}> {
  return postJson(
    `/api/scenes/${encodeURIComponent(id)}/layers/${encodeURIComponent(layerId)}/regenerate`,
    params
  )
}

export async function apiRecomputeSceneAudit(
  id: string,
  options?: { applyOpticalAnchoring?: boolean; runVisionAudit?: boolean }
): Promise<{ scene: SceneProject; audit: SceneReadabilityAudit | null }> {
  return postJson(`/api/scenes/${encodeURIComponent(id)}/recompute-audit`, options || {})
}

export async function apiGenerateSceneRelightMaps(
  id: string,
  params?: { imageSize?: GeminiImageSize }
): Promise<{ scene: SceneProject; estimatedCostUsd: number }> {
  return postJson<{ scene: SceneProject; estimatedCostUsd: number }>(
    `/api/scenes/${encodeURIComponent(id)}/generate-relight-maps`,
    params || {}
  )
}

export async function apiExtractSceneProp(
  id: string,
  params: {
    propName?: string
    propHint?: string
    imageSize?: GeminiImageSize
    markupDataUrl?: string | null
    placementMode?: 'centered' | 'placed'
    removeFromBackdrop?: boolean
    updateSceneMaster?: boolean
  }
): Promise<{
  scene: SceneProject
  cleanedSceneDataUrl?: string
  estimatedCostUsd: number
}> {
  return postJson<{
    scene: SceneProject
    cleanedSceneDataUrl?: string
    estimatedCostUsd: number
  }>(`/api/scenes/${encodeURIComponent(id)}/extract-prop`, params)
}

export async function apiExtractScenePropsBatch(
  id: string,
  params: {
    propNames?: string[]
    markupDataUrl?: string | null
    removeFromBackdrop?: boolean
    updateSceneMaster?: boolean
    imageSize?: GeminiImageSize
  }
): Promise<{
  scene: SceneProject
  extractedCount: number
  cleanedSceneDataUrl?: string
  estimatedCostUsd: number
}> {
  return postJson<{
    scene: SceneProject
    extractedCount: number
    cleanedSceneDataUrl?: string
    estimatedCostUsd: number
  }>(`/api/scenes/${encodeURIComponent(id)}/extract-props-batch`, params)
}

export async function apiDeleteSceneProp(id: string, propId: string): Promise<SceneProject> {
  const data = await requestJson<{ scene: SceneProject }>(
    `/api/scenes/${encodeURIComponent(id)}/props/${encodeURIComponent(propId)}`,
    'DELETE'
  )
  return data.scene
}

export async function apiPromoteScenePropToProp(
  sceneId: string,
  propId: string
): Promise<PropIconAsset> {
  const data = await postJson<{ prop: PropIconAsset }>(
    `/api/scenes/${encodeURIComponent(sceneId)}/props/${encodeURIComponent(propId)}/promote-to-prop`,
    {}
  )
  return data.prop
}

// --- Phase 4: Prop & Icon Workshop APIs (World Pickups / Inventory Icons / Skill Icons) ---

export async function apiListProps(filter?: {
  stylePackId?: string
  category?: PropIconCategory
}): Promise<PropIconAsset[]> {
  const sp = new URLSearchParams()
  if (filter?.stylePackId) sp.set('stylePackId', filter.stylePackId)
  if (filter?.category) sp.set('category', filter.category)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  const data = await requestJson<{ props: PropIconAsset[] }>(`/api/props${qs}`, 'GET')
  return data.props
}

export async function apiGeneratePropIcon(params: {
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
  imageSize?: GeminiImageSize
}): Promise<{ prop: PropIconAsset; estimatedCostUsd: number }> {
  return postJson<{ prop: PropIconAsset; estimatedCostUsd: number }>('/api/props/generate', params)
}

export async function apiGeneratePropVariant(
  id: string,
  params: { label?: string; variantPrompt: string; imageSize?: GeminiImageSize }
): Promise<{ prop: PropIconAsset; estimatedCostUsd: number }> {
  return postJson<{ prop: PropIconAsset; estimatedCostUsd: number }>(
    `/api/props/${encodeURIComponent(id)}/variant`,
    params
  )
}

export async function apiAuditPropIcon(
  id: string,
  params?: { models?: Partial<ModelSettings> }
): Promise<{ prop: PropIconAsset; audit: PropIconReadabilityAudit; estimatedCostUsd: number }> {
  return postJson<{ prop: PropIconAsset; audit: PropIconReadabilityAudit; estimatedCostUsd: number }>(
    `/api/props/${encodeURIComponent(id)}/audit`,
    params || {}
  )
}

export async function apiUpdatePropIcon(
  id: string,
  patch: Partial<Pick<PropIconAsset, 'name' | 'rarityHint' | 'stylePackId' | 'worldHeightRatio'>>
): Promise<PropIconAsset> {
  const data = await requestJson<{ prop: PropIconAsset }>(
    `/api/props/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.prop
}

export async function apiDeletePropIcon(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/props/${encodeURIComponent(id)}`, 'DELETE')
}

export async function apiDeletePropVariant(id: string, variantId: string): Promise<PropIconAsset> {
  const data = await requestJson<{ prop: PropIconAsset }>(
    `/api/props/${encodeURIComponent(id)}/variants/${encodeURIComponent(variantId)}`,
    'DELETE'
  )
  return data.prop
}

// --- Phase 5: UI Workshop APIs (9-Slice Panels / Buttons / Bars / Slots + SVG Layering) ---

export async function apiListUiAssets(filter?: {
  stylePackId?: string
  category?: UiAssetCategory
}): Promise<UiAsset[]> {
  const sp = new URLSearchParams()
  if (filter?.stylePackId) sp.set('stylePackId', filter.stylePackId)
  if (filter?.category) sp.set('category', filter.category)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  const data = await requestJson<{ assets: UiAsset[] }>(`/api/ui-assets${qs}`, 'GET')
  return data.assets
}

export async function apiGenerateUiAsset(params: {
  name?: string
  category: UiAssetCategory
  outputMode?: UiOutputMode
  prompt: string
  paletteNote?: string
  stylePackId?: string | null
  suiteRefAssetId?: string | null
  imageSize?: GeminiImageSize
}): Promise<{ asset: UiAsset; estimatedCostUsd: number }> {
  return postJson<{ asset: UiAsset; estimatedCostUsd: number }>('/api/ui-assets/generate', params)
}

export async function apiAuditUiAsset(
  id: string,
  params?: { models?: Partial<ModelSettings> }
): Promise<{ asset: UiAsset; audit: UiAssetReadabilityAudit; estimatedCostUsd: number }> {
  return postJson<{ asset: UiAsset; audit: UiAssetReadabilityAudit; estimatedCostUsd: number }>(
    `/api/ui-assets/${encodeURIComponent(id)}/audit`,
    params || {}
  )
}

export async function apiUpdateUiAsset(
  id: string,
  patch: Partial<Pick<UiAsset, 'name' | 'stylePackId'>> & { sliceMargins?: Partial<NineSliceMargins> }
): Promise<UiAsset> {
  const data = await requestJson<{ asset: UiAsset }>(
    `/api/ui-assets/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.asset
}

export async function apiDeleteUiAsset(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/ui-assets/${encodeURIComponent(id)}`, 'DELETE')
}

// --- Phase 6: Global Bundle Hub, Cross-Asset Audit & Native 2K/4K Upscaling ---

export async function apiFetchBundleInventory(
  stylePackId?: string | null
): Promise<BundleInventoryResponse> {
  const qs = stylePackId ? `?stylePackId=${encodeURIComponent(stylePackId)}` : ''
  return requestJson<BundleInventoryResponse>(`/api/bundle/inventory${qs}`, 'GET')
}

export async function apiAuditCrossAssetBundle(params: {
  stylePackId?: string | null
  models?: Partial<ModelSettings>
}): Promise<{ audit: CrossAssetStyleAudit; estimatedCostUsd: number }> {
  return postJson<{ audit: CrossAssetStyleAudit; estimatedCostUsd: number }>(
    '/api/bundle/audit',
    params
  )
}

export async function apiUpscaleAsset(params: {
  assetKind: UpscalableAssetKind
  assetId: string
  parentId?: string
  targetSize: AssetUpscaleTargetSize
}): Promise<AssetUpscaleResult> {
  return postJson<AssetUpscaleResult>('/api/assets/upscale', params)
}

export async function apiManageAsset(params: {
  action: AssetManageAction
  assetKind?: UpscalableAssetKind
  assetId?: string
  parentId?: string
  name?: string
  stylePackId?: string | null
  force?: boolean
}): Promise<AssetManageResult> {
  return postJson<AssetManageResult>('/api/assets/manage', params)
}
