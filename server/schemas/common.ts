/**
 * Shared Zod validation schemas reused across `server/jobs/kinds/*` and `server/trpc/routers/*`.
 * Single source of truth for common IDs, upload/version refs, model overrides, and workshop enums.
 */

import { z } from 'zod'

export const imageSizeSchema = z.enum(['1K', '2K', '4K'])
export const geminiImageModelSchema = z.literal('gemini-nano-banana-3')
export const geminiTextModelSchema = z.enum([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-3.5-flash-lite',
])
export const geminiVideoModelSchema = z.literal('gemini-omni-1.2-flash')

export const modelSettingsOverrideSchema = z
  .object({
    textModel: geminiTextModelSchema.optional(),
    imageModel: geminiImageModelSchema.optional(),
    videoModel: geminiVideoModelSchema.optional(),
    imageSize: imageSizeSchema.optional(),
    batchImageSize: imageSizeSchema.optional(),
  })
  .optional()

export type ModelSettingsOverrideInput = z.infer<typeof modelSettingsOverrideSchema>

export const idSchema = (label = '资产 ID', maxLen = 64) =>
  z.string().trim().min(1, `缺少${label}。`).max(maxLen)

export const optionalIdSchema = z.string().trim().min(1).max(64).nullable().optional()
export const uploadIdSchema = z.string().trim().min(1, '缺少上传文件 ID。').max(128)
export const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()
export const versionIdSchema = z.string().trim().min(1, '缺少版本 ID。').max(128)
export const optionalVersionIdSchema = z.string().trim().min(1).max(128).nullable().optional()

export const direction8Schema = z.enum(['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'])
export const chromaHexSchema = z.enum(['#FF00FF', '#00FF00', '#00FFFF'])
export const perspectiveModeSchema = z.enum(['rpg_classic', 'topdown_34', 'isometric'])
export const styleArtRouteSchema = z.enum(['hd_2d', 'pixel'])
export const stylePortraitRouteSchema = z.enum(['match_game', 'hd_illustration'])
export const styleSourceRenderModeSchema = z.enum(['hd_2d_art', 'native_pixel', 'hd_cel'])

export const styleWorldMetricsSchema = z.object({
  tileUnitPx: z.number().finite().min(8).max(512).optional(),
  heroHeightTiles: z.number().finite().min(0.5).max(8).optional(),
  heroBodyFillRatio: z.number().finite().min(0.3).max(0.95).optional(),
  sceneHeightHeroes: z.number().finite().min(2).max(24).optional(),
  uiRefWidth: z.number().int().min(320).max(7680).optional(),
  uiRefHeight: z.number().int().min(180).max(4320).optional(),
})

export const styleTechSpecsPatchSchema = z.object({
  artRoute: styleArtRouteSchema.optional(),
  portraitRoute: stylePortraitRouteSchema.optional(),
  perspective: perspectiveModeSchema.optional(),
  defaultSpriteSize: z.number().int().min(16).max(2048).optional(),
  tileUnitPx: z.number().int().min(8).max(512).optional(),
  sourceRenderMode: styleSourceRenderModeSchema.optional(),
  worldMetrics: styleWorldMetricsSchema.optional(),
})

export const jobScopeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('game'),
    gameId: z.string().trim().min(1, '缺少 gameId。').max(64),
  }),
  z.object({
    kind: z.literal('styles'),
  }),
])

export const bundleWorkshopKindSchema = z.enum(['character', 'modular', 'scene', 'prop', 'ui'])
export const assetRefSchema = z.object({
  kind: bundleWorkshopKindSchema,
  id: z.string().trim().min(1, '缺少资产 ID。').max(64),
  slot: z.string().trim().min(1).max(96).optional(),
})
export const upscaleTargetSchema = z.enum(['2K', '4K', '8K', 'pixel_2x', 'pixel_4x'])

export const modularBodyTypeSchema = z.enum([
  'female_standard',
  'male_standard',
  'heavy_warrior',
  'agile_youth',
])
export const modularPartSlotSchema = z.enum(['outfit', 'weapon_main', 'head', 'back_or_offhand'])
export const modularComposeModeSchema = z.enum(['full_dress', 'swap_slot'])
export const scaleClassSchema = z.enum(['tiny', 'small', 'standard', 'tall', 'boss'])

export const sceneAspectRatioSchema = z.enum(['16:9', '1:1'])
export const sceneAutoTileModeSchema = z.enum(['island_3x3', 'platform_3tile'])
export const tileRollAxisSchema = z.enum(['both', 'x', 'y'])
export const relightMoodInputSchema = z.enum(['pbr', 'off', 'golden', 'candle', 'moon'])

export const propCategorySchema = z.enum(['world_prop', 'inventory_icon', 'skill_icon', 'vfx_sheet'])
export const skillFramingSchema = z.enum(['full_bleed', 'transparent_emblem'])
export const propRaritySchema = z.enum(['none', 'common', 'rare', 'epic', 'legendary'])

export const uiCategorySchema = z.enum(['panel', 'button', 'bar_frame', 'slot_frame'])
export const uiOutputModeSchema = z.enum(['png_rgba', 'svg_layering'])
export const uiAspectRatioSchema = z.enum(['1:1', '4:3', '16:9', '4:1'])

export const styleAssetCategorySchema = z.enum([
  'portrait',
  'character',
  'scene',
  'prop',
  'icon',
  'ui',
])
export const styleReferenceCategorySchema = z.enum([
  'auto',
  'portrait',
  'character',
  'scene',
  'prop',
  'icon',
  'ui',
])
export const styleDimensionIdSchema = z.enum([
  'medium',
  'linework',
  'lighting',
  'color',
  'proportion',
  'texture',
  'world',
  'mood',
  'avoid',
])
export const styleTagStrengthSchema = z.enum(['dominant', 'notable', 'subtle'])
export const styleTagSourceSchema = z.enum(['extracted', 'preset', 'user', 'iteration'])

export const styleTagSchema = z.object({
  id: z.string().trim().min(1).max(80),
  dimension: styleDimensionIdSchema,
  label: z.string().trim().min(1).max(80),
  promptEn: z.string().trim().min(1).max(400),
  strength: styleTagStrengthSchema,
  locked: z.boolean(),
  source: styleTagSourceSchema,
  categories: z.array(styleAssetCategorySchema).max(6).optional(),
})

export const benchmarkSlotSchema = z.enum([
  'portrait',
  'neutral_char',
  'contrast_char',
  'scene_tile',
  'prop_item',
  'icon_item',
  'ui_frame',
])

export const stylePitchSlotSchema = z.enum(['mockup_16_9', 'key_visual'])

export const characterPortraitKindSchema = z.enum(['full_body', 'bust', 'expression'])

export const styleAutoLoopConfigSchema = z
  .object({
    categories: z.array(styleAssetCategorySchema).max(6),
    targetOverallScore: z.number().finite().min(1).max(100).nullable(),
    targetCsdScore: z.number().finite().min(1).max(100).nullable().optional(),
    maxRounds: z.number().int().min(1).nullable(),
    maxBudgetUsd: z.number().finite().min(0.05).nullable(),
    maxStaleRounds: z.number().int().min(1).nullable().optional(),
    autoExtractFirst: z.boolean().optional(),
    autoRunBenchmark: z.boolean().optional(),
    benchmarkMode: z.enum(['character_pair', 'full_7_panel']).optional(),
  })
  .refine(
    (cfg) => cfg.autoExtractFirst === true || cfg.categories.length >= 1,
    { message: '请至少选择一个打磨品类，或开启「先自动反推参考图」。', path: ['categories'] }
  )
