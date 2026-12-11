import fs from 'node:fs'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import {
  findDownstreamLineage,
  type AssetScopeContext,
  type DownstreamLineageMatch,
} from '../../assets/registry.js'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import {
  propAuditInputSchema,
  propGenerateInputSchema,
  propJobKinds,
  propVariantInputSchema,
  type PropJobKinds,
} from '../../jobs/kinds/propJobs.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import {
  idSchema,
  optionalIdSchema,
  optionalUploadIdSchema,
  propCategorySchema,
  propRaritySchema,
  skillFramingSchema,
  uploadIdSchema,
} from '../../schemas/common.js'
import type { PropSummary, PropView } from '../../storage/propStore.js'
import {
  createGameJobProcedure,
  createGameSyncExportProcedure,
  createGameVersionProcedures,
} from '../procedureFactories.js'
import {
  consumeUploadedBuffer,
  formatLineageProtectionError,
} from '../routerHelpers.js'
import { gameProcedure, router, type GameTrpcContext } from '../trpc.js'

const propIdSchema = idSchema('道具 ID')
const variantIdSchema = idSchema('变体 ID')

export interface PropDetailResponse extends PropView {
  downstreamReferences: DownstreamLineageMatch[]
}

export interface PropDeleteResult {
  ok: true
  deletedId: string
}

export interface PropUploadAssetResult {
  prop: PropView
  versionId: string | null
  variantId?: string
  uploadId?: string
}

export interface PropRouterDeps {
  engine?: JobEngine
  kinds?: PropJobKinds
  uploadOptions?: UploadStorageOptions
  gamesRootDir?: string
  findDownstream?: typeof findDownstreamLineage
}

