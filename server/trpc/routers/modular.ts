import path from 'node:path'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import type { ModularProgress } from '../../../shared/pipelines.js'
import type {
  CharacterScaleClass,
  ModularBodyType,
  ModularPartSlot,
  PaperDollRigConfig,
} from '../../../shared/types.js'
import {
  findDownstreamLineage,
  type AssetScopeContext,
  type DownstreamLineageMatch,
} from '../../assets/registry.js'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import {
  modularBodyInputSchema,
  modularComposeInputSchema,
  modularExtractPartsInputSchema,
  modularJobKinds,
  modularPartInputSchema,
  type ModularJobKinds,
} from '../../jobs/kinds/modularJobs.js'
import type { UploadStorageOptions } from '../../routes/uploadRoutes.js'
import {
  idSchema,
  modularBodyTypeSchema,
  modularPartSlotSchema,
  optionalIdSchema,
  optionalUploadIdSchema,
  scaleClassSchema,
  uploadIdSchema,
  versionIdSchema,
} from '../../schemas/common.js'
import { decodeDataUrl } from '../../storage/fsUtils.js'
import { updateGameProject } from '../../storage/gameProjectStore.js'
import type {
  ModularAssetSubKind,
  ModularAssetView,
  ModularBaseBodyView,
  ModularCompositeView,
  ModularEquipmentPartView,
} from '../../storage/modularStore.js'
import { createGameJobProcedure } from '../procedureFactories.js'
import {
  consumeUploadedFile as consumeUploadedBuffer,
  formatLineageProtectionError,
  isPlainObject,
} from '../routerHelpers.js'
import { gameProcedure, router, type GameTrpcContext } from '../trpc.js'

const modularSubKindSchema = z.enum(['body', 'part', 'composite'])
const assetIdSchema = idSchema('资产 ID')

const paperDollRigSchema = z.custom<PaperDollRigConfig>(
  (v) => isPlainObject(v),
  'paperDollRig 必须是合法的纸娃娃配置对象'
)

export interface ModularOverviewResponse {
  bodies: ModularBaseBodyView[]
  parts: ModularEquipmentPartView[]
  composites: ModularCompositeView[]
  progress: ModularProgress
  paperDollRig: PaperDollRigConfig | null
  styleAnchorAvailable: boolean
  styleAnchorImageUrl: string | null
  downstreamReferences: Record<string, DownstreamLineageMatch[]>
}

export interface ModularAssetDetailResponse {
  asset: ModularAssetView
  downstreamReferences: DownstreamLineageMatch[]
}

export interface ModularDeleteResult {
  ok: true
  deletedId: string
}

export interface ModularUploadAssetResult {
  asset: ModularAssetView
  versionId: string | null
}

export interface ModularRouterDeps {
  engine?: JobEngine
  kinds?: ModularJobKinds
  uploadOptions?: UploadStorageOptions
  gamesRootDir?: string
  findDownstream?: typeof findDownstreamLineage
  updateGamePaperDollRig?: (gameId: string, rig: PaperDollRigConfig) => void
}

