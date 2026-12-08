/**
 * Zero-dependency 3D skeletal animation core shared by both Browser preview & Node MP4 renderer.
 * Supports:
 * - Standard binary glTF 2.0 (`.glb`) and embedded-buffer `.gltf` skeletal animations
 * - Standard BioVision Hierarchy (`.bvh`) motion capture files
 * - Automatic in-place root-motion locking (preserves vertical bounce & tilt while centering X/Z)
 * - Automatic standing-height normalization & ground-plane alignment
 * - Exact 8-compass-direction × 3-game-perspective 3D projection into depth-sorted capsule draw commands
 */

import type { Direction8, PerspectiveMode } from './types.js'

export type Vec3 = [number, number, number]
export type Quat = [number, number, number, number] // [x, y, z, w]

export type LimbRole =
  | 'torso'
  | 'head'
  | 'left_arm'
  | 'right_arm'
  | 'left_leg'
  | 'right_leg'
  | 'other'

export interface SkeletonNode {
  index: number
  name: string
  parent: number // -1 if root
  children: number[]
  baseTranslation: Vec3
  baseRotation: Quat
  baseScale: Vec3
  isFingerOrLeaf: boolean
  role: LimbRole
}

export interface NodeTrack {
  nodeIndex: number
  translation?: { times: Float32Array; values: Float32Array; interpolation: 'STEP' | 'LINEAR' | 'CUBICSPLINE' }
  rotation?: { times: Float32Array; values: Float32Array; interpolation: 'STEP' | 'LINEAR' | 'CUBICSPLINE' }
  scale?: { times: Float32Array; values: Float32Array; interpolation: 'STEP' | 'LINEAR' | 'CUBICSPLINE' }
}

export interface SkeletonClip {
  name: string
  durationSec: number
  nodes: SkeletonNode[]
  rootIndices: number[]
  hipsNodeIndex: number
  headNodeIndex: number
  tracks: Map<number, NodeTrack>
  /** Normalized reference height from frame 0 (in world units) */
  refHeight: number
  /** Reference foot ground Y at frame 0 (in world units) */
  refGroundY: number
  /** Reference horizontal root position at frame 0 */
  refRootX: number
  refRootZ: number
  /** Detected facing yaw correction (degrees) so default forward aligns to +Z (South) */
  autoYawDeg: number
}

export interface ParsedSkeletonFile {
  format: 'glb' | 'bvh'
  clips: SkeletonClip[]
}

export type PuppetDrawCommand =
  | {
      kind: 'capsule'
      x1: number
      y1: number
      x2: number
      y2: number
      radius: number
      depth: number
      color: string
      outline: string
      role: LimbRole
    }
  | {
      kind: 'circle'
      cx: number
      cy: number
      radius: number
      depth: number
      color: string
      outline: string
      role: LimbRole
    }

export interface ProjectedPuppetFrame {
  commands: PuppetDrawCommand[]
  groundY: number
  centerX: number
  shadowRadiusX: number
  shadowRadiusY: number
}

// ---------------------------------------------------------------------------
// Compact 3D Math (Vec3, Quat, Mat4 column-major)
// ---------------------------------------------------------------------------

function quatNormalize(q: Quat): Quat {
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len]
}

function quatMul(a: Quat, b: Quat): Quat {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3]
  const bx = b[0], by = b[1], bz = b[2], bw = b[3]
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]
}

function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3]
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw
  if (dot < 0) {
    dot = -dot
    bx = -bx
    by = -by
    bz = -bz
    bw = -bw
  }
  if (dot > 0.9995) {
    return quatNormalize([
      a[0] + (bx - a[0]) * t,
      a[1] + (by - a[1]) * t,
      a[2] + (bz - a[2]) * t,
      a[3] + (bw - a[3]) * t,
    ])
  }
  const theta0 = Math.acos(Math.max(-1, Math.min(1, dot)))
  const sin0 = Math.sin(theta0)
  const s0 = Math.sin((1 - t) * theta0) / sin0
  const s1 = Math.sin(t * theta0) / sin0
  return [
    a[0] * s0 + bx * s1,
    a[1] * s0 + by * s1,
    a[2] * s0 + bz * s1,
    a[3] * s0 + bw * s1,
  ]
}

function quatFromAxisAngle(axis: 'x' | 'y' | 'z', deg: number): Quat {
  const rad = (deg * Math.PI) / 180
  const s = Math.sin(rad * 0.5)
  const c = Math.cos(rad * 0.5)
  if (axis === 'x') return [s, 0, 0, c]
  if (axis === 'y') return [0, s, 0, c]
  return [0, 0, s, c]
}

