/**
 * Game art style tag presets, dimension metadata, 6-category rules,
 * 7-slot benchmark metadata, and fixed control-variable test subjects.
 *
 * Single source of truth consumed by both frontend (TagBoard autocomplete,
 * StartStep / IterateStep / BenchmarkStep UI) and backend (styleDirector,
 * promptBlocks, stylePackStore starter packs).
 */

import {
  normalizeStyleCapabilities,
  PERSPECTIVE_LABELS_ZH,
  resolveWorldMetrics,
  type StyleArtRoute,
  type StyleAssetCategory,
  type StyleBenchmarkSlot,
  type StyleDimensionId,
  type StylePack,
  type StyleTag,
  type StyleTagStrength,
} from './types.js'

export interface StyleDimensionMeta {
  id: StyleDimensionId
  group: 'craft' | 'world' | 'avoid'
  groupLabel: string
  label: string
  desc: string
  /** Whether this dimension is scored (0-100) by Gemini during iteration review */
  scored: boolean
}

export const STYLE_DIMENSIONS: readonly StyleDimensionMeta[] = [
  {
    id: 'medium',
    group: 'craft',
    groupLabel: '怎么画（全游戏统一）',
    label: '画法媒介',
    desc: '整体工艺：赛璐璐、厚涂、水墨、HD-2D 像素、扁平矢量等',
    scored: true,
  },
  {
    id: 'linework',
    group: 'craft',
    groupLabel: '怎么画（全游戏统一）',
    label: '线条',
    desc: '有无描边、外轮廓与内部线粗细、线色偏向',
    scored: true,
  },
  {
    id: 'lighting',
    group: 'craft',
    groupLabel: '怎么画（全游戏统一）',
    label: '明暗光照',
    desc: '阴影分层、主光方向、暗部冷暖与边缘光',
    scored: true,
  },
  {
    id: 'color',
    group: 'craft',
    groupLabel: '怎么画（全游戏统一）',
    label: '色彩',
    desc: '饱和度上限、整体色温、色数限制与色相偏移',
    scored: true,
  },
  {
    id: 'proportion',
    group: 'craft',
    groupLabel: '怎么画（全游戏统一）',
    label: '造型比例',
    desc: '头身比、整体几何倾向（圆润/棱角）、五官与肢体夸张度',
    scored: true,
  },
  {
    id: 'texture',
    group: 'craft',
    groupLabel: '怎么画（全游戏统一）',
    label: '质感细节',
    desc: '笔触颗粒、信息密度、金属/布料/石木材质表现',
    scored: true,
  },
  {
    id: 'world',
    group: 'world',
    groupLabel: '世界感（软约束）',
    label: '题材世界观',
    desc: '纹样、建筑形制、服饰工艺与器物母题',
    scored: true,
  },
  {
    id: 'mood',
    group: 'world',
    groupLabel: '世界感（软约束）',
    label: '氛围',
    desc: '画面情绪基调（治愈、暗黑、热血、典雅等）',
    scored: true,
  },
  {
    id: 'avoid',
    group: 'avoid',
    groupLabel: '画法禁忌',
    label: '画法禁忌',
    desc: '禁止出现的渲染质感与画法毛病（与内容防抄黑名单分开）',
    scored: false,
  },
] as const

export const SCORED_STYLE_DIMENSIONS: readonly StyleDimensionMeta[] = STYLE_DIMENSIONS.filter(
  (d) => d.scored
)

export const STYLE_DIMENSION_BY_ID: Readonly<Record<StyleDimensionId, StyleDimensionMeta>> =
  Object.fromEntries(STYLE_DIMENSIONS.map((d) => [d.id, d])) as Record<
    StyleDimensionId,
    StyleDimensionMeta
  >

export interface StyleCategoryMeta {
  id: StyleAssetCategory
  label: string
  shortLabel: string
  desc: string
  anchorSlot: StyleBenchmarkSlot
  defaultRuleZh: string
  defaultRuleEn: string
}

