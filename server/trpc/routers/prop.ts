import fs from 'node:fs'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
import type {
  SyncExportFilePayload,
  SyncExportResult,
} from '../../../shared/types.js'
import {
  findDownstreamLineage,
  type AssetScopeContext,
  type DownstreamLineageMatch,
} from '../../assets/registry.js'
import {
  jobEngine,
  JobLockConflictError,
  type JobEngine,
  type JobKindDefinition,
} from '../../jobs/jobEngine.js'
import { propJobKinds, type PropJobKinds } from '../../jobs/kinds/propJobs.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import type { PropSummary, PropView } from '../../storage/propStore.js'
import { gameProcedure, router, type GameTrpcContext } from '../trpc.js'

const propIdSchema = z.string().trim().min(1, '缺少道具 ID。').max(64)
const optionalPropIdSchema = z.string().trim().min(1).max(64).nullable().optional()
const variantIdSchema = z.string().trim().min(1, '缺少变体 ID。').max(64)
const optionalVariantIdSchema = z.string().trim().min(1).max(64).nullable().optional()
const versionIdSchema = z.string().trim().min(1, '缺少版本 ID。').max(128)
const optionalVersionIdSchema = z.string().trim().min(1).max(128).nullable().optional()
const uploadIdSchema = z.string().trim().min(1, '缺少上传文件 ID。').max(128)
const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()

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

const syncExportFileSchema = z.object({
  relativePath: z.string().trim().min(1).max(256),
  encoding: z.enum(['base64', 'utf8']),
  content: z.string(),
})

function mapPropError(err: unknown): never {
  if (err instanceof TRPCError) throw err
  if (err instanceof StepNotReadyError) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: err.message,
      cause: err,
    })
  }
  if (err instanceof JobLockConflictError) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: err.message,
      cause: err,
    })
  }
  const message = err instanceof Error ? err.message : String(err)
  if (message.includes('不存在') || message.includes('未找到') || message.includes('缺失')) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message,
      cause: err,
    })
  }
  if (
    message.includes('非法') ||
    message.includes('越界') ||
    message.includes('不能为空') ||
    message.includes('不能删除') ||
    message.includes('请先') ||
    message.includes('缺少') ||
    message.includes('至少') ||
    message.includes('请输入') ||
    message.includes('请描述') ||
    message.includes('请填写') ||
    message.includes('安全拦截')
  ) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message,
      cause: err,
    })
  }
  throw new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message,
    cause: err,
  })
}

function consumeUploadedBuffer(
  scope: JobScope,
  uploadId: string,
  uploadOptions?: UploadStorageOptions
): Buffer {
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `上传文件 "${uploadId}" 不存在或已过期，请重新上传。`,
    })
  }
  const buffer = fs.readFileSync(filePath)
  try {
    fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup race
  }
  return buffer
}

function formatLineageProtectionError(downstream: DownstreamLineageMatch[]): string {
  const names = downstream
    .map((d) => `「${d.name}」`)
    .slice(0, 3)
    .join('、')
  const suffix = downstream.length > 3 ? ` 等 ${downstream.length} 项` : ''
  return `删除保护：该道具正被下游资产 ${names}${suffix} 引用，无法直接删除；请先移除相关引用，或确认强制删除。`
}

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

export interface PropJobStartResult {
  jobId: string
  job: JobRecord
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

  const startJob = async <TInput, TPrepared>(
    kindDef: JobKindDefinition<TInput, TPrepared>,
    gameId: string,
    input: TInput
  ): Promise<PropJobStartResult> => {
    try {
      const job = await engine.start(kindDef, { kind: 'game', gameId }, input)
      return { jobId: job.id, job: job as JobRecord }
    } catch (err) {
      mapPropError(err)
    }
  }

