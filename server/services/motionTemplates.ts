/**
 * Renders 3-second (`72` frames @ `24fps`, `1280x720` 720p HD) industry-standard motion reference videos
 * from the unified CC0 / user-uploaded `.glb` & `.bvh` skeleton library via `shared/skeletonCore.ts`
 * and `shared/mannequinMesh.ts`:
 * - `clay_mannequin`: 13,743-triangle studio-lit neutral matte clay mannequin (falls back to parametric clay for custom rigs)
 * - `openpose`: Official OpenPose COCO-18 colored skeleton on pure black (industry ControlNet / DWPose standard)
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'
import { PNG } from 'pngjs'

const execFileAsync = promisify(execFile)
import type {
  ActionType,
  Direction8,
  MotionLoopMode,
  MotionRenderStyle,
  PerspectiveMode,
} from '../../shared/types.js'
import {
  projectSkeletonFrame,
  type ProjectedPuppetFrame,
  type PuppetDrawCommand,
  type SkeletonClip,
} from '../../shared/skeletonCore.js'
import { computeTemplateLoopCycles } from '../../shared/mannequinMesh.js'
import { getMotionEntry, MOTION_TEMPLATE_CACHE_DIR } from './motionLibrary.js'
import { renderSkinnedMannequinFrame } from './mannequinRasterizer.js'

const TEMPLATE_CACHE_DIR = MOTION_TEMPLATE_CACHE_DIR
const TEMPLATE_VERSION = 'v5_mesh'
export const MAX_CACHED_TEMPLATE_MP4S = 64

function pruneTemplateCacheLru(maxFiles = MAX_CACHED_TEMPLATE_MP4S): void {
  try {
    if (!fs.existsSync(TEMPLATE_CACHE_DIR)) return
    const files: Array<{ absPath: string; mtimeMs: number }> = []
    for (const ent of fs.readdirSync(TEMPLATE_CACHE_DIR, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.mp4')) continue
      const absPath = path.join(TEMPLATE_CACHE_DIR, ent.name)
      try {
        const st = fs.statSync(absPath)
        files.push({ absPath, mtimeMs: st.mtimeMs })
      } catch {
        // skip disappearing file
      }
    }
    if (files.length <= maxFiles) return
    files.sort((a, b) => a.mtimeMs - b.mtimeMs)
    const toRemove = files.length - maxFiles
    for (let i = 0; i < toRemove; i++) {
      try {
        fs.unlinkSync(files[i].absPath)
      } catch (err) {
        console.error(`[motionTemplates] Failed to evict LRU template ${files[i].absPath}:`, err)
      }
    }
  } catch (err) {
    console.error('[motionTemplates] Failed to prune template cache:', err)
  }
}

let staleCacheCleaned = false
function cleanupStaleTemplateCachesOnce(): void {
  if (staleCacheCleaned) return
  staleCacheCleaned = true
  try {
    if (!fs.existsSync(TEMPLATE_CACHE_DIR)) return
    const currentSuffix = `_${TEMPLATE_VERSION}.mp4`
    for (const file of fs.readdirSync(TEMPLATE_CACHE_DIR)) {
      if (file.endsWith('.mp4') && !file.endsWith(currentSuffix)) {
        fs.unlinkSync(path.join(TEMPLATE_CACHE_DIR, file))
      }
    }
  } catch {
    // non-fatal cleanup
  }
}

type RgbTuple = [number, number, number]

function parseHexRgb(hex: string): RgbTuple {
  const clean = hex.replace('#', '')
  const n = parseInt(clean, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function blendPx(png: PNG, x: number, y: number, r: number, g: number, b: number, alpha = 1): void {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return
  const p = (y * png.width + x) * 4
  if (alpha >= 0.999) {
    png.data[p] = r
    png.data[p + 1] = g
    png.data[p + 2] = b
    png.data[p + 3] = 255
  } else {
    const inv = 1 - alpha
    png.data[p] = Math.round(r * alpha + png.data[p] * inv)
    png.data[p + 1] = Math.round(g * alpha + png.data[p + 1] * inv)
    png.data[p + 2] = Math.round(b * alpha + png.data[p + 2] * inv)
    png.data[p + 3] = 255
  }
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const cl = Math.max(0, Math.min(1, t))
  return [
    Math.round(a[0] + (b[0] - a[0]) * cl),
    Math.round(a[1] + (b[1] - a[1]) * cl),
    Math.round(a[2] + (b[2] - a[2]) * cl),
  ]
}

/** 3D spherical Lambert + rim shading rasterizer for joints, hands, head ovoids, or flat OpenPose dots */
function drawShadedSphere(
  png: PNG,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  midRgb: RgbTuple,
  hiRgb: RgbTuple | null,
  shadeRgb: RgbTuple | null,
  outlineRgb: RgbTuple,
  alpha = 1,
  withOutline = true
): void {
  const pad = withOutline ? 1.4 : 0
  const oRx = rx + pad
  const oRy = ry + pad
  const minX = Math.max(0, Math.floor(cx - oRx - 1))
  const maxX = Math.min(png.width - 1, Math.ceil(cx + oRx + 1))
  const minY = Math.max(0, Math.floor(cy - oRy - 1))
  const maxY = Math.min(png.height - 1, Math.ceil(cy + oRy + 1))

  const invRx = 1 / Math.max(0.5, rx)
  const invRy = 1 / Math.max(0.5, ry)
  const invORx = 1 / Math.max(0.5, oRx)
  const invORy = 1 / Math.max(0.5, oRy)

  for (let y = minY; y <= maxY; y++) {
    const dy = y - cy
    const ny = dy * invRy
    const ony = dy * invORy
    for (let x = minX; x <= maxX; x++) {
      const dx = x - cx
      const onx = dx * invORx
      const od2 = onx * onx + ony * ony
      if (od2 > 1) continue

      const nx = dx * invRx
      const d2 = nx * nx + ny * ny
      if (d2 > 1) {
        if (withOutline) {
          blendPx(png, x, y, outlineRgb[0], outlineRgb[1], outlineRgb[2], alpha)
        }
        continue
      }

      if (hiRgb && shadeRgb) {
        // Analytical 3D sphere normal dotted with upper-left-front studio light
        const nz = Math.sqrt(Math.max(0, 1 - d2))
        const ndotl = Math.max(0, nx * -0.45 + ny * -0.62 + nz * 0.64)
        const rgb =
          ndotl >= 0.5
            ? lerpRgb(midRgb, hiRgb, (ndotl - 0.5) * 2)
            : lerpRgb(shadeRgb, midRgb, ndotl * 2)
        blendPx(png, x, y, rgb[0], rgb[1], rgb[2], alpha)
      } else {
        blendPx(png, x, y, midRgb[0], midRgb[1], midRgb[2], alpha)
      }
    }
  }
}

