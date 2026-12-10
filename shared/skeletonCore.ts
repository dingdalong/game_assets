/**
 * Zero-dependency 3D skeletal animation core shared by both Browser preview & Node MP4 renderer.
 * Supports:
 * - Standard binary glTF 2.0 (`.glb`) and embedded-buffer `.gltf` skeletal animations
 * - Standard BioVision Hierarchy (`.bvh`) motion capture files
 * - Automatic in-place root-motion locking (preserves vertical bounce & tilt while centering X/Z)
 * - Automatic standing-height normalization & ground-plane alignment
 * - Exact 8-compass-direction × 3-game-perspective 3D projection into depth-sorted capsule draw commands
 */

import type { Direction8, MotionRenderStyle, PerspectiveMode } from './types.js'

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
  /** Normalized standing reference height (in world units, excluding container roots & jump flight) */
  refHeight: number
  /** Reference foot ground Y across standing/ground contact frames (in world units) */
  refGroundY: number
  /** Highest vertical apex reached anywhere in the clip including head crown allowance (in world units) */
  maxApexY: number
  /** Reference horizontal root position at frame 0 */
  refRootX: number
  refRootZ: number
  /** Detected facing yaw correction (degrees) so default forward aligns to +Z (South) */
  autoYawDeg: number
  /** Head bone local forward & up unit vectors calibrated from bind pose for universal rig gaze tracking */
  bindHeadLocalFwd: Vec3
  bindHeadLocalUp: Vec3
}

export interface ParsedSkeletonFile {
  format: 'glb' | 'bvh'
  clips: SkeletonClip[]
}

export type PuppetDrawCommand =
  | {
      /** 3D tapered cylindrical limb (Clay Mannequin) or flat elliptical OpenPose bone stick */
      kind: 'limb'
      x1: number
      y1: number
      r1: number
      x2: number
      y2: number
      r2: number
      depth: number
      color: string
      highlightColor?: string
      shadeColor?: string
      outline: string
      alpha?: number
      role: LimbRole
    }
  | {
      /** 3D lit sphere/ovoid (head, joints, hands) or crisp OpenPose keypoint dot */
      kind: 'sphere'
      cx: number
      cy: number
      rx: number
      ry: number
      rotRad?: number
      depth: number
      color: string
      highlightColor?: string
      shadeColor?: string
      outline: string
      alpha?: number
      role: LimbRole
    }
  | {
      /** 3D depth-sorted shaded polygon facet (chest prism, pelvis block, face visor) */
      kind: 'poly'
      points: Array<[number, number]>
      depth: number
      color: string
      outline: string
      alpha?: number
      role: LimbRole
    }

export interface ProjectedPuppetFrame {
  style: MotionRenderStyle
  backgroundTop: string
  backgroundBottom: string
  commands: PuppetDrawCommand[]
  groundY: number
  centerX: number
  shadowRadiusX: number
  shadowRadiusY: number
  shadowOpacity: number
  airHeightNorm: number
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

function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function vec3Scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}

function vec3Dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function vec3Cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function vec3Norm(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / len, a[1] / len, a[2] / len]
}

function mat4Dir(m: Float32Array, v: Vec3): Vec3 {
  const x = m[0] * v[0] + m[4] * v[1] + m[8] * v[2]
  const y = m[1] * v[0] + m[5] * v[1] + m[9] * v[2]
  const z = m[2] * v[0] + m[6] * v[1] + m[10] * v[2]
  return vec3Norm([x, y, z])
}

/** Transform world direction vector into node local space via transpose of orthonormalized upper 3x3 */
function mat4DirInverse(m: Float32Array, v: Vec3): Vec3 {
  const c0 = vec3Norm([m[0], m[1], m[2]])
  const c1 = vec3Norm([m[4], m[5], m[6]])
  const c2 = vec3Norm([m[8], m[9], m[10]])
  return vec3Norm([vec3Dot(c0, v), vec3Dot(c1, v), vec3Dot(c2, v)])
}

/**
 * Compute clip-wide reference standing height, ground baseline, maximum airborne apex,
 * root offset, automatic facing yaw, and rig-independent bind head basis.
 */
