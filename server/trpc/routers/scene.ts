import fs from 'node:fs'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import type { JobRecord, JobScope } from '../../../shared/jobs.js'
import { StepNotReadyError } from '../../../shared/pipelines.js'
import type {
  RelightMoodId,
  SceneAspectRatio,
  SceneAutoTileMode,
  SceneLayerRole,
  SceneReadabilityAudit,
  SyncExportFilePayload,
  SyncExportResult,
} from '../../../shared/types.js'
import {
  findDownstreamLineage,
  type AssetScopeContext,
  type DownstreamLineageMatch,
} from '../../assets/registry.js'
import { getModelSettings } from '../../config.js'
import {
  jobEngine,
  JobLockConflictError,
  type JobEngine,
  type JobKindDefinition,
} from '../../jobs/jobEngine.js'
import { sceneJobKinds, type SceneJobKinds } from '../../jobs/kinds/sceneJobs.js'
import { resolveUploadFilePath, type UploadStorageOptions } from '../../routes/uploadRoutes.js'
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
import { gameProcedure, router, type GameTrpcContext } from '../trpc.js'

const sceneIdSchema = z.string().trim().min(1, '缺少场景 ID。').max(64)
const layerIdSchema = z.string().trim().min(1, '缺少图层 ID。').max(64)
const objectIdSchema = z.string().trim().min(1, '缺少物件 ID。').max(64)
const versionIdSchema = z.string().trim().min(1, '缺少版本 ID。').max(128)
const uploadIdSchema = z.string().trim().min(1, '缺少上传文件 ID。').max(128)
const optionalUploadIdSchema = z.string().trim().min(1).max(128).nullable().optional()
const optionalVersionIdSchema = z.string().trim().min(1).max(128).nullable().optional()

const sceneAspectRatioSchema = z.enum(['16:9', '1:1'])
const sceneAutoTileModeSchema = z.enum(['island_3x3', 'platform_3tile'])
const tileRollAxisSchema = z.enum(['both', 'x', 'y'])
const imageSizeSchema = z.enum(['1K', '2K', '4K'])
const relightMoodSchema = z.enum(['off', 'golden', 'candle', 'moon'])
const relightJobMoodSchema = z.enum(['pbr', 'off', 'golden', 'candle', 'moon'])
const sceneLayerRoleSchema = z.enum(['ground_base', 'background', 'midground', 'foreground', 'prop'])
const propCategorySchema = z.enum(['world_prop', 'inventory_icon', 'skill_icon', 'vfx_sheet'])
const propRaritySchema = z.enum(['none', 'common', 'rare', 'epic', 'legendary'])

const modelSettingsOverrideSchema = z
  .object({
    textModel: z.string().min(1).optional(),
    imageModel: z.string().min(1).optional(),
    videoModel: z.string().min(1).optional(),
    imageSize: imageSizeSchema.optional(),
    batchImageSize: imageSizeSchema.optional(),
  })
  .optional()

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

const syncExportFileSchema = z.object({
  relativePath: z.string().trim().min(1).max(256),
  encoding: z.enum(['base64', 'utf8']),
  content: z.string(),
})

function mapSceneError(err: unknown): never {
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
    message.includes('未开放') ||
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
  return `删除保护：该场景正被下游资产 ${names}${suffix} 引用，无法直接删除；请先移除相关引用，或确认强制删除。`
}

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

export interface SceneJobStartResult {
  jobId: string
  job: JobRecord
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

  const startJob = async <TInput, TPrepared>(
    kindDef: JobKindDefinition<TInput, TPrepared>,
    gameId: string,
    input: TInput
  ): Promise<SceneJobStartResult> => {
    try {
      const job = await engine.start(kindDef, { kind: 'game', gameId }, input)
      return { jobId: job.id, job: job as JobRecord }
    } catch (err) {
      mapSceneError(err)
    }
  }