function composeMat4(t: Vec3, q: Quat, s: Vec3): Float32Array {
  const x = q[0], y = q[1], z = q[2], w = q[3]
  const x2 = x + x, y2 = y + y, z2 = z + z
  const xx = x * x2, xy = x * y2, xz = x * z2
  const yy = y * y2, yz = y * z2, zz = z * z2
  const wx = w * x2, wy = w * y2, wz = w * z2
  const sx = s[0], sy = s[1], sz = s[2]

  const m = new Float32Array(16)
  m[0] = (1 - (yy + zz)) * sx
  m[1] = (xy + wz) * sx
  m[2] = (xz - wy) * sx
  m[3] = 0
  m[4] = (xy - wz) * sy
  m[5] = (1 - (xx + zz)) * sy
  m[6] = (yz + wx) * sy
  m[7] = 0
  m[8] = (xz + wy) * sz
  m[9] = (yz - wx) * sz
  m[10] = (1 - (xx + yy)) * sz
  m[11] = 0
  m[12] = t[0]
  m[13] = t[1]
  m[14] = t[2]
  m[15] = 1
  return m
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

function decomposeMat4(m: number[]): { t: Vec3; r: Quat; s: Vec3 } {
  const t: Vec3 = [m[12], m[13], m[14]]
  const sx = Math.hypot(m[0], m[1], m[2]) || 1
  const sy = Math.hypot(m[4], m[5], m[6]) || 1
  const sz = Math.hypot(m[8], m[9], m[10]) || 1

  const r00 = m[0] / sx, r01 = m[4] / sy, r02 = m[8] / sz
  const r10 = m[1] / sx, r11 = m[5] / sy, r12 = m[9] / sz
  const r20 = m[2] / sx, r21 = m[6] / sy, r22 = m[10] / sz

  const trace = r00 + r11 + r22
  let q: Quat
  if (trace > 0) {
    const k = Math.sqrt(trace + 1.0) * 2
    q = [(r21 - r12) / k, (r02 - r20) / k, (r10 - r01) / k, 0.25 * k]
  } else if (r00 > r11 && r00 > r22) {
    const k = Math.sqrt(1.0 + r00 - r11 - r22) * 2
    q = [0.25 * k, (r01 + r10) / k, (r02 + r20) / k, (r21 - r12) / k]
  } else if (r11 > r22) {
    const k = Math.sqrt(1.0 + r11 - r00 - r22) * 2
    q = [(r01 + r10) / k, 0.25 * k, (r12 + r21) / k, (r02 - r20) / k]
  } else {
    const k = Math.sqrt(1.0 + r22 - r00 - r11) * 2
    q = [(r02 + r20) / k, (r12 + r21) / k, 0.25 * k, (r10 - r01) / k]
  }
  return { t, r: quatNormalize(q), s: [sx, sy, sz] }
}

// ---------------------------------------------------------------------------
// Bone Semantics Classifier (Works for Rigify, Mixamo, KayKit, BVH, CMU, etc.)
// ---------------------------------------------------------------------------

function isFingerOrAccessoryName(name: string): boolean {
  const n = name.toLowerCase()
  return (
    /(thumb|index|middle|ring|pinky|finger|f_index|f_middle|f_ring|f_pinky|eyebrow|eyelid|tongue|mannequin|camera|light)/i.test(
      n
    ) ||
    /(^|[._\-\s])(ear|eye|jaw|hair|cape|sword|shield|weapon|slot|prop|bag|quiver|helmet|mesh|leaf)($|[._\-\s0-9])/i.test(
      n
    ) ||
    /end site/i.test(n)
  )
}

function classifyBoneRole(name: string): LimbRole {
  const n = name.toLowerCase()
  const isLeft =
    /(^|[._\-\s])(l|left)($|[._\-\s0-9])/.test(n) ||
    n.startsWith('left') ||
    n.endsWith('_l') ||
    n.endsWith('.l')
  const isRight =
    /(^|[._\-\s])(r|right)($|[._\-\s0-9])/.test(n) ||
    n.startsWith('right') ||
    n.endsWith('_r') ||
    n.endsWith('.r')

  if (/(head|skull|neck|cranium)/.test(n)) return 'head'
  if (/(thigh|upleg|upperleg|shin|calf|lowleg|lowerleg|leg|knee|foot|ankle|toe|ball)/.test(n)) {
    if (isLeft) return 'left_leg'
    if (isRight) return 'right_leg'
    return 'left_leg'
  }
  if (/(shoulder|clavicle|arm|forearm|elbow|wrist|hand)/.test(n)) {
    if (isLeft) return 'left_arm'
    if (isRight) return 'right_arm'
    return 'left_arm'
  }
  if (/(hips|pelvis|spine|chest|torso|waist|abdomen|rib|back|root)/.test(n)) {
    return 'torso'
  }
  return 'other'
}

function findHipsAndHead(nodes: SkeletonNode[]): { hipsIndex: number; headIndex: number } {
  let hipsIndex = nodes.findIndex((n) => /(hips|pelvis)/i.test(n.name))
  if (hipsIndex < 0) {
    hipsIndex = nodes.findIndex((n) => /(root|spine)/i.test(n.name) && n.children.length > 0)
  }
  if (hipsIndex < 0) {
    hipsIndex = nodes.findIndex((n) => n.parent === -1)
  }
  if (hipsIndex < 0) hipsIndex = 0

  let headIndex = nodes.findIndex(
    (n) => /\bhead\b|def-head|_head|\.head|head$/i.test(n.name) && !isFingerOrAccessoryName(n.name)
  )
  if (headIndex < 0) {
    headIndex = nodes.findIndex((n) => /neck/i.test(n.name))
  }
  return { hipsIndex, headIndex }
}

// ---------------------------------------------------------------------------
// Track Sampling + Forward Kinematics
// ---------------------------------------------------------------------------

function findKeyInterval(times: Float32Array, t: number): { i0: number; i1: number; alpha: number } {
  const n = times.length
  if (n <= 1 || t <= times[0]) return { i0: 0, i1: 0, alpha: 0 }
  if (t >= times[n - 1]) return { i0: n - 1, i1: n - 1, alpha: 0 }

  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= t) lo = mid
    else hi = mid
  }
  const dt = times[hi] - times[lo]
  const alpha = dt > 1e-6 ? (t - times[lo]) / dt : 0
  return { i0: lo, i1: hi, alpha }
}

