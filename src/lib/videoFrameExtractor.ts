/**
 * Zero-FFmpeg browser-native video frame extractor with automatic Self-Similarity Matrix (SSM)
 * single-cycle walk loop detection.
 * Works with Gemini Omni 1.2 Flash MP4 clips AND externally imported Veo / Kling / Seedance videos.
 */

import { hexToRgb, type PixelBuffer } from './pixelCore'

export interface VideoExtractOptions {
  /** Automatically detect one seamless left+right walking cycle via SSM instead of naive uniform slicing */
  autoDetectCycle?: boolean
  /** Chroma key background hex used to mask foreground during SSM pose comparison */
  chromaHex?: string
  /** Explicit normalized start point [0, 0.9] when manually trimming the loop window ($0 re-extraction) */
  windowStartNorm?: number
  /** Explicit normalized loop period [0.1, 1.0] when manually trimming the loop window */
  windowPeriodNorm?: number
}

export interface VideoExtractDetailedResult {
  frames: PixelBuffer[]
  durationSec: number
  windowStartNorm: number
  windowPeriodNorm: number
}

function buildCompactDesc(buf: PixelBuffer, bgHex: string, grid = 48): { mask: Uint8Array; rgb: Uint8Array } {
  const bg = hexToRgb(bgHex)
  const mask = new Uint8Array(grid * grid)
  const rgb = new Uint8Array(grid * grid * 3)
  for (let y = 0; y < grid; y++) {
    const sy = Math.min(buf.height - 1, Math.floor(((y + 0.5) * buf.height) / grid))
    for (let x = 0; x < grid; x++) {
      const sx = Math.min(buf.width - 1, Math.floor(((x + 0.5) * buf.width) / grid))
      const sp = (sy * buf.width + sx) * 4
      const r = buf.data[sp]
      const g = buf.data[sp + 1]
      const b = buf.data[sp + 2]
      const a = buf.data[sp + 3]
      const idx = y * grid + x
      if (a >= 128 && Math.hypot(r - bg.r, g - bg.g, b - bg.b) > 78) {
        mask[idx] = 1
        rgb[idx * 3] = r
        rgb[idx * 3 + 1] = g
        rgb[idx * 3 + 2] = b
      }
    }
  }
  return { mask, rgb }
}

function descDistance(
  a: { mask: Uint8Array; rgb: Uint8Array },
  b: { mask: Uint8Array; rgb: Uint8Array },
  grid = 48
): number {
  let wDiff = 0
  let wUnion = 0
  const lowerStart = Math.floor(grid * 0.52)
  for (let y = 0; y < grid; y++) {
    const w = y >= lowerStart ? 2.5 : 1.0
    for (let x = 0; x < grid; x++) {
      const idx = y * grid + x
      const ma = a.mask[idx]
      const mb = b.mask[idx]
      if (!ma && !mb) continue
      wUnion += w
      if (ma !== mb) {
        wDiff += w
      } else {
        const p = idx * 3
        const cDiff =
          (Math.abs(a.rgb[p] - b.rgb[p]) +
            Math.abs(a.rgb[p + 1] - b.rgb[p + 1]) +
            Math.abs(a.rgb[p + 2] - b.rgb[p + 2])) /
          765
        wDiff += w * Math.min(1, cDiff * 1.4)
      }
    }
  }
  return wUnion > 0 ? wDiff / wUnion : 0
}

function selectCycleFramesFromPool(
  pool: PixelBuffer[],
  targetCount: number,
  chromaHex: string
): { frames: PixelBuffer[]; startNorm: number; periodNorm: number } {
  const n = pool.length
  if (n <= targetCount) {
    return { frames: pool.slice(0, targetCount), startNorm: 0, periodNorm: 1 }
  }

  const grid = 48
  const descs = pool.map((f) => buildCompactDesc(f, chromaHex, grid))
  const dm = new Float32Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = descDistance(descs[i], descs[j], grid)
      dm[i * n + j] = d
      dm[j * n + i] = d
    }
  }
  const dist = (i: number, j: number) => dm[i * n + j]
  const stepMotion = new Float32Array(n)
  for (let i = 0; i < n - 1; i++) stepMotion[i] = dist(i, i + 1)

  const skip = Math.max(2, Math.min(3, Math.floor(n * 0.08)))
  const minP = Math.max(targetCount, Math.round(n * 0.34))
  const maxP = Math.max(minP + 1, Math.min(n - 1 - skip * 2, Math.round(n * 0.68)))

  const windowedSeam = (i: number, j: number): number => {
    let s = 0
    let ws = 0
    for (const [dt, w] of [
      [-1, 0.25],
      [0, 0.5],
      [1, 0.25],
    ] as const) {
      const a = i + dt
      const b = j + dt
      if (a >= 0 && a < n && b >= 0 && b < n) {
        s += dist(a, b) * w
        ws += w
      }
    }
    return ws > 0 ? s / ws : dist(i, j)
  }

  let maxMeanMotion = 0
  const candidates: Array<{
    start: number
    p: number
    seam: number
    half: number
    oppQ: number
    motion: number
  }> = []
  for (let i = skip; i <= n - 1 - skip - minP; i++) {
    for (let p = minP; p <= maxP && i + p <= n - 1 - skip; p++) {
      let ms = 0
      for (let t = i; t < i + p; t++) ms += stepMotion[t]
      const motion = ms / p
      if (motion > maxMeanMotion) maxMeanMotion = motion
      candidates.push({
        start: i,
        p,
        seam: windowedSeam(i, i + p),
        half: dist(i, i + Math.round(p / 2)),
        oppQ: dist(i + Math.round(p / 4), i + Math.round((3 * p) / 4)),
        motion,
      })
    }
  }

  let best = candidates[0]
  let bestLoss = Infinity
  for (const c of candidates) {
    if (c.motion < maxMeanMotion * 0.25) continue
    const peakAlt = Math.max(c.half, c.oppQ)
    const bonus = peakAlt > c.seam * 1.15 ? 0 : 0.3
    const loss = c.seam * 2.4 - peakAlt * 0.55 - Math.min(c.half, c.oppQ) * 0.25 + bonus
    if (loss < bestLoss) {
      bestLoss = loss
      best = c
    }
  }

  const start = best?.start ?? skip
  const period = best?.p ?? Math.max(targetCount, n - skip * 2 - 1)
  const frames = Array.from({ length: targetCount }, (_, k) => {
    const idx = Math.min(n - 1, Math.round(start + (k * period) / targetCount))
    return pool[idx]
  })
  return {
    frames,
    startNorm: start / n,
    periodNorm: period / n,
  }
}