function finalizeSkeletonClip(clip: SkeletonClip): SkeletonClip {
  const isContainerRoot = (name: string) => /^(rig|armature|root|scene)$/i.test(name.trim())
  const activeNodes = clip.nodes.filter(
    (n) => !n.isFingerOrLeaf && !isContainerRoot(n.name) && (n.parent >= 0 || n.children.length > 0)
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

  const bindPose = evaluateWorldPose(clip, null)
  const bindPts = bindPose.positions
  const bindSpan = measureSpan(bindPts)
  const pos0 = evaluateWorldJoints(clip, 0)
  const span0 = measureSpan(pos0)

  // Sample across clip so crouching-start actions use full standing scale AND airborne jumps record true maxApexY
  let maxSpan = Math.max(bindSpan.span, span0.span)
  let minGround = span0.minY
  let maxApexRaw = Math.max(bindSpan.maxY, span0.maxY)
  const probeSteps = 12
  for (let k = 1; k <= probeSteps; k++) {
    const pts = evaluateWorldJoints(clip, (clip.durationSec * k) / probeSteps)
    const sp = measureSpan(pts)
    if (sp.span > maxSpan) maxSpan = sp.span
    if (sp.minY < minGround) minGround = sp.minY
    if (sp.maxY > maxApexRaw) maxApexRaw = sp.maxY
  }

  // Head bone usually sits near skull base, so add ~12% head crown allowance
  clip.refHeight = maxSpan * 1.12
  clip.refGroundY = Math.min(span0.minY, minGround)
  clip.maxApexY = Math.max(clip.refGroundY + clip.refHeight, maxApexRaw + maxSpan * 0.12)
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

  // Calibrate head local forward/up axes in bind pose so head gaze tracks smoothly on ANY rig (.glb/.bvh)
  const bindFwdRad = (-clip.autoYawDeg * Math.PI) / 180
  const bindWorldFwd: Vec3 = [Math.sin(bindFwdRad), 0, Math.cos(bindFwdRad)]
  const bindWorldUp: Vec3 = [0, 1, 0]
  if (clip.headNodeIndex >= 0 && bindPose.worldMats[clip.headNodeIndex]) {
    clip.bindHeadLocalFwd = mat4DirInverse(bindPose.worldMats[clip.headNodeIndex], bindWorldFwd)
    clip.bindHeadLocalUp = mat4DirInverse(bindPose.worldMats[clip.headNodeIndex], bindWorldUp)
  } else {
    clip.bindHeadLocalFwd = bindWorldFwd
    clip.bindHeadLocalUp = bindWorldUp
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
      maxApexY: 1.7,
      refRootX: 0,
      refRootZ: 0,
      autoYawDeg: 0,
      bindHeadLocalFwd: [0, 0, 1],
      bindHeadLocalUp: [0, 1, 0],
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
    maxApexY: 1.7,
    refRootX: 0,
    refRootZ: 0,
    autoYawDeg: 0,
    bindHeadLocalFwd: [0, 0, 1],
    bindHeadLocalUp: [0, 1, 0],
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
// 3. 8-Compass × 3-Perspective 3D Projection -> Clay Mannequin & OpenPose-18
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

export interface ProjectPuppetOptions {
  width: number
  height: number
  direction: Direction8
  perspective?: PerspectiveMode
  style?: MotionRenderStyle
  yawOffsetDeg?: number
  lockRootXZ?: boolean
  /** Fraction of canvas height occupied by standing character (default 0.66) */
  heightFill?: number
}

interface HumanoidRigMap {
  hips: number
  waist: number
  chest: number
  neck: number
  head: number
  lShoulder: number
  lUpperArm: number
  lForearm: number
  lHand: number
  rShoulder: number
  rUpperArm: number
  rForearm: number
  rHand: number
  lThigh: number
  lShin: number
  lFoot: number
  lToe: number
  rThigh: number
  rShin: number
  rFoot: number
  rToe: number
}

function findNodeIdx(
  nodes: SkeletonNode[],
  predicate: (n: SkeletonNode, lower: string) => boolean
): number {
  for (const n of nodes) {
    if (n.isFingerOrLeaf) continue
    if (predicate(n, n.name.toLowerCase())) return n.index
  }
  return -1
}

function resolveHumanoidRig(clip: SkeletonClip): HumanoidRigMap {
  const nodes = clip.nodes
  const hips = clip.hipsNodeIndex
  const head = clip.headNodeIndex
  const neck = findNodeIdx(nodes, (_, l) => /neck/.test(l))
  const chest =
    findNodeIdx(nodes, (_, l) => /(spine\.003|spine_03|spine2|upperchest|chest)/.test(l)) >= 0
      ? findNodeIdx(nodes, (_, l) => /(spine\.003|spine_03|spine2|upperchest|chest)/.test(l))
      : findNodeIdx(nodes, (_, l) => /(spine\.002|spine_02|spine1)/.test(l))
  const waist =
    findNodeIdx(nodes, (_, l) => /(spine\.001|spine_01|spine0|waist|abdomen)/.test(l)) >= 0
      ? findNodeIdx(nodes, (_, l) => /(spine\.001|spine_01|spine0|waist|abdomen)/.test(l))
      : findNodeIdx(nodes, (_, l) => /^spine$/.test(l))

  const pickArm = (side: 'left_arm' | 'right_arm') => {
    const shoulder = findNodeIdx(
      nodes,
      (n, l) => n.role === side && /(shoulder|clavicle|collar)/.test(l)
    )
    const upper = findNodeIdx(
      nodes,
      (n, l) =>
        n.role === side &&
        (/(upper_?arm|uparm)/.test(l) ||
          (/arm/.test(l) && !/(forearm|lower|shoulder|clavicle|hand|wrist)/.test(l)))
    )
    const forearm = findNodeIdx(
      nodes,
      (n, l) => n.role === side && /(forearm|lower_?arm|lowarm|elbow)/.test(l)
    )
    const hand = findNodeIdx(nodes, (n, l) => n.role === side && /(hand|wrist)/.test(l))
    return {
      shoulder: shoulder >= 0 ? shoulder : upper,
      upper: upper >= 0 ? upper : shoulder,
      forearm,
      hand,
    }
  }

  const pickLeg = (side: 'left_leg' | 'right_leg') => {
    const thigh = findNodeIdx(
      nodes,
      (n, l) => n.role === side && /(thigh|up_?leg|upper_?leg)/.test(l)
    )
    const shin = findNodeIdx(
      nodes,
      (n, l) =>
        n.role === side &&
        (/(shin|calf|low_?leg|lower_?leg|knee)/.test(l) ||
          (/leg/.test(l) && !/(up|upper|thigh|foot|toe|ankle)/.test(l)))
    )
    const foot = findNodeIdx(nodes, (n, l) => n.role === side && /(foot|ankle)/.test(l))
    const toe = findNodeIdx(nodes, (n, l) => n.role === side && /(toe|ball)/.test(l))
    return { thigh, shin, foot, toe }
  }

  const la = pickArm('left_arm')
  const ra = pickArm('right_arm')
  const ll = pickLeg('left_leg')
  const rl = pickLeg('right_leg')

  return {
    hips,
    waist: waist >= 0 ? waist : hips,
    chest: chest >= 0 ? chest : neck >= 0 ? neck : hips,
    neck: neck >= 0 ? neck : chest >= 0 ? chest : head,
    head,
    lShoulder: la.shoulder,
    lUpperArm: la.upper,
    lForearm: la.forearm,
    lHand: la.hand,
    rShoulder: ra.shoulder,
    rUpperArm: ra.upper,
    rForearm: ra.forearm,
    rHand: ra.hand,
    lThigh: ll.thigh,
    lShin: ll.shin,
    lFoot: ll.foot,
    lToe: ll.toe,
    rThigh: rl.thigh,
    rShin: rl.shin,
    rFoot: rl.foot,
    rToe: rl.toe,
  }
}

function rgbToHexStr(r: number, g: number, b: number): string {
  const cl = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  return `#${cl(r).toString(16).padStart(2, '0')}${cl(g).toString(16).padStart(2, '0')}${cl(b).toString(16).padStart(2, '0')}`
}

/** Studio 3-point Lambert + hemisphere lighting shader for neutral matte clay facets */
const STUDIO_KEY_LIGHT: Vec3 = vec3Norm([-0.36, 0.34, 0.87])
const STUDIO_RIM_LIGHT: Vec3 = vec3Norm([0.55, 0.25, -0.35])

function shadeClayFacet(normalCam: Vec3, baseRgb: [number, number, number]): string {
  const n = vec3Norm(normalCam)
  const key = Math.max(0, vec3Dot(n, STUDIO_KEY_LIGHT))
  const rim = Math.max(0, vec3Dot(n, STUDIO_RIM_LIGHT)) * 0.14
  const hemi = 0.5 + 0.1 * n[1]
  const lum = Math.min(1.16, hemi + key * 0.52 + rim)
  return rgbToHexStr(baseRgb[0] * lum, baseRgb[1] * lum, baseRgb[2] * lum)
}

/** Official OpenPose COCO-18 limb connectivity & standard RGB color palette */
const OPENPOSE_18_LIMBS: ReadonlyArray<{ a: number; b: number; color: string; role: LimbRole }> = [
  { a: 1, b: 2, color: '#FF0000', role: 'right_arm' },
  { a: 1, b: 5, color: '#FF5500', role: 'left_arm' },
  { a: 2, b: 3, color: '#FFAA00', role: 'right_arm' },
  { a: 3, b: 4, color: '#FFFF00', role: 'right_arm' },
  { a: 5, b: 6, color: '#AAFF00', role: 'left_arm' },
  { a: 6, b: 7, color: '#55FF00', role: 'left_arm' },
  { a: 1, b: 8, color: '#00FF00', role: 'torso' },
  { a: 8, b: 9, color: '#00FF55', role: 'right_leg' },
  { a: 9, b: 10, color: '#00FFAA', role: 'right_leg' },
  { a: 1, b: 11, color: '#00FFFF', role: 'torso' },
  { a: 11, b: 12, color: '#00AAFF', role: 'left_leg' },
  { a: 12, b: 13, color: '#0055FF', role: 'left_leg' },
  { a: 1, b: 0, color: '#0000FF', role: 'head' },
  { a: 0, b: 14, color: '#5500FF', role: 'head' },
  { a: 14, b: 16, color: '#AA00FF', role: 'head' },
  { a: 0, b: 15, color: '#FF00FF', role: 'head' },
  { a: 15, b: 17, color: '#FF00AA', role: 'head' },
]

const OPENPOSE_18_KP_COLORS: readonly string[] = [
  '#FF0000',
  '#FF5500',
  '#FFAA00',
  '#FFFF00',
  '#AAFF00',
  '#55FF00',
  '#00FF00',
  '#00FF55',
  '#00FFAA',
  '#00FFFF',
  '#00AAFF',
  '#0055FF',
  '#0000FF',
  '#5500FF',
  '#AA00FF',
  '#FF00FF',
  '#FF00AA',
  '#FF0055',
]

/**
 * Project one timestamp of a 3D `SkeletonClip` into industry-standard OpenPose COCO-18 (`openpose`,
 * default for Gemini Omni with zero surface-texture bleed) or 3D Shaded Clay Mannequin (`clay_mannequin`)
 * draw commands, automatically preserving full airborne headroom for jumping actions.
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
    style = 'openpose',
    yawOffsetDeg = 0,
    lockRootXZ = true,
    heightFill = 0.66,
  } = options

  const pose = evaluateWorldPose(clip, timeSec)
  const world = pose.positions
  const worldMats = pose.worldMats
  const rig = resolveHumanoidRig(clip)

  const hipsCur =
    world[clip.hipsNodeIndex] || [clip.refRootX, clip.refGroundY + clip.refHeight * 0.5, clip.refRootZ]
  const rootShiftX = lockRootXZ ? hipsCur[0] : clip.refRootX
  const rootShiftZ = lockRootXZ ? hipsCur[2] : clip.refRootZ

  // Measure live foot elevation above ground so shadow dynamically shrinks when jumping
  const footCandidates = [rig.lFoot, rig.rFoot, rig.lToe, rig.rToe].filter((i) => i >= 0)
  let curMinFootY = clip.refGroundY
  if (footCandidates.length > 0) {
    curMinFootY = Math.min(...footCandidates.map((i) => world[i][1]))
  }
  const airHeightNorm = Math.max(0, (curMinFootY - clip.refGroundY) / Math.max(0.05, clip.refHeight))

  // Auto-adapt headroom & ground baseline when a clip jumps significantly above standing height
  const apexSpan = Math.max(clip.refHeight, (clip.maxApexY ?? clip.refGroundY + clip.refHeight) - clip.refGroundY)
  const apexRatio = apexSpan / Math.max(0.05, clip.refHeight)
  const groundRatio = apexRatio > 1.1 ? 0.88 : 0.84
  const effectiveFill =
    apexRatio > 1.08 ? Math.min(heightFill, ((groundRatio - 0.08) / apexRatio)) : heightFill

  const yawRad = ((DIRECTION_YAW_DEG[direction] + clip.autoYawDeg + yawOffsetDeg) * Math.PI) / 180
  const pitchRad = (PERSPECTIVE_PITCH_DEG[perspective] * Math.PI) / 180
  const cosY = Math.cos(yawRad)
  const sinY = Math.sin(yawRad)
  const cosP = Math.cos(pitchRad)
  const sinP = Math.sin(pitchRad)

  const unitPx = height * effectiveFill
  const centerX = width * 0.5
  const groundY = height * groundRatio

  const worldDirToCam = (d: Vec3): Vec3 => {
    const rx = d[0] * cosY + d[2] * sinY
    const rz = -d[0] * sinY + d[2] * cosY
    const ry = d[1]
    const cy = ry * cosP - rz * sinP
    const cz = ry * sinP + rz * cosP
    return vec3Norm([rx, cy, cz])
  }

  const projectPt = (p: Vec3): { x: number; y: number; depth: number; cam: Vec3 } => {
    const nx = (p[0] - rootShiftX) / clip.refHeight
    const ny = (p[1] - clip.refGroundY) / clip.refHeight
    const nz = (p[2] - rootShiftZ) / clip.refHeight

    const rx = nx * cosY + nz * sinY
    const rz = -nx * sinY + nz * cosY
    const ry = ny

    const cy = ry * cosP - rz * sinP
    const cz = ry * sinP + rz * cosP // larger cz = closer to camera
    const perspFactor = 1 / (1 - Math.max(-0.35, Math.min(0.35, cz * 0.14)))
    return {
      x: centerX + rx * unitPx * perspFactor,
      y: groundY - cy * unitPx * perspFactor,
      depth: cz,
      cam: [rx, cy, cz],
    }
  }

  // Head 3D basis (calibrated from bind pose so it tracks head turns/nods accurately on ANY rig)
  const defaultFwdRad = ((-clip.autoYawDeg - yawOffsetDeg) * Math.PI) / 180
  let headFwdWorld: Vec3 = [Math.sin(defaultFwdRad), 0, Math.cos(defaultFwdRad)]
  let headUpWorld: Vec3 = [0, 1, 0]
  if (rig.head >= 0 && worldMats[rig.head]) {
    headFwdWorld = mat4Dir(worldMats[rig.head], clip.bindHeadLocalFwd || headFwdWorld)
    headUpWorld = mat4Dir(worldMats[rig.head], clip.bindHeadLocalUp || headUpWorld)
  }
  const headRightWorld = vec3Norm(vec3Cross(headUpWorld, headFwdWorld))
  const headBase3d = rig.head >= 0 ? world[rig.head] : vec3Add(hipsCur, [0, clip.refHeight * 0.42, 0])
  const headCenter3d = vec3Add(headBase3d, vec3Scale(headUpWorld, clip.refHeight * 0.056))

  const commands: PuppetDrawCommand[] = []
  const shadowScale = Math.max(0.42, 1 - airHeightNorm * 0.65)
  const shadowRadiusX = Math.max(14, unitPx * 0.17 * shadowScale)
  const shadowRadiusY = Math.max(4.5, unitPx * 0.05 * shadowScale)
  const shadowOpacity = style === 'openpose' ? 0 : Math.max(0.11, 0.40 - airHeightNorm * 0.5)

  // --- Mode B: Industry-Standard OpenPose COCO-18 Skeleton on Pure Black ---
  if (style === 'openpose') {
    const getPt = (idx: number): Vec3 | null => (idx >= 0 && world[idx] ? world[idx] : null)
    const lSh = getPt(rig.lUpperArm) || getPt(rig.lShoulder)
    const rSh = getPt(rig.rUpperArm) || getPt(rig.rShoulder)
    const neckPos =
      lSh && rSh
        ? vec3Scale(vec3Add(lSh, rSh), 0.5)
        : getPt(rig.neck) || getPt(rig.chest) || vec3Add(headBase3d, [0, -clip.refHeight * 0.04, 0])

    const rh = clip.refHeight
    const nosePos = vec3Add(
      vec3Add(headCenter3d, vec3Scale(headFwdWorld, rh * 0.056)),
      vec3Scale(headUpWorld, rh * 0.002)
    )
    const rEyePos = vec3Add(
      vec3Add(vec3Add(headCenter3d, vec3Scale(headFwdWorld, rh * 0.048)), vec3Scale(headUpWorld, rh * 0.018)),
      vec3Scale(headRightWorld, -rh * 0.022)
    )
    const lEyePos = vec3Add(
      vec3Add(vec3Add(headCenter3d, vec3Scale(headFwdWorld, rh * 0.048)), vec3Scale(headUpWorld, rh * 0.018)),
      vec3Scale(headRightWorld, rh * 0.022)
    )
    const rEarPos = vec3Add(
      vec3Add(headCenter3d, vec3Scale(headUpWorld, rh * 0.008)),
      vec3Scale(headRightWorld, -rh * 0.052)
    )
    const lEarPos = vec3Add(
      vec3Add(headCenter3d, vec3Scale(headUpWorld, rh * 0.008)),
      vec3Scale(headRightWorld, rh * 0.052)
    )

    const kps3d: Array<Vec3 | null> = [
      nosePos, // 0 Nose
      neckPos, // 1 Neck
      rSh, // 2 RShoulder
      getPt(rig.rForearm), // 3 RElbow
      getPt(rig.rHand), // 4 RWrist
      lSh, // 5 LShoulder
      getPt(rig.lForearm), // 6 LElbow
      getPt(rig.lHand), // 7 LWrist
      getPt(rig.rThigh), // 8 RHip
      getPt(rig.rShin), // 9 RKnee
      getPt(rig.rFoot), // 10 RAnkle
      getPt(rig.lThigh), // 11 LHip
      getPt(rig.lShin), // 12 LKnee
      getPt(rig.lFoot), // 13 LAnkle
      rEyePos, // 14 REye
      lEyePos, // 15 LEye
      rEarPos, // 16 REar
      lEarPos, // 17 LEar
    ]
    const kps2d = kps3d.map((p) => (p ? projectPt(p) : null))
    const stickR = Math.max(2.6, unitPx * 0.018)
    const dotR = Math.max(3.0, unitPx * 0.02)

    for (const limb of OPENPOSE_18_LIMBS) {
      const pA = kps2d[limb.a]
      const pB = kps2d[limb.b]
      if (!pA || !pB) continue
      const isFace = limb.a === 0 || limb.b >= 14
      const r = isFace ? stickR * 0.65 : stickR
      commands.push({
        kind: 'limb',
        x1: pA.x,
        y1: pA.y,
        r1: r,
        x2: pB.x,
        y2: pB.y,
        r2: r,
        depth: (pA.depth + pB.depth) * 0.5,
        color: limb.color,
        outline: limb.color,
        alpha: 0.7,
        role: limb.role,
      })
    }

    for (let idx = 0; idx < kps2d.length; idx++) {
      const kp = kps2d[idx]
      if (!kp) continue
      const r = idx >= 14 || idx === 0 ? dotR * 0.72 : dotR
      const role: LimbRole =
        idx === 0 || idx >= 14
          ? 'head'
          : idx >= 2 && idx <= 4
            ? 'right_arm'
            : idx >= 5 && idx <= 7
              ? 'left_arm'
              : idx >= 8 && idx <= 10
                ? 'right_leg'
                : idx >= 11 && idx <= 13
                  ? 'left_leg'
                  : 'torso'
      commands.push({
        kind: 'sphere',
        cx: kp.x,
        cy: kp.y,
        rx: r,
        ry: r,
        depth: kp.depth + 0.05,
        color: OPENPOSE_18_KP_COLORS[idx],
        outline: OPENPOSE_18_KP_COLORS[idx],
        alpha: 1,
        role,
      })
    }

    commands.sort((u, v) => u.depth - v.depth)
    return {
      style: 'openpose',
      backgroundTop: '#000000',
      backgroundBottom: '#000000',
      commands,
      groundY,
      centerX,
      shadowRadiusX,
      shadowRadiusY,
      shadowOpacity: 0,
      airHeightNorm,
    }
  }

  // --- Mode A: Industry-Standard 3D Studio Clay Mannequin (Mixamo X-Bot Style) ---
  const CLAY_BASE: [number, number, number] = [206, 214, 224]
  const CLAY_HI = '#EEF2F7'
  const CLAY_MID = '#C2CCD9'
  const CLAY_SHADE = '#7C8BA1'
  const CLAY_OUTLINE = '#475569'
  const JOINT_HI = '#94A3B8'
  const JOINT_MID = '#5B697D'
  const JOINT_SHADE = '#334155'
  const JOINT_OUTLINE = '#1E293B'

  const pushBoxPrism = (
    topPts: [Vec3, Vec3, Vec3, Vec3], // FL, FR, BR, BL
    botPts: [Vec3, Vec3, Vec3, Vec3],
    baseRgb: [number, number, number],
    role: LimbRole
  ) => {
    const tProj = topPts.map(projectPt)
    const bProj = botPts.map(projectPt)
    const faces: Array<{ verts3d: [Vec3, Vec3, Vec3, Vec3]; verts2d: Array<{ x: number; y: number; depth: number }> }> = [
      // Front
      { verts3d: [topPts[0], topPts[1], botPts[1], botPts[0]], verts2d: [tProj[0], tProj[1], bProj[1], bProj[0]] },
      // Back
      { verts3d: [topPts[2], topPts[3], botPts[3], botPts[2]], verts2d: [tProj[2], tProj[3], bProj[3], bProj[2]] },
      // Left
      { verts3d: [topPts[3], topPts[0], botPts[0], botPts[3]], verts2d: [tProj[3], tProj[0], bProj[0], bProj[3]] },
      // Right
      { verts3d: [topPts[1], topPts[2], botPts[2], botPts[1]], verts2d: [tProj[1], tProj[2], bProj[2], bProj[1]] },
      // Top cap
      { verts3d: [topPts[3], topPts[2], topPts[1], topPts[0]], verts2d: [tProj[3], tProj[2], tProj[1], tProj[0]] },
    ]
    for (const f of faces) {
      const e1 = vec3Sub(f.verts3d[1], f.verts3d[0])
      const e2 = vec3Sub(f.verts3d[3], f.verts3d[0])
      // Exact right-hand outward normal in world space -> camera space
      const nWorld = vec3Norm(vec3Cross(e1, e2))
      const nCam = worldDirToCam(nWorld)
      if (nCam[2] < -0.15) continue // backface cull hidden rear facets cleanly
      const avgDepth = (f.verts2d[0].depth + f.verts2d[1].depth + f.verts2d[2].depth + f.verts2d[3].depth) * 0.25
      commands.push({
        kind: 'poly',
        points: f.verts2d.map((p) => [p.x, p.y]),
        depth: avgDepth,
        color: shadeClayFacet(nCam, baseRgb),
        outline: CLAY_OUTLINE,
        role,
      })
    }
  }

  // 1. Sculpted 3D Trapezoidal Ribcage & Pelvis Blocks (clear torso twist & chest/back facing!)
  const hasTorsoLandmarks =
    rig.lUpperArm >= 0 && rig.rUpperArm >= 0 && rig.lThigh >= 0 && rig.rThigh >= 0 && rig.hips >= 0
  if (hasTorsoLandmarks) {
    const shL = world[rig.lUpperArm]
    const shR = world[rig.rUpperArm]
    const hipL = world[rig.lThigh]
    const hipR = world[rig.rThigh]
    const shMid = vec3Scale(vec3Add(shL, shR), 0.5)
    const hipMid = vec3Scale(vec3Add(hipL, hipR), 0.5)
    const waistPos = rig.waist >= 0 && rig.waist !== rig.hips ? world[rig.waist] : vec3Scale(vec3Add(shMid, hipMid), 0.5)

    const torsoUp = vec3Norm(vec3Sub(shMid, hipMid))
    const shLeftDir = vec3Norm(vec3Sub(shL, shR))
    // Right-hand rule: character's left (+X) × up (+Y) = true forward (+Z)!
    const torsoFwd = vec3Norm(vec3Cross(shLeftDir, torsoUp))
    const shHalfW = Math.max(clip.refHeight * 0.085, Math.hypot(...vec3Sub(shL, shR)) * 0.44)
    const waistHalfW = shHalfW * 0.68
    const hipHalfW = Math.max(clip.refHeight * 0.068, Math.hypot(...vec3Sub(hipL, hipR)) * 0.66)
    const chestDepth = clip.refHeight * 0.068
    const waistDepth = clip.refHeight * 0.054
    const pelvisDepth = clip.refHeight * 0.062

    const quadRing = (center: Vec3, halfW: number, halfD: number): [Vec3, Vec3, Vec3, Vec3] => [
      vec3Add(vec3Add(center, vec3Scale(shLeftDir, halfW)), vec3Scale(torsoFwd, halfD)), // FL
      vec3Add(vec3Add(center, vec3Scale(shLeftDir, -halfW)), vec3Scale(torsoFwd, halfD)), // FR
      vec3Add(vec3Add(center, vec3Scale(shLeftDir, -halfW)), vec3Scale(torsoFwd, -halfD)), // BR
      vec3Add(vec3Add(center, vec3Scale(shLeftDir, halfW)), vec3Scale(torsoFwd, -halfD)), // BL
    ]

    const chestTopCenter = vec3Add(shMid, vec3Scale(torsoUp, clip.refHeight * 0.018))
    const chestTop = quadRing(chestTopCenter, shHalfW, chestDepth)
    const chestBot = quadRing(waistPos, waistHalfW, waistDepth)
    pushBoxPrism(chestTop, chestBot, CLAY_BASE, 'torso')

    // Subtle front chest sternum marker (strictly on front face -> unmistakable front vs back!)
    const chestFwdCam = worldDirToCam(torsoFwd)
    if (chestFwdCam[2] > 0.05) {
      const mTopL = vec3Add(vec3Add(chestTopCenter, vec3Scale(shLeftDir, shHalfW * 0.24)), vec3Scale(torsoFwd, chestDepth + 0.008))
      const mTopR = vec3Add(vec3Add(chestTopCenter, vec3Scale(shLeftDir, -shHalfW * 0.24)), vec3Scale(torsoFwd, chestDepth + 0.008))
      const mBot = vec3Add(
        vec3Scale(vec3Add(chestTopCenter, waistPos), 0.5),
        vec3Scale(torsoFwd, (chestDepth + waistDepth) * 0.5 + 0.008)
      )
      const p1 = projectPt(mTopL)
      const p2 = projectPt(mTopR)
      const p3 = projectPt(mBot)
      commands.push({
        kind: 'poly',
        points: [[p1.x, p1.y], [p2.x, p2.y], [p3.x, p3.y]],
        depth: (p1.depth + p2.depth + p3.depth) / 3 + 0.012,
        color: shadeClayFacet(chestFwdCam, [132, 146, 164]),
        outline: '#64748B',
        role: 'torso',
      })
    }

    // Sculpted Pelvis / Hip Block
    const pelvisBotCenter = vec3Add(hipMid, vec3Scale(torsoUp, -clip.refHeight * 0.045))
    const pelvisTop = quadRing(waistPos, waistHalfW * 0.96, waistDepth * 0.96)
    const pelvisBot = quadRing(pelvisBotCenter, hipHalfW, pelvisDepth)
    pushBoxPrism(pelvisTop, pelvisBot, [188, 198, 212], 'torso')
  }

  // 2. Tapered 3D Cylindrical Limbs + Neck + Oriented Wedge Feet
  const pushLimb = (
    idxA: number,
    idxB: number,
    r1Scale: number,
    r2Scale: number,
    role: LimbRole
  ) => {
    if (idxA < 0 || idxB < 0 || !world[idxA] || !world[idxB]) return
    const segLen = Math.hypot(...vec3Sub(world[idxB], world[idxA]))
    if (segLen < clip.refHeight * 0.015) return
    const a = projectPt(world[idxA])
    const b = projectPt(world[idxB])
    commands.push({
      kind: 'limb',
      x1: a.x,
      y1: a.y,
      r1: Math.max(2.6, r1Scale * unitPx),
      x2: b.x,
      y2: b.y,
      r2: Math.max(2.2, r2Scale * unitPx),
      depth: (a.depth + b.depth) * 0.5,
      color: CLAY_MID,
      highlightColor: CLAY_HI,
      shadeColor: CLAY_SHADE,
      outline: CLAY_OUTLINE,
      role,
    })
  }

  const pushJoint = (idx: number, rScale: number, role: LimbRole, isClayPart = false) => {
    if (idx < 0 || !world[idx]) return
    const p = projectPt(world[idx])
    const r = Math.max(2.8, rScale * unitPx)
    commands.push({
      kind: 'sphere',
      cx: p.x,
      cy: p.y,
      rx: r,
      ry: r,
      depth: p.depth + 0.008,
      color: isClayPart ? CLAY_MID : JOINT_MID,
      highlightColor: isClayPart ? CLAY_HI : JOINT_HI,
      shadeColor: isClayPart ? CLAY_SHADE : JOINT_SHADE,
      outline: isClayPart ? CLAY_OUTLINE : JOINT_OUTLINE,
      role,
    })
  }

  if (hasTorsoLandmarks) {
    // Neck cylinder
    pushLimb(rig.chest, rig.head, 0.032, 0.028, 'head')

    // Left Arm (Shoulder sphere -> Upper Arm -> Elbow sphere -> Forearm -> Hand)
    pushJoint(rig.lUpperArm, 0.036, 'left_arm')
    pushLimb(rig.lUpperArm, rig.lForearm, 0.031, 0.025, 'left_arm')
    pushJoint(rig.lForearm, 0.026, 'left_arm')
    pushLimb(rig.lForearm, rig.lHand, 0.025, 0.018, 'left_arm')
    pushJoint(rig.lHand, 0.026, 'left_arm', true)

    // Right Arm
    pushJoint(rig.rUpperArm, 0.036, 'right_arm')
    pushLimb(rig.rUpperArm, rig.rForearm, 0.031, 0.025, 'right_arm')
    pushJoint(rig.rForearm, 0.026, 'right_arm')
    pushLimb(rig.rForearm, rig.rHand, 0.025, 0.018, 'right_arm')
    pushJoint(rig.rHand, 0.026, 'right_arm', true)

    // Left Leg (Hip sphere -> Thigh -> Knee sphere -> Shin -> Ankle sphere -> Oriented Foot Wedge)
    pushJoint(rig.lThigh, 0.041, 'left_leg')
    pushLimb(rig.lThigh, rig.lShin, 0.043, 0.032, 'left_leg')
    pushJoint(rig.lShin, 0.032, 'left_leg')
    pushLimb(rig.lShin, rig.lFoot, 0.031, 0.021, 'left_leg')
    pushJoint(rig.lFoot, 0.022, 'left_leg')
    if (rig.lToe >= 0) {
      pushLimb(rig.lFoot, rig.lToe, 0.024, 0.016, 'left_leg')
    }

    // Right Leg
    pushJoint(rig.rThigh, 0.041, 'right_leg')
    pushLimb(rig.rThigh, rig.rShin, 0.043, 0.032, 'right_leg')
    pushJoint(rig.rShin, 0.032, 'right_leg')
    pushLimb(rig.rShin, rig.rFoot, 0.031, 0.021, 'right_leg')
    pushJoint(rig.rFoot, 0.022, 'right_leg')
    if (rig.rToe >= 0) {
      pushLimb(rig.rFoot, rig.rToe, 0.024, 0.016, 'right_leg')
    }
  } else {
    // Generic fallback for non-standard uploaded rigs (e.g. minimal BVH)
    for (const node of clip.nodes) {
      if (node.isFingerOrLeaf || node.parent < 0) continue
      const parentNode = clip.nodes[node.parent]
      if (!parentNode || parentNode.isFingerOrLeaf) continue
      if (node.index === clip.hipsNodeIndex) continue
      if (/^(rig|armature|root|scene)$/i.test(parentNode.name)) continue
      pushLimb(parentNode.index, node.index, 0.034, 0.026, node.role)
      pushJoint(node.index, 0.026, node.role)
    }
  }

  // 3. Sculpted 3D Head Ovoid + Directional Brow/Visor Faceplate (rotates with real 3D head pose)
  const hc = projectPt(headCenter3d)
  const headRx = Math.max(7.5, 0.068 * unitPx)
  const headRy = headRx * 1.16
  commands.push({
    kind: 'sphere',
    cx: hc.x,
    cy: hc.y,
    rx: headRx,
    ry: headRy,
    depth: hc.depth + 0.02,
    color: CLAY_MID,
    highlightColor: CLAY_HI,
    shadeColor: CLAY_SHADE,
    outline: CLAY_OUTLINE,
    role: 'head',
  })

  // Sculpted dark matte visor bar + vertical nose ridge on front of head ovoid
  const headFwdCam = worldDirToCam(headFwdWorld)
  if (headFwdCam[2] > -0.15) {
    const rh = clip.refHeight
    const vCenter = vec3Add(
      vec3Add(headCenter3d, vec3Scale(headFwdWorld, rh * 0.072)),
      vec3Scale(headUpWorld, rh * 0.01)
    )
    const vSpan = rh * 0.044
    const vThick = rh * 0.015
    const vPts = [
      vec3Add(vec3Add(vCenter, vec3Scale(headRightWorld, vSpan)), vec3Scale(headUpWorld, vThick)),
      vec3Add(vec3Add(vCenter, vec3Scale(headRightWorld, -vSpan)), vec3Scale(headUpWorld, vThick)),
      vec3Add(vec3Add(vCenter, vec3Scale(headRightWorld, -vSpan)), vec3Scale(headUpWorld, -vThick)),
      vec3Add(vec3Add(vCenter, vec3Scale(headRightWorld, vSpan)), vec3Scale(headUpWorld, -vThick)),
    ].map(projectPt)
    commands.push({
      kind: 'poly',
      points: vPts.map((p) => [p.x, p.y]),
      depth: hc.depth + 0.055,
      color: shadeClayFacet(headFwdCam, [76, 90, 110]),
      outline: '#334155',
      role: 'head',
    })

    // Subtle nose/jaw centerline vertical bar
    const nTop = projectPt(vec3Add(vCenter, vec3Scale(headUpWorld, rh * 0.004)))
    const nBot = projectPt(vec3Add(vCenter, vec3Scale(headUpWorld, -rh * 0.048)))
    commands.push({
      kind: 'limb',
      x1: nTop.x,
      y1: nTop.y,
      r1: Math.max(1.5, unitPx * 0.0085),
      x2: nBot.x,
      y2: nBot.y,
      r2: Math.max(1.1, unitPx * 0.006),
      depth: hc.depth + 0.06,
      color: '#64748B',
      highlightColor: '#94A3B8',
      shadeColor: '#334155',
      outline: '#334155',
      role: 'head',
    })
  }

  // Painter's algorithm: farthest depth drawn first, closest depth on top!
  commands.sort((u, v) => u.depth - v.depth)

  return {
    style: 'clay_mannequin',
    backgroundTop: '#EDF1F7',
    backgroundBottom: '#D6DEE9',
    commands,
    groundY,
    centerX,
    shadowRadiusX,
    shadowRadiusY,
    shadowOpacity,
    airHeightNorm,
  }
}

/**
 * Automatically infer motion amplitude tier (`micro` / `moderate` / `dynamic`) for any
 * parsed `.glb`/`.bvh` skeleton clip by measuring max normalized limb displacement across the cycle.
 */
export function inferMotionAmplitudeTier(clip: SkeletonClip): 'micro' | 'moderate' | 'dynamic' {
  const sampleCount = 12
  const refH = Math.max(0.2, clip.refHeight || 1.7)
  const poses: Vec3[][] = []
  for (let s = 0; s < sampleCount; s++) {
    const t = (s / Math.max(1, sampleCount - 1)) * clip.durationSec
    const world = evaluateWorldJoints(clip, t)
    const root = world[clip.hipsNodeIndex] || [0, 0, 0]
    poses.push(world.map((p) => [p[0] - root[0], p[1] - root[1], p[2] - root[2]]))
  }
  let maxDispNorm = 0
  for (let n = 0; n < clip.nodes.length; n++) {
    if (clip.nodes[n].isFingerOrLeaf) continue
    const base = poses[0]?.[n]
    if (!base) continue
    for (let s = 1; s < poses.length; s++) {
      const cur = poses[s]?.[n]
      if (!cur) continue
      const d = Math.hypot(cur[0] - base[0], cur[1] - base[1], cur[2] - base[2]) / refH
      if (d > maxDispNorm) maxDispNorm = d
    }
  }
  if (maxDispNorm < 0.1) return 'micro'
  if (maxDispNorm < 0.34) return 'moderate'
  return 'dynamic'
}
