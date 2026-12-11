import type {
  ActionType,
  AssetChromaSource,
  AssetManageAction,
  AssetManageResult,
  AssetUpscaleResult,
  AssetUpscaleTargetSize,
  BundleInventoryResponse,
  CalibrateSpritesRequest,
  CalibrateSpritesResponse,
  CharacterBible,
  CharacterCalibrationMap,
  CharacterConfig,
  CharacterVariantAsset,
  CharacterVariantKind,
  ChromaKeyColor,
  CrossAssetStyleAudit,
  Direction8,
  FrameOffset,
  GameProject,
  GameProjectSummary,
  GeminiImageSize,
  MasterConceptResult,
  MasterEntryAuditReport,
  ModelSettings,
  ModularBaseBody,
  ModularBodyType,
  ModularComposeMode,
  ModularComposeResult,
  ModularCompositeRecord,
  ModularEquipmentPart,
  ModularPartSlot,
  MotionClipMeta,
  MotionLoopMode,
  NineSliceMargins,
  PerspectiveMode,
  PixelArtStyle,
  PixelProcessConfig,
  ProjectManifest,
  PropIconAsset,
  PropIconCategory,
  PropIconReadabilityAudit,
  PropRarityTier,
  QAFrameReport,
  SavedProjectSummary,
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
  TurnaroundResult,
  UiAsset,
  UiAssetCategory,
  UiAssetReadabilityAudit,
  UiOutputMode,
  UpscalableAssetKind,
  GeminiVideoResolution,
  WalkEngineMode,
  WalkStripResult,
} from '@shared/types'

let activeApiGameId: string | null = null

export function setActiveApiGameId(gameId: string | null): void {
  activeApiGameId = gameId && gameId.trim() ? gameId.trim() : null
}

export function getActiveApiGameId(): string | null {
  return activeApiGameId
}

/**
 * Build a character asset URL scoped to the active Game Project (`?gameId=...&v=...`)
 * so `<img>` tags and offscreen canvas loaders always hit the right isolated game folder.
 */
export function buildProjectAssetUrl(
  projectId: string,
  relPath: string,
  version?: string | number | null,
  gameIdOverride?: string | null
): string {
  const cleanRel = relPath.replace(/^\/+/, '')
  const params = new URLSearchParams()
  const gid = gameIdOverride !== undefined ? gameIdOverride : activeApiGameId
  if (gid) params.set('gameId', gid)
  if (version !== undefined && version !== null && String(version)) {
    params.set('v', String(version))
  }
  const qs = params.toString()
  return `/api/projects/${encodeURIComponent(projectId)}/asset/${cleanRel}${qs ? `?${qs}` : ''}`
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
  const resp = await fetch('/api/status')
  if (!resp.ok) throw new Error('无法连接本地 PixelForge 后端服务（请确认 `npm run dev` 已启动）')
  return resp.json() as Promise<StudioStatusResponse>
}

export async function saveStudioSettings(params: {
  apiKey?: string
  proxyUrl?: string
  models?: Partial<ModelSettings>
}): Promise<StudioStatusResponse> {
  return postJson<StudioStatusResponse>('/api/settings', params)
}

export async function testApiConnection(
  apiKey?: string,
  proxyUrl?: string
): Promise<{
  ok: boolean
  reply?: string
  latencyMs?: number
  egressLabel?: string
  error?: string
}> {
  const resp = await fetch('/api/test-connection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey, proxyUrl }),
  })
  return resp.json()
}

export async function apiRegenerateBible(params: {
  config: CharacterConfig
  masterImageDataUrl?: string | null
  models?: Partial<ModelSettings>
}): Promise<{ bible: CharacterBible; estimatedCostUsd: number }> {
  return postJson<{ bible: CharacterBible; estimatedCostUsd: number }>(
    '/api/generate/bible',
    params
  )
}

export async function apiGenerateMaster(params: {
  config: CharacterConfig
  existingBible?: CharacterBible | null
  models?: Partial<ModelSettings>
}): Promise<MasterConceptResult> {
  return postJson<MasterConceptResult>('/api/generate/master', params)
}