export const STYLE_ASSET_CATEGORIES: readonly StyleCategoryMeta[] = [
  {
    id: 'portrait',
    label: '立绘',
    shortLabel: '立绘',
    desc: '对话框、选角、抽卡与宣传用高清角色插画',
    anchorSlot: 'portrait',
    defaultRuleZh: '细节与材质渲染拉满，允许富有张力的动态半身/全身姿势，眼神与面部刻画清晰',
    defaultRuleEn:
      'ASSET CATEGORY RULE (CHARACTER PORTRAIT / ILLUSTRATION): Maximize facial expression clarity, hair/fabric craftsmanship, and layered rendering finish; expressive dynamic framing is encouraged while keeping a crisp readable silhouette on 100% pure native transparent RGBA background with ZERO text or UI borders.',
  },
  {
    id: 'character',
    label: '游戏内角色',
    shortLabel: '小人',
    desc: '地图中行走战斗的可玩角色、NPC 与体模',
    anchorSlot: 'neutral_char',
    defaultRuleZh: '缩小也看得清、0° 正面站姿、肢体分离、透明底零投影、细节适度简化',
    defaultRuleEn:
      'ASSET CATEGORY RULE (IN-GAME PLAYABLE CHARACTER / NPC SPRITE): Occupy the highest gameplay readability tier — crispest outer silhouette separation, simplified readable clothing planes that stay legible when scaled down, clear limb separation, 100% native transparent RGBA background with ZERO floor/drop shadow. Give each character its OWN distinct 60-30-10 local color palette while sharing global shadow temperature and craft.',
  },
  {
    id: 'scene',
    label: '场景',
    shortLabel: '场景',
    desc: '地图地砖、环境场景与背景分层',
    anchorSlot: 'scene_tile',
    defaultRuleZh: '饱和度与对比度比角色降 20~35%，描边弱化，满铺无缝拼接且零角色/文字',
    defaultRuleEn:
      'ASSET CATEGORY RULE (ENVIRONMENT / SEAMLESS GROUND TILE): Recede behind characters — compress contrast and saturation 20–35% softer than characters, use soft internal shading/color-hold lines with ZERO heavy dark outer borders, fill 100% edge-to-edge seamlessly with even diffuse lighting and ZERO characters, UI frames, or text.',
  },
  {
    id: 'prop',
    label: '道具',
    shortLabel: '道具',
    desc: '地图掉落物、场景互动摆件与特效序列帧',
    anchorSlot: 'prop_item',
    defaultRuleZh: '与场景保持同一镜头视角和材质高光语言，透明底零投影、轮廓清晰',
    defaultRuleEn:
      'ASSET CATEGORY RULE (WORLD PROP / INTERACTABLE PICKUP): Match the exact material specular language, brushwork/pixel density, and game camera perspective of the Style Pack with a clean readable outer contour, centered on 100% native transparent RGBA background with ZERO cast shadow or baked ground plane.',
  },
  {
    id: 'icon',
    label: '图标',
    shortLabel: '图标',
    desc: '背包物品图标、装备图标与技能/状态图标',
    anchorSlot: 'icon_item',
    defaultRuleZh: '正面/3/4 大剪影单焦点，32~128px 小尺寸一眼可认，轮廓利落高对比',
    defaultRuleEn:
      'ASSET CATEGORY RULE (INVENTORY / SKILL ICON): Iconic front or 3/4 display angle with ONE unmistakable dominant silhouette and bold simplified shapes that stay instantly readable at 32px–128px; crisp outer separation contour and strong internal value contrast, centered cleanly with ~11% margin and ZERO baked UI slot frame, rarity border, or text.',
  },
  {
    id: 'ui',
    label: 'UI',
    shortLabel: 'UI',
    desc: '面板、按钮、血条、槽位框等平面界面组件',
    anchorSlot: 'ui_frame',
    defaultRuleZh: '严格正交纯平面零透视，边框呼应世界观工艺，内部留白干净不抢文字',
    defaultRuleEn:
      'ASSET CATEGORY RULE (2D FLAT GAME UI): Strict flat orthographic 2D front view (ZERO 3D camera perspective), symmetrical clean 9-slice stretchable geometry inheriting ONLY the worldbuilding trim and material craft of the Style Pack, calm low-noise interior ready for legible text overlay, ZERO letters/numbers/text inside, 100% native transparent RGBA outside the frame.',
  },
] as const

export const STYLE_CATEGORY_BY_ID: Readonly<Record<StyleAssetCategory, StyleCategoryMeta>> =
  Object.fromEntries(STYLE_ASSET_CATEGORIES.map((c) => [c.id, c])) as Record<
    StyleAssetCategory,
    StyleCategoryMeta
  >

export interface StyleBenchmarkSlotMeta {
  slot: StyleBenchmarkSlot
  category: StyleAssetCategory
  labelZh: string
  shortLabel: string
  badge: string
  /** True when the slot's active version directly serves as the downstream anchor for its category */
  isDownstreamAnchor: boolean
  promptLabel: string
  placeholder: string
  defaultPromptEn: string
}

export const STYLE_BENCHMARK_SLOT_METAS: readonly StyleBenchmarkSlotMeta[] = [
  {
    slot: 'portrait',
    category: 'portrait',
    labelZh: '角色立绘样板',
    shortLabel: '立绘',
    badge: '立绘样板图',
    isDownstreamAnchor: true,
    promptLabel: '立绘样板描述（建议中性旅人/学徒以检验纯画风）',
    placeholder: '沉静旅人见习生半身至大腿立绘（素雅深灰蓝布袍、短发、自然微侧站姿）',
    defaultPromptEn:
      'A three-quarter bust-to-thigh portrait of a calm neutral traveler apprentice in unadorned muted slate-taupe layered travel tunic and simple leather shoulder strap, short plain dark-brown hair, clear expressive eyes, relaxed composed pose, zero flashy emblems or ornate weapons',
  },
  {
    slot: 'neutral_char',
    category: 'character',
    labelZh: '小人 · 中立标杆',
    shortLabel: '中立小人',
    badge: '角色样板图',
    isDownstreamAnchor: true,
    promptLabel: '中立标杆小人（素朴无特色，下游角色工坊样板）',
    placeholder: '朴素中性灰褐旅人（短棕发、素布外衣与简朴皮靴，无华丽配色）',
    defaultPromptEn:
      'A plain neutral traveler apprentice standing calmly in unadorned muted stone-grey and warm-taupe simple tunic, plain leather belt, and simple travel boots, short plain dark-brown hair, empty relaxed hands, zero ornate accessories or flashy colors',
  },
  {
    slot: 'contrast_char',
    category: 'character',
    labelZh: '小人 · 反差防抄',
    shortLabel: '反差防抄',
    badge: '防抄质检（非样板）',
    isDownstreamAnchor: false,
    promptLabel: '反差防抄小人（越不像参考图越能测出是否串味）',
    placeholder: '戴圆框铜眼镜的绿皮矮人炼金术士（补丁橄榄马甲，手持琥珀药瓶）',
    defaultPromptEn:
      'A stout short-bearded green-skinned goblin alchemist wearing round brass spectacles, patched olive-ochre vest, holding a small glowing amber glass vial in the right hand and a worn satchel at the hip',
  },
  {
    slot: 'scene_tile',
    category: 'scene',
    labelZh: '场景无缝地砖',
    shortLabel: '场景地砖',
    badge: '场景样板图',
    isDownstreamAnchor: true,
    promptLabel: '无缝地面切片描述',
    placeholder: '风化石板路与细碎青苔无缝地面贴图',
    defaultPromptEn:
      'A seamless edge-to-edge game ground tile with weathered flagstone paving, subtle moss tufts along cracks, and muted earth pebbles matching the game world motifs',
  },
  {
    slot: 'prop_item',
    category: 'prop',
    labelZh: '场景道具样本',
    shortLabel: '场景道具',
    badge: '道具样板图',
    isDownstreamAnchor: true,
    promptLabel: '地图道具 / 拾取物描述',
    placeholder: '铁箍补给木箱与旁侧密封玻璃药水瓶',
    defaultPromptEn:
      'A sturdy banded wooden supply chest with a forged metal clasp and a small sealed glass elixir bottle resting cleanly beside it',
  },
  {
    slot: 'icon_item',
    category: 'icon',
    labelZh: '背包与技能图标',
    shortLabel: '图标',
    badge: '图标样板图',
    isDownstreamAnchor: true,
    promptLabel: '背包 / 技能图标描述（32~128px 可读性样本）',
    placeholder: '斜 45° 摆放的圆润翡翠魔力药瓶，软木塞与醒目玻璃高光',
    defaultPromptEn:
      'An iconic 3/4 diagonal faceted emerald mana potion flask with a chunky cork stopper, glowing teal liquid meniscus, and clean forged collar — bold single-focus silhouette readable at 32px–64px, ZERO frame or background',
  },
  {
    slot: 'ui_frame',
    category: 'ui',
    labelZh: 'UI 弹窗边框',
    shortLabel: 'UI 边框',
    badge: 'UI 样板图',
    isDownstreamAnchor: true,
    promptLabel: 'UI 弹窗边框描述',
    placeholder: '对称花纹空矩形九宫格状态窗边框（内部留空无文字）',
    defaultPromptEn:
      'A clean empty rectangular 9-slice RPG dialog/status window frame with symmetrical ornamental corners and a calm dark low-noise interior ready for readable game text (ZERO text inside)',
  },
] as const

