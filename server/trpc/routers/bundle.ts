/**
 * Registry-driven Global Bundle Hub tRPC router (`trpc.bundle.*`).
 * Exposes unified cross-workshop manifest, asset management, LUT grading,
 * local engine sync export, and background upscale/audit jobs.
 */

import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import {
  DEFAULT_COLOR_GRADE_CONFIG,
  type AssetRef,
  type BundleManifest,
  type ColorGradeConfig,
  type PaperDollRigConfig,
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
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import {
  bundleAuditInputSchema,
  bundleJobKinds,
  bundleUpscaleInputSchema,
  type BundleJobKinds,
} from '../../jobs/kinds/bundleJobs.js'
import type { UploadStorageOptions } from '../../routes/uploadRoutes.js'
import { assetRefSchema } from '../../schemas/common.js'
import { updateGameProject } from '../../storage/gameProjectStore.js'
import { syncFilesToDisk } from '../../storage/syncExport.js'
import {
  createGameJobProcedure,
  createGameSyncExportProcedure,
} from '../procedureFactories.js'
import { isPlainObject } from '../routerHelpers.js'
import { gameProcedure, router } from '../trpc.js'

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

  return router({
    manifest: gameProcedure.query(({ ctx }): BundleManifest => {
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
    }),

    renameAsset: gameProcedure
      .input(
        z.object({
          ref: assetRefSchema,
          name: z.string().trim().min(1, '新名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): BundleRenameResult => {
        const result = renameAsset(buildAssetScope(ctx.gameId), input.ref, input.name)
        return { ok: true, ref: result.ref, name: result.name }
      }),

    deleteAsset: gameProcedure
      .input(z.object({ ref: assetRefSchema, force: z.boolean().optional() }))
      .mutation(({ ctx, input }): RemoveAssetResult => {
        return removeAsset(buildAssetScope(ctx.gameId), input.ref, { force: input.force })
      }),

    restorePreviousVersion: gameProcedure
      .input(z.object({ ref: assetRefSchema }))
      .mutation(({ ctx, input }): RestorePreviousVersionResult => {
        return restorePreviousVersion(buildAssetScope(ctx.gameId), input.ref)
      }),

    cleanupOrphans: gameProcedure.mutation(({ ctx }): BundleCleanupOrphansResult => {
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
    }),

    updateColorGrade: gameProcedure
      .input(z.object({ colorGrade: colorGradeConfigSchema }))
      .mutation(({ ctx, input }): { colorGrade: ColorGradeConfig } => {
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
        return { colorGrade: updated.colorGrade ?? normalized }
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
        const updated = updateGame(ctx.gameId, { paperDollRig: input.paperDollRig })
        return { paperDollRig: updated.paperDollRig ?? input.paperDollRig }
      }),

    syncExport: createGameSyncExportProcedure({
      extraFields: {
        targetDir: z.string().trim().min(1, '请先设置本地游戏工程导出目录。').max(1024),
      },
      uploadOptions,
      execute: ({ ctx, input, resolvedFiles }) => {
        const assetScope = buildAssetScope(ctx.gameId)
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
      },
    }),

    startUpscale: createGameJobProcedure(engine, kinds.upscale, bundleUpscaleInputSchema),
    startAudit: createGameJobProcedure(engine, kinds.audit, bundleAuditInputSchema),
  })
}

export const bundleRouter = createBundleRouter()
export type BundleRouter = ReturnType<typeof createBundleRouter>
