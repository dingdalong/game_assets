import fs from 'node:fs'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobScope } from '../../../shared/jobs.js'
import type {
  RelightMoodId,
  SceneAspectRatio,
  SceneAutoTileMode,
  SceneLayerRole,
  SceneReadabilityAudit,
} from '../../../shared/types.js'
import {
  findDownstreamLineage,
  type AssetScopeContext,
  type DownstreamLineageMatch,
} from '../../assets/registry.js'
import { getModelSettings } from '../../config.js'
import { jobEngine, type JobEngine } from '../../jobs/jobEngine.js'
import {
  sceneAutotileInputSchema,
  sceneDecomposeLayersInputSchema,
  sceneExtractObjectsInputSchema,
  sceneFixSeamInputSchema,
  sceneJobKinds,
  sceneMasterInputSchema,
  sceneRelightInputSchema,
  sceneResplitLayerInputSchema,
  sceneTileInputSchema,
  type SceneJobKinds,
} from '../../jobs/kinds/sceneJobs.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
import {
  idSchema,
  optionalUploadIdSchema,
  propCategorySchema,
  propRaritySchema,
  sceneAspectRatioSchema,
  sceneAutoTileModeSchema,
  uploadIdSchema,
} from '../../schemas/common.js'
import { toDataUrl } from '../../services/geminiClient.js'
import { evaluateSceneLayersAudit } from '../../services/sceneDirector.js'
import {
  applyOpticalAnchoringToSceneLayers,
  decodePngBuffer,
  measurePngAlphaStats,
  measureSeamlessTileScore,
} from '../../services/sceneLayerMetrics.js'
import { updateGameProject } from '../../storage/gameProjectStore.js'
import type { PropView } from '../../storage/propStore.js'
import {
  SCENE_MASTER_SLOT,
  SCENE_TILE_SLOT,
  sceneLayerSlot,
  sceneObjectSlot,
  type SceneLayerUpdateInput,
  type SceneRelightSettings,
  type SceneStore,
  type SceneSummary,
  type SceneView,
} from '../../storage/sceneStore.js'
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

const sceneIdSchema = idSchema('场景 ID')
const layerIdSchema = idSchema('图层 ID')
const objectIdSchema = idSchema('物件 ID')

const relightMoodSchema = z.enum(['off', 'golden', 'candle', 'moon'])
const sceneLayerRoleSchema = z.enum(['ground_base', 'background', 'midground', 'foreground', 'prop'])

const relightSettingsPatchSchema = z.object({
  moodId: relightMoodSchema.optional(),
  lanternOn: z.boolean().optional(),
  ambientIntensity: z.number().min(0).max(3).optional(),
  lightIntensity: z.number().min(0).max(3).optional(),
  parallaxStrength: z.number().min(0).max(3).optional(),
  walkableMinY: z.number().min(0).max(1).optional(),
  walkableMaxY: z.number().min(0).max(1).optional(),
})

const sceneLayerUpdateSchema = z.object({
  id: layerIdSchema,
  index: z.number().int().min(0).max(32).optional(),
  label: z.string().trim().max(48).optional(),
  role: sceneLayerRoleSchema.optional(),
  isOpaque: z.boolean().optional(),
  transparentRatio: z.number().min(0).max(1).optional(),
  parallaxSpeed: z.number().min(0).max(3).optional(),
  visible: z.boolean().optional(),
  inFrontOfCharacter: z.boolean().optional(),
  keepObjects: z.array(z.string().max(120)).max(24).optional(),
  removeObjects: z.array(z.string().max(120)).max(24).optional(),
  inpaintHint: z.string().max(300).optional(),
  semanticColorHex: z.string().max(16).optional(),
})

/**
 * Pure local `$0` recomposite + L-017 pixel overlap/alignment audit helper.
 * Optionally applies `$0` optical anchoring or Gemini 4 Vision readability audit.
 */
