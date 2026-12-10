/**
 * Folder-based local Game Style Pack store (`styles/<id>/`).
 * Stores structured Style Bible JSON (`style.json`) separately from generated
 * neutral benchmark anchor PNGs (`benchmarks/<slot>.png`).
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  buildStyleBibleFromFusion,
  DEFAULT_STYLE_FUSION,
  DEFAULT_STYLE_TECH_SPECS,
  type StyleBenchmarkQA,
  type StyleBenchmarkSample,
  type StyleBenchmarkSlot,
  type StyleBible,
  type StyleFusionSpec,
  type StylePack,
  type StylePackStatus,
  type StylePackSummary,
  type StyleTechSpecs,
} from '../../shared/types.js'
import { recordAssetFileSnapshot } from './historyUtils.js'

const DEFAULT_STYLES_DIR = path.join(process.cwd(), 'styles')

export function sanitizeStylePackId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || `style_${Date.now().toString(36)}`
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

export interface StylePackPatch {
  name?: string
  status?: StylePackStatus
  fusion?: StyleFusionSpec
  techSpecs?: StyleTechSpecs
  bible?: StyleBible
  lastAudit?: StyleBenchmarkQA | null
  sourceSummary?: string
}

export function createStylePackStore(rootDir = DEFAULT_STYLES_DIR) {
  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getPackDir = (id: string) => {
    const safeId = sanitizeStylePackId(id)
    const dir = path.resolve(rootDir, safeId)
    const resolvedRoot = path.resolve(rootDir)
    if (!dir.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new Error('非法风格包路径')
    }
    return { safeId, dir }
  }

  const manifestPathFor = (dir: string) => path.join(dir, 'style.json')

  const hydrateUrls = (pack: StylePack): StylePack => {
    const ver = encodeURIComponent(pack.updatedAt)
    const hydrated: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}
    for (const [slot, sample] of Object.entries(pack.benchmarks || {}) as [
      StyleBenchmarkSlot,
      StyleBenchmarkSample | undefined,
    ][]) {
      if (!sample) continue
      hydrated[slot] = {
        ...sample,
        imageUrl: `/api/style-packs/${encodeURIComponent(pack.id)}/asset/${sample.file}?v=${ver}`,
      }
    }
    return { ...pack, benchmarks: hydrated }
  }

  const readPackFromDir = (dir: string): StylePack | null => {
    const mPath = manifestPathFor(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<StylePack>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeStylePackId(String(parsed.id || path.basename(dir)))
      const fusion: StyleFusionSpec = {
        ...DEFAULT_STYLE_FUSION,
        ...(parsed.fusion || {}),
      }
      const techSpecs: StyleTechSpecs = {
        ...DEFAULT_STYLE_TECH_SPECS,
        ...(parsed.techSpecs || {}),
      }
      const defaultBible = buildStyleBibleFromFusion(fusion, techSpecs)
      const bible: StyleBible = {
        ...defaultBible,
        ...(parsed.bible || {}),
        excludedContentTags: Array.isArray(parsed.bible?.excludedContentTags)
          ? parsed.bible!.excludedContentTags.map((t) => String(t).trim()).filter(Boolean)
          : [],
      }
      const pack: StylePack = {
        version: 1,
        id,
        name: String(parsed.name || '未命名风格包'),
        status: parsed.status === 'locked' ? 'locked' : 'draft',
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        fusion,
        techSpecs,
        bible,
        benchmarks: parsed.benchmarks || {},
        lastAudit: parsed.lastAudit ?? null,
        sourceSummary: parsed.sourceSummary,
      }
      return hydrateUrls(pack)
    } catch (err) {
      console.error(`[stylePackStore] Failed to parse style pack at ${mPath}:`, err)
      return null
    }
  }

  const writePackToDir = (dir: string, pack: StylePack): StylePack => {
    const cleanedBenchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {}
    for (const [slot, sample] of Object.entries(pack.benchmarks || {}) as [
      StyleBenchmarkSlot,
      StyleBenchmarkSample | undefined,
    ][]) {
      if (!sample) continue
      const { imageUrl: _omit, ...persisted } = sample
      cleanedBenchmarks[slot] = persisted
    }
    const toWrite: StylePack = {
      ...pack,
      updatedAt: new Date().toISOString(),
      benchmarks: cleanedBenchmarks,
    }
    atomicWriteFile(manifestPathFor(dir), `${JSON.stringify(toWrite, null, 2)}\n`)
    return hydrateUrls(toWrite)
  }

  const toSummary = (pack: StylePack): StylePackSummary => {
    const neutral = pack.benchmarks.neutral_char
    const fallbackSample =
      neutral ||
      pack.benchmarks.contrast_char ||
      pack.benchmarks.scene_tile ||
      pack.benchmarks.prop_item ||
      pack.benchmarks.ui_frame
    const benchmarkCount = Object.values(pack.benchmarks || {}).filter(Boolean).length
    return {
      id: pack.id,
      name: pack.name,
      status: pack.status,
      artRoute: pack.fusion.artRoute,
      primaryMedium: pack.fusion.primaryMedium,
      primaryGenre: pack.fusion.primaryGenre,
      perspective: pack.techSpecs.perspective,
      defaultSpriteSize: pack.techSpecs.defaultSpriteSize,
      updatedAt: pack.updatedAt,
      hasNeutralAnchor: Boolean(neutral),
      benchmarkCount,
      previewUrl: fallbackSample?.imageUrl,
    }
  }

  const listStylePacks = (): StylePackSummary[] => {
    ensureRoot()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const out: StylePackSummary[] = []
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const pack = readPackFromDir(path.join(rootDir, ent.name))
      if (pack) out.push(toSummary(pack))
    }
    out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return out
  }

  const loadStylePack = (id: string): StylePack | null => {
    ensureRoot()
    const { dir } = getPackDir(id)
    return readPackFromDir(dir)
  }

  const createStylePack = (params: {
    id?: string
    name: string
    status?: StylePackStatus
    fusion?: StyleFusionSpec
    techSpecs?: StyleTechSpecs
    bible?: StyleBible
    sourceSummary?: string
  }): StylePack => {
    ensureRoot()
    const baseId = sanitizeStylePackId(params.id || params.name || 'style')
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    const { safeId, dir } = getPackDir(candidate)
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()
    const fusion: StyleFusionSpec = { ...DEFAULT_STYLE_FUSION, ...(params.fusion || {}) }
    const techSpecs: StyleTechSpecs = { ...DEFAULT_STYLE_TECH_SPECS, ...(params.techSpecs || {}) }
    const bible: StyleBible = params.bible
      ? {
          ...buildStyleBibleFromFusion(fusion, techSpecs),
          ...params.bible,
          excludedContentTags: (params.bible.excludedContentTags || [])
            .map((t) => t.trim())
            .filter(Boolean),
        }
      : buildStyleBibleFromFusion(fusion, techSpecs)

    const pack: StylePack = {
      version: 1,
      id: safeId,
      name: params.name.trim() || '未命名风格包',
      status: params.status === 'locked' ? 'locked' : 'draft',
      createdAt: now,
      updatedAt: now,
      fusion,
      techSpecs,
      bible,
      benchmarks: {},
      lastAudit: null,
      sourceSummary: params.sourceSummary,
    }
    return writePackToDir(dir, pack)
  }

  const updateStylePack = (id: string, patch: StylePackPatch): StylePack => {
    ensureRoot()
    const { dir } = getPackDir(id)
    const pack = readPackFromDir(dir)
    if (!pack) throw new Error(`风格包 "${id}" 不存在。`)

    if (patch.name !== undefined) pack.name = patch.name.trim() || pack.name
    if (patch.status !== undefined) pack.status = patch.status === 'locked' ? 'locked' : 'draft'
    if (patch.fusion !== undefined) pack.fusion = { ...pack.fusion, ...patch.fusion }
    if (patch.techSpecs !== undefined) pack.techSpecs = { ...pack.techSpecs, ...patch.techSpecs }
    if (patch.bible !== undefined) {
      pack.bible = {
        ...pack.bible,
        ...patch.bible,
        excludedContentTags: Array.isArray(patch.bible.excludedContentTags)
          ? patch.bible.excludedContentTags.map((t) => String(t).trim()).filter(Boolean)
          : pack.bible.excludedContentTags,
      }
    }
    if (patch.lastAudit !== undefined) pack.lastAudit = patch.lastAudit
    if (patch.sourceSummary !== undefined) pack.sourceSummary = patch.sourceSummary

    return writePackToDir(dir, pack)
  }

  const deleteStylePack = (id: string): boolean => {
    ensureRoot()
    const { dir } = getPackDir(id)
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    return true
  }

  const saveStyleBenchmarkImage = (
    id: string,
    slot: StyleBenchmarkSlot,
    imageDataUrl: string,
    meta: { labelZh: string; prompt: string }
  ): StylePack => {
    ensureRoot()
    const { dir } = getPackDir(id)
    const pack = readPackFromDir(dir)
    if (!pack) throw new Error(`风格包 "${id}" 不存在。`)

    const relFile = `benchmarks/${slot}.png`
    const absPath = path.join(dir, relFile)
    recordAssetFileSnapshot(dir, relFile, '重刷风格试样前自动留档')
    atomicWriteFile(absPath, decodeDataUrlOrBase64(imageDataUrl))
    pack.benchmarks[slot] = {
      slot,
      labelZh: meta.labelZh,
      prompt: meta.prompt,
      file: relFile,
      updatedAt: new Date().toISOString(),
    }
    return writePackToDir(dir, pack)
  }

  const readStyleAnchorDataUrl = (
    id: string,
    slot: StyleBenchmarkSlot = 'neutral_char'
  ): string | null => {
    ensureRoot()
    try {
      const { dir } = getPackDir(id)
      const pack = readPackFromDir(dir)
      const rel = pack?.benchmarks?.[slot]?.file
      if (!rel) return null
      const abs = resolveStyleAssetPath(id, rel)
      if (!abs || !fs.existsSync(abs)) return null
      const buf = fs.readFileSync(abs)
      return `data:image/png;base64,${buf.toString('base64')}`
    } catch {
      return null
    }
  }

  const resolveStyleAssetPath = (id: string, relPath: string): string | null => {
    try {
      const { dir } = getPackDir(id)
      const normalized = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '')
      const abs = path.resolve(dir, normalized)
      if (!abs.startsWith(`${dir}${path.sep}`)) return null
      return abs
    } catch {
      return null
    }
  }

  return {
    listStylePacks,
    loadStylePack,
    createStylePack,
    updateStylePack,
    deleteStylePack,
    saveStyleBenchmarkImage,
    readStyleAnchorDataUrl,
    resolveStyleAssetPath,
  }
}

const defaultStyleStore = createStylePackStore()

export const listStylePacks = defaultStyleStore.listStylePacks
export const loadStylePack = defaultStyleStore.loadStylePack
export const createStylePack = defaultStyleStore.createStylePack
export const updateStylePack = defaultStyleStore.updateStylePack
export const deleteStylePack = defaultStyleStore.deleteStylePack
export const saveStyleBenchmarkImage = defaultStyleStore.saveStyleBenchmarkImage
export const readStyleAnchorDataUrl = defaultStyleStore.readStyleAnchorDataUrl
export const resolveStyleAssetPath = defaultStyleStore.resolveStyleAssetPath