export const STYLE_BENCHMARK_SLOTS: readonly StyleBenchmarkSlot[] = STYLE_BENCHMARK_SLOT_METAS.map(
  (m) => m.slot
)

export const STYLE_BENCHMARK_META_BY_SLOT: Readonly<
  Record<StyleBenchmarkSlot, StyleBenchmarkSlotMeta>
> = Object.fromEntries(STYLE_BENCHMARK_SLOT_METAS.map((m) => [m.slot, m])) as Record<
  StyleBenchmarkSlot,
  StyleBenchmarkSlotMeta
>

export function categoryToAnchorSlot(category: StyleAssetCategory): StyleBenchmarkSlot {
  return STYLE_CATEGORY_BY_ID[category].anchorSlot
}

/**
 * Fixed control-variable test subjects per category used during the restoration iteration loop.
 * Keeping subjects constant across consecutive rounds ensures visual comparison and CSD score
 * deltas reflect real tag improvements rather than random subject variance.
 * - Single-category focus mode generates BOTH subjects (2 images, ~$0.07/round).
 * - Multi-category mixed mode generates subject [0] per selected category.
 */
export interface IterationTestSubject {
  key: string
  labelZh: string
  promptEn: string
}

export const DEFAULT_ITERATION_SUBJECTS: Record<StyleAssetCategory, readonly [IterationTestSubject, IterationTestSubject]> = {
  portrait: [
    {
      key: 'portrait_a',
      labelZh: '立绘测试 A · 学者',
      promptEn:
        'A bust-to-waist portrait of a composed middle-aged cartographer wearing a slate-teal collared vest, brass monocle cord, neatly tied dark hair, holding a rolled brass compass tube, calm expression',
    },
    {
      key: 'portrait_b',
      labelZh: '立绘测试 B · 铁匠',
      promptEn:
        'A bust-to-waist portrait of a sturdy young blacksmith apprentice with soot-smudged cheek, heavy olive-brown canvas apron over rolled-sleeve linen shirt, holding a small forged hammer over one shoulder, confident grin',
    },
  ],
  character: [
    {
      key: 'character_a',
      labelZh: '小人测试 A · 斥候',
      promptEn:
        'A full-body front-facing game sprite of a nimble forest scout wearing a hooded olive poncho, leather bracers, simple quiver on the back, sturdy ankle boots, neutral idle stance',
    },
    {
      key: 'character_b',
      labelZh: '小人测试 B · 炼金矮人',
      promptEn:
        'A full-body front-facing game sprite of a stout bearded goblin alchemist with round brass goggles, patched ochre vest, carrying a corked amber glass flask and worn leather pouch',
    },
  ],
  scene: [
    {
      key: 'scene_a',
      labelZh: '场景测试 A · 石板庭院',
      promptEn:
        'A seamless top-down game environment tile of weathered stone courtyard paving with worn grout lines, sparse moss tufts, and scattered tiny pebbles, even diffuse lighting',
    },
    {
      key: 'scene_b',
      labelZh: '场景测试 B · 林间土路',
      promptEn:
        'A seamless top-down game environment tile of a packed earth woodland path bordered by layered clover, fallen dry leaves, and small smooth roots, soft receding contrast',
    },
  ],
  prop: [
    {
      key: 'prop_a',
      labelZh: '道具测试 A · 补给箱',
      promptEn:
        'A sturdy iron-banded wooden supply crate with a heavy latch and coiled hemp rope resting neatly on top, isolated game prop',
    },
    {
      key: 'prop_b',
      labelZh: '道具测试 B · 石雕路灯',
      promptEn:
        'A weathered carved-stone waystone lantern pedestal with a warm glowing amber crystal core inside a wrought-iron cage, isolated game prop',
    },
  ],
  icon: [
    {
      key: 'icon_a',
      labelZh: '图标测试 A · 药水瓶',
      promptEn:
        'An iconic diagonal ruby-red healing potion bottle with a wide round glass belly, thick cork stopper, and crisp specular sheen, bold readable 32px-64px silhouette',
    },
    {
      key: 'icon_b',
      labelZh: '图标测试 B · 古铜钥匙',
      promptEn:
        'An iconic diagonal ornate antique bronze skeleton key with a bold geometric bow ring and chunky teeth, high-contrast silhouette readable at small inventory sizes',
    },
  ],
  ui: [
    {
      key: 'ui_a',
      labelZh: 'UI 测试 A · 状态弹窗框',
      promptEn:
        'A clean symmetrical flat orthographic rectangular 9-slice RPG dialog panel frame with decorative corner brackets and a calm dark low-noise center, ZERO text',
    },
    {
      key: 'ui_b',
      labelZh: 'UI 测试 B · 血条与按钮条',
      promptEn:
        'A clean flat orthographic horizontal RPG status bar frame with ornate endcaps and an empty recessed meter track ready for dynamic fill, ZERO text or numbers',
    },
  ],
}

