/**
 * Folder-based local UI Workshop asset store (`games/<gameId>/ui_assets/<id>/`)
 * backed by the unified `versionStore` + `fsUtils` + `syncExport`.
 *
 * Disk layout inside `<uiRoot>/<id>/`:
 * - `asset.json`         (persisted `UiAssetRecord`: category, 9-slice margins, state preset, HUD layout, audit, lineage)
 * - `versions.json`      (active pointers & version metadata managed by `versionStore`)
 * - `v/<versionId>/...`  (immutable payload files: `image.png`, optional `vector.svg`, or `reference` images)
 *
 * Slot naming (aligned with `plan1.md`, `versionStore.ts`, and `VersionPanel.tsx`):
 * - `base`       Primary UI frame PNG (`image.png`) + optional `svg_layering` layered SVG (`vector.svg`)
 * - `reference`  Optional uploaded visual reference image for AI generation
 */

import fs from 'node:fs'
import path from 'node:path'
import { buildImmutableAssetUrl } from '../../shared/character.js'
import type { UiProgress } from '../../shared/pipelines.js'
import {
  UI_CATEGORY_META,
  type AssetChromaSource,
  type AssetLineageEntry,
  type NineSliceMargins,
  type SyncExportFilePayload,
  type SyncExportResult,
  type UiAsset,
  type UiAssetCategory,
  type UiAssetReadabilityAudit,
  type UiOutputMode,
  type VersionEntry,
  type VersionMeta,
} from '../../shared/types.js'
import type {
  AssetListSummary,
  AssetRegistryEntry,
  AssetScopeContext,
} from '../assets/registry.js'
import {
  assertInsideDir,
  atomicWriteJson,
  decodeDataUrl,
  sanitizeId,
} from './fsUtils.js'
import { syncFilesToDisk } from './syncExport.js'
import {
  createVersionStore,
  type VersionFileInput,
  type VersionStore,
} from './versionStore.js'

const DEFAULT_UI_DIR = path.join(process.cwd(), 'ui_assets')
const DEFAULT_GAMES_DIR = path.join(process.cwd(), 'games')
const ASSET_MANIFEST_FILE = 'asset.json'

export const UI_BASE_SLOT = 'base' as const
export const UI_REFERENCE_SLOT = 'reference' as const
export type UiSlot = typeof UI_BASE_SLOT | typeof UI_REFERENCE_SLOT

export type UiAspectRatio = '1:1' | '4:3' | '16:9' | '4:1'
export type UiStatePreset = 'normal' | 'hover' | 'pressed' | 'disabled'
export type UiHudAnchor =
  | 'top_left'
  | 'top_right'
  | 'bottom_left'
  | 'bottom_right'
  | 'center'
  | 'bottom_center'

export interface UiHudLayoutParams {
  width?: number
  height?: number
  cornerScale?: number
  showSliceGuides?: boolean
  anchor?: UiHudAnchor
  offsetX?: number
  offsetY?: number
  contentPaddingPx?: number
  opacity?: number
}

export interface UiVersionMeta extends VersionMeta {
  outputMode?: UiOutputMode
  aspectRatio?: UiAspectRatio
  svgGroupCount?: number
  suggestedSliceMargins?: NineSliceMargins
  interactionId?: string
}

/** Structurally compatible with `VersionPanelEntry` in `src/components/VersionPanel.tsx` */
export interface UiVersionInfo {
  id: string
  slot: string
  number: number
  label: string
  createdAt: string
  starred: boolean
  isActive: boolean
  jobId?: string
  chromaSource?: AssetChromaSource
  imageUrl?: string
  previewUrl?: string
  svgUrl?: string
  outputMode?: UiOutputMode
  svgGroupCount?: number
  aspectRatio?: UiAspectRatio
  suggestedSliceMargins?: NineSliceMargins
  badges?: string[]
  meta?: VersionMeta
}

interface PersistedUiAssetRecord {
  version: 1
  id: string
  name: string
  category: UiAssetCategory
  outputMode: UiOutputMode
  aspectRatio: UiAspectRatio
  prompt: string
  paletteNote?: string
  stylePackId: string | null
  isPixelStyle: boolean
  suiteRefAssetId?: string | null
  sliceMargins: NineSliceMargins
  sliceMarginsCustomized?: boolean
  suggestedSliceMargins?: NineSliceMargins | null
  statePreset: UiStatePreset
  hudLayout?: UiHudLayoutParams | null
  lastAudit: UiAssetReadabilityAudit | null
  hasPreviewed: boolean
  hasExported?: boolean
  lastSyncedAt?: string
  lastSyncedDir?: string
  lineage: AssetLineageEntry[]
  createdAt: string
  updatedAt: string
}

export interface UiAssetView extends UiAsset {
  activeVersionId: string | null
  activeReferenceVersionId: string | null
  chromaSource?: AssetChromaSource
  referenceImageUrl?: string
  suiteRefAssetId?: string | null
  statePreset: UiStatePreset
  hudLayout?: UiHudLayoutParams | null
  suggestedSliceMargins?: NineSliceMargins | null
  hasPreviewed: boolean
  hasExported: boolean
  lastSyncedAt?: string
  lastSyncedDir?: string
  lineage: AssetLineageEntry[]
  progress: UiProgress
  versionCount: number
  versions: UiVersionInfo[]
}

export interface UiAssetSummary {
  id: string
  name: string
  category: UiAssetCategory
  outputMode: UiOutputMode
  aspectRatio: UiAspectRatio
  stylePackId: string | null
  isPixelStyle: boolean
  imageUrl?: string
  previewUrl?: string
  svgUrl?: string
  svgGroupCount?: number
  chromaSource?: AssetChromaSource
  activeVersionId: string | null
  sliceMargins: NineSliceMargins
  statePreset: UiStatePreset
  hasSvg: boolean
  auditPassed: boolean | null
  versionCount: number
  progress: UiProgress
  lineage: AssetLineageEntry[]
  lastSyncedAt?: string
  createdAt: string
  updatedAt: string
}

