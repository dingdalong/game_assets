import fs from 'node:fs'
import { TRPCError } from '@trpc/server'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import {
  actionDirSlot,
  createDefaultCharacterProcessConfig,
  parseCharacterSlot,
  type CharacterSingleSlot,
  type CharacterSummary,
  type CharacterView,
} from '../../../shared/character.js'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import {
  clampProcessConfigToCapabilities,
  CORE_STUDIO_ACTION_FPS,
  CORE_STUDIO_ACTIONS,
  normalizeStyleCapabilities,
  type CharacterBible,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type FrameOffset,
  type PixelProcessConfig,
  type SyncExportResult,
} from '../../../shared/types.js'
import {
  jobEngine,
  type JobEngine,
  type JobKindDefinition,
} from '../../jobs/jobEngine.js'
import {
  characterJobKinds,
  lockCharacterConfigToStylePack,
  type CharacterJobKinds,
} from '../../jobs/kinds/characterJobs.js'
import type { UploadStorageOptions } from '../../routes/uploadRoutes.js'
import { getMotionEntry } from '../../services/motionLibrary.js'
import { extractActionStripFromVideoBuffer } from '../../services/videoActionPipeline.js'
import { assertSafeCharId, type UpdateRulerPatch } from '../../storage/characterStore.js'
import { sanitizeId } from '../../storage/fsUtils.js'
import {
  findGamesReferencingStylePack,
  getGameScopedStores,
  loadGameProject,
  updateGameProject,
} from '../../storage/gameProjectStore.js'
import { loadStylePack } from '../../storage/stylePackStore.js'
import {
  consumeUploadedBuffer,
  isPlainObject,
  mapRouterError as mapCharacterError,
  resolveSyncExportFiles,
  syncExportFileSchema,
} from '../routerHelpers.js'
import { gameProcedure, router, type GameTrpcContext } from '../trpc.js'

const direction8Schema = z.enum(['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'])
const chromaHexSchema = z.enum(['#FF00FF', '#00FF00', '#00FFFF'])
const characterIdSchema = z.string().trim().min(1, '缺少角色 ID。').max(64)
const versionIdSchema = z.string().trim().min(1, '缺少版本 ID。').max(128)
const uploadIdSchema = z.string().trim().min(1, '缺少上传文件 ID。').max(128)
const actionTypeSchema = z.string().trim().min(1, '缺少动作类型。').max(48)

const modelSettingsOverrideSchema = z
  .object({
    textModel: z.string().min(1).optional(),
    imageModel: z.string().min(1).optional(),
    videoModel: z.string().min(1).optional(),
    imageSize: z.enum(['1K', '2K', '4K']).optional(),
    batchImageSize: z.enum(['1K', '2K', '4K']).optional(),
  })
  .optional()

const partialCharacterConfigSchema = z.custom<Partial<CharacterConfig>>(
  (v) => isPlainObject(v),
  'config 必须是合法的配置对象'
)

const partialProcessConfigSchema = z.custom<Partial<PixelProcessConfig>>(
  (v) => isPlainObject(v),
  'processConfig 必须是合法的后期配置对象'
)

const characterBibleSchema = z.custom<CharacterBible>(
  (v) => isPlainObject(v),
  'bible 必须是合法的角色设定对象'
)

const spriteCalibrationAnchorSchema = z.object({
  coreTopNorm: z.number().min(0).max(1),
  coreBottomNorm: z.number().min(0).max(1),
  pivotXNorm: z.number().min(0).max(1),
  source: z.enum(['ai', 'manual']),
  updatedAt: z.string().min(1),
  note: z.string().max(120).optional(),
})

const updateRulerPatchSchema = z.discriminatedUnion('scope', [
  z.object({
    scope: z.literal('master'),
    calibration: spriteCalibrationAnchorSchema.nullable(),
  }),
  z.object({
    scope: z.literal('anchor'),
    direction: direction8Schema,
    calibration: spriteCalibrationAnchorSchema.nullable(),
  }),
  z.object({
    scope: z.literal('action'),
    actionType: actionTypeSchema,
    direction: direction8Schema,
    calibration: spriteCalibrationAnchorSchema.nullable(),
  }),
  z.object({
    scope: z.literal('batch'),
    calibrations: z.custom<Partial<CharacterCalibrationMap>>(
      (v) => isPlainObject(v),
      'calibrations 必须是合法对象'
    ),
  }),
])