function sampleVec3Track(
  track: NonNullable<NodeTrack['translation']>,
  t: number
): Vec3 {
  const { i0, i1, alpha } = findKeyInterval(track.times, t)
  const stride = track.interpolation === 'CUBICSPLINE' ? 9 : 3
  const off = track.interpolation === 'CUBICSPLINE' ? 3 : 0
  const a0 = i0 * stride + off
  if (track.interpolation === 'STEP' || i0 === i1) {
    return [track.values[a0], track.values[a0 + 1], track.values[a0 + 2]]
  }
  const a1 = i1 * stride + off
  return [
    track.values[a0] + (track.values[a1] - track.values[a0]) * alpha,
    track.values[a0 + 1] + (track.values[a1 + 1] - track.values[a0 + 1]) * alpha,
    track.values[a0 + 2] + (track.values[a1 + 2] - track.values[a0 + 2]) * alpha,
  ]
}

function sampleQuatTrack(
  track: NonNullable<NodeTrack['rotation']>,
  t: number
): Quat {
  const { i0, i1, alpha } = findKeyInterval(track.times, t)
  const stride = track.interpolation === 'CUBICSPLINE' ? 12 : 4
  const off = track.interpolation === 'CUBICSPLINE' ? 4 : 0
  const a0 = i0 * stride + off
  const q0: Quat = [
    track.values[a0],
    track.values[a0 + 1],
    track.values[a0 + 2],
    track.values[a0 + 3],
  ]
  if (track.interpolation === 'STEP' || i0 === i1) {
    return quatNormalize(q0)
  }
  const a1 = i1 * stride + off
  const q1: Quat = [
    track.values[a1],
    track.values[a1 + 1],
    track.values[a1 + 2],
    track.values[a1 + 3],
  ]
  return quatSlerp(quatNormalize(q0), quatNormalize(q1), alpha)
}

/**
 * Evaluate world-space 3D joint positions and node world matrices at timestamp `timeSec`
 * (or bind pose when `timeSec === null`).
 */
export function evaluateWorldPose(
  clip: SkeletonClip,
  timeSec: number | null
): { positions: Vec3[]; worldMats: Float32Array[] } {
  const n = clip.nodes.length
  const worldMats: Float32Array[] = new Array(n)
  const positions: Vec3[] = new Array(n)
  const clampedT = timeSec === null ? null : Math.max(0, Math.min(clip.durationSec, timeSec))

  const visit = (idx: number, parentMat: Float32Array | null) => {
    const node = clip.nodes[idx]
    const track = clampedT === null ? undefined : clip.tracks.get(idx)
    const t = track?.translation ? sampleVec3Track(track.translation, clampedT!) : node.baseTranslation
    const r = track?.rotation ? sampleQuatTrack(track.rotation, clampedT!) : node.baseRotation
    const s = track?.scale ? sampleVec3Track(track.scale, clampedT!) : node.baseScale
    const localMat = composeMat4(t, r, s)
    const worldMat = parentMat ? mulMat4(parentMat, localMat) : localMat
    worldMats[idx] = worldMat
    positions[idx] = [worldMat[12], worldMat[13], worldMat[14]]
    for (const child of node.children) {
      visit(child, worldMat)
    }
  }

  for (const rootIdx of clip.rootIndices) {
    visit(rootIdx, null)
  }
  const ident = composeMat4([0, 0, 0], [0, 0, 0, 1], [1, 1, 1])
  for (let i = 0; i < n; i++) {
    if (!positions[i]) positions[i] = [0, 0, 0]
    if (!worldMats[i]) worldMats[i] = ident
  }
  return { positions, worldMats }
}

/**
 * Evaluate world-space 3D joint positions for every node at timestamp `timeSec`.
 */
export function evaluateWorldJoints(clip: SkeletonClip, timeSec: number): Vec3[] {
  return evaluateWorldPose(clip, timeSec).positions
}

/**
 * Compute clip-wide reference height, ground baseline, root offset, and automatic facing yaw
 * using the bind pose + full clip height envelope so crouching/rolling/falling clips never zoom in
 * and combat-stance twists never skew cardinal facing alignment.
 */
