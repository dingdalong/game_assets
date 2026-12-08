import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ffmpegPath from 'ffmpeg-static'
import { PNG } from 'pngjs'
import {
  DIRECTION_ANGLES_EN,
  type CharacterBible,
  type ChromaKeyColor,
  type Direction8,
  type ModelSettings,
  type WalkFrameCount,
  type WalkStripResult,
} from '../../shared/types.js'
import { estimateVideoCostUsd } from '../config.js'
import {
  createGeminiClient,
  extractVideoFromInteraction,
  parseDataUrl,
  toDataUrl,
  toUserInput,
  withGeminiRetry,
} from './geminiClient.js'
import { getChromaRgb } from './templateRenderer.js'

export interface CycleExtractionMeta {
  decodedFrames: number
  startIdx: number
  period: number
  selectedIndices: number[]
  seamError: number
  halfCycleDiff: number
}

export interface OmniWalkStripResult extends WalkStripResult {
  videoDataUrl: string
  cycleMeta: CycleExtractionMeta
}

function decodePngDataUrl(dataUrl: string): PNG {
  const { data } = parseDataUrl(dataUrl)
  return PNG.sync.read(Buffer.from(data, 'base64'))
}

/**
 * Pad a square (1:1) direction anchor PNG into an exact 16:9 solid chroma-key frame (default 1280x720)
 * with generous headroom/footroom so Gemini Omni 1.2 Flash never stretches the character or clips tall
 * weapons / boots during vertical walking bob.
 */
export function padSquareAnchorTo16x9PngBuffer(
  anchorDataUrl: string,
  chromaHex: ChromaKeyColor,
  outW = 1280,
  outH = 720
): Buffer {
  const src = decodePngDataUrl(anchorDataUrl)
  const bg = getChromaRgb(chromaHex)
  const out = new PNG({ width: outW, height: outH })

  for (let i = 0; i < outW * outH; i++) {
    const p = i * 4
    out.data[p] = bg.r
    out.data[p + 1] = bg.g
    out.data[p + 2] = bg.b
    out.data[p + 3] = 255
  }

  // Keep character centered at ~84% of vertical height so head bob, spear tips, and trailing cape stay inside
  const innerSide = Math.round(outH * 0.84)
  const offsetX = Math.floor((outW - innerSide) / 2)
  const offsetY = Math.floor((outH - innerSide) / 2)

  for (let y = 0; y < innerSide; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / innerSide))
    for (let x = 0; x < innerSide; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / innerSide))
      const sp = (sy * src.width + sx) * 4
      const dp = ((offsetY + y) * outW + (offsetX + x)) * 4
      if (src.data[sp + 3] >= 128) {
        out.data[dp] = src.data[sp]
        out.data[dp + 1] = src.data[sp + 1]
        out.data[dp + 2] = src.data[sp + 2]
        out.data[dp + 3] = 255
      }
    }
  }

  return PNG.sync.write(out)
}

/**
 * Decode an MP4 buffer into centered square PNG frames using the bundled `ffmpeg-static` binary.
 * Crops the centered `height x height` square from 16:9 video and scales to `outSize x outSize`.
 */
