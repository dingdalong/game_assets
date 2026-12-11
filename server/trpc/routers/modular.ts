import fs from 'node:fs'
import path from 'node:path'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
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
import {
  jobEngine,
  JobLockConflictError,
  type JobEngine,
  type JobKindDefinition,
} from '../../jobs/jobEngine.js'
import { modularJobKinds, type ModularJobKinds } from '../../jobs/kinds/modularJobs.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import { decodeDataUrl } from '../../storage/fsUtils.js'
import { updateGameProject } from '../../storage/gameProjectStore.js'
import type {
  ModularAssetSubKind,
  ModularAssetView,
  ModularBaseBodyView,
  ModularCompositeView,
  ModularEquipmentPartView,
} from '../../storage/modularStore.js'
import { gameProcedure, router } from '../trpc.js'

const modularSubKindSchema = z.enum(['body', 'part', 'composite'])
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

const assetIdSchema = z.string().trim().min(1, '缺少资产 ID。').max(64)
const optionalAssetIdSchema = z.string().trim().min(1).max(64).nullable().optional()
const versionIdSchema = z.string().trim().min(1, '缺少版本 ID。').max(128)
const uploadIdSchema = z.string().trim().min(1, '缺少上传文件 ID。').max(128)
const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()

const modelSettingsOverrideSchema = z
  .object({
    textModel: z.string().min(1).optional(),
    imageModel: z.string().min(1).optional(),
    videoModel: z.string().min(1).optional(),
    imageSize: imageSizeSchema.optional(),
    batchImageSize: imageSizeSchema.optional(),
  })
  .optional()

const extractSlotSpecSchema = z.object({
  slot: modularPartSlotSchema,
  name: z.string().trim().max(120).optional(),
  extraHint: z.string().trim().max(500).optional(),
  partId: optionalAssetIdSchema,
})

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
}

const paperDollRigSchema = z.custom<PaperDollRigConfig>(
  (v) => isPlainObject(v),
  'paperDollRig 必须是合法的纸娃娃配置对象'
)

function mapModularError(err: unknown): never {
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
  if (message.includes('不存在') || message.includes('未找到')) {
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
): { buffer: Buffer; filename: string } {
  const filePath = resolveUploadFilePath(scope, uploadId, uploadOptions)
  if (!fs.existsSync(filePath)) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `上传文件 "${uploadId}" 不存在或已过期，请重新上传。`,
    })
  }
  const buffer = fs.readFileSync(filePath)
  const ext = path.extname(filePath).toLowerCase() || '.png'
  try {
    fs.unlinkSync(filePath)
  } catch {
    // Ignore cleanup race
  }
  return { buffer, filename: `image${ext}` }
}

function formatLineageProtectionError(
  kindLabel: string,
  downstream: DownstreamLineageMatch[]
): string {
  const names = downstream
    .map((d) => `「${d.name}」`)
    .slice(0, 3)
    .join('、')
  const suffix = downstream.length > 3 ? ` 等 ${downstream.length} 项` : ''
  return `删除保护：该${kindLabel}正被下游资产 ${names}${suffix} 引用，无法直接删除；请先移除相关引用，或确认强制删除。`
}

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

export interface ModularJobStartResult {
  jobId: string
  job: JobRecord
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

  const startJob = async <TInput, TPrepared>(
    kindDef: JobKindDefinition<TInput, TPrepared>,
    gameId: string,
    input: TInput
  ): Promise<ModularJobStartResult> => {
    try {
      const job = await engine.start(kindDef, { kind: 'game', gameId }, input)
      return { jobId: job.id, job: job as JobRecord }
    } catch (err) {
      mapModularError(err)
    }
  }