function finalizeSkeletonClip(clip: SkeletonClip): SkeletonClip {
  const activeNodes = clip.nodes.filter(
    (n) => !n.isFingerOrLeaf && (n.parent >= 0 || n.children.length > 0)
  )
  const indices =
    activeNodes.length >= 4 ? activeNodes.map((n) => n.index) : clip.nodes.map((n) => n.index)

  const measureSpan = (pts: Vec3[]) => {
    let minY = Infinity
    let maxY = -Infinity
    for (const idx of indices) {
      const y = pts[idx][1]
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    return { minY, maxY, span: Math.max(0.05, maxY - minY) }
  }

  const bindPts = evaluateWorldPose(clip, null).positions
  const bindSpan = measureSpan(bindPts)
  const pos0 = evaluateWorldJoints(clip, 0)
  const span0 = measureSpan(pos0)

  // Sample several timestamps so crouching-start actions (like Roll) still use full standing scale
  let maxSpan = Math.max(bindSpan.span, span0.span)
  let minGround = span0.minY
  const probeSteps = 8
  for (let k = 1; k <= probeSteps; k++) {
    const pts = evaluateWorldJoints(clip, (clip.durationSec * k) / probeSteps)
    const sp = measureSpan(pts)
    if (sp.span > maxSpan) maxSpan = sp.span
    if (sp.minY < minGround) minGround = sp.minY
  }

  // Head bone usually sits near skull base, so add ~12% head crown allowance
  clip.refHeight = maxSpan * 1.12
  clip.refGroundY = Math.min(span0.minY, minGround)
  const hipsPos = pos0[clip.hipsNodeIndex] || [0, clip.refGroundY + maxSpan * 0.5, 0]
  clip.refRootX = hipsPos[0]
  clip.refRootZ = hipsPos[2]

  // Auto-detect cardinal facing direction from bind pose left/right hip or shoulder vector
  const leftNode =
    clip.nodes.find((n) => n.role === 'left_leg' && /(thigh|upleg|hip)/i.test(n.name)) ||
    clip.nodes.find((n) => n.role === 'left_arm' && /(upper|shoulder|arm)/i.test(n.name))
  const rightNode =
    clip.nodes.find((n) => n.role === 'right_leg' && /(thigh|upleg|hip)/i.test(n.name)) ||
    clip.nodes.find((n) => n.role === 'right_arm' && /(upper|shoulder|arm)/i.test(n.name))

  if (leftNode && rightNode) {
    const refPts = bindSpan.span > 0.05 ? bindPts : pos0
    const lx = refPts[leftNode.index][0]
    const lz = refPts[leftNode.index][2]
    const rx = refPts[rightNode.index][0]
    const rz = refPts[rightNode.index][2]
    const fx = -(lz - rz)
    const fz = lx - rx
    if (Math.hypot(fx, fz) > 1e-4) {
      const deg = (Math.atan2(fx, fz) * 180) / Math.PI
      let snapped = -Math.round(deg / 90) * 90
      if (Object.is(snapped, -0)) snapped = 0
      if (snapped === -180) snapped = 180
      clip.autoYawDeg = snapped
    }
  }

  return clip
}

// ---------------------------------------------------------------------------
// 1. glTF 2.0 / GLB Zero-Dependency Parser
// ---------------------------------------------------------------------------

interface RawGltfJson {
  extensionsRequired?: string[]
  scenes?: Array<{ nodes?: number[] }>
  scene?: number
  nodes?: Array<{
    name?: string
    children?: number[]
    translation?: number[]
    rotation?: number[]
    scale?: number[]
    matrix?: number[]
  }>
  accessors?: Array<{
    bufferView?: number
    byteOffset?: number
    componentType: number
    count: number
    type: string
    normalized?: boolean
  }>
  bufferViews?: Array<{
    buffer: number
    byteOffset?: number
    byteLength: number
    byteStride?: number
  }>
  buffers?: Array<{ byteLength: number; uri?: string }>
  animations?: Array<{
    name?: string
    channels: Array<{ sampler: number; target: { node?: number; path: string } }>
    samplers: Array<{ input: number; interpolation?: string; output: number }>
  }>
}

function readGltfAccessorAsFloat32(
  gltf: RawGltfJson,
  bin: Uint8Array,
  accessorIndex: number
): Float32Array {
  const acc = gltf.accessors?.[accessorIndex]
  if (!acc || acc.bufferView === undefined) {
    throw new Error(`glTF accessor #${accessorIndex} 缺少有效的 bufferView`)
  }
  const bv = gltf.bufferViews?.[acc.bufferView]
  if (!bv) {
    throw new Error(`glTF bufferView #${acc.bufferView} 不存在`)
  }

  const comps =
    acc.type === 'SCALAR' ? 1 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC3' ? 3 : acc.type === 'VEC4' ? 4 : 1
  const bytesPerComp =
    acc.componentType === 5120 || acc.componentType === 5121
      ? 1
      : acc.componentType === 5122 || acc.componentType === 5123
        ? 2
        : 4
  const elemBytes = comps * bytesPerComp
  const stride = bv.byteStride || elemBytes
  const baseOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0)
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Float32Array(acc.count * comps)

  for (let i = 0; i < acc.count; i++) {
    const rowOff = baseOffset + i * stride
    for (let c = 0; c < comps; c++) {
      const p = rowOff + c * bytesPerComp
      let val = 0
      switch (acc.componentType) {
        case 5126: // FLOAT
          val = dv.getFloat32(p, true)
          break
        case 5120: // BYTE
          val = dv.getInt8(p)
          if (acc.normalized) val = Math.max(val / 127, -1)
          break
        case 5121: // UNSIGNED_BYTE
          val = dv.getUint8(p)
          if (acc.normalized) val = val / 255
          break
        case 5122: // SHORT
          val = dv.getInt16(p, true)
          if (acc.normalized) val = Math.max(val / 32767, -1)
          break
        case 5123: // UNSIGNED_SHORT
          val = dv.getUint16(p, true)
          if (acc.normalized) val = val / 65535
          break
        case 5125: // UNSIGNED_INT
          val = dv.getUint32(p, true)
          break
      }
      out[i * comps + c] = val
    }
  }
  return out
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/**
 * Parse a standard binary `.glb` (or single-file base64 `.gltf`) into normalized 3D skeleton clips.
 */
export function parseGlbSkeleton(bytes: Uint8Array): ParsedSkeletonFile {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let gltf: RawGltfJson
  let binChunk: Uint8Array

  const isGlb =
    bytes.byteLength >= 20 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46

  if (isGlb) {
    const version = dv.getUint32(4, true)
    if (version !== 2) {
      throw new Error(`仅支持 glTF 2.0 格式的 .glb 文件（当前版本 ${version}）`)
    }
    let offset = 12
    let jsonText = ''
    let bin: Uint8Array | null = null

    while (offset + 8 <= bytes.byteLength) {
      const chunkLen = dv.getUint32(offset, true)
      const chunkType = dv.getUint32(offset + 4, true)
      offset += 8
      if (chunkType === 0x4e4f534a) {
        jsonText = new TextDecoder('utf-8').decode(bytes.subarray(offset, offset + chunkLen))
      } else if (chunkType === 0x004e4942) {
        bin = bytes.subarray(offset, offset + chunkLen)
      }
      offset += chunkLen
    }

    if (!jsonText) throw new Error('无效的 .glb 文件：缺少 JSON 数据块')
    gltf = JSON.parse(jsonText) as RawGltfJson
    binChunk = bin || new Uint8Array(0)
  } else {
    // Allow embedded-data-URI .gltf text JSON
    const text = new TextDecoder('utf-8').decode(bytes)
    gltf = JSON.parse(text) as RawGltfJson
    const uri = gltf.buffers?.[0]?.uri || ''
    const match = uri.match(/^data:[^;]+;base64,(.+)$/)
    if (!match) {
      throw new Error('上传 .gltf 需包含内嵌 buffer，或请直接导出单文件 .glb 格式')
    }
    binChunk = decodeBase64ToBytes(match[1])
  }

  if (gltf.extensionsRequired?.some((e) => /meshopt|draco/i.test(e))) {
    throw new Error(
      `该 .glb 启用了压缩扩展（${gltf.extensionsRequired.join(', ')}）；请在 Blender / Godot 导出时取消勾选 Draco/Meshopt 压缩后再上传。`
    )
  }

  if (!gltf.nodes || gltf.nodes.length === 0) {
    throw new Error('该 .glb 文件中未找到骨骼节点（nodes）')
  }
  if (!gltf.animations || gltf.animations.length === 0) {
    throw new Error('该 .glb 文件中未找到任何动画轨道（animations）')
  }

  const baseNodes: SkeletonNode[] = gltf.nodes.map((raw, index) => {
    const name = raw.name || `node_${index}`
    let t: Vec3 = raw.translation ? [raw.translation[0], raw.translation[1], raw.translation[2]] : [0, 0, 0]
    let r: Quat = raw.rotation
      ? quatNormalize([raw.rotation[0], raw.rotation[1], raw.rotation[2], raw.rotation[3]])
      : [0, 0, 0, 1]
    let s: Vec3 = raw.scale ? [raw.scale[0], raw.scale[1], raw.scale[2]] : [1, 1, 1]
    if (raw.matrix && raw.matrix.length === 16) {
      const dec = decomposeMat4(raw.matrix)
      t = dec.t
      r = dec.r
      s = dec.s
    }
    return {
      index,
      name,
      parent: -1,
      children: raw.children ? [...raw.children] : [],
      baseTranslation: t,
      baseRotation: r,
      baseScale: s,
      isFingerOrLeaf: isFingerOrAccessoryName(name),
      role: classifyBoneRole(name),
    }
  })

  for (const node of baseNodes) {
    for (const c of node.children) {
      if (baseNodes[c]) baseNodes[c].parent = node.index
    }
  }

  const sceneNodes = gltf.scenes?.[gltf.scene ?? 0]?.nodes
  const rootIndices =
    sceneNodes && sceneNodes.length > 0
      ? sceneNodes.filter((i) => baseNodes[i]?.parent === -1)
      : baseNodes.filter((n) => n.parent === -1).map((n) => n.index)
  const resolvedRoots = rootIndices.length > 0 ? rootIndices : [0]

  const { hipsIndex, headIndex } = findHipsAndHead(baseNodes)

  const clips: SkeletonClip[] = gltf.animations.map((anim, idx) => {
    const tracks = new Map<number, NodeTrack>()
    let maxTime = 0

    for (const ch of anim.channels) {
      const nodeIdx = ch.target.node
      if (nodeIdx === undefined || !baseNodes[nodeIdx]) continue
      if (ch.target.path !== 'translation' && ch.target.path !== 'rotation' && ch.target.path !== 'scale') {
        continue
      }
      const sampler = anim.samplers[ch.sampler]
      if (!sampler) continue

      const times = readGltfAccessorAsFloat32(gltf, binChunk, sampler.input)
      const values = readGltfAccessorAsFloat32(gltf, binChunk, sampler.output)
      if (times.length > 0 && times[times.length - 1] > maxTime) {
        maxTime = times[times.length - 1]
      }
      const interp =
        sampler.interpolation === 'STEP' || sampler.interpolation === 'CUBICSPLINE'
          ? sampler.interpolation
          : 'LINEAR'

      let nt = tracks.get(nodeIdx)
      if (!nt) {
        nt = { nodeIndex: nodeIdx }
        tracks.set(nodeIdx, nt)
      }
      nt[ch.target.path] = { times, values, interpolation: interp }
    }

    const clip: SkeletonClip = {
      name: anim.name || `Clip_${idx + 1}`,
      durationSec: Math.max(0.1, maxTime),
      nodes: baseNodes,
      rootIndices: resolvedRoots,
      hipsNodeIndex: hipsIndex,
      headNodeIndex: headIndex,
      tracks,
      refHeight: 1.7,
      refGroundY: 0,
      refRootX: 0,
      refRootZ: 0,
      autoYawDeg: 0,
    }
    return finalizeSkeletonClip(clip)
  })

  return { format: 'glb', clips }
}

// ---------------------------------------------------------------------------
// 2. Standard BVH (BioVision Hierarchy) Zero-Dependency Parser
// ---------------------------------------------------------------------------

/**
 * Parse a standard `.bvh` motion capture text file into a normalized 3D `SkeletonClip`.
 */
export function parseBvhSkeleton(text: string, fallbackName = 'BVH_Motion'): ParsedSkeletonFile {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const nodes: SkeletonNode[] = []
  const nodeChannels: Array<{ nodeIndex: number; channels: string[] }> = []

  const stack: number[] = []
  let i = 0
  let inEndSite = false

  while (i < lines.length) {
    const line = lines[i++].trim()
    if (!line) continue
    if (/^MOTION$/i.test(line)) break

    const rootMatch = line.match(/^(ROOT|JOINT)\s+(.+)$/i)
    if (rootMatch) {
      const name = rootMatch[2].trim()
      const parent = stack.length > 0 ? stack[stack.length - 1] : -1
      const index = nodes.length
      const node: SkeletonNode = {
        index,
        name,
        parent,
        children: [],
        baseTranslation: [0, 0, 0],
        baseRotation: [0, 0, 0, 1],
        baseScale: [1, 1, 1],
        isFingerOrLeaf: isFingerOrAccessoryName(name),
        role: classifyBoneRole(name),
      }
      nodes.push(node)
      if (parent >= 0) nodes[parent].children.push(index)
      stack.push(index)
      inEndSite = false
      continue
    }

    if (/^End\s+Site$/i.test(line)) {
      const parent = stack.length > 0 ? stack[stack.length - 1] : -1
      const index = nodes.length
      const parentNode = parent >= 0 ? nodes[parent] : null
      const name = `${parentNode?.name || 'end'}_End`
      const node: SkeletonNode = {
        index,
        name,
        parent,
        children: [],
        baseTranslation: [0, 0, 0],
        baseRotation: [0, 0, 0, 1],
        baseScale: [1, 1, 1],
        isFingerOrLeaf: parentNode ? parentNode.isFingerOrLeaf : true,
        role: parentNode ? parentNode.role : 'other',
      }
      nodes.push(node)
      if (parent >= 0) nodes[parent].children.push(index)
      stack.push(index)
      inEndSite = true
      continue
    }

    if (line === '}') {
      stack.pop()
      inEndSite = false
      continue
    }

    const offMatch = line.match(/^OFFSET\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/i)
    if (offMatch && stack.length > 0) {
      const cur = nodes[stack[stack.length - 1]]
      cur.baseTranslation = [Number(offMatch[1]), Number(offMatch[2]), Number(offMatch[3])]
      continue
    }

    const chMatch = line.match(/^CHANNELS\s+(\d+)\s+(.+)$/i)
    if (chMatch && stack.length > 0 && !inEndSite) {
      const count = Number(chMatch[1])
      const chNames = chMatch[2].trim().split(/\s+/).slice(0, count)
      nodeChannels.push({ nodeIndex: stack[stack.length - 1], channels: chNames })
    }
  }

  if (nodes.length === 0) {
    throw new Error('无效的 .bvh 文件：未解析到 HIERARCHY 骨骼定义')
  }

  let frameCount = 0
  let frameTime = 1 / 30
  const frameRows: number[][] = []

  while (i < lines.length) {
    const line = lines[i++].trim()
    if (!line) continue
    const fcMatch = line.match(/^Frames:\s*(\d+)/i)
    if (fcMatch) {
      frameCount = Number(fcMatch[1])
      continue
    }
    const ftMatch = line.match(/^Frame\s+Time:\s*([-+0-9.eE]+)/i)
    if (ftMatch) {
      frameTime = Math.max(0.001, Number(ftMatch[1]))
      continue
    }
    const nums = line.split(/\s+/).map(Number)
    if (nums.length >= 3 && !Number.isNaN(nums[0])) {
      frameRows.push(nums)
    }
  }

  const actualFrames = Math.min(frameCount || frameRows.length, frameRows.length)
  if (actualFrames === 0) {
    throw new Error('无效的 .bvh 文件：MOTION 段落中缺少帧数据')
  }

  const times = new Float32Array(actualFrames)
  for (let f = 0; f < actualFrames; f++) {
    times[f] = f * frameTime
  }

  const tracks = new Map<number, NodeTrack>()
  let colOffset = 0

  for (const entry of nodeChannels) {
    const chs = entry.channels
    const hasPos = chs.some((c) => /position/i.test(c))
    const hasRot = chs.some((c) => /rotation/i.test(c))
    const tVals = hasPos ? new Float32Array(actualFrames * 3) : null
    const rVals = hasRot ? new Float32Array(actualFrames * 4) : null
    const baseT = nodes[entry.nodeIndex].baseTranslation

    for (let f = 0; f < actualFrames; f++) {
      const row = frameRows[f]
      let tx = baseT[0], ty = baseT[1], tz = baseT[2]
      let q: Quat = [0, 0, 0, 1]

      for (let c = 0; c < chs.length; c++) {
        const v = row[colOffset + c] ?? 0
        const name = chs[c].toLowerCase()
        if (name === 'xposition') tx = v
        else if (name === 'yposition') ty = v
        else if (name === 'zposition') tz = v
        else if (name === 'xrotation') q = quatMul(q, quatFromAxisAngle('x', v))
        else if (name === 'yrotation') q = quatMul(q, quatFromAxisAngle('y', v))
        else if (name === 'zrotation') q = quatMul(q, quatFromAxisAngle('z', v))
      }

      if (tVals) {
        tVals[f * 3] = tx
        tVals[f * 3 + 1] = ty
        tVals[f * 3 + 2] = tz
      }
      if (rVals) {
        const nq = quatNormalize(q)
        rVals[f * 4] = nq[0]
        rVals[f * 4 + 1] = nq[1]
        rVals[f * 4 + 2] = nq[2]
        rVals[f * 4 + 3] = nq[3]
      }
    }

    const nt: NodeTrack = { nodeIndex: entry.nodeIndex }
    if (tVals) nt.translation = { times, values: tVals, interpolation: 'LINEAR' }
    if (rVals) nt.rotation = { times, values: rVals, interpolation: 'LINEAR' }
    tracks.set(entry.nodeIndex, nt)
    colOffset += chs.length
  }

  const { hipsIndex, headIndex } = findHipsAndHead(nodes)
  const rootIndices = nodes.filter((n) => n.parent === -1).map((n) => n.index)

  const clip = finalizeSkeletonClip({
    name: fallbackName,
    durationSec: Math.max(0.1, (actualFrames - 1) * frameTime),
    nodes,
    rootIndices: rootIndices.length > 0 ? rootIndices : [0],
    hipsNodeIndex: hipsIndex,
    headNodeIndex: headIndex,
    tracks,
    refHeight: 1.7,
    refGroundY: 0,
    refRootX: 0,
    refRootZ: 0,
    autoYawDeg: 0,
  })

  return { format: 'bvh', clips: [clip] }
}

/**
 * Convenience dispatcher that parses either `.glb` / `.gltf` or `.bvh` bytes cleanly.
 */
export function parseSkeletonFile(bytes: Uint8Array, filename: string): ParsedSkeletonFile {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.bvh')) {
    const text = new TextDecoder('utf-8').decode(bytes)
    const baseName = filename.replace(/\.[^.]+$/, '') || 'BVH_Motion'
    return parseBvhSkeleton(text, baseName)
  }
  return parseGlbSkeleton(bytes)
}