export async function apiEditMaster(params: {
  previousInteractionId?: string
  currentMasterDataUrl: string
  editInstruction: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  models?: Partial<ModelSettings>
  maskDataUrl?: string | null
  markupDataUrl?: string | null
}): Promise<{
  interactionId: string
  imageDataUrl: string
  bible?: CharacterBible
  chromaHex?: ChromaKeyColor
  estimatedCostUsd: number
}> {
  return postJson('/api/generate/edit-master', params)
}

export async function apiGenerateTurnaround(params: {
  masterDataUrl: string
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  models?: Partial<ModelSettings>
  targetDirections?: Direction8[]
  existingAnchors?: Partial<Record<Direction8, string>>
}): Promise<TurnaroundResult> {
  return postJson<TurnaroundResult>('/api/generate/turnaround', params)
}

export async function apiGenerateSingleAnchor(params: {
  masterDataUrl: string
  backAnchorDataUrl?: string | null
  direction: Direction8
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  models?: Partial<ModelSettings>
}): Promise<{
  interactionId: string
  imageDataUrl: string
  bible?: CharacterBible
  estimatedCostUsd: number
}> {
  return postJson('/api/generate/direction-anchor', params)
}

export async function apiEditSingleAnchor(params: {
  currentAnchorDataUrl: string
  masterDataUrl: string
  backAnchorDataUrl?: string | null
  direction: Direction8
  editInstruction: string
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  models?: Partial<ModelSettings>
  maskDataUrl?: string | null
  markupDataUrl?: string | null
}): Promise<{
  interactionId: string
  imageDataUrl: string
  bible?: CharacterBible
  estimatedCostUsd: number
}> {
  return postJson('/api/generate/edit-anchor', params)
}

export async function apiGenerateWalkStrip(params: {
  masterDataUrl: string
  anchorDataUrl: string
  referenceAnchors?: Partial<Record<Direction8, string>>
  heroAttackFrameDataUrl?: string | null
  heroAttackDirection?: Direction8 | null
  direction: Direction8
  actionType?: ActionType
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  models?: Partial<ModelSettings>
}): Promise<WalkStripResult> {
  return postJson<WalkStripResult>('/api/generate/walk-strip', params)
}

export async function apiGenerateWalkBatch(params: {
  masterDataUrl: string
  anchors: Partial<Record<Direction8, string>>
  directions: Direction8[]
  actionType?: ActionType
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  models?: Partial<ModelSettings>
}): Promise<{
  results: WalkStripResult[]
  errors: { direction: Direction8; message: string; isQuotaError?: boolean }[]
  skippedDirections?: Direction8[]
  abortedByQuota?: boolean
  quotaWarning?: string
}> {
  return postJson('/api/generate/walk-batch', params)
}

export async function apiAuditMasterEntry(params: {
  masterImageDataUrl: string
  bible?: CharacterBible | null
  models?: Partial<ModelSettings>
  skipVisionAudit?: boolean
}): Promise<{ report: MasterEntryAuditReport; estimatedCostUsd: number }> {
  return postJson<{ report: MasterEntryAuditReport; estimatedCostUsd: number }>(
    '/api/generate/audit-master',
    params
  )
}

export async function apiEvaluateQA(params: {
  sheetDataUrl: string
  bible: CharacterBible
  models?: Partial<ModelSettings>
}): Promise<QAFrameReport> {
  return postJson<QAFrameReport>('/api/generate/qa', params)
}

export async function fetchMotionLibrary(): Promise<MotionClipMeta[]> {
  const resp = await fetch('/api/motions')
  if (!resp.ok) throw new Error(`加载 3D 动作库失败 (${resp.status})`)
  const data = (await resp.json()) as { motions?: MotionClipMeta[] }
  return Array.isArray(data.motions) ? data.motions : []
}

export async function uploadCustomMotion(params: {
  id?: string
  labelZh: string
  filename: string
  fileBase64: string
  clipName?: string
  loopMode: MotionLoopMode
  recommendedFps: number
  yawOffsetDeg: number
  preserveVerticalArc?: boolean
  promptHint?: string
  description?: string
}): Promise<MotionClipMeta> {
  const data = await postJson<{ motion: MotionClipMeta }>('/api/motions/upload', params)
  return data.motion
}

