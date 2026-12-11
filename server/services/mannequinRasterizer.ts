/**
 * Backend 720p pure-TypeScript Z-Buffer software rasterizer for the shared CC0 13,743-triangle
 * humanoid mannequin mesh (`assets/motions/mannequin_mesh.glb`).
 * Shares all GLB parsing, 53-joint LBS skinning, camera projection, and 3-point clay lighting
 * with the browser 60fps WebGL preview via `shared/mannequinMesh.ts`.
 */

import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'
import type { CharacterBible, Direction8, MotionLoopMode, PerspectiveMode } from '../../shared/types.js'
import { DIRECTION_YAW_DEG, PERSPECTIVE_PITCH_DEG, type SkeletonClip } from '../../shared/skeletonCore.js'
import {
  matchClipToMannequinRig,
  parseMannequinMeshGlb,
  skinMannequinFrame,
  type LoadedMannequinMesh,
  type MannequinColorMode,
} from '../../shared/mannequinMesh.js'

export const SHARED_MANNEQUIN_MESH_PATH = path.join(
  process.cwd(),
  'assets',
  'motions',
  'mannequin_mesh.glb'
)

let cachedMesh: LoadedMannequinMesh | null = null

/**
 * Load and cache the shared CC0 13,743-triangle skinned mannequin mesh from `assets/motions/mannequin_mesh.glb`.
 * Never caches transient load failures so a subsequent retry can recover automatically.
 */