// ============================================================================
// Curated Game Art Style Tag Presets (10–16 per dimension)
// ============================================================================

export interface StyleTagPreset {
  id: string
  dimension: StyleDimensionId
  label: string
  promptEn: string
  defaultStrength: StyleTagStrength
  routeHint?: StyleArtRoute
}

export const STYLE_TAG_PRESETS: readonly StyleTagPreset[] = [
  // --- 1. medium (画法媒介) ---
  {
    id: 'preset_med_anime_cel',
    dimension: 'medium',
    label: '日系赛璐璐',
    promptEn: 'crisp 2D hand-drawn Japanese anime cel-shaded game art with clean stepped shading',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_med_hand_painted',
    dimension: 'medium',
    label: '厚涂手绘',
    promptEn: 'stylized hand-painted 2D digital illustration with rich volumetric painterly brushwork',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_med_cartoon_paint',
    dimension: 'medium',
    label: '欧美卡通厚涂',
    promptEn: 'bold Western stylized cartoon game art with chunky graphic shapes and sculpted painterly planes',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_med_ink_wash',
    dimension: 'medium',
    label: '国风水墨设色',
    promptEn: 'refined Chinese ink-wash and mineral-pigment 2D game art with layered translucent washes',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_med_watercolor',
    dimension: 'medium',
    label: '水彩绘本',
    promptEn: 'storybook gouache and watercolor 2D game illustration with gentle pigment edges',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_med_flat_vector',
    dimension: 'medium',
    label: '扁平矢量插画',
    promptEn: 'clean modern 2D vector game art with crisp geometric color blocks and smooth curves',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_med_semi_realistic',
    dimension: 'medium',
    label: '半写实精绘',
    promptEn: 'semi-realistic commercial 2D RPG game illustration with grounded form modeling and refined polish',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_med_comic_ink',
    dimension: 'medium',
    label: '美漫硬派描边',
    promptEn: 'graphic comic-book 2D game art with bold black shadow spotting and crisp hatching accents',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_med_hd2d_pixel',
    dimension: 'medium',
    label: 'HD-2D 高精像素',
    promptEn: 'high-definition 32-bit HD-2D RPG pixel art with rich multi-tone hue-shifted pixel clusters',
    defaultStrength: 'dominant',
    routeHint: 'pixel',
  },
  {
    id: 'preset_med_16bit_pixel',
    dimension: 'medium',
    label: '16-bit 经典像素',
    promptEn: 'authentic 16-bit SNES/GBA indie pixel art with crisp readable clusters and clean shading ramps',
    defaultStrength: 'dominant',
    routeHint: 'pixel',
  },
  {
    id: 'preset_med_retro_pixel',
    dimension: 'medium',
    label: '复古掌机限色像素',
    promptEn: 'compact retro handheld 8-bit/16-bit pixel art with tight disciplined color ramps and bold clusters',
    defaultStrength: 'dominant',
    routeHint: 'pixel',
  },
  {
    id: 'preset_med_modern_indie_pixel',
    dimension: 'medium',
    label: '现代独立像素',
    promptEn: 'modern indie pixel art (Eastward / Sea of Stars craft) with expressive silhouettes and luminous shading',
    defaultStrength: 'dominant',
    routeHint: 'pixel',
  },

  // --- 2. linework (线条) ---
  {
    id: 'preset_line_thick_dark',
    dimension: 'linework',
    label: '粗深色外描边',
    promptEn: 'bold uniform dark-tinted outer silhouette outline with noticeably thinner interior detail lines',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_line_clean_ink',
    dimension: 'linework',
    label: '利落细墨线',
    promptEn: 'clean crisp dark-tinted ink linework with consistent medium-fine weight and sharp corners',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_line_colored_selout',
    dimension: 'linework',
    label: '彩色选择性描边',
    promptEn: 'selective color-tinted outlines (selout) that darken local hues instead of harsh pure black',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_line_lineless',
    dimension: 'linework',
    label: '无描边纯色块',
    promptEn: 'lineless painting relying purely on crisp edge contrast and value separation without drawn outlines',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_line_brush_taper',
    dimension: 'linework',
    label: '毛笔顿挫勾线',
    promptEn: 'expressive calligraphic ink outlines with tapered thick-to-thin brush inflection',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_line_pencil_sketch',
    dimension: 'linework',
    label: '铅笔手绘感线条',
    promptEn: 'organic slightly textured hand-drawn pencil/charcoal contour lines with subtle warmth',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_line_1px_pixel',
    dimension: 'linework',
    label: '1px 锐利像素外框',
    promptEn: 'crisp 1-pixel dark-tinted outer silhouette outline with zero doubles or soft anti-aliasing',
    defaultStrength: 'dominant',
    routeHint: 'pixel',
  },
  {
    id: 'preset_line_soft_internal',
    dimension: 'linework',
    label: '内部弱线色块分面',
    promptEn: 'strong outer silhouette contour while internal folds use soft color-hold lines and shading',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_line_double_weight',
    dimension: 'linework',
    label: '粗细层级分明',
    promptEn: 'clear line-weight hierarchy: bold outer boundary, medium major anatomy, fine surface seams',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_line_comic_shadow',
    dimension: 'linework',
    label: '重黑闭塞阴影线',
    promptEn: 'deep graphic ink spotting tucked cleanly into deep creases and underside occlusions',
    defaultStrength: 'notable',
  },

  // --- 3. lighting (明暗光照) ---
  {
    id: 'preset_light_2step_cel',
    dimension: 'lighting',
    label: '2 阶硬阴影',
    promptEn: 'crisp 2-tone hard-edge cel shading with decisive light-to-shadow terminator',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_light_3step_cel',
    dimension: 'lighting',
    label: '3 阶明暗过渡',
    promptEn: 'structured 3-step shading hierarchy (bright key, clean midtone, deep ambient occlusion)',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_light_soft_volumetric',
    dimension: 'lighting',
    label: '柔和体积光影',
    promptEn: 'smooth sculpted volumetric shading with gentle soft-edge form transitions',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_light_top_left',
    dimension: 'lighting',
    label: '左上 45° 主光',
    promptEn: 'consistent top-left 45-degree primary key light casting clean directional form shadows to the lower right',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_light_top_down',
    dimension: 'lighting',
    label: '正顶均匀光',
    promptEn: 'balanced overhead studio top-down key light with symmetrical shadows under overhangs',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_light_cool_violet_shadow',
    dimension: 'lighting',
    label: '冷紫蓝阴影',
    promptEn: 'cool indigo-violet tinted shadows contrasting against warm sunlit highlights (never muddy grey-black)',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_light_warm_shadow',
    dimension: 'lighting',
    label: '暖褐阴影',
    promptEn: 'warm sienna-brown tinted shadows paired with creamy sunlit key highlights',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_light_rim_light',
    dimension: 'lighting',
    label: '锐利边缘光',
    promptEn: 'crisp subtle bounce rim-light along shadow edges to separate silhouettes from dark backgrounds',
    defaultStrength: 'subtle',
  },
  {
    id: 'preset_light_high_contrast',
    dimension: 'lighting',
    label: '强明暗戏剧反差',
    promptEn: 'dramatic high-contrast chiaroscuro value range with deep darks and crisp focal highlights',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_light_flat_diffuse',
    dimension: 'lighting',
    label: '柔和漫反射平光',
    promptEn: 'calm diffuse ambient illumination with restrained low-contrast shading planes',
    defaultStrength: 'notable',
  },

  // --- 4. color (色彩) ---
  {
    id: 'preset_color_vibrant',
    dimension: 'color',
    label: '明快高饱和',
    promptEn: 'vibrant clean saturation with luminous sunlit highlights and lively chroma clarity',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_color_muted_low_sat',
    dimension: 'color',
    label: '低饱和克制灰调',
    promptEn: 'restrained low-saturation earthy neutrals punctuated only by controlled focal accents',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_color_pastel',
    dimension: 'color',
    label: '粉彩柔和色调',
    promptEn: 'gentle airy pastel palette with lifted darks and harmonious milky tints',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_color_hue_shift',
    dimension: 'color',
    label: '阴影色相偏移',
    promptEn: 'intentional hue-shifted color ramps moving toward cooler purples in shadows and warmer yellows in highlights',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_color_mineral',
    dimension: 'color',
    label: '古画岩彩矿石色',
    promptEn: 'refined traditional mineral pigments (celadon, ochre, indigo, cinnabar accents, ivory neutrals)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_color_limited_16',
    dimension: 'color',
    label: '精炼限色盘',
    promptEn: 'disciplined tight limited color palette (16–32 shared hues) with clean cohesive ramps',
    defaultStrength: 'notable',
    routeHint: 'pixel',
  },
  {
    id: 'preset_color_dark_neon',
    dimension: 'color',
    label: '暗底高纯荧光点缀',
    promptEn: 'deep nocturnal slate base values accented by tight high-chroma cyan/magenta/amber focal glows',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_color_warm_golden',
    dimension: 'color',
    label: '暖阳金辉基调',
    promptEn: 'warm golden-hour color grading uniting all materials under cozy honeyed daylight',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_color_cold_steel',
    dimension: 'color',
    label: '冷峻铁蓝冷调',
    promptEn: 'cool desaturated steel-blue and slate atmosphere with sharp pale icy highlights',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_color_60_30_10',
    dimension: 'color',
    label: '主辅点缀 60-30-10',
    promptEn: 'strict 60-30-10 value-and-color balance per asset keeping silhouettes immediately readable',
    defaultStrength: 'subtle',
  },

  // --- 5. proportion (造型比例) ---
  {
    id: 'preset_prop_chibi_25',
    dimension: 'proportion',
    label: '2.5~3 头身 Q 版',
    promptEn: 'cute 2.5-to-3-head chibi proportions with expressive oversized head and readable compact limbs',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_prop_jrpg_4',
    dimension: 'proportion',
    label: '3.5~4.5 头身像素比例',
    promptEn: 'classic 3.5-to-4.5-head JRPG sprite proportions balancing readable head silhouette with agile limbs',
    defaultStrength: 'dominant',
    routeHint: 'pixel',
  },
  {
    id: 'preset_prop_heroic_55',
    dimension: 'proportion',
    label: '5~5.5 头身日系英雄',
    promptEn: 'stylized 5-to-5.5-head heroic 2D RPG proportions with clear shoulder-to-waist taper',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_prop_tall_7',
    dimension: 'proportion',
    label: '6.5~7.5 头身修长写实',
    promptEn: 'grounded 6.5-to-7.5-head slender realistic anime/fantasy proportions with refined anatomy',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_prop_rounded',
    dimension: 'proportion',
    label: '圆润饱满造型',
    promptEn: 'friendly rounded geometric silhouettes with plush curves and soft approachable edges',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_prop_angular',
    dimension: 'proportion',
    label: '方硬锐利棱角',
    promptEn: 'sharp angular graphic silhouettes with chiseled bevels, crisp straight cuts, and dynamic wedges',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_prop_chunky_hands',
    dimension: 'proportion',
    label: '夸张大手与粗壮装备',
    promptEn: 'stylized chunky hands, boots, and oversized readable gear proportions built for small game cameras',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_prop_big_eyes',
    dimension: 'proportion',
    label: '大眼清秀五官',
    promptEn: 'expressive large stylized anime eyes with simplified crisp nose and mouth geometry',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_prop_tapered_silhouette',
    dimension: 'proportion',
    label: '强剪影外轮廓分级',
    promptEn: 'unmistakable big-medium-small silhouette rhythm that reads clearly even as a solid black shadow',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_prop_slender_flowing',
    dimension: 'proportion',
    label: '飘逸修长衣袂体态',
    promptEn: 'graceful elongated lines with flowing layered drapery curves and balanced negative space',
    defaultStrength: 'notable',
  },

  // --- 6. texture (质感细节) ---
  {
    id: 'preset_tex_clean_blocks',
    dimension: 'texture',
    label: '大色块少碎细节',
    promptEn: 'clean uncluttered color planes with disciplined low detail frequency so sprites stay crisp at game scale',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_tex_rich_ornate',
    dimension: 'texture',
    label: '精雕细琢高密细节',
    promptEn: 'high-craft dense material detail with layered trim, stitching, and sculpted highlights',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_tex_paper_grain',
    dimension: 'texture',
    label: '纸纹画布微颗粒',
    promptEn: 'subtle fine cold-press paper/canvas grain embedded softly inside paint fills',
    defaultStrength: 'subtle',
  },
  {
    id: 'preset_tex_brush_stroke',
    dimension: 'texture',
    label: '可见手绘笔触',
    promptEn: 'visible confident directional painterly brushstrokes modeling planes without muddy blending',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_tex_metal_stepped',
    dimension: 'texture',
    label: '金属阶梯锐利高光',
    promptEn: 'crisp stepped specular bands on polished metal, armor plates, and faceted gems',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_tex_matte_fabric',
    dimension: 'texture',
    label: '哑光织物与皮革',
    promptEn: 'tactile matte woven fabrics and soft-sheen leather folds contrasting cleanly against metallic trims',
    defaultStrength: 'subtle',
  },
  {
    id: 'preset_tex_pixel_clusters',
    dimension: 'texture',
    label: '紧凑像素团块与少噪点',
    promptEn: 'clean deliberate pixel clusters with minimal orphan pixels and restrained purposeful dithering',
    defaultStrength: 'dominant',
    routeHint: 'pixel',
  },
  {
    id: 'preset_tex_weathered',
    dimension: 'texture',
    label: '做旧磨损斑驳感',
    promptEn: 'subtle chipped edges, scuffs, patina, and hand-painted surface wear on wood, stone, and metal',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_tex_glossy_jelly',
    dimension: 'texture',
    label: '果冻通透高光',
    promptEn: 'bright glossy rim speculars and luminous translucent sheen on smooth surfaces',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_tex_woodcut_hatch',
    dimension: 'texture',
    label: '版画排线肌理',
    promptEn: 'refined fine parallel ink hatching tucked selectively into shadow transitions',
    defaultStrength: 'subtle',
  },

  // --- 7. world (题材世界观) ---
  {
    id: 'preset_world_medieval_fantasy',
    dimension: 'world',
    label: '中世纪奇幻',
    promptEn: 'classic medieval high-fantasy motifs (forged plate/leather craft, heraldic rivets, carved stonework, arcane runes)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_eastern_xianxia',
    dimension: 'world',
    label: '东方仙侠武侠',
    promptEn: 'Eastern xianxia martial-fantasy motifs (cloud scrollwork, jade and bronze fittings, layered silk tailoring, timber eaves)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_ancient_hist',
    dimension: 'world',
    label: '古代历史考据',
    promptEn: 'grounded historical craft motifs (lamellar armor, woven hemp/brocade, lacquered timber, weathered forged iron)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_steampunk',
    dimension: 'world',
    label: '蒸汽朋克齿轮黄铜',
    promptEn: 'Victorian steampunk motifs (riveted brass casings, clockwork filigree, stitched leather harnesses, pressure gauges)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_cyberpunk',
    dimension: 'world',
    label: '赛博朋克机能科幻',
    promptEn: 'sleek cyberpunk sci-fi motifs (paneled carbon/polymer plating, technical seams, recessed optical strips, industrial fasteners)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_wasteland',
    dimension: 'world',
    label: '废土末世拼接',
    promptEn: 'post-apocalyptic wasteland motifs (salvaged bolted plates, scuffed enamel, wrapped straps, sun-bleached utility gear)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_cozy_pastoral',
    dimension: 'world',
    label: '田园童话手作',
    promptEn: 'cozy storybook pastoral motifs (hand-knitted wool, warm carved oak, botanical flourishes, rustic pottery and brass)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_modern_urban',
    dimension: 'world',
    label: '现代都市街头',
    promptEn: 'contemporary urban lifestyle motifs (tailored streetwear, matte technical nylon, brushed alloy, clean civic geometry)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_gothic_dark',
    dimension: 'world',
    label: '哥特暗黑古堡',
    promptEn: 'Gothic dark-fantasy motifs (pointed wrought-iron arches, tarnished silver filigree, tattered velvet, relic stonework)',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_world_nautical',
    dimension: 'world',
    label: '大航海海岛冒险',
    promptEn: 'maritime adventure motifs (weathered ship timber, brass compasses, knotted ropework, sun-faded sailcloth)',
    defaultStrength: 'dominant',
  },

  // --- 8. mood (氛围) ---
  {
    id: 'preset_mood_heroic',
    dimension: 'mood',
    label: '明快冒险热血',
    promptEn: 'uplifting adventurous heroic atmosphere with crisp energetic clarity',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_cozy',
    dimension: 'mood',
    label: '温暖治愈松弛',
    promptEn: 'warm cozy inviting storybook atmosphere that feels gentle and welcoming',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_dark_grim',
    dimension: 'mood',
    label: '暗黑压抑史诗',
    promptEn: 'grim solemn dark-fantasy atmosphere with heavy tension and weathered gravity',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_elegant',
    dimension: 'mood',
    label: '清雅诗意留白',
    promptEn: 'poetic refined tranquil elegance with calm visual breathing room',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_whimsical',
    dimension: 'mood',
    label: '俏皮奇趣搞怪',
    promptEn: 'playful whimsical charm with bouncy expressive energy',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_mysterious',
    dimension: 'mood',
    label: '神秘幽邃秘境',
    promptEn: 'enigmatic arcane mystery with quiet luminous depth',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_grounded',
    dimension: 'mood',
    label: '沉稳写实厚重',
    promptEn: 'grounded serious tactical tone with restrained realism',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_nostalgic',
    dimension: 'mood',
    label: '怀旧复古黄金年代',
    promptEn: 'nostalgic classic golden-age console RPG warmth and charm',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_tense_scifi',
    dimension: 'mood',
    label: '冷峻霓虹夜色',
    promptEn: 'sleek tense nocturnal sci-fi mood with sharp luminous contrast',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_mood_melancholic',
    dimension: 'mood',
    label: '淡淡忧郁废墟感',
    promptEn: 'quiet bittersweet melancholic ruin atmosphere with gentle mistiness',
    defaultStrength: 'notable',
  },

  // --- 9. avoid (画法禁忌 — 与内容防抄黑名单分开) ---
  {
    id: 'preset_avoid_photoreal',
    dimension: 'avoid',
    label: '照片写实感',
    promptEn: 'photorealistic photography, 3D raw CGI render look, photographic lens noise',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_avoid_muddy_blur',
    dimension: 'avoid',
    label: '模糊渐变与脏灰暗部',
    promptEn: 'muddy airbrushed soft gradients, blurry out-of-focus edges, dirty grey-black shadows',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_avoid_mixels',
    dimension: 'avoid',
    label: '像素尺寸不统一（混像素）',
    promptEn: 'mixels of inconsistent pixel grid sizes, rotated blurred pixels, painterly soft anti-aliasing',
    defaultStrength: 'dominant',
    routeHint: 'pixel',
  },
  {
    id: 'preset_avoid_pixelation',
    dimension: 'avoid',
    label: '锯齿像素块',
    promptEn: 'blocky pixelation, retro low-res pixel mosaic, jagged aliased stair-stepping',
    defaultStrength: 'dominant',
    routeHint: 'hd_2d',
  },
  {
    id: 'preset_avoid_messy_sketch',
    dimension: 'avoid',
    label: '杂乱草稿线',
    promptEn: 'unfinished messy sketchy construction lines, scratchy overlapping doodles',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_avoid_ground_shadow',
    dimension: 'avoid',
    label: '地面投影与假透明棋盘格',
    promptEn: 'baked ground cast shadow, fake grey-white checkerboard background, floor vignette',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_avoid_text_watermark',
    dimension: 'avoid',
    label: '文字水印与边框',
    promptEn: 'text labels, letters, numbers, signatures, watermarks, decorative photo frames',
    defaultStrength: 'dominant',
  },
  {
    id: 'preset_avoid_overdetail',
    dimension: 'avoid',
    label: '过度琐碎噪音细节',
    promptEn: 'excessive noisy micro-details that turn into visual clutter at gameplay scale',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_avoid_harsh_black_line',
    dimension: 'avoid',
    label: '生硬纯黑死描边',
    promptEn: 'harsh dead pure #000000 outlines that flatten color harmony',
    defaultStrength: 'notable',
  },
  {
    id: 'preset_avoid_neon_oversat',
    dimension: 'avoid',
    label: '刺眼荧光过饱和',
    promptEn: 'garish radioactive oversaturated neon colors burning out midtones',
    defaultStrength: 'notable',
  },
] as const

