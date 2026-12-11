import type { MotionClipMeta } from '@shared/types'
import { parseSkeletonFile, type SkeletonClip } from '@shared/skeletonCore'

export const MAX_SKELETON_CLIP_CACHE = 32

const skeletonClipCache = new Map<string, SkeletonClip>()

function setWithLruCap(cacheKey: string, clip: SkeletonClip): void {
  if (skeletonClipCache.has(cacheKey)) {
    skeletonClipCache.delete(cacheKey)
  }
  skeletonClipCache.set(cacheKey, clip)
  while (skeletonClipCache.size > MAX_SKELETON_CLIP_CACHE) {
    const oldest = skeletonClipCache.keys().next().value
    if (oldest === undefined) break
    skeletonClipCache.delete(oldest)
  }
}

/**
 * Fetch and parse a `.glb` / `.bvh` 3D motion file once in the browser and cache it in a bounded
 * 32-entry LRU map so switching between the 3D Motion Library dialog and Step ③ live 3D preview
 * is 0ms instant without unbounded memory growth.
 * Kept separate from `Puppet3DCanvas.tsx` so Vite splits the 3D WebGL renderer into its own lazy chunk.
 */
export async function loadCachedSkeletonClip(motion: MotionClipMeta): Promise<SkeletonClip> {
  const cacheKey = `${motion.id}::${motion.clipName || ''}`
  const cached = skeletonClipCache.get(cacheKey)
  if (cached) {
    // Refresh LRU order on hit
    skeletonClipCache.delete(cacheKey)
    skeletonClipCache.set(cacheKey, cached)
    return cached
  }

  const resp = await fetch(motion.assetUrl)
  if (!resp.ok) throw new Error(`下载动作骨骼失败 (${resp.status})`)
  const arr = await resp.arrayBuffer()
  const parsed = parseSkeletonFile(new Uint8Array(arr), `${motion.id}.${motion.format}`)
  const clip =
    (motion.clipName ? parsed.clips.find((c) => c.name === motion.clipName) : undefined) ||
    parsed.clips[0]
  if (!clip) throw new Error('动作文件内无有效动画片段')
  setWithLruCap(cacheKey, clip)
  return clip
}

export function primeCachedSkeletonClip(motion: MotionClipMeta, clip: SkeletonClip): void {
  const cacheKey = `${motion.id}::${motion.clipName || ''}`
  setWithLruCap(cacheKey, clip)
}

/** Evict all cached clips associated with a deleted or replaced motion ID. */
export function invalidateCachedSkeletonClip(motionId: string): void {
  const prefix = `${motionId}::`
  for (const key of skeletonClipCache.keys()) {
    if (key.startsWith(prefix)) {
      skeletonClipCache.delete(key)
    }
  }
}