export function loadSharedMannequinMesh(): LoadedMannequinMesh | null {
  if (cachedMesh) return cachedMesh
  if (!fs.existsSync(SHARED_MANNEQUIN_MESH_PATH)) {
    return null
  }
  try {
    const raw = fs.readFileSync(SHARED_MANNEQUIN_MESH_PATH)
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
    cachedMesh = parseMannequinMeshGlb(bytes)
    return cachedMesh
  } catch (err) {
    console.error('[mannequinRasterizer] Failed to load shared mannequin mesh:', err)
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
  colorMode?: MannequinColorMode
  omitFloorGuide?: boolean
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
    colorMode: params.colorMode ?? 'clay',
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
  if (!params.omitFloorGuide) {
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
  }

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

export type HandPropKind = 'none' | 'polearm' | 'blade' | 'shield' | 'bow' | 'item'

function classifyPropText(text: string): HandPropKind {
  const s = text.trim()
  if (!s) return 'none'
  if (
    /\b(empty|free|unarmed|nothing|none)\b/i.test(s) &&
    !/\b(spear|lance|staff|halberd|polearm|trident|glaive|scythe|sword|blade|katana|dagger|axe|hammer|mace|wand|shield|buckler|bow|crossbow|gun|pistol|rifle|lantern|book|orb|tome)\b/i.test(
      s
    ) &&
    !/(长枪|圣枪|法杖|长矛|镰刀|剑|刀|斧|锤|盾|弓|弩|魔杖|灯笼|法球|书)/.test(s)
  ) {
    return 'none'
  }
  if (/\b(spear|lance|staff|halberd|polearm|trident|glaive|scythe|pike)\b/i.test(s) || /(长枪|圣枪|法杖|长矛|戟|镰刀)/.test(s)) {
    return 'polearm'
  }
  if (/\b(shield|buckler|aegis|tower shield)\b/i.test(s) || /(盾牌|圆盾|塔盾|盾)/.test(s)) {
    return 'shield'
  }
  if (/\b(bow|longbow|recurve|crossbow)\b/i.test(s) || /(长弓|短弓|反曲弓|弓|弩)/.test(s)) {
    return 'bow'
  }
  if (
    /\b(sword|greatsword|blade|katana|dagger|axe|hammer|mace|wand|scepter|rapier|saber|pistol|gun|rifle)\b/i.test(
      s
    ) ||
    /(大剑|长剑|短剑|剑|武士刀|匕首|战斧|斧|战锤|锤|魔杖|权杖|手枪|步枪)/.test(s)
  ) {
    return 'blade'
  }
  if (/\b(hold|holding|grip|gripping|carry|carrying|wield|wielding|lantern|orb|book|tome|torch)\b/i.test(s) || /(手持|握|提着|拿着|灯笼|法球|典籍)/.test(s)) {
    return 'item'
  }
  return 'none'
}

/**
 * Infer minimal 3D placeholder hand props directly from the CharacterBible's locked anatomical
 * right/left descriptions (with fallback to `accessoriesAndWeapons` for older saved characters).
 */
export function inferHandPropsFromBible(bible: CharacterBible | null | undefined): {
  rightProp: HandPropKind
  leftProp: HandPropKind
} {
  if (!bible) return { rightProp: 'none', leftProp: 'none' }
  const rText = bible.characterRightSide?.trim() || ''
  const lText = bible.characterLeftSide?.trim() || ''
  if (rText || lText) {
    return {
      rightProp: classifyPropText(rText),
      leftProp: classifyPropText(lText),
    }
  }
  const gear = bible.accessoriesAndWeapons?.trim() || ''
  if (!gear || /^none$/i.test(gear)) return { rightProp: 'none', leftProp: 'none' }
  const rightClause = gear.match(/right\s+hand[^.;]*/i)?.[0] || ''
  const leftClause = gear.match(/left\s+hand[^.;]*/i)?.[0] || ''
  if (rightClause || leftClause) {
    return {
      rightProp: classifyPropText(rightClause),
      leftProp: classifyPropText(leftClause),
    }
  }
  // If handedness isn't specified, default single weapon to right hand
  return { rightProp: classifyPropText(gear), leftProp: 'none' }
}

interface ProceduralTriMesh {
  positions: number[]
  normals: number[]
  indices: number[]
  albedo: [number, number, number]
}

function addCylinderToMesh(
  mesh: ProceduralTriMesh,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  r0: number,
  r1: number,
  segs = 10
): void {
  const dx = x1 - x0
  const dy = y1 - y0
  const dz = z1 - z0
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-5) return
  const ax = dx / len
  const ay = dy / len
  const az = dz / len
  // Build orthonormal basis (u, v) perpendicular to axis a
  const refX = Math.abs(ay) < 0.9 ? 0 : 1
  const refY = Math.abs(ay) < 0.9 ? 1 : 0
  const refZ = 0
  let ux = ay * refZ - az * refY
  let uy = az * refX - ax * refZ
  let uz = ax * refY - ay * refX
  const uLen = Math.hypot(ux, uy, uz) || 1
  ux /= uLen
  uy /= uLen
  uz /= uLen
  const vx = ay * uz - az * uy
  const vy = az * ux - ax * uz
  const vz = ax * uy - ay * ux

  const base = mesh.positions.length / 3
  for (let i = 0; i <= segs; i++) {
    const ang = (i / segs) * Math.PI * 2
    const c = Math.cos(ang)
    const s = Math.sin(ang)
    const nx = ux * c + vx * s
    const ny = uy * c + vy * s
    const nz = uz * c + vz * s
    mesh.positions.push(x0 + nx * r0, y0 + ny * r0, z0 + nz * r0)
    mesh.normals.push(nx, ny, nz)
    mesh.positions.push(x1 + nx * r1, y1 + ny * r1, z1 + nz * r1)
    mesh.normals.push(nx, ny, nz)
  }
  for (let i = 0; i < segs; i++) {
    const a = base + i * 2
    const b = a + 1
    const c = a + 2
    const d = a + 3
    mesh.indices.push(a, c, b, b, c, d)
  }
}

function addBoxToMesh(
  mesh: ProceduralTriMesh,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number
): void {
  const faces: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [1, 0, 0], v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
    { n: [0, 1, 0], v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
  ]
  for (const f of faces) {
    const base = mesh.positions.length / 3
    for (const [vx, vy, vz] of f.v) {
      mesh.positions.push(cx + vx, cy + vy, cz + vz)
      mesh.normals.push(f.n[0], f.n[1], f.n[2])
    }
    mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
}

function buildHandPropMesh(
  kind: HandPropKind,
  handPos: [number, number, number],
  side: 'right' | 'left'
): ProceduralTriMesh | null {
  if (kind === 'none') return null
  const [hx, hy, hz] = handPos
  // Neutral warm-tinted clay for right-hand prop vs cool-tinted clay for left-hand prop
  // so 3D form reads cleanly with zero neon hue bleed into the rendered sprite
  const albedo: [number, number, number] = side === 'right' ? [196, 178, 152] : [148, 168, 192]
  const mesh: ProceduralTriMesh = { positions: [], normals: [], indices: [], albedo }
  const outSign = side === 'right' ? -1 : 1

  if (kind === 'polearm') {
    // Tall vertical polearm / spear / staff passing cleanly through the hand palm center
    const gx = hx + outSign * 0.01
    const gz = hz + 0.06
    addCylinderToMesh(mesh, gx, 0.04, gz, gx, 1.78, gz, 0.022, 0.022, 10)
    // Crossguard collar + tapered diamond tip above head height
    addBoxToMesh(mesh, gx, 1.74, gz, 0.085, 0.022, 0.028)
    addCylinderToMesh(mesh, gx, 1.76, gz, gx, 1.88, gz, 0.022, 0.055, 6)
    addCylinderToMesh(mesh, gx, 1.88, gz, gx, 2.08, gz, 0.055, 0.004, 6)
  } else if (kind === 'blade') {
    const gx = hx + outSign * 0.02
    const gz = hz + 0.03
    addCylinderToMesh(mesh, gx, hy - 0.14, gz - 0.04, gx, hy + 0.05, gz + 0.04, 0.022, 0.022, 8)
    addBoxToMesh(mesh, gx, hy + 0.06, gz + 0.05, 0.09, 0.02, 0.028)
    addCylinderToMesh(mesh, gx, hy + 0.07, gz + 0.06, gx, hy + 0.68, gz + 0.34, 0.045, 0.008, 6)
  } else if (kind === 'shield') {
    const gx = hx + outSign * 0.09
    const gz = hz + 0.06
    addBoxToMesh(mesh, gx, hy + 0.04, gz, 0.04, 0.24, 0.19)
  } else if (kind === 'bow') {
    const gx = hx + outSign * 0.02
    const gz = hz + 0.06
    addCylinderToMesh(mesh, gx, hy, gz + 0.04, gx, hy + 0.36, gz - 0.04, 0.02, 0.015, 8)
    addCylinderToMesh(mesh, gx, hy + 0.36, gz - 0.04, gx, hy + 0.58, gz - 0.18, 0.015, 0.01, 8)
    addCylinderToMesh(mesh, gx, hy, gz + 0.04, gx, hy - 0.34, gz - 0.04, 0.02, 0.015, 8)
    addCylinderToMesh(mesh, gx, hy - 0.34, gz - 0.04, gx, hy - 0.54, gz - 0.18, 0.015, 0.01, 8)
  } else {
    // Generic held prop (lantern / orb / tome)
    addBoxToMesh(mesh, hx + outSign * 0.02, hy - 0.04, hz + 0.08, 0.08, 0.1, 0.08)
  }

  return mesh
}

function getBindJointPos(mesh: LoadedMannequinMesh, jointIndex: number): [number, number, number] {
  const ibm = mesh.inverseBindMatrices
  const o = jointIndex * 16
  const tx = ibm[o + 12]
  const ty = ibm[o + 13]
  const tz = ibm[o + 14]
  return [
    -(ibm[o] * tx + ibm[o + 1] * ty + ibm[o + 2] * tz),
    -(ibm[o + 4] * tx + ibm[o + 5] * ty + ibm[o + 6] * tz),
    -(ibm[o + 8] * tx + ibm[o + 9] * ty + ibm[o + 10] * tz),
  ]
}

function makePivotRotMat4(
  px: number,
  py: number,
  pz: number,
  r00: number,
  r01: number,
  r02: number,
  r10: number,
  r11: number,
  r12: number,
  r20: number,
  r21: number,
  r22: number
): Float32Array {
  // Column-major M = T(p) * R * T(-p)
  const out = new Float32Array(16)
  out[0] = r00
  out[1] = r10
  out[2] = r20
  out[3] = 0
  out[4] = r01
  out[5] = r11
  out[6] = r21
  out[7] = 0
  out[8] = r02
  out[9] = r12
  out[10] = r22
  out[11] = 0
  out[12] = px - (r00 * px + r01 * py + r02 * pz)
  out[13] = py - (r10 * px + r11 * py + r12 * pz)
  out[14] = pz - (r20 * px + r21 * py + r22 * pz)
  out[15] = 1
  return out
}

function rotZMat(px: number, py: number, pz: number, deg: number): Float32Array {
  const rad = (deg * Math.PI) / 180
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  return makePivotRotMat4(px, py, pz, c, -s, 0, s, c, 0, 0, 0, 1)
}

function rotXMat(px: number, py: number, pz: number, deg: number): Float32Array {
  const rad = (deg * Math.PI) / 180
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  return makePivotRotMat4(px, py, pz, 1, 0, 0, 0, c, -s, 0, s, c)
}

function mulMat4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16)
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]
    const b1 = b[col * 4 + 1]
    const b2 = b[col * 4 + 2]
    const b3 = b[col * 4 + 3]
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3
  }
  return out
}

