/**
 * Folder-based local Scene Workshop asset store (`scenes/<id>/`).
 * Stores structured metadata (`scene.json`) alongside:
 * - `master.png` (cohesive full-scene concept)
 * - `tile.png` (seamless edge-to-edge ground tile)
 * - `layers/layer_<idx>.png` (pixel-registered Nano Banana 3 decomposed layers)
 * - `props/<propId>.png` (standalone transparent extracted scene objects)
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  PerspectiveMode,
  SceneAspectRatio,
  SceneAutoTileAsset,
  SceneAutoTileMode,
  SceneDecompositionPlan,
  SceneLayerAsset,
  SceneLayerRole,
  SceneProject,
  SceneProjectSummary,
  ScenePropCutout,
  SceneReadabilityAudit,
  SeamlessTileSeamMetrics,
} from '../../shared/types.js'
import {
  listAssetSnapshots,
  recordAssetFileSnapshot,
  restoreAssetFileSnapshot,
} from './historyUtils.js'

const DEFAULT_SCENES_DIR = path.join(process.cwd(), 'scenes')

export function sanitizeSceneId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || `scene_${Date.now().toString(36)}`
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

export interface CreateSceneInput {
  id?: string
  name: string
  stylePackId?: string | null
  perspective?: PerspectiveMode
  aspectRatio?: SceneAspectRatio
  sceneHeightHeroes?: number
  tileSpanUnits?: number
  masterPrompt?: string
  tilePrompt?: string
}

export interface UpdateScenePatch {
  name?: string
  stylePackId?: string | null
  perspective?: PerspectiveMode
  aspectRatio?: SceneAspectRatio
  sceneHeightHeroes?: number
  tileSpanUnits?: number
  masterPrompt?: string
  tilePrompt?: string
  decompositionPlan?: SceneDecompositionPlan | null
  lastAudit?: SceneReadabilityAudit | null
  tileSeamMetrics?: SeamlessTileSeamMetrics | null
  layers?: SceneLayerAsset[]
}

export function createSceneStore(
  rootDir = DEFAULT_SCENES_DIR,
  options: { gameId?: string } = {}
) {
  const gameQueryPrefix = options.gameId ? `gameId=${encodeURIComponent(options.gameId)}&` : ''
  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getSceneDir = (rawId: string) => {
    const safeId = sanitizeSceneId(rawId)
    const dir = path.resolve(rootDir, safeId)
    const resolvedRoot = path.resolve(rootDir)
    if (!dir.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new Error('非法场景目录路径')
    }
    return { safeId, dir }
  }

  const manifestPath = (dir: string) => path.join(dir, 'scene.json')

  const hydrateUrls = (scene: SceneProject): SceneProject => {
    const ver = encodeURIComponent(scene.updatedAt)
    const base = `/api/scenes/${encodeURIComponent(scene.id)}/asset`
    const qs = `?${gameQueryPrefix}v=${ver}`
    return {
      ...scene,
      masterUrl: scene.masterFile ? `${base}/${scene.masterFile}${qs}` : undefined,
      tileUrl: scene.tileFile ? `${base}/${scene.tileFile}${qs}` : undefined,
      autoTile: scene.autoTile
        ? {
            ...scene.autoTile,
            imageUrl: scene.autoTile.file ? `${base}/${scene.autoTile.file}${qs}` : undefined,
          }
        : scene.autoTile,
      recompositedUrl: scene.recompositedFile
        ? `${base}/${scene.recompositedFile}${qs}`
        : undefined,
      diffHeatmapUrl: scene.diffHeatmapFile
        ? `${base}/${scene.diffHeatmapFile}${qs}`
        : undefined,
      partSegUrl: scene.partSegFile ? `${base}/${scene.partSegFile}${qs}` : undefined,
      relightMaps: scene.relightMaps
        ? {
            ...scene.relightMaps,
            normalUrl: scene.relightMaps.normalFile
              ? `${base}/${scene.relightMaps.normalFile}${qs}`
              : undefined,
            depthMetalUrl: scene.relightMaps.depthMetalFile
              ? `${base}/${scene.relightMaps.depthMetalFile}${qs}`
              : undefined,
          }
        : scene.relightMaps,
      layers: (scene.layers || []).map((l) => ({
        ...l,
        imageUrl: `${base}/${l.file}${qs}`,
      })),
      props: (scene.props || []).map((p) => ({
        ...p,
        imageUrl: `${base}/${p.file}${qs}`,
      })),
    }
  }

  const stripTransientUrls = (scene: SceneProject): SceneProject => {
    const {
      masterUrl: _m,
      tileUrl: _t,
      recompositedUrl: _r,
      diffHeatmapUrl: _dh,
      partSegUrl: _ps,
      ...rest
    } = scene
    return {
      ...rest,
      autoTile: rest.autoTile
        ? {
            mode: rest.autoTile.mode,
            prompt: rest.autoTile.prompt,
            file: rest.autoTile.file,
            cols: rest.autoTile.cols,
            rows: rest.autoTile.rows,
            updatedAt: rest.autoTile.updatedAt,
          }
        : rest.autoTile,
      relightMaps: rest.relightMaps
        ? {
            normalFile: rest.relightMaps.normalFile,
            depthMetalFile: rest.relightMaps.depthMetalFile,
            updatedAt: rest.relightMaps.updatedAt,
          }
        : rest.relightMaps,
      layers: (rest.layers || []).map(({ imageUrl: _iu, ...l }) => l),
      props: (rest.props || []).map(({ imageUrl: _iu, ...p }) => p),
    }
  }

  const readSceneFromDir = (dir: string): SceneProject | null => {
    const mPath = manifestPath(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<SceneProject>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeSceneId(String(parsed.id || path.basename(dir)))
      const scene: SceneProject = {
        version: 1,
        id,
        name: String(parsed.name || '未命名场景'),
        stylePackId: parsed.stylePackId ? String(parsed.stylePackId) : null,
        perspective: (parsed.perspective as PerspectiveMode) || 'topdown_34',
        aspectRatio: parsed.aspectRatio === '1:1' ? '1:1' : '16:9',
        sceneHeightHeroes:
          typeof parsed.sceneHeightHeroes === 'number' && Number.isFinite(parsed.sceneHeightHeroes)
            ? Math.max(2.0, Math.min(10.0, parsed.sceneHeightHeroes))
            : undefined,
        tileSpanUnits:
          typeof parsed.tileSpanUnits === 'number' && Number.isFinite(parsed.tileSpanUnits)
            ? Math.max(1, Math.min(12, Math.round(parsed.tileSpanUnits)))
            : undefined,
        masterPrompt: String(parsed.masterPrompt || ''),
        tilePrompt: String(parsed.tilePrompt || ''),
        masterFile: parsed.masterFile ? String(parsed.masterFile) : undefined,
        tileFile: parsed.tileFile ? String(parsed.tileFile) : undefined,
        tileSeamMetrics: parsed.tileSeamMetrics ?? null,
        autoTile:
          parsed.autoTile && typeof parsed.autoTile === 'object' && parsed.autoTile.file
            ? {
                mode: parsed.autoTile.mode === 'platform_3tile' ? 'platform_3tile' : 'island_3x3',
                prompt: String(parsed.autoTile.prompt || ''),
                file: String(parsed.autoTile.file),
                cols: Number(parsed.autoTile.cols) || 3,
                rows:
                  Number(parsed.autoTile.rows) ||
                  (parsed.autoTile.mode === 'platform_3tile' ? 1 : 3),
                updatedAt: String(parsed.autoTile.updatedAt || new Date().toISOString()),
              }
            : null,
        recompositedFile: parsed.recompositedFile ? String(parsed.recompositedFile) : undefined,
        diffHeatmapFile: parsed.diffHeatmapFile ? String(parsed.diffHeatmapFile) : undefined,
        partSegFile: parsed.partSegFile ? String(parsed.partSegFile) : undefined,
        relightMaps:
          parsed.relightMaps && typeof parsed.relightMaps === 'object'
            ? {
                normalFile: parsed.relightMaps.normalFile
                  ? String(parsed.relightMaps.normalFile)
                  : undefined,
                depthMetalFile: parsed.relightMaps.depthMetalFile
                  ? String(parsed.relightMaps.depthMetalFile)
                  : undefined,
                updatedAt: parsed.relightMaps.updatedAt
                  ? String(parsed.relightMaps.updatedAt)
                  : undefined,
              }
            : null,
        decompositionPlan: parsed.decompositionPlan ?? null,
        layers: Array.isArray(parsed.layers) ? parsed.layers : [],
        props: Array.isArray(parsed.props) ? parsed.props : [],
        lastAudit: parsed.lastAudit ?? null,
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      }
      return hydrateUrls(scene)
    } catch {
      return null
    }
  }

  const writeScene = (dir: string, scene: SceneProject): SceneProject => {
    const updated: SceneProject = {
      ...stripTransientUrls(scene),
      updatedAt: new Date().toISOString(),
    }
    atomicWriteFile(manifestPath(dir), `${JSON.stringify(updated, null, 2)}\n`)
    return hydrateUrls(updated)
  }

  const toSummary = (s: SceneProject): SceneProjectSummary => ({
    id: s.id,
    name: s.name,
    stylePackId: s.stylePackId,
    aspectRatio: s.aspectRatio,
    hasMaster: Boolean(s.masterFile),
    hasTile: Boolean(s.tileFile),
    layerCount: s.layers.length,
    propCount: s.props.length,
    masterUrl: s.masterUrl,
    tileUrl: s.tileUrl,
    updatedAt: s.updatedAt,
  })

  const listScenes = (): SceneProjectSummary[] => {
    ensureRoot()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const out: SceneProjectSummary[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const loaded = readSceneFromDir(path.join(rootDir, ent.name))
      if (loaded) out.push(toSummary(loaded))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const loadScene = (id: string): SceneProject | null => {
    try {
      const { dir } = getSceneDir(id)
      return readSceneFromDir(dir)
    } catch {
      return null
    }
  }

  const createScene = (input: CreateSceneInput): SceneProject => {
    ensureRoot()
    const baseId = sanitizeSceneId(input.id || input.name || `scene_${Date.now().toString(36)}`)
    let safeId = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, safeId))) {
      safeId = `${baseId}_${suffix++}`
    }
    const { dir } = getSceneDir(safeId)
    const now = new Date().toISOString()
    const raw: SceneProject = {
      version: 1,
      id: safeId,
      name: input.name.trim() || '新建场景包',
      stylePackId: input.stylePackId ?? null,
      perspective: input.perspective || 'topdown_34',
      aspectRatio: input.aspectRatio === '1:1' ? '1:1' : '16:9',
      sceneHeightHeroes: input.sceneHeightHeroes,
      tileSpanUnits: input.tileSpanUnits,
      masterPrompt: input.masterPrompt || '',
      tilePrompt: input.tilePrompt || '',
      layers: [],
      props: [],
      lastAudit: null,
      createdAt: now,
      updatedAt: now,
    }
    return writeScene(dir, raw)
  }

  const updateScene = (id: string, patch: UpdateScenePatch): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const next: SceneProject = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      stylePackId: patch.stylePackId !== undefined ? patch.stylePackId : existing.stylePackId,
      perspective: patch.perspective ?? existing.perspective,
      aspectRatio: patch.aspectRatio ?? existing.aspectRatio,
      sceneHeightHeroes:
        patch.sceneHeightHeroes !== undefined
          ? Math.max(2.0, Math.min(10.0, Number(patch.sceneHeightHeroes) || 4.5))
          : existing.sceneHeightHeroes,
      tileSpanUnits:
        patch.tileSpanUnits !== undefined
          ? Math.max(1, Math.min(12, Math.round(Number(patch.tileSpanUnits) || 4)))
          : existing.tileSpanUnits,
      masterPrompt: patch.masterPrompt ?? existing.masterPrompt,
      tilePrompt: patch.tilePrompt ?? existing.tilePrompt,
      decompositionPlan:
        patch.decompositionPlan !== undefined
          ? patch.decompositionPlan
          : existing.decompositionPlan,
      lastAudit: patch.lastAudit !== undefined ? patch.lastAudit : existing.lastAudit,
      tileSeamMetrics:
        patch.tileSeamMetrics !== undefined ? patch.tileSeamMetrics : existing.tileSeamMetrics,
      layers: patch.layers ?? existing.layers,
    }
    return writeScene(dir, next)
  }

  const deleteScene = (id: string): boolean => {
    try {
      const { dir } = getSceneDir(id)
      if (!fs.existsSync(dir)) return false
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      return false
    }
  }

  const saveSceneMaster = (
    id: string,
    imageDataUrl: string,
    meta?: { masterPrompt?: string; aspectRatio?: SceneAspectRatio }
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const rel = 'master.png'
    recordAssetFileSnapshot(dir, rel, '更新场景原画前自动留档')
    atomicWriteFile(path.join(dir, rel), decodeDataUrlOrBase64(imageDataUrl))
    return writeScene(dir, {
      ...existing,
      masterFile: rel,
      masterPrompt: meta?.masterPrompt ?? existing.masterPrompt,
      aspectRatio: meta?.aspectRatio ?? existing.aspectRatio,
    })
  }

  const saveSceneTile = (
    id: string,
    imageDataUrl: string,
    meta?: { tilePrompt?: string; tileSeamMetrics?: SeamlessTileSeamMetrics | null }
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const rel = 'tile.png'
    recordAssetFileSnapshot(dir, rel, '更新无缝地表砖前自动留档')
    atomicWriteFile(path.join(dir, rel), decodeDataUrlOrBase64(imageDataUrl))
    return writeScene(dir, {
      ...existing,
      tileFile: rel,
      tilePrompt: meta?.tilePrompt ?? existing.tilePrompt,
      tileSeamMetrics:
        meta?.tileSeamMetrics !== undefined ? meta.tileSeamMetrics : existing.tileSeamMetrics,
    })
  }

  const saveSceneAutoTile = (
    id: string,
    input: {
      mode: SceneAutoTileMode
      prompt: string
      cols: number
      rows: number
      imageDataUrl: string
    }
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const rel = 'auto_tile.png'
    recordAssetFileSnapshot(dir, rel, '更新自动砖块套装前自动留档')
    atomicWriteFile(path.join(dir, rel), decodeDataUrlOrBase64(input.imageDataUrl))
    const autoTile: SceneAutoTileAsset = {
      mode: input.mode === 'platform_3tile' ? 'platform_3tile' : 'island_3x3',
      prompt: input.prompt.trim(),
      file: rel,
      cols: input.cols || 3,
      rows: input.rows || (input.mode === 'platform_3tile' ? 1 : 3),
      updatedAt: new Date().toISOString(),
    }
    return writeScene(dir, {
      ...existing,
      autoTile,
    })
  }

  const saveSceneLayers = (
    id: string,
    layersInput: Array<{
      id?: string
      index?: number
      label: string
      role: SceneLayerRole
      isOpaque: boolean
      transparentRatio: number
      parallaxSpeed: number
      inFrontOfCharacter: boolean
      keepObjects?: string[]
      removeObjects?: string[]
      inpaintHint?: string
      semanticColorHex?: string
      imageDataUrl: string
    }>,
    options?: {
      decompositionPlan?: SceneDecompositionPlan | null
      recompositedPngBuffer?: Buffer | null
      diffHeatmapPngBuffer?: Buffer | null
      partSegPngBuffer?: Buffer | null
    }
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const layersDir = path.join(dir, 'layers')
    if (fs.existsSync(layersDir)) {
      fs.rmSync(layersDir, { recursive: true, force: true })
    }
    fs.mkdirSync(layersDir, { recursive: true })
    const now = new Date().toISOString()
    const savedLayers: SceneLayerAsset[] = layersInput.map((item, idx) => {
      const layerId = sanitizeSceneId(item.id || `layer_${item.index ?? idx}`)
      const rel = `layers/${layerId}.png`
      atomicWriteFile(path.join(dir, rel), decodeDataUrlOrBase64(item.imageDataUrl))
      return {
        id: layerId,
        index: item.index ?? idx,
        label: item.label,
        role: item.role,
        file: rel,
        isOpaque: item.isOpaque,
        transparentRatio: item.transparentRatio,
        parallaxSpeed: item.parallaxSpeed,
        visible: true,
        inFrontOfCharacter: item.inFrontOfCharacter,
        keepObjects: item.keepObjects,
        removeObjects: item.removeObjects,
        inpaintHint: item.inpaintHint,
        semanticColorHex: item.semanticColorHex,
        updatedAt: now,
      }
    })
    let recompositedFile = existing.recompositedFile
    if (options?.recompositedPngBuffer) {
      recompositedFile = 'recomposited.png'
      atomicWriteFile(path.join(dir, recompositedFile), options.recompositedPngBuffer)
    } else if (options && 'recompositedPngBuffer' in options && !options.recompositedPngBuffer) {
      recompositedFile = undefined
    }
    let diffHeatmapFile = existing.diffHeatmapFile
    if (options?.diffHeatmapPngBuffer) {
      diffHeatmapFile = 'diff_heatmap.png'
      atomicWriteFile(path.join(dir, diffHeatmapFile), options.diffHeatmapPngBuffer)
    } else if (options && 'diffHeatmapPngBuffer' in options && !options.diffHeatmapPngBuffer) {
      diffHeatmapFile = undefined
    }
    let partSegFile = existing.partSegFile
    if (options?.partSegPngBuffer) {
      partSegFile = 'part_seg.png'
      atomicWriteFile(path.join(dir, partSegFile), options.partSegPngBuffer)
    } else if (options && 'partSegPngBuffer' in options && !options.partSegPngBuffer) {
      partSegFile = undefined
    }
    return writeScene(dir, {
      ...existing,
      decompositionPlan:
        options?.decompositionPlan !== undefined
          ? options.decompositionPlan
          : existing.decompositionPlan,
      recompositedFile,
      diffHeatmapFile,
      partSegFile,
      layers: savedLayers,
    })
  }

  const saveSingleSceneLayer = (
    id: string,
    layerInput: {
      id: string
      index: number
      label: string
      role: SceneLayerRole
      isOpaque: boolean
      transparentRatio: number
      parallaxSpeed: number
      inFrontOfCharacter: boolean
      keepObjects?: string[]
      removeObjects?: string[]
      inpaintHint?: string
      semanticColorHex?: string
      imageDataUrl: string
    },
    options?: { recompositedPngBuffer?: Buffer | null }
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const layerId = sanitizeSceneId(layerInput.id || `layer_${layerInput.index}`)
    const rel = `layers/${layerId}.png`
    const fullPath = path.join(dir, rel)
    if (fs.existsSync(fullPath)) {
      recordAssetFileSnapshot(dir, rel, `单层重拆「${layerInput.label}」前自动留档`)
    }
    atomicWriteFile(fullPath, decodeDataUrlOrBase64(layerInput.imageDataUrl))
    const now = new Date().toISOString()

    const prev = existing.layers.find((l) => l.id === layerId)
    const nextLayer: SceneLayerAsset = {
      id: layerId,
      index: prev ? prev.index : layerInput.index,
      label: layerInput.label || prev?.label || layerId,
      role: layerInput.role || prev?.role || 'midground',
      file: rel,
      isOpaque: layerInput.isOpaque,
      transparentRatio: layerInput.transparentRatio,
      parallaxSpeed: prev ? prev.parallaxSpeed : layerInput.parallaxSpeed,
      visible: prev ? prev.visible : true,
      inFrontOfCharacter: prev ? prev.inFrontOfCharacter : layerInput.inFrontOfCharacter,
      keepObjects: layerInput.keepObjects ?? prev?.keepObjects,
      removeObjects: layerInput.removeObjects ?? prev?.removeObjects,
      inpaintHint: layerInput.inpaintHint ?? prev?.inpaintHint,
      semanticColorHex: layerInput.semanticColorHex ?? prev?.semanticColorHex,
      updatedAt: now,
    }

    const nextLayers = prev
      ? existing.layers.map((l) => (l.id === layerId ? nextLayer : l))
      : [...existing.layers, nextLayer].sort((a, b) => a.index - b.index)

    let recompositedFile = existing.recompositedFile
    if (options?.recompositedPngBuffer) {
      recompositedFile = 'recomposited.png'
      atomicWriteFile(path.join(dir, recompositedFile), options.recompositedPngBuffer)
    }

    return writeScene(dir, {
      ...existing,
      recompositedFile,
      layers: nextLayers,
    })
  }

  const saveSceneRecomposited = (
    id: string,
    recompositedPngBuffer: Buffer,
    audit?: SceneReadabilityAudit | null,
    diffHeatmapPngBuffer?: Buffer | null
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const rel = 'recomposited.png'
    atomicWriteFile(path.join(dir, rel), recompositedPngBuffer)
    let diffHeatmapFile = existing.diffHeatmapFile
    if (diffHeatmapPngBuffer) {
      diffHeatmapFile = 'diff_heatmap.png'
      atomicWriteFile(path.join(dir, diffHeatmapFile), diffHeatmapPngBuffer)
    }
    return writeScene(dir, {
      ...existing,
      recompositedFile: rel,
      diffHeatmapFile,
      lastAudit: audit !== undefined ? audit : existing.lastAudit,
    })
  }

  const saveSceneProp = (
    id: string,
    input: { name: string; prompt: string; imageDataUrl: string }
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const propId = `prop_${Date.now().toString(36)}`
    const rel = `props/${propId}.png`
    atomicWriteFile(path.join(dir, rel), decodeDataUrlOrBase64(input.imageDataUrl))
    const prop: ScenePropCutout = {
      id: propId,
      name: input.name.trim() || '场景物件',
      prompt: input.prompt.trim(),
      file: rel,
      createdAt: new Date().toISOString(),
    }
    return writeScene(dir, {
      ...existing,
      props: [prop, ...existing.props],
    })
  }

  const deleteSceneProp = (id: string, propId: string): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const target = existing.props.find((p) => p.id === propId)
    if (target) {
      const targetPath = resolveSceneAssetPath(existing.id, target.file)
      if (targetPath && fs.existsSync(targetPath)) {
        fs.rmSync(targetPath, { force: true })
      }
    }
    return writeScene(dir, {
      ...existing,
      props: existing.props.filter((p) => p.id !== propId),
    })
  }

  const renameSceneProp = (id: string, propId: string, nextName: string): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const trimmed = nextName.trim()
    if (!trimmed) return existing
    const { dir } = getSceneDir(existing.id)
    let found = false
    const nextProps = existing.props.map((p) => {
      if (p.id !== propId) return p
      found = true
      return { ...p, name: trimmed }
    })
    if (!found) throw new Error('场景提取物件不存在')
    return writeScene(dir, { ...existing, props: nextProps })
  }

  const replaceScenePropImage = (
    id: string,
    propId: string,
    imageDataUrl: string,
    label?: string
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const target = existing.props.find((p) => p.id === propId)
    if (!target) throw new Error('场景提取物件不存在')
    const { dir } = getSceneDir(existing.id)
    recordAssetFileSnapshot(dir, target.file, label || '更新场景提取物件前自动留档')
    atomicWriteFile(path.join(dir, target.file), decodeDataUrlOrBase64(imageDataUrl))
    return writeScene(dir, existing)
  }

  const countSceneSnapshots = (id: string, targetRelFile: string): number => {
    try {
      const { dir } = getSceneDir(id)
      return listAssetSnapshots(dir, targetRelFile).length
    } catch {
      return 0
    }
  }

  const restoreSceneSnapshot = (
    id: string,
    targetRelFile: string
  ): { scene: SceneProject; remainingSnapshots: number } | null => {
    const existing = loadScene(id)
    if (!existing) return null
    const { dir } = getSceneDir(existing.id)
    const res = restoreAssetFileSnapshot(dir, targetRelFile)
    if (!res) return null
    const updated = writeScene(dir, existing)
    return { scene: updated, remainingSnapshots: listAssetSnapshots(dir, targetRelFile).length }
  }

  const saveSceneRelightMaps = (
    id: string,
    maps: { normalPngBuffer: Buffer; depthMetalPngBuffer: Buffer }
  ): SceneProject => {
    const existing = loadScene(id)
    if (!existing) throw new Error('场景不存在')
    const { dir } = getSceneDir(existing.id)
    const relDir = path.join(dir, 'relight')
    fs.mkdirSync(relDir, { recursive: true })
    const normalFile = 'relight/normals.png'
    const depthMetalFile = 'relight/depth_metal.png'
    atomicWriteFile(path.join(dir, normalFile), maps.normalPngBuffer)
    atomicWriteFile(path.join(dir, depthMetalFile), maps.depthMetalPngBuffer)
    return writeScene(dir, {
      ...existing,
      relightMaps: {
        normalFile,
        depthMetalFile,
        updatedAt: new Date().toISOString(),
      },
    })
  }

  const resolveSceneAssetPath = (id: string, relPath: string): string | null => {
    try {
      const { dir } = getSceneDir(id)
      const cleaned = relPath.replace(/^\/+/, '')
      if (!cleaned || cleaned.includes('..') || cleaned.includes('\\')) return null
      const target = path.resolve(dir, cleaned)
      if (!target.startsWith(`${dir}${path.sep}`)) return null
      return target
    } catch {
      return null
    }
  }

  const readSceneAssetDataUrl = (id: string, relPath: string): string | null => {
    const filePath = resolveSceneAssetPath(id, relPath)
    if (!filePath || !fs.existsSync(filePath)) return null
    return `data:image/png;base64,${fs.readFileSync(filePath).toString('base64')}`
  }

  return {
    listScenes,
    loadScene,
    createScene,
    updateScene,
    deleteScene,
    saveSceneMaster,
    saveSceneTile,
    saveSceneAutoTile,
    saveSceneLayers,
    saveSingleSceneLayer,
    saveSceneRecomposited,
    saveSceneRelightMaps,
    saveSceneProp,
    deleteSceneProp,
    renameSceneProp,
    replaceScenePropImage,
    countSceneSnapshots,
    restoreSceneSnapshot,
    resolveSceneAssetPath,
    readSceneAssetDataUrl,
  }
}

const defaultStore = createSceneStore()

export const listScenes = defaultStore.listScenes
export const loadScene = defaultStore.loadScene
export const createScene = defaultStore.createScene
export const updateScene = defaultStore.updateScene
export const deleteScene = defaultStore.deleteScene
export const saveSceneMaster = defaultStore.saveSceneMaster
export const saveSceneTile = defaultStore.saveSceneTile
export const saveSceneAutoTile = defaultStore.saveSceneAutoTile
export const saveSceneLayers = defaultStore.saveSceneLayers
export const saveSingleSceneLayer = defaultStore.saveSingleSceneLayer
export const saveSceneRecomposited = defaultStore.saveSceneRecomposited
export const saveSceneRelightMaps = defaultStore.saveSceneRelightMaps
export const saveSceneProp = defaultStore.saveSceneProp
export const deleteSceneProp = defaultStore.deleteSceneProp
export const renameSceneProp = defaultStore.renameSceneProp
export const replaceScenePropImage = defaultStore.replaceScenePropImage
export const countSceneSnapshots = defaultStore.countSceneSnapshots
export const restoreSceneSnapshot = defaultStore.restoreSceneSnapshot
export const resolveSceneAssetPath = defaultStore.resolveSceneAssetPath
export const readSceneAssetDataUrl = defaultStore.readSceneAssetDataUrl