// ---------------------------------------------------------------------------
// 3. 8-Compass × 3-Perspective 3D Projection -> Depth-Sorted Capsule Puppet
// ---------------------------------------------------------------------------

/**
 * Yaw angle in degrees around world +Y so character faces each RPG compass direction.
 * Convention: character's default forward is +Z (facing directly toward camera = South 'S').
 * Rotating by +90° around Y turns +Z into +X (right on screen = East 'E').
 */
export const DIRECTION_YAW_DEG: Record<Direction8, number> = {
  S: 0,
  SE: 45,
  E: 90,
  NE: 135,
  N: 180,
  NW: -135,
  W: -90,
  SW: -45,
}

/** Camera downward pitch tilt matching each PixelForge Studio game perspective */
export const PERSPECTIVE_PITCH_DEG: Record<PerspectiveMode, number> = {
  topdown_34: 24,
  isometric: 30,
  rpg_classic: 34,
}

const ROLE_PALETTE: Record<LimbRole, { fill: string; outline: string; radiusScale: number }> = {
  torso: { fill: '#64748B', outline: '#334155', radiusScale: 0.056 },
  head: { fill: '#94A3B8', outline: '#334155', radiusScale: 0.072 },
  left_arm: { fill: '#D97706', outline: '#78350F', radiusScale: 0.030 },
  right_arm: { fill: '#334155', outline: '#0F172A', radiusScale: 0.030 },
  left_leg: { fill: '#F59E0B', outline: '#92400E', radiusScale: 0.036 },
  right_leg: { fill: '#1E293B', outline: '#0F172A', radiusScale: 0.036 },
  other: { fill: '#64748B', outline: '#334155', radiusScale: 0.026 },
}

