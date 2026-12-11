/**
 * Zero-FFmpeg browser-native video frame extractor with automatic Self-Similarity Matrix (SSM)
 * single-cycle walk loop detection.
 * Works with Gemini Omni 1.2 Flash MP4 clips AND externally imported Veo / Kling / Seedance videos.
 */

import type { MotionAmplitudeTier } from '@shared/types'
import { hexToRgb, type PixelBuffer } from '@shared/pixelCore'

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

export interface CandidateFilmstripFrame {
  index: number
  timeSec: number
  timeNorm: number
  buffer: PixelBuffer
  /** 128x128 Retina-ready thumbnail PNG Data URL for crisp 64px CSS filmstrip tiles */
  previewDataUrl: string
  /** Normalized foreground silhouette drift [0..1] vs frame 0 */
  anchorDrift: number
  stability: 'calm' | 'moderate' | 'wild'
}

export interface DecodedFilmstripResult {
  frames: CandidateFilmstripFrame[]
  durationSec: number
  recommendedIndices: number[]
  startNorm: number
  periodNorm: number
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
  grid = 48,
  uniformWeights = false
): number {
  let wDiff = 0
  let wUnion = 0
  const lowerStart = Math.floor(grid * 0.52)
  for (let y = 0; y < grid; y++) {
    const w = uniformWeights ? 1.0 : y >= lowerStart ? 2.5 : 1.0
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

function maskSilhouetteDrift(
  a: { mask: Uint8Array },
  b: { mask: Uint8Array }
): number {
  let diff = 0
  let union = 0
  for (let i = 0; i < a.mask.length; i++) {
    const ma = a.mask[i]
    const mb = b.mask[i]
    if (ma || mb) {
      union++
      if (ma !== mb) diff++
    }
  }
  return union > 0 ? diff / union : 0
}

/**
 * Pure algorithm choosing recommended frame indices from a decoded candidate pool:
 * - `micro`: Steady Micro-Loop Selector (penalizes cape/hair drift vs Frame 0, smooth loop seam)
 * - `moderate` / `dynamic`: Self-Similarity Matrix (SSM) full cycle detector
 */
export function selectRecommendedIndicesFromPool(
  pool: PixelBuffer[],
  targetCount: number,
  chromaHex: string,
  amplitudeTier: MotionAmplitudeTier = 'moderate'
): {
  indices: number[]
  startNorm: number
  periodNorm: number
  anchorDrifts: number[]
} {
  const n = pool.length
  const safeTarget = Math.max(2, Math.min(n, targetCount))
  if (n === 0) {
    return { indices: [], startNorm: 0, periodNorm: 1, anchorDrifts: [] }
  }
  const grid = 48
  const descs = pool.map((f) => buildCompactDesc(f, chromaHex, grid))
  const anchorDrifts = descs.map((d) => maskSilhouetteDrift(descs[0], d))

  if (n <= safeTarget) {
    return {
      indices: Array.from({ length: n }, (_, i) => i),
      startNorm: 0,
      periodNorm: 1,
      anchorDrifts,
    }
  }

  const uniformWeights = amplitudeTier === 'micro'
  const dm = new Float32Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = descDistance(descs[i], descs[j], grid, uniformWeights)
      dm[i * n + j] = d
      dm[j * n + i] = d
    }
  }
  const dist = (i: number, j: number) => dm[i * n + j]

  if (amplitudeTier === 'micro') {
    const minP = Math.max(safeTarget, Math.round(n * 0.3))
    const maxP = Math.max(minP + 1, Math.min(n - 1, Math.round(n * 0.72)))
    let bestStart = 0
    let bestP = minP
    let bestLoss = Infinity

    for (let i = 0; i <= n - 1 - minP; i++) {
      for (let p = minP; p <= maxP && i + p <= n - 1; p++) {
        let sumDrift = 0
        let maxDrift = 0
        let stepSum = 0
        for (let k = 0; k < safeTarget; k++) {
          const idx = Math.min(n - 1, Math.round(i + (k * p) / safeTarget))
          const dr = anchorDrifts[idx]
          sumDrift += dr
          if (dr > maxDrift) maxDrift = dr
          if (k > 0) {
            const prevIdx = Math.min(n - 1, Math.round(i + ((k - 1) * p) / safeTarget))
            stepSum += dist(prevIdx, idx)
          }
        }
        const meanDrift = sumDrift / safeTarget
        const meanStep = stepSum / Math.max(1, safeTarget - 1)
        const seam = dist(i, i + p)
        const freezePenalty = meanStep < 0.008 ? 0.14 : 0
        const loss = seam * 2.5 + maxDrift * 4.2 + meanDrift * 2.0 + freezePenalty
        if (loss < bestLoss) {
          bestLoss = loss
          bestStart = i
          bestP = p
        }
      }
    }

    const pickedSet = new Set<number>()
    const indices: number[] = []
    for (let k = 0; k < safeTarget; k++) {
      const idx = Math.min(n - 1, Math.round(bestStart + (k * bestP) / safeTarget))
      if (!pickedSet.has(idx)) {
        pickedSet.add(idx)
        indices.push(idx)
      }
    }
    return {
      indices,
      startNorm: bestStart / n,
      periodNorm: bestP / n,
      anchorDrifts,
    }
  }

  const stepMotion = new Float32Array(n)
  for (let i = 0; i < n - 1; i++) stepMotion[i] = dist(i, i + 1)

  const skip = Math.max(1, Math.min(3, Math.floor(n * 0.08)))
  const minP = Math.max(safeTarget, Math.round(n * 0.34))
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
  const period = best?.p ?? Math.max(safeTarget, n - skip * 2 - 1)
  const pickedSet = new Set<number>()
  const indices: number[] = []
  for (let k = 0; k < safeTarget; k++) {
    const idx = Math.min(n - 1, Math.round(start + (k * period) / safeTarget))
    if (!pickedSet.has(idx)) {
      pickedSet.add(idx)
      indices.push(idx)
    }
  }
  return {
    indices,
    startNorm: start / n,
    periodNorm: period / n,
    anchorDrifts,
  }
}

