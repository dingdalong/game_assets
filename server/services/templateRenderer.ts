import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import ffmpegStatic from 'ffmpeg-static'
import { PNG } from 'pngjs'
import type { Direction8, ActionFrameCount } from '../../shared/types.js'
import { decodePngDataUrl } from './sceneLayerMetrics.js'

const execFileAsync = promisify(execFile)

interface RGBA {
  r: number
  g: number
  b: number
  a: number
}

function hexToRgb(hex: string): RGBA {
  const clean = hex.replace('#', '')
  const num = parseInt(clean, 16)
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
    a: 255,
  }
}

function createCanvas(width: number, height: number, bg: RGBA): PNG {
  const png = new PNG({ width, height })
  for (let i = 0; i < width * height; i++) {
    const idx = i * 4
    png.data[idx] = bg.r
    png.data[idx + 1] = bg.g
    png.data[idx + 2] = bg.b
    png.data[idx + 3] = bg.a
  }
  return png
}

function setPx(png: PNG, x: number, y: number, c: RGBA): void {
  const ix = Math.round(x)
  const iy = Math.round(y)
  if (ix < 0 || iy < 0 || ix >= png.width || iy >= png.height) return
  const idx = (iy * png.width + ix) * 4
  png.data[idx] = c.r
  png.data[idx + 1] = c.g
  png.data[idx + 2] = c.b
  png.data[idx + 3] = c.a
}

function fillRect(png: PNG, x: number, y: number, w: number, h: number, c: RGBA): void {
  for (let dy = 0; dy < Math.round(h); dy++) {
    for (let dx = 0; dx < Math.round(w); dx++) {
      setPx(png, x + dx, y + dy, c)
    }
  }
}