export async function deleteCustomMotionApi(id: string): Promise<void> {
  const resp = await fetch(`/api/motions/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string }
    throw new Error(data.error || `删除自定义动作失败 (${resp.status})`)
  }
}

// --- Studio Workspace Config & Folder-Based Character Asset Persistence ---

export async function fetchStudioWorkspaceConfig(): Promise<StudioWorkspaceConfig> {
  const data = await requestJson<{ config: StudioWorkspaceConfig }>('/api/studio-config', 'GET')
  return data.config
}

export async function saveStudioWorkspaceConfig(
  patch: Partial<StudioWorkspaceConfig>
): Promise<StudioWorkspaceConfig> {
  const data = await requestJson<{ config: StudioWorkspaceConfig }>('/api/studio-config', 'PUT', patch)
  return data.config
}

export async function fetchSavedProjects(): Promise<SavedProjectSummary[]> {
  const data = await requestJson<{ projects: SavedProjectSummary[] }>('/api/projects', 'GET')
  return Array.isArray(data.projects) ? data.projects : []
}

export async function apiCreateProject(params: {
  id?: string
  name: string
  tags?: string[]
  config: CharacterConfig
  bible?: CharacterBible | null
  chromaHex?: ChromaKeyColor
  masterInteractionId?: string
  processConfig: PixelProcessConfig
  pinnedActions?: ActionType[]
  actionFps?: Record<ActionType, number>
}): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>('/api/projects', params)
  return data.project
}

export async function apiLoadProject(id: string): Promise<ProjectManifest> {
  const data = await requestJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}`,
    'GET'
  )
  return data.project
}

export async function apiUpdateProjectMeta(
  id: string,
  patch: {
    name?: string
    tags?: string[]
    config?: CharacterConfig
    bible?: CharacterBible | null
    chromaHex?: ChromaKeyColor
    masterInteractionId?: string
    processConfig?: PixelProcessConfig
    pinnedActions?: ActionType[]
    actionFps?: Record<ActionType, number>
    actionOffsets?: Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
    calibrations?: CharacterCalibrationMap
    lastQaReport?: QAFrameReport | null
    previewDataUrl?: string
  }
): Promise<ProjectManifest> {
  const data = await requestJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.project
}

export async function apiCalibrateSprites(
  params: CalibrateSpritesRequest & { models?: Partial<ModelSettings> }
): Promise<CalibrateSpritesResponse> {
  return postJson<CalibrateSpritesResponse>('/api/calibrate-sprites', params)
}

export async function apiDuplicateProject(id: string, name?: string): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/duplicate`,
    { name }
  )
  return data.project
}

export async function apiDeleteProject(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, 'DELETE')
}

export async function apiGenerateCharacterVariant(
  projectId: string,
  params: {
    kind: CharacterVariantKind
    label?: string
    prompt: string
    masterDataUrl?: string
    headRatio?: number
    models?: Partial<ModelSettings>
  }
): Promise<{
  project: ProjectManifest
  variant: CharacterVariantAsset
  estimatedCostUsd: number
}> {
  return postJson<{
    project: ProjectManifest
    variant: CharacterVariantAsset
    estimatedCostUsd: number
  }>(`/api/projects/${encodeURIComponent(projectId)}/variants/generate`, params)
}

export async function apiDeleteCharacterVariant(
  projectId: string,
  variantId: string
): Promise<ProjectManifest> {
  const data = await requestJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(projectId)}/variants/${encodeURIComponent(variantId)}`,
    'DELETE'
  )
  return data.project
}

export async function apiForkCharacterVariant(
  projectId: string,
  variantId: string,
  name?: string
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(projectId)}/variants/${encodeURIComponent(variantId)}/fork`,
    { name }
  )
  return data.project
}

export async function apiSaveProjectMaster(
  id: string,
  params: {
    imageDataUrl: string
    previewDataUrl?: string
    label?: string
    skipHistory?: boolean
  }
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/master`,
    params
  )
  return data.project
}

export async function apiSaveProjectTurnaround(
  id: string,
  sheetDataUrl: string
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/turnaround`,
    { sheetDataUrl }
  )
  return data.project
}

export async function apiSaveProjectAnchor(
  id: string,
  params: {
    direction: Direction8
    imageDataUrl: string
    chromaHex?: AssetChromaSource
    label?: string
    skipHistory?: boolean
  }
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/anchor`,
    params
  )
  return data.project
}

