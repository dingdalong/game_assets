/**
 * Reproducible CC0 1.0 motion library importer.
 * Downloads Quaternius Universal Animation Library (standard uncompressed glTF 2.0, CC0 1.0)
 * and extracts curated standalone skeleton-only `.glb` files into `assets/motions/`,
 * generating `assets/motions/manifest.json`.
 *
 * Usage: npx tsx scripts/import_cc0_motions.ts
 */

import fs from 'node:fs'
import path from 'node:path'

const SOURCE_BASE_URL =
  'https://raw.githubusercontent.com/J-Ponzo/gltf-universal-animation-library/main/glTF'
const GLTF_URL = `${SOURCE_BASE_URL}/AnimationLibrary_Godot_Standard.gltf`
const BIN_URL = `${SOURCE_BASE_URL}/AnimationLibrary_Godot_Standard.bin`

interface BuiltinMotionSpec {
  id: string
  labelZh: string
  category: 'locomotion' | 'combat' | 'reaction'
  loopMode: 'loop' | 'oneshot_return' | 'oneshot_hold'
  recommendedFps: number
  clipName: string
  localFile: string
  description: string
  promptHint: string
}

const CURATED_MOTIONS: BuiltinMotionSpec[] = [
  {
    id: 'idle',
    labelZh: '待机',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 8,
    clipName: 'Idle_Loop',
    localFile: 'idle.glb',
    description: '自然站立呼吸、重心微幅起伏与手臂放松摆动',
    promptHint:
      'calm standing breathing idle loop in place with subtle chest rise, gentle hair/cape sway, and relaxed posture',
  },
  {
    id: 'walk',
    labelZh: '行走',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 10,
    clipName: 'Walk_Loop',
    localFile: 'walk.glb',
    description: '自然游戏行走步态，双腿交替迈步与摆臂',
    promptHint:
      'smooth natural steady walking cycle in place with clear left-right alternating leg strides and counter-swinging arms',
  },
  {
    id: 'run',
    labelZh: '跑步',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 14,
    clipName: 'Sprint_Loop',
    localFile: 'run.glb',
    description: '高能量前倾冲刺疾跑，大跨步与有力摆臂',
    promptHint:
      'energetic forward-leaning sprint running cycle in place with wide bounding strides, high knee drive, pumping elbows, and dramatic hair/cloak trail',
  },
  {
    id: 'attack',
    labelZh: '挥砍',
    category: 'combat',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Sword_Attack',
    localFile: 'attack.glb',
    description: '蓄力、向前挥砍斩击并收招回防的单次连贯动作',
    promptHint:
      'crisp melee weapon slash attack in place: brief wind-up, fast decisive forward strike swing with torso twist, and clean recovery back to standing stance',
  },
  {
    id: 'cast',
    labelZh: '施法',
    category: 'combat',
    loopMode: 'oneshot_return',
    recommendedFps: 10,
    clipName: 'Spell_Simple_Shoot',
    localFile: 'cast.glb',
    description: '抬手聚能、前推释放法术并恢复站姿',
    promptHint:
      'fantasy spellcasting gesture in place: raising hands/staff to channel energy, thrusting forward to release magic, and returning cleanly to standing stance (no background glow or particles bleeding into chroma backdrop)',
  },
  {
    id: 'roll',
    labelZh: '翻滚',
    category: 'locomotion',
    loopMode: 'oneshot_return',
    recommendedFps: 14,
    clipName: 'Roll',
    localFile: 'roll.glb',
    description: 'ARPG 经典低身前滚闪避并迅速起身',
    promptHint:
      'agile tactical dodge roll in place: crouching tuck, compact forward somersault tucking limbs tightly, and springing back cleanly onto both feet',
  },
  {
    id: 'hit',
    labelZh: '受击',
    category: 'reaction',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Hit_Chest',
    localFile: 'hit.glb',
    description: '胸口受击后仰硬直并稳住重心回正',
    promptHint:
      'sharp recoil hit-reaction in place: flinching backward from an impact with raised guard arms, absorbing knockback, and steadying back upright',
  },
  {
    id: 'death',
    labelZh: '倒地',
    category: 'reaction',
    loopMode: 'oneshot_hold',
    recommendedFps: 10,
    clipName: 'Death01',
    localFile: 'death.glb',
    description: '战败失衡跪倒并平躺定格（不循环起身）',
    promptHint:
      'dramatic defeat fall animation in place: staggering backward, buckling knees, collapsing cleanly onto the ground and staying motionless at the end',
  },
]

interface GltfNode {
  name?: string
  children?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
  mesh?: number
  skin?: number
}

interface GltfAccessor {
  bufferView: number
  byteOffset?: number
  componentType: number
  count: number
  type: string
  min?: number[]
  max?: number[]
}

