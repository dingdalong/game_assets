/**
 * Background job kind definitions for all 4 Modular Character Workshop AI operations:
 * - `modular.body`         (lock: `modular:body:<id>`)
 * - `modular.part`         (lock: `modular:part:<id>`)
 * - `modular.extractParts` (lock: `modular:extract:<charId>` or `modular:extract:<charId>/<slot>`)
 * - `modular.compose`      (lock: `modular:composite:<id>`)
 *
 * Every job runs in game scope (`games/<gameId>/_jobs/`), enforces `assertStepReady` gating
 * against `MODULAR_STEPS`, pins input version IDs / uploadIds in `prepare`, supports stable
 * `callLabel` `$0` resume and remote `interactions.cancel`, and persists succeeded sub-items
 * incrementally so partial batch failures never discard completed assets.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import { z } from 'zod'
import { masterSlot } from '../../../shared/character.js'
import type { JobScope } from '../../../shared/jobs.js'
import { assertStepReady, MODULAR_STEPS } from '../../../shared/pipelines.js'
import {
  getModularBodyTypeMeta,
  getModularPartSlotMeta,
  normalizeStyleCapabilities,
  stylePackToLegacyCharacterStyle,
  type CharacterBible,
  type ChromaKeyColor,
  type GameProject,
  type GeminiImageSize,
  type ModelSettings,
  type ModularBaseBody,
  type ModularBodyType,
  type ModularComposeMode,
  type ModularEquipmentPart,
  type ModularFusionAudit,
  type ModularPartSlot,
  type StyleCapabilities,
  type StylePack,
} from '../../../shared/types.js'
import { estimateTextCostUsd, resolveModelSettings } from '../../config.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import {
  buildCharacterBible,
  pickSafestChromaKeyFromPng,
  syncBibleFromMasterImage,
} from '../../services/characterDirector.js'
import { formatGeminiError, parseDataUrl, toDataUrl } from '../../services/geminiClient.js'
import {
  auditModularComposition,
  composeModularImage,
  extractEquipmentPartFromImage,
  generateBaseBody,
  generateEquipmentPart,
} from '../../services/modularDirector.js'
import type { StylePackGenerationContext } from '../../services/spriteGenerator.js'
import type { CharacterStore } from '../../storage/characterStore.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
} from '../../storage/gameProjectStore.js'
import {
  MODULAR_REFERENCE_SLOT,
  sanitizeModularId,
  type ModularStore,
} from '../../storage/modularStore.js'
import { loadStylePack, readStyleAnchorDataUrl } from '../../storage/stylePackStore.js'
import { isAbortError } from '../jobContext.js'
import { defineJobKind, jobEngine, type JobEngine } from '../jobEngine.js'
import { lockCharacterConfigToStylePack } from './characterJobs.js'

const modularBodyTypeSchema = z.enum([
  'female_standard',
  'male_standard',
  'heavy_warrior',
  'agile_youth',
])
const modularPartSlotSchema = z.enum(['outfit', 'weapon_main', 'head', 'back_or_offhand'])
const modularComposeModeSchema = z.enum(['full_dress', 'swap_slot'])
const scaleClassSchema = z.enum(['tiny', 'small', 'standard', 'tall', 'boss'])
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

const optionalIdSchema = z.string().trim().min(1).max(64).nullable().optional()
const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()
const optionalVersionIdSchema = z.string().trim().min(1).max(128).nullable().optional()

export interface ResolvedModularJobGameContext {
  gameId: string
  game: GameProject
  stylePack: StylePack
  capabilities: StyleCapabilities
  styleContext: StylePackGenerationContext
  modularStore: ModularStore
  characterStore: CharacterStore
}

export interface ModularJobServices {
  generateBaseBody: typeof generateBaseBody
  generateEquipmentPart: typeof generateEquipmentPart
  extractEquipmentPartFromImage: typeof extractEquipmentPartFromImage
  composeModularImage: typeof composeModularImage
  auditModularComposition: typeof auditModularComposition
  /** Directly reused from Character Master generation core */
  buildCharacterBible: typeof buildCharacterBible
  /** Directly reused from Character Master generation core */
  syncBibleFromMasterImage: typeof syncBibleFromMasterImage
  /** Directly reused from Character Master generation core */
  pickSafestChromaKeyFromPng: typeof pickSafestChromaKeyFromPng
}

export interface ModularJobsDeps {
  resolveGameContext?: (gameId: string) => ResolvedModularJobGameContext
  uploadOptions?: UploadStorageOptions
  services?: Partial<ModularJobServices>
}

const DEFAULT_SERVICES: ModularJobServices = {
  generateBaseBody,
  generateEquipmentPart,
  extractEquipmentPartFromImage,
  composeModularImage,
  auditModularComposition,
  buildCharacterBible,
  syncBibleFromMasterImage,
  pickSafestChromaKeyFromPng,
}

function defaultResolveGameContext(gameId: string): ResolvedModularJobGameContext {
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
  const anchorDataUrl = readStyleAnchorDataUrl(stylePack.id, 'neutral_char')
  const stores = getGameScopedStores(game.id)
  return {
    gameId: game.id,
    game,
    stylePack,
    capabilities,
    styleContext: { pack: stylePack, anchorDataUrl },
    modularStore: stores.modular,
    characterStore: stores.characters,
  }
}