const frameOffsetSchema = z.object({
  dx: z.number().finite(),
  dy: z.number().finite(),
})

const VALID_DIRECTIONS_8 = new Set<string>(['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'])

const actionDirectionOffsetsSchema = z
  .record(z.string(), z.array(frameOffsetSchema).max(64).nullable())
  .refine(
    (rec) => Object.keys(rec).every((k) => VALID_DIRECTIONS_8.has(k)),
    'actionOffsets 包含非法的方向标识'
  )

const characterConfigPatchFieldsSchema = {
  name: z.string().trim().min(1).max(120).optional(),
  tags: z.array(z.string().max(48)).max(24).optional(),
  config: partialCharacterConfigSchema.optional(),
  processConfig: partialProcessConfigSchema.optional(),
  chromaHex: chromaHexSchema.optional(),
  pinnedActions: z.array(actionTypeSchema).max(32).optional(),
  actionFps: z.record(z.string(), z.number().min(1).max(60)).optional(),
}

const flushDraftBodySchema = z.object({
  gameId: z.string().trim().min(1).max(64).optional(),
  ...characterConfigPatchFieldsSchema,
  bible: characterBibleSchema.nullable().optional(),
  calibrations: z
    .custom<Partial<CharacterCalibrationMap>>(
      (v) => isPlainObject(v),
      'calibrations 必须是合法对象'
    )
    .optional(),
  actionOffsets: z.record(z.string(), actionDirectionOffsetsSchema).optional(),
})

const singleSlotSchema = z.string().refine((s): s is CharacterSingleSlot => {
  const parsed = parseCharacterSlot(s)
  return Boolean(
    parsed &&
      (parsed.kind === 'master' ||
        parsed.kind === 'anchor' ||
        parsed.kind === 'action_dir' ||
        parsed.kind === 'variant')
  )
}, '非法的单槽位标识')

function alignViewToGameStyle(view: CharacterView, ctx: GameTrpcContext): CharacterView {
  return {
    ...view,
    config: lockCharacterConfigToStylePack(view.config, ctx.stylePack),
    processConfig: clampProcessConfigToCapabilities(
      view.processConfig,
      ctx.capabilities,
      ctx.stylePack.techSpecs.defaultSpriteSize
    ),
  }
}

function buildDefaultConfigForGame(
  ctx: GameTrpcContext,
  override?: Partial<CharacterConfig>
): CharacterConfig {
  const base: CharacterConfig = {
    prompt: '',
    style: 'hd_2d',
    perspective: ctx.stylePack.techSpecs.perspective,
    spriteSize: ctx.stylePack.techSpecs.defaultSpriteSize,
    directionMode: 'mirror_5',
    walkFrameCount: 8,
    walkEngine: 'video_omni',
    videoResolution: '720p',
    motionRenderStyle: 'openpose',
    useMultiViewVideoRef: true,
    useMotionTemplate: true,
    idleMotionPreset: 'micro_calm',
    scaleClass: 'standard',
    heightScale: 1.0,
    ...(override || {}),
  }
  return lockCharacterConfigToStylePack(base, ctx.stylePack)
}

export interface CharacterJobStartResult {
  jobId: string
  job: JobRecord
}

export interface CharacterRouterDeps {
  engine?: JobEngine
  kinds?: CharacterJobKinds
  uploadOptions?: UploadStorageOptions
}

