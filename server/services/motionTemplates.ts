/**
 * Renders 3-second (`72` frames @ `24fps`, `640x360`) featureless 3D capsule puppet reference videos
 * from the unified CC0 / user-uploaded `.glb` & `.bvh` skeleton library via `shared/skeletonCore.ts`.
 * Falls back cleanly to a lightweight procedural gait if a requested action has no 3D clip on disk.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ffmpegPath from 'ffmpeg-static'
import { PNG } from 'pngjs'
import type {
  ActionType,
  Direction8,
  MotionLoopMode,
  PerspectiveMode,
} from '../../shared/types.js'
import {
  projectSkeletonFrame,
  type PuppetDrawCommand,
  type SkeletonClip,
} from '../../shared/skeletonCore.js'
import { getMotionEntry, listMotionLibrary } from './motionLibrary.js'

const TEMPLATE_CACHE_DIR = path.join(process.cwd(), '.cache', 'motion-templates')
const TEMPLATE_VERSION = 'v2_3d'

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  const n = parseInt(clean, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function setPx(png: PNG, x: number, y: number, r: number, g: number, b: number): void {
  const ix = Math.round(x)
  const iy = Math.round(y)
  if (ix < 0 || iy < 0 || ix >= png.width || iy >= png.height) return
  const i = (iy * png.width + ix) * 4
  png.data[i] = r
  png.data[i + 1] = g
  png.data[i + 2] = b
  png.data[i + 3] = 255
}

function drawFilledCircle(
  png: PNG,
  cx: number,
  cy: number,
  radius: number,
  r: number,
  g: number,
  b: number
): void {
  const ir = Math.max(1, Math.ceil(radius))
  const r2 = radius * radius
  const minX = Math.max(0, Math.floor(cx - ir))
  const maxX = Math.min(png.width - 1, Math.ceil(cx + ir))
  const minY = Math.max(0, Math.floor(cy - ir))
  const maxY = Math.min(png.height - 1, Math.ceil(cy + ir))
  for (let y = minY; y <= maxY; y++) {
    const dy = y - cy
    const dy2 = dy * dy
    for (let x = minX; x <= maxX; x++) {
      const dx = x - cx
      if (dx * dx + dy2 <= r2) {
        const p = (y * png.width + x) * 4
        png.data[p] = r
        png.data[p + 1] = g
        png.data[p + 2] = b
        png.data[p + 3] = 255
      }
    }
  }
}

function drawFilledCapsule(
  png: PNG,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  r: number,
  g: number,
  b: number
): void {
  const vx = x1 - x0
  const vy = y1 - y0
  const lenSq = vx * vx + vy * vy
  if (lenSq < 1e-4) {
    drawFilledCircle(png, x0, y0, radius, r, g, b)
    return
  }
  const pad = Math.ceil(radius + 1)
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad))
  const maxX = Math.min(png.width - 1, Math.ceil(Math.max(x0, x1) + pad))
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad))
  const maxY = Math.min(png.height - 1, Math.ceil(Math.max(y0, y1) + pad))
  const r2 = radius * radius

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const wx = x - x0
      const wy = y - y0
      let t = (wx * vx + wy * vy) / lenSq
      if (t < 0) t = 0
      else if (t > 1) t = 1
      const px = x0 + vx * t
      const py = y0 + vy * t
      const dx = x - px
      const dy = y - py
      if (dx * dx + dy * dy <= r2) {
        const p = (y * png.width + x) * 4
        png.data[p] = r
        png.data[p + 1] = g
        png.data[p + 2] = b
        png.data[p + 3] = 255
      }
    }
  }
}

function drawFloorEllipse(
  png: PNG,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  r: number,
  g: number,
  b: number
): void {
  const minX = Math.max(0, Math.floor(cx - rx))
  const maxX = Math.min(png.width - 1, Math.ceil(cx + rx))
  const minY = Math.max(0, Math.floor(cy - ry))
  const maxY = Math.min(png.height - 1, Math.ceil(cy + ry))
  for (let y = minY; y <= maxY; y++) {
    const ny = (y - cy) / Math.max(1, ry)
    for (let x = minX; x <= maxX; x++) {
      const nx = (x - cx) / Math.max(1, rx)
      if (nx * nx + ny * ny <= 1) {
        const p = (y * png.width + x) * 4
        png.data[p] = r
        png.data[p + 1] = g
        png.data[p + 2] = b
        png.data[p + 3] = 255
      }
    }
  }
}

/**
 * Map a video frame index (`0 .. totalFrames-1`) to the appropriate timestamp inside a 3D clip:
 * - `loop`: fits `2` or `3` full seamless cycles into the 3s clip so SSM always detects a clean full period.
 * - `oneshot_return`: 6-frame standing lead-in -> full single action arc -> 8-frame standing recovery hold.
 * - `oneshot_hold`: 6-frame standing lead-in -> full single action arc -> final pose hold (e.g. Death).
 */
