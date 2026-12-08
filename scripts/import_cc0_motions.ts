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
  preserveVerticalArc?: boolean
  compositeJumpArc?: boolean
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
    id: 'jump',
    labelZh: '完整跳跃',
    category: 'locomotion',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Jump_Full_Arc',
    localFile: 'jump.glb',
    tags: ['跳跃', '起跳', '腾空', '落地', '完整跳', 'jump', 'leap', 'hop', 'air'],
    preserveVerticalArc: true,
    compositeJumpArc: true,
    description: '含真实腾空抛物线的完整原地跳跃（蹲伏→离地跃起→收腿滞空→落地回正）',
    promptHint:
      'full athletic RPG vertical jump in place with real airborne lift: brief crouch anticipation, explosive push-off rising cleanly into the empty upper chroma space with knees tucking at peak height, then descending and landing smoothly back onto both feet (camera MUST remain 100% locked with ZERO upward pan)',
  },
  {
    id: 'jump_start',
    labelZh: '起跳蹬地',
    category: 'locomotion',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Jump_Start',
    localFile: 'jump_start.glb',
    tags: ['起跳', '蹬地', '跳跃', '引擎控高', 'jump', 'takeoff', 'launch'],
    preserveVerticalArc: false,
    description: '下蹲蓄力蹬地起跳姿态（贴底输出，适合 Godot/Unity 代码控制抛物线高度）',
    promptHint:
      'crisp RPG jump takeoff pose in place: deep crouch anticipation springing upward into extended launch pose (suitable for engine-driven vertical jump physics)',
  },
  {
    id: 'jump_air',
    labelZh: '空中滞空',
    category: 'locomotion',
    loopMode: 'loop',
    recommendedFps: 10,
    clipName: 'Jump_Loop',
    localFile: 'jump_air.glb',
    tags: ['滞空', '空中', '下落', '跳跃', '引擎控高', 'jump', 'air', 'fall'],
    preserveVerticalArc: false,
    description: '角色腾空悬停/下落时的循环姿态（贴底输出，配合游戏引擎重力代码使用）',
    promptHint:
      'balanced mid-air jumping/falling pose loop in place with slightly bent knees, poised balance arms, and fluttering hair/cape',
  },
  {
    id: 'jump_land',
    labelZh: '落地缓冲',
    category: 'locomotion',
    loopMode: 'oneshot_return',
    recommendedFps: 12,
    clipName: 'Jump_Land',
    localFile: 'jump_land.glb',
    tags: ['落地', '着陆', '缓冲', '跳跃', '引擎控高', 'land', 'jump', 'touchdown'],
    preserveVerticalArc: false,
    description: '高处落地瞬间屈膝卸力并稳步起身的缓冲动作（适合引擎物理跳跃衔接）',
    promptHint:
      'crisp RPG jump landing impact and recovery in place: touching down onto both feet, deep knee-bend shock absorption with stabilizing arms, and rising cleanly back to standing stance',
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

interface GltfMeshPrimitive {
  attributes: Record<string, number>
  indices: number
  material?: number
}

interface GltfMesh {
  name?: string
  primitives: GltfMeshPrimitive[]
}

interface GltfSkin {
  inverseBindMatrices: number
  joints: number[]
  name?: string
}

interface GltfRoot {
  asset: { version: string; generator?: string }
  scenes?: Array<{ name?: string; nodes?: number[] }>
  scene?: number
  nodes: GltfNode[]
  meshes?: GltfMesh[]
  skins?: GltfSkin[]
  materials?: Array<{ name?: string }>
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

function readAccessorFloats(gltf: GltfRoot, bin: Buffer, accIdx: number): Float32Array {
  const acc = gltf.accessors[accIdx]
  const bv = gltf.bufferViews[acc.bufferView]
  const comps = typeComponentCount(acc.type)
  const elemBytes = componentByteSize(acc.componentType) * comps
  const stride = bv.byteStride || elemBytes
  const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0)
  const out = new Float32Array(acc.count * comps)
  for (let i = 0; i < acc.count; i++) {
    const row = baseOff + i * stride
    for (let c = 0; c < comps; c++) {
      out[i * comps + c] = bin.readFloatLE(row + c * 4)
    }
  }
  return out
}

function slerpQuat4(
  a: [number, number, number, number],
  b: [number, number, number, number],
  t: number
): [number, number, number, number] {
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
    const x = a[0] + (bx - a[0]) * t
    const y = a[1] + (by - a[1]) * t
    const z = a[2] + (bz - a[2]) * t
    const w = a[3] + (bw - a[3]) * t
    const len = Math.hypot(x, y, z, w) || 1
    return [x / len, y / len, z / len, w / len]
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

interface SampledAnimMap {
  duration: number
  translations: Map<number, { times: Float32Array; values: Float32Array }>
  rotations: Map<number, { times: Float32Array; values: Float32Array }>
}

function decodeAnimTracks(gltf: GltfRoot, bin: Buffer, anim: GltfAnimation): SampledAnimMap {
  const translations = new Map<number, { times: Float32Array; values: Float32Array }>()
  const rotations = new Map<number, { times: Float32Array; values: Float32Array }>()
  let duration = 0.01
  for (const ch of anim.channels) {
    const s = anim.samplers[ch.sampler]
    const times = readAccessorFloats(gltf, bin, s.input)
    const values = readAccessorFloats(gltf, bin, s.output)
    if (times.length > 0 && times[times.length - 1] > duration) {
      duration = times[times.length - 1]
    }
    if (ch.target.path === 'translation') {
      translations.set(ch.target.node, { times, values })
    } else if (ch.target.path === 'rotation') {
      rotations.set(ch.target.node, { times, values })
    }
  }
  return { duration, translations, rotations }
}

function sampleTrackVec3(
  track: { times: Float32Array; values: Float32Array } | undefined,
  fallback: number[] | undefined,
  t: number
): [number, number, number] {
  if (!track || track.times.length === 0) {
    return [fallback?.[0] ?? 0, fallback?.[1] ?? 0, fallback?.[2] ?? 0]
  }
  const times = track.times
  const vals = track.values
  if (t <= times[0] || times.length === 1) return [vals[0], vals[1], vals[2]]
  const last = times.length - 1
  if (t >= times[last]) return [vals[last * 3], vals[last * 3 + 1], vals[last * 3 + 2]]
  let lo = 0
  let hi = last
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= t) lo = mid
    else hi = mid
  }
  const dt = times[hi] - times[lo]
  const a = dt > 1e-6 ? (t - times[lo]) / dt : 0
  return [
    vals[lo * 3] + (vals[hi * 3] - vals[lo * 3]) * a,
    vals[lo * 3 + 1] + (vals[hi * 3 + 1] - vals[lo * 3 + 1]) * a,
    vals[lo * 3 + 2] + (vals[hi * 3 + 2] - vals[lo * 3 + 2]) * a,
  ]
}

