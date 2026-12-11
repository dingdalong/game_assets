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
  ModelSettings,
  StudioStatusResponse,
  StudioWorkspaceConfig,
  SyncExportFilePayload,
  SyncExportResult,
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
