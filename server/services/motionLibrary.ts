/**
 * Manages the unified 3D skeletal motion catalog:
 * - Built-in CC0 1.0 curated RPG motions (`assets/motions/manifest.json` + `.glb`)
 * - User-uploaded local custom `.glb` / `.bvh` motions (`library/motions/`, git-ignored persistent dir)
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  ActionFramingProfile,
  MotionAmplitudeTier,
  MotionCategory,
  MotionClipMeta,
  MotionLoopMode,
} from '../../shared/types.js'
import {
  inferMotionAmplitudeTier,
  parseSkeletonFile,
  type SkeletonClip,
} from '../../shared/skeletonCore.js'
import { atomicWriteJson } from '../storage/fsUtils.js'

const BUILTIN_DIR = path.join(process.cwd(), 'assets', 'motions')
const BUILTIN_MANIFEST_PATH = path.join(BUILTIN_DIR, 'manifest.json')
const CUSTOM_DIR = path.join(process.cwd(), 'library', 'motions')
const CUSTOM_INDEX_PATH = path.join(CUSTOM_DIR, 'index.json')
export const MOTION_TEMPLATE_CACHE_DIR = path.join(process.cwd(), '.cache', 'motion-templates')
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024 // 25 MB

interface RawManifestMotion {
  id: string
  labelZh: string
  category: MotionCategory
  loopMode: MotionLoopMode
  recommendedFps: number
  file: string
  source: 'builtin_cc0' | 'user_upload'
  format?: 'glb' | 'bvh'
  license: string
  upstream?: string
  description: string
  promptHint: string
  tags?: string[]
  amplitudeTier?: MotionAmplitudeTier
  framingProfile?: ActionFramingProfile
  preserveVerticalArc?: boolean
  clipName?: string
  yawOffsetDeg?: number
}

interface StoredMotionRecord extends RawManifestMotion {
  absPath: string
  format: 'glb' | 'bvh'
}

const parsedClipCache = new Map<string, { mtimeMs: number; clip: SkeletonClip }>()

export function sanitizeMotionId(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
  return cleaned || `custom_${Date.now().toString(36)}`
}

function loadBuiltinRecords(): StoredMotionRecord[] {
  if (!fs.existsSync(BUILTIN_MANIFEST_PATH)) return []
  try {
    const raw = JSON.parse(fs.readFileSync(BUILTIN_MANIFEST_PATH, 'utf8')) as {
      motions?: RawManifestMotion[]
    }
    const list = Array.isArray(raw.motions) ? raw.motions : []
    const out: StoredMotionRecord[] = []
    for (const m of list) {
      const absPath = path.join(BUILTIN_DIR, path.basename(m.file))
      if (!fs.existsSync(absPath)) continue
      out.push({
        ...m,
        absPath,
        format: m.file.toLowerCase().endsWith('.bvh') ? 'bvh' : 'glb',
      })
    }
    return out
  } catch (err) {
    console.error('[motionLibrary] Failed to load built-in manifest:', err)
    return []
  }
}

function loadCustomRecords(): StoredMotionRecord[] {
  if (!fs.existsSync(CUSTOM_INDEX_PATH)) return []
  try {
    const list = JSON.parse(fs.readFileSync(CUSTOM_INDEX_PATH, 'utf8')) as RawManifestMotion[]
    if (!Array.isArray(list)) return []
    const out: StoredMotionRecord[] = []
    for (const m of list) {
      const safeFile = path.basename(m.file)
      const absPath = path.join(CUSTOM_DIR, safeFile)
      if (!fs.existsSync(absPath)) continue
      out.push({
        ...m,
        absPath,
        format: safeFile.toLowerCase().endsWith('.bvh') ? 'bvh' : 'glb',
      })
    }
    return out
  } catch (err) {
    console.error('[motionLibrary] Failed to load custom motion index:', err)
    return []
  }
}

function saveCustomIndex(records: RawManifestMotion[]): void {
  atomicWriteJson(CUSTOM_INDEX_PATH, records)
}

function loadParsedClip(record: StoredMotionRecord): SkeletonClip {
  const stat = fs.statSync(record.absPath)
  const cacheKey = `${record.absPath}::${record.clipName || ''}`
  const cached = parsedClipCache.get(cacheKey)
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached.clip
  }
  const bytes = fs.readFileSync(record.absPath)
  const parsed = parseSkeletonFile(new Uint8Array(bytes), record.file)
  const chosen =
    (record.clipName ? parsed.clips.find((c) => c.name === record.clipName) : undefined) ||
    parsed.clips[0]
  if (!chosen) {
    throw new Error(`动作文件 ${record.file} 不包含任何有效动画片段`)
  }
  parsedClipCache.set(cacheKey, { mtimeMs: stat.mtimeMs, clip: chosen })
  return chosen
}

function toPublicMeta(record: StoredMotionRecord): MotionClipMeta {
  let durationSec = 1.2
  let clipName = record.clipName
  let inferredTier: MotionAmplitudeTier | undefined
  try {
    const clip = loadParsedClip(record)
    durationSec = Number(clip.durationSec.toFixed(2))
    clipName = clip.name
    if (!record.amplitudeTier) {
      inferredTier = inferMotionAmplitudeTier(clip)
    }
  } catch {
    // Keep fallback metadata if a custom file is momentarily unreadable
  }
  const amplitudeTier: MotionAmplitudeTier = record.amplitudeTier || inferredTier || 'moderate'
  const framingProfile: ActionFramingProfile =
    record.framingProfile || (record.preserveVerticalArc ? 'airborne' : 'standard')
  return {
    id: record.id,
    labelZh: record.labelZh,
    category: record.category,
    loopMode: record.loopMode,
    recommendedFps: record.recommendedFps,
    source: record.source,
    format: record.format,
    license: record.license,
    upstream: record.upstream,
    description: record.description,
    promptHint: record.promptHint,
    tags: record.tags,
    amplitudeTier,
    framingProfile,
    preserveVerticalArc: Boolean(record.preserveVerticalArc),
    durationSec,
    clipName,
    yawOffsetDeg: record.yawOffsetDeg ?? 0,
    assetUrl: `/api/motions/${encodeURIComponent(record.id)}/asset`,
  }
}

function getAllRecords(): StoredMotionRecord[] {
  return [...loadBuiltinRecords(), ...loadCustomRecords()]
}

export function listMotionLibrary(): MotionClipMeta[] {
  return getAllRecords().map(toPublicMeta)
}

export function getMotionEntry(id: string): { meta: MotionClipMeta; clip: SkeletonClip } | null {
  const rec = getAllRecords().find((r) => r.id === id)
  if (!rec) return null
  const clip = loadParsedClip(rec)
  return { meta: toPublicMeta(rec), clip }
}

export function getMotionAssetFile(
  id: string
): { absPath: string; mimeType: string; filename: string } | null {
  const rec = getAllRecords().find((r) => r.id === id)
  if (!rec || !fs.existsSync(rec.absPath)) return null
  return {
    absPath: rec.absPath,
    mimeType: rec.format === 'bvh' ? 'text/plain; charset=utf-8' : 'model/gltf-binary',
    filename: path.basename(rec.file),
  }
}

export function registerCustomMotionFromBuffer(params: {
  id?: string
  labelZh: string
  filename: string
  buffer: Buffer
  clipName?: string
  loopMode?: MotionLoopMode
  recommendedFps?: number
  yawOffsetDeg?: number
  preserveVerticalArc?: boolean
  promptHint?: string
  description?: string
}): MotionClipMeta {
  const {
    labelZh,
    filename,
    buffer: buf,
    clipName,
    loopMode = 'loop',
    recommendedFps = 10,
    yawOffsetDeg = 0,
    preserveVerticalArc = false,
    promptHint,
    description,
  } = params

  if (!labelZh?.trim()) {
    throw new Error('请填写自定义动作名称。')
  }
  if (!filename || !/\.(glb|gltf|bvh)$/i.test(filename)) {
    throw new Error('仅支持上传 .glb、内嵌 .gltf 或 .bvh 格式的 3D 骨骼动作文件。')
  }

  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new Error('上传的文件内容为空。')
  }
  if (buf.length > MAX_UPLOAD_BYTES) {
    throw new Error('动作文件大小不能超过 25 MB。')
  }

  // Validate parseability immediately so corrupt or Draco/Meshopt compressed files fail fast with clear tips
  const parsed = parseSkeletonFile(new Uint8Array(buf), filename)
  const chosenClip =
    (clipName ? parsed.clips.find((c) => c.name === clipName) : undefined) || parsed.clips[0]
  if (!chosenClip) {
    throw new Error('该文件内未检测到可用的动画片段。')
  }

  const builtinIds = new Set(loadBuiltinRecords().map((r) => r.id))
  const existingCustom = loadCustomRecords()
  let id = sanitizeMotionId(params.id || `custom_${chosenClip.name || labelZh}`)
  if (builtinIds.has(id)) {
    id = `custom_${id}`
  }
  // Ensure uniqueness among custom entries if user uploads multiple clips from same file
  const existingIds = new Set(existingCustom.map((r) => r.id))
  if (existingIds.has(id)) {
    let suffix = 2
    while (existingIds.has(`${id}_${suffix}`)) suffix++
    id = `${id}_${suffix}`
  }

  const ext = parsed.format === 'bvh' ? 'bvh' : 'glb'
  const storedFilename = `${id}.${ext}`
  fs.mkdirSync(CUSTOM_DIR, { recursive: true })
  const absPath = path.join(CUSTOM_DIR, storedFilename)
  fs.writeFileSync(absPath, buf)

  const newMeta: RawManifestMotion = {
    id,
    labelZh: labelZh.trim().slice(0, 24),
    category: 'custom',
    loopMode,
    recommendedFps: Math.max(4, Math.min(24, Math.round(recommendedFps))),
    file: storedFilename,
    source: 'user_upload',
    format: parsed.format,
    license: '用户自传本地素材',
    description:
      description?.trim() ||
      `用户本地导入 ${parsed.format.toUpperCase()} 动作（片段：${chosenClip.name}）`,
    promptHint:
      promptHint?.trim() ||
      `expressive in-place character action "${chosenClip.name}" strictly following the attached 3D puppet motion timing, posture, and silhouette`,
    clipName: chosenClip.name,
    yawOffsetDeg: Math.round(yawOffsetDeg) % 360,
    preserveVerticalArc: Boolean(preserveVerticalArc),
  }

  const nextIndex: RawManifestMotion[] = [
    ...existingCustom.map(({ absPath: _ignored, ...rest }) => rest),
    newMeta,
  ]
  saveCustomIndex(nextIndex)

  return toPublicMeta({ ...newMeta, absPath, format: parsed.format })
}

export function isBuiltinMotion(id: string): boolean {
  return loadBuiltinRecords().some((r) => r.id === id)
}

export function deleteCustomMotion(id: string): boolean {
  const existing = loadCustomRecords()
  const target = existing.find((r) => r.id === id)
  if (!target) return false

  try {
    if (fs.existsSync(target.absPath)) fs.unlinkSync(target.absPath)
  } catch (err) {
    console.error(`[motionLibrary] Failed to unlink custom motion file ${target.absPath}:`, err)
  }

  // Purge in-memory parsed skeleton cache entries for this motion file
  const prefix = `${target.absPath}::`
  for (const key of parsedClipCache.keys()) {
    if (key.startsWith(prefix)) {
      parsedClipCache.delete(key)
    }
  }

  // Purge rendered MP4 template caches referencing this deleted custom motion
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_')
  if (fs.existsSync(MOTION_TEMPLATE_CACHE_DIR)) {
    try {
      const mp4Prefix = `${safeId}_`
      for (const file of fs.readdirSync(MOTION_TEMPLATE_CACHE_DIR)) {
        if (file.startsWith(mp4Prefix) && file.endsWith('.mp4')) {
          fs.unlinkSync(path.join(MOTION_TEMPLATE_CACHE_DIR, file))
        }
      }
    } catch (err) {
      console.error(
        `[motionLibrary] Failed to clean template cache MP4s for deleted motion "${id}":`,
        err
      )
    }
  }

  const remaining: RawManifestMotion[] = existing
    .filter((r) => r.id !== id)
    .map(({ absPath: _ignored, ...rest }) => rest)
  saveCustomIndex(remaining)
  return true
}