function sampleTrackQuat(
  track: { times: Float32Array; values: Float32Array } | undefined,
  fallback: number[] | undefined,
  t: number
): [number, number, number, number] {
  if (!track || track.times.length === 0) {
    return [fallback?.[0] ?? 0, fallback?.[1] ?? 0, fallback?.[2] ?? 0, fallback?.[3] ?? 1]
  }
  const times = track.times
  const vals = track.values
  if (t <= times[0] || times.length === 1) return [vals[0], vals[1], vals[2], vals[3]]
  const last = times.length - 1
  if (t >= times[last]) {
    return [vals[last * 4], vals[last * 4 + 1], vals[last * 4 + 2], vals[last * 4 + 3]]
  }
  let lo = 0
  let hi = last
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid] <= t) lo = mid
    else hi = mid
  }
  const dt = times[hi] - times[lo]
  const a = dt > 1e-6 ? (t - times[lo]) / dt : 0
  return slerpQuat4(
    [vals[lo * 4], vals[lo * 4 + 1], vals[lo * 4 + 2], vals[lo * 4 + 3]],
    [vals[hi * 4], vals[hi * 4 + 1], vals[hi * 4 + 2], vals[hi * 4 + 3]],
    a
  )
}

/**
 * Synthesize one complete airborne RPG jump `.glb` from Quaternius CC0 clips:
 * Idle(stand) -> Jump_Start(crouch & push-off) -> Jump_Loop(airborne tuck) -> Jump_Land(cushion & recover)
 * with a clean physical gravity parabola (+0.85m apex ≈ 48% standing height) baked into DEF-hips local +Z.
 */
