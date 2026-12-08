import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ffmpegPath from 'ffmpeg-static'
import { PNG } from 'pngjs'
import type { ActionType, Direction8 } from '../../shared/types.js'

const TEMPLATE_CACHE_DIR = path.join(process.cwd(), '.cache', 'motion-templates')
const TEMPLATE_VERSION = 'v1'

interface DirVec {
  vx: number
  vy: number
}

const DIR_VECTORS: Record<Direction8, DirVec> = {
  S: { vx: 0, vy: 1 },
  SE: { vx: 0.72, vy: 0.68 },
  E: { vx: 1, vy: 0 },
  NE: { vx: 0.72, vy: -0.68 },
  N: { vx: 0, vy: -1 },
  NW: { vx: -0.72, vy: -0.68 },
  W: { vx: -1, vy: 0 },
  SW: { vx: -0.72, vy: 0.68 },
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

function drawCircle(
  png: PNG,
  cx: number,
  cy: number,
  radius: number,
  r: number,
  g: number,
  b: number
): void {
  const ir = Math.max(1, Math.round(radius))
  const r2 = ir * ir
  for (let dy = -ir; dy <= ir; dy++) {
    for (let dx = -ir; dx <= ir; dx++) {
      if (dx * dx + dy * dy <= r2) setPx(png, cx + dx, cy + dy, r, g, b)
    }
  }
}

function drawCapsule(
  png: PNG,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  r: number,
  g: number,
  b: number
): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)))
  const rad = Math.max(1, thickness / 2)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    drawCircle(png, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, rad, r, g, b)
  }
}

/**
 * Render one frame of a featureless high-contrast anatomical motion puppet (`640x360`, 16:9)
 * for `walk` or `run` across any of the 8 compass directions.
 * Uses neutral slate torso/far-limbs + warm amber near-limbs on light gray backdrop so Gemini Omni
 * transfers ONLY rhythmic biomechanics & stride timing without leaking any costume or background details.
 */
