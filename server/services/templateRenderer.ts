import { PNG } from 'pngjs'
import type { Direction8, WalkFrameCount } from '../../shared/types.js'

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
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      setPx(png, x + dx, y + dy, c)
    }
  }
}

function fillCircle(png: PNG, cx: number, cy: number, r: number, c: RGBA): void {
  const r2 = r * r
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy <= r2) {
        setPx(png, cx + dx, cy + dy, c)
      }
    }
  }
}

function drawLine(
  png: PNG,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  c: RGBA
): void {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const x = x0 + (x1 - x0) * t
    const y = y0 + (y1 - y0) * t
    fillCircle(png, x, y, Math.max(1, Math.floor(thickness / 2)), c)
  }
}

const GUIDE_BG: RGBA = { r: 245, g: 247, b: 250, a: 255 }
const GUIDE_GRID: RGBA = { r: 205, g: 213, b: 224, a: 255 }
const GUIDE_FLOOR: RGBA = { r: 148, g: 163, b: 184, a: 255 }
const GUIDE_TORSO: RGBA = { r: 71, g: 85, b: 105, a: 255 }
const GUIDE_HEAD: RGBA = { r: 51, g: 65, b: 85, a: 255 }
const GUIDE_FACE_ARROW: RGBA = { r: 14, g: 165, b: 233, a: 255 }
const GUIDE_LEFT_LIMB: RGBA = { r: 239, g: 68, b: 68, a: 255 } // Red = Left side
const GUIDE_RIGHT_LIMB: RGBA = { r: 34, g: 197, b: 94, a: 255 } // Green = Right side

/** Direction angle in radians on top-down ground plane (0 = South/Down, PI/2 = East/Right) */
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

function drawMannequinCell(
  png: PNG,
  cellX: number,
  cellY: number,
  cellSize: number,
  direction: Direction8,
  stridePhase: number, // -1 (left leg fwd) .. 0 (neutral) .. +1 (right leg fwd)
  bobY: number
): void {
  const cx = cellX + cellSize / 2
  const floorY = cellY + cellSize * 0.84
  const scale = cellSize / 256

  // Cell divider border
  for (let x = cellX; x < cellX + cellSize; x++) {
    setPx(png, x, cellY, GUIDE_GRID)
    setPx(png, x, cellY + cellSize - 1, GUIDE_GRID)
  }
  for (let y = cellY; y < cellY + cellSize; y++) {
    setPx(png, cellX, y, GUIDE_GRID)
    setPx(png, cellX + cellSize - 1, y, GUIDE_GRID)
  }

  // Foot baseline dashed guide
  for (let x = cellX + 20 * scale; x < cellX + cellSize - 20 * scale; x += 6) {
    fillRect(png, x, floorY, 3, 2, GUIDE_FLOOR)
  }

  const { vx, vy } = DIR_VECTOR[direction]
  // Perpendicular shoulder axis
  const perpX = vy
  const isSide = Math.abs(vx) > 0.85

  const hipY = floorY - 58 * scale + bobY * scale
  const shoulderY = floorY - 112 * scale + bobY * scale
  const headY = floorY - 146 * scale + bobY * scale

  const strideHoriz = stridePhase * 28 * scale * (isSide ? Math.sign(vx) : Math.abs(vx) * 0.85 * Math.sign(vx || 1))
  const strideVert = stridePhase * 10 * scale * (Math.abs(vy) > 0.3 ? Math.sign(vy) : 0)
  const liftL = stridePhase < -0.15 ? -10 * scale * Math.abs(stridePhase) : 0
  const liftR = stridePhase > 0.15 ? -10 * scale * Math.abs(stridePhase) : 0

  const hipOffsetX = perpX * 14 * scale
  const shoulderOffsetX = perpX * 22 * scale

  // Legs (left = red, right = green)
  const lHipX = cx - hipOffsetX
  const rHipX = cx + hipOffsetX
  const lFootX = lHipX + strideHoriz
  const rFootX = rHipX - strideHoriz
  const lFootY = floorY + strideVert + liftL
  const rFootY = floorY - strideVert + liftR

  drawLine(png, lHipX, hipY, lFootX, lFootY, Math.round(10 * scale), GUIDE_LEFT_LIMB)
  drawLine(png, rHipX, hipY, rFootX, rFootY, Math.round(10 * scale), GUIDE_RIGHT_LIMB)

  // Torso block
  const torsoW = Math.round((isSide ? 28 : 44) * scale)
  const torsoH = Math.round(56 * scale)
  fillRect(png, cx - torsoW / 2, shoulderY, torsoW, torsoH, GUIDE_TORSO)

  // Arms swing opposite to legs
  const armSwingX = -strideHoriz * 0.9
  const armSwingY = -strideVert * 0.6
  const lShX = cx - shoulderOffsetX
  const rShX = cx + shoulderOffsetX
  drawLine(
    png,
    lShX,
    shoulderY + 6 * scale,
    lShX + armSwingX,
    hipY + 12 * scale + armSwingY,
    Math.round(8 * scale),
    GUIDE_LEFT_LIMB
  )
  drawLine(
    png,
    rShX,
    shoulderY + 6 * scale,
    rShX - armSwingX,
    hipY + 12 * scale - armSwingY,
    Math.round(8 * scale),
    GUIDE_RIGHT_LIMB
  )

  // Head
  fillCircle(png, cx, headY, Math.round(24 * scale), GUIDE_HEAD)

  // Facing indicator arrow on head/chest (cyan)
  const arrowStartX = cx + vx * 10 * scale
  const arrowStartY = headY + vy * 8 * scale
  const arrowEndX = cx + vx * 36 * scale
  const arrowEndY = headY + vy * 24 * scale
  drawLine(png, arrowStartX, arrowStartY, arrowEndX, arrowEndY, Math.round(6 * scale), GUIDE_FACE_ARROW)
  fillCircle(png, arrowEndX, arrowEndY, Math.round(6 * scale), GUIDE_FACE_ARROW)
}