export function createPropRouter(deps: PropRouterDeps = {}) {
  const engine = deps.engine ?? jobEngine
  const kinds = deps.kinds ?? propJobKinds
  const uploadOptions = deps.uploadOptions
  const findDownstream = deps.findDownstream ?? findDownstreamLineage

  const buildScopeContext = (gameId: string): AssetScopeContext => ({
    scope: { kind: 'game', gameId },
    ...(deps.gamesRootDir ? { gamesRootDir: deps.gamesRootDir } : {}),
  })

  const resolvePropDownstream = (
    ctx: GameTrpcContext,
    prop: PropView
  ): DownstreamLineageMatch[] => {
    // Exclude upstream back-links (`promoted_to_prop` on source scene) so deleting a prop
    // is never falsely blocked by the scene it was promoted from.
    return findDownstream(buildScopeContext(ctx.gameId), { kind: 'prop', id: prop.id }).filter(
      (match) => match.relation !== 'promoted_to_prop'
    )
  }

  return router({
    list: gameProcedure
      .input(z.object({ category: propCategorySchema.optional() }))
      .query(({ ctx, input }): PropSummary[] => {
        return ctx.stores.props.list(input.category ? { category: input.category } : undefined)
      }),

    get: gameProcedure
      .input(z.object({ id: propIdSchema }))
      .query(({ ctx, input }): PropDetailResponse => {
        const prop = ctx.stores.props.getView(input.id)
        if (!prop) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `道具/图标资产 "${input.id}" 不存在。`,
          })
        }
        return {
          ...prop,
          downstreamReferences: resolvePropDownstream(ctx, prop),
        }
      }),

    create: gameProcedure
      .input(
        z.object({
          id: z.string().trim().min(1).max(64).optional(),
          name: z.string().trim().min(1, '请输入道具名称。').max(120),
          category: propCategorySchema.default('inventory_icon'),
          framing: skillFramingSchema.optional(),
          rarityHint: propRaritySchema.optional(),
          worldHeightRatio: z.number().min(0.15).max(3.5).optional(),
          sheetCols: z.number().int().min(2).max(16).optional(),
          sheetRows: z.number().int().min(1).max(4).optional(),
          frameCount: z.number().int().min(2).max(16).optional(),
          fps: z.number().int().min(4).max(24).optional(),
          prompt: z.string().max(2000).optional(),
          paletteNote: z.string().max(500).optional(),
          initialUploadId: optionalUploadIdSchema,
          referenceUploadId: optionalUploadIdSchema,
        })
      )
      .mutation(({ ctx, input }): PropView => {
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        const pngBuffer = input.initialUploadId
          ? consumeUploadedBuffer(scope, input.initialUploadId, uploadOptions)
          : undefined
        const referencePngBuffer = input.referenceUploadId
          ? consumeUploadedBuffer(scope, input.referenceUploadId, uploadOptions)
          : undefined

        return ctx.stores.props.create({
          id: input.id,
          name: input.name,
          category: input.category,
          framing: input.framing,
          rarityHint: input.rarityHint,
          worldHeightRatio: input.worldHeightRatio,
          sheetCols: input.sheetCols,
          sheetRows: input.sheetRows,
          frameCount: input.frameCount,
          fps: input.fps,
          prompt: input.prompt,
          paletteNote: input.paletteNote,
          stylePackId: ctx.stylePack.id,
          perspective: ctx.stylePack.techSpecs.perspective,
          isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
          pngBuffer,
          imageLabel: pngBuffer ? '上传初始主图' : undefined,
          referencePngBuffer,
        })
      }),

    update: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          name: z.string().trim().min(1, '道具名称不能为空。').max(120).optional(),
          category: propCategorySchema.optional(),
          framing: skillFramingSchema.optional(),
          rarityHint: propRaritySchema.optional(),
          worldHeightRatio: z.number().min(0.15).max(3.5).optional(),
          sheetCols: z.number().int().min(2).max(16).optional(),
          sheetRows: z.number().int().min(1).max(4).optional(),
          frameCount: z.number().int().min(2).max(16).optional(),
          fps: z.number().int().min(4).max(24).optional(),
          prompt: z.string().max(2000).optional(),
          paletteNote: z.string().max(500).nullable().optional(),
          hasInspected: z.boolean().optional(),
          hasExported: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): PropView => {
        const { gameId: _gameId, id, ...patch } = input
        return ctx.stores.props.update(id, patch)
      }),

    rename: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          name: z.string().trim().min(1, '道具名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): PropView => {
        return ctx.stores.props.rename(input.id, input.name)
      }),

    delete: gameProcedure
      .input(z.object({ id: propIdSchema, force: z.boolean().optional() }))
      .mutation(({ ctx, input }): PropDeleteResult => {
        const existing = ctx.stores.props.getView(input.id)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `道具/图标资产 "${input.id}" 不存在。`,
          })
        }
        const downstream = resolvePropDownstream(ctx, existing)
        if (downstream.length > 0 && !input.force) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: formatLineageProtectionError('道具', downstream),
          })
        }
        ctx.stores.props.deleteProp(existing.id)
        return { ok: true, deletedId: existing.id }
      }),

    uploadAsset: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          uploadId: uploadIdSchema,
          target: z.enum(['base', 'variant', 'reference', 'mask']),
          variantId: optionalIdSchema,
          variantLabel: z.string().trim().max(80).optional(),
          variantPrompt: z.string().max(1500).optional(),
          label: z.string().trim().max(80).optional(),
        })
      )
      .mutation(({ ctx, input }): PropUploadAssetResult => {
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        const existing = ctx.stores.props.getView(input.id)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `道具/图标资产 "${input.id}" 不存在。`,
          })
        }

        if (input.target === 'mask') {
          const filePath = resolveUploadFilePath(scope, input.uploadId, uploadOptions)
          if (!fs.existsSync(filePath)) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: `遮罩上传文件 "${input.uploadId}" 不存在或已过期，请重新上传。`,
            })
          }
          return { prop: existing, versionId: null, uploadId: input.uploadId }
        }

        const buffer = consumeUploadedBuffer(scope, input.uploadId, uploadOptions)

        if (input.target === 'base') {
          const saved = ctx.stores.props.saveBaseVersion(existing.id, {
            pngBuffer: buffer,
            label: input.label || '本地上传道具主图',
          })
          return { prop: saved.view, versionId: saved.version.id }
        }

        if (input.target === 'reference') {
          const saved = ctx.stores.props.saveReferenceVersion(existing.id, {
            pngBuffer: buffer,
            label: input.label || '本地上传参考图',
          })
          return { prop: saved.view, versionId: saved.version.id }
        }

        const saved = ctx.stores.props.saveVariantVersion(existing.id, {
          variantId: input.variantId ?? undefined,
          label: input.variantLabel || input.label || '本地上传变体',
          prompt: input.variantPrompt || '',
          pngBuffer: buffer,
          versionLabel: input.label || input.variantLabel || '本地上传变体',
        })
        return {
          prop: saved.view,
          versionId: saved.version.id,
          variantId: saved.variant.id,
        }
      }),

    deleteVariant: gameProcedure
      .input(z.object({ id: propIdSchema, variantId: variantIdSchema }))
      .mutation(({ ctx, input }): PropView => {
        return ctx.stores.props.deleteVariant(input.id, input.variantId)
      }),

    ...createGameVersionProcedures({
      idSchema: propIdSchema,
      getStore: (ctx) => ctx.stores.props,
    }),

    syncExport: createGameSyncExportProcedure({
      extraFields: {
        id: propIdSchema.optional(),
        propIds: z.array(propIdSchema).max(256).optional(),
      },
      uploadOptions,
      execute: ({ ctx, input, resolvedFiles }) => {
        if (input.id) {
          return ctx.stores.props.syncExport(input.id, {
            targetDir: input.targetDir,
            createSubfolder: input.createSubfolder,
            subfolderSlug: input.subfolderSlug,
            files: resolvedFiles,
          })
        }
        return ctx.stores.props.syncBatchExport({
          propIds: input.propIds,
          targetDir: input.targetDir,
          createSubfolder: input.createSubfolder,
          subfolderSlug: input.subfolderSlug,
          files: resolvedFiles,
        })
      },
    }),

    generate: createGameJobProcedure(engine, kinds.generate, propGenerateInputSchema),
    generateVariant: createGameJobProcedure(engine, kinds.variant, propVariantInputSchema),
    audit: createGameJobProcedure(engine, kinds.audit, propAuditInputSchema),
  })
}

export const propRouter = createPropRouter()
export type PropRouter = ReturnType<typeof createPropRouter>
