import fs from 'node:fs'
import path from 'node:path'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
import type {
  SyncExportFilePayload,
  SyncExportResult,
  UiHudThemeBinding,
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
import { uiJobKinds, type UiJobKinds } from '../../jobs/kinds/uiJobs.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import {
  estimateNineSliceMarginsFromPng,
  peelOpaqueOuterBackdropPng,
  peelSvgEmbeddedBackdropPngs,
} from '../../services/uiDirector.js'
import { updateGameProject } from '../../storage/gameProjectStore.js'
import type {
  UiAssetSummary,
  UiAssetView,
  UiHudLayoutParams,
} from '../../storage/uiStore.js'
import { gameProcedure, router } from '../trpc.js'

const uiIdSchema = z.string().trim().min(1, '缺少 UI 资产 ID。').max(64)
const optionalUiIdSchema = z.string().trim().min(1).max(64).nullable().optional()
const versionIdSchema = z.string().trim().min(1, '缺少版本 ID。').max(128)
const optionalVersionIdSchema = z.string().trim().min(1).max(128).nullable().optional()
const uploadIdSchema = z.string().trim().min(1, '缺少上传文件 ID。').max(128)
const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()

const uiCategorySchema = z.enum(['panel', 'button', 'bar_frame', 'slot_frame'])
const uiOutputModeSchema = z.enum(['png_rgba', 'svg_layering'])
const uiAspectRatioSchema = z.enum(['1:1', '4:3', '16:9', '4:1'])
const uiStatePresetSchema = z.enum(['normal', 'hover', 'pressed', 'disabled'])
const uiHudAnchorSchema = z.enum([
  'top_left',
  'top_right',
  'bottom_left',
  'bottom_right',
  'center',
  'bottom_center',
])
const imageSizeSchema = z.enum(['1K', '2K', '4K'])

const nineSliceMarginsPatchSchema = z.object({
  left: z.number().min(0.04).max(0.44).optional(),
  right: z.number().min(0.04).max(0.44).optional(),
  top: z.number().min(0.04).max(0.44).optional(),
  bottom: z.number().min(0.04).max(0.44).optional(),
})

const uiHudLayoutPatchSchema = z.object({
  width: z.number().min(32).max(1920).optional(),
  height: z.number().min(24).max(1080).optional(),
  cornerScale: z.number().min(0.15).max(2.0).optional(),
  showSliceGuides: z.boolean().optional(),
  anchor: uiHudAnchorSchema.optional(),
  offsetX: z.number().min(-1000).max(1000).optional(),
  offsetY: z.number().min(-1000).max(1000).optional(),
  contentPaddingPx: z.number().min(0).max(128).optional(),
  opacity: z.number().min(0.1).max(1).optional(),
})

const uiHudBindingSchema = z.object({
  panelId: z.string().trim().max(64).nullable().optional(),
  buttonId: z.string().trim().max(64).nullable().optional(),
  barFrameId: z.string().trim().max(64).nullable().optional(),
  slotFrameId: z.string().trim().max(64).nullable().optional(),
})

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

function mapUiError(err: unknown): never {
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
    message.includes('不支持') ||
    message.includes('未开放') ||
    message.includes('请先') ||
    message.includes('缺少') ||
    message.includes('至少') ||
    message.includes('请输入') ||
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
): { buffer: Buffer; ext: string; isSvg: boolean } {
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
  const headText = buffer.subarray(0, 512).toString('utf8').trimStart()
  const isSvg = ext === '.svg' || headText.startsWith('<svg') || headText.includes('<svg')
  return { buffer, ext, isSvg }
}

function formatLineageProtectionError(downstream: DownstreamLineageMatch[]): string {
  const names = downstream
    .map((d) => `「${d.name}」`)
    .slice(0, 3)
    .join('、')
  const suffix = downstream.length > 3 ? ` 等 ${downstream.length} 项` : ''
  return `删除保护：该 UI 组件正被下游资产 ${names}${suffix} 引用，无法直接删除；请先移除相关引用，或确认强制删除。`
}

export interface UiDetailResponse extends UiAssetView {
  downstreamReferences: DownstreamLineageMatch[]
}

export interface UiDeleteResult {
  ok: true
  deletedId: string
}

export interface UiUploadAssetResult {
  asset: UiAssetView
  versionId: string | null
}

export interface UiJobStartResult {
  jobId: string
  job: JobRecord
}