function transformPoint(m: Float32Array, p: [number, number, number]): [number, number, number] {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ]
}

/**
 * Render a textbook 3D studio-lit orthographic turnaround proxy of the real 13,743-triangle CC0
 * humanoid mannequin posed in a strictly symmetric 0-degree A-Pose (zero hip/shoulder twist!) with
 * optional 3D placeholder weapon/shield props physically bound to the exact 3D right/left hand bone.
 *
 * Used by BOTH:
 * - Step 1 (`S` 0-degree strict front master concept) to prevent diagonal 3/4 stance drift
 * - Step 2 (all 8 compass angles) to physically lock 3D facing angle & left/right hand chirality
 */
export function renderAnchorMannequinProxyPng(params: {
  direction: Direction8
  perspective?: PerspectiveMode
  size?: number
  rightProp?: HandPropKind
  leftProp?: HandPropKind
}): PNG | null {
  const mesh = loadSharedMannequinMesh()
  if (!mesh) return null

  const {
    direction,
    perspective = 'topdown_34',
    size = 384,
    rightProp = 'none',
    leftProp = 'none',
  } = params

  const jointCount = mesh.jointNames.length
  const skinMats = new Float32Array(jointCount * 16)
  for (let j = 0; j < jointCount; j++) {
    const o = j * 16
    skinMats[o] = 1
    skinMats[o + 5] = 1
    skinMats[o + 10] = 1
    skinMats[o + 15] = 1
  }

  const findJ = (name: string) => mesh.jointNames.indexOf(name)
  const jUpperR = findJ('DEF-upper_arm.R')
  const jForeR = findJ('DEF-forearm.R')
  const jHandR = findJ('DEF-hand.R')
  const jUpperL = findJ('DEF-upper_arm.L')
  const jForeL = findJ('DEF-forearm.L')
  const jHandL = findJ('DEF-hand.L')

  // Pose Right Arm from T-Pose into symmetric A-Pose (+62 deg down); bend forearm forward if holding prop
  let rightHandPos: [number, number, number] = [-0.36, 0.94, 0.1]
  if (jUpperR >= 0 && jForeR >= 0 && jHandR >= 0) {
    const pShR = getBindJointPos(mesh, jUpperR)
    const pElbR = getBindJointPos(mesh, jForeR)
    const pHandR = getBindJointPos(mesh, jHandR)
    const downDeg = rightProp !== 'none' ? 68 : 74
    const mUpperR = rotZMat(pShR[0], pShR[1], pShR[2], downDeg)
    const pElbRPosed = transformPoint(mUpperR, pElbR)
    const mForeR =
      rightProp !== 'none'
        ? mulMat4(rotXMat(pElbRPosed[0], pElbRPosed[1], pElbRPosed[2], -78), mUpperR)
        : mUpperR
    rightHandPos = transformPoint(mForeR, pHandR)
    for (let j = 0; j < jointCount; j++) {
      const name = mesh.jointNames[j]
      if (name === 'DEF-upper_arm.R') {
        skinMats.set(mUpperR, j * 16)
      } else if (
        name === 'DEF-forearm.R' ||
        name === 'DEF-hand.R' ||
        (name.endsWith('.R') && (name.includes('f_') || name.includes('thumb')))
      ) {
        skinMats.set(mForeR, j * 16)
      }
    }
  }

  // Pose Left Arm symmetrically into A-Pose (-62 deg down); bend forearm forward if holding prop
  let leftHandPos: [number, number, number] = [0.36, 0.94, 0.1]
  if (jUpperL >= 0 && jForeL >= 0 && jHandL >= 0) {
    const pShL = getBindJointPos(mesh, jUpperL)
    const pElbL = getBindJointPos(mesh, jForeL)
    const pHandL = getBindJointPos(mesh, jHandL)
    const downDeg = leftProp !== 'none' ? -68 : -74
    const mUpperL = rotZMat(pShL[0], pShL[1], pShL[2], downDeg)
    const pElbLPosed = transformPoint(mUpperL, pElbL)
    const mForeL =
      leftProp !== 'none'
        ? mulMat4(rotXMat(pElbLPosed[0], pElbLPosed[1], pElbLPosed[2], -78), mUpperL)
        : mUpperL
    leftHandPos = transformPoint(mForeL, pHandL)
    for (let j = 0; j < jointCount; j++) {
      const name = mesh.jointNames[j]
      if (name === 'DEF-upper_arm.L') {
        skinMats.set(mUpperL, j * 16)
      } else if (
        name === 'DEF-forearm.L' ||
        name === 'DEF-hand.L' ||
        (name.endsWith('.L') && (name.includes('f_') || name.includes('thumb')))
      ) {
        skinMats.set(mForeL, j * 16)
      }
    }
  }

  const width = size
  const height = size
  const png = new PNG({ width, height })
  const data = png.data
  // Clean flat studio backdrop (#F1F5F9) with subtle dashed head/foot lines (no ground shadow!)
  for (let i = 0; i < width * height * 4; i += 4) {
    data[i] = 241
    data[i + 1] = 245
    data[i + 2] = 249
    data[i + 3] = 255
  }

  const refHeight = 1.83
  const unitPx = height * 0.68
  const centerX = width * 0.5
  const groundY = height * 0.85
  const headY = groundY - unitPx
  for (let x = Math.round(width * 0.08); x < Math.round(width * 0.92); x += 8) {
    for (let dx = 0; dx < 4; dx++) {
      blendPx(png, x + dx, Math.round(groundY), 148, 163, 184, 0.55)
      blendPx(png, x + dx, Math.round(headY), 186, 198, 212, 0.45)
    }
  }

  const yawRad = (DIRECTION_YAW_DEG[direction] * Math.PI) / 180
  const pitchRad = (PERSPECTIVE_PITCH_DEG[perspective] * Math.PI) / 180
  const cosY = Math.cos(yawRad)
  const sinY = Math.sin(yawRad)
  const cosP = Math.cos(pitchRad)
  const sinP = Math.sin(pitchRad)
  const invRefH = 1 / refHeight

  const KEY_LX = -0.4
  const KEY_LY = 0.56
  const KEY_LZ = 0.725
  const FILL_LX = 0.68
  const FILL_LY = 0.16
  const FILL_LZ = 0.715

  const zBuf = new Float32Array(width * height)
  zBuf.fill(-1e9)
  const mask = new Uint8Array(width * height)

  const rasterizeTris = (
    sx: Float32Array,
    sy: Float32Array,
    sz: Float32Array,
    vr: Float32Array,
    vg: Float32Array,
    vb: Float32Array,
    indices: Uint32Array | number[],
    doubleSided = false
  ) => {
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

      let area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
      let a0 = i0
      let a1 = i1
      let a2 = i2
      if (area >= -1e-4) {
        if (!doubleSided || area <= 1e-4) continue
        a1 = i2
        a2 = i1
        area = -area
      }

      const px0 = sx[a0]
      const py0 = sy[a0]
      const px1 = sx[a1]
      const py1 = sy[a1]
      const px2 = sx[a2]
      const py2 = sy[a2]
      const minX = Math.max(0, Math.floor(Math.min(px0, px1, px2)))
      const maxX = Math.min(width - 1, Math.ceil(Math.max(px0, px1, px2)))
      const minY = Math.max(0, Math.floor(Math.min(py0, py1, py2)))
      const maxY = Math.min(height - 1, Math.ceil(Math.max(py0, py1, py2)))
      if (minX > maxX || minY > maxY) continue

      const invArea = 1 / area
      const dx12 = px2 - px1
      const dy12 = py2 - py1
      const dx20 = px0 - px2
      const dy20 = py0 - py2
      const dx01 = px1 - px0
      const dy01 = py1 - py0

      for (let py = minY; py <= maxY; py++) {
        const cy = py + 0.5
        const rowOff = py * width
        let e0 = dx12 * (cy - py1) - dy12 * (minX + 0.5 - px1)
        let e1 = dx20 * (cy - py2) - dy20 * (minX + 0.5 - px2)
        let e2 = dx01 * (cy - py0) - dy01 * (minX + 0.5 - px0)
        for (let px = minX; px <= maxX; px++) {
          if (e0 <= 1e-4 && e1 <= 1e-4 && e2 <= 1e-4) {
            const w0 = e0 * invArea
            const w1 = e1 * invArea
            const w2 = e2 * invArea
            const z = w0 * sz[a0] + w1 * sz[a1] + w2 * sz[a2]
            const idx = rowOff + px
            if (z > zBuf[idx]) {
              zBuf[idx] = z
              mask[idx] = 1
              const p = idx * 4
              data[p] = (w0 * vr[a0] + w1 * vr[a1] + w2 * vr[a2] + 0.5) | 0
              data[p + 1] = (w0 * vg[a0] + w1 * vg[a1] + w2 * vg[a2] + 0.5) | 0
              data[p + 2] = (w0 * vb[a0] + w1 * vb[a1] + w2 * vb[a2] + 0.5) | 0
            }
          }
          e0 -= dy12
          e1 -= dy20
          e2 -= dy01
        }
      }
    }
  }

  const projectVertex = (
    wx: number,
    wy: number,
    wz: number,
    wnx: number,
    wny: number,
    wnz: number,
    baseR: number,
    baseG: number,
    baseB: number
  ) => {
    const px = wx * invRefH
    const py = wy * invRefH
    const pz = wz * invRefH
    const rx = px * cosY + pz * sinY
    const rz = -px * sinY + pz * cosY
    const cy = py * cosP - rz * sinP
    const cz = py * sinP + rz * cosP
    const clampedCz = cz < -0.45 ? -0.45 : cz > 0.45 ? 0.45 : cz
    const persp = 1 / (1 - clampedCz * 0.12)

    const rnx = wnx * cosY + wnz * sinY
    const rnz = -wnx * sinY + wnz * cosY
    let cnx = rnx
    let cny = wny * cosP - rnz * sinP
    let cnz = wny * sinP + rnz * cosP
    const nLen = Math.hypot(cnx, cny, cnz) || 1
    cnx /= nLen
    cny /= nLen
    cnz /= nLen

    const ndotlKey = Math.max(0, cnx * KEY_LX + cny * KEY_LY + cnz * KEY_LZ)
    const ndotlFill = Math.max(0, cnx * FILL_LX + cny * FILL_LY + cnz * FILL_LZ)
    const hemi = 0.38 + 0.13 * cny
    const diffuse = Math.min(1.12, hemi + ndotlKey * 0.58 + ndotlFill * 0.18)

    return {
      x: centerX + rx * unitPx * persp,
      y: groundY - cy * unitPx * persp,
      z: cz,
      r: Math.min(255, baseR * diffuse),
      g: Math.min(255, baseG * diffuse),
      b: Math.min(255, baseB * diffuse),
    }
  }

  // 1. Skin & rasterize the 13,743-triangle humanoid mannequin
  for (const prim of mesh.primitives) {
    const nV = prim.vertexCount
    const sx = new Float32Array(nV)
    const sy = new Float32Array(nV)
    const sz = new Float32Array(nV)
    const vr = new Float32Array(nV)
    const vg = new Float32Array(nV)
    const vb = new Float32Array(nV)
    const baseR = prim.materialKind === 'joints' ? 92 : 212
    const baseG = prim.materialKind === 'joints' ? 104 : 220
    const baseB = prim.materialKind === 'joints' ? 122 : 230
    const posArr = prim.positions
    const normArr = prim.normals
    const jArr = prim.joints
    const wArr = prim.weights

    for (let i = 0; i < nV; i++) {
      const i3 = i * 3
      const i4 = i * 4
      const vx = posArr[i3]
      const vy = posArr[i3 + 1]
      const vz = posArr[i3 + 2]
      const nx = normArr[i3]
      const ny = normArr[i3 + 1]
      const nz = normArr[i3 + 2]
      let wx = 0
      let wy = 0
      let wz = 0
      let wnx = 0
      let wny = 0
      let wnz = 0
      for (let k = 0; k < 4; k++) {
        const w = wArr[i4 + k]
        if (w <= 1e-5) continue
        const mOff = jArr[i4 + k] * 16
        wx +=
          w *
          (skinMats[mOff] * vx +
            skinMats[mOff + 4] * vy +
            skinMats[mOff + 8] * vz +
            skinMats[mOff + 12])
        wy +=
          w *
          (skinMats[mOff + 1] * vx +
            skinMats[mOff + 5] * vy +
            skinMats[mOff + 9] * vz +
            skinMats[mOff + 13])
        wz +=
          w *
          (skinMats[mOff + 2] * vx +
            skinMats[mOff + 6] * vy +
            skinMats[mOff + 10] * vz +
            skinMats[mOff + 14])
        wnx += w * (skinMats[mOff] * nx + skinMats[mOff + 4] * ny + skinMats[mOff + 8] * nz)
        wny += w * (skinMats[mOff + 1] * nx + skinMats[mOff + 5] * ny + skinMats[mOff + 9] * nz)
        wnz += w * (skinMats[mOff + 2] * nx + skinMats[mOff + 6] * ny + skinMats[mOff + 10] * nz)
      }
      const proj = projectVertex(wx, wy, wz, wnx, wny, wnz, baseR, baseG, baseB)
      sx[i] = proj.x
      sy[i] = proj.y
      sz[i] = proj.z
      vr[i] = proj.r
      vg[i] = proj.g
      vb[i] = proj.b
    }
    rasterizeTris(sx, sy, sz, vr, vg, vb, prim.indices, false)
  }

  // 2. Rasterize optional 3D hand-bound proxy props through the EXACT SAME Z-buffer!
  const props = [
    buildHandPropMesh(rightProp, rightHandPos, 'right'),
    buildHandPropMesh(leftProp, leftHandPos, 'left'),
  ]
  for (const prop of props) {
    if (!prop) continue
    const nV = prop.positions.length / 3
    const sx = new Float32Array(nV)
    const sy = new Float32Array(nV)
    const sz = new Float32Array(nV)
    const vr = new Float32Array(nV)
    const vg = new Float32Array(nV)
    const vb = new Float32Array(nV)
    for (let i = 0; i < nV; i++) {
      const i3 = i * 3
      const proj = projectVertex(
        prop.positions[i3],
        prop.positions[i3 + 1],
        prop.positions[i3 + 2],
        prop.normals[i3],
        prop.normals[i3 + 1],
        prop.normals[i3 + 2],
        prop.albedo[0],
        prop.albedo[1],
        prop.albedo[2]
      )
      sx[i] = proj.x
      sy[i] = proj.y
      sz[i] = proj.z
      vr[i] = proj.r
      vg[i] = proj.g
      vb[i] = proj.b
    }
    rasterizeTris(sx, sy, sz, vr, vg, vb, prop.indices, true)
  }

  // 3. Lightweight 1-pass silhouette AA smoothing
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