/** 3D tapered cylindrical limb rasterizer with cross-section directional shading or flat OpenPose stick */
function drawShadedTaperedLimb(
  png: PNG,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
  midRgb: RgbTuple,
  hiRgb: RgbTuple | null,
  shadeRgb: RgbTuple | null,
  outlineRgb: RgbTuple,
  alpha = 1,
  withOutline = true
): void {
  const vx = x1 - x0
  const vy = y1 - y0
  const lenSq = vx * vx + vy * vy
  if (lenSq < 1e-4) {
    drawShadedSphere(
      png,
      x0,
      y0,
      Math.max(r0, r1),
      Math.max(r0, r1),
      midRgb,
      hiRgb,
      shadeRgb,
      outlineRgb,
      alpha,
      withOutline
    )
    return
  }

  const len = Math.sqrt(lenSq)
  // Unit perpendicular normal pointing roughly toward upper-left key light
  let pxDir = -vy / len
  let pyDir = vx / len
  if (pxDir * -0.5 + pyDir * -0.7 < 0) {
    pxDir = -pxDir
    pyDir = -pyDir
  }

  const outlinePad = withOutline ? 1.25 : 0
  const maxR = Math.max(r0, r1) + outlinePad + 1
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - maxR))
  const maxX = Math.min(png.width - 1, Math.ceil(Math.max(x0, x1) + maxR))
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - maxR))
  const maxY = Math.min(png.height - 1, Math.ceil(Math.max(y0, y1) + maxR))

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const wx = x - x0
      const wy = y - y0
      let t = (wx * vx + wy * vy) / lenSq
      if (t < 0) t = 0
      else if (t > 1) t = 1

      const cx = x0 + vx * t
      const cy = y0 + vy * t
      const dx = x - cx
      const dy = y - cy
      const rad = r0 + (r1 - r0) * t
      const distSq = dx * dx + dy * dy
      const outRad = rad + outlinePad
      if (distSq > outRad * outRad) continue

      if (distSq > rad * rad) {
        if (withOutline) {
          blendPx(png, x, y, outlineRgb[0], outlineRgb[1], outlineRgb[2], alpha)
        }
        continue
      }

      if (hiRgb && shadeRgb) {
        // Signed normalized offset u in [-1, 1] across cylinder cross-section -> smooth 3D cylindrical roll-off
        const u = Math.max(-1, Math.min(1, (dx * pxDir + dy * pyDir) / Math.max(0.5, rad)))
        const nz = Math.sqrt(Math.max(0, 1 - u * u))
        const ndotl = Math.max(0, Math.min(1, 0.52 + u * 0.42 + (nz - 0.5) * 0.22))
        const rgb =
          ndotl >= 0.5
            ? lerpRgb(midRgb, hiRgb, (ndotl - 0.5) * 2)
            : lerpRgb(shadeRgb, midRgb, ndotl * 2)
        blendPx(png, x, y, rgb[0], rgb[1], rgb[2], alpha)
      } else {
        blendPx(png, x, y, midRgb[0], midRgb[1], midRgb[2], alpha)
      }
    }
  }
}