export function createCharacterRouter(deps: CharacterRouterDeps = {}) {
  const engine = deps.engine ?? jobEngine
  const kinds = deps.kinds ?? characterJobKinds
  const uploadOptions = deps.uploadOptions

  const startJob = async <TInput, TPrepared>(
    kindDef: JobKindDefinition<TInput, TPrepared>,
    gameId: string,
    input: TInput
  ): Promise<CharacterJobStartResult> => {
    try {
      const job = await engine.start(kindDef, { kind: 'game', gameId }, input)
      return { jobId: job.id, job: job as JobRecord }
    } catch (err) {
      mapCharacterError(err)
    }
  }

  return router({
    // --- Queries ---

    list: gameProcedure.query(({ ctx }): CharacterSummary[] => {
      return ctx.stores.characters.list()
    }),

    get: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          recordLastOpened: z.boolean().optional(),
        })
      )
      .query(({ ctx, input }): CharacterView => {
        const view = ctx.stores.characters.getView(input.id)
        if (!view) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `角色 "${input.id}" 不存在。`,
          })
        }
        if (input.recordLastOpened !== false && ctx.game.lastOpenedCharacterId !== view.id) {
          updateGameProject(ctx.game.id, { lastOpenedCharacterId: view.id })
        }
        return alignViewToGameStyle(view, ctx)
      }),

    // --- CRUD & Non-AI Mutations ---

    create: gameProcedure
      .input(
        z.object({
          id: z.string().trim().min(1).max(64).optional(),
          name: z.string().trim().max(120).optional(),
          tags: z.array(z.string().max(48)).max(24).optional(),
          config: partialCharacterConfigSchema.optional(),
          bible: characterBibleSchema.nullable().optional(),
          chromaHex: chromaHexSchema.optional(),
          processConfig: partialProcessConfigSchema.optional(),
          pinnedActions: z.array(actionTypeSchema).max(32).optional(),
          actionFps: z.record(z.string(), z.number().min(1).max(60)).optional(),
          compositeId: z.string().trim().min(1).max(64).optional(),
          initialMasterUploadId: uploadIdSchema.optional(),
          initialMasterLabel: z.string().trim().max(80).optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          let initialMasterPngBuffer: Buffer | undefined
          let initialMasterLabel = input.initialMasterLabel
          let initialMasterInteractionId: string | undefined
          let resolvedName = input.name?.trim() || ''
          let resolvedBible = input.bible ?? null
          let resolvedChroma: ChromaKeyColor | undefined = input.chromaHex
          let configPatch: Partial<CharacterConfig> = { ...(input.config || {}) }
          let lineage: { ref: { kind: 'modular'; id: string; slot?: string }; relation: string; label?: string }[] =
            []
          let linkedCompositeId: string | null = null

          if (input.compositeId) {
            const comp = ctx.stores.modular.loadComposite(input.compositeId)
            if (!comp) {
              throw new TRPCError({
                code: 'NOT_FOUND',
                message: `未找到体模融合产物 "${input.compositeId}"。`,
              })
            }
            const compBuf = ctx.stores.modular.readCompositeBuffer(comp.id)
            if (!compBuf) {
              throw new TRPCError({
                code: 'NOT_FOUND',
                message: `体模融合产物 "${comp.name}" 的图片文件缺失。`,
              })
            }
            initialMasterPngBuffer = compBuf.buffer
            initialMasterLabel = initialMasterLabel || `体模融合定妆 · ${comp.name}`
            initialMasterInteractionId = comp.interactionId
            linkedCompositeId = comp.id

            const sourceBody = comp.recipe?.baseBodyId
              ? ctx.stores.modular.loadBaseBody(comp.recipe.baseBodyId)
              : null

            if (!resolvedName) {
              resolvedName = comp.name || comp.bible?.name || '体模融合角色'
            }
            if (!resolvedBible && comp.bible) {
              resolvedBible = comp.bible
            }
            if (!resolvedChroma && comp.chromaHex) {
              resolvedChroma = comp.chromaHex
            }
            configPatch = {
              prompt: comp.bible?.silhouetteSummary || comp.name,
              directionMode: 'full_8',
              modularRecipe: comp.recipe,
              scaleClass: sourceBody?.scaleClass || 'standard',
              heightScale: sourceBody?.heightScale ?? 1.0,
              ...configPatch,
            }
            lineage = [
              {
                ref: { kind: 'modular', id: comp.id, slot: 'composite' },
                relation: 'composed_from',
                label: `融合自 ${comp.name}`,
              },
            ]
          } else if (input.initialMasterUploadId) {
            initialMasterPngBuffer = consumeUploadedBuffer(
              scope,
              input.initialMasterUploadId,
              uploadOptions
            )
            initialMasterLabel = initialMasterLabel || '上传初始定妆图'
          }

          const lockedConfig = buildDefaultConfigForGame(ctx, configPatch)
          const baseProcess = createDefaultCharacterProcessConfig(
            ctx.capabilities,
            ctx.stylePack.techSpecs.defaultSpriteSize
          )
          const mergedProcess = clampProcessConfigToCapabilities(
            { ...baseProcess, ...(input.processConfig || {}) },
            ctx.capabilities,
            ctx.stylePack.techSpecs.defaultSpriteSize
          )

          const created = ctx.stores.characters.create({
            id: input.id,
            name: resolvedName || resolvedBible?.name || '新角色',
            tags: input.tags,
            config: lockedConfig,
            bible: resolvedBible,
            chromaHex: resolvedChroma,
            processConfig: mergedProcess,
            pinnedActions: input.pinnedActions ?? [...CORE_STUDIO_ACTIONS],
            actionFps: input.actionFps ?? { ...CORE_STUDIO_ACTION_FPS },
            lineage,
            initialMasterPngBuffer,
            initialMasterLabel,
            initialMasterInteractionId,
            capabilities: ctx.capabilities,
            defaultSpriteSize: ctx.stylePack.techSpecs.defaultSpriteSize,
          })

          if (linkedCompositeId) {
            try {
              ctx.stores.modular.updateComposite(linkedCompositeId, {
                linkedProjectId: created.id,
              })
            } catch {
              // Non-fatal back-link failure
            }
          }

          updateGameProject(ctx.game.id, { lastOpenedCharacterId: created.id })
          return alignViewToGameStyle(created, ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    rename: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          name: z.string().trim().min(1, '角色名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          return alignViewToGameStyle(ctx.stores.characters.rename(input.id, input.name), ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    duplicate: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          name: z.string().trim().max(120).optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          return alignViewToGameStyle(ctx.stores.characters.duplicate(input.id, input.name), ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    delete: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
        })
      )
      .mutation(({ ctx, input }): { ok: boolean; deletedId: string } => {
        const ok = ctx.stores.characters.deleteCharacter(input.id)
        if (ok && ctx.game.lastOpenedCharacterId === input.id) {
          updateGameProject(ctx.game.id, { lastOpenedCharacterId: null })
        }
        return { ok, deletedId: input.id }
      }),

    updateConfig: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          ...characterConfigPatchFieldsSchema,
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          const existing = ctx.stores.characters.get(input.id)
          if (!existing) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: `角色 "${input.id}" 不存在。`,
            })
          }
          const lockedConfigPatch = input.config
            ? lockCharacterConfigToStylePack(
                { ...existing.config, ...input.config },
                ctx.stylePack
              )
            : undefined

          const updated = ctx.stores.characters.updateConfig(
            input.id,
            {
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.tags !== undefined ? { tags: input.tags } : {}),
              ...(lockedConfigPatch !== undefined ? { config: lockedConfigPatch } : {}),
              ...(input.processConfig !== undefined ? { processConfig: input.processConfig } : {}),
              ...(input.chromaHex !== undefined ? { chromaHex: input.chromaHex } : {}),
              ...(input.pinnedActions !== undefined ? { pinnedActions: input.pinnedActions } : {}),
              ...(input.actionFps !== undefined ? { actionFps: input.actionFps } : {}),
            },
            {
              capabilities: ctx.capabilities,
              defaultSpriteSize: ctx.stylePack.techSpecs.defaultSpriteSize,
            }
          )
          return alignViewToGameStyle(updated, ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    updateBible: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          bible: characterBibleSchema.nullable(),
          chromaHex: chromaHexSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          const updated = ctx.stores.characters.updateBible(input.id, input.bible, {
            chromaHex: input.chromaHex,
          })
          return alignViewToGameStyle(updated, ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    updateChoreography: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          actionType: actionTypeSchema,
          vfxMode: z.enum(['unified_baked_vfx', 'pure_no_vfx']).optional(),
          vfxPrompt: z.string().max(500).optional(),
          heroDirection: direction8Schema.nullable().optional(),
          heroPeakFrameIndex: z.number().int().min(0).max(64).nullable().optional(),
          heroPeakVersionId: versionIdSchema.optional(),
          heroPeakUploadId: uploadIdSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          const heroPeakPngBuffer = input.heroPeakUploadId
            ? consumeUploadedBuffer(scope, input.heroPeakUploadId, uploadOptions)
            : undefined
          const updated = ctx.stores.characters.updateChoreography(input.id, input.actionType, {
            ...(input.vfxMode !== undefined ? { vfxMode: input.vfxMode } : {}),
            ...(input.vfxPrompt !== undefined ? { vfxPrompt: input.vfxPrompt } : {}),
            ...(input.heroDirection !== undefined ? { heroDirection: input.heroDirection } : {}),
            ...(input.heroPeakFrameIndex !== undefined
              ? { heroPeakFrameIndex: input.heroPeakFrameIndex }
              : {}),
            ...(input.heroPeakVersionId !== undefined
              ? { heroPeakVersionId: input.heroPeakVersionId }
              : {}),
            ...(heroPeakPngBuffer ? { heroPeakPngBuffer } : {}),
          })
          return alignViewToGameStyle(updated, ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    updateRuler: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          patch: updateRulerPatchSchema,
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          const updated = ctx.stores.characters.updateRuler(
            input.id,
            input.patch as UpdateRulerPatch
          )
          return alignViewToGameStyle(updated, ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    updateOffsets: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          actionType: actionTypeSchema,
          direction: direction8Schema,
          offsets: z.array(frameOffsetSchema).max(64).nullable(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          const updated = ctx.stores.characters.updateOffsets(input.id, {
            actionType: input.actionType,
            direction: input.direction,
            offsets: input.offsets as FrameOffset[] | null,
          })
          return alignViewToGameStyle(updated, ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    commitFrameOverride: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          actionType: actionTypeSchema,
          direction: direction8Schema,
          frameIdx: z.number().int().min(0).max(64),
          uploadId: uploadIdSchema.nullable(),
          versionId: versionIdSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          const pngBuffer = input.uploadId
            ? consumeUploadedBuffer(scope, input.uploadId, uploadOptions)
            : null
          const updated = ctx.stores.characters.updateFrameOverride(input.id, {
            actionType: input.actionType,
            direction: input.direction,
            frameIdx: input.frameIdx,
            pngBuffer,
            versionId: input.versionId,
          })
          return alignViewToGameStyle(updated, ctx)
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    commitBake: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          slot: singleSlotSchema,
          versionId: versionIdSchema.optional(),
          processHash: z.string().trim().min(1).max(128),
          uploadId: uploadIdSchema,
          frameSize: z.number().int().min(8).max(2048),
          cols: z.number().int().min(1).max(32).optional(),
          rows: z.number().int().min(1).max(32).optional(),
          frameCount: z.number().int().min(1).max(64).optional(),
        })
      )
      .mutation(({ ctx, input }): { view: CharacterView; versionId: string; bakedUrl: string } => {
        try {
          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          const pngBuffer = consumeUploadedBuffer(scope, input.uploadId, uploadOptions)
          const res = ctx.stores.characters.commitBake(input.id, {
            slot: input.slot,
            versionId: input.versionId,
            processHash: input.processHash,
            pngBuffer,
            frameSize: input.frameSize,
            cols: input.cols,
            rows: input.rows,
            frameCount: input.frameCount,
          })
          return {
            view: alignViewToGameStyle(res.view, ctx),
            versionId: res.versionId,
            bakedUrl: res.bakedUrl,
          }
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    trimActionVideo: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          actionType: actionTypeSchema,
          direction: direction8Schema,
          sourceVersionId: versionIdSchema.optional(),
          stripUploadId: uploadIdSchema.optional(),
          cols: z.number().int().min(2).max(16).optional(),
          rows: z.number().int().min(1).max(4).optional(),
          frameCount: z.number().int().min(2).max(16).optional(),
          startNorm: z.number().min(0).max(1).optional(),
          periodNorm: z.number().min(0.02).max(1).optional(),
          selectedIndices: z.array(z.number().int().min(0).max(2000)).min(2).max(16).optional(),
          label: z.string().trim().max(80).optional(),
        })
      )
      .mutation(async ({ ctx, input }): Promise<{ view: CharacterView; versionId: string }> => {
        try {
          const record = ctx.stores.characters.get(input.id)
          if (!record) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: `角色 "${input.id}" 不存在。`,
            })
          }

          const slot = actionDirSlot(input.actionType, input.direction)
          const vStore = ctx.stores.characters.getVersionStore(input.id)
          const sourceEntry =
            (input.sourceVersionId ? vStore?.get(input.sourceVersionId) : null) ??
            vStore?.active(slot) ??
            null

          let videoBuffer: Buffer | undefined
          if (sourceEntry?.files.video) {
            const videoFile = ctx.stores.characters.resolveAssetFile(
              input.id,
              sourceEntry.id,
              sourceEntry.files.video
            )
            if (videoFile) {
              videoBuffer = fs.readFileSync(videoFile.absPath)
            }
          }

          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          let stripBuffer: Buffer
          let cols: number
          let rows: number
          let frameCount: number
          let startNorm = input.startNorm
          let periodNorm = input.periodNorm

          if (input.stripUploadId) {
            stripBuffer = consumeUploadedBuffer(scope, input.stripUploadId, uploadOptions)
            frameCount = input.frameCount ?? input.cols ?? sourceEntry?.meta.frameCount ?? 8
            cols = input.cols ?? frameCount
            rows = input.rows ?? 1
          } else {
            if (!videoBuffer) {
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message: '该动作方向没有已保存的原视频（MP4），请上传裁剪后的序列帧条带图。',
              })
            }
            const motionMeta = getMotionEntry(input.actionType)?.meta
            const cellSize =
              ctx.stylePack.techSpecs.sourceRenderMode === 'hd_2d_art'
                ? 512
                : ctx.stylePack.techSpecs.defaultSpriteSize >= 96
                  ? 384
                  : 256
            const extracted = await extractActionStripFromVideoBuffer({
              mp4Buffer: videoBuffer,
              chromaHex: record.chromaHex,
              frameCount: input.frameCount ?? sourceEntry?.meta.frameCount ?? 8,
              startNorm: input.startNorm,
              periodNorm: input.periodNorm,
              selectedIndices: input.selectedIndices,
              cellSize,
              preferWide:
                sourceEntry?.meta.framingProfile === 'wide_attack' ||
                motionMeta?.framingProfile === 'wide_attack',
            })
            stripBuffer = extracted.stripBuffer
            cols = extracted.cols
            rows = extracted.rows
            frameCount = extracted.frameCount
            startNorm = extracted.startNorm
            periodNorm = extracted.periodNorm
          }

          const saved = ctx.stores.characters.saveActionDirVersion(input.id, {
            actionType: input.actionType,
            direction: input.direction,
            stripBuffer,
            cols,
            rows,
            frameCount,
            videoBuffer,
            startNorm,
            periodNorm,
            walkEngine: sourceEntry?.meta.walkEngine ?? 'video_omni',
            videoResolution: sourceEntry?.meta.videoResolution,
            framingProfile: sourceEntry?.meta.framingProfile,
            label: input.label || `视频裁剪 · ${input.direction} (${frameCount}帧)`,
            fallbackChroma: record.chromaHex,
          })

          return {
            view: alignViewToGameStyle(saved.view, ctx),
            versionId: saved.version.id,
          }
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    activateVersion: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          versionId: versionIdSchema,
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          return alignViewToGameStyle(
            ctx.stores.characters.activateVersion(input.id, input.versionId),
            ctx
          )
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    starVersion: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          versionId: versionIdSchema,
          starred: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          return alignViewToGameStyle(
            ctx.stores.characters.starVersion(input.id, input.versionId, input.starred),
            ctx
          )
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    deleteVersion: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          versionId: versionIdSchema,
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          return alignViewToGameStyle(
            ctx.stores.characters.deleteVersion(input.id, input.versionId),
            ctx
          )
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    deleteVariant: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          variantId: z.string().trim().min(1).max(64),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          return alignViewToGameStyle(
            ctx.stores.characters.deleteVariant(input.id, input.variantId),
            ctx
          )
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    forkVariant: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          variantId: z.string().trim().min(1).max(64),
          name: z.string().trim().max(120).optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView => {
        try {
          return alignViewToGameStyle(
            ctx.stores.characters.forkVariant(input.id, input.variantId, input.name),
            ctx
          )
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    syncExport: gameProcedure
      .input(
        z.object({
          id: characterIdSchema.nullable().optional(),
          targetDir: z.string().trim().min(1, '请先设置导出目标目录。').max(1024),
          createSubfolder: z.boolean().default(true),
          subfolderSlug: z.string().trim().max(64).optional(),
          files: z.array(syncExportFileSchema).min(1, '没有可同步导出的文件。'),
        })
      )
      .mutation(({ ctx, input }): SyncExportResult => {
        try {
          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          const resolvedFiles = resolveSyncExportFiles(scope, input.files, uploadOptions)
          return ctx.stores.characters.syncExport(input.id, {
            targetDir: input.targetDir,
            createSubfolder: input.createSubfolder,
            subfolderSlug: input.subfolderSlug,
            files: resolvedFiles,
          })
        } catch (err) {
          mapCharacterError(err)
        }
      }),

    // --- 10 Background Job Triggers (all return `{ jobId, job }`) ---

    generateBible: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          useActiveMaster: z.boolean().optional(),
          referenceUploadId: uploadIdSchema.nullable().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.bible, ctx.gameId, input)),

    generateMaster: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          referenceUploadId: uploadIdSchema.nullable().optional(),
          regenerateBible: z.boolean().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.master, ctx.gameId, input)),

    editMaster: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          editInstruction: z.string().trim().min(1, '请填写修改指令。').max(1000),
          maskUploadId: uploadIdSchema.nullable().optional(),
          markupUploadId: uploadIdSchema.nullable().optional(),
          baseVersionId: versionIdSchema.nullable().optional(),
          usePreviousInteraction: z.boolean().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.editMaster, ctx.gameId, input)),

    auditMaster: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          masterVersionId: versionIdSchema.nullable().optional(),
          skipVisionAudit: z.boolean().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.auditMaster, ctx.gameId, input)),

    generateAnchors: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          directions: z.array(direction8Schema).optional(),
          autoCalibrate: z.boolean().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.anchors, ctx.gameId, input)),

    editAnchor: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          direction: direction8Schema,
          mode: z.enum(['regenerate', 'edit']).default('edit'),
          editInstruction: z.string().trim().max(1000).optional(),
          maskUploadId: uploadIdSchema.nullable().optional(),
          markupUploadId: uploadIdSchema.nullable().optional(),
          baseVersionId: versionIdSchema.nullable().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.editAnchor, ctx.gameId, input)),

    generateActions: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          actionType: actionTypeSchema,
          directions: z.array(direction8Schema).optional(),
          autoCalibrate: z.boolean().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.actions, ctx.gameId, input)),

    calibrate: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          scope: z.enum(['master', 'anchors', 'action']),
          actionType: actionTypeSchema.optional(),
          directions: z.array(direction8Schema).optional(),
          overrideManual: z.boolean().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.calibrate, ctx.gameId, input)),

    runQa: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          actionType: actionTypeSchema.optional(),
          sheetUploadId: uploadIdSchema.nullable().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.qa, ctx.gameId, input)),

    generateVariant: gameProcedure
      .input(
        z.object({
          characterId: characterIdSchema,
          kind: z.enum(['expression', 'palette_swap']).default('expression'),
          label: z.string().trim().max(48).optional(),
          prompt: z.string().trim().min(1, '请输入差分描述。').max(1000),
          headRatio: z.number().min(0.2).max(0.7).optional(),
          masterVersionId: versionIdSchema.nullable().optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }) => startJob(kinds.variant, ctx.gameId, input)),
  })
}