function fillCircle(png: PNG, cx: number, cy: number, r: number, c: RGBA): void {
  const ir = Math.max(1, Math.round(r))
  const r2 = ir * ir
  for (let dy = -ir; dy <= ir; dy++) {
    for (let dx = -ir; dx <= ir; dx++) {
      if (dx * dx + dy * dy <= r2) {
        setPx(png, cx + dx, cy + dy, c)
      }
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
  c: RGBA
): void {
  const steps = Math.max(Math.ceil(Math.hypot(x1 - x0, y1 - y0)), 1)
  const radius = Math.max(1, Math.round(thickness / 2))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    fillCircle(png, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, c)
  }
}

const GUIDE_BG: RGBA = { r: 245, g: 247, b: 250, a: 255 }
const GUIDE_GRID: RGBA = { r: 210, g: 218, b: 228, a: 255 }
const GUIDE_FLOOR: RGBA = { r: 148, g: 163, b: 184, a: 255 }
const GUIDE_TORSO: RGBA = { r: 100, g: 116, b: 139, a: 255 }
const GUIDE_HEAD: RGBA = { r: 71, g: 85, b: 105, a: 255 }
const GUIDE_FACE_ARROW: RGBA = { r: 6, g: 182, b: 212, a: 255 }

// Depth-layered limb colors so the AI clearly sees WHICH leg/arm is foreground vs background:
// FAR (shadowed background limb) = Dark Blue-Slate; NEAR (lit foreground limb) = Bright Amber-Orange
const FAR_LIMB: RGBA = { r: 45, g: 62, b: 92, a: 255 }
const FAR_BOOT: RGBA = { r: 24, g: 36, b: 58, a: 255 }
const NEAR_LIMB: RGBA = { r: 245, g: 158, b: 11, a: 255 }
const NEAR_BOOT: RGBA = { r: 194, g: 88, b: 12, a: 255 }

/** Direction angle on top-down ground plane */
const DIR_VECTOR: Record<Direction8, { vx: number; vy: number }> = {
  S: { vx: 0, vy: 1 },
  SE: { vx: 0.72, vy: 0.68 },
  E: { vx: 1, vy: 0 },
  NE: { vx: 0.72, vy: -0.68 },
  N: { vx: 0, vy: -1 },
  NW: { vx: -0.72, vy: -0.68 },
  W: { vx: -1, vy: 0 },
  SW: { vx: -0.72, vy: 0.68 },
}

interface GaitPoseSpec {
  /** -1 = Left/Near leg far forward, 0 = Passing neutral, +1 = Right/Far leg far forward */
  stride: number
  /** Which leg is tucked/lifted while passing through neutral (-1 = left/near lifted, +1 = right/far lifted, 0 = idle) */
  passingLift: -1 | 0 | 1
  /** Vertical body bob in 256px reference units (negative = taller upright) */
  bob: number
}

function drawLayeredMannequinCell(
  png: PNG,
  cellX: number,
  cellY: number,
  cellSize: number,
  direction: Direction8,
  pose: GaitPoseSpec
): void {
  const cx = cellX + cellSize / 2
  const floorY = cellY + cellSize * 0.85
  const s = cellSize / 256

  // Subtle cell boundary
  for (let x = cellX; x < cellX + cellSize; x++) {
    setPx(png, x, cellY, GUIDE_GRID)
    setPx(png, x, cellY + cellSize - 1, GUIDE_GRID)
  }
  for (let y = cellY; y < cellY + cellSize; y++) {
    setPx(png, cellX, y, GUIDE_GRID)
    setPx(png, cellX + cellSize - 1, y, GUIDE_GRID)
  }

  // Foot baseline & head-crown reference guide lines (keeps character height 100% locked!)
  const headLineY = cellY + cellSize * 0.19
  for (let x = cellX + 18 * s; x < cellX + cellSize - 18 * s; x += 6) {
    fillRect(png, x, floorY, 3, 2, GUIDE_FLOOR)
    fillRect(png, x, headLineY, 3, 1, GUIDE_GRID)
  }

  const { vx, vy } = DIR_VECTOR[direction]
  const isFrontBack = Math.abs(vx) < 0.25
  const isSide = Math.abs(vx) > 0.85
  const facingDirX = vx === 0 ? 1 : Math.sign(vx)

  const hipY = floorY - 62 * s + pose.bob * s
  const shoulderY = floorY - 116 * s + pose.bob * s
  const headY = floorY - 148 * s + pose.bob * s

  if (isFrontBack) {
    // FRONT (S) / BACK (N): clear left-vs-right foot elevation & forward plant swap!
    // Left limb = AMBER (left side of character), Right limb = DARK SLATE (right side of character)
    const hipHalf = 15 * s
    const shHalf = 23 * s
    const lHipX = cx - hipHalf
    const rHipX = cx + hipHalf

    let lFootY = floorY
    let rFootY = floorY
    let lArmY = hipY + 12 * s
    let rArmY = hipY + 12 * s

    if (pose.stride < -0.2) {
      // Contact A: Left foot planted LOW & forward, Right foot LIFTED HIGH off ground!
      lFootY = floorY + 3 * s
      rFootY = floorY - 26 * s * Math.abs(pose.stride)
      rArmY = hipY + 18 * s // Right arm swings down/forward
      lArmY = hipY - 4 * s // Left arm swings back/up
    } else if (pose.stride > 0.2) {
      // Contact B (STRICT OPPOSITE): Right foot planted LOW & forward, Left foot LIFTED HIGH!
      rFootY = floorY + 3 * s
      lFootY = floorY - 26 * s * Math.abs(pose.stride)
      lArmY = hipY + 18 * s
      rArmY = hipY - 4 * s
    } else if (pose.passingLift !== 0) {
      // Passing: slight lift on swinging foot
      if (pose.passingLift < 0) lFootY = floorY - 6 * s
      else rFootY = floorY - 6 * s
    }

    // Draw both legs with distinct left/right colors & boots
    const drawFrontLeg = (hx: number, fy: number, limbC: RGBA, bootC: RGBA) => {
      const kneeY = (hipY + fy) / 2
      drawCapsule(png, hx, hipY, hx, kneeY, 13 * s, limbC)
      drawCapsule(png, hx, kneeY, hx, fy - 4 * s, 12 * s, limbC)
      fillRect(png, hx - 9 * s, fy - 7 * s, 18 * s, 9 * s, bootC)
    }

    // Paint lifted back leg first, planted forward leg on top
    if (lFootY < rFootY) {
      drawFrontLeg(lHipX, lFootY, NEAR_LIMB, NEAR_BOOT)
      drawFrontLeg(rHipX, rFootY, FAR_LIMB, FAR_BOOT)
    } else {
      drawFrontLeg(rHipX, rFootY, FAR_LIMB, FAR_BOOT)
      drawFrontLeg(lHipX, lFootY, NEAR_LIMB, NEAR_BOOT)
    }

    // Torso
    fillRect(png, cx - 22 * s, shoulderY, 44 * s, 56 * s, GUIDE_TORSO)

    // Arms (clearly swinging opposite to legs)
    drawCapsule(png, cx - shHalf, shoulderY + 6 * s, cx - shHalf - 4 * s, lArmY, 11 * s, NEAR_LIMB)
    drawCapsule(png, cx + shHalf, shoulderY + 6 * s, cx + shHalf + 4 * s, rArmY, 11 * s, FAR_LIMB)
  } else {
    // SIDE (E/W) & 3/4 DIAGONAL (SE/SW/NE/NW):
    // Depth-layered silhouette!
    // FAR limb (background, DARK BLUE-SLATE) is drawn BEHIND torso;
    // NEAR limb (foreground, BRIGHT AMBER) is drawn IN FRONT OF torso!
    const isBackDiag = vy < -0.3
    const horizScale = isSide ? 1.0 : isBackDiag ? 0.55 : 0.8
    const strideSpan = 42 * s * horizScale * facingDirX
    const hipSep = isSide ? 2 * s : 12 * s

    // Near leg advances when stride < 0 (Contact A); Far leg advances when stride > 0 (Contact B).
    // For back-diagonal (NE/NW), invert lift so Step A lifts the near/back boot high (while far/front
    // leg plants forward) and Step B plants the near/back leg firmly while lifting the far/front boot high!
    const nearLead = isBackDiag ? pose.stride : -pose.stride
    const farLead = isBackDiag ? -pose.stride : pose.stride

    const nearHipX = cx - hipSep * 0.4 * facingDirX
    const farHipX = cx + hipSep * 0.6 * facingDirX

    const nearFootX = nearHipX + nearLead * strideSpan
    const farFootX = farHipX + farLead * strideSpan

    // Trailing leg lifts its heel cleanly off the floor; make lifted boot extra bold for clear alternation
    const nearLift =
      nearLead < -0.2
        ? (isBackDiag ? 26 : 22) * s * Math.abs(nearLead)
        : pose.passingLift < 0
          ? 12 * s
          : 0
    const farLift =
      farLead < -0.2
        ? (isBackDiag ? 26 : 16) * s * Math.abs(farLead)
        : pose.passingLift > 0
          ? 12 * s
          : 0

    const nearFootY = floorY - nearLift
    const farFootY = floorY - farLift

    // Knee bends forward in facing direction when lifted/passing
    const nearKneeX = (nearHipX + nearFootX) / 2 + (nearLift > 4 ? 12 * s * facingDirX : 4 * s * facingDirX)
    const farKneeX = (farHipX + farFootX) / 2 + (farLift > 4 ? 10 * s * facingDirX : 4 * s * facingDirX)
    const nearKneeY = (hipY + nearFootY) / 2 - nearLift * 0.25
    const farKneeY = (hipY + farFootY) / 2 - farLift * 0.25

    // Arms swing strictly OPPOSITE to their own side's leg (bold arm swing for clear visual alternation!)
    const armSpan = 34 * s * horizScale * facingDirX
    const nearHandX = cx - nearLead * armSpan
    const farHandX = cx - farLead * armSpan
    const nearHandY = hipY + 10 * s - Math.abs(nearLead) * 6 * s
    const farHandY = hipY + 10 * s - Math.abs(farLead) * 6 * s

    // 1. FAR (Background) Leg & Arm — DARK BLUE-SLATE
    drawCapsule(png, farHipX, hipY, farKneeX, farKneeY, 13 * s, FAR_LIMB)
    drawCapsule(png, farKneeX, farKneeY, farFootX, farFootY - 4 * s, 12 * s, FAR_LIMB)
    fillRect(
      png,
      farFootX - (facingDirX > 0 ? 6 : 14) * s,
      farFootY - 7 * s,
      20 * s,
      9 * s,
      FAR_BOOT
    )
    drawCapsule(png, farHipX, shoulderY + 7 * s, farHandX, farHandY, 10 * s, FAR_LIMB)

    // 2. Torso Block
    const torsoW = Math.round((isSide ? 28 : 38) * s)
    fillRect(png, cx - torsoW / 2, shoulderY, torsoW, 56 * s, GUIDE_TORSO)

    // 3. NEAR (Foreground) Leg & Arm — BRIGHT AMBER-ORANGE (drawn ON TOP of torso!)
    drawCapsule(png, nearHipX, hipY, nearKneeX, nearKneeY, 14 * s, NEAR_LIMB)
    drawCapsule(png, nearKneeX, nearKneeY, nearFootX, nearFootY - 4 * s, 13 * s, NEAR_LIMB)
    fillRect(
      png,
      nearFootX - (facingDirX > 0 ? 6 : 14) * s,
      nearFootY - 7 * s,
      20 * s,
      9 * s,
      NEAR_BOOT
    )
    drawCapsule(png, nearHipX, shoulderY + 7 * s, nearHandX, nearHandY, 11 * s, NEAR_LIMB)
  }

  // Head + Cyan Facing Arrow
  fillCircle(png, cx, headY, 23 * s, GUIDE_HEAD)
  const arrowStartX = cx + vx * 8 * s
  const arrowStartY = headY + vy * 8 * s
  const arrowEndX = cx + vx * 36 * s
  const arrowEndY = headY + vy * 24 * s
  drawCapsule(png, arrowStartX, arrowStartY, arrowEndX, arrowEndY, 6 * s, GUIDE_FACE_ARROW)
  fillCircle(png, arrowEndX, arrowEndY, 6 * s, GUIDE_FACE_ARROW)
}

/**
 * Render a mathematically exact anatomical-chirality standing mannequin cell for turnaround guidance:
 * - BRIGHT AMBER = ALWAYS the character's ANATOMICAL RIGHT arm/shoulder/leg (viewer's LEFT in front view S)
 * - DARK BLUE-SLATE = ALWAYS the character's ANATOMICAL LEFT arm/shoulder/leg (viewer's RIGHT in front view S)
 * Painter's depth order follows the true 2D cross product `rightVec = (-vy, +vx)` so near-camera vs
 * far-camera limbs are 100% physically accurate across all 8 compass angles (eliminates E/W/NW flips!).
 */
function drawAnatomicalAnchorCell(
  png: PNG,
  cellX: number,
  cellY: number,
  cellSize: number,
  direction: Direction8
): void {
  const cx = cellX + cellSize / 2
  const floorY = cellY + cellSize * 0.85
  const s = cellSize / 256

  // Subtle cell boundary
  for (let x = cellX; x < cellX + cellSize; x++) {
    setPx(png, x, cellY, GUIDE_GRID)
    setPx(png, x, cellY + cellSize - 1, GUIDE_GRID)
  }
  for (let y = cellY; y < cellY + cellSize; y++) {
    setPx(png, cellX, y, GUIDE_GRID)
    setPx(png, cellX + cellSize - 1, y, GUIDE_GRID)
  }

  // Foot baseline & head-crown reference guide lines
  const headLineY = cellY + cellSize * 0.19
  for (let x = cellX + 18 * s; x < cellX + cellSize - 18 * s; x += 6) {
    fillRect(png, x, floorY, 3, 2, GUIDE_FLOOR)
    fillRect(png, x, headLineY, 3, 1, GUIDE_GRID)
  }

  const { vx, vy } = DIR_VECTOR[direction]
  const vLen = Math.hypot(vx, vy) || 1
  const nx = vx / vLen
  const ny = vy / vLen
  // Character's anatomical RIGHT unit vector in screen-space (+x right, +y toward camera = closer!)
  const rx = -ny
  const ry = nx
  const isPureSide = Math.abs(rx) < 0.15

  const hipY = floorY - 62 * s
  const shoulderY = floorY - 116 * s
  const headY = floorY - 148 * s

  const shHalf = 24 * s
  const hipHalf = 14 * s

  const drawAnatomicalSide = (side: 'right' | 'left', isNear: boolean) => {
    const sign = side === 'right' ? 1 : -1
    const sx = rx * sign
    const limbC = side === 'right' ? NEAR_LIMB : FAR_LIMB
    const bootC = side === 'right' ? NEAR_BOOT : FAR_BOOT

    // On pure side views (E/W), pose the NEAR foreground arm clearly bent ~90deg horizontally
    // forward out in front of the chest (so the near shoulder's arm unmistakably IS the forward-
    // reaching foreground arm with NO arm hanging straight down to the thigh), while tucking the
    // FAR background arm completely behind the torso!
    const shX = isPureSide ? cx + (isNear ? -4 * s * nx : 0) : cx + sx * shHalf
    const handX = isPureSide
      ? cx + (isNear ? 34 * s * nx : 2 * s * nx)
      : cx + sx * (shHalf + 5 * s)
    const handY = isPureSide
      ? isNear
        ? shoulderY + 34 * s
        : hipY + 8 * s
      : hipY + (isNear ? 12 * s : 8 * s)
    const hipX = isPureSide ? cx + (isNear ? -2 * s * nx : 6 * s * nx) : cx + sx * hipHalf
    const footX = isPureSide ? cx + (isNear ? -3 * s * nx : 9 * s * nx) : cx + sx * hipHalf
    const legThick = (isNear ? 13 : 11) * s
    const armThick = (isNear ? 12 : 8) * s

    // Leg + boot
    drawCapsule(png, hipX, hipY, footX, floorY - 4 * s, legThick, limbC)
    fillRect(png, footX - 9 * s, floorY - 7 * s, 18 * s, 9 * s, bootC)
    // Shoulder cap + arm (sharp 90-degree forward elbow bend for foreground side-view arm)
    fillCircle(png, shX, shoulderY + 6 * s, (isNear ? 8 : 5.5) * s, limbC)
    if (isPureSide && isNear) {
      const elbowX = cx - 6 * s * nx
      const elbowY = shoulderY + 36 * s
      drawCapsule(png, shX, shoulderY + 6 * s, elbowX, elbowY, armThick, limbC)
      drawCapsule(png, elbowX, elbowY, handX, handY, armThick, limbC)
      fillCircle(png, handX, handY, 7 * s, limbC)
    } else {
      drawCapsule(png, shX, shoulderY + 6 * s, handX, handY, armThick, limbC)
    }
  }

  const torsoW = Math.round((isPureSide ? 28 : Math.abs(rx) > 0.85 ? 44 : 36) * s)
  const rightIsNear = ry >= 0

  // 1. Far side (behind torso)
  drawAnatomicalSide(rightIsNear ? 'left' : 'right', false)
  // 2. Torso
  fillRect(png, cx - torsoW / 2, shoulderY, torsoW, 56 * s, GUIDE_TORSO)
  // 3. Near side (in front of torso)
  drawAnatomicalSide(rightIsNear ? 'right' : 'left', true)

  // Head + Cyan Facing Arrow
  fillCircle(png, cx, headY, 23 * s, GUIDE_HEAD)
  const arrowStartX = cx + vx * 8 * s
  const arrowStartY = headY + vy * 8 * s
  const arrowEndX = cx + vx * 36 * s
  const arrowEndY = headY + vy * 24 * s
  drawCapsule(png, arrowStartX, arrowStartY, arrowEndX, arrowEndY, 6 * s, GUIDE_FACE_ARROW)
  fillCircle(png, arrowEndX, arrowEndY, 6 * s, GUIDE_FACE_ARROW)
}

/**
 * Render a clean horizontal turnaround layout guide (1:1, 4:1, or 8:1) showing equal cells,
 * foot baseline, head crown line, facing direction arrows, AND true anatomical right (AMBER) vs
 * left (DARK BLUE-SLATE) body-side depth coding for Nano Banana 3 guidance.
 */
export function renderAnchorGuideBase64(directions: readonly Direction8[]): string {
  const cellSize = 256
  const width = directions.length * cellSize
  const height = cellSize
  const png = createCanvas(width, height, GUIDE_BG)

  directions.forEach((dir, idx) => {
    drawAnatomicalAnchorCell(png, idx * cellSize, 0, cellSize, dir)
  })

  return PNG.sync.write(png).toString('base64')
}

/**
 * Render a depth-layered walk-cycle gait blueprint PNG:
 * - 4 frames: single-row `4:1` strip (1024x256) with unmistakable opposite-leg alternation (F1 vs F3)
 * - 6 frames: `3:2` grid (768x512, 3 cols x 2 rows)
 */
export function renderWalkGaitGuideBase64(
  direction: Direction8,
  frameCount: ActionFrameCount
): string {
  const cellSize = 256
  const cols = frameCount === 4 ? 4 : 3
  const rows = frameCount === 4 ? 1 : 2
  const png = createCanvas(cols * cellSize, rows * cellSize, GUIDE_BG)

  const phases4: GaitPoseSpec[] = [
    { stride: -1.0, passingLift: 0, bob: 4 }, // F1: Contact A (Left / Near-Amber leg far forward, Far-Slate leg back)
    { stride: 0.0, passingLift: 1, bob: -6 }, // F2: Passing A (Tall upright, Near leg supporting, Far leg passing)
    { stride: 1.0, passingLift: 0, bob: 4 }, // F3: Contact B (STRICT OPPOSITE! Far-Slate leg far forward, Near-Amber leg back)
    { stride: 0.0, passingLift: -1, bob: -6 }, // F4: Passing B (Tall upright, Far leg supporting, Near leg passing)
  ]

  const phases6: GaitPoseSpec[] = [
    { stride: -1.0, passingLift: 0, bob: 4 },
    { stride: -0.55, passingLift: 0, bob: 6 },
    { stride: 0.0, passingLift: 1, bob: -6 },
    { stride: 1.0, passingLift: 0, bob: 4 },
    { stride: 0.55, passingLift: 0, bob: 6 },
    { stride: 0.0, passingLift: -1, bob: -6 },
  ]

  const phases = frameCount === 4 ? phases4 : phases6

  phases.forEach((p, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    drawLayeredMannequinCell(png, col * cellSize, row * cellSize, cellSize, direction, p)
  })

  return PNG.sync.write(png).toString('base64')
}

/**
 * Render a single 1:1 (256x256) depth-layered pose blueprint for contrastive keyframe walk synthesis.
 * - `step_a`: Left / Near-Amber leg forward or planted, Right / Far-Slate leg back or lifted high.
 * - `step_b`: STRICT OPPOSITE — Right / Far-Slate leg forward or planted, Left / Near-Amber leg back or lifted high.
 */
export function renderSingleWalkPoseGuideBase64(
  direction: Direction8,
  phase: 'step_a' | 'step_b'
): string {
  const cellSize = 256
  const png = createCanvas(cellSize, cellSize, GUIDE_BG)
  drawLayeredMannequinCell(png, 0, 0, cellSize, direction, {
    stride: phase === 'step_a' ? -1.0 : 1.0,
    passingLift: 0,
    bob: 4,
  })
  return PNG.sync.write(png).toString('base64')
}

/**
 * Downscale a PNG into a target size using premultiplied-alpha box/area filtering
 * so transparent RGBA edges remain razor-clean with zero dark fringe or nearest-neighbor aliasing.
 */
function resizePngPremultipliedArea(src: PNG, dstW: number, dstH: number): PNG {
  const dst = new PNG({ width: dstW, height: dstH })
  const scaleX = src.width / dstW
  const scaleY = src.height / dstH
  for (let y = 0; y < dstH; y++) {
    const sy0 = y * scaleY
    const sy1 = (y + 1) * scaleY
    const iy0 = Math.max(0, Math.floor(sy0))
    const iy1 = Math.min(src.height - 1, Math.ceil(sy1) - 1)
    for (let x = 0; x < dstW; x++) {
      const sx0 = x * scaleX
      const sx1 = (x + 1) * scaleX
      const ix0 = Math.max(0, Math.floor(sx0))
      const ix1 = Math.min(src.width - 1, Math.ceil(sx1) - 1)
      let wSum = 0
      let aSum = 0
      let prSum = 0
      let pgSum = 0
      let pbSum = 0
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
        if (wy <= 0) continue
        const rowOff = sy * src.width
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
          if (wx <= 0) continue
          const w = wx * wy
          const sp = (rowOff + sx) * 4
          const a = src.data[sp + 3] / 255
          wSum += w
          aSum += w * a
          prSum += w * src.data[sp] * a
          pgSum += w * src.data[sp + 1] * a
          pbSum += w * src.data[sp + 2] * a
        }
      }
      const dp = (y * dstW + x) * 4
      if (wSum > 0 && aSum > 1e-4) {
        dst.data[dp] = Math.min(255, Math.round(prSum / aSum))
        dst.data[dp + 1] = Math.min(255, Math.round(pgSum / aSum))
        dst.data[dp + 2] = Math.min(255, Math.round(pbSum / aSum))
        dst.data[dp + 3] = Math.min(255, Math.round((aSum / wSum) * 255))
      }
    }
  }
  return dst
}