export const STYLE_TAG_PRESETS_BY_ID: Readonly<Record<string, StyleTagPreset>> = Object.fromEntries(
  STYLE_TAG_PRESETS.map((p) => [p.id, p])
)

export function presetToStyleTag(
  presetId: string,
  overrides?: Partial<Pick<StyleTag, 'strength' | 'locked' | 'categories' | 'source'>>
): StyleTag | null {
  const p = STYLE_TAG_PRESETS_BY_ID[presetId]
  if (!p) return null
  return {
    id: p.id,
    dimension: p.dimension,
    label: p.label,
    promptEn: p.promptEn,
    strength: overrides?.strength ?? p.defaultStrength,
    locked: overrides?.locked ?? false,
    source: overrides?.source ?? 'preset',
    ...(overrides?.categories && overrides.categories.length > 0
      ? { categories: [...overrides.categories] }
      : {}),
  }
}

function buildPresetTagList(ids: readonly string[]): StyleTag[] {
  const out: StyleTag[] = []
  for (const id of ids) {
    const t = presetToStyleTag(id)
    if (t) out.push(t)
  }
  return out
}

/** Default tags for the official HD 2D Anime Fantasy starter pack */
export function createStarterHdAnimeTags(): StyleTag[] {
  return buildPresetTagList([
    'preset_med_anime_cel',
    'preset_line_clean_ink',
    'preset_line_double_weight',
    'preset_light_2step_cel',
    'preset_light_top_left',
    'preset_light_cool_violet_shadow',
    'preset_color_vibrant',
    'preset_color_hue_shift',
    'preset_prop_heroic_55',
    'preset_tex_clean_blocks',
    'preset_tex_metal_stepped',
    'preset_world_medieval_fantasy',
    'preset_mood_heroic',
    'preset_avoid_photoreal',
    'preset_avoid_pixelation',
    'preset_avoid_ground_shadow',
    'preset_avoid_text_watermark',
  ])
}

