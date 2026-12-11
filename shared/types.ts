/**
 * Shared types between PixelForge Studio frontend and backend.
 */

export type Direction8 = 'S' | 'SW' | 'W' | 'NW' | 'N' | 'NE' | 'E' | 'SE'

/** Ordered 8 directions matching standard RPG / Godot compass layout */
export const DIRECTIONS_8: readonly Direction8[] = [
  'S',
  'SW',
  'W',
  'NW',
  'N',
  'NE',
  'E',
  'SE',
] as const

/** 5 canonical directions used when 5+Mirror symmetry mode is active */
export const CANONICAL_5: readonly Direction8[] = ['S', 'SE', 'E', 'NE', 'N'] as const

/** Map mirrored directions to their horizontal source */
export const MIRROR_SOURCE: Partial<Record<Direction8, Direction8>> = {
  SW: 'SE',
  W: 'E',
  NW: 'NE',
}

export const DIRECTION_LABELS_ZH: Record<Direction8, string> = {
  S: '南 (正前)',
  SW: '西南 (左下)',
  W: '西 (左侧)',
  NW: '西北 (左上)',
  N: '北 (正背)',
  NE: '东北 (右上)',
  E: '东 (右侧)',
  SE: '东南 (右下)',
}

export const DIRECTION_ANGLES_EN: Record<Direction8, string> = {
  S: 'facing straight forward toward the camera (South / front view)',
  SW: 'three-quarter front-left view facing down-left (South-West)',
  W: 'strict side profile facing left (West)',
  NW: 'three-quarter back-left view facing up-left (North-West)',
  N: 'facing straight away from the camera showing the back (North / rear view)',
  NE: 'three-quarter back-right view facing up-right (North-East)',
  E: 'strict side profile facing right (East)',
  SE: 'three-quarter front-right view facing down-right (South-East)',
}

export type SpriteSize = 32 | 48 | 64 | 96 | 128 | 256 | 512
export type PixelTier = 'retro' | 'hd'
export type PerspectiveMode = 'topdown_34' | 'isometric' | 'rpg_classic'

export const PERSPECTIVE_LABELS_ZH: Record<PerspectiveMode, string> = {
  topdown_34: '俯视 3/4 (ARPG)',
  isometric: '等距斜视角 (2:1)',
  rpg_classic: '经典 JRPG 俯视',
}

export type PixelArtStyle =
  | 'snes_16bit'
  | 'gba_modern'
  | 'hd_2d'
  | 'dark_fantasy'
  | 'cyberpunk_neon'
  | 'chibi_cute'
  | 'gameboy_retro'
  | 'anime_cel'
  | 'hand_painted'
  | 'chibi_vector'
  | 'ink_wuxia'

export const HD_2D_ART_STYLES: readonly PixelArtStyle[] = [
  'anime_cel',
  'hand_painted',
  'chibi_vector',
  'ink_wuxia',
] as const

export const PIXEL_ART_STYLES: readonly PixelArtStyle[] = [
  'snes_16bit',
  'gba_modern',
  'hd_2d',
  'dark_fantasy',
  'cyberpunk_neon',
  'chibi_cute',
  'gameboy_retro',
] as const

export type OutputRenderMode = 'pixel' | 'hd_smooth'

export const OUTPUT_RENDER_LABELS_ZH: Record<OutputRenderMode, string> = {
  pixel: '像素化输出',
  hd_smooth: '高清柔边 2D',
}

export type DirectionMode = 'mirror_5' | 'full_8'

export const DIRECTION_MODE_LABELS_ZH: Record<DirectionMode, string> = {
  mirror_5: '5 方向 + 镜像',
  full_8: '独立 8 方向',
}

export type WalkFrameCount = 4 | 6 | 8
export type WalkEngineMode = 'video_omni' | 'nb3_mocap_strip' | 'keyframe_image'
export type SourceRenderMode = 'native_pixel' | 'hd_cel' | 'hd_2d_art'
export type MotionRenderStyle = 'clay_mannequin' | 'openpose'
export type VerticalAlignMode = 'auto' | 'lock_feet' | 'preserve_arc'

export const SOURCE_RENDER_LABELS_ZH: Record<SourceRenderMode, string> = {
  native_pixel: '原生像素直出',
  hd_cel: '高清平涂转像素',
  hd_2d_art: '高清非像素 2D',
}

export const MOTION_RENDER_STYLE_LABELS_ZH: Record<MotionRenderStyle, string> = {
  clay_mannequin: '3D 素模灰人',
  openpose: 'OpenPose 骨架',
}

export const VERTICAL_ALIGN_LABELS_ZH: Record<VerticalAlignMode, string> = {
  auto: '智能(按动作)',
  preserve_arc: '保留离地高度',
  lock_feet: '每帧锁脚底',
}

export type BuiltinActionType =
  | 'idle'
  | 'walk'
  | 'run'
  | 'attack'
  | 'cast'
  | 'roll'
  | 'hit'
  | 'death'

/** Dynamic action identifier (built-in CC0 actions or user-uploaded custom actions) */
export type ActionType = string

export type MotionLoopMode = 'loop' | 'oneshot_return' | 'oneshot_hold'
export type MotionCategory = 'locomotion' | 'combat' | 'reaction' | 'emote' | 'custom'
/** Motion displacement tier driving Gemini Omni prompt restraint & frame-selection loss */
export type MotionAmplitudeTier = 'micro' | 'moderate' | 'dynamic'
/** 16:9 camera safety envelope profile before Omni video generation */
export type ActionFramingProfile = 'standard' | 'airborne' | 'wide_attack'
/** User-selectable micro-idle restraint preset */
export type IdleMotionPreset = 'micro_calm' | 'gentle_breeze'
/** Combat / special action VFX generation mode */
export type ActionVfxMode = 'unified_baked_vfx' | 'pure_no_vfx'

export const ACTION_VFX_MODE_LABELS_ZH: Record<ActionVfxMode, string> = {
  unified_baked_vfx: '统一烘焙特效',
  pure_no_vfx: '纯本体无特效',
}

/** Per-action choreography & VFX lock configuration for combat/special actions */
export interface ActionChoreographySpec {
  /** 'unified_baked_vfx' (default): lock hero direction + unified VFX; 'pure_no_vfx': clean physical motion for engine VFX layering */
  vfxMode: ActionVfxMode
  /** Optional concise choreography & VFX style description (empty = inferred from character weapon/bible) */
  vfxPrompt?: string
  /** Approved hero direction whose peak strike frame guides all remaining directions (default prefers 'E') */
  heroDirection?: Direction8 | null
  /** Optional 0-based frame index inside the hero strip selected as the single peak keyframe (null = auto-detect peak) */
  heroPeakFrameIndex?: number | null
}

/** Returns true when an action supports combat/special VFX dual-mode & hero-direction template locking */
export function isCombatVfxAction(action: ActionType, meta?: Pick<MotionClipMeta, 'category' | 'framingProfile'> | null): boolean {
  if (meta?.category === 'combat' || meta?.framingProfile === 'wide_attack') {
    return action !== 'roll'
  }
  return ['attack', 'cast', 'shoot', 'punch_jab', 'punch_cross'].includes(action)
}

/** Global studio production quality tier: fast 1K+720p iteration vs 2K+1080p final delivery */
export type StudioQualityTier = 'preview_1k' | 'production_2k'

export interface MotionClipMeta {
  id: string
  labelZh: string
  category: MotionCategory
  loopMode: MotionLoopMode
  recommendedFps: number
  source: 'builtin_cc0' | 'user_upload'
  format: 'glb' | 'bvh'
  license: string
  upstream?: string
  description: string
  promptHint: string
  tags?: string[]
  /** Motion amplitude tier: micro (idle/sit), moderate (walk/jog), dynamic (run/attack/jump) */
  amplitudeTier?: MotionAmplitudeTier
  /** 16:9 framing envelope: standard (0.84), airborne (0.62 tall headroom), wide_attack (0.64 wide weapon clearance) */
  framingProfile?: ActionFramingProfile
  /** When true (e.g. full airborne jump), pixel processing & 16:9 framing preserve true off-ground lift instead of locking every frame's feet to floor */
  preserveVerticalArc?: boolean
  durationSec: number
  clipName?: string
  yawOffsetDeg: number
  /** Server URL to fetch raw binary (.glb/.bvh) for frontend real-time 3D preview */
  assetUrl: string
}

export const CORE_STUDIO_ACTIONS = ['walk', 'idle', 'attack'] as const
export type CoreStudioAction = (typeof CORE_STUDIO_ACTIONS)[number]

export const DEFAULT_STUDIO_ACTIONS: readonly CoreStudioAction[] = CORE_STUDIO_ACTIONS

export const CORE_STUDIO_ACTION_FPS: Record<CoreStudioAction, number> = {
  walk: 10,
  idle: 8,
  attack: 12,
}

export function isCoreStudioAction(action: ActionType): action is CoreStudioAction {
  return (CORE_STUDIO_ACTIONS as readonly string[]).includes(action)
}

/**
 * Ensure the 3 core studio actions (`walk`, `idle`, `attack`) are always permanently pinned
 * in fixed order at the front, followed by any extra user-pinned or generated actions.
 */
export function normalizePinnedActions(
  pinned?: readonly ActionType[],
  actionsWithFrames?: readonly ActionType[]
): ActionType[] {
  const out: ActionType[] = [...CORE_STUDIO_ACTIONS]
  const seen = new Set<string>(out)
  for (const act of [...(pinned || []), ...(actionsWithFrames || [])]) {
    if (!act || seen.has(act)) continue
    seen.add(act)
    out.push(act)
  }
  return out
}

export const BUILTIN_ACTION_TYPES: readonly BuiltinActionType[] = [
  'idle',
  'walk',
  'run',
  'attack',
  'cast',
  'roll',
  'hit',
  'death',
] as const

export const ACTION_TYPES: readonly CoreStudioAction[] = DEFAULT_STUDIO_ACTIONS

export const ACTION_LABELS_ZH: Record<string, string> = {
  idle: '待机 (Idle)',
  walk: '行走 (Walk)',
  jog: '慢跑 (Jog)',
  run: '疾跑 (Run)',
  crouch_idle: '潜行蹲伏 (Crouch Idle)',
  crouch_walk: '潜行移动 (Crouch Walk)',
  jump: '完整跳跃 (Jump)',
  jump_start: '起跳蹬地 (Jump Start)',
  jump_air: '空中滞空 (Jump Air)',
  jump_land: '落地缓冲 (Jump Land)',
  roll: '翻滚闪避 (Roll)',
  swim: '游泳 (Swim)',
  sword_idle: '持剑戒备 (Sword Idle)',
  attack: '攻击 (Attack)',
  punch_jab: '直拳出击 (Jab)',
  punch_cross: '重拳勾击 (Cross)',
  cast: '施法释放 (Cast)',
  spell_idle: '聚能蓄力 (Spell Idle)',
  shoot: '远程射击 (Shoot)',
  hit: '胸口受击 (Hit)',
  hit_head: '头部受击 (Hit Head)',
  death: '战败倒地 (Death)',
  interact: '交互拾取 (Interact)',
  sit: '坐下休息 (Sit)',
  dance: '庆祝跳舞 (Dance)',
}

export const MOTION_LOOP_LABELS_ZH: Record<MotionLoopMode, string> = {
  loop: '无缝循环',
  oneshot_return: '单次归位',
  oneshot_hold: '单次定格',
}

export type ChromaKeyColor = '#FF00FF' | '#00FF00' | '#00FFFF'

export type GeminiImageModel = 'gemini-nano-banana-3'
export type GeminiImageSize = '1K' | '2K' | '4K'
export type GeminiVideoResolution = '360p' | '720p' | '1080p'

export const GEMINI_IMAGE_SIZE_PIXELS: Record<GeminiImageSize, number> = {
  '1K': 1024,
  '2K': 2048,
  '4K': 4096,
}

export type GeminiTextModel =
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'
  | 'gemini-4-argon'
  | 'gemini-3.5-flash-lite'

export type GeminiVideoModel = 'gemini-omni-1.2-flash'

export interface ModelSettings {
  imageModel: GeminiImageModel
  textModel: GeminiTextModel
  videoModel: GeminiVideoModel
  /** Step 1 South Master output resolution */
  imageSize: GeminiImageSize
  /** Step 2 turnaround anchors & Step 3 NB3 keyframes resolution (decoupled from Step 1 to prevent accidental 4K batch spend) */
  batchImageSize?: GeminiImageSize
}

/** Supported `generation_config.thinking_level` values for `gemini-nano-banana-3` on `v1beta` Interactions API (`low` returns HTTP 400). */
export type Nb3ThinkingLevel = 'minimal' | 'medium' | 'high'

export type Nb3TaskKind =
  | 'prop_single'
  | 'equipment_single'
  | 'quick_edit'
  | 'expression_variant'
  | 'palette_swap'
  | 'character_master'
  | 'turnaround_anchor'
  | 'ui_raster'
  | 'scene_master'
  | 'scene_tile'
  | 'base_body'
  | 'prop_variant'
  | 'relight_map'
  | 'vfx_sheet'
  | 'ui_svg_layering'
  | 'style_benchmark'
  | 'modular_fusion'
  | 'scene_decompose'
  | 'scene_part_seg'
  | 'scene_extract'
  | 'walk_mocap_strip'

/**
 * Resolve optimal Nano Banana 3 thinking depth per task complexity & studio quality tier.
 * - Simple single-subject/local edits run `minimal` in fast preview (~40-65% faster) and `medium` in production.
 * - Standard structured generations run `medium` in preview and `high` in production.
 * - Complex spatial/multi-image tasks (style decoupling, modular fusion, scene layer decomposition,
 *   multi-object extraction, 4-color mocap strips) stay locked to `high`.
 * - `ui_svg_layering` stays capped at `medium` to avoid extreme 25K+ thinking-token blowups.
 */
export function resolveNb3ThinkingLevel(
  taskKind: Nb3TaskKind,
  qualityTier: StudioQualityTier = 'preview_1k'
): Nb3ThinkingLevel {
  if (taskKind === 'ui_svg_layering') return 'medium'
  if (
    taskKind === 'style_benchmark' ||
    taskKind === 'modular_fusion' ||
    taskKind === 'scene_decompose' ||
    taskKind === 'scene_part_seg' ||
    taskKind === 'scene_extract' ||
    taskKind === 'walk_mocap_strip'
  ) {
    return 'high'
  }
  if (
    taskKind === 'prop_single' ||
    taskKind === 'equipment_single' ||
    taskKind === 'quick_edit' ||
    taskKind === 'expression_variant' ||
    taskKind === 'palette_swap'
  ) {
    return qualityTier === 'production_2k' ? 'medium' : 'minimal'
  }
  return qualityTier === 'production_2k' ? 'high' : 'medium'
}

/** Official unit price (USD) for a single gemini-nano-banana-3 image call ($30 / 1M output image tokens) */
export function estimateImageUnitUsd(imageSize: GeminiImageSize | '512' | '8K'): number {
  if (imageSize === '8K') return 0.2688
  if (imageSize === '4K') return 0.1134
  if (imageSize === '2K') return 0.0504
  if (imageSize === '512') return 0.022
  return 0.0336
}

/** Realistic reference cost (USD) for `svg_layering` (high thinking + SVG output tokens; 3-5 min). */
export function estimateSvgLayeringUnitUsd(imageSize: GeminiImageSize): number {
  if (imageSize === '4K') return 1.2
  if (imageSize === '2K') return 1.05
  return 0.9
}

/** Reference unit cost (USD) for asset upscaling (`pixel_2x`/`pixel_4x` run locally at $0). */
export function estimateUpscaleUnitUsd(targetSize: AssetUpscaleTargetSize): number {
  if (targetSize === 'pixel_2x' || targetSize === 'pixel_4x') return 0
  return estimateImageUnitUsd(targetSize)
}

/** Official unit price (USD) for a gemini-omni-1.2-flash video call (output video + optional reference input tokens) */
export function estimateVideoUnitUsd(
  resolution: GeminiVideoResolution,
  durationSec = 3,
  inputRefs?: { multiViewRef?: boolean; motionTemplate?: boolean; heroAttackRef?: boolean }
): number {
  const perSec = resolution === '360p' ? 0.023 : resolution === '1080p' ? 0.104 : 0.07
  // Official Omni 1.2 Flash input price: $1.50/1M tokens (multi-view 1536x512 ≈ 800 tok, 3s template ≈ 1800 tok, single 512px hero peak ≈ 500 tok)
  const inputExtra =
    (inputRefs?.multiViewRef ? 0.0012 : 0) +
    (inputRefs?.motionTemplate ? 0.0027 : 0) +
    (inputRefs?.heroAttackRef ? 0.0008 : 0)
  return Number((perSec * durationSec + inputExtra).toFixed(4))
}

/** Concise approximate USD label for generation buttons (e.g. "~$0.03", "~$0.21", "<$0.01") */
export function formatUsdApprox(usd: number): string {
  if (usd <= 0) return '$0'
  if (usd < 0.01) return '<$0.01'
  return `~$${usd.toFixed(2)}`
}

/** Human-readable byte size (e.g. "324 KB", "1.7 MB") */
export function formatBytesApprox(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Estimate decoded binary byte size of a base64 data URL (returns null for non-data URLs) */
export function estimateDataUrlBytes(dataUrl: string | null | undefined): number | null {
  if (!dataUrl || !dataUrl.startsWith('data:')) return null
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx < 0) return null
  const payload = dataUrl.slice(commaIdx + 1)
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
}

