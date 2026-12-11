/**
 * Shared zero-dependency 3D Skinned Mannequin Mesh parser, 53-joint Linear Blend Skinning (LBS),
 * studio 3-point clay lighting, and loop-cycle timing math.
 * Used identically by BOTH:
 * - Backend 720p software Z-Buffer MP4 renderer (`server/services/mannequinRasterizer.ts`)
 * - Frontend 60fps WebGL real-time 3D preview (`src/lib/mannequinWebGL.ts` / `Puppet3DCanvas.tsx`)
 */

import type { Direction8, PerspectiveMode } from './types.js'
import {
  DIRECTION_YAW_DEG,
  PERSPECTIVE_PITCH_DEG,
  evaluateWorldPose,
  type SkeletonClip,
} from './skeletonCore.js'

export interface SkinnedPrimitiveData {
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

export interface SkinnedProjectedPrimitive {
  materialKind: 'main' | 'joints'
  vertexCount: number
  sx: Float32Array
  sy: Float32Array
  sz: Float32Array
  vr: Float32Array
  vg: Float32Array
  vb: Float32Array
  indices: Uint32Array
}

export interface MannequinFrameResult {
  primitives: SkinnedProjectedPrimitive[]
  centerX: number
  groundY: number
  unitPx: number
  airHeightNorm: number
  floorRx: number
  floorRy: number
  shadowRx: number
  shadowRy: number
  shadowOpacity: number
}

export interface MannequinSkinScratch {
  skinMats: Float32Array
  primitives: SkinnedProjectedPrimitive[]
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

/**
 * Compute how many integer full loop cycles fit naturally inside a 3-second motion reference video.
 * Always returns an integer in `[1, 6]` so looping MP4 playback has zero jump seam at 3.0s
 * and stays close to original clip playback speed (`idle` 2.5s -> 1 cycle, `walk` 1.33s -> 2,
 * `jog` 0.92s -> 3, `run` 0.67s -> 4).
 */
export function computeTemplateLoopCycles(clipDurationSec: number, videoDurationSec = 3): number {
  const dur = Math.max(0.1, clipDurationSec)
  return Math.max(1, Math.min(6, Math.round(videoDurationSec / dur)))
}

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
 * Parse a skinned `.glb` mannequin mesh buffer (shared by Node backend & Browser WebGL).
 */
export function parseMannequinMeshGlb(bytes: Uint8Array): LoadedMannequinMesh | null {
  try {
    if (bytes.byteLength < 20) return null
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
    if (!jsonText || !binChunk) return null

    const gltf = JSON.parse(jsonText) as RawGlbJson
    const mesh = gltf.meshes?.[0]
    const skin = gltf.skins?.[0]
    if (!mesh || !skin || !gltf.nodes) return null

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

    return {
      jointNames,
      inverseBindMatrices,
      primitives,
      totalVertices,
      totalTriangles,
    }
  } catch {
    return null
  }
}

/**
 * Map mesh skin joint names to a `SkeletonClip`'s node indices.
 * Returns `null` when fewer than 15 joints match (e.g. arbitrary user-uploaded custom rigs).
 */
export function matchClipToMannequinRig(
  mesh: LoadedMannequinMesh,
  clip: SkeletonClip
): Int32Array | null {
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
  return matched >= 15 ? jointToNode : null
}

/**
 * Allocate reusable scratch buffers so 60fps real-time rendering performs zero per-frame allocations.
 */
export function createMannequinSkinScratch(mesh: LoadedMannequinMesh): MannequinSkinScratch {
  return {
    skinMats: new Float32Array(mesh.jointNames.length * 16),
    primitives: mesh.primitives.map((p) => ({
      materialKind: p.materialKind,
      vertexCount: p.vertexCount,
      sx: new Float32Array(p.vertexCount),
      sy: new Float32Array(p.vertexCount),
      sz: new Float32Array(p.vertexCount),
      vr: new Float32Array(p.vertexCount),
      vg: new Float32Array(p.vertexCount),
      vb: new Float32Array(p.vertexCount),
      indices: p.indices,
    })),
  }
}

function mulMat4Into(
  a: Float32Array,
  aOff: number,
  b: Float32Array,
  bOff: number,
  out: Float32Array,
  oOff: number
): void {
  for (let col = 0; col < 4; col++) {
    const b0 = b[bOff + col * 4]
    const b1 = b[bOff + col * 4 + 1]
    const b2 = b[bOff + col * 4 + 2]
    const b3 = b[bOff + col * 4 + 3]
    out[oOff + col * 4] = a[aOff] * b0 + a[aOff + 4] * b1 + a[aOff + 8] * b2 + a[aOff + 12] * b3
    out[oOff + col * 4 + 1] =
      a[aOff + 1] * b0 + a[aOff + 5] * b1 + a[aOff + 9] * b2 + a[aOff + 13] * b3
    out[oOff + col * 4 + 2] =
      a[aOff + 2] * b0 + a[aOff + 6] * b1 + a[aOff + 10] * b2 + a[aOff + 14] * b3
    out[oOff + col * 4 + 3] =
      a[aOff + 3] * b0 + a[aOff + 7] * b1 + a[aOff + 11] * b2 + a[aOff + 15] * b3
  }
}

// Normalized 3-point studio lighting vectors in camera space (+X right, +Y up, +Z toward viewer)
const KEY_LX = -0.4
const KEY_LY = 0.56
const KEY_LZ = 0.725
const FILL_LX = 0.68
const FILL_LY = 0.16
const FILL_LZ = 0.715
const HALF_LEN = Math.hypot(KEY_LX, KEY_LY, KEY_LZ + 1)
const HALF_X = KEY_LX / HALF_LEN
const HALF_Y = KEY_LY / HALF_LEN
const HALF_Z = (KEY_LZ + 1) / HALF_LEN

/** Rotate a world-space normal into studio camera space and evaluate key/fill/hemisphere shading. */
export function shadeStudioCameraNormal(
  wnx: number,
  wny: number,
  wnz: number,
  cosY: number,
  sinY: number,
  cosP: number,
  sinP: number,
  opts?: { hemiBase?: number; keyWeight?: number; fillWeight?: number; maxDiffuse?: number; includeRimAndSpec?: boolean; specStrength?: number }
): { diffuse: number; spec: number } {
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
  const hemi = (opts?.hemiBase ?? 0.35) + 0.13 * cny
  let rim = 0
  let spec = 0
  if (opts?.includeRimAndSpec) {
    const rimFactor = Math.max(0, 1 - Math.abs(cnz))
    rim = rimFactor * rimFactor * (0.4 + 0.6 * Math.max(0, cny)) * 0.22
    const ndoth = Math.max(0, cnx * HALF_X + cny * HALF_Y + cnz * HALF_Z)
    spec = Math.pow(ndoth, 16) * (opts.specStrength ?? 0.1)
  }
  const diffuse = Math.min(
    opts?.maxDiffuse ?? 1.16,
    hemi + ndotlKey * (opts?.keyWeight ?? 0.6) + ndotlFill * (opts?.fillWeight ?? 0.2) + rim
  )
  return { diffuse, spec }
}

export type MannequinColorMode = 'clay' | 'anatomical_4color'

/**
 * Classify each rig joint into its 4-color anatomical coding channel used by NB3 Mocap Strip:
 * - Left leg  -> Bright Green  (#22C55E)
 * - Right leg -> Vibrant Purple (#A855F7)
 * - Left arm  -> Bright Blue   (#3B82F6)
 * - Right arm -> Vibrant Red   (#EF4444)
 * - Head / torso / hips -> Neutral Clay (#D8E0EA)
 */
export function resolveJointAnatomicalColor(jointName: string): [number, number, number] | null {
  const n = jointName.toLowerCase()
  const isLeft = n.endsWith('.l') || n.includes('_l') || n.includes('left')
  const isRight = n.endsWith('.r') || n.includes('_r') || n.includes('right')
  if (!isLeft && !isRight) return null

  const isLeg =
    n.includes('thigh') ||
    n.includes('shin') ||
    n.includes('calf') ||
    n.includes('foot') ||
    n.includes('toe') ||
    n.includes('leg') ||
    n.includes('knee') ||
    n.includes('ankle')
  if (isLeg) {
    return isLeft ? [34, 197, 94] : [168, 85, 247]
  }

  const isArm =
    n.includes('shoulder') ||
    n.includes('clavicle') ||
    n.includes('upper_arm') ||
    n.includes('forearm') ||
    n.includes('hand') ||
    n.includes('arm') ||
    n.includes('thumb') ||
    n.includes('f_') ||
    n.includes('palm') ||
    n.includes('finger')
  if (isArm) {
    return isLeft ? [59, 130, 246] : [239, 68, 68]
  }

  return null
}

/**
 * Evaluate 53-joint LBS skinning, studio camera projection, 3-point matte clay (or 4-color anatomical)
 * shading, and airborne ground shadow parameters for one frame.
 */
export function skinMannequinFrame(params: {
  mesh: LoadedMannequinMesh
  clip: SkeletonClip
  jointToNode: Int32Array
  timeSec: number
  width: number
  height: number
  direction: Direction8
  perspective?: PerspectiveMode
  yawOffsetDeg?: number
  lockRootXZ?: boolean
  heightFill?: number
  colorMode?: MannequinColorMode
  scratch?: MannequinSkinScratch
}): MannequinFrameResult {
  const {
    mesh,
    clip,
    jointToNode,
    timeSec,
    width,
    height,
    direction,
    perspective = 'topdown_34',
    yawOffsetDeg = 0,
    lockRootXZ = true,
    heightFill = 0.68,
    colorMode = 'clay',
    scratch,
  } = params

  const jointCount = mesh.jointNames.length
  const pose = evaluateWorldPose(clip, timeSec)
  const worldMats = pose.worldMats
  const worldPos = pose.positions

  const buf = scratch || createMannequinSkinScratch(mesh)
  const skinMats = buf.skinMats
  for (let j = 0; j < jointCount; j++) {
    const nIdx = jointToNode[j]
    const outOff = j * 16
    if (nIdx >= 0 && worldMats[nIdx]) {
      mulMat4Into(worldMats[nIdx], 0, mesh.inverseBindMatrices, outOff, skinMats, outOff)
    } else {
      skinMats.fill(0, outOff, outOff + 16)
      skinMats[outOff] = 1
      skinMats[outOff + 5] = 1
      skinMats[outOff + 10] = 1
      skinMats[outOff + 15] = 1
    }
  }

  const hipsCur =
    worldPos[clip.hipsNodeIndex] || [
      clip.refRootX,
      clip.refGroundY + clip.refHeight * 0.5,
      clip.refRootZ,
    ]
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

  let curMinVertY = Infinity

  const jointColors: Array<[number, number, number] | null> | null =
    colorMode === 'anatomical_4color'
      ? mesh.jointNames.map((name) => resolveJointAnatomicalColor(name))
      : null

  for (let pIdx = 0; pIdx < mesh.primitives.length; pIdx++) {
    const prim = mesh.primitives[pIdx]
    const out = buf.primitives[pIdx]
    const { sx, sy, sz, vr, vg, vb } = out
    const nV = prim.vertexCount

    // Neutral studio matte clay albedos (zero hue bleed into pixel sprites!)
    const defaultBaseR = prim.materialKind === 'joints' ? 88 : 216
    const defaultBaseG = prim.materialKind === 'joints' ? 100 : 224
    const defaultBaseB = prim.materialKind === 'joints' ? 118 : 234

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
      let domJoint = jArr[i4]
      let domWeight = -1

      for (let k = 0; k < 4; k++) {
        const w = wArr[i4 + k]
        if (w <= 1e-5) continue
        const jIdx = jArr[i4 + k]
        if (w > domWeight) {
          domWeight = w
          domJoint = jIdx
        }
        const mOff = jIdx * 16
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

      if (wy < curMinVertY) curMinVertY = wy

      const px = (wx - rootShiftX) * invRefH
      const py = (wy - clip.refGroundY) * invRefH
      const pz = (wz - rootShiftZ) * invRefH

      const rx = px * cosY + pz * sinY
      const rz = -px * sinY + pz * cosY
      const cy = py * cosP - rz * sinP
      const cz = py * sinP + rz * cosP
      const clampedCz = cz < -0.35 ? -0.35 : cz > 0.35 ? 0.35 : cz
      const persp = 1 / (1 - clampedCz * 0.14)

      sx[i] = centerX + rx * unitPx * persp
      sy[i] = groundY - cy * unitPx * persp
      sz[i] = cz

      const { diffuse, spec } = shadeStudioCameraNormal(wnx, wny, wnz, cosY, sinY, cosP, sinP, {
        includeRimAndSpec: true,
        specStrength: prim.materialKind === 'joints' ? 0.18 : 0.1,
      })
      const limbRgb = jointColors ? jointColors[domJoint] : null
      const baseR = limbRgb
        ? prim.materialKind === 'joints'
          ? Math.round(limbRgb[0] * 0.72)
          : limbRgb[0]
        : defaultBaseR
      const baseG = limbRgb
        ? prim.materialKind === 'joints'
          ? Math.round(limbRgb[1] * 0.72)
          : limbRgb[1]
        : defaultBaseG
      const baseB = limbRgb
        ? prim.materialKind === 'joints'
          ? Math.round(limbRgb[2] * 0.72)
          : limbRgb[2]
        : defaultBaseB
      vr[i] = Math.min(255, baseR * diffuse + spec * 255)
      vg[i] = Math.min(255, baseG * diffuse + spec * 255)
      vb[i] = Math.min(255, baseB * diffuse + spec * 255)
    }
  }

  const airHeightNorm = Number.isFinite(curMinVertY)
    ? Math.max(0, (curMinVertY - clip.refGroundY) * invRefH)
    : 0
  const floorRx = Math.max(66, height * 0.26)
  const floorRy = Math.max(14, floorRx * 0.22)
  const shadowScale = Math.max(0.4, 1 - airHeightNorm * 0.65)
  const shadowRx = Math.max(18, unitPx * 0.175 * shadowScale)
  const shadowRy = Math.max(6, unitPx * 0.052 * shadowScale)
  const shadowOpacity = Math.max(0.11, 0.42 - airHeightNorm * 0.52)

  return {
    primitives: buf.primitives,
    centerX,
    groundY,
    unitPx,
    airHeightNorm,
    floorRx,
    floorRy,
    shadowRx,
    shadowRy,
    shadowOpacity,
  }
}