function requireGameScope(scope: JobScope): string {
  if (scope.kind !== 'game' || !scope.gameId) {
    throw new Error('体模装备任务必须在具体游戏项目作用域内运行。')
  }
  return scope.gameId
}

function dataUrlToBuffer(dataUrl: string): Buffer {
  const parsed = parseDataUrl(dataUrl)
  return Buffer.from(parsed.data, 'base64')
}

function inferImageMimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  return 'image/png'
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

function readStoredAssetReferenceDataUrl(
  modularStore: ModularStore,
  assetId: string
): string | null {
  const vStore = modularStore.getVersionStore(assetId)
  const activeRef = vStore?.active(MODULAR_REFERENCE_SLOT)
  if (!activeRef) return null
  const rel = activeRef.files.image || Object.values(activeRef.files)[0]
  if (!rel) return null
  const resolved = modularStore.resolveVersionFile(assetId, activeRef.id, rel)
  if (!resolved) return null
  const buf = fs.readFileSync(resolved.absPath)
  return toDataUrl(buf.toString('base64'), resolved.mimeType)
}

function readCharacterMasterDataUrl(
  characterStore: CharacterStore,
  characterId: string,
  versionId?: string | null
): { dataUrl: string; versionId: string } | null {
  if (versionId) {
    const vStore = characterStore.getVersionStore(characterId)
    const entry = vStore?.get(versionId)
    if (entry) {
      const rel = entry.files.image || Object.values(entry.files)[0]
      if (rel) {
        const resolved = characterStore.resolveAssetFile(characterId, entry.id, rel)
        if (resolved) {
          const buf = fs.readFileSync(resolved.absPath)
          return {
            versionId: entry.id,
            dataUrl: toDataUrl(buf.toString('base64'), resolved.mimeType),
          }
        }
      }
    }
  }
  const active = characterStore.readActiveFileBuffer(characterId, masterSlot(), 'image')
  if (!active) return null
  return {
    versionId: active.versionId,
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
// Factory for All 4 Modular Job Kinds
// ============================================================================

export function createModularJobKinds(deps: ModularJobsDeps = {}) {
  const resolveGame = deps.resolveGameContext ?? defaultResolveGameContext
  const uploadOptions = deps.uploadOptions
  const svc: ModularJobServices = { ...DEFAULT_SERVICES, ...(deps.services || {}) }

  // --------------------------------------------------------------------------
  // 1. modular.body (`modular:body:<id>`)
  // --------------------------------------------------------------------------
  const bodyInputSchema = z.object({
    bodyId: optionalIdSchema,
    name: z.string().trim().max(120).optional(),
    bodyType: modularBodyTypeSchema.optional(),
    scaleClass: scaleClassSchema.optional(),
    heightScale: z.number().min(0.35).max(2.0).optional(),
    prompt: z.string().max(1500).optional(),
    skinTone: z.string().max(200).optional(),
    hairStyle: z.string().max(300).optional(),
    referenceUploadId: optionalUploadIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })
  type BodyPrepared = {
    bodyId: string
    name: string
    bodyType: ModularBodyType
    prompt: string
    skinTone?: string
    hairStyle?: string
    referenceUploadId?: string | null
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const bodyJob = defineJobKind<z.infer<typeof bodyInputSchema>, BodyPrepared>({
    kind: 'modular.body',
    step: 'bodies',
    input: bodyInputSchema,
    locks: (input) => [`modular:body:${input.bodyId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const overview = ctx.modularStore.getOverview()
      assertStepReady(MODULAR_STEPS, overview.progress, 'bodies')

      if (input.referenceUploadId) {
        const refPath = resolveUploadFilePath(scope, input.referenceUploadId, uploadOptions)
        if (!fs.existsSync(refPath)) {
          throw new Error(`未找到参考图上传文件 "${input.referenceUploadId}"，请重新上传。`)
        }
      }

      const existing = input.bodyId ? ctx.modularStore.loadBaseBody(input.bodyId) : null
      if (input.bodyId && !existing) {
        throw new Error(`素体 "${input.bodyId}" 不存在。`)
      }

      const resolvedType = input.bodyType || existing?.bodyType || 'female_standard'
      const meta = getModularBodyTypeMeta(resolvedType)
      const resolvedName =
        input.name?.trim() || existing?.name || `${ctx.stylePack.name} · ${meta.label}`
      const resolvedPrompt = input.prompt !== undefined ? input.prompt : existing?.prompt ?? ''
      const resolvedSkinTone =
        input.skinTone !== undefined ? input.skinTone.trim() || undefined : existing?.skinTone
      const resolvedHairStyle =
        input.hairStyle !== undefined ? input.hairStyle.trim() || undefined : existing?.hairStyle

      const basePrepared: BodyPrepared = {
        bodyId: existing?.id ?? '',
        name: resolvedName,
        bodyType: resolvedType,
        prompt: resolvedPrompt,
        skinTone: resolvedSkinTone,
        hairStyle: resolvedHairStyle,
        referenceUploadId: input.referenceUploadId ?? null,
        imageSize: input.imageSize,
        models: input.models,
      }

      return {
        title: `生成标准素体：${resolvedName}`,
        target: existing
          ? { workshop: 'modular', assetId: existing.id, step: 'bodies' }
          : { workshop: 'modular', step: 'bodies' },
        locks: existing ? [`modular:body:${existing.id}`] : [],
        input: basePrepared,
        items: [{ key: 'body', label: `生成素体「${resolvedName}」` }],
        commit: () => {
          const body: ModularBaseBody = existing
            ? ctx.modularStore.updateBaseBody(existing.id, {
                ...(input.name?.trim() ? { name: input.name.trim() } : {}),
                ...(input.bodyType ? { bodyType: input.bodyType } : {}),
                ...(input.scaleClass ? { scaleClass: input.scaleClass } : {}),
                ...(input.heightScale !== undefined ? { heightScale: input.heightScale } : {}),
                ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
                ...(input.skinTone !== undefined
                  ? { skinTone: input.skinTone.trim() || undefined }
                  : {}),
                ...(input.hairStyle !== undefined
                  ? { hairStyle: input.hairStyle.trim() || undefined }
                  : {}),
              })
            : ctx.modularStore.createBaseBody({
                name: resolvedName,
                stylePackId: ctx.stylePack.id,
                bodyType: resolvedType,
                scaleClass: input.scaleClass,
                heightScale: input.heightScale,
                prompt: resolvedPrompt,
                skinTone: resolvedSkinTone,
                hairStyle: resolvedHairStyle,
                sourceSummary: `按风格「${ctx.stylePack.name}」生成标准素体`,
              })

          return {
            title: `生成标准素体：${body.name}`,
            target: { workshop: 'modular', assetId: body.id, step: 'bodies' },
            locks: [`modular:body:${body.id}`],
            input: {
              ...basePrepared,
              bodyId: body.id,
              name: body.name,
              bodyType: body.bodyType,
              prompt: body.prompt,
              skinTone: body.skinTone,
              hairStyle: body.hairStyle,
            },
          }
        },
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const body = ctx.modularStore.loadBaseBody(input.bodyId)
      if (!body) throw new Error(`素体 "${input.bodyId}" 不存在。`)

      await helpers.runItem('body', async (itemCtx) => {
        itemCtx.setProgress(`正在生成标准素体「${body.name}」…`)
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size = input.imageSize || settings.imageSize || '1K'

        const referenceImageDataUrl =
          readUploadAsDataUrl(helpers.scope, input.referenceUploadId, uploadOptions) ??
          readStoredAssetReferenceDataUrl(ctx.modularStore, body.id)

        const callLabel = 'body-image'
        const prevInteractionId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.generateBaseBody({
          bodyType: input.bodyType,
          prompt: input.prompt,
          skinTone: input.skinTone,
          hairStyle: input.hairStyle,
          referenceImageDataUrl,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
          fallbackPerspective: ctx.stylePack.techSpecs.perspective,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevInteractionId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const saved = ctx.modularStore.saveBodyImageVersion(body.id, {
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          label: `素体生成 · ${body.name}`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 2. modular.part (`modular:part:<id>`)
  // --------------------------------------------------------------------------
  const partInputSchema = z.object({
    partId: optionalIdSchema,
    name: z.string().trim().max(120).optional(),
    slot: modularPartSlotSchema.optional(),
    prompt: z.string().max(1500).optional(),
    paletteNote: z.string().max(300).optional(),
    referenceUploadId: optionalUploadIdSchema,
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })
  type PartPrepared = {
    partId: string
    name: string
    slot: ModularPartSlot
    prompt: string
    paletteNote?: string
    referenceUploadId?: string | null
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const partJob = defineJobKind<z.infer<typeof partInputSchema>, PartPrepared>({
    kind: 'modular.part',
    step: 'parts',
    input: partInputSchema,
    locks: (input) => [`modular:part:${input.partId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const overview = ctx.modularStore.getOverview()
      assertStepReady(MODULAR_STEPS, overview.progress, 'parts')

      if (input.referenceUploadId) {
        const refPath = resolveUploadFilePath(scope, input.referenceUploadId, uploadOptions)
        if (!fs.existsSync(refPath)) {
          throw new Error(`未找到参考图上传文件 "${input.referenceUploadId}"，请重新上传。`)
        }
      }

      const existing = input.partId ? ctx.modularStore.loadEquipmentPart(input.partId) : null
      if (input.partId && !existing) {
        throw new Error(`装备件 "${input.partId}" 不存在。`)
      }

      const effectivePrompt = (input.prompt ?? existing?.prompt ?? '').trim()
      if (!effectivePrompt) {
        throw new Error('请输入装备或服饰的外观描述。')
      }
      const resolvedSlot: ModularPartSlot = input.slot || existing?.slot || 'outfit'
      const resolvedName = input.name?.trim() || existing?.name || effectivePrompt.slice(0, 18)
      const resolvedPaletteNote =
        input.paletteNote !== undefined
          ? input.paletteNote.trim() || undefined
          : existing?.paletteNote

      const basePrepared: PartPrepared = {
        partId: existing?.id ?? '',
        name: resolvedName,
        slot: resolvedSlot,
        prompt: effectivePrompt,
        paletteNote: resolvedPaletteNote,
        referenceUploadId: input.referenceUploadId ?? null,
        imageSize: input.imageSize,
        models: input.models,
      }

      return {
        title: `生成装备件：${resolvedName}`,
        target: existing
          ? { workshop: 'modular', assetId: existing.id, step: 'parts', slot: resolvedSlot }
          : { workshop: 'modular', step: 'parts', slot: resolvedSlot },
        locks: existing ? [`modular:part:${existing.id}`] : [],
        input: basePrepared,
        items: [
          {
            key: 'part',
            label: `生成${getModularPartSlotMeta(resolvedSlot).shortLabel}「${resolvedName}」`,
          },
        ],
        commit: () => {
          const part: ModularEquipmentPart = existing
            ? ctx.modularStore.updateEquipmentPart(existing.id, {
                ...(input.name?.trim() ? { name: input.name.trim() } : {}),
                ...(input.slot ? { slot: input.slot } : {}),
                prompt: effectivePrompt,
                ...(input.paletteNote !== undefined
                  ? { paletteNote: input.paletteNote.trim() || undefined }
                  : {}),
              })
            : ctx.modularStore.createEquipmentPart({
                name: resolvedName,
                slot: resolvedSlot,
                stylePackId: ctx.stylePack.id,
                prompt: effectivePrompt,
                paletteNote: resolvedPaletteNote,
                sourceSummary: `按风格「${ctx.stylePack.name}」原创生成`,
              })

          return {
            title: `生成装备件：${part.name}`,
            target: { workshop: 'modular', assetId: part.id, step: 'parts', slot: part.slot },
            locks: [`modular:part:${part.id}`],
            input: {
              ...basePrepared,
              partId: part.id,
              name: part.name,
              slot: part.slot,
              prompt: part.prompt,
              paletteNote: part.paletteNote,
            },
          }
        },
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const part = ctx.modularStore.loadEquipmentPart(input.partId)
      if (!part) throw new Error(`装备件 "${input.partId}" 不存在。`)

      await helpers.runItem('part', async (itemCtx) => {
        itemCtx.setProgress(`正在生成装备件「${part.name}」…`)
        const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
        const size = input.imageSize || settings.imageSize || '1K'

        const referenceImageDataUrl =
          readUploadAsDataUrl(helpers.scope, input.referenceUploadId, uploadOptions) ??
          readStoredAssetReferenceDataUrl(ctx.modularStore, part.id)

        const callLabel = 'part-image'
        const prevInteractionId = itemCtx.getRecordedInteraction(callLabel)
        const result = await svc.generateEquipmentPart({
          slot: input.slot,
          prompt: input.prompt,
          paletteNote: input.paletteNote,
          referenceImageDataUrl,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
          fallbackPerspective: ctx.stylePack.techSpecs.perspective,
          imageSize: size,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevInteractionId, result.interactionId)) {
          itemCtx.addCost(result.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const saved = ctx.modularStore.savePartImageVersion(part.id, {
          pngBuffer: dataUrlToBuffer(result.imageDataUrl),
          label: `装备生成 · ${part.name}`,
          jobId: helpers.job.id,
          interactionId: result.interactionId,
        })
        itemCtx.setVersionId(saved.version.id)
      })
    },
  })

  // --------------------------------------------------------------------------
  // 3. modular.extractParts (`modular:extract:<charId>` / per-slot child lock)
  // --------------------------------------------------------------------------
  const extractSlotSpecSchema = z.object({
    slot: modularPartSlotSchema,
    name: z.string().trim().max(120).optional(),
    extraHint: z.string().trim().max(500).optional(),
    partId: optionalIdSchema,
  })

  const extractPartsInputSchema = z.object({
    characterId: optionalIdSchema,
    masterVersionId: optionalVersionIdSchema,
    sourceUploadId: optionalUploadIdSchema,
    slots: z
      .array(z.union([modularPartSlotSchema, extractSlotSpecSchema]))
      .min(1, '请至少选择一个需要提取的装备槽位。')
      .max(4),
    extraHint: z.string().trim().max(500).optional(),
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface PreparedExtractSlot {
    slot: ModularPartSlot
    name: string
    extraHint?: string
    partId?: string | null
  }

  interface ExtractPartsPrepared {
    characterId: string | null
    pinnedMasterVersionId: string | null
    sourceUploadId: string | null
    sourceLabel: string
    sourceCharacterName?: string
    slots: PreparedExtractSlot[]
    extraHint?: string
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const extractPartsJob = defineJobKind<
    z.infer<typeof extractPartsInputSchema>,
    ExtractPartsPrepared
  >({
    kind: 'modular.extractParts',
    step: 'parts',
    input: extractPartsInputSchema,
    locks: (input) => {
      const sourceKey = input.characterId
        ? input.characterId
        : `upload_${input.sourceUploadId || 'custom'}`
      if (input.slots.length === 1) {
        return [`modular:extract:${sourceKey}/${input.slots[0].slot}`]
      }
      return [`modular:extract:${sourceKey}`]
    },
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const overview = ctx.modularStore.getOverview()
      assertStepReady(MODULAR_STEPS, overview.progress, 'parts')

      let characterId: string | null = null
      let pinnedMasterVersionId: string | null = null
      let sourceUploadId: string | null = null
      let sourceLabel = '上传参考图'
      let sourceCharacterName: string | undefined

      if (input.sourceUploadId) {
        const upPath = resolveUploadFilePath(scope, input.sourceUploadId, uploadOptions)
        if (!fs.existsSync(upPath)) {
          throw new Error(`未找到上传文件 "${input.sourceUploadId}"，请重新上传后再试。`)
        }
        sourceUploadId = input.sourceUploadId
      } else if (input.characterId) {
        const charRecord = ctx.characterStore.get(input.characterId)
        if (!charRecord) {
          throw new Error(`角色 "${input.characterId}" 不存在。`)
        }
        const masterImg = readCharacterMasterDataUrl(
          ctx.characterStore,
          charRecord.id,
          input.masterVersionId
        )
        if (!masterImg) {
          throw new Error(`角色「${charRecord.name}」尚未生成正面定妆图，无法提取装备。`)
        }
        characterId = charRecord.id
        pinnedMasterVersionId = masterImg.versionId
        sourceCharacterName = charRecord.name
        sourceLabel = `角色「${charRecord.name}」`
      } else {
        throw new Error('请先选择已有角色或上传一张包含装备的角色图。')
      }

      // Deduplicate slots while preserving request order
      const seenSlots = new Set<ModularPartSlot>()
      const preparedSlots: PreparedExtractSlot[] = []
      for (const rawSpec of input.slots) {
        const spec = typeof rawSpec === 'string' ? { slot: rawSpec } : rawSpec
        if (seenSlots.has(spec.slot)) continue
        seenSlots.add(spec.slot)
        const slotMeta = getModularPartSlotMeta(spec.slot)
        const defaultName = sourceCharacterName
          ? `${sourceCharacterName.slice(0, 10)} · ${slotMeta.shortLabel}`
          : `${slotMeta.shortLabel}拆解件`
        preparedSlots.push({
          slot: spec.slot,
          name: spec.name?.trim() || defaultName,
          extraHint: spec.extraHint?.trim() || undefined,
          partId: spec.partId ?? null,
        })
      }

      return {
        title: `提取装备（${preparedSlots.length} 项）：${sourceLabel}`,
        target: { workshop: 'modular', step: 'parts' },
        input: {
          characterId,
          pinnedMasterVersionId,
          sourceUploadId,
          sourceLabel,
          sourceCharacterName,
          slots: preparedSlots,
          extraHint: input.extraHint,
          imageSize: input.imageSize,
          models: input.models,
        },
        items: preparedSlots.map((spec) => ({
          key: spec.slot,
          label: `提取${getModularPartSlotMeta(spec.slot).shortLabel}（${spec.name}）`,
        })),
      }
    },
    narrowToItems: (input, itemKeys) => {
      const wanted = new Set(itemKeys)
      const remaining = input.slots.filter((s) => wanted.has(s.slot))
      return {
        ...input,
        slots: remaining.length > 0 ? remaining : input.slots,
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const settings = resolveModelSettings(input.models as Partial<ModelSettings> | undefined)
      const imageSize = input.imageSize || settings.imageSize || '1K'

      let sourceImageDataUrl: string | null = null
      if (input.sourceUploadId) {
        sourceImageDataUrl = readUploadAsDataUrl(helpers.scope, input.sourceUploadId, uploadOptions)
      } else if (input.characterId) {
        const master = readCharacterMasterDataUrl(
          ctx.characterStore,
          input.characterId,
          input.pinnedMasterVersionId
        )
        sourceImageDataUrl = master?.dataUrl ?? null
      }
      if (!sourceImageDataUrl) {
        throw new Error('源角色图片缺失，无法执行装备拆件提取。')
      }

      // Run slots in parallel; global image concurrency & 60s circuit breaking are governed by geminiScheduler.
      // Every succeeded slot is persisted to modularStore immediately so partial failures never discard completed parts.
      await Promise.allSettled(
        input.slots.map((spec) =>
          helpers.runItem(spec.slot, async (itemCtx) => {
            const slotMeta = getModularPartSlotMeta(spec.slot)
            itemCtx.setProgress(`正在从${input.sourceLabel}提取「${slotMeta.shortLabel}」…`)

            const callLabel = `extract-${spec.slot}`
            const prevInteractionId = itemCtx.getRecordedInteraction(callLabel)
            const result = await svc.extractEquipmentPartFromImage({
              sourceImageDataUrl: sourceImageDataUrl!,
              slot: spec.slot,
              extraHint: spec.extraHint || input.extraHint,
              stylePack: ctx.stylePack,
              imageSize,
              signal: itemCtx.signal,
              callLabel,
            })
            if (!isResumedInteraction(prevInteractionId, result.interactionId)) {
              itemCtx.addCost(result.estimatedCostUsd)
            }
            if (helpers.isCancelled() || itemCtx.signal.aborted) return

            const pngBuffer = dataUrlToBuffer(result.imageDataUrl)
            if (spec.partId && ctx.modularStore.loadEquipmentPart(spec.partId)) {
              const saved = ctx.modularStore.savePartImageVersion(spec.partId, {
                pngBuffer,
                label: `拆件提取 · ${spec.name}`,
                jobId: helpers.job.id,
                interactionId: result.interactionId,
              })
              itemCtx.setVersionId(saved.version.id)
            } else {
              const created = ctx.modularStore.createEquipmentPart(
                {
                  name: spec.name,
                  slot: spec.slot,
                  stylePackId: ctx.stylePack.id,
                  prompt:
                    spec.extraHint ||
                    input.extraHint ||
                    `从${input.sourceLabel}提取的独立${slotMeta.shortLabel}`,
                  sourceSummary: `从${input.sourceLabel}拆件提取`,
                  extractedFromProjectId: input.characterId,
                  extractedFromCharacterName: input.sourceCharacterName,
                },
                {
                  pngBuffer,
                  label: `拆件提取 · ${spec.name}`,
                  jobId: helpers.job.id,
                  interactionId: result.interactionId,
                }
              )
              if (created.activeVersionId) {
                itemCtx.setVersionId(created.activeVersionId)
              }
            }
          })
        )
      )
    },
  })

  // --------------------------------------------------------------------------
  // 4. modular.compose (`modular:composite:<id>`)
  // --------------------------------------------------------------------------
  const composeInputSchema = z.object({
    compositeId: optionalIdSchema,
    name: z.string().trim().max(120).optional(),
    mode: modularComposeModeSchema.optional(),
    baseBodyId: z.string().trim().min(1, '请先选择一个标准素体。').max(64),
    equippedPartIds: z.record(z.string(), z.string().trim().min(1).max(64)),
    swapSlot: modularPartSlotSchema.nullable().optional(),
    sourceCompositeId: optionalIdSchema,
    sourceCharacterId: optionalIdSchema,
    sourceMasterUploadId: optionalUploadIdSchema,
    maskUploadId: optionalUploadIdSchema,
    faceHairNote: z.string().max(400).optional(),
    dressingNote: z.string().max(500).optional(),
    skipAudit: z.boolean().optional(),
    imageSize: imageSizeSchema.optional(),
    models: modelSettingsOverrideSchema,
  })

  interface PinnedComposePart {
    slot: ModularPartSlot
    partId: string
    versionId: string
  }

  interface ComposePrepared {
    targetCompositeId: string
    isExistingComposite: boolean
    name?: string
    mode: ModularComposeMode
    baseBodyId: string
    pinnedBodyVersionId: string
    pinnedParts: PinnedComposePart[]
    swapSlot: ModularPartSlot | null
    sourceCompositeId: string | null
    pinnedSourceCompositeVersionId: string | null
    sourceCharacterId: string | null
    pinnedSourceCharacterMasterVersionId: string | null
    sourceCharacterName?: string
    sourceMasterUploadId: string | null
    maskUploadId: string | null
    faceHairNote?: string
    dressingNote?: string
    skipAudit?: boolean
    imageSize?: GeminiImageSize
    models?: z.infer<typeof modelSettingsOverrideSchema>
  }

  const composeJob = defineJobKind<z.infer<typeof composeInputSchema>, ComposePrepared>({
    kind: 'modular.compose',
    step: 'compose',
    input: composeInputSchema,
    locks: (input) => [`modular:composite:${input.targetCompositeId}`],
    prepare: (input, scope) => {
      const gameId = requireGameScope(scope)
      const ctx = resolveGame(gameId)
      const overview = ctx.modularStore.getOverview()
      assertStepReady(MODULAR_STEPS, overview.progress, 'compose')

      const body = ctx.modularStore.loadBaseBody(input.baseBodyId)
      if (!body || !body.activeVersionId) {
        throw new Error('选中的标准素体不存在或尚未生成图像。')
      }

      const pinnedParts: PinnedComposePart[] = []
      const seenSlots = new Set<ModularPartSlot>()
      for (const [rawSlot, partId] of Object.entries(input.equippedPartIds || {})) {
        if (!partId) continue
        const part = ctx.modularStore.loadEquipmentPart(partId)
        if (!part || !part.activeVersionId) {
          throw new Error(`选中的装备件 "${partId}" 不存在或尚未生成图像。`)
        }
        const effectiveSlot =
          rawSlot === 'outfit' ||
          rawSlot === 'weapon_main' ||
          rawSlot === 'head' ||
          rawSlot === 'back_or_offhand'
            ? rawSlot
            : part.slot
        if (seenSlots.has(effectiveSlot)) continue
        seenSlots.add(effectiveSlot)
        pinnedParts.push({
          slot: effectiveSlot,
          partId: part.id,
          versionId: part.activeVersionId,
        })
      }
      if (pinnedParts.length === 0) {
        throw new Error('请至少勾选 1 件有效装备件再进行融合合成。')
      }

      const mode: ModularComposeMode = input.mode === 'swap_slot' ? 'swap_slot' : 'full_dress'
      const swapSlot = mode === 'swap_slot' ? input.swapSlot ?? null : null
      if (mode === 'swap_slot') {
        if (!swapSlot) {
          throw new Error('局部换装模式下请指定需要替换的目标槽位。')
        }
        if (!pinnedParts.some((p) => p.slot === swapSlot)) {
          throw new Error('局部换装模式下，请为目标槽位选择一件新装备。')
        }
      }

      let isExistingComposite = false
      let targetCompositeId: string
      if (input.compositeId) {
        const existingComp = ctx.modularStore.loadComposite(input.compositeId)
        if (!existingComp) {
          throw new Error(`融合定妆记录 "${input.compositeId}" 不存在。`)
        }
        isExistingComposite = true
        targetCompositeId = existingComp.id
      } else {
        targetCompositeId = sanitizeModularId(
          `comp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
          'composite'
        )
      }

      let sourceCompositeId: string | null = null
      let pinnedSourceCompositeVersionId: string | null = null
      let sourceCharacterId: string | null = null
      let pinnedSourceCharacterMasterVersionId: string | null = null
      let sourceCharacterName: string | undefined
      let sourceMasterUploadId: string | null = null

      if (mode === 'swap_slot') {
        if (input.sourceMasterUploadId) {
          const upPath = resolveUploadFilePath(scope, input.sourceMasterUploadId, uploadOptions)
          if (!fs.existsSync(upPath)) {
            throw new Error(`未找到换装底图上传文件 "${input.sourceMasterUploadId}"。`)
          }
          sourceMasterUploadId = input.sourceMasterUploadId
        } else if (input.sourceCompositeId || (isExistingComposite && !input.sourceCharacterId)) {
          const refCompId = input.sourceCompositeId || targetCompositeId
          const refComp = ctx.modularStore.loadComposite(refCompId)
          if (!refComp || !refComp.activeVersionId) {
            throw new Error(`未找到可局部换装的融合定妆底图 "${refCompId}"。`)
          }
          sourceCompositeId = refComp.id
          pinnedSourceCompositeVersionId = refComp.activeVersionId
        } else if (input.sourceCharacterId) {
          const charRec = ctx.characterStore.get(input.sourceCharacterId)
          if (!charRec) {
            throw new Error(`角色 "${input.sourceCharacterId}" 不存在。`)
          }
          const master = readCharacterMasterDataUrl(ctx.characterStore, charRec.id)
          if (!master) {
            throw new Error(`角色「${charRec.name}」尚未生成正面定妆图，无法局部换装。`)
          }
          sourceCharacterId = charRec.id
          pinnedSourceCharacterMasterVersionId = master.versionId
          sourceCharacterName = charRec.name
        }
      }

      if (input.maskUploadId) {
        const maskPath = resolveUploadFilePath(scope, input.maskUploadId, uploadOptions)
        if (!fs.existsSync(maskPath)) {
          throw new Error(`未找到遮罩上传文件 "${input.maskUploadId}"。`)
        }
      }

      return {
        title:
          mode === 'swap_slot'
            ? `局部换装融合：${input.name?.trim() || body.name}`
            : `融合穿戴定妆：${input.name?.trim() || body.name}`,
        target: { workshop: 'modular', assetId: targetCompositeId, step: 'compose' },
        input: {
          targetCompositeId,
          isExistingComposite,
          name: input.name?.trim() || undefined,
          mode,
          baseBodyId: body.id,
          pinnedBodyVersionId: body.activeVersionId,
          pinnedParts,
          swapSlot,
          sourceCompositeId,
          pinnedSourceCompositeVersionId,
          sourceCharacterId,
          pinnedSourceCharacterMasterVersionId,
          sourceCharacterName,
          sourceMasterUploadId,
          maskUploadId: input.maskUploadId ?? null,
          faceHairNote: input.faceHairNote,
          dressingNote: input.dressingNote,
          skipAudit: input.skipAudit,
          imageSize: input.imageSize,
          models: input.models,
        },
        items: [
          {
            key: 'compose',
            label: mode === 'swap_slot' ? '局部换装融合定妆' : '素体与装备融合定妆',
          },
        ],
      }
    },
    run: async (input, helpers) => {
      const gameId = requireGameScope(helpers.scope)
      const ctx = resolveGame(gameId)
      const body = ctx.modularStore.loadBaseBody(input.baseBodyId)
      const bodyDataUrl = body
        ? ctx.modularStore.readBaseBodyDataUrl(body.id, input.pinnedBodyVersionId)
        : null
      if (!body || !bodyDataUrl) {
        throw new Error('选中的标准素体不存在或图像文件缺失。')
      }

      const loadedParts: Array<{ part: ModularEquipmentPart; dataUrl: string }> = []
      for (const pinned of input.pinnedParts) {
        const part = ctx.modularStore.loadEquipmentPart(pinned.partId)
        const dataUrl = part
          ? ctx.modularStore.readEquipmentPartDataUrl(part.id, pinned.versionId)
          : null
        if (!part || !dataUrl) {
          throw new Error(`装备件 "${pinned.partId}" 不存在或图像文件缺失。`)
        }
        loadedParts.push({ part, dataUrl })
      }

      let currentMasterDataUrl: string | null = null
      if (input.mode === 'swap_slot') {
        if (input.sourceMasterUploadId) {
          currentMasterDataUrl = readUploadAsDataUrl(
            helpers.scope,
            input.sourceMasterUploadId,
            uploadOptions
          )
        } else if (input.sourceCompositeId) {
          currentMasterDataUrl = ctx.modularStore.readCompositeDataUrl(
            input.sourceCompositeId,
            input.pinnedSourceCompositeVersionId ?? undefined
          )
        } else if (input.sourceCharacterId) {
          const master = readCharacterMasterDataUrl(
            ctx.characterStore,
            input.sourceCharacterId,
            input.pinnedSourceCharacterMasterVersionId
          )
          currentMasterDataUrl = master?.dataUrl ?? null
        }
      }

      const maskDataUrl = readUploadAsDataUrl(helpers.scope, input.maskUploadId, uploadOptions)

      await helpers.runItem('compose', async (itemCtx) => {
        const baseSettings = resolveModelSettings(
          input.models as Partial<ModelSettings> | undefined
        )
        const settings: ModelSettings = {
          ...baseSettings,
          ...(input.imageSize ? { imageSize: input.imageSize } : {}),
        }

        itemCtx.setProgress('正在执行素体与装备融合生图…')
        const callLabel = 'compose-image'
        const prevInteractionId = itemCtx.getRecordedInteraction(callLabel)
        const rendered = await svc.composeModularImage({
          mode: input.mode,
          body,
          bodyDataUrl,
          parts: loadedParts,
          currentMasterDataUrl,
          swapSlot: input.swapSlot,
          maskDataUrl,
          faceHairNote: input.faceHairNote,
          dressingNote: input.dressingNote,
          stylePack: ctx.stylePack,
          styleAnchorDataUrl: ctx.styleContext.anchorDataUrl,
          fallbackStyle: stylePackToLegacyCharacterStyle(ctx.stylePack),
          fallbackPerspective: ctx.stylePack.techSpecs.perspective,
          settings,
          signal: itemCtx.signal,
          callLabel,
        })
        if (!isResumedInteraction(prevInteractionId, rendered.interactionId)) {
          itemCtx.addCost(rendered.estimatedCostUsd)
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        // Directly reuse Character Master generation core: lock config -> buildCharacterBible -> syncBibleFromMasterImage
        const lockedConfig = lockCharacterConfigToStylePack(
          rendered.syntheticConfig,
          ctx.stylePack
        )
        itemCtx.setProgress('正在复用角色定妆设定核心锁定 CharacterBible…')
        let lockedBible: CharacterBible = await svc.buildCharacterBible(
          lockedConfig,
          settings,
          null,
          ctx.stylePack
        )
        itemCtx.addCost(estimateTextCostUsd())
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        try {
          itemCtx.setProgress('正在同步融合定妆图视觉设定…')
          lockedBible = await svc.syncBibleFromMasterImage(
            lockedBible,
            rendered.imageDataUrl,
            settings
          )
          itemCtx.addCost(estimateTextCostUsd())
        } catch (syncErr) {
          if (isAbortError(syncErr) || helpers.isCancelled()) throw syncErr
          console.warn(
            `[modularJobs] syncBibleFromMasterImage skipped (non-fatal): ${formatGeminiError(syncErr)}`
          )
          try {
            const picked = svc.pickSafestChromaKeyFromPng(
              dataUrlToBuffer(rendered.imageDataUrl),
              lockedBible.recommendedChromaHex
            ).chromaHex
            lockedBible = { ...lockedBible, recommendedChromaHex: picked }
          } catch {
            // keep existing chroma pick
          }
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const verifiedChroma: ChromaKeyColor = lockedBible.recommendedChromaHex || '#00FF00'

        let audit: ModularFusionAudit | null = null
        if (!input.skipAudit) {
          try {
            itemCtx.setProgress('正在执行融合质量视觉体检…')
            const qa = await svc.auditModularComposition({
              baseImageDataUrl: rendered.baseImageUrlForPrompt,
              composedImageDataUrl: rendered.imageDataUrl,
              parts: rendered.indexedParts.map((p) => ({
                slot: p.slot,
                name: p.name,
                imageDataUrl: p.dataUrl,
              })),
              mode: rendered.effectiveMode,
              settings,
              signal: itemCtx.signal,
            })
            audit = qa.audit
            itemCtx.addCost(qa.costUsd)
          } catch (auditErr) {
            if (isAbortError(auditErr) || helpers.isCancelled()) throw auditErr
            console.warn(
              `[modularJobs] auditModularComposition skipped (non-fatal): ${formatGeminiError(auditErr)}`
            )
          }
        }
        if (helpers.isCancelled() || itemCtx.signal.aborted) return

        const pngBuffer = dataUrlToBuffer(rendered.imageDataUrl)
        const partLabel = loadedParts
          .map((p) => p.part.name)
          .slice(0, 2)
          .join('+')
        const compositeName =
          input.name?.trim() ||
          lockedBible.name?.trim() ||
          `${body.name} · ${partLabel || '融合定妆'}`

        const existingComp = ctx.modularStore.loadComposite(input.targetCompositeId)
        if (existingComp) {
          const saved = ctx.modularStore.saveCompositeVersion(existingComp.id, {
            pngBuffer,
            mode: rendered.effectiveMode,
            interactionId: rendered.interactionId,
            bible: lockedBible,
            chromaHex: verifiedChroma,
            recipe: rendered.recipe,
            audit,
            sourceCharacterId: input.sourceCharacterId,
            sourceCharacterName: input.sourceCharacterName,
            label:
              rendered.effectiveMode === 'swap_slot'
                ? `局部换装 · ${compositeName}`
                : `融合定妆 · ${compositeName}`,
            jobId: helpers.job.id,
          })
          itemCtx.setVersionId(saved.version.id)
        } else {
          const created = ctx.modularStore.createComposite(
            {
              id: input.targetCompositeId,
              name: compositeName,
              mode: rendered.effectiveMode,
              stylePackId: ctx.stylePack.id,
              interactionId: rendered.interactionId,
              bible: lockedBible,
              chromaHex: verifiedChroma,
              recipe: rendered.recipe,
              audit,
              linkedProjectId: input.sourceCharacterId,
              sourceCharacterId: input.sourceCharacterId,
              sourceCharacterName: input.sourceCharacterName,
            },
            {
              pngBuffer,
              label:
                rendered.effectiveMode === 'swap_slot'
                  ? `局部换装 · ${compositeName}`
                  : `融合定妆 · ${compositeName}`,
              jobId: helpers.job.id,
            }
          )
          if (created.activeVersionId) {
            itemCtx.setVersionId(created.activeVersionId)
          }
        }
      })
    },
  })

  return {
    body: bodyJob,
    part: partJob,
    extractParts: extractPartsJob,
    compose: composeJob,
  }
}

export type ModularJobKinds = ReturnType<typeof createModularJobKinds>

export function registerModularJobKinds(
  engine: JobEngine,
  deps: ModularJobsDeps = {}
): ModularJobKinds {
  const kinds = createModularJobKinds(deps)
  engine.register(kinds.body)
  engine.register(kinds.part)
  engine.register(kinds.extractParts)
  engine.register(kinds.compose)
  return kinds
}

export const modularJobKinds = registerModularJobKinds(jobEngine)