function selectCycleFramesFromPool(
  pool: PixelBuffer[],
  targetCount: number,
  chromaHex: string
): { frames: PixelBuffer[]; startNorm: number; periodNorm: number } {
  const picked = selectRecommendedIndicesFromPool(pool, targetCount, chromaHex, 'moderate')
  return {
    frames: picked.indices.map((i) => pool[i]),
    startNorm: picked.startNorm,
    periodNorm: picked.periodNorm,
  }
}

/**
 * Probe foreground horizontal span across a widescreen (e.g. 16:9) HTMLVideoElement so
 * wide weapons, spears, and slash VFX extending outside the center 1:1 square are NEVER clipped!
 * Returns the exact symmetric square side `[vh .. vw]` and sampled corner chroma RGB fill.
 */
async function probeAdaptiveVideoSquareFraming(
  video: HTMLVideoElement,
  duration: number,
  fallbackChromaHex: string
): Promise<{
  squareSide: number
  cropX: number
  padCss: string
  expanded: boolean
}> {
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (vw <= vh) {
    return { squareSide: vw, cropX: 0, padCss: fallbackChromaHex, expanded: false }
  }

  const probeW = Math.min(320, vw)
  const probeH = Math.max(1, Math.round((vh * probeW) / vw))
  const scaleToOrig = vw / probeW
  const probeCanvas = document.createElement('canvas')
  probeCanvas.width = probeW
  probeCanvas.height = probeH
  const pCtx = probeCanvas.getContext('2d', { willReadFrequently: true })!

  let bgR = 0
  let bgG = 255
  let bgB = 0
  let bgSampled = false
  let minPx = probeW
  let maxPx = -1

  const probeCount = 16
  for (let i = 0; i < probeCount; i++) {
    const t = Math.min(duration * 0.96, (duration * 0.92 * i) / Math.max(1, probeCount - 1))
    await seekVideo(video, t)
    pCtx.clearRect(0, 0, probeW, probeH)
    pCtx.drawImage(video, 0, 0, probeW, probeH)
    const data = pCtx.getImageData(0, 0, probeW, probeH).data
    if (!bgSampled) {
      const ci = (2 * probeW + 2) * 4
      bgR = data[ci]
      bgG = data[ci + 1]
      bgB = data[ci + 2]
      bgSampled = true
    }
    for (let y = 2; y < probeH - 2; y++) {
      const rowOff = y * probeW
      for (let x = 2; x < probeW - 2; x++) {
        const p = (rowOff + x) * 4
        if (data[p + 3] < 128) continue
        const dist = Math.hypot(data[p] - bgR, data[p + 1] - bgG, data[p + 2] - bgB)
        if (dist > 64) {
          if (x < minPx) minPx = x
          if (x > maxPx) maxPx = x
        }
      }
    }
  }

  const padCss = `rgb(${bgR}, ${bgG}, ${bgB})`
  if (maxPx < minPx) {
    return {
      squareSide: vh,
      cropX: Math.floor((vw - vh) / 2),
      padCss,
      expanded: false,
    }
  }

  const minX = Math.max(0, Math.floor(minPx * scaleToOrig))
  const maxX = Math.min(vw - 1, Math.ceil((maxPx + 1) * scaleToOrig))
  const safety = Math.max(16, Math.round(vh * 0.035))
  const centerX = vw / 2
  const neededHalfW = Math.max(
    vh / 2,
    centerX - Math.max(0, minX - safety),
    Math.min(vw, maxX + safety) - centerX
  )
  const squareSide = Math.min(vw, Math.max(vh, Math.ceil(neededHalfW * 2)))
  const cropX = Math.max(0, Math.floor((vw - squareSide) / 2))
  return {
    squareSide,
    cropX,
    padCss,
    expanded: squareSide > vh,
  }
}

function drawAdaptiveVideoSquareFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  outSide: number,
  framing: { squareSide: number; cropX: number; padCss: string; expanded: boolean }
) {
  const vh = video.videoHeight
  if (!framing.expanded) {
    const sy = Math.floor((vh - framing.squareSide) / 2)
    ctx.clearRect(0, 0, outSide, outSide)
    ctx.drawImage(
      video,
      framing.cropX,
      Math.max(0, sy),
      framing.squareSide,
      framing.squareSide,
      0,
      0,
      outSide,
      outSide
    )
    return
  }
  ctx.fillStyle = framing.padCss
  ctx.fillRect(0, 0, outSide, outSide)
  const dstH = Math.max(1, Math.round((outSide * vh) / framing.squareSide))
  const dstY = Math.round((outSide - dstH) / 2)
  ctx.drawImage(video, framing.cropX, 0, framing.squareSide, vh, 0, dstY, outSide, dstH)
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

        const framing = await probeAdaptiveVideoSquareFraming(
          video,
          duration,
          options?.chromaHex || '#00FF00'
        )
        const outSide = framing.expanded
          ? Math.min(768, framing.squareSide)
          : Math.min(384, framing.squareSide)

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
            drawAdaptiveVideoSquareFrame(ctx, video, outSide, framing)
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
          drawAdaptiveVideoSquareFrame(ctx, video, outSide, framing)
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

/**
 * Decode a dense horizontal filmstrip (`count` evenly spaced candidate frames, default 28)
 * directly from a cached MP4/WebM video in the browser ($0 cost), score every frame's silhouette
 * stability relative to Frame 0, and pre-select the best cycle indices for interactive checkbox picking.
 */
export async function decodeCandidateFilmstripFromVideo(
  videoSrc: string,
  options?: {
    count?: number
    chromaHex?: string
    amplitudeTier?: MotionAmplitudeTier
    targetPickCount?: number
  }
): Promise<DecodedFilmstripResult> {
  const count = Math.max(12, Math.min(36, options?.count ?? 28))
  const chromaHex = options?.chromaHex || '#FF00FF'
  const amplitudeTier = options?.amplitudeTier || 'moderate'
  const targetPickCount = Math.max(2, Math.min(16, options?.targetPickCount ?? 8))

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

        const framing = await probeAdaptiveVideoSquareFraming(video, duration, chromaHex)
        const outSide = framing.expanded
          ? Math.min(768, framing.squareSide)
          : Math.min(512, framing.squareSide)

        const fullCanvas = document.createElement('canvas')
        fullCanvas.width = outSide
        fullCanvas.height = outSide
        const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true })!

        // L-013: 128x128 thumbnail bitmap backs 64x64 CSS filmstrip tile crisply at 2x Retina DPR
        const thumbCanvas = document.createElement('canvas')
        thumbCanvas.width = 128
        thumbCanvas.height = 128
        const thumbCtx = thumbCanvas.getContext('2d')!
        thumbCtx.imageSmoothingEnabled = true
        thumbCtx.imageSmoothingQuality = 'high'

        const rawBuffers: PixelBuffer[] = []
        const metaRows: { timeSec: number; timeNorm: number; previewDataUrl: string }[] = []

        for (let i = 0; i < count; i++) {
          const timeNorm = (0.96 * i) / Math.max(1, count - 1)
          const timeSec = Math.min(duration * 0.98, timeNorm * duration)
          await seekVideo(video, timeSec)
          drawAdaptiveVideoSquareFrame(fullCtx, video, outSide, framing)
          const imgData = fullCtx.getImageData(0, 0, outSide, outSide)
          rawBuffers.push({
            width: outSide,
            height: outSide,
            data: new Uint8ClampedArray(imgData.data),
          })

          thumbCtx.clearRect(0, 0, 128, 128)
          thumbCtx.drawImage(fullCanvas, 0, 0, outSide, outSide, 0, 0, 128, 128)
          metaRows.push({
            timeSec,
            timeNorm,
            previewDataUrl: thumbCanvas.toDataURL('image/png'),
          })
        }

        const picked = selectRecommendedIndicesFromPool(
          rawBuffers,
          targetPickCount,
          chromaHex,
          amplitudeTier
        )

        const frames: CandidateFilmstripFrame[] = rawBuffers.map((buffer, index) => {
          const drift = picked.anchorDrifts[index] ?? 0
          const stability: CandidateFilmstripFrame['stability'] =
            drift < 0.12 ? 'calm' : drift < 0.24 ? 'moderate' : 'wild'
          return {
            index,
            timeSec: metaRows[index].timeSec,
            timeNorm: metaRows[index].timeNorm,
            buffer,
            previewDataUrl: metaRows[index].previewDataUrl,
            anchorDrift: drift,
            stability,
          }
        })

        resolve({
          frames,
          durationSec: duration,
          recommendedIndices: picked.indices,
          startNorm: picked.startNorm * 0.96,
          periodNorm: picked.periodNorm * 0.96,
        })
      } catch (err) {
        reject(err)
      }
    }
  })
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
