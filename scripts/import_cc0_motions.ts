/**
 * Reproducible CC0 1.0 motion library importer.
 * Downloads Quaternius Universal Animation Library (standard uncompressed glTF 2.0, CC0 1.0)
 * and extracts 22 curated standalone skeleton-only `.glb` presets into `assets/motions/`,
 * generating `assets/motions/manifest.json`.
 *
 * Usage: npx tsx scripts/import_cc0_motions.ts [--local-dir <dir>]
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
  category: 'locomotion' | 'combat' | 'reaction' | 'emote'
  loopMode: 'loop' | 'oneshot_return' | 'oneshot_hold'
  recommendedFps: number
  clipName: string
  localFile: string
  tags: string[]
  description: string
  promptHint: string
}

const CURATED_MOTIONS: BuiltinMotionSpec[] = [
  // --- Locomotion & Agility ---
  {
    id: 'idle',
    labelZh: '待机',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 8,
    clipName: 'Idle_Loop',
    localFile: 'idle.glb',
    tags: ['待机', '呼吸', '站立', 'idle', 'stand', 'breathe'],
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
    tags: ['行走', '走路', '移动', '步态', 'walk', 'move'],
    description: '自然游戏行走步态，双腿交替迈步与摆臂',
    promptHint:
      'smooth natural steady walking cycle in place with clear left-right alternating leg strides and counter-swinging arms',
  },
  {
    id: 'jog',
    labelZh: '慢跑',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 12,
    clipName: 'Jog_Fwd_Loop',
    localFile: 'jog.glb',
    tags: ['慢跑', '小跑', '巡逻', 'jog', 'trot', 'run'],
    description: '轻快匀速慢跑，节奏介于行走与冲刺之间',
    promptHint:
      'steady energetic RPG jogging loop in place with light bouncy strides and rhythmic bent-elbow arm swings',
  },
  {
    id: 'run',
    labelZh: '疾跑',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 14,
    clipName: 'Sprint_Loop',
    localFile: 'run.glb',
    tags: ['跑步', '疾跑', '冲刺', '狂奔', 'run', 'sprint', 'dash'],
    description: '高能量前倾冲刺疾跑，大跨步与有力摆臂',
    promptHint:
      'energetic forward-leaning sprint running cycle in place with wide bounding strides, high knee drive, pumping elbows, and dramatic hair/cloak trail',
  },
  {
    id: 'crouch_idle',
    labelZh: '潜行蹲伏',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 8,
    clipName: 'Crouch_Idle_Loop',
    localFile: 'crouch_idle.glb',
    tags: ['潜行', '下蹲', '隐蔽', '刺客', 'crouch', 'stealth', 'sneak'],
    description: '压低重心的警戒蹲伏待机，适合潜行与刺客角色',
    promptHint:
      'low-profile stealth crouch idle loop in place with bent knees, vigilant lowered torso, and subtle breathing',
  },
  {
    id: 'crouch_walk',
    labelZh: '潜行移动',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 10,
    clipName: 'Crouch_Fwd_Loop',
    localFile: 'crouch_walk.glb',
    tags: ['潜行', '猫腰', '潜伏', '移动', 'crouch', 'sneak', 'stealth'],
    description: '压低身姿轻步前移的潜行步态循环',
    promptHint:
      'careful hunched stealth crouch-walk cycle in place with low center of gravity and quiet deliberate steps',
  },
  {
    id: 'jump_start',
    labelZh: '起跳',
    category: 'locomotion',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Jump_Start',
    localFile: 'jump_start.glb',
    tags: ['跳跃', '起跳', '腾空', 'jump', 'leap', 'hop'],
    description: '蓄力下蹲蹬地向上跃起的经典跳跃动作',
    promptHint:
      'crisp RPG jump action in place: quick knee-bend anticipation, energetic upward leap with arms lifting and knees tucking, landing cleanly back on feet',
  },
  {
    id: 'roll',
    labelZh: '翻滚闪避',
    category: 'locomotion',
    loopMode: 'oneshot_return',
    recommendedFps: 14,
    clipName: 'Roll',
    localFile: 'roll.glb',
    tags: ['翻滚', '闪避', '前滚', '魂系', 'roll', 'dodge', 'evade'],
    description: 'ARPG 经典低身前滚闪避并迅速起身',
    promptHint:
      'agile tactical dodge roll in place: crouching tuck, compact forward somersault tucking limbs tightly, and springing back cleanly onto both feet',
  },
  {
    id: 'swim',
    labelZh: '游泳',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 10,
    clipName: 'Swim_Fwd_Loop',
    localFile: 'swim.glb',
    tags: ['游泳', '水中', '划水', 'swim', 'water'],
    description: '向前划水打腿的俯身游泳循环',
    promptHint:
      'smooth horizontal swimming cycle in place with alternating arm strokes and fluttering leg kicks',
  },

  // --- Combat & Magic ---
  {
    id: 'sword_idle',
    labelZh: '持剑戒备',
    category: 'combat',
    loopMode: 'loop',
    recommendedFps: 8,
    clipName: 'Sword_Idle',
    localFile: 'sword_idle.glb',
    tags: ['持剑', '战斗待机', '戒备', '剑', 'sword', 'guard', 'combat'],
    description: '进入战斗状态的持械微屈膝戒备循环',
    promptHint:
      'alert combat-ready weapon stance idle loop in place with slightly bent knees, poised weapon grip, and steady breathing',
  },
  {
    id: 'attack',
    labelZh: '近战挥砍',
    category: 'combat',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Sword_Attack',
    localFile: 'attack.glb',
    tags: ['攻击', '挥砍', '斩击', '剑', '枪', '武器', 'attack', 'slash', 'sword', 'melee'],
    description: '蓄力、向前挥砍斩击并收招回防的单次连贯动作',
    promptHint:
      'crisp melee weapon slash attack in place: brief wind-up, fast decisive forward strike swing with torso twist, and clean recovery back to standing stance',
  },
  {
    id: 'punch_jab',
    labelZh: '直拳出击',
    category: 'combat',
    loopMode: 'oneshot_return',
    recommendedFps: 14,
    clipName: 'Punch_Jab',
    localFile: 'punch_jab.glb',
    tags: ['格斗', '拳击', '直拳', '徒手', '攻击', 'punch', 'jab', 'fist'],
    description: '快速前手直拳出击并迅速收回架势',
    promptHint:
      'snappy martial-arts lead jab punch in place: fast crisp forward fist extension with shoulder rotation and immediate guard recovery',
  },
  {
    id: 'punch_cross',
    labelZh: '重拳勾击',
    category: 'combat',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Punch_Cross',
    localFile: 'punch_cross.glb',
    tags: ['重拳', '格斗', '强攻', '徒手', 'punch', 'cross', 'heavy'],
    description: '带动腰胯转体的重击后手拳',
    promptHint:
      'powerful heavy cross punch in place: deep hip-and-shoulder torque driving a decisive forward strike and returning smoothly to combat stance',
  },
  {
    id: 'cast',
    labelZh: '施法释放',
    category: 'combat',
    loopMode: 'oneshot_return',
    recommendedFps: 10,
    clipName: 'Spell_Simple_Shoot',
    localFile: 'cast.glb',
    tags: ['施法', '魔法', '法术', '法师', '释放', 'cast', 'spell', 'magic'],
    description: '抬手聚能、前推释放法术并恢复站姿',
    promptHint:
      'fantasy spellcasting gesture in place: raising hands/staff to channel energy, thrusting forward to release magic, and returning cleanly to standing stance (no background glow or particles bleeding into chroma backdrop)',
  },
  {
    id: 'spell_idle',
    labelZh: '聚能蓄力',
    category: 'combat',
    loopMode: 'loop',
    recommendedFps: 10,
    clipName: 'Spell_Simple_Idle_Loop',
    localFile: 'spell_idle.glb',
    tags: ['咏唱', '蓄力', '魔法', '法师', '引导', 'spell', 'channel', 'magic'],
    description: '持续引导吟唱法术的蓄力循环姿态',
    promptHint:
      'focused arcane spell-channeling loop in place with raised poised hands, gentle energy tension in shoulders, and floating hair/cloak motion',
  },
  {
    id: 'shoot',
    labelZh: '远程射击',
    category: 'combat',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Pistol_Shoot',
    localFile: 'shoot.glb',
    tags: ['射击', '开火', '枪手', '远程', '枪', 'shoot', 'fire', 'gun', 'ranged'],
    description: '举械瞄准开火并带后坐力回正的远程攻击',
    promptHint:
      'crisp ranged weapon firing action in place: steady forward aim, sharp recoil kick on shot release, and smooth recovery back to aim',
  },

  // --- Reactions & Defeat ---
  {
    id: 'hit',
    labelZh: '胸口受击',
    category: 'reaction',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Hit_Chest',
    localFile: 'hit.glb',
    tags: ['受击', '受伤', '硬直', '格挡', 'hit', 'hurt', 'damage', 'flinch'],
    description: '胸口受击后仰硬直并稳住重心回正',
    promptHint:
      'sharp recoil hit-reaction in place: flinching backward from an impact with raised guard arms, absorbing knockback, and steadying back upright',
  },
  {
    id: 'hit_head',
    labelZh: '头部受击',
    category: 'reaction',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Hit_Head',
    localFile: 'hit_head.glb',
    tags: ['爆头', '受击', '眩晕', '后仰', 'hit', 'head', 'stun'],
    description: '头部受冲击剧烈后仰晃动并恢复平衡',
    promptHint:
      'sharp upper-body stagger reaction in place: head snapping back on impact, staggered recovery step, and regaining upright balance',
  },
  {
    id: 'death',
    labelZh: '战败倒地',
    category: 'reaction',
    loopMode: 'oneshot_hold',
    recommendedFps: 10,
    clipName: 'Death01',
    localFile: 'death.glb',
    tags: ['死亡', '倒地', '战败', '阵亡', 'death', 'die', 'ko', 'defeat'],
    description: '战败失衡跪倒并平躺定格（不循环起身）',
    promptHint:
      'dramatic defeat fall animation in place: staggering backward, buckling knees, collapsing cleanly onto the ground and staying motionless at the end',
  },

  // --- Emotes & RPG Life ---
  {
    id: 'interact',
    labelZh: '交互拾取',
    category: 'emote',
    loopMode: 'oneshot_return',
    recommendedFps: 10,
    clipName: 'Interact',
    localFile: 'interact.glb',
    tags: ['交互', '开箱', '拾取', '采集', 'NPC', 'interact', 'pickup', 'open'],
    description: '伸手操作开关、开启宝箱或调查物件',
    promptHint:
      'natural RPG interaction gesture in place: leaning slightly forward, reaching hands out to open/activate an object, and returning to standing',
  },
  {
    id: 'sit',
    labelZh: '坐下休息',
    category: 'emote',
    loopMode: 'loop',
    recommendedFps: 8,
    clipName: 'Sitting_Idle_Loop',
    localFile: 'sit.glb',
    tags: ['坐下', '休息', '营地', '酒馆', 'NPC', 'sit', 'rest'],
    description: '城镇/营地通用的悠闲坐姿呼吸循环',
    promptHint:
      'relaxed seated idle loop in place with gentle breathing and subtle torso sway (character stays cleanly on chroma backdrop)',
  },
  {
    id: 'dance',
    labelZh: '庆祝跳舞',
    category: 'emote',
    loopMode: 'loop',
    recommendedFps: 12,
    clipName: 'Dance_Loop',
    localFile: 'dance.glb',
    tags: ['跳舞', '庆祝', '胜利', '表情', 'dance', 'victory', 'celebrate', 'emote'],
    description: '战斗胜利或城镇节庆用的欢快律动舞步',
    promptHint:
      'upbeat rhythmic RPG victory dance loop in place with energetic bouncing steps and playful swinging arms',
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

function buildSkeletonOnlyGlb(gltf: GltfRoot, bin: Buffer, anim: GltfAnimation): Buffer {
  const cleanNodes: GltfNode[] = gltf.nodes.map((n) => {
    const out: GltfNode = {}
    if (n.name !== undefined) out.name = n.name
    if (n.children && n.children.length > 0) out.children = [...n.children]
    if (n.translation) out.translation = [...n.translation]
    if (n.rotation) out.rotation = [...n.rotation]
    if (n.scale) out.scale = [...n.scale]
    return out
  })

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

  glb.write('glTF', offset, 4, 'ascii')
  offset += 4
  glb.writeUInt32LE(2, offset)
  offset += 4
  glb.writeUInt32LE(totalLength, offset)
  offset += 4

  glb.writeUInt32LE(jsonBuf.length, offset)
  offset += 4
  glb.writeUInt32LE(0x4e4f534a, offset)
  offset += 4
  jsonBuf.copy(glb, offset)
  offset += jsonBuf.length

  glb.writeUInt32LE(binChunkData.length, offset)
  offset += 4
  glb.writeUInt32LE(0x004e4942, offset)
  offset += 4
  binChunkData.copy(glb, offset)

  return glb
}

async function loadSource(): Promise<{ gltf: GltfRoot; bin: Buffer }> {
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
      tags: spec.tags,
      description: spec.description,
      promptHint: spec.promptHint,
      yawOffsetDeg: 0,
    })
  }

  const manifest = {
    version: 2,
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