/**
 * Stitch N square (1:1) PNG data URLs horizontally into one clean uniform horizontal sprite strip
 * using premultiplied-alpha area resampling (preserves native transparent RGBA smoothly).
 */
export function stitchHorizontalPngsToDataUrl(frameDataUrls: string[], cellSize = 384): string {
  const frames = frameDataUrls.map(decodePngDataUrl)
  const out = new PNG({ width: frames.length * cellSize, height: cellSize })

  frames.forEach((src, frameIdx) => {
    const resized =
      src.width === cellSize && src.height === cellSize
        ? src
        : resizePngPremultipliedArea(src, cellSize, cellSize)
    const xOffset = frameIdx * cellSize
    for (let y = 0; y < cellSize; y++) {
      for (let x = 0; x < cellSize; x++) {
        const sp = (y * cellSize + x) * 4
        const dp = (y * out.width + (xOffset + x)) * 4
        out.data[dp] = resized.data[sp]
        out.data[dp + 1] = resized.data[sp + 1]
        out.data[dp + 2] = resized.data[sp + 2]
        out.data[dp + 3] = resized.data[sp + 3]
      }
    }
  })

  return `data:image/png;base64,${PNG.sync.write(out).toString('base64')}`
}

/**
 * Measure how strongly the lower half (legs/boots/skirt, y >= 50%) changed between Step A and Step B.
 * Returns a ratio in [0, 1] over foreground lower-body pixels; low values (< 0.20) indicate
 * copy-paste hopping instead of genuine left/right foot alternation.
 */