export interface ProjectPuppetOptions {
  width: number
  height: number
  direction: Direction8
  perspective?: PerspectiveMode
  yawOffsetDeg?: number
  lockRootXZ?: boolean
  /** Fraction of canvas height occupied by standing character (default 0.66) */
  heightFill?: number
}

/**
 * Project one timestamp of a 3D `SkeletonClip` into 2D depth-sorted capsule primitives
 * ready for both browser `<canvas>` preview and Node RGBA MP4 encoding.
 */
export function projectSkeletonFrame(
  clip: SkeletonClip,
  timeSec: number,
  options: ProjectPuppetOptions
): ProjectedPuppetFrame {
  const {
    width,
    height,
    direction,
    perspective = 'topdown_34',
    yawOffsetDeg = 0,
    lockRootXZ = true,
    heightFill = 0.66,
  } = options

  const world = evaluateWorldJoints(clip, timeSec)
  const hipsCur = world[clip.hipsNodeIndex] || [clip.refRootX, clip.refGroundY + clip.refHeight * 0.5, clip.refRootZ]
  const rootShiftX = lockRootXZ ? hipsCur[0] : clip.refRootX
  const rootShiftZ = lockRootXZ ? hipsCur[2] : clip.refRootZ

  const yawRad = ((DIRECTION_YAW_DEG[direction] + clip.autoYawDeg + yawOffsetDeg) * Math.PI) / 180
  const pitchRad = (PERSPECTIVE_PITCH_DEG[perspective] * Math.PI) / 180
  const cosY = Math.cos(yawRad)
  const sinY = Math.sin(yawRad)
  const cosP = Math.cos(pitchRad)
  const sinP = Math.sin(pitchRad)

  const scalePx = (height * heightFill) / Math.max(0.05, clip.refHeight)
  const centerX = width * 0.5
  const groundY = height * 0.84

  // Project a 3D point (already normalized relative to ground & root XZ) into screen (sx, sy, depth)
  const projectPt = (p: Vec3): { x: number; y: number; depth: number } => {
    const nx = (p[0] - rootShiftX) / clip.refHeight
    const ny = (p[1] - clip.refGroundY) / clip.refHeight
    const nz = (p[2] - rootShiftZ) / clip.refHeight

    // Rotate around Y (compass facing)
    const rx = nx * cosY + nz * sinY
    const rz = -nx * sinY + nz * cosY
    const ry = ny

    // Tilt camera downward by pitchRad around X (orthographic-like slight perspective for sprite clarity)
    const cy = ry * cosP - rz * sinP
    const cz = ry * sinP + rz * cosP // larger cz = closer to viewer!

    const perspFactor = 1 / (1 - Math.max(-0.35, Math.min(0.35, cz * 0.14)))
    return {
      x: centerX + rx * height * heightFill * perspFactor,
      y: groundY - cy * height * heightFill * perspFactor,
      depth: cz,
    }
  }

  const projected = world.map(projectPt)
  const commands: PuppetDrawCommand[] = []

  // Draw clean structural bone capsules (skip finger/accessory leaf clutter & root-to-hips anchor stem)
  for (const node of clip.nodes) {
    if (node.isFingerOrLeaf || node.parent < 0) continue
    const parentNode = clip.nodes[node.parent]
    if (!parentNode || parentNode.isFingerOrLeaf) continue
    // Skip structural container root -> hips connector (e.g. Rig -> root -> DEF-hips)
    if (node.index === clip.hipsNodeIndex) continue
    if (/^(rig|armature|root|scene)$/i.test(parentNode.name)) continue

    const a = projected[parentNode.index]
    const b = projected[node.index]
    const segLen3d = Math.hypot(
      world[node.index][0] - world[parentNode.index][0],
      world[node.index][1] - world[parentNode.index][1],
      world[node.index][2] - world[parentNode.index][2]
    )
    if (segLen3d < clip.refHeight * 0.015) continue

    const style = ROLE_PALETTE[node.role] || ROLE_PALETTE.other
    const radius = Math.max(3, style.radiusScale * height * heightFill)
    commands.push({
      kind: 'capsule',
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      radius,
      depth: (a.depth + b.depth) * 0.5,
      color: style.fill,
      outline: style.outline,
      role: node.role,
    })
  }

  // Synthesize solid chest/pelvis core capsule between hips and upper chest/shoulders for clear silhouette
  const upperSpine =
    clip.nodes.find((n) => /(spine\.003|spine2|spine_03|chest|upperchest)/i.test(n.name)) ||
    clip.nodes.find((n) => /neck/i.test(n.name))
  if (upperSpine && clip.hipsNodeIndex >= 0) {
    const a = projected[clip.hipsNodeIndex]
    const b = projected[upperSpine.index]
    commands.push({
      kind: 'capsule',
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      radius: Math.max(8, 0.072 * height * heightFill),
      depth: (a.depth + b.depth) * 0.5 - 0.01,
      color: '#64748B',
      outline: '#334155',
      role: 'torso',
    })
  }

  // Draw unambiguous head sphere + tiny dark visor mark rotating with the character's forward facing
  if (clip.headNodeIndex >= 0 && world[clip.headNodeIndex]) {
    const headBase = world[clip.headNodeIndex]
    const headCenter3d: Vec3 = [headBase[0], headBase[1] + clip.refHeight * 0.055, headBase[2]]
    const hc = projectPt(headCenter3d)
    const headR = Math.max(8, 0.078 * height * heightFill)
    commands.push({
      kind: 'circle',
      cx: hc.x,
      cy: hc.y,
      radius: headR,
      depth: hc.depth + 0.02,
      color: '#94A3B8',
      outline: '#334155',
      role: 'head',
    })

    // Subtle dark visor dot on front of head aligned with character's true forward vector
    const fwdRad = ((-clip.autoYawDeg - yawOffsetDeg) * Math.PI) / 180
    const visorDist = clip.refHeight * 0.068
    const visor3d: Vec3 = [
      headCenter3d[0] + Math.sin(fwdRad) * visorDist,
      headCenter3d[1],
      headCenter3d[2] + Math.cos(fwdRad) * visorDist,
    ]
    const vc = projectPt(visor3d)
    if (vc.depth >= hc.depth - 0.01) {
      commands.push({
        kind: 'circle',
        cx: vc.x,
        cy: vc.y,
        radius: Math.max(2.5, headR * 0.24),
        depth: vc.depth + 0.03,
        color: '#1E293B',
        outline: '#1E293B',
        role: 'head',
      })
    }
  }

  // Painter's algorithm: draw farthest depth first, closest depth on top!
  commands.sort((u, v) => u.depth - v.depth)

  return {
    commands,
    groundY,
    centerX,
    shadowRadiusX: Math.max(16, scalePx * clip.refHeight * 0.16),
    shadowRadiusY: Math.max(5, scalePx * clip.refHeight * 0.048),
  }
}