export function renderPuppetMotionFrame(params: {
  action: ActionType
  direction: Direction8
  frameIndex: number
  totalFrames?: number
  width?: number
  height?: number
}): PNG {
  const { action, direction, frameIndex, totalFrames = 72, width = 640, height = 360 } = params
  const png = new PNG({ width, height })

  // Neutral soft-gray backdrop
  for (let i = 0; i < width * height * 4; i += 4) {
    png.data[i] = 236
    png.data[i + 1] = 239
    png.data[i + 2] = 244
    png.data[i + 3] = 255
  }

  const isRun = action === 'run'
  const cycleFrames = isRun ? 26 : 32
  const ramp =
    frameIndex < 6
      ? frameIndex / 6
      : frameIndex > totalFrames - 7
        ? (totalFrames - 1 - frameIndex) / 6
        : 1.0
  const phase = ((frameIndex - 6) / cycleFrames) * Math.PI * 2

  const { vx, vy } = DIR_VECTORS[direction]
  const isFrontBack = Math.abs(vx) < 0.25
  const isSide = Math.abs(vx) > 0.85
  const facingX = vx === 0 ? 1 : Math.sign(vx)
  const horizScale = isSide ? 1.0 : 0.78

  const cx = width / 2
  const floorY = height * 0.84

  // Subtle floor baseline reference
  for (let x = Math.round(cx - 96); x <= Math.round(cx + 96); x++) {
    setPx(png, x, floorY + 2, 180, 190, 204)
    setPx(png, x, floorY + 3, 180, 190, 204)
  }

  // Vertical bounce: running has a pronounced flight bounce; walking has a gentle grounded passing rise
  const bounce = isRun
    ? -Math.abs(Math.sin(phase)) * 18 * ramp
    : (Math.abs(Math.sin(phase)) * 6 - 3) * ramp

  if (isFrontBack) {
    // Front (S) or Back (N): clear left-vs-right vertical knee drive, foot lift, and opposite pumping elbows
    const isBack = vy < 0
    const hipY = floorY - 94 + bounce
    const shY = hipY - (isRun ? 72 : 78) // slight crouch/forward lean foreshortening when running
    const headY = shY - (isRun ? 32 : 36)
    const hipHalf = 22
    const shHalf = 32
    const leftLead = Math.sin(phase) * ramp
    const rightLead = -leftLead

    const drawFrontBackLeg = (
      hipX: number,
      lead: number,
      r: number,
      g: number,
      b: number,
      thick: number
    ) => {
      const lift = Math.max(0, lead) * (isRun ? 44 : 28)
      const footY = floorY - lift + bounce * 0.3
      const kneeX = hipX + (hipX < cx ? -4 : 4) * Math.max(0, lead)
      const kneeY = (hipY + footY) / 2 - (isRun ? 14 : 6) * Math.max(0, lead)
      drawCapsule(png, hipX, hipY, kneeX, kneeY, thick, r, g, b)
      drawCapsule(png, kneeX, kneeY, hipX, footY - 4, thick - 2, r, g, b)
      drawCapsule(png, hipX - 10, footY - 2, hipX + 10, footY - 2, 11, r - 18, g - 18, b - 18)
    }

    const drawFrontBackArm = (
      shX: number,
      armLead: number,
      r: number,
      g: number,
      b: number,
      thick: number
    ) => {
      // Arms pump opposite to same-side leg
      const swingY = -armLead * (isRun ? 28 : 16)
      const outX = (shX < cx ? -1 : 1) * (isRun ? 14 : 10)
      const elbowX = shX + outX
      const elbowY = shY + (isRun ? 32 : 40) + swingY * 0.55
      const handX = elbowX + (shX < cx ? 6 : -6) * (isRun ? 1 : 0.4)
      const handY = elbowY + (isRun ? 10 : 28) + swingY * 0.45
      drawCapsule(png, shX, shY + 6, elbowX, elbowY, thick, r, g, b)
      drawCapsule(png, elbowX, elbowY, handX, handY, thick - 2, r, g, b)
    }

    // Left (amber) & Right (dark slate) legs
    drawFrontBackLeg(cx - hipHalf, leftLead, 224, 136, 20, 17)
    drawFrontBackLeg(cx + hipHalf, rightLead, 45, 62, 92, 17)

    // Torso block
    drawCapsule(png, cx - 10, hipY, cx - 10, shY, 26, 88, 104, 128)
    drawCapsule(png, cx + 10, hipY, cx + 10, shY, 26, 88, 104, 128)

    // Left & Right arms (pumping opposite to their legs)
    drawFrontBackArm(cx - shHalf, -leftLead, 224, 136, 20, 13)
    drawFrontBackArm(cx + shHalf, -rightLead, 45, 62, 92, 13)

    // Head + facing dot
    drawCircle(png, cx, headY, 24, 65, 80, 104)
    if (!isBack) {
      drawCircle(png, cx, headY + 4, 7, 14, 165, 200)
    }
    return png
  }

  // Side (E / W) and 3/4 Diagonal (SE / NE / SW / NW): bold scissor stride + forward sprint lean!
  const leanX = (isRun ? 18 : 3) * facingX * horizScale * ramp
  const hipX = cx
  const hipY = floorY - 96 + bounce
  const shX = hipX + leanX
  const shY = hipY - (isRun ? 76 : 80)
  const headX = shX + (isRun ? 6 : 2) * facingX * horizScale * ramp
  const headY = shY - 36

  const drawSideLeg = (legPhase: number, r: number, g: number, b: number, thick: number) => {
    const lp = Math.sin(legPhase) * ramp
    const lc = Math.cos(legPhase) * ramp
    const strideSpan = (isRun ? 58 : 38) * horizScale
    const footX = hipX + lp * strideSpan * facingX
    const airLift = isRun
      ? Math.max(0, -lc) * 40 * ramp + (lp < -0.2 ? Math.abs(lp) * 26 : 0)
      : Math.max(0, -lc) * 18 * ramp + (lp < -0.35 ? Math.abs(lp) * 10 : 0)
    const footY = Math.min(floorY, floorY - airLift + bounce * 0.35)
    const kneeForward = (isRun ? (lp >= 0 ? 22 : 12) : lp >= 0 ? 12 : 6) * facingX * horizScale * ramp
    const kneeX = (hipX + footX) / 2 + kneeForward
    const kneeY = (hipY + footY) / 2 - (isRun ? (lp >= 0 ? 18 : 6) : lp >= 0 ? 6 : 2) * ramp
    drawCapsule(png, hipX, hipY, kneeX, kneeY, thick, r, g, b)
    drawCapsule(png, kneeX, kneeY, footX, footY - 4, thick - 2, r, g, b)
    drawCapsule(
      png,
      footX - 4 * facingX,
      footY - 2,
      footX + 16 * facingX,
      footY - 2,
      10,
      Math.max(0, r - 18),
      Math.max(0, g - 18),
      Math.max(0, b - 18)
    )
  }

  const drawSideArm = (armPhase: number, r: number, g: number, b: number, thick: number) => {
    const ap = -Math.sin(armPhase) * ramp
    if (isRun) {
      // Energetic 90-degree bent pumping sprint elbows
      const elbowX = shX + (ap * 34 - 4) * facingX * horizScale
      const elbowY = shY + 36 - Math.abs(ap) * 8
      const handX = elbowX + ((ap >= 0 ? 26 : 16) + 12) * facingX * horizScale * ramp
      const handY = elbowY - (ap >= 0 ? 18 : 2) * ramp
      drawCapsule(png, shX, shY + 8, elbowX, elbowY, thick, r, g, b)
      drawCapsule(png, elbowX, elbowY, handX, handY, thick - 2, r, g, b)
    } else {
      // Relaxed natural walking arm pendulum
      const elbowX = shX + ap * 24 * facingX * horizScale
      const elbowY = shY + 38
      const handX = elbowX + (ap * 18 + 6) * facingX * horizScale
      const handY = elbowY + 26 - Math.max(0, ap) * 10
      drawCapsule(png, shX, shY + 8, elbowX, elbowY, thick, r, g, b)
      drawCapsule(png, elbowX, elbowY, handX, handY, thick - 2, r, g, b)
    }
  }

  // 1. Far limbs (dark blue-slate)
  drawSideLeg(phase + Math.PI, 45, 62, 92, 16)
  drawSideArm(phase + Math.PI, 45, 62, 92, 13)

  // 2. Torso & Head (neutral slate)
  drawCapsule(png, hipX, hipY, shX, shY, isSide ? 30 : 36, 88, 104, 128)
  drawCircle(png, headX, headY, 24, 65, 80, 104)
  // Facing indicator dot pointing cleanly in exact compass vector
  drawCircle(png, headX + vx * 22, headY + vy * 12, 6, 14, 165, 200)

  // 3. Near limbs (warm amber foreground)
  drawSideLeg(phase, 224, 136, 20, 18)
  drawSideArm(phase, 224, 136, 20, 14)

  return png
}

