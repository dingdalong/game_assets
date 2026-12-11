import type { MotionClipMeta } from '@shared/types'
import { parseSkeletonFile, type SkeletonClip } from '@shared/skeletonCore'

const skeletonClipCache = new Map<string, SkeletonClip>()

/**
 * Fetch and parse a `.glb` / `.bvh` 3D motion file once in the browser and cache it in memory
 * so switching between the 3D Motion Library dialog and Step ③ live 3D preview is 0ms instant.
 * Kept separate from `Puppet3DCanvas.tsx` so Vite splits the 3D WebGL renderer into its own lazy chunk.
 */
export async function loadCachedSkeletonClip(motion: MotionClipMeta): Promise<SkeletonClip> {
  const cacheKey = `${motion.id}::${motion.clipName || ''}`
  const cached = skeletonClipCache.get(cacheKey)
  if (cached) return cached

  const resp = await fetch(motion.assetUrl)
  if (!resp.ok) throw new Error(`下载动作骨骼失败 (${resp.status})`)
  const arr = await resp.arrayBuffer()
  const parsed = parseSkeletonFile(new Uint8Array(arr), `${motion.id}.${motion.format}`)
  const clip =
    (motion.clipName ? parsed.clips.find((c) => c.name === motion.clipName) : undefined) ||
    parsed.clips[0]
  if (!clip) throw new Error('动作文件内无有效动画片段')
  skeletonClipCache.set(cacheKey, clip)
  return clip
}

export function primeCachedSkeletonClip(motion: MotionClipMeta, clip: SkeletonClip): void {
  const cacheKey = `${motion.id}::${motion.clipName || ''}`
  skeletonClipCache.set(cacheKey, clip)
}