export function decodeVideoToSquareFrames(
  mp4Buffer: Buffer,
  options?: { fps?: number; outSize?: number }
): PNG[] {
  const fps = options?.fps ?? 24
  const outSize = options?.outSize ?? 384
  const bin = ffmpegPath
  if (!bin || !fs.existsSync(bin)) {
    throw new Error('ffmpeg-static 二进制不存在，请运行 npm install ffmpeg-static。')
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-omni-'))
  try {
    const inPath = path.join(tmpDir, 'input.mp4')
    fs.writeFileSync(inPath, mp4Buffer)

    const outPattern = path.join(tmpDir, 'frame_%04d.png')
    // Crop exact center square (matches padSquareAnchorTo16x9PngBuffer framing) and downscale cleanly
    const filter = `fps=${fps},crop=ih:ih:(iw-ih)/2:0,scale=${outSize}:${outSize}:flags=area`
    execFileSync(bin, ['-y', '-v', 'error', '-i', inPath, '-vf', filter, outPattern], {
      stdio: 'pipe',
    })

    const files = fs
      .readdirSync(tmpDir)
      .filter((f) => f.startsWith('frame_') && f.endsWith('.png'))
      .sort()

    return files.map((f) => PNG.sync.read(fs.readFileSync(path.join(tmpDir, f))))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

interface CompactFrameDesc {
  mask: Uint8Array
  rgb: Uint8Array
}

function buildCompactDescriptor(png: PNG, chromaHex: string, grid = 64): CompactFrameDesc {
  const bg = getChromaRgb(chromaHex)
  const mask = new Uint8Array(grid * grid)
  const rgb = new Uint8Array(grid * grid * 3)

  for (let y = 0; y < grid; y++) {
    const sy = Math.min(png.height - 1, Math.floor(((y + 0.5) * png.height) / grid))
    for (let x = 0; x < grid; x++) {
      const sx = Math.min(png.width - 1, Math.floor(((x + 0.5) * png.width) / grid))
      const sp = (sy * png.width + sx) * 4
      const r = png.data[sp]
      const g = png.data[sp + 1]
      const b = png.data[sp + 2]
      const a = png.data[sp + 3]
      const idx = y * grid + x
      const dist = Math.hypot(r - bg.r, g - bg.g, b - bg.b)
      if (a >= 128 && dist > 78) {
        mask[idx] = 1
        rgb[idx * 3] = r
        rgb[idx * 3 + 1] = g
        rgb[idx * 3 + 2] = b
      }
    }
  }
  return { mask, rgb }
}

function framePoseDistance(a: CompactFrameDesc, b: CompactFrameDesc, grid = 64): number {
  let weightedDiff = 0
  let weightedUnion = 0
  const lowerStartRow = Math.floor(grid * 0.52)

  for (let y = 0; y < grid; y++) {
    // Weight legs/boots/lower hem 2.5x heavier so stride phase drives cycle detection
    const rowWeight = y >= lowerStartRow ? 2.5 : 1.0
    for (let x = 0; x < grid; x++) {
      const idx = y * grid + x
      const ma = a.mask[idx]
      const mb = b.mask[idx]
      if (!ma && !mb) continue
      weightedUnion += rowWeight
      if (ma !== mb) {
        weightedDiff += rowWeight
      } else {
        const p = idx * 3
        const cDiff =
          (Math.abs(a.rgb[p] - b.rgb[p]) +
            Math.abs(a.rgb[p + 1] - b.rgb[p + 1]) +
            Math.abs(a.rgb[p + 2] - b.rgb[p + 2])) /
          765
        weightedDiff += rowWeight * Math.min(1, cDiff * 1.4)
      }
    }
  }

  return weightedUnion > 0 ? weightedDiff / weightedUnion : 0
}

/**
 * Automatic Self-Similarity Matrix (SSM) single-cycle walk loop extractor.
 * Scans decoded video frames to locate ONE complete rhythmic left+right walking cycle `[start, start + P)`
 * with minimal loop-seam error `D[start][start+P]` and strong opposite-leg half-cycle contrast
 * `D[start][start+P/2]` (prevents picking frozen segments or half-cycle hopping!), then samples
 * `targetCount` evenly spaced frames across the half-open loop.
 */
export function selectBestWalkCycleIndices(
  frames: PNG[],
  targetCount: number,
  chromaHex: string
): CycleExtractionMeta {
  const n = frames.length
  const safeTarget = Math.max(2, targetCount)

  if (n <= safeTarget) {
    const indices = Array.from({ length: safeTarget }, (_, k) =>
      Math.min(n - 1, Math.floor((k * n) / safeTarget))
    )
    return {
      decodedFrames: n,
      startIdx: 0,
      period: Math.max(1, n),
      selectedIndices: indices,
      seamError: 0,
      halfCycleDiff: 0,
    }
  }

  const grid = 64
  const descs = frames.map((f) => buildCompactDescriptor(f, chromaHex, grid))

  // Build symmetric Self-Similarity Distance Matrix D[i][j]
  const distMatrix = new Float32Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = framePoseDistance(descs[i], descs[j], grid)
      distMatrix[i * n + j] = d
      distMatrix[j * n + i] = d
    }
  }
  const dist = (i: number, j: number) => distMatrix[i * n + j]

  // Frame-to-frame motion energy curve (to avoid static start/end ramp frames)
  const stepMotion = new Float32Array(n)
  for (let i = 0; i < n - 1; i++) {
    stepMotion[i] = dist(i, i + 1)
  }

  const skipStart = Math.max(2, Math.min(4, Math.floor(n * 0.08)))
  const skipEnd = Math.max(2, Math.min(4, Math.floor(n * 0.08)))
  // A complete bipedal Left+Right stride in a 3s 24fps clip spans ~1.0s-2.0s (34%-68% of clip)
  const minPeriod = Math.max(safeTarget, Math.round(n * 0.34))
  const maxPeriod = Math.max(
    minPeriod + 1,
    Math.min(n - 1 - skipStart - skipEnd, Math.round(n * 0.68))
  )

  // Velocity-aware 5-frame windowed seam error (SIGGRAPH Video Textures principle):
  // prevents matching opposite-velocity reflections (e.g. sin(pi-x) === sin(x)) that cause ping-pong hitches!
  const windowedSeamError = (i: number, j: number): number => {
    let sum = 0
    let wSum = 0
    const offsets: Array<[number, number]> = [
      [-2, 0.15],
      [-1, 0.25],
      [0, 0.4],
      [1, 0.25],
      [2, 0.15],
    ]
    for (const [dt, w] of offsets) {
      const a = i + dt
      const b = j + dt
      if (a >= 0 && a < n && b >= 0 && b < n) {
        sum += dist(a, b) * w
        wSum += w
      }
    }
    return wSum > 0 ? sum / wSum : dist(i, j)
  }

  interface Candidate {
    start: number
    period: number
    seamErr: number
    halfDiff: number
    oppositeQDiff: number
    quarterDiff: number
    meanMotion: number
  }

  const candidates: Candidate[] = []
  let maxMeanMotion = 0

  for (let i = skipStart; i <= n - 1 - skipEnd - minPeriod; i++) {
    for (let p = minPeriod; p <= maxPeriod && i + p <= n - 1 - skipEnd; p++) {
      let motionSum = 0
      for (let t = i; t < i + p; t++) motionSum += stepMotion[t]
      const meanMotion = motionSum / p
      if (meanMotion > maxMeanMotion) maxMeanMotion = meanMotion

      const halfIdx = i + Math.round(p / 2)
      const q1Idx = i + Math.round(p / 4)
      const q3Idx = i + Math.round((3 * p) / 4)
      const seamErr = windowedSeamError(i, i + p)
      const halfDiff = dist(i, halfIdx)
      const oppositeQDiff = dist(q1Idx, q3Idx)
      const quarterDiff = 0.5 * (dist(i, q1Idx) + dist(halfIdx, q3Idx))

      candidates.push({
        start: i,
        period: p,
        seamErr,
        halfDiff,
        oppositeQDiff,
        quarterDiff,
        meanMotion,
      })
    }
  }

  let best: Candidate | null = null
  let bestLoss = Infinity

  // Pass 1: strictly require real motion AND strong half-cycle or quadrature alternation
  const motionFloor = maxMeanMotion * 0.3
  for (const c of candidates) {
    if (c.meanMotion < motionFloor) continue
    const peakAlt = Math.max(c.halfDiff, c.oppositeQDiff)
    if (peakAlt <= c.seamErr * 1.15) continue
    const loss =
      c.seamErr * 2.4 -
      peakAlt * 0.55 -
      Math.min(c.halfDiff, c.oppositeQDiff) * 0.25 -
      c.quarterDiff * 0.2
    if (loss < bestLoss) {
      bestLoss = loss
      best = c
    }
  }

  // Pass 2 fallback: relax half-cycle ratio guard if video had subtle vertical motion (e.g. strict front/back)
  if (!best) {
    for (const c of candidates) {
      if (c.meanMotion < maxMeanMotion * 0.15) continue
      const loss = c.seamErr * 1.5 - c.halfDiff * 0.5 - c.quarterDiff * 0.2
      if (loss < bestLoss) {
        bestLoss = loss
        best = c
      }
    }
  }

  const chosen = best ?? {
    start: skipStart,
    period: Math.max(safeTarget, n - skipStart - skipEnd - 1),
    seamErr: 0,
    halfDiff: 0,
    quarterDiff: 0,
    meanMotion: 0,
  }

  // Sample exact half-open interval [start, start + period) so last frame flows seamlessly into frame 0
  const selectedIndices: number[] = []
  for (let k = 0; k < safeTarget; k++) {
    const idx = Math.min(n - 1, Math.round(chosen.start + (k * chosen.period) / safeTarget))
    selectedIndices.push(idx)
  }

  return {
    decodedFrames: n,
    startIdx: chosen.start,
    period: chosen.period,
    selectedIndices,
    seamError: Number(chosen.seamErr.toFixed(4)),
    halfCycleDiff: Number(chosen.halfDiff.toFixed(4)),
  }
}

/**
 * Stitch N decoded PNG frames side-by-side into one crisp horizontal strip (`cols = frames.length, rows = 1`).
 */
export function stitchPngFramesHorizontal(frames: PNG[], cellSize = 384): Buffer {
  const out = new PNG({ width: frames.length * cellSize, height: cellSize })
  frames.forEach((src, frameIdx) => {
    const xOffset = frameIdx * cellSize
    for (let y = 0; y < cellSize; y++) {
      const sy = Math.min(src.height - 1, Math.floor((y * src.height) / cellSize))
      for (let x = 0; x < cellSize; x++) {
        const sx = Math.min(src.width - 1, Math.floor((x * src.width) / cellSize))
        const sp = (sy * src.width + sx) * 4
        const dp = (y * out.width + (xOffset + x)) * 4
        out.data[dp] = src.data[sp]
        out.data[dp + 1] = src.data[sp + 1]
        out.data[dp + 2] = src.data[sp + 2]
        out.data[dp + 3] = src.data[sp + 3]
      }
    }
  })
  return PNG.sync.write(out)
}

function buildOmniWalkPrompt(params: {
  direction: Direction8
  bible: CharacterBible
  chromaHex: ChromaKeyColor
}): string {
  const { direction, bible, chromaHex } = params
  const isFront = direction === 'S'
  const isBack = direction === 'N'
  const isSide = direction === 'E' || direction === 'W'

  const dirMotionCue = isFront
    ? 'The character walks straight toward the viewer IN PLACE (facing directly forward/south): left leg and right leg clearly alternate stepping forward and lifting high at the knee, shoulders and arms counter-swing gently, cape and ponytail bounce naturally in rhythm.'
    : isBack
      ? 'The character walks straight away from the viewer IN PLACE (facing directly away/north): left boot and right boot clearly alternate lifting high behind showing the dark boot soles, cape hem sways left and right with each step, ponytail bounces gently.'
      : isSide
        ? `The character walks strictly in side profile IN PLACE (${DIRECTION_ANGLES_EN[direction]}): full natural rhythmic left-and-right alternating strides with clear knee bend, trailing heel lift, subtle vertical head and torso bob on every step, counter-swinging shoulders/arms, rhythmic slight vertical bob of the weapon, and flowing secondary wave motion on the hair and cape.`
        : `The character walks strictly at a 3/4 diagonal angle IN PLACE (${DIRECTION_ANGLES_EN[direction]}): natural rhythmic alternating left and right leg strides with knee bends and heel lifts, subtle vertical head and torso bobbing, natural counter-swinging arms, and flowing secondary motion on the hair and cape.`

  return `Use the first image as the starting frame and the second image as the final frame to create a seamless looping 2D HD-2D pixel art RPG walk-in-place sprite animation in a single unbroken locked-off static camera shot.

CHARACTER & ANGLE LOCK:
- Exact character: "${bible.name}" (${bible.englishPrompt}).
- Keep the character STRICTLY facing ${DIRECTION_ANGLES_EN[direction]} for the entire clip — NEVER rotate to another angle, NEVER walk across the screen!
- The character stays centered at the exact same horizontal screen position (like walking on an invisible treadmill) at the exact same scale.

MOTION (FULL-BODY NATURAL RPG WALK CYCLE):
- Perform 2 complete, steady, rhythmic alternating walk cycles from start to end (Left stride -> Passing -> Right stride -> Passing -> smooth loop back into the final frame).
- ${dirMotionCue}
- Keep footsteps steady, crisp, and game-ready (like Octopath Traveler / Sea of Stars HD-2D sprite animation).

STRICT TECHNICAL RULES:
- Static locked-off orthographic camera: ZERO zoom, ZERO pan, ZERO camera shake, ZERO cuts.
- Background MUST remain 100% pure flat solid ${chromaHex} across every frame — ZERO floor tiles, ZERO ground shadow, ZERO dust clouds, ZERO lighting gradients, ZERO glow bloom into the background.
- Preserve exact crisp pixel-art aesthetic, outfit (${bible.outfitDetails}), accessories (${bible.accessoriesAndWeapons}), and exact color palette from the first and last frames.
- Completely silent video: no dialogue, no music, no sound effects.`
}

/**
 * End-to-end Plan A Video-to-Sprite Walk Generator:
 * 1. Pads the square direction anchor to exact 16:9 solid chroma canvas (1280x720)
 * 2. Generates a 3s 720p seamless walk-in-place loop via Gemini Omni 1.2 Flash (first === last frame)
 * 3. Decodes 24fps center-square frames via bundled ffmpeg-static
 * 4. Automatically extracts ONE complete seamless left+right stride cycle via Self-Similarity Matrix (SSM)
 * 5. Stitches exact `targetFrameCount` (6 or 8) crisp frames into a horizontal PNG strip ready for pixelCore!
 */
export async function generateOmniWalkStrip(params: {
  anchorDataUrl: string
  direction: Direction8
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  targetFrameCount: WalkFrameCount
  settings: ModelSettings
  durationSec?: number
  resolution?: '360p' | '720p' | '1080p'
  cellSize?: number
}): Promise<OmniWalkStripResult> {
  const ai = createGeminiClient()
  const {
    anchorDataUrl,
    direction,
    bible,
    chromaHex,
    targetFrameCount,
    settings,
    durationSec = 3,
    resolution = '720p',
    cellSize = 384,
  } = params

  const clampedDuration = Math.max(3, Math.min(10, Math.round(durationSec)))
  const paddedPngBuf = padSquareAnchorTo16x9PngBuffer(anchorDataUrl, chromaHex, 1280, 720)
  const paddedB64 = paddedPngBuf.toString('base64')
  const prompt = buildOmniWalkPrompt({ direction, bible, chromaHex })

  const interaction = await withGeminiRetry(() =>
    ai.interactions.create({
      model: settings.videoModel,
      input: toUserInput([
        { type: 'image', data: paddedB64, mime_type: 'image/png' },
        { type: 'image', data: paddedB64, mime_type: 'image/png' },
        { type: 'text', text: prompt },
      ]) as never,
      response_format: {
        type: 'video',
        aspect_ratio: '16:9',
        resolution,
        duration: `${clampedDuration}s`,
      } as never,
    })
  )

  const video = extractVideoFromInteraction(interaction)
  if (!video) {
    throw new Error(`Gemini Omni 1.2 Flash 未返回 ${direction} 方向视频数据。`)
  }

  const mp4Buffer = Buffer.from(video.data, 'base64')
  const decodedFrames = decodeVideoToSquareFrames(mp4Buffer, { fps: 24, outSize: cellSize })
  if (decodedFrames.length < 2) {
    throw new Error(`解码 ${direction} 方向视频失败：有效帧数不足（${decodedFrames.length}）。`)
  }

  const cycleMeta = selectBestWalkCycleIndices(decodedFrames, targetFrameCount, chromaHex)
  const chosenFrames = cycleMeta.selectedIndices.map((idx) => decodedFrames[idx])
  const stripBuf = stitchPngFramesHorizontal(chosenFrames, cellSize)

  return {
    direction,
    interactionId: (interaction as { id?: string }).id || '',
    stripDataUrl: toDataUrl(stripBuf.toString('base64'), 'image/png'),
    videoDataUrl: toDataUrl(video.data, video.mimeType || 'video/mp4'),
    cols: targetFrameCount,
    rows: 1,
    frameCount: targetFrameCount,
    chromaHex,
    cycleMeta,
    estimatedCostUsd: estimateVideoCostUsd(resolution, clampedDuration),
  }
}