function drawThinLine(
  png: PNG,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rgb: RgbTuple,
  alpha = 1
): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    blendPx(png, Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t), rgb[0], rgb[1], rgb[2], alpha)
  }
}

/** Scanline convex/simple polygon fill + crisp 1px edge outline for 3D chest/pelvis/visor facets */
function drawFilledPolygon(
  png: PNG,
  points: Array<[number, number]>,
  fillRgb: RgbTuple,
  outlineRgb: RgbTuple,
  alpha = 1
): void {
  if (points.length < 3) return
  let minY = Infinity
  let maxY = -Infinity
  for (const [, py] of points) {
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }
  const yStart = Math.max(0, Math.floor(minY))
  const yEnd = Math.min(png.height - 1, Math.ceil(maxY))
  const xs: number[] = []

  for (let y = yStart; y <= yEnd; y++) {
    const sy = y + 0.5
    xs.length = 0
    for (let i = 0; i < points.length; i++) {
      const [x1, y1] = points[i]
      const [x2, y2] = points[(i + 1) % points.length]
      if ((y1 <= sy && y2 > sy) || (y2 <= sy && y1 > sy)) {
        xs.push(x1 + ((sy - y1) / (y2 - y1)) * (x2 - x1))
      }
    }
    xs.sort((a, b) => a - b)
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xStart = Math.max(0, Math.floor(xs[i]))
      const xEnd = Math.min(png.width - 1, Math.ceil(xs[i + 1]))
      for (let x = xStart; x <= xEnd; x++) {
        blendPx(png, x, y, fillRgb[0], fillRgb[1], fillRgb[2], alpha)
      }
    }
  }

  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]
    const [x2, y2] = points[(i + 1) % points.length]
    drawThinLine(png, x1, y1, x2, y2, outlineRgb, alpha * 0.85)
  }
}

function drawFloorEllipseAlpha(
  png: PNG,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rgb: RgbTuple,
  alpha: number,
  ringOnly = false
): void {
  if (alpha <= 0.005) return
  const minX = Math.max(0, Math.floor(cx - rx - 1))
  const maxX = Math.min(png.width - 1, Math.ceil(cx + rx + 1))
  const minY = Math.max(0, Math.floor(cy - ry - 1))
  const maxY = Math.min(png.height - 1, Math.ceil(cy + ry + 1))
  for (let y = minY; y <= maxY; y++) {
    const ny = (y - cy) / Math.max(1, ry)
    for (let x = minX; x <= maxX; x++) {
      const nx = (x - cx) / Math.max(1, rx)
      const d2 = nx * nx + ny * ny
      if (ringOnly) {
        if (d2 >= 0.88 && d2 <= 1.03) {
          blendPx(png, x, y, rgb[0], rgb[1], rgb[2], alpha)
        }
      } else if (d2 <= 1) {
        const edgeFade = Math.max(0, 1 - d2 * 0.65)
        blendPx(png, x, y, rgb[0], rgb[1], rgb[2], alpha * edgeFade)
      }
    }
  }
}