export function measureLowerHalfDiffRatio(
  dataUrlA: string,
  dataUrlB: string,
  chromaHex: string
): number {
  try {
    const a = decodePngDataUrl(dataUrlA)
    const b = decodePngDataUrl(dataUrlB)
    const bg = hexToRgb(chromaHex)
    const sampleSize = 96
    let unionFg = 0
    let diffFg = 0

    const isFg = (png: PNG, x: number, y: number): { fg: boolean; r: number; g: number; b: number } => {
      const sx = Math.min(png.width - 1, Math.floor((x * png.width) / sampleSize))
      const sy = Math.min(png.height - 1, Math.floor((y * png.height) / sampleSize))
      const p = (sy * png.width + sx) * 4
      const r = png.data[p]
      const g = png.data[p + 1]
      const bl = png.data[p + 2]
      const al = png.data[p + 3]
      if (al < 128) return { fg: false, r, g, b: bl }
      const dist = Math.hypot(r - bg.r, g - bg.g, bl - bg.b)
      return { fg: dist > 75, r, g, b: bl }
    }

    for (let y = Math.floor(sampleSize * 0.52); y < sampleSize; y++) {
      for (let x = 0; x < sampleSize; x++) {
        const pa = isFg(a, x, y)
        const pb = isFg(b, x, y)
        if (!pa.fg && !pb.fg) continue
        unionFg++
        if (pa.fg !== pb.fg) {
          diffFg++
        } else if (Math.hypot(pa.r - pb.r, pa.g - pb.g, pa.b - pb.b) > 55) {
          diffFg++
        }
      }
    }

    return unionFg > 0 ? diffFg / unionFg : 0
  } catch {
    return 1
  }
}

