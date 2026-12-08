/**
 * Zero-dependency pure-TypeScript 3D Skinned Mannequin Software Rasterizer.
 * Loads the shared CC0 13,743-triangle humanoid mannequin mesh (`assets/motions/mannequin_mesh.glb`),
 * performs 53-joint Linear Blend Skinning (LBS) against any compatible `SkeletonClip`,
 * and renders studio-lit 720p matte clay frames via a fast Z-Buffer Gouraud rasterizer
 * with dynamic airborne ground shadows and silhouette anti-aliasing.
 */

import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'
import type { Direction8, PerspectiveMode } from '../../shared/types.js'
import {
  DIRECTION_YAW_DEG,
  PERSPECTIVE_PITCH_DEG,
  evaluateWorldPose,
  type SkeletonClip,
} from '../../shared/skeletonCore.js'

const SHARED_MESH_PATH = path.join(process.cwd(), 'assets', 'motions', 'mannequin_mesh.glb')

interface SkinnedPrimitiveData {
  materialKind: 'main' | 'joints'
  vertexCount: number
  positions: Float32Array // N * 3
  normals: Float32Array // N * 3
  joints: Uint16Array // N * 4
  weights: Float32Array // N * 4
  indices: Uint32Array // T * 3
}

export interface LoadedMannequinMesh {
  jointNames: string[]
  inverseBindMatrices: Float32Array // jointCount * 16
  primitives: SkinnedPrimitiveData[]
  totalVertices: number
  totalTriangles: number
}

interface RawGlbJson {
  nodes?: Array<{ name?: string }>
  materials?: Array<{ name?: string }>
  meshes?: Array<{
    primitives: Array<{
      attributes: Record<string, number>
      indices: number
      material?: number
    }>
  }>
  skins?: Array<{
    inverseBindMatrices: number
    joints: number[]
  }>
  accessors?: Array<{
    bufferView: number
    byteOffset?: number
    componentType: number
    count: number
    type: string
  }>
  bufferViews?: Array<{
    byteOffset?: number
    byteLength: number
    byteStride?: number
  }>
}

let cachedMesh: LoadedMannequinMesh | null | undefined

function typeComps(type: string): number {
  if (type === 'SCALAR') return 1
  if (type === 'VEC2') return 2
  if (type === 'VEC3') return 3
  if (type === 'VEC4') return 4
  if (type === 'MAT4') return 16
  return 1
}

function compBytes(ct: number): number {
  if (ct === 5120 || ct === 5121) return 1
  if (ct === 5122 || ct === 5123) return 2
  return 4
}

function readAccessorFloats(gltf: RawGlbJson, bin: Uint8Array, accIdx: number): Float32Array {
  const acc = gltf.accessors![accIdx]
  const bv = gltf.bufferViews![acc.bufferView]
  const comps = typeComps(acc.type)
  const eb = compBytes(acc.componentType) * comps
  const stride = bv.byteStride || eb
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0)
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Float32Array(acc.count * comps)
  for (let i = 0; i < acc.count; i++) {
    const off = base + i * stride
    for (let c = 0; c < comps; c++) {
      out[i * comps + c] = dv.getFloat32(off + c * 4, true)
    }
  }
  return out
}

function readAccessorUints(gltf: RawGlbJson, bin: Uint8Array, accIdx: number): Uint32Array {
  const acc = gltf.accessors![accIdx]
  const bv = gltf.bufferViews![acc.bufferView]
  const comps = typeComps(acc.type)
  const cb = compBytes(acc.componentType)
  const eb = cb * comps
  const stride = bv.byteStride || eb
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0)
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Uint32Array(acc.count * comps)
  for (let i = 0; i < acc.count; i++) {
    const off = base + i * stride
    for (let c = 0; c < comps; c++) {
      const p = off + c * cb
      if (acc.componentType === 5121) out[i * comps + c] = dv.getUint8(p)
      else if (acc.componentType === 5123) out[i * comps + c] = dv.getUint16(p, true)
      else out[i * comps + c] = dv.getUint32(p, true)
    }
  }
  return out
}

