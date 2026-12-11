/**
 * Folder-based local Prop & Icon Workshop asset store (`props/<id>/`).
 * Persists structured metadata (`prop.json`) alongside:
 * - `base.png` (standalone transparent world prop / inventory icon / skill icon)
 * - `variants/<variantId>.png` (pixel-aligned state variants such as open chest / lit shrine / awakened skill)
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  PerspectiveMode,
  PropIconAsset,
  PropIconCategory,
  PropIconReadabilityAudit,
  PropIconVariant,
  PropRarityTier,
  SkillIconFraming,
} from '../../shared/types.js'
import {
  listAssetSnapshots,
  recordAssetFileSnapshot,
  restoreAssetFileSnapshot,
} from './historyUtils.js'

const DEFAULT_PROPS_DIR = path.join(process.cwd(), 'props')

export function sanitizePropId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || `prop_${Date.now().toString(36)}`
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

export interface CreatePropAssetInput {
  id?: string
  name: string
  category: PropIconCategory
  framing?: SkillIconFraming
  rarityHint?: PropRarityTier
  worldHeightRatio?: number
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  fps?: number
  prompt: string
  paletteNote?: string
  stylePackId?: string | null
  perspective?: PerspectiveMode
  isPixelStyle?: boolean
  imageDataUrl: string
  lastAudit?: PropIconReadabilityAudit | null
}

export interface UpdatePropAssetPatch {
  name?: string
  rarityHint?: PropRarityTier
  stylePackId?: string | null
  worldHeightRatio?: number
  lastAudit?: PropIconReadabilityAudit | null
}

export function createPropStore(
  rootDir = DEFAULT_PROPS_DIR,
  options: { gameId?: string } = {}
) {
  const gameQueryPrefix = options.gameId ? `gameId=${encodeURIComponent(options.gameId)}&` : ''
  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getPropDir = (rawId: string) => {
    const safeId = sanitizePropId(rawId)
    const dir = path.resolve(rootDir, safeId)
    const resolvedRoot = path.resolve(rootDir)
    if (!dir.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new Error('非法道具目录路径')
    }
    return { safeId, dir }
  }

  const manifestPath = (dir: string) => path.join(dir, 'prop.json')

  const hydrateUrls = (asset: PropIconAsset): PropIconAsset => {
    const ver = encodeURIComponent(asset.updatedAt)
    const base = `/api/props/${encodeURIComponent(asset.id)}/asset`
    const qs = `?${gameQueryPrefix}v=${ver}`
    return {
      ...asset,
      imageUrl: asset.file ? `${base}/${asset.file}${qs}` : undefined,
      variants: (asset.variants || []).map((v) => ({
        ...v,
        imageUrl: `${base}/${v.file}${qs}`,
      })),
    }
  }

  const stripTransientUrls = (asset: PropIconAsset): PropIconAsset => {
    const { imageUrl: _iu, ...rest } = asset
    return {
      ...rest,
      variants: (rest.variants || []).map(({ imageUrl: _vu, ...v }) => v),
    }
  }

  const readAssetFromDir = (dir: string): PropIconAsset | null => {
    const mPath = manifestPath(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<PropIconAsset>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizePropId(String(parsed.id || path.basename(dir)))
      const category: PropIconCategory =
        parsed.category === 'world_prop' ||
        parsed.category === 'inventory_icon' ||
        parsed.category === 'skill_icon' ||
        parsed.category === 'vfx_sheet'
          ? parsed.category
          : 'inventory_icon'
      const framing: SkillIconFraming =
        parsed.framing === 'full_bleed' ? 'full_bleed' : 'transparent_emblem'
      const rarityHint: PropRarityTier =
        parsed.rarityHint === 'none' ||
        parsed.rarityHint === 'common' ||
        parsed.rarityHint === 'rare' ||
        parsed.rarityHint === 'epic' ||
        parsed.rarityHint === 'legendary'
          ? parsed.rarityHint
          : 'rare'
      const asset: PropIconAsset = {
        version: 1,
        id,
        name: String(parsed.name || '未命名道具'),
        category,
        framing,
        rarityHint,
        worldHeightRatio:
          typeof parsed.worldHeightRatio === 'number' && Number.isFinite(parsed.worldHeightRatio)
            ? Math.max(0.15, Math.min(3.5, parsed.worldHeightRatio))
            : category === 'world_prop'
              ? 0.55
              : undefined,
        sheetCols:
          category === 'vfx_sheet'
            ? Math.max(2, Math.min(16, Math.round(Number(parsed.sheetCols) || 6)))
            : undefined,
        sheetRows:
          category === 'vfx_sheet'
            ? Math.max(1, Math.min(4, Math.round(Number(parsed.sheetRows) || 1)))
            : undefined,
        frameCount:
          category === 'vfx_sheet'
            ? Math.max(2, Math.min(16, Math.round(Number(parsed.frameCount) || 6)))
            : undefined,
        fps:
          category === 'vfx_sheet'
            ? Math.max(4, Math.min(24, Math.round(Number(parsed.fps) || 10)))
            : undefined,
        prompt: String(parsed.prompt || ''),
        paletteNote: parsed.paletteNote ? String(parsed.paletteNote) : undefined,
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        perspective: (parsed.perspective as PerspectiveMode) || 'topdown_34',
        isPixelStyle: Boolean(parsed.isPixelStyle),
        file: String(parsed.file || 'base.png'),
        variants: Array.isArray(parsed.variants) ? parsed.variants : [],
        lastAudit: parsed.lastAudit ?? null,
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      }
      return hydrateUrls(asset)
    } catch {
      return null
    }
  }

  const writeAsset = (dir: string, asset: PropIconAsset): PropIconAsset => {
    const updated: PropIconAsset = {
      ...stripTransientUrls(asset),
      updatedAt: new Date().toISOString(),
    }
    atomicWriteFile(manifestPath(dir), `${JSON.stringify(updated, null, 2)}\n`)
    return hydrateUrls(updated)
  }

  const listProps = (): PropIconAsset[] => {
    ensureRoot()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const out: PropIconAsset[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const loaded = readAssetFromDir(path.join(rootDir, ent.name))
      if (loaded) out.push(loaded)
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadProp = (id: string): PropIconAsset | null => {
    try {
      const { dir } = getPropDir(id)
      return readAssetFromDir(dir)
    } catch {
      return null
    }
  }

  const createProp = (input: CreatePropAssetInput): PropIconAsset => {
    ensureRoot()
    const baseId = sanitizePropId(
      input.id || `${input.category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
    )
    let safeId = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, safeId))) {
      safeId = `${baseId}_${suffix++}`
    }
    const { dir } = getPropDir(safeId)
    const relFile = 'base.png'
    atomicWriteFile(path.join(dir, relFile), decodeDataUrlOrBase64(input.imageDataUrl))
    const now = new Date().toISOString()
    const raw: PropIconAsset = {
      version: 1,
      id: safeId,
      name: input.name.trim() || '新建道具图标',
      category: input.category,
      framing:
        input.category === 'skill_icon'
          ? input.framing || 'full_bleed'
          : 'transparent_emblem',
      rarityHint: input.rarityHint || 'rare',
      worldHeightRatio:
        typeof input.worldHeightRatio === 'number' && Number.isFinite(input.worldHeightRatio)
          ? Math.max(0.15, Math.min(3.5, input.worldHeightRatio))
          : input.category === 'world_prop'
            ? 0.55
            : undefined,
      sheetCols: input.category === 'vfx_sheet' ? input.sheetCols || input.frameCount || 6 : undefined,
      sheetRows: input.category === 'vfx_sheet' ? input.sheetRows || 1 : undefined,
      frameCount: input.category === 'vfx_sheet' ? input.frameCount || input.sheetCols || 6 : undefined,
      fps: input.category === 'vfx_sheet' ? input.fps || 10 : undefined,
      prompt: input.prompt.trim(),
      paletteNote: input.paletteNote?.trim() || undefined,
      stylePackId: input.stylePackId ?? null,
      perspective: input.perspective || 'topdown_34',
      isPixelStyle: Boolean(input.isPixelStyle),
      file: relFile,
      variants: [],
      lastAudit: input.lastAudit ?? null,
      createdAt: now,
      updatedAt: now,
    }
    return writeAsset(dir, raw)
  }

  const updateProp = (id: string, patch: UpdatePropAssetPatch): PropIconAsset => {
    const existing = loadProp(id)
    if (!existing) throw new Error('道具资产不存在')
    const { dir } = getPropDir(existing.id)
    const merged: PropIconAsset = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      rarityHint: patch.rarityHint !== undefined ? patch.rarityHint : existing.rarityHint,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : existing.stylePackId,
      worldHeightRatio:
        patch.worldHeightRatio !== undefined
          ? Math.max(0.15, Math.min(3.5, Number(patch.worldHeightRatio) || 0.55))
          : existing.worldHeightRatio,
      lastAudit: patch.lastAudit !== undefined ? patch.lastAudit : existing.lastAudit,
    }
    return writeAsset(dir, merged)
  }

  const replacePropImage = (
    id: string,
    imageDataUrl: string,
    label = '超分/覆盖道具图前自动留档'
  ): PropIconAsset => {
    const existing = loadProp(id)
    if (!existing) throw new Error('道具资产不存在')
    const { dir } = getPropDir(existing.id)
    recordAssetFileSnapshot(dir, existing.file, label)
    atomicWriteFile(path.join(dir, existing.file), decodeDataUrlOrBase64(imageDataUrl))
    return writeAsset(dir, existing)
  }

  const replaceVariantImage = (
    id: string,
    variantId: string,
    imageDataUrl: string,
    label = '超分/覆盖变体图前自动留档'
  ): PropIconAsset => {
    const existing = loadProp(id)
    if (!existing) throw new Error('道具资产不存在')
    const target = existing.variants.find((v) => v.id === variantId)
    if (!target) throw new Error('道具变体不存在')
    const { dir } = getPropDir(existing.id)
    recordAssetFileSnapshot(dir, target.file, label)
    atomicWriteFile(path.join(dir, target.file), decodeDataUrlOrBase64(imageDataUrl))
    return writeAsset(dir, existing)
  }

  const countPropSnapshots = (id: string, targetFile = 'base.png'): number => {
    try {
      const { dir } = getPropDir(id)
      return listAssetSnapshots(dir, targetFile).length
    } catch {
      return 0
    }
  }

  const restorePropSnapshot = (id: string, targetFile = 'base.png'): PropIconAsset | null => {
    const existing = loadProp(id)
    if (!existing) return null
    const { dir } = getPropDir(existing.id)
    const restored = restoreAssetFileSnapshot(dir, targetFile)
    if (!restored) return null
    return writeAsset(dir, existing)
  }

  const addVariant = (
    id: string,
    params: { label: string; prompt: string; imageDataUrl: string }
  ): PropIconAsset => {
    const existing = loadProp(id)
    if (!existing) throw new Error('道具资产不存在')
    const { dir } = getPropDir(existing.id)
    const varId = sanitizePropId(`var_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`)
    const relFile = `variants/${varId}.png`
    atomicWriteFile(path.join(dir, relFile), decodeDataUrlOrBase64(params.imageDataUrl))
    const variant: PropIconVariant = {
      id: varId,
      label: params.label.trim() || '交互状态变体',
      prompt: params.prompt.trim(),
      file: relFile,
      createdAt: new Date().toISOString(),
    }
    return writeAsset(dir, {
      ...existing,
      variants: [...existing.variants, variant],
    })
  }

  const deleteVariant = (id: string, variantId: string): PropIconAsset => {
    const existing = loadProp(id)
    if (!existing) throw new Error('道具资产不存在')
    const { dir } = getPropDir(existing.id)
    const target = existing.variants.find((v) => v.id === variantId)
    if (target) {
      const full = path.join(dir, target.file)
      if (fs.existsSync(full)) fs.rmSync(full, { force: true })
    }
    return writeAsset(dir, {
      ...existing,
      variants: existing.variants.filter((v) => v.id !== variantId),
    })
  }

  const deleteProp = (id: string): void => {
    const { dir } = getPropDir(id)
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  const resolveAssetPath = (id: string, relPath: string): string | null => {
    const { dir } = getPropDir(id)
    const normalized = relPath.replace(/^\/+/, '')
    if (!normalized || normalized.includes('..')) return null
    const full = path.resolve(dir, normalized)
    if (!full.startsWith(`${dir}${path.sep}`)) return null
    return fs.existsSync(full) ? full : null
  }

  const readBaseImageDataUrl = (id: string): string | null => {
    const loaded = loadProp(id)
    if (!loaded) return null
    const full = resolveAssetPath(loaded.id, loaded.file)
    if (!full) return null
    return `data:image/png;base64,${fs.readFileSync(full).toString('base64')}`
  }

  return {
    listProps,
    loadProp,
    createProp,
    updateProp,
    replacePropImage,
    replaceVariantImage,
    countPropSnapshots,
    restorePropSnapshot,
    addVariant,
    deleteVariant,
    deleteProp,
    resolveAssetPath,
    readBaseImageDataUrl,
  }
}

export const propStore = createPropStore()
