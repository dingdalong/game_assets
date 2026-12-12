import {
  BUNDLE_STEPS,
  resolveSteps,
  type BundleProgress,
  type ResolvedStep,
  type BundleStepId,
} from '@shared/pipelines'
import {
  estimateUpscaleUnitUsd,
  type AssetRef,
  type AssetUpscaleTargetSize,
  type BundleManifestEntry,
  type ColorGradeConfig,
  type CrossAssetStyleAudit,
} from '@shared/types'
import { formatUsd } from '@/lib/format'

export type BundleWorkshopCategory = 'character' | 'modular' | 'scene' | 'prop' | 'ui'
export type BundleWorkshopFilter = 'all' | BundleWorkshopCategory

/**
 * L-024: Nano Banana 3 `task: 'upscale'` enforces a hard <=4x single-pass scale limit.
 * Sources with max(width, height) < 1200px MUST be upscaled to 2K/4K before requesting 8K.
 */
export const L024_UPSCALE_8K_MIN_DIM = 1200
export const L024_UPSCALE_8K_BLOCKED_REASON =
  '单次超分上限 4×，1K 图请先超分至 2K/4K 再升 8K'

export interface BundleLineageItem {
  ref?: AssetRef
  kind: string
  id: string
  name: string
  relation: string
  workshop?: BundleWorkshopCategory | 'style'
}

export interface BundleAssetItem {
  key: string
  ref: AssetRef
  workshop: BundleWorkshopCategory
  subKind?: string
  href?: string
  name: string
  categoryLabel: string
  imageUrl: string | null
  width: number
  height: number
  hasAlphaBorder: boolean
  hasSvg?: boolean
  isPixelStyle?: boolean
  versionCount: number
  canRestorePrevious: boolean
  canRename: boolean
  canUpscale: boolean
  upstreamRefs: BundleLineageItem[]
  downstreamRefs: BundleLineageItem[]
  updatedAt: string
}

export function mapManifestEntryToBundleAssetItem(
  entry: BundleManifestEntry,
  isPixelStyle: boolean
): BundleAssetItem {
  return {
    key: entry.key,
    ref: entry.ref,
    workshop: entry.workshop,
    subKind: entry.subKind,
    href: entry.href,
    name: entry.name,
    categoryLabel: entry.categoryLabel,
    imageUrl: entry.imageUrl || null,
    width: entry.width,
    height: entry.height,
    hasAlphaBorder: entry.hasAlphaBorder,
    hasSvg: entry.hasSvg,
    isPixelStyle,
    versionCount: entry.versionCount,
    canRestorePrevious: entry.canRestorePrevious,
    canRename: !(entry.kind === 'prop' && entry.subKind === 'variant'),
    canUpscale: Boolean(entry.imageUrl),
    upstreamRefs: entry.upstreamRefs.map((r) => ({
      ref: r.ref,
      kind: r.ref.kind,
      id: r.ref.id,
      name: r.name,
      relation: r.label || r.relation,
      workshop: r.workshop,
    })),
    downstreamRefs: entry.downstreamRefs.map((r) => ({
      ref: r.ref,
      kind: r.ref.kind,
      id: r.ref.id,
      name: r.name,
      relation: r.label || r.relation,
      workshop: r.workshop,
    })),
    updatedAt: entry.updatedAt,
  }
}

export interface BundleAssetCounts {
  character: number
  modular: number
  scene: number
  prop: number
  ui: number
  total: number
}

export interface UpscaleTargetEvaluation {
  target: AssetUpscaleTargetSize
  disabled: boolean
  alreadySatisfied: boolean
  blockedByL024: boolean
  reason?: string
  shortLabel: string
  estimatedCostUsd: number
}

export const BUNDLE_WORKSHOP_LABELS: Record<BundleWorkshopCategory, string> = {
  character: '角色',
  modular: '体模装备',
  scene: '场景',
  prop: '道具图标',
  ui: 'UI 组件',
}

export const BUNDLE_WORKSHOP_BADGE_CLASSES: Record<BundleWorkshopCategory, string> = {
  character: 'border-cyan-500/35 bg-cyan-500/12 text-cyan-200',
  modular: 'border-violet-500/35 bg-violet-500/12 text-violet-200',
  scene: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200',
  prop: 'border-rose-500/35 bg-rose-500/12 text-rose-200',
  ui: 'border-sky-500/35 bg-sky-500/12 text-sky-200',
}

export function buildBundleAssetKey(ref: Pick<AssetRef, 'kind' | 'id' | 'slot'>): string {
  return ref.slot ? `${ref.kind}:${ref.id}:${ref.slot}` : `${ref.kind}:${ref.id}`
}