export function createModularRouter(deps: ModularRouterDeps = {}) {
  const engine = deps.engine ?? jobEngine
  const kinds = deps.kinds ?? modularJobKinds
  const uploadOptions = deps.uploadOptions
  const findDownstream = deps.findDownstream ?? findDownstreamLineage
  const persistPaperDollRig =
    deps.updateGamePaperDollRig ??
    ((gameId: string, paperDollRig: PaperDollRigConfig) => {
      updateGameProject(gameId, { paperDollRig })
    })

  const buildScopeContext = (gameId: string): AssetScopeContext => ({
    scope: { kind: 'game', gameId },
    ...(deps.gamesRootDir ? { gamesRootDir: deps.gamesRootDir } : {}),
  })

  const buildOverview = (
    ctx: GameTrpcContext,
    slotFilter?: ModularPartSlot
  ): ModularOverviewResponse => {
    const raw = ctx.stores.modular.getOverview()
    const filteredParts = slotFilter
      ? raw.parts.filter((p) => p.slot === slotFilter)
      : raw.parts

    const assetCtx = buildScopeContext(ctx.gameId)
    const downstreamReferences: Record<string, DownstreamLineageMatch[]> = {}
    for (const [slot, list] of [
      ['body', raw.bodies],
      ['part', raw.parts],
      ['composite', raw.composites],
    ] as const) {
      for (const item of list) {
        const refs = findDownstream(assetCtx, { kind: 'modular', id: item.id, slot })
        if (refs.length > 0) downstreamReferences[item.id] = refs
      }
    }

    return {
      bodies: raw.bodies,
      parts: filteredParts,
      composites: raw.composites,
      progress: raw.progress,
      paperDollRig: ctx.game.paperDollRig ?? null,
      styleAnchorAvailable: Boolean(ctx.styleContext.anchorDataUrl),
      styleAnchorImageUrl: ctx.stylePack.benchmarks?.neutral_char?.imageUrl ?? null,
      downstreamReferences,
    }
  }

  const deleteEntity = (
    ctx: GameTrpcContext,
    subKind: ModularAssetSubKind,
    id: string,
    force?: boolean
  ): ModularDeleteResult => {
    const kindLabel = subKind === 'body' ? '素体' : subKind === 'part' ? '装备件' : '融合定妆记录'
    const existing =
      subKind === 'body'
        ? ctx.stores.modular.loadBaseBody(id)
        : subKind === 'part'
          ? ctx.stores.modular.loadEquipmentPart(id)
          : ctx.stores.modular.loadComposite(id)
    if (!existing) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `${kindLabel} "${id}" 不存在。`,
      })
    }
    const downstream = findDownstream(buildScopeContext(ctx.gameId), {
      kind: 'modular',
      id: existing.id,
      slot: subKind,
    })
    if (downstream.length > 0 && !force) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: formatLineageProtectionError(kindLabel, downstream),
      })
    }
    if (subKind === 'body') ctx.stores.modular.deleteBaseBody(existing.id)
    else if (subKind === 'part') ctx.stores.modular.deleteEquipmentPart(existing.id)
    else ctx.stores.modular.deleteComposite(existing.id)
    return { ok: true, deletedId: existing.id }
  }

  return router({
    overview: gameProcedure
      .input(z.object({ slot: modularPartSlotSchema.optional() }))
      .query(({ ctx, input }): ModularOverviewResponse => buildOverview(ctx, input.slot)),

    list: gameProcedure
      .input(z.object({ slot: modularPartSlotSchema.optional() }))
      .query(({ ctx, input }): ModularOverviewResponse => buildOverview(ctx, input.slot)),

    get: gameProcedure
      .input(z.object({ id: assetIdSchema, subKind: modularSubKindSchema.optional() }))
      .query(({ ctx, input }): ModularAssetDetailResponse => {
        const asset = ctx.stores.modular.getAsset(input.id, input.subKind)
        if (!asset) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `体模资产 "${input.id}" 不存在。`,
          })
        }
        const downstreamReferences = findDownstream(buildScopeContext(ctx.gameId), {
          kind: 'modular',
          id: asset.id,
          slot: asset.subKind,
        })
        return { asset, downstreamReferences }
      }),

    createBody: gameProcedure
      .input(
        z.object({
          id: z.string().trim().min(1).max(48).optional(),
          name: z.string().trim().min(1, '请输入素体名称。').max(120),
          bodyType: modularBodyTypeSchema.optional(),
          scaleClass: scaleClassSchema.optional(),
          heightScale: z.number().min(0.35).max(2.0).optional(),
          prompt: z.string().max(1500).optional(),
          skinTone: z.string().max(200).optional(),
          hairStyle: z.string().max(300).optional(),
          sourceSummary: z.string().max(300).optional(),
          uploadId: optionalUploadIdSchema,
          fromStyleAnchor: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): ModularBaseBodyView => {
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        let initialImage:
          | { pngBuffer: Buffer; filename?: string; label?: string }
          | undefined
        let lineage = undefined
        let sourceSummary = input.sourceSummary

        if (input.uploadId) {
          const uploaded = consumeUploadedBuffer(scope, input.uploadId, uploadOptions)
          initialImage = {
            pngBuffer: uploaded.buffer,
            filename: uploaded.filename,
            label: `上传素体 · ${input.name.trim()}`,
          }
          sourceSummary = sourceSummary || '本地上传自绘素体'
        } else if (input.fromStyleAnchor) {
          const anchorUrl = ctx.styleContext.anchorDataUrl
          if (!anchorUrl) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: '当前项目风格尚未生成「中立标杆角色」，请先在风格实验室第 2 步生成试样。',
            })
          }
          initialImage = {
            pngBuffer: decodeDataUrl(anchorUrl),
            filename: 'image.png',
            label: `复用风格标杆 · ${ctx.stylePack.name}`,
          }
          sourceSummary =
            sourceSummary || `直接复用风格「${ctx.stylePack.name}」中立标杆角色（$0）`
          lineage = [
            {
              ref: { kind: 'style' as const, id: ctx.stylePack.id, slot: 'benchmark:neutral_char' },
              relation: 'promoted_from_style_anchor',
              label: `复用风格「${ctx.stylePack.name}」标杆`,
            },
          ]
        }

        return ctx.stores.modular.createBaseBody(
          {
            id: input.id,
            name: input.name,
            stylePackId: ctx.stylePack.id,
            bodyType: (input.bodyType || 'female_standard') as ModularBodyType,
            scaleClass: input.scaleClass as CharacterScaleClass | undefined,
            heightScale: input.heightScale,
            prompt: input.prompt ?? '',
            skinTone: input.skinTone,
            hairStyle: input.hairStyle,
            sourceSummary,
            lineage,
          },
          initialImage
        )
      }),

    promoteStyleAnchor: gameProcedure
      .input(
        z.object({
          name: z.string().trim().max(120).optional(),
          bodyType: modularBodyTypeSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): ModularBaseBodyView => {
        const anchorUrl = ctx.styleContext.anchorDataUrl
        if (!anchorUrl) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: '当前项目风格尚未生成「中立标杆角色」，请先在风格实验室第 2 步生成试样。',
          })
        }
        const name = input.name?.trim() || `${ctx.stylePack.name} · 中立标杆素体`
        return ctx.stores.modular.createBaseBody(
          {
            name,
            stylePackId: ctx.stylePack.id,
            bodyType: (input.bodyType || 'male_standard') as ModularBodyType,
            prompt: ctx.stylePack.benchmarks.neutral_char?.prompt || 'Neutral standard base body',
            sourceSummary: `直接复用风格「${ctx.stylePack.name}」中立标杆角色（$0）`,
            lineage: [
              {
                ref: { kind: 'style', id: ctx.stylePack.id, slot: 'benchmark:neutral_char' },
                relation: 'promoted_from_style_anchor',
                label: `复用风格「${ctx.stylePack.name}」标杆`,
              },
            ],
          },
          {
            pngBuffer: decodeDataUrl(anchorUrl),
            filename: 'image.png',
            label: `复用风格标杆 · ${ctx.stylePack.name}`,
          }
        )
      }),

    updateBody: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          name: z.string().trim().min(1, '素体名称不能为空。').max(120).optional(),
          bodyType: modularBodyTypeSchema.optional(),
          scaleClass: scaleClassSchema.optional(),
          heightScale: z.number().min(0.35).max(2.0).optional(),
          prompt: z.string().max(1500).optional(),
          skinTone: z.string().max(200).optional(),
          hairStyle: z.string().max(300).optional(),
          sourceSummary: z.string().max(300).optional(),
        })
      )
      .mutation(({ ctx, input }): ModularBaseBodyView => {
        const { gameId: _gameId, id, ...patch } = input
        return ctx.stores.modular.updateBaseBody(id, patch)
      }),

    deleteBody: gameProcedure
      .input(z.object({ id: assetIdSchema, force: z.boolean().optional() }))
      .mutation(({ ctx, input }): ModularDeleteResult =>
        deleteEntity(ctx, 'body', input.id, input.force)
      ),

    createPart: gameProcedure
      .input(
        z.object({
          id: z.string().trim().min(1).max(48).optional(),
          name: z.string().trim().min(1, '请输入装备件名称。').max(120),
          slot: modularPartSlotSchema.optional(),
          prompt: z.string().max(1500).optional(),
          paletteNote: z.string().max(300).optional(),
          sourceSummary: z.string().max(300).optional(),
          uploadId: optionalUploadIdSchema,
        })
      )
      .mutation(({ ctx, input }): ModularEquipmentPartView => {
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        let initialImage:
          | { pngBuffer: Buffer; filename?: string; label?: string }
          | undefined
        let sourceSummary = input.sourceSummary

        if (input.uploadId) {
          const uploaded = consumeUploadedBuffer(scope, input.uploadId, uploadOptions)
          initialImage = {
            pngBuffer: uploaded.buffer,
            filename: uploaded.filename,
            label: `上传装备 · ${input.name.trim()}`,
          }
          sourceSummary = sourceSummary || '本地上传自绘装备件'
        }

        return ctx.stores.modular.createEquipmentPart(
          {
            id: input.id,
            name: input.name,
            slot: (input.slot || 'outfit') as ModularPartSlot,
            stylePackId: ctx.stylePack.id,
            prompt: input.prompt ?? '',
            paletteNote: input.paletteNote,
            sourceSummary,
          },
          initialImage
        )
      }),

    updatePart: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          name: z.string().trim().min(1, '装备件名称不能为空。').max(120).optional(),
          slot: modularPartSlotSchema.optional(),
          prompt: z.string().max(1500).optional(),
          paletteNote: z.string().max(300).optional(),
          sourceSummary: z.string().max(300).optional(),
        })
      )
      .mutation(({ ctx, input }): ModularEquipmentPartView => {
        const { gameId: _gameId, id, ...patch } = input
        return ctx.stores.modular.updateEquipmentPart(id, patch)
      }),

    deletePart: gameProcedure
      .input(z.object({ id: assetIdSchema, force: z.boolean().optional() }))
      .mutation(({ ctx, input }): ModularDeleteResult =>
        deleteEntity(ctx, 'part', input.id, input.force)
      ),

    updateComposite: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          name: z.string().trim().min(1, '融合定妆名称不能为空。').max(120).optional(),
          linkedCharacterId: z.string().trim().max(64).nullable().optional(),
        })
      )
      .mutation(({ ctx, input }): ModularCompositeView => {
        const { gameId: _gameId, id, ...patch } = input
        return ctx.stores.modular.updateComposite(id, patch)
      }),

    deleteComposite: gameProcedure
      .input(z.object({ id: assetIdSchema, force: z.boolean().optional() }))
      .mutation(({ ctx, input }): ModularDeleteResult =>
        deleteEntity(ctx, 'composite', input.id, input.force)
      ),

    uploadAsset: gameProcedure
      .input(
        z.object({
          uploadId: uploadIdSchema,
          purpose: z.enum(['image', 'reference']).optional(),
          id: optionalIdSchema,
          subKind: modularSubKindSchema.optional(),
          name: z.string().trim().max(120).optional(),
          label: z.string().trim().max(80).optional(),
          bodyType: modularBodyTypeSchema.optional(),
          scaleClass: scaleClassSchema.optional(),
          heightScale: z.number().min(0.35).max(2.0).optional(),
          prompt: z.string().max(1500).optional(),
          skinTone: z.string().max(200).optional(),
          hairStyle: z.string().max(300).optional(),
          slot: modularPartSlotSchema.optional(),
          paletteNote: z.string().max(300).optional(),
        })
      )
      .mutation(({ ctx, input }): ModularUploadAssetResult => {
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        const purpose = input.purpose ?? 'image'
        const uploaded = consumeUploadedBuffer(scope, input.uploadId, uploadOptions)
        const refFilename = `reference${path.extname(uploaded.filename) || '.png'}`

        if (input.id) {
          const saved =
            purpose === 'reference'
              ? ctx.stores.modular.saveReferenceImage(
                  input.id,
                  {
                    pngBuffer: uploaded.buffer,
                    filename: refFilename,
                    label: input.label || '上传参考图',
                  },
                  input.subKind as ModularAssetSubKind | undefined
                )
              : ctx.stores.modular.saveAssetImageVersion(
                  input.id,
                  {
                    pngBuffer: uploaded.buffer,
                    filename: uploaded.filename,
                    label: input.label || '本地上传新版本',
                  },
                  input.subKind as ModularAssetSubKind | undefined
                )
          return { asset: saved.view, versionId: saved.version.id }
        }

        const targetSubKind = input.subKind ?? 'body'
        if (targetSubKind === 'composite') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: '上传覆盖融合图时请指定已有融合产物 ID。',
          })
        }

        if (targetSubKind === 'part') {
          const baseMeta = {
            name: input.name?.trim() || (purpose === 'reference' ? '上传参考装备' : '自绘装备件'),
            slot: (input.slot || 'outfit') as ModularPartSlot,
            stylePackId: ctx.stylePack.id,
            prompt: input.prompt ?? '',
            paletteNote: input.paletteNote,
            sourceSummary: purpose === 'reference' ? '含参考图草稿' : '本地上传自绘装备件',
          }
          if (purpose === 'reference') {
            const created = ctx.stores.modular.createEquipmentPart(baseMeta)
            const savedRef = ctx.stores.modular.saveReferenceImage(
              created.id,
              {
                pngBuffer: uploaded.buffer,
                filename: refFilename,
                label: input.label || '上传装备参考图',
              },
              'part'
            )
            return { asset: savedRef.view, versionId: savedRef.version.id }
          }
          const created = ctx.stores.modular.createEquipmentPart(baseMeta, {
            pngBuffer: uploaded.buffer,
            filename: uploaded.filename,
            label: input.label || '上传自绘装备',
          })
          return { asset: created, versionId: created.activeVersionId }
        }

        const bodyMeta = {
          name: input.name?.trim() || (purpose === 'reference' ? '上传参考素体' : '自绘标准素体'),
          stylePackId: ctx.stylePack.id,
          bodyType: (input.bodyType || 'female_standard') as ModularBodyType,
          scaleClass: input.scaleClass as CharacterScaleClass | undefined,
          heightScale: input.heightScale,
          prompt: input.prompt ?? '',
          skinTone: input.skinTone,
          hairStyle: input.hairStyle,
          sourceSummary: purpose === 'reference' ? '含参考图草稿' : '本地上传自绘素体',
        }
        if (purpose === 'reference') {
          const created = ctx.stores.modular.createBaseBody(bodyMeta)
          const savedRef = ctx.stores.modular.saveReferenceImage(
            created.id,
            {
              pngBuffer: uploaded.buffer,
              filename: refFilename,
              label: input.label || '上传素体参考图',
            },
            'body'
          )
          return { asset: savedRef.view, versionId: savedRef.version.id }
        }
        const created = ctx.stores.modular.createBaseBody(bodyMeta, {
          pngBuffer: uploaded.buffer,
          filename: uploaded.filename,
          label: input.label || '上传自绘素体',
        })
        return { asset: created, versionId: created.activeVersionId }
      }),

    activateVersion: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          versionId: versionIdSchema,
          subKind: modularSubKindSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): ModularAssetView =>
        ctx.stores.modular.activateVersion(input.id, input.versionId, input.subKind)
      ),

    starVersion: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          versionId: versionIdSchema,
          starred: z.boolean().optional(),
          subKind: modularSubKindSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): ModularAssetView =>
        ctx.stores.modular.starVersion(input.id, input.versionId, input.starred, input.subKind)
      ),

    deleteVersion: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          versionId: versionIdSchema,
          subKind: modularSubKindSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): ModularAssetView =>
        ctx.stores.modular.deleteVersion(input.id, input.versionId, input.subKind)
      ),

    updatePaperDollRig: gameProcedure
      .input(z.object({ paperDollRig: paperDollRigSchema }))
      .mutation(({ ctx, input }): { paperDollRig: PaperDollRigConfig } => {
        persistPaperDollRig(ctx.game.id, input.paperDollRig)
        return { paperDollRig: input.paperDollRig }
      }),

    generateBody: createGameJobProcedure(engine, kinds.body, modularBodyInputSchema),
    generatePart: createGameJobProcedure(engine, kinds.part, modularPartInputSchema),
    extractParts: createGameJobProcedure(engine, kinds.extractParts, modularExtractPartsInputSchema),
    compose: createGameJobProcedure(engine, kinds.compose, modularComposeInputSchema),
  })
}

export const modularRouter = createModularRouter()