  const buildOverview = (
    ctx: {
      gameId: string
      game: { paperDollRig?: PaperDollRigConfig }
      stylePack: { benchmarks?: { neutral_char?: { imageUrl?: string } } }
      styleContext: { anchorDataUrl?: string | null }
      stores: { modular: ReturnType<typeof import('../../storage/modularStore.js').createModularStore> }
    },
    slotFilter?: ModularPartSlot
  ): ModularOverviewResponse => {
    const raw = ctx.stores.modular.getOverview()
    const filteredParts = slotFilter
      ? raw.parts.filter((p) => p.slot === slotFilter)
      : raw.parts

    const assetCtx = buildScopeContext(ctx.gameId)
    const downstreamReferences: Record<string, DownstreamLineageMatch[]> = {}
    for (const body of raw.bodies) {
      const refs = findDownstream(assetCtx, { kind: 'modular', id: body.id, slot: 'body' })
      if (refs.length > 0) downstreamReferences[body.id] = refs
    }
    for (const part of raw.parts) {
      const refs = findDownstream(assetCtx, { kind: 'modular', id: part.id, slot: 'part' })
      if (refs.length > 0) downstreamReferences[part.id] = refs
    }
    for (const comp of raw.composites) {
      const refs = findDownstream(assetCtx, { kind: 'modular', id: comp.id, slot: 'composite' })
      if (refs.length > 0) downstreamReferences[comp.id] = refs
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

  return router({
    // --- Queries ---

    overview: gameProcedure
      .input(
        z.object({
          slot: modularPartSlotSchema.optional(),
        })
      )
      .query(({ ctx, input }): ModularOverviewResponse => {
        return buildOverview(ctx, input.slot)
      }),

    list: gameProcedure
      .input(
        z.object({
          slot: modularPartSlotSchema.optional(),
        })
      )
      .query(({ ctx, input }): ModularOverviewResponse => {
        return buildOverview(ctx, input.slot)
      }),

    get: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          subKind: modularSubKindSchema.optional(),
        })
      )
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

    // --- Base Body CRUD ---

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
        try {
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
        } catch (err) {
          mapModularError(err)
        }
      }),

    promoteStyleAnchor: gameProcedure
      .input(
        z.object({
          name: z.string().trim().max(120).optional(),
          bodyType: modularBodyTypeSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): ModularBaseBodyView => {
        try {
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
        } catch (err) {
          mapModularError(err)
        }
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
        try {
          return ctx.stores.modular.updateBaseBody(input.id, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.bodyType !== undefined ? { bodyType: input.bodyType } : {}),
            ...(input.scaleClass !== undefined ? { scaleClass: input.scaleClass } : {}),
            ...(input.heightScale !== undefined ? { heightScale: input.heightScale } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            ...(input.skinTone !== undefined ? { skinTone: input.skinTone } : {}),
            ...(input.hairStyle !== undefined ? { hairStyle: input.hairStyle } : {}),
            ...(input.sourceSummary !== undefined ? { sourceSummary: input.sourceSummary } : {}),
          })
        } catch (err) {
          mapModularError(err)
        }
      }),

    deleteBody: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          force: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): ModularDeleteResult => {
        const existing = ctx.stores.modular.loadBaseBody(input.id)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `素体 "${input.id}" 不存在。`,
          })
        }
        const downstream = findDownstream(buildScopeContext(ctx.gameId), {
          kind: 'modular',
          id: existing.id,
          slot: 'body',
        })
        if (downstream.length > 0 && !input.force) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: formatLineageProtectionError('素体', downstream),
          })
        }
        ctx.stores.modular.deleteBaseBody(existing.id)
        return { ok: true, deletedId: existing.id }
      }),

    // --- Equipment Part CRUD ---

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
        try {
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
        } catch (err) {
          mapModularError(err)
        }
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
        try {
          return ctx.stores.modular.updateEquipmentPart(input.id, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.slot !== undefined ? { slot: input.slot } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            ...(input.paletteNote !== undefined ? { paletteNote: input.paletteNote } : {}),
            ...(input.sourceSummary !== undefined ? { sourceSummary: input.sourceSummary } : {}),
          })
        } catch (err) {
          mapModularError(err)
        }
      }),

    deletePart: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          force: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): ModularDeleteResult => {
        const existing = ctx.stores.modular.loadEquipmentPart(input.id)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `装备件 "${input.id}" 不存在。`,
          })
        }
        const downstream = findDownstream(buildScopeContext(ctx.gameId), {
          kind: 'modular',
          id: existing.id,
          slot: 'part',
        })
        if (downstream.length > 0 && !input.force) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: formatLineageProtectionError('装备件', downstream),
          })
        }
        ctx.stores.modular.deleteEquipmentPart(existing.id)
        return { ok: true, deletedId: existing.id }
      }),

    // --- Composite CRUD ---

    updateComposite: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          name: z.string().trim().min(1, '融合定妆名称不能为空。').max(120).optional(),
          linkedProjectId: z.string().trim().max(64).nullable().optional(),
        })
      )
      .mutation(({ ctx, input }): ModularCompositeView => {
        try {
          return ctx.stores.modular.updateComposite(input.id, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.linkedProjectId !== undefined
              ? { linkedProjectId: input.linkedProjectId }
              : {}),
          })
        } catch (err) {
          mapModularError(err)
        }
      }),

    deleteComposite: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          force: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): ModularDeleteResult => {
        const existing = ctx.stores.modular.loadComposite(input.id)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `融合定妆记录 "${input.id}" 不存在。`,
          })
        }
        const downstream = findDownstream(buildScopeContext(ctx.gameId), {
          kind: 'modular',
          id: existing.id,
          slot: 'composite',
        })
        if (downstream.length > 0 && !input.force) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: formatLineageProtectionError('融合定妆记录', downstream),
          })
        }
        ctx.stores.modular.deleteComposite(existing.id)
        return { ok: true, deletedId: existing.id }
      }),

    // --- Upload Self-Drawn Body / Part or Reference Image (`uploadId`) ---

    uploadAsset: gameProcedure
      .input(
        z.object({
          uploadId: uploadIdSchema,
          purpose: z.enum(['image', 'reference']).optional(),
          id: optionalAssetIdSchema,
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
        try {
          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          const purpose = input.purpose ?? 'image'
          const uploaded = consumeUploadedBuffer(scope, input.uploadId, uploadOptions)

          if (input.id) {
            if (purpose === 'reference') {
              const saved = ctx.stores.modular.saveReferenceImage(
                input.id,
                {
                  pngBuffer: uploaded.buffer,
                  filename: `reference${path.extname(uploaded.filename) || '.png'}`,
                  label: input.label || '上传参考图',
                },
                input.subKind as ModularAssetSubKind | undefined
              )
              return { asset: saved.view, versionId: saved.version.id }
            }
            const saved = ctx.stores.modular.saveAssetImageVersion(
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
            if (purpose === 'reference') {
              const created = ctx.stores.modular.createEquipmentPart({
                name: input.name?.trim() || '上传参考装备',
                slot: (input.slot || 'outfit') as ModularPartSlot,
                stylePackId: ctx.stylePack.id,
                prompt: input.prompt ?? '',
                paletteNote: input.paletteNote,
                sourceSummary: '含参考图草稿',
              })
              const savedRef = ctx.stores.modular.saveReferenceImage(
                created.id,
                {
                  pngBuffer: uploaded.buffer,
                  filename: `reference${path.extname(uploaded.filename) || '.png'}`,
                  label: input.label || '上传装备参考图',
                },
                'part'
              )
              return { asset: savedRef.view, versionId: savedRef.version.id }
            }
            const created = ctx.stores.modular.createEquipmentPart(
              {
                name: input.name?.trim() || '自绘装备件',
                slot: (input.slot || 'outfit') as ModularPartSlot,
                stylePackId: ctx.stylePack.id,
                prompt: input.prompt ?? '',
                paletteNote: input.paletteNote,
                sourceSummary: '本地上传自绘装备件',
              },
              {
                pngBuffer: uploaded.buffer,
                filename: uploaded.filename,
                label: input.label || '上传自绘装备',
              }
            )
            return { asset: created, versionId: created.activeVersionId }
          }

          if (purpose === 'reference') {
            const created = ctx.stores.modular.createBaseBody({
              name: input.name?.trim() || '上传参考素体',
              stylePackId: ctx.stylePack.id,
              bodyType: (input.bodyType || 'female_standard') as ModularBodyType,
              scaleClass: input.scaleClass as CharacterScaleClass | undefined,
              heightScale: input.heightScale,
              prompt: input.prompt ?? '',
              skinTone: input.skinTone,
              hairStyle: input.hairStyle,
              sourceSummary: '含参考图草稿',
            })
            const savedRef = ctx.stores.modular.saveReferenceImage(
              created.id,
              {
                pngBuffer: uploaded.buffer,
                filename: `reference${path.extname(uploaded.filename) || '.png'}`,
                label: input.label || '上传素体参考图',
              },
              'body'
            )
            return { asset: savedRef.view, versionId: savedRef.version.id }
          }

          const created = ctx.stores.modular.createBaseBody(
            {
              name: input.name?.trim() || '自绘标准素体',
              stylePackId: ctx.stylePack.id,
              bodyType: (input.bodyType || 'female_standard') as ModularBodyType,
              scaleClass: input.scaleClass as CharacterScaleClass | undefined,
              heightScale: input.heightScale,
              prompt: input.prompt ?? '',
              skinTone: input.skinTone,
              hairStyle: input.hairStyle,
              sourceSummary: '本地上传自绘素体',
            },
            {
              pngBuffer: uploaded.buffer,
              filename: uploaded.filename,
              label: input.label || '上传自绘素体',
            }
          )
          return { asset: created, versionId: created.activeVersionId }
        } catch (err) {
          mapModularError(err)
        }
      }),

    // --- Version Operations ---

    activateVersion: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          versionId: versionIdSchema,
          subKind: modularSubKindSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): ModularAssetView => {
        try {
          return ctx.stores.modular.activateVersion(input.id, input.versionId, input.subKind)
        } catch (err) {
          mapModularError(err)
        }
      }),

    starVersion: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          versionId: versionIdSchema,
          starred: z.boolean().optional(),
          subKind: modularSubKindSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): ModularAssetView => {
        try {
          return ctx.stores.modular.starVersion(
            input.id,
            input.versionId,
            input.starred,
            input.subKind
          )
        } catch (err) {
          mapModularError(err)
        }
      }),

    deleteVersion: gameProcedure
      .input(
        z.object({
          id: assetIdSchema,
          versionId: versionIdSchema,
          subKind: modularSubKindSchema.optional(),
        })
      )
      .mutation(({ ctx, input }): ModularAssetView => {
        try {
          return ctx.stores.modular.deleteVersion(input.id, input.versionId, input.subKind)
        } catch (err) {
          mapModularError(err)
        }
      }),

    // --- Paper Doll Rig Persistence ---

    updatePaperDollRig: gameProcedure
      .input(
        z.object({
          paperDollRig: paperDollRigSchema,
        })
      )
      .mutation(({ ctx, input }): { paperDollRig: PaperDollRigConfig } => {
        try {
          persistPaperDollRig(ctx.game.id, input.paperDollRig)
          return { paperDollRig: input.paperDollRig }
        } catch (err) {
          mapModularError(err)
        }
      }),

    // --- Background AI Job Triggers (4 Job Kinds) ---

    generateBody: gameProcedure
      .input(
        z.object({
          bodyId: optionalAssetIdSchema,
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
      )
      .mutation(({ ctx, input }): Promise<ModularJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.body, ctx.gameId, jobInput)
      }),

    generatePart: gameProcedure
      .input(
        z.object({
          partId: optionalAssetIdSchema,
          name: z.string().trim().max(120).optional(),
          slot: modularPartSlotSchema.optional(),
          prompt: z.string().max(1500).optional(),
          paletteNote: z.string().max(300).optional(),
          referenceUploadId: optionalUploadIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<ModularJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.part, ctx.gameId, jobInput)
      }),

    extractParts: gameProcedure
      .input(
        z.object({
          characterId: optionalAssetIdSchema,
          masterVersionId: z.string().trim().min(1).max(128).nullable().optional(),
          sourceUploadId: optionalUploadIdSchema,
          slots: z.array(z.union([modularPartSlotSchema, extractSlotSpecSchema])).min(1).max(4),
          extraHint: z.string().trim().max(500).optional(),
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<ModularJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.extractParts, ctx.gameId, jobInput)
      }),

    compose: gameProcedure
      .input(
        z.object({
          compositeId: optionalAssetIdSchema,
          name: z.string().trim().max(120).optional(),
          mode: modularComposeModeSchema.optional(),
          baseBodyId: z.string().trim().min(1, '请先选择一个标准素体。').max(64),
          equippedPartIds: z.record(z.string(), z.string().trim().min(1).max(64)),
          swapSlot: modularPartSlotSchema.nullable().optional(),
          sourceCompositeId: optionalAssetIdSchema,
          sourceCharacterId: optionalAssetIdSchema,
          sourceMasterUploadId: optionalUploadIdSchema,
          maskUploadId: optionalUploadIdSchema,
          faceHairNote: z.string().max(400).optional(),
          dressingNote: z.string().max(500).optional(),
          skipAudit: z.boolean().optional(),
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<ModularJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.compose, ctx.gameId, jobInput)
      }),
  })
}

export const modularRouter = createModularRouter()