export function buildBundleUpscaleLockPath(
  ref: Pick<AssetRef, 'kind' | 'id' | 'slot'>,
  subKind?: string
): string {
  const slot = ref.slot?.trim() || ''
  if (ref.kind === 'modular') {
    const prefix = subKind ? `modular:${subKind}:${ref.id}` : `modular:${ref.id}`
    return slot ? `${prefix}/${slot}` : prefix
  }
  if (ref.kind === 'scene') {
    if (slot.startsWith('object:')) {
      return `scene:${ref.id}/objects/${slot.slice('object:'.length)}`
    }
    if (slot.startsWith('layer:')) {
      return `scene:${ref.id}/layers/${slot.slice('layer:'.length)}`
    }
    return slot ? `scene:${ref.id}/${slot}` : `scene:${ref.id}`
  }
  if (ref.kind === 'prop') {
    if (slot.startsWith('variant:')) {
      return `prop:${ref.id}/variants/${slot.slice('variant:'.length)}`
    }
    return slot ? `prop:${ref.id}/${slot}` : `prop:${ref.id}`
  }
  if (ref.kind === 'character') {
    if (slot.startsWith('anchor:')) {
      return `character:${ref.id}/anchors/${slot.slice('anchor:'.length)}`
    }
    if (slot.startsWith('portrait:')) {
      return `character:${ref.id}/portrait/${slot.slice('portrait:'.length)}`
    }
    if (slot.startsWith('variant:')) {
      return `character:${ref.id}/variants/${slot.slice('variant:'.length)}`
    }
    return slot ? `character:${ref.id}/${slot}` : `character:${ref.id}`
  }
  return slot ? `${ref.kind}:${ref.id}/${slot}` : `${ref.kind}:${ref.id}`
}

export function formatResolutionBadge(width: number, height: number): string {
  if (!width || !height) return '未知尺寸'
  const maxDim = Math.max(width, height)
  const tier = maxDim >= 6000 ? '8K' : maxDim >= 3600 ? '4K' : maxDim >= 1800 ? '2K' : '1K'
  return `${width}×${height} · ${tier}`
}

export function formatResolutionTier(width: number, height: number): string {
  if (!width || !height) return '—'
  const maxDim = Math.max(width, height)
  return maxDim >= 6000 ? '8K' : maxDim >= 3600 ? '4K' : maxDim >= 1800 ? '2K' : '1K'
}

/**
 * Pure L-024 upscale gating & button state evaluator.
 * Guarantees 8K is always disabled with the explicit <=4x guidance when max(w, h) < 1200px.
 */
export function evaluateUpscaleTargetState(
  width: number,
  height: number,
  target: AssetUpscaleTargetSize,
  options?: { apiKeyMissing?: boolean; busy?: boolean; canUpscale?: boolean }
): UpscaleTargetEvaluation {
  const maxDim = Math.max(width || 0, height || 0)
  const apiKeyMissing = Boolean(options?.apiKeyMissing)
  const busy = Boolean(options?.busy)
  const canUpscale = options?.canUpscale !== false
  const estimatedCostUsd = estimateUpscaleUnitUsd(target)

  if (target === 'pixel_2x' || target === 'pixel_4x') {
    const mult = target === 'pixel_4x' ? 4 : 2
    const exceedsCap = maxDim <= 0 || maxDim * mult > 8192
    const disabled = busy || !canUpscale || exceedsCap
    return {
      target,
      disabled,
      alreadySatisfied: false,
      blockedByL024: false,
      reason: !canUpscale
        ? '该资产当前槽位暂不支持放大'
        : exceedsCap
          ? `放大 ${mult}× 将超过 8192px 上限`
          : `像素画保护：本地最近邻 ${mult}× 无损整数倍放大，零 AI 糊化 ($0)`,
      shortLabel: exceedsCap ? `${mult}× 超限` : `像素 ${mult}×`,
      estimatedCostUsd: 0,
    }
  }

  const already2K = maxDim >= 1800
  const already4K = maxDim >= 3600
  const already8K = maxDim >= 6000

  const formattedCost = formatUsd(estimatedCostUsd)

  if (target === '2K') {
    const disabled = busy || apiKeyMissing || !canUpscale || already2K
    return {
      target,
      disabled,
      alreadySatisfied: already2K,
      blockedByL024: false,
      reason: apiKeyMissing
        ? '配置 API Key 后可用'
        : already2K
          ? '当前分辨率已达到 2K 或以上'
          : !canUpscale
            ? '该资产当前槽位暂不支持超分'
            : `Nano Banana 3 原生 2K 超分 (~${formattedCost})`,
      shortLabel: already2K ? '2K+' : `2K ${formattedCost}`,
      estimatedCostUsd,
    }
  }

  if (target === '4K') {
    const disabled = busy || apiKeyMissing || !canUpscale || already4K
    return {
      target,
      disabled,
      alreadySatisfied: already4K,
      blockedByL024: false,
      reason: apiKeyMissing
        ? '配置 API Key 后可用'
        : already4K
          ? '当前分辨率已达到 4K 或以上'
          : !canUpscale
            ? '该资产当前槽位暂不支持超分'
            : `Nano Banana 3 原生 4K 超分 (~${formattedCost})`,
      shortLabel: already4K ? '4K+' : `4K ${formattedCost}`,
      estimatedCostUsd,
    }
  }

  // target === '8K' — strictly enforce L-024 (>= 1200px source max dimension)
  const blockedByL024 = !already8K && maxDim < L024_UPSCALE_8K_MIN_DIM
  const disabled = busy || apiKeyMissing || !canUpscale || already8K || blockedByL024
  return {
    target,
    disabled,
    alreadySatisfied: already8K,
    blockedByL024,
    reason: blockedByL024
      ? L024_UPSCALE_8K_BLOCKED_REASON
      : apiKeyMissing
        ? '配置 API Key 后可用'
        : already8K
          ? '当前分辨率已达到 8K'
          : !canUpscale
            ? '该资产当前槽位暂不支持超分'
            : `Nano Banana 3 原生 8K 印刷级超分 (~${formattedCost})`,
    shortLabel: already8K
      ? '已 8K'
      : blockedByL024
        ? '8K 需≥2K'
        : `8K ${formattedCost}`,
    estimatedCostUsd,
  }
}

