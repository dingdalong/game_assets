/**
 * Backend 720p pure-TypeScript Z-Buffer software rasterizer for the shared CC0 13,743-triangle
 * humanoid mannequin mesh (`assets/motions/mannequin_mesh.glb`).
 * Shares all GLB parsing, 53-joint LBS skinning, camera projection, and 3-point clay lighting
 * with the browser 60fps WebGL preview via `shared/mannequinMesh.ts`.
 */

import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'
import type { Direction8, PerspectiveMode } from '../../shared/types.js'
import type { SkeletonClip } from '../../shared/skeletonCore.js'
import {
  matchClipToMannequinRig,
  parseMannequinMeshGlb,
  skinMannequinFrame,
  type LoadedMannequinMesh,
} from '../../shared/mannequinMesh.js'

export const SHARED_MANNEQUIN_MESH_PATH = path.join(
  process.cwd(),
  'assets',
  'motions',
  'mannequin_mesh.glb'
)

let cachedMesh: LoadedMannequinMesh | null | undefined

/**
 * Load and cache the shared CC0 13,743-triangle skinned mannequin mesh from `assets/motions/mannequin_mesh.glb`.
 */
export function loadSharedMannequinMesh(): LoadedMannequinMesh | null {
  if (cachedMesh !== undefined) return cachedMesh
  if (!fs.existsSync(SHARED_MANNEQUIN_MESH_PATH)) {
    cachedMesh = null
    return null
  }
  try {
    const raw = fs.readFileSync(SHARED_MANNEQUIN_MESH_PATH)
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
    cachedMesh = parseMannequinMeshGlb(bytes)
    return cachedMesh
  } catch (err) {
    console.error('[mannequinRasterizer] Failed to load shared mannequin mesh:', err)
    cachedMesh = null
    return null
  }
}

function blendPx(png: PNG, x: number, y: number, r: number, g: number, b: number, alpha: number): void {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return
  const p = (y * png.width + x) * 4
  const inv = 1 - alpha
  png.data[p] = Math.round(r * alpha + png.data[p] * inv)
  png.data[p + 1] = Math.round(g * alpha + png.data[p + 1] * inv)
  png.data[p + 2] = Math.round(b * alpha + png.data[p + 2] * inv)
  png.data[p + 3] = 255
}

function drawFloorEllipseAlpha(
  png: PNG,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
  ringOnly: boolean
): void {
  if (alpha <= 0.005) return
  const minX = Math.max(0, Math.floor(cx - rx - 1))
  const maxX = Math.min(png.width - 1, Math.ceil(cx + rx + 1))
  const minY = Math.max(0, Math.floor(cy - ry - 1))
  const maxY = Math.min(png.height - 1, Math.ceil(cy + ry + 1))
  const invRx = 1 / Math.max(1, rx)
  const invRy = 1 / Math.max(1, ry)
  for (let y = minY; y <= maxY; y++) {
    const ny = (y - cy) * invRy
    const ny2 = ny * ny
    for (let x = minX; x <= maxX; x++) {
      const nx = (x - cx) * invRx
      const d2 = nx * nx + ny2
      if (ringOnly) {
        if (d2 >= 0.92 && d2 <= 1.02) {
          blendPx(png, x, y, r, g, b, alpha)
        }
      } else if (d2 <= 1) {
        const fade = (1 - d2) * (1 - d2 * 0.45)
        blendPx(png, x, y, r, g, b, alpha * fade)
      }
    }
  }
}

/**
 * Render one studio-lit 720p (or custom size) frame of the real 13,743-triangle CC0 Mannequin mesh
 * driven by `clip` at `timeSec`. Returns `null` if the clip's skeleton does not match the mannequin rig
 * (caller then falls back cleanly to the general parametric 3D clay renderer).
 */
