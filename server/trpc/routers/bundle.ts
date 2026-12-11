/**
 * Registry-driven Global Bundle Hub tRPC router (`trpc.bundle.*`).
 * Exposes unified cross-workshop manifest, asset management, LUT grading,
 * local engine sync export, and background upscale/audit jobs.
 */

import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import {
  DEFAULT_COLOR_GRADE_CONFIG,
  type AssetRef,
  type BundleManifest,
  type ColorGradeConfig,
  type PaperDollRigConfig,
  type SyncExportResult,
} from '../../../shared/types.js'
import {
  cleanupOrphanCharacters,
  createGameAssetScope,
  listManifest,
  readBundleExportMeta,
  removeAsset,
  renameAsset,
  restorePreviousVersion,
  writeBundleExportMeta,
  type AssetScopeContext,
  type RemoveAssetResult,
  type RestorePreviousVersionResult,
} from '../../assets/registry.js'
import {
  jobEngine,
  type JobEngine,
  type JobKindDefinition,
} from '../../jobs/jobEngine.js'
import { bundleJobKinds, type BundleJobKinds } from '../../jobs/kinds/bundleJobs.js'
import type { UploadStorageOptions } from '../../routes/uploadRoutes.js'
import { updateGameProject } from '../../storage/gameProjectStore.js'
import { syncFilesToDisk } from '../../storage/syncExport.js'
import {
  isPlainObject,
  mapRouterError as mapBundleError,
  resolveSyncExportFiles,
  syncExportFileSchema,
} from '../routerHelpers.js'
import { gameProcedure, router } from '../trpc.js'

const bundleWorkshopKindSchema = z.enum(['character', 'modular', 'scene', 'prop', 'ui'])
const assetRefSchema = z.object({
  kind: bundleWorkshopKindSchema,
  id: z.string().trim().min(1, '缺少资产 ID。').max(64),
  slot: z.string().trim().min(1).max(96).optional(),
})
const upscaleTargetSchema = z.enum(['2K', '4K', '8K', 'pixel_2x', 'pixel_4x'])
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

const colorGradeConfigSchema = z.object({
  enabled: z.boolean(),
  presetId: z.enum([
    'neutral',
    'jrpg_sunlit',
    'hd2d_filmic',
    'dungeon_steel',
    'ghibli_mist',
    'retro_vivid',
    'custom',
  ]),
  temperature: z.number().min(-100).max(100),
  tint: z.number().min(-100).max(100),
  saturation: z.number().min(-100).max(100),
  contrast: z.number().min(-100).max(100),
  exposure: z.number().min(-50).max(50),
  shadowTintHex: z.string().trim().min(4).max(16),
  shadowTintStrength: z.number().min(0).max(100),
  highlightTintHex: z.string().trim().min(4).max(16),
  highlightTintStrength: z.number().min(0).max(100),
  sceneRecession: z.number().min(0).max(100),
  vignette: z.number().min(0).max(100),
})

export interface BundleJobStartResult {
  jobId: string
  job: JobRecord
}

export interface BundleRenameResult {
  ok: true
  ref: AssetRef & { slot: string }
  name: string
}

export interface BundleCleanupOrphansResult {
  ok: true
  deletedCount: number
  deletedIds: string[]
  message: string
}

export interface BundleRouterDeps {
  engine?: JobEngine
  kinds?: BundleJobKinds
  gamesRootDir?: string
  uploadOptions?: UploadStorageOptions
  updateGame?: typeof updateGameProject
}