export function buildBundleAssetDeepLink(
  gameId: string,
  workshop: BundleWorkshopCategory,
  assetId?: string | null,
  slot?: string | null
): string {
  const gid = encodeURIComponent(gameId)
  if (!assetId) {
    return `/g/${gid}/${workshop}`
  }
  const aid = encodeURIComponent(assetId)
  if (workshop === 'character') {
    if (slot?.startsWith('anchor:')) {
      return `/g/${gid}/motion/${aid}/anchors`
    }
    if (slot?.startsWith('action:')) {
      return `/g/${gid}/motion/${aid}/actions`
    }
    if (slot?.startsWith('portrait:')) {
      return `/g/${gid}/character/${aid}/portrait`
    }
    return `/g/${gid}/character/${aid}/master`
  }
  if (workshop === 'modular') {
    return `/g/${gid}/modular/${aid}`
  }
  if (workshop === 'scene') {
    const step = slot?.startsWith('layer:') ? 'layers' : 'master'
    return `/g/${gid}/scene/${aid}/${step}`
  }
  if (workshop === 'prop') {
    return `/g/${gid}/prop/${aid}/create`
  }
  return `/g/${gid}/ui/${aid}/create`
}

function itemMatchesQuery(item: BundleAssetItem, q: string): boolean {
  if (item.name.toLowerCase().includes(q)) return true
  if (item.ref.id.toLowerCase().includes(q)) return true
  if (item.categoryLabel.toLowerCase().includes(q)) return true
  if (BUNDLE_WORKSHOP_LABELS[item.workshop].toLowerCase().includes(q)) return true
  if (item.ref.slot && item.ref.slot.toLowerCase().includes(q)) return true
  return false
}

export function searchAndFilterBundleAssets(
  items: readonly BundleAssetItem[],
  workshopFilter: BundleWorkshopFilter,
  searchQuery = ''
): BundleAssetItem[] {
  const q = searchQuery.trim().toLowerCase()
  return items.filter((item) => {
    if (workshopFilter !== 'all' && item.workshop !== workshopFilter) return false
    if (!q) return true
    return itemMatchesQuery(item, q)
  })
}

export function computeBundleProgress(params: {
  lastAudit: CrossAssetStyleAudit | null
  colorGrade: ColorGradeConfig
  hasExported?: boolean
  serverProgress?: Partial<BundleProgress> | null
}): BundleProgress {
  return {
    hasAudit: Boolean(params.serverProgress?.hasAudit || params.lastAudit),
    hasGrade: Boolean(params.serverProgress?.hasGrade || params.colorGrade.enabled),
    hasExported: Boolean(params.serverProgress?.hasExported || params.hasExported),
  }
}

export function resolveBundlePipelineSteps(
  progress: BundleProgress
): ResolvedStep<BundleStepId>[] {
  return resolveSteps(BUNDLE_STEPS, progress)
}

export function slugifyBundleName(raw: string | null | undefined, fallback = 'pixelforge_game'): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32)
  return cleaned || fallback
}

export { triggerBlobDownload } from '@/lib/download'