export interface CreateUiAssetInput {
  id?: string
  name: string
  category: UiAssetCategory
  outputMode?: UiOutputMode
  aspectRatio?: UiAspectRatio
  prompt?: string
  paletteNote?: string
  stylePackId?: string | null
  isPixelStyle?: boolean
  suiteRefAssetId?: string | null
  imageDataUrl?: string | null
  pngBuffer?: Buffer | Uint8Array | null
  filename?: string
  svgText?: string | null
  svgGroupCount?: number
  sliceMargins?: Partial<NineSliceMargins>
  suggestedSliceMargins?: Partial<NineSliceMargins> | null
  statePreset?: UiStatePreset
  hudLayout?: UiHudLayoutParams | null
  lastAudit?: UiAssetReadabilityAudit | null
  lineage?: AssetLineageEntry[]
  versionLabel?: string
  jobId?: string
}

export interface UpdateUiAssetPatch {
  name?: string
  category?: UiAssetCategory
  outputMode?: UiOutputMode
  aspectRatio?: UiAspectRatio
  prompt?: string
  paletteNote?: string
  stylePackId?: string | null
  isPixelStyle?: boolean
  suiteRefAssetId?: string | null
  sliceMargins?: Partial<NineSliceMargins>
  suggestedSliceMargins?: Partial<NineSliceMargins> | null
  statePreset?: UiStatePreset
  hudLayout?: UiHudLayoutParams | null
  lastAudit?: UiAssetReadabilityAudit | null
  hasPreviewed?: boolean
  hasExported?: boolean
  lineage?: AssetLineageEntry[]
}

export interface SaveUiBaseVersionInput {
  pngBuffer?: Buffer | Uint8Array | null
  imageDataUrl?: string | null
  filename?: string
  svgText?: string | null
  svgGroupCount?: number
  outputMode?: UiOutputMode
  aspectRatio?: UiAspectRatio
  prompt?: string
  paletteNote?: string
  suiteRefAssetId?: string | null
  suggestedSliceMargins?: Partial<NineSliceMargins> | null
  /** Whether to apply suggestedSliceMargins to asset.sliceMargins when not manually customized */
  applySuggestedMargins?: boolean
  label?: string
  jobId?: string
  interactionId?: string
  activate?: boolean
}

export interface SaveUiReferenceVersionInput {
  buffer: Buffer | Uint8Array
  filename?: string
  label?: string
  jobId?: string
}

export interface UiSyncExportInput {
  targetDir: string
  createSubfolder: boolean
  subfolderSlug?: string
  files: SyncExportFilePayload[]
  /** Optional list of asset IDs exported in a batch UI Kit export to stamp `lastSyncedAt` */
  assetIds?: string[]
}

const VALID_CATEGORIES = new Set<UiAssetCategory>(['panel', 'button', 'bar_frame', 'slot_frame'])
const VALID_ASPECT_RATIOS = new Set<UiAspectRatio>(['1:1', '4:3', '16:9', '4:1'])
const VALID_STATE_PRESETS = new Set<UiStatePreset>(['normal', 'hover', 'pressed', 'disabled'])
const VALID_HUD_ANCHORS = new Set<UiHudAnchor>([
  'top_left',
  'top_right',
  'bottom_left',
  'bottom_right',
  'center',
  'bottom_center',
])

export function sanitizeUiAssetId(raw: string): string {
  return sanitizeId(raw, 'ui', 48)
}

function hasUnsafeRawId(raw: string): boolean {
  return (
    !raw ||
    raw.startsWith('.') ||
    raw.startsWith('_') ||
    raw.includes('..') ||
    raw.includes('/') ||
    raw.includes('\\') ||
    raw.includes('\0')
  )
}

function normalizeCategory(raw: unknown): UiAssetCategory {
  return VALID_CATEGORIES.has(raw as UiAssetCategory) ? (raw as UiAssetCategory) : 'panel'
}

function normalizeAspectRatio(raw: unknown, fallback: UiAspectRatio): UiAspectRatio {
  return VALID_ASPECT_RATIOS.has(raw as UiAspectRatio) ? (raw as UiAspectRatio) : fallback
}

function normalizeStatePreset(raw: unknown): UiStatePreset {
  return VALID_STATE_PRESETS.has(raw as UiStatePreset) ? (raw as UiStatePreset) : 'normal'
}

export function clampNineSliceMargins(
  m?: Partial<NineSliceMargins> | null,
  fallback?: NineSliceMargins
): NineSliceMargins {
  const base = fallback || { left: 0.22, right: 0.22, top: 0.22, bottom: 0.22 }
  const clampOne = (v: unknown, def: number) => {
    const num = Number(v)
    if (!Number.isFinite(num)) return def
    return Number(Math.max(0.04, Math.min(0.44, num)).toFixed(3))
  }
  return {
    left: clampOne(m?.left, base.left),
    right: clampOne(m?.right, base.right),
    top: clampOne(m?.top, base.top),
    bottom: clampOne(m?.bottom, base.bottom),
  }
}

export function normalizeUiHudLayout(
  raw?: UiHudLayoutParams | null,
  prev?: UiHudLayoutParams | null
): UiHudLayoutParams | null {
  if (raw === null) return null
  if (!raw && !prev) return null
  const merged = { ...(prev || {}), ...(raw || {}) }
  const out: UiHudLayoutParams = {}

  if (typeof merged.width === 'number' && Number.isFinite(merged.width)) {
    out.width = Math.round(Math.max(32, Math.min(1920, merged.width)))
  }
  if (typeof merged.height === 'number' && Number.isFinite(merged.height)) {
    out.height = Math.round(Math.max(24, Math.min(1080, merged.height)))
  }
  if (typeof merged.cornerScale === 'number' && Number.isFinite(merged.cornerScale)) {
    out.cornerScale = Number(Math.max(0.15, Math.min(2.0, merged.cornerScale)).toFixed(2))
  }
  if (typeof merged.showSliceGuides === 'boolean') {
    out.showSliceGuides = merged.showSliceGuides
  }
  if (merged.anchor && VALID_HUD_ANCHORS.has(merged.anchor)) {
    out.anchor = merged.anchor
  }
  if (typeof merged.offsetX === 'number' && Number.isFinite(merged.offsetX)) {
    out.offsetX = Math.round(Math.max(-1000, Math.min(1000, merged.offsetX)))
  }
  if (typeof merged.offsetY === 'number' && Number.isFinite(merged.offsetY)) {
    out.offsetY = Math.round(Math.max(-1000, Math.min(1000, merged.offsetY)))
  }
  if (typeof merged.contentPaddingPx === 'number' && Number.isFinite(merged.contentPaddingPx)) {
    out.contentPaddingPx = Math.round(Math.max(0, Math.min(128, merged.contentPaddingPx)))
  }
  if (typeof merged.opacity === 'number' && Number.isFinite(merged.opacity)) {
    out.opacity = Number(Math.max(0.1, Math.min(1, merged.opacity)).toFixed(2))
  }

  return Object.keys(out).length > 0 ? out : null
}