/**
 * Ensure a cached 3-second (`72` frames @ `24fps`, `640x360`) featureless puppet motion reference MP4
 * exists on disk for the requested `(action, direction)` pair, encoding via bundled `ffmpeg-static`.
 */
export function ensureMotionTemplateMp4(action: ActionType, direction: Direction8): string {
  fs.mkdirSync(TEMPLATE_CACHE_DIR, { recursive: true })
  const outPath = path.join(TEMPLATE_CACHE_DIR, `${action}_${direction}_${TEMPLATE_VERSION}.mp4`)
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 2048) {
    return outPath
  }

  const bin = ffmpegPath
  if (!bin || !fs.existsSync(bin)) {
    throw new Error('ffmpeg-static 二进制不存在，无法生成动作参考模板视频。')
  }

  const totalFrames = 72
  const fps = 24
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixelforge-motion-tpl-'))
  try {
    for (let f = 0; f < totalFrames; f++) {
      const png = renderPuppetMotionFrame({ action, direction, frameIndex: f, totalFrames })
      fs.writeFileSync(path.join(tmpDir, `f_${String(f).padStart(4, '0')}.png`), PNG.sync.write(png))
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
    return outPath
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
  return [
    {
      action: 'walk',
      label: '行走 (Walk)',
      description: '标准匀速原地步态循环（2.25 周期/3 秒），适合探索与城镇漫步',
      recommendedFps: 10,
    },
    {
      action: 'run',
      label: '跑步 (Run)',
      description: '前倾冲刺原地奔跑循环（2.5 周期/3 秒，屈肘摆臂 + 高抬腿腾空），适合疾跑冲锋',
      recommendedFps: 14,
    },
  ]
}