/**
 * Map a video frame index (`0 .. totalFrames-1`) to the appropriate timestamp inside a 3D clip:
 * - `loop`: fits an integer number of complete seamless cycles (`computeTemplateLoopCycles`) into the 3s clip
 *   so browser `<video loop>` playback never jumps at 3.0s and pace stays close to real time.
 * - `oneshot_return`: 6-frame standing lead-in -> full single action arc -> 10-frame standing recovery hold.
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
    const cycles = computeTemplateLoopCycles(dur)
    const norm = (frameIndex / Math.max(1, totalFrames)) * cycles
    return (norm % 1) * dur
  }

  const leadFrames = Math.min(6, Math.floor(totalFrames * 0.08))
  const tailFrames = Math.min(10, Math.floor(totalFrames * 0.14))
  const activeSpan = Math.max(1, totalFrames - 1 - leadFrames - tailFrames)

  if (frameIndex <= leadFrames) return 0
  if (frameIndex >= leadFrames + activeSpan) {
    return dur
  }
  const u = (frameIndex - leadFrames) / activeSpan
  return u * dur
}

function rasterizeProjectedFrame(png: PNG, projected: ProjectedPuppetFrame): void {
  const topRgb = parseHexRgb(projected.backgroundTop)
  const botRgb = parseHexRgb(projected.backgroundBottom)

  // Vertical studio cyclorama gradient (Clay Mannequin) or pure black #000000 (OpenPose)
  for (let y = 0; y < png.height; y++) {
    const t = y / Math.max(1, png.height - 1)
    const r = Math.round(topRgb[0] + (botRgb[0] - topRgb[0]) * t)
    const g = Math.round(topRgb[1] + (botRgb[1] - topRgb[1]) * t)
    const b = Math.round(topRgb[2] + (botRgb[2] - topRgb[2]) * t)
    const rowOff = y * png.width * 4
    for (let x = 0; x < png.width; x++) {
      const p = rowOff + x * 4
      png.data[p] = r
      png.data[p + 1] = g
      png.data[p + 2] = b
      png.data[p + 3] = 255
    }
  }

  // Studio perspective turntable disc & dynamic altitude-responsive ground contact shadow
  if (projected.style === 'clay_mannequin') {
    const floorRx = Math.max(66, png.height * 0.25)
    const floorRy = Math.max(14, floorRx * 0.22)
    drawFloorEllipseAlpha(png, projected.centerX, projected.groundY + 2, floorRx, floorRy, [148, 163, 184], 0.34, true)
    drawThinLine(
      png,
      projected.centerX - floorRx,
      projected.groundY + 2,
      projected.centerX + floorRx,
      projected.groundY + 2,
      [148, 163, 184],
      0.26
    )
    drawFloorEllipseAlpha(
      png,
      projected.centerX,
      projected.groundY + 3,
      projected.shadowRadiusX,
      projected.shadowRadiusY,
      [71, 85, 105],
      projected.shadowOpacity,
      false
    )
  }

  const isOpenPose = projected.style === 'openpose'
  for (const cmd of projected.commands as PuppetDrawCommand[]) {
    const midRgb = parseHexRgb(cmd.color)
    const outRgb = parseHexRgb(cmd.outline)
    const alpha = cmd.alpha ?? 1
    if (cmd.kind === 'poly') {
      drawFilledPolygon(png, cmd.points, midRgb, outRgb, alpha)
    } else if (cmd.kind === 'limb') {
      const hiRgb = cmd.highlightColor ? parseHexRgb(cmd.highlightColor) : null
      const shRgb = cmd.shadeColor ? parseHexRgb(cmd.shadeColor) : null
      drawShadedTaperedLimb(
        png,
        cmd.x1,
        cmd.y1,
        cmd.r1,
        cmd.x2,
        cmd.y2,
        cmd.r2,
        midRgb,
        hiRgb,
        shRgb,
        outRgb,
        alpha,
        !isOpenPose
      )
    } else {
      const hiRgb = cmd.highlightColor ? parseHexRgb(cmd.highlightColor) : null
      const shRgb = cmd.shadeColor ? parseHexRgb(cmd.shadeColor) : null
      drawShadedSphere(
        png,
        cmd.cx,
        cmd.cy,
        cmd.rx,
        cmd.ry,
        midRgb,
        hiRgb,
        shRgb,
        outRgb,
        alpha,
        !isOpenPose
      )
    }
  }
}

/**
 * Render one `1280x720` (720p HD) 16:9 industry-standard motion reference frame (`clay_mannequin` or `openpose`)
 * for ANY built-in CC0 or user-uploaded `.glb`/`.bvh` motion across all 8 directions & 3 perspectives.
 * Uses the real 13,743-triangle CC0 skinned mannequin mesh when compatible, falling back smoothly to the
 * parametric 3D clay renderer for arbitrary user-uploaded rigs.
 */