interface GltfBufferView {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
}

interface GltfAnimation {
  name: string
  channels: Array<{ sampler: number; target: { node: number; path: string } }>
  samplers: Array<{ input: number; interpolation?: string; output: number }>
}

interface GltfRoot {
  asset: { version: string; generator?: string }
  scenes?: Array<{ name?: string; nodes?: number[] }>
  scene?: number
  nodes: GltfNode[]
  accessors: GltfAccessor[]
  bufferViews: GltfBufferView[]
  buffers: Array<{ byteLength: number; uri?: string }>
  animations: GltfAnimation[]
}

function componentByteSize(componentType: number): number {
  switch (componentType) {
    case 5120:
    case 5121:
      return 1
    case 5122:
    case 5123:
      return 2
    case 5125:
    case 5126:
      return 4
    default:
      throw new Error(`Unsupported glTF componentType: ${componentType}`)
  }
}

function typeComponentCount(type: string): number {
  switch (type) {
    case 'SCALAR':
      return 1
    case 'VEC2':
      return 2
    case 'VEC3':
      return 3
    case 'VEC4':
      return 4
    case 'MAT4':
      return 16
    default:
      throw new Error(`Unsupported glTF accessor type: ${type}`)
  }
}

/**
 * Repackage ONE animation clip + pure skeleton node hierarchy (no meshes/textures)
 * into a compact, 100% standard uncompressed glTF 2.0 `.glb` binary buffer.
 */
function buildSkeletonOnlyGlb(gltf: GltfRoot, bin: Buffer, anim: GltfAnimation): Buffer {
  // Strip mesh/skin references from nodes so the output is a pure skeleton-only animation GLB
  const cleanNodes: GltfNode[] = gltf.nodes.map((n) => {
    const out: GltfNode = {}
    if (n.name !== undefined) out.name = n.name
    if (n.children && n.children.length > 0) out.children = [...n.children]
    if (n.translation) out.translation = [...n.translation]
    if (n.rotation) out.rotation = [...n.rotation]
    if (n.scale) out.scale = [...n.scale]
    return out
  })

  // Gather only the accessors actually referenced by this animation
  const accessorRemap = new Map<number, number>()
  const outAccessors: GltfAccessor[] = []
  const outBufferViews: GltfBufferView[] = []
  const chunks: Buffer[] = []
  let binCursor = 0

  const copyAccessor = (oldIdx: number): number => {
    const existing = accessorRemap.get(oldIdx)
    if (existing !== undefined) return existing

    const acc = gltf.accessors[oldIdx]
    const bv = gltf.bufferViews[acc.bufferView]
    const elemSize = componentByteSize(acc.componentType) * typeComponentCount(acc.type)
    const stride = bv.byteStride || elemSize
    const srcStart = (bv.byteOffset || 0) + (acc.byteOffset || 0)
    const outBytes = Buffer.alloc(acc.count * elemSize)

    if (stride === elemSize) {
      bin.copy(outBytes, 0, srcStart, srcStart + acc.count * elemSize)
    } else {
      for (let i = 0; i < acc.count; i++) {
        bin.copy(outBytes, i * elemSize, srcStart + i * stride, srcStart + i * stride + elemSize)
      }
    }

    // 4-byte align inside BIN chunk per glTF 2.0 spec
    const pad = (4 - (binCursor % 4)) % 4
    if (pad > 0) {
      chunks.push(Buffer.alloc(pad))
      binCursor += pad
    }

    const newBvIdx = outBufferViews.length
    outBufferViews.push({
      buffer: 0,
      byteOffset: binCursor,
      byteLength: outBytes.length,
    })
    chunks.push(outBytes)
    binCursor += outBytes.length

    const newAccIdx = outAccessors.length
    const cleanAcc: GltfAccessor = {
      bufferView: newBvIdx,
      componentType: acc.componentType,
      count: acc.count,
      type: acc.type,
    }
    if (acc.min) cleanAcc.min = acc.min
    if (acc.max) cleanAcc.max = acc.max
    outAccessors.push(cleanAcc)
    accessorRemap.set(oldIdx, newAccIdx)
    return newAccIdx
  }

  const cleanSamplers = anim.samplers.map((s) => ({
    input: copyAccessor(s.input),
    interpolation: s.interpolation || 'LINEAR',
    output: copyAccessor(s.output),
  }))

  const cleanAnim: GltfAnimation = {
    name: anim.name,
    channels: anim.channels.map((c) => ({
      sampler: c.sampler,
      target: { node: c.target.node, path: c.target.path },
    })),
    samplers: cleanSamplers,
  }

  const binPad = (4 - (binCursor % 4)) % 4
  if (binPad > 0) {
    chunks.push(Buffer.alloc(binPad))
    binCursor += binPad
  }
  const binChunkData = Buffer.concat(chunks)

  const outJson = {
    asset: {
      version: '2.0',
      generator: 'PixelForge Studio CC0 Skeleton Extractor',
    },
    scene: 0,
    scenes: gltf.scenes || [{ name: 'Scene', nodes: [cleanNodes.length - 1] }],
    nodes: cleanNodes,
    animations: [cleanAnim],
    accessors: outAccessors,
    bufferViews: outBufferViews,
    buffers: [{ byteLength: binChunkData.length }],
  }

  let jsonBuf = Buffer.from(JSON.stringify(outJson), 'utf8')
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4
  if (jsonPad > 0) {
    jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)])
  }

  const totalLength = 12 + 8 + jsonBuf.length + 8 + binChunkData.length
  const glb = Buffer.alloc(totalLength)
  let offset = 0

  // GLB Header
  glb.write('glTF', offset, 4, 'ascii')
  offset += 4
  glb.writeUInt32LE(2, offset)
  offset += 4
  glb.writeUInt32LE(totalLength, offset)
  offset += 4

  // JSON Chunk (0x4E4F534A)
  glb.writeUInt32LE(jsonBuf.length, offset)
  offset += 4
  glb.writeUInt32LE(0x4e4f534a, offset)
  offset += 4
  jsonBuf.copy(glb, offset)
  offset += jsonBuf.length

  // BIN Chunk (0x004E4942)
  glb.writeUInt32LE(binChunkData.length, offset)
  offset += 4
  glb.writeUInt32LE(0x004e4942, offset)
  offset += 4
  binChunkData.copy(glb, offset)

  return glb
}