function buildCompositeAirborneJumpGlb(gltf: GltfRoot, bin: Buffer): Buffer {
  const findAnim = (name: string) => {
    const a = gltf.animations.find((x) => x.name === name)
    if (!a) throw new Error(`Composite jump missing source clip "${name}"`)
    return decodeAnimTracks(gltf, bin, a)
  }

  const idle = findAnim('Idle_Loop')
  const start = findAnim('Jump_Start')
  const air = findAnim('Jump_Loop')
  const land = findAnim('Jump_Land')

  const hipsIdx = gltf.nodes.findIndex((n) => n.name === 'DEF-hips')
  if (hipsIdx < 0) throw new Error('Composite jump missing DEF-hips node')

  // Collect all animated node indices across the source clips
  const transNodes = new Set<number>([hipsIdx])
  const rotNodes = new Set<number>()
  for (const m of [idle, start, air, land]) {
    for (const n of m.translations.keys()) transNodes.add(n)
    for (const n of m.rotations.keys()) rotNodes.add(n)
  }

  const fps = 24
  const totalSec = 1.4
  const frameCount = Math.round(totalSec * fps) + 1 // 34 frames (0 .. 1.40s)
  const times = new Float32Array(frameCount)
  for (let i = 0; i < frameCount; i++) {
    times[i] = (i * totalSec) / (frameCount - 1)
  }

  const smoothstep = (x: number) => {
    const c = Math.max(0, Math.min(1, x))
    return c * c * (3 - 2 * c)
  }

  // Timeline segments (total 1.40s):
  // 0.00 - 0.16s: Idle(0) -> Jump_Start(0) (stand -> quick crouch anticipation)
  // 0.16 - 0.44s: Jump_Start(0 -> 0.45s) (explosive takeoff launch)
  // 0.44 - 0.86s: Jump_Loop(0 -> 0.55s) (midair apex tuck)
  // 0.86 - 1.40s: Jump_Land(0 -> 1.25s) (touchdown cushion -> upright recovery)
  const sampleCompositeT = (nodeIdx: number, t: number): [number, number, number] => {
    const fb = gltf.nodes[nodeIdx]?.translation
    const vIdle = sampleTrackVec3(idle.translations.get(nodeIdx), fb, 0)
    const vStart0 = sampleTrackVec3(start.translations.get(nodeIdx), fb, 0)
    let out: [number, number, number]

    if (t < 0.16) {
      const a = smoothstep(t / 0.16)
      out = [
        vIdle[0] + (vStart0[0] - vIdle[0]) * a,
        vIdle[1] + (vStart0[1] - vIdle[1]) * a,
        vIdle[2] + (vStart0[2] - vIdle[2]) * a,
      ]
    } else if (t < 0.44) {
      const u = (t - 0.16) / 0.28
      const vs = sampleTrackVec3(start.translations.get(nodeIdx), fb, u * 0.45)
      if (u > 0.72) {
        const b = smoothstep((u - 0.72) / 0.28)
        const va = sampleTrackVec3(air.translations.get(nodeIdx), fb, 0)
        out = [vs[0] + (va[0] - vs[0]) * b, vs[1] + (va[1] - vs[1]) * b, vs[2] + (va[2] - vs[2]) * b]
      } else {
        out = vs
      }
    } else if (t < 0.86) {
      const u = (t - 0.44) / 0.42
      const va = sampleTrackVec3(air.translations.get(nodeIdx), fb, u * 0.55)
      if (u > 0.76) {
        const b = smoothstep((u - 0.76) / 0.24)
        const vl = sampleTrackVec3(land.translations.get(nodeIdx), fb, 0)
        out = [va[0] + (vl[0] - va[0]) * b, va[1] + (vl[1] - va[1]) * b, va[2] + (vl[2] - va[2]) * b]
      } else {
        out = va
      }
    } else {
      const u = (t - 0.86) / 0.54
      out = sampleTrackVec3(land.translations.get(nodeIdx), fb, u * land.duration)
    }

    // Bake true physical ballistic parabola (+0.85m apex ≈ 48% standing height) into DEF-hips local +Z (= world +Y)
    if (nodeIdx === hipsIdx && t >= 0.2 && t <= 0.92) {
      const u = (t - 0.2) / (0.92 - 0.2)
      const parabola = 4 * u * (1 - u) // 0 at takeoff & landing, 1.0 at apex
      out = [out[0], out[1], out[2] + 0.85 * parabola]
    }
    return out
  }

  const sampleCompositeR = (nodeIdx: number, t: number): [number, number, number, number] => {
    const fb = gltf.nodes[nodeIdx]?.rotation
    const qIdle = sampleTrackQuat(idle.rotations.get(nodeIdx), fb, 0)
    const qStart0 = sampleTrackQuat(start.rotations.get(nodeIdx), fb, 0)

    if (t < 0.16) {
      return slerpQuat4(qIdle, qStart0, smoothstep(t / 0.16))
    }
    if (t < 0.44) {
      const u = (t - 0.16) / 0.28
      const qs = sampleTrackQuat(start.rotations.get(nodeIdx), fb, u * 0.45)
      if (u > 0.72) {
        const qa = sampleTrackQuat(air.rotations.get(nodeIdx), fb, 0)
        return slerpQuat4(qs, qa, smoothstep((u - 0.72) / 0.28))
      }
      return qs
    }
    if (t < 0.86) {
      const u = (t - 0.44) / 0.42
      const qa = sampleTrackQuat(air.rotations.get(nodeIdx), fb, u * 0.55)
      if (u > 0.76) {
        const ql = sampleTrackQuat(land.rotations.get(nodeIdx), fb, 0)
        return slerpQuat4(qa, ql, smoothstep((u - 0.76) / 0.24))
      }
      return qa
    }
    const u = (t - 0.86) / 0.54
    return sampleTrackQuat(land.rotations.get(nodeIdx), fb, u * land.duration)
  }

  const cleanNodes: GltfNode[] = gltf.nodes.map((n) => {
    const out: GltfNode = {}
    if (n.name !== undefined) out.name = n.name
    if (n.children && n.children.length > 0) out.children = [...n.children]
    if (n.translation) out.translation = [...n.translation]
    if (n.rotation) out.rotation = [...n.rotation]
    if (n.scale) out.scale = [...n.scale]
    return out
  })

  const outAccessors: GltfAccessor[] = []
  const outBufferViews: GltfBufferView[] = []
  const chunks: Buffer[] = []
  let binCursor = 0

  const appendFloatAccessor = (
    arr: Float32Array,
    type: 'SCALAR' | 'VEC3' | 'VEC4',
    includeMinMax = false
  ): number => {
    const pad = (4 - (binCursor % 4)) % 4
    if (pad > 0) {
      chunks.push(Buffer.alloc(pad))
      binCursor += pad
    }
    const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength)
    const bvIdx = outBufferViews.length
    outBufferViews.push({ buffer: 0, byteOffset: binCursor, byteLength: buf.length })
    chunks.push(Buffer.from(buf))
    binCursor += buf.length

    const comps = typeComponentCount(type)
    const acc: GltfAccessor = {
      bufferView: bvIdx,
      componentType: 5126,
      count: arr.length / comps,
      type,
    }
    if (includeMinMax && comps === 1) {
      acc.min = [arr[0]]
      acc.max = [arr[arr.length - 1]]
    }
    const idx = outAccessors.length
    outAccessors.push(acc)
    return idx
  }

  const timeAccIdx = appendFloatAccessor(times, 'SCALAR', true)
  const channels: GltfAnimation['channels'] = []
  const samplers: GltfAnimation['samplers'] = []

  for (const nodeIdx of Array.from(transNodes).sort((a, b) => a - b)) {
    const vals = new Float32Array(frameCount * 3)
    for (let i = 0; i < frameCount; i++) {
      const v = sampleCompositeT(nodeIdx, times[i])
      vals[i * 3] = v[0]
      vals[i * 3 + 1] = v[1]
      vals[i * 3 + 2] = v[2]
    }
    const outIdx = appendFloatAccessor(vals, 'VEC3')
    const samplerIdx = samplers.length
    samplers.push({ input: timeAccIdx, interpolation: 'LINEAR', output: outIdx })
    channels.push({ sampler: samplerIdx, target: { node: nodeIdx, path: 'translation' } })
  }

  for (const nodeIdx of Array.from(rotNodes).sort((a, b) => a - b)) {
    const vals = new Float32Array(frameCount * 4)
    for (let i = 0; i < frameCount; i++) {
      const q = sampleCompositeR(nodeIdx, times[i])
      vals[i * 4] = q[0]
      vals[i * 4 + 1] = q[1]
      vals[i * 4 + 2] = q[2]
      vals[i * 4 + 3] = q[3]
    }
    const outIdx = appendFloatAccessor(vals, 'VEC4')
    const samplerIdx = samplers.length
    samplers.push({ input: timeAccIdx, interpolation: 'LINEAR', output: outIdx })
    channels.push({ sampler: samplerIdx, target: { node: nodeIdx, path: 'rotation' } })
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
      generator: 'PixelForge Studio CC0 Composite Jump Builder',
    },
    scene: 0,
    scenes: gltf.scenes || [{ name: 'Scene', nodes: [cleanNodes.length - 1] }],
    nodes: cleanNodes,
    animations: [{ name: 'Jump_Full_Arc', channels, samplers }],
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