/**
 * Load and cache the shared CC0 13,743-triangle skinned mannequin mesh from `assets/motions/mannequin_mesh.glb`.
 */
export function loadSharedMannequinMesh(): LoadedMannequinMesh | null {
  if (cachedMesh !== undefined) return cachedMesh
  if (!fs.existsSync(SHARED_MESH_PATH)) {
    cachedMesh = null
    return null
  }
  try {
    const raw = fs.readFileSync(SHARED_MESH_PATH)
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let offset = 12
    let jsonText = ''
    let binChunk: Uint8Array | null = null
    while (offset + 8 <= bytes.byteLength) {
      const chunkLen = dv.getUint32(offset, true)
      const chunkType = dv.getUint32(offset + 4, true)
      offset += 8
      if (chunkType === 0x4e4f534a) {
        jsonText = new TextDecoder('utf-8').decode(bytes.subarray(offset, offset + chunkLen))
      } else if (chunkType === 0x004e4942) {
        binChunk = bytes.subarray(offset, offset + chunkLen)
      }
      offset += chunkLen
    }
    if (!jsonText || !binChunk) {
      cachedMesh = null
      return null
    }
    const gltf = JSON.parse(jsonText) as RawGlbJson
    const mesh = gltf.meshes?.[0]
    const skin = gltf.skins?.[0]
    if (!mesh || !skin || !gltf.nodes) {
      cachedMesh = null
      return null
    }

    const jointNames = skin.joints.map((idx) => gltf.nodes![idx]?.name || '')
    const inverseBindMatrices = readAccessorFloats(gltf, binChunk, skin.inverseBindMatrices)

    let totalVertices = 0
    let totalTriangles = 0
    const primitives: SkinnedPrimitiveData[] = mesh.primitives.map((p) => {
      const matName = p.material !== undefined ? gltf.materials?.[p.material]?.name || '' : ''
      const materialKind: 'main' | 'joints' = /joint/i.test(matName) ? 'joints' : 'main'
      const positions = readAccessorFloats(gltf, binChunk!, p.attributes.POSITION)
      const normals = readAccessorFloats(gltf, binChunk!, p.attributes.NORMAL)
      const rawJoints = readAccessorUints(gltf, binChunk!, p.attributes.JOINTS_0)
      const joints = new Uint16Array(rawJoints.length)
      for (let i = 0; i < rawJoints.length; i++) joints[i] = rawJoints[i]
      const weights = readAccessorFloats(gltf, binChunk!, p.attributes.WEIGHTS_0)
      const indices = readAccessorUints(gltf, binChunk!, p.indices)
      const vertexCount = positions.length / 3
      totalVertices += vertexCount
      totalTriangles += indices.length / 3
      return { materialKind, vertexCount, positions, normals, joints, weights, indices }
    })

    cachedMesh = {
      jointNames,
      inverseBindMatrices,
      primitives,
      totalVertices,
      totalTriangles,
    }
    return cachedMesh
  } catch (err) {
    console.error('[mannequinRasterizer] Failed to load shared mannequin mesh:', err)
    cachedMesh = null
    return null
  }
}