export function createBundleRouter(deps: BundleRouterDeps = {}) {
  const engine = deps.engine ?? jobEngine
  const kinds = deps.kinds ?? bundleJobKinds
  const uploadOptions = deps.uploadOptions
  const updateGame = deps.updateGame ?? updateGameProject

  const buildAssetScope = (gameId: string): AssetScopeContext =>
    createGameAssetScope(gameId, deps.gamesRootDir)

  const startJob = async <TInput, TPrepared>(
    kindDef: JobKindDefinition<TInput, TPrepared>,
    gameId: string,
    input: TInput
  ): Promise<BundleJobStartResult> => {
    try {
      const job = await engine.start(kindDef, { kind: 'game', gameId }, input)
      return { jobId: job.id, job: job as JobRecord }
    } catch (err) {
      mapBundleError(err)
    }
  }

  return router({
    manifest: gameProcedure.query(({ ctx }): BundleManifest => {
      try {
        const assetScope = buildAssetScope(ctx.gameId)
        const { items, orphanCharacters, counts } = listManifest(assetScope)
        const colorGrade: ColorGradeConfig = ctx.game.colorGrade
          ? { ...DEFAULT_COLOR_GRADE_CONFIG, ...ctx.game.colorGrade }
          : { ...DEFAULT_COLOR_GRADE_CONFIG }
        const exportMeta = readBundleExportMeta(assetScope)

        return {
          gameId: ctx.game.id,
          gameName: ctx.game.name,
          stylePackId: ctx.stylePack.id,
          stylePackName: ctx.stylePack.name,
          isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
          upscaleMode: ctx.capabilities.upscaleMode,
          items,
          orphanCharacters,
          counts,
          colorGrade,
          paperDollRig: ctx.game.paperDollRig ?? null,
          uiHudBinding: ctx.game.uiHudBinding ?? null,
          lastBundleAudit: ctx.game.lastBundleAudit ?? null,
          progress: {
            hasAudit: Boolean(ctx.game.lastBundleAudit),
            hasGrade: Boolean(colorGrade.enabled || colorGrade.presetId !== 'neutral'),
            hasExported: Boolean(exportMeta?.lastSyncedAt),
          },
        }
      } catch (err) {
        mapBundleError(err)
      }
    }),

    renameAsset: gameProcedure
      .input(
        z.object({
          ref: assetRefSchema,
          name: z.string().trim().min(1, '新名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): BundleRenameResult => {
        try {
          const result = renameAsset(buildAssetScope(ctx.gameId), input.ref, input.name)
          return {
            ok: true,
            ref: result.ref,
            name: result.name,
          }
        } catch (err) {
          mapBundleError(err)
        }
      }),

    deleteAsset: gameProcedure
      .input(
        z.object({
          ref: assetRefSchema,
          force: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): RemoveAssetResult => {
        try {
          return removeAsset(buildAssetScope(ctx.gameId), input.ref, { force: input.force })
        } catch (err) {
          mapBundleError(err)
        }
      }),

    restorePreviousVersion: gameProcedure
      .input(
        z.object({
          ref: assetRefSchema,
        })
      )
      .mutation(({ ctx, input }): RestorePreviousVersionResult => {
        try {
          return restorePreviousVersion(buildAssetScope(ctx.gameId), input.ref)
        } catch (err) {
          mapBundleError(err)
        }
      }),

    cleanupOrphans: gameProcedure.mutation(({ ctx }): BundleCleanupOrphansResult => {
      try {
        const result = cleanupOrphanCharacters(buildAssetScope(ctx.gameId))
        return {
          ok: true,
          deletedCount: result.deletedCount,
          deletedIds: result.deletedIds,
          message:
            result.deletedCount > 0
              ? `已清理 ${result.deletedCount} 个无定妆空壳角色草稿。`
              : '当前没有需要清理的空壳角色草稿。',
        }
      } catch (err) {
        mapBundleError(err)
      }
    }),

    updateColorGrade: gameProcedure
      .input(
        z.object({
          colorGrade: colorGradeConfigSchema,
        })
      )
      .mutation(({ ctx, input }): { colorGrade: ColorGradeConfig } => {
        try {
          if (!ctx.capabilities.allowGlobalLut && input.colorGrade.enabled) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: `当前项目风格「${ctx.stylePack.name}」未开放全局 LUT 调色能力，请先在风格实验室中开启。`,
            })
          }
          const normalized: ColorGradeConfig = {
            ...DEFAULT_COLOR_GRADE_CONFIG,
            ...input.colorGrade,
          }
          const updated = updateGame(ctx.gameId, { colorGrade: normalized })
          return {
            colorGrade: updated.colorGrade ?? normalized,
          }
        } catch (err) {
          mapBundleError(err)
        }
      }),

    updatePaperDollRig: gameProcedure
      .input(
        z.object({
          paperDollRig: z.custom<PaperDollRigConfig>(
            (v) => isPlainObject(v),
            'paperDollRig 必须是合法的对象配置。'
          ),
        })
      )
      .mutation(({ ctx, input }): { paperDollRig: PaperDollRigConfig } => {
        try {
          const updated = updateGame(ctx.gameId, { paperDollRig: input.paperDollRig })
          return {
            paperDollRig: updated.paperDollRig ?? input.paperDollRig,
          }
        } catch (err) {
          mapBundleError(err)
        }
      }),

    syncExport: gameProcedure
      .input(
        z.object({
          targetDir: z.string().trim().min(1, '请先设置本地游戏工程导出目录。').max(1024),
          createSubfolder: z.boolean().default(true),
          subfolderSlug: z.string().trim().max(64).optional(),
          files: z.array(syncExportFileSchema).min(1, '没有可同步导出的文件。'),
        })
      )
      .mutation(({ ctx, input }): SyncExportResult => {
        try {
          const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
          const assetScope = buildAssetScope(ctx.gameId)
          const resolvedFiles = resolveSyncExportFiles(scope, input.files, uploadOptions)
          return syncFilesToDisk({
            targetDir: input.targetDir,
            createSubfolder: input.createSubfolder,
            subfolderSlug: input.subfolderSlug || ctx.game.name || ctx.gameId,
            files: resolvedFiles,
            onSynced: ({ outputDir, syncedAt }) => {
              writeBundleExportMeta(assetScope, {
                lastSyncedAt: syncedAt,
                lastSyncedDir: outputDir,
              })
            },
          })
        } catch (err) {
          mapBundleError(err)
        }
      }),

    startUpscale: gameProcedure
      .input(
        z.object({
          ref: assetRefSchema,
          targetResolution: upscaleTargetSchema,
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<BundleJobStartResult> => {
        return startJob(kinds.upscale, ctx.gameId, {
          ref: input.ref,
          targetResolution: input.targetResolution,
          models: input.models,
        })
      }),

    startAudit: gameProcedure
      .input(
        z.object({
          sheetUploadId: z.string().trim().min(1).max(128).nullable().optional(),
          sampleRefs: z.array(assetRefSchema).max(15).optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<BundleJobStartResult> => {
        return startJob(kinds.audit, ctx.gameId, {
          sheetUploadId: input.sheetUploadId,
          sampleRefs: input.sampleRefs,
          models: input.models,
        })
      }),
  })
}

export const bundleRouter = createBundleRouter()
export type BundleRouter = ReturnType<typeof createBundleRouter>