  return router({
    // --- Queries ---

    list: gameProcedure
      .input(
        z.object({
          category: propCategorySchema.optional(),
        })
      )
      .query(({ ctx, input }): PropSummary[] => {
        return ctx.stores.props.list(
          input.category ? { category: input.category } : undefined
        )
      }),

    get: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
        })
      )
      .query(({ ctx, input }): PropDetailResponse => {
        const prop = ctx.stores.props.getView(input.id)
        if (!prop) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `道具/图标资产 "${input.id}" 不存在。`,
          })
        }
        const downstreamReferences = resolvePropDownstream(ctx, prop)
        return {
          ...prop,
          downstreamReferences,
        }
      }),

    // --- CRUD & Non-AI $0 Mutations ---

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
        try {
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
        } catch (err) {
          mapPropError(err)
        }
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
        try {
          const { gameId: _gameId, id, ...patch } = input
          return ctx.stores.props.update(id, patch)
        } catch (err) {
          mapPropError(err)
        }
      }),

    rename: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          name: z.string().trim().min(1, '道具名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): PropView => {
        try {
          return ctx.stores.props.rename(input.id, input.name)
        } catch (err) {
          mapPropError(err)
        }
      }),

    delete: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          force: z.boolean().optional(),
        })
      )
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
            message: formatLineageProtectionError(downstream),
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
          variantId: optionalVariantIdSchema,
          variantLabel: z.string().trim().max(80).optional(),
          variantPrompt: z.string().max(1500).optional(),
          label: z.string().trim().max(80).optional(),
        })
      )
      .mutation(({ ctx, input }): PropUploadAssetResult => {
        try {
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

          // target === 'variant'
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
        } catch (err) {
          mapPropError(err)
        }
      }),

    deleteVariant: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          variantId: variantIdSchema,
        })
      )
      .mutation(({ ctx, input }): PropView => {
        try {
          return ctx.stores.props.deleteVariant(input.id, input.variantId)
        } catch (err) {
          mapPropError(err)
        }
      }),

    // --- Version Operations (`base`, `variant:<id>`, `reference`) ---

    activateVersion: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          versionId: versionIdSchema,
        })
      )
      .mutation(({ ctx, input }): PropView => {
        try {
          return ctx.stores.props.activateVersion(input.id, input.versionId)
        } catch (err) {
          mapPropError(err)
        }
      }),

    starVersion: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          versionId: versionIdSchema,
          starred: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): PropView => {
        try {
          return ctx.stores.props.starVersion(input.id, input.versionId, input.starred)
        } catch (err) {
          mapPropError(err)
        }
      }),

    deleteVersion: gameProcedure
      .input(
        z.object({
          id: propIdSchema,
          versionId: versionIdSchema,
        })
      )
      .mutation(({ ctx, input }): PropView => {
        try {
          return ctx.stores.props.deleteVersion(input.id, input.versionId)
        } catch (err) {
          mapPropError(err)
        }
      }),

    // --- Sync Export (single asset or multi-asset atlas batch) ---

    syncExport: gameProcedure
      .input(
        z.object({
          id: propIdSchema.optional(),
          propIds: z.array(propIdSchema).max(256).optional(),
          targetDir: z.string().trim().min(1, '请先设置导出目标目录。').max(1024),
          createSubfolder: z.boolean().default(true),
          subfolderSlug: z.string().trim().max(64).optional(),
          files: z.array(syncExportFileSchema).min(1, '没有可同步导出的文件。'),
        })
      )
      .mutation(({ ctx, input }): SyncExportResult => {
        try {
          if (input.id) {
            return ctx.stores.props.syncExport(input.id, {
              targetDir: input.targetDir,
              createSubfolder: input.createSubfolder,
              subfolderSlug: input.subfolderSlug,
              files: input.files as SyncExportFilePayload[],
            })
          }
          return ctx.stores.props.syncBatchExport({
            propIds: input.propIds,
            targetDir: input.targetDir,
            createSubfolder: input.createSubfolder,
            subfolderSlug: input.subfolderSlug,
            files: input.files as SyncExportFilePayload[],
          })
        } catch (err) {
          mapPropError(err)
        }
      }),

    // --- 3 Background AI Job Triggers (all return `{ jobId, job }`) ---

    generate: gameProcedure
      .input(
        z.object({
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
      )
      .mutation(({ ctx, input }): Promise<PropJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.generate, ctx.gameId, jobInput)
      }),

    generateVariant: gameProcedure
      .input(
        z.object({
          propId: propIdSchema,
          variantId: optionalVariantIdSchema,
          label: z.string().trim().max(80).optional(),
          variantPrompt: z
            .string()
            .trim()
            .min(1, '请描述要切换的交互状态、材质换色或高阶变体效果。')
            .max(1500),
          baseVersionId: optionalVersionIdSchema,
          referenceUploadId: optionalUploadIdSchema,
          maskUploadId: optionalUploadIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<PropJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.variant, ctx.gameId, jobInput)
      }),

    audit: gameProcedure
      .input(
        z.object({
          propId: propIdSchema,
          baseVersionId: optionalVersionIdSchema,
          variantId: optionalVariantIdSchema,
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<PropJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.audit, ctx.gameId, jobInput)
      }),
  })
}

export const propRouter = createPropRouter()
export type PropRouter = ReturnType<typeof createPropRouter>