export function getChromaRgb(hex: string): RGBA {
  return hexToRgb(hex)
}

const MAX_COMPACT_REF_CACHE = 64
const compactRefCache = new Map<string, { data: string; mime_type: string }>()
const compactRefInFlight = new Map<string, Promise<{ data: string; mime_type: string }>>()

function resolveFfmpegBinary(): string | null {
  if (typeof ffmpegStatic === 'string' && ffmpegStatic.length > 0) {
    return ffmpegStatic
  }
  return null
}

/**
 * Losslessly transcode an RGBA PNG buffer to a spec-compliant single-frame WebP (`libwebp -lossless 1`)
 * via bundled ffmpeg-static asynchronously so the Node event loop and SSE streams stay responsive.
 * Uses a seekable temp `.webp` file (NOT `pipe:1`, because ffmpeg cannot seek back on stdout pipes
 * to patch the RIFF file-size header at bytes 4..7, leaving `riffSize = 0` which strict decoders
 * like Gemini API reject with HTTP 400).
 * Returns `null` safely if encoding fails or ffmpeg is unavailable.
 */
export async function encodePngBufferToLosslessWebp(pngBuf: Buffer): Promise<Buffer | null> {
  const bin = resolveFfmpegBinary()
  if (!bin) return null
  const token = `pf_ref_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const tmpInPath = path.join(os.tmpdir(), `${token}.png`)
  const tmpOutPath = path.join(os.tmpdir(), `${token}.webp`)
  try {
    await fs.promises.writeFile(tmpInPath, pngBuf)
    await execFileAsync(
      bin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        tmpInPath,
        '-c:v',
        'libwebp',
        '-lossless',
        '1',
        '-compression_level',
        '4',
        tmpOutPath,
      ],
      {
        maxBuffer: 4 * 1024 * 1024,
        timeout: 10_000,
      }
    )
    const out = await fs.promises.readFile(tmpOutPath)
    if (
      out.length >= 16 &&
      out.subarray(0, 4).toString('ascii') === 'RIFF' &&
      out.subarray(8, 12).toString('ascii') === 'WEBP' &&
      out.readUInt32LE(4) === out.length - 8
    ) {
      return out
    }
    return null
  } catch {
    return null
  } finally {
    await Promise.all([
      fs.promises.unlink(tmpInPath).catch(() => {}),
      fs.promises.unlink(tmpOutPath).catch(() => {}),
    ])
  }
}

async function compactNonPngBufferViaFfmpeg(
  rawBuf: Buffer,
  mimeType: string,
  maxSide: number,
  preferWebp: boolean
): Promise<{ data: string; mime_type: string } | null> {
  const bin = resolveFfmpegBinary()
  if (!bin) return null
  const ext = mimeType.includes('webp')
    ? '.webp'
    : mimeType.includes('gif')
      ? '.gif'
      : '.jpg'
  const token = `pf_ref_any_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const tmpIn = path.join(os.tmpdir(), `${token}${ext}`)
  const tmpOut = path.join(os.tmpdir(), `${token}.png`)
  try {
    await fs.promises.writeFile(tmpIn, rawBuf)
    await execFileAsync(
      bin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        tmpIn,
        '-frames:v',
        '1',
        '-vf',
        `scale='min(${maxSide},iw)':'min(${maxSide},ih)':force_original_aspect_ratio=decrease`,
        tmpOut,
      ],
      { maxBuffer: 4 * 1024 * 1024, timeout: 12_000 }
    )
    const scaledPng = await fs.promises.readFile(tmpOut)
    if (preferWebp) {
      const webpBuf = await encodePngBufferToLosslessWebp(scaledPng)
      if (webpBuf && webpBuf.length < scaledPng.length && webpBuf.length < rawBuf.length) {
        return { data: webpBuf.toString('base64'), mime_type: 'image/webp' }
      }
    }
    if (scaledPng.length < rawBuf.length || rawBuf.length > 350 * 1024) {
      return { data: scaledPng.toString('base64'), mime_type: 'image/png' }
    }
    return null
  } catch {
    return null
  } finally {
    await Promise.all([
      fs.promises.unlink(tmpIn).catch(() => {}),
      fs.promises.unlink(tmpOut).catch(() => {}),
    ])
  }
}