async function loadSource(): Promise<{ gltf: GltfRoot; bin: Buffer }> {
  // Prefer local cached download if passed via --local-dir, otherwise fetch from official CC0 mirror
  const localIdx = process.argv.indexOf('--local-dir')
  if (localIdx >= 0 && process.argv[localIdx + 1]) {
    const dir = path.resolve(process.argv[localIdx + 1])
    const gltf = JSON.parse(
      fs.readFileSync(path.join(dir, 'quaternius_std.gltf'), 'utf8')
    ) as GltfRoot
    const bin = fs.readFileSync(path.join(dir, 'quaternius_std.bin'))
    return { gltf, bin }
  }

  console.log('Fetching Quaternius CC0 Universal Animation Library (.gltf + .bin)...')
  const [gltfResp, binResp] = await Promise.all([fetch(GLTF_URL), fetch(BIN_URL)])
  if (!gltfResp.ok) throw new Error(`Failed to fetch glTF: HTTP ${gltfResp.status}`)
  if (!binResp.ok) throw new Error(`Failed to fetch BIN: HTTP ${binResp.status}`)

  const gltf = (await gltfResp.json()) as GltfRoot
  const bin = Buffer.from(await binResp.arrayBuffer())
  return { gltf, bin }
}

async function main() {
  const { gltf, bin } = await loadSource()
  const outDir = path.resolve(process.cwd(), 'assets/motions')
  fs.mkdirSync(outDir, { recursive: true })

  const manifestEntries: Array<Record<string, unknown>> = []

  for (const spec of CURATED_MOTIONS) {
    const anim = gltf.animations.find((a) => a.name === spec.clipName)
    if (!anim) {
      throw new Error(`Animation clip "${spec.clipName}" not found in source glTF`)
    }
    const glb = buildSkeletonOnlyGlb(gltf, bin, anim)
    const localPath = path.join(outDir, spec.localFile)
    fs.writeFileSync(localPath, glb)
    console.log(
      `Extracted ${spec.id} (${spec.clipName}) -> ${spec.localFile} (${(glb.length / 1024).toFixed(1)} KB)`
    )

    manifestEntries.push({
      id: spec.id,
      labelZh: spec.labelZh,
      category: spec.category,
      loopMode: spec.loopMode,
      recommendedFps: spec.recommendedFps,
      file: spec.localFile,
      source: 'builtin_cc0',
      license: 'CC0-1.0',
      upstream: `Quaternius Universal Animation Library (${spec.clipName})`,
      description: spec.description,
      promptHint: spec.promptHint,
      yawOffsetDeg: 0,
    })
  }

  const manifest = {
    version: 1,
    license: 'CC0-1.0 Universal (Public Domain)',
    upstreamRepo: 'https://github.com/J-Ponzo/gltf-universal-animation-library',
    originalAuthor: 'Quaternius (Universal Animation Library)',
    motions: manifestEntries,
  }

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8'
  )
  console.log(`\nSuccessfully built ${manifestEntries.length} uncompressed CC0 .glb motions.`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