export const characterRouter = createCharacterRouter()

/**
 * Lightweight Express endpoint supporting `fetch(..., { keepalive: true })` during browser `pagehide`
 * so unsaved character config / post-process drafts are atomically flushed to disk without loss.
 */
export function createCharacterDraftFlushRouter(): Router {
  const expressRouter = Router()

  expressRouter.post('/api/characters/:id/flush-draft', (req: Request, res: Response) => {
    try {
      const charId = assertSafeCharId(String(req.params.id || ''))
      const parsedBody = flushDraftBodySchema.safeParse(
        req.body && typeof req.body === 'object' ? req.body : {}
      )
      if (!parsedBody.success) {
        const msg = parsedBody.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`)
          .join('；')
        res.status(400).json({ error: msg ? `草稿参数校验失败：${msg}` : '草稿参数校验失败。' })
        return
      }
      const body = parsedBody.data
      const rawGameId =
        (typeof req.query.gameId === 'string' && req.query.gameId.trim()) ||
        (typeof req.header('x-game-id') === 'string' && req.header('x-game-id')!.trim()) ||
        (typeof body.gameId === 'string' && body.gameId.trim()) ||
        ''
      if (
        !rawGameId ||
        rawGameId.startsWith('.') ||
        rawGameId.startsWith('_') ||
        rawGameId.includes('..') ||
        rawGameId.includes('/') ||
        rawGameId.includes('\\') ||
        rawGameId.includes('\0')
      ) {
        res.status(400).json({ error: '缺少或非法的 gameId。' })
        return
      }
      const safeGameId = sanitizeId(rawGameId, 'game', 48)
      const game = loadGameProject(safeGameId)
      if (!game) {
        res.status(404).json({ error: `游戏项目 "${safeGameId}" 不存在。` })
        return
      }
      const stylePack = loadStylePack(game.stylePackId, findGamesReferencingStylePack)
      if (!stylePack) {
        res.status(500).json({ error: `风格包 "${game.stylePackId}" 缺失。` })
        return
      }
      const capabilities = normalizeStyleCapabilities(
        stylePack.fusion.artRoute,
        stylePack.capabilities,
        stylePack.techSpecs.defaultSpriteSize
      )
      const stores = getGameScopedStores(game.id)
      const existing = stores.characters.get(charId)
      if (!existing) {
        res.status(404).json({ error: `角色 "${charId}" 不存在。` })
        return
      }

      let latestId = existing.id
      let latestUpdatedAt = existing.updatedAt

      const hasConfigPatch =
        body.name !== undefined ||
        body.tags !== undefined ||
        body.config !== undefined ||
        body.processConfig !== undefined ||
        body.chromaHex !== undefined ||
        body.pinnedActions !== undefined ||
        body.actionFps !== undefined

      if (hasConfigPatch) {
        const lockedConfig = body.config
          ? lockCharacterConfigToStylePack({ ...existing.config, ...body.config }, stylePack)
          : undefined
        const updated = stores.characters.updateConfig(
          charId,
          {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.tags !== undefined ? { tags: body.tags } : {}),
            ...(lockedConfig !== undefined ? { config: lockedConfig } : {}),
            ...(body.processConfig !== undefined ? { processConfig: body.processConfig } : {}),
            ...(body.chromaHex !== undefined ? { chromaHex: body.chromaHex } : {}),
            ...(body.pinnedActions !== undefined ? { pinnedActions: body.pinnedActions } : {}),
            ...(body.actionFps !== undefined ? { actionFps: body.actionFps } : {}),
          },
          {
            capabilities,
            defaultSpriteSize: stylePack.techSpecs.defaultSpriteSize,
          }
        )
        latestId = updated.id
        latestUpdatedAt = updated.updatedAt
      }

      if (body.bible !== undefined) {
        const updated = stores.characters.updateBible(charId, body.bible, {
          chromaHex: body.chromaHex,
        })
        latestId = updated.id
        latestUpdatedAt = updated.updatedAt
      }

      if (body.calibrations !== undefined) {
        const updated = stores.characters.updateRuler(charId, {
          scope: 'batch',
          calibrations: body.calibrations,
        })
        latestId = updated.id
        latestUpdatedAt = updated.updatedAt
      }

      if (body.actionOffsets !== undefined) {
        for (const [actionType, dirMap] of Object.entries(body.actionOffsets)) {
          for (const [dir, offsets] of Object.entries(dirMap)) {
            const updated = stores.characters.updateOffsets(charId, {
              actionType,
              direction: dir as Direction8,
              offsets: offsets as FrameOffset[] | null,
            })
            latestId = updated.id
            latestUpdatedAt = updated.updatedAt
          }
        }
      }

      res.json({ ok: true, id: latestId, updatedAt: latestUpdatedAt })
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  return expressRouter
}
