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
  NineSliceMargins,
  PropIconAsset,
  PropIconCategory,
  PropIconReadabilityAudit,
  PropRarityTier,
  SkillIconFraming,
  StudioStatusResponse,
  StudioWorkspaceConfig,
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