function normalizeLineage(raw: unknown): AssetLineageEntry[] {
  if (!Array.isArray(raw)) return []
  const out: AssetLineageEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Partial<AssetLineageEntry>
    if (!rec.ref || typeof rec.ref.kind !== 'string' || typeof rec.ref.id !== 'string') continue
    out.push({
      ref: {
        kind: rec.ref.kind,
        id: rec.ref.id,
        ...(rec.ref.slot ? { slot: rec.ref.slot } : {}),
      },
      relation: typeof rec.relation === 'string' && rec.relation ? rec.relation : 'derived_from',
      ...(typeof rec.label === 'string' && rec.label ? { label: rec.label } : {}),
    })
  }
  return out
}

function inferImageFilename(filename?: string, dataUrl?: string | null): string {
  const clean = filename ? path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '') : ''
  if (clean && /\.(png|jpe?g|webp|gif|svg)$/i.test(clean)) return clean
  if (dataUrl) {
    if (dataUrl.startsWith('data:image/svg+xml')) return 'vector.svg'
    if (dataUrl.startsWith('data:image/jpeg')) return 'image.jpg'
    if (dataUrl.startsWith('data:image/webp')) return 'image.webp'
  }
  return 'image.png'
}

function countSvgGroups(svgText: string): number {
  const matches = svgText.match(/<g\b/gi)
  return matches ? matches.length : 0
}

/**
 * Summarize pipeline progress for a UI asset, strictly aligned with
 * `UI_STEPS` in `shared/pipelines.ts` (`create` -> `preview` -> `export`).
 */
export function summarizeUiProgress(
  input:
    | Pick<UiAssetView, 'activeVersionId' | 'imageUrl' | 'hasPreviewed' | 'hasExported' | 'lastAudit' | 'lastSyncedAt'>
    | {
        hasBaseImage?: boolean
        activeVersionId?: string | null
        imageUrl?: string | null
        hasPreviewed?: boolean
        hasExported?: boolean
        lastAudit?: UiAssetReadabilityAudit | null
        lastSyncedAt?: string | null
      }
): UiProgress {
  const hasAssets = Boolean(
    ('hasBaseImage' in input ? input.hasBaseImage : undefined) ??
      (input.activeVersionId || input.imageUrl)
  )
  return {
    hasAssets,
    hasPreviewed: hasAssets && Boolean(input.hasPreviewed || input.lastAudit),
    hasExported: hasAssets && Boolean(input.hasExported || input.lastSyncedAt),
  }
}