export function renderAnchorMannequinProxyBase64(params: {
  direction: Direction8
  perspective?: PerspectiveMode
  size?: number
  rightProp?: HandPropKind
  leftProp?: HandPropKind
}): string | null {
  const png = renderAnchorMannequinProxyPng(params)
  if (!png) return null
  return PNG.sync.write(png).toString('base64')
}

/**
 * Render a horizontal N-frame 4-color anatomical 3D mocap strip (`left leg = GREEN`,
 * `right leg = PURPLE`, `left arm = BLUE`, `right arm = RED`, head/torso = neutral clay)
 * from any CC0 or user-uploaded 3D skeletal clip.
 * Drives Nano Banana 3's single-shot `nb3_mocap_strip` animation engine at 1/4th the cost
 * of video generation with native RGBA transparency and zero green-screen artifacts!
 */
export function renderMocapStripGuidePng(params: {
  clip: SkeletonClip
  direction: Direction8
  perspective?: PerspectiveMode
  frameCount: 4 | 6 | 8
  cellSize?: number
  yawOffsetDeg?: number
  loopMode?: MotionLoopMode
}): Buffer | null {
  const cell = Math.max(128, Math.min(384, Math.round(params.cellSize ?? 256)))
  const count = params.frameCount
  const duration = Math.max(0.05, params.clip.durationSec)
  const isLoop = (params.loopMode ?? 'loop') === 'loop'

  const frames: PNG[] = []
  for (let i = 0; i < count; i++) {
    const t = isLoop
      ? (i / count) * duration
      : (i / Math.max(1, count - 1)) * duration
    const f = renderSkinnedMannequinFrame({
      clip: params.clip,
      timeSec: t,
      width: cell,
      height: cell,
      direction: params.direction,
      perspective: params.perspective ?? 'topdown_34',
      yawOffsetDeg: params.yawOffsetDeg ?? 0,
      lockRootXZ: true,
      heightFill: 0.72,
      colorMode: 'anatomical_4color',
      omitFloorGuide: true,
    })
    if (!f) return null
    frames.push(f)
  }

  const strip = new PNG({ width: cell * count, height: cell })
  for (let idx = 0; idx < count; idx++) {
    const src = frames[idx]
    const ox = idx * cell
    for (let y = 0; y < cell; y++) {
      const srcRow = y * cell * 4
      const dstRow = (y * strip.width + ox) * 4
      for (let x = 0; x < cell * 4; x++) {
        strip.data[dstRow + x] = src.data[srcRow + x]
      }
    }
  }

  return PNG.sync.write(strip)
}
