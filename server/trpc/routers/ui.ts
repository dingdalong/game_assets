import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import type { UiHudThemeBinding } from '../../../shared/types.js'
import {
  findDownstreamLineage,
  type AssetScopeContext,
  type DownstreamLineageMatch,
} from '../../assets/registry.js'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import {
  uiAuditInputSchema,
  uiGenerateInputSchema,
  uiJobKinds,
  type UiJobKinds,
} from '../../jobs/kinds/uiJobs.js'
import type { UploadStorageOptions } from '../../storage/fsUtils.js'
import {
  idSchema,
  optionalIdSchema,
  optionalUploadIdSchema,
  uiAspectRatioSchema,
  uiCategorySchema,
  uiOutputModeSchema,
  uploadIdSchema,
} from '../../schemas/common.js'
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
import {
  createGameJobProcedure,
  createGameSyncExportProcedure,
  createGameVersionProcedures,
} from '../procedureFactories.js'
import {
  consumeUploadedFile as consumeUploadedBuffer,
  formatLineageProtectionError,
} from '../routerHelpers.js'
import { gameProcedure, router } from '../trpc.js'

const uiIdSchema = idSchema('UI 资产 ID')
const uiStatePresetSchema = z.enum(['normal', 'hover', 'pressed', 'disabled'])
const uiHudAnchorSchema = z.enum([
  'top_left',
  'top_right',
  'bottom_left',
  'bottom_right',
  'center',
  'bottom_center',
])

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

  return router({
    list: gameProcedure
      .input(z.object({ category: uiCategorySchema.optional() }))
      .query(({ ctx, input }): UiAssetSummary[] => {
        return ctx.stores.ui.list(input.category ? { category: input.category } : undefined)
      }),

    get: gameProcedure
      .input(z.object({ id: uiIdSchema }))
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
        return { ...asset, downstreamReferences }
      }),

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
          suiteRefAssetId: optionalIdSchema,
          sliceMargins: nineSliceMarginsPatchSchema.optional(),
          statePreset: uiStatePresetSchema.optional(),
          hudLayout: uiHudLayoutPatchSchema.nullable().optional(),
          initialUploadId: optionalUploadIdSchema,
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        if (input.outputMode === 'svg_layering' && !ctx.capabilities.allowUiSvgLayering) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message:
              ctx.stylePack.techSpecs.artRoute === 'pixel'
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
            filename = `image${uploaded.extension}`
            if (uploaded.extension === '.png') {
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
          isPixelStyle: ctx.stylePack.techSpecs.artRoute === 'pixel',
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
          suiteRefAssetId: optionalIdSchema,
          sliceMargins: nineSliceMarginsPatchSchema.optional(),
          statePreset: uiStatePresetSchema.optional(),
          hudLayout: uiHudLayoutPatchSchema.nullable().optional(),
          hasPreviewed: z.boolean().optional(),
          hasExported: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        if (input.outputMode === 'svg_layering' && !ctx.capabilities.allowUiSvgLayering) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message:
              ctx.stylePack.techSpecs.artRoute === 'pixel'
                ? '像素画风不支持矢量分层 SVG，请使用「透明光栅 PNG」管线。'
                : `当前项目风格「${ctx.stylePack.name}」未开放 UI 分层 SVG 能力。`,
          })
        }
        const { gameId: _gameId, id, hudLayout, ...rest } = input
        return ctx.stores.ui.update(id, {
          ...rest,
          ...(hudLayout !== undefined ? { hudLayout: hudLayout as UiHudLayoutParams | null } : {}),
        })
      }),

    rename: gameProcedure
      .input(
        z.object({
          id: uiIdSchema,
          name: z.string().trim().min(1, 'UI 组件名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): UiAssetView => {
        return ctx.stores.ui.rename(input.id, input.name)
      }),

    delete: gameProcedure
      .input(z.object({ id: uiIdSchema, force: z.boolean().optional() }))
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
            message: formatLineageProtectionError(' UI 组件', downstream),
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
            filename: `reference${uploaded.extension}`,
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
        if (input.peelBackdrop && uploaded.extension === '.png') {
          finalBuf = Buffer.from(
            peelOpaqueOuterBackdropPng(uploaded.buffer.toString('base64')),
            'base64'
          )
        }
        const suggestedSliceMargins =
          uploaded.extension === '.png'
            ? estimateNineSliceMarginsFromPng(finalBuf, existing.category)
            : undefined

        const saved = ctx.stores.ui.saveBaseVersion(existing.id, {
          pngBuffer: finalBuf,
          filename: `image${uploaded.extension}`,
          outputMode: 'png_rgba',
          suggestedSliceMargins,
          applySuggestedMargins: input.applySuggestedMargins ?? false,
          label: input.label || '本地上传自绘 UI 图',
        })
        return { asset: saved.view, versionId: saved.version.id }
      }),

    ...createGameVersionProcedures({
      idSchema: uiIdSchema,
      getStore: (ctx) => ctx.stores.ui,
    }),

    updateHudBinding: gameProcedure
      .input(z.object({ uiHudBinding: uiHudBindingSchema }))
      .mutation(({ ctx, input }): { uiHudBinding: UiHudThemeBinding } => {
        const normalized: UiHudThemeBinding = {
          panelId: input.uiHudBinding.panelId ?? null,
          buttonId: input.uiHudBinding.buttonId ?? null,
          barFrameId: input.uiHudBinding.barFrameId ?? null,
          slotFrameId: input.uiHudBinding.slotFrameId ?? null,
        }
        persistHudBinding(ctx.game.id, normalized)
        return { uiHudBinding: normalized }
      }),

    syncExport: createGameSyncExportProcedure({
      extraFields: {
        id: optionalIdSchema,
        assetIds: z.array(uiIdSchema).max(128).optional(),
      },
      uploadOptions,
      execute: ({ ctx, input, resolvedFiles }) =>
        ctx.stores.ui.syncExport(input.id ?? null, {
          targetDir: input.targetDir,
          createSubfolder: input.createSubfolder,
          subfolderSlug: input.subfolderSlug,
          files: resolvedFiles,
          assetIds: input.assetIds,
        }),
    }),

    generate: createGameJobProcedure(engine, kinds.generate, uiGenerateInputSchema),
    audit: createGameJobProcedure(engine, kinds.audit, uiAuditInputSchema),
  })
}

export const uiRouter = createUiRouter()