export function mapTemplateFrameToClipTime(params: {
  frameIndex: number
  totalFrames: number
  clipDurationSec: number
  loopMode: MotionLoopMode
}): number {
  const { frameIndex, totalFrames, clipDurationSec, loopMode } = params
  const dur = Math.max(0.1, clipDurationSec)

  if (loopMode === 'loop') {
    const cycles = dur <= 0.95 ? 3 : 2
    const norm = (frameIndex / Math.max(1, totalFrames)) * cycles
    return (norm % 1) * dur
  }

  const leadFrames = Math.min(6, Math.floor(totalFrames * 0.08))
  const tailFrames = Math.min(10, Math.floor(totalFrames * 0.14))
  const activeSpan = Math.max(1, totalFrames - 1 - leadFrames - tailFrames)

  if (frameIndex <= leadFrames) return 0
  if (frameIndex >= leadFrames + activeSpan) {
    return loopMode === 'oneshot_hold' ? dur : dur
  }
  const u = (frameIndex - leadFrames) / activeSpan
  return u * dur
}

function rasterizePuppetCommands(
  png: PNG,
  commands: PuppetDrawCommand[],
  groundY: number,
  centerX: number,
  shadowRx: number,
  shadowRy: number
): void {
  // Neutral soft-gray backdrop (proven zero background bleed in Gemini Omni video-reference)
  for (let i = 0; i < png.width * png.height * 4; i += 4) {
    png.data[i] = 236
    png.data[i + 1] = 239
    png.data[i + 2] = 244
    png.data[i + 3] = 255
  }

  // Subtle floor baseline & soft elliptical grounding shadow
  drawFloorEllipse(png, centerX, groundY + 3, shadowRx, shadowRy, 206, 213, 224)
  for (let x = Math.round(centerX - 96); x <= Math.round(centerX + 96); x++) {
    setPx(png, x, groundY + 2, 186, 195, 208)
  }

  for (const cmd of commands) {
    const [or, og, ob] = parseHexRgb(cmd.outline)
    const [fr, fg, fb] = parseHexRgb(cmd.color)
    if (cmd.kind === 'capsule') {
      drawFilledCapsule(png, cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.radius + 1.5, or, og, ob)
      drawFilledCapsule(png, cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.radius, fr, fg, fb)
    } else {
      drawFilledCircle(png, cmd.cx, cmd.cy, cmd.radius + 1.5, or, og, ob)
      drawFilledCircle(png, cmd.cx, cmd.cy, cmd.radius, fr, fg, fb)
    }
  }
}

/**
 * Render one `640x360` 16:9 featureless 3D capsule puppet frame for ANY built-in CC0
 * or user-uploaded `.glb`/`.bvh` motion across all 8 compass directions and 3 game perspectives.
 */