/**
 * Render a clean horizontal turnaround layout guide (4:1 or 8:1) showing equal cells,
 * foot baseline, and facing direction arrows for Nano Banana 2.1 multi-ref guidance.
 */
export function renderTurnaroundGuideBase64(directions: readonly Direction8[]): string {
  const cellSize = 256
  const width = directions.length * cellSize
  const height = cellSize
  const png = createCanvas(width, height, GUIDE_BG)

  directions.forEach((dir, idx) => {
    drawMannequinCell(png, idx * cellSize, 0, cellSize, dir, 0, 0)
  })

  return PNG.sync.write(png).toString('base64')
}

/**
 * Render a walk-cycle gait phase guide PNG:
 * - 4 frames: 4:1 strip (1024x256)
 * - 6 frames: 3:2 grid (768x512, 3 cols x 2 rows)
 */
export function renderWalkGaitGuideBase64(
  direction: Direction8,
  frameCount: WalkFrameCount
): string {
  const cellSize = 256
  const cols = frameCount === 4 ? 4 : 3
  const rows = frameCount === 4 ? 1 : 2
  const png = createCanvas(cols * cellSize, rows * cellSize, GUIDE_BG)

  const phases4: { stride: number; bob: number }[] = [
    { stride: -1.0, bob: 3 }, // Contact Left foot forward
    { stride: 0.0, bob: -3 }, // Passing / Neutral upright
    { stride: 1.0, bob: 3 }, // Contact Right foot forward
    { stride: 0.0, bob: -3 }, // Passing / Neutral opposite
  ]

  const phases6: { stride: number; bob: number }[] = [
    { stride: -1.0, bob: 4 }, // Contact L
    { stride: -0.55, bob: 6 }, // Down L
    { stride: 0.0, bob: -4 }, // Passing L
    { stride: 1.0, bob: 4 }, // Contact R
    { stride: 0.55, bob: 6 }, // Down R
    { stride: 0.0, bob: -4 }, // Passing R
  ]

  const phases = frameCount === 4 ? phases4 : phases6

  phases.forEach((p, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    drawMannequinCell(png, col * cellSize, row * cellSize, cellSize, direction, p.stride, p.bob)
  })

  return PNG.sync.write(png).toString('base64')
}

export function getChromaRgb(hex: string): RGBA {
  return hexToRgb(hex)
}

/**
 * Downscale a large PNG base64 reference image to <= maxSide pixels using crisp nearest-neighbor
 * sampling so multi-image reference payloads stay tiny (~150-300KB) and upload fast without timeouts.
 */
export function compactReferencePngBase64(base64Data: string, mimeType: string, maxSide = 512): {
  data: string
  mime_type: string
} {
  if (mimeType !== 'image/png') {
    return { data: base64Data, mime_type: mimeType }
  }
  try {
    const raw = Buffer.from(base64Data, 'base64')
    const src = PNG.sync.read(raw)
    if (src.width <= maxSide && src.height <= maxSide) {
      return { data: base64Data, mime_type: mimeType }
    }
    const scale = maxSide / Math.max(src.width, src.height)
    const dstW = Math.max(1, Math.round(src.width * scale))
    const dstH = Math.max(1, Math.round(src.height * scale))
    const dst = new PNG({ width: dstW, height: dstH })
    for (let y = 0; y < dstH; y++) {
      const sy = Math.min(src.height - 1, Math.floor((y * src.height) / dstH))
      for (let x = 0; x < dstW; x++) {
        const sx = Math.min(src.width - 1, Math.floor((x * src.width) / dstW))
        const sp = (sy * src.width + sx) * 4
        const dp = (y * dstW + x) * 4
        dst.data[dp] = src.data[sp]
        dst.data[dp + 1] = src.data[sp + 1]
        dst.data[dp + 2] = src.data[sp + 2]
        dst.data[dp + 3] = src.data[sp + 3]
      }
    }
    return { data: PNG.sync.write(dst).toString('base64'), mime_type: 'image/png' }
  } catch {
    return { data: base64Data, mime_type: mimeType }
  }
}
