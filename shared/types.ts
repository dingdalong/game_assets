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
export type WalkEngineMode = 'video_omni' | 'keyframe_image'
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

/** Official unit price (USD) for a single gemini-nano-banana-3 image call ($30 / 1M output image tokens) */
export function estimateImageUnitUsd(imageSize: GeminiImageSize): number {
  if (imageSize === '4K') return 0.1134
  if (imageSize === '2K') return 0.0504
  return 0.0336
}

/** Official unit price (USD) for a gemini-omni-1.2-flash video call (output video + optional reference input tokens) */
export function estimateVideoUnitUsd(
  resolution: GeminiVideoResolution,
  durationSec = 3,
  inputRefs?: { multiViewRef?: boolean; motionTemplate?: boolean }
): number {
  const perSec = resolution === '360p' ? 0.023 : resolution === '1080p' ? 0.104 : 0.07
  // Official Omni 1.2 Flash input price: $1.50/1M tokens (multi-view 768x256 ≈ 560 tok, 3s template ≈ 1800 tok)
  const inputExtra =
    (inputRefs?.multiViewRef ? 0.0008 : 0) + (inputRefs?.motionTemplate ? 0.0027 : 0)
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
  /** Visual rendering standard for 3D motion reference videos: 3D shaded clay mannequin (recommended for Omni) vs industry OpenPose COCO-18 skeleton */
  motionRenderStyle?: MotionRenderStyle
  /** Optional base64 PNG/JPG data URL uploaded as user visual reference */
  referenceImageDataUrl?: string | null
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
  /** Downsample high-res AI output into crisp logical pixel grid */
  quantizeToGrid: boolean
  /** Target pixel sprite canvas size */
  targetSize: SpriteSize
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
  /** Whether multi-view turnaround / master identity reference image was attached during video generation */
  usedIdentityRef?: boolean
  /** Whether a built-in motion reference video template was attached during Omni video generation */
  usedMotionTemplate?: boolean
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

export type SyncExportPreset = 'godot4' | 'unity_phaser' | 'all'

export interface SyncExportConfig {
  targetDir: string
  preset: SyncExportPreset
  createSubfolder: boolean
}

export interface StudioWorkspaceConfig {
  defaultSyncExport: SyncExportConfig
  lastOpenedProjectId?: string | null
}

export type ProjectHistoryKind = 'master' | 'anchor' | 'action_dir'

export interface ProjectHistoryEntry {
  id: string
  kind: ProjectHistoryKind
  label: string
  createdAt: string
  direction?: Direction8
  actionType?: ActionType
  cols?: number
  rows?: number
  frameCount?: number
  hasVideo?: boolean
  previewUrl: string
}

export interface ProjectActionStripRef {
  file: string
  cols: number
  rows: number
  frameCount: number
  videoFile?: string
  startNorm?: number
  periodNorm?: number
}

export interface ProjectAssetIndex {
  hasMaster: boolean
  hasTurnaround: boolean
  anchors: Partial<Record<Direction8, string>>
  actions: Record<ActionType, Partial<Record<Direction8, ProjectActionStripRef>>>
  overrides: Record<ActionType, Partial<Record<Direction8, Record<number, string>>>>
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
  assets: ProjectAssetIndex
  history: ProjectHistoryEntry[]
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
  actionCounts: Record<string, number>
  historyCount: number
  previewUrl?: string
  lastSyncedAt?: string
  lastSyncedDir?: string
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