/** Default tags for the official HD-2D Pixel Fantasy starter pack */
export function createStarterPixelHd2dTags(): StyleTag[] {
  return buildPresetTagList([
    'preset_med_hd2d_pixel',
    'preset_line_1px_pixel',
    'preset_line_colored_selout',
    'preset_light_2step_cel',
    'preset_light_top_left',
    'preset_light_cool_violet_shadow',
    'preset_color_vibrant',
    'preset_color_hue_shift',
    'preset_prop_jrpg_4',
    'preset_tex_pixel_clusters',
    'preset_world_medieval_fantasy',
    'preset_mood_nostalgic',
    'preset_avoid_photoreal',
    'preset_avoid_mixels',
    'preset_avoid_muddy_blur',
    'preset_avoid_ground_shadow',
    'preset_avoid_text_watermark',
  ])
}

const STRENGTH_LABELS_ZH: Readonly<Record<StyleTagStrength, string>> = {
  dominant: '主导',
  notable: '明显',
  subtle: '点缀',
}

/**
 * Pure deterministic Markdown Art Direction Spec generator ($0 local) for pitch decks & team handoff.
 */
export function buildStyleArtBibleMarkdown(pack: StylePack): string {
  const isPixel = pack.techSpecs.artRoute === 'pixel'
  const routeZh =
    isPixel && pack.techSpecs.portraitRoute === 'hd_illustration'
      ? '像素游戏内资产 + 高清 2D 角色立绘（双路线）'
      : isPixel
        ? '像素艺术（Pixel Art）'
        : '高清非像素 2D（HD 2D）'
  const perspZh = PERSPECTIVE_LABELS_ZH[pack.techSpecs.perspective]
  const wm = resolveWorldMetrics(pack, isPixel)
  const caps = normalizeStyleCapabilities(
    pack.techSpecs.artRoute,
    pack.capabilities,
    pack.techSpecs.defaultSpriteSize
  )

  const lines: string[] = [
    `# ${pack.name} — 美术风格规范（Art Direction Spec）`,
    '',
    `- **状态**：${pack.status === 'locked' ? '已锁定 · 正式风格基准' : '草稿（迭代中）'}`,
    `- **美术路线**：${routeZh}`,
    `- **镜头视角**：${perspZh}`,
    `- **更新时间**：${pack.updatedAt}`,
    ...(pack.parentStylePackName ? [`- **派生继承自**：${pack.parentStylePackName}`] : []),
    ...(pack.sourceSummary ? [`- **来源说明**：${pack.sourceSummary}`] : []),
    '',
    '## 一、世界尺寸与工程标尺（World Metrics）',
    '',
    '| 指标 | 数值 | 说明 |',
    '| --- | --- | --- |',
    `| 标准角色画布 | \`${pack.techSpecs.defaultSpriteSize}px\` | 默认逻辑精灵单帧尺寸 |`,
    `| 世界地砖单位 (PPU) | \`${wm.tileUnitPx}px\` | 1 格标准世界地砖像素宽度 |`,
    `| 标准成人身高 | \`${wm.heroHeightTiles} 格\` | 角色在世界坐标系中的净身高 |`,
    `| 精灵画布占高比 | \`${Math.round(wm.heroBodyFillRatio * 100)}%\` | 角色头顶到脚底占帧高比例 |`,
    `| 16:9 场景纵高容量 | \`${wm.sceneHeightHeroes} 个标准人高\` | 场景主图与角色的相对比例尺 |`,
    `| UI 设计参考分辨率 | \`${wm.uiRefWidth}×${wm.uiRefHeight}\` | 屏幕空间 HUD 基准分辨率 |`,
    `| 允许角色输出尺寸 | \`${caps.allowedSpriteSizes.join(' / ')}px\` | 下游角色工坊受控尺寸范围 |`,
    '',
    '## 二、8 维度视觉风格标签（Style Grammar）',
    '',
  ]

  for (const dim of STYLE_DIMENSIONS) {
    const dimTags = (pack.tags || []).filter((t) => t.dimension === dim.id)
    if (dimTags.length === 0) continue
    lines.push(`### ${dim.label} (\`${dim.id}\`)`)
    lines.push('')
    for (const t of dimTags) {
      const scope =
        t.categories && t.categories.length > 0
          ? `仅 ${t.categories.map((c) => STYLE_CATEGORY_BY_ID[c].label).join('/')}`
          : '全局通用'
      const lockMark = t.locked ? ' 🔒' : ''
      lines.push(
        `- **${t.label}**${lockMark}（${STRENGTH_LABELS_ZH[t.strength]} · ${scope}）：\`${t.promptEn}\``
      )
    }
    lines.push('')
  }

  lines.push('## 三、内容防抄黑名单（Excluded Source Content）')
  lines.push('')
  if ((pack.excludedContentTags || []).length > 0) {
    lines.push(
      '以下参考图里的具体主体元素严格禁止渗入新资产：' +
        pack.excludedContentTags.map((x) => `\`${x}\``).join('、')
    )
  } else {
    lines.push('- （未设置额外参考图内容屏蔽项）')
  }
  lines.push('')

  const catRuleEntries = STYLE_ASSET_CATEGORIES.filter((c) =>
    Boolean(pack.categoryRuleOverrides?.[c.id]?.trim())
  )
  let nextSectionNum = 4
  const zhSectionNum = (n: number) =>
    (['零', '一', '二', '三', '四', '五', '六'] as const)[n] ?? String(n)
  if (catRuleEntries.length > 0) {
    lines.push(`## ${zhSectionNum(nextSectionNum)}、分品类补充细则`)
    nextSectionNum += 1
    lines.push('')
    for (const c of catRuleEntries) {
      lines.push(`- **${c.label}**：${pack.categoryRuleOverrides![c.id]!.trim()}`)
    }
    lines.push('')
  }

  lines.push(`## ${zhSectionNum(nextSectionNum)}、下游工坊能力契约（Style Capabilities）`)
  lines.push('')
  lines.push(`- 后期输出模式：\`${caps.outputMode === 'pixel' ? '像素量化' : '高清柔边 2D'}\``)
  lines.push(`- 超分模式：\`${caps.upscaleMode === 'pixel_nearest' ? '整数倍邻近像素放大' : 'AI 高清重绘超分'}\``)
  lines.push(`- 允许场景 2.5D PBR 打光：${caps.allowSceneRelight ? '是' : '否'}`)
  lines.push(`- 允许 UI 分层矢量 SVG：${caps.allowUiSvgLayering ? '是' : '否'}`)
  lines.push(`- 允许整包全局 LUT 调色：${caps.allowGlobalLut ? '是' : '否'}`)
  lines.push('')

  return lines.join('\n')
}