/**
 * Downscale a large PNG/JPEG/WebP/GIF base64 reference image to <= maxSide pixels and compress
 * losslessly to RGBA WebP (`image/webp`, ~30-60% smaller than PNG with pixel-identical alpha)
 * whenever WebP is smaller, falling back gracefully to PNG/original. Cached in an in-memory LRU
 * map (with in-flight deduplication) so multi-layer / 8-direction / 10-ref extraction calls stay
 * compact and never trip L-003 inline payload timeouts.
 */
export async function compactReferencePngBase64(
  base64Data: string,
  mimeType: string,
  maxSide = 512,
  options?: { preferWebp?: boolean }
): Promise<{
  data: string
  mime_type: string
}> {
  const normalizedMime = (mimeType || 'image/png').toLowerCase()
  const preferWebp = options?.preferWebp ?? true
  const cacheKey = `${crypto.createHash('sha1').update(base64Data).digest('hex')}:${normalizedMime}:${maxSide}:${preferWebp ? 'w' : 'p'}`
  const cached = compactRefCache.get(cacheKey)
  if (cached) {
    // Refresh LRU order
    compactRefCache.delete(cacheKey)
    compactRefCache.set(cacheKey, cached)
    return cached
  }
  const pending = compactRefInFlight.get(cacheKey)
  if (pending) {
    return pending
  }

  const work = (async () => {
    try {
      const raw = Buffer.from(base64Data, 'base64')
      let result: { data: string; mime_type: string } = {
        data: base64Data,
        mime_type: normalizedMime,
      }

      if (normalizedMime !== 'image/png') {
        const compacted = await compactNonPngBufferViaFfmpeg(raw, normalizedMime, maxSide, preferWebp)
        if (compacted) {
          result = compacted
        }
      } else {
        const src = PNG.sync.read(raw)
        let workingPngBuf: Buffer = raw
        if (src.width > maxSide || src.height > maxSide) {
          const scale = maxSide / Math.max(src.width, src.height)
          const dstW = Math.max(1, Math.round(src.width * scale))
          const dstH = Math.max(1, Math.round(src.height * scale))
          const dst = resizePngPremultipliedArea(src, dstW, dstH)
          workingPngBuf = PNG.sync.write(dst)
        }

        result = {
          data: workingPngBuf === raw ? base64Data : workingPngBuf.toString('base64'),
          mime_type: 'image/png',
        }
        if (preferWebp) {
          const webpBuf = await encodePngBufferToLosslessWebp(workingPngBuf)
          if (webpBuf && webpBuf.length < workingPngBuf.length) {
            result = {
              data: webpBuf.toString('base64'),
              mime_type: 'image/webp',
            }
          }
        }
      }

      if (compactRefCache.size >= MAX_COMPACT_REF_CACHE) {
        const oldestKey = compactRefCache.keys().next().value
        if (oldestKey) compactRefCache.delete(oldestKey)
      }
      compactRefCache.set(cacheKey, result)
      return result
    } catch {
      return { data: base64Data, mime_type: normalizedMime }
    } finally {
      compactRefInFlight.delete(cacheKey)
    }
  })()

  compactRefInFlight.set(cacheKey, work)
  return work
}
