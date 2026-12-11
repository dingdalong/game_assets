/**
 * Folder-based local UI Workshop asset store (`ui_assets/<id>/`).
 * Persists structured metadata (`ui.json`) alongside:
 * - `base.png` (native transparent RGBA PNG or flattened preview of `svg_layering`)
 * - `vector.svg` (optional editable layered `image/svg+xml` returned by Nano Banana 3 `svg_layering`)
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  UI_CATEGORY_META,
  type NineSliceMargins,
  type UiAsset,
  type UiAssetCategory,
  type UiAssetReadabilityAudit,
  type UiOutputMode,
} from '../../shared/types.js'
import {
  listAssetSnapshots,
  recordAssetFileSnapshot,
  restoreAssetFileSnapshot,
} from './historyUtils.js'

const DEFAULT_UI_DIR = path.join(process.cwd(), 'ui_assets')

export function sanitizeUiAssetId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || `ui_${Date.now().toString(36)}`
}

export function clampNineSliceMargins(m?: Partial<NineSliceMargins> | null, fallback?: NineSliceMargins): NineSliceMargins {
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

function atomicWriteFile(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, filePath)
}

function decodeDataUrlOrBase64(dataUrlOrB64: string): Buffer {
  const commaIdx = dataUrlOrB64.indexOf(',')
  const payload =
    dataUrlOrB64.startsWith('data:') && commaIdx >= 0
      ? dataUrlOrB64.slice(commaIdx + 1)
      : dataUrlOrB64
  return Buffer.from(payload, 'base64')
}

export interface CreateUiAssetInput {
  id?: string
  name: string
  category: UiAssetCategory
  outputMode?: UiOutputMode
  aspectRatio?: '1:1' | '4:3' | '16:9' | '4:1'
  prompt: string
  paletteNote?: string
  stylePackId?: string | null
  isPixelStyle?: boolean
  imageDataUrl: string
  svgText?: string | null
  svgGroupCount?: number
  sliceMargins?: Partial<NineSliceMargins>
  lastAudit?: UiAssetReadabilityAudit | null
}

export interface UpdateUiAssetPatch {
  name?: string
  stylePackId?: string | null
  sliceMargins?: Partial<NineSliceMargins>
  lastAudit?: UiAssetReadabilityAudit | null
}

export function createUiStore(
  rootDir = DEFAULT_UI_DIR,
  options: { gameId?: string } = {}
) {
  const gameQueryPrefix = options.gameId ? `gameId=${encodeURIComponent(options.gameId)}&` : ''
  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getAssetDir = (rawId: string) => {
    const safeId = sanitizeUiAssetId(rawId)
    const dir = path.resolve(rootDir, safeId)
    const resolvedRoot = path.resolve(rootDir)
    if (!dir.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new Error('非法 UI 目录路径')
    }
    return { safeId, dir }
  }

  const manifestPath = (dir: string) => path.join(dir, 'ui.json')

  const hydrateUrls = (asset: UiAsset): UiAsset => {
    const ver = encodeURIComponent(asset.updatedAt)
    const base = `/api/ui-assets/${encodeURIComponent(asset.id)}/asset`
    const qs = `?${gameQueryPrefix}v=${ver}`
    return {
      ...asset,
      imageUrl: asset.file ? `${base}/${asset.file}${qs}` : undefined,
      svgUrl: asset.svgFile ? `${base}/${asset.svgFile}${qs}` : undefined,
    }
  }

  const stripTransientUrls = (asset: UiAsset): UiAsset => {
    const { imageUrl: _iu, svgUrl: _su, ...rest } = asset
    return rest
  }

  const readAssetFromDir = (dir: string): UiAsset | null => {
    const mPath = manifestPath(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<UiAsset>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeUiAssetId(String(parsed.id || path.basename(dir)))
      const category: UiAssetCategory =
        parsed.category === 'panel' ||
        parsed.category === 'button' ||
        parsed.category === 'bar_frame' ||
        parsed.category === 'slot_frame'
          ? parsed.category
          : 'panel'
      const catMeta = UI_CATEGORY_META[category]
      const asset: UiAsset = {
        version: 1,
        id,
        name: String(parsed.name || '未命名 UI 组件'),
        category,
        outputMode: parsed.outputMode === 'svg_layering' ? 'svg_layering' : 'png_rgba',
        aspectRatio:
          parsed.aspectRatio === '1:1' ||
          parsed.aspectRatio === '4:3' ||
          parsed.aspectRatio === '16:9' ||
          parsed.aspectRatio === '4:1'
            ? parsed.aspectRatio
            : catMeta.aspectRatio,
        prompt: String(parsed.prompt || ''),
        paletteNote: parsed.paletteNote ? String(parsed.paletteNote) : undefined,
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        isPixelStyle: Boolean(parsed.isPixelStyle),
        file: String(parsed.file || 'base.png'),
        svgFile: parsed.svgFile ? String(parsed.svgFile) : undefined,
        svgGroupCount: typeof parsed.svgGroupCount === 'number' ? parsed.svgGroupCount : undefined,
        sliceMargins: clampNineSliceMargins(parsed.sliceMargins, catMeta.defaultMargins),
        lastAudit: parsed.lastAudit ?? null,
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      }
      return hydrateUrls(asset)
    } catch {
      return null
    }
  }

  const writeAsset = (dir: string, asset: UiAsset): UiAsset => {
    const updated: UiAsset = {
      ...stripTransientUrls(asset),
      updatedAt: new Date().toISOString(),
    }
    atomicWriteFile(manifestPath(dir), `${JSON.stringify(updated, null, 2)}\n`)
    return hydrateUrls(updated)
  }

  const listUiAssets = (): UiAsset[] => {
    ensureRoot()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const out: UiAsset[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const loaded = readAssetFromDir(path.join(rootDir, ent.name))
      if (loaded) out.push(loaded)
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadUiAsset = (id: string): UiAsset | null => {
    try {
      const { dir } = getAssetDir(id)
      return readAssetFromDir(dir)
    } catch {
      return null
    }
  }

  const createUiAsset = (input: CreateUiAssetInput): UiAsset => {
    ensureRoot()
    const catMeta = UI_CATEGORY_META[input.category]
    const baseId = sanitizeUiAssetId(
      input.id || `${input.category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
    )
    let safeId = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, safeId))) {
      safeId = `${baseId}_${suffix++}`
    }
    const { dir } = getAssetDir(safeId)
    const relFile = 'base.png'
    atomicWriteFile(path.join(dir, relFile), decodeDataUrlOrBase64(input.imageDataUrl))

    let svgFile: string | undefined
    if (input.svgText && input.svgText.trim()) {
      svgFile = 'vector.svg'
      atomicWriteFile(path.join(dir, svgFile), input.svgText)
    }

    const now = new Date().toISOString()
    const raw: UiAsset = {
      version: 1,
      id: safeId,
      name: input.name.trim() || '新建 UI 组件',
      category: input.category,
      outputMode: input.outputMode === 'svg_layering' ? 'svg_layering' : 'png_rgba',
      aspectRatio: input.aspectRatio || catMeta.aspectRatio,
      prompt: input.prompt.trim(),
      paletteNote: input.paletteNote?.trim() || undefined,
      stylePackId: input.stylePackId ?? null,
      isPixelStyle: Boolean(input.isPixelStyle),
      file: relFile,
      svgFile,
      svgGroupCount: input.svgGroupCount,
      sliceMargins: clampNineSliceMargins(input.sliceMargins, catMeta.defaultMargins),
      lastAudit: input.lastAudit ?? null,
      createdAt: now,
      updatedAt: now,
    }
    return writeAsset(dir, raw)
  }

  const updateUiAsset = (id: string, patch: UpdateUiAssetPatch): UiAsset => {
    const existing = loadUiAsset(id)
    if (!existing) throw new Error('UI 资产不存在')
    const { dir } = getAssetDir(existing.id)
    const merged: UiAsset = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : existing.stylePackId,
      sliceMargins: patch.sliceMargins
        ? clampNineSliceMargins(patch.sliceMargins, existing.sliceMargins)
        : existing.sliceMargins,
      lastAudit: patch.lastAudit !== undefined ? patch.lastAudit : existing.lastAudit,
    }
    return writeAsset(dir, merged)
  }

  const replaceUiImage = (
    id: string,
    imageDataUrl: string,
    label = '超分/覆盖UI图前自动留档'
  ): UiAsset => {
    const existing = loadUiAsset(id)
    if (!existing) throw new Error('UI 资产不存在')
    const { dir } = getAssetDir(existing.id)
    recordAssetFileSnapshot(dir, existing.file, label)
    atomicWriteFile(path.join(dir, existing.file), decodeDataUrlOrBase64(imageDataUrl))
    return writeAsset(dir, existing)
  }

  const countUiSnapshots = (id: string): number => {
    try {
      const { dir } = getAssetDir(id)
      return listAssetSnapshots(dir, 'base.png').length
    } catch {
      return 0
    }
  }

  const restoreUiSnapshot = (id: string): UiAsset | null => {
    const existing = loadUiAsset(id)
    if (!existing) return null
    const { dir } = getAssetDir(existing.id)
    const restored = restoreAssetFileSnapshot(dir, existing.file)
    if (!restored) return null
    return writeAsset(dir, existing)
  }

  const deleteUiAsset = (id: string): void => {
    const { dir } = getAssetDir(id)
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  const resolveAssetPath = (id: string, relPath: string): string | null => {
    const { dir } = getAssetDir(id)
    const normalized = relPath.replace(/^\/+/, '')
    if (!normalized || normalized.includes('..')) return null
    const full = path.resolve(dir, normalized)
    if (!full.startsWith(`${dir}${path.sep}`)) return null
    return fs.existsSync(full) ? full : null
  }

  const readBaseImageDataUrl = (id: string): string | null => {
    const loaded = loadUiAsset(id)
    if (!loaded) return null
    const full = resolveAssetPath(loaded.id, loaded.file)
    if (!full) return null
    return `data:image/png;base64,${fs.readFileSync(full).toString('base64')}`
  }

  return {
    listUiAssets,
    loadUiAsset,
    createUiAsset,
    updateUiAsset,
    replaceUiImage,
    countUiSnapshots,
    restoreUiSnapshot,
    deleteUiAsset,
    resolveAssetPath,
    readBaseImageDataUrl,
  }
}

export const uiStore = createUiStore()