/** Normalize an AI-returned hex color (e.g. "F2F4F8", " #1E1C2A ") into canonical "#RRGGBB" */
export function normalizeHexColor(raw: string): string {
  const cleaned = raw.trim().replace(/^#+/, '')
  if (/^[0-9a-fA-F]{6}$/.test(cleaned) || /^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`
  }
  return raw.trim()
}

export interface HydratedProjectView {
  step: 'concept' | 'turnaround' | 'studio'
  action: ActionType
  pinnedActions: ActionType[]
}

/**
 * Pick the most meaningful studio step, pinned action tabs, and active action
 * when loading a saved project so users always land on assets that actually exist.
 */
export function pickHydratedProjectView(manifest: ProjectManifest): HydratedProjectView {
  const actionsWithFrames = Object.entries(manifest.assets?.actions || {})
    .filter(([, dirMap]) => Object.keys(dirMap || {}).length > 0)
    .map(([act]) => act)

  const pinnedActions = normalizePinnedActions(manifest.pinnedActions, actionsWithFrames)

  const firstPopulatedPinned = pinnedActions.find((act) => actionsWithFrames.includes(act))
  const action = firstPopulatedPinned || actionsWithFrames[0] || pinnedActions[0] || 'walk'

  const anchors = manifest.assets?.anchors || {}
  const hasTurnaround = Boolean(
    manifest.assets?.hasTurnaround || (anchors.S && anchors.N && anchors.E)
  )

  const step: HydratedProjectView['step'] =
    actionsWithFrames.length > 0 ? 'studio' : hasTurnaround ? 'turnaround' : 'concept'

  return { step, action, pinnedActions }
}

export type ActionCanvasScale = 1 | 1.5 | 2

/**
 * Resolve the expanded square canvas multiplier for an action (`1` / `1.5` / `2`).
 * Wide weapon/VFX actions (`wide_attack` framing profile or `attack`) default to `1.5×`
 * when not explicitly overridden so spears, swords, and slash arcs stay unclipped while
 * `canonicalBodyPx` locks head-to-foot character height identically across all actions.
 */
export function resolveActionCanvasScale(
  action: string,
  actionCanvasScales?: Record<string, ActionCanvasScale>,
  framingProfile?: ActionFramingProfile
): ActionCanvasScale {
  const raw = actionCanvasScales?.[action]
  if (raw === 1 || raw === 1.5 || raw === 2) return raw
  if (framingProfile === 'wide_attack' || action === 'attack') return 1.5
  return 1
}

export interface CharacterConfig {
  prompt: string
  style: PixelArtStyle
  perspective: PerspectiveMode
  spriteSize: SpriteSize
  directionMode: DirectionMode
  walkFrameCount: WalkFrameCount
  /** Optional walk generation engine override ('video_omni' uses Gemini Omni 1.2 Flash + SSM loop extractor) */
  walkEngine?: WalkEngineMode
  /** Output resolution when using Gemini Omni video engine ('360p' ~$0.07/dir, '720p' ~$0.21/dir, '1080p' ~$0.31/dir) */
  videoResolution?: GeminiVideoResolution
  /** Visual render mode before grid quantization: native pixel art (default) vs thick-lined cel-shaded anime -> pixel */
  sourceRenderMode?: SourceRenderMode
  /** Attach S/E/N turnaround sheet as Image 3 identity reference during Omni video generation (~$0.0008 input tokens) */
  useMultiViewVideoRef?: boolean
  /** Attach built-in featureless 3s puppet motion template video as choreography reference (~$0.0027 input tokens) */
  useMotionTemplate?: boolean
  /** Visual rendering standard for 3D motion reference videos: industry OpenPose COCO-18 skeleton (default, zero texture bleed) vs 3D shaded clay mannequin */
  motionRenderStyle?: MotionRenderStyle
  /** Optional base64 PNG/JPG data URL uploaded as user visual reference */
  referenceImageDataUrl?: string | null
  /** Optional game-wide Style Pack ID (locks medium/linework/lighting/perspective while freeing subject & palette) */
  stylePackId?: string | null
  /** Optional per-character signature palette preference (60-30-10) when bound to a shared Style Pack */
  palettePreference?: string
  /** Optional Phase 2 modular dressing recipe (Base Body + equipped modular parts that produced this character) */
  modularRecipe?: ModularRecipe | null
  /** Relative body-height tier on the shared StylePack World Ruler (default 'standard' = 1.0x) */
  scaleClass?: CharacterScaleClass
  /** Exact height multiplier relative to standard adult hero (0.35..2.0, default 1.0) */
  heightScale?: number
  /** Micro-idle amplitude restraint preset ('micro_calm' recommended default vs 'gentle_breeze') */
  idleMotionPreset?: IdleMotionPreset
  /** Optional per-action expanded square canvas multiplier (1 / 1.5 / 2 -> e.g. 256/384/512px cell while keeping body height locked!) */
  actionCanvasScales?: Record<string, ActionCanvasScale>
  /** Optional per-action combat choreography & VFX mode configuration (default 'unified_baked_vfx') */
  actionChoreographies?: Record<string, ActionChoreographySpec>
}

/** Structured character sheet locked by Gemini 4 Hydrogen before/after master image generation */
export interface CharacterBible {
  name: string
  englishPrompt: string
  silhouetteSummary: string
  colorPalette: string[]
  outfitDetails: string
  accessoriesAndWeapons: string
  /** Everything on the character's OWN anatomical right side (viewer's LEFT in front view S): weapon, shoulder armor, hair sweep, scar, cape clasp, etc. */
  characterRightSide?: string
  /** Everything on the character's OWN anatomical left side (viewer's RIGHT in front view S): shield/empty hand, eye-patch, pouch, ponytail tail, prosthetic, etc. */
  characterLeftSide?: string
  /** Complete dorsal/back-view design locked from the approved North (back) anchor: cape/cloak/coat continuity, back hair, backpack, quiver, wings, armor backplate, etc. */
  backDesign?: string
  proportionsNote: string
  isAsymmetrical: boolean
  recommendedChromaHex: ChromaKeyColor
  negativeConstraints: string
}

export interface PixelProcessConfig {
  /** Post-processing pipeline mode: crisp retro/HD pixel grid vs smooth anti-aliased non-pixel 2D sprite */
  outputMode?: OutputRenderMode
  /** Enable automatic chroma-key floodfill background removal (skipped automatically for native transparent PNGs) */
  removeBackground: boolean
  /** Hex color used for background removal (or 'auto' to sample corners) */
  chromaHex: ChromaKeyColor | 'auto'
  /** Color distance tolerance (0-180) */
  chromaTolerance: number
  /** Despill strength for removing magenta/green halo on outline edges (0-100) */
  despillStrength: number
  /** Legacy global toggle (now defaults to false; prefer per-direction `matchAnchorColorDirs`) */
  matchAnchorColor?: boolean
  /** Per-direction hue-locked luminance brightness calibration against 8-dir NB3 anchors ($0, all unchecked by default) */
  matchAnchorColorDirs?: Partial<Record<Direction8, boolean>>
  /** Downsample high-res AI output into crisp logical pixel grid */
  quantizeToGrid: boolean
  /** Target pixel sprite canvas size */
  /** Logical grid target size (supports standard SpriteSize plus 1.5x expanded wide-action canvases) */
  targetSize: number
  /** Sampling strategy when collapsing cells to target pixels */
  sampleMethod: 'majority' | 'median' | 'center'
  /** Lock all 8 directions to a shared unified color palette */
  lockGlobalPalette: boolean
  /** Max colors in unified palette (8-64) */
  maxColors: number
  /** Align character feet to consistent bottom-center baseline across every frame */
  alignFeetBaseline: boolean
  /** Vertical anchoring mode: 'auto' follows motion metadata (preserves jump lift), 'preserve_arc' keeps true off-ground height, 'lock_feet' pins every frame to ground */
  verticalAlignMode?: VerticalAlignMode
  /** Bottom padding in target pixels from canvas bottom edge */
  footMarginPx: number
  /** Optional 1px crisp dark pixel outline around character */
  addOutline: boolean
  outlineColor: string
}

/**
 * Only defer continuous range-slider drags (`chromaTolerance`, `despillStrength`, `footMarginPx`, `maxColors`)
 * via React's `useDeferredValue`. Discrete structural changes (project hydration, `outputMode`, `targetSize`,
 * checkboxes, sampling mode) MUST apply synchronously on Render #1 so we never waste an entire 136-frame
 * batch pass computing a stale 96px sprite and flashing a miniature character before jumping to 256px!
 */
export function resolveImmediateProcessConfig(
  current: PixelProcessConfig,
  deferred: PixelProcessConfig
): PixelProcessConfig {
  const dirsChanged = DIRECTIONS_8.some(
    (d) => Boolean(deferred.matchAnchorColorDirs?.[d]) !== Boolean(current.matchAnchorColorDirs?.[d])
  )
  if (
    deferred.outputMode !== current.outputMode ||
    deferred.targetSize !== current.targetSize ||
    deferred.quantizeToGrid !== current.quantizeToGrid ||
    deferred.removeBackground !== current.removeBackground ||
    deferred.chromaHex !== current.chromaHex ||
    deferred.matchAnchorColor !== current.matchAnchorColor ||
    dirsChanged ||
    deferred.sampleMethod !== current.sampleMethod ||
    deferred.lockGlobalPalette !== current.lockGlobalPalette ||
    deferred.alignFeetBaseline !== current.alignFeetBaseline ||
    deferred.verticalAlignMode !== current.verticalAlignMode ||
    deferred.addOutline !== current.addOutline ||
    deferred.outlineColor !== current.outlineColor
  ) {
    return current
  }
  return deferred
}

export type CalibrationSource = 'ai' | 'manual'

export interface SpriteCalibrationAnchor {
  /** Character core body top edge (head crown / body top, excluding tall weapons, hats, halos, VFX), normalized 0..1 */
  coreTopNorm: number
  /** Character ground contact bottom edge (feet/paws/base, excluding dangling weapon tips & shadows), normalized 0..1 */
  coreBottomNorm: number
  /** Standing horizontal center pivot (0..1, locks camera-space registration against horizontal drift) */
  pivotXNorm: number
  source: CalibrationSource
  updatedAt: string
  /** Optional short explanation from AI vision grounding (e.g. "已排除头顶蓝晶长枪与护手") */
  note?: string
}

export interface CharacterCalibrationMap {
  master?: SpriteCalibrationAnchor
  anchors: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  actions: Record<string, Partial<Record<Direction8, SpriteCalibrationAnchor>>>
}

export function createEmptyCalibrationMap(): CharacterCalibrationMap {
  return { anchors: {}, actions: {} }
}

export interface CalibrateSpritesItem {
  direction: Direction8
  imageDataUrl: string
}

export interface CalibrateSpritesRequest {
  scope: 'master' | 'anchors' | 'action'
  actionType?: ActionType
  characterName?: string
  silhouetteHint?: string
  chromaHex?: ChromaKeyColor
  items: CalibrateSpritesItem[]
}

export interface CalibrateSpritesResponse {
  calibrations: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  fallbackDirs: Direction8[]
  model: string
  estimatedCostUsd: number
}

export interface FrameOffset {
  dx: number
  dy: number
}

export interface CostMetrics {
  imageCalls: number
  textCalls: number
  videoCalls: number
  estimatedUsd: number
}

export type ProxySource = 'manual' | 'env' | 'macos_system' | 'direct'

export interface NetworkProxyStatus {
  /** User-configured value saved in .env.local ('' = auto-detect, 'direct' = force direct, or 'http://...') */
  configuredProxyUrl: string
  /** Currently effective HTTP(S) proxy URL, or null when connecting directly */
  effectiveProxyUrl: string | null
  /** Origin of the active egress rule */
  source: ProxySource
  /** Human-readable Chinese label describing the active egress */
  label: string
}

export interface StudioStatusResponse {
  configured: boolean
  keySource: 'env' | 'local_file' | 'none'
  maskedKey: string | null
  models: ModelSettings
  sdkVersion: string
  network?: NetworkProxyStatus
}

export interface MasterConceptResult {
  interactionId: string
  imageDataUrl: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  estimatedCostUsd: number
}

export interface TurnaroundResult {
  interactionId: string
  sheetDataUrl: string
  /** Number of columns in the returned turnaround strip */
  columns: number
  /** Which directions are laid out left-to-right in sheetDataUrl */
  sheetDirections: Direction8[]
  /** Full-resolution 1:1 PNG data URLs for each freshly generated direction (preserves 1K/2K/4K without strip downscaling) */
  anchorsByDir?: Partial<Record<Direction8, string>>
  /** Subset of directions freshly generated in this call (excludes reused S / existing anchors) */
  generatedDirections?: Direction8[]
  /** Directions that failed during batch execution (preserved alongside succeeded directions) */
  failedDirections?: { direction: Direction8; message: string; isQuotaError?: boolean }[]
  /** Queued directions skipped early after a 429/503 quota circuit-breaker trip */
  skippedDirections?: Direction8[]
  abortedByQuota?: boolean
  quotaWarning?: string
  /** Updated CharacterBible when pure back view (N) was generated and vision-locked */
  bible?: CharacterBible
  chromaHex: ChromaKeyColor
  estimatedCostUsd: number
}

export interface WalkCycleMeta {
  decodedFrames: number
  startIdx: number
  period: number
  selectedIndices: number[]
  seamError: number
  halfCycleDiff: number
  /** Max silhouette divergence vs frame 0 across selected frames (0..1; flags windy cape drift on micro idles) */
  maxSilhouetteDrift?: number
}

export interface WalkStripResult {
  direction: Direction8
  actionType?: ActionType
  interactionId: string
  stripDataUrl: string
  cols: number
  rows: number
  frameCount: WalkFrameCount
  chromaHex: ChromaKeyColor
  estimatedCostUsd: number
  /** Original generated MP4 data URL when generated via Omni video engine (enables $0 timeline re-extraction) */
  videoDataUrl?: string
  /** Automatic SSM single-cycle detection metadata when extracted from video */
  cycleMeta?: WalkCycleMeta
  /** Framing profile actually applied when padding/decoding the video */
  framingProfile?: ActionFramingProfile
  /** Whether multi-view turnaround / master identity reference image was attached during video generation */
  usedIdentityRef?: boolean
  /** Whether a built-in motion reference video template was attached during Omni video generation */
  usedMotionTemplate?: boolean
  /** Whether a single hero-direction peak strike keyframe was attached to lock cross-direction attack choreography & VFX */
  usedHeroAttackRef?: boolean
  /** Whether the local $0 first-frame orientation guard caught a drifted start frame and auto-retried once */
  firstFrameGuardRetried?: boolean
  /** Optional diagnostic note if video-reference fell back to prompt-only mode (e.g. regional restriction) */
  motionTemplateFallbackNote?: string
}

export interface QAFrameReport {
  overallScore: number
  consistencyScore: number
  silhouetteScore: number
  issues: {
    direction: Direction8 | 'ALL'
    severity: 'info' | 'warn' | 'error'
    message: string
  }[]
  suggestion: string
}

export type MasterEntryIssueSeverity = 'blocker' | 'major' | 'minor'

export interface MasterEntryAuditIssue {
  severity: MasterEntryIssueSeverity
  category: 'framing' | 'transparency' | 'pose_symmetry' | 'occlusion' | 'art_quality'
  description: string
}

export interface MasterEntryPixelStats {
  width: number
  height: number
  hasNativeAlpha: boolean
  touchesCanvasEdge: boolean
  opaqueFillRatio: number
  semiHaloRatio: number
}

export interface MasterEntryAuditReport {
  passed: boolean
  strictPass: boolean
  artQualityScore: number
  turnaroundReadinessScore: number
  framingScore: number
  summary: string
  issues: MasterEntryAuditIssue[]
  suggestedEditPrompt?: string
  pixelStats?: MasterEntryPixelStats
  auditedAt: string
}

export type SyncExportPreset = 'godot4' | 'unity_phaser' | 'all'

export interface SyncExportConfig {
  targetDir: string
  preset: SyncExportPreset
  createSubfolder: boolean
}

export interface UiHudThemeBinding {
  panelId: string | null
  buttonId: string | null
  barFrameId: string | null
  slotFrameId: string | null
}

/** Per-StylePack isolated workspace profile so multi-game projects never overwrite each other's LUT, rig, HUD, or audit. */
export interface StylePackWorkspaceProfile {
  colorGrade?: ColorGradeConfig
  paperDollRig?: PaperDollRigConfig
  uiHudBinding?: UiHudThemeBinding
  lastBundleAudit?: CrossAssetStyleAudit | null
}

export interface StudioWorkspaceConfig {
  defaultSyncExport: SyncExportConfig
  lastOpenedGameId?: string | null
  lastOpenedProjectId?: string | null
  lastOpenedStylePackId?: string | null
  lastOpenedSceneId?: string | null
  globalColorGrade?: ColorGradeConfig
  paperDollRig?: PaperDollRigConfig
  uiHudBinding?: UiHudThemeBinding
  lastBundleAudit?: CrossAssetStyleAudit | null
  /** Global two-tier quality preset: fast 1K+720p preview vs 2K+1080p production */
  qualityTier?: StudioQualityTier
  /** Auto-run 1 cheap (~$0.002) Gemini 4 visual calibration immediately after generating Master, 8-dir Anchors, or Action directions (never on page load/refresh; default true) */
  autoCalibrateOnGenerate?: boolean
  /** Keyed by StylePack ID (or `'__all__'` for mixed-style workspace) */
  styleProfiles?: Record<string, StylePackWorkspaceProfile>
}

export type AssetChromaSource = ChromaKeyColor | 'transparent'

export interface BakedAssetRef {
  file: string
  processHash: string
  frameSize: number
  cols?: number
  rows?: number
  frameCount?: number
}

export type ProjectHistoryKind =
  | 'master'
  | 'anchor'
  | 'turnaround_batch'
  | 'action_dir'
  | 'action_batch'

export interface ProjectSnapshotContext {
  // Step 1 Master workflow context
  masterInteractionId?: string
  bible?: CharacterBible | null
  chromaHex?: ChromaKeyColor
  masterCalibration?: SpriteCalibrationAnchor
  masterEntryAudit?: MasterEntryAuditReport | null
  configPatch?: Partial<
    Pick<
      CharacterConfig,
      | 'prompt'
      | 'style'
      | 'perspective'
      | 'sourceRenderMode'
      | 'directionMode'
      | 'walkFrameCount'
      | 'walkEngine'
      | 'videoResolution'
    >
  >
  // Step 2 Turnaround / Anchor workflow context
  anchorCalibration?: SpriteCalibrationAnchor
  anchorCalibrations?: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  anchorChroma?: Partial<Record<Direction8, AssetChromaSource>>
  anchorBakedMeta?: Partial<Record<Direction8, { processHash: string; frameSize: number }>>
  backBiblePatch?: { backDesign?: string; outfitDetails?: string }
  // Step 3 Action (single-dir & batch Take) workflow context
  actionFps?: number
  actionCanvasScale?: ActionCanvasScale
  choreography?: ActionChoreographySpec
  startNorm?: number
  periodNorm?: number
  actionCalibration?: SpriteCalibrationAnchor
  actionCalibrations?: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  dirOffsets?: FrameOffset[]
  actionOffsets?: Partial<Record<Direction8, FrameOffset[]>>
  dirMeta?: Partial<
    Record<
      Direction8,
      {
        cols: number
        rows: number
        frameCount: number
        hasVideo?: boolean
        startNorm?: number
        periodNorm?: number
        chromaHex?: AssetChromaSource
        walkEngine?: WalkEngineMode
        videoResolution?: GeminiVideoResolution
        bakedProcessHash?: string
        bakedFrameSize?: number
      }
    >
  >
  matchAnchorColorDirs?: Partial<Record<Direction8, boolean>>
  hasOverrides?: boolean
  sourceMasterInteractionId?: string
}

export interface ProjectHistoryEntry {
  id: string
  kind: ProjectHistoryKind
  /** Monotonic human-friendly version number within its slot (v1, v2, v3...) */
  versionNumber?: number
  label: string
  createdAt: string
  starred?: boolean
  batchId?: string
  direction?: Direction8
  actionType?: ActionType
  directions?: Direction8[]
  cols?: number
  rows?: number
  frameCount?: number
  hasVideo?: boolean
  chromaHex?: AssetChromaSource
  walkEngine?: WalkEngineMode
  videoResolution?: GeminiVideoResolution
  bakedFile?: string
  bakedProcessHash?: string
  bakedFrameSize?: number
  previewUrl: string
  context?: ProjectSnapshotContext
}

export interface ProjectActionStripRef {
  file: string
  cols: number
  rows: number
  frameCount: number
  videoFile?: string
  startNorm?: number
  periodNorm?: number
  chromaHex?: AssetChromaSource
  walkEngine?: WalkEngineMode
  videoResolution?: GeminiVideoResolution
  bakedFile?: string
  bakedProcessHash?: string
  bakedFrameSize?: number
}

export interface ProjectAssetIndex {
  hasMaster: boolean
  hasTurnaround: boolean
  anchors: Partial<Record<Direction8, string>>
  anchorChroma?: Partial<Record<Direction8, AssetChromaSource>>
  bakedMaster?: BakedAssetRef
  bakedAnchors?: Partial<Record<Direction8, BakedAssetRef>>
  actions: Record<ActionType, Partial<Record<Direction8, ProjectActionStripRef>>>
  overrides: Record<ActionType, Partial<Record<Direction8, Record<number, string>>>>
}

/**
 * Deterministic fingerprint of every post-processing knob that changes output pixels.
 * When a persisted `baked` PNG's `bakedProcessHash` equals this value, the client loads
 * the transparent baked output directly at 0ms CPU cost (skipping chroma BFS + Lanczos3!).
 */
export function computeBakedProcessHash(params: {
  processConfig: PixelProcessConfig
  canonicalBodyPx: number
  targetSize: number
  calibration?: SpriteCalibrationAnchor | null
  offsets?: FrameOffset[]
  overrideKeys?: number[]
  matchAnchorColorDir?: boolean
  preserveVerticalArc?: boolean
}): string {
  const c = params.processConfig
  const isHd = c.outputMode === 'hd_smooth'
  const cal = params.calibration
  const calStr = cal
    ? `${cal.source}:${Math.round(cal.coreTopNorm * 1000)}_${Math.round(cal.coreBottomNorm * 1000)}_${Math.round(cal.pivotXNorm * 1000)}`
    : 'auto'
  const offStr =
    params.offsets && params.offsets.some((o) => o && (o.dx !== 0 || o.dy !== 0))
      ? params.offsets.map((o) => `${o?.dx || 0},${o?.dy || 0}`).join(';')
      : '0'
  const ovStr =
    params.overrideKeys && params.overrideKeys.length > 0
      ? [...params.overrideKeys].sort((a, b) => a - b).join(',')
      : '0'
  return [
    'v1',
    c.outputMode,
    params.targetSize,
    `cb${Math.round(params.canonicalBodyPx)}`,
    c.removeBackground ? `rm1:${c.chromaHex}:${c.chromaTolerance}:${c.despillStrength}` : 'rm0',
    c.alignFeetBaseline ? `af1:${c.verticalAlignMode || 'auto'}:${c.footMarginPx}` : 'af0',
    params.preserveVerticalArc ? 'arc1' : 'arc0',
    isHd
      ? 'hd'
      : `px:${c.quantizeToGrid ? 1 : 0}:${c.sampleMethod}:${c.lockGlobalPalette ? c.maxColors : 0}:${c.addOutline ? c.outlineColor : '0'}`,
    params.matchAnchorColorDir ? 'mac1' : 'mac0',
    `cal:${calStr}`,
    `off:${offStr}`,
    `ov:${ovStr}`,
  ].join('|')
}

export type CharacterVariantKind = 'expression' | 'palette_swap'

export interface CharacterVariantPreset {
  id: string
  kind: CharacterVariantKind
  label: string
  prompt: string
}

export const CHARACTER_EXPRESSION_PRESETS: readonly CharacterVariantPreset[] = [
  {
    id: 'happy',
    kind: 'expression',
    label: '开心微笑',
    prompt: 'warm joyful smile, bright cheerful eyes, gently raised eyebrows, upbeat heroic expression',
  },
  {
    id: 'angry',
    kind: 'expression',
    label: '愤怒战意',
    prompt: 'fierce determined scowl, furrowed eyebrows, intense battle-ready eyes, clenched jaw or shouting mouth',
  },
  {
    id: 'sad',
    kind: 'expression',
    label: '悲伤失落',
    prompt: 'sorrowful downcast eyes, upturned worried eyebrows, slight wistful frown, tender melancholic mood',
  },
  {
    id: 'shocked',
    kind: 'expression',
    label: '震惊惊愕',
    prompt: 'wide-open surprised eyes, sharply raised eyebrows, small open startled mouth',
  },
  {
    id: 'smug',
    kind: 'expression',
    label: '自信狡黠',
    prompt: 'confident half-lidded eyes, one slightly raised eyebrow, playful knowing smirk',
  },
  {
    id: 'blush',
    kind: 'expression',
    label: '害羞脸红',
    prompt: 'shy flustered expression, soft rosy cheek blush, slightly averted eyes, bashful small smile',
  },
] as const

export const CHARACTER_PALETTE_SWAP_PRESETS: readonly CharacterVariantPreset[] = [
  {
    id: 'shadow_knight',
    kind: 'palette_swap',
    label: '暗影军团',
    prompt: 'obsidian charcoal and deep midnight violet armor/garments, tarnished silver trim, eerie arcane violet accents',
  },
  {
    id: 'crimson_flame',
    kind: 'palette_swap',
    label: '炽焰赤红',
    prompt: 'imperial crimson and burnt ember armor/garments, warm antique gold trim, glowing amber-orange accents',
  },
  {
    id: 'emerald_forest',
    kind: 'palette_swap',
    label: '翡翠游侠',
    prompt: 'deep forest emerald and moss olive garments/armor, weathered bronze trim, luminous jade accents',
  },
  {
    id: 'frost_royal',
    kind: 'palette_swap',
    label: '冰霜王室',
    prompt: 'glacier ivory and royal sapphire garments/armor, frost-silver trim, crisp ice-cyan accents',
  },
] as const

export interface CharacterVariantAsset {
  id: string
  kind: CharacterVariantKind
  label: string
  prompt: string
  file: string
  imageUrl?: string
  createdAt: string
}

export interface ProjectActiveVersions {
  master?: string
  turnaroundBatch?: string
  anchors?: Partial<Record<Direction8, string>>
  actionBatches?: Record<ActionType, string>
  actionDirs?: Record<ActionType, Partial<Record<Direction8, string>>>
}

export interface ProjectManifest {
  version: 2
  id: string
  name: string
  tags: string[]
  createdAt: string
  updatedAt: string
  config: CharacterConfig
  bible: CharacterBible | null
  chromaHex: ChromaKeyColor
  masterInteractionId?: string
  processConfig: PixelProcessConfig
  pinnedActions: ActionType[]
  actionFps: Record<ActionType, number>
  actionOffsets: Record<ActionType, Partial<Record<Direction8, FrameOffset[]>>>
  /** Persisted AI vision & manual ruler height/pivot calibrations (Single Source of Truth across workshops) */
  calibrations?: CharacterCalibrationMap
  assets: ProjectAssetIndex
  /** Saved character master portrait variants: VN facial expressions & faction palette swaps */
  variants?: CharacterVariantAsset[]
  /** Active version pointer per slot (switching versions moves this pointer without creating duplicates!) */
  activeVersions?: ProjectActiveVersions
  /** Monotonic per-slot version counters (v1, v2, v3...) so numbers stay stable even after deleting old versions */
  versionCounters?: Record<string, number>
  history: ProjectHistoryEntry[]
  lastQaReport?: QAFrameReport | null
  lastSyncedAt?: string
  lastSyncedDir?: string
}

export interface SavedProjectSummary {
  id: string
  name: string
  tags: string[]
  createdAt: string
  updatedAt: string
  spriteSize: SpriteSize
  directionMode: DirectionMode
  stylePackId?: string | null
  hasModularRecipe?: boolean
  actionCounts: Record<string, number>
  historyCount: number
  previewUrl?: string
  masterUrl?: string
  lastSyncedAt?: string
  lastSyncedDir?: string
}

// --- Game-Wide Art Style Pack (Phase 1: Style Lab & Cross-Asset Style Consistency) ---

export type StylePackStatus = 'draft' | 'locked'
export type StyleArtRoute = 'hd_2d' | 'pixel'

export type StyleMediumId =
  | 'anime_cel'
  | 'hand_painted'
  | 'ink_wuxia'
  | 'realistic_stylized'
  | 'chibi_vector'
  | 'pixel_hd2d'
  | 'pixel_16bit'
  | 'pixel_retro'

export type StyleMediumAccentId =
  | 'none'
  | 'ink_brush'
  | 'painterly_texture'
  | 'crisp_cel_lines'
  | 'subtle_pixel_grain'
  | 'metallic_luster'

export type StyleGenreId =
  | 'eastern_xianxia'
  | 'ancient_historical'
  | 'medieval_fantasy'
  | 'modern_urban'
  | 'cyberpunk_scifi'
  | 'wasteland_scifi'
  | 'cozy_pastoral'

export type StyleLightingAngle = 'top_left_45' | 'top_down' | 'top_right_45'

export type StyleMoodId =
  | 'vibrant_heroic'
  | 'grounded_realistic'
  | 'dark_grim'
  | 'mineral_elegant'
  | 'neon_contrast'
  | 'warm_cozy'

export type StyleBenchmarkMode = 'character_pair' | 'full_4_panel'

export type StyleBenchmarkSlot =
  | 'neutral_char'
  | 'contrast_char'
  | 'scene_tile'
  | 'prop_item'
  | 'ui_frame'

export interface StyleOptionMeta<T extends string> {
  id: T
  label: string
  desc: string
  promptEn: string
}

export const STYLE_MEDIUM_OPTIONS: readonly (StyleOptionMeta<StyleMediumId> & {
  route: StyleArtRoute
  legacyStyle: PixelArtStyle
  defaultRenderMode: SourceRenderMode
})[] = [
  {
    id: 'anime_cel',
    route: 'hd_2d',
    legacyStyle: 'anime_cel',
    defaultRenderMode: 'hd_2d_art',
    label: '日系赛璐璐',
    desc: '利落墨线 + 2 阶硬边着色',
    promptEn:
      'crisp 2D hand-drawn Japanese anime cel-shaded game art with clean uniform dark tinted ink contours and vibrant 2-tone cel shading',
  },
  {
    id: 'hand_painted',
    route: 'hd_2d',
    legacyStyle: 'hand_painted',
    defaultRenderMode: 'hd_2d_art',
    label: '厚涂手绘',
    desc: '立体笔触 + 丰富材质光影',
    promptEn:
      'stylized hand-painted 2D fantasy game art with tactile painterly brushwork, rich volumetric shading, and clean readable outer silhouette',
  },
  {
    id: 'ink_wuxia',
    route: 'hd_2d',
    legacyStyle: 'ink_wuxia',
    defaultRenderMode: 'hd_2d_art',
    label: '国风水墨设色',
    desc: '毛笔顿挫勾线 + 矿石淡彩',
    promptEn:
      'refined Chinese ink-wash and mineral-pigment 2D game art with expressive calligraphic ink linework, layered washes, and crisp outer silhouette',
  },
  {
    id: 'realistic_stylized',
    route: 'hd_2d',
    legacyStyle: 'hand_painted',
    defaultRenderMode: 'hd_2d_art',
    label: '半写实精绘',
    desc: '写实比例 + 细腻材质与克制光影',
    promptEn:
      'semi-realistic stylized 2D RPG game illustration with grounded anatomical proportions, nuanced material speculars, restrained fine edge outlines, and crisp silhouette separation',
  },
  {
    id: 'chibi_vector',
    route: 'hd_2d',
    legacyStyle: 'chibi_vector',
    defaultRenderMode: 'hd_2d_art',
    label: 'Q版圆润插画',
    desc: '2.5~3 头身 + 饱满流畅曲线',
    promptEn:
      'polished 2.5-to-3-head cute chibi 2D game art with smooth bold curved outlines, clean glossy accents, and charming readable silhouette',
  },
  {
    id: 'pixel_hd2d',
    route: 'pixel',
    legacyStyle: 'hd_2d',
    defaultRenderMode: 'native_pixel',
    label: 'HD-2D 高精像素',
    desc: '细腻多阶色阶 + 清晰 1px 轮廓',
    promptEn:
      'high-definition HD-2D 32-bit pixel art (Octopath Traveler / Sea of Stars craft) with crisp 1px dark colored outlines, multi-tone hue-shifted ramps, and sharp pixel clusters',
  },
  {
    id: 'pixel_16bit',
    route: 'pixel',
    legacyStyle: 'snes_16bit',
    defaultRenderMode: 'native_pixel',
    label: '16-bit 经典像素',
    desc: '经典 RPG 明快色块与稳健轮廓',
    promptEn:
      'authentic 16-bit SNES/GBA RPG pixel art with clean selective-outline clusters, crisp readable pixel forms, and vibrant hue-shifted shading',
  },
  {
    id: 'pixel_retro',
    route: 'pixel',
    legacyStyle: 'gameboy_retro',
    defaultRenderMode: 'native_pixel',
    label: '复古限色像素',
    desc: '精炼色数 + 紧凑强剪影',
    promptEn:
      'compact retro handheld pixel art with tight limited color ramps, bold iconic silhouette, and crisp zero-blur hard pixel edges',
  },
] as const

export const STYLE_ACCENT_OPTIONS: readonly StyleOptionMeta<StyleMediumAccentId>[] = [
  { id: 'none', label: '无叠加', desc: '纯正单一画法', promptEn: '' },
  {
    id: 'ink_brush',
    label: '轻水墨笔意',
    desc: '线条带微微飞白与毛笔韵味',
    promptEn: 'subtle tapered calligraphic brush inflection on outer ink strokes',
  },
  {
    id: 'painterly_texture',
    label: '轻厚涂颗粒',
    desc: '色块内含细微画布笔触质感',
    promptEn: 'subtle tactile painterly brush grain inside shadow transitions',
  },
  {
    id: 'crisp_cel_lines',
    label: '锐利赛璐璐切面',
    desc: '暗部交界更干脆利落',
    promptEn: 'crisp graphic cel-shaded shadow terminators with clean geometric folds',
  },
  {
    id: 'subtle_pixel_grain',
    label: '轻复古颗粒',
    desc: '带克制的像素/网点复古质感',
    promptEn: 'subtle restrained retro pixel/stipple texture nuance on highlights',
  },
  {
    id: 'metallic_luster',
    label: '高光工艺质感',
    desc: '金属/玉石边缘更强阶梯高光',
    promptEn: 'refined crisp stepped specular highlights on hard surfaces and trims',
  },
] as const

export const STYLE_GENRE_OPTIONS: readonly StyleOptionMeta<StyleGenreId>[] = [
  {
    id: 'eastern_xianxia',
    label: '东方仙侠',
    desc: '云纹、玉佩、飘逸衣袂与灵气器物',
    promptEn: 'Eastern xianxia martial-fantasy worldbuilding motifs (cloud scrollwork, jade/bronze fittings, layered flowing tailoring, carved stone and timber architecture)',
  },
  {
    id: 'ancient_historical',
    label: '古代历史',
    desc: '考据甲胄、麻布织锦、古建木石',
    promptEn: 'grounded ancient historical worldbuilding motifs (authentic lamellar/woven fabrics, forged iron and lacquered wood, weathered stone and tilework)',
  },
  {
    id: 'medieval_fantasy',
    label: '中世纪奇幻',
    desc: '雕纹板甲、皮带纹章、石堡与符文',
    promptEn: 'classic medieval high-fantasy worldbuilding motifs (engraved plate/leather craft, heraldic trim, carved stonework and arcane filigree)',
  },
  {
    id: 'modern_urban',
    label: '现代都市',
    desc: '机能工装、街头服饰、柏油与玻璃金属',
    promptEn: 'contemporary modern urban worldbuilding motifs (tailored everyday streetwear/tactical gear, matte synthetics, brushed alloy, concrete and signage details)',
  },
  {
    id: 'cyberpunk_scifi',
    label: '赛博朋克',
    desc: '碳纤义体、光学接缝、全息细线',
    promptEn: 'sleek cyberpunk sci-fi worldbuilding motifs (paneled carbon/polymer armor, micro-optics, recessed neon trim lines, modular industrial hardware)',
  },
  {
    id: 'wasteland_scifi',
    label: '废土末世',
    desc: '拼接护具、风化锈迹、实用旧物',
    promptEn: 'weathered post-apocalyptic wasteland motifs (salvaged stitched canvas, scuffed enameled metal, practical straps, desert-worn utilitarian craft)',
  },
  {
    id: 'cozy_pastoral',
    label: '治愈田园',
    desc: '手工针织、原木藤编、温暖自然细节',
    promptEn: 'cozy pastoral storybook motifs (soft woven knitwear, warm carved oak, botanical ornaments, handcrafted pottery and brass accents)',
  },
] as const

export const STYLE_LIGHTING_OPTIONS: readonly StyleOptionMeta<StyleLightingAngle>[] = [
  {
    id: 'top_left_45',
    label: '左上 45° 主光',
    desc: '经典 RPG 立体光影，最稳妥',
    promptEn: 'consistent top-left 45-degree primary key light with soft cool-tinted occlusion shadows on the lower right',
  },
  {
    id: 'top_down',
    label: '正顶均匀光',
    desc: '左右对称光影，适合 5 向镜像',
    promptEn: 'clean overhead top-down studio key light casting symmetrical subtle shadows under chin, hems, and overhangs',
  },
  {
    id: 'top_right_45',
    label: '右上 45° 主光',
    desc: '右侧受光戏剧层次',
    promptEn: 'consistent top-right 45-degree primary key light with soft occlusion shadows falling cleanly toward the lower left',
  },
] as const

export const STYLE_MOOD_OPTIONS: readonly StyleOptionMeta<StyleMoodId>[] = [
  {
    id: 'vibrant_heroic',
    label: '明快英雄',
    desc: '高清晰度、亮部温暖、暗部微冷',
    promptEn: 'vibrant heroic color harmony with warm sunlit highlights, crisp midtones, and cool indigo-slate tinted shadows (never muddy pure black)',
  },
  {
    id: 'grounded_realistic',
    label: '克制写实',
    desc: '自然低饱和、高级电影级色阶',
    promptEn: 'grounded restrained natural saturation with nuanced desaturated neutrals, realistic atmospheric value separation, and controlled accent pops',
  },
  {
    id: 'dark_grim',
    label: '暗黑史诗',
    desc: '深沉暗部 + 锐利高光反差',
    promptEn: 'moody dark-fantasy value contrast with deep cool obsidian-slate shadows, weathered desaturated bases, and sharp focal rim highlights',
  },
  {
    id: 'mineral_elegant',
    label: '青绿矿石淡雅',
    desc: '古画岩彩感、温润留白与朱砂点缀',
    promptEn: 'refined mineral-pigment harmony (celadon, indigo, warm ochre, ivory neutrals) with restrained vermilion/gold accents and gentle ink shadows',
  },
  {
    id: 'neon_contrast',
    label: '夜色霓虹对比',
    desc: '冷暗基底 + 高纯度局部荧光点缀',
    promptEn: 'high-contrast nocturnal dark-slate shadows punctuated by tightly controlled high-chroma neon cyan/amber focal accents',
  },
  {
    id: 'warm_cozy',
    label: '温暖治愈',
    desc: '奶油暖光、柔和暗部、亲和通透',
    promptEn: 'warm inviting daylight harmony with sunlit cream highlights, soft violet-brown tinted shadows, and gentle cohesive saturation',
  },
] as const

export interface StyleFusionSpec {
  artRoute: StyleArtRoute
  primaryMedium: StyleMediumId
  secondaryAccent: StyleMediumAccentId
  mediumPrimaryWeight: number
  primaryGenre: StyleGenreId
  secondaryGenre: StyleGenreId | 'none'
  genrePrimaryWeight: number
  lightingAngle: StyleLightingAngle
  mood: StyleMoodId
  fusionNote?: string
}

export interface StyleBible {
  renderingCraft: string
  lineworkRules: string
  lightingAndShading: string
  proportionAndScale: string
  materialLanguage: string
  valueHierarchy: string
  colorDiscipline: string
  worldMotifs: string
  negativeStyleRules: string
  /** Concrete source-image content elements strictly banned from bleeding into newly generated assets */
  excludedContentTags: string[]
}

export type CharacterScaleClass = 'tiny' | 'small' | 'standard' | 'tall' | 'boss'

export interface CharacterScaleClassMeta {
  id: CharacterScaleClass
  label: string
  shortLabel: string
  heightScale: number
  desc: string
}

export const CHARACTER_SCALE_CLASS_OPTIONS: readonly CharacterScaleClassMeta[] = [
  { id: 'tiny', label: '小型 / 宠物', shortLabel: '小型 0.45×', heightScale: 0.45, desc: '史莱姆、随行宠物、小型妖精' },
  { id: 'small', label: '娇小 / 少年', shortLabel: '娇小 0.75×', heightScale: 0.75, desc: '矮人、哥布林、少年或 Q 版体格' },
  { id: 'standard', label: '标准成人', shortLabel: '标准 1.00×', heightScale: 1.0, desc: '标准主角与常驻 NPC 基准身高' },
  { id: 'tall', label: '高大 / 精英', shortLabel: '高大 1.18×', heightScale: 1.18, desc: '重甲骑士、高精灵、精英战将' },
  { id: 'boss', label: '巨型 Boss', shortLabel: '巨型 1.50×', heightScale: 1.5, desc: '大型首领/魔像（建议配合大画布保 PPU 一致）' },
] as const

export function getCharacterScaleClassMeta(
  scaleClass?: CharacterScaleClass | null
): CharacterScaleClassMeta {
  return (
    CHARACTER_SCALE_CLASS_OPTIONS.find((c) => c.id === scaleClass) ||
    CHARACTER_SCALE_CLASS_OPTIONS[2]
  )
}

export function defaultScaleClassForBodyType(bodyType: ModularBodyType): {
  scaleClass: CharacterScaleClass
  heightScale: number
} {
  if (bodyType === 'agile_youth') return { scaleClass: 'small', heightScale: 0.85 }
  if (bodyType === 'heavy_warrior') return { scaleClass: 'tall', heightScale: 1.15 }
  return { scaleClass: 'standard', heightScale: 1.0 }
}

/** Unified 3-Layer Studio World & UI Metric Ruler stored inside StylePack.techSpecs */
export interface WorldMetricsSpec {
  /** L1: 1 world tile / meter in pixels (Engine PPU) */
  tileUnitPx: number
  /** L1: Standard adult hero (1.0x) net body height in tiles (HD default 2.5, Pixel default 2.0) */
  heroHeightTiles: number
  /** L1: Standard hero net body height ratio inside a standard sprite cell (HD 0.625 = 160/256; Pixel 0.667 = 64/96) */
  heroBodyFillRatio: number
  /** L2: How many standard hero heights fit vertically in a standard 16:9 scene master frame (default 4.5) */
  sceneHeightHeroes: number
  /** L2: How many world tiles one seamless ground tile covers along each axis (default 4 -> 4x4 grid) */
  tileSpanUnits: number
  /** L3: Screen-space UI reference width (decoupled from world PPU) */
  uiRefWidth: number
  /** L3: Screen-space UI reference height (decoupled from world PPU) */
  uiRefHeight: number
  /** L3: Standard content fill ratio inside inventory/equipment/skill icon slots (default 0.78) */
  iconFillRatio: number
}

export const DEFAULT_HD_WORLD_METRICS: WorldMetricsSpec = {
  tileUnitPx: 64,
  heroHeightTiles: 2.5,
  heroBodyFillRatio: 0.625,
  sceneHeightHeroes: 4.5,
  tileSpanUnits: 4,
  uiRefWidth: 1920,
  uiRefHeight: 1080,
  iconFillRatio: 0.78,
}

export const DEFAULT_PIXEL_WORLD_METRICS: WorldMetricsSpec = {
  tileUnitPx: 32,
  heroHeightTiles: 2.0,
  heroBodyFillRatio: 0.667,
  sceneHeightHeroes: 5.0,
  tileSpanUnits: 4,
  uiRefWidth: 480,
  uiRefHeight: 270,
  iconFillRatio: 0.8,
}

export interface StyleTechSpecs {
  perspective: PerspectiveMode
  sourceRenderMode: SourceRenderMode
  defaultSpriteSize: SpriteSize
  tileUnitPx: number
  /** Unified 3-Layer Studio World & UI Metric Ruler */
  worldMetrics?: WorldMetricsSpec
}

export function resolveWorldMetrics(
  stylePack?: Pick<StylePack, 'fusion' | 'techSpecs'> | null,
  isPixelFallback = false
): WorldMetricsSpec {
  const isPixel = stylePack ? stylePack.fusion.artRoute === 'pixel' : isPixelFallback
  const base = isPixel ? DEFAULT_PIXEL_WORLD_METRICS : DEFAULT_HD_WORLD_METRICS
  const wm = stylePack?.techSpecs?.worldMetrics
  const tileUnitPx = Math.max(
    16,
    Math.min(256, Math.round(wm?.tileUnitPx || stylePack?.techSpecs?.tileUnitPx || base.tileUnitPx))
  )
  return {
    tileUnitPx,
    heroHeightTiles: Number(
      Math.max(1.0, Math.min(4.0, wm?.heroHeightTiles ?? base.heroHeightTiles)).toFixed(2)
    ),
    heroBodyFillRatio: Number(
      Math.max(0.42, Math.min(0.82, wm?.heroBodyFillRatio ?? base.heroBodyFillRatio)).toFixed(3)
    ),
    sceneHeightHeroes: Number(
      Math.max(2.5, Math.min(9.0, wm?.sceneHeightHeroes ?? base.sceneHeightHeroes)).toFixed(2)
    ),
    tileSpanUnits: Math.max(1, Math.min(8, Math.round(wm?.tileSpanUnits ?? base.tileSpanUnits))),
    uiRefWidth: Math.max(320, Math.min(3840, Math.round(wm?.uiRefWidth ?? base.uiRefWidth))),
    uiRefHeight: Math.max(180, Math.min(2160, Math.round(wm?.uiRefHeight ?? base.uiRefHeight))),
    iconFillRatio: Number(
      Math.max(0.55, Math.min(0.92, wm?.iconFillRatio ?? base.iconFillRatio)).toFixed(2)
    ),
  }
}

/**
 * Compute the exact locked head-to-foot body height (in pixels) for ANY character & action
 * inside a `baseSpriteSize` grid cell. Ensures Master, Anchors, Walk, Idle, Attack, and Jump
 * NEVER drift in body height!
 */
export function computeCanonicalBodyPx(
  baseSpriteSize: number,
  metrics: Pick<WorldMetricsSpec, 'heroBodyFillRatio'>,
  heightScale = 1.0
): number {
  const clampedScale = Math.max(0.35, Math.min(2.0, Number(heightScale) || 1.0))
  return Math.max(12, Math.round(baseSpriteSize * metrics.heroBodyFillRatio * clampedScale))
}

export interface StyleBenchmarkSample {
  slot: StyleBenchmarkSlot
  labelZh: string
  prompt: string
  file: string
  imageUrl?: string
  updatedAt: string
}

export interface StyleBenchmarkQA {
  styleConsistencyScore: number
  antiBleedScore: number
  passed: boolean
  summary: string
  leakedElements: string[]
  suggestions: string[]
}

export type StyleUpscaleMode = 'ai_hd' | 'pixel_nearest'

/**
 * Post-processing & output capability matrix owned by a StylePack.
 * Strictly constrains every downstream workshop inside bound Game Projects so
 * projects never need risky live cross-route switching (`pixel` <-> `hd_smooth`).
 */
export interface StyleCapabilities {
  /** Fixed output render pipeline derived strictly from artRoute */
  outputMode: OutputRenderMode
  /** Allowed character/sprite logical output sizes (non-empty sorted subset legal for artRoute) */
  allowedSpriteSizes: SpriteSize[]
  /** Allow chroma-key floodfill background removal & despill controls */
  allowChromaKey: boolean
  /** Allow per-direction hue-locked luminance calibration against 8-dir anchors */
  allowAnchorLuminanceMatch: boolean
  /** Allow core height & foot-baseline alignment controls */
  allowFeetAlign: boolean
  /** Pixel-only: allow choosing pixel resampling method (majority/median/center) */
  allowPixelSampleMethod: boolean
  /** Pixel-only: allow locking 8 directions to a shared unified color palette */
  allowGlobalPaletteLock: boolean
  /** Pixel-only: max selectable colors cap when palette lock is enabled (8..64) */
  maxPaletteColorsCap: number
  /** Pixel-only: allow adding automatic 1px crisp dark pixel outline */
  allowAutoOutline: boolean
  /** Upscale route in Bundle Hub ('ai_hd' for hd_2d, 'pixel_nearest' for pixel) */
  upscaleMode: StyleUpscaleMode
  /** HD-2D-only: allow generating layered editable SVG in UI Workshop */
  allowUiSvgLayering: boolean
  /** Allow generating 2.5D PBR normal/depth relighting maps in Scene Workshop */
  allowSceneRelight: boolean
  /** Allow global LUT color grading in Bundle Hub */
  allowGlobalLut: boolean
}

export const HD_ALLOWED_SPRITE_SIZES: readonly SpriteSize[] = [128, 256, 512] as const
export const PIXEL_ALLOWED_SPRITE_SIZES: readonly SpriteSize[] = [32, 48, 64, 96, 128] as const

export const DEFAULT_HD_STYLE_CAPABILITIES: StyleCapabilities = {
  outputMode: 'hd_smooth',
  allowedSpriteSizes: [128, 256, 512],
  allowChromaKey: true,
  allowAnchorLuminanceMatch: true,
  allowFeetAlign: true,
  allowPixelSampleMethod: false,
  allowGlobalPaletteLock: false,
  maxPaletteColorsCap: 64,
  allowAutoOutline: false,
  upscaleMode: 'ai_hd',
  allowUiSvgLayering: true,
  allowSceneRelight: true,
  allowGlobalLut: true,
}

export const DEFAULT_PIXEL_STYLE_CAPABILITIES: StyleCapabilities = {
  outputMode: 'pixel',
  allowedSpriteSizes: [32, 48, 64, 96, 128],
  allowChromaKey: true,
  allowAnchorLuminanceMatch: true,
  allowFeetAlign: true,
  allowPixelSampleMethod: true,
  allowGlobalPaletteLock: true,
  maxPaletteColorsCap: 48,
  allowAutoOutline: true,
  upscaleMode: 'pixel_nearest',
  allowUiSvgLayering: false,
  allowSceneRelight: false,
  allowGlobalLut: true,
}

export function normalizeStyleCapabilities(
  artRoute: StyleArtRoute,
  input?: Partial<StyleCapabilities> | null,
  defaultSpriteSize?: SpriteSize
): StyleCapabilities {
  const isPixel = artRoute === 'pixel'
  const defaults = isPixel ? DEFAULT_PIXEL_STYLE_CAPABILITIES : DEFAULT_HD_STYLE_CAPABILITIES
  const legalSizes = isPixel ? PIXEL_ALLOWED_SPRITE_SIZES : HD_ALLOWED_SPRITE_SIZES
  const legalSet = new Set<number>(legalSizes)

  const rawSizes = Array.isArray(input?.allowedSpriteSizes)
    ? input!.allowedSpriteSizes.filter((s): s is SpriteSize => legalSet.has(s))
    : defaults.allowedSpriteSizes
  const deduped = Array.from(new Set<SpriteSize>(rawSizes)).sort((a, b) => a - b)
  if (deduped.length === 0) {
    const fallbackSize: SpriteSize =
      defaultSpriteSize && legalSet.has(defaultSpriteSize)
        ? defaultSpriteSize
        : isPixel
          ? 96
          : 256
    deduped.push(fallbackSize)
  }

  const maxCapRaw = Number(input?.maxPaletteColorsCap ?? defaults.maxPaletteColorsCap)
  const maxPaletteColorsCap = Math.max(8, Math.min(64, Math.round(Number.isFinite(maxCapRaw) ? maxCapRaw : defaults.maxPaletteColorsCap)))

  return {
    outputMode: isPixel ? 'pixel' : 'hd_smooth',
    allowedSpriteSizes: deduped,
    allowChromaKey: input?.allowChromaKey ?? defaults.allowChromaKey,
    allowAnchorLuminanceMatch: input?.allowAnchorLuminanceMatch ?? defaults.allowAnchorLuminanceMatch,
    allowFeetAlign: input?.allowFeetAlign ?? defaults.allowFeetAlign,
    allowPixelSampleMethod: isPixel ? (input?.allowPixelSampleMethod ?? defaults.allowPixelSampleMethod) : false,
    allowGlobalPaletteLock: isPixel ? (input?.allowGlobalPaletteLock ?? defaults.allowGlobalPaletteLock) : false,
    maxPaletteColorsCap: isPixel ? maxPaletteColorsCap : 64,
    allowAutoOutline: isPixel ? (input?.allowAutoOutline ?? defaults.allowAutoOutline) : false,
    upscaleMode: isPixel ? 'pixel_nearest' : 'ai_hd',
    allowUiSvgLayering: isPixel ? false : (input?.allowUiSvgLayering ?? defaults.allowUiSvgLayering),
    allowSceneRelight: input?.allowSceneRelight ?? defaults.allowSceneRelight,
    allowGlobalLut: input?.allowGlobalLut ?? defaults.allowGlobalLut,
  }
}

/**
 * Clamp any Character `PixelProcessConfig` safely into the active StylePack's `StyleCapabilities`.
 * When a user disables a capability or narrows `allowedSpriteSizes` in Style Lab, downstream
 * projects gracefully converge on read/render without losing any raw AI assets.
 */
export function clampProcessConfigToCapabilities(
  cfg: PixelProcessConfig,
  caps: StyleCapabilities,
  defaultSpriteSize?: SpriteSize
): PixelProcessConfig {
  const isPixel = caps.outputMode === 'pixel'
  const allowed = caps.allowedSpriteSizes.length > 0
    ? caps.allowedSpriteSizes
    : isPixel
      ? ([96] as SpriteSize[])
      : ([256] as SpriteSize[])

  let targetSize = cfg.targetSize
  if (!allowed.includes(targetSize as SpriteSize)) {
    if (defaultSpriteSize && allowed.includes(defaultSpriteSize)) {
      targetSize = defaultSpriteSize
    } else {
      targetSize = allowed.reduce((best, cur) =>
        Math.abs(cur - cfg.targetSize) < Math.abs(best - cfg.targetSize) ? cur : best
      )
    }
  }

  const next: PixelProcessConfig = {
    ...cfg,
    outputMode: caps.outputMode,
    targetSize,
    removeBackground: caps.allowChromaKey ? cfg.removeBackground : true,
    matchAnchorColor: caps.allowAnchorLuminanceMatch ? cfg.matchAnchorColor : false,
    matchAnchorColorDirs: caps.allowAnchorLuminanceMatch ? (cfg.matchAnchorColorDirs || {}) : {},
    alignFeetBaseline: caps.allowFeetAlign ? cfg.alignFeetBaseline : true,
    quantizeToGrid: isPixel,
    sampleMethod: isPixel && caps.allowPixelSampleMethod ? cfg.sampleMethod : 'majority',
    lockGlobalPalette: isPixel && caps.allowGlobalPaletteLock ? cfg.lockGlobalPalette : false,
    maxColors: isPixel
      ? Math.max(8, Math.min(caps.maxPaletteColorsCap, cfg.maxColors || caps.maxPaletteColorsCap))
      : cfg.maxColors,
    addOutline: isPixel && caps.allowAutoOutline ? cfg.addOutline : false,
  }
  return next
}

/**
 * Sparse field-level overrides persisted on a derived child StylePack (`parentStylePackId != null`).
 * Any omitted/undefined key automatically inherits live from the parent StylePack chain.
 * Structural chassis (`artRoute`, `perspective`, `sourceRenderMode`) is always inherited from root parent.
 */
export interface StylePackOverrides {
  fusion?: Partial<Omit<StyleFusionSpec, 'artRoute'>>
  techSpecs?: Partial<Omit<StyleTechSpecs, 'perspective' | 'sourceRenderMode' | 'worldMetrics'>> & {
    worldMetrics?: Partial<WorldMetricsSpec>
  }
  bible?: Partial<StyleBible>
  capabilities?: Partial<Omit<StyleCapabilities, 'outputMode' | 'upscaleMode'>>
}

export interface StylePackRefInfo {
  id: string
  name: string
}

export interface StylePack {
  version: 1
  id: string
  name: string
  status: StylePackStatus
  createdAt: string
  updatedAt: string
  /** Optional parent StylePack ID for derived child styles (same chassis, diff overrides) */
  parentStylePackId?: string | null
  /** Sparse diff overrides stored on derived child styles */
  overrides?: StylePackOverrides
  fusion: StyleFusionSpec
  techSpecs: StyleTechSpecs
  bible: StyleBible
  /** Post-processing & output capabilities controlled by this style */
  capabilities?: StyleCapabilities
  benchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>>
  lastAudit?: StyleBenchmarkQA | null
  sourceSummary?: string
  /** Transient resolved metadata (computed by store/resolver, never required on disk) */
  parentStylePackName?: string | null
  ancestorChain?: StylePackRefInfo[]
  inheritedBenchmarkSlots?: StyleBenchmarkSlot[]
  referencedGames?: StylePackRefInfo[]
  childStylePacks?: StylePackRefInfo[]
}

export interface StylePackSummary {
  id: string
  name: string
  status: StylePackStatus
  parentStylePackId?: string | null
  parentStylePackName?: string | null
  artRoute: StyleArtRoute
  primaryMedium: StyleMediumId
  primaryGenre: StyleGenreId
  perspective: PerspectiveMode
  defaultSpriteSize: SpriteSize
  capabilities?: StyleCapabilities
  referencedGameCount?: number
  childStyleCount?: number
  updatedAt: string
  hasNeutralAnchor: boolean
  benchmarkCount: number
  previewUrl?: string
}

/**
 * Pure deterministic inheritance resolver merging an ancestor StylePack chain with sparse child overrides.
 * Works identically on backend & frontend; prevents cycles automatically.
 */
export function resolveEffectiveStylePack(
  target: StylePack,
  allById: ReadonlyMap<string, StylePack>,
  maxDepth = 8
): StylePack {
  const chain: StylePack[] = [target]
  const visited = new Set<string>([target.id])
  let cursor = target
  while (cursor.parentStylePackId && chain.length <= maxDepth) {
    const pid = cursor.parentStylePackId
    if (visited.has(pid)) break
    const parent = allById.get(pid)
    if (!parent) break
    visited.add(pid)
    chain.push(parent)
    cursor = parent
  }

  // Merge top-down from root ancestor -> ... -> target
  const root = chain[chain.length - 1]
  const artRoute = root.fusion.artRoute
  let effFusion: StyleFusionSpec = { ...root.fusion }
  let effTech: StyleTechSpecs = {
    ...root.techSpecs,
    worldMetrics: resolveWorldMetrics(root, artRoute === 'pixel'),
  }
  let effBible: StyleBible = {
    ...root.bible,
    excludedContentTags: [...(root.bible.excludedContentTags || [])],
  }
  let effCaps: StyleCapabilities = normalizeStyleCapabilities(
    artRoute,
    root.capabilities,
    effTech.defaultSpriteSize
  )
  const effBenchmarks: Partial<Record<StyleBenchmarkSlot, StyleBenchmarkSample>> = {
    ...(root.benchmarks || {}),
  }
  const ownBenchmarks = new Set<StyleBenchmarkSlot>(
    Object.keys(target.benchmarks || {}) as StyleBenchmarkSlot[]
  )

  for (let i = chain.length - 2; i >= 0; i--) {
    const child = chain[i]
    const ov = child.overrides || {}

    if (ov.fusion) {
      effFusion = {
        ...effFusion,
        ...ov.fusion,
        artRoute, // Chassis artRoute always stays locked to root ancestor
      }
    }
    if (ov.techSpecs) {
      const { worldMetrics: wmOv, ...restTech } = ov.techSpecs
      const mergedWm: WorldMetricsSpec = {
        ...resolveWorldMetrics({ fusion: effFusion, techSpecs: effTech }, artRoute === 'pixel'),
        ...(wmOv || {}),
      }
      if (typeof restTech.tileUnitPx === 'number') {
        mergedWm.tileUnitPx = restTech.tileUnitPx
      }
      effTech = {
        ...effTech,
        ...restTech,
        perspective: root.techSpecs.perspective, // Chassis perspective stays locked to root ancestor
        sourceRenderMode: root.techSpecs.sourceRenderMode,
        tileUnitPx: mergedWm.tileUnitPx,
        worldMetrics: mergedWm,
      }
    }
    if (ov.bible) {
      effBible = {
        ...effBible,
        ...ov.bible,
        excludedContentTags: ov.bible.excludedContentTags
          ? [...ov.bible.excludedContentTags]
          : [...effBible.excludedContentTags],
      }
    }
    if (ov.capabilities) {
      effCaps = normalizeStyleCapabilities(
        artRoute,
        { ...effCaps, ...ov.capabilities },
        effTech.defaultSpriteSize
      )
    } else {
      effCaps = normalizeStyleCapabilities(artRoute, effCaps, effTech.defaultSpriteSize)
    }

    for (const [slot, sample] of Object.entries(child.benchmarks || {}) as [
      StyleBenchmarkSlot,
      StyleBenchmarkSample | undefined,
    ][]) {
      if (sample) effBenchmarks[slot] = sample
    }
  }

  // Ensure defaultSpriteSize stays inside allowedSpriteSizes
  if (!effCaps.allowedSpriteSizes.includes(effTech.defaultSpriteSize)) {
    effTech = { ...effTech, defaultSpriteSize: effCaps.allowedSpriteSizes[0] }
  }

  const inheritedBenchmarkSlots = (
    Object.keys(effBenchmarks) as StyleBenchmarkSlot[]
  ).filter((slot) => !ownBenchmarks.has(slot))

  const ancestorChain: StylePackRefInfo[] = chain
    .slice(1)
    .reverse()
    .map((p) => ({ id: p.id, name: p.name }))

  const directParent = chain.length > 1 ? chain[1] : null

  return {
    ...target,
    fusion: effFusion,
    techSpecs: effTech,
    bible: effBible,
    capabilities: effCaps,
    benchmarks: effBenchmarks,
    parentStylePackName: directParent ? directParent.name : null,
    ancestorChain,
    inheritedBenchmarkSlots,
  }
}

/** Top-level Game Project container (`games/<id>/game.json`) binding an immutable StylePack ID */
export interface GameProject {
  version: 1
  id: string
  name: string
  description?: string
  /** Immutable after creation: points to a StylePack in `styles/` (live-resolved via inheritance!) */
  stylePackId: string
  colorGrade?: ColorGradeConfig
  paperDollRig?: PaperDollRigConfig
  uiHudBinding?: UiHudThemeBinding
  lastBundleAudit?: CrossAssetStyleAudit | null
  lastOpenedCharacterId?: string | null
  lastOpenedSceneId?: string | null
  createdAt: string
  updatedAt: string
}

export interface GameProjectSummary {
  id: string
  name: string
  description?: string
  stylePackId: string
  stylePackName: string
  styleArtRoute: StyleArtRoute
  stylePerspective: PerspectiveMode
  styleParentName?: string | null
  counts: {
    characters: number
    modularBodies: number
    modularParts: number
    scenes: number
    props: number
    uiAssets: number
    total: number
  }
  previewUrl?: string
  createdAt: string
  updatedAt: string
}

export const DEFAULT_STYLE_FUSION: StyleFusionSpec = {
  artRoute: 'hd_2d',
  primaryMedium: 'anime_cel',
  secondaryAccent: 'none',
  mediumPrimaryWeight: 80,
  primaryGenre: 'medieval_fantasy',
  secondaryGenre: 'none',
  genrePrimaryWeight: 75,
  lightingAngle: 'top_left_45',
  mood: 'vibrant_heroic',
  fusionNote: '',
}

export const DEFAULT_STYLE_TECH_SPECS: StyleTechSpecs = {
  perspective: 'topdown_34',
  sourceRenderMode: 'hd_2d_art',
  defaultSpriteSize: 256,
  tileUnitPx: 64,
  worldMetrics: { ...DEFAULT_HD_WORLD_METRICS },
}

export function getStyleMediumMeta(id: StyleMediumId) {
  return STYLE_MEDIUM_OPTIONS.find((m) => m.id === id) || STYLE_MEDIUM_OPTIONS[0]
}

/** Deterministic local compiler turning orthogonal 3-layer fusion selections into a baseline pure StyleBible */
export function buildStyleBibleFromFusion(
  fusion: StyleFusionSpec,
  techSpecs: StyleTechSpecs,
  existingExcludedTags: string[] = []
): StyleBible {
  const med = getStyleMediumMeta(fusion.primaryMedium)
  const accent = STYLE_ACCENT_OPTIONS.find((a) => a.id === fusion.secondaryAccent)
  const g1 = STYLE_GENRE_OPTIONS.find((g) => g.id === fusion.primaryGenre) || STYLE_GENRE_OPTIONS[0]
  const g2 =
    fusion.secondaryGenre !== 'none'
      ? STYLE_GENRE_OPTIONS.find((g) => g.id === fusion.secondaryGenre)
      : undefined
  const light =
    STYLE_LIGHTING_OPTIONS.find((l) => l.id === fusion.lightingAngle) || STYLE_LIGHTING_OPTIONS[0]
  const mood = STYLE_MOOD_OPTIONS.find((m) => m.id === fusion.mood) || STYLE_MOOD_OPTIONS[0]

  const isPixel = fusion.artRoute === 'pixel'
  const wMed = Math.max(55, Math.min(100, Math.round(fusion.mediumPrimaryWeight || 80)))
  const wGen = Math.max(55, Math.min(100, Math.round(fusion.genrePrimaryWeight || 75)))

  const renderingCraft =
    accent && accent.id !== 'none' && wMed < 100
      ? `Primary (${wMed}%): ${med.promptEn}; Secondary nuance (${100 - wMed}%): ${accent.promptEn}.${fusion.fusionNote?.trim() ? ` Fusion note: ${fusion.fusionNote.trim()}.` : ''}`
      : `${med.promptEn}.${fusion.fusionNote?.trim() ? ` Fusion note: ${fusion.fusionNote.trim()}.` : ''}`

  const lineworkRules = isPixel
    ? 'Crisp 1px selective dark-tinted pixel outlines around outer silhouettes; internal folds use hue-shifted shadow pixels rather than heavy black lines; zero soft anti-aliased blur.'
    : fusion.primaryMedium === 'realistic_stylized' || fusion.primaryMedium === 'hand_painted'
      ? 'Restrained fine dark-tinted outer edge definition for game readability; internal forms modeled primarily by painterly value and color-hold lines rather than heavy black outlines.'
      : 'Clean dark-tinted outer contour (strongest on outer silhouette, thinner on internal anatomy/folds, color-hold on minor seams; avoid flat harsh pure #000000).'

  const proportionAndScale =
    fusion.primaryMedium === 'chibi_vector'
      ? `Consistent 2.5-to-3 head chibi game proportions targeting ${techSpecs.defaultSpriteSize}px character height (${techSpecs.tileUnitPx}px world tile scale) with bold readable limbs and silhouette.`
      : fusion.primaryMedium === 'realistic_stylized'
        ? `Grounded 5.5-to-6.5 head semi-realistic RPG proportions targeting ${techSpecs.defaultSpriteSize}px character height (${techSpecs.tileUnitPx}px world tile scale) with crisp game-camera readability.`
        : isPixel
          ? `Consistent 3.5-to-4.5 head heroic pixel RPG proportions targeting ${techSpecs.defaultSpriteSize}px sprite grid (${techSpecs.tileUnitPx}px world tile unit) with identical texel density across all assets.`
          : `Consistent 5-to-5.5 head heroic 2D game proportions targeting ${techSpecs.defaultSpriteSize}px character height (${techSpecs.tileUnitPx}px world tile scale) with crisp limb separation.`

  const worldMotifs =
    g2 && g2.id !== g1.id && wGen < 100
      ? `Primary world flavor (${wGen}%): ${g1.promptEn}; Blended secondary world flavor (${100 - wGen}%): ${g2.promptEn}.`
      : g1.promptEn

  return {
    renderingCraft,
    lineworkRules,
    lightingAndShading: light.promptEn,
    proportionAndScale,
    materialLanguage: isPixel
      ? 'Distinct material read via pixel ramp spacing: tight bright specular pixels for metal/gems, soft 2-step hue-shifted bands for cloth/leather, matte textured clusters for stone/wood.'
      : 'Clear material contrast through rendering craft only: crisp stepped specular highlights on metal/jade, layered fold planes on fabric/leather, matte organic grain on wood/stone — independent of specific costume colors.',
    valueHierarchy:
      'Strict gameplay readability hierarchy: characters & interactive pickups use full value contrast and crispest outer contours; environment tiles/backgrounds recede with 20-35% lower contrast/saturation and soft/no heavy outer outlines; UI elements stay flat orthographic and low-noise.',
    colorDiscipline: `${mood.promptEn}. Each individual character or biome chooses its own distinct 60-30-10 local palette while sharing this universal shadow temperature and contrast envelope.`,
    worldMotifs,
    negativeStyleRules: isPixel
      ? 'blurry painterly gradients, mixels of inconsistent pixel size, photographic noise, ground shadow, fake checkerboard, watermark, text labels'
      : 'pixel blocks, retro pixelation, photorealistic photography, inconsistent brushwork, sketchy rough lines, ground shadow, fake checkerboard, watermark, text labels',
    excludedContentTags: [...existingExcludedTags],
  }
}

export function stylePackToLegacyCharacterStyle(pack: StylePack): PixelArtStyle {
  return getStyleMediumMeta(pack.fusion.primaryMedium).legacyStyle
}

export interface StyleExtractResult {
  suggestedName: string
  fusion: StyleFusionSpec
  techSpecs: StyleTechSpecs
  bible: StyleBible
  estimatedCostUsd: number
}

export interface StyleBenchmarkResult {
  pack: StylePack
  generatedSlots: StyleBenchmarkSlot[]
  failedSlots?: {
    slot: StyleBenchmarkSlot
    labelZh: string
    message: string
    isQuotaError?: boolean
  }[]
  skippedSlots?: StyleBenchmarkSlot[]
  abortedByQuota?: boolean
  quotaWarning?: string
  audit: StyleBenchmarkQA | null
  estimatedCostUsd: number
}

export interface SyncExportFilePayload {
  relativePath: string
  encoding: 'base64' | 'utf8'
  content: string
}

export interface SyncExportResult {
  ok: boolean
  outputDir: string
  writtenFiles: { relativePath: string; bytes: number }[]
  syncedAt: string
}

// --- Phase 2: Modular Character Workshop (Base Body -> Outfit/Weapon Parts & Icons -> AI Fusion Composition) ---

export type ModularBodyType =
  | 'female_standard'
  | 'male_standard'
  | 'heavy_warrior'
  | 'agile_youth'

export type ModularPartSlot = 'outfit' | 'weapon_main' | 'head' | 'back_or_offhand'

export const MODULAR_PART_SLOTS: readonly ModularPartSlot[] = [
  'outfit',
  'weapon_main',
  'head',
  'back_or_offhand',
] as const

export interface ModularBodyTypeMeta {
  id: ModularBodyType
  label: string
  desc: string
  promptEn: string
}

export const MODULAR_BODY_TYPE_OPTIONS: readonly ModularBodyTypeMeta[] = [
  {
    id: 'female_standard',
    label: '标准女性素体',
    desc: '均衡修长身形，适配骑士/法师/游侠',
    promptEn:
      'balanced athletic adult female base character mannequin with clean natural shoulder-to-hip proportions',
  },
  {
    id: 'male_standard',
    label: '标准男性素体',
    desc: '挺拔匀称身形，适配剑士/游侠/术士',
    promptEn:
      'balanced athletic adult male base character mannequin with structured shoulders and clean straight legs',
  },
  {
    id: 'heavy_warrior',
    label: '健壮重装素体',
    desc: '宽肩厚背体格，适配重甲战士/矮人/兽人',
    promptEn:
      'broad-shouldered muscular heavyweight warrior base character mannequin with sturdy torso and strong planted stance',
  },
  {
    id: 'agile_youth',
    label: '娇小少年素体',
    desc: '轻巧灵动身形，适配刺客/学徒/精灵少年',
    promptEn:
      'slender agile youthful base character mannequin with slightly more compact height and light nimble proportions',
  },
] as const

export interface ModularPartSlotMeta {
  id: ModularPartSlot
  label: string
  shortLabel: string
  desc: string
  placeholder: string
  extractHint: string
  promptDisplayEn: string
  composeRuleEn: string
}

export const MODULAR_PART_SLOT_OPTIONS: readonly ModularPartSlotMeta[] = [
  {
    id: 'outfit',
    label: '服饰 / 护甲整套',
    shortLabel: '服饰',
    desc: '上装、下装、腰带与战靴整套，立体悬空无头展示，兼作防具图标',
    placeholder: '例：墨绿与深褐皮质游侠猎装，带黄铜搭扣腰带、护臂与深棕长靴',
    extractHint: '护甲、长袍、衣裤与靴子整套服饰',
    promptDisplayEn:
      'standalone full character outfit / armor set presented cleanly front-facing on an invisible ghost mannequin (complete torso garment/armor, sleeves, waist belt, trousers/skirt, and boots aligned naturally in full front view, hollow open neck collar and cuffs, ZERO human head, ZERO face, ZERO skin, ZERO hands)',
    composeRuleEn:
      'dress the Base Body completely in this exact outfit/armor set — faithfully matching every color block, trim, emblem, belt, sleeve, and boot while wrapping fabric folds and armor plates naturally around the Base Body silhouette with authentic contact occlusion shadows',
  },
  {
    id: 'weapon_main',
    label: '主手武器',
    shortLabel: '主手武器',
    desc: '独立完整居中呈现，既可直接当背包武器图标，融合时自动转为右手自然握持',
    placeholder: '例：银钢符文长剑，十字金护手镶嵌发光翡翠晶石，深蓝缠皮剑柄',
    extractHint: '角色手持的主武器（长枪/长剑/法杖/长弓等）',
    promptDisplayEn:
      'standalone single game weapon presented cleanly in isolation at an iconic 35-degree diagonal angle (blade/tip pointing upper-right, handle/pommel lower-left) filling ~80% of the square frame with crisp iconic silhouette readable down to 32px–64px inventory icons, ZERO hands, ZERO character, ZERO stand or ground shadow',
    composeRuleEn:
      'equip this exact weapon naturally into the character’s OWN ANATOMICAL RIGHT HAND (on the VIEWER’S LEFT side of the image), re-orienting the weapon to a grounded upright or battle-ready heroic vertical grip with the character’s right-hand fingers curled realistically around the handle; preserve every blade shape, hilt guard, gem, and proportion faithfully',
  },
  {
    id: 'head',
    label: '头饰 / 头盔',
    shortLabel: '头饰',
    desc: '头盔、冠冕、法师帽或特色发饰，独立居中呈现兼作头部装备图标',
    placeholder: '例：暗银飞翼骑士额冠，额心镶嵌菱形冰蓝水晶',
    extractHint: '头盔、帽子、发冠或头饰',
    promptDisplayEn:
      'standalone headgear / helmet / hat / crown presented cleanly front-facing in isolation centered in the square frame (~72% fill), crisp readable silhouette suitable for RPG inventory icons, ZERO human face, ZERO hair mannequin, ZERO neck or body',
    composeRuleEn:
      'wear this exact headgear / helmet / crown naturally positioned on top of or over the Base Body’s head, matching head curvature, hair tucking, and subtle brow cast shadow without changing the Base Body’s head scale',
  },
  {
    id: 'back_or_offhand',
    label: '披风 / 副手 / 背饰',
    shortLabel: '披风/副手',
    desc: '披风、斗篷、纹章盾、箭袋或悬浮魔典，独立完整展示兼作装备图标',
    placeholder: '例：绯红金边长披风配双肩金扣，或精钢鸢盾、精灵羽箭袋',
    extractHint: '披风、斗篷、副手盾牌、法典或背饰',
    promptDisplayEn:
      'standalone cape / cloak / off-hand shield / quiver / grimoire / wings presented cleanly front-facing in isolation centered in the square frame (~76% fill), crisp unobstructed iconic silhouette ready for RPG inventory icons, ZERO character body or hands',
    composeRuleEn:
      'attach this exact cape/cloak/back-accessory cleanly behind the character’s shoulders and torso (flowing naturally behind the arms and legs with collar clasps resting over the shoulders), OR if it is an off-hand shield/grimoire/lantern, hold it cleanly in the character’s OWN ANATOMICAL LEFT HAND (on the VIEWER’S RIGHT side)',
  },
] as const

export function getModularBodyTypeMeta(id: ModularBodyType): ModularBodyTypeMeta {
  return MODULAR_BODY_TYPE_OPTIONS.find((b) => b.id === id) || MODULAR_BODY_TYPE_OPTIONS[0]
}

export function getModularPartSlotMeta(slot: ModularPartSlot): ModularPartSlotMeta {
  return MODULAR_PART_SLOT_OPTIONS.find((s) => s.id === slot) || MODULAR_PART_SLOT_OPTIONS[0]
}

export interface ModularBaseBody {
  version: 1
  id: string
  name: string
  stylePackId: string | null
  bodyType: ModularBodyType
  prompt: string
  skinTone?: string
  hairStyle?: string
  sourceSummary?: string
  scaleClass?: CharacterScaleClass
  heightScale?: number
  imageFile: string
  imageUrl?: string
  createdAt: string
  updatedAt: string
}

export interface ModularEquipmentPart {
  version: 1
  id: string
  name: string
  slot: ModularPartSlot
  stylePackId: string | null
  prompt: string
  paletteNote?: string
  sourceSummary?: string
  extractedFromProjectId?: string | null
  imageFile: string
  imageUrl?: string
  createdAt: string
  updatedAt: string
}

export interface ModularEquippedPartSummary {
  id: string
  name: string
  imageUrl?: string
}

export interface ModularRecipe {
  baseBodyId: string
  baseBodyName?: string
  baseBodyImageUrl?: string
  equippedPartIds: Partial<Record<ModularPartSlot, string>>
  equippedPartSummaries?: Partial<Record<ModularPartSlot, ModularEquippedPartSummary>>
  faceHairNote?: string
  dressingNote?: string
}

export type ModularComposeMode = 'full_dress' | 'swap_slot'

export interface ModularFusionAudit {
  proportionLockScore: number
  fusionNaturalnessScore: number
  partFidelityScore: number
  passed: boolean
  missingParts: string[]
  summary: string
  suggestions: string[]
}

export interface AssetHistorySnapshot {
  id: string
  targetFile: string
  label: string
  createdAt: string
}

export interface ModularCompositeRecord {
  version: 1
  id: string
  name: string
  mode: ModularComposeMode
  stylePackId: string | null
  imageFile: string
  imageUrl?: string
  interactionId: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  recipe: ModularRecipe
  audit: ModularFusionAudit | null
  linkedProjectId?: string | null
  createdAt: string
  updatedAt: string
}

export interface ModularComposeResult {
  imageDataUrl: string
  interactionId: string
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  recipe: ModularRecipe
  audit: ModularFusionAudit | null
  estimatedCostUsd: number
  /** Automatically persisted composite record in `modular/composites/<id>/` so paid fusions are never lost */
  composite?: ModularCompositeRecord
}

// --- Phase 3: Scene Workshop (Master Scene -> Nano Banana 3 Layer Decomposition + Seamless Tiles + In-Scene Playtest) ---

export type SceneAspectRatio = '16:9' | '1:1'

export type SceneLayerRole = 'ground_base' | 'background' | 'midground' | 'foreground' | 'prop'

export const SCENE_LAYER_ROLE_LABELS_ZH: Record<SceneLayerRole, string> = {
  ground_base: '底层地形',
  background: '远景背景',
  midground: '中景建筑/地形',
  foreground: '前景遮挡',
  prop: '独立物件',
}

/** Fixed high-contrast flat RGB palette for Stage 0 `part_seg` semantic partition maps (layers 0..5). */
export const SCENE_PART_SEG_PALETTE: readonly {
  hex: string
  nameEn: string
  rgb: readonly [number, number, number]
}[] = [
  { hex: '#2563EB', nameEn: 'PURE COBALT BLUE', rgb: [37, 99, 235] },
  { hex: '#16A34A', nameEn: 'PURE EMERALD GREEN', rgb: [22, 163, 74] },
  { hex: '#EF4444', nameEn: 'PURE VERMILION RED', rgb: [239, 68, 68] },
  { hex: '#EAB308', nameEn: 'PURE CANARY YELLOW', rgb: [234, 179, 8] },
  { hex: '#A855F7', nameEn: 'PURE AMETHYST PURPLE', rgb: [168, 85, 247] },
  { hex: '#06B6D4', nameEn: 'PURE CYAN', rgb: [6, 182, 212] },
] as const

export interface SceneBiomePreset {
  id: string
  label: string
  desc: string
  masterPrompt: string
  tilePrompt: string
}

export const SCENE_BIOME_PRESETS: readonly SceneBiomePreset[] = [
  {
    id: 'forest_ruins',
    label: '晨雾古林遗迹',
    desc: '青苔石阶、古树与远景拱门',
    masterPrompt:
      '晨雾缭绕的奇幻古林石阶遗迹：前景为宽阔平整可通行青苔石板广场，中景左右两侧分布风化石柱、古树树干与矮石栏，远景隐约可见藤蔓缠绕的神殿石拱门，柔和散射天光，层次分明',
    tilePrompt:
      '风化青灰色古石板地面，石缝间点缀克制的青苔与细碎干土，色彩柔和不抢前景角色',
  },
  {
    id: 'xianxia_courtyard',
    label: '仙侠青石庭院',
    desc: '云纹石阶、松柏与飞檐亭台',
    masterPrompt:
      '云雾山巅的东方仙侠青石庭院：前景为宽阔平缓的云纹青石地坪，中景两侧立有古松、青铜香炉与石灯笼，远景为飞檐木构楼阁与远山云海，青绿淡雅克制色阶',
    tilePrompt:
      '淡雅青灰云纹雕花石砖地面，接缝均匀平整，微带润泽青苔与零星松针，低对比退让',
  },
  {
    id: 'dungeon_sanctum',
    label: '暗黑古墓石厅',
    desc: '裂纹地砖、残柱与壁炉火盆',
    masterPrompt:
      '沉静肃穆的地下圣殿石厅：前景为宽阔磨损深灰方砖地面，中景分布古老雕花石柱、微光壁灯火盆与散落石阶，远景为深邃拱形回廊，冷灰暗调配合克制暖火光',
    tilePrompt:
      '古老磨损深灰石室方砖地面，缝隙有细微裂纹与尘土，柔和暗调无强高光干扰角色',
  },
  {
    id: 'cyber_alley',
    label: '雨夜赛博街区',
    desc: '湿润沥青、金属栈桥与霓虹招牌',
    masterPrompt:
      '细雨过后的近未来赛博街区：前景为宽阔平整微湿深灰金属拼接路面，中景两侧为工业金属管道、机能配电箱与克制发光的霓虹灯柱，远景为朦胧高楼剪影，冷蓝暗调低噪点',
    tilePrompt:
      '微湿深炭灰工业金属防滑地砖与沥青拼接地面，接缝规整，低对比度微弱冷蓝环境反光',
  },
] as const

export interface SceneLayerPlanItem {
  id: string
  index: number
  label: string
  role: SceneLayerRole
  isOpaque: boolean
  parallaxSpeed: number
  inFrontOfCharacter: boolean
  /** Mutually exclusive list of scene objects assigned ONLY to this layer */
  keepObjects: string[]
  /** Foreground/occluding objects that MUST be removed cleanly from this layer */
  removeObjects: string[]
  /** Continuous background/terrain surface to seamlessly inpaint behind removed objects */
  inpaintHint: string
  /** Assigned flat RGB color hex in Stage 0 `part_seg` semantic partition map */
  semanticColorHex?: string
}

export interface SceneDecompositionPlan {
  layerCount: number
  rationale: string
  layers: SceneLayerPlanItem[]
  createdAt: string
}

export interface SceneLayerOverlapPair {
  layerAId: string
  layerALabel: string
  layerBId: string
  layerBLabel: string
  overlapPixels: number
  /** Overlap pixels divided by the smaller layer's opaque pixel count (0..1) */
  overlapRatio: number
}

export interface SceneLayerPixelMetrics {
  /** Max pairwise opaque-pixel overlap ratio across transparent layers (0..1) */
  maxPairOverlapRatio: number
  /** Layer pairs exceeding warning threshold */
  overlapPairs: SceneLayerOverlapPair[]
  /** Transparent-expected layer IDs that failed native alpha transparency check */
  nonTransparentLayerIds: string[]
  /** Mean absolute pixel diff (0..1, lower is closer) between 0-offset recomposite and master */
  recompositeDiffRatio: number | null
  /** Optional raw recomposite diff before optical anchoring (for quantifying anchoring gain) */
  rawRecompositeDiffRatio?: number | null
  /** Whether optical anchoring was applied to lock visible pixels back to Master RGB */
  opticalAnchoringApplied?: boolean
  /** Whether pure-Node $0 safe semantic gating from Stage 0 `part_seg` was applied */
  semanticGateApplied?: boolean
  /** Fraction of candidate transparent-layer opaque pixels trimmed by safe semantic gating */
  semanticGateTrimmedRatio?: number
  /** Deterministic 0..100 cleanliness score derived from alpha hygiene, overlap, and recomposite diff */
  objectiveCleanlinessScore: number
}

export interface SceneAuditAutoAction {
  type: 'regenerate_layer'
  layerId: string
  layerLabel: string
  severity: 'blocker' | 'major' | 'minor'
  reason: string
  instruction: string
}

export interface SceneLayerAsset {
  id: string
  index: number
  label: string
  role: SceneLayerRole
  file: string
  imageUrl?: string
  /** True for opaque base plate (Layer 0); false for native transparent RGBA layers */
  isOpaque: boolean
  transparentRatio: number
  /** Suggested parallax depth speed (0.45 = distant bg, 1.0 = walkable ground, 1.2 = near foreground) */
  parallaxSpeed: number
  visible: boolean
  /** Render in front of the playable character during in-scene walk test */
  inFrontOfCharacter: boolean
  /** Mutually exclusive extraction recipe retained for targeted single-layer regeneration */
  keepObjects?: string[]
  removeObjects?: string[]
  inpaintHint?: string
  semanticColorHex?: string
  updatedAt: string
}

export interface ScenePropCutout {
  id: string
  name: string
  prompt: string
  file: string
  imageUrl?: string
  createdAt: string
}

export interface SceneReadabilityAudit {
  styleCohesionScore: number
  figureGroundScore: number
  layerCleanlinessScore: number
  passed: boolean
  strictPass?: boolean
  summary: string
  suggestions: string[]
  /** Actionable targeted regeneration recommendations surfaced as one-click fix buttons */
  autoActions?: SceneAuditAutoAction[]
  /** Deterministic pixel-level overlap & alpha metrics computed locally via pngjs ($0) */
  pixelMetrics?: SceneLayerPixelMetrics | null
}

export interface SceneDecomposeResult {
  scene: SceneProject
  layerCount: number
  plannedLayerCount: number
  audit: SceneReadabilityAudit | null
  estimatedCostUsd: number
  failedLayers?: { layerId: string; label: string; message: string; isQuotaError?: boolean }[]
  skippedLayers?: { layerId: string; label: string }[]
  abortedByQuota?: boolean
  quotaWarning?: string
}

export type RelightMoodId = 'off' | 'golden' | 'candle' | 'moon'

export interface RelightMapsInfo {
  /** Relative path to tangent-space normal map PNG (e.g. `relight/normals.png`) */
  normalFile?: string
  normalUrl?: string
  /** Relative path to packed 2-channel+flag PNG (`R=depth, G=metalness, B=skinFlag 0/255`) */
  depthMetalFile?: string
  depthMetalUrl?: string
  updatedAt?: string
}

export interface SeamlessTileSeamMetrics {
  /** Horizontal wrap seam ratio (edge jump / interior step; 1.0 ideal, <= 1.6 seamless) */
  scoreX: number
  /** Vertical wrap seam ratio (edge jump / interior step; 1.0 ideal, <= 1.6 seamless) */
  scoreY: number
  /** Worst-axis seam ratio `max(scoreX, scoreY)` */
  overallScore: number
  /** True when overallScore <= 1.6 */
  passed: boolean
  verdict: 'seamless' | 'minor_seam' | 'visible_seam'
  measuredAt: string
}

export type SceneAutoTileMode = 'island_3x3' | 'platform_3tile'

export interface SceneAutoTileAsset {
  mode: SceneAutoTileMode
  prompt: string
  file: string
  imageUrl?: string
  cols: number
  rows: number
  updatedAt: string
}

export interface SceneProject {
  version: 1
  id: string
  name: string
  stylePackId: string | null
  perspective: PerspectiveMode
  aspectRatio: SceneAspectRatio
  masterPrompt: string
  tilePrompt: string
  /** Optional scene-specific vertical hero capacity override (defaults to StylePack worldMetrics.sceneHeightHeroes) */
  sceneHeightHeroes?: number
  /** Optional tile coverage span in world tiles (defaults to StylePack worldMetrics.tileSpanUnits) */
  tileSpanUnits?: number
  masterFile?: string
  masterUrl?: string
  tileFile?: string
  tileUrl?: string
  /** Pure-Node ($0) wrap-boundary seam smoothness metrics for `tile.png` */
  tileSeamMetrics?: SeamlessTileSeamMetrics | null
  /** Optional 3x3 island auto-tile or 3-tile side-scrolling platform kit */
  autoTile?: SceneAutoTileAsset | null
  /** Saved 0-offset recomposited PNG of current layers for instant Master vs Re-Composite visual QA */
  recompositedFile?: string
  recompositedUrl?: string
  /** Saved 3-panel [Master | Recomposite | 5x Diff Heatmap] sheet for VLM & user inspection */
  diffHeatmapFile?: string
  diffHeatmapUrl?: string
  /** Saved Stage 0 flat-color semantic partition map (`part_seg.png`) guiding & gating layer splits */
  partSegFile?: string
  partSegUrl?: string
  /** Optional HD-2D PBR relighting map pair (`normals.png` + packed `depth_metal.png`) */
  relightMaps?: RelightMapsInfo | null
  /** Saved mutually-exclusive depth plan produced before per-layer extraction */
  decompositionPlan?: SceneDecompositionPlan | null
  layers: SceneLayerAsset[]
  props: ScenePropCutout[]
  lastAudit?: SceneReadabilityAudit | null
  createdAt: string
  updatedAt: string
}

export interface SceneProjectSummary {
  id: string
  name: string
  stylePackId: string | null
  aspectRatio: SceneAspectRatio
  hasMaster: boolean
  hasTile: boolean
  layerCount: number
  propCount: number
  masterUrl?: string
  tileUrl?: string
  updatedAt: string
}

// ============================================================================
// Phase 4: Prop & Icon Workshop (World Pickups / Inventory Icons / Skill Icons)
// ============================================================================

export type PropIconCategory = 'world_prop' | 'inventory_icon' | 'skill_icon' | 'vfx_sheet'

export type SkillIconFraming = 'full_bleed' | 'transparent_emblem'

export type PropRarityTier = 'none' | 'common' | 'rare' | 'epic' | 'legendary'

export interface WorldPropHeightPreset {
  id: string
  label: string
  ratio: number
  desc: string
}

export const WORLD_PROP_HEIGHT_PRESETS: readonly WorldPropHeightPreset[] = [
  { id: 'pickup', label: '小型拾取 (0.28H)', ratio: 0.28, desc: '药水瓶、金币袋、宝石、地上卷轴' },
  { id: 'interactable', label: '交互中件 (0.55H)', ratio: 0.55, desc: '宝箱、木桶、火盆、营地篝火' },
  { id: 'human_scale', label: '齐人设施 (1.05H)', ratio: 1.05, desc: '路标牌、石碑、水晶柱、工作台' },
  { id: 'landmark', label: '建筑地标 (2.20H)', ratio: 2.2, desc: '风化石柱、古树、祭坛拱门、雕像' },
] as const

export const PROP_ICON_CATEGORY_META: Record<
  PropIconCategory,
  {
    id: PropIconCategory
    label: string
    shortLabel: string
    desc: string
    defaultVariantHint: string
    variantExamples: readonly string[]
  }
> = {
  world_prop: {
    id: 'world_prop',
    label: '地图掉落物与交互物件',
    shortLabel: '地图物件',
    desc: '继承游戏同视角（3/4俯视/等距），透明底无烘焙阴影，可放在场景中与角色同屏交互',
    defaultVariantHint: '宝箱盖子完全打开，内部散发出柔和温暖的金色宝藏光芒与金币',
    variantExamples: [
      '宝箱打开状态，盖子掀开，内部溢出温暖金光与财宝',
      '机关/灯笼激活点亮状态，符文散发青蓝色能量微光',
      '资源点已采集枯竭状态，主体保留但水晶/草药已被采空',
    ],
  },
  inventory_icon: {
    id: 'inventory_icon',
    label: '背包物品图标',
    shortLabel: '背包图标',
    desc: '正视微斜大剪影（单焦点原则 + 左上主光），32px/64px 清晰可读，本地动态套用 5 档稀有度框',
    defaultVariantHint: '强化升级高阶形态：增加精致符文金边与克制灵光特效，剪影保持清晰可辨',
    variantExamples: [
      '强化高阶形态：器身浮现柔和符文微光与精致金饰升级感',
      '空瓶/消耗完状态：造型与角度不变，内部液体已喝空',
      '破损/陈旧变体：材质增加轻微裂纹与古旧战损质感',
    ],
  },
  skill_icon: {
    id: 'skill_icon',
    label: '技能与 Buff 图标',
    shortLabel: '技能图标',
    desc: '高对比动态能量与核心符号，支持「方框满绘技能图」或「透明纹章徽记」，冷却栏一眼辨识',
    defaultVariantHint: '技能觉醒/二阶形态：能量烈度提升，外环浮现金色觉醒符文与更强高光对比',
    variantExamples: [
      '技能觉醒二阶形态：核心符文升级并增加更耀眼的爆发光效',
      '冷却/蓄力前兆形态：同构图但收敛为沉稳微光蓄势状态',
      '被动印记强化版：增加外圈菱形魔法结界纹饰',
    ],
  },
  vfx_sheet: {
    id: 'vfx_sheet',
    label: '2D 软透明特效与动态小件',
    shortLabel: '特效序列帧',
    desc: '发挥 Nano Banana 3 原生柔边半透明 Alpha 优势，一次生成 6/8 帧烟雾、火焰、刀光、幽灵或旋转金币等单行序列帧，自动连通域切齐帧格',
    defaultVariantHint: '切换元素配色变体（如烈焰改冰霜/暗影紫炎），保持相同爆发节奏与帧格位置',
    variantExamples: [
      '冰霜元素变体：火焰/能量改冷冽冰蓝与晶莹雪芒，节奏与帧位不变',
      '暗影紫炎变体：能量主体改为深紫暗焰与苍白核心高光',
      '圣光金色变体：改为温暖金白圣光粒子与柔和光晕',
    ],
  },
} as const

export interface PropIconPreset {
  id: string
  category: PropIconCategory
  label: string
  desc: string
  prompt: string
  paletteNote: string
  rarityHint: PropRarityTier
  framing?: SkillIconFraming
  suggestedVariant?: string
}

export const PROP_ICON_PRESETS: readonly PropIconPreset[] = [
  // World Pickups & Interactables
  {
    id: 'ancient_chest',
    category: 'world_prop',
    label: '符文秘银宝箱',
    desc: '经典关底交互宝箱，支持一键生成打开态',
    prompt:
      '一座包覆雕花银边与深蓝宝石锁扣的坚固木铁奇幻宝箱（关闭状态），造型圆润结实、轮廓清晰',
    paletteNote: '深胡桃木主色、冷银包边辅色、青蓝符文宝石点缀',
    rarityHint: 'epic',
    suggestedVariant: '宝箱盖子完全打开，内部盛满闪亮金币与温暖圣光溢出，宝箱机身位置与视角保持完全一致',
  },
  {
    id: 'rune_shrine_crystal',
    category: 'world_prop',
    label: '遗迹传送水晶柱',
    desc: '可交互场景节点，熄灭态 → 激活发光态',
    prompt:
      '矗立在青苔石座上的古遗迹魔法水晶柱，顶部悬浮半透明棱晶（未激活沉睡状态），轮廓简洁大方',
    paletteNote: '风化青灰石座、暗青晶石主体、克制青苔点缀',
    rarityHint: 'rare',
    suggestedVariant: '水晶柱完全激活点亮，顶部棱晶悬浮微抬并散发清澈青蓝圣光，石座符文同步亮起，底座位置完全不变',
  },
  {
    id: 'loot_coin_pouch',
    category: 'world_prop',
    label: '鼓囊金币袋与散币',
    desc: '地面战利品掉落物，32-64px 一眼可见',
    prompt:
      '系着红绳的鼓囊厚帆布金币袋，袋口微微敞开露出几枚厚实大金币，整体重心扎实、剪影鲜明',
    paletteNote: '暖棕帆布、亮金硬币、绯红系绳点缀',
    rarityHint: 'common',
    suggestedVariant: '金币袋散发淡淡金色拾取光晕与几颗细小星芒，主体造型位置保持不变',
  },
  // Inventory Icons
  {
    id: 'crimson_hp_potion',
    category: 'inventory_icon',
    label: '绯红生命药剂',
    desc: '经典大肚药瓶 + 细瓶口高辨识剪影',
    prompt:
      '一只晶莹剔透的圆腹玻璃生命药水瓶，细长瓶颈塞着软木塞与金色颈环，内部盛满约八分满鲜亮红宝石色药液并带一颗气泡高光',
    paletteNote: '鲜亮红宝石药液主色、通透白玻高光、暖金颈环点缀',
    rarityHint: 'common',
    suggestedVariant: '高阶大回复药剂形态：瓶颈增加小翼金饰，瓶内红宝石药液透出柔和金色灵光',
  },
  {
    id: 'ancient_boss_key',
    category: 'inventory_icon',
    label: '圣殿秘银钥匙',
    desc: '45° 斜放，钥匙环与齿形轮廓极清晰',
    prompt:
      '一把精雕细琢的奇幻圣殿秘银大钥匙，45 度斜角展示，顶部为醒目的镂空十字星纹环柄并镶嵌青蓝宝石，钥匙齿廓粗壮鲜明',
    paletteNote: '亮银主体、深钢蓝阴影、青蓝宝石高光',
    rarityHint: 'rare',
  },
  {
    id: 'arcane_scroll',
    category: 'inventory_icon',
    label: '古代传送卷轴',
    desc: '羊皮卷轴 + 蓝紫火漆封印',
    prompt:
      '一卷斜放的古朴羊皮魔法卷轴，两端为精致暗金木轴，中部系着青蓝色绸带与醒目发光符文火漆印章，卷边轮廓利落干净',
    paletteNote: '暖羊皮纸主色、深金木轴辅色、亮青符文印章点缀',
    rarityHint: 'rare',
  },
  {
    id: 'dragon_heart_gem',
    category: 'inventory_icon',
    label: '龙心烈焰魔晶',
    desc: '粗切面宝石核心，高阶强化材料图标',
    prompt:
      '一颗多切面棱形烈焰魔晶宝石，外部由三片简洁暗金爪托环抱，中心透出炽热琥珀橙红核心光芒，切面干净利落无杂乱碎纹',
    paletteNote: '炽热橙红宝石主色、暗金爪托辅色、暖白核心高光',
    rarityHint: 'legendary',
  },
  // Skill & Buff Icons
  {
    id: 'skill_flame_slash',
    category: 'skill_icon',
    label: '炽焰弧光斩',
    desc: '高对比火焰剑气弧线，主动攻击技能',
    prompt:
      '一道极具冲击力的半月形炽焰剑气弧光斜劈过深暗火烬背景，核心为灼热金白亮刃、外沿翻涌橙红烈焰轨迹，构图饱满一眼识别为火系斩击技能',
    paletteNote: '深炭暗底、炽橙烈焰中调、耀眼金白刃光焦点',
    rarityHint: 'epic',
    framing: 'full_bleed',
    suggestedVariant: '觉醒二阶形态：双道交错炽焰斩击弧光，中心爆发金色十字星芒与更强能量烈度',
  },
  {
    id: 'skill_holy_aegis',
    category: 'skill_icon',
    label: '圣光庇护盾',
    desc: '透明纹章防御/护盾 Buff 图标',
    prompt:
      '一枚醒目对称的圣光鸢形守护盾牌纹章，盾面浮现简洁金色圣光十字与外环清澈护盾光弧，造型凝练有力，适合 32-64px 技能栏与 Buff 图标',
    paletteNote: '圣洁亮金与象牙白主色、天青能量光弧辅色',
    rarityHint: 'rare',
    framing: 'transparent_emblem',
  },
  {
    id: 'skill_frost_nova',
    category: 'skill_icon',
    label: '极寒冰环爆发',
    desc: '冰蓝六角雪晶冲击波，控制类技能',
    prompt:
      '一颗锐利清晰的冰晶六芒星核向外迸发霜蓝冲击光环与几枚醒目冰棱碎片，背景为深邃寒夜蓝，强冷暖明暗对比，无细碎杂点',
    paletteNote: '深寒夜蓝底、清冽冰蓝中调、纯白晶核高光',
    rarityHint: 'rare',
    framing: 'full_bleed',
  },
  // 2D Soft-Alpha VFX & Critter Sprite Sheets
  {
    id: 'vfx_fireball_burst',
    category: 'vfx_sheet',
    label: '炽焰火球爆裂',
    desc: '蓄能→膨胀爆裂→柔边余烟消散（原生半透明）',
    prompt:
      '2D RPG 火球命中爆裂特效序列帧：从第 1 帧炽热橘金小火核聚能、中段炸开明亮金白核心与翻涌橙红火团、到尾帧化作柔和半透明浅灰青烟缓缓消散',
    paletteNote: '耀眼金白核心、炽橙烈焰中调、柔和半透明深暖烟雾尾迹',
    rarityHint: 'none',
    framing: 'transparent_emblem',
  },
  {
    id: 'vfx_sword_slash',
    category: 'vfx_sheet',
    label: '青莲弧光斩击',
    desc: '起手微芒→高速半月斩弧→轻盈消散',
    prompt:
      '2D 动作游戏挥剑斩击特效序列帧：从起手纤细青白刃芒、急速拉出一道饱满锋利的半月形青蓝剑气弧光、再顺势衰减为碎裂半透明微光星屑',
    paletteNote: '纯白锋利刃芯、清澈天青剑气主弧、半透明冰蓝光尾',
    rarityHint: 'none',
    framing: 'transparent_emblem',
  },
  {
    id: 'vfx_ghost_smoke',
    category: 'vfx_sheet',
    label: '幽灵浮烟消散',
    desc: '验证柔边半透明 Alpha 过渡的飘浮小幽灵/毒雾',
    prompt:
      '一只灵动可爱的半透明青蓝色魔法小幽灵轻盈上下浮游循环动画：边缘带柔和羽化半透明灵气雾气与尾巴波浪摆动，中间呈通透发光主体',
    paletteNote: '通透幽蓝荧光主色、纯白核心微光、羽化半透明青雾边缘',
    rarityHint: 'none',
    framing: 'transparent_emblem',
  },
  {
    id: 'vfx_gold_coin_spin',
    category: 'vfx_sheet',
    label: '旋转拾取金币',
    desc: '经典 RPG 地面战利品 360° 顺滑旋转循环',
    prompt:
      '一枚厚实精美的奇幻大金币 360 度原地匀速自转无缝循环动画：正面星纹→45° 侧转→侧面亮金薄边→背面纹章→转回正面，伴随克制高光扫过',
    paletteNote: '亮金硬币主体、暖琥珀暗面、清脆纯白高光闪点',
    rarityHint: 'none',
    framing: 'transparent_emblem',
  },
] as const

export interface PropIconReadabilityAudit {
  silhouetteScore: number
  smallSizeReadabilityScore: number
  styleCohesionScore: number
  passed: boolean
  summary: string
  suggestions: string[]
}

export interface PropIconVariant {
  id: string
  label: string
  prompt: string
  file: string
  imageUrl?: string
  createdAt: string
}

export interface PropIconAsset {
  version: 1
  id: string
  name: string
  category: PropIconCategory
  framing: SkillIconFraming
  rarityHint: PropRarityTier
  prompt: string
  paletteNote?: string
  stylePackId: string | null
  perspective: PerspectiveMode
  isPixelStyle: boolean
  /** For `world_prop`: persisted target height relative to standard adult hero (1.0H), e.g. 0.55 for chest, 2.2 for pillar */
  worldHeightRatio?: number
  /** For `vfx_sheet`: single-row uniform sprite sheet grid metadata */
  sheetCols?: number
  sheetRows?: number
  frameCount?: number
  fps?: number
  file: string
  imageUrl?: string
  variants: PropIconVariant[]
  lastAudit?: PropIconReadabilityAudit | null
  createdAt: string
  updatedAt: string
}

// ============================================================================
// Phase 5: UI Workshop (9-Slice Panels / Buttons / Resource Bars / Action Slots)
// ============================================================================

export type UiAssetCategory = 'panel' | 'button' | 'bar_frame' | 'slot_frame'

export type UiOutputMode = 'png_rgba' | 'svg_layering'

/** Normalized 9-slice border margins (0.04 .. 0.44 of tightly-cropped asset width/height) */
export interface NineSliceMargins {
  left: number
  right: number
  top: number
  bottom: number
}

export const UI_CATEGORY_META: Record<
  UiAssetCategory,
  {
    id: UiAssetCategory
    label: string
    shortLabel: string
    aspectRatio: '1:1' | '4:3' | '16:9' | '4:1'
    defaultMargins: NineSliceMargins
    desc: string
  }
> = {
  panel: {
    id: 'panel',
    label: '九宫格弹窗 / 对话面板',
    shortLabel: '九宫格面板',
    aspectRatio: '4:3',
    defaultMargins: { left: 0.22, right: 0.22, top: 0.24, bottom: 0.24 },
    desc: '纯平面 0° 对称四角纹饰 + 干净直边 + 低噪点暗底承字区，支持任意宽高 9-Slice 无损拉伸',
  },
  button: {
    id: 'button',
    label: '9-Slice 游戏按钮',
    shortLabel: '游戏按钮',
    aspectRatio: '16:9',
    defaultMargins: { left: 0.24, right: 0.24, top: 0.26, bottom: 0.26 },
    desc: '对称横向圆角/切角牌匾，中部留空承字，本地 $0 自动派生 Normal / Hover / Pressed / Disabled 四态',
  },
  bar_frame: {
    id: 'bar_frame',
    label: '血条 / 蓝条外框',
    shortLabel: '血条外框',
    aspectRatio: '4:1',
    defaultMargins: { left: 0.14, right: 0.14, top: 0.24, bottom: 0.24 },
    desc: '原生 4:1 超宽中空凹槽外框（不浪费纵向画幅、不烘焙红蓝填充），引擎动态叠加血量条与受击白色尾迹',
  },
  slot_frame: {
    id: 'slot_frame',
    label: '技能栏 / 背包方格槽',
    shortLabel: '技能/背包槽',
    aspectRatio: '1:1',
    defaultMargins: { left: 0.22, right: 0.22, top: 0.22, bottom: 0.22 },
    desc: '1:1 对称正方形槽位框，低噪点深色槽底，直接承接阶段 2 装备与阶段 4 道具/技能图标',
  },
} as const

export interface UiAssetPreset {
  id: string
  category: UiAssetCategory
  label: string
  desc: string
  prompt: string
  paletteNote: string
}

export const UI_ASSET_PRESETS: readonly UiAssetPreset[] = [
  // Panels
  {
    id: 'rpg_dialog_panel',
    category: 'panel',
    label: '圣殿秘银对话框面板',
    desc: '对称雕花银金四角 + 深蓝夜幕承字底，百搭剧情对话与背包窗口',
    prompt:
      '一块对称规整的奇幻 RPG 九宫格弹窗面板：四个边角带有精致克制的秘银与淡金骑士卷草纹包角，四条边框平直均匀无居中凸起装饰，内部为沉静低噪点的深靛蓝半哑光底面，方便叠加白色剧情文字',
    paletteNote: '深靛夜蓝承字底、冷银边框主体、淡金角饰点缀',
  },
  {
    id: 'parchment_codex_panel',
    category: 'panel',
    label: '典雅石木任务面板',
    desc: '深木边框 + 古典暖棕内衬，适合任务日志与图鉴窗口',
    prompt:
      '一块纯平面对称的 RPG 任务书窗口九宫格面板：均匀厚实的深胡桃木与古铜包角边框，四边平直可无缝拉伸，内部为干净低噪点的深暖灰棕纯平底面，零花纹干扰文字',
    paletteNote: '深暖灰棕底面、深胡桃木框、古铜角饰',
  },
  // Buttons
  {
    id: 'primary_cta_button',
    category: 'button',
    label: '秘银金边主确认按钮',
    desc: '醒目斜切牌匾按钮，本地自动派生 4 种交互态',
    prompt:
      '一枚纯平面正视的奇幻 RPG 横向长条按钮：对称斜切冷银与暖金双层精致边框，左右两端有简洁菱形金属收口，内部为饱满均匀的深海青蓝渐变底面，表面干净无文字、无图标',
    paletteNote: '深海青蓝按钮底、亮银金边、顶部微弱高光线',
  },
  {
    id: 'secondary_stone_button',
    category: 'button',
    label: '沉稳铁灰次级按钮',
    desc: '适合取消、返回与次级页签切换',
    prompt:
      '一枚纯平面正视的奇幻 RPG 横向次级按钮：细密均匀的深钢灰金属切角边框，内部为沉稳炭灰哑光底面，左右完全对称，无任何文字与符号',
    paletteNote: '深炭灰底面、冷钢灰边框、微弱淡蓝内边线',
  },
  // Resource Bars
  {
    id: 'hero_hp_bar_frame',
    category: 'bar_frame',
    label: '骑士徽记长条血框',
    desc: '横向镂空长槽 + 对称双端金属护翼，承接动态 HP/MP 填充',
    prompt:
      '一条纯平面正视的 RPG 角色横向血条外框组件：左右两端为对称精致的冷银与淡金护翼包头，上下边框细窄平直，中间是一整条干净笔直的深暗空槽轨道，不画任何红色或蓝色填充液体，零数字零文字',
    paletteNote: '冷银与淡金外框、极暗中空槽底',
  },
  // Action Slots
  {
    id: 'action_skill_slot',
    category: 'slot_frame',
    label: '符文秘银技能方槽',
    desc: '1:1 对称方格，完美嵌套阶段 4 技能与阶段 2 装备图标',
    prompt:
      '一枚纯平面正视的 1:1 正方形奇幻 RPG 技能与背包格框：四边均匀利落的秘银切角边框，四角有细巧金色菱形铆钉点缀，中心为极简深靛暗色凹槽，内部完全空白零图标零数字',
    paletteNote: '极暗深靛槽底、冷银边框、细巧金角钉',
  },
] as const

export interface UiAssetReadabilityAudit {
  orthographicFlatnessScore: number
  textContrastScore: number
  nineSliceReadinessScore: number
  styleCohesionScore: number
  passed: boolean
  summary: string
  suggestions: string[]
}

export interface UiAsset {
  version: 1
  id: string
  name: string
  category: UiAssetCategory
  outputMode: UiOutputMode
  aspectRatio: '1:1' | '4:3' | '16:9' | '4:1'
  prompt: string
  paletteNote?: string
  stylePackId: string | null
  isPixelStyle: boolean
  file: string
  imageUrl?: string
  svgFile?: string
  svgUrl?: string
  svgGroupCount?: number
  sliceMargins: NineSliceMargins
  lastAudit?: UiAssetReadabilityAudit | null
  createdAt: string
  updatedAt: string
}

// ============================================================================
// Phase 6: Global Bundle Hub, Unified LUT Grading, Native Upscale & 2D Socket Rig
// ============================================================================

export type ColorGradePresetId =
  | 'neutral'
  | 'jrpg_sunlit'
  | 'hd2d_filmic'
  | 'dungeon_steel'
  | 'ghibli_mist'
  | 'retro_vivid'
  | 'custom'

export interface ColorGradeConfig {
  enabled: boolean
  presetId: ColorGradePresetId
  /** Warm (+100) vs Cool (-100) color temperature shift */
  temperature: number
  /** Magenta (+100) vs Green (-100) tint balance */
  tint: number
  /** Global saturation adjustment (-100..100) */
  saturation: number
  /** Global S-curve/linear contrast adjustment (-100..100) */
  contrast: number
  /** Exposure gain (-50..50) */
  exposure: number
  /** Shadow split-toning hex color */
  shadowTintHex: string
  /** Shadow split-toning strength (0..100) */
  shadowTintStrength: number
  /** Highlight split-toning hex color */
  highlightTintHex: string
  /** Highlight split-toning strength (0..100) */
  highlightTintStrength: number
  /** Extra background contrast/saturation softening on scene layer so characters & UI pop (0..100) */
  sceneRecession: number
  /** Cinematic edge vignette intensity (0..100) */
  vignette: number
}

export const DEFAULT_COLOR_GRADE_CONFIG: ColorGradeConfig = {
  enabled: false,
  presetId: 'neutral',
  temperature: 0,
  tint: 0,
  saturation: 0,
  contrast: 0,
  exposure: 0,
  shadowTintHex: '#1D2B4A',
  shadowTintStrength: 0,
  highlightTintHex: '#FFF0D4',
  highlightTintStrength: 0,
  sceneRecession: 12,
  vignette: 14,
}

export interface ColorGradePresetDefinition {
  id: Exclude<ColorGradePresetId, 'custom'>
  label: string
  desc: string
  config: ColorGradeConfig
}

export const COLOR_GRADE_PRESETS: readonly ColorGradePresetDefinition[] = [
  {
    id: 'neutral',
    label: '原片直出',
    desc: '关闭调色滤镜，保留各工坊原始直出色彩',
    config: { ...DEFAULT_COLOR_GRADE_CONFIG, enabled: false, presetId: 'neutral' },
  },
  {
    id: 'jrpg_sunlit',
    label: '日系暖阳赛璐璐',
    desc: '微暖阳光高光 + 深靛蓝暗部，角色甲胄与皮肤通透明亮',
    config: {
      enabled: true,
      presetId: 'jrpg_sunlit',
      temperature: 14,
      tint: -4,
      saturation: 10,
      contrast: 8,
      exposure: 4,
      shadowTintHex: '#1E2D52',
      shadowTintStrength: 18,
      highlightTintHex: '#FFE8B8',
      highlightTintStrength: 20,
      sceneRecession: 16,
      vignette: 16,
    },
  },
  {
    id: 'hd2d_filmic',
    label: 'HD-2D 胶片青橙',
    desc: '歧路旅人风经典暗青阴影 + 琥珀暖光 + 强烈主体景深层次',
    config: {
      enabled: true,
      presetId: 'hd2d_filmic',
      temperature: 10,
      tint: 4,
      saturation: 6,
      contrast: 18,
      exposure: 0,
      shadowTintHex: '#13314A',
      shadowTintStrength: 32,
      highlightTintHex: '#FFD599',
      highlightTintStrength: 26,
      sceneRecession: 24,
      vignette: 30,
    },
  },
  {
    id: 'dungeon_steel',
    label: '暗黑地牢冷钢',
    desc: '低饱和冷铁蓝调 + 锐利暗角，突出火把、技能与稀有度流光',
    config: {
      enabled: true,
      presetId: 'dungeon_steel',
      temperature: -22,
      tint: 6,
      saturation: -16,
      contrast: 22,
      exposure: -6,
      shadowTintHex: '#12192E',
      shadowTintStrength: 36,
      highlightTintHex: '#BFDFFF',
      highlightTintStrength: 18,
      sceneRecession: 28,
      vignette: 42,
    },
  },
  {
    id: 'ghibli_mist',
    label: '吉卜力晨雾柔光',
    desc: '轻柔和煦翡翠青绿 + 低反差空气透视，适合冒险田野与森林遗迹',
    config: {
      enabled: true,
      presetId: 'ghibli_mist',
      temperature: 8,
      tint: -12,
      saturation: 8,
      contrast: -6,
      exposure: 8,
      shadowTintHex: '#203E42',
      shadowTintStrength: 22,
      highlightTintHex: '#FFF6D8',
      highlightTintStrength: 24,
      sceneRecession: 20,
      vignette: 12,
    },
  },
  {
    id: 'retro_vivid',
    label: '复古 16-bit 鲜艳',
    desc: '高饱和脆亮对比，模拟 CRT/掌机高识别度像素色盘张力',
    config: {
      enabled: true,
      presetId: 'retro_vivid',
      temperature: 6,
      tint: 2,
      saturation: 26,
      contrast: 16,
      exposure: 2,
      shadowTintHex: '#22153D',
      shadowTintStrength: 22,
      highlightTintHex: '#FFF4C2',
      highlightTintStrength: 14,
      sceneRecession: 18,
      vignette: 10,
    },
  },
] as const

export type PaperDollSlotId = 'cloak' | 'legs' | 'chest' | 'head' | 'weapon_off' | 'weapon_main'

export interface PaperDollSocketTransform {
  /** Horizontal offset normalized to base body width (-0.6 .. 0.6) */
  x: number
  /** Vertical offset normalized to base body height (-0.6 .. 0.6) */
  y: number
  /** Uniform scale multiplier relative to base body (0.15 .. 1.6) */
  scale: number
  /** Rotation in degrees (-180 .. 180) */
  rotationDeg: number
  /** Render depth order (body sits at 0; cloak is negative; foreground weapons positive) */
  zIndex: number
  flipX?: boolean
}

export interface PaperDollRigConfig {
  baseBodyId: string | null
  equippedPartIds: Partial<Record<PaperDollSlotId, string>>
  sockets: Record<PaperDollSlotId, PaperDollSocketTransform>
}

export const DEFAULT_PAPER_DOLL_SOCKETS: Record<PaperDollSlotId, PaperDollSocketTransform> = {
  cloak: { x: 0, y: 0.04, scale: 0.88, rotationDeg: 0, zIndex: -10 },
  legs: { x: 0, y: 0.24, scale: 0.56, rotationDeg: 0, zIndex: 10 },
  chest: { x: 0, y: -0.02, scale: 0.58, rotationDeg: 0, zIndex: 20 },
  head: { x: 0, y: -0.32, scale: 0.42, rotationDeg: 0, zIndex: 30 },
  weapon_off: { x: 0.28, y: 0.05, scale: 0.48, rotationDeg: 0, zIndex: 35 },
  weapon_main: { x: -0.3, y: 0.04, scale: 0.62, rotationDeg: -8, zIndex: 40 },
}

export type UpscalableAssetKind =
  | 'character_master'
  | 'modular_body'
  | 'modular_part'
  | 'modular_composite'
  | 'scene_master'
  | 'scene_tile'
  | 'scene_prop'
  | 'prop'
  | 'prop_variant'
  | 'ui'

export type AssetUpscaleTargetSize = '2K' | '4K' | '8K' | 'pixel_2x' | 'pixel_4x'

export interface AssetLineageRef {
  module: 'style' | 'character' | 'modular' | 'scene' | 'prop' | 'ui'
  kind: string
  id: string
  name: string
  relationLabel: string
}

export interface AssetLineageSummary {
  parents: AssetLineageRef[]
  children: AssetLineageRef[]
}

export interface BundleAssetInventoryItem {
  kind: UpscalableAssetKind
  module: 'character' | 'modular' | 'scene' | 'prop' | 'ui'
  id: string
  /** Optional secondary ID (e.g. parent sceneId for `scene_prop` or parent propId for `prop_variant`) */
  parentId?: string
  name: string
  categoryLabel: string
  stylePackId: string | null
  imageUrl: string
  width: number
  height: number
  hasAlphaBorder: boolean
  isPixelStyle?: boolean
  hasSvg?: boolean
  historyCount?: number
  lineage?: AssetLineageSummary
  updatedAt: string
}

export interface OrphanCharacterProjectInfo {
  id: string
  name: string
  reason: string
  updatedAt: string
}

export interface BundleInventoryResponse {
  stylePackId: string | null
  items: BundleAssetInventoryItem[]
  orphanProjects: OrphanCharacterProjectInfo[]
  counts: {
    character: number
    modular: number
    scene: number
    prop: number
    ui: number
    total: number
  }
}

export interface CrossAssetAuditIssue {
  assetKind: UpscalableAssetKind
  module: 'character' | 'modular' | 'scene' | 'prop' | 'ui'
  assetId: string
  assetName: string
  severity: 'high' | 'medium' | 'low'
  problem: string
  fixAction: string
}

export interface CrossAssetStyleAudit {
  auditedAt: string
  stylePackId: string | null
  stylePackName: string
  assetCount: number
  overallScore: number
  characterCohesion: number
  sceneRecession: number
  propHarmony: number
  uiIntegration: number
  paletteUnity: number
  verdict: 'pass' | 'warn' | 'needs_work'
  summary: string
  issues: CrossAssetAuditIssue[]
  recommendedPresetId: Exclude<ColorGradePresetId, 'custom'>
  recommendedReason: string
  contactSheetDataUrl?: string
  /** Persisted server URL for the audit contact sheet so page reloads never lose it */
  contactSheetUrl?: string
}

export interface AssetUpscaleResult {
  assetKind: UpscalableAssetKind
  assetId: string
  beforeWidth: number
  beforeHeight: number
  afterWidth: number
  afterHeight: number
  targetSize: AssetUpscaleTargetSize
  mode?: 'ai_nb3' | 'pixel_nearest'
  imageUrl: string
  estimatedCostUsd: number
}

export type AssetManageAction =
  | 'rename'
  | 'rebind_style'
  | 'restore_latest_snapshot'
  | 'delete'
  | 'cleanup_orphans'

export interface AssetManageResult {
  ok: boolean
  action: AssetManageAction
  message: string
  /** When `delete` is blocked because downstream assets reference this item (`force !== true`) */
  blockedByReferences?: AssetLineageRef[]
  deletedCount?: number
}
