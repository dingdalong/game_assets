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
import type { JobScope } from '../../../shared/jobs.js'
import {
  clampProcessConfigToCapabilities,
  CORE_STUDIO_ACTION_FPS,
  CORE_STUDIO_ACTIONS,
  type CharacterBible,
  type CharacterCalibrationMap,
  type CharacterConfig,
  type ChromaKeyColor,
  type FrameOffset,
  type PixelProcessConfig,
} from '../../../shared/types.js'
import { redactSensitiveText } from '../../config.js'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import {
  characterActionsInputSchema,
  characterAnchorsInputSchema,
  characterAuditMasterInputSchema,
  characterBibleInputSchema,
  characterCalibrateInputSchema,
  characterEditAnchorInputSchema,
  characterEditMasterInputSchema,
  characterJobKinds,
  characterMasterInputSchema,
  characterPortraitInputSchema,
  characterQaInputSchema,
  characterVariantInputSchema,
  type CharacterJobKinds,
} from '../../jobs/kinds/characterJobs.js'
import type { UploadStorageOptions } from '../../storage/fsUtils.js'
import {
  chromaHexSchema,
  direction8Schema,
  idSchema,
  uploadIdSchema,
  versionIdSchema,
} from '../../schemas/common.js'
import { getMotionEntry } from '../../services/motionLibrary.js'
import { extractActionStripFromVideoBuffer } from '../../services/videoActionPipeline.js'
import { assertSafeCharId, type UpdateRulerPatch } from '../../storage/characterStore.js'
import { updateGameProject } from '../../storage/gameProjectStore.js'
import {
  applyCharacterDraftPatch,
  lockCharacterConfigToStylePack,
  resolveGameContext,
  resolveHttpScope,
} from '../gameContext.js'
import {
  createGameJobProcedure,
  createGameSyncExportProcedure,
  createGameVersionProcedures,
} from '../procedureFactories.js'
import { consumeUploadedBuffer, isPlainObject } from '../routerHelpers.js'
import { gameProcedure, router, type GameTrpcContext } from '../trpc.js'

const characterIdSchema = idSchema('角色 ID')
const actionTypeSchema = idSchema('动作类型', 48)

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
        parsed.kind === 'portrait' ||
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
    actionFrameCount: 8,
    actionEngine: 'video_omni',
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

export interface CharacterRouterDeps {
  engine?: JobEngine
  kinds?: CharacterJobKinds
  uploadOptions?: UploadStorageOptions
}