export function createUiStore(
  rootDir = DEFAULT_UI_DIR,
  options: { gameId?: string } = {}
) {
  const resolvedRoot = path.resolve(rootDir)
  const gameId = options.gameId

  const ensureRoot = () => {
    fs.mkdirSync(resolvedRoot, { recursive: true })
  }

  const getAssetDir = (rawId: string) => {
    if (hasUnsafeRawId(rawId)) {
      throw new Error('非法 UI 目录路径')
    }
    const safeId = sanitizeUiAssetId(rawId)
    const dir = assertInsideDir(resolvedRoot, path.join(resolvedRoot, safeId), {
      errorMessage: '非法 UI 目录路径',
    })
    return { safeId, dir }
  }

  const manifestPath = (dir: string) => path.join(dir, ASSET_MANIFEST_FILE)

  const getVersionStoreForDir = (dir: string): VersionStore<UiVersionMeta> =>
    createVersionStore<UiVersionMeta>(dir)

  const buildUrl = (assetId: string, versionId: string, relPath: string): string =>
    buildImmutableAssetUrl(gameId, 'ui', assetId, versionId, relPath)

  const readRecordFromDir = (dir: string): PersistedUiAssetRecord | null => {
    const mPath = manifestPath(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<PersistedUiAssetRecord>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeUiAssetId(String(parsed.id || path.basename(dir)))
      const category = normalizeCategory(parsed.category)
      const catMeta = UI_CATEGORY_META[category]
      const now = new Date().toISOString()
      return {
        version: 1,
        id,
        name: String(parsed.name || '未命名 UI 组件'),
        category,
        outputMode: parsed.outputMode === 'svg_layering' ? 'svg_layering' : 'png_rgba',
        aspectRatio: normalizeAspectRatio(parsed.aspectRatio, catMeta.aspectRatio),
        prompt: String(parsed.prompt || ''),
        paletteNote: parsed.paletteNote ? String(parsed.paletteNote) : undefined,
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        isPixelStyle: Boolean(parsed.isPixelStyle),
        suiteRefAssetId: parsed.suiteRefAssetId ? String(parsed.suiteRefAssetId) : null,
        sliceMargins: clampNineSliceMargins(parsed.sliceMargins, catMeta.defaultMargins),
        sliceMarginsCustomized: Boolean(parsed.sliceMarginsCustomized),
        suggestedSliceMargins: parsed.suggestedSliceMargins
          ? clampNineSliceMargins(parsed.suggestedSliceMargins, catMeta.defaultMargins)
          : null,
        statePreset: normalizeStatePreset(parsed.statePreset),
        hudLayout: normalizeUiHudLayout(parsed.hudLayout),
        lastAudit: parsed.lastAudit ?? null,
        hasPreviewed: Boolean(parsed.hasPreviewed),
        hasExported: Boolean(parsed.hasExported),
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : undefined,
        lastSyncedDir: typeof parsed.lastSyncedDir === 'string' ? parsed.lastSyncedDir : undefined,
        lineage: normalizeLineage(parsed.lineage),
        createdAt: String(parsed.createdAt || now),
        updatedAt: String(parsed.updatedAt || now),
      }
    } catch (err) {
      console.error(`[uiStore] Failed to parse manifest at ${mPath}:`, err)
      return null
    }
  }

  const writeRecord = (dir: string, record: PersistedUiAssetRecord): PersistedUiAssetRecord => {
    const next: PersistedUiAssetRecord = {
      ...record,
      updatedAt: new Date().toISOString(),
    }
    fs.mkdirSync(dir, { recursive: true })
    atomicWriteJson(manifestPath(dir), next)
    return next
  }

  const buildVersionInfo = (
    assetId: string,
    entry: VersionEntry<UiVersionMeta>,
    activeIdBySlot: Record<string, string | undefined>
  ): UiVersionInfo => {
    const imageRel = entry.files.image
    const svgRel = entry.files.svg
    const imageUrl = imageRel ? buildUrl(assetId, entry.id, imageRel) : undefined
    const svgUrl = svgRel ? buildUrl(assetId, entry.id, svgRel) : undefined
    const previewUrl = imageUrl || svgUrl
    const badges: string[] = []
    if (entry.slot === UI_BASE_SLOT) {
      if (entry.meta.outputMode === 'svg_layering' || svgUrl) {
        badges.push(
          typeof entry.meta.svgGroupCount === 'number' && entry.meta.svgGroupCount > 0
            ? `SVG ${entry.meta.svgGroupCount} 组`
            : 'SVG 分层'
        )
      } else {
        badges.push('透明 PNG')
      }
    } else if (entry.slot === UI_REFERENCE_SLOT) {
      badges.push('参考图')
    }
    return {
      id: entry.id,
      slot: entry.slot,
      number: entry.number,
      label: entry.label,
      createdAt: entry.createdAt,
      starred: entry.starred,
      isActive: activeIdBySlot[entry.slot] === entry.id,
      ...(entry.jobId ? { jobId: entry.jobId } : {}),
      ...(entry.meta.chromaSource ? { chromaSource: entry.meta.chromaSource } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      ...(previewUrl ? { previewUrl } : {}),
      ...(svgUrl ? { svgUrl } : {}),
      ...(entry.meta.outputMode ? { outputMode: entry.meta.outputMode } : {}),
      ...(typeof entry.meta.svgGroupCount === 'number'
        ? { svgGroupCount: entry.meta.svgGroupCount }
        : {}),
      ...(entry.meta.aspectRatio ? { aspectRatio: entry.meta.aspectRatio } : {}),
      ...(entry.meta.suggestedSliceMargins
        ? { suggestedSliceMargins: entry.meta.suggestedSliceMargins }
        : {}),
      ...(badges.length > 0 ? { badges } : {}),
      meta: entry.meta,
    }
  }

  const buildView = (dir: string, record: PersistedUiAssetRecord): UiAssetView => {
    const vStore = getVersionStoreForDir(dir)
    const activeBase = vStore.active(UI_BASE_SLOT)
    const activeRef = vStore.active(UI_REFERENCE_SLOT)
    const activeIdBySlot: Record<string, string | undefined> = {
      [UI_BASE_SLOT]: activeBase?.id,
      [UI_REFERENCE_SLOT]: activeRef?.id,
    }

    const allEntries = vStore.list()
    const versions = allEntries.map((entry) => buildVersionInfo(record.id, entry, activeIdBySlot))

    const baseImageRel = activeBase?.files.image
    const baseSvgRel = activeBase?.files.svg
    const svgUrl = activeBase && baseSvgRel ? buildUrl(record.id, activeBase.id, baseSvgRel) : undefined
    const imageUrl =
      activeBase && baseImageRel
        ? buildUrl(record.id, activeBase.id, baseImageRel)
        : svgUrl

    const refImageRel = activeRef?.files.image || (activeRef ? Object.values(activeRef.files)[0] : undefined)
    const referenceImageUrl =
      activeRef && refImageRel ? buildUrl(record.id, activeRef.id, refImageRel) : undefined

    const effectiveOutputMode: UiOutputMode =
      activeBase?.meta.outputMode === 'svg_layering' || Boolean(baseSvgRel)
        ? 'svg_layering'
        : record.outputMode
    const effectiveAspectRatio = activeBase?.meta.aspectRatio ?? record.aspectRatio
    const effectiveSvgGroupCount =
      typeof activeBase?.meta.svgGroupCount === 'number'
        ? activeBase.meta.svgGroupCount
        : undefined
    const suggestedSliceMargins =
      activeBase?.meta.suggestedSliceMargins ?? record.suggestedSliceMargins ?? null

    const progress = summarizeUiProgress({
      activeVersionId: activeBase?.id ?? null,
      imageUrl,
      hasPreviewed: record.hasPreviewed,
      hasExported: record.hasExported,
      lastAudit: record.lastAudit,
      lastSyncedAt: record.lastSyncedAt,
    })

    const baseVersionCount = versions.filter((v) => v.slot === UI_BASE_SLOT).length

    return {
      version: 1,
      id: record.id,
      name: record.name,
      category: record.category,
      outputMode: effectiveOutputMode,
      aspectRatio: effectiveAspectRatio,
      prompt: record.prompt,
      ...(record.paletteNote ? { paletteNote: record.paletteNote } : {}),
      stylePackId: record.stylePackId,
      isPixelStyle: record.isPixelStyle,
      file: baseImageRel || baseSvgRel || 'image.png',
      ...(imageUrl ? { imageUrl } : {}),
      ...(baseSvgRel ? { svgFile: baseSvgRel } : {}),
      ...(svgUrl ? { svgUrl } : {}),
      ...(typeof effectiveSvgGroupCount === 'number'
        ? { svgGroupCount: effectiveSvgGroupCount }
        : {}),
      sliceMargins: record.sliceMargins,
      lastAudit: record.lastAudit,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      activeVersionId: activeBase?.id ?? null,
      activeReferenceVersionId: activeRef?.id ?? null,
      ...(activeBase?.meta.chromaSource ? { chromaSource: activeBase.meta.chromaSource } : {}),
      ...(referenceImageUrl ? { referenceImageUrl } : {}),
      suiteRefAssetId: record.suiteRefAssetId ?? null,
      statePreset: record.statePreset,
      hudLayout: record.hudLayout ?? null,
      suggestedSliceMargins,
      hasPreviewed: Boolean(progress.hasPreviewed),
      hasExported: Boolean(progress.hasExported),
      ...(record.lastSyncedAt ? { lastSyncedAt: record.lastSyncedAt } : {}),
      ...(record.lastSyncedDir ? { lastSyncedDir: record.lastSyncedDir } : {}),
      lineage: record.lineage,
      progress,
      versionCount: baseVersionCount,
      versions,
    }
  }

  const toSummary = (view: UiAssetView): UiAssetSummary => ({
    id: view.id,
    name: view.name,
    category: view.category,
    outputMode: view.outputMode,
    aspectRatio: view.aspectRatio,
    stylePackId: view.stylePackId,
    isPixelStyle: view.isPixelStyle,
    ...(view.imageUrl ? { imageUrl: view.imageUrl, previewUrl: view.imageUrl } : {}),
    ...(view.svgUrl ? { svgUrl: view.svgUrl } : {}),
    ...(typeof view.svgGroupCount === 'number' ? { svgGroupCount: view.svgGroupCount } : {}),
    ...(view.chromaSource ? { chromaSource: view.chromaSource } : {}),
    activeVersionId: view.activeVersionId,
    sliceMargins: view.sliceMargins,
    statePreset: view.statePreset,
    hasSvg: Boolean(view.svgUrl),
    auditPassed: view.lastAudit ? Boolean(view.lastAudit.passed) : null,
    versionCount: view.versionCount,
    progress: view.progress,
    lineage: view.lineage,
    ...(view.lastSyncedAt ? { lastSyncedAt: view.lastSyncedAt } : {}),
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  })

  const listUiAssets = (filter?: { category?: UiAssetCategory }): UiAssetView[] => {
    ensureRoot()
    const entries = fs.readdirSync(resolvedRoot, { withFileTypes: true })
    const out: UiAssetView[] = []
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name.startsWith('_')) continue
      const dir = path.join(resolvedRoot, ent.name)
      const record = readRecordFromDir(dir)
      if (!record) continue
      if (filter?.category && record.category !== filter.category) continue
      out.push(buildView(dir, record))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const list = (filter?: { category?: UiAssetCategory }): UiAssetSummary[] =>
    listUiAssets(filter).map(toSummary)

  const loadUiAsset = (id: string): UiAssetView | null => {
    try {
      const { dir } = getAssetDir(id)
      const record = readRecordFromDir(dir)
      if (!record) return null
      return buildView(dir, record)
    } catch {
      return null
    }
  }

  const get = loadUiAsset

  const saveBaseVersion = (
    id: string,
    params: SaveUiBaseVersionInput
  ): { view: UiAssetView; version: VersionEntry<UiVersionMeta> } => {
    const { dir } = getAssetDir(id)
    const existing = readRecordFromDir(dir)
    if (!existing) throw new Error(`UI 资产 "${id}" 不存在。`)

    const files: Record<string, VersionFileInput> = {}
    let pngBuf: Buffer | null = null
    let svgText = params.svgText?.trim() ? params.svgText : undefined

    if (params.pngBuffer) {
      pngBuf = Buffer.isBuffer(params.pngBuffer)
        ? params.pngBuffer
        : Buffer.from(params.pngBuffer)
    } else if (params.imageDataUrl) {
      if (params.imageDataUrl.startsWith('data:image/svg+xml')) {
        if (!svgText) {
          svgText = decodeDataUrl(params.imageDataUrl).toString('utf8')
        }
      } else {
        pngBuf = decodeDataUrl(params.imageDataUrl)
      }
    }

    if (pngBuf) {
      const imageFilename = inferImageFilename(params.filename, params.imageDataUrl)
      files.image = { filename: imageFilename, data: pngBuf }
    }
    if (svgText) {
      files.svg = { filename: 'vector.svg', data: Buffer.from(svgText, 'utf8') }
    }

    if (Object.keys(files).length === 0) {
      throw new Error('保存 UI 版本时至少需要提供 PNG 图像或 SVG 内容。')
    }

    const catMeta = UI_CATEGORY_META[existing.category]
    const outputMode: UiOutputMode =
      params.outputMode === 'svg_layering' || Boolean(svgText)
        ? 'svg_layering'
        : 'png_rgba'
    const aspectRatio = normalizeAspectRatio(params.aspectRatio, existing.aspectRatio)
    const svgGroupCount =
      typeof params.svgGroupCount === 'number'
        ? params.svgGroupCount
        : svgText
          ? countSvgGroups(svgText)
          : undefined
    const suggestedMargins = params.suggestedSliceMargins
      ? clampNineSliceMargins(params.suggestedSliceMargins, catMeta.defaultMargins)
      : undefined

    const vStore = getVersionStoreForDir(dir)
    const version = vStore.add({
      slot: UI_BASE_SLOT,
      label:
        params.label?.trim() ||
        (outputMode === 'svg_layering' ? '矢量分层 UI 生成' : '透明光栅 UI 生成'),
      files,
      meta: {
        outputMode,
        aspectRatio,
        ...(typeof svgGroupCount === 'number' ? { svgGroupCount } : {}),
        ...(suggestedMargins ? { suggestedSliceMargins: suggestedMargins } : {}),
        ...(params.interactionId ? { interactionId: params.interactionId } : {}),
      },
      jobId: params.jobId,
      activate: params.activate,
      fallbackChroma: 'transparent',
    })

    const nextRecord: PersistedUiAssetRecord = {
      ...existing,
      outputMode,
      aspectRatio,
      ...(params.prompt !== undefined ? { prompt: params.prompt.trim() } : {}),
      ...(params.paletteNote !== undefined
        ? { paletteNote: params.paletteNote.trim() || undefined }
        : {}),
      ...(params.suiteRefAssetId !== undefined
        ? { suiteRefAssetId: params.suiteRefAssetId || null }
        : {}),
      ...(suggestedMargins ? { suggestedSliceMargins: suggestedMargins } : {}),
      ...(suggestedMargins &&
      params.applySuggestedMargins !== false &&
      !existing.sliceMarginsCustomized
        ? { sliceMargins: suggestedMargins }
        : {}),
    }
    const savedRecord = writeRecord(dir, nextRecord)
    return {
      view: buildView(dir, savedRecord),
      version,
    }
  }

  const saveReferenceVersion = (
    id: string,
    params: SaveUiReferenceVersionInput
  ): { view: UiAssetView; version: VersionEntry<UiVersionMeta> } => {
    const { dir } = getAssetDir(id)
    const existing = readRecordFromDir(dir)
    if (!existing) throw new Error(`UI 资产 "${id}" 不存在。`)

    const buf = Buffer.isBuffer(params.buffer) ? params.buffer : Buffer.from(params.buffer)
    const filename = inferImageFilename(params.filename)
    const vStore = getVersionStoreForDir(dir)
    const version = vStore.add({
      slot: UI_REFERENCE_SLOT,
      label: params.label?.trim() || '上传 UI 参考图',
      files: {
        image: { filename, data: buf },
      },
      jobId: params.jobId,
      fallbackChroma: 'transparent',
    })
    const savedRecord = writeRecord(dir, existing)
    return {
      view: buildView(dir, savedRecord),
      version,
    }
  }

  const createUiAsset = (input: CreateUiAssetInput): UiAssetView => {
    ensureRoot()
    const category = normalizeCategory(input.category)
    const catMeta = UI_CATEGORY_META[category]
    const baseId = sanitizeUiAssetId(
      input.id || `${category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
    )
    let safeId = baseId
    let suffix = 2
    while (fs.existsSync(path.join(resolvedRoot, safeId))) {
      safeId = `${baseId}_${suffix++}`
    }
    const { dir } = getAssetDir(safeId)

    const now = new Date().toISOString()
    const hasCustomMargins = Boolean(input.sliceMargins)
    const suggestedSliceMargins = input.suggestedSliceMargins
      ? clampNineSliceMargins(input.suggestedSliceMargins, catMeta.defaultMargins)
      : null
    const record: PersistedUiAssetRecord = {
      version: 1,
      id: safeId,
      name: input.name.trim() || '新建 UI 组件',
      category,
      outputMode: input.outputMode === 'svg_layering' ? 'svg_layering' : 'png_rgba',
      aspectRatio: normalizeAspectRatio(input.aspectRatio, catMeta.aspectRatio),
      prompt: (input.prompt || '').trim(),
      paletteNote: input.paletteNote?.trim() || undefined,
      stylePackId: input.stylePackId ?? null,
      isPixelStyle: Boolean(input.isPixelStyle),
      suiteRefAssetId: input.suiteRefAssetId ?? null,
      sliceMargins: clampNineSliceMargins(
        input.sliceMargins ?? suggestedSliceMargins,
        catMeta.defaultMargins
      ),
      sliceMarginsCustomized: hasCustomMargins,
      suggestedSliceMargins,
      statePreset: normalizeStatePreset(input.statePreset),
      hudLayout: normalizeUiHudLayout(input.hudLayout),
      lastAudit: input.lastAudit ?? null,
      hasPreviewed: Boolean(input.lastAudit),
      hasExported: false,
      lineage: normalizeLineage(input.lineage),
      createdAt: now,
      updatedAt: now,
    }

    const written = writeRecord(dir, record)

    if (input.pngBuffer || input.imageDataUrl || (input.svgText && input.svgText.trim())) {
      return saveBaseVersion(written.id, {
        pngBuffer: input.pngBuffer,
        imageDataUrl: input.imageDataUrl,
        filename: input.filename,
        svgText: input.svgText,
        svgGroupCount: input.svgGroupCount,
        outputMode: written.outputMode,
        aspectRatio: written.aspectRatio,
        suggestedSliceMargins: input.suggestedSliceMargins,
        applySuggestedMargins: !hasCustomMargins,
        label: input.versionLabel || '初始 UI 组件',
        jobId: input.jobId,
      }).view
    }

    return buildView(dir, written)
  }

  const create = createUiAsset

  const updateUiAsset = (id: string, patch: UpdateUiAssetPatch): UiAssetView => {
    const { dir } = getAssetDir(id)
    const existing = readRecordFromDir(dir)
    if (!existing) throw new Error(`UI 资产 "${id}" 不存在。`)

    const nextCategory =
      patch.category !== undefined ? normalizeCategory(patch.category) : existing.category
    const catMeta = UI_CATEGORY_META[nextCategory]
    const categoryChanged = nextCategory !== existing.category

    const nextMargins = patch.sliceMargins
      ? clampNineSliceMargins(patch.sliceMargins, existing.sliceMargins)
      : categoryChanged && !existing.sliceMarginsCustomized
        ? clampNineSliceMargins(catMeta.defaultMargins)
        : existing.sliceMargins

    const nextAspectRatio =
      patch.aspectRatio !== undefined
        ? normalizeAspectRatio(patch.aspectRatio, catMeta.aspectRatio)
        : categoryChanged
          ? catMeta.aspectRatio
          : existing.aspectRatio

    const merged: PersistedUiAssetRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      category: nextCategory,
      outputMode:
        patch.outputMode !== undefined
          ? patch.outputMode === 'svg_layering'
            ? 'svg_layering'
            : 'png_rgba'
          : existing.outputMode,
      aspectRatio: nextAspectRatio,
      prompt: patch.prompt !== undefined ? patch.prompt.trim() : existing.prompt,
      paletteNote:
        patch.paletteNote !== undefined
          ? patch.paletteNote.trim() || undefined
          : existing.paletteNote,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : existing.stylePackId,
      isPixelStyle:
        patch.isPixelStyle !== undefined ? Boolean(patch.isPixelStyle) : existing.isPixelStyle,
      suiteRefAssetId:
        patch.suiteRefAssetId !== undefined
          ? patch.suiteRefAssetId || null
          : existing.suiteRefAssetId,
      sliceMargins: nextMargins,
      sliceMarginsCustomized: patch.sliceMargins
        ? true
        : existing.sliceMarginsCustomized,
      suggestedSliceMargins:
        patch.suggestedSliceMargins !== undefined
          ? patch.suggestedSliceMargins
            ? clampNineSliceMargins(patch.suggestedSliceMargins, catMeta.defaultMargins)
            : null
          : existing.suggestedSliceMargins,
      statePreset:
        patch.statePreset !== undefined
          ? normalizeStatePreset(patch.statePreset)
          : existing.statePreset,
      hudLayout:
        patch.hudLayout !== undefined
          ? normalizeUiHudLayout(patch.hudLayout, existing.hudLayout)
          : existing.hudLayout,
      lastAudit: patch.lastAudit !== undefined ? patch.lastAudit : existing.lastAudit,
      hasPreviewed:
        patch.hasPreviewed !== undefined
          ? Boolean(patch.hasPreviewed)
          : Boolean(existing.hasPreviewed || patch.lastAudit || patch.sliceMargins || patch.hudLayout),
      hasExported:
        patch.hasExported !== undefined ? Boolean(patch.hasExported) : existing.hasExported,
      lineage:
        patch.lineage !== undefined ? normalizeLineage(patch.lineage) : existing.lineage,
    }

    const written = writeRecord(dir, merged)
    return buildView(dir, written)
  }

  const update = updateUiAsset

  const rename = (id: string, name: string): UiAssetView => {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('UI 组件名称不能为空。')
    return updateUiAsset(id, { name: trimmed })
  }

  const replaceUiImage = (
    id: string,
    imageDataUrl: string,
    label = '超分/覆盖 UI 图'
  ): UiAssetView => {
    const existing = loadUiAsset(id)
    if (!existing) throw new Error(`UI 资产 "${id}" 不存在。`)
    return saveBaseVersion(existing.id, {
      imageDataUrl,
      outputMode: 'png_rgba',
      aspectRatio: existing.aspectRatio,
      applySuggestedMargins: false,
      label,
    }).view
  }

  const countBaseVersions = (id: string): number => {
    try {
      const { dir } = getAssetDir(id)
      const vStore = getVersionStoreForDir(dir)
      return vStore.list(UI_BASE_SLOT).length
    } catch {
      return 0
    }
  }

  const restorePreviousBaseVersion = (id: string): UiAssetView | null => {
    const { dir } = getAssetDir(id)
    const record = readRecordFromDir(dir)
    if (!record) return null
    const vStore = getVersionStoreForDir(dir)
    const active = vStore.active(UI_BASE_SLOT)
    const entries = vStore.list(UI_BASE_SLOT)
    const previous = entries.find((e) => e.id !== active?.id)
    if (!previous) return null
    vStore.activate(previous.id)
    const updated = writeRecord(dir, {
      ...record,
      ...(previous.meta.outputMode ? { outputMode: previous.meta.outputMode } : {}),
      ...(previous.meta.aspectRatio ? { aspectRatio: previous.meta.aspectRatio } : {}),
    })
    return buildView(dir, updated)
  }

  const activateVersion = (id: string, versionId: string): UiAssetView => {
    const { dir } = getAssetDir(id)
    const record = readRecordFromDir(dir)
    if (!record) throw new Error(`UI 资产 "${id}" 不存在。`)
    const vStore = getVersionStoreForDir(dir)
    const activated = vStore.activate(versionId)
    const nextRecord: PersistedUiAssetRecord = {
      ...record,
      ...(activated.slot === UI_BASE_SLOT && activated.meta.outputMode
        ? { outputMode: activated.meta.outputMode }
        : {}),
      ...(activated.slot === UI_BASE_SLOT && activated.meta.aspectRatio
        ? { aspectRatio: activated.meta.aspectRatio }
        : {}),
    }
    const updated = writeRecord(dir, nextRecord)
    return buildView(dir, updated)
  }

  const starVersion = (id: string, versionId: string, starred?: boolean): UiAssetView => {
    const { dir } = getAssetDir(id)
    const record = readRecordFromDir(dir)
    if (!record) throw new Error(`UI 资产 "${id}" 不存在。`)
    const vStore = getVersionStoreForDir(dir)
    vStore.star(versionId, starred)
    return buildView(dir, record)
  }

  const deleteVersion = (id: string, versionId: string): UiAssetView => {
    const { dir } = getAssetDir(id)
    const record = readRecordFromDir(dir)
    if (!record) throw new Error(`UI 资产 "${id}" 不存在。`)
    const vStore = getVersionStoreForDir(dir)
    vStore.remove(versionId)
    return buildView(dir, record)
  }

  const deleteUiAsset = (id: string): boolean => {
    const { dir } = getAssetDir(id)
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    return true
  }

  const syncExport = (id: string | null, input: UiSyncExportInput): SyncExportResult => {
    const targetIds = new Set<string>()
    if (id) targetIds.add(id)
    for (const extraId of input.assetIds || []) {
      if (extraId) targetIds.add(extraId)
    }

    let primaryName = 'ui_kit'
    if (id) {
      const primary = loadUiAsset(id)
      if (!primary) throw new Error(`UI 资产 "${id}" 不存在。`)
      primaryName = primary.name
    }

    return syncFilesToDisk({
      targetDir: input.targetDir,
      createSubfolder: input.createSubfolder,
      subfolderSlug: input.subfolderSlug || primaryName,
      files: input.files,
      onSynced: ({ outputDir, syncedAt }) => {
        for (const assetId of targetIds) {
          try {
            const { dir } = getAssetDir(assetId)
            const record = readRecordFromDir(dir)
            if (!record) continue
            writeRecord(dir, {
              ...record,
              hasExported: true,
              lastSyncedAt: syncedAt,
              lastSyncedDir: outputDir,
            })
          } catch {
            // Skip invalid IDs in batch metadata stamp
          }
        }
      },
    })
  }

  const getVersionStore = (id: string): VersionStore<UiVersionMeta> | null => {
    try {
      const { dir } = getAssetDir(id)
      if (!fs.existsSync(manifestPath(dir))) return null
      return getVersionStoreForDir(dir)
    } catch {
      return null
    }
  }

  const resolveAssetFile = (
    id: string,
    versionId: string,
    relPath: string
  ): { absPath: string; mimeType: string } | null => {
    if (hasUnsafeRawId(id)) {
      throw new Error('访问路径越界，已拒绝操作。')
    }
    const { dir } = getAssetDir(id)
    if (!fs.existsSync(manifestPath(dir))) return null
    const vStore = getVersionStoreForDir(dir)
    return vStore.resolveFile(versionId, relPath)
  }

  const resolveActiveFile = (
    id: string,
    slot: UiSlot = UI_BASE_SLOT,
    fileKey = 'image'
  ): { versionId: string; relPath: string; absPath: string; mimeType: string } | null => {
    const vStore = getVersionStore(id)
    if (!vStore) return null
    const active = vStore.active(slot)
    if (!active) return null
    const relPath = active.files[fileKey] || active.files.image || Object.values(active.files)[0]
    if (!relPath) return null
    const resolved = vStore.resolveFile(active.id, relPath)
    if (!resolved) return null
    return {
      versionId: active.id,
      relPath,
      absPath: resolved.absPath,
      mimeType: resolved.mimeType,
    }
  }

  const readActiveFileBuffer = (
    id: string,
    slot: UiSlot = UI_BASE_SLOT,
    fileKey = 'image'
  ): { versionId: string; buffer: Buffer; mimeType: string } | null => {
    const resolved = resolveActiveFile(id, slot, fileKey)
    if (!resolved) return null
    return {
      versionId: resolved.versionId,
      buffer: fs.readFileSync(resolved.absPath),
      mimeType: resolved.mimeType,
    }
  }

  const readVersionDataUrl = (
    id: string,
    slot: UiSlot,
    versionId?: string | null,
    fileKey = 'image'
  ): string | null => {
    const vStore = getVersionStore(id)
    if (!vStore) return null
    const entry = versionId ? vStore.get(versionId) : vStore.active(slot)
    if (!entry) return null
    const relPath = entry.files[fileKey] || entry.files.image || Object.values(entry.files)[0]
    if (!relPath) return null
    const resolved = vStore.resolveFile(entry.id, relPath)
    if (!resolved) return null
    const buf = fs.readFileSync(resolved.absPath)
    return `data:${resolved.mimeType};base64,${buf.toString('base64')}`
  }

  const readBaseImageDataUrl = (id: string, versionId?: string | null): string | null =>
    readVersionDataUrl(id, UI_BASE_SLOT, versionId, 'image')

  const readReferenceImageDataUrl = (id: string, versionId?: string | null): string | null =>
    readVersionDataUrl(id, UI_REFERENCE_SLOT, versionId, 'image')

  return {
    list,
    listUiAssets,
    get,
    loadUiAsset,
    create,
    createUiAsset,
    update,
    updateUiAsset,
    rename,
    saveBaseVersion,
    saveReferenceVersion,
    replaceUiImage,
    countBaseVersions,
    restorePreviousBaseVersion,
    activateVersion,
    starVersion,
    deleteVersion,
    deleteUiAsset,
    syncExport,
    getVersionStore,
    resolveAssetFile,
    resolveActiveFile,
    readActiveFileBuffer,
    readBaseImageDataUrl,
    readReferenceImageDataUrl,
  }
}

export type UiStore = ReturnType<typeof createUiStore>

export const uiStore = createUiStore()

// ============================================================================
// Asset Registry Entry (`server/assets/registry.ts`)
// ============================================================================

function getUiStoreForAssetContext(ctx: AssetScopeContext): UiStore {
  if (ctx.scope.kind !== 'game') {
    throw new Error('UI 资产必须指定游戏项目作用域（gameId）。')
  }
  const gamesRoot = path.resolve(ctx.gamesRootDir ?? DEFAULT_GAMES_DIR)
  const safeGameId = sanitizeId(ctx.scope.gameId, 'game', 48)
  const gameDir = assertInsideDir(gamesRoot, path.join(gamesRoot, safeGameId), {
    errorMessage: '非法游戏项目目录路径。',
  })
  const uiDir = assertInsideDir(gameDir, path.join(gameDir, 'ui_assets'), {
    errorMessage: '非法 UI 资产目录路径。',
  })
  return createUiStore(uiDir, { gameId: safeGameId })
}

export function createUiAssetRegistryEntry(): AssetRegistryEntry {
  return {
    kind: 'ui',
    workshop: 'ui',
    label: 'UI 组件',
    scopeKind: 'game',
    primarySlot: UI_BASE_SLOT,
    exportSlots: [UI_BASE_SLOT],
    store: {
      list(ctx): AssetListSummary[] {
        return getUiStoreForAssetContext(ctx)
          .list()
          .map((summary) => ({
            id: summary.id,
            name: summary.name,
            updatedAt: summary.updatedAt,
            previewUrl: summary.previewUrl,
            lineage: summary.lineage || [],
          }))
      },
      exists(ctx, id) {
        if (hasUnsafeRawId(id)) return false
        return Boolean(getUiStoreForAssetContext(ctx).get(id))
      },
      rename(ctx, id, name) {
        return getUiStoreForAssetContext(ctx).rename(id, name)
      },
      remove(ctx, id) {
        return getUiStoreForAssetContext(ctx).deleteUiAsset(id)
      },
      resolveVersionFile(ctx, id, versionId, relPath) {
        return getUiStoreForAssetContext(ctx).resolveAssetFile(id, versionId, relPath)
      },
      getVersionStore(ctx, id) {
        return getUiStoreForAssetContext(ctx).getVersionStore(id)
      },
    },
  }
}

export const uiAssetRegistryEntry: AssetRegistryEntry = createUiAssetRegistryEntry()