export function renderPuppetMotionFrame(params: {
  action: ActionType
  direction: Direction8
  frameIndex: number
  totalFrames?: number
  perspective?: PerspectiveMode
  style?: MotionRenderStyle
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
    style = 'openpose',
    yawOffsetDeg,
    clipOverride,
    loopModeOverride,
    width = 1280,
    height = 720,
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

  if (style === 'clay_mannequin') {
    const skinned = renderSkinnedMannequinFrame({
      clip,
      timeSec,
      width,
      height,
      direction,
      perspective,
      yawOffsetDeg: resolvedYaw,
      lockRootXZ: true,
      heightFill: 0.68,
    })
    if (skinned) return skinned
  }

  const projected = projectSkeletonFrame(clip, timeSec, {
    width,
    height,
    direction,
    perspective,
    style,
    yawOffsetDeg: resolvedYaw,
    lockRootXZ: true,
    heightFill: 0.66,
  })

  const png = new PNG({ width, height })
  rasterizeProjectedFrame(png, projected)
  return png
}

/**
 * Ensure a cached 3-second (`72` frames @ `24fps`, `1280x720` 720p HD) motion reference MP4 exists on disk
 * for `(action, direction, perspective, style)`, encoding asynchronously via bundled `ffmpeg-static`.
 */
export async function ensureMotionTemplateMp4(
  action: ActionType,
  direction: Direction8,
  options?: { perspective?: PerspectiveMode; style?: MotionRenderStyle; yawOffsetDeg?: number }
): Promise<{ mp4Path: string; cacheKey: string; fromCache: boolean }> {
  cleanupStaleTemplateCachesOnce()
  const perspective = options?.perspective || 'topdown_34'
  const style: MotionRenderStyle = options?.style === 'clay_mannequin' ? 'clay_mannequin' : 'openpose'
  const entry = getMotionEntry(action)
  if (!entry) {
    throw new Error(`动作 "${action}" 不在动作库中，请先选择内置 CC0 动作或上传 .glb/.bvh 文件。`)
  }
  const yaw = options?.yawOffsetDeg ?? entry.meta.yawOffsetDeg ?? 0
  const safeAction = action.replace(/[^a-zA-Z0-9_-]/g, '_')
  const cacheKey = `${safeAction}_${direction}_${perspective}_${style}_y${yaw}_${TEMPLATE_VERSION}`

  await fs.promises.mkdir(TEMPLATE_CACHE_DIR, { recursive: true })
  const outPath = path.join(TEMPLATE_CACHE_DIR, `${cacheKey}.mp4`)
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 2048) {
    // Touch mtime on hit for LRU freshness
    const now = new Date()
    await fs.promises.utimes(outPath, now, now).catch(() => {})
    return { mp4Path: outPath, cacheKey, fromCache: true }
  }

  const bin = ffmpegPath
  if (!bin || !fs.existsSync(bin)) {
    throw new Error('ffmpeg-static 二进制不存在，无法生成动作参考模板视频。')
  }

  const totalFrames = 72
  const fps = 24
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pixelforge-motion-3d-'))
  const tmpOut = `${outPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp.mp4`
  try {
    for (let f = 0; f < totalFrames; f++) {
      const png = renderPuppetMotionFrame({
        action,
        direction,
        frameIndex: f,
        totalFrames,
        perspective,
        style,
        yawOffsetDeg: yaw,
        clipOverride: entry.clip,
        loopModeOverride: entry.meta.loopMode,
        width: 1280,
        height: 720,
      })
      await fs.promises.writeFile(
        path.join(tmpDir, `f_${String(f).padStart(4, '0')}.png`),
        PNG.sync.write(png)
      )
    }

    await execFileAsync(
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
        '-preset',
        'fast',
        '-crf',
        '19',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        tmpOut,
      ],
      { maxBuffer: 4 * 1024 * 1024 }
    )
    await fs.promises.rename(tmpOut, outPath)
    pruneTemplateCacheLru()
    return { mp4Path: outPath, cacheKey, fromCache: false }
  } catch (err) {
    await fs.promises.unlink(tmpOut).catch(() => {})
    throw err
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}