export async function runLocalSceneAuditRecompute(
  sceneStore: SceneStore,
  scene: SceneView,
  options?: {
    applyOpticalAnchoring?: boolean
    runVisionAudit?: boolean
  }
): Promise<{ scene: SceneView; audit: SceneReadabilityAudit | null }> {
  if (!scene.activeMasterVersionId || scene.layers.length === 0) {
    return { scene, audit: scene.lastAudit ?? null }
  }
  const masterRead = sceneStore.readActiveFileBuffer(scene.id, SCENE_MASTER_SLOT)
  if (!masterRead) {
    return { scene, audit: scene.lastAudit ?? null }
  }
  const masterDataUrl = toDataUrl(masterRead.buffer.toString('base64'), masterRead.mimeType)

  const loadedLayers: Array<{
    id: string
    index: number
    label: string
    role: SceneLayerRole
    isOpaque: boolean
    transparentRatio: number
    parallaxSpeed: number
    visible: boolean
    inFrontOfCharacter: boolean
    keepObjects?: string[]
    removeObjects?: string[]
    inpaintHint?: string
    semanticColorHex?: string
    pngBuffer: Buffer
    imageDataUrl: string
  }> = []

  for (const l of scene.layers) {
    const read = sceneStore.readActiveFileBuffer(scene.id, sceneLayerSlot(l.id))
    if (!read) continue
    loadedLayers.push({
      id: l.id,
      index: l.index,
      label: l.label,
      role: l.role,
      isOpaque: l.isOpaque,
      transparentRatio: l.transparentRatio,
      parallaxSpeed: l.parallaxSpeed,
      visible: l.visible,
      inFrontOfCharacter: l.inFrontOfCharacter,
      keepObjects: l.keepObjects,
      removeObjects: l.removeObjects,
      inpaintHint: l.inpaintHint,
      semanticColorHex: l.semanticColorHex,
      pngBuffer: read.buffer,
      imageDataUrl: toDataUrl(read.buffer.toString('base64'), read.mimeType),
    })
  }
  if (loadedLayers.length === 0) {
    return { scene, audit: scene.lastAudit ?? null }
  }

  let rawRecompositeDiffRatio: number | null | undefined
  let opticalAnchoringApplied = false
  if (options?.applyOpticalAnchoring) {
    const anchored = applyOpticalAnchoringToSceneLayers({
      masterPngBuffer: masterRead.buffer,
      layers: loadedLayers.map((l) => ({
        id: l.id,
        isOpaque: l.isOpaque,
        pngBuffer: l.pngBuffer,
      })),
    })
    rawRecompositeDiffRatio = anchored.rawRecompositeDiffRatio
    opticalAnchoringApplied = true
    for (const l of loadedLayers) {
      const buf = anchored.anchoredBuffers.get(l.id)
      if (buf) {
        l.pngBuffer = buf
        l.imageDataUrl = toDataUrl(buf.toString('base64'), 'image/png')
        sceneStore.saveLayerVersion(scene.id, {
          id: l.id,
          index: l.index,
          label: l.label,
          role: l.role,
          isOpaque: l.isOpaque,
          transparentRatio: l.transparentRatio,
          parallaxSpeed: l.parallaxSpeed,
          visible: l.visible,
          inFrontOfCharacter: l.inFrontOfCharacter,
          keepObjects: l.keepObjects,
          removeObjects: l.removeObjects,
          inpaintHint: l.inpaintHint,
          semanticColorHex: l.semanticColorHex,
          pngBuffer: buf,
          labelVersion: `光学锚定对齐「${l.label}」`,
        })
      }
    }
  }

  const qa = await evaluateSceneLayersAudit({
    masterSceneDataUrl: masterDataUrl,
    layers: loadedLayers.map((l) => ({
      id: l.id,
      label: l.label,
      role: l.role,
      isOpaque: l.isOpaque,
      imageDataUrl: l.imageDataUrl,
    })),
    settings: options?.runVisionAudit ? getModelSettings() : undefined,
    skipVisionAudit: !options?.runVisionAudit,
    rawRecompositeDiffRatio,
    opticalAnchoringApplied: opticalAnchoringApplied || undefined,
  })

  if (qa.recompositedPngBuffer) {
    const saved = sceneStore.saveRecomposite(scene.id, {
      recompositedPngBuffer: qa.recompositedPngBuffer,
      diffHeatmapPngBuffer: qa.diffHeatmapPngBuffer,
      audit: qa.audit,
      label: options?.applyOpticalAnchoring ? '光学锚定与本地重算审计' : '本地重算回叠审计',
    })
    return { scene: saved.view, audit: qa.audit }
  }

  const updated = sceneStore.update(scene.id, { lastAudit: qa.audit })
  return { scene: updated, audit: qa.audit }
}

