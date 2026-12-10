/**
 * Folder-based local character asset store (`projects/<id>/`).
 * Stores lightweight JSON manifests separately from PNG/MP4 media binaries,
 * creates automatic rollback snapshots in `history/` before overwriting generated assets,
 * and safely sync-exports game-ready sprites into user-chosen local engine directories.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  CORE_STUDIO_ACTION_FPS,
  createEmptyCalibrationMap,
  DIRECTIONS_8,
  normalizePinnedActions,
  type ActionType,
  type CharacterBible,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type CharacterVariantAsset,
  type CharacterVariantKind,
  type ChromaKeyColor,
  type Direction8,
  type FrameOffset,
  type PixelProcessConfig,
  type ProjectAssetIndex,
  type ProjectHistoryEntry,
  type ProjectHistoryKind,
  type ProjectManifest,
  type QAFrameReport,
  type SavedProjectSummary,
  type StudioWorkspaceConfig,
  type StylePackWorkspaceProfile,
  type SyncExportConfig,
  type SyncExportFilePayload,
  type SyncExportResult,
  type UiHudThemeBinding,
} from '../../shared/types.js'

const DEFAULT_PROJECTS_DIR = path.join(process.cwd(), 'projects')
const STUDIO_CONFIG_FILENAME = '_studio_config.json'
const MAX_HISTORY_SNAPSHOTS = 20

const FORBIDDEN_EXPORT_ROOTS = [
  '/',
  '/System',
  '/Library',
  '/Applications',
  '/usr',
  '/bin',
  '/sbin',
  '/etc',
  '/dev',
  '/proc',
  '/sys',
  '/private/etc',
  '/var/db',
  '/var/log',
  '/var/root',
  '/private/var/db',
  '/private/var/root',
  '/boot',
  '/root',
]

export const DEFAULT_SYNC_EXPORT_CONFIG: SyncExportConfig = {
  targetDir: '',
  preset: 'godot4',
  createSubfolder: true,
}

const VALID_DIR_SET = new Set<string>(DIRECTIONS_8)

function sanitizeSubfolderSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return cleaned || 'pixel_hero'
}

export function sanitizeId(raw: string, fallbackPrefix = 'char'): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return cleaned || `${fallbackPrefix}_${Date.now().toString(36)}`
}

function sanitizeActionSegment(raw: string): string {
  return sanitizeId(raw, 'action')
}

function assertValidDirection(dir: string): Direction8 {
  if (!VALID_DIR_SET.has(dir)) {
    throw new Error(`非法方向标识：${dir}`)
  }
  return dir as Direction8
}

function assertInsideDir(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir)
  const resolvedTarget = path.resolve(targetPath)
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error('访问路径越界，已拒绝操作。')
  }
  return resolvedTarget
}

function decodeDataUrlOrBase64(input: string): Buffer {
  const commaIdx = input.indexOf(',')
  const b64 = commaIdx >= 0 ? input.slice(commaIdx + 1) : input
  return Buffer.from(b64, 'base64')
}

function atomicWriteFile(filePath: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, data)
  fs.renameSync(tmpPath, filePath)
}

function emptyAssetIndex(): ProjectAssetIndex {
  return {
    hasMaster: false,
    hasTurnaround: false,
    anchors: {},
    actions: {},
    overrides: {},
  }
}

export function validateSyncTargetDir(rawDir: string): string {
  const trimmed = rawDir.trim()
  if (!trimmed) {
    throw new Error('请先设置本地游戏工程导出目录（绝对路径）。')
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('同步导出目录必须是绝对路径（例如 /Users/你的用户名/my_game/assets/sprites）。')
  }
  const resolved = path.resolve(trimmed)
  for (const forbidden of FORBIDDEN_EXPORT_ROOTS) {
    if (
      resolved === forbidden ||
      (forbidden !== '/' && resolved.startsWith(forbidden + path.sep))
    ) {
      throw new Error(`安全拦截：不允许向系统目录（${forbidden}）写入导出文件。`)
    }
  }
  // Also prevent writing directly into Windows system drive roots if ever run on Windows
  if (/^[a-zA-Z]:\\(Windows|Program Files|Program Files \(x86\))(\\|$)/i.test(resolved)) {
    throw new Error('安全拦截：不允许向系统目录写入导出文件。')
  }
  return resolved
}

export interface ProjectMetadataPatch {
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

export function createProjectStore(projectsRootDir = DEFAULT_PROJECTS_DIR) {
  const rootDir = path.resolve(projectsRootDir)
  const studioConfigPath = path.join(rootDir, STUDIO_CONFIG_FILENAME)

  const ensureRoot = () => {
    fs.mkdirSync(rootDir, { recursive: true })
  }

  const getProjectDir = (id: string): { safeId: string; dir: string } => {
    const safeId = sanitizeId(id)
    const dir = assertInsideDir(rootDir, path.join(rootDir, safeId))
    return { safeId, dir }
  }

  const manifestPathFor = (dir: string) => path.join(dir, 'character.json')

  const hydrateManifestVariants = (manifest: ProjectManifest): ProjectManifest => {
    const ver = encodeURIComponent(manifest.updatedAt)
    const variants = (manifest.variants || []).map((v) => ({
      ...v,
      imageUrl: `/api/projects/${encodeURIComponent(manifest.id)}/asset/${v.file}?v=${ver}`,
    }))
    return { ...manifest, variants }
  }

  const readManifestFromDir = (dir: string): ProjectManifest | null => {
    const mPath = manifestPathFor(dir)
    if (!fs.existsSync(mPath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as Partial<ProjectManifest>
      if (!parsed || typeof parsed !== 'object') return null
      const id = sanitizeId(String(parsed.id || path.basename(dir)))
      const loaded: ProjectManifest = {
        version: 2,
        id,
        name: String(parsed.name || parsed.bible?.name || '未命名角色'),
        tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
        createdAt: String(parsed.createdAt || new Date().toISOString()),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
        config: parsed.config as CharacterConfig,
        bible: parsed.bible ?? null,
        chromaHex: (parsed.chromaHex as ChromaKeyColor) || '#FF00FF',
        masterInteractionId: parsed.masterInteractionId,
        processConfig: parsed.processConfig as PixelProcessConfig,
        pinnedActions: normalizePinnedActions(parsed.pinnedActions),
        actionFps: { ...CORE_STUDIO_ACTION_FPS, ...(parsed.actionFps || {}) },
        actionOffsets: parsed.actionOffsets || {},
        calibrations: parsed.calibrations
          ? {
              master: parsed.calibrations.master,
              anchors: parsed.calibrations.anchors || {},
              actions: parsed.calibrations.actions || {},
            }
          : createEmptyCalibrationMap(),
        assets: parsed.assets || emptyAssetIndex(),
        variants: Array.isArray(parsed.variants) ? parsed.variants : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        lastQaReport: parsed.lastQaReport ?? null,
        lastSyncedAt: parsed.lastSyncedAt,
        lastSyncedDir: parsed.lastSyncedDir,
      }
      return hydrateManifestVariants(loaded)
    } catch (err) {
      console.error(`[projectStore] Failed to parse manifest at ${mPath}:`, err)
      return null
    }
  }

  const writeManifestToDir = (dir: string, manifest: ProjectManifest): ProjectManifest => {
    manifest.updatedAt = new Date().toISOString()
    const clean: ProjectManifest = {
      ...manifest,
      variants: (manifest.variants || []).map(({ imageUrl: _iu, ...rest }) => rest),
    }
    atomicWriteFile(manifestPathFor(dir), `${JSON.stringify(clean, null, 2)}\n`)
    return hydrateManifestVariants(clean)
  }

  const toSummary = (dir: string, m: ProjectManifest): SavedProjectSummary => {
    const actionCounts: Record<string, number> = {}
    for (const [act, dirMap] of Object.entries(m.assets.actions || {})) {
      const cnt = Object.keys(dirMap || {}).length
      if (cnt > 0) actionCounts[act] = cnt
    }
    const previewFile = path.join(dir, 'preview.png')
    const hasPreview = fs.existsSync(previewFile)
    const ver = encodeURIComponent(m.updatedAt)
    return {
      id: m.id,
      name: m.name,
      tags: m.tags,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      spriteSize: m.config?.spriteSize || 96,
      directionMode: m.config?.directionMode || 'mirror_5',
      stylePackId: m.config?.stylePackId ?? null,
      hasModularRecipe: Boolean(m.config?.modularRecipe?.baseBodyId),
      actionCounts,
      historyCount: m.history.length,
      previewUrl: hasPreview
        ? `/api/projects/${encodeURIComponent(m.id)}/asset/preview.png?v=${ver}`
        : m.assets.hasMaster
          ? `/api/projects/${encodeURIComponent(m.id)}/asset/master.png?v=${ver}`
          : undefined,
      masterUrl: m.assets.hasMaster
        ? `/api/projects/${encodeURIComponent(m.id)}/asset/master.png?v=${ver}`
        : hasPreview
          ? `/api/projects/${encodeURIComponent(m.id)}/asset/preview.png?v=${ver}`
          : undefined,
      lastSyncedAt: m.lastSyncedAt,
      lastSyncedDir: m.lastSyncedDir,
    }
  }

  const createHistorySnapshot = (
    dir: string,
    manifest: ProjectManifest,
    params: {
      kind: ProjectHistoryKind
      label: string
      sourcePngPath: string
      sourceVideoPath?: string
      direction?: Direction8
      actionType?: ActionType
      cols?: number
      rows?: number
      frameCount?: number
    }
  ): ProjectHistoryEntry | null => {
    if (!fs.existsSync(params.sourcePngPath)) return null
    const snapId = `${Date.now()}_${params.kind}_${Math.random().toString(36).slice(2, 6)}`
    const snapDir = assertInsideDir(dir, path.join(dir, 'history', snapId))
    fs.mkdirSync(snapDir, { recursive: true })

    const payloadPng = path.join(snapDir, 'payload.png')
    const previewPng = path.join(snapDir, 'preview.png')
    fs.copyFileSync(params.sourcePngPath, payloadPng)
    fs.copyFileSync(params.sourcePngPath, previewPng)

    let hasVideo = false
    if (params.sourceVideoPath && fs.existsSync(params.sourceVideoPath)) {
      fs.copyFileSync(params.sourceVideoPath, path.join(snapDir, 'payload.mp4'))
      hasVideo = true
    }

    const entry: ProjectHistoryEntry = {
      id: snapId,
      kind: params.kind,
      label: params.label,
      createdAt: new Date().toISOString(),
      direction: params.direction,
      actionType: params.actionType,
      cols: params.cols,
      rows: params.rows,
      frameCount: params.frameCount,
      hasVideo,
      previewUrl: `/api/projects/${encodeURIComponent(manifest.id)}/asset/history/${encodeURIComponent(snapId)}/preview.png`,
    }

    atomicWriteFile(path.join(snapDir, 'snapshot.json'), `${JSON.stringify(entry, null, 2)}\n`)
    manifest.history = [entry, ...manifest.history]

    // Rolling retention: keep latest MAX_HISTORY_SNAPSHOTS and prune oldest folders on disk
    if (manifest.history.length > MAX_HISTORY_SNAPSHOTS) {
      const evicted = manifest.history.slice(MAX_HISTORY_SNAPSHOTS)
      manifest.history = manifest.history.slice(0, MAX_HISTORY_SNAPSHOTS)
      for (const old of evicted) {
        try {
          const oldDir = assertInsideDir(dir, path.join(dir, 'history', sanitizeId(old.id, 'snap')))
          if (fs.existsSync(oldDir)) fs.rmSync(oldDir, { recursive: true, force: true })
        } catch {
          // ignore cleanup failure
        }
      }
    }

    return entry
  }

  // --- Studio Global Workspace Config ---

  const getStudioConfig = (): StudioWorkspaceConfig => {
    ensureRoot()
    if (!fs.existsSync(studioConfigPath)) {
      return { defaultSyncExport: { ...DEFAULT_SYNC_EXPORT_CONFIG }, lastOpenedProjectId: null }
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(studioConfigPath, 'utf8')) as Partial<StudioWorkspaceConfig>
      return {
        defaultSyncExport: {
          ...DEFAULT_SYNC_EXPORT_CONFIG,
          ...(parsed.defaultSyncExport || {}),
        },
        lastOpenedProjectId: parsed.lastOpenedProjectId ?? null,
        lastOpenedStylePackId: parsed.lastOpenedStylePackId ?? null,
        lastOpenedSceneId: parsed.lastOpenedSceneId ?? null,
        globalColorGrade: parsed.globalColorGrade,
        paperDollRig: parsed.paperDollRig,
        uiHudBinding: parsed.uiHudBinding,
        lastBundleAudit: parsed.lastBundleAudit ?? null,
        qualityTier: parsed.qualityTier === 'production_2k' ? 'production_2k' : 'preview_1k',
        autoCalibrateOnGenerate: parsed.autoCalibrateOnGenerate !== false,
        styleProfiles:
          parsed.styleProfiles && typeof parsed.styleProfiles === 'object'
            ? parsed.styleProfiles
            : {},
      }
    } catch {
      return {
        defaultSyncExport: { ...DEFAULT_SYNC_EXPORT_CONFIG },
        lastOpenedProjectId: null,
        lastOpenedStylePackId: null,
        lastOpenedSceneId: null,
        lastBundleAudit: null,
        styleProfiles: {},
      }
    }
  }

  const updateStudioConfig = (patch: Partial<StudioWorkspaceConfig>): StudioWorkspaceConfig => {
    ensureRoot()
    const current = getStudioConfig()
    const nextExport = patch.defaultSyncExport
      ? { ...current.defaultSyncExport, ...patch.defaultSyncExport }
      : current.defaultSyncExport
    if (nextExport.targetDir.trim()) {
      nextExport.targetDir = validateSyncTargetDir(nextExport.targetDir)
    }
    const mergedProfiles: Record<string, StylePackWorkspaceProfile> = {
      ...(current.styleProfiles || {}),
    }
    if (patch.styleProfiles && typeof patch.styleProfiles === 'object') {
      for (const [scopeKey, profilePatch] of Object.entries(patch.styleProfiles)) {
        if (!profilePatch || typeof profilePatch !== 'object') continue
        mergedProfiles[scopeKey] = {
          ...(mergedProfiles[scopeKey] || {}),
          ...profilePatch,
        }
      }
    }
    const next: StudioWorkspaceConfig = {
      defaultSyncExport: nextExport,
      lastOpenedProjectId:
        patch.lastOpenedProjectId !== undefined
          ? patch.lastOpenedProjectId
          : current.lastOpenedProjectId,
      lastOpenedStylePackId:
        patch.lastOpenedStylePackId !== undefined
          ? patch.lastOpenedStylePackId
          : current.lastOpenedStylePackId,
      lastOpenedSceneId:
        patch.lastOpenedSceneId !== undefined
          ? patch.lastOpenedSceneId
          : current.lastOpenedSceneId,
      globalColorGrade:
        patch.globalColorGrade !== undefined
          ? patch.globalColorGrade
          : current.globalColorGrade,
      paperDollRig:
        patch.paperDollRig !== undefined ? patch.paperDollRig : current.paperDollRig,
      uiHudBinding:
        patch.uiHudBinding !== undefined
          ? (patch.uiHudBinding as UiHudThemeBinding)
          : current.uiHudBinding,
      lastBundleAudit:
        patch.lastBundleAudit !== undefined ? patch.lastBundleAudit : current.lastBundleAudit,
      qualityTier:
        patch.qualityTier !== undefined ? patch.qualityTier : current.qualityTier ?? 'preview_1k',
      autoCalibrateOnGenerate:
        patch.autoCalibrateOnGenerate !== undefined
          ? Boolean(patch.autoCalibrateOnGenerate)
          : current.autoCalibrateOnGenerate !== false,
      styleProfiles: mergedProfiles,
    }
    atomicWriteFile(studioConfigPath, `${JSON.stringify(next, null, 2)}\n`)
    return next
  }

  const bundleAuditDir = path.join(rootDir, '_bundle_audit')

  const saveBundleAuditSheetPng = (scopeKey: string, pngBuffer: Buffer): string => {
    ensureRoot()
    const safeScope = sanitizeId(scopeKey || 'all', 'all')
    const absPath = assertInsideDir(bundleAuditDir, path.join(bundleAuditDir, `${safeScope}.png`))
    atomicWriteFile(absPath, pngBuffer)
    return `/api/bundle/audit-sheet/${encodeURIComponent(safeScope)}?v=${Date.now()}`
  }

  const resolveBundleAuditSheetPath = (scopeKey: string): string | null => {
    try {
      const safeScope = sanitizeId(scopeKey || 'all', 'all')
      const absPath = assertInsideDir(bundleAuditDir, path.join(bundleAuditDir, `${safeScope}.png`))
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null
      return absPath
    } catch {
      return null
    }
  }

  // --- Project CRUD ---

  const listProjects = (): SavedProjectSummary[] => {
    ensureRoot()
    const entries = fs.readdirSync(rootDir, { withFileTypes: true })
    const out: SavedProjectSummary[] = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      const dir = path.join(rootDir, ent.name)
      const m = readManifestFromDir(dir)
      if (m) out.push(toSummary(dir, m))
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const createProject = (params: {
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
    actionOffsets?: Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
  }): ProjectManifest => {
    ensureRoot()
    let baseId = sanitizeId(params.id || params.name || 'char')
    let candidate = baseId
    let suffix = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${suffix++}`
    }
    const { safeId, dir } = getProjectDir(candidate)
    fs.mkdirSync(dir, { recursive: true })
    const now = new Date().toISOString()

    const manifest: ProjectManifest = {
      version: 2,
      id: safeId,
      name: params.name.trim() || '未命名角色',
      tags: params.tags || [],
      createdAt: now,
      updatedAt: now,
      config: params.config,
      bible: params.bible ?? null,
      chromaHex: params.chromaHex || '#FF00FF',
      masterInteractionId: params.masterInteractionId,
      processConfig: params.processConfig,
      pinnedActions: normalizePinnedActions(params.pinnedActions),
      actionFps: { ...CORE_STUDIO_ACTION_FPS, ...(params.actionFps || {}) },
      actionOffsets: params.actionOffsets || {},
      calibrations: createEmptyCalibrationMap(),
      assets: emptyAssetIndex(),
      history: [],
    }
    return writeManifestToDir(dir, manifest)
  }

  const loadProject = (id: string): ProjectManifest | null => {
    ensureRoot()
    const { dir } = getProjectDir(id)
    return readManifestFromDir(dir)
  }

  const updateProjectMetadata = (id: string, patch: ProjectMetadataPatch): ProjectManifest => {
    ensureRoot()
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    if (patch.name !== undefined) manifest.name = patch.name.trim() || manifest.name
    if (patch.tags !== undefined) manifest.tags = patch.tags
    if (patch.config !== undefined) manifest.config = patch.config
    if (patch.bible !== undefined) manifest.bible = patch.bible
    if (patch.chromaHex !== undefined) manifest.chromaHex = patch.chromaHex
    if (patch.masterInteractionId !== undefined) {
      manifest.masterInteractionId = patch.masterInteractionId
    }
    if (patch.processConfig !== undefined) manifest.processConfig = patch.processConfig
    if (patch.pinnedActions !== undefined) {
      manifest.pinnedActions = normalizePinnedActions(patch.pinnedActions)
    }
    if (patch.actionFps !== undefined) manifest.actionFps = patch.actionFps
    if (patch.actionOffsets !== undefined) manifest.actionOffsets = patch.actionOffsets
    if (patch.calibrations !== undefined) {
      manifest.calibrations = {
        master: patch.calibrations.master,
        anchors: patch.calibrations.anchors || {},
        actions: patch.calibrations.actions || {},
      }
    }
    if (patch.lastQaReport !== undefined) manifest.lastQaReport = patch.lastQaReport

    if (patch.previewDataUrl) {
      atomicWriteFile(path.join(dir, 'preview.png'), decodeDataUrlOrBase64(patch.previewDataUrl))
    }

    return writeManifestToDir(dir, manifest)
  }

  const duplicateProject = (sourceId: string, newName?: string): ProjectManifest => {
    ensureRoot()
    const { dir: srcDir } = getProjectDir(sourceId)
    const srcManifest = readManifestFromDir(srcDir)
    if (!srcManifest) throw new Error(`源角色 "${sourceId}" 不存在。`)

    const targetName = newName?.trim() || `${srcManifest.name} 副本`
    const baseId = sanitizeId(`${srcManifest.id}_copy`)
    let candidate = baseId
    let n = 2
    while (fs.existsSync(path.join(rootDir, candidate))) {
      candidate = `${baseId}_${n++}`
    }
    const { safeId, dir: dstDir } = getProjectDir(candidate)
    fs.cpSync(srcDir, dstDir, { recursive: true })

    const now = new Date().toISOString()
    const cloned: ProjectManifest = {
      ...srcManifest,
      id: safeId,
      name: targetName,
      createdAt: now,
      updatedAt: now,
      lastSyncedAt: undefined,
      lastSyncedDir: undefined,
      history: srcManifest.history.map((h) => ({
        ...h,
        previewUrl: `/api/projects/${encodeURIComponent(safeId)}/asset/history/${encodeURIComponent(h.id)}/preview.png`,
      })),
    }
    return writeManifestToDir(dstDir, cloned)
  }

  const deleteProject = (id: string): boolean => {
    ensureRoot()
    const { safeId, dir } = getProjectDir(id)
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    const cfg = getStudioConfig()
    if (cfg.lastOpenedProjectId === safeId) {
      updateStudioConfig({ lastOpenedProjectId: null })
    }
    return true
  }

  // --- Binary Asset Writers (with Automatic Rollback History Snapshots!) ---

  const saveProjectMaster = (
    id: string,
    params: {
      imageDataUrl: string
      previewDataUrl?: string
      label?: string
      skipHistory?: boolean
    }
  ): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const masterPath = path.join(dir, 'master.png')
    if (!params.skipHistory && fs.existsSync(masterPath)) {
      createHistorySnapshot(dir, manifest, {
        kind: 'master',
        label: params.label || '更新正面定妆图前留档',
        sourcePngPath: masterPath,
      })
    }

    const masterBuf = decodeDataUrlOrBase64(params.imageDataUrl)
    atomicWriteFile(masterPath, masterBuf)
    atomicWriteFile(
      path.join(dir, 'preview.png'),
      params.previewDataUrl ? decodeDataUrlOrBase64(params.previewDataUrl) : masterBuf
    )
    manifest.assets.hasMaster = true
    // Invalidate stale South/Master calibrations when Master image changes
    if (manifest.calibrations) {
      delete manifest.calibrations.master
      if (manifest.calibrations.anchors) delete manifest.calibrations.anchors.S
    }
    return writeManifestToDir(dir, manifest)
  }

  const saveProjectTurnaround = (id: string, sheetDataUrl: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    atomicWriteFile(path.join(dir, 'turnaround.png'), decodeDataUrlOrBase64(sheetDataUrl))
    manifest.assets.hasTurnaround = true
    return writeManifestToDir(dir, manifest)
  }

  const saveProjectAnchor = (
    id: string,
    params: {
      direction: Direction8
      imageDataUrl: string
      label?: string
      skipHistory?: boolean
    }
  ): ProjectManifest => {
    const dirCode = assertValidDirection(params.direction)
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const rel = `anchors/${dirCode}.png`
    const absPath = assertInsideDir(dir, path.join(dir, rel))
    if (!params.skipHistory && fs.existsSync(absPath)) {
      createHistorySnapshot(dir, manifest, {
        kind: 'anchor',
        direction: dirCode,
        label: params.label || `重刷 ${dirCode} 方向锚点前留档`,
        sourcePngPath: absPath,
      })
    }

    atomicWriteFile(absPath, decodeDataUrlOrBase64(params.imageDataUrl))
    manifest.assets.anchors[dirCode] = rel
    // Invalidate stale calibration for this single regenerated anchor direction
    if (manifest.calibrations?.anchors) {
      delete manifest.calibrations.anchors[dirCode]
    }
    return writeManifestToDir(dir, manifest)
  }

  const saveProjectActionDir = (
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
      label?: string
      skipHistory?: boolean
    }
  ): ProjectManifest => {
    const dirCode = assertValidDirection(params.direction)
    const actSeg = sanitizeActionSegment(params.actionType)
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const stripRel = `actions/${actSeg}/${dirCode}_strip.png`
    const videoRel = `actions/${actSeg}/${dirCode}_raw.mp4`
    const stripAbs = assertInsideDir(dir, path.join(dir, stripRel))
    const videoAbs = assertInsideDir(dir, path.join(dir, videoRel))

    const prevRef = manifest.assets.actions[params.actionType]?.[dirCode]
    if (!params.skipHistory && fs.existsSync(stripAbs)) {
      createHistorySnapshot(dir, manifest, {
        kind: 'action_dir',
        actionType: params.actionType,
        direction: dirCode,
        cols: prevRef?.cols ?? params.cols,
        rows: prevRef?.rows ?? params.rows,
        frameCount: prevRef?.frameCount ?? params.frameCount,
        label: params.label || `更新「${params.actionType} · ${dirCode}」前留档`,
        sourcePngPath: stripAbs,
        sourceVideoPath: fs.existsSync(videoAbs) ? videoAbs : undefined,
      })
    }

    atomicWriteFile(stripAbs, decodeDataUrlOrBase64(params.stripDataUrl))
    let savedVideoFile = prevRef?.videoFile
    if (params.videoDataUrl) {
      atomicWriteFile(videoAbs, decodeDataUrlOrBase64(params.videoDataUrl))
      savedVideoFile = videoRel
    }

    if (!manifest.assets.actions[params.actionType]) {
      manifest.assets.actions[params.actionType] = {}
    }
    manifest.assets.actions[params.actionType][dirCode] = {
      file: stripRel,
      cols: params.cols,
      rows: params.rows,
      frameCount: params.frameCount,
      videoFile: savedVideoFile,
      startNorm: params.startNorm ?? prevRef?.startNorm,
      periodNorm: params.periodNorm ?? prevRef?.periodNorm,
    }
    // Invalidate stale calibration for this single regenerated/retrimmed action direction
    if (manifest.calibrations?.actions?.[params.actionType]) {
      delete manifest.calibrations.actions[params.actionType][dirCode]
    }
    return writeManifestToDir(dir, manifest)
  }

  const saveProjectOverride = (
    id: string,
    params: {
      actionType: ActionType
      direction: Direction8
      frameIdx: number
      imageDataUrl: string | null
    }
  ): ProjectManifest => {
    const dirCode = assertValidDirection(params.direction)
    const actSeg = sanitizeActionSegment(params.actionType)
    const fIdx = Math.max(0, Math.min(64, Math.floor(params.frameIdx)))
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const rel = `actions/${actSeg}/overrides/${dirCode}_f${fIdx}.png`
    const absPath = assertInsideDir(dir, path.join(dir, rel))

    if (!manifest.assets.overrides[params.actionType]) {
      manifest.assets.overrides[params.actionType] = {}
    }
    if (!manifest.assets.overrides[params.actionType][dirCode]) {
      manifest.assets.overrides[params.actionType][dirCode] = {}
    }

    if (params.imageDataUrl) {
      atomicWriteFile(absPath, decodeDataUrlOrBase64(params.imageDataUrl))
      manifest.assets.overrides[params.actionType][dirCode]![fIdx] = rel
    } else {
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath)
      delete manifest.assets.overrides[params.actionType][dirCode]![fIdx]
    }
    return writeManifestToDir(dir, manifest)
  }

  // --- Character Portrait Variants (VN Expressions & Faction Palette Swaps) ---

  const saveProjectVariant = (
    id: string,
    params: {
      kind: CharacterVariantKind
      label: string
      prompt: string
      imageDataUrl: string
    }
  ): { project: ProjectManifest; variant: CharacterVariantAsset } => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const varId = sanitizeId(
      `${params.kind === 'palette_swap' ? 'skin' : 'expr'}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      'var'
    )
    const rel = `variants/${varId}.png`
    const absPath = assertInsideDir(dir, path.join(dir, rel))
    atomicWriteFile(absPath, decodeDataUrlOrBase64(params.imageDataUrl))

    const entry: CharacterVariantAsset = {
      id: varId,
      kind: params.kind === 'palette_swap' ? 'palette_swap' : 'expression',
      label: params.label.trim() || (params.kind === 'palette_swap' ? '阵营换皮' : '表情差分'),
      prompt: params.prompt.trim(),
      file: rel,
      createdAt: new Date().toISOString(),
    }
    manifest.variants = [entry, ...(manifest.variants || [])]
    const saved = writeManifestToDir(dir, manifest)
    const hydrated = (saved.variants || []).find((v) => v.id === varId) || entry
    return { project: saved, variant: hydrated }
  }

  const deleteProjectVariant = (id: string, variantId: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const target = (manifest.variants || []).find((v) => v.id === variantId)
    if (target) {
      try {
        const absPath = assertInsideDir(dir, path.join(dir, target.file))
        if (fs.existsSync(absPath)) fs.rmSync(absPath, { force: true })
      } catch {
        // ignore missing file
      }
    }
    manifest.variants = (manifest.variants || []).filter((v) => v.id !== variantId)
    return writeManifestToDir(dir, manifest)
  }

  const forkVariantToProject = (
    id: string,
    variantId: string,
    newName?: string
  ): ProjectManifest => {
    const { dir: srcDir } = getProjectDir(id)
    const srcManifest = readManifestFromDir(srcDir)
    if (!srcManifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const target = (srcManifest.variants || []).find((v) => v.id === variantId)
    if (!target) throw new Error(`未找到角色变体：${variantId}`)
    const variantPath = assertInsideDir(srcDir, path.join(srcDir, target.file))
    if (!fs.existsSync(variantPath)) {
      throw new Error('角色变体图片文件缺失，无法派生新角色项目。')
    }

    const derivedName = newName?.trim() || `${srcManifest.name} · ${target.label}`
    const created = createProject({
      id: sanitizeId(`${srcManifest.id}_${target.id}`),
      name: derivedName,
      tags: Array.from(new Set([...(srcManifest.tags || []), target.label])),
      config: {
        ...srcManifest.config,
        prompt: `${srcManifest.config.prompt} (${target.label}: ${target.prompt})`.trim(),
      },
      bible: srcManifest.bible
        ? {
            ...srcManifest.bible,
            name: derivedName,
          }
        : null,
      chromaHex: srcManifest.chromaHex,
      processConfig: srcManifest.processConfig,
      pinnedActions: srcManifest.pinnedActions,
      actionFps: srcManifest.actionFps,
    })

    const variantDataUrl = `data:image/png;base64,${fs.readFileSync(variantPath).toString('base64')}`
    saveProjectMaster(created.id, {
      imageDataUrl: variantDataUrl,
      previewDataUrl: variantDataUrl,
      label: `派生自 ${srcManifest.name} (${target.label})`,
      skipHistory: true,
    })
    return saveProjectAnchor(created.id, {
      direction: 'S',
      imageDataUrl: variantDataUrl,
      skipHistory: true,
    })
  }

  // --- History Restore & Delete ---

  const restoreHistorySnapshot = (id: string, snapshotId: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    const snap = manifest.history.find((h) => h.id === snapshotId)
    if (!snap) throw new Error(`未找到历史快照：${snapshotId}`)

    const safeSnapId = sanitizeId(snap.id, 'snap')
    const snapDir = assertInsideDir(dir, path.join(dir, 'history', safeSnapId))
    const payloadPng = path.join(snapDir, 'payload.png')
    const payloadMp4 = path.join(snapDir, 'payload.mp4')
    if (!fs.existsSync(payloadPng)) {
      throw new Error('历史快照文件已损坏或缺失。')
    }

    if (snap.kind === 'master') {
      const masterPath = path.join(dir, 'master.png')
      if (fs.existsSync(masterPath)) {
        createHistorySnapshot(dir, manifest, {
          kind: 'master',
          label: `恢复历史定妆前留档`,
          sourcePngPath: masterPath,
        })
      }
      fs.copyFileSync(payloadPng, masterPath)
      fs.copyFileSync(payloadPng, path.join(dir, 'preview.png'))
      // Keep Step 2 South anchor synchronized with restored master portrait
      const southAnchorRel = 'anchors/S.png'
      const southAnchorAbs = assertInsideDir(dir, path.join(dir, southAnchorRel))
      fs.mkdirSync(path.dirname(southAnchorAbs), { recursive: true })
      fs.copyFileSync(payloadPng, southAnchorAbs)
      manifest.assets.anchors.S = southAnchorRel
      manifest.assets.hasMaster = true
      if (manifest.calibrations) {
        delete manifest.calibrations.master
        if (manifest.calibrations.anchors) delete manifest.calibrations.anchors.S
      }
    } else if (snap.kind === 'anchor' && snap.direction) {
      const dirCode = assertValidDirection(snap.direction)
      const rel = `anchors/${dirCode}.png`
      const absPath = assertInsideDir(dir, path.join(dir, rel))
      if (fs.existsSync(absPath)) {
        createHistorySnapshot(dir, manifest, {
          kind: 'anchor',
          direction: dirCode,
          label: `恢复 ${dirCode} 锚点前留档`,
          sourcePngPath: absPath,
        })
      }
      fs.mkdirSync(path.dirname(absPath), { recursive: true })
      fs.copyFileSync(payloadPng, absPath)
      manifest.assets.anchors[dirCode] = rel
      if (manifest.calibrations?.anchors) {
        delete manifest.calibrations.anchors[dirCode]
      }
    } else if (snap.kind === 'action_dir' && snap.actionType && snap.direction) {
      const dirCode = assertValidDirection(snap.direction)
      const actSeg = sanitizeActionSegment(snap.actionType)
      const stripRel = `actions/${actSeg}/${dirCode}_strip.png`
      const videoRel = `actions/${actSeg}/${dirCode}_raw.mp4`
      const stripAbs = assertInsideDir(dir, path.join(dir, stripRel))
      const videoAbs = assertInsideDir(dir, path.join(dir, videoRel))
      const prevRef = manifest.assets.actions[snap.actionType]?.[dirCode]

      if (fs.existsSync(stripAbs)) {
        createHistorySnapshot(dir, manifest, {
          kind: 'action_dir',
          actionType: snap.actionType,
          direction: dirCode,
          cols: prevRef?.cols ?? snap.cols ?? 8,
          rows: prevRef?.rows ?? snap.rows ?? 1,
          frameCount: prevRef?.frameCount ?? snap.frameCount ?? 8,
          label: `恢复「${snap.actionType} · ${dirCode}」前留档`,
          sourcePngPath: stripAbs,
          sourceVideoPath: fs.existsSync(videoAbs) ? videoAbs : undefined,
        })
      }

      fs.mkdirSync(path.dirname(stripAbs), { recursive: true })
      fs.copyFileSync(payloadPng, stripAbs)
      let restoredVideo: string | undefined
      if (fs.existsSync(payloadMp4)) {
        fs.copyFileSync(payloadMp4, videoAbs)
        restoredVideo = videoRel
      }
      if (!manifest.assets.actions[snap.actionType]) {
        manifest.assets.actions[snap.actionType] = {}
      }
      manifest.assets.actions[snap.actionType][dirCode] = {
        file: stripRel,
        cols: snap.cols ?? prevRef?.cols ?? 8,
        rows: snap.rows ?? prevRef?.rows ?? 1,
        frameCount: snap.frameCount ?? prevRef?.frameCount ?? 8,
        videoFile: restoredVideo ?? prevRef?.videoFile,
        startNorm: prevRef?.startNorm,
        periodNorm: prevRef?.periodNorm,
      }
      if (manifest.calibrations?.actions?.[snap.actionType]) {
        delete manifest.calibrations.actions[snap.actionType][dirCode]
      }
    }

    return writeManifestToDir(dir, manifest)
  }

  const createManualMasterSnapshot = (id: string, label?: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)
    const masterPath = path.join(dir, 'master.png')
    if (!fs.existsSync(masterPath)) {
      throw new Error('当前角色尚未生成正面定妆图，无法创建手动留档。')
    }
    createHistorySnapshot(dir, manifest, {
      kind: 'master',
      label: label?.trim() || '手动留档当前正面定妆',
      sourcePngPath: masterPath,
    })
    return writeManifestToDir(dir, manifest)
  }

  const deleteHistorySnapshot = (id: string, snapshotId: string): ProjectManifest => {
    const { dir } = getProjectDir(id)
    const manifest = readManifestFromDir(dir)
    if (!manifest) throw new Error(`角色项目 "${id}" 不存在。`)

    manifest.history = manifest.history.filter((h) => h.id !== snapshotId)
    try {
      const snapDir = assertInsideDir(dir, path.join(dir, 'history', sanitizeId(snapshotId, 'snap')))
      if (fs.existsSync(snapDir)) fs.rmSync(snapDir, { recursive: true, force: true })
    } catch {
      // ignore missing dir
    }
    return writeManifestToDir(dir, manifest)
  }

  // --- Safe Binary Asset Reader (for GET /api/projects/:id/asset/*) ---

  const resolveProjectAssetFile = (
    id: string,
    relativeAssetPath: string
  ): { absPath: string; mimeType: string } | null => {
    const { dir } = getProjectDir(id)
    const normalized = relativeAssetPath.replace(/^\/+/, '')
    if (!normalized || normalized.includes('..') || normalized.includes('\\')) return null
    const absPath = assertInsideDir(dir, path.join(dir, normalized))
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null
    const lower = absPath.toLowerCase()
    const mimeType = lower.endsWith('.mp4')
      ? 'video/mp4'
      : lower.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'image/png'
    return { absPath, mimeType }
  }

  // --- One-Click Local Game Engine Sync Export ---

  const syncExportToDisk = (params: {
    projectId?: string | null
    targetDir: string
    createSubfolder: boolean
    subfolderSlug: string
    files: SyncExportFilePayload[]
  }): SyncExportResult => {
    const baseDir = validateSyncTargetDir(params.targetDir)
    const safeSlug = sanitizeSubfolderSlug(params.subfolderSlug || params.projectId || 'pixel_hero')
    const outputDir = params.createSubfolder
      ? assertInsideDir(baseDir, path.join(baseDir, safeSlug))
      : baseDir

    if (!Array.isArray(params.files) || params.files.length === 0) {
      throw new Error('没有可同步导出的文件。')
    }

    fs.mkdirSync(outputDir, { recursive: true })
    const writtenFiles: { relativePath: string; bytes: number }[] = []

    for (const f of params.files) {
      const rel = f.relativePath.replace(/^\/+/, '').replace(/\\/g, '/')
      if (!rel || rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
        throw new Error(`非法导出子路径：${f.relativePath}`)
      }
      const absTarget = assertInsideDir(outputDir, path.join(outputDir, rel))
      const buf =
        f.encoding === 'base64' ? decodeDataUrlOrBase64(f.content) : Buffer.from(f.content, 'utf8')
      atomicWriteFile(absTarget, buf)
      writtenFiles.push({ relativePath: rel, bytes: buf.length })
    }

    const syncedAt = new Date().toISOString()

    // Record sync timestamp & destination back onto the character manifest if saved
    if (params.projectId) {
      try {
        const { dir } = getProjectDir(params.projectId)
        const m = readManifestFromDir(dir)
        if (m) {
          m.lastSyncedAt = syncedAt
          m.lastSyncedDir = outputDir
          writeManifestToDir(dir, m)
        }
      } catch {
        // Non-fatal if exporting directly from an unsaved demo preset
      }
    }

    return {
      ok: true,
      outputDir,
      writtenFiles,
      syncedAt,
    }
  }

  return {
    getStudioConfig,
    updateStudioConfig,
    listProjects,
    createProject,
    loadProject,
    updateProjectMetadata,
    duplicateProject,
    deleteProject,
    saveProjectMaster,
    saveProjectTurnaround,
    saveProjectAnchor,
    saveProjectActionDir,
    saveProjectOverride,
    saveProjectVariant,
    deleteProjectVariant,
    forkVariantToProject,
    createManualMasterSnapshot,
    restoreHistorySnapshot,
    deleteHistorySnapshot,
    resolveProjectAssetFile,
    syncExportToDisk,
    saveBundleAuditSheetPng,
    resolveBundleAuditSheetPath,
  }
}

// Default singleton backed by `<repo>/projects/`
const defaultStore = createProjectStore()

export const getStudioConfig = defaultStore.getStudioConfig
export const updateStudioConfig = defaultStore.updateStudioConfig
export const listProjects = defaultStore.listProjects
export const createProject = defaultStore.createProject
export const loadProject = defaultStore.loadProject
export const updateProjectMetadata = defaultStore.updateProjectMetadata
export const duplicateProject = defaultStore.duplicateProject
export const deleteProject = defaultStore.deleteProject
export const saveProjectMaster = defaultStore.saveProjectMaster
export const saveProjectTurnaround = defaultStore.saveProjectTurnaround
export const saveProjectAnchor = defaultStore.saveProjectAnchor
export const saveProjectActionDir = defaultStore.saveProjectActionDir
export const saveProjectOverride = defaultStore.saveProjectOverride
export const saveProjectVariant = defaultStore.saveProjectVariant
export const deleteProjectVariant = defaultStore.deleteProjectVariant
export const forkVariantToProject = defaultStore.forkVariantToProject
export const createManualMasterSnapshot = defaultStore.createManualMasterSnapshot
export const restoreHistorySnapshot = defaultStore.restoreHistorySnapshot
export const deleteHistorySnapshot = defaultStore.deleteHistorySnapshot
export const resolveProjectAssetFile = defaultStore.resolveProjectAssetFile
export const syncExportToDisk = defaultStore.syncExportToDisk
export const saveBundleAuditSheetPng = defaultStore.saveBundleAuditSheetPng
export const resolveBundleAuditSheetPath = defaultStore.resolveBundleAuditSheetPath