export async function extractFramesDetailedFromVideoSource(
  videoSrc: string,
  frameCount: number,
  options?: VideoExtractOptions
): Promise<VideoExtractDetailedResult> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    video.crossOrigin = 'anonymous'
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.src = videoSrc

    video.onerror = () => reject(new Error('无法解码视频文件，请确认是标准 MP4 / WebM 格式。'))

    video.onloadedmetadata = async () => {
      try {
        const duration = video.duration
        if (!Number.isFinite(duration) || duration <= 0) {
          reject(new Error('视频时长无效。'))
          return
        }

        const vw = video.videoWidth
        const vh = video.videoHeight
        const side = Math.min(vw, vh)
        const sx = Math.floor((vw - side) / 2)
        const sy = Math.floor((vh - side) / 2)
        const outSide = Math.min(384, side)

        const canvas = document.createElement('canvas')
        canvas.width = outSide
        canvas.height = outSide
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!

        const safeCount = Math.max(2, Math.min(24, frameCount))
        const hasManualWindow =
          typeof options?.windowStartNorm === 'number' &&
          typeof options?.windowPeriodNorm === 'number'

        if (hasManualWindow) {
          const startNorm = Math.max(0, Math.min(0.85, options!.windowStartNorm!))
          const periodNorm = Math.max(0.12, Math.min(0.98 - startNorm, options!.windowPeriodNorm!))
          const frames: PixelBuffer[] = []
          for (let k = 0; k < safeCount; k++) {
            const normT = startNorm + (k * periodNorm) / safeCount
            const t = Math.min(duration * 0.98, normT * duration)
            await seekVideo(video, t)
            ctx.clearRect(0, 0, outSide, outSide)
            ctx.drawImage(video, sx, sy, side, side, 0, 0, outSide, outSide)
            const imgData = ctx.getImageData(0, 0, outSide, outSide)
            frames.push({
              width: outSide,
              height: outSide,
              data: new Uint8ClampedArray(imgData.data),
            })
          }
          resolve({ frames, durationSec: duration, windowStartNorm: startNorm, windowPeriodNorm: periodNorm })
          return
        }

        const useAutoCycle = options?.autoDetectCycle ?? true
        const sampleCount =
          useAutoCycle && duration >= 1.5 ? Math.min(48, Math.max(safeCount * 4, 32)) : safeCount

        const pool: PixelBuffer[] = []
        for (let i = 0; i < sampleCount; i++) {
          const t = (duration * 0.96 * i) / sampleCount
          await seekVideo(video, t)
          ctx.clearRect(0, 0, outSide, outSide)
          ctx.drawImage(video, sx, sy, side, side, 0, 0, outSide, outSide)
          const imgData = ctx.getImageData(0, 0, outSide, outSide)
          pool.push({
            width: outSide,
            height: outSide,
            data: new Uint8ClampedArray(imgData.data),
          })
        }

        if (useAutoCycle && pool.length > safeCount) {
          const picked = selectCycleFramesFromPool(pool, safeCount, options?.chromaHex || '#FF00FF')
          resolve({
            frames: picked.frames,
            durationSec: duration,
            windowStartNorm: picked.startNorm * 0.96,
            windowPeriodNorm: picked.periodNorm * 0.96,
          })
        } else {
          resolve({
            frames: pool.slice(0, safeCount),
            durationSec: duration,
            windowStartNorm: 0,
            windowPeriodNorm: 0.96,
          })
        }
      } catch (err) {
        reject(err)
      }
    }
  })
}

export async function extractFramesFromVideoSource(
  videoSrc: string,
  frameCount: number,
  options?: VideoExtractOptions
): Promise<PixelBuffer[]> {
  const res = await extractFramesDetailedFromVideoSource(videoSrc, frameCount, options)
  return res.frames
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('视频抽帧定位失败'))
    }
    const cleanup = () => {
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
    }
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('error', onError)
    video.currentTime = timeSec
  })
}