  return router({
    // --- Queries ---

    list: gameProcedure.query(({ ctx }): SceneSummary[] => {
      return ctx.stores.scenes.list()
    }),

    get: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          recordLastOpened: z.boolean().optional(),
        })
      )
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
        const downstreamReferences = resolveSceneDownstream(ctx, scene)
        return {
          ...scene,
          downstreamReferences,
        }
      }),

    // --- CRUD & Non-AI $0 Mutations ---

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
        try {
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
        } catch (err) {
          mapSceneError(err)
        }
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
        try {
          const prev = ctx.stores.scenes.getView(input.id)
          if (!prev) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: `场景 "${input.id}" 不存在。`,
            })
          }
          let updated = ctx.stores.scenes.update(input.id, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
            ...(input.sceneHeightHeroes !== undefined
              ? { sceneHeightHeroes: input.sceneHeightHeroes }
              : {}),
            ...(input.tileSpanUnits !== undefined ? { tileSpanUnits: input.tileSpanUnits } : {}),
            ...(input.masterPrompt !== undefined ? { masterPrompt: input.masterPrompt } : {}),
            ...(input.tilePrompt !== undefined ? { tilePrompt: input.tilePrompt } : {}),
            ...(input.activeAutoTileMode !== undefined
              ? { activeAutoTileMode: input.activeAutoTileMode }
              : {}),
            ...(input.relightMood !== undefined ? { relightMood: input.relightMood } : {}),
            ...(input.relightSettings !== undefined
              ? { relightSettings: input.relightSettings }
              : {}),
            ...(input.hasPlaytested !== undefined ? { hasPlaytested: input.hasPlaytested } : {}),
            ...(input.layers !== undefined
              ? { layers: input.layers as SceneLayerUpdateInput[] }
              : {}),
          })

          if (
            input.recomputeOnLayerOrderChange !== false &&
            Array.isArray(input.layers) &&
            prev.layers.map((l) => l.id).join(',') !== updated.layers.map((l) => l.id).join(',')
          ) {
            const recomputed = await runLocalSceneAuditRecompute(ctx.stores.scenes, updated)
            updated = recomputed.scene
          }
          return updated
        } catch (err) {
          mapSceneError(err)
        }
      }),

    rename: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          name: z.string().trim().min(1, '场景名称不能为空。').max(120),
        })
      )
      .mutation(({ ctx, input }): SceneView => {
        try {
          return ctx.stores.scenes.rename(input.id, input.name)
        } catch (err) {
          mapSceneError(err)
        }
      }),

    delete: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          force: z.boolean().optional(),
        })
      )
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
            message: formatLineageProtectionError(downstream),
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
        try {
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
        } catch (err) {
          mapSceneError(err)
        }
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
        try {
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
        } catch (err) {
          mapSceneError(err)
        }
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
        try {
          return ctx.stores.scenes.updateExtractedObject(input.id, input.objectId, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
            ...(input.placementMode !== undefined ? { placementMode: input.placementMode } : {}),
          })
        } catch (err) {
          mapSceneError(err)
        }
      }),

    deleteObject: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          objectId: objectIdSchema,
        })
      )
      .mutation(({ ctx, input }): SceneView => {
        try {
          return ctx.stores.scenes.deleteExtractedObject(input.id, input.objectId)
        } catch (err) {
          mapSceneError(err)
        }
      }),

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
        try {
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

          // target === 'layer'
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
        } catch (err) {
          mapSceneError(err)
        }
      }),

    // --- Version Operations (including 1-click atomic historical `layers` batch restore) ---

    activateVersion: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          versionId: versionIdSchema,
        })
      )
      .mutation(({ ctx, input }): SceneView => {
        try {
          return ctx.stores.scenes.activateVersion(input.id, input.versionId)
        } catch (err) {
          mapSceneError(err)
        }
      }),

    starVersion: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          versionId: versionIdSchema,
          starred: z.boolean().optional(),
        })
      )
      .mutation(({ ctx, input }): SceneView => {
        try {
          return ctx.stores.scenes.starVersion(input.id, input.versionId, input.starred)
        } catch (err) {
          mapSceneError(err)
        }
      }),

    deleteVersion: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          versionId: versionIdSchema,
        })
      )
      .mutation(({ ctx, input }): SceneView => {
        try {
          return ctx.stores.scenes.deleteVersion(input.id, input.versionId)
        } catch (err) {
          mapSceneError(err)
        }
      }),

    syncExport: gameProcedure
      .input(
        z.object({
          id: sceneIdSchema,
          targetDir: z.string().trim().min(1, '请先设置导出目标目录。').max(1024),
          createSubfolder: z.boolean().default(true),
          subfolderSlug: z.string().trim().max(64).optional(),
          files: z.array(syncExportFileSchema).min(1, '没有可同步导出的文件。'),
        })
      )
      .mutation(({ ctx, input }): SyncExportResult => {
        try {
          return ctx.stores.scenes.syncExport(input.id, {
            targetDir: input.targetDir,
            createSubfolder: input.createSubfolder,
            subfolderSlug: input.subfolderSlug,
            files: input.files as SyncExportFilePayload[],
          })
        } catch (err) {
          mapSceneError(err)
        }
      }),

    // --- 8 Background AI Job Triggers (all return `{ jobId, job }`) ---

    generateMaster: gameProcedure
      .input(
        z.object({
          sceneId: sceneIdSchema,
          mode: z.enum(['generate', 'edit']).optional(),
          prompt: z.string().max(2000).optional(),
          editInstruction: z.string().max(1500).optional(),
          aspectRatio: sceneAspectRatioSchema.optional(),
          sceneHeightHeroes: z.number().min(2).max(16).optional(),
          referenceUploadId: optionalUploadIdSchema,
          maskUploadId: optionalUploadIdSchema,
          markupUploadId: optionalUploadIdSchema,
          baseVersionId: optionalVersionIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<SceneJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.master, ctx.gameId, jobInput)
      }),

    generateTile: gameProcedure
      .input(
        z.object({
          sceneId: sceneIdSchema,
          prompt: z.string().max(1500).optional(),
          matchMasterScene: z.boolean().optional(),
          masterVersionId: optionalVersionIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<SceneJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.tile, ctx.gameId, jobInput)
      }),

    fixSeam: gameProcedure
      .input(
        z.object({
          sceneId: sceneIdSchema,
          axis: tileRollAxisSchema.optional(),
          tileVersionId: optionalVersionIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<SceneJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.fixSeam, ctx.gameId, jobInput)
      }),

    generateAutotile: gameProcedure
      .input(
        z.object({
          sceneId: sceneIdSchema,
          mode: sceneAutoTileModeSchema.default('island_3x3'),
          prompt: z.string().max(1500).optional(),
          matchMasterScene: z.boolean().optional(),
          masterVersionId: optionalVersionIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<SceneJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.autotile, ctx.gameId, jobInput)
      }),

    decomposeLayers: gameProcedure
      .input(
        z.object({
          sceneId: sceneIdSchema,
          layerCount: z.union([z.literal('auto'), z.number().int().min(3).max(5)]).optional(),
          skipPartSeg: z.boolean().optional(),
          skipVisionAudit: z.boolean().optional(),
          masterVersionId: optionalVersionIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<SceneJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.decomposeLayers, ctx.gameId, jobInput)
      }),

    resplitLayer: gameProcedure
      .input(
        z.object({
          sceneId: sceneIdSchema,
          layerId: layerIdSchema,
          userInstruction: z.string().max(1000).optional(),
          applyOpticalAnchoring: z.boolean().optional(),
          runVisionAudit: z.boolean().optional(),
          masterVersionId: optionalVersionIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<SceneJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.resplitLayer, ctx.gameId, jobInput)
      }),

    relight: gameProcedure
      .input(
        z.object({
          sceneId: sceneIdSchema,
          layerIds: z.array(layerIdSchema).max(16).optional(),
          moodId: relightJobMoodSchema.optional(),
          includeMaster: z.boolean().optional(),
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<SceneJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.relight, ctx.gameId, jobInput)
      }),

    extractObjects: gameProcedure
      .input(
        z.object({
          sceneId: sceneIdSchema,
          mode: z.enum(['single', 'batch']).optional(),
          objectName: z.string().trim().max(120).optional(),
          objectHint: z.string().trim().max(500).optional(),
          objectNames: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
          markupUploadId: optionalUploadIdSchema,
          placementMode: z.enum(['centered', 'placed']).optional(),
          removeFromBackdrop: z.boolean().optional(),
          updateSceneMaster: z.boolean().optional(),
          masterVersionId: optionalVersionIdSchema,
          imageSize: imageSizeSchema.optional(),
          models: modelSettingsOverrideSchema,
        })
      )
      .mutation(({ ctx, input }): Promise<SceneJobStartResult> => {
        const { gameId: _gameId, ...jobInput } = input
        return startJob(kinds.extractObjects, ctx.gameId, jobInput)
      }),
  })
}

export const sceneRouter = createSceneRouter()