export function renderSkinnedMannequinFrame(params: {
  clip: SkeletonClip
  timeSec: number
  width: number
  height: number
  direction: Direction8
  perspective?: PerspectiveMode
  yawOffsetDeg?: number
  lockRootXZ?: boolean
  heightFill?: number
}): PNG | null {
  const mesh = loadSharedMannequinMesh()
  if (!mesh) return null

  const jointToNode = matchClipToMannequinRig(mesh, params.clip)
  if (!jointToNode) return null

  const { width, height } = params
  const frame = skinMannequinFrame({
    mesh,
    clip: params.clip,
    jointToNode,
    timeSec: params.timeSec,
    width,
    height,
    direction: params.direction,
    perspective: params.perspective,
    yawOffsetDeg: params.yawOffsetDeg,
    lockRootXZ: params.lockRootXZ,
    heightFill: params.heightFill,
  })

  // 1. Studio vertical cyclorama gradient background (#EEF2F7 -> #D4DDE8)
  const png = new PNG({ width, height })
  const data = png.data
  for (let y = 0; y < height; y++) {
    const t = y / Math.max(1, height - 1)
    const br = Math.round(238 + (212 - 238) * t)
    const bg = Math.round(242 + (221 - 242) * t)
    const bb = Math.round(247 + (232 - 247) * t)
    const rowOff = y * width * 4
    for (let x = 0; x < width; x++) {
      const p = rowOff + x * 4
      data[p] = br
      data[p + 1] = bg
      data[p + 2] = bb
      data[p + 3] = 255
    }
  }

  // 2. Studio turntable disc + dynamic altitude-responsive soft ground contact shadow
  drawFloorEllipseAlpha(
    png,
    frame.centerX,
    frame.groundY + 3,
    frame.floorRx,
    frame.floorRy,
    148,
    163,
    184,
    0.34,
    true
  )
  const crossMinX = Math.max(0, Math.round(frame.centerX - frame.floorRx))
  const crossMaxX = Math.min(width - 1, Math.round(frame.centerX + frame.floorRx))
  const crossY = Math.round(frame.groundY + 3)
  for (let x = crossMinX; x <= crossMaxX; x++) {
    blendPx(png, x, crossY, 148, 163, 184, 0.24)
  }
  drawFloorEllipseAlpha(
    png,
    frame.centerX,
    frame.groundY + 4,
    frame.shadowRx,
    frame.shadowRy,
    58,
    72,
    92,
    frame.shadowOpacity,
    false
  )

  // 3. Z-Buffer Scanline Gouraud Triangle Rasterization
  const zBuf = new Float32Array(width * height)
  zBuf.fill(-1e9)
  const mask = new Uint8Array(width * height)

  for (const prim of frame.primitives) {
    const { sx, sy, sz, vr, vg, vb, indices } = prim
    const triCount = indices.length / 3

    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3]
      const i1 = indices[t * 3 + 1]
      const i2 = indices[t * 3 + 2]

      const x0 = sx[i0]
      const y0 = sy[i0]
      const x1 = sx[i1]
      const y1 = sy[i1]
      const x2 = sx[i2]
      const y2 = sy[i2]

      // Signed 2x area in screen coordinates (Y down): glTF CCW front-facing triangles have area < 0
      const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
      if (area >= -1e-4) continue

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)))
      const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)))
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)))
      const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)))
      if (minX > maxX || minY > maxY) continue

      const invArea = 1 / area
      const z0 = sz[i0]
      const z1 = sz[i1]
      const z2 = sz[i2]
      const r0 = vr[i0]
      const g0 = vg[i0]
      const b0 = vb[i0]
      const r1 = vr[i1]
      const g1 = vg[i1]
      const b1 = vb[i1]
      const r2 = vr[i2]
      const g2 = vg[i2]
      const b2 = vb[i2]

      const dx12 = x2 - x1
      const dy12 = y2 - y1
      const dx20 = x0 - x2
      const dy20 = y0 - y2
      const dx01 = x1 - x0
      const dy01 = y1 - y0

      for (let py = minY; py <= maxY; py++) {
        const cy = py + 0.5
        const rowOff = py * width
        let e0 = dx12 * (cy - y1) - dy12 * (minX + 0.5 - x1)
        let e1 = dx20 * (cy - y2) - dy20 * (minX + 0.5 - x2)
        let e2 = dx01 * (cy - y0) - dy01 * (minX + 0.5 - x0)

        for (let px = minX; px <= maxX; px++) {
          if (e0 <= 1e-4 && e1 <= 1e-4 && e2 <= 1e-4) {
            const w0 = e0 * invArea
            const w1 = e1 * invArea
            const w2 = e2 * invArea
            const z = w0 * z0 + w1 * z1 + w2 * z2
            const idx = rowOff + px
            if (z > zBuf[idx]) {
              zBuf[idx] = z
              mask[idx] = 1
              const p = idx * 4
              data[p] = (w0 * r0 + w1 * r1 + w2 * r2 + 0.5) | 0
              data[p + 1] = (w0 * g0 + w1 * g1 + w2 * g2 + 0.5) | 0
              data[p + 2] = (w0 * b0 + w1 * b1 + w2 * b2 + 0.5) | 0
            }
          }
          e0 -= dy12
          e1 -= dy20
          e2 -= dy01
        }
      }
    }
  }

  // 4. Lightweight 1-pass silhouette edge smoothing (eliminates jagged outer triangle edges in ~1.5ms)
  const copy = new Uint8ClampedArray(data)
  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * width
    for (let x = 1; x < width - 1; x++) {
      const idx = rowOff + x
      const m = mask[idx]
      if (
        m === mask[idx - 1] &&
        m === mask[idx + 1] &&
        m === mask[idx - width] &&
        m === mask[idx + width]
      ) {
        continue
      }
      const p = idx * 4
      const pl = (idx - 1) * 4
      const pr = (idx + 1) * 4
      const pu = (idx - width) * 4
      const pd = (idx + width) * 4
      data[p] = (copy[p] * 4 + copy[pl] + copy[pr] + copy[pu] + copy[pd]) >> 3
      data[p + 1] = (copy[p + 1] * 4 + copy[pl + 1] + copy[pr + 1] + copy[pu + 1] + copy[pd + 1]) >> 3
      data[p + 2] = (copy[p + 2] * 4 + copy[pl + 2] + copy[pr + 2] + copy[pu + 2] + copy[pd + 2]) >> 3
    }
  }

  return png
}