export interface UiRouterDeps {
  engine?: JobEngine
  kinds?: UiJobKinds
  uploadOptions?: UploadStorageOptions
  gamesRootDir?: string
  findDownstream?: typeof findDownstreamLineage
  updateGameHudBinding?: (gameId: string, binding: UiHudThemeBinding) => void
}

export function createUiRouter(deps: UiRouterDeps = {}) {
  const engine = deps.engine ?? jobEngine
  const kinds = deps.kinds ?? uiJobKinds
  const uploadOptions = deps.uploadOptions
  const findDownstream = deps.findDownstream ?? findDownstreamLineage
  const persistHudBinding =
    deps.updateGameHudBinding ??
    ((gameId: string, uiHudBinding: UiHudThemeBinding) => {
      updateGameProject(gameId, { uiHudBinding })
    })

  const buildScopeContext = (gameId: string): AssetScopeContext => ({
    scope: { kind: 'game', gameId },
    ...(deps.gamesRootDir ? { gamesRootDir: deps.gamesRootDir } : {}),
  })

  const startJob = async <TInput, TPrepared>(
    kindDef: JobKindDefinition<TInput, TPrepared>,
    gameId: string,
    input: TInput
  ): Promise<UiJobStartResult> => {
    try {
      const job = await engine.start(kindDef, { kind: 'game', gameId }, input)
      return { jobId: job.id, job: job as JobRecord }
    } catch (err) {
      mapUiError(err)
    }
  }

  return router({
    // --- Queries ---

    list: gameProcedure
      .input(
        z.object({
          category: uiCategorySchema.optional(),
        })
      )
      .query(({ ctx, input }): UiAssetSummary[] => {
        return ctx.stores.ui.list(input.category ? { category: input.category } : undefined)
      }),

    get: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
        })
      )
      .query(({ ctx, input }): UiDetailResponse => {
        const asset = ctx.stores.ui.get(input.id)
        if (!asset) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `UI 资产 "${input.id}" 不存在。`,
          })
        }
        const downstreamReferences = findDownstream(buildScopeContext(ctx.gameId), {
          kind: 'ui',
          id: asset.id,
        })
        return {
          ...asset,
          downstreamReferences,
        }
      }),

    // --- CRUD & Non-AI $0 Mutations ---

    create: gameProcedure
      .input(
        z.object({
          id: z.string().trim().min(1).max(48).optional(),
          name: z.string().trim().min(1, '请输入 UI 组件名称。').max(120),
          category: uiCategorySchema.default('panel'),
          outputMode: uiOutputModeSchema.optional(),
          aspectRatio: uiAspectRatioSchema.optional(),
          prompt: z.string().max(2000).optional(),
          paletteNote: z.string().max(500).optional(),
          suiteRefAssetId: optionalUiIdSchema,
          sliceMargins: nineSliceMarginsPatchSchema.optional(),
          statePreset: uiStatePresetSchema.optional(),
          hudLayout: uiHudLayoutPatchSchema.nullable().optional(),
          initialUploadId: optionalUploadIdSchema,
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        try {
          if (input.outputMode === 'svg_layering' && !ctx.capabilities.allowUiSvgLayering) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message:
                ctx.stylePack.fusion.artRoute === 'pixel'
                  ? '像素画风不支持矢量分层 SVG，请使用「透明光栅 PNG」管线。'
                  : `当前项目风格「${ctx.stylePack.name}」未开放 UI 分层 SVG 能力。`,
            })
          }

          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          let pngBuffer: Buffer | undefined
          let svgText: string | undefined
          let filename: string | undefined
          let suggestedSliceMargins = undefined

          if (input.initialUploadId) {
            const uploaded = consumeUploadedBuffer(scope, input.initialUploadId, uploadOptions)
            if (uploaded.isSvg) {
              svgText = peelSvgEmbeddedBackdropPngs(uploaded.buffer.toString('utf8'))
            } else {
              pngBuffer = uploaded.buffer
              filename = `image${uploaded.ext}`
              if (uploaded.ext === '.png') {
                suggestedSliceMargins = estimateNineSliceMarginsFromPng(pngBuffer, input.category)
              }
            }
          }

          return ctx.stores.ui.create({
            id: input.id,
            name: input.name,
            category: input.category,
            outputMode: svgText ? 'svg_layering' : input.outputMode ?? 'png_rgba',
            aspectRatio: input.aspectRatio,
            prompt: input.prompt,
            paletteNote: input.paletteNote,
            stylePackId: ctx.stylePack.id,
            isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
            suiteRefAssetId: input.suiteRefAssetId,
            pngBuffer,
            svgText,
            filename,
            sliceMargins: input.sliceMargins,
            suggestedSliceMargins,
            statePreset: input.statePreset,
            hudLayout: input.hudLayout as UiHudLayoutParams | null | undefined,
            versionLabel: input.initialUploadId ? '上传初始 UI 图像' : undefined,
          })
        } catch (err) {
          mapUiError(err)
        }
      }),

    update: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
          name: z.string().trim().min(1, 'UI 组件名称不能为空。').max(120).optional(),
          category: uiCategorySchema.optional(),
          outputMode: uiOutputModeSchema.optional(),
          aspectRatio: uiAspectRatioSchema.optional(),
          prompt: z.string().max(2000).optional(),
          paletteNote: z.string().max(500).optional(),
          suiteRefAssetId: optionalUiIdSchema,
          sliceMargins: nineSliceMarginsPatchSchema.optional(),
          statePreset: uiStatePresetSchema.optional(),
          hudLayout: uiHudLayoutPatchSchema.nullable().optional(),
          hasPreviewed: z.boolean().optional(),
          hasExported: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        try {
          if (input.outputMode === 'svg_layering' && !ctx.capabilities.allowUiSvgLayering) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message:
                ctx.stylePack.fusion.artRoute === 'pixel'
                  ? '像素画风不支持矢量分层 SVG，请使用「透明光栅 PNG」管线。'
                  : `当前项目风格「${ctx.stylePack.name}」未开放 UI 分层 SVG 能力。`,
            })
          }
          return ctx.stores.ui.update(input.id, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.category !== undefined ? { category: input.category } : {}),
            ...(input.outputMode !== undefined ? { outputMode: input.outputMode } : {}),
            ...(input.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            ...(input.paletteNote !== undefined ? { paletteNote: input.paletteNote } : {}),
            ...(input.suiteRefAssetId !== undefined
              ? { suiteRefAssetId: input.suiteRefAssetId }
              : {}),
            ...(input.sliceMargins !== undefined ? { sliceMargins: input.sliceMargins } : {}),
            ...(input.statePreset !== undefined ? { statePreset: input.statePreset } : {}),
            ...(input.hudLayout !== undefined
              ? { hudLayout: input.hudLayout as UiHudLayoutParams | null }
              : {}),
            ...(input.hasPreviewed !== undefined ? { hasPreviewed: input.hasPreviewed } : {}),
            ...(input.hasExported !== undefined ? { hasExported: input.hasExported } : {}),
          })
        } catch (err) {
          mapUiError(err)
        }
      }),

    rename: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
          name: z.string().trim().min(1, 'UI 组件名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        try {
          return ctx.stores.ui.rename(input.id, input.name)
        } catch (err) {
          mapUiError(err)
        }
      }),

    delete: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
          force: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): UiDeleteResult => {
        const existing = ctx.stores.ui.get(input.id)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `UI 资产 "${input.id}" 不存在。`,
          })
        }
        const downstream = findDownstream(buildScopeContext(ctx.gameId), {
          kind: 'ui',
          id: existing.id,
        })
        if (downstream.length > 0 && !input.force) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: formatLineageProtectionError(downstream),
          })
        }
        ctx.stores.ui.deleteUiAsset(existing.id)
        return { ok: true, deletedId: existing.id }
      }),

    uploadAsset: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
          uploadId: uploadIdSchema,
          target: z.enum(['base', 'reference']).default('base'),
          label: z.string().trim().max(80).optional(),
          peelBackdrop: z.boolean().optional(),
          applySuggestedMargins: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): UiUploadAssetResult => {
        try {
          const existing = ctx.stores.ui.get(input.id)
          if (!existing) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: `UI 资产 "${input.id}" 不存在。`,
            })
          }
          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          const uploaded = consumeUploadedBuffer(scope, input.uploadId, uploadOptions)

          if (input.target === 'reference') {
            const savedRef = ctx.stores.ui.saveReferenceVersion(existing.id, {
              buffer: uploaded.buffer,
              filename: `reference${uploaded.ext}`,
              label: input.label || '上传 UI 参考图',
            })
            return { asset: savedRef.view, versionId: savedRef.version.id }
          }

          if (uploaded.isSvg) {
            const cleanedSvg = peelSvgEmbeddedBackdropPngs(uploaded.buffer.toString('utf8'))
            const saved = ctx.stores.ui.saveBaseVersion(existing.id, {
              svgText: cleanedSvg,
              outputMode: 'svg_layering',
              label: input.label || '本地上传自绘 SVG',
            })
            return { asset: saved.view, versionId: saved.version.id }
          }

          let finalBuf = uploaded.buffer
          if (input.peelBackdrop && uploaded.ext === '.png') {
            finalBuf = Buffer.from(
              peelOpaqueOuterBackdropPng(uploaded.buffer.toString('base64')),
              'base64'
            )
          }
          const suggestedSliceMargins =
            uploaded.ext === '.png'
              ? estimateNineSliceMarginsFromPng(finalBuf, existing.category)
              : undefined

          const saved = ctx.stores.ui.saveBaseVersion(existing.id, {
            pngBuffer: finalBuf,
            filename: `image${uploaded.ext}`,
            outputMode: 'png_rgba',
            suggestedSliceMargins,
            applySuggestedMargins: input.applySuggestedMargins ?? false,
            label: input.label || '本地上传自绘 UI 图',
          })
          return { asset: saved.view, versionId: saved.version.id }
        } catch (err) {
          mapUiError(err)
        }
      }),

    // --- Version Operations ---

    activateVersion: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
          versionId: versionIdSchema,
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        try {
          return ctx.stores.ui.activateVersion(input.id, input.versionId)
        } catch (err) {
          mapUiError(err)
        }
      }),

    starVersion: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
          versionId: versionIdSchema,
          starred: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        try {
          return ctx.stores.ui.starVersion(input.id, input.versionId, input.starred)
        } catch (err) {
          mapUiError(err)
        }
      }),

    deleteVersion: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
          versionId: versionIdSchema,
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        try {
          return ctx.stores.ui.deleteVersion(input.id, input.versionId)
        } catch (err) {
          mapUiError(err)
        }
      }),

    // --- HUD Theme Binding & Local Engine Sync Export ---

    updateHudBinding: gameProcedure
      .input(
        z.object({
          uiHudBinding: uiHudBindingSchema,
        })
      )
      .mutation(({ ctx, input }): { uiHudBinding: UiHudThemeBinding } => {
        try {
          const normalized: UiHudThemeBinding = {
            panelId: input.uiHudBinding.panelId ?? null,
            buttonId: input.uiHudBinding.buttonId ?? null,
            barFrameId: input.uiHudBinding.barFrameId ?? null,
            slotFrameId: input.uiHudBinding.slotFrameId ?? null,
          }
          persistHudBinding(ctx.game.id, normalized)
          return { uiHudBinding: normalized }
        } catch (err) {
          mapUiError(err)
        }
      }),

    syncExport: gameProcedure
      .input(
        z.object({
          id: optionalUiIdSchema,
          assetIds: z.array(uiIdSchema).max(128).optional(),
          targetDir: z.string().trim().min(1, '请先设置导出目标目录。').max(1024),
          createSubfolder: z.boolean().default(true),
          subfolderSlug: z.string().trim().max(64).optional(),
          files: z.array(syncExportFileSchema).min(1, '没有可同步导出的文件。'),
        })
      )
      .mutation(({ ctx, input }): SyncExportResult => {
        try {
          return ctx.stores.ui.syncExport(input.id ?? null, {
            targetDir: input.targetDir,
            createSubfolder: input.createSubfolder,
            subfolderSlug: input.subfolderSlug,
            files: input.files as SyncExportFilePayload[],
            assetIds: input.assetIds,
          })
        } catch (err) {
          mapUiError(err)
        }
      }),

    // --- Background AI Job Triggers (return `{ jobId, job }`) ---

    generate: gameProcedure
      .input(
        z.object({
          uiId: optionalUiIdSchema,
          name: z.string().trim().max(120).optional(),
          category: uiCategorySchema.optional(),
          outputMode: uiOutputModeSchema.optional(),
          aspectRatio: uiAspectRatioSchema.optional(),
          prompt: z.string().max(2000).optional(),
          paletteNote: z.string().max(500).optional(),
          suiteRefAssetId: optionalUiIdSchema,
          suiteRefVersionId: optionalVersionIdSchema,
          referenceUploadId: optionalUploadIdSchema,
          referenceVersionId: optionalVersionIdSchema,
          applySuggestedMargins: z.boolean().optional(),
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<UiJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.generate, ctx.gameId, jobInput)
      }),

    audit: gameProcedure
      .input(
        z.object({
          uiId: uiIdSchema,
          baseVersionId: optionalVersionIdSchema,
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<UiJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.audit, ctx.gameId, jobInput)
      }),
  })
}

export const uiRouter = createUiRouter()