export function createCharacterRouter(deps: CharacterRouterDeps = {}) {
  const engine = deps.engine ?? jobEngine
  const kinds = deps.kinds ?? characterJobKinds
  const uploadOptions = deps.uploadOptions

  return router({
    list: gameProcedure.query(({ ctx }): CharacterSummary[] => ctx.stores.characters.list()),

    get: gameProcedure
      .input(z.object({ id: characterIdSchema, recordLastOpened: z.boolean().optional() }))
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
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        let initialMasterPngBuffer: Buffer | undefined
        let initialMasterLabel = input.initialMasterLabel
        let initialMasterInteractionId: string | undefined
        let resolvedName = input.name?.trim() || ''
        let resolvedBible = input.bible ?? null
        let resolvedChroma: ChromaKeyColor | undefined = input.chromaHex
        let configPatch: Partial<CharacterConfig> = { ...(input.config || {}) }
        let lineage: {
          ref: { kind: 'modular'; id: string; slot?: string }
          relation: string
          label?: string
        }[] = []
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

          if (!resolvedName) resolvedName = comp.name || comp.bible?.name || '体模融合角色'
          if (!resolvedBible && comp.bible) resolvedBible = comp.bible
          if (!resolvedChroma && comp.chromaHex) resolvedChroma = comp.chromaHex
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
              linkedCharacterId: created.id,
            })
          } catch {
            // Non-fatal back-link failure
          }
        }

        updateGameProject(ctx.game.id, { lastOpenedCharacterId: created.id })
        return alignViewToGameStyle(created, ctx)
      }),

    rename: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          name: z.string().trim().min(1, '角色名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): CharacterView =>
        alignViewToGameStyle(ctx.stores.characters.rename(input.id, input.name), ctx)
      ),

    duplicate: gameProcedure
      .input(z.object({ id: characterIdSchema, name: z.string().trim().max(120).optional() }))
      .mutation(({ ctx, input }): CharacterView =>
        alignViewToGameStyle(ctx.stores.characters.duplicate(input.id, input.name), ctx)
      ),

    delete: gameProcedure
      .input(z.object({ id: characterIdSchema }))
      .mutation(({ ctx, input }): { ok: boolean; deletedId: string } => {
        // Cancel any active character/motion jobs targeting this character before removing files
        const gameScope: JobScope = { kind: 'game', gameId: ctx.game.id }
        for (const job of engine.list(gameScope, { includeHidden: true })) {
          if (job.state !== 'running') continue
          const targetsChar =
            job.target?.assetId === input.id ||
            job.locks.some(
              (l) => l === `character:${input.id}` || l.startsWith(`character:${input.id}/`)
            )
          if (targetsChar) {
            try {
              engine.cancel(gameScope, job.id)
            } catch {
              // Best-effort cancellation before deletion
            }
          }
        }
        const ok = ctx.stores.characters.deleteCharacter(input.id)
        if (ok && ctx.game.lastOpenedCharacterId === input.id) {
          updateGameProject(ctx.game.id, { lastOpenedCharacterId: null })
        }
        return { ok, deletedId: input.id }
      }),

    updateConfig: gameProcedure
      .input(z.object({ id: characterIdSchema, ...characterConfigPatchFieldsSchema }))
      .mutation(({ ctx, input }): CharacterView => {
        const { gameId: _gameId, id, ...patch } = input
        const updated = applyCharacterDraftPatch(
          ctx.stores.characters,
          id,
          ctx.stylePack,
          ctx.capabilities,
          patch
        )
        return alignViewToGameStyle(updated, ctx)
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
        const updated = ctx.stores.characters.updateBible(input.id, input.bible, {
          chromaHex: input.chromaHex,
        })
        return alignViewToGameStyle(updated, ctx)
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
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        const heroPeakPngBuffer = input.heroPeakUploadId
          ? consumeUploadedBuffer(scope, input.heroPeakUploadId, uploadOptions)
          : undefined
        const { gameId: _gameId, id, actionType, heroPeakUploadId: _up, ...patch } = input
        const updated = ctx.stores.characters.updateChoreography(id, actionType, {
          ...patch,
          ...(heroPeakPngBuffer ? { heroPeakPngBuffer } : {}),
        })
        return alignViewToGameStyle(updated, ctx)
      }),

    updateRuler: gameProcedure
      .input(z.object({ id: characterIdSchema, patch: updateRulerPatchSchema }))
      .mutation(({ ctx, input }): CharacterView =>
        alignViewToGameStyle(
          ctx.stores.characters.updateRuler(input.id, input.patch as UpdateRulerPatch),
          ctx
        )
      ),

    updateOffsets: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          actionType: actionTypeSchema,
          direction: direction8Schema,
          offsets: z.array(frameOffsetSchema).max(64).nullable(),
        })
      )
      .mutation(({ ctx, input }): CharacterView =>
        alignViewToGameStyle(
          ctx.stores.characters.updateOffsets(input.id, {
            actionType: input.actionType,
            direction: input.direction,
            offsets: input.offsets as FrameOffset[] | null,
          }),
          ctx
        )
      ),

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
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        const pngBuffer = input.uploadId
          ? consumeUploadedBuffer(scope, input.uploadId, uploadOptions)
          : null
        return alignViewToGameStyle(
          ctx.stores.characters.updateFrameOverride(input.id, {
            actionType: input.actionType,
            direction: input.direction,
            frameIdx: input.frameIdx,
            pngBuffer,
            versionId: input.versionId,
          }),
          ctx
        )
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
          if (videoFile) videoBuffer = fs.readFileSync(videoFile.absPath)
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
          actionEngine: sourceEntry?.meta.actionEngine ?? 'video_omni',
          videoResolution: sourceEntry?.meta.videoResolution,
          framingProfile: sourceEntry?.meta.framingProfile,
          label: input.label || `视频裁剪 · ${input.direction} (${frameCount}帧)`,
          fallbackChroma: record.chromaHex,
        })

        return {
          view: alignViewToGameStyle(saved.view, ctx),
          versionId: saved.version.id,
        }
      }),

    ...createGameVersionProcedures({
      idSchema: characterIdSchema,
      getStore: (ctx) => ctx.stores.characters,
      mapResult: alignViewToGameStyle,
    }),

    deleteVariant: gameProcedure
      .input(z.object({ id: characterIdSchema, variantId: z.string().trim().min(1).max(64) }))
      .mutation(({ ctx, input }): CharacterView =>
        alignViewToGameStyle(ctx.stores.characters.deleteVariant(input.id, input.variantId), ctx)
      ),

    deletePortrait: gameProcedure
      .input(z.object({ id: characterIdSchema, portraitId: z.string().trim().min(1).max(64) }))
      .mutation(({ ctx, input }): CharacterView =>
        alignViewToGameStyle(ctx.stores.characters.deletePortrait(input.id, input.portraitId), ctx)
      ),

    forkVariant: gameProcedure
      .input(
        z.object({
          id: characterIdSchema,
          variantId: z.string().trim().min(1).max(64),
          name: z.string().trim().max(120).optional(),
        })
      )
      .mutation(({ ctx, input }): CharacterView =>
        alignViewToGameStyle(
          ctx.stores.characters.forkVariant(input.id, input.variantId, input.name),
          ctx
        )
      ),

    syncExport: createGameSyncExportProcedure({
      extraFields: { id: characterIdSchema.nullable().optional() },
      uploadOptions,
      execute: ({ ctx, input, resolvedFiles }) =>
        ctx.stores.characters.syncExport(input.id, {
          targetDir: input.targetDir,
          createSubfolder: input.createSubfolder,
          subfolderSlug: input.subfolderSlug,
          files: resolvedFiles,
        }),
    }),

    generateBible: createGameJobProcedure(engine, kinds.bible, characterBibleInputSchema),
    generatePortrait: createGameJobProcedure(engine, kinds.portrait, characterPortraitInputSchema),
    generateMaster: createGameJobProcedure(engine, kinds.master, characterMasterInputSchema),
    editMaster: createGameJobProcedure(engine, kinds.editMaster, characterEditMasterInputSchema),
    auditMaster: createGameJobProcedure(engine, kinds.auditMaster, characterAuditMasterInputSchema),
    generateAnchors: createGameJobProcedure(engine, kinds.anchors, characterAnchorsInputSchema),
    editAnchor: createGameJobProcedure(engine, kinds.editAnchor, characterEditAnchorInputSchema),
    generateActions: createGameJobProcedure(engine, kinds.actions, characterActionsInputSchema),
    calibrate: createGameJobProcedure(engine, kinds.calibrate, characterCalibrateInputSchema),
    runQa: createGameJobProcedure(engine, kinds.qa, characterQaInputSchema),
    generateVariant: createGameJobProcedure(engine, kinds.variant, characterVariantInputSchema),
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
    let charId: string
    try {
      charId = assertSafeCharId(String(req.params.id || ''))
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '非法角色 ID。' })
      return
    }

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
    const scopeResult = resolveHttpScope(req, {
      expectedScopeKind: 'game',
      bodyGameId: typeof body.gameId === 'string' ? body.gameId : undefined,
      missingScopeMessage: '缺少或非法的 gameId。',
    })
    if ('error' in scopeResult) {
      res.status(scopeResult.status).json({ error: scopeResult.error })
      return
    }
    if (scopeResult.scope.kind !== 'game') {
      res.status(400).json({ error: '缺少或非法的 gameId。' })
      return
    }

    try {
      const gameCtx = resolveGameContext(scopeResult.scope.gameId)
      const { gameId: _g, actionOffsets, ...rest } = body
      const hasAnyPatch =
        Object.values(rest).some((v) => v !== undefined) || actionOffsets !== undefined

      if (!hasAnyPatch) {
        const existing = gameCtx.stores.characters.get(charId)
        if (!existing) {
          res.status(404).json({ error: `角色 "${charId}" 不存在。` })
          return
        }
        res.json({ ok: true, id: existing.id, updatedAt: existing.updatedAt })
        return
      }

      const updated = applyCharacterDraftPatch(
        gameCtx.stores.characters,
        charId,
        gameCtx.stylePack,
        gameCtx.capabilities,
        {
          ...rest,
          ...(actionOffsets !== undefined
            ? {
                actionOffsets: actionOffsets as Record<
                  string,
                  Record<string, FrameOffset[] | null>
                >,
              }
            : {}),
        }
      )

      res.json({ ok: true, id: updated.id, updatedAt: updated.updatedAt })
    } catch (err) {
      const safeMsg = redactSensitiveText(err instanceof Error ? err.message : String(err))
      if (err instanceof TRPCError) {
        const status =
          err.code === 'BAD_REQUEST' ? 400 : err.code === 'NOT_FOUND' ? 404 : 500
        if (status >= 500) {
          console.error(
            `[PixelForge HTTP] !! POST /api/characters/${charId}/flush-draft failed (${status}): ${safeMsg}`
          )
        }
        res.status(status).json({ error: safeMsg })
        return
      }
      console.error(
        `[PixelForge HTTP] !! POST /api/characters/${charId}/flush-draft failed (500): ${safeMsg}`
      )
      res.status(500).json({ error: safeMsg })
    }
  })

  return expressRouter
}