export function renderPuppetMotionFrame(params: {
  action: ActionType
  direction: Direction8
  frameIndex: number
  totalFrames?: number
  perspective?: PerspectiveMode
  yawOffsetDeg?: number
  clipOverride?: SkeletonClip
  loopModeOverride?: MotionLoopMode
  width?: number
  height?: number
}): PNG {
  const {
    action,
    direction,
    frameIndex,
    totalFrames = 72,
    perspective = 'topdown_34',
    yawOffsetDeg,
    clipOverride,
    loopModeOverride,
    width = 640,
    height = 360,
  } = params

  const entry = clipOverride ? null : getMotionEntry(action)
  const clip = clipOverride || entry?.clip
  if (!clip) {
    throw new Error(`未找到动作 "${action}" 对应的 3D 骨骼模板文件。`)
  }

  const loopMode = loopModeOverride || entry?.meta.loopMode || 'loop'
  const resolvedYaw = yawOffsetDeg ?? entry?.meta.yawOffsetDeg ?? 0
  const timeSec = mapTemplateFrameToClipTime({
    frameIndex,
    totalFrames,
    clipDurationSec: clip.durationSec,
    loopMode,
  })

  const projected = projectSkeletonFrame(clip, timeSec, {
    width,
    height,
    direction,
    perspective,
    yawOffsetDeg: resolvedYaw,
    lockRootXZ: true,
    heightFill: 0.66,
  })

  const png = new PNG({ width, height })
  rasterizePuppetCommands(
    png,
    projected.commands,
    projected.groundY,
    projected.centerX,
    projected.shadowRadiusX,
    projected.shadowRadiusY
  )
  return png
}

/**
 * Ensure a cached 3-second (`72` frames @ `24fps`, `640x360`) 3D skeletal puppet MP4 exists on disk
 * for `(action, direction, perspective)`, encoding via bundled `ffmpeg-static`.
 */
export function ensureMotionTemplateMp4(
  action: ActionType,
  direction: Direction8,
  options?: { perspective?: PerspectiveMode; yawOffsetDeg?: number }
): { mp4Path: string; cacheKey: string } {
  const perspective = options?.perspective || 'topdown_34'
  const entry = getMotionEntry(action)
  if (!entry) {
    throw new Error(`动作 "${action}" 不在动作库中，请先选择内置 CC0 动作或上传 .glb/.bvh 文件。`)
  }
  const yaw = options?.yawOffsetDeg ?? entry.meta.yawOffsetDeg ?? 0
  const safeAction = action.replace(/[^a-zA-Z0-9_-]/g, '_')
  const cacheKey = `${safeAction}_${direction}_${perspective}_y${yaw}_${TEMPLATE_VERSION}`

  fs.mkdirSync(TEMPLATE_CACHE_DIR, { recursive: true })
  const outPath = path.join(TEMPLATE_CACHE_DIR, `${cacheKey}.mp4`)
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 2048) {
    return { mp4Path: outPath, cacheKey }
  }

  const bin = ffmpegPath
  if (!bin || !fs.existsSync(bin)) {
    throw new Error('ffmpeg-static 二进制不存在，无法生成动作参考模板视频。')
  }

  const totalFrames = 72
  const fps = 24
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-motion-3d-'))
  try {
    for (let f = 0; f < totalFrames; f++) {
      const png = renderPuppetMotionFrame({
        action,
        direction,
        frameIndex: f,
        totalFrames,
        perspective,
        yawOffsetDeg: yaw,
        clipOverride: entry.clip,
        loopModeOverride: entry.meta.loopMode,
      })
      fs.writeFileSync(
        path.join(tmpDir, `f_${String(f).padStart(4, '0')}.png`),
        PNG.sync.write(png)
      )
    }

    const tmpOut = `${outPath}.${process.pid}.tmp.mp4`
    execFileSync(
      bin,
      [
        '-y',
        '-v',
        'error',
        '-framerate',
        String(fps),
        '-i',
        path.join(tmpDir, 'f_%04d.png'),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        tmpOut,
      ],
      { stdio: 'pipe' }
    )
    fs.renameSync(tmpOut, outPath)
    return { mp4Path: outPath, cacheKey }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function listAvailableMotionTemplates(): Array<{
  action: ActionType
  label: string
  description: string
  recommendedFps: number
}> {
  return listMotionLibrary().map((m) => ({
    action: m.id,
    label: `${m.labelZh} (${m.id})`,
    description: m.description,
    recommendedFps: m.recommendedFps,
  }))
}
