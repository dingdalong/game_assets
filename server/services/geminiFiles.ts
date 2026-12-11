import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { GoogleGenAI } from '@google/genai'
import { getApiKey, redactSensitiveText } from '../config.js'
import { atomicWriteJson } from '../storage/fsUtils.js'

interface CachedGeminiFile {
  uri: string
  name: string
  uploadedAt: number
}

const CACHE_DIR = path.join(process.cwd(), '.cache')
const DEFAULT_CACHE_FILE = path.join(CACHE_DIR, 'gemini-files-cache.json')
/** Gemini Files API retains uploaded assets for 48h; reuse safely within 44h */
export const GEMINI_FILES_CACHE_TTL_MS = 44 * 60 * 60 * 1000
export const MAX_GEMINI_FILES_CACHE_ENTRIES = 256

const memoryCache = new Map<string, CachedGeminiFile>()
const inFlightUploads = new Map<string, Promise<{ uri: string; name: string; fromCache: boolean }>>()
let diskLoaded = false
let activeCacheFile = DEFAULT_CACHE_FILE

function fingerprintApiKey(apiKey: string): string {
  const trimmed = apiKey.trim()
  if (!trimmed) return 'no-key'
  return crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, 12)
}

function buildScopedCacheKey(rawCacheKey: string, apiKey?: string): string {
  const effectiveKey = apiKey !== undefined ? apiKey : getApiKey()
  const fp = fingerprintApiKey(effectiveKey)
  return `${fp}::${rawCacheKey}`
}

function pruneMemoryCache(now = Date.now()): boolean {
  let changed = false
  for (const [k, v] of memoryCache.entries()) {
    if (!v?.uri || typeof v.uploadedAt !== 'number' || now - v.uploadedAt >= GEMINI_FILES_CACHE_TTL_MS) {
      memoryCache.delete(k)
      changed = true
    }
  }
  if (memoryCache.size > MAX_GEMINI_FILES_CACHE_ENTRIES) {
    const sorted = [...memoryCache.entries()].sort((a, b) => a[1].uploadedAt - b[1].uploadedAt)
    const excess = memoryCache.size - MAX_GEMINI_FILES_CACHE_ENTRIES
    for (let i = 0; i < excess; i++) {
      memoryCache.delete(sorted[i][0])
      changed = true
    }
  }
  return changed
}

function loadDiskCache(): void {
  if (diskLoaded) return
  diskLoaded = true
  try {
    if (!fs.existsSync(activeCacheFile)) return
    const raw = JSON.parse(fs.readFileSync(activeCacheFile, 'utf-8')) as Record<string, CachedGeminiFile>
    if (!raw || typeof raw !== 'object') return
    const now = Date.now()
    for (const [k, v] of Object.entries(raw)) {
      // Only load key-fingerprinted entries (`<12hex>::...`) that are still fresh
      if (
        k.includes('::') &&
        v?.uri &&
        typeof v.uploadedAt === 'number' &&
        now - v.uploadedAt < GEMINI_FILES_CACHE_TTL_MS
      ) {
        memoryCache.set(k, v)
      }
    }
    pruneMemoryCache(now)
  } catch (err) {
    console.error(
      `[geminiFiles] Failed to load cache file ${activeCacheFile}:`,
      redactSensitiveText(err instanceof Error ? err.message : String(err))
    )
  }
}

function saveDiskCache(): void {
  try {
    pruneMemoryCache()
    const obj: Record<string, CachedGeminiFile> = {}
    for (const [k, v] of memoryCache.entries()) {
      obj[k] = v
    }
    atomicWriteJson(activeCacheFile, obj)
  } catch (err) {
    console.error(
      `[geminiFiles] Failed to persist cache file ${activeCacheFile}:`,
      redactSensitiveText(err instanceof Error ? err.message : String(err))
    )
  }
}

/**
 * Upload a local MP4 video via Gemini Files API and poll until `ACTIVE`, caching the resulting URI
 * scoped by a salted SHA-256 fingerprint of the active API key for up to 44 hours across restarts.
 * Deduplicates concurrent in-flight uploads for the same `(apiKey, cacheKey)`.
 */
export async function uploadCachedVideoForGemini(params: {
  ai: GoogleGenAI
  localPath: string
  cacheKey: string
  displayName?: string
  apiKey?: string
}): Promise<{ uri: string; name: string; fromCache: boolean }> {
  const { ai, localPath, cacheKey, displayName, apiKey } = params
  loadDiskCache()

  const scopedKey = buildScopedCacheKey(cacheKey, apiKey)
  const now = Date.now()
  const existing = memoryCache.get(scopedKey)
  if (existing && now - existing.uploadedAt < GEMINI_FILES_CACHE_TTL_MS) {
    return { uri: existing.uri, name: existing.name, fromCache: true }
  }
  if (existing) {
    memoryCache.delete(scopedKey)
    saveDiskCache()
  }

  const pending = inFlightUploads.get(scopedKey)
  if (pending) {
    const res = await pending
    return { uri: res.uri, name: res.name, fromCache: true }
  }

  const uploadTask = (async () => {
    let file = await ai.files.upload({
      file: localPath,
      config: {
        mimeType: 'video/mp4',
        displayName: displayName || `pixelforge-${cacheKey}`,
      },
    })

    const deadline = Date.now() + 60_000
    while (file.state === 'PROCESSING' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500))
      if (!file.name) break
      file = await ai.files.get({ name: file.name })
    }

    if (file.state !== 'ACTIVE' || !file.uri) {
      throw new Error(`参考视频上传未就绪（状态：${file.state || 'unknown'}）`)
    }

    const entry: CachedGeminiFile = {
      uri: file.uri,
      name: file.name || cacheKey,
      uploadedAt: Date.now(),
    }
    memoryCache.set(scopedKey, entry)
    saveDiskCache()

    return { uri: entry.uri, name: entry.name, fromCache: false }
  })()

  inFlightUploads.set(scopedKey, uploadTask)
  try {
    return await uploadTask
  } finally {
    if (inFlightUploads.get(scopedKey) === uploadTask) {
      inFlightUploads.delete(scopedKey)
    }
  }
}

export function invalidateCachedGeminiFile(cacheKey: string, apiKey?: string): void {
  loadDiskCache()
  const scopedKey = buildScopedCacheKey(cacheKey, apiKey)
  if (memoryCache.delete(scopedKey)) {
    saveDiskCache()
  }
}

/**
 * Reset in-memory Gemini Files cache (and optionally redirect the disk cache path) for isolated tests.
 */
export function resetGeminiFilesCache(cacheFilePath?: string): void {
  memoryCache.clear()
  inFlightUploads.clear()
  diskLoaded = false
  activeCacheFile = cacheFilePath ? path.resolve(cacheFilePath) : DEFAULT_CACHE_FILE
}