export interface SceneDetailResponse extends SceneView {
  downstreamReferences: DownstreamLineageMatch[]
}

export interface SceneDeleteResult {
  ok: true
  deletedId: string
}

export interface SceneRecomputeAuditResult {
  scene: SceneView
  audit: SceneReadabilityAudit | null
}

export interface ScenePromoteObjectResult {
  prop: PropView
  scene: SceneView
}

export interface SceneUploadAssetResult {
  scene: SceneView
  versionId: string | null
  uploadId?: string
}

export interface SceneRouterDeps {
  engine?: JobEngine
  kinds?: SceneJobKinds
  uploadOptions?: UploadStorageOptions
  gamesRootDir?: string
  findDownstream?: typeof findDownstreamLineage
}

export function createSceneRouter(deps: SceneRouterDeps = {}) {
  const engine = deps.engine ?? jobEngine
  const kinds = deps.kinds ?? sceneJobKinds
  const uploadOptions = deps.uploadOptions
  const findDownstream = deps.findDownstream ?? findDownstreamLineage

  const buildScopeContext = (gameId: string): AssetScopeContext => ({
    scope: { kind: 'game', gameId },
    ...(deps.gamesRootDir ? { gamesRootDir: deps.gamesRootDir } : {}),
  })

  const resolveSceneDownstream = (
    ctx: GameTrpcContext,
    scene: SceneView
  ): DownstreamLineageMatch[] => {
    const matches = [...findDownstream(buildScopeContext(ctx.gameId), { kind: 'scene', id: scene.id })]
    const seenAssets = new Set(matches.map((m) => `${m.ref.kind}:${m.ref.id}`))
    // Also surface live promoted props recorded in `scene.lineage` as a fallback when
    // the prop registry entry is not registered in an isolated test scope.
    for (const link of scene.lineage || []) {
      if (link.ref.kind !== 'prop' || link.relation !== 'promoted_to_prop') continue
      const existingProp = ctx.stores.props.getView(link.ref.id)
      if (!existingProp) continue
      const assetKey = `prop:${existingProp.id}`
      if (seenAssets.has(assetKey)) continue
      seenAssets.add(assetKey)
      matches.push({
        ref: { kind: 'prop', id: existingProp.id, slot: 'base' },
        name: existingProp.name,
        relation: link.relation,
        ...(link.label ? { label: link.label } : {}),
      })
    }
    return matches
  }

  return router({
    list: gameProcedure.query(({ ctx }): SceneSummary[] => ctx.stores.scenes.list()),

    get: gameProcedure
      .input(z.object({ id: sceneIdSchema, recordLastOpened: z.boolean().optional() }))
      .query(({ ctx, input }): SceneDetailResponse => {
        let scene = ctx.stores.scenes.getView(input.id)
        if (!scene) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `场景 "${input.id}" 不存在。`,
          })
        }
        if (scene.activeTileVersionId && !scene.tileSeamMetrics) {
          const tileRead = ctx.stores.scenes.readActiveFileBuffer(scene.id, SCENE_TILE_SLOT)
          if (tileRead) {
            try {
              const metrics = measureSeamlessTileScore(tileRead.buffer)
              scene = ctx.stores.scenes.update(scene.id, { tileSeamMetrics: metrics })
            } catch {
              // Non-fatal metric compute skip
            }
          }
        }
        if (input.recordLastOpened !== false && ctx.game.lastOpenedSceneId !== scene.id) {
          updateGameProject(ctx.game.id, { lastOpenedSceneId: scene.id })
        }
        return {
          ...scene,
          downstreamReferences: resolveSceneDownstream(ctx, scene),
        }
      }),

    create: gameProcedure
      .input(
        z.object({
          id: z.string().trim().min(1).max(64).optional(),
          name: z.string().trim().min(1, '请输入场景名称。').max(120),
          aspectRatio: sceneAspectRatioSchema.optional(),
          sceneHeightHeroes: z.number().min(2).max(16).optional(),
          tileSpanUnits: z.number().min(1).max(32).optional(),
          masterPrompt: z.string().max(2000).optional(),
          tilePrompt: z.string().max(1500).optional(),
          relightMood: relightMoodSchema.optional(),
          relightSettings: relightSettingsPatchSchema.optional(),
          initialMasterUploadId: optionalUploadIdSchema,
        })
      )
      .mutation(({ ctx, input }): SceneView => {
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        let created = ctx.stores.scenes.create({
          id: input.id,
          name: input.name,
          stylePackId: ctx.stylePack.id,
          perspective: ctx.stylePack.techSpecs.perspective,
          aspectRatio: input.aspectRatio,
          sceneHeightHeroes: input.sceneHeightHeroes,
          tileSpanUnits: input.tileSpanUnits,
          masterPrompt: input.masterPrompt,
          tilePrompt: input.tilePrompt,
          relightMood: input.relightMood,
          relightSettings: input.relightSettings
            ? ({
                moodId: (input.relightSettings.moodId ??
                  input.relightMood ??
                  'off') as RelightMoodId,
                ...input.relightSettings,
              } as SceneRelightSettings)
            : undefined,
        })

        if (input.initialMasterUploadId) {
          const buf = consumeUploadedBuffer(scope, input.initialMasterUploadId, uploadOptions)
          created = ctx.stores.scenes.saveMasterVersion(created.id, {
            pngBuffer: buf,
            aspectRatio: created.aspectRatio,
            masterPrompt: created.masterPrompt,
            label: '上传初始定调图',
          }).view
        }

        updateGameProject(ctx.game.id, { lastOpenedSceneId: created.id })
        return created
      }),

    update: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          name: z.string().trim().min(1, '场景名称不能为空。').max(120).optional(),
          aspectRatio: sceneAspectRatioSchema.optional(),
          sceneHeightHeroes: z.number().min(2).max(16).optional(),
          tileSpanUnits: z.number().min(1).max(32).optional(),
          masterPrompt: z.string().max(2000).optional(),
          tilePrompt: z.string().max(1500).optional(),
          activeAutoTileMode: sceneAutoTileModeSchema.nullable().optional(),
          relightMood: relightMoodSchema.optional(),
          relightSettings: relightSettingsPatchSchema.nullable().optional(),
          hasPlaytested: z.boolean().optional(),
          layers: z.array(sceneLayerUpdateSchema).max(32).optional(),
          recomputeOnLayerOrderChange: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }): Promise<SceneView> => {
        const prev = ctx.stores.scenes.getView(input.id)
        if (!prev) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `场景 "${input.id}" 不存在。`,
          })
        }
        const {
          gameId: _gameId,
          id,
          recomputeOnLayerOrderChange,
          layers,
          ...rest
        } = input
        let updated = ctx.stores.scenes.update(id, {
          ...rest,
          ...(layers !== undefined ? { layers: layers as SceneLayerUpdateInput[] } : {}),
        })

        if (
          recomputeOnLayerOrderChange !== false &&
          Array.isArray(layers) &&
          prev.layers.map((l) => l.id).join(',') !== updated.layers.map((l) => l.id).join(',')
        ) {
          const recomputed = await runLocalSceneAuditRecompute(ctx.stores.scenes, updated)
          updated = recomputed.scene
        }
        return updated
      }),

    rename: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          name: z.string().trim().min(1, '场景名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): SceneView => ctx.stores.scenes.rename(input.id, input.name)),

    delete: gameProcedure
      .input(z.object({ id: sceneIdSchema, force: z.boolean().optional() }))
      .mutation(({ ctx, input }): SceneDeleteResult => {
        const existing = ctx.stores.scenes.getView(input.id)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `场景 "${input.id}" 不存在。`,
          })
        }
        const downstream = resolveSceneDownstream(ctx, existing)
        if (downstream.length > 0 && !input.force) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: formatLineageProtectionError('场景', downstream),
          })
        }
        ctx.stores.scenes.deleteScene(existing.id)
        if (ctx.game.lastOpenedSceneId === existing.id) {
          updateGameProject(ctx.game.id, { lastOpenedSceneId: null })
        }
        return { ok: true, deletedId: existing.id }
      }),

    recomputeAudit: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          applyOpticalAnchoring: z.boolean().optional(),
          runVisionAudit: z.boolean().optional(),
        })
      )
      .mutation(async ({ ctx, input }): Promise<SceneRecomputeAuditResult> => {
        const scene = ctx.stores.scenes.getView(input.id)
        if (!scene) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `场景 "${input.id}" 不存在。`,
          })
        }
        return await runLocalSceneAuditRecompute(ctx.stores.scenes, scene, {
          applyOpticalAnchoring: Boolean(input.applyOpticalAnchoring),
          runVisionAudit: Boolean(input.runVisionAudit),
        })
      }),

    promoteObjectToProp: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          objectId: objectIdSchema,
          name: z.string().trim().min(1).max(120).optional(),
          category: propCategorySchema.optional(),
          rarityHint: propRaritySchema.optional(),
          worldHeightRatio: z.number().min(0.15).max(3.5).optional(),
        })
      )
      .mutation(({ ctx, input }): ScenePromoteObjectResult => {
        const scene = ctx.stores.scenes.getView(input.id)
        if (!scene) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `场景 "${input.id}" 不存在。`,
          })
        }
        const target = scene.extractedObjects.find((o) => o.id === input.objectId)
        if (!target) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `场景提取物件 "${input.objectId}" 不存在。`,
          })
        }
        const imageRead = ctx.stores.scenes.readActiveFileBuffer(
          scene.id,
          sceneObjectSlot(target.id),
          'image'
        )
        if (!imageRead) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '场景物件图片文件缺失，无法升格为道具。',
          })
        }

        const propName = input.name?.trim() || target.name
        const objectSlot = sceneObjectSlot(target.id)
        const prop = ctx.stores.props.create({
          name: propName,
          category: input.category ?? 'world_prop',
          framing: 'transparent_emblem',
          rarityHint: input.rarityHint ?? 'none',
          worldHeightRatio: input.worldHeightRatio,
          prompt: target.prompt || `从场景「${scene.name}」提取的世界摆件`,
          paletteNote: `升格自场景「${scene.name}」(${scene.id})`,
          stylePackId: ctx.stylePack.id,
          perspective: ctx.stylePack.techSpecs.perspective,
          isPixelStyle: ctx.stylePack.fusion.artRoute === 'pixel',
          pngBuffer: imageRead.buffer,
          imageLabel: `升格自场景「${scene.name}」物件「${target.name}」`,
          lineage: [
            {
              ref: { kind: 'scene', id: scene.id, slot: objectSlot },
              relation: 'promoted_from',
              label: `升格自场景「${scene.name}」物件「${target.name}」`,
            },
          ],
        })

        const updatedScene = ctx.stores.scenes.markObjectPromotedToProp(scene.id, target.id, {
          propId: prop.id,
          propName: prop.name,
        })
        return { prop, scene: updatedScene }
      }),

    updateObject: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          objectId: objectIdSchema,
          name: z.string().trim().min(1).max(120).optional(),
          prompt: z.string().max(500).optional(),
          placementMode: z.enum(['centered', 'placed']).optional(),
        })
      )
      .mutation(({ ctx, input }): SceneView => {
        const { gameId: _gameId, id, objectId, ...patch } = input
        return ctx.stores.scenes.updateExtractedObject(id, objectId, patch)
      }),

    deleteObject: gameProcedure
      .input(z.object({ id: sceneIdSchema, objectId: objectIdSchema }))
      .mutation(({ ctx, input }): SceneView =>
        ctx.stores.scenes.deleteExtractedObject(input.id, input.objectId)
      ),

    uploadAsset: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          uploadId: uploadIdSchema,
          target: z.enum(['master', 'tile', 'autotile', 'layer', 'mask']),
          autoTileMode: sceneAutoTileModeSchema.optional(),
          layerId: layerIdSchema.optional(),
          label: z.string().trim().max(80).optional(),
          aspectRatio: sceneAspectRatioSchema.optional(),
          masterPrompt: z.string().max(2000).optional(),
          tilePrompt: z.string().max(1500).optional(),
        })
      )
      .mutation(({ ctx, input }): SceneUploadAssetResult => {
        const scope: JobScope = { kind: 'game', gameId: ctx.gameId }
        const existing = ctx.stores.scenes.getView(input.id)
        if (!existing) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `场景 "${input.id}" 不存在。`,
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
          return { scene: existing, versionId: null, uploadId: input.uploadId }
        }

        const buffer = consumeUploadedBuffer(scope, input.uploadId, uploadOptions)

        if (input.target === 'master') {
          const saved = ctx.stores.scenes.saveMasterVersion(existing.id, {
            pngBuffer: buffer,
            aspectRatio: (input.aspectRatio ?? existing.aspectRatio) as SceneAspectRatio,
            masterPrompt: input.masterPrompt ?? existing.masterPrompt,
            label: input.label || '本地上传场景定调图',
          })
          return { scene: saved.view, versionId: saved.version.id }
        }

        if (input.target === 'tile') {
          let tileSeamMetrics = existing.tileSeamMetrics ?? null
          try {
            tileSeamMetrics = measureSeamlessTileScore(buffer)
          } catch {
            // Non-fatal if non-PNG format
          }
          const saved = ctx.stores.scenes.saveTileVersion(existing.id, {
            pngBuffer: buffer,
            tilePrompt: input.tilePrompt ?? existing.tilePrompt,
            tileSeamMetrics,
            label: input.label || '本地上传无缝地砖',
          })
          return { scene: saved.view, versionId: saved.version.id }
        }

        if (input.target === 'autotile') {
          const mode: SceneAutoTileMode = input.autoTileMode ?? 'island_3x3'
          const saved = ctx.stores.scenes.saveAutoTileVersion(existing.id, {
            mode,
            prompt: input.tilePrompt ?? existing.tilePrompt ?? '本地上传自动砖',
            cols: 3,
            rows: mode === 'platform_3tile' ? 1 : 3,
            pngBuffer: buffer,
            label: input.label || '本地上传自动砖',
          })
          return { scene: saved.view, versionId: saved.version.id }
        }

        if (!input.layerId) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: '上传替换单层图像时必须指定 layerId。',
          })
        }
        const prevLayer = existing.layers.find((l) => l.id === input.layerId)
        let transparentRatio = prevLayer?.transparentRatio ?? 0.5
        try {
          transparentRatio = measurePngAlphaStats(decodePngBuffer(buffer)).transparentRatio
        } catch {
          // Keep fallback ratio
        }
        const saved = ctx.stores.scenes.saveLayerVersion(existing.id, {
          id: input.layerId,
          index: prevLayer?.index ?? existing.layers.length,
          label: prevLayer?.label ?? input.layerId,
          role: prevLayer?.role ?? 'midground',
          isOpaque: prevLayer?.isOpaque ?? false,
          transparentRatio,
          parallaxSpeed: prevLayer?.parallaxSpeed ?? 1,
          inFrontOfCharacter: prevLayer?.inFrontOfCharacter ?? false,
          pngBuffer: buffer,
          labelVersion: input.label || `本地上传替换「${prevLayer?.label ?? input.layerId}」`,
        })
        return { scene: saved.view, versionId: saved.version.id }
      }),

    ...createGameVersionProcedures({
      idSchema: sceneIdSchema,
      getStore: (ctx) => ctx.stores.scenes,
    }),

    syncExport: createGameSyncExportProcedure({
      extraFields: { id: sceneIdSchema },
      uploadOptions,
      execute: ({ ctx, input, resolvedFiles }) =>
        ctx.stores.scenes.syncExport(input.id, {
          targetDir: input.targetDir,
          createSubfolder: input.createSubfolder,
          subfolderSlug: input.subfolderSlug,
          files: resolvedFiles,
        }),
    }),

    generateMaster: createGameJobProcedure(engine, kinds.master, sceneMasterInputSchema),
    generateTile: createGameJobProcedure(engine, kinds.tile, sceneTileInputSchema),
    fixSeam: createGameJobProcedure(engine, kinds.fixSeam, sceneFixSeamInputSchema),
    generateAutotile: createGameJobProcedure(engine, kinds.autotile, sceneAutotileInputSchema),
    decomposeLayers: createGameJobProcedure(engine, kinds.decomposeLayers, sceneDecomposeLayersInputSchema),
    resplitLayer: createGameJobProcedure(engine, kinds.resplitLayer, sceneResplitLayerInputSchema),
    relight: createGameJobProcedure(engine, kinds.relight, sceneRelightInputSchema),
    extractObjects: createGameJobProcedure(engine, kinds.extractObjects, sceneExtractObjectsInputSchema),
  })
}

export const sceneRouter = createSceneRouter()