export async function apiSaveProjectActionDir(
  id: string,
  params: {
    actionType: ActionType
    direction: Direction8
    stripDataUrl: string
    cols: number
    rows: number
    frameCount: number
    videoDataUrl?: string
    startNorm?: number
    periodNorm?: number
    chromaHex?: AssetChromaSource
    walkEngine?: WalkEngineMode
    videoResolution?: GeminiVideoResolution
    label?: string
    skipHistory?: boolean
  }
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/action-dir`,
    params
  )
  return data.project
}

export async function apiSaveProjectBaked(
  id: string,
  params: {
    kind: 'master' | 'anchor' | 'action_dir'
    direction?: Direction8
    actionType?: ActionType
    imageDataUrl: string
    processHash: string
    frameSize: number
    cols?: number
    rows?: number
    frameCount?: number
  }
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/baked`,
    params
  )
  return data.project
}

export async function apiSaveProjectOverride(
  id: string,
  params: {
    actionType: ActionType
    direction: Direction8
    frameIdx: number
    imageDataUrl: string | null
  }
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/override`,
    params
  )
  return data.project
}

export async function apiCreateManualMasterSnapshot(
  id: string,
  label?: string
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/history/snapshot`,
    { label }
  )
  return data.project
}

export async function apiCreateTurnaroundBatchSnapshot(
  id: string,
  label?: string
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/history/turnaround-batch`,
    { label }
  )
  return data.project
}

export async function apiCreateActionBatchSnapshot(
  id: string,
  actionType: ActionType,
  label?: string
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/history/action-batch`,
    { actionType, label }
  )
  return data.project
}

export async function apiToggleProjectHistoryStar(
  id: string,
  snapshotId: string,
  starred?: boolean
): Promise<ProjectManifest> {
  const data = await requestJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/history/${encodeURIComponent(snapshotId)}`,
    'PATCH',
    { starred }
  )
  return data.project
}

export async function apiRestoreProjectHistory(
  id: string,
  snapshotId: string
): Promise<ProjectManifest> {
  const data = await postJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/history/${encodeURIComponent(snapshotId)}/restore`,
    {}
  )
  return data.project
}

export async function apiDeleteProjectHistory(
  id: string,
  snapshotId: string
): Promise<ProjectManifest> {
  const data = await requestJson<{ project: ProjectManifest }>(
    `/api/projects/${encodeURIComponent(id)}/history/${encodeURIComponent(snapshotId)}`,
    'DELETE'
  )
  return data.project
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
  const data = await requestJson<{ games: GameProjectSummary[] }>('/api/games', 'GET')
  return Array.isArray(data.games) ? data.games : []
}

export async function apiLoadGame(id: string): Promise<GameProject> {
  const data = await requestJson<{ game: GameProject }>(
    `/api/games/${encodeURIComponent(id)}`,
    'GET'
  )
  return data.game
}

export async function apiCreateGame(params: {
  id?: string
  name: string
  description?: string
  stylePackId: string
}): Promise<GameProject> {
  const data = await postJson<{ game: GameProject }>('/api/games', params)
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
  const data = await requestJson<{ game: GameProject }>(
    `/api/games/${encodeURIComponent(id)}`,
    'PATCH',
    patch
  )
  return data.game
}

export async function apiDeleteGame(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(`/api/games/${encodeURIComponent(id)}`, 'DELETE')
}

// --- Game-Wide Art Style Pack APIs ---
export async function apiListStylePacks(): Promise<StylePackSummary[]> {
  const data = await requestJson<{ stylePacks: StylePackSummary[] }>('/api/style-packs', 'GET')
  return data.stylePacks
}

export async function apiLoadStylePack(id: string): Promise<StylePack> {
  const data = await requestJson<{ pack: StylePack }>(
    `/api/style-packs/${encodeURIComponent(id)}`,
    'GET'
  )
  return data.pack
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
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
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
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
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
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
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
    fallbackStyle?: PixelArtStyle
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
    fallbackStyle?: PixelArtStyle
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
    fallbackStyle?: PixelArtStyle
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
  fallbackStyle?: PixelArtStyle
  fallbackPerspective?: PerspectiveMode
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
  fallbackStyle?: PixelArtStyle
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
