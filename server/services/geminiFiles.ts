import fs from 'node:fs'
import path from 'node:path'
import type { GoogleGenAI } from '@google/genai'

interface CachedGeminiFile {
  uri: string
  name: string
  uploadedAt: number
}

const CACHE_DIR = path.join(process.cwd(), '.cache')
const CACHE_FILE = path.join(CACHE_DIR, 'gemini-files-cache.json')
/** Gemini Files API retains uploaded assets for 48h; reuse safely within 44h */
const CACHE_TTL_MS = 44 * 60 * 60 * 1000

const memoryCache = new Map<string, CachedGeminiFile>()
let diskLoaded = false

function loadDiskCache(): void {
  if (diskLoaded) return
  diskLoaded = true
  try {
    if (!fs.existsSync(CACHE_FILE)) return
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8')) as Record<string, CachedGeminiFile>
    const now = Date.now()
    for (const [k, v] of Object.entries(raw)) {
      if (v?.uri && typeof v.uploadedAt === 'number' && now - v.uploadedAt < CACHE_TTL_MS) {
        memoryCache.set(k, v)
      }
    }
  } catch {
    // Ignore corrupted cache file
  }
}

function saveDiskCache(): void {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true })
    const obj: Record<string, CachedGeminiFile> = {}
    for (const [k, v] of memoryCache.entries()) {
      obj[k] = v
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify(obj, null, 2), 'utf-8')
  } catch {
    // Non-fatal
  }
}

/**
 * Upload a local MP4 video via Gemini Files API and poll until `ACTIVE`, caching the resulting URI
 * for up to 44 hours across server restarts so motion templates are uploaded only once.
 */
export async function uploadCachedVideoForGemini(params: {
  ai: GoogleGenAI
  localPath: string
  cacheKey: string
  displayName?: string
}): Promise<{ uri: string; name: string; fromCache: boolean }> {
  const { ai, localPath, cacheKey, displayName } = params
  loadDiskCache()

  const existing = memoryCache.get(cacheKey)
  if (existing && Date.now() - existing.uploadedAt < CACHE_TTL_MS) {
    return { uri: existing.uri, name: existing.name, fromCache: true }
  }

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
  memoryCache.set(cacheKey, entry)
  saveDiskCache()

  return { uri: entry.uri, name: entry.name, fromCache: false }
}

export function invalidateCachedGeminiFile(cacheKey: string): void {
  loadDiskCache()
  if (memoryCache.delete(cacheKey)) {
    saveDiskCache()
  }
}
