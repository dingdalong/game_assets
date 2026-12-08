import type {
  ActionType,
  CharacterBible,
  CharacterConfig,
  ChromaKeyColor,
  Direction8,
  MasterConceptResult,
  ModelSettings,
  MotionClipMeta,
  MotionLoopMode,
  OmniVideoResult,
  QAFrameReport,
  StudioStatusResponse,
  TurnaroundResult,
  WalkStripResult,
} from '@shared/types'

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = (await resp.json().catch(() => ({}))) as { error?: string } & T
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`)
  }
  return data
}

export async function fetchStudioStatus(): Promise<StudioStatusResponse> {
  const resp = await fetch('/api/status')
  if (!resp.ok) throw new Error('无法连接本地 PixelForge 后端服务（请确认 `npm run dev` 已启动）')
  return resp.json() as Promise<StudioStatusResponse>
}

export async function saveStudioSettings(params: {
  apiKey?: string
  models?: Partial<ModelSettings>
}): Promise<StudioStatusResponse> {
  return postJson<StudioStatusResponse>('/api/settings', params)
}

export async function testApiConnection(
  apiKey?: string
): Promise<{ ok: boolean; reply?: string; latencyMs?: number; error?: string }> {
  const resp = await fetch('/api/test-connection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey }),
  })
  return resp.json()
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
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  return postJson('/api/generate/edit-master', params)
}

export async function apiGenerateTurnaround(params: {
  masterDataUrl: string
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  models?: Partial<ModelSettings>
}): Promise<TurnaroundResult> {
  return postJson<TurnaroundResult>('/api/generate/turnaround', params)
}

export async function apiGenerateSingleAnchor(params: {
  masterDataUrl: string
  direction: Direction8
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  models?: Partial<ModelSettings>
}): Promise<{ interactionId: string; imageDataUrl: string; estimatedCostUsd: number }> {
  return postJson('/api/generate/direction-anchor', params)
}

export async function apiGenerateWalkStrip(params: {
  masterDataUrl: string
  anchorDataUrl: string
  referenceAnchors?: Partial<Record<Direction8, string>>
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
}): Promise<{ results: WalkStripResult[]; errors: { direction: Direction8; message: string }[] }> {
  return postJson('/api/generate/walk-batch', params)
}

export async function apiEvaluateQA(params: {
  sheetDataUrl: string
  bible: CharacterBible
  models?: Partial<ModelSettings>
}): Promise<QAFrameReport> {
  return postJson<QAFrameReport>('/api/generate/qa', params)
}

export async function apiGenerateOmniVideo(params: {
  anchorDataUrl: string
  direction: Direction8
  actionPrompt: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  durationSec: number
  resolution: '360p' | '720p' | '1080p'
  models?: Partial<ModelSettings>
}): Promise<OmniVideoResult> {
  return postJson<OmniVideoResult>('/api/generate/omni-video', params)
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