function mulMat4Into(a: Float32Array, aOff: number, b: Float32Array, bOff: number, out: Float32Array, oOff: number): void {
  for (let col = 0; col < 4; col++) {
    const b0 = b[bOff + col * 4]
    const b1 = b[bOff + col * 4 + 1]
    const b2 = b[bOff + col * 4 + 2]
    const b3 = b[bOff + col * 4 + 3]
    out[oOff + col * 4] = a[aOff] * b0 + a[aOff + 4] * b1 + a[aOff + 8] * b2 + a[aOff + 12] * b3
    out[oOff + col * 4 + 1] = a[aOff + 1] * b0 + a[aOff + 5] * b1 + a[aOff + 9] * b2 + a[aOff + 13] * b3
    out[oOff + col * 4 + 2] = a[aOff + 2] * b0 + a[aOff + 6] * b1 + a[aOff + 10] * b2 + a[aOff + 14] * b3
    out[oOff + col * 4 + 3] = a[aOff + 3] * b0 + a[aOff + 7] * b1 + a[aOff + 11] * b2 + a[aOff + 15] * b3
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

// Normalized 3-point studio lighting vectors in camera space (+X right, +Y up, +Z toward viewer)
const KEY_LX = -0.40
const KEY_LY = 0.56
const KEY_LZ = 0.725 // unit length
const FILL_LX = 0.68
const FILL_LY = 0.16
const FILL_LZ = 0.715
// Halfway vector between key light and camera view [0, 0, 1] for subtle clay sheen
const HALF_LEN = Math.hypot(KEY_LX, KEY_LY, KEY_LZ + 1)
const HALF_X = KEY_LX / HALF_LEN
const HALF_Y = KEY_LY / HALF_LEN
const HALF_Z = (KEY_LZ + 1) / HALF_LEN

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

  const {
    clip,
    timeSec,
    width,
    height,
    direction,
    perspective = 'topdown_34',
    yawOffsetDeg = 0,
    lockRootXZ = true,
    heightFill = 0.68,
  } = params

  // Map mesh skin joint names to clip node indices
  const clipNameMap = new Map<string, number>()
  for (const n of clip.nodes) {
    clipNameMap.set(n.name, n.index)
  }
  const jointCount = mesh.jointNames.length
  const jointToNode = new Int32Array(jointCount)
  let matched = 0
  for (let j = 0; j < jointCount; j++) {
    const idx = clipNameMap.get(mesh.jointNames[j])
    if (idx !== undefined) {
      jointToNode[j] = idx
      matched++
    } else {
      jointToNode[j] = -1
    }
  }
  if (matched < 15) return null

  const pose = evaluateWorldPose(clip, timeSec)
  const worldMats = pose.worldMats
  const worldPos = pose.positions

  // Build 53 skinning matrices: skinMat[j] = worldMat[nodeIdx] * IBM[j]
  const skinMats = new Float32Array(jointCount * 16)
  for (let j = 0; j < jointCount; j++) {
    const nIdx = jointToNode[j]
    const outOff = j * 16
    if (nIdx >= 0 && worldMats[nIdx]) {
      mulMat4Into(worldMats[nIdx], 0, mesh.inverseBindMatrices, outOff, skinMats, outOff)
    } else {
      skinMats[outOff] = 1
      skinMats[outOff + 5] = 1
      skinMats[outOff + 10] = 1
      skinMats[outOff + 15] = 1
    }
  }

  const hipsCur =
    worldPos[clip.hipsNodeIndex] || [clip.refRootX, clip.refGroundY + clip.refHeight * 0.5, clip.refRootZ]
  const rootShiftX = lockRootXZ ? hipsCur[0] : clip.refRootX
  const rootShiftZ = lockRootXZ ? hipsCur[2] : clip.refRootZ

  // Match shared/skeletonCore.ts airborne headroom framing identically
  const apexSpan = Math.max(
    clip.refHeight,
    (clip.maxApexY ?? clip.refGroundY + clip.refHeight) - clip.refGroundY
  )
  const apexRatio = apexSpan / Math.max(0.05, clip.refHeight)
  const groundRatio = apexRatio > 1.1 ? 0.88 : 0.84
  const effectiveFill =
    apexRatio > 1.08 ? Math.min(heightFill, (groundRatio - 0.08) / apexRatio) : heightFill

  const yawRad = ((DIRECTION_YAW_DEG[direction] + clip.autoYawDeg + yawOffsetDeg) * Math.PI) / 180
  const pitchRad = (PERSPECTIVE_PITCH_DEG[perspective] * Math.PI) / 180
  const cosY = Math.cos(yawRad)
  const sinY = Math.sin(yawRad)
  const cosP = Math.cos(pitchRad)
  const sinP = Math.sin(pitchRad)

  const invRefH = 1 / Math.max(0.05, clip.refHeight)
  const unitPx = height * effectiveFill
  const centerX = width * 0.5
  const groundY = height * groundRatio

  // Skin all primitives first so we can measure exact minimum skinned foot Y for the contact shadow
  interface ProjectedPrim {
    materialKind: 'main' | 'joints'
    sx: Float32Array
    sy: Float32Array
    sz: Float32Array
    vr: Float32Array
    vg: Float32Array
    vb: Float32Array
    indices: Uint32Array
  }

  let curMinVertY = Infinity
  const projectedPrims: ProjectedPrim[] = []

  for (const prim of mesh.primitives) {
    const nV = prim.vertexCount
    const sx = new Float32Array(nV)
    const sy = new Float32Array(nV)
    const sz = new Float32Array(nV)
    const vr = new Float32Array(nV)
    const vg = new Float32Array(nV)
    const vb = new Float32Array(nV)

    // Neutral studio matte clay albedos (zero hue bleed into pixel sprites!)
    const baseR = prim.materialKind === 'joints' ? 88 : 216
    const baseG = prim.materialKind === 'joints' ? 100 : 224
    const baseB = prim.materialKind === 'joints' ? 118 : 234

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

      let wx = 0, wy = 0, wz = 0
      let wnx = 0, wny = 0, wnz = 0

      for (let k = 0; k < 4; k++) {
        const w = wArr[i4 + k]
        if (w <= 1e-5) continue
        const mOff = jArr[i4 + k] * 16
        wx += w * (skinMats[mOff] * vx + skinMats[mOff + 4] * vy + skinMats[mOff + 8] * vz + skinMats[mOff + 12])
        wy += w * (skinMats[mOff + 1] * vx + skinMats[mOff + 5] * vy + skinMats[mOff + 9] * vz + skinMats[mOff + 13])
        wz += w * (skinMats[mOff + 2] * vx + skinMats[mOff + 6] * vy + skinMats[mOff + 10] * vz + skinMats[mOff + 14])
        wnx += w * (skinMats[mOff] * nx + skinMats[mOff + 4] * ny + skinMats[mOff + 8] * nz)
        wny += w * (skinMats[mOff + 1] * nx + skinMats[mOff + 5] * ny + skinMats[mOff + 9] * nz)
        wnz += w * (skinMats[mOff + 2] * nx + skinMats[mOff + 6] * ny + skinMats[mOff + 10] * nz)
      }

      if (wy < curMinVertY) curMinVertY = wy

      // Normalize relative to in-place root XZ & standing ground plane
      const px = (wx - rootShiftX) * invRefH
      const py = (wy - clip.refGroundY) * invRefH
      const pz = (wz - rootShiftZ) * invRefH

      // Yaw + camera downward pitch
      const rx = px * cosY + pz * sinY
      const rz = -px * sinY + pz * cosY
      const cy = py * cosP - rz * sinP
      const cz = py * sinP + rz * cosP
      const clampedCz = cz < -0.35 ? -0.35 : cz > 0.35 ? 0.35 : cz
      const persp = 1 / (1 - clampedCz * 0.14)

      sx[i] = centerX + rx * unitPx * persp
      sy[i] = groundY - cy * unitPx * persp
      sz[i] = cz

      // Rotate normal into camera space & compute 3-point studio clay shading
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
      const hemi = 0.35 + 0.13 * cny
      const rimFactor = Math.max(0, 1 - Math.abs(cnz))
      const rim = rimFactor * rimFactor * (0.4 + 0.6 * Math.max(0, cny)) * 0.22
      const ndoth = Math.max(0, cnx * HALF_X + cny * HALF_Y + cnz * HALF_Z)
      const spec = Math.pow(ndoth, 16) * (prim.materialKind === 'joints' ? 0.18 : 0.10)

      const diffuse = Math.min(1.16, hemi + ndotlKey * 0.60 + ndotlFill * 0.20 + rim)
      vr[i] = Math.min(255, baseR * diffuse + spec * 255)
      vg[i] = Math.min(255, baseG * diffuse + spec * 255)
      vb[i] = Math.min(255, baseB * diffuse + spec * 255)
    }

    projectedPrims.push({
      materialKind: prim.materialKind,
      sx,
      sy,
      sz,
      vr,
      vg,
      vb,
      indices: prim.indices,
    })
  }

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
  const airHeightNorm = Number.isFinite(curMinVertY)
    ? Math.max(0, (curMinVertY - clip.refGroundY) * invRefH)
    : 0
  const floorRx = Math.max(120, height * 0.26)
  const floorRy = Math.max(24, floorRx * 0.22)
  drawFloorEllipseAlpha(png, centerX, groundY + 3, floorRx, floorRy, 148, 163, 184, 0.34, true)
  const crossMinX = Math.max(0, Math.round(centerX - floorRx))
  const crossMaxX = Math.min(width - 1, Math.round(centerX + floorRx))
  const crossY = Math.round(groundY + 3)
  for (let x = crossMinX; x <= crossMaxX; x++) {
    blendPx(png, x, crossY, 148, 163, 184, 0.24)
  }
  const shadowScale = Math.max(0.4, 1 - airHeightNorm * 0.65)
  const shadowRx = Math.max(26, unitPx * 0.175 * shadowScale)
  const shadowRy = Math.max(8, unitPx * 0.052 * shadowScale)
  const shadowOpacity = Math.max(0.11, 0.42 - airHeightNorm * 0.52)
  drawFloorEllipseAlpha(png, centerX, groundY + 4, shadowRx, shadowRy, 58, 72, 92, shadowOpacity, false)

  // 3. Z-Buffer Scanline Gouraud Triangle Rasterization
  const zBuf = new Float32Array(width * height)
  zBuf.fill(-1e9)
  const mask = new Uint8Array(width * height)

  for (const prim of projectedPrims) {
    const { sx, sy, sz, vr, vg, vb, indices } = prim
    const triCount = indices.length / 3

    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3]
      const i1 = indices[t * 3 + 1]
      const i2 = indices[t * 3 + 2]

      const x0 = sx[i0], y0 = sy[i0]
      const x1 = sx[i1], y1 = sy[i1]
      const x2 = sx[i2], y2 = sy[i2]

      // Signed 2x area in screen coordinates (Y down): glTF CCW front-facing triangles have area < 0
      const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
      if (area >= -1e-4) continue // backface cull + degenerate skip!

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)))
      const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)))
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)))
      const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)))
      if (minX > maxX || minY > maxY) continue

      const invArea = 1 / area
      const z0 = sz[i0], z1 = sz[i1], z2 = sz[i2]
      const r0 = vr[i0], g0 = vg[i0], b0 = vb[i0]
      const r1 = vr[i1], g1 = vg[i1], b1 = vb[i1]
      const r2 = vr[i2], g2 = vg[i2], b2 = vb[i2]

      const dx12 = x2 - x1, dy12 = y2 - y1
      const dx20 = x0 - x2, dy20 = y0 - y2
      const dx01 = x1 - x0, dy01 = y1 - y0

      for (let py = minY; py <= maxY; py++) {
        const cy = py + 0.5
        const rowOff = py * width
        let e0 = dx12 * (cy - y1) - dy12 * (minX + 0.5 - x1)
        let e1 = dx20 * (cy - y2) - dy20 * (minX + 0.5 - x2)
        let e2 = dx01 * (cy - y0) - dy01 * (minX + 0.5 - x0)

        for (let px = minX; px <= maxX; px++) {
          // Since area < 0, interior pixels satisfy e0 <= 0, e1 <= 0, e2 <= 0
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
      data[p] = ((copy[p] * 4 + copy[pl] + copy[pr] + copy[pu] + copy[pd]) >> 3)
      data[p + 1] = ((copy[p + 1] * 4 + copy[pl + 1] + copy[pr + 1] + copy[pu + 1] + copy[pd + 1]) >> 3)
      data[p + 2] = ((copy[p + 2] * 4 + copy[pl + 2] + copy[pr + 2] + copy[pu + 2] + copy[pd + 2]) >> 3)
    }
  }

  return png
}
