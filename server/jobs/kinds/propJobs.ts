/**
 * Background job kind definitions for all 3 Prop & Icon Workshop AI operations:
 * - `prop.generate`  (lock: `prop:<id>`)           Generate or localized-mask edit main prop/icon/VFX `base` slot
 * - `prop.variant`   (lock: `prop:<id>/variants`)  Generate rarity/recolor/state variant into `variant:<id>` slot
 * - `prop.audit`     (lock: `prop:<id>/audit`)     Vision silhouette & 32-64px readability audit
 *
 * Every job runs in game scope (`games/<gameId>/_jobs/`), enforces `PROP_STEPS` gating,
 * pins input version IDs / uploadIds in `prepare`, uses stable `callLabel`s for `$0`
 * `interactionId` resume and remote `interactions.cancel`, and records real `estimatedCostUsd`.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import { assertStepReady, PROP_STEPS } from '../../../shared/pipelines.js'
import {
  normalizeStyleCapabilities,
  stylePackToLegacyCharacterStyle,
  type GameProject,
  type GeminiImageSize,
  type ModelSettings,
  type PropIconCategory,
  type PropRarityTier,
  type SkillIconFraming,
  type StyleCapabilities,
  type StylePack,
} from '../../../shared/types.js'
import { resolveModelSettings } from '../../config.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import { parseDataUrl, toDataUrl } from '../../services/geminiClient.js'
import {
  auditPropIconReadability,
  editPropIconAsset,
  generatePropIconAsset,
  generatePropStateVariant,
} from '../../services/propDirector.js'
import type { StylePackGenerationContext } from '../../services/spriteGenerator.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
} from '../../storage/gameProjectStore.js'
import type { ModularStore } from '../../storage/modularStore.js'
import {
  PROP_BASE_SLOT,
  PROP_REFERENCE_SLOT,
  propVariantSlot,
  sanitizePropVariantId,
  type PropSlot,
  type PropStore,
  type PropView,
} from '../../storage/propStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../../storage/stylePackStore.js'
import { defineJobKind, jobEngine, type JobEngine } from '../jobEngine.js'

const propIdSchema = z.string().trim().min(1, '缺少道具 ID。').max(64)
const optionalPropIdSchema = z.string().trim().min(1).max(64).nullable().optional()
const optionalVariantIdSchema = z.string().trim().min(1).max(64).nullable().optional()
const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()
const optionalVersionIdSchema = z.string().trim().min(1).max(128).nullable().optional()

const propCategorySchema = z.enum(['world_prop', 'inventory_icon', 'skill_icon', 'vfx_sheet'])
const skillFramingSchema = z.enum(['full_bleed', 'transparent_emblem'])
const propRaritySchema = z.enum(['none', 'common', 'rare', 'epic', 'legendary'])
const imageSizeSchema = z.enum(['1K', '2K', '4K'])

const modelSettingsOverrideSchema = z
  .object({
    textModel: z.string().min(1).optional(),
    imageModel: z.string().min(1).optional(),
    videoModel: z.string().min(1).optional(),
    imageSize: imageSizeSchema.optional(),
    batchImageSize: imageSizeSchema.optional(),
  })
  .optional()

export interface ResolvedPropJobGameContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  propStore: PropStore
  modularStore?: ModularStore
}

export interface PropJobServices {
  generatePropIconAsset: typeof generatePropIconAsset
  editPropIconAsset: typeof editPropIconAsset
  generatePropStateVariant: typeof generatePropStateVariant
  auditPropIconReadability: typeof auditPropIconReadability
}

export interface PropJobsDeps {
  resolveGameContext?: (gameId: string) => ResolvedPropJobGameContext
  uploadOptions?: UploadStorageOptions
  services?: Partial<PropJobServices>
}

const DEFAULT_SERVICES: PropJobServices = {
  generatePropIconAsset,
  editPropIconAsset,
  generatePropStateVariant,
  auditPropIconReadability,
}

function defaultResolveGameContext(gameId: string): ResolvedPropJobGameContext {
  const game = loadGameProject(gameId)
  if (!game) {
    throw new Error(`游戏项目 "${gameId}" 不存在。`)
  }
  const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
  if (!stylePack) {
    throw new Error(`游戏项目「${game.name}」绑定的风格包 "${game.stylePackId}" 缺失。`)
  }
  const capabilities = normalizeStyleCapabilities(
    stylePack.fusion.artRoute,
    stylePack.capabilities,
    stylePack.techSpecs.defaultSpriteSize
  )
  const anchorDataUrl =
    readStyleAnchorDataUrl(stylePack.id, 'prop_item') ??
    readStyleAnchorDataUrl(stylePack.id, 'neutral_char')
  const stores = getGameScopedStores(game.id)
  return {
    gameId: game.id,
    game,
    stylePack,
    capabilities,
    styleContext: { pack: stylePack, anchorDataUrl },
    propStore: stores.props,
    modularStore: stores.modular,
  }
}

function requireGameScope(scope: JobScope): string {
  if (scope.kind !== 'game' || !scope.gameId) {
    throw new Error('道具任务必须在具体游戏项目作用域内运行。')
  }
  return scope.gameId
}

function requirePropView(propStore: PropStore, propId: string): PropView {
  const view = propStore.getView(propId)
  if (!view) {
    throw new Error(`道具/图标资产 "${propId}" 不存在。`)
  }
  return view
}

function dataUrlToBuffer(dataUrl: string): Buffer {
  return Buffer.from(parseDataUrl(dataUrl).data, 'base64')
}

function inferImageMimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
}

function assertUploadExists(
  scope: JobScope,
  uploadId: string | null | undefined,
  uploadOptions: UploadStorageOptions | undefined,
  label: string
): void {
  if (!uploadId) return
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到${label}上传文件 "${uploadId}"，请重新上传后再试。`)
  }
}

function readUploadAsDataUrl(
  scope: JobScope,
  uploadId: string | null | undefined,
  uploadOptions?: UploadStorageOptions
): string | null {
  if (!uploadId) return null
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new Error(`未找到上传文件 "${uploadId}"，请重新上传后再试。`)
  }
  const buf = fs.readFileSync(filePath)
  return toDataUrl(buf.toString('base64'), inferImageMimeFromPath(filePath))
}

function readPropVersionImageDataUrl(
  propStore: PropStore,
  propId: string,
  versionId: string | null | undefined,
  targetSlot: PropSlot
): { dataUrl: string; buffer: Buffer; versionId: string } | null {
  if (versionId) {
    const vStore = propStore.getVersionStore(propId)
    const entry = vStore?.get(versionId)
    if (entry && entry.slot === targetSlot) {
      const rel = entry.files.image || Object.values(entry.files)[0]
      if (rel) {
        const read = propStore.resolveVersionFileBuffer(propId, entry.id, rel)
        if (read) {
          return {
            versionId: entry.id,
            buffer: read.buffer,
            dataUrl: toDataUrl(read.buffer.toString('base64'), read.mimeType),
          }
        }
      }
    }
  }
  const active = propStore.readActiveFileBuffer(propId, targetSlot, 'image')
  if (!active) return null
  return {
    versionId: active.versionId,
    buffer: active.buffer,
    dataUrl: toDataUrl(active.buffer.toString('base64'), active.mimeType),
  }
}

function isResumedInteraction(
  prevId: string | undefined,
  returnedId: string | undefined
): boolean {
  return Boolean(prevId && returnedId && prevId === returnedId)
}

// ============================================================================
// Factory for All 3 Prop Job Kinds
// ============================================================================

export function createPropJobKinds(deps: PropJobsDeps = {}) {
  const resolveGame = deps.resolveGameContext ?? defaultResolveGameContext
  const uploadOptions = deps.uploadOptions
  const svc: PropJobServices = { ...DEFAULT_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. prop.generate (lock: `prop:<id>`)
  // --------------------------------------------------------------------------
  const generateInputSchema = z.object({
    propId: optionalPropIdSchema,
    mode: z.enum(['generate', 'edit']).optional(),
    name: z.string().trim().max(120).optional(),
    category: propCategorySchema.optional(),
    framing: skillFramingSchema.optional(),
    rarityHint: propRaritySchema.optional(),
    worldHeightRatio: z.number().min(0.15).max(3.5).optional(),
    frameCount: z.number().int().min(2).max(16).optional(),
    fps: z.number().int().min(4).max(24).optional(),
    prompt: z.string().max(2000).optional(),
    editInstruction: z.string().max(1500).optional(),
    paletteNote: z.string().max(500).optional(),
    seriesRefPropId: optionalPropIdSchema,
    seriesRefPartId: optionalPropIdSchema,
    referenceUploadId: optionalUploadIdSchema,
    maskUploadId: optionalUploadIdSchema,
    baseVersionId: optionalVersionIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface GeneratePrepared {
    propId: string
    mode: 'generate' | 'edit'
    name: string
    category: PropIconCategory
    framing: SkillIconFraming
    rarityHint: PropRarityTier
    worldHeightRatio?: number
    frameCount?: number
    fps?: number
    prompt: string
    editInstruction?: string
    paletteNote?: string
    seriesRefPropId: string | null
    seriesRefPartId: string | null
    referenceUploadId: string | null
    maskUploadId: string | null
    pinnedBaseVersionId: string | null
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const generateJob = defineJobKind<z.infer<typeof generateInputSchema>, GeneratePrepared>({
    kind: 'prop.generate',
    step: 'create',
    input: generateInputSchema,
    locks: (input) => [`prop:${input.propId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)

      const isEdit =
        input.mode === 'edit' || Boolean(input.editInstruction?.trim() || input.maskUploadId)
      const effectiveMode: 'generate' | 'edit' = isEdit ? 'edit' : 'generate'

      assertUploadExists(scope, input.referenceUploadId, uploadOptions, '参考图')
      assertUploadExists(scope, input.maskUploadId, uploadOptions, '遮罩 Mask')

      const existing = input.propId ? requirePropView(ctx.propStore, input.propId) : null
      if (!existing && effectiveMode === 'edit') {
        throw new Error('执行局部编辑时必须指定已有道具 ID。')
      }

      const previewProgress = existing?.progress ?? {
        hasProps: false,
        hasImage: false,
        hasVariants: false,
        hasExported: false,
      }
      assertStepReady(PROP_STEPS, previewProgress, 'create')

      const category = input.category ?? existing?.category ?? 'inventory_icon'
      const framing: SkillIconFraming =
        category === 'skill_icon'
          ? input.framing ?? existing?.framing ?? 'full_bleed'
          : 'transparent_emblem'
      const rarityHint = input.rarityHint ?? existing?.rarityHint ?? 'rare'
      const worldHeightRatio = input.worldHeightRatio ?? existing?.worldHeightRatio
      const frameCount =
        category === 'vfx_sheet' ? input.frameCount ?? existing?.frameCount ?? 6 : undefined
      const fps = category === 'vfx_sheet' ? input.fps ?? existing?.fps ?? 10 : undefined
      const prompt = (input.prompt ?? existing?.prompt ?? '').trim()
      const paletteNote =
        input.paletteNote !== undefined ? input.paletteNote.trim() : existing?.paletteNote
      const resolvedName = input.name?.trim() || existing?.name || prompt.slice(0, 14)

      let pinnedBaseVersionId: string | null = null
      let editInstruction: string | undefined

      if (effectiveMode === 'edit') {
        const baseImg = readPropVersionImageDataUrl(
          ctx.propStore,
          existing!.id,
          input.baseVersionId,
          PROP_BASE_SLOT
        )
        if (!baseImg) {
          throw new Error('请先生成或上传道具主图，再执行局部编辑。')
        }
        pinnedBaseVersionId = baseImg.versionId
        editInstruction = (input.editInstruction ?? input.prompt ?? '').trim()
        if (!editInstruction) {
          throw new Error('请填写道具局部修改指令。')
        }
      } else if (!prompt) {
        throw new Error('请输入道具或图标的外观描述。')
      }

      const basePrepared: GeneratePrepared = {
        propId: existing?.id ?? '',
        mode: effectiveMode,
        name: resolvedName,
        category,
        framing,
        rarityHint,
        worldHeightRatio,
        frameCount,
        fps,
        prompt,
        editInstruction,
        paletteNote,
        seriesRefPropId: input.seriesRefPropId ?? null,
        seriesRefPartId: input.seriesRefPartId ?? null,
        referenceUploadId: input.referenceUploadId ?? null,
        maskUploadId: input.maskUploadId ?? null,
        pinnedBaseVersionId,
        imageSize: input.imageSize,
        models: input.models,
      }

      return {
        title:
          effectiveMode === 'edit'
            ? `局部编辑道具：${resolvedName}`
            : `生成道具：${resolvedName}`,
        target: existing
          ? { workshop: 'prop', assetId: existing.id, step: 'create', slot: PROP_BASE_SLOT }
          : { workshop: 'prop', step: 'create', slot: PROP_BASE_SLOT },
        locks: existing ? [`prop:${existing.id}`] : [],
        input: basePrepared,
        items: [
          {
            key: 'base',
            label:
              effectiveMode === 'edit'
                ? `局部编辑「${resolvedName}」`
                : `生成主图「${resolvedName}」`,
          },
        ],
        commit: () => {
          let prop: PropView
          if (!existing) {
            prop = ctx.propStore.create({
              name: resolvedName,
              category,
              framing,
              rarityHint,
              worldHeightRatio,
              sheetCols: category === 'vfx_sheet' ? frameCount ?? 6 : undefined,
              sheetRows: category === 'vfx_sheet' ? 1 : undefined,
              frameCount: category === 'vfx_sheet' ? frameCount ?? 6 : undefined,
              fps: category === 'vfx_sheet' ? fps ?? 10 : undefined,
              prompt,
              paletteNote,
              stylePackId: ctx.stylePack.id,
              perspective: ctx.stylePack.techSpecs.perspective,
              isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
            })
          } else if (effectiveMode === 'generate') {
            prop = ctx.propStore.update(existing.id, {
              ...(input.name?.trim() ? { name: input.name.trim() } : {}),
              category,
              framing,
              rarityHint,
              ...(worldHeightRatio !== undefined ? { worldHeightRatio } : {}),
              ...(frameCount !== undefined
                ? { frameCount, sheetCols: frameCount, sheetRows: 1 }
                : {}),
              ...(fps !== undefined ? { fps } : {}),
              prompt,
              ...(paletteNote !== undefined ? { paletteNote } : {}),
            })
          } else {
            prop = existing
          }

          return {
            title:
              effectiveMode === 'edit'
                ? `局部编辑道具：${prop.name}`
                : `生成道具：${prop.name}`,
            target: { workshop: 'prop', assetId: prop.id, step: 'create', slot: PROP_BASE_SLOT },
            locks: [`prop:${prop.id}`],
            input: {
              ...basePrepared,
              propId: prop.id,
              name: prop.name,
            },
          }
        },
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const prop = requirePropView(ctx.propStore, input.propId)

      await helpers.runItem('base', async (itemCtx) => {
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size: GeminiImageSize =
          input.imageSize || (input.category === 'vfx_sheet' ? '2K' : settings.imageSize || '1K')

        if (input.mode === 'edit') {
          itemCtx.setProgress(`正在局部编辑道具「${prop.name}」…`)
          const baseImg = readPropVersionImageDataUrl(
            ctx.propStore,
            prop.id,
            input.pinnedBaseVersionId,
            PROP_BASE_SLOT
          )
          if (!baseImg) {
            throw new Error('原道具主图版本缺失，无法执行局部编辑。')
          }
          const maskDataUrl = readUploadAsDataUrl(helpers.scope, input.maskUploadId, uploadOptions)
          const referenceImageDataUrl = readUploadAsDataUrl(
            helpers.scope,
            input.referenceUploadId,
            uploadOptions
          )
          const callLabel = 'prop-base-edit'
          const prevId = itemCtx.getRecordedInteraction(callLabel)
          const result = await svc.editPropIconAsset({
            currentImageDataUrl: baseImg.dataUrl,
            editInstruction: input.editInstruction || input.prompt,
            category: input.category,
            framing: input.framing,
            stylePack: ctx.stylePack,
            referenceImageDataUrl,
            maskDataUrl,
            imageSize: size,
            signal: itemCtx.signal,
            callLabel,
          })
          if (!isResumedInteraction(prevId, result.interactionId)) {
            itemCtx.addCost(result.estimatedCostUsd)
          }
          if (helpers.isCancelled() || itemCtx.signal.aborted) return

          const saved = ctx.propStore.saveBaseVersion(prop.id, {
            pngBuffer: dataUrlToBuffer(result.imageDataUrl),
            label: maskDataUrl
              ? `遮罩微调 · ${(input.editInstruction || '').slice(0, 20)}`
              : `局部微调 · ${(input.editInstruction || '').slice(0, 20)}`,
            jobId: helpers.job.id,
            interactionId: result.interactionId,
            extraMeta: { editInstruction: input.editInstruction },
          })
          itemCtx.setVersionId(saved.version.id)
          return
        }

        itemCtx.setProgress(`正在生成道具主图「${prop.name}」…`)
        const referenceImageDataUrl =
          readUploadAsDataUrl(helpers.scope, input.referenceUploadId, uploadOptions) ??
          ctx.propStore.readActiveFileDataUrl(prop.id, PROP_REFERENCE_SLOT)

        let seriesRefDataUrl: string | null = null
        let seriesRefName: string | null = null
        if (input.seriesRefPropId) {
          const refProp = ctx.propStore.getView(input.seriesRefPropId)
          if (refProp) {
            seriesRefDataUrl = ctx.propStore.readActiveFileDataUrl(refProp.id, PROP_BASE_SLOT)
            seriesRefName = refProp.name
          }
        } else if (input.seriesRefPartId && ctx.modularStore) {
          const refPart = ctx.modularStore.loadEquipmentPart(input.seriesRefPartId)
          if (refPart) {
            seriesRefDataUrl = ctx.modularStore.readEquipmentPartDataUrl(refPart.id)
            seriesRefName = refPart.name
          }
        }

        const callLabel = 'prop-base'
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.generatePropIconAsset({
          category: input.category,
          framing: input.framing,
          worldHeightRatio: input.worldHeightRatio,
          frameCount: input.frameCount,
          prompt: input.prompt,
          paletteNote: input.paletteNote,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          referenceImageDataUrl,
          seriesRefDataUrl,
          seriesRefName,
          fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
          fallbackPerspective: ctx.stylePack.techSpecs.perspective,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const saved = ctx.propStore.saveBaseVersion(prop.id, {
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          category: input.category,
          framing: input.framing,
          rarityHint: input.rarityHint,
          worldHeightRatio: input.worldHeightRatio,
          sheetCols: result.sheetCols ?? (input.category === 'vfx_sheet' ? input.frameCount : undefined),
          sheetRows: result.sheetRows ?? (input.category === 'vfx_sheet' ? 1 : undefined),
          frameCount: result.frameCount ?? (input.category === 'vfx_sheet' ? input.frameCount : undefined),
          fps: input.category === 'vfx_sheet' ? input.fps ?? 10 : undefined,
          prompt: input.prompt,
          paletteNote: input.paletteNote,
          label:
            input.category === 'vfx_sheet'
              ? `特效序列帧 · ${result.frameCount ?? input.frameCount ?? 6}F`
              : `主图生成 · ${size}`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
          ...(result.aligned !== undefined ? { extraMeta: { aligned: result.aligned } } : {}),
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 2. prop.variant (lock: `prop:<id>/variants`)
  // --------------------------------------------------------------------------
  const variantInputSchema = z.object({
    propId: propIdSchema,
    variantId: optionalVariantIdSchema,
    label: z.string().trim().max(80).optional(),
    variantPrompt: z.string().trim().min(1, '请描述要切换的交互状态、材质换色或高阶变体效果。').max(1500),
    baseVersionId: optionalVersionIdSchema,
    referenceUploadId: optionalUploadIdSchema,
    maskUploadId: optionalUploadIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface VariantPrepared {
    propId: string
    variantId: string
    label: string
    variantPrompt: string
    pinnedBaseVersionId: string
    referenceUploadId: string | null
    maskUploadId: string | null
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const variantJob = defineJobKind<z.infer<typeof variantInputSchema>, VariantPrepared>({
    kind: 'prop.variant',
    step: 'create',
    input: variantInputSchema,
    locks: (input) => [`prop:${input.propId}/variants`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const prop = requirePropView(ctx.propStore, input.propId)
      assertStepReady(PROP_STEPS, prop.progress, 'create')

      const baseImg = readPropVersionImageDataUrl(
        ctx.propStore,
        prop.id,
        input.baseVersionId,
        PROP_BASE_SLOT
      )
      if (!baseImg) {
        throw new Error('请先生成或上传道具主图，再生成变体。')
      }

      assertUploadExists(scope, input.referenceUploadId, uploadOptions, '参考图')
      assertUploadExists(scope, input.maskUploadId, uploadOptions, '遮罩 Mask')

      const variantId = input.variantId
        ? sanitizePropVariantId(input.variantId)
        : sanitizePropVariantId(
            `var_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`
          )
      const existingVar = prop.variants.find((v) => v.id === variantId)
      const label = input.label?.trim() || existingVar?.label || '交互状态变体'

      return {
        title: `生成道具变体：${prop.name} · ${label}`,
        target: {
          workshop: 'prop',
          assetId: prop.id,
          step: 'create',
          slot: propVariantSlot(variantId),
        },
        input: {
          propId: prop.id,
          variantId,
          label,
          variantPrompt: input.variantPrompt.trim(),
          pinnedBaseVersionId: baseImg.versionId,
          referenceUploadId: input.referenceUploadId ?? null,
          maskUploadId: input.maskUploadId ?? null,
          imageSize: input.imageSize,
          models: input.models,
        },
        items: [
          {
            key: `variant:${variantId}`,
            label: `生成变体「${label}」`,
          },
        ],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const prop = requirePropView(ctx.propStore, input.propId)
      const itemKey = `variant:${input.variantId}`

      await helpers.runItem(itemKey, async (itemCtx) => {
        itemCtx.setProgress(`正在生成道具变体「${input.label}」…`)
        const baseImg = readPropVersionImageDataUrl(
          ctx.propStore,
          prop.id,
          input.pinnedBaseVersionId,
          PROP_BASE_SLOT
        )
        if (!baseImg) {
          throw new Error('原道具主图版本缺失，无法生成变体。')
        }
        const referenceImageDataUrl = readUploadAsDataUrl(
          helpers.scope,
          input.referenceUploadId,
          uploadOptions
        )
        const maskDataUrl = readUploadAsDataUrl(helpers.scope, input.maskUploadId, uploadOptions)
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size: GeminiImageSize =
          input.imageSize || (prop.category === 'vfx_sheet' ? '2K' : settings.imageSize || '1K')

        const callLabel = `prop-variant-${input.variantId}`
        const prevId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.generatePropStateVariant({
          baseImageDataUrl: baseImg.dataUrl,
          category: prop.category,
          framing: prop.framing,
          variantPrompt: input.variantPrompt,
          stylePack: ctx.stylePack,
          referenceImageDataUrl,
          maskDataUrl,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const saved = ctx.propStore.saveVariantVersion(prop.id, {
          variantId: input.variantId,
          label: input.label,
          prompt: input.variantPrompt,
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          versionLabel: `${input.label} · ${size}`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 3. prop.audit (lock: `prop:<id>/audit`)
  // --------------------------------------------------------------------------
  const auditInputSchema = z.object({
    propId: propIdSchema,
    baseVersionId: optionalVersionIdSchema,
    variantId: optionalVariantIdSchema,
    models: modelSettingsOverrideSchema,
  })

  interface AuditPrepared {
    propId: string
    targetSlot: PropSlot
    pinnedVersionId: string
    variantId: string | null
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const auditJob = defineJobKind<z.infer<typeof auditInputSchema>, AuditPrepared>({
    kind: 'prop.audit',
    step: 'inspect',
    input: auditInputSchema,
    locks: (input) => [`prop:${input.propId}/audit`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const prop = requirePropView(ctx.propStore, input.propId)
      assertStepReady(PROP_STEPS, prop.progress, 'inspect')

      const targetSlot: PropSlot = input.variantId
        ? propVariantSlot(input.variantId)
        : PROP_BASE_SLOT
      const img = readPropVersionImageDataUrl(
        ctx.propStore,
        prop.id,
        input.baseVersionId,
        targetSlot
      )
      if (!img) {
        throw new Error('待体检的道具图像缺失，无法执行可读性体检。')
      }

      return {
        title: `道具可读性体检：${prop.name}`,
        target: { workshop: 'prop', assetId: prop.id, step: 'inspect', slot: targetSlot },
        input: {
          propId: prop.id,
          targetSlot,
          pinnedVersionId: img.versionId,
          variantId: input.variantId ?? null,
          models: input.models,
        },
        items: [
          {
            key: 'audit',
            label: `剪影与可读性体检「${prop.name}」`,
          },
        ],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const prop = requirePropView(ctx.propStore, input.propId)

      await helpers.runItem('audit', async (itemCtx) => {
        itemCtx.setProgress(`正在评估「${prop.name}」剪影与 32-64px 可读性…`)
        const img = readPropVersionImageDataUrl(
          ctx.propStore,
          prop.id,
          input.pinnedVersionId,
          input.targetSlot
        )
        if (!img) {
          throw new Error('待体检的道具图像版本缺失。')
        }
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const result = await svc.auditPropIconReadability({
          imageDataUrl: img.dataUrl,
          category: prop.category,
          name: prop.name,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          settings,
          signal: itemCtx.signal,
          callLabel: 'prop-audit',
        })
        itemCtx.addCost(result.estimatedCostUsd)
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        ctx.propStore.update(prop.id, {
          lastAudit: result.audit,
          hasInspected: true,
        })
        itemCtx.setVersionId(img.versionId)
      })
    },
  })

  return {
    generate: generateJob,
    variant: variantJob,
    audit: auditJob,
  }
}

export type PropJobKinds = ReturnType<typeof createPropJobKinds>

export function registerPropJobKinds(
  engine: JobEngine,
  deps: PropJobsDeps = {}
): PropJobKinds {
  const kinds = createPropJobKinds(deps)
  engine.register(kinds.generate)
  engine.register(kinds.variant)
  engine.register(kinds.audit)
  return kinds
}

export const propJobKinds = registerPropJobKinds(jobEngine)