/**
 * Extract the shared CC0 13,743-triangle skinned Mannequin mesh (`M_Main` + `M_Joints`)
 * without unused UVs/textures into a single compact `mannequin_mesh.glb` (~465 KB) reused by all 25 CC0 animations.
 */
function buildSharedMannequinMeshGlb(gltf: GltfRoot, bin: Buffer): Buffer | null {
  const srcMesh = gltf.meshes?.[0]
  const srcSkin = gltf.skins?.[0]
  if (!srcMesh || !srcSkin) return null

  const cleanNodes: GltfNode[] = gltf.nodes.map((n) => {
    const out: GltfNode = {}
    if (n.name !== undefined) out.name = n.name
    if (n.children && n.children.length > 0) out.children = [...n.children]
    if (n.translation) out.translation = [...n.translation]
    if (n.rotation) out.rotation = [...n.rotation]
    if (n.scale) out.scale = [...n.scale]
    if (n.mesh !== undefined) out.mesh = 0
    if (n.skin !== undefined) out.skin = 0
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

  const cleanPrimitives: GltfMeshPrimitive[] = srcMesh.primitives.map((p) => {
    const attrs: Record<string, number> = {}
    for (const key of ['POSITION', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0']) {
      if (p.attributes[key] !== undefined) {
        attrs[key] = copyAccessor(p.attributes[key])
      }
    }
    return {
      attributes: attrs,
      indices: copyAccessor(p.indices),
      material: p.material ?? 0,
    }
  })

  const cleanSkin: GltfSkin = {
    name: srcSkin.name || 'MannequinSkin',
    inverseBindMatrices: copyAccessor(srcSkin.inverseBindMatrices),
    joints: [...srcSkin.joints],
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
      generator: 'PixelForge Studio CC0 Shared Mannequin Mesh Extractor',
    },
    scene: 0,
    scenes: gltf.scenes || [{ name: 'Scene', nodes: [cleanNodes.length - 1] }],
    nodes: cleanNodes,
    materials: (gltf.materials || [{ name: 'M_Main' }, { name: 'M_Joints' }]).map((m) => ({
      name: m.name || 'M_Main',
    })),
    meshes: [{ name: srcMesh.name || 'Mannequin', primitives: cleanPrimitives }],
    skins: [cleanSkin],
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

  const sharedMeshGlb = buildSharedMannequinMeshGlb(gltf, bin)
  if (sharedMeshGlb) {
    const meshPath = path.join(outDir, 'mannequin_mesh.glb')
    fs.writeFileSync(meshPath, sharedMeshGlb)
    console.log(
      `Extracted shared CC0 Mannequin mesh -> mannequin_mesh.glb (${(sharedMeshGlb.length / 1024).toFixed(1)} KB)`
    )
  }

  const manifestEntries: Array<Record<string, unknown>> = []

  for (const spec of CURATED_MOTIONS) {
    let glb: Buffer
    if (spec.compositeJumpArc) {
      glb = buildCompositeAirborneJumpGlb(gltf, bin)
    } else {
      const anim = gltf.animations.find((a) => a.name === spec.clipName)
      if (!anim) {
        throw new Error(`Animation clip "${spec.clipName}" not found in source glTF`)
      }
      glb = buildSkeletonOnlyGlb(gltf, bin, anim)
    }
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
      upstream: spec.compositeJumpArc
        ? 'Quaternius Universal Animation Library (Jump_Start + Jump_Loop + Jump_Land)'
        : `Quaternius Universal Animation Library (${spec.clipName})`,
      tags: spec.tags,
      preserveVerticalArc: Boolean(spec.preserveVerticalArc),
      description: spec.description,
      promptHint: spec.promptHint,
      yawOffsetDeg: 0,
    })
  }

  const manifest = {
    version: 3,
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
